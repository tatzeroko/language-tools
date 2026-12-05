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

type Variable = { readonly type: string; readonly offset: number };

const NOTHING: ReferenceResult = { references: [] };

const ELEMENT_METHODS = new Set(["get", "remove", "next"]);
const SAME_METHODS = new Set(["clone", "deepclone"]);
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

/** Resolves identifiers of one file. Tokenizes once; create per text version. */
export class FileResolver {
	private readonly tokens: Tokens;
	private readonly types: ReadonlyArray<IndexedType>;
	private readonly pairs: Int32Array;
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

	/** Calls back for every identifier spelled `name`, ignoring case. */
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

	/** First token of the postfix expression ending at a token. */
	private expressionStart(end: number): number {
		let at = end;
		for (;;) {
			const k = this.kind(at);
			if (k === RPAREN || k === RBRACKET || k === RBRACE) {
				const open = this.pairs[at];
				if (open < 0) {
					return -1;
				}
				at = open;
				const before = this.kind(at - 1);
				if (before === RPAREN || before === RBRACKET) {
					at--;
					continue;
				}
				if (before === GT) {
					let depth = 0;
					for (at--; at >= 0; at--) {
						if (this.kind(at) === GT) {
							depth++;
						} else if (this.kind(at) === LT && --depth === 0) {
							break;
						}
					}
					at--;
				} else if (
					before === Kind.Ident &&
					!KEYWORDS_BEFORE_PAREN.has(this.word(at - 1))
				) {
					at--;
				} else {
					return at;
				}
			} else if (k !== Kind.Ident && k !== Kind.String && k !== Kind.Number) {
				return -1;
			}
			if (this.kind(at - 1) === DOT) {
				at = this.beforeDot(at);
				continue;
			}
			return this.word(at - 1) === "new" ? at - 1 : at;
		}
	}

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

	/** Whether a name is an argument of a generic type, as in `List<Name>`. */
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

	/** `(Name) operand`. */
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

	private typeReference(name: string): ReferenceResult {
		return {
			references: this.index
				.resolveType(name, this.file)
				.map((target) => ({ kind: "type", target })),
		};
	}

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

	private fit(
		argument: TypeUse | undefined,
		parameter: TypeUse,
	): "exact" | "maybe" | "no" {
		if (!argument) {
			return "maybe";
		}
		const a = this.index.canonicalType(argument.type, argument.file);
		const p = this.index.canonicalType(parameter.type, parameter.file);
		if (a === p) {
			return "exact";
		}
		const left = this.classify(argument);
		const right = this.classify(parameter);
		if (!left || !right) {
			return "maybe";
		}
		// A workspace class may extend or implement the platform's.
		const mixed = [left.kind, right.kind];
		if (mixed.includes("platform") && mixed.includes("workspace")) {
			return "maybe";
		}
		if (left.kind !== right.kind) {
			return "no";
		}
		if (left.kind === "workspace" && right.kind === "workspace") {
			return this.index.isSubtype(left.type, right.type) === false
				? "no"
				: "maybe";
		}
		if (left.kind === "primitive" && right.kind === "primitive") {
			return left.group === right.group ? "maybe" : "no";
		}
		if (left.kind === "collection" && right.kind === "collection") {
			return left.group === right.group ? "maybe" : "no";
		}
		return "maybe";
	}

	/** Broad category of a type, or undefined when it may accept anything. */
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

	/** Type of the expression whose last token is `end`. */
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

	private evaluatePostfix(end: number): Value | undefined {
		const k = this.kind(end);
		if (k === Kind.String) {
			return this.instance("String");
		}
		if (k === Kind.Number) {
			return this.instance(numberType(this.raw(end)));
		}
		if (k === Kind.Ident) {
			return this.evaluateName(end);
		}
		const open = this.pairs[end];
		if (open < 0) {
			return undefined;
		}
		if (k === RBRACKET) {
			if (/^(select|find)$/.test(this.word(open + 1))) {
				return this.soql(open, end);
			}
			const base = this.evaluate(open - 1);
			const element = base && elementType(base.use.type);
			return element
				? { use: { type: element, file: base.use.file }, isType: false }
				: undefined;
		}
		if (k === RBRACE) {
			return this.construction(open);
		}
		if (k !== RPAREN) {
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

	private evaluateName(token: number): Value | undefined {
		const word = this.word(token);
		if (this.kind(token - 1) === DOT) {
			const receiver = this.evaluate(this.beforeDot(token));
			if (receiver) {
				if (receiver.isType) {
					if (word === "class") {
						return this.instance("System.Type");
					}
					const token_ = this.sobjectToken(receiver.use, word);
					if (token_) {
						return token_;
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
		let at = open - 1;
		let suffix = "";
		while (this.kind(at) === RBRACKET && this.pairs[at] >= 0) {
			suffix += "[]";
			at = this.pairs[at] - 1;
		}
		const last = at;
		if (this.kind(at) === GT) {
			let depth = 0;
			for (; at >= 0; at--) {
				if (this.kind(at) === GT) {
					depth++;
				} else if (this.kind(at) === LT && --depth === 0) {
					break;
				}
			}
			at--;
		}
		while (this.kind(at) === Kind.Ident && this.kind(at - 1) === DOT) {
			at -= 2;
		}
		if (this.kind(at) !== Kind.Ident || this.word(at - 1) !== "new") {
			return undefined;
		}
		return this.instance(this.join(at, last) + suffix);
	}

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
			const k = this.kind(i);
			if (k === LPAREN || k === LBRACKET || k === LBRACE) {
				if (this.pairs[i] < 0) {
					return undefined;
				}
				i = this.pairs[i];
			} else if (k !== Kind.Ident && k !== DOT && k !== QUESTION) {
				return undefined;
			} else if (k === Kind.Ident && this.word(i) === "instanceof") {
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
			const k = this.kind(i);
			if (k === LPAREN || k === LBRACKET || k === LBRACE) {
				if (this.pairs[i] < 0) {
					return false;
				}
				i = this.pairs[i];
			} else if (k === PLUS) {
				hasPlus = true;
			} else if (k === Kind.String) {
				// Not `'a'.length() + 1`, whose operand is a number.
				if (this.kind(i + 1) !== DOT) {
					hasString = true;
				}
			} else if (k !== Kind.Ident && k !== Kind.Number && k !== DOT) {
				return false;
			}
		}
		return hasString && hasPlus;
	}

	private soql(open: number, close: number): Value | undefined {
		let depth = 0;
		for (let i = open + 1; i < close; i++) {
			const k = this.kind(i);
			if (k === LPAREN) {
				depth++;
			} else if (k === RPAREN) {
				depth--;
			} else if (depth === 0 && this.word(i) === "from") {
				return this.instance(`List<${this.raw(i + 1)}>`);
			}
		}
		return undefined;
	}

	/** Innermost first. */
	private enclosingTypes(offset: number): ApexType[] {
		return this.types
			.map(({ type }) => type)
			.filter((type) => type.offset <= offset && offset < type.end)
			.sort((a, b) => b.offset - a.offset);
	}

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

	/** Local variable or parameter visible at a token. */
	private variable(name: string, token: number): Variable | undefined {
		const wanted = name.toLowerCase();
		const offset = this.tokens.start[token];
		const [type] = this.enclosingTypes(offset);
		let from = 0;
		let params: ReadonlyArray<{ name: string; type: string }> = [];
		let paramStart = 0;
		if (type) {
			let best: ApexMember | undefined;
			for (const member of type.members) {
				if (member.offset <= offset && (!best || member.offset > best.offset)) {
					best = member;
				}
			}
			if (best) {
				from = this.tokenAt(best.offset);
				params = best.params;
				paramStart = best.offset;
			} else {
				from = this.tokenAt(type.offset);
			}
		}
		const scopes: Array<Variable | undefined> = [undefined];
		// `for (T x : xs)` and `catch (T e)` variables live in the next block.
		let pending: Variable | undefined;
		for (let i = Math.max(0, from); i < token; i++) {
			const k = this.kind(i);
			if (k === LBRACE && this.isInitializer(i)) {
				// `new Set<T>{a, b}` opens no scope. Nothing is declared inside it.
				if (this.pairs[i] > 0 && this.pairs[i] < token) {
					i = this.pairs[i];
				}
				continue;
			}
			if (
				k === RBRACE &&
				this.pairs[i] >= 0 &&
				this.isInitializer(this.pairs[i])
			) {
				continue;
			}
			if (k === LBRACE) {
				scopes.push(pending);
				pending = undefined;
				continue;
			}
			if (k === RBRACE) {
				scopes.pop();
				if (scopes.length === 0) {
					scopes.push(undefined);
				}
				continue;
			}
			if (k !== Kind.Ident) {
				continue;
			}
			const before = this.kind(i - 1);
			const starts =
				before === LBRACE ||
				before === RBRACE ||
				before === SEMI ||
				before === LPAREN ||
				before === RPAREN ||
				(before === Kind.Ident &&
					/^(final|when|else|do)$/.test(this.word(i - 1)));
			if (!starts || NOT_A_TYPE.has(this.word(i))) {
				continue;
			}
			const end = this.typeEnd(i);
			if (end < 0 || this.kind(end) !== Kind.Ident || end >= token + 1) {
				continue;
			}
			const after = this.kind(end + 1);
			const declares =
				after === EQ ||
				after === SEMI ||
				after === COLON ||
				after === COMMA ||
				(after === RPAREN && before === LPAREN) ||
				(after === LBRACE && this.word(i - 1) === "when");
			if (!declares) {
				continue;
			}
			const names = [end];
			if (after === EQ || after === COMMA) {
				this.moreDeclarators(end, names);
			}
			for (const at of names) {
				if (at > token || this.word(at) !== wanted) {
					continue;
				}
				const found = {
					type: this.join(i, end - 1),
					offset: this.tokens.start[at],
				};
				// The name being declared is that variable, never a type spelled alike.
				if (at === token) {
					return found;
				}
				const inHeader = before === LPAREN || this.word(i - 1) === "when";
				// `Foo foo = Foo.make()`: not in scope until its statement ends.
				if (!inHeader && after === EQ && this.statementEnd(at) >= token) {
					continue;
				}
				if (inHeader) {
					pending = found;
				} else {
					scopes[scopes.length - 1] = found;
				}
			}
		}
		// A header variable is also visible in its header and one-line body.
		if (pending) {
			return pending;
		}
		for (let i = scopes.length - 1; i >= 0; i--) {
			const found = scopes[i];
			if (found) {
				return found;
			}
		}
		const param = params.find((p) => p.name.toLowerCase() === wanted);
		return param && { type: param.type, offset: paramStart };
	}

	/** Whether a brace holds the values of `new T<...>{}` or `new T[]{}`. */
	private isInitializer(open: number): boolean {
		const before = this.kind(open - 1);
		return before === GT || before === RBRACKET;
	}

	private statementEnd(from: number): number {
		for (let i = from; i < this.tokens.count; i++) {
			const k = this.kind(i);
			if (k === SEMI || k === RBRACE) {
				return i;
			}
			if (
				(k === LPAREN || k === LBRACE || k === LBRACKET) &&
				this.pairs[i] > 0
			) {
				i = this.pairs[i];
			}
		}
		return this.tokens.count;
	}

	/** Names after commas in `T a = 1, b, c = f(x, y);`. */
	private moreDeclarators(first: number, names: number[]) {
		for (let i = first + 1; i < this.tokens.count; i++) {
			const k = this.kind(i);
			if (k === SEMI || k === RBRACE || k === RPAREN) {
				return;
			}
			if (
				(k === LPAREN || k === LBRACE || k === LBRACKET) &&
				this.pairs[i] > 0
			) {
				i = this.pairs[i];
				continue;
			}
			if (k !== COMMA || this.kind(i + 1) !== Kind.Ident) {
				continue;
			}
			const after = this.kind(i + 2);
			if (after === EQ || after === COMMA || after === SEMI) {
				names.push(i + 1);
			}
		}
	}

	/** Index after a type reference starting at a token, or -1. */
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
		let at = token;
		while (this.kind(at - 1) === DOT && this.kind(at - 2) === Kind.Ident) {
			at -= 2;
		}
		const next = this.kind(token + 1);
		return (
			this.word(at - 1) === "new" &&
			(next === LPAREN || next === LBRACKET || next === LBRACE || next === LT)
		);
	}

	private identChainEndingAt(
		token: number,
		isType = false,
	): string[] | undefined {
		const chain = [this.raw(token)];
		let at = token;
		while (this.kind(at - 1) === DOT) {
			if (this.kind(at - 2) !== Kind.Ident) {
				return undefined;
			}
			at -= 2;
			chain.unshift(this.raw(at));
		}
		// A variable of that name hides the type or namespace.
		return !isType && this.variable(chain[0], at) ? undefined : chain;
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
		const out: Array<TypeUse | undefined> = [];
		let from = open + 1;
		for (let i = from; i <= close; i++) {
			const k = this.kind(i);
			if (i < close && (k === LPAREN || k === LBRACKET || k === LBRACE)) {
				if (this.pairs[i] > 0) {
					i = this.pairs[i];
				}
			} else if (k === LT) {
				// Skip generics so `new Map<A, B>()` counts as one argument.
				const end = this.typeEnd(i - 1);
				if (end > i) {
					i = end - 1;
				}
			} else if (k === COMMA || i === close) {
				out.push(this.argumentType(from, i - 1));
				from = i + 1;
			}
		}
		return out;
	}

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

	private join(from: number, to: number): string {
		let out = "";
		for (let i = from; i <= to; i++) {
			out += this.raw(i);
		}
		return out;
	}

	private kind(i: number) {
		return i >= 0 && i < this.tokens.count ? this.tokens.kind[i] : Kind.Eof;
	}

	/** Token text, for any kind. */
	private raw(i: number) {
		return i >= 0 && i < this.tokens.count
			? this.tokens.text.slice(this.tokens.start[i], this.tokens.end[i])
			: "";
	}

	private word(i: number) {
		return this.kind(i) === Kind.Ident ? this.raw(i).toLowerCase() : "";
	}
}

function numberType(literal: string): string {
	if (/l$/i.test(literal)) {
		return "Long";
	}
	if (/d$/i.test(literal)) {
		return "Double";
	}
	return literal.includes(".") ? "Decimal" : "Integer";
}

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

function mapTypes(type: string): [string, string] | undefined {
	const match = /^(?:system\.)?map<(.+)>$/i.exec(type);
	if (!match) {
		return undefined;
	}
	let depth = 0;
	for (let i = 0; i < match[1].length; i++) {
		const c = match[1][i];
		if (c === "<") {
			depth++;
		} else if (c === ">") {
			depth--;
		} else if (c === "," && depth === 0) {
			return [match[1].slice(0, i), match[1].slice(i + 1)];
		}
	}
	return undefined;
}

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

function matchBrackets({ count, kind }: Tokens): Int32Array {
	const pairs = new Int32Array(count).fill(-1);
	const stack: number[] = [];
	for (let i = 0; i < count; i++) {
		const k = kind[i];
		if (k === LPAREN || k === LBRACKET || k === LBRACE) {
			stack.push(i);
		} else if (k === RPAREN || k === RBRACKET || k === RBRACE) {
			const open = k === RPAREN ? LPAREN : k === RBRACKET ? LBRACKET : LBRACE;
			const top = stack[stack.length - 1];
			// Unbalanced input: leave both unmatched and resynchronise on braces.
			if (top !== undefined && kind[top] === open) {
				stack.pop();
				pairs[i] = top;
				pairs[top] = i;
			} else if (k === RBRACE) {
				while (stack.length > 0 && kind[stack[stack.length - 1]] !== LBRACE) {
					stack.pop();
				}
				const brace = stack.pop();
				if (brace !== undefined) {
					pairs[i] = brace;
					pairs[brace] = i;
				}
			}
		}
	}
	return pairs;
}
