/** What a name in an inline SOQL query stands for. */
export type SoqlPlace =
	| {
			readonly kind: "field";
			/** The queried object, as written after FROM. */
			readonly object: string;
			/** Relationships then the field: `Owner.Manager.Name`. */
			readonly path: ReadonlyArray<string>;
			/** Which part of the path the offset is in. */
			readonly segment: number;
			/**
			 * In a child-relationship subquery, the parent query's object: then
			 * `object` is the relationship (`Kids__r`), not an object.
			 */
			readonly parent?: string;
	  }
	| { readonly kind: "object"; readonly object: string }
	/** The relationship a child subquery reads: `(SELECT … FROM Kids__r)`. */
	| {
			readonly kind: "relationship";
			readonly parent: string;
			readonly relationship: string;
	  }
	/** In the query, but neither: a keyword, a string, an alias. Not Apex. */
	| { readonly kind: "other" };

const OTHER: SoqlPlace = { kind: "other" };

/** Words of SOQL that are never fields or objects. */
const KEYWORDS = new Set(
	`select from where and or not in includes excludes like order by asc desc
	nulls first last limit offset group having rollup cube with security_enforced
	user_mode system_mode data category above below at above_or_below for view
	reference update tracking viewstat all rows using scope typeof when then else
	end null true false`.split(/\s+/),
);

/**
 * The object or field path at an offset of Apex source, if it is inside an
 * inline SOQL query (`[SELECT … FROM …]`): `other` for strings, keywords,
 * aliases, and wherever the object is not plain (child-relationship
 * subqueries, TYPEOF). Undefined outside queries and in bind expressions
 * (`:name`), which are Apex, and in SOSL.
 */
export function soqlAt(text: string, offset: number): SoqlPlace | undefined {
	const open = text.lastIndexOf("[", offset);
	if (open < 0) {
		return undefined;
	}
	const close = text.indexOf("]", open);
	if (close < offset || text.slice(open, offset).includes("]")) {
		return undefined;
	}
	const query = blankStrings(text.slice(open + 1, close));
	const at = offset - open - 1;
	if (!/^\s*select\b/i.test(query)) {
		return undefined;
	}

	// The innermost SELECT holding the offset, with its own subqueries blanked.
	let start = 0;
	let end = query.length;
	const stack: number[] = [];
	for (let i = 0; i < query.length; i++) {
		if (query[i] === "(") {
			stack.push(i);
		} else if (query[i] === ")") {
			const from = stack.pop();
			if (from !== undefined && from < at && at <= i && from >= start) {
				if (/^\(\s*select\b/i.test(query.slice(from))) {
					start = from + 1;
					end = i;
				}
			}
		}
	}
	const own = blankSubqueries(query.slice(start, end));
	const local = at - start;
	const from =
		/\bfrom\s+([A-Za-z_]\w*)(?:\s+(?!(?:where|with|order|group|limit|offset|for|using|update)\b)([A-Za-z_]\w*))?/i.exec(
			own,
		);
	if (!from) {
		return OTHER;
	}
	const object = from[1];
	const alias = from[2];
	const objectAt = from.index + from[0].indexOf(object, 4);

	// The dotted name around the offset.
	const isName = (c: string | undefined) => c !== undefined && /[\w.]/.test(c);
	let left = local;
	while (left > 0 && isName(own[left - 1])) {
		left--;
	}
	let right = local;
	while (right < own.length && isName(own[right])) {
		right++;
	}
	const name = own.slice(left, right);
	if (!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(name)) {
		return OTHER;
	}

	const before = own.slice(0, left).trimEnd();
	// Bind expressions are Apex.
	if (before.endsWith(":")) {
		return undefined;
	}
	if (/\btypeof\b/i.test(own)) {
		return OTHER;
	}
	const semiJoin = start === 0 || /\bin\s*\(\s*$/i.test(query.slice(0, start));
	// A child-relationship subquery reads a relationship of the parent's object.
	const parent = semiJoin
		? undefined
		: /\bfrom\s+([A-Za-z_]\w*)/i.exec(blankSubqueries(query))?.[1];
	if (!semiJoin && parent === undefined) {
		return OTHER;
	}
	if (left === objectAt && name === object) {
		return parent === undefined
			? { kind: "object", object }
			: { kind: "relationship", parent, relationship: object };
	}
	// The object's alias, and aliases of aggregates (`COUNT(Id) total`).
	if (left > objectAt && left <= objectAt + object.length + 1) {
		return OTHER;
	}
	if (before.endsWith(")")) {
		return OTHER;
	}
	const parts = name.split(".");
	if (KEYWORDS.has(parts[0].toLowerCase())) {
		return OTHER;
	}
	// A function, not a field: `COUNT(`, `toLabel(`.
	if (/^\s*\(/.test(own.slice(right))) {
		return OTHER;
	}
	const path =
		alias !== undefined &&
		parts.length > 1 &&
		parts[0].toLowerCase() === alias.toLowerCase()
			? parts.slice(1)
			: parts;
	const segment =
		path.length - (own.slice(local, right).match(/\./g)?.length ?? 0) - 1;
	if (segment < 0) {
		return OTHER;
	}
	return parent === undefined
		? { kind: "field", object, path, segment }
		: { kind: "field", object, path, segment, parent };
}

/** Replaces the contents of quoted strings with spaces. */
function blankStrings(text: string): string {
	return text.replace(/'(?:\\.|[^'\\])*'?/g, (m) =>
		`'${" ".repeat(Math.max(0, m.length - 2))}'`.slice(0, m.length),
	);
}

/** Replaces parenthesized SELECTs with spaces, keeping offsets. */
function blankSubqueries(text: string): string {
	let out = text;
	for (;;) {
		const m = /\(\s*select\b[^()]*(?:\([^()]*\)[^()]*)*\)/i.exec(out);
		if (!m) {
			return out;
		}
		out =
			out.slice(0, m.index) +
			" ".repeat(m[0].length) +
			out.slice(m.index + m[0].length);
	}
}
