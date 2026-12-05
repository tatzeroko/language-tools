import { Kind, type Tokens, tokenize } from "./lexer";
import { positionAt } from "./position";
import type { SymbolPool } from "./symbol-pool";

export type ApexTypeKind = "class" | "interface" | "enum" | "trigger";
export type ApexMemberKind =
	| "method"
	| "constructor"
	| "field"
	| "property"
	| "enumValue";

export type ApexAnnotation = { readonly name: string; readonly args: string };
export type ApexParam = { readonly name: string; readonly type: string };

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

export const isAuraEnabled = ({
	annotations,
}: {
	readonly annotations: ReadonlyArray<ApexAnnotation>;
}) => annotations.some(({ name }) => name.toLowerCase() === "auraenabled");

export type ApexType = {
	readonly kind: ApexTypeKind;
	readonly name: string;
	/** Enclosing type name for inner types. */
	readonly outer?: string;
	readonly modifiers: ReadonlyArray<string>;
	readonly annotations: ReadonlyArray<ApexAnnotation>;
	readonly superTypes: ReadonlyArray<string>;
	readonly members: ReadonlyArray<ApexMember>;
	readonly offset: number;
	readonly end: number;
};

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
const SHARING = new Set(["with", "without", "inherited"]);
const TYPE_KEYWORDS = new Set(["class", "interface", "enum"]);
/** Deeper generics are treated as unparsable, which bounds recursion on broken input. */
const MAX_TYPE_DEPTH = 32;
/** Apex allows one level; the slack keeps half-typed code navigable. */
const MAX_CLASS_DEPTH = 8;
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

type Head = { modifiers: string[]; annotations: ApexAnnotation[] };

/** Extracts declarations and an identifier set. Tolerates incomplete source. */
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

/** Offsets at which `name` occurs as an identifier (case-insensitive). */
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

class Parser {
	readonly types: ApexType[] = [];
	private p = 0;
	private docCursor = 0;
	private classDepth = 0;

	constructor(
		private readonly t: Tokens,
		private readonly pool: SymbolPool,
	) {}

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

	private kind(at = this.p) {
		return at < this.t.count ? this.t.kind[at] : Kind.Eof;
	}

	private raw(at = this.p) {
		return this.kind(at) === Kind.Ident
			? this.t.text.slice(this.t.start[at], this.t.end[at])
			: "";
	}

	private word(at = this.p) {
		return this.raw(at).toLowerCase();
	}

	private atTypeKeyword() {
		return (
			TYPE_KEYWORDS.has(this.word()) && this.kind(this.p + 1) === Kind.Ident
		);
	}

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
			const k = this.t.kind[this.p++];
			if (k === LPAREN || k === LBRACE || k === LBRACKET) {
				depth++;
			} else if (k === RPAREN || k === RBRACE || k === RBRACKET) {
				depth--;
			}
			if (depth <= 0) {
				return;
			}
		}
	}

	private skipPastBody() {
		while (this.p < this.t.count && this.kind() !== LBRACE) {
			this.p++;
		}
		this.skipBalanced();
	}

	private docBefore(token: number): readonly [number, number] | undefined {
		const { docs } = this.t;
		while (this.docCursor < docs.length && docs[this.docCursor] < token) {
			this.docCursor += 3;
		}
		let at = this.docCursor;
		if (docs[at] !== token) {
			return undefined;
		}
		while (docs[at + 3] === token) {
			at += 3;
		}
		return [docs[at + 1], docs[at + 2]];
	}

	/** Reads `A.B<C, D>[]`; returns undefined and restores position if absent. */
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
		if (this.p === from + 1) {
			return this.pool.intern(this.raw(from));
		}
		let out = "";
		for (let i = from; i < this.p; i++) {
			out += this.t.text.slice(this.t.start[i], this.t.end[i]);
		}
		return this.pool.intern(out);
	}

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

	private typeDeclaration(head: Head, outer: string | undefined) {
		const kind = this.word() as ApexTypeKind;
		this.p++;
		const name = this.name();
		const superTypes: string[] = [];
		while (this.word() === "extends" || this.word() === "implements") {
			this.p++;
			for (;;) {
				const ref = this.typeRef();
				if (ref === undefined) {
					break;
				}
				superTypes.push(ref);
				if (this.kind() !== COMMA) {
					break;
				}
				this.p++;
			}
		}
		const members: ApexMember[] = [];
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

	private enumBody(members: ApexMember[]) {
		while (this.p < this.t.count) {
			const k = this.kind();
			if (k === RBRACE) {
				this.p++;
				return;
			}
			if (k === Kind.Ident) {
				const name = this.name();
				members.push(this.member("enumValue", name, "", NONE, undefined));
			} else {
				this.p++;
			}
		}
	}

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

	private typeBody(typeName: string, members: ApexMember[]) {
		while (this.p < this.t.count) {
			const first = this.p;
			const k = this.kind();
			if (k === RBRACE) {
				this.p++;
				return;
			}
			if (k === SEMI) {
				this.p++;
				continue;
			}
			const doc = this.docBefore(first);
			const head = this.head();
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
			const k = this.kind();
			if (k === SEMI) {
				this.p++;
				return;
			}
			if (k === RBRACE) {
				return;
			}
			if (k === COMMA && this.kind(this.p + 1) === Kind.Ident) {
				// `new Map<A, B>()` also has a comma at this depth.
				const after = this.kind(this.p + 2);
				if (after === EQ || after === COMMA || after === SEMI) {
					this.p++;
					const next = this.name();
					members.push(this.member("field", next, type, NONE, head, doc));
					continue;
				}
			}
			if (k === LPAREN || k === LBRACE || k === LBRACKET) {
				this.skipBalanced();
			} else {
				this.p++;
			}
		}
	}

	private params(): ReadonlyArray<ApexParam> {
		this.p++;
		const out: ApexParam[] = [];
		while (this.p < this.t.count && this.kind() !== RPAREN) {
			const before = this.p;
			this.head();
			const type = this.typeRef();
			if (type !== undefined && this.kind() === Kind.Ident) {
				out.push({ name: this.name().value, type });
			}
			const k = this.kind();
			if (k === COMMA) {
				this.p++;
			} else if (k === LBRACE || k === RBRACE || k === SEMI) {
				return out;
			} else if (this.p === before) {
				this.p++;
			}
		}
		this.p++;
		return out.length ? out.slice() : NONE;
	}

	private bodyOrSemi() {
		if (this.kind() === LBRACE) {
			this.skipBalanced();
		} else if (this.kind() === SEMI) {
			this.p++;
		}
	}
}
