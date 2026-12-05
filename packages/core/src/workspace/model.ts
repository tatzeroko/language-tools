import { isInside, normalizePath } from "./paths";

/** A package that a package directory declares as a dependency. */
export type PackageDependencyRef = {
	/**
	 * Package name with any alias version (`@1.2.0-1`) removed. A package ID
	 * that no alias of the project names stays as written.
	 */
	readonly name: string;
	/** The package or version ID (15 characters) the alias stands for. */
	readonly id?: string;
};

/** One entry of `packageDirectories`. */
export type SourceUnit = {
	readonly id: string;
	readonly root: string;
	readonly project: SalesforceProject;
	/** Package name; undefined for unpackaged (org) source. */
	readonly packageName?: string;
	readonly dependencies: ReadonlyArray<PackageDependencyRef>;
	/** IDs that `packageAliases` give this package and its versions (15 characters). */
	readonly packageIds: ReadonlySet<string>;
};

/** A Salesforce DX project: the folder holding an `sfdx-project.json`. */
export type SalesforceProject = {
	readonly root: string;
	/** The manifest's `namespace`; empty when it declares none. */
	readonly namespace: string;
	readonly units: ReadonlyArray<SourceUnit>;
	/** Problems found while reading the manifest. The project stays usable. */
	readonly problems: ReadonlyArray<string>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads a manifest. Never throws, because editors see half-written files:
 * invalid JSON and malformed entries become `problems`, and package
 * directories whose path leaves the project are dropped.
 */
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

	const manifestFields = isRecord(manifest) ? manifest : {};
	const units: SourceUnit[] = [];
	const project: SalesforceProject = {
		root,
		namespace:
			typeof manifestFields.namespace === "string"
				? manifestFields.namespace
				: "",
		units,
		problems,
	};
	const aliases = packageAliases(manifestFields.packageAliases, problems);
	const directoryEntries = Array.isArray(manifestFields.packageDirectories)
		? manifestFields.packageDirectories
		: [];
	if (directoryEntries.length === 0) {
		problems.push("No packageDirectories");
	}

	for (const entry of directoryEntries) {
		if (!isRecord(entry) || typeof entry.path !== "string") {
			problems.push("packageDirectories entry without a path");
			continue;
		}
		const unitRoot = resolveBeneath(root, entry.path);
		if (unitRoot === undefined) {
			problems.push(`Package path escapes the project: ${entry.path}`);
			continue;
		}

		const packageName =
			typeof entry.package === "string" ? entry.package : undefined;
		const writtenDependencies = Array.isArray(entry.dependencies)
			? entry.dependencies
			: [];
		const dependencies = writtenDependencies.flatMap((dependency: unknown) =>
			isRecord(dependency) && typeof dependency.package === "string"
				? [dependencyRef(dependency.package, aliases)]
				: [],
		);
		const packageIds = new Set(
			packageName === undefined
				? []
				: [...aliases]
						.filter(([alias]) => nameOf(alias) === packageName)
						.map(([, id]) => id),
		);
		units.push({
			id: unitRoot,
			root: unitRoot,
			project,
			...(packageName !== undefined ? { packageName } : {}),
			dependencies,
			packageIds,
		});
	}

	return project;
}

/** Package (0Ho) and package version (04t) IDs, 15 or 18 characters. */
const PACKAGE_ID = /^(?:0Ho|04t)[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

/** An alias without its version: `Core@1.2.0-1` is `Core`. */
const nameOf = (alias: string) => alias.replace(/@.*$/, "");

/**
 * Maps each alias of `packageAliases` to its 15-character ID. Aliases whose
 * value is not a package or version ID are reported and left out.
 */
function packageAliases(
	value: unknown,
	problems: string[],
): Map<string, string> {
	const aliases = new Map<string, string>();
	if (value === undefined) {
		return aliases;
	}
	if (!isRecord(value)) {
		problems.push("packageAliases is not an object");
		return aliases;
	}

	for (const [alias, id] of Object.entries(value)) {
		if (typeof id === "string" && PACKAGE_ID.test(id)) {
			aliases.set(alias, id.slice(0, 15));
		} else {
			problems.push(`packageAliases ${alias} is not a package ID`);
		}
	}

	return aliases;
}

/**
 * Describes a dependency as written in the manifest: an alias, a package ID,
 * or a bare package name (kept without any version suffix).
 */
function dependencyRef(
	written: string,
	aliases: ReadonlyMap<string, string>,
): PackageDependencyRef {
	const aliasedId = aliases.get(written);
	if (aliasedId !== undefined) {
		return { name: nameOf(written), id: aliasedId };
	}

	if (PACKAGE_ID.test(written)) {
		const id = written.slice(0, 15);
		// The alias that names this ID tells which package it is.
		const alias = [...aliases].find(([, value]) => value === id)?.[0];
		return { name: alias === undefined ? written : nameOf(alias), id };
	}

	return { name: nameOf(written) };
}

/**
 * Joins a manifest-relative path onto `root`. Undefined when `..` segments
 * climb above `root`; symbolic links are not considered.
 */
function resolveBeneath(root: string, relative: string): string | undefined {
	const segments = root.split("/");
	const rootDepth = segments.length;
	for (const part of relative.replace(/\\/g, "/").split("/")) {
		if (part === "" || part === ".") {
			continue;
		}
		if (part === "..") {
			if (segments.length <= rootDepth) {
				return undefined;
			}
			segments.pop();
		} else {
			segments.push(part);
		}
	}

	return segments.join("/");
}

/** How one source unit relates to another whose code it refers to. */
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

	/** The innermost project holding a file; undefined outside all of them. */
	projectOf(file: string): SalesforceProject | undefined {
		const path = normalizePath(file);
		return this.projects.find((project) => isInside(path, project.root));
	}

	/** The package directory holding a file; undefined outside all of them. */
	unitOf(file: string): SourceUnit | undefined {
		const path = normalizePath(file);
		let deepestUnit: SourceUnit | undefined;
		for (const unit of this.projectOf(path)?.units ?? []) {
			if (!isInside(path, unit.root)) {
				continue;
			}
			if (!deepestUnit || unit.root.length > deepestUnit.root.length) {
				deepestUnit = unit;
			}
		}

		return deepestUnit;
	}

	/**
	 * How code in `from` sees code in `to`: `own` for the same unit, or for
	 * unpackaged source of the same project; `declared` when `from` declares a
	 * dependency on `to`; `undeclared` otherwise. A dependency matches `to` by
	 * package name or by any of its package IDs.
	 */
	visibility(from: SourceUnit, to: SourceUnit): Visibility {
		if (from === to) {
			return "own";
		}

		const targetPackage = to.packageName;
		const isDeclared =
			targetPackage !== undefined &&
			from.dependencies.some(
				(dependency) =>
					dependency.name === targetPackage ||
					(dependency.id !== undefined && to.packageIds.has(dependency.id)),
			);
		if (from.project === to.project) {
			// Unpackaged source sees everything; a package sees what it declares.
			if (from.packageName === undefined) {
				return "own";
			}
			return isDeclared ? "declared" : "undeclared";
		}

		return isDeclared ? "declared" : "undeclared";
	}
}
