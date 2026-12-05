/** A zero-based place in a text, counting columns in UTF-16 code units. */
export type Position = { readonly line: number; readonly column: number };

/** Zero-based line and column of an offset. */
export function positionAt(text: string, offset: number): Position {
	let line = 0;
	let lineStart = 0;
	for (;;) {
		const next = text.indexOf("\n", lineStart);
		if (next < 0 || next >= offset) {
			break;
		}
		lineStart = next + 1;
		line++;
	}

	return { line, column: offset - lineStart };
}
