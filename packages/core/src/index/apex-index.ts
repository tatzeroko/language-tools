import {
	type ApexFacts,
	type ApexMember,
	type ApexType,
	extractApexFacts,
} from "../apex/facts";
import { SymbolPool } from "../apex/symbol-pool";
import type {
	SalesforceProject,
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

export type MemberOf = {
	readonly owner: IndexedType;
	readonly member: ApexMember;
};

type Hierarchy = {
	readonly version: number;
	readonly children: ReadonlyMap<ApexType, IndexedType[]>;
	readonly ancestors: Map<
		ApexType,
		{
			readonly types: ReadonlyArray<IndexedType>;
			readonly complete: boolean;
			readonly outside: ReadonlySet<string>;
		}
	>;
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
	private cachedHierarchy?: Hierarchy;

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
		for (const [file, entry] of all) {
			this.store(file, entry.facts);
		}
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
		if (changed) {
			this.changes++;
		}
		// Even a body edit replaces the type objects the hierarchy refers to.
		this.cachedHierarchy = undefined;
		return changed;
	}

	remove(path: string): boolean {
		const removed = this.drop(normalizePath(path));
		if (removed) {
			this.changes++;
		}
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
		const project = unit?.project ?? this.model.projectOf(from);

		if (parts.length === 1) {
			const inner = this.typesIn(from).find(
				({ type }) =>
					type.outer !== undefined && type.name.toLowerCase() === parts[0],
			);
			if (inner) {
				return [{ ...inner, visibility: "own" }];
			}
		}

		const candidates: TypeResolution[] = [];
		const name = parts[parts.length - 1];
		for (const candidate of this.byName.get(name) ?? []) {
			if (!matches(candidate, parts, project?.namespace ?? "")) {
				continue;
			}
			const visibility = this.visibilityOf(unit, project, candidate);
			if (visibility === undefined) {
				continue;
			}
			// A class named like a platform type shadows it only where it is
			// surely deployed: not from undeclared packages, nor into code outside
			// package directories, which is deployed on its own.
			const unsure =
				visibility === "undeclared" ||
				(unit === undefined && candidate.unit !== undefined);
			if (unsure && PLATFORM_NAMES.has(parts[0])) {
				continue;
			}
			candidates.push({ ...candidate, visibility });
		}
		if (candidates.length < 2) {
			return candidates;
		}
		const best = Math.min(...candidates.map((c) => RANK[c.visibility]));
		return candidates.filter((c) => RANK[c.visibility] === best);
	}

	/**
	 * Members of a name on a type and its resolvable supertypes. Of members with
	 * one signature only the nearest is returned, classes before interfaces.
	 */
	resolveMember(owner: IndexedType, name: string): MemberOf[] {
		const wanted = name.toLowerCase();
		const found = new Map<string, MemberOf>();
		for (const current of [owner, ...this.ancestors(owner).types]) {
			for (const member of current.type.members) {
				if (member.name.toLowerCase() !== wanted) {
					continue;
				}
				const key = this.signature(current, member);
				if (!found.has(key)) {
					found.set(key, { owner: current, member });
				}
			}
		}
		return [...found.values()];
	}

	/** Supertypes, nearest first and classes before interfaces at each level. */
	ancestors(owner: IndexedType): {
		readonly types: ReadonlyArray<IndexedType>;
		/** False when a supertype is outside the workspace or ambiguous. */
		readonly complete: boolean;
		/** Supertypes outside the workspace, see `platformName`. */
		readonly outside: ReadonlySet<string>;
	} {
		const cached = this.hierarchy().ancestors.get(owner.type);
		if (cached) {
			return cached;
		}
		const seen = new Set<ApexType>([owner.type]);
		const types: IndexedType[] = [];
		const outside = new Set<string>();
		let level: IndexedType[] = [owner];
		while (level.length > 0) {
			const next: IndexedType[] = [];
			for (const current of level) {
				for (const superType of current.type.superTypes) {
					const resolved = this.resolveType(superType, current.file);
					if (resolved.length !== 1) {
						outside.add(platformName(superType));
					} else if (!seen.has(resolved[0].type)) {
						seen.add(resolved[0].type);
						next.push(resolved[0]);
					}
				}
			}
			const rank = ({ type }: IndexedType) =>
				type.kind === "interface" ? 1 : 0;
			next.sort((a, b) => rank(a) - rank(b));
			types.push(...next);
			level = next;
		}
		const result = { types, complete: outside.size === 0, outside };
		this.hierarchy().ancestors.set(owner.type, result);
		return result;
	}

	/** Every workspace type that extends or implements a type, at any depth. */
	descendants(owner: IndexedType): IndexedType[] {
		const { children } = this.hierarchy();
		const out: IndexedType[] = [];
		const seen = new Set<ApexType>([owner.type]);
		const pending = [owner.type];
		for (let type = pending.pop(); type; type = pending.pop()) {
			for (const child of children.get(type) ?? []) {
				if (seen.has(child.type)) {
					continue;
				}
				seen.add(child.type);
				out.push(child);
				pending.push(child.type);
			}
		}
		return out;
	}

	/** Whether `a` is `b` or inherits from it; undefined when not known. */
	isSubtype(a: IndexedType, b: IndexedType): boolean | undefined {
		if (a.type === b.type) {
			return true;
		}
		const { types, complete } = this.ancestors(a);
		if (types.some(({ type }) => type === b.type)) {
			return true;
		}
		return complete ? false : undefined;
	}

	/**
	 * Declarations a call to this method may reach, itself included: what it
	 * overrides or implements, and what overrides or implements any of those.
	 */
	overrideFamily({ owner, member }: MemberOf): {
		readonly members: ReadonlyArray<MemberOf>;
		/** False when a platform type may declare it too. */
		readonly complete: boolean;
	} {
		if (!isOverridable(member)) {
			return { members: [{ owner, member }], complete: true };
		}
		const key = this.signature(owner, member);
		const members = new Map<ApexMember, MemberOf>();
		const visited = new Set<ApexType>();
		let complete = true;
		const pending = [owner];
		for (let type = pending.pop(); type; type = pending.pop()) {
			if (visited.has(type.type)) {
				continue;
			}
			visited.add(type.type);
			const own = type.type.members.filter(
				(candidate) =>
					isOverridable(candidate) && this.signature(type, candidate) === key,
			);
			for (const candidate of own) {
				members.set(candidate, { owner: type, member: candidate });
			}
			const up = this.ancestors(type);
			if (own.length > 0 && !up.complete) {
				complete = false;
			}
			// Types without the member still connect those above and below them.
			const declares = (t: IndexedType) =>
				t.type.members.some(
					(candidate) =>
						isOverridable(candidate) && this.signature(t, candidate) === key,
				);
			pending.push(...up.types.filter(declares));
			if (own.length > 0) {
				for (const below of this.descendants(type)) {
					pending.push(below);
					// A class may inherit the method for an interface it implements.
					pending.push(...this.ancestors(below).types.filter(declares));
				}
			}
		}
		return { members: [...members.values()], complete };
	}

	/** Name, kind and parameter types, spelled the same for equal types. */
	private signature(owner: IndexedType, member: ApexMember): string {
		const name = member.name.toLowerCase();
		if (member.kind !== "method" && member.kind !== "constructor") {
			return name;
		}
		const types = member.params.map(({ type }) =>
			this.canonicalType(type, owner.file),
		);
		return `${name}(${types.join(",")})`;
	}

	/** One spelling per type: qualified workspace names, `List<X>` for `X[]`. */
	canonicalType(type: string, file: string): string {
		let out = type.replace(/\s+/g, "");
		for (let before = ""; before !== out; ) {
			before = out;
			out = out.replace(
				/([\w.]+(?:<[^<>]*(?:<[^<>]*>[^<>]*)*>)?)\[\]/g,
				"List<$1>",
			);
		}
		return out
			.replace(/[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/g, (name) => {
				const found = this.resolveType(name, file);
				if (found.length !== 1) {
					return name.replace(/^(?:system|schema)\./i, "");
				}
				const { type: target, unit } = found[0];
				const path = [target.outer, target.name].filter(Boolean).join(".");
				return `${unit?.id ?? ""}:${path}`;
			})
			.toLowerCase();
	}

	private hierarchy(): Hierarchy {
		if (this.cachedHierarchy?.version === this.changes) {
			return this.cachedHierarchy;
		}
		const children = new Map<ApexType, IndexedType[]>();
		// Set first, because resolving does not need it but caching does.
		this.cachedHierarchy = {
			version: this.changes,
			children,
			ancestors: new Map(),
		};
		for (const { types } of this.files.values()) {
			for (const entry of types) {
				for (const superType of entry.type.superTypes) {
					const resolved = this.resolveType(superType, entry.file);
					if (resolved.length !== 1) {
						continue;
					}
					const list = children.get(resolved[0].type);
					if (list) {
						list.push(entry);
					} else {
						children.set(resolved[0].type, [entry]);
					}
				}
			}
		}
		return this.cachedHierarchy;
	}

	/**
	 * Files mentioning an identifier. Positions are not stored; use
	 * `findIdentifier` on the text of these files.
	 */
	filesMentioning(identifier: string): string[] {
		const id = this.pool.lookup(identifier);
		if (id === undefined) {
			return [];
		}
		const out: string[] = [];
		for (const [file, { facts }] of this.files) {
			if (contains(facts.symbols, id)) {
				out.push(file);
			}
		}
		return out;
	}

	private visibilityOf(
		from: SourceUnit | undefined,
		fromProject: SalesforceProject | undefined,
		{ unit, type, file }: IndexedType,
	): Visibility | undefined {
		if (!from) {
			// Code outside package directories belongs to its project as a whole,
			// as unpackaged source does.
			const project = unit?.project ?? this.model.projectOf(file);
			if (project === fromProject) {
				return "own";
			}
			if (!unit) {
				return "undeclared";
			}
		} else if (!unit) {
			return "undeclared";
		}
		const visibility = from ? this.model.visibility(from, unit) : "undeclared";
		if (visibility === "own") {
			return visibility;
		}
		// A package never contains or depends on unpackaged source.
		if (from?.packageName !== undefined && unit.packageName === undefined) {
			return undefined;
		}
		const namespaced = unit.project.namespace !== "";
		const sameNamespace =
			unit.project.namespace.toLowerCase() ===
			(fromProject?.namespace ?? "").toLowerCase();
		// Managed code exposes global, or NamespaceAccessible within a namespace.
		if (namespaced && !type.modifiers.includes("global")) {
			const shared = type.annotations.some(
				({ name }) => name.toLowerCase() === "namespaceaccessible",
			);
			if (!sameNamespace || !shared) {
				return undefined;
			}
		}
		return visibility;
	}

	/** Top-level types of a name, in every project. */
	declarationsOf(name: string): ReadonlyArray<IndexedType> {
		return (this.byName.get(name.toLowerCase()) ?? []).filter(
			({ type }) => type.outer === undefined,
		);
	}

	private store(file: string, facts: ApexFacts) {
		const unit = this.model.unitOf(file);
		const types = facts.types.map((type) => ({ file, unit, type }));
		this.files.set(file, { facts, types });
		for (const entry of types) {
			const key = entry.type.name.toLowerCase();
			const list = this.byName.get(key);
			if (list) {
				list.push(entry);
			} else {
				this.byName.set(key, [entry]);
			}
		}
	}

	private drop(file: string): boolean {
		const entry = this.files.get(file);
		if (!entry) {
			return false;
		}
		this.files.delete(file);
		for (const { type } of entry.types) {
			const key = type.name.toLowerCase();
			const rest = (this.byName.get(key) ?? []).filter((t) => t.file !== file);
			if (rest.length > 0) {
				this.byName.set(key, rest);
			} else {
				this.byName.delete(key);
			}
		}
		return true;
	}
}

/** A platform type without qualifier, type arguments or letter case. */
export const platformName = (type: string) =>
	type
		.replace(/<.*$/s, "")
		.replace(/^(?:system|database|schema)\./i, "")
		.trim()
		.toLowerCase();

const isOverridable = ({ kind, modifiers }: ApexMember) =>
	(kind === "method" || kind === "property") &&
	!modifiers.includes("static") &&
	!modifiers.includes("private");

function matches(
	{ type, unit }: IndexedType,
	parts: ReadonlyArray<string>,
	fromNamespace: string,
): boolean {
	if (type.kind === "trigger") {
		return false;
	}
	const namespace = unit?.project.namespace.toLowerCase() ?? "";
	const own = [type.outer?.toLowerCase(), type.name.toLowerCase()].filter(
		(part): part is string => part !== undefined,
	);
	const path = parts.join(".");
	if (namespace !== "" && path === `${namespace}.${own.join(".")}`) {
		return true;
	}
	if (path !== own.join(".")) {
		return false;
	}
	// Unqualified names never cross into a foreign namespace.
	return namespace === "" || namespace === fromNamespace.toLowerCase();
}

function contains(sorted: Uint32Array, value: number): boolean {
	let low = 0;
	let high = sorted.length - 1;
	while (low <= high) {
		const mid = (low + high) >> 1;
		if (sorted[mid] === value) {
			return true;
		}
		if (sorted[mid] < value) {
			low = mid + 1;
		} else {
			high = mid - 1;
		}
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
