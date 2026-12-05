import { type ApexIndex, platformName } from "../index/apex-index";
import { propertyOfAttribute } from "../lwc/facts";
import type { LinkIndex } from "../metadata/link-index";
import {
	type LinkTarget,
	linkTarget,
	qualifiedTarget,
	UNKNOWN_OWNER,
} from "../metadata/link-target";
import { labelUsesInApex, type NamedUse, namedModule } from "../metadata/named";
import { importableMethods, SCHEMA_MODULE } from "../typings/generate";
import type { SalesforceProject } from "../workspace/model";
import {
	createResolver,
	labelIsPlatform,
	moduleSymbols,
	symbolsAt,
	toSymbol,
} from "./resolution";
import {
	isDeclaration,
	keyOf,
	namedSymbol,
	nameOf,
	type SemanticSymbol,
	spanOf,
} from "./symbols";
import type {
	ReadText,
	Reference,
	ReferenceReport,
	Relation,
	Span,
	WorkspaceIndexes,
} from "./types";

/** Stands in where a file has no project, and so no components. */
const NO_PROJECT: SalesforceProject = {
	root: "",
	namespace: "",
	units: [],
	problems: [],
};

/** Answers `SemanticWorkspace.references` for a normalised path. */
export async function referencesAt(
	indexes: WorkspaceIndexes,
	file: string,
	text: string,
	offset: number,
	readText: ReadText,
): Promise<ReferenceReport> {
	const { apex, sobjects } = indexes;
	const symbols = symbolsAt(indexes, file, text, offset);
	const names = new Set(symbols.map(nameOf));
	if (symbols.length === 0 || names.size > 1) {
		return { references: [], undecided: [], complete: false };
	}

	const [symbol] = symbols;
	if (symbol.kind === "named") {
		return namedReferences(indexes, symbols, file, text, readText);
	}

	if (symbol.kind === "api") {
		return apiReferences(indexes, symbol);
	}

	const references: Reference[] = lwcUses(indexes, symbols).map((span) => ({
		...span,
		certain: true,
		relation: "direct",
	}));
	references.push(...linkUses(indexes, symbols));
	const undecided: Span[] = [];
	if (symbol.kind === "component") {
		return { references, undecided, complete: true };
	}

	// Apex names objects in too many ways (types, SOQL, describes) to list.
	if (symbol.kind === "object") {
		return { references, undecided, complete: false };
	}

	const targets = new Set(symbols.map(keyOf));
	const { relations, complete } = relationsOf(apex, symbols);
	const name = nameOf(symbol);
	const platformTypes = outsideTypes(apex, symbols);
	for (const candidate of apex.filesMentioning(name)) {
		const source = candidate === file ? text : await readText(candidate);
		if (source === undefined) {
			continue;
		}

		const resolver = createResolver(indexes, candidate, source);
		for (const { offset: occurrence, token } of resolver.occurrences(name)) {
			const span = {
				file: candidate,
				offset: occurrence,
				length: name.length,
			};
			const resolved = resolver.resolveToken(token);
			const uses = resolved.references.flatMap((reference) =>
				toSymbol(sobjects, reference),
			);
			if (uses.some((use) => isDeclaration(use, candidate, occurrence))) {
				continue;
			}

			if (uses.length === 0) {
				// A call through a platform interface that the class implements.
				if (
					resolved.receiver &&
					platformTypes.has(platformName(resolved.receiver.type))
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

			// How each declaration this use fits relates to the symbol, if at all.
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

/** Answers `SemanticWorkspace.componentUses` for a normalised path. */
export function componentUses(
	indexes: WorkspaceIndexes,
	file: string,
): Reference[] {
	const symbol: SemanticSymbol = { kind: "component", file };
	return [
		...lwcUses(indexes, [symbol]).map((span) => ({
			...span,
			certain: true,
			relation: "direct" as const,
		})),
		...linkUses(indexes, [symbol]),
	];
}

/** Platform types through which an instance method may be called. */
function outsideTypes(
	apex: ApexIndex,
	symbols: ReadonlyArray<SemanticSymbol>,
): ReadonlySet<string> {
	const types = new Set<string>();
	for (const symbol of symbols) {
		if (
			symbol.kind === "member" &&
			symbol.member.kind === "method" &&
			!symbol.member.modifiers.includes("static") &&
			!symbol.member.modifiers.includes("private")
		) {
			for (const type of apex.ancestors(symbol.owner).outside) {
				types.add(type);
			}
		}
	}

	return types;
}

/**
 * Other declarations whose calls can reach the symbols, or the reverse, by
 * key: a supertype's method may dispatch to the symbol, and a subtype's
 * overrides it. Incomplete when a family reaches outside the workspace.
 */
function relationsOf(
	apex: ApexIndex,
	symbols: ReadonlyArray<SemanticSymbol>,
): {
	readonly relations: ReadonlyMap<string, Relation>;
	readonly complete: boolean;
} {
	const relations = new Map<string, Relation>();
	let complete = true;
	for (const symbol of symbols) {
		if (symbol.kind !== "member") {
			continue;
		}

		const family = apex.overrideFamily(symbol);
		if (!family.complete) {
			complete = false;
		}

		for (const { owner, member } of family.members) {
			if (member === symbol.member) {
				continue;
			}

			const isBelow = apex.isSubtype(owner, symbol.owner) === true;
			const isAbove = apex.isSubtype(symbol.owner, owner) === true;
			// Neither: a sibling that shares a base, whose calls never arrive here.
			if (!isBelow && !isAbove) {
				continue;
			}

			relations.set(
				keyOf({ kind: "member", owner, member }),
				isAbove ? "mayDispatch" : "override",
			);
		}
	}

	return { relations, complete };
}

/**
 * Attributes that set an `@api` member, in every template that uses the
 * component. Never complete: scripts and tests may set it too, and a spread
 * may set it without naming it, which is undecided.
 */
function apiReferences(
	indexes: WorkspaceIndexes,
	symbol: Extract<SemanticSymbol, { kind: "api" }>,
): ReferenceReport {
	const references: Reference[] = [];
	const undecided: Span[] = [];
	const componentsOf = componentsByProject(indexes);
	for (const [file, tags] of indexes.lwc.templates()) {
		const project = indexes.model.projectOf(file);
		if (!project) {
			continue;
		}

		for (const tag of tags) {
			if (componentsOf(project).get(tag.module) !== symbol.component) {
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

/**
 * Components of each project, listed once per question: the lookup it
 * returns computes a project's components on first use and keeps them.
 */
function componentsByProject({ lwc }: WorkspaceIndexes) {
	const cachedComponents = new Map<
		SalesforceProject,
		ReadonlyMap<string, string>
	>();
	return (project: SalesforceProject) => {
		const components = cachedComponents.get(project) ?? lwc.components(project);
		cachedComponents.set(project, components);
		return components;
	};
}

/**
 * Uses in metadata, markup and tests, read from the link index by target.
 * A target without a namespace prefix is looked up with and without the
 * project's prefix. A certain use is never replaced by an uncertain one.
 */
function linkUses(
	indexes: WorkspaceIndexes,
	symbols: ReadonlyArray<SemanticSymbol>,
): Reference[] {
	const { model, links } = indexes;
	const usesByPosition = new Map<string, Reference>();
	const componentsOf = componentsByProject(indexes);
	const addUsesOf = (
		target: LinkTarget,
		owner: SalesforceProject | undefined,
		certain = true,
		accepts: (file: string) => boolean = () => true,
	) => {
		for (const use of links.usesOf(target)) {
			const project = model.projectOf(use.file);
			// Names without a prefix belong to the namespace they are written in.
			if (project?.namespace !== owner?.namespace || !accepts(use.file)) {
				continue;
			}

			const key = `${use.file}\0${use.offset}`;
			const existing = usesByPosition.get(key);
			if (existing?.certain) {
				continue;
			}

			usesByPosition.set(key, {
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
		const project = model.projectOf(file);
		const prefixes = project?.namespace ? ["", `${project.namespace}__`] : [""];
		if (symbol.kind === "component") {
			const name = /\/lwc\/([^/]+)\//.exec(file)?.[1];
			if (name) {
				for (const module of [`c/${name}`, `${project?.namespace}/${name}`]) {
					addUsesOf(
						linkTarget("component", module),
						project,
						true,
						// The module, read as `c/`, names this component where it is used.
						(use) =>
							componentsOf(model.projectOf(use) ?? project ?? NO_PROJECT).get(
								module.replace(/^[^/]+/, "c"),
							) === file,
					);
				}
			}
		} else if (symbol.kind === "type") {
			if (symbol.owner.type.outer === undefined) {
				for (const prefix of prefixes) {
					addUsesOf(
						linkTarget("class", `${prefix}${symbol.owner.type.name}`),
						project,
					);
				}
			}
		} else if (symbol.kind === "member") {
			const { owner, member } = symbol;
			if (member.kind !== "method" || owner.type.outer !== undefined) {
				continue;
			}

			addUsesOf(
				qualifiedTarget("method", owner.type.name, member.name),
				project,
			);
			const hasAnnotation = (pattern: RegExp) =>
				member.annotations.some(({ name }) => pattern.test(name));
			// A flow names the class, and a class has one invocable method.
			if (hasAnnotation(/^invocablemethod$/i)) {
				addUsesOf(linkTarget("class", owner.type.name), project, true, (use) =>
					/\.flow(?:-meta\.xml)?$/.test(use),
				);
			}

			// Aura names a method without its class; its bundle's controller decides.
			if (hasAnnotation(/^auraenabled$/i)) {
				addUsesOf(
					qualifiedTarget("method", UNKNOWN_OWNER, member.name),
					project,
					false,
					(use) => isAuraControllerOf(links, use, owner.type.name),
				);
			}
		} else if (symbol.kind === "field") {
			const object =
				/\/objects\/([^/]+)\//.exec(file)?.[1] ??
				/([^/]+)\.cls$/.exec(file)?.[1];
			for (const prefix of prefixes) {
				for (const objectPrefix of prefixes) {
					addUsesOf(
						qualifiedTarget(
							"field",
							`${objectPrefix}${object}`,
							`${prefix}${symbol.name}`,
						),
						project,
					);
				}
			}

			// A field named without its object may be this one.
			addUsesOf(
				qualifiedTarget("field", UNKNOWN_OWNER, symbol.name),
				project,
				false,
			);
		} else if (symbol.kind === "object") {
			for (const prefix of prefixes) {
				addUsesOf(linkTarget("object", `${prefix}${symbol.name}`), project);
			}
		}
	}

	return [...usesByPosition.values()];
}

/** Whether an Aura script belongs to a bundle with this Apex controller. */
function isAuraControllerOf(
	links: LinkIndex,
	script: string,
	className: string,
): boolean {
	const bundleFolder = script.replace(/\/[^/]+$/, "/");
	return links
		.usesOf(linkTarget("class", className))
		.some((use) => use.file.startsWith(bundleFolder));
}

/**
 * Uses of labels, permissions, resources and channels: imports in
 * components, names in metadata and, for labels, `Label.Name` in Apex. Only
 * labels and channels can be complete; a label is not when Apex reads one
 * by a computed name.
 */
async function namedReferences(
	{ apex, lwc, links, named }: WorkspaceIndexes,
	symbols: ReadonlyArray<SemanticSymbol>,
	file: string,
	text: string,
	readText: ReadText,
): Promise<ReferenceReport> {
	const targets = new Set(symbols.map(keyOf));
	const definitions = symbols.flatMap((symbol) =>
		symbol.kind === "named" ? [symbol.definition] : [],
	);
	const [{ kind, name }] = definitions;
	const isTargetUse = (use: NamedUse, from: string) =>
		named
			.resolve(use.kind, use.namespace, use.name, from)
			.some((definition) => targets.has(keyOf(namedSymbol(definition))));
	const referencesByPosition = new Map<string, Reference>();
	const addReference = (span: Span, certain: boolean) => {
		const key = `${span.file}\0${span.offset}`;
		if (referencesByPosition.get(key)?.certain) {
			return;
		}

		referencesByPosition.set(key, { ...span, certain, relation: "direct" });
	};

	// A module is resolved as from a file at the root of its importer's project.
	const importsTarget = (module: string, project: SalesforceProject) => {
		const namedImport = namedModule(module);
		return (
			namedImport !== undefined &&
			isTargetUse(
				{ ...namedImport, offset: 0, length: 0, certain: true },
				`${project.root}/_`,
			)
		);
	};
	for (const use of lwc.uses(importsTarget)) {
		// Where the name starts within the module, so the reference covers it alone.
		const nameStart = namedModule(
			(await readText(use.file))?.slice(use.offset, use.offset + use.length) ??
				"",
		)?.at;
		const span =
			nameStart === undefined
				? use
				: {
						file: use.file,
						offset: use.offset + nameStart,
						length: use.length - nameStart,
					};
		addReference(span, true);
	}

	// Metadata names a definition with or without its namespace.
	const namespaces = new Set([
		"",
		"c",
		...definitions.map((definition) =>
			definition.project.namespace.toLowerCase(),
		),
	]);
	for (const namespace of namespaces) {
		for (const use of links.usesOf(
			qualifiedTarget(kind, namespace, name.toLowerCase()),
		)) {
			if (
				isTargetUse(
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
				addReference(use, use.certain);
			}
		}
	}

	const undecided: Span[] = [];
	let complete = kind === "label" || kind === "channel";
	if (kind === "label") {
		const scanned = new Set<string>();
		// Files that name the label, and those that may read one by a computed name.
		for (const candidate of [
			...apex.filesMentioning(name),
			...apex.filesMentioning("Label"),
		]) {
			if (scanned.has(candidate) || !labelIsPlatform(apex, candidate)) {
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
					isTargetUse(use, candidate)
				) {
					addReference(
						{ file: candidate, offset: use.offset, length: use.length },
						use.certain,
					);
				}
			}

			// A label read by a computed name may be this one.
			for (const dynamicOffset of dynamic) {
				undecided.push({
					file: candidate,
					offset: dynamicOffset,
					length: "Label".length,
				});
				complete = false;
			}
		}
	}

	return {
		references: [...referencesByPosition.values()],
		undecided,
		complete,
	};
}

/**
 * Imports and template tags in components that name the first symbol's
 * declaration: a component, any of the symbols' Apex methods, or an object
 * or field through `@salesforce/schema`. Empty for anything else.
 */
function lwcUses(
	indexes: WorkspaceIndexes,
	symbols: ReadonlyArray<SemanticSymbol>,
): Span[] {
	const { model, apex, lwc } = indexes;
	const [symbol] = symbols;
	if (symbol.kind === "component") {
		const componentsOf = componentsByProject(indexes);
		return lwc.uses(
			(module, project) => componentsOf(project).get(module) === symbol.file,
		);
	}

	if (symbol.kind === "member" && symbol.member.kind === "method") {
		const keys = new Set(symbols.map(keyOf));
		// Lower-case modules of the methods, by the project that imports them.
		const modulesByProject = new Map<SalesforceProject, Set<string>>();
		for (const project of model.projects) {
			modulesByProject.set(
				project,
				new Set(
					importableMethods(apex, project)
						.filter(({ indexed: owner, method: member }) =>
							keys.has(keyOf({ kind: "member", owner, member })),
						)
						.map(({ module }) => module.toLowerCase()),
				),
			);
		}

		return lwc.uses(
			(module, project) =>
				modulesByProject.get(project)?.has(module.toLowerCase()) === true,
		);
	}

	if (symbol.kind !== "field" && symbol.kind !== "object") {
		return [];
	}

	return lwc.uses(
		(module, project) =>
			module.startsWith(SCHEMA_MODULE) &&
			moduleSymbols(indexes, module, project).some(
				(use) => keyOf(use) === keyOf(symbol),
			),
	);
}
