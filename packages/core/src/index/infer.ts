import type { ApexMember, ApexType } from "../apex/facts";
import { Kind, type Tokens, tokenize } from "../apex/lexer";
import type {
	ApexIndex,
	IndexedType,
	MemberOf,
	TypeResolution,
} from "./apex-index";

import { isPlatformClass, isSObjectName, platformMember } from "./platform";

const DOT = 46;
const QUESTION = 63;
const LPAREN = 40;
const RPAREN = 41;
const LBRACKET = 91;
const RBRACKET = 93;
const LBRACE = 123;
const RBRACE = 125;
const LT = 60;
const GT = 62;
const COMMA = 44;
const SEMI = 59;
const EQ = 61;
const COLON = 58;
const PLUS = 43;

/** A type as written in `file`, whose names resolve from there. */
export type TypeUse = { readonly type: string; readonly file: string };

/** What an identifier refers to. */
export type ApexReference =
	| { readonly kind: "type"; readonly target: TypeResolution }
	| {
			readonly kind: "member";
			readonly owner: IndexedType;
			readonly member: ApexMember;
			/** How the receiver reached the owner. */
			readonly via: TypeResolution;
	  }
	| {
			readonly kind: "sobjectField";
			readonly object: TypeUse;
			readonly field: string;
	  }
	| {
			readonly kind: "variable";
			readonly offset: number;
			readonly use: TypeUse;
	  };

/** What an identifier refers to, and the type of its receiver when known. */
export type ReferenceResult = {
	readonly references: ReadonlyArray<ApexReference>;
	/** Set when the receiver's type is known, whether or not the member was found. */
	readonly receiver?: TypeUse;
};

/** A typed expression. */
export type Value = {
	readonly use: TypeUse;
	/** The expression names a type rather than an instance. */
	readonly isType: boolean;
};

/** Argument types of a call; undefined for each one that is not known. */
type Arguments = ReadonlyArray<TypeUse | undefined>;

/**
 * How `fit` compares types it cannot tell equal: a workspace type by
 * inheritance, primitives and collections by convertible group.
 */
type Category =
	| { readonly kind: "workspace"; readonly type: IndexedType }
	| { readonly kind: "primitive" | "collection"; readonly group: string }
	/** An SObject or a platform class. Which of them is not known. */
	| { readonly kind: "platform" };

/** Primitives that convert to each other implicitly share a group. */
const PRIMITIVE_GROUPS: Record<string, string> = {
	string: "text",
	id: "text",
	integer: "number",
	long: "number",
	double: "number",
	decimal: "number",
	boolean: "boolean",
	date: "time",
	datetime: "time",
	time: "clock",
	blob: "blob",
};

/** A local variable's declared type and the offset of its name. */
type Variable = { readonly type: string; readonly offset: number };

const NOTHING: ReferenceResult = { references: [] };

/** List and iterator methods that return an element. */
const ELEMENT_METHODS = new Set(["get", "remove", "next"]);
/** Collection methods that return the collection's own type. */
const SAME_METHODS = new Set(["clone", "deepclone"]);
/** Collection methods whose result does not depend on the element type. */
const COLLECTION_RETURNS: Record<string, string> = {
	size: "Integer",
	isempty: "Boolean",
	contains: "Boolean",
	containskey: "Boolean",
	hasnext: "Boolean",
};
/** Words that end in an expression, so they cannot be a declaration's type. */
const NOT_A_TYPE = new Set([
	"new",
	"return",
	"throw",
	"instanceof",
	"else",
	"insert",
	"update",
	"upsert",
	"delete",
	"undelete",
	"merge",
	"when",
	"case",
	"in",
	"and",
	"or",
	"not",
]);

/** Words before `(` that open a statement header, not a call. */
const KEYWORDS_BEFORE_PAREN = new Set([
	"if",
	"while",
	"for",
	"return",
	"switch",
	"catch",
	"throw",
	"else",
	"instanceof",
]);

/**
 * Resolves identifiers of one file. Tokenizes once; create per text version.
 *
 * Works on the lexer's parallel token arrays rather than a syntax tree: each
 * question reads a few tokens around a position, so resolving one identifier
 * stays cheap and half-typed code still gives answers. Punctuation tokens have
 * their character code as kind. Whatever the tokens do not decide is left
 * unanswered: an empty result or undefined, never a likely guess.
 */
export class FileResolver {
	private readonly tokens: Tokens;
	/** Types declared in this file, from the index. */
	private readonly types: ReadonlyArray<IndexedType>;
	/**
	 * For each bracket token, the index of its partner, or -1 when unmatched;
	 * -1 for other tokens. See `matchBrackets`.
	 */
	private readonly pairs: Int32Array;
	/** Nesting of `evaluate`, which bounds recursion on pathological input. */
	private depth = 0;

	constructor(
		private readonly index: ApexIndex,
		private readonly file: string,
		text: string,
		/** Type of `object.field`, for SObject fields known from metadata. */
		private readonly fieldType?: (
			object: TypeUse,
			field: string,
		) => string | undefined,
		/** Whether a type is an SObject known from metadata. */
		private readonly isObject?: (type: TypeUse) => boolean,
	) {
		this.tokens = tokenize(text);
		this.types = index.typesIn(file);
		this.pairs = matchBrackets(this.tokens);
	}

	/** What the identifier at or touching an offset refers to. */
	at(offset: number): ReferenceResult {
		const token = this.tokenAt(offset);
		return token < 0 ? NOTHING : this.resolveToken(token);
	}

	/** Every identifier token spelled `name`, ignoring case, in file order. */
	*occurrences(name: string): Generator<{ offset: number; token: number }> {
		const wanted = name.toLowerCase();
		const { count, start, end } = this.tokens;
		for (let i = 0; i < count; i++) {
			if (end[i] - start[i] === wanted.length && this.word(i) === wanted) {
				yield { offset: start[i], token: i };
			}
		}
	}

	/**
	 * Whether an unresolved name could still be a member or type of that name.
	 * Names in strings and labels never reach this; declared variables do not.
	 */
	isUndecided(token: number, isType: boolean): boolean {
		const afterDot = this.kind(token - 1) === DOT;
		if (isType) {
			return !afterDot || this.evaluate(this.beforeDot(token)) === undefined;
		}
		if (afterDot) {
			return this.evaluate(this.beforeDot(token)) === undefined;
		}
		// A bare name belongs to an enclosing type, so only its gaps matter.
		return this.enclosingTypes(this.tokens.start[token]).some((type) => {
			const entry = this.types.find((candidate) => candidate.type === type);
			return entry !== undefined && !this.index.ancestors(entry).complete;
		});
	}

	/** Tokens preceded by a dot: the member accesses of the file. */
	*memberAccesses(): Generator<number> {
		for (let i = 1; i < this.tokens.count; i++) {
			if (this.kind(i) === Kind.Ident && this.kind(i - 1) === DOT) {
				yield i;
			}
		}
	}

	/** Source offset where a token starts. */
	offsetOf(token: number): number {
		return this.tokens.start[token];
	}

	/**
	 * Type of the receiver before `.name`, for evaluation. `start` is where the
	 * receiver begins, or -1 when its shape is not understood.
	 */
	receiverOf(name: number): {
		readonly value: Value | undefined;
		readonly start: number;
		readonly end: number;
	} {
		const end = this.beforeDot(name);
		const first = this.expressionStart(end);
		return {
			value: this.evaluate(end),
			start: first < 0 ? -1 : this.tokens.start[first],
			end: end < 0 ? -1 : this.tokens.end[end],
		};
	}

	/**
	 * First token of the postfix expression ending at a token, or a negative
	 * index when the shape is not understood.
	 *
	 * Walks backwards: a closing bracket jumps to its partner and on to what it
	 * belongs to (a call's name, an indexed or called expression, the type
	 * arguments of `new T<…>{…}`); a dot continues with the receiver; a
	 * leading `new` is included. A parenthesis after `if`, `while` and the like
	 * starts the expression itself.
	 */
	private expressionStart(end: number): number {
		let cursor = end;
		for (;;) {
			const tokenKind = this.kind(cursor);
			if (
				tokenKind === RPAREN ||
				tokenKind === RBRACKET ||
				tokenKind === RBRACE
			) {
				const open = this.pairs[cursor];
				if (open < 0) {
					return -1;
				}
				cursor = open;

				const before = this.kind(cursor - 1);
				if (before === RPAREN || before === RBRACKET) {
					cursor--;
					continue;
				}
				if (before === GT) {
					// Back over balanced `<…>` to the generic type's name.
					let angleDepth = 0;
					for (cursor--; cursor >= 0; cursor--) {
						if (this.kind(cursor) === GT) {
							angleDepth++;
						} else if (this.kind(cursor) === LT && --angleDepth === 0) {
							break;
						}
					}
					cursor--;
				} else if (
					before === Kind.Ident &&
					!KEYWORDS_BEFORE_PAREN.has(this.word(cursor - 1))
				) {
					cursor--;
				} else {
					return cursor;
				}
			} else if (
				tokenKind !== Kind.Ident &&
				tokenKind !== Kind.String &&
				tokenKind !== Kind.Number
			) {
				return -1;
			}

			if (this.kind(cursor - 1) === DOT) {
				cursor = this.beforeDot(cursor);
				continue;
			}
			return this.word(cursor - 1) === "new" ? cursor - 1 : cursor;
		}
	}

	/**
	 * What an identifier token refers to. A declaration's own name refers to
	 * itself; other names are read as members after a dot, or as bare names.
	 */
	resolveToken(token: number): ReferenceResult {
		if (this.kind(token) !== Kind.Ident) {
			return NOTHING;
		}
		const declared = this.declarationAt(this.tokens.start[token]);
		if (declared) {
			return { references: [declared] };
		}
		return this.kind(token - 1) === DOT
			? this.resolveAfterDot(token)
			: this.resolveBare(token);
	}

	/**
	 * A name after a dot: part of a constructed type in `new a.B()`, a
	 * qualified type name when the receiver has no known type, an inner type
	 * of a type receiver unless called, and otherwise a member of the
	 * receiver's type.
	 */
	private resolveAfterDot(token: number): ReferenceResult {
		const name = this.raw(token);
		if (this.isConstructed(token)) {
			const chain = this.identChainEndingAt(token, true);
			return chain ? this.typeReference(chain.join(".")) : NOTHING;
		}
		const before = this.beforeDot(token);
		const receiver = this.evaluate(before);
		if (!receiver) {
			// `Outer.Inner`, `ns.Type`: a qualified type name.
			const chain = this.identChainEndingAt(token);
			return chain ? this.typeReference(chain.join(".")) : NOTHING;
		}
		if (receiver.isType) {
			const inner = this.index.resolveType(
				`${receiver.use.type}.${name}`,
				receiver.use.file,
			);
			if (inner.length > 0 && this.kind(token + 1) !== LPAREN) {
				return {
					references: inner.map((target) => ({ kind: "type", target })),
					receiver: receiver.use,
				};
			}
		}
		return this.memberReferences(receiver.use, name, this.arguments(token));
	}

	/**
	 * A name without receiver, tried in order:
	 *
	 * 1. Called (`name(`, not after `new`): a method of an enclosing type,
	 *    innermost first, or nothing.
	 * 2. Not in a type position: a local variable or parameter, then a field
	 *    or property of an enclosing type.
	 * 3. A type of that name.
	 *
	 * Type positions are read from the tokens around: a type argument, after
	 * `instanceof`, a cast, `Name[]`, or `Name other` where neither word is
	 * one that ends in an expression.
	 */
	private resolveBare(token: number): ReferenceResult {
		const name = this.raw(token);
		const next = this.kind(token + 1);
		const previous = this.word(token - 1);
		if (next === LPAREN && previous !== "new") {
			for (const type of this.enclosingTypes(this.tokens.start[token])) {
				const found = this.memberReferences(
					{ type: qualifiedName(type), file: this.file },
					name,
					this.arguments(token),
				);
				if (found.references.length > 0) {
					return found;
				}
			}
			return NOTHING;
		}
		// `index < size` is a comparison unless a whole type can be read.
		const isGeneric = next === LT && this.typeEnd(token) > token + 1;
		if (previous !== "new" && !isGeneric) {
			// `Type name`, but not `:bind LIMIT 1`, `insert rec as user` and the like.
			const isTypePosition =
				this.isTypeArgument(token) ||
				previous === "instanceof" ||
				this.isCastType(token) ||
				(next === LBRACKET && this.kind(token + 2) === RBRACKET) ||
				(next === Kind.Ident &&
					!NOT_A_TYPE.has(this.word(token + 1)) &&
					!NOT_A_TYPE.has(previous) &&
					this.kind(token - 1) !== COLON);
			// A type is read before a variable of the same name: Apex names are
			// case-insensitive, so `Svc svc` declares `svc` of type `Svc`.
			const variable = isTypePosition ? undefined : this.variable(name, token);
			if (variable) {
				return {
					references: [
						{
							kind: "variable",
							offset: variable.offset,
							use: { type: variable.type, file: this.file },
						},
					],
				};
			}
			if (!isTypePosition) {
				for (const type of this.enclosingTypes(this.tokens.start[token])) {
					const found = this.memberReferences(
						{ type: qualifiedName(type), file: this.file },
						name,
						undefined,
					);
					if (found.references.length > 0) {
						return found;
					}
				}
			}
		}
		return this.typeReference(name);
	}

	/**
	 * Whether a name is an argument of a generic type, as in `List<Name>`.
	 * Looks back at most 40 tokens, over names, dots, commas, angle and square
	 * brackets only, for a `Type<` whose type reaches past the name.
	 */
	private isTypeArgument(token: number): boolean {
		for (let i = token - 1; i >= 0 && i > token - 40; i--) {
			const k = this.kind(i);
			if (k === LT && this.kind(i - 1) === Kind.Ident) {
				if (this.typeEnd(i - 1) > token) {
					return true;
				}
			} else if (
				k !== Kind.Ident &&
				k !== DOT &&
				k !== COMMA &&
				k !== LT &&
				k !== GT &&
				k !== LBRACKET &&
				k !== RBRACKET
			) {
				return false;
			}
		}
		return false;
	}

	/**
	 * Whether a name is the type of a cast, `(Name) operand`: not after a name,
	 * since `if (name) operand` has the same shape, and followed by something
	 * that can start an operand.
	 */
	private isCastType(token: number): boolean {
		if (this.kind(token - 1) !== LPAREN || this.kind(token + 1) !== RPAREN) {
			return false;
		}
		// `if (name) operand` has the same shape.
		if (this.kind(token - 2) === Kind.Ident) {
			return false;
		}
		const operand = this.kind(token + 2);
		return (
			operand === Kind.Ident ||
			operand === Kind.String ||
			operand === LPAREN ||
			operand === LBRACKET
		);
	}

	/** Every type a name may mean from this file; several when ambiguous. */
	private typeReference(name: string): ReferenceResult {
		return {
			references: this.index
				.resolveType(name, this.file)
				.map((target) => ({ kind: "type", target })),
		};
	}

	/**
	 * Members named `name` on a type. `args` undefined means not a call: the
	 * nearest field or property. With arguments, the method overloads that
	 * may fit (`selectOverloads`).
	 *
	 * Collections and types that do not resolve to exactly one workspace type
	 * have no workspace members; there only an SObject field known from
	 * metadata is found. The receiver type is reported either way.
	 */
	private memberReferences(
		use: TypeUse,
		name: string,
		args: Arguments | undefined,
	): ReferenceResult {
		const targets =
			elementType(use.type) === undefined
				? this.index.resolveType(use.type, use.file)
				: [];
		if (targets.length !== 1) {
			const isField =
				args === undefined && this.fieldType?.(use, name) !== undefined;
			return {
				references: isField
					? [{ kind: "sobjectField", object: use, field: name }]
					: [],
				receiver: use,
			};
		}
		const [via] = targets;
		const candidates = this.index
			.resolveMember(via, name)
			.filter(({ member }) =>
				args === undefined
					? member.kind !== "method" && member.kind !== "constructor"
					: member.kind === "method",
			);
		const found =
			args === undefined
				? candidates.slice(0, 1)
				: this.selectOverloads(candidates, args);
		return {
			references: found.map(({ owner, member }) => ({
				kind: "member",
				owner,
				member,
				via,
			})),
			receiver: use,
		};
	}

	/**
	 * Overloads a call can mean. An overload is dropped only when an argument
	 * certainly does not fit it; what remains undecided is returned whole.
	 *
	 * Overloads with another number of parameters are dropped. When exactly
	 * one remaining overload matches every argument exactly, that one alone is
	 * returned; otherwise all that remain are, since Apex's own choice among
	 * them depends on conversions this resolver does not model.
	 */
	private selectOverloads(
		candidates: ReadonlyArray<MemberOf>,
		args: Arguments,
	): ReadonlyArray<MemberOf> {
		const fits = candidates
			.filter(({ member }) => member.params.length === args.length)
			.map((candidate) => ({
				candidate,
				fit: candidate.member.params.map((param, i) =>
					this.fit(args[i], { type: param.type, file: candidate.owner.file }),
				),
			}))
			.filter(({ fit }) => !fit.includes("no"));
		const exact = fits.filter(({ fit }) => fit.every((f) => f === "exact"));
		return (exact.length === 1 ? exact : fits).map(
			({ candidate }) => candidate,
		);
	}

	/**
	 * How an argument fits a parameter: `exact` when both spell the same
	 * canonical type, `no` only when it certainly cannot be passed, `maybe`
	 * otherwise, including for an unknown argument.
	 *
	 * "Certainly" means: different categories (a workspace class and a
	 * primitive), except a platform type against a workspace class, which
	 * gives `maybe`; a workspace class known not to inherit from the
	 * parameter's; or primitives and collections of different groups.
	 */
	private fit(
		argument: TypeUse | undefined,
		parameter: TypeUse,
	): "exact" | "maybe" | "no" {
		if (!argument) {
			return "maybe";
		}

		const argumentType = this.index.canonicalType(argument.type, argument.file);
		const parameterType = this.index.canonicalType(
			parameter.type,
			parameter.file,
		);
		if (argumentType === parameterType) {
			return "exact";
		}

		const argumentCategory = this.classify(argument);
		const parameterCategory = this.classify(parameter);
		if (!argumentCategory || !parameterCategory) {
			return "maybe";
		}
		// A workspace class may extend or implement the platform's.
		const mixed = [argumentCategory.kind, parameterCategory.kind];
		if (mixed.includes("platform") && mixed.includes("workspace")) {
			return "maybe";
		}
		if (argumentCategory.kind !== parameterCategory.kind) {
			return "no";
		}
		if (
			argumentCategory.kind === "workspace" &&
			parameterCategory.kind === "workspace"
		) {
			return this.index.isSubtype(
				argumentCategory.type,
				parameterCategory.type,
			) === false
				? "no"
				: "maybe";
		}
		if (
			argumentCategory.kind === "primitive" &&
			parameterCategory.kind === "primitive"
		) {
			return argumentCategory.group === parameterCategory.group
				? "maybe"
				: "no";
		}
		if (
			argumentCategory.kind === "collection" &&
			parameterCategory.kind === "collection"
		) {
			return argumentCategory.group === parameterCategory.group
				? "maybe"
				: "no";
		}
		return "maybe";
	}

	/**
	 * Broad category of a type, or undefined when it may accept anything or
	 * is ambiguous. Collections are grouped by kind (`list`, `set`, `map`),
	 * arrays counting as lists; a type that resolves to one workspace type is
	 * that, even when named like a primitive.
	 */
	private classify(use: TypeUse): Category | undefined {
		const name = use.type.toLowerCase().replace(/^system\./, "");
		const collection = /^(list|set|map)</.exec(name)?.[1];
		if (collection || name.endsWith("[]")) {
			return { kind: "collection", group: collection ?? "list" };
		}
		const group = PRIMITIVE_GROUPS[name];
		const found = this.index.resolveType(use.type, use.file);
		if (found.length === 1) {
			return { kind: "workspace", type: found[0] };
		}
		if (found.length > 1) {
			return undefined;
		}
		if (group) {
			return { kind: "primitive", group };
		}
		// `Object` takes anything, and other generics may be interfaces of lists.
		return /^(?:object|.*[<>].*)$/.test(name)
			? undefined
			: { kind: "platform" };
	}

	/**
	 * Type of the expression whose last token is `end`, or undefined when not
	 * known. Recursion through receivers, arguments and parentheses is capped
	 * at 25 nested levels.
	 */
	private evaluate(end: number): Value | undefined {
		if (end < 0 || this.depth > 24) {
			return undefined;
		}
		this.depth++;
		try {
			return this.evaluatePostfix(end);
		} finally {
			this.depth--;
		}
	}

	/**
	 * Types a postfix expression by its last token: a literal, a name, an
	 * inline query or index (`]`), an initializer (`}`), or `)` for a
	 * construction, a call or a parenthesized expression.
	 */
	private evaluatePostfix(end: number): Value | undefined {
		const tokenKind = this.kind(end);
		if (tokenKind === Kind.String) {
			return this.instance("String");
		}
		if (tokenKind === Kind.Number) {
			return this.instance(numberType(this.raw(end)));
		}
		if (tokenKind === Kind.Ident) {
			return this.evaluateName(end);
		}

		const open = this.pairs[end];
		if (open < 0) {
			return undefined;
		}
		if (tokenKind === RBRACKET) {
			if (/^(select|find)$/.test(this.word(open + 1))) {
				return this.soql(open, end);
			}
			const base = this.evaluate(open - 1);
			const element = base && elementType(base.use.type);
			return element
				? { use: { type: element, file: base.use.file }, isType: false }
				: undefined;
		}
		if (tokenKind === RBRACE) {
			return this.construction(open);
		}
		if (tokenKind !== RPAREN) {
			return undefined;
		}

		const constructed = this.construction(open);
		if (constructed) {
			return constructed;
		}
		if (this.kind(open - 1) === Kind.Ident) {
			const word = this.word(open - 1);
			if (!/^(if|while|for|return|switch|catch)$/.test(word)) {
				return this.call(open - 1);
			}
		}
		return this.parenthesized(open, end);
	}

	/**
	 * Types a name. After a dot with a typed receiver: on a type, `class`, an
	 * SObject token, a `System.`/`Schema.` platform type or an inner type,
	 * then a member. After a dot without one: a qualified type name. Bare:
	 * `this`, `super`, a variable, a member of an enclosing type, then a type.
	 */
	private evaluateName(token: number): Value | undefined {
		const word = this.word(token);
		if (this.kind(token - 1) === DOT) {
			const receiver = this.evaluate(this.beforeDot(token));
			if (receiver) {
				if (receiver.isType) {
					if (word === "class") {
						return this.instance("System.Type");
					}
					const sobjectValue = this.sobjectToken(receiver.use, word);
					if (sobjectValue) {
						return sobjectValue;
					}
					// A platform qualifier rules out workspace classes of that name.
					if (/^(?:system|schema)$/i.test(receiver.use.type)) {
						return this.platformQualified(receiver.use.type, this.raw(token));
					}
					const inner = this.index.resolveType(
						`${receiver.use.type}.${this.raw(token)}`,
						receiver.use.file,
					);
					if (inner.length === 1) {
						return this.typeValue(inner[0]);
					}
				}
				return this.memberType(receiver.use, this.raw(token), undefined);
			}
			const chain = this.identChainEndingAt(token);
			if (!chain) {
				return undefined;
			}
			// Only an SObject has this, so its name need not be known.
			return word === "sobjecttype" && chain.length > 1
				? this.instance("Schema.SObjectType")
				: this.namedType(chain.join("."));
		}
		const [enclosing] = this.enclosingTypes(this.tokens.start[token]);
		if (word === "this") {
			return enclosing && this.instance(qualifiedName(enclosing));
		}
		if (word === "super") {
			return enclosing?.superTypes[0]
				? this.instance(enclosing.superTypes[0])
				: undefined;
		}
		const variable = this.variable(this.raw(token), token);
		if (variable) {
			return this.instance(variable.type);
		}
		for (const type of this.enclosingTypes(this.tokens.start[token])) {
			const own = { type: qualifiedName(type), file: this.file };
			const value = this.memberType(own, this.raw(token), undefined);
			if (value) {
				return value;
			}
		}
		return this.namedType(this.raw(token));
	}

	/**
	 * A name as a type: one workspace type, or else a platform class or a
	 * known SObject. Undefined when ambiguous or unknown.
	 */
	private namedType(name: string): Value | undefined {
		const found = this.index.resolveType(name, this.file);
		if (found.length === 1) {
			return this.typeValue(found[0]);
		}
		if (found.length > 1) {
			return undefined;
		}
		const use = { type: name, file: this.file };
		return isPlatformClass(name) || this.isSObject(use)
			? { use, isType: true }
			: undefined;
	}

	/** `System.X` or `Schema.X`, which no workspace class can be. */
	private platformQualified(
		qualifier: string,
		name: string,
	): Value | undefined {
		const qualified = { type: `${qualifier}.${name}`, file: this.file };
		if (isPlatformClass(qualified.type)) {
			return { use: qualified, isType: true };
		}
		const object = { type: name, file: this.file };
		return this.isSObject(object) ? { use: object, isType: true } : undefined;
	}

	/** `Account.SObjectType`, `Account.Name` (a field token) and the like. */
	private sobjectToken(use: TypeUse, name: string): Value | undefined {
		if (!this.isSObject(use)) {
			return undefined;
		}
		if (name === "sobjecttype") {
			return this.instance("Schema.SObjectType");
		}
		const isField = this.fieldType?.(use, name) !== undefined;
		return isField && !name.endsWith("__r")
			? this.instance("Schema.SObjectField")
			: undefined;
	}

	/** `X__mdt.getAll()` and custom setting accessors. */
	private sobjectStatic(use: TypeUse, name: string): Value | undefined {
		if (!isSObjectName(use.type)) {
			return undefined;
		}
		const mdt = /__mdt$/i.test(use.type);
		if (name === "getall") {
			return this.instance(`Map<String,${use.type}>`);
		}
		const single = mdt
			? name === "getinstance"
			: /^(?:getinstance|getvalues|getorgdefaults)$/.test(name);
		return single ? this.instance(use.type) : undefined;
	}

	private typeValue(target: TypeResolution): Value {
		return {
			use: { type: qualifiedName(target.type), file: target.file },
			isType: true,
		};
	}

	private instance(type: string): Value {
		return { use: { type, file: this.file }, isType: false };
	}

	/**
	 * Result type of a call whose name is the given token: a static accessor
	 * of a custom setting or metadata type, or a method of the receiver, or
	 * for a bare call of an enclosing type, innermost first.
	 */
	private call(name: number): Value | undefined {
		const args = this.arguments(name);
		if (this.kind(name - 1) === DOT) {
			const receiver = this.evaluate(this.beforeDot(name));
			if (!receiver) {
				return undefined;
			}
			const accessor = receiver.isType
				? this.sobjectStatic(receiver.use, this.word(name))
				: undefined;
			return accessor ?? this.memberType(receiver.use, this.raw(name), args);
		}
		for (const type of this.enclosingTypes(this.tokens.start[name])) {
			const own = { type: qualifiedName(type), file: this.file };
			const value = this.memberType(own, this.raw(name), args);
			if (value) {
				return value;
			}
		}
		return undefined;
	}

	/**
	 * Type of a member, from the workspace or from metadata, falling back to
	 * the platform's members only when nothing was found. An enum value has
	 * its enum's type.
	 */
	private memberType(
		use: TypeUse,
		name: string,
		args: Arguments | undefined,
	): Value | undefined {
		const { references } = this.memberReferences(use, name, args);
		const types = new Map<string, TypeUse>();
		for (const reference of references) {
			if (reference.kind === "member") {
				const { owner, member } = reference;
				const type =
					member.kind === "enumValue" ? qualifiedName(owner.type) : member.type;
				types.set(`${type}\0${owner.file}`, { type, file: owner.file });
			} else if (reference.kind === "sobjectField") {
				const type = this.fieldType?.(use, name);
				if (type) {
					types.set(type, { type, file: use.file });
				}
			}
		}
		// Overloads that disagree give no type rather than a guess.
		if (types.size === 1) {
			const [only] = types.values();
			return { use: only, isType: false };
		}
		if (types.size > 1) {
			return undefined;
		}
		const type = this.platformType(use, name, args !== undefined);
		return type ? { use: { type, file: use.file }, isType: false } : undefined;
	}

	/**
	 * A member's type from built-in knowledge: collection methods first, then
	 * the platform table. A workspace type has only its own members, except
	 * that an exception class also has `Exception`'s methods.
	 */
	private platformType(
		use: TypeUse,
		name: string,
		isCall: boolean,
	): string | undefined {
		const collection = isCall
			? collectionReturn(use.type, name.toLowerCase())
			: undefined;
		if (collection) {
			return collection;
		}
		const targets =
			elementType(use.type) === undefined
				? this.index.resolveType(use.type, use.file)
				: [];
		// A workspace class has only its own members, except an exception's.
		if (targets.length > 0) {
			return isCall && this.isException(targets)
				? platformMember("Exception", name, true, false)
				: undefined;
		}
		return platformMember(use.type, name, isCall, this.isSObject(use));
	}

	/** Whether a single workspace type directly extends or implements a type named `…Exception`. */
	private isException(targets: ReadonlyArray<IndexedType>): boolean {
		return (
			targets.length === 1 &&
			targets[0].type.superTypes.some((type) => /exception$/i.test(type))
		);
	}

	private isSObject(use: TypeUse): boolean {
		return isSObjectName(use.type) || this.isObject?.(use) === true;
	}

	/** `new T(...)`, `new T[]{...}` or `new T{...}`; `open` is its bracket. */
	private construction(open: number): Value | undefined {
		// Back over `[]` pairs, then `<…>`, then a dotted name, to `new`.
		let cursor = open - 1;
		let suffix = "";
		while (this.kind(cursor) === RBRACKET && this.pairs[cursor] >= 0) {
			suffix += "[]";
			cursor = this.pairs[cursor] - 1;
		}

		const lastTypeToken = cursor;
		if (this.kind(cursor) === GT) {
			let angleDepth = 0;
			for (; cursor >= 0; cursor--) {
				if (this.kind(cursor) === GT) {
					angleDepth++;
				} else if (this.kind(cursor) === LT && --angleDepth === 0) {
					break;
				}
			}
			cursor--;
		}
		while (this.kind(cursor) === Kind.Ident && this.kind(cursor - 1) === DOT) {
			cursor -= 2;
		}

		if (this.kind(cursor) !== Kind.Ident || this.word(cursor - 1) !== "new") {
			return undefined;
		}
		return this.instance(this.join(cursor, lastTypeToken) + suffix);
	}

	/**
	 * Type of `( … )`: a cast's type, `String` for a concatenation with a
	 * string, or the type of a single postfix expression inside. Undefined
	 * when operators other than these are involved.
	 */
	private parenthesized(open: number, close: number): Value | undefined {
		// `(Type) expression`: the cast decides, when a full type fills a pair.
		if (this.kind(open + 1) === LPAREN) {
			const castEnd = this.pairs[open + 1];
			// `(a.b).c()` only looks like a cast: a cast is followed by an operand.
			const operand = this.kind(castEnd + 1);
			const castable =
				operand === Kind.Ident ||
				operand === Kind.String ||
				operand === Kind.Number ||
				operand === LPAREN ||
				operand === LBRACKET;
			if (
				castEnd > 0 &&
				castEnd < close - 1 &&
				castable &&
				this.word(castEnd + 1) !== "instanceof"
			) {
				const end = this.typeEnd(open + 2);
				if (end === castEnd) {
					return this.instance(this.join(open + 2, end - 1));
				}
			}
		}
		if (this.isConcatenation(open, close)) {
			return this.instance("String");
		}
		// A lone postfix expression; operators at this level have mixed types.
		for (let i = open + 1; i < close; i++) {
			const tokenKind = this.kind(i);
			if (
				tokenKind === LPAREN ||
				tokenKind === LBRACKET ||
				tokenKind === LBRACE
			) {
				if (this.pairs[i] < 0) {
					return undefined;
				}
				i = this.pairs[i];
			} else if (
				tokenKind !== Kind.Ident &&
				tokenKind !== DOT &&
				tokenKind !== QUESTION
			) {
				return undefined;
			} else if (tokenKind === Kind.Ident && this.word(i) === "instanceof") {
				return undefined;
			}
		}
		return this.evaluate(close - 1);
	}

	/** `('a' + b + c)`: any string operand makes the whole sum a string. */
	private isConcatenation(open: number, close: number): boolean {
		let hasString = false;
		let hasPlus = false;
		for (let i = open + 1; i < close; i++) {
			const tokenKind = this.kind(i);
			if (
				tokenKind === LPAREN ||
				tokenKind === LBRACKET ||
				tokenKind === LBRACE
			) {
				if (this.pairs[i] < 0) {
					return false;
				}
				i = this.pairs[i];
			} else if (tokenKind === PLUS) {
				hasPlus = true;
			} else if (tokenKind === Kind.String) {
				// Not `'a'.length() + 1`, whose operand is a number.
				if (this.kind(i + 1) !== DOT) {
					hasString = true;
				}
			} else if (
				tokenKind !== Kind.Ident &&
				tokenKind !== Kind.Number &&
				tokenKind !== DOT
			) {
				return false;
			}
		}
		return hasString && hasPlus;
	}

	/**
	 * `List<Object>` for an inline query, read from the first `FROM` outside
	 * parentheses; undefined without one, as in SOSL.
	 */
	private soql(open: number, close: number): Value | undefined {
		let parenDepth = 0;
		for (let i = open + 1; i < close; i++) {
			const tokenKind = this.kind(i);
			if (tokenKind === LPAREN) {
				parenDepth++;
			} else if (tokenKind === RPAREN) {
				parenDepth--;
			} else if (parenDepth === 0 && this.word(i) === "from") {
				return this.instance(`List<${this.raw(i + 1)}>`);
			}
		}
		return undefined;
	}

	/** Types of this file whose declaration spans an offset, innermost first. */
	private enclosingTypes(offset: number): ApexType[] {
		return this.types
			.map(({ type }) => type)
			.filter((type) => type.offset <= offset && offset < type.end)
			.sort((a, b) => b.offset - a.offset);
	}

	/** The type or member whose name starts at an offset, seen as own. */
	private declarationAt(offset: number): ApexReference | undefined {
		for (const indexed of this.types) {
			if (indexed.type.offset === offset) {
				return { kind: "type", target: { ...indexed, visibility: "own" } };
			}
			for (const member of indexed.type.members) {
				if (member.offset === offset) {
					return {
						kind: "member",
						owner: indexed,
						member,
						via: { ...indexed, visibility: "own" },
					};
				}
			}
		}
		return undefined;
	}

	/**
	 * Local variable or parameter visible at a token, or undefined.
	 *
	 * The scan starts at the member of the innermost enclosing type that
	 * starts last before the token, taken as the member the token is in (or
	 * at the type itself when none does), or at token 0 when there is no
	 * enclosing type, and walks forward to the token:
	 *
	 * - Each block on the way is one slot of a scope stack, holding the last
	 *   declaration of `name` in it. `}` pops the slot, so declarations in
	 *   closed blocks are forgotten. Initializer braces (`new Set<T>{…}`) open
	 *   no block.
	 * - A declaration is a type at the start of a statement or header,
	 *   followed by a name and then `=`, `;`, `:`, `,`, the `)` of a one
	 *   variable header, or `{` after `when T name`.
	 * - Header variables (`for (T x : xs)`, `catch (T e)`, `when T x`) wait in
	 *   `headerVariable` and become the first slot of the next block.
	 * - A variable other than a header variable is not in scope in its own
	 *   initializer.
	 *
	 * The innermost slot that holds a declaration wins; a header variable not
	 * yet given a block is returned first. Failing those, a parameter of the
	 * member, whose offset is then the member's.
	 */
	private variable(name: string, token: number): Variable | undefined {
		const wanted = name.toLowerCase();
		const offset = this.tokens.start[token];
		const [type] = this.enclosingTypes(offset);

		let scanStart = 0;
		let parameters: ReadonlyArray<{ name: string; type: string }> = [];
		let parameterOffset = 0;
		if (type) {
			let currentMember: ApexMember | undefined;
			for (const member of type.members) {
				if (
					member.offset <= offset &&
					(!currentMember || member.offset > currentMember.offset)
				) {
					currentMember = member;
				}
			}
			if (currentMember) {
				scanStart = this.tokenAt(currentMember.offset);
				parameters = currentMember.params;
				parameterOffset = currentMember.offset;
			} else {
				scanStart = this.tokenAt(type.offset);
			}
		}

		const scopes: Array<Variable | undefined> = [undefined];
		// `for (T x : xs)` and `catch (T e)` variables live in the next block.
		let headerVariable: Variable | undefined;
		for (let i = Math.max(0, scanStart); i < token; i++) {
			const tokenKind = this.kind(i);
			if (tokenKind === LBRACE && this.isInitializer(i)) {
				// `new Set<T>{a, b}` opens no scope. Nothing is declared inside it.
				if (this.pairs[i] > 0 && this.pairs[i] < token) {
					i = this.pairs[i];
				}
				continue;
			}
			if (
				tokenKind === RBRACE &&
				this.pairs[i] >= 0 &&
				this.isInitializer(this.pairs[i])
			) {
				continue;
			}
			if (tokenKind === LBRACE) {
				scopes.push(headerVariable);
				headerVariable = undefined;
				continue;
			}
			if (tokenKind === RBRACE) {
				scopes.pop();
				// An unbalanced `}` must not leave the walk without a scope.
				if (scopes.length === 0) {
					scopes.push(undefined);
				}
				continue;
			}
			if (tokenKind !== Kind.Ident) {
				continue;
			}

			// A declaration's type starts a statement or a header.
			const previousKind = this.kind(i - 1);
			const startsStatement =
				previousKind === LBRACE ||
				previousKind === RBRACE ||
				previousKind === SEMI ||
				previousKind === LPAREN ||
				previousKind === RPAREN ||
				(previousKind === Kind.Ident &&
					/^(final|when|else|do)$/.test(this.word(i - 1)));
			if (!startsStatement || NOT_A_TYPE.has(this.word(i))) {
				continue;
			}

			// `typeEnd` returns the token after the type: the declared name.
			const nameToken = this.typeEnd(i);
			if (
				nameToken < 0 ||
				this.kind(nameToken) !== Kind.Ident ||
				nameToken >= token + 1
			) {
				continue;
			}
			const afterName = this.kind(nameToken + 1);
			const isDeclaration =
				afterName === EQ ||
				afterName === SEMI ||
				afterName === COLON ||
				afterName === COMMA ||
				(afterName === RPAREN && previousKind === LPAREN) ||
				(afterName === LBRACE && this.word(i - 1) === "when");
			if (!isDeclaration) {
				continue;
			}

			const declaredNames = [nameToken];
			if (afterName === EQ || afterName === COMMA) {
				this.moreDeclarators(nameToken, declaredNames);
			}
			for (const declaredName of declaredNames) {
				if (declaredName > token || this.word(declaredName) !== wanted) {
					continue;
				}
				const declaration = {
					type: this.join(i, nameToken - 1),
					offset: this.tokens.start[declaredName],
				};
				// The name being declared is that variable, never a type spelled alike.
				if (declaredName === token) {
					return declaration;
				}
				const isInHeader =
					previousKind === LPAREN || this.word(i - 1) === "when";
				// `Foo foo = Foo.make()`: not in scope until its statement ends.
				if (
					!isInHeader &&
					afterName === EQ &&
					this.statementEnd(declaredName) >= token
				) {
					continue;
				}
				if (isInHeader) {
					headerVariable = declaration;
				} else {
					scopes[scopes.length - 1] = declaration;
				}
			}
		}

		// A header variable is also visible in its header and one-line body.
		if (headerVariable) {
			return headerVariable;
		}
		for (let i = scopes.length - 1; i >= 0; i--) {
			const declaration = scopes[i];
			if (declaration) {
				return declaration;
			}
		}

		const parameter = parameters.find(
			(candidate) => candidate.name.toLowerCase() === wanted,
		);
		return parameter && { type: parameter.type, offset: parameterOffset };
	}

	/** Whether a brace holds the values of `new T<...>{}` or `new T[]{}`. */
	private isInitializer(open: number): boolean {
		const before = this.kind(open - 1);
		return before === GT || before === RBRACKET;
	}

	/**
	 * The `;` or `}` ending the statement that contains a token, skipping
	 * matched brackets; the token count when there is none.
	 */
	private statementEnd(from: number): number {
		for (let i = from; i < this.tokens.count; i++) {
			const tokenKind = this.kind(i);
			if (tokenKind === SEMI || tokenKind === RBRACE) {
				return i;
			}
			if (
				(tokenKind === LPAREN ||
					tokenKind === LBRACE ||
					tokenKind === LBRACKET) &&
				this.pairs[i] > 0
			) {
				i = this.pairs[i];
			}
		}
		return this.tokens.count;
	}

	/**
	 * Appends to `names` the name tokens after commas in
	 * `T a = 1, b, c = f(x, y);`, skipping bracketed initializers. Stops at the
	 * end of the statement or an unmatched `)`.
	 */
	private moreDeclarators(first: number, names: number[]) {
		for (let i = first + 1; i < this.tokens.count; i++) {
			const tokenKind = this.kind(i);
			if (tokenKind === SEMI || tokenKind === RBRACE || tokenKind === RPAREN) {
				return;
			}
			if (
				(tokenKind === LPAREN ||
					tokenKind === LBRACE ||
					tokenKind === LBRACKET) &&
				this.pairs[i] > 0
			) {
				i = this.pairs[i];
				continue;
			}
			if (tokenKind !== COMMA || this.kind(i + 1) !== Kind.Ident) {
				continue;
			}
			const afterName = this.kind(i + 2);
			if (afterName === EQ || afterName === COMMA || afterName === SEMI) {
				names.push(i + 1);
			}
		}
	}

	/**
	 * Index after a type reference starting at a token, or -1: a dotted name,
	 * optional type arguments (each read recursively, at most 16 deep), then
	 * any number of `[]`. `>>` is two tokens, so nested arguments close.
	 */
	private typeEnd(at: number, depth = 0): number {
		if (depth > 16 || this.kind(at) !== Kind.Ident) {
			return -1;
		}
		let i = at + 1;
		while (this.kind(i) === DOT && this.kind(i + 1) === Kind.Ident) {
			i += 2;
		}
		if (this.kind(i) === LT) {
			i++;
			for (;;) {
				i = this.typeEnd(i, depth + 1);
				if (i < 0) {
					return -1;
				}
				if (this.kind(i) !== COMMA) {
					break;
				}
				i++;
			}
			if (this.kind(i) !== GT) {
				return -1;
			}
			i++;
		}
		while (this.kind(i) === LBRACKET && this.kind(i + 1) === RBRACKET) {
			i += 2;
		}
		return i;
	}

	/** Whether a dotted name ending here follows `new`. */
	private isConstructed(token: number): boolean {
		let first = token;
		while (
			this.kind(first - 1) === DOT &&
			this.kind(first - 2) === Kind.Ident
		) {
			first -= 2;
		}

		const next = this.kind(token + 1);
		return (
			this.word(first - 1) === "new" &&
			(next === LPAREN || next === LBRACKET || next === LBRACE || next === LT)
		);
	}

	/**
	 * The dotted names ending at a token, as written: `a.b.c` gives
	 * `[a, b, c]`. Undefined when something other than a name precedes a dot,
	 * or, unless `isType`, when the first name is a variable, which hides a
	 * type or namespace of that name.
	 */
	private identChainEndingAt(
		token: number,
		isType = false,
	): string[] | undefined {
		const chain = [this.raw(token)];
		let first = token;
		while (this.kind(first - 1) === DOT) {
			if (this.kind(first - 2) !== Kind.Ident) {
				return undefined;
			}
			first -= 2;
			chain.unshift(this.raw(first));
		}

		// A variable of that name hides the type or namespace.
		return !isType && this.variable(chain[0], first) ? undefined : chain;
	}

	/**
	 * Types of the arguments after a name, undefined for each one not known. The
	 * result itself is undefined when the name is not called.
	 */
	private arguments(name: number): Arguments | undefined {
		const open = name + 1;
		if (this.kind(open) !== LPAREN) {
			return undefined;
		}
		const close = this.pairs[open];
		if (close < 0) {
			return undefined;
		}
		if (close === open + 1) {
			return [];
		}

		// Split at top-level commas; the closing parenthesis ends the last one.
		const argumentTypes: Array<TypeUse | undefined> = [];
		let argumentStart = open + 1;
		for (let i = argumentStart; i <= close; i++) {
			const tokenKind = this.kind(i);
			if (
				i < close &&
				(tokenKind === LPAREN || tokenKind === LBRACKET || tokenKind === LBRACE)
			) {
				if (this.pairs[i] > 0) {
					i = this.pairs[i];
				}
			} else if (tokenKind === LT) {
				// Skip generics so `new Map<A, B>()` counts as one argument.
				const end = this.typeEnd(i - 1);
				if (end > i) {
					i = end - 1;
				}
			} else if (tokenKind === COMMA || i === close) {
				argumentTypes.push(this.argumentType(argumentStart, i - 1));
				argumentStart = i + 1;
			}
		}

		return argumentTypes;
	}

	/**
	 * Type of one argument spanning `first` to `last`. Undefined unless it is
	 * a single postfix expression of a known instance type; `true` and
	 * `false` are `Boolean`, and `null` is unknown since it fits any type.
	 */
	private argumentType(first: number, last: number): TypeUse | undefined {
		// Only a whole postfix expression; operators and casts change the type.
		if (this.expressionStart(last) !== first) {
			return undefined;
		}
		if (/^(?:null|true|false)$/.test(this.word(last)) && first === last) {
			return this.word(last) === "null"
				? undefined
				: { type: "Boolean", file: this.file };
		}
		const value = this.evaluate(last);
		return value && !value.isType ? value.use : undefined;
	}

	/** The token before `.name` or `?.name`. */
	private beforeDot(name: number): number {
		return this.kind(name - 2) === QUESTION ? name - 3 : name - 2;
	}

	/**
	 * Identifier token at or touching an offset, by binary search over the
	 * sorted, non-overlapping token ranges, or -1 when none is.
	 */
	private tokenAt(offset: number): number {
		const { count, start, end } = this.tokens;
		let low = 0;
		let high = count - 1;
		while (low <= high) {
			const mid = (low + high) >> 1;
			if (end[mid] < offset) {
				low = mid + 1;
			} else if (start[mid] > offset) {
				high = mid - 1;
			} else {
				// Between two touching tokens, prefer the identifier.
				if (this.kind(mid) === Kind.Ident) {
					return mid;
				}
				if (
					start[mid] === offset &&
					this.kind(mid - 1) === Kind.Ident &&
					end[mid - 1] === offset
				) {
					return mid - 1;
				}
				if (
					end[mid] === offset &&
					this.kind(mid + 1) === Kind.Ident &&
					start[mid + 1] === offset
				) {
					return mid + 1;
				}
				return -1;
			}
		}
		return -1;
	}

	/** Source text of tokens `from` to `to`, without the whitespace between. */
	private join(from: number, to: number): string {
		let joined = "";
		for (let i = from; i <= to; i++) {
			joined += this.raw(i);
		}
		return joined;
	}

	/** A token's kind; `Kind.Eof` outside the file, so look-around is safe. */
	private kind(i: number) {
		return i >= 0 && i < this.tokens.count ? this.tokens.kind[i] : Kind.Eof;
	}

	/** Token text, for any kind. */
	private raw(i: number) {
		return i >= 0 && i < this.tokens.count
			? this.tokens.text.slice(this.tokens.start[i], this.tokens.end[i])
			: "";
	}

	/** Lower-case text of an identifier; empty for other tokens. */
	private word(i: number) {
		return this.kind(i) === Kind.Ident ? this.raw(i).toLowerCase() : "";
	}
}

/** Type of a number literal from its suffix and decimal point. */
function numberType(literal: string): string {
	if (/l$/i.test(literal)) {
		return "Long";
	}
	if (/d$/i.test(literal)) {
		return "Double";
	}
	return literal.includes(".") ? "Decimal" : "Integer";
}

/** `Outer.Inner` for an inner type, the name alone otherwise. */
export const qualifiedName = ({ outer, name }: ApexType) =>
	outer === undefined ? name : `${outer}.${name}`;

/** Element of a list, set, iterator or array; undefined for other types. */
export function elementType(type: string): string | undefined {
	if (type.endsWith("[]")) {
		return type.slice(0, -2);
	}
	const match =
		/^(?:system\.|database\.)?(list|set|iterable|iterator)<(.+)>$/i.exec(type);
	return match?.[2];
}

/** Key and value types of a map, split at the top-level comma. */
function mapTypes(type: string): [string, string] | undefined {
	const match = /^(?:system\.)?map<(.+)>$/i.exec(type);
	if (!match) {
		return undefined;
	}

	let angleDepth = 0;
	for (let i = 0; i < match[1].length; i++) {
		const character = match[1][i];
		if (character === "<") {
			angleDepth++;
		} else if (character === ">") {
			angleDepth--;
		} else if (character === "," && angleDepth === 0) {
			return [match[1].slice(0, i), match[1].slice(i + 1)];
		}
	}
	return undefined;
}

/**
 * Result type of a collection method, or undefined when the type is not a
 * collection or the method is not known. `get`/`remove`/`next` return the
 * element on lists and iterators but not on sets, whose `remove` is Boolean.
 */
function collectionReturn(type: string, method: string): string | undefined {
	const element = elementType(type);
	const map = mapTypes(type);
	if (element === undefined && !map) {
		return undefined;
	}
	if (SAME_METHODS.has(method)) {
		return type;
	}
	if (map) {
		if (method === "get" || method === "remove" || method === "put") {
			return map[1];
		}
		if (method === "values") {
			return `List<${map[1]}>`;
		}
		if (method === "keyset") {
			return `Set<${map[0]}>`;
		}
	} else if (element !== undefined) {
		if (ELEMENT_METHODS.has(method) && !/^set</i.test(type)) {
			return element;
		}
		if (method === "iterator") {
			return `Iterator<${element}>`;
		}
	}
	return COLLECTION_RETURNS[method];
}

/**
 * Partner index of every bracket token, -1 where there is none, in one pass
 * with a stack of open brackets.
 *
 * Half-typed code is often unbalanced, so a closer that does not match the
 * innermost opener is handled as follows. A stray `)` or `]` stays unmatched
 * and changes nothing. A `}` discards the openers above the nearest `{`,
 * leaving them unmatched, and pairs with that `{`: a missing `)` inside a
 * block then spoils only that block, not the rest of the file. A `}` with no
 * open `{` empties the stack and stays unmatched. Openers still on the stack
 * at the end stay unmatched.
 */
function matchBrackets({ count, kind }: Tokens): Int32Array {
	const pairs = new Int32Array(count).fill(-1);
	const openers: number[] = [];
	for (let i = 0; i < count; i++) {
		const tokenKind = kind[i];
		if (
			tokenKind === LPAREN ||
			tokenKind === LBRACKET ||
			tokenKind === LBRACE
		) {
			openers.push(i);
		} else if (
			tokenKind === RPAREN ||
			tokenKind === RBRACKET ||
			tokenKind === RBRACE
		) {
			// The opener this closer needs.
			let open: number;
			if (tokenKind === RPAREN) {
				open = LPAREN;
			} else if (tokenKind === RBRACKET) {
				open = LBRACKET;
			} else {
				open = LBRACE;
			}
			const top = openers[openers.length - 1];
			if (top !== undefined && kind[top] === open) {
				openers.pop();
				pairs[i] = top;
				pairs[top] = i;
			} else if (tokenKind === RBRACE) {
				// Unbalanced input: discard the openers above the nearest `{`,
				// leaving them unmatched, and pair with that `{` if there is one.
				while (
					openers.length > 0 &&
					kind[openers[openers.length - 1]] !== LBRACE
				) {
					openers.pop();
				}
				const brace = openers.pop();
				if (brace !== undefined) {
					pairs[i] = brace;
					pairs[brace] = i;
				}
			}
		}
	}

	return pairs;
}
