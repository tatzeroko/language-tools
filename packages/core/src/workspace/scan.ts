import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { metadataKind } from "../metadata/links";
import { namedKindOf } from "../metadata/named";
import { isDescribeFile, isSObjectFile } from "../metadata/sobject-index";
import { parseProject, type SalesforceProject, WorkspaceModel } from "./model";
import { normalizePath } from "./paths";

/**
 * Build output, dependencies, and test and mock folders. A component's
 * `lwc/<name>/__tests__` folder is walked anyway, for its Jest tests.
 */
const SKIPPED_DIRECTORIES = new Set([
	"node_modules",
	"coverage",
	"dist",
	"__tests__",
	"__mocks__",
]);

/** Everything one walk found, each file list sorted. */
export type WorkspaceScan = {
	readonly model: WorkspaceModel;
	readonly apexFiles: ReadonlyArray<string>;
	readonly lwcFiles: ReadonlyArray<string>;
	readonly sobjectFiles: ReadonlyArray<string>;
	/** Other files that name code: flows, layouts, markup, Jest tests. */
	readonly linkFiles: ReadonlyArray<string>;
};

/** Apex classes and triggers, by extension in any case. */
export const isApexFile = (file: string) => /\.(cls|trigger)$/i.test(file);

/** Directories whose content can never matter, hidden ones included. */
export const isSkippedDirectory = (name: string) =>
	name.startsWith(".") || SKIPPED_DIRECTORIES.has(name);

/** Jest tests of components, which are not components themselves. */
const isJestFolder = (path: string) => /\/lwc\/[^/]+\/__tests__$/.test(path);

/** True when a change to `file` can affect the index. Used to filter watchers. */
export function isRelevantPath(root: string, file: string): boolean {
	const path = normalizePath(file);
	if (isDescribeFile(path)) {
		return path.startsWith(`${normalizePath(root)}/`);
	}

	const relative = path.slice(normalizePath(root).length + 1);
	const parts = relative.split("/");
	const name = parts.pop() ?? "";
	if (parts.some(isSkippedDirectory) && metadataKind(path) !== "jest") {
		return false;
	}

	return (
		name === "sfdx-project.json" ||
		isApexFile(name) ||
		isLwcFile(path) ||
		isSObjectFile(path) ||
		metadataKind(path) !== undefined ||
		namedKindOf(path) !== undefined
	);
}

/** A script or template directly inside an `lwc/<component>` folder. */
export function isLwcFile(path: string): boolean {
	return /\/lwc\/([^/]+)\/[^/]+\.(js|ts|html)$/.test(path);
}

/**
 * One walk over the workspace. Does not follow symlinks.
 *
 * Directories are read `concurrency` at a time; children of a batch are
 * visited before the directories still waiting, so the walk is roughly depth first.
 * Unreadable directories and manifests are skipped. Generated SObject
 * declarations under each project's `.sfdx/tools/sobjects` are added after
 * the walk, since the walk skips hidden folders.
 */
export async function scanWorkspace(
	roots: ReadonlyArray<string>,
	concurrency = 32,
): Promise<WorkspaceScan> {
	const apexFiles: string[] = [];
	const lwcFiles: string[] = [];
	const sobjectFiles: string[] = [];
	const linkFiles: string[] = [];
	const manifests: string[] = [];
	const visitedDirectories = new Set<string>();
	let pendingDirectories = roots.map(normalizePath);

	const visitDirectory = async (directory: string): Promise<string[]> => {
		let entries: Dirent[];
		try {
			entries = await readdir(directory, { withFileTypes: true });
		} catch {
			// A directory removed or unreadable since its parent was listed.
			return [];
		}

		const children: string[] = [];
		for (const entry of entries) {
			const path = `${directory}/${entry.name}`;
			if (entry.isDirectory()) {
				if (!isSkippedDirectory(entry.name) || isJestFolder(path)) {
					children.push(path);
				}
				continue;
			}
			if (!entry.isFile()) {
				continue;
			}
			if (metadataKind(path) !== undefined || namedKindOf(path) !== undefined) {
				linkFiles.push(path);
			}
			if (entry.name === "sfdx-project.json") {
				manifests.push(path);
			} else if (isApexFile(entry.name)) {
				apexFiles.push(path);
			} else if (isLwcFile(path)) {
				lwcFiles.push(path);
			} else if (isSObjectFile(path)) {
				sobjectFiles.push(path);
			}
		}

		return children;
	};

	while (pendingDirectories.length > 0) {
		const batch: string[] = [];
		for (const directory of pendingDirectories.splice(0, concurrency)) {
			if (visitedDirectories.has(directory)) {
				continue;
			}
			visitedDirectories.add(directory);
			batch.push(directory);
		}
		const childrenByDirectory = await Promise.all(batch.map(visitDirectory));
		pendingDirectories = childrenByDirectory.flat().concat(pendingDirectories);
	}

	const projects: SalesforceProject[] = [];
	for (const manifest of manifests.sort()) {
		try {
			projects.push(parseProject(manifest, await readFile(manifest, "utf8")));
		} catch {
			// parseProject never throws; only a manifest deleted or unreadable
			// since the walk lands here, and it simply has no project.
		}
	}

	for (const { root } of projects) {
		for (const kind of ["standardObjects", "customObjects"]) {
			const folder = `${root}/.sfdx/tools/sobjects/${kind}`;
			// The folder exists only once Salesforce's tools have generated it.
			const names = await readdir(folder).catch(() => [] as string[]);
			for (const name of names) {
				if (name.endsWith(".cls")) {
					sobjectFiles.push(`${folder}/${name}`);
				}
			}
		}
	}

	return {
		model: new WorkspaceModel(projects),
		apexFiles: apexFiles.sort(),
		lwcFiles: lwcFiles.sort(),
		sobjectFiles: sobjectFiles.sort(),
		linkFiles: linkFiles.sort(),
	};
}
