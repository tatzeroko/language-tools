import type { Position } from "../apex/position";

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
		if (index < 0) {
			index = sources.push(mapping.source) - 1;
		}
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

/** Where a generated position comes from; undefined when it is not mapped. */
export function originalPosition(
	map: string,
	line: number,
	column: number,
): (Position & { readonly source: string }) | undefined {
	const { sources, mappings } = JSON.parse(map) as {
		sources: string[];
		mappings: string;
	};
	let source = 0;
	let sourceLine = 0;
	let sourceColumn = 0;
	let found: (Position & { source: string }) | undefined;
	for (const [i, segments] of mappings.split(";").entries()) {
		let generated = 0;
		if (i > line) {
			break;
		}
		for (const segment of segments ? segments.split(",") : []) {
			const [g, s, l, c] = decode(segment);
			generated += g;
			source += s;
			sourceLine += l;
			sourceColumn += c;
			if (i === line && generated === column) {
				found = {
					source: sources[source],
					line: sourceLine,
					column: sourceColumn,
				};
			}
		}
	}
	return found;
}

function decode(segment: string): number[] {
	const out: number[] = [];
	let value = 0;
	let shift = 0;
	for (const character of segment) {
		const digit = BASE64.indexOf(character);
		value |= (digit & 31) << shift;
		shift += 5;
		if (digit & 32) {
			continue;
		}
		out.push(value & 1 ? -(value >> 1) : value >> 1);
		value = 0;
		shift = 0;
	}
	return out;
}
