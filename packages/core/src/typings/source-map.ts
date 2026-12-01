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
	let line = 0;
	let lineStart = 0;
	for (;;) {
		const next = text.indexOf("\n", lineStart);
		if (next < 0 || next >= offset) break;
		lineStart = next + 1;
		line++;
	}
	return { line, column: offset - lineStart };
}

export type Mapping = {
	readonly generated: Position;
	readonly source: string;
	readonly original: Position;
	readonly length: number;
};

/** A declaration map. Mappings must be in order of their generated position. */
export function sourceMap(
	file: string,
	mappings: ReadonlyArray<Mapping>,
): string {
	const sources: string[] = [];
	const lines: string[][] = [[]];
	let source = 0;
	let line = 0;
	let column = 0;
	let generatedColumn = 0;
	for (const mapping of mappings) {
		while (lines.length <= mapping.generated.line) {
			lines.push([]);
			generatedColumn = 0;
		}
		let index = sources.indexOf(mapping.source);
		if (index < 0) index = sources.push(mapping.source) - 1;
		// Start and end of the name, so nothing after it maps to the source.
		for (const add of [0, mapping.length]) {
			lines[lines.length - 1].push(
				vlq(mapping.generated.column + add - generatedColumn) +
					vlq(index - source) +
					vlq(mapping.original.line - line) +
					vlq(mapping.original.column + add - column),
			);
			generatedColumn = mapping.generated.column + add;
			source = index;
			line = mapping.original.line;
			column = mapping.original.column + add;
		}
	}
	return JSON.stringify({
		version: 3,
		file,
		sourceRoot: "",
		sources,
		names: [],
		mappings: lines.map((segments) => segments.join(",")).join(";"),
	});
}
