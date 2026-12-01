import { Kind, type Tokens, tokenize } from "../apex/lexer";
import type { ApexIndex, TypeResolution } from "./apex-index";

export type ApexDefinition = {
	readonly file: string;
	readonly offset: number;
	readonly length: number;
	readonly resolution: TypeResolution;
};

const DOT = 46;
/** Keywords that may precede a use, so `new Foo;` is not a declaration. */
const NOT_A_TYPE = new Set([
	"new",
	"return",
	"throw",
	"instanceof",
	"else",
	"extends",
	"implements",
	"on",
]);

/**
 * Definitions for explicit references: `Type`, `Outer.Inner`, `ns.Type` and
 * static-style `Type.member`. Receivers that are variables are left to a full
 * Apex language server, so the answer is empty rather than a guess.
 */
export function findDefinitions(
	index: ApexIndex,
	file: string,
	text: string,
	offset: number,
): ApexDefinition[] {
	const tokens = tokenize(text);
	const at = identifierAt(tokens, offset);
	if (at < 0) return [];
	let first = at;
	while (
		first >= 2 &&
		tokens.kind[first - 1] === DOT &&
		tokens.kind[first - 2] === Kind.Ident
	)
		first -= 2;
	// `foo().bar` or `this.x` style chains have a receiver we cannot type.
	if (first > 0 && tokens.kind[first - 1] === DOT) return [];
	const chain: string[] = [];
	for (let i = first; i <= at; i += 2) chain.push(word(tokens, i));
	if (isDeclaredVariable(tokens, chain[0].toLowerCase())) return [];

	const types = index.resolveType(chain.join("."), file);
	if (types.length > 0)
		return types.map((resolution) => ({
			file: resolution.file,
			offset: resolution.type.offset,
			length: resolution.type.name.length,
			resolution,
		}));
	if (chain.length < 2) return [];
	const member = chain[chain.length - 1];
	return index
		.resolveType(chain.slice(0, -1).join("."), file)
		.flatMap((resolution) =>
			index.resolveMember(resolution, member).map((found) => ({
				file: found.owner.file,
				offset: found.member.offset,
				length: found.member.name.length,
				resolution,
			})),
		);
}

const word = ({ text, start, end }: Tokens, i: number) =>
	text.slice(start[i], end[i]);

function identifierAt({ count, kind, start, end }: Tokens, offset: number) {
	for (let i = 0; i < count; i++) {
		if (start[i] > offset) return -1;
		if (kind[i] === Kind.Ident && offset <= end[i]) return i;
	}
	return -1;
}

/** Apex ignores case, so `Account account` hides the type in this file. */
function isDeclaredVariable(tokens: Tokens, name: string): boolean {
	const { count, kind } = tokens;
	for (let i = 1; i < count; i++) {
		if (kind[i] !== Kind.Ident || word(tokens, i).toLowerCase() !== name)
			continue;
		const next = i + 1 < count ? String.fromCharCode(kind[i + 1]) : "";
		if (!"=;,):".includes(next) || next === "") continue;
		const before = kind[i - 1];
		if (before === 62 || before === 93) return true;
		if (
			before === Kind.Ident &&
			!NOT_A_TYPE.has(word(tokens, i - 1).toLowerCase())
		)
			return true;
	}
	return false;
}
