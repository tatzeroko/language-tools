import type { ApexMember } from "./apex/facts";
import { ApexIndex, type IndexedType } from "./index/apex-index";
import { type ApexReference, FileResolver } from "./index/infer";
import { type LwcImport, lwcImports } from "./lwc/facts";
import { LwcIndex } from "./lwc/lwc-index";
import {
	isDescribeFile,
	isSObjectFile,
	SObjectIndex,
} from "./metadata/sobject-index";
import { APEX_MODULE, importableMethods } from "./typings/generate";
import { type SalesforceProject, WorkspaceModel } from "./workspace/model";
import { normalizePath } from "./workspace/paths";
import { isApexFile, isLwcFile } from "./workspace/scan";

export type Span = {
	readonly file: string;
	readonly offset: number;
	readonly length: number;
};

const SCHEMA_MODULE = "@salesforce/schema/";

type Symbol_ =
	| { readonly kind: "type"; readonly owner: IndexedType }
	| {
			readonly kind: "member";
			readonly owner: IndexedType;
			readonly member: ApexMember;
	  }
	| { readonly kind: "component"; readonly file: string }
	| { readonly kind: "field"; readonly span: Span; readonly name: string };

/** Everything known about a workspace, and questions across its languages. */
export class SemanticWorkspace {
	model = new WorkspaceModel([]);
	readonly apex = new ApexIndex(this.model);
	readonly lwc = new LwcIndex(this.model);
	readonly sobjects = new SObjectIndex(this.model);

	setModel(model: WorkspaceModel) {
		this.model = model;
		this.apex.setModel(model);
		this.lwc.setModel(model);
		this.sobjects.setModel(model);
	}

	/** Returns true when generated declarations may have changed. */
	update(path: string, text: string): boolean {
		const file = normalizePath(path);
		if (isDescribeFile(file)) {
			this.sobjects.update(file, text);
			return true;
		}
		if (isApexFile(file)) {
			this.apex.update(file, text);
			// Offsets move with any edit, and declaration maps follow them.
			return true;
		}
		if (isSObjectFile(file)) {
			this.sobjects.update(file, text);
			return true;
		}
		return isLwcFile(file) && this.lwc.update(file, text);
	}

	remove(path: string) {
		this.apex.remove(path);
		this.sobjects.remove(path);
		this.lwc.remove(path);
	}

	*paths(): Generator<string> {
		yield* this.apex.paths();
		yield* this.lwc.paths();
		yield* this.sobjects.paths();
	}

	/** Module a script's name refers to, at its import or at a use of its binding. */
	moduleAt(path: string, text: string, offset: number): string | undefined {
		const file = normalizePath(path);
		if (!isLwcFile(file) || file.endsWith(".html")) return undefined;
		return importAt(lwcImports(text), text, offset)?.module;
	}

	/** Targets of the name at an offset. Empty rather than a guess. */
	definitions(path: string, text: string, offset: number): Span[] {
		const file = normalizePath(path);
		const spans = new Map<string, Span>();
		for (const symbol of this.symbolsAt(file, text, offset)) {
			const span = spanOf(symbol);
			spans.set(`${span.file}\0${span.offset}`, span);
		}
		return [...spans.values()];
	}

	/**
	 * Uses of the symbol at an offset, without its declaration. Apex uses whose
	 * receiver has an unknown type are left out.
	 */
	async references(
		path: string,
		text: string,
		offset: number,
		readText: (file: string) => Promise<string | undefined>,
	): Promise<Span[]> {
		const file = normalizePath(path);
		const symbols = this.symbolsAt(file, text, offset);
		// Overloads of one method count as the same symbol.
		const names = new Set(symbols.map(nameOf));
		if (symbols.length === 0 || names.size > 1) return [];
		const [symbol] = symbols;
		const out: Span[] = this.lwcUses(symbols);
		if (symbol.kind === "component") return out;
		const keys = new Set(symbols.map(keyOf));
		const name = nameOf(symbol);
		for (const candidate of this.apex.filesMentioning(name)) {
			const source = candidate === file ? text : await readText(candidate);
			if (source === undefined) continue;
			const resolver = this.resolver(candidate, source);
			for (const { offset: at, token } of resolver.occurrences(name)) {
				const uses = resolver
					.resolveToken(token)
					.references.flatMap((reference) => this.toSymbol(reference));
				if (!uses.some((use) => keys.has(keyOf(use)))) continue;
				if (uses.some((use) => isDeclaration(use, candidate, at))) continue;
				out.push({ file: candidate, offset: at, length: name.length });
			}
		}
		return out;
	}

	resolver(file: string, text: string): FileResolver {
		return new FileResolver(
			this.apex,
			file,
			text,
			(object, field) =>
				this.sobjects.fieldType(object.type, field, object.file),
			(type) => this.sobjects.object(type.type, type.file) !== undefined,
		);
	}

	private symbolsAt(file: string, text: string, offset: number): Symbol_[] {
		if (isDescribeFile(file)) return this.fieldSymbolsIn(file, offset);
		if (isApexFile(file))
			return this.resolver(file, text)
				.at(offset)
				.references.flatMap((reference) => this.toSymbol(reference));
		const project = this.model.projectOf(file);
		if (!project) return [];
		if (isSObjectFile(file)) return this.fieldSymbolsIn(file, offset);
		if (!isLwcFile(file)) return [];
		// Facts of the text asked about, which may be unsaved.
		const index = new LwcIndex(this.model);
		index.update(file, text);
		const { imports = [], tags = [] } = index.entry(file) ?? {};
		const within = (at: { offset: number }, length: number) =>
			at.offset <= offset && offset <= at.offset + length;
		for (const tag of tags)
			if (within(tag, tag.length)) return this.module(tag.module, project);
		const found = importAt(imports, text, offset);
		return found ? this.module(found.module, project) : [];
	}

	private module(module: string, project: SalesforceProject): Symbol_[] {
		if (module.startsWith(APEX_MODULE)) {
			const found = importableMethods(this.apex, project).find(
				(item) => item.module.toLowerCase() === module.toLowerCase(),
			);
			return found
				? [{ kind: "member", owner: found.indexed, member: found.method }]
				: [];
		}
		if (module.startsWith(SCHEMA_MODULE))
			return this.schema(module.slice(SCHEMA_MODULE.length), project);
		const file = this.lwc.components(project).get(module);
		return file ? [{ kind: "component", file }] : [];
	}

	/** `Object.Field` or `Object.Parent__r.Field`. */
	private schema(path: string, project: SalesforceProject): Symbol_[] {
		const [object, ...fields] = path.split(".");
		const from = `${project.root}/_`;
		let current = object;
		for (const [i, name] of fields.entries()) {
			const field = this.sobjects.field(current, name, from);
			if (!field) return [];
			if (i === fields.length - 1) return [fieldSymbol(field)];
			current = field.referenceTo ?? "";
		}
		return [];
	}

	private fieldSymbolsIn(file: string, offset: number): Symbol_[] {
		const object =
			/\/objects\/([^/]+)\//.exec(file)?.[1] ??
			/([^/]+)\.cls$/.exec(file)?.[1] ??
			"";
		return [...(this.sobjects.object(object, file)?.fields.values() ?? [])]
			.filter(
				(field) =>
					field.file === file &&
					// A describe class holds many fields, a metadata file one.
					(!isDescribeFile(file) ||
						(field.offset <= offset &&
							offset <= field.offset + field.name.length)),
			)
			.map(fieldSymbol);
	}

	private toSymbol(reference: ApexReference): Symbol_[] {
		switch (reference.kind) {
			case "type":
				return [{ kind: "type", owner: reference.target }];
			case "member":
				return [
					{ kind: "member", owner: reference.owner, member: reference.member },
				];
			case "sobjectField": {
				const { object, field } = reference;
				const found = this.sobjects.field(object.type, field, object.file);
				return found ? [fieldSymbol(found)] : [];
			}
			default:
				return [];
		}
	}

	private lwcUses(symbols: ReadonlyArray<Symbol_>): Span[] {
		const [symbol] = symbols;
		if (symbol.kind === "component")
			return this.lwc.uses(
				(module, project) =>
					this.lwc.components(project).get(module) === symbol.file,
			);
		if (symbol.kind === "member" && symbol.member.kind === "method") {
			const keys = new Set(symbols.map(keyOf));
			const modules = new Map<SalesforceProject, Set<string>>();
			for (const project of this.model.projects)
				modules.set(
					project,
					new Set(
						importableMethods(this.apex, project)
							.filter(({ indexed: owner, method: member }) =>
								keys.has(keyOf({ kind: "member", owner, member })),
							)
							.map(({ module }) => module.toLowerCase()),
					),
				);
			return this.lwc.uses(
				(module, project) =>
					modules.get(project)?.has(module.toLowerCase()) === true,
			);
		}
		if (symbol.kind !== "field") return [];
		return this.lwc.uses(
			(module, project) =>
				module.startsWith(SCHEMA_MODULE) &&
				this.module(module, project).some(
					(use) => keyOf(use) === keyOf(symbol),
				),
		);
	}
}

const fieldSymbol = (field: {
	file: string;
	offset: number;
	name: string;
}): Symbol_ => ({
	kind: "field",
	name: field.name,
	span: {
		file: field.file,
		offset: field.offset,
		length: field.name.length,
	},
});

function spanOf(symbol: Symbol_): Span {
	switch (symbol.kind) {
		case "type":
			return {
				file: symbol.owner.file,
				offset: symbol.owner.type.offset,
				length: symbol.owner.type.name.length,
			};
		case "member":
			return {
				file: symbol.owner.file,
				offset: symbol.member.offset,
				length: symbol.member.name.length,
			};
		case "component":
			return { file: symbol.file, offset: 0, length: 0 };
		case "field":
			return symbol.span;
	}
}

const nameOf = (symbol: Symbol_): string => {
	if (symbol.kind === "type") return symbol.owner.type.name;
	if (symbol.kind === "member") return symbol.member.name;
	return symbol.kind === "field" ? symbol.name : symbol.file;
};

function keyOf(symbol: Symbol_): string {
	const { file, offset } = spanOf(symbol);
	// Overloads share a key, because their call sites are often ambiguous.
	if (symbol.kind === "member" && symbol.member.kind === "method")
		return `${file}\0${symbol.owner.type.offset}\0${symbol.member.name.toLowerCase()}`;
	return `${file}\0${offset}`;
}

const isDeclaration = (symbol: Symbol_, file: string, offset: number) => {
	const span = spanOf(symbol);
	return span.file === file && span.offset === offset;
};

/** The import at an offset, or the one whose default binding is named there. */
function importAt(
	imports: ReadonlyArray<LwcImport>,
	text: string,
	offset: number,
): LwcImport | undefined {
	for (const item of imports)
		if (item.offset <= offset && offset <= item.offset + item.module.length)
			return item;
	// `object.load` is a property that merely shares the binding's name.
	const before = text.slice(Math.max(0, offset - 100), offset);
	if (/\.\s*[\w$]*$/.test(before)) return undefined;
	const word = wordAt(text, offset);
	return imports.find((item) => item.local === word);
}

function wordAt(text: string, offset: number): string {
	const before = /[\w$]*$/.exec(text.slice(Math.max(0, offset - 100), offset));
	const after = /^[\w$]*/.exec(text.slice(offset, offset + 100));
	return `${before?.[0] ?? ""}${after?.[0] ?? ""}`;
}
