import type { ApexMember } from "../apex/facts";
import type { IndexedType } from "../index/apex-index";
import type { IndexedNamed } from "../metadata/named-index";
import type { Span } from "./types";

/**
 * A declaration a question is about. Two symbols are the same declaration
 * when `keyOf` gives them the same key.
 */
export type SemanticSymbol =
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

export const namedSymbol = (definition: IndexedNamed): SemanticSymbol => ({
	kind: "named",
	definition,
});

export const fieldSymbol = (field: {
	file: string;
	offset: number;
	name: string;
}): SemanticSymbol => ({
	kind: "field",
	name: field.name,
	span: {
		file: field.file,
		offset: field.offset,
		length: field.name.length,
	},
});

/** Where a symbol is declared. Components and objects lead to their file. */
export function spanOf(symbol: SemanticSymbol): Span {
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

/** The name a symbol is written with; a component's is its script's path. */
export const nameOf = (symbol: SemanticSymbol): string => {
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

/** Identifies a declaration: its file and offset. */
export function keyOf(symbol: SemanticSymbol): string {
	const { file, offset } = spanOf(symbol);
	return `${file}\0${offset}`;
}

/** Whether a symbol is declared at this place of a file. */
export const isDeclaration = (
	symbol: SemanticSymbol,
	file: string,
	offset: number,
) => {
	const span = spanOf(symbol);
	return span.file === file && span.offset === offset;
};
