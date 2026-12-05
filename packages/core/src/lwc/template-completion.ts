import type { WorkspaceModel } from "../workspace/model";
import { propertyOfAttribute, SPECIAL_ATTRIBUTES } from "./facts";
import type { LwcIndex } from "./lwc-index";

/** A tag or attribute name offered in a template. */
export type TemplateCompletionItem = {
	readonly label: string;
	readonly kind: "tag" | "attribute";
	/** The component's script, where the tag or the property is declared. */
	readonly file: string;
};

/** Completion items, all replacing the same range. */
export type TemplateCompletion = {
	readonly items: ReadonlyArray<TemplateCompletionItem>;
	/** What the chosen label replaces: the part of the name already typed. */
	readonly replace: { readonly offset: number; readonly length: number };
};

/** The attribute that sets a property: `recordId` is set by `record-id`. */
export const attributeOfProperty = (property: string): string =>
	SPECIAL_ATTRIBUTES.get(property) ??
	property.replace(/[A-Z]/g, (capital) => `-${capital.toLowerCase()}`);

/** `childItem` as `child-item`, with no exceptions. */
const kebab = (name: string) =>
	name.replace(/[A-Z]/g, (capital) => `-${capital.toLowerCase()}`);

/**
 * Tags of the components a template's project can use, and the `@api`
 * properties of a component as attributes of its start tag. Undefined where
 * neither applies: in text, values, closing tags, built-in components.
 */
export function completeInTemplate(
	lwc: LwcIndex,
	model: WorkspaceModel,
	file: string,
	text: string,
	offset: number,
): TemplateCompletion | undefined {
	const project = model.projectOf(file);
	if (!project) {
		return undefined;
	}

	const before = text.slice(0, offset);
	const open = before.lastIndexOf("<");
	// Only after a `<` with no `>` since: in a start tag, or in a closing tag,
	// which neither check below accepts.
	if (open < 0 || before.lastIndexOf(">") > open) {
		return undefined;
	}

	const inside = before.slice(open + 1);
	const components = lwc.components(project);
	const tagOf = (module: string) => {
		const [namespace, name] = module.split("/");
		return `${namespace}-${kebab(name)}`;
	};

	// A tag name being typed: `<`, `<c-ne`.
	const typing = /^[a-z][\w-]*$|^$/.exec(inside);
	if (typing) {
		const items = [...components]
			.map(([module, script]) => ({
				label: tagOf(module),
				kind: "tag" as const,
				file: script,
			}))
			.filter(({ label }) => label.startsWith(inside))
			.sort((a, b) => (a.label < b.label ? -1 : 1));
		if (items.length === 0) {
			return undefined;
		}

		return { items, replace: { offset: open + 1, length: inside.length } };
	}

	// An attribute name being typed in a component's start tag.
	const tag = /^([a-z][a-z0-9]*-[\w-]*)\s/.exec(inside);
	if (!tag) {
		return undefined;
	}

	const rest = inside.slice(tag[0].length);
	// Inside a value: an odd number of quotes, or right after `=`.
	if ((rest.match(/"/g)?.length ?? 0) % 2 === 1) {
		return undefined;
	}
	if ((rest.match(/'/g)?.length ?? 0) % 2 === 1) {
		return undefined;
	}
	// The attribute name typed so far, possibly empty.
	const partial = /(?:^|\s)([\w-]*)$/.exec(rest);
	if (!partial) {
		return undefined;
	}

	const module = [...components.keys()].find(
		(candidate) => tagOf(candidate) === tag[1],
	);
	const script = module && components.get(module);
	if (!script) {
		return undefined;
	}

	// Attributes already written, except the one being typed.
	const present = new Set(
		[...rest.matchAll(/([^\s"'>/=]+)\s*(?:=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g)]
			.map((match) => match[1])
			.slice(0, partial[1] ? -1 : undefined),
	);
	const items = (lwc.entry(script)?.api ?? [])
		.map(({ name }) => attributeOfProperty(name))
		.filter(
			(name) =>
				name.startsWith(partial[1]) &&
				!present.has(name) &&
				propertyOfAttribute(name) !== undefined,
		)
		.filter((name, i, all) => all.indexOf(name) === i)
		.sort()
		.map((label) => ({ label, kind: "attribute" as const, file: script }));
	if (items.length === 0) {
		return undefined;
	}

	return {
		items,
		replace: {
			offset: offset - partial[1].length,
			length: partial[1].length,
		},
	};
}
