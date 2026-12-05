import type { SalesforceProject, WorkspaceModel } from "../workspace/model";
import { normalizePath } from "../workspace/paths";
import {
	type NamedDefinition,
	type NamedKind,
	namedDefinitions,
	namedKindOf,
} from "./named";

export type IndexedNamed = NamedDefinition & {
	readonly file: string;
	readonly project: SalesforceProject;
};

/** Labels, custom permissions, static resources and message channels. */
export class NamedIndex {
	private readonly files = new Map<string, ReadonlyArray<NamedDefinition>>();

	constructor(private model: WorkspaceModel) {}

	setModel(model: WorkspaceModel) {
		this.model = model;
	}

	/** Returns true when the file holds definitions. */
	update(path: string, text: string): boolean {
		const file = normalizePath(path);
		if (namedKindOf(file) === undefined) {
			return false;
		}
		this.files.set(file, namedDefinitions(file, text));
		return true;
	}

	remove(path: string): boolean {
		return this.files.delete(normalizePath(path));
	}

	paths(): IterableIterator<string> {
		return this.files.keys();
	}

	/** Every definition, with its project. Files outside projects are left out. */
	*all(): Generator<IndexedNamed> {
		for (const [file, definitions] of this.files) {
			const project = this.model.projectOf(file);
			if (project) {
				for (const d of definitions) {
					yield { ...d, file, project };
				}
			}
		}
	}

	/** Definitions at an offset of a definition file. */
	at(path: string, offset: number): IndexedNamed[] {
		const file = normalizePath(path);
		const project = this.model.projectOf(file);
		if (!project) {
			return [];
		}
		return (this.files.get(file) ?? [])
			.filter(
				(d) =>
					d.length === 0 ||
					(d.offset <= offset && offset <= d.offset + d.length),
			)
			.map((d) => ({ ...d, file, project }));
	}

	/**
	 * What a name means where it is written. `c`, the project's own namespace
	 * and no namespace all mean the project's namespace. Candidates of the same
	 * project outrank those of other projects with that namespace; names are
	 * matched without regard to case, as Salesforce does.
	 */
	resolve(
		kind: NamedKind,
		namespace: string | undefined,
		name: string,
		from: string,
	): IndexedNamed[] {
		const project = this.model.projectOf(normalizePath(from));
		if (!project) {
			return [];
		}
		const own = project.namespace.toLowerCase();
		const wanted =
			namespace === undefined || namespace.toLowerCase() === "c"
				? own
				: namespace.toLowerCase();
		const lower = name.toLowerCase();
		const found = [...this.all()].filter(
			(d) =>
				d.kind === kind &&
				d.name.toLowerCase() === lower &&
				d.project.namespace.toLowerCase() === wanted &&
				// Protected labels stay inside their namespace.
				!(d.protected === true && wanted !== own),
		);
		const same = found.filter((d) => d.project === project);
		return same.length > 0 ? same : found;
	}

	/** Definitions a project can import, with the namespace it writes them in. */
	visible(
		project: SalesforceProject,
	): Array<IndexedNamed & { readonly namespace: string }> {
		const own = project.namespace.toLowerCase();
		const seen = new Map<
			string,
			IndexedNamed & { readonly namespace: string }
		>();
		for (const d of this.all()) {
			const theirs = d.project.namespace.toLowerCase();
			const same = theirs === own;
			// Another namespace is reachable only for packaged, unprotected names.
			if (!same && (theirs === "" || d.protected === true)) {
				continue;
			}
			const key = `${d.kind}\0${same ? "" : theirs}\0${d.name.toLowerCase()}`;
			if (!seen.has(key) || d.project === project) {
				seen.set(key, { ...d, namespace: same ? "" : d.project.namespace });
			}
		}
		return [...seen.values()].sort((a, b) =>
			a.file === b.file ? a.offset - b.offset : a.file < b.file ? -1 : 1,
		);
	}
}
