/**
 * The `@api` declaration whose name is at `offset` of a component's script,
 * as one line, and the doc comment right above it.
 */
export function apiDeclaration(
	script: string,
	offset: number,
): { declaration: string; documentation?: string } | undefined {
	const decorator = script.lastIndexOf("@api", offset);
	// Only blanks and modifiers (`get`, `set`, `static`) between it and the name.
	if (
		decorator < 0 ||
		!/^@api\s+(?:(?:get|set|static|async)\s+)*$/.test(
			script.slice(decorator, offset),
		)
	) {
		return undefined;
	}

	const end = script.indexOf("\n", offset);
	const declaration = script
		.slice(decorator, end < 0 ? undefined : end)
		.replace(/\s*\{.*$/, "")
		.replace(/\s+/g, " ")
		.trim();

	const comment = /\/\*\*((?:[^*]|\*(?!\/))*)\*\/\s*$/.exec(
		script.slice(0, decorator),
	);
	const documentation = comment?.[1]
		.split("\n")
		.map((line) => line.replace(/^\s*\*?\s?/, "").trimEnd())
		.join("\n")
		.trim();

	return documentation ? { declaration, documentation } : { declaration };
}
