import { isInside, normalizePath } from "./paths";

export type PackageDependencyRef = {
	/** Package name with any alias version (`@1.2.0-1`) removed. */
	readonly name: string;
};

/** One entry of `packageDirectories`. */
export type SourceUnit = {
	readonly id: string;
	readonly root: string;
	readonly project: SalesforceProject;
	/** Package name; undefined for unpackaged (org) source. */
	readonly packageName?: string;
	readonly dependencies: ReadonlyArray<PackageDependencyRef>;
};

export type SalesforceProject = {
	readonly root: string;
	readonly namespace: string;
	readonly units: ReadonlyArray<SourceUnit>;
	/** Problems found while reading the manifest. The project stays usable. */
	readonly problems: ReadonlyArray<string>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads a manifest. Never throws, because editors see half-written files. */
export function parseProject(
	manifestPath: string,
	json: string,
): SalesforceProject {
	const root = normalizePath(manifestPath).replace(/\/[^/]*$/, "");
	const problems: string[] = [];
	let manifest: unknown;
	try {
		manifest = JSON.parse(json);
	} catch (error) {
		problems.push(`Invalid JSON: ${(error as Error).message}`);
	}
	const data = isRecord(manifest) ? manifest : {};
	const units: SourceUnit[] = [];
	const project: SalesforceProject = {
		root,
		namespace: typeof data.namespace === "string" ? data.namespace : "",
		units,
		problems,
	};
	const entries = Array.isArray(data.packageDirectories)
		? data.packageDirectories
		: [];
	if (entries.length === 0) problems.push("No packageDirectories");
	for (const entry of entries) {
		if (!isRecord(entry) || typeof entry.path !== "string") {
			problems.push("packageDirectories entry without a path");
			continue;
		}
		const unitRoot = resolveBeneath(root, entry.path);
		if (unitRoot === undefined) {
			problems.push(`Package path escapes the project: ${entry.path}`);
			continue;
		}
		units.push({
			id: unitRoot,
			root: unitRoot,
			project,
			...(typeof entry.package === "string"
				? { packageName: entry.package }
				: {}),
			dependencies: (Array.isArray(entry.dependencies)
				? entry.dependencies
				: []
			).flatMap((dependency: unknown) =>
				isRecord(dependency) && typeof dependency.package === "string"
					? [{ name: dependency.package.replace(/@.*$/, "") }]
					: [],
			),
		});
	}
	return project;
}

function resolveBeneath(root: string, relative: string): string | undefined {
	const out = root.split("/");
	const depth = out.length;
	for (const part of relative.replace(/\\/g, "/").split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") {
			if (out.length <= depth) return undefined;
			out.pop();
		} else out.push(part);
	}
	return out.join("/");
}

export type Visibility =
	/** Same project or package. */
	| "own"
	/** Reached through a declared package dependency. */
	| "declared"
	/** Present in the workspace but not declared as a dependency. */
	| "undeclared";

/** Projects of one editor workspace, with ownership and visibility queries. */
export class WorkspaceModel {
	/** Deepest roots first, so the first match owns a file. */
	readonly projects: ReadonlyArray<SalesforceProject>;

	constructor(projects: Iterable<SalesforceProject>) {
		this.projects = [...projects].sort((a, b) => b.root.length - a.root.length);
	}

	projectOf(file: string): SalesforceProject | undefined {
		const path = normalizePath(file);
		return this.projects.find((project) => isInside(path, project.root));
	}

	/** The package directory holding a file; undefined outside all of them. */
	unitOf(file: string): SourceUnit | undefined {
		const path = normalizePath(file);
		let best: SourceUnit | undefined;
		for (const unit of this.projectOf(path)?.units ?? []) {
			if (!isInside(path, unit.root)) continue;
			if (!best || unit.root.length > best.root.length) best = unit;
		}
		return best;
	}

	visibility(from: SourceUnit, to: SourceUnit): Visibility {
		if (from === to) return "own";
		const name = to.packageName;
		const declared =
			name !== undefined &&
			from.dependencies.some((dependency) => dependency.name === name);
		if (from.project === to.project) {
			// Only a package naming its dependencies hides its siblings.
			if (from.packageName === undefined || name === undefined) return "own";
			return declared ? "declared" : "undeclared";
		}
		return declared ? "declared" : "undeclared";
	}
}
