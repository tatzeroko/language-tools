import type { ApexMember } from "./apex/facts";
import { ApexIndex, type IndexedType, platformName } from "./index/apex-index";
import { type ApexReference, FileResolver } from "./index/infer";
import { type SoqlPlace, soqlAt } from "./index/soql";
import { type LwcImport, lwcImports, propertyOfAttribute } from "./lwc/facts";
import { LwcIndex } from "./lwc/lwc-index";
import { attributeOfProperty } from "./lwc/template-completion";
import { apiDeclaration } from "./lwc/template-hover";
import { LinkIndex } from "./metadata/link-index";
import { metadataKind, metadataLinks } from "./metadata/links";
import {
	labelUsesInApex,
	type NamedKind,
	type NamedUse,
	namedKindOf,
	namedModule,
	namedUsesInMarkup,
} from "./metadata/named";
import { type IndexedNamed, NamedIndex } from "./metadata/named-index";
import {
	isDescribeFile,
	isSObjectFile,
	type SObjectField,
	SObjectIndex,
} from "./metadata/sobject-index";
import { APEX_MODULE, fieldKind, importableMethods } from "./typings/generate";
import { type SalesforceProject, WorkspaceModel } from "./workspace/model";
import { normalizePath } from "./workspace/paths";
import { isApexFile, isLwcFile } from "./workspace/scan";

export type Span = {
	readonly file: string;
	readonly offset: number;
	readonly length: number;
};

export type Relation =
	/** Resolves to the declaration itself. */
	| "direct"
	/** A call through a supertype, which may run the declaration. */
	| "mayDispatch"
	/** A use of a declaration that overrides it. */
	| "override";

export type Reference = Span & {
	readonly relation: Relation;
	/** False when the use also fits a declaration that is not related. */
	readonly certain: boolean;
};

export type ReferenceReport = {
	readonly references: ReadonlyArray<Reference>;
	/** Same-named uses whose receiver has no known type. */
	readonly undecided: ReadonlyArray<Span>;
	/** False when a type outside the workspace may declare the symbol too. */
	readonly complete: boolean;
};

/** Stands in where a file has no project, and so no components. */
const NO_PROJECT: SalesforceProject = {
	root: "",
	namespace: "",
	units: [],
	problems: [],
};

const SCHEMA_MODULE = "@salesforce/schema/";

type Symbol_ =
	| { readonly kind: "named"; readonly definition: IndexedNamed }
	| { readonly kind: "type"; readonly owner: IndexedType }
	| {
			readonly kind: "member";
			readonly owner: IndexedType;
			readonly member: ApexMember;
	  }
	| { readonly kind: "component"; readonly file: string }
	| { readonly kind: "object"; readonly file: string; readonly name: string }
	| {
			readonly kind: "api";
			readonly span: Span;
			readonly name: string;
			/** The component's script. */
			readonly component: string;
	  }
	| { readonly kind: "field"; readonly span: Span; readonly name: string };

/** Everything known about a workspace, and questions across its languages. */
export class SemanticWorkspace {
	model = new WorkspaceModel([]);
	readonly apex = new ApexIndex(this.model);
	readonly lwc = new LwcIndex(this.model);
	readonly sobjects = new SObjectIndex(this.model);
	readonly links = new LinkIndex();
	readonly named = new NamedIndex(this.model);

	setModel(model: WorkspaceModel) {
		this.model = model;
		this.named.setModel(model);
		this.apex.setModel(model);
		this.lwc.setModel(model);
		this.sobjects.setModel(model);
	}

	/** Returns true when generated declarations may have changed. */
	update(path: string, text: string): boolean {
		const file = normalizePath(path);
		if (metadataKind(file) !== undefined) {
			this.links.update(file, text);
		}
		// Generated declarations include a module per definition.
		if (this.named.update(file, text)) {
			return true;
		}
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
		this.links.remove(path);
		this.named.remove(path);
	}

	*paths(): Generator<string> {
		yield* this.apex.paths();
		yield* this.lwc.paths();
		yield* this.sobjects.paths();
		yield* this.links.paths();
		yield* this.named.paths();
	}

	/** Module a script's name refers to, at its import or at a use of its binding. */
	moduleAt(path: string, text: string, offset: number): string | undefined {
		const file = normalizePath(path);
		if (!isLwcFile(file) || file.endsWith(".html")) {
			return undefined;
		}
		return importAt(lwcImports(text), text, offset)?.module;
	}

	/**
	 * Markdown about a component's tag or an attribute that sets one of its
	 * `@api` members, in a template. Undefined for built-in elements and
	 * anything not certain.
	 */
	async templateHover(
		path: string,
		text: string,
		offset: number,
		readText: (file: string) => Promise<string | undefined>,
	): Promise<string | undefined> {
		const file = normalizePath(path);
		if (!file.endsWith(".html")) {
			return undefined;
		}
		const project = this.model.projectOf(file);
		const symbols = this.symbolsAt(file, text, offset);
		if (!project || symbols.length !== 1) {
			return undefined;
		}
		const [symbol] = symbols;
		if (symbol.kind === "component") {
			const module = [...this.lwc.components(project)].find(
				([, script]) => script === symbol.file,
			)?.[0];
			if (!module) {
				return undefined;
			}
			const [namespace, name] = module.split("/");
			const tag = `${namespace}-${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
			const attributes = [
				...new Set(
					(this.lwc.entry(symbol.file)?.api ?? [])
						.map(({ name }) => attributeOfProperty(name))
						.filter((name) => propertyOfAttribute(name) !== undefined),
				),
			].sort();
			const listed =
				attributes.length > 0
					? `\n\nAttributes: ${attributes.map((a) => `\`${a}\``).join(", ")}`
					: "";
			return `\`\`\`html\n<${tag}>\n\`\`\`\nLightning web component \`${module}\`${listed}`;
		}
		if (symbol.kind === "api") {
			const script = await readText(symbol.component);
			const found = script && apiDeclaration(script, symbol.span.offset);
			if (!found) {
				return undefined;
			}
			const code = `\`\`\`js\n${found.declaration}\n\`\`\``;
			return found.documentation ? `${code}\n${found.documentation}` : code;
		}
		return undefined;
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
	 * Uses of the symbol at an offset, without its declaration, together with the
	 * places that could not be decided.
	 */
	async references(
		path: string,
		text: string,
		offset: number,
		readText: (file: string) => Promise<string | undefined>,
	): Promise<ReferenceReport> {
		const file = normalizePath(path);
		const symbols = this.symbolsAt(file, text, offset);
		const names = new Set(symbols.map(nameOf));
		if (symbols.length === 0 || names.size > 1) {
			return { references: [], undecided: [], complete: false };
		}
		const [symbol] = symbols;
		if (symbol.kind === "named") {
			return this.namedReferences(symbols, file, text, readText);
		}
		if (symbol.kind === "api") {
			return this.apiReferences(symbol);
		}
		const references: Reference[] = this.lwcUses(symbols).map((span) => ({
			...span,
			certain: true,
			relation: "direct",
		}));
		references.push(...this.linkUses(symbols));
		const undecided: Span[] = [];
		if (symbol.kind === "component") {
			return { references, undecided, complete: true };
		}
		// Apex names objects in too many ways (types, SOQL, describes) to list.
		if (symbol.kind === "object") {
			return { references, undecided, complete: false };
		}

		const targets = new Set(symbols.map(keyOf));
		const { relations, complete } = this.relations(symbols);
		const name = nameOf(symbol);
		const outside = this.outsideTypes(symbols);
		for (const candidate of this.apex.filesMentioning(name)) {
			const source = candidate === file ? text : await readText(candidate);
			if (source === undefined) {
				continue;
			}
			const resolver = this.resolver(candidate, source);
			for (const { offset: at, token } of resolver.occurrences(name)) {
				const span = { file: candidate, offset: at, length: name.length };
				const resolved = resolver.resolveToken(token);
				const uses = resolved.references.flatMap((reference) =>
					this.toSymbol(reference),
				);
				if (uses.some((use) => isDeclaration(use, candidate, at))) {
					continue;
				}
				if (uses.length === 0) {
					// A call through a platform interface that the class implements.
					if (
						resolved.receiver &&
						outside.has(platformName(resolved.receiver.type))
					) {
						references.push({
							...span,
							certain: false,
							relation: "mayDispatch",
						});
						continue;
					}
					if (
						resolved.references.length === 0 &&
						resolver.isUndecided(token, symbol.kind === "type")
					) {
						undecided.push(span);
					}
					continue;
				}
				const related = uses.flatMap((use) => {
					const key = keyOf(use);
					if (targets.has(key)) {
						return ["direct" as const];
					}
					const relation = relations.get(key);
					return relation ? [relation] : [];
				});
				if (related.length === 0) {
					continue;
				}
				references.push({
					...span,
					certain: related.length === uses.length,
					relation: related.includes("direct") ? "direct" : related[0],
				});
			}
		}
		return { references, undecided, complete };
	}

	/** Platform types through which an instance method may be called. */
	private outsideTypes(symbols: ReadonlyArray<Symbol_>): ReadonlySet<string> {
		const out = new Set<string>();
		for (const symbol of symbols) {
			if (
				symbol.kind === "member" &&
				symbol.member.kind === "method" &&
				!symbol.member.modifiers.includes("static") &&
				!symbol.member.modifiers.includes("private")
			) {
				for (const type of this.apex.ancestors(symbol.owner).outside) {
					out.add(type);
				}
			}
		}
		return out;
	}

	/** Other declarations whose calls can reach the symbols, or the reverse. */
	private relations(symbols: ReadonlyArray<Symbol_>): {
		readonly relations: ReadonlyMap<string, Relation>;
		readonly complete: boolean;
	} {
		const relations = new Map<string, Relation>();
		let complete = true;
		for (const symbol of symbols) {
			if (symbol.kind !== "member") {
				continue;
			}
			const family = this.apex.overrideFamily(symbol);
			if (!family.complete) {
				complete = false;
			}
			for (const { owner, member } of family.members) {
				if (member === symbol.member) {
					continue;
				}
				const below = this.apex.isSubtype(owner, symbol.owner) === true;
				const above = this.apex.isSubtype(symbol.owner, owner) === true;
				// Neither: a sibling that shares a base, whose calls never arrive here.
				if (!below && !above) {
					continue;
				}
				relations.set(
					keyOf({ kind: "member", owner, member }),
					above ? "mayDispatch" : "override",
				);
			}
		}
		return { relations, complete };
	}

	/** Imports and template tags of the component whose main script this is. */
	componentUses(path: string): Reference[] {
		const symbol: Symbol_ = { kind: "component", file: normalizePath(path) };
		return [
			...this.lwcUses([symbol]).map((span) => ({
				...span,
				certain: true,
				relation: "direct" as const,
			})),
			...this.linkUses([symbol]),
		];
	}

	/** Components of each project, listed once per question. */
	/** The `@api` member an attribute of a component's tag sets. */
	private apiOf(
		module: string,
		attribute: string,
		project: SalesforceProject,
	): Symbol_[] {
		const property = propertyOfAttribute(attribute);
		const component = this.lwc.components(project).get(module);
		if (property === undefined || component === undefined) {
			return [];
		}
		return (this.lwc.entry(component)?.api ?? [])
			.filter((api) => api.name === property)
			.map((api) => ({
				kind: "api",
				span: { file: component, offset: api.offset, length: api.length },
				name: api.name,
				component,
			}));
	}

	/**
	 * Attributes that set an `@api` member, in every template that uses the
	 * component. Never complete: scripts and tests may set it too, and a spread
	 * may set it without naming it, which is undecided.
	 */
	private apiReferences(
		symbol: Extract<Symbol_, { kind: "api" }>,
	): ReferenceReport {
		const references: Reference[] = [];
		const undecided: Span[] = [];
		const components = this.componentsByProject();
		for (const [file, tags] of this.lwc.templates()) {
			const project = this.model.projectOf(file);
			if (!project) {
				continue;
			}
			for (const tag of tags) {
				if (components(project).get(tag.module) !== symbol.component) {
					continue;
				}
				for (const { name, offset } of tag.attributes) {
					const span = { file, offset, length: name.length };
					if (propertyOfAttribute(name) === symbol.name) {
						references.push({ ...span, certain: true, relation: "direct" });
					} else if (name === "lwc:spread") {
						undecided.push(span);
					}
				}
			}
		}
		return { references, undecided, complete: false };
	}

	private componentsByProject() {
		const known = new Map<SalesforceProject, ReadonlyMap<string, string>>();
		return (project: SalesforceProject) => {
			const found = known.get(project) ?? this.lwc.components(project);
			known.set(project, found);
			return found;
		};
	}

	/** Uses in metadata, markup and tests. */
	private linkUses(symbols: ReadonlyArray<Symbol_>): Reference[] {
		const out = new Map<string, Reference>();
		const components = this.componentsByProject();
		const add = (
			target: string,
			owner: SalesforceProject | undefined,
			certain = true,
			accepts: (file: string) => boolean = () => true,
		) => {
			for (const use of this.links.usesOf(target)) {
				const project = this.model.projectOf(use.file);
				// Names without a prefix belong to the namespace they are written in.
				if (project?.namespace !== owner?.namespace || !accepts(use.file)) {
					continue;
				}
				const key = `${use.file}\0${use.offset}`;
				const known = out.get(key);
				if (known?.certain) {
					continue;
				}
				out.set(key, {
					file: use.file,
					offset: use.offset,
					length: use.length,
					certain: certain && use.certain,
					relation: "direct",
				});
			}
		};
		for (const symbol of symbols) {
			const file = spanOf(symbol).file;
			const project = this.model.projectOf(file);
			const prefixes = project?.namespace
				? ["", `${project.namespace}__`]
				: [""];
			if (symbol.kind === "component") {
				const name = /\/lwc\/([^/]+)\//.exec(file)?.[1];
				if (name) {
					for (const module of [`c/${name}`, `${project?.namespace}/${name}`]) {
						add(
							`component:${module}`,
							project,
							true,
							(use) =>
								components(
									this.model.projectOf(use) ?? project ?? NO_PROJECT,
								).get(module.replace(/^[^/]+/, "c")) === file,
						);
					}
				}
			} else if (symbol.kind === "type") {
				if (symbol.owner.type.outer === undefined) {
					for (const prefix of prefixes) {
						add(`class:${prefix}${symbol.owner.type.name}`, project);
					}
				}
			} else if (symbol.kind === "member") {
				const { owner, member } = symbol;
				if (member.kind !== "method" || owner.type.outer !== undefined) {
					continue;
				}
				add(`method:${owner.type.name}.${member.name}`, project);
				const annotated = (pattern: RegExp) =>
					member.annotations.some(({ name }) => pattern.test(name));
				// A flow names the class, and a class has one invocable method.
				if (annotated(/^invocablemethod$/i)) {
					add(`class:${owner.type.name}`, project, true, (use) =>
						/\.flow(?:-meta\.xml)?$/.test(use),
					);
				}
				if (annotated(/^auraenabled$/i)) {
					add(`method:*.${member.name}`, project, false, (use) =>
						this.auraController(use, owner.type.name),
					);
				}
			} else if (symbol.kind === "field") {
				const object =
					/\/objects\/([^/]+)\//.exec(file)?.[1] ??
					/([^/]+)\.cls$/.exec(file)?.[1];
				for (const prefix of prefixes) {
					for (const objectPrefix of prefixes) {
						add(
							`field:${objectPrefix}${object}.${prefix}${symbol.name}`,
							project,
						);
					}
				}
				add(`field:*.${symbol.name}`, project, false);
			} else if (symbol.kind === "object") {
				for (const prefix of prefixes) {
					add(`object:${prefix}${symbol.name}`, project);
				}
			}
		}
		return [...out.values()];
	}

	/** Whether an Aura script belongs to a bundle with this Apex controller. */
	private auraController(script: string, className: string): boolean {
		const bundle = script.replace(/\/[^/]+$/, "/");
		return this.links
			.usesOf(`class:${className}`)
			.some((use) => use.file.startsWith(bundle));
	}

	/** Definitions a use names, from where it is written. */
	private namedOf(use: NamedUse, file: string): Symbol_[] {
		return this.named
			.resolve(use.kind, use.namespace, use.name, file)
			.map(namedSymbol);
	}

	/** `Label` in Apex is the platform's unless the workspace declares a type of that name. */
	private labelIsPlatform(file: string): boolean {
		return this.apex.resolveType("Label", file).length === 0;
	}

	/** Uses of labels, permissions, resources and channels. */
	private async namedReferences(
		symbols: ReadonlyArray<Symbol_>,
		file: string,
		text: string,
		readText: (file: string) => Promise<string | undefined>,
	): Promise<ReferenceReport> {
		const targets = new Set(symbols.map(keyOf));
		const definitions = symbols.flatMap((s) =>
			s.kind === "named" ? [s.definition] : [],
		);
		const [{ kind, name }] = definitions;
		const means = (use: NamedUse, from: string) =>
			this.named
				.resolve(use.kind, use.namespace, use.name, from)
				.some((d) => targets.has(keyOf(namedSymbol(d))));
		const out = new Map<string, Reference>();
		const add = (span: Span, certain: boolean) => {
			const key = `${span.file}\0${span.offset}`;
			if (out.get(key)?.certain) {
				return;
			}
			out.set(key, { ...span, certain, relation: "direct" });
		};
		for (const use of this.lwc.uses((module, project) => {
			const named = namedModule(module);
			return (
				named !== undefined &&
				means(
					{ ...named, offset: 0, length: 0, certain: true },
					`${project.root}/_`,
				)
			);
		})) {
			const at = namedModule(
				(await readText(use.file))?.slice(
					use.offset,
					use.offset + use.length,
				) ?? "",
			)?.at;
			add(
				at === undefined
					? use
					: {
							file: use.file,
							offset: use.offset + at,
							length: use.length - at,
						},
				true,
			);
		}
		const namespaces = new Set([
			"",
			"c",
			...definitions.map((d) => d.project.namespace.toLowerCase()),
		]);
		for (const namespace of namespaces) {
			for (const use of this.links.usesOf(
				`${kind}:${namespace}.${name.toLowerCase()}`,
			)) {
				if (
					means(
						{
							kind,
							...(namespace ? { namespace } : {}),
							name,
							offset: 0,
							length: 0,
							certain: true,
						},
						use.file,
					)
				) {
					add(use, use.certain);
				}
			}
		}
		const undecided: Span[] = [];
		let complete = kind === "label" || kind === "channel";
		if (kind === "label") {
			const scanned = new Set<string>();
			for (const candidate of [
				...this.apex.filesMentioning(name),
				...this.apex.filesMentioning("Label"),
			]) {
				if (scanned.has(candidate) || !this.labelIsPlatform(candidate)) {
					continue;
				}
				scanned.add(candidate);
				const source = candidate === file ? text : await readText(candidate);
				if (source === undefined) {
					continue;
				}
				const { uses, dynamic } = labelUsesInApex(source);
				for (const use of uses) {
					if (
						use.name.toLowerCase() === name.toLowerCase() &&
						means(use, candidate)
					) {
						add(
							{ file: candidate, offset: use.offset, length: use.length },
							use.certain,
						);
					}
				}
				for (const at of dynamic) {
					undecided.push({
						file: candidate,
						offset: at,
						length: "Label".length,
					});
					complete = false;
				}
			}
		}
		return { references: [...out.values()], undecided, complete };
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
		if (namedKindOf(file) !== undefined) {
			// The text asked about may be unsaved.
			const index = new NamedIndex(this.model);
			index.update(file, text);
			return index.at(file, offset).map(namedSymbol);
		}
		if (isDescribeFile(file)) {
			return this.fieldSymbolsIn(file, offset);
		}
		if (isApexFile(file)) {
			const query = soqlAt(text, offset);
			if (query) {
				return this.soqlSymbols(query, file);
			}
			const found = this.resolver(file, text)
				.at(offset)
				.references.flatMap((reference) => this.toSymbol(reference));
			if (found.length > 0 || !this.labelIsPlatform(file)) {
				return found;
			}
			const use = labelUsesInApex(text).uses.find((u) => covers(u, offset));
			return use ? this.namedOf(use, file) : [];
		}
		const project = this.model.projectOf(file);
		if (!project) {
			return [];
		}
		const named = namedUsesInMarkup(text).find((u) => covers(u, offset));
		// A formula of a field names labels too.
		if (named) {
			return this.namedOf(named, file);
		}
		const linked = this.linkSymbols(file, text, offset, project);
		if (linked) {
			return linked;
		}
		const objectName = /\/objects\/([^/]+)\/\1\.object(?:-meta\.xml)?$/.exec(
			file,
		)?.[1];
		if (objectName !== undefined) {
			const view = this.sobjects.object(objectName, file);
			return view?.file === file
				? [{ kind: "object", file, name: view.name }]
				: [];
		}
		if (isSObjectFile(file)) {
			return this.fieldSymbolsIn(file, offset);
		}
		if (!isLwcFile(file)) {
			// A module name in a string, as Jest tests mock them.
			const quoted = moduleStringAt(text, offset);
			return quoted ? this.module(quoted, project) : [];
		}
		// Facts of the text asked about, which may be unsaved.
		const index = new LwcIndex(this.model);
		index.update(file, text);
		const { imports = [], tags = [] } = index.entry(file) ?? {};
		const within = (at: { offset: number }, length: number) =>
			at.offset <= offset && offset <= at.offset + length;
		for (const tag of tags) {
			if (within(tag, tag.length)) {
				return this.module(tag.module, project);
			}
			for (const attribute of tag.attributes) {
				if (within(attribute, attribute.name.length)) {
					return this.apiOf(tag.module, attribute.name, project);
				}
			}
		}
		const api = index.entry(file)?.api.find((a) => within(a, a.length));
		if (api) {
			return [
				{
					kind: "api",
					span: { file, offset: api.offset, length: api.length },
					name: api.name,
					component: file,
				},
			];
		}
		const found = importAt(imports, text, offset);
		return found ? this.module(found.module, project) : [];
	}

	/**
	 * What a name in metadata or markup stands for, where its format says so
	 * (a controller, an Apex action, a record's field). Undefined when no such
	 * name is at the offset; names a format leaves open, such as formula
	 * operands, are not followed.
	 */
	private linkSymbols(
		file: string,
		text: string,
		offset: number,
		project: SalesforceProject,
	): Symbol_[] | undefined {
		if (metadataKind(file) === undefined) {
			return undefined;
		}
		const link = metadataLinks(file, text).find(
			(l) => l.certain && l.offset <= offset && offset <= l.offset + l.length,
		);
		if (!link) {
			return undefined;
		}
		const colon = link.target.indexOf(":");
		const kind = link.target.slice(0, colon);
		const name = link.target.slice(colon + 1);
		const types = (reference: string) =>
			this.apex
				.resolveType(reference, file)
				.filter((owner) => owner.type.outer === undefined);
		const dot = name.lastIndexOf(".");
		switch (kind) {
			case "class":
				return types(name).map((owner) => ({ kind: "type", owner }));
			case "method":
				return types(name.slice(0, dot)).flatMap((owner) =>
					this.apex
						.resolveMember(owner, name.slice(dot + 1))
						.filter(({ member }) => member.kind === "method")
						.map(
							(found): Symbol_ => ({
								kind: "member",
								owner: found.owner,
								member: found.member,
							}),
						),
				);
			case "field": {
				const separator = name.indexOf(".");
				const object = name.slice(0, separator);
				if (object === "*") {
					return [];
				}
				const found = this.sobjects.field(
					object,
					name.slice(separator + 1),
					file,
				);
				if (!found) {
					return [];
				}
				// Names without a prefix belong to the namespace they are written in,
				// as for the uses of a field.
				const owner = this.model.projectOf(found.file)?.namespace ?? "";
				const prefixed =
					owner !== "" && object.startsWith(`${owner.toLowerCase()}__`);
				return owner === project.namespace || prefixed
					? [fieldSymbol(found)]
					: [];
			}
			case "object": {
				const view = this.sobjects.object(name, file);
				if (!view?.file) {
					return [];
				}
				const owner = this.model.projectOf(view.file)?.namespace ?? "";
				const prefixed =
					owner !== "" && name.startsWith(`${owner.toLowerCase()}__`);
				return owner === project.namespace || prefixed
					? [{ kind: "object", file: view.file, name: view.name }]
					: [];
			}
			case "component": {
				const [namespace, component] = name.split("/");
				if (
					namespace !== "c" &&
					namespace !== project.namespace.toLowerCase()
				) {
					return [];
				}
				for (const [module, target] of this.lwc.components(project)) {
					if (module.toLowerCase() === `c/${component}`) {
						return [{ kind: "component", file: target }];
					}
				}
				return [];
			}
			default:
				// Labels and the like are read as named uses.
				return undefined;
		}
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
		const named = namedModule(module);
		if (named) {
			return this.named
				.resolve(named.kind, named.namespace, named.name, `${project.root}/_`)
				.map(namedSymbol);
		}
		if (module.startsWith(SCHEMA_MODULE)) {
			return this.schema(module.slice(SCHEMA_MODULE.length), project);
		}
		const file = this.lwc.components(project).get(module);
		return file ? [{ kind: "component", file }] : [];
	}

	/** `Object`, `Object.Field` or `Object.Parent__r.Field`. */
	private schema(path: string, project: SalesforceProject): Symbol_[] {
		const [object, ...fields] = path.split(".");
		const from = `${project.root}/_`;
		if (fields.length === 0) {
			const view = this.sobjects.object(object, from);
			return view?.file
				? [{ kind: "object", file: view.file, name: view.name }]
				: [];
		}
		let current = object;
		for (const [i, name] of fields.entries()) {
			const field = this.sobjects.field(current, name, from);
			if (!field) {
				return [];
			}
			if (i === fields.length - 1) {
				return [fieldSymbol(field)];
			}
			current = this.sobjects.target(field, from);
		}
		return [];
	}

	/**
	 * A name in inline SOQL: the queried object, a field along a path, or in
	 * a child subquery, the relationship's lookup and the child's fields.
	 */
	private soqlSymbols(place: SoqlPlace, file: string): Symbol_[] {
		if (place.kind === "other") {
			return [];
		}
		if (place.kind === "object") {
			const view = this.sobjects.object(place.object, file);
			return view?.file
				? [{ kind: "object", file: view.file, name: view.name }]
				: [];
		}
		if (place.kind === "relationship") {
			const child = this.sobjects.childRelationship(
				place.parent,
				place.relationship,
				file,
			);
			return child ? [fieldSymbol(child.field)] : [];
		}
		const found = this.soqlField(place, file);
		return found ? [fieldSymbol(found.field)] : [];
	}

	/** The field a name in a query's field list is, and the object it is on. */
	private soqlField(
		place: Extract<SoqlPlace, { kind: "field" }>,
		file: string,
	): { readonly object: string; readonly field: SObjectField } | undefined {
		let current = place.object;
		if (place.parent !== undefined) {
			const child = this.sobjects.childRelationship(
				place.parent,
				place.object,
				file,
			);
			if (!child) {
				return undefined;
			}
			current = child.object;
		}
		for (const [i, name] of place.path.entries()) {
			const field = this.sobjects.field(current, name, file);
			if (!field) {
				return undefined;
			}
			if (i === place.segment) {
				return { object: current, field };
			}
			current = this.sobjects.target(field, file);
		}
		return undefined;
	}

	/**
	 * Markdown for a label or a name in inline SOQL in Apex: a label's text,
	 * a field's type, what a child relationship holds. Undefined for anything
	 * else, which Apex's own tools describe.
	 */
	apexHover(path: string, text: string, offset: number): string | undefined {
		const file = normalizePath(path);
		if (!isApexFile(file)) {
			return undefined;
		}
		const place = soqlAt(text, offset);
		if (place) {
			if (place.kind === "other") {
				return undefined;
			}
			if (place.kind === "object") {
				const view = this.sobjects.object(place.object, file);
				return view?.file ? `\`${view.name}\`: object` : undefined;
			}
			if (place.kind === "relationship") {
				const child = this.sobjects.childRelationship(
					place.parent,
					place.relationship,
					file,
				);
				return child
					? `\`${place.relationship}\`: \`${child.object}\` records whose \`${child.field.name}\` is this \`${place.parent}\``
					: undefined;
			}
			const found = this.soqlField(place, file);
			return found
				? `\`${found.object}.${found.field.name}\`: ${fieldKind(found.field)}`
				: undefined;
		}
		const symbols = this.symbolsAt(file, text, offset);
		const [symbol] = symbols;
		if (
			symbols.length !== 1 ||
			symbol.kind !== "named" ||
			symbol.definition.kind !== "label"
		) {
			return undefined;
		}
		const code = `\`\`\`apex\nString Label.${symbol.definition.name}\n\`\`\``;
		const { value } = symbol.definition;
		return value === undefined ? code : `${code}\n${value}`;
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
		if (symbol.kind === "component") {
			const components = this.componentsByProject();
			return this.lwc.uses(
				(module, project) => components(project).get(module) === symbol.file,
			);
		}
		if (symbol.kind === "member" && symbol.member.kind === "method") {
			const keys = new Set(symbols.map(keyOf));
			const modules = new Map<SalesforceProject, Set<string>>();
			for (const project of this.model.projects) {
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
			}
			return this.lwc.uses(
				(module, project) =>
					modules.get(project)?.has(module.toLowerCase()) === true,
			);
		}
		if (symbol.kind !== "field" && symbol.kind !== "object") {
			return [];
		}
		return this.lwc.uses(
			(module, project) =>
				module.startsWith(SCHEMA_MODULE) &&
				this.module(module, project).some(
					(use) => keyOf(use) === keyOf(symbol),
				),
		);
	}
}

const namedSymbol = (definition: IndexedNamed): Symbol_ => ({
	kind: "named",
	definition,
});

const covers = (use: { offset: number; length: number }, offset: number) =>
	use.offset <= offset && offset <= use.offset + use.length;

export type { NamedKind };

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
		case "object":
			return { file: symbol.file, offset: 0, length: 0 };
		case "field":
		case "api":
			return symbol.span;
		case "named": {
			const { file, offset, length } = symbol.definition;
			return { file, offset, length };
		}
	}
}

const nameOf = (symbol: Symbol_): string => {
	if (symbol.kind === "type") {
		return symbol.owner.type.name;
	}
	if (symbol.kind === "member") {
		return symbol.member.name;
	}
	if (symbol.kind === "named") {
		return symbol.definition.name;
	}
	return symbol.kind === "field" ||
		symbol.kind === "api" ||
		symbol.kind === "object"
		? symbol.name
		: symbol.file;
};

function keyOf(symbol: Symbol_): string {
	const { file, offset } = spanOf(symbol);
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
	for (const item of imports) {
		if (item.offset <= offset && offset <= item.offset + item.module.length) {
			return item;
		}
	}
	// `object.load` is a property that merely shares the binding's name.
	const before = text.slice(Math.max(0, offset - 100), offset);
	if (/\.\s*[\w$]*$/.test(before)) {
		return undefined;
	}
	const word = wordAt(text, offset);
	return imports.find((item) => item.local === word);
}

/** A `@salesforce/...` or `c/...` module name in quotes around an offset. */
function moduleStringAt(text: string, offset: number): string | undefined {
	const start = Math.max(0, offset - 200);
	for (const m of text
		.slice(start, offset + 200)
		.matchAll(/(["'])((?:@salesforce|c)\/[^"'\n]+)\1/g)) {
		const from = start + m.index + 1;
		if (from <= offset && offset <= from + m[2].length) {
			return m[2];
		}
	}
	return undefined;
}

function wordAt(text: string, offset: number): string {
	const before = /[\w$]*$/.exec(text.slice(Math.max(0, offset - 100), offset));
	const after = /^[\w$]*/.exec(text.slice(offset, offset + 100));
	return `${before?.[0] ?? ""}${after?.[0] ?? ""}`;
}
