import type { SalesforceProject, WorkspaceModel } from "../workspace/model";
import { normalizePath } from "../workspace/paths";
import { type LwcImport, type LwcTag, lwcImports, lwcTags } from "./facts";

type Entry = {
	readonly imports: ReadonlyArray<LwcImport>;
	readonly tags: ReadonlyArray<LwcTag>;
};

/** Imports and template tags of the workspace's components. */
export class LwcIndex {
	private readonly files = new Map<string, Entry>();

	constructor(private model: WorkspaceModel) {}

	get size() {
		return this.files.size;
	}

	setModel(model: WorkspaceModel) {
		this.model = model;
	}

	paths(): IterableIterator<string> {
		return this.files.keys();
	}

	/** Returns true when the file is new. */
	update(path: string, text: string): boolean {
		const file = normalizePath(path);
		const isNew = !this.files.has(file);
		const html = file.endsWith(".html");
		this.files.set(file, {
			imports: html ? [] : lwcImports(text),
			tags: html ? lwcTags(text) : [],
		});
		return isNew;
	}

	remove(path: string): boolean {
		return this.files.delete(normalizePath(path));
	}

	entry(path: string): Entry | undefined {
		return this.files.get(normalizePath(path));
	}

	/** Component modules a project can import, with their script files. */
	components(project: SalesforceProject): Map<string, string> {
		const out = new Map<string, string>();
		for (const file of [...this.files.keys()].sort()) {
			const match = /\/lwc\/([^/]+)\/([^/]+)\.(js|ts)$/.exec(file);
			if (!match || match[1] !== match[2]) continue;
			const owner = this.model.projectOf(file);
			if (!owner) continue;
			const same =
				owner.namespace.toLowerCase() === project.namespace.toLowerCase();
			if (!same && owner.namespace === "") continue;
			const module = `${same ? "c" : owner.namespace}/${match[1]}`;
			// The project's own component outranks one from a sibling.
			if (!out.has(module) || owner === project) out.set(module, file);
		}
		return out;
	}

	/** Uses of a module, from any project that sees it under that name. */
	uses(
		matches: (module: string, project: SalesforceProject) => boolean,
	): Array<{ file: string; offset: number; length: number }> {
		const out: Array<{ file: string; offset: number; length: number }> = [];
		for (const [file, { imports, tags }] of this.files) {
			const project = this.model.projectOf(file);
			if (!project) continue;
			for (const { module, offset } of imports)
				if (matches(module, project))
					out.push({ file, offset, length: module.length });
			for (const { module, offset, length } of tags)
				if (matches(module, project)) out.push({ file, offset, length });
		}
		return out;
	}
}
