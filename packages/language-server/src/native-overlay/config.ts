
/** Nearest jsconfig or tsconfig at or below the project root. */
function findConfig(file: string, root: string): string | undefined {
	for (
		let folder = path.posix.dirname(file);
		folder.length >= root.length;
		folder = path.posix.dirname(folder)
	)
		for (const name of ["tsconfig.json", "jsconfig.json"])
			if (existsSync(`${folder}/${name}`)) return `${folder}/${name}`;
	return undefined;
}

function parseJsonc(text: string): Record<string, unknown> | undefined {
	const plain = text.replace(
		/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
		(_, string: string | undefined) => string ?? "",
	);
	try {
		const value: unknown = JSON.parse(plain.replace(/,(\s*[}\]])/g, "$1"));
		return typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

