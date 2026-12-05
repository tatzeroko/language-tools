import { Kind, type Tokens, tokenize } from "./lexer";
import { positionAt } from "./position";
import type { SymbolPool } from "./symbol-pool";

/** Which kind of declaration an Apex type is; triggers count as types. */
export type ApexTypeKind = "class" | "interface" | "enum" | "trigger";
/** Which kind of declaration an Apex member is. */
export type ApexMemberKind =
	| "method"
	| "constructor"
	| "field"
	| "property"
	| "enumValue";

/** An annotation as written: `args` is the trimmed text inside its parentheses, or empty. */
export type ApexAnnotation = { readonly name: string; readonly args: string };
/** A method or constructor parameter; `type` as written, whitespace removed. */
export type ApexParam = { readonly name: string; readonly type: string };

/** A member declared directly in a type body. */
export type ApexMember = {
	readonly kind: ApexMemberKind;
	readonly name: string;
	/** Declared type, whitespace removed. Empty for constructors and enum values. */
	readonly type: string;
	readonly params: ReadonlyArray<ApexParam>;
	/** Lower case. */
	readonly modifiers: ReadonlyArray<string>;
	readonly annotations: ReadonlyArray<ApexAnnotation>;
	/** Offset of the name. Its length is `name.length`. */
	readonly offset: number;
	/** Range of the directly preceding block comment, or undefined. */
	readonly doc?: readonly [number, number];
	/** Set for `@AuraEnabled` members, which components can reach. */
	readonly exposed?: {
		readonly line: number;
		readonly column: number;
		/** Text of `doc` when it is a doc comment. */
		readonly docText?: string;
	};
};

/** True when a declaration carries `@AuraEnabled`, in any case. */
export const isAuraEnabled = ({
	annotations,
}: {
	readonly annotations: ReadonlyArray<ApexAnnotation>;
}) => annotations.some(({ name }) => name.toLowerCase() === "auraenabled");

/** A class, interface, enum or trigger declaration, inner types included. */
export type ApexType = {
	readonly kind: ApexTypeKind;
	readonly name: string;
	/** Enclosing type name for inner types. */
	readonly outer?: string;
	readonly modifiers: ReadonlyArray<string>;
	readonly annotations: ReadonlyArray<ApexAnnotation>;
	readonly superTypes: ReadonlyArray<string>;
	readonly members: ReadonlyArray<ApexMember>;
	/** Offset of the name. */
	readonly offset: number;
	/** End offset of the last token the declaration consumed. */
	readonly end: number;
};

/** What one Apex file declares and which identifiers it mentions. */
export type ApexFacts = {
	readonly types: ReadonlyArray<ApexType>;
	/** Sorted, unique symbol ids of every identifier in the file. */
	readonly symbols: Uint32Array;
};

const MODIFIERS = new Set([
	"public",
	"private",
	"protected",
	"global",
	"abstract",
	"virtual",
	"override",
	"static",
	"final",
	"transient",
	"testmethod",
	"webservice",
]);
/** Words that precede `sharing` in a sharing modifier. */
const SHARING = new Set(["with", "without", "inherited"]);
const TYPE_KEYWORDS = new Set(["class", "interface", "enum"]);
/** Deeper generics are treated as unparsable, which bounds recursion on broken input. */
const MAX_TYPE_DEPTH = 32;
/** Apex allows one level; the slack keeps half-typed code navigable. */
const MAX_CLASS_DEPTH = 8;
/** One frozen empty list shared by every empty field, so empty fields allocate nothing. */
const NONE: readonly never[] = Object.freeze([]);

const LPAREN = 40;
const RPAREN = 41;
const COMMA = 44;
const DOT = 46;
const SEMI = 59;
const LT = 60;
const EQ = 61;
const GT = 62;
const AT = 64;
const LBRACKET = 91;
const RBRACKET = 93;
const LBRACE = 123;
const RBRACE = 125;

/** Annotations and modifiers read before a declaration. */
type Head = { modifiers: string[]; annotations: ApexAnnotation[] };

/**
 * Extracts declarations and an identifier set. Tolerates incomplete source.
 * Names and lists are interned in `pool`, so equal ones share memory across
 * files.
 */
export function extractApexFacts(text: string, pool: SymbolPool): ApexFacts {
	const tokens = tokenize(text);
	const parser = new Parser(tokens, pool);
	parser.compilationUnit();

	return {
		types: parser.types.map((type) =>
			type.members.some(isAuraEnabled)
				? { ...type, members: expose(type.members, text) }
				: type,
		),
		symbols: collectSymbols(tokens, pool),
	};
}

/** Records what declarations need, so they never have to read the file again. */
function expose(
	members: ReadonlyArray<ApexMember>,
	text: string,
): ReadonlyArray<ApexMember> {
	return members.map((member) => {
		if (!isAuraEnabled(member)) {
			return member;
		}

		const doc = member.doc ? text.slice(...member.doc) : "";
		return {
			...member,
			exposed: {
				...positionAt(text, member.offset),
				// Copied, because a slice would keep the whole file in memory.
				...(doc.startsWith("/**")
					? { docText: Buffer.from(doc, "utf8").toString("utf8") }
					: {}),
			},
		};
	});
}

/**
 * Offsets at which `name` occurs as an identifier (case-insensitive), in
 * source order. Comments and strings do not count.
 */
export function findIdentifier(text: string, name: string): number[] {
	const { count, kind, start, end } = tokenize(text);
	const wanted = name.toLowerCase();

	const offsets: number[] = [];
	for (let i = 0; i < count; i++) {
		if (kind[i] !== Kind.Ident || end[i] - start[i] !== wanted.length) {
			continue;
		}
		if (text.slice(start[i], end[i]).toLowerCase() === wanted) {
			offsets.push(start[i]);
		}
	}

	return offsets;
}

/** Sorted, unique pool ids of every identifier token. */
function collectSymbols(tokens: Tokens, pool: SymbolPool): Uint32Array {
	const ids = new Set<number>();
	const { count, kind, start, end, text } = tokens;
	for (let i = 0; i < count; i++) {
		if (kind[i] === Kind.Ident) {
			ids.add(pool.id(text.slice(start[i], end[i])));
		}
	}

	return Uint32Array.from(ids).sort();
}

/**
 * A recursive-descent reader of declarations. It never builds statements or
 * expressions: bodies are skipped as balanced brackets, and any token it
 * cannot place is stepped over so that parsing always advances.
 */
class Parser {
	/** Every declared type in source order, each outer type before its inner ones. */
	readonly types: ApexType[] = [];
	/** Index of the current token. */
	private p = 0;
	/** Position in `t.docs`; only moves forward, see `docBefore`. */
	private docCursor = 0;
	/** How many type bodies enclose the current token. */
	private classDepth = 0;

	constructor(
		private readonly t: Tokens,
		private readonly pool: SymbolPool,
	) {}

	/** Reads top-level types and triggers until the end of the tokens. */
	compilationUnit() {
		while (this.p < this.t.count) {
			const before = this.p;
			const head = this.head();

			if (this.atTypeKeyword()) {
				this.typeDeclaration(head, undefined);
			} else if (this.word() === "trigger") {
				this.trigger(head);
			}

			if (this.p === before) {
				this.p++;
			}
		}
	}

	/** The kind of a token, or `Kind.Eof` past the last one. */
	private kind(at = this.p) {
		return at < this.t.count ? this.t.kind[at] : Kind.Eof;
	}

	/** The text of an identifier token; empty for any other token. */
	private raw(at = this.p) {
		return this.kind(at) === Kind.Ident
			? this.t.text.slice(this.t.start[at], this.t.end[at])
			: "";
	}

	private word(at = this.p) {
		return this.raw(at).toLowerCase();
	}

	/** At `class`, `interface` or `enum` followed by a name. */
	private atTypeKeyword() {
		return (
			TYPE_KEYWORDS.has(this.word()) && this.kind(this.p + 1) === Kind.Ident
		);
	}

	/** Consumes the current token as a name, interned, with its offset. */
	private name() {
		const value = this.pool.intern(this.raw());
		const offset = this.t.start[this.p];
		this.p++;

		return { value, offset };
	}

	/** Annotations and modifiers. Stops before anything else. */
	private head(): Head {
		const modifiers: string[] = [];
		const annotations: ApexAnnotation[] = [];
		for (;;) {
			if (this.kind() === AT && this.kind(this.p + 1) === Kind.Ident) {
				this.p++;
				const name = this.pool.intern(this.raw());
				this.p++;
				let args = "";
				if (this.kind() === LPAREN) {
					const from = this.t.end[this.p];
					this.skipBalanced();
					const to = this.t.start[this.p - 1];
					args = this.pool.intern(this.t.text.slice(from, to).trim());
				}
				annotations.push({ name, args });
				continue;
			}

			const word = this.word();
			if (SHARING.has(word) && this.word(this.p + 1) === "sharing") {
				modifiers.push(this.pool.intern(`${word} sharing`));
				this.p += 2;
				continue;
			}
			if (!MODIFIERS.has(word)) {
				break;
			}
			modifiers.push(this.pool.intern(word));
			this.p++;
		}

		return { modifiers, annotations };
	}

	/** Consumes a bracketed group, or one token when not at an opening bracket. */
	private skipBalanced() {
		let depth = 0;
		while (this.p < this.t.count) {
			const tokenKind = this.t.kind[this.p++];
			if (
				tokenKind === LPAREN ||
				tokenKind === LBRACE ||
				tokenKind === LBRACKET
			) {
				depth++;
			} else if (
				tokenKind === RPAREN ||
				tokenKind === RBRACE ||
				tokenKind === RBRACKET
			) {
				depth--;
			}
			if (depth <= 0) {
				return;
			}
		}
	}

	/** Skips to the next `{` and past its balanced group. */
	private skipPastBody() {
		while (this.p < this.t.count && this.kind() !== LBRACE) {
			this.p++;
		}
		this.skipBalanced();
	}

	/**
	 * The range of the last block comment directly before a token, or
	 * undefined. Callers ask in ascending token order, so the cursor only moves
	 * forward and the whole file costs one pass over `docs`.
	 */
	private docBefore(token: number): readonly [number, number] | undefined {
		const { docs } = this.t;
		while (this.docCursor < docs.length && docs[this.docCursor] < token) {
			this.docCursor += 3;
		}
		let entry = this.docCursor;
		if (docs[entry] !== token) {
			return undefined;
		}

		// Of several comments before the same token, the last is the closest.
		while (docs[entry + 3] === token) {
			entry += 3;
		}

		return [docs[entry + 1], docs[entry + 2]];
	}

	/**
	 * Reads `A.B<C, D>[]`; returns undefined and restores position if absent.
	 * The result is the tokens' text joined without whitespace.
	 */
	private typeRef(depth = 0): string | undefined {
		const from = this.p;
		if (depth > MAX_TYPE_DEPTH || this.kind() !== Kind.Ident) {
			return undefined;
		}

		this.p++;
		while (this.kind() === DOT && this.kind(this.p + 1) === Kind.Ident) {
			this.p += 2;
		}
		if (this.kind() === LT) {
			this.p++;
			for (;;) {
				if (this.typeRef(depth + 1) === undefined) {
					break;
				}
				if (this.kind() !== COMMA) {
					break;
				}
				this.p++;
			}
			if (this.kind() !== GT) {
				this.p = from;
				return undefined;
			}
			this.p++;
			while (this.kind() === DOT && this.kind(this.p + 1) === Kind.Ident) {
				this.p += 2;
			}
		}
		while (this.kind() === LBRACKET && this.kind(this.p + 1) === RBRACKET) {
			this.p += 2;
		}

		// A plain name needs no concatenation.
		if (this.p === from + 1) {
			return this.pool.intern(this.raw(from));
		}

		let written = "";
		for (let i = from; i < this.p; i++) {
			written += this.t.text.slice(this.t.start[i], this.t.end[i]);
		}

		return this.pool.intern(written);
	}

	/** Reads `trigger Name on SObject (events) { ... }`; the SObject becomes its super type. */
	private trigger(head: Head) {
		if (
			this.kind(this.p + 1) !== Kind.Ident ||
			this.word(this.p + 2) !== "on"
		) {
			return;
		}

		this.p++;
		const name = this.name();
		this.p++;
		const target = this.typeRef();
		if (this.kind() === LPAREN) {
			this.skipBalanced();
		}
		if (this.kind() === LBRACE) {
			this.skipBalanced();
		}

		this.types.push({
			kind: "trigger",
			name: name.value,
			...head,
			superTypes: target ? [target] : NONE,
			members: NONE,
			offset: name.offset,
			end: this.t.end[Math.max(0, this.p - 1)],
		});
	}

	/** Reads a class, interface or enum with its members and inner types. */
	private typeDeclaration(head: Head, outer: string | undefined) {
		const kind = this.word() as ApexTypeKind;
		this.p++;
		const name = this.name();
		const superTypes: string[] = [];
		while (this.word() === "extends" || this.word() === "implements") {
			this.p++;
			for (;;) {
				const superType = this.typeRef();
				if (superType === undefined) {
					break;
				}
				superTypes.push(superType);
				if (this.kind() !== COMMA) {
					break;
				}
				this.p++;
			}
		}

		const members: ApexMember[] = [];
		// Reserve this type's place, so it precedes the inner types its body adds.
		const slot = this.types.length;
		this.types.push(undefined as unknown as ApexType);
		if (this.kind() === LBRACE) {
			this.p++;
			this.classDepth++;
			if (kind === "enum") {
				this.enumBody(members);
			} else {
				this.typeBody(name.value, members);
			}
			this.classDepth--;
		}

		// Exact-length copies: arrays grown by pushing keep spare capacity.
		this.types[slot] = {
			kind,
			name: name.value,
			...(outer === undefined ? {} : { outer }),
			modifiers: this.pool.list(head.modifiers),
			annotations: head.annotations.length ? head.annotations.slice() : NONE,
			superTypes: superTypes.length ? superTypes.slice() : NONE,
			members: members.slice(),
			offset: name.offset,
			end: this.t.end[Math.max(0, this.p - 1)],
		};
	}

	/** Reads enum values up to and including the closing brace. */
	private enumBody(members: ApexMember[]) {
		while (this.p < this.t.count) {
			const tokenKind = this.kind();
			if (tokenKind === RBRACE) {
				this.p++;
				return;
			}
			if (tokenKind === Kind.Ident) {
				const name = this.name();
				members.push(this.member("enumValue", name, "", NONE, undefined));
			} else {
				this.p++;
			}
		}
	}

	/** Builds a member, sharing pooled or empty lists where it can. */
	private member(
		kind: ApexMemberKind,
		name: { value: string; offset: number },
		type: string,
		params: ReadonlyArray<ApexParam>,
		head: Head | undefined,
		doc?: readonly [number, number],
	): ApexMember {
		return {
			kind,
			name: name.value,
			type,
			params,
			modifiers: head?.modifiers.length ? this.pool.list(head.modifiers) : NONE,
			annotations: head?.annotations.length ? head.annotations.slice() : NONE,
			offset: name.offset,
			...(doc ? { doc } : {}),
		};
	}

	/**
	 * Reads members and inner types up to and including the closing brace.
	 * Inner types deeper than `MAX_CLASS_DEPTH` are skipped whole.
	 */
	private typeBody(typeName: string, members: ApexMember[]) {
		while (this.p < this.t.count) {
			const first = this.p;
			const tokenKind = this.kind();
			if (tokenKind === RBRACE) {
				this.p++;
				return;
			}
			if (tokenKind === SEMI) {
				this.p++;
				continue;
			}

			const doc = this.docBefore(first);
			const head = this.head();
			// An initializer block, static or not.
			if (this.kind() === LBRACE) {
				this.skipBalanced();
				continue;
			}
			if (this.atTypeKeyword()) {
				if (this.classDepth < MAX_CLASS_DEPTH) {
					this.typeDeclaration(head, typeName);
				} else {
					this.skipPastBody();
				}
				continue;
			}
			// A constructor: the type's own name directly followed by `(`.
			if (
				this.kind(this.p + 1) === LPAREN &&
				this.word() === typeName.toLowerCase()
			) {
				const name = this.name();
				const params = this.params();
				this.bodyOrSemi();
				members.push(this.member("constructor", name, "", params, head, doc));
				continue;
			}

			const type = this.typeRef();
			if (type !== undefined && this.kind() === Kind.Ident) {
				this.memberAfterType(type, head, doc, members);
				continue;
			}
			// Not a declaration we understand: resynchronise on the next token.
			if (this.p === first) {
				this.p++;
			}
		}
	}

	/**
	 * Reads a method, property or fields after their type. A field declaration
	 * may name several fields (`Integer a = 1, b;`); each becomes a member with
	 * the same type, head and doc comment.
	 */
	private memberAfterType(
		type: string,
		head: Head,
		doc: readonly [number, number] | undefined,
		members: ApexMember[],
	) {
		const name = this.name();
		if (this.kind() === LPAREN) {
			const params = this.params();
			this.bodyOrSemi();
			members.push(this.member("method", name, type, params, head, doc));
			return;
		}
		if (this.kind() === LBRACE) {
			this.skipBalanced();
			members.push(this.member("property", name, type, NONE, head, doc));
			return;
		}

		members.push(this.member("field", name, type, NONE, head, doc));
		while (this.p < this.t.count) {
			const tokenKind = this.kind();
			if (tokenKind === SEMI) {
				this.p++;
				return;
			}
			if (tokenKind === RBRACE) {
				return;
			}
			if (tokenKind === COMMA && this.kind(this.p + 1) === Kind.Ident) {
				// `new Map<A, B>()` also has a comma at this depth.
				const kindAfterName = this.kind(this.p + 2);
				if (
					kindAfterName === EQ ||
					kindAfterName === COMMA ||
					kindAfterName === SEMI
				) {
					this.p++;
					const nextName = this.name();
					members.push(this.member("field", nextName, type, NONE, head, doc));
					continue;
				}
			}
			if (
				tokenKind === LPAREN ||
				tokenKind === LBRACE ||
				tokenKind === LBRACKET
			) {
				this.skipBalanced();
			} else {
				this.p++;
			}
		}
	}

	/**
	 * Reads a parameter list from its `(` through its `)`. Stops without
	 * consuming at `{`, `}` or `;`, which mean the `)` is missing.
	 */
	private params(): ReadonlyArray<ApexParam> {
		this.p++;
		const parsed: ApexParam[] = [];
		while (this.p < this.t.count && this.kind() !== RPAREN) {
			const before = this.p;
			// Parameter annotations and `final` are read and dropped.
			this.head();
			const type = this.typeRef();
			if (type !== undefined && this.kind() === Kind.Ident) {
				parsed.push({ name: this.name().value, type });
			}

			const tokenKind = this.kind();
			if (tokenKind === COMMA) {
				this.p++;
			} else if (
				tokenKind === LBRACE ||
				tokenKind === RBRACE ||
				tokenKind === SEMI
			) {
				return parsed;
			} else if (this.p === before) {
				this.p++;
			}
		}

		this.p++;
		return parsed.length ? parsed.slice() : NONE;
	}

	/** Skips a body, or the `;` of an abstract or interface method. */
	private bodyOrSemi() {
		if (this.kind() === LBRACE) {
			this.skipBalanced();
		} else if (this.kind() === SEMI) {
			this.p++;
		}
	}
}
