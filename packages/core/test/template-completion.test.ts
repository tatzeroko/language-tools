import { describe, expect, it } from "vitest";
import { completeInTemplate, parseProject, WorkspaceModel } from "../src";
import { propertyOfAttribute } from "../src/lwc/facts";
import { LwcIndex } from "../src/lwc/lwc-index";
import { attributeOfProperty } from "../src/lwc/template-completion";

const component = (cls: string, api: string[]) =>
	`import { LightningElement, api } from "lwc";\nexport default class ${cls} extends LightningElement {\n${api.map((a) => `\t@api ${a};`).join("\n")}\n}\n`;

function workspace() {
	const model = new WorkspaceModel([
		parseProject(
			"/w/sfdx-project.json",
			'{"packageDirectories":[{"path":"app"}]}',
		),
		parseProject(
			"/w/nested/sfdx-project.json",
			'{"namespace":"ns","packageDirectories":[{"path":"src"}]}',
		),
	]);
	const lwc = new LwcIndex(model);
	lwc.update(
		"/w/app/lwc/rootCard/rootCard.js",
		component("RootCard", ["title", "recordId", "tabIndex"]),
	);
	lwc.update(
		"/w/nested/src/lwc/nestedCard/nestedCard.js",
		component("NestedCard", ["label", "ariaDescribedBy"]),
	);
	lwc.update(
		"/w/nested/src/lwc/nestedHost/nestedHost.js",
		component("NestedHost", []),
	);
	return { model, lwc };
}

/** Completions at `|` in a template of the nested project. */
function at(
	template: string,
	file = "/w/nested/src/lwc/nestedHost/nestedHost.html",
) {
	const { model, lwc } = workspace();
	const offset = template.indexOf("|");
	const text = template.replace("|", "");
	return completeInTemplate(lwc, model, file, text, offset);
}

describe("completion in templates", () => {
	it("offers the project's components as tags, and namespaced ones by namespace", () => {
		const result = at("<template>\n\t<c-ne|\n</template>");
		expect(result?.items.map((i) => i.label)).toEqual([
			"c-nested-card",
			"c-nested-host",
		]);
		// The typed part of the name is what is replaced.
		expect(result?.replace).toEqual({ offset: 13, length: 4 });
		// The root project has no namespace: its components are not importable here.
		expect(at("<template><|</template>")?.items.map((i) => i.label)).toEqual([
			"c-nested-card",
			"c-nested-host",
		]);
		// From the root project, the nested project's components carry its namespace.
		expect(
			at(
				"<template><|</template>",
				"/w/app/lwc/rootHost/rootHost.html",
			)?.items.map((i) => i.label),
		).toEqual(["c-root-card", "ns-nested-card", "ns-nested-host"]);
	});

	it("offers a component's @api properties as attributes, as the compiler maps them", () => {
		const labels = (t: string) => at(t)?.items.map((i) => i.label);
		expect(
			labels("<template><c-nested-card |></c-nested-card></template>"),
		).toEqual(["aria-describedby", "label"]);
		// Not what is already there, and within the partial name.
		expect(
			labels('<template><c-nested-card label="x" ar|></template>'),
		).toEqual(["aria-describedby"]);
		const { model, lwc } = workspace();
		const root = "<template><c-root-card |></template>";
		expect(
			completeInTemplate(
				lwc,
				model,
				"/w/app/lwc/rootHost/rootHost.html",
				root.replace("|", ""),
				root.indexOf("|"),
			)?.items.map((i) => i.label),
		).toEqual(["record-id", "tabindex", "title"]);
	});

	it("offers nothing in values, text, closing tags, unknown or built-in components", () => {
		expect(
			at('<template><c-nested-card label="|"></template>'),
		).toBeUndefined();
		expect(at("<template>some text |</template>")).toBeUndefined();
		expect(
			at("<template><c-nested-card></c-nested-card></|template>"),
		).toBeUndefined();
		expect(at("<template><c-unknown |></template>")).toBeUndefined();
		expect(at("<template><lightning-card |></template>")).toBeUndefined();
		expect(
			at("<template><c-nested-card label={x}>|</c-nested-card></template>"),
		).toBeUndefined();
	});

	it("maps properties to attributes and back", () => {
		for (const property of [
			"recordId",
			"tabIndex",
			"ariaDescribedBy",
			"htmlFor",
			"title",
			"x1Y",
		])
			expect(propertyOfAttribute(attributeOfProperty(property))).toBe(property);
	});
});
