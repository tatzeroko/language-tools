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
 * aliases, and wherever the object is not plain (TYPEOF, or a child-relationship
 * subquery whose parent query has no readable FROM). Undefined outside queries
 * and in bind expressions (`:name`), which are Apex, and in SOSL.
 *
 * Works on text alone. Strings and nested SELECTs are blanked with spaces of
 * the same length, so offsets into the query stay valid throughout.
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
	const queryOffset = offset - open - 1;
	if (!/^\s*select\b/i.test(query)) {
		return undefined;
	}

	// The innermost SELECT holding the offset, with its own subqueries blanked.
	// Parentheses close inner first, so once a subquery is chosen, `from >= start`
	// keeps the enclosing ones from replacing it.
	let start = 0;
	let end = query.length;
	const openParens: number[] = [];
	for (let i = 0; i < query.length; i++) {
		if (query[i] === "(") {
			openParens.push(i);
		} else if (query[i] === ")") {
			const from = openParens.pop();
			if (
				from !== undefined &&
				from < queryOffset &&
				queryOffset <= i &&
				from >= start
			) {
				if (/^\(\s*select\b/i.test(query.slice(from))) {
					start = from + 1;
					end = i;
				}
			}
		}
	}
	const ownQuery = blankSubqueries(query.slice(start, end));
	const localOffset = queryOffset - start;

	// The object after FROM, and an optional alias that is not a clause keyword.
	const fromClause =
		/\bfrom\s+([A-Za-z_]\w*)(?:\s+(?!(?:where|with|order|group|limit|offset|for|using|update)\b)([A-Za-z_]\w*))?/i.exec(
			ownQuery,
		);
	if (!fromClause) {
		return OTHER;
	}
	const object = fromClause[1];
	const alias = fromClause[2];
	const objectOffset = fromClause.index + fromClause[0].indexOf(object, 4);

	// The dotted name around the offset.
	const isNameCharacter = (character: string | undefined) =>
		character !== undefined && /[\w.]/.test(character);
	let left = localOffset;
	while (left > 0 && isNameCharacter(ownQuery[left - 1])) {
		left--;
	}
	let right = localOffset;
	while (right < ownQuery.length && isNameCharacter(ownQuery[right])) {
		right++;
	}
	const name = ownQuery.slice(left, right);
	if (!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(name)) {
		return OTHER;
	}

	const before = ownQuery.slice(0, left).trimEnd();
	// Bind expressions are Apex.
	if (before.endsWith(":")) {
		return undefined;
	}
	if (/\btypeof\b/i.test(ownQuery)) {
		return OTHER;
	}

	// The top-level query and semi-joins (`Id IN (SELECT …)`) read an object.
	const readsObject =
		start === 0 || /\bin\s*\(\s*$/i.test(query.slice(0, start));
	// A child-relationship subquery reads a relationship of the parent's object.
	const parent = readsObject
		? undefined
		: /\bfrom\s+([A-Za-z_]\w*)/i.exec(blankSubqueries(query))?.[1];
	if (!readsObject && parent === undefined) {
		return OTHER;
	}

	if (left === objectOffset && name === object) {
		return parent === undefined
			? { kind: "object", object }
			: { kind: "relationship", parent, relationship: object };
	}

	// The object's alias, when one space separates them.
	if (left > objectOffset && left <= objectOffset + object.length + 1) {
		return OTHER;
	}
	// Aliases of aggregates (`COUNT(Id) total`).
	if (before.endsWith(")")) {
		return OTHER;
	}
	const parts = name.split(".");
	if (KEYWORDS.has(parts[0].toLowerCase())) {
		return OTHER;
	}
	// A function, not a field: `COUNT(`, `toLabel(`.
	if (/^\s*\(/.test(ownQuery.slice(right))) {
		return OTHER;
	}

	// `a.Owner.Name` with alias `a` is the path `Owner.Name` of the object.
	const path =
		alias !== undefined &&
		parts.length > 1 &&
		parts[0].toLowerCase() === alias.toLowerCase()
			? parts.slice(1)
			: parts;
	// Dots after the offset count back from the last segment; on an alias it is -1.
	const segment =
		path.length -
		(ownQuery.slice(localOffset, right).match(/\./g)?.length ?? 0) -
		1;
	if (segment < 0) {
		return OTHER;
	}

	return parent === undefined
		? { kind: "field", object, path, segment }
		: { kind: "field", object, path, segment, parent };
}

/**
 * Replaces the contents of quoted strings with spaces, keeping the quotes and
 * the length. An unterminated string runs to the end of the text.
 */
function blankStrings(text: string): string {
	return text.replace(/'(?:\\.|[^'\\])*'?/g, (literal) =>
		`'${" ".repeat(Math.max(0, literal.length - 2))}'`.slice(0, literal.length),
	);
}

/**
 * Replaces parenthesized SELECTs with spaces, keeping offsets, and repeats
 * until none matches. A SELECT matches when the parentheses inside it nest at
 * most one level: one holding a subquery without parentheses of its own is
 * blanked whole with it, and one holding a subquery with its own parentheses
 * matches only after that subquery is blanked. A SELECT holding deeper
 * parentheses that are not a SELECT, as in `WHERE (a AND (b))`, never matches
 * and stays.
 */
function blankSubqueries(text: string): string {
	let blanked = text;
	for (;;) {
		const subquery = /\(\s*select\b[^()]*(?:\([^()]*\)[^()]*)*\)/i.exec(
			blanked,
		);
		if (!subquery) {
			return blanked;
		}
		blanked =
			blanked.slice(0, subquery.index) +
			" ".repeat(subquery[0].length) +
			blanked.slice(subquery.index + subquery[0].length);
	}
}
