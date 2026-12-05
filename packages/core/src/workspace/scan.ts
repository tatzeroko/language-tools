import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { metadataKind } from "../metadata/links";
import { namedKindOf } from "../metadata/named";
import { isDescribeFile, isSObjectFile } from "../metadata/sobject-index";
import { parseProject, type SalesforceProject, WorkspaceModel } from "./model";
import { normalizePath } from "./paths";

const SKIPPED = new Set([
	"node_modules",
	"coverage",
	"dist",
	"__tests__",
	"__mocks__",
]);

export type WorkspaceScan = {
	readonly model: WorkspaceModel;
	readonly apexFiles: ReadonlyArray<string>;
	readonly lwcFiles: ReadonlyArray<string>;
	readonly sobjectFiles: ReadonlyArray<string>;
	/** Other files that name code: flows, layouts, markup, Jest tests. */
	readonly linkFiles: ReadonlyArray<string>;
};

export const isApexFile = (file: string) => /\.(cls|trigger)$/i.test(file);

/** Directories whose content can never matter, hidden ones included. */
export const isSkippedDirectory = (name: string) =>
	name.startsWith(".") || SKIPPED.has(name);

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

export function isLwcFile(path: string): boolean {
	return /\/lwc\/([^/]+)\/[^/]+\.(js|ts|html)$/.test(path);
}

/** One walk over the workspace. Does not follow symlinks. */
export async function scanWorkspace(
	roots: ReadonlyArray<string>,
	concurrency = 32,
): Promise<WorkspaceScan> {
	const apexFiles: string[] = [];
	const lwcFiles: string[] = [];
	const sobjectFiles: string[] = [];
	const linkFiles: string[] = [];
	const manifests: string[] = [];
	const seen = new Set<string>();
	let pending = roots.map(normalizePath);

	const visit = async (directory: string): Promise<string[]> => {
		let entries: Dirent[];
		try {
			entries = await readdir(directory, { withFileTypes: true });
		} catch {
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

	while (pending.length > 0) {
		const batch: string[] = [];
		for (const directory of pending.splice(0, concurrency)) {
			if (seen.has(directory)) {
				continue;
			}
			seen.add(directory);
			batch.push(directory);
		}
		const children = await Promise.all(batch.map(visit));
		pending = children.flat().concat(pending);
	}

	const projects: SalesforceProject[] = [];
	for (const manifest of manifests.sort()) {
		try {
			projects.push(parseProject(manifest, await readFile(manifest, "utf8")));
		} catch {}
	}
	for (const { root } of projects) {
		for (const kind of ["standardObjects", "customObjects"]) {
			const folder = `${root}/.sfdx/tools/sobjects/${kind}`;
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
