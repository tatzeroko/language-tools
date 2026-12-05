import { Kind, type Tokens, tokenize } from "../apex/lexer";
import type { Position } from "../apex/position";

/**
 * Metadata that components and code name by API name and that has no fields:
 * custom labels, custom permissions, static resources and message channels.
 */
export type NamedKind = "label" | "customPermission" | "resource" | "channel";

/** A definition: one label of a labels file, or the file of the others. */
export type NamedDefinition = {
	readonly kind: NamedKind;
	readonly name: string;
	/** Offset of the name in the file; 0 when the file name is the only name. */
	readonly offset: number;
	readonly length: number;
	/** Line and column of `offset`, for source maps. */
	readonly position: Position;
	/** The label's text in the default language. */
	readonly value?: string;
	/** A protected label is invisible outside its namespace. */
	readonly protected?: boolean;
};

/**
 * A use of a name. `namespace` is as written: `c` stands for the project's own,
 * and undefined means unqualified, which also means the project's own.
 */
export type NamedUse = {
	readonly kind: NamedKind;
	readonly namespace?: string;
	readonly name: string;
	/** Offset and length of the name alone, without the namespace. */
	readonly offset: number;
	readonly length: number;
	/** False when the syntax allows another reading. */
	readonly certain: boolean;
};

/** Path patterns of definition files and the kind each defines. */
const DEFINITION_FILES: ReadonlyArray<[RegExp, NamedKind]> = [
	[/\.labels-meta\.xml$/, "label"],
	[/\/labels\/([^/]+)\.label-meta\.xml$/, "label"],
	[
		/\/customPermissions\/([^/]+)\.customPermission-meta\.xml$/,
		"customPermission",
	],
	[/\/staticresources\/([^/]+)\.resource-meta\.xml$/, "resource"],
	[/\/messageChannels\/([^/]+)\.messageChannel-meta\.xml$/, "channel"],
];

/** Kind of definitions a file holds, or undefined. */
export function namedKindOf(path: string): NamedKind | undefined {
	return DEFINITION_FILES.find(([pattern]) => pattern.test(path))?.[1];
}

/** Definitions in a file. Never throws; tolerates half-written XML. */
export function namedDefinitions(
	path: string,
	text: string,
): NamedDefinition[] {
	return withPositions(text, definitionsIn(path, text));
}

/** A definition before its line and column are known. */
type Unplaced = Omit<NamedDefinition, "position">;

/** Positions of ascending offsets in one pass over the text. */
function withPositions(text: string, found: Unplaced[]): NamedDefinition[] {
	let line = 0;
	let lineStart = 0;
	return found.map((definition) => {
		for (;;) {
			const next = text.indexOf("\n", lineStart);
			if (next < 0 || next >= definition.offset) {
				break;
			}
			lineStart = next + 1;
			line++;
		}

		return {
			...definition,
			position: { line, column: definition.offset - lineStart },
		};
	});
}

/**
 * Definitions in a file, in ascending offset order. A labels file holds many;
 * any other definition file is one definition named after the file.
 */
function definitionsIn(path: string, text: string): Unplaced[] {
	const kind = namedKindOf(path);
	if (kind === undefined) {
		return [];
	}
	if (/\.labels-meta\.xml$/.test(path)) {
		return labelsIn(text);
	}

	const name = /\/([^/]+?)\.[A-Za-z]+-meta\.xml$/.exec(path)?.[1];
	if (!name) {
		return [];
	}
	if (kind !== "label") {
		return [{ kind, name, offset: 0, length: 0 }];
	}

	// A single-label file: point at its `<fullName>` when it has one.
	const fullName = /<fullName>\s*([^<\s]+)\s*<\/fullName>/.exec(text);
	return [
		{
			kind,
			name,
			offset: fullName ? fullName.index + fullName[0].indexOf(fullName[1]) : 0,
			length: fullName ? fullName[1].length : 0,
			...labelDetails(text),
		},
	];
}

/**
 * The labels of a `CustomLabels` file, one per `<labels>` block with a
 * `<fullName>`. Comments are blanked to spaces first, so offsets stay valid;
 * details are read from the original text of the block.
 */
function labelsIn(text: string): Unplaced[] {
	const labels: Unplaced[] = [];
	const uncommented = text.replace(/<!--[\s\S]*?(?:-->|$)/g, (comment) =>
		" ".repeat(comment.length),
	);

	for (const block of uncommented.matchAll(
		/<labels>([\s\S]*?)(?:<\/labels>|$)/g,
	)) {
		const body = block[1];
		const fullName = /<fullName>\s*([^<\s]+)\s*<\/fullName>/.exec(body);
		if (!fullName) {
			continue;
		}

		const nameOffset =
			block.index +
			"<labels>".length +
			fullName.index +
			fullName[0].indexOf(fullName[1]);
		labels.push({
			kind: "label",
			name: fullName[1],
			offset: nameOffset,
			length: fullName[1].length,
			...labelDetails(text.slice(block.index, block.index + block[0].length)),
		});
	}

	return labels;
}

/** The text and protection of one label; absent fields are left out. */
function labelDetails(xml: string): { value?: string; protected?: boolean } {
	const value = /<value>([\s\S]*?)<\/value>/.exec(xml)?.[1];
	const isProtected = /<protected>\s*true\s*<\/protected>/.test(xml);

	return {
		...(value !== undefined ? { value: decodeXml(value) } : {}),
		...(isProtected ? { protected: true } : {}),
	};
}

/** Decodes XML's five predefined entities; numeric references stay as written. */
const decodeXml = (value: string) =>
	value.replace(/&(lt|gt|amp|quot|apos);/g, (_, entity: string) => {
		if (entity === "lt") {
			return "<";
		}
		if (entity === "gt") {
			return ">";
		}
		if (entity === "amp") {
			return "&";
		}
		if (entity === "quot") {
			return '"';
		}
		return "'";
	});

/** Module prefixes of named metadata in components. */
const MODULE_PREFIXES: ReadonlyArray<[string, NamedKind]> = [
	["@salesforce/label/", "label"],
	["@salesforce/customPermission/", "customPermission"],
	["@salesforce/resourceUrl/", "resource"],
	["@salesforce/messageChannel/", "channel"],
];

/**
 * The named metadata an import refers to. Labels are `c.Name` or `ns.Name`;
 * the others are `Name` or `ns__Name`.
 */
export function namedModule(
	module: string,
):
	| { kind: NamedKind; namespace?: string; name: string; at: number }
	| undefined {
	for (const [prefix, kind] of MODULE_PREFIXES) {
		if (!module.startsWith(prefix)) {
			continue;
		}

		const rest = module.slice(prefix.length);
		if (kind === "label") {
			const match = /^(\w+)\.(\w+)$/.exec(rest);
			if (!match) {
				return undefined;
			}
			return {
				kind,
				namespace: match[1],
				name: match[2],
				at: prefix.length + match[1].length + 1,
			};
		}

		// A message channel's API name ends in `__c`, which is not a namespace.
		if (kind === "channel" && !rest.endsWith("__c")) {
			return undefined;
		}
		const qualifiedName = kind === "channel" ? rest.slice(0, -3) : rest;
		// A namespace is a prefix before the first `__`; names never contain one.
		const match = /^(?:([A-Za-z][A-Za-z0-9]*)__)?([A-Za-z]\w*)$/.exec(
			qualifiedName,
		);
		if (!match || match[2].includes("__")) {
			return undefined;
		}

		const [, namespace, name] = match;
		return {
			kind,
			...(namespace !== undefined ? { namespace } : {}),
			name,
			at: prefix.length + (namespace ? namespace.length + 2 : 0),
		};
	}

	return undefined;
}

/** Module name under which a project imports a definition. */
export function moduleOf(
	definition: { kind: NamedKind; name: string },
	namespace: string,
): string {
	const { kind, name } = definition;
	if (kind === "label") {
		return `@salesforce/label/${namespace || "c"}.${name}`;
	}

	const prefix = namespace ? `${namespace}__` : "";
	if (kind === "customPermission") {
		return `@salesforce/customPermission/${prefix}${name}`;
	}
	if (kind === "resource") {
		return `@salesforce/resourceUrl/${prefix}${name}`;
	}
	return `@salesforce/messageChannel/${prefix}${name}__c`;
}

/**
 * `$Label.Name` (Visualforce, flows, formulas), `$Label.c.Name` and
 * `$Label.ns.Name` (Aura), `$Resource.Name`, and `$Permission.Name`.
 */
export function namedUsesInMarkup(text: string): NamedUse[] {
	const uses: NamedUse[] = [];
	for (const match of text.matchAll(
		/\$(Label|Resource|Permission)\.(?:(\w+)\.)?(\w+)\b/g,
	)) {
		const [whole, globalVariable, namespace, name] = match;
		let kind: NamedKind;
		if (globalVariable === "Label") {
			kind = "label";
		} else if (globalVariable === "Resource") {
			kind = "resource";
		} else {
			kind = "customPermission";
		}
		// Only labels have a dotted namespace; `$Resource.a.b` is something else.
		if (namespace !== undefined && kind !== "label") {
			continue;
		}
		uses.push({
			kind,
			...(namespace !== undefined ? { namespace } : {}),
			name,
			offset: match.index + whole.length - name.length,
			length: name.length,
			certain: true,
		});
	}

	return uses;
}

/**
 * Labels in Apex: `Label.Name`, `System.Label.Name`, and `Label.get('ns',
 * 'Name')` or `Label.translationExists(...)` with literal arguments. Uses with
 * other arguments are reported separately as dynamic.
 */
export function labelUsesInApex(
	text: string,
	tokens: Tokens = tokenize(text),
): {
	readonly uses: NamedUse[];
	/** Offsets of `Label.get(...)` calls whose arguments are not literals. */
	readonly dynamic: number[];
} {
	const uses: NamedUse[] = [];
	const dynamic: number[] = [];
	const { kind, start, end, count } = tokens;
	// Token readers; each is undefined or false past the last token.
	const word = (i: number) =>
		i < count && kind[i] === Kind.Ident
			? text.slice(start[i], end[i])
			: undefined;
	const is = (i: number, punctuation: string) =>
		i < count && kind[i] === punctuation.charCodeAt(0);
	// The contents of a string literal, without its quotes.
	const literal = (i: number) =>
		i < count && kind[i] === Kind.String
			? text.slice(start[i] + 1, end[i] - 1)
			: undefined;

	for (let i = 0; i < count; i++) {
		// Apex that writes Visualforce: `'{!$Label.Name}'` is evaluated later.
		const quoted =
			kind[i] === Kind.String ? text.slice(start[i], end[i]) : undefined;
		if (quoted?.includes("$Label")) {
			for (const use of namedUsesInMarkup(quoted)) {
				if (use.kind === "label") {
					uses.push({ ...use, offset: start[i] + use.offset, certain: false });
				}
			}
		}
		if (
			i + 2 >= count ||
			word(i)?.toLowerCase() !== "label" ||
			!is(i + 1, ".")
		) {
			continue;
		}
		// `x.Label.Name` is a field of something else, unless x is System.
		if (i > 0 && is(i - 1, ".") && word(i - 2)?.toLowerCase() !== "system") {
			continue;
		}
		const name = word(i + 2);
		if (name === undefined) {
			continue;
		}

		const lowerName = name.toLowerCase();
		if (
			(lowerName === "get" || lowerName === "translationexists") &&
			is(i + 3, "(")
		) {
			// `Label.get(namespace, name)`; an empty namespace means the default one.
			const namespaceArgument = literal(i + 4);
			const nameArgument = is(i + 5, ",") ? literal(i + 6) : undefined;
			if (
				namespaceArgument !== undefined &&
				nameArgument !== undefined &&
				/^\w+$/.test(nameArgument)
			) {
				uses.push({
					kind: "label",
					...(namespaceArgument !== "" ? { namespace: namespaceArgument } : {}),
					name: nameArgument,
					offset: start[i + 6] + 1,
					length: nameArgument.length,
					certain: true,
				});
			} else {
				dynamic.push(start[i]);
			}
			continue;
		}
		if (is(i + 3, "(")) {
			continue;
		}
		// `Label.ns.Name` names a packaged label, but `Label.Name.trim()` calls a
		// method of the label's text: the syntax alone cannot always tell.
		const packagedName = is(i + 3, ".") ? word(i + 4) : undefined;
		if (packagedName !== undefined && !is(i + 5, "(")) {
			uses.push({
				kind: "label",
				namespace: name,
				name: packagedName,
				offset: start[i + 4],
				length: packagedName.length,
				certain: false,
			});
			continue;
		}
		uses.push({
			kind: "label",
			name,
			offset: start[i + 2],
			length: name.length,
			certain: true,
		});
	}

	return { uses, dynamic };
}
