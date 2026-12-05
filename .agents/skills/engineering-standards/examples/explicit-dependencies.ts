/**
 * Explicit, narrow dependencies: each function receives what it uses, so its
 * contract is visible in its signature and it can be tested alone.
 */

export type Span = {
	readonly file: string;
	readonly offset: number;
	readonly length: number;
};

export type Location = {
	readonly file: string;
	readonly line: number;
	readonly column: number;
};

/**
 * Converts spans to line and column locations, reading each target file once.
 * Spans in files that cannot be read are left out.
 *
 * Takes a `readText` callback instead of the whole service: the function only
 * reads files, and any source of text (disk, editor buffers, a test map) fits.
 */
export const toLocations = async (
	spans: ReadonlyArray<Span>,
	readText: (file: string) => Promise<string | undefined>,
): Promise<Location[]> => {
	const locations: Location[] = [];
	const lineStartsByFile = new Map<string, number[]>();

	for (const span of spans) {
		let lineStarts = lineStartsByFile.get(span.file);
		if (!lineStarts) {
			const text = await readText(span.file);
			if (text === undefined) {
				continue;
			}

			lineStarts = findLineStarts(text);
			lineStartsByFile.set(span.file, lineStarts);
		}

		locations.push({ file: span.file, ...positionAt(lineStarts, span.offset) });
	}

	return locations;
};

const findLineStarts = (text: string): number[] => {
	const lineStarts = [0];
	for (let i = 0; i < text.length; i++) {
		if (text[i] === "\n") {
			lineStarts.push(i + 1);
		}
	}

	return lineStarts;
};

/** Binary search over line starts, as a file may hold many spans. */
const positionAt = (lineStarts: ReadonlyArray<number>, offset: number) => {
	let low = 0;
	let high = lineStarts.length - 1;

	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if (lineStarts[middle] <= offset) {
			low = middle;
		} else {
			high = middle - 1;
		}
	}

	return { line: low, column: offset - lineStarts[low] };
};

/*
 * Avoid: passing a whole context to a function that needs one value. The
 * signature then hides what it really uses, and every test must build a
 * complete context.
 *
 *   const toLocations = async (context: ServerContext, spans: Span[]) => {
 *     const text = await context.state.service?.readText(...);
 *     ...
 *   };
 *
 * Passing the context is right when a function coordinates several of its
 * parts: reading options, mutating state and scheduling follow-up work.
 */
