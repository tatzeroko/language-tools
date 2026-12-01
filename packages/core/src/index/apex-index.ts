import {
	type ApexFacts,
	type ApexMember,
	type ApexType,
	extractApexFacts,
} from "../apex/facts";
import { SymbolPool } from "../apex/symbol-pool";
import type {
	SourceUnit,
	Visibility,
	WorkspaceModel,
} from "../workspace/model";
import { normalizePath } from "../workspace/paths";

export type IndexedType = {
	readonly file: string;
	readonly unit: SourceUnit | undefined;
	readonly type: ApexType;
};

export type TypeResolution = IndexedType & {
	readonly visibility: Visibility;
};

type FileEntry = {
	readonly facts: ApexFacts;
	readonly types: ReadonlyArray<IndexedType>;
};

/**
 * Platform types that projects replace with test doubles. An unrelated package's
 * double must not hide the real one.
 */
const PLATFORM_NAMES = new Set(
	"apexclass apexpages approval auth blob cache callable comparable connectapi continuation crypto database datetime date decimal encodingutil event eventbus exception flow http httprequest httpresponse httpcalloutmock id iterable iterator json label limits list logginglevel map matcher math messaging metadata network organization page pagereference pattern profile queueable queueablecontext queryexception quiddity request restcontext schedulable schema search security set site sobject sobjecttype string system test time timezone trigger triggeroperation type url user userinfo uuid version".split(
		" ",
	),
);

const RANK: Record<Visibility, number> = { own: 0, declared: 1, undeclared: 2 };

/** Incrementally maintained Apex declarations for one workspace. */
export class ApexIndex {
	private readonly pool = new SymbolPool();
	private readonly files = new Map<string, FileEntry>();
	/** Lower-case simple name to declarations. */
	private readonly byName = new Map<string, IndexedType[]>();
	private changes = 0;

	constructor(private model: WorkspaceModel) {}

	/** Increases whenever declarations change, but not for body-only edits. */
	get declarationVersion() {
		return this.changes;
	}

	get size() {
		return this.files.size;
	}

	/** Replaces the workspace model and re-assigns files to their units. */
	setModel(model: WorkspaceModel) {
		this.model = model;
		const all = [...this.files];
		this.files.clear();
		this.byName.clear();
		for (const [file, entry] of all) this.store(file, entry.facts);
		this.changes++;
	}

	/** Returns true when the file's declarations changed. */
	update(path: string, text: string): boolean {
		const file = normalizePath(path);
		const facts = extractApexFacts(text, this.pool);
		const previous = this.files.get(file);
		const changed = !previous || signature(previous.facts) !== signature(facts);
		this.drop(file);
		this.store(file, facts);
		if (changed) this.changes++;
		return changed;
	}

	remove(path: string): boolean {
		const removed = this.drop(normalizePath(path));
		if (removed) this.changes++;
		return removed;
	}

	facts(path: string): ApexFacts | undefined {
		return this.files.get(normalizePath(path))?.facts;
	}

	paths(): IterableIterator<string> {
		return this.files.keys();
	}

	typesIn(path: string): ReadonlyArray<IndexedType> {
		return this.files.get(normalizePath(path))?.types ?? [];
	}

	/**
	 * Resolves `Name`, `Outer.Inner`, `ns.Name` or `ns.Outer.Inner` as seen from
	 * a file. Returns the best-ranked candidates only; more than one means the
	 * reference is ambiguous and callers must not pick silently.
	 */
	resolveType(reference: string, fromFile: string): TypeResolution[] {
		const from = normalizePath(fromFile);
		const parts = reference
			.replace(/<.*$/s, "")
			.replace(/\[\]$/, "")
			.split(".")
			.map((part) => part.trim().toLowerCase());
		const unit = this.model.unitOf(from);

		if (parts.length === 1) {
			const inner = this.typesIn(from).find(
				({ type }) =>
					type.outer !== undefined && type.name.toLowerCase() === parts[0],
			);
			if (inner) return [{ ...inner, visibility: "own" }];
		}

		const candidates: TypeResolution[] = [];
		const name = parts[parts.length - 1];
		for (const candidate of this.byName.get(name) ?? []) {
			if (!matches(candidate, parts, unit)) continue;
			const visibility = this.visibilityOf(unit, candidate);
			if (visibility === undefined) continue;
			if (visibility === "undeclared" && PLATFORM_NAMES.has(parts[0])) continue;
			candidates.push({ ...candidate, visibility });
		}
		if (candidates.length < 2) return candidates;
		const best = Math.min(...candidates.map((c) => RANK[c.visibility]));
		return candidates.filter((c) => RANK[c.visibility] === best);
	}

	/** Finds a member on a type or its resolvable supertypes. */
	resolveMember(
		owner: IndexedType,
		name: string,
	): Array<{ owner: IndexedType; member: ApexMember }> {
		const wanted = name.toLowerCase();
		const seen = new Set<ApexType>();
		let level: IndexedType[] = [owner];
		while (level.length > 0) {
			const found: Array<{ owner: IndexedType; member: ApexMember }> = [];
			const next: IndexedType[] = [];
			for (const current of level) {
				if (seen.has(current.type)) continue;
				seen.add(current.type);
				for (const member of current.type.members)
					if (member.name.toLowerCase() === wanted)
						found.push({ owner: current, member });
				for (const superType of current.type.superTypes) {
					const resolved = this.resolveType(superType, current.file);
					if (resolved.length === 1) next.push(resolved[0]);
				}
			}
			if (found.length > 0) return found;
			level = next;
		}
		return [];
	}

	/**
	 * Files mentioning an identifier. Positions are not stored; use
	 * `findIdentifier` on the text of these files.
	 */
	filesMentioning(identifier: string): string[] {
		const id = this.pool.lookup(identifier);
		if (id === undefined) return [];
		const out: string[] = [];
		for (const [file, { facts }] of this.files)
			if (contains(facts.symbols, id)) out.push(file);
		return out;
	}

	private visibilityOf(
		from: SourceUnit | undefined,
		{ unit, type }: IndexedType,
	): Visibility | undefined {
		// Files outside package directories only see their own kind.
		if (!from || !unit) return from === unit ? "own" : "undeclared";
		const visibility = this.model.visibility(from, unit);
		if (visibility === "own") return visibility;
		const namespaced = unit.project.namespace !== "";
		const sameNamespace =
			unit.project.namespace.toLowerCase() ===
			from.project.namespace.toLowerCase();
		// Managed code exposes global, or NamespaceAccessible within a namespace.
		if (namespaced && !type.modifiers.includes("global")) {
			const shared = type.annotations.some(
				({ name }) => name.toLowerCase() === "namespaceaccessible",
			);
			if (!sameNamespace || !shared) return undefined;
		}
		return visibility;
	}

	private store(file: string, facts: ApexFacts) {
		const unit = this.model.unitOf(file);
		const types = facts.types.map((type) => ({ file, unit, type }));
		this.files.set(file, { facts, types });
		for (const entry of types) {
			const key = entry.type.name.toLowerCase();
			const list = this.byName.get(key);
			if (list) list.push(entry);
			else this.byName.set(key, [entry]);
		}
	}

	private drop(file: string): boolean {
		const entry = this.files.get(file);
		if (!entry) return false;
		this.files.delete(file);
		for (const { type } of entry.types) {
			const key = type.name.toLowerCase();
			const rest = (this.byName.get(key) ?? []).filter((t) => t.file !== file);
			if (rest.length > 0) this.byName.set(key, rest);
			else this.byName.delete(key);
		}
		return true;
	}
}

function matches(
	{ type, unit }: IndexedType,
	parts: ReadonlyArray<string>,
	from: SourceUnit | undefined,
): boolean {
	if (type.kind === "trigger") return false;
	const namespace = unit?.project.namespace.toLowerCase() ?? "";
	const own = [type.outer?.toLowerCase(), type.name.toLowerCase()].filter(
		(part): part is string => part !== undefined,
	);
	const path = parts.join(".");
	if (namespace !== "" && path === `${namespace}.${own.join(".")}`) return true;
	if (path !== own.join(".")) return false;
	// Unqualified names never cross into a foreign namespace.
	return (
		namespace === "" || namespace === from?.project.namespace.toLowerCase()
	);
}

function contains(sorted: Uint32Array, value: number): boolean {
	let low = 0;
	let high = sorted.length - 1;
	while (low <= high) {
		const mid = (low + high) >> 1;
		if (sorted[mid] === value) return true;
		if (sorted[mid] < value) low = mid + 1;
		else high = mid - 1;
	}
	return false;
}

/** Declaration shape without offsets, so body edits compare equal. */
function signature(facts: ApexFacts): string {
	return JSON.stringify(facts.types, (key, value) =>
		key === "offset" ||
		key === "end" ||
		key === "doc" ||
		key === "line" ||
		key === "column"
			? undefined
			: value,
	);
}
