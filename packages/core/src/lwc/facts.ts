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
	/** Attributes written in the start tag, in order. */
	readonly attributes: ReadonlyArray<LwcAttribute>;
};

export type LwcAttribute = {
	/** As written, e.g. `record-id` or `lwc:spread`. */
	readonly name: string;
	readonly offset: number;
};

/** A public property or method of a component, declared with `@api`. */
export type LwcApi = {
	readonly name: string;
	/** Offset of the name. */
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
		if (namespace === "lightning") {
			continue;
		}
		out.push({
			module: `${namespace}/${name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase())}`,
			offset: match.index + 1,
			length: match[0].length - 1,
			attributes: attributesFrom(text, match.index + match[0].length),
		});
	}
	return out;
}

/**
 * Attributes of a start tag, from the end of its name to `>`. Tolerates a
 * tag that is still being typed: it stops at the end of the text.
 */
function attributesFrom(text: string, from: number): LwcAttribute[] {
	const out: LwcAttribute[] = [];
	const pattern =
		/\s*([^\s"'>/=]+)(?:\s*=\s*(?:"[^"]*"?|'[^']*'?|[^\s>]+))?|\s*\/(?!>)/y;
	pattern.lastIndex = from;
	for (
		let m = pattern.exec(text);
		m !== null && m[0] !== "";
		m = pattern.exec(text)
	) {
		if (m[1]) {
			out.push({ name: m[1], offset: m.index + m[0].indexOf(m[1]) });
		}
		if (pattern.lastIndex >= text.length) {
			break;
		}
	}
	return out;
}

/**
 * The property an attribute of a component sets, as the LWC template compiler
 * maps it: `record-id` sets `recordId`, `tabindex` sets `tabIndex` and
 * `aria-describedby` sets `ariaDescribedBy`. Undefined for what stays an
 * attribute (`class`, `style`, `slot`, `key`, `exportparts`, `data-*`),
 * event handlers and directives.
 */
export const propertyOfAttribute = (name: string): string | undefined => {
	if (
		!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name) ||
		NOT_A_PROPERTY.test(name)
	) {
		return undefined;
	}
	return (
		SPECIAL_PROPERTIES.get(name) ??
		name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase())
	);
};

/** Attributes LWC keeps as attributes on a component, and event handlers. */
const NOT_A_PROPERTY =
	/^(?:class|style|slot|key|exportparts|on[a-z]+|data-.*)$/;

/** Attributes whose property is not their camel case, after the LWC compiler. */
const SPECIAL_PROPERTIES = new Map<string, string>([
	...[
		"accessKey",
		"readOnly",
		"tabIndex",
		"bgColor",
		"colSpan",
		"rowSpan",
		"contentEditable",
		"crossOrigin",
		"dateTime",
		"formAction",
		"isMap",
		"maxLength",
		"minLength",
		"noValidate",
		"useMap",
	].map((property): [string, string] => [property.toLowerCase(), property]),
	["for", "htmlFor"],
	// ARIA reflection: `aria-x` sets `ariaX` with the spec's capitals.
	...[
		"ActiveDescendant",
		"Atomic",
		"AutoComplete",
		"Busy",
		"Checked",
		"ColCount",
		"ColIndex",
		"ColIndexText",
		"ColSpan",
		"Controls",
		"Current",
		"DescribedBy",
		"Description",
		"Details",
		"Disabled",
		"ErrorMessage",
		"Expanded",
		"FlowTo",
		"HasPopup",
		"Hidden",
		"Invalid",
		"KeyShortcuts",
		"Label",
		"LabelledBy",
		"Level",
		"Live",
		"Modal",
		"MultiLine",
		"MultiSelectable",
		"Orientation",
		"Owns",
		"Placeholder",
		"PosInSet",
		"Pressed",
		"ReadOnly",
		"Relevant",
		"Required",
		"RoleDescription",
		"RowCount",
		"RowIndex",
		"RowIndexText",
		"RowSpan",
		"Selected",
		"SetSize",
		"Sort",
		"ValueMax",
		"ValueMin",
		"ValueNow",
		"ValueText",
		"BrailleLabel",
		"BrailleRoleDescription",
	].map((name): [string, string] => [
		`aria-${name.toLowerCase()}`,
		`aria${name}`,
	]),
]);

/** Properties whose attribute is not their kebab case: `htmlFor` is `for`. */
export const SPECIAL_ATTRIBUTES = new Map(
	[...SPECIAL_PROPERTIES].map(([attribute, property]) => [property, attribute]),
);

/**
 * `@api` members of a component script. Comments and the contents of strings
 * are ignored; whether the class is the component is not checked.
 */
export function lwcApi(text: string): LwcApi[] {
	const code = blankStrings(blankComments(text));
	const out: LwcApi[] = [];
	for (const m of code.matchAll(
		/@api\s+(?:(?:static|async)\s+)*(?:(?:get|set)\s+)?\*?\s*([A-Za-z_$][\w$]*)/g,
	)) {
		const name = m[1];
		out.push({
			name,
			offset: m.index + m[0].length - name.length,
			length: name.length,
		});
	}
	return out;
}

/** Replaces the contents of strings with spaces, keeping offsets. */
function blankStrings(text: string): string {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const quote = text[i];
		if (quote !== '"' && quote !== "'" && quote !== "`") {
			out += quote;
			i++;
			continue;
		}
		let j = i + 1;
		while (j < text.length && text[j] !== quote) {
			if (text[j] === "\\") {
				j++;
			} else if (text[j] === "\n" && quote !== "`") {
				break;
			}
			j++;
		}
		const end = Math.min(j, text.length);
		out += quote + text.slice(i + 1, end).replace(/[^\n]/g, " ");
		if (j < text.length && text[j] === quote) {
			out += quote;
		}
		i = j < text.length && text[j] === quote ? j + 1 : end;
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
				if (text[i] === "\\") {
					i++;
				} else if (text[i] === "\n" && c !== "`") {
					break;
				}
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
		} else {
			i++;
		}
	}
	return out + text.slice(from);
}

/** Moves past a regular expression literal, or past a division sign. */
function skipRegex(text: string, at: number): number {
	const before = text.slice(Math.max(0, at - 80), at).trimEnd();
	if (
		!/(?:[=(,:;!&|?{}[\n+*%~^<>-]|\breturn|\btypeof|^)$/.test(before.slice(-8))
	) {
		return at + 1;
	}
	let inClass = false;
	for (let i = at + 1; i < text.length; i++) {
		const c = text[i];
		if (c === "\n") {
			return at + 1;
		}
		if (c === "\\") {
			i++;
		} else if (c === "[") {
			inClass = true;
		} else if (c === "]") {
			inClass = false;
		} else if (c === "/" && !inClass) {
			return i + 1;
		}
	}
	return at + 1;
}
