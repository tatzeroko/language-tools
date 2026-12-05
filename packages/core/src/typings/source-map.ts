import type { Position } from "../apex/position";

const BASE64 =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Base64 VLQ, as source maps store numbers: the sign in the lowest bit, then
 * five bits per digit, least significant first, with the sixth bit set on
 * every digit but the last.
 */
function vlq(value: number): string {
	let remaining = value < 0 ? (-value << 1) | 1 : value << 1;
	let encoded = "";
	do {
		const digit = remaining & 31;
		remaining >>>= 5;
		encoded += BASE64[remaining > 0 ? digit | 32 : digit];
	} while (remaining > 0);

	return encoded;
}

/** A name in generated text and the place in a source file it comes from. */
export type Mapping = {
	readonly generated: Position;
	/** Relative to the generated file's folder. */
	readonly source: string;
	readonly original: Position;
	/** Length of the name; nothing after it maps to the source. */
	readonly length: number;
};

/**
 * A declaration map. Mappings must be in order of their generated position.
 *
 * Each segment stores its fields relative to the previous segment, as the
 * format requires; only the generated column starts again on each line.
 */
export function sourceMap(
	file: string,
	mappings: ReadonlyArray<Mapping>,
): string {
	const sources: string[] = [];
	const lines: string[][] = [[]];
	let previousSource = 0;
	let previousLine = 0;
	let previousColumn = 0;
	let previousGeneratedColumn = 0;
	for (const mapping of mappings) {
		while (lines.length <= mapping.generated.line) {
			lines.push([]);
			previousGeneratedColumn = 0;
		}

		let sourceIndex = sources.indexOf(mapping.source);
		if (sourceIndex < 0) {
			sourceIndex = sources.push(mapping.source) - 1;
		}

		// Start and end of the name, so nothing after it maps to the source.
		for (const offsetInName of [0, mapping.length]) {
			lines[lines.length - 1].push(
				vlq(mapping.generated.column + offsetInName - previousGeneratedColumn) +
					vlq(sourceIndex - previousSource) +
					vlq(mapping.original.line - previousLine) +
					vlq(mapping.original.column + offsetInName - previousColumn),
			);
			previousGeneratedColumn = mapping.generated.column + offsetInName;
			previousSource = sourceIndex;
			previousLine = mapping.original.line;
			previousColumn = mapping.original.column + offsetInName;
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

/**
 * Where a generated position comes from; undefined when no segment starts
 * exactly there. Reads only maps that `sourceMap` writes: four fields to a
 * segment, and when several segments start at the position, the last wins.
 */
export function originalPosition(
	map: string,
	line: number,
	column: number,
): (Position & { readonly source: string }) | undefined {
	const { sources, mappings } = JSON.parse(map) as {
		sources: string[];
		mappings: string;
	};
	let sourceIndex = 0;
	let sourceLine = 0;
	let sourceColumn = 0;
	let found: (Position & { source: string }) | undefined;
	for (const [generatedLine, segments] of mappings.split(";").entries()) {
		let generatedColumn = 0;
		if (generatedLine > line) {
			break;
		}

		for (const segment of segments ? segments.split(",") : []) {
			const [columnDelta, sourceDelta, lineDelta, sourceColumnDelta] =
				decode(segment);
			generatedColumn += columnDelta;
			sourceIndex += sourceDelta;
			sourceLine += lineDelta;
			sourceColumn += sourceColumnDelta;
			if (generatedLine === line && generatedColumn === column) {
				found = {
					source: sources[sourceIndex],
					line: sourceLine,
					column: sourceColumn,
				};
			}
		}
	}

	return found;
}

/** The numbers of one segment, the reverse of `vlq`. */
function decode(segment: string): number[] {
	const values: number[] = [];
	let value = 0;
	let shift = 0;
	for (const character of segment) {
		const digit = BASE64.indexOf(character);
		value |= (digit & 31) << shift;
		shift += 5;
		if (digit & 32) {
			continue;
		}

		values.push(value & 1 ? -(value >> 1) : value >> 1);
		value = 0;
		shift = 0;
	}

	return values;
}
