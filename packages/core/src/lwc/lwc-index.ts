import type { SalesforceProject, WorkspaceModel } from "../workspace/model";
import { normalizePath } from "../workspace/paths";
import {
	type LwcApi,
	type LwcImport,
	type LwcTag,
	lwcApi,
	lwcImports,
	lwcTags,
} from "./facts";

/** What the index keeps of one component file; scripts have no tags, templates no imports. */
type Entry = {
	readonly imports: ReadonlyArray<LwcImport>;
	readonly tags: ReadonlyArray<LwcTag>;
	/** Public members, for a component's own script. */
	readonly api: ReadonlyArray<LwcApi>;
};

/** Imports and template tags of the workspace's components. */
export class LwcIndex {
	private readonly files = new Map<string, Entry>();

	constructor(private model: WorkspaceModel) {}

	/** The number of indexed files. */
	get size() {
		return this.files.size;
	}

	/** Replaces the model used to find each file's project; entries stay. */
	setModel(model: WorkspaceModel) {
		this.model = model;
	}

	paths(): IterableIterator<string> {
		return this.files.keys();
	}

	/** Indexes a script or template, replacing what was known. Returns true when the file is new. */
	update(path: string, text: string): boolean {
		const file = normalizePath(path);
		const isNew = !this.files.has(file);
		const isTemplate = file.endsWith(".html");
		this.files.set(file, {
			imports: isTemplate ? [] : lwcImports(text),
			tags: isTemplate ? lwcTags(text) : [],
			api: !isTemplate && isComponentScript(file) ? lwcApi(text) : [],
		});

		return isNew;
	}

	/** Forgets a file. Returns true when it was indexed. */
	remove(path: string): boolean {
		return this.files.delete(normalizePath(path));
	}

	entry(path: string): Entry | undefined {
		return this.files.get(normalizePath(path));
	}

	/** Templates and their tags, for every template of the workspace. */
	*templates(): Generator<[string, ReadonlyArray<LwcTag>]> {
		for (const [file, { tags }] of this.files) {
			if (tags.length > 0) {
				yield [file, tags];
			}
		}
	}

	/**
	 * Component modules a project can import, with their script files. Its own
	 * namespace's components are `c/name`; other namespaced projects' keep
	 * their namespace, and components of unnamespaced siblings are left out.
	 */
	components(project: SalesforceProject): Map<string, string> {
		const modules = new Map<string, string>();
		for (const file of [...this.files.keys()].sort()) {
			const match = /\/lwc\/([^/]+)\/([^/]+)\.(js|ts)$/.exec(file);
			if (!match || match[1] !== match[2]) {
				continue;
			}
			const owner = this.model.projectOf(file);
			if (!owner) {
				continue;
			}

			const isSameNamespace =
				owner.namespace.toLowerCase() === project.namespace.toLowerCase();
			if (!isSameNamespace && owner.namespace === "") {
				continue;
			}
			const module = `${isSameNamespace ? "c" : owner.namespace}/${match[1]}`;
			// The project's own component outranks one from a sibling.
			if (!modules.has(module) || owner === project) {
				modules.set(module, file);
			}
		}

		return modules;
	}

	/**
	 * Uses of a module, from any project that sees it under that name: import
	 * specifiers and template tags. `matches` decides, per file's project,
	 * whether a written module name refers to the wanted one.
	 */
	uses(
		matches: (module: string, project: SalesforceProject) => boolean,
	): Array<{ file: string; offset: number; length: number }> {
		const locations: Array<{ file: string; offset: number; length: number }> =
			[];
		for (const [file, { imports, tags }] of this.files) {
			const project = this.model.projectOf(file);
			if (!project) {
				continue;
			}

			for (const { module, offset } of imports) {
				if (matches(module, project)) {
					locations.push({ file, offset, length: module.length });
				}
			}
			for (const { module, offset, length } of tags) {
				if (matches(module, project)) {
					locations.push({ file, offset, length });
				}
			}
		}

		return locations;
	}
}

/** `lwc/name/name.js`: the script that defines a component's class. */
export const isComponentScript = (file: string) =>
	/\/lwc\/([^/]+)\/\1\.(?:js|ts)$/.test(file);
