export type LwcImport = {
	readonly module: string;
	/** Offset of the module name, without the quote. */
	readonly offset: number;
	/** Local name of the default import. */
	readonly local?: string;
};

export type LwcTag = {
	/** Component module, e.g. `c/childItem`. */
	readonly module: string;
	readonly offset: number;
	readonly length: number;
};

/**
 * Static and dynamic module imports of a script. Comments are blanked first, so
 * offsets stay valid; strings are left alone because module names are strings.
 */
export function lwcImports(text: string): LwcImport[] {
	const code = blankComments(text);
	const out: LwcImport[] = [];
	const pattern =
		/(?:^|[;}\s])(?:import\s+(?:([\w$]+)?[^'"`;()]*?\bfrom\s*)?|import\s*\(\s*|export\s+[^'"`;()]*?\bfrom\s*)(["'])([^"'\n]+)\2/g;
	for (const match of code.matchAll(pattern)) {
		const module = match[3];
		const local = match[1];
		out.push({
			module,
			offset: match.index + match[0].length - 1 - module.length,
			...(local && local !== "type" ? { local } : {}),
		});
	}
	return out;
}

/** Custom component tags of a template: `<c-child-item>` is `c/childItem`. */
export function lwcTags(html: string): LwcTag[] {
	const out: LwcTag[] = [];
	const text = html.replace(/<!--[\s\S]*?(?:-->|$)/g, (m) =>
		" ".repeat(m.length),
	);
	for (const match of text.matchAll(/<([a-z][a-z0-9]*)-([a-z][\w-]*)/g)) {
		const [, namespace, name] = match;
		if (namespace === "lightning") continue;
		out.push({
			module: `${namespace}/${name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase())}`,
			offset: match.index + 1,
			length: match[0].length - 1,
		});
	}
	return out;
}

function blankComments(text: string): string {
	let out = "";
	let from = 0;
	let i = 0;
	const blank = (to: number) => {
		out += text.slice(from, i) + text.slice(i, to).replace(/[^\n]/g, " ");
		from = to;
		i = to;
	};
	while (i < text.length) {
		const c = text[i];
		if (c === '"' || c === "'" || c === "`") {
			i++;
			while (i < text.length && text[i] !== c) {
				if (text[i] === "\\") i++;
				else if (text[i] === "\n" && c !== "`") break;
				i++;
			}
			i++;
		} else if (c === "/" && text[i + 1] === "/") {
			const end = text.indexOf("\n", i);
			blank(end < 0 ? text.length : end);
		} else if (c === "/" && text[i + 1] === "*") {
			const end = text.indexOf("*/", i + 2);
			blank(end < 0 ? text.length : end + 2);
		} else if (c === "/") {
			i = skipRegex(text, i);
		} else i++;
	}
	return out + text.slice(from);
}

/** Moves past a regular expression literal, or past a division sign. */
function skipRegex(text: string, at: number): number {
	const before = text.slice(Math.max(0, at - 80), at).trimEnd();
	if (
		!/(?:[=(,:;!&|?{}[\n+*%~^<>-]|\breturn|\btypeof|^)$/.test(before.slice(-8))
	)
		return at + 1;
	let inClass = false;
	for (let i = at + 1; i < text.length; i++) {
		const c = text[i];
		if (c === "\n") return at + 1;
		if (c === "\\") i++;
		else if (c === "[") inClass = true;
		else if (c === "]") inClass = false;
		else if (c === "/" && !inClass) return i + 1;
	}
	return at + 1;
}
