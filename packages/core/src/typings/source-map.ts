const BASE64 =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function vlq(value: number): string {
	let rest = value < 0 ? (-value << 1) | 1 : value << 1;
	let out = "";
	do {
		const digit = rest & 31;
		rest >>>= 5;
		out += BASE64[rest > 0 ? digit | 32 : digit];
	} while (rest > 0);
	return out;
}

export type Position = { readonly line: number; readonly column: number };

export function positionAt(text: string, offset: number): Position {
	const before = text.slice(0, offset);
	const lineStart = before.lastIndexOf("\n") + 1;
	return {
		line: before.split("\n").length - 1,
		column: offset - lineStart,
	};
}

/** A declaration map with one mapped span, from `generated` to `source`. */
export function singleMapping(
	file: string,
	sourcePath: string,
	generated: Position,
	source: Position,
	length: number,
): string {
	const start =
		vlq(generated.column) + vlq(0) + vlq(source.line) + vlq(source.column);
	const end = vlq(length) + vlq(0) + vlq(0) + vlq(length);
	return JSON.stringify({
		version: 3,
		file,
		sourceRoot: "",
		sources: [sourcePath],
		names: [],
		mappings: `${";".repeat(generated.line)}${start},${end}`,
	});
}
