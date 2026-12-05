/** Token kinds. Punctuation uses its own character code, so kinds below 32 are reserved. */
export const Kind = { Eof: 0, Ident: 1, Number: 2, String: 3 } as const;

/**
 * Tokens of one file as parallel typed arrays, which avoid allocating one
 * object per token. Comments and whitespace are not tokens; block
 * comments are kept in `docs` so that a declaration can find its doc comment.
 * The arrays may be longer than `count`; entries from `count` on are unused.
 */
export type Tokens = {
	readonly text: string;
	count: number;
	kind: Uint8Array;
	start: Uint32Array;
	end: Uint32Array;
	/**
	 * Every block comment as a flat run of triples [index of the token after
	 * it, comment start, comment end], ascending by token index.
	 */
	docs: number[];
};

const isIdentStart = (code: number) =>
	(code >= 97 && code <= 122) ||
	(code >= 65 && code <= 90) ||
	code === 95 ||
	code === 36;
const isDigit = (code: number) => code >= 48 && code <= 57;

/**
 * Splits Apex source into tokens in one pass over character codes.
 *
 * Never throws: unterminated strings end at the line break and unterminated
 * comments at end of file, so half-typed source still produces tokens.
 */
export function tokenize(text: string): Tokens {
	const length = text.length;
	// A first guess of one token per four characters; the arrays double when full.
	let capacity = Math.max(64, length >> 2);
	let kind = new Uint8Array(capacity);
	let start = new Uint32Array(capacity);
	let end = new Uint32Array(capacity);
	const docs: number[] = [];
	let count = 0;
	let i = 0;

	const push = (tokenKind: number, from: number, to: number) => {
		if (count === capacity) {
			capacity *= 2;
			const grownKind = new Uint8Array(capacity);
			const grownStart = new Uint32Array(capacity);
			const grownEnd = new Uint32Array(capacity);
			grownKind.set(kind);
			grownStart.set(start);
			grownEnd.set(end);
			kind = grownKind;
			start = grownStart;
			end = grownEnd;
		}
		kind[count] = tokenKind;
		start[count] = from;
		end[count] = to;
		count++;
	};

	while (i < length) {
		const code = text.charCodeAt(i);
		// Control characters, space, byte order mark and no-break space.
		if (code <= 32 || code === 0xfeff || code === 0xa0) {
			i++;
			continue;
		}

		if (isIdentStart(code)) {
			const from = i++;
			while (i < length) {
				const nextCode = text.charCodeAt(i);
				if (!isIdentStart(nextCode) && !isDigit(nextCode)) {
					break;
				}
				i++;
			}
			push(Kind.Ident, from, i);
			continue;
		}

		// `//` and `/*`; a lone `/` falls through to punctuation.
		if (code === 47) {
			const nextCode = text.charCodeAt(i + 1);
			if (nextCode === 47) {
				const lineBreak = text.indexOf("\n", i);
				i = lineBreak < 0 ? length : lineBreak + 1;
				continue;
			}
			if (nextCode === 42) {
				const close = text.indexOf("*/", i + 2);
				const to = close < 0 ? length : close + 2;
				docs.push(count, i, to);
				i = to;
				continue;
			}
		}

		// String literals in single quotes; `'''` text blocks run to the next `'''`.
		if (code === 39) {
			const from = i;
			if (text.startsWith("'''", i)) {
				const close = text.indexOf("'''", i + 3);
				i = close < 0 ? length : close + 3;
			} else {
				i++;
				while (i < length) {
					const nextCode = text.charCodeAt(i);
					if (nextCode === 92) {
						// A backslash escapes the character after it.
						i += 2;
					} else if (nextCode === 39) {
						i++;
						break;
					} else if (nextCode === 10) {
						break;
					} else {
						i++;
					}
				}
				// An escape at end of file steps past it.
				if (i > length) {
					i = length;
				}
			}
			push(Kind.String, from, i);
			continue;
		}

		// Digits, then letters and digits (suffixes such as `L`), and a `.`
		// only when a digit follows it.
		if (isDigit(code)) {
			const from = i++;
			while (i < length) {
				const nextCode = text.charCodeAt(i);
				if (isDigit(nextCode) || isIdentStart(nextCode)) {
					i++;
				} else if (nextCode === 46 && isDigit(text.charCodeAt(i + 1))) {
					i++;
				} else {
					break;
				}
			}
			push(Kind.Number, from, i);
			continue;
		}

		// Punctuation is its own character code; anything beyond ASCII is 127.
		push(code < 128 ? code : 127, i, i + 1);
		i++;
	}

	return { text, count, kind, start, end, docs };
}
