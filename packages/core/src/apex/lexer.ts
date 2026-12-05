/** Token kinds. Punctuation uses its own character code, so kinds below 32 are reserved. */
export const Kind = { Eof: 0, Ident: 1, Number: 2, String: 3 } as const;

/**
 * Tokens of one file as parallel arrays. Comments and whitespace are dropped;
 * `doc[i]` is the index into `docs` of a doc comment directly before token i, or -1.
 */
export type Tokens = {
	readonly text: string;
	count: number;
	kind: Uint8Array;
	start: Uint32Array;
	end: Uint32Array;
	/** Pairs of [token index, comment start, comment end], ascending by token index. */
	docs: number[];
};

const isIdentStart = (c: number) =>
	(c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95 || c === 36;
const isDigit = (c: number) => c >= 48 && c <= 57;

/**
 * Never throws: unterminated strings end at the line break and unterminated
 * comments at end of file, so half-typed source still produces tokens.
 */
export function tokenize(text: string): Tokens {
	const length = text.length;
	let capacity = Math.max(64, length >> 2);
	let kind = new Uint8Array(capacity);
	let start = new Uint32Array(capacity);
	let end = new Uint32Array(capacity);
	const docs: number[] = [];
	let count = 0;
	let i = 0;

	const push = (k: number, from: number, to: number) => {
		if (count === capacity) {
			capacity *= 2;
			const k2 = new Uint8Array(capacity);
			const s2 = new Uint32Array(capacity);
			const e2 = new Uint32Array(capacity);
			k2.set(kind);
			s2.set(start);
			e2.set(end);
			kind = k2;
			start = s2;
			end = e2;
		}
		kind[count] = k;
		start[count] = from;
		end[count] = to;
		count++;
	};

	while (i < length) {
		const c = text.charCodeAt(i);
		if (c <= 32 || c === 0xfeff || c === 0xa0) {
			i++;
			continue;
		}
		if (isIdentStart(c)) {
			const from = i++;
			while (i < length) {
				const d = text.charCodeAt(i);
				if (!isIdentStart(d) && !isDigit(d)) {
					break;
				}
				i++;
			}
			push(Kind.Ident, from, i);
			continue;
		}
		if (c === 47) {
			const next = text.charCodeAt(i + 1);
			if (next === 47) {
				const nl = text.indexOf("\n", i);
				i = nl < 0 ? length : nl + 1;
				continue;
			}
			if (next === 42) {
				const close = text.indexOf("*/", i + 2);
				const to = close < 0 ? length : close + 2;
				docs.push(count, i, to);
				i = to;
				continue;
			}
		}
		if (c === 39) {
			const from = i;
			if (text.startsWith("'''", i)) {
				const close = text.indexOf("'''", i + 3);
				i = close < 0 ? length : close + 3;
			} else {
				i++;
				while (i < length) {
					const d = text.charCodeAt(i);
					if (d === 92) {
						i += 2;
					} else if (d === 39) {
						i++;
						break;
					} else if (d === 10) {
						break;
					} else {
						i++;
					}
				}
				if (i > length) {
					i = length;
				}
			}
			push(Kind.String, from, i);
			continue;
		}
		if (isDigit(c)) {
			const from = i++;
			while (i < length) {
				const d = text.charCodeAt(i);
				if (isDigit(d) || isIdentStart(d)) {
					i++;
				} else if (d === 46 && isDigit(text.charCodeAt(i + 1))) {
					i++;
				} else {
					break;
				}
			}
			push(Kind.Number, from, i);
			continue;
		}
		push(c < 128 ? c : 127, i, i + 1);
		i++;
	}
	return { text, count, kind, start, end, docs };
}
