import { describe, expect, it } from "vitest";
import { parseProject, SemanticWorkspace, WorkspaceModel } from "../src";

const CARD = "/w/app/lwc/orderCard/orderCard.js";
const PAGE = "/w/app/lwc/page/page.html";
const CARD_JS = `import { LightningElement, api } from "lwc";
export default class OrderCard extends LightningElement {
	/** The order to show. */
	@api recordId;
	@api
	get title() {
		return this._title;
	}
	@api compact = false;
}
`;
const PAGE_HTML =
	'<template><c-order-card record-id={id} title="x" compact></c-order-card><div title="y"></div></template>';

function workspace() {
	const ws = new SemanticWorkspace();
	ws.setModel(
		new WorkspaceModel([
			parseProject(
				"/w/sfdx-project.json",
				'{"packageDirectories":[{"path":"app"}]}',
			),
		]),
	);
	ws.update(CARD, CARD_JS);
	ws.update(PAGE, PAGE_HTML);
	const read = async (file: string) => (file === CARD ? CARD_JS : undefined);
	return (marker: string, attributesOnly = false) =>
		ws.templateHover(PAGE, PAGE_HTML, PAGE_HTML.indexOf(marker) + 1, read, {
			attributesOnly,
		});
}

describe("templateHover", () => {
	it("describes only attributes when asked to (beside Salesforce's tag hover)", async () => {
		const hover = workspace();
		expect(await hover("c-order-card record", true)).toBeUndefined();
		expect(await hover("record-id", true)).toContain("@api recordId;");
	});

	it("shows a component's module and attributes on its tag", async () => {
		expect(await workspace()("c-order-card record")).toBe(
			"```html\n<c-order-card>\n```\nLightning web component `c/orderCard`\n\nAttributes: `compact`, `record-id`, `title`",
		);
	});

	it("shows the @api declaration an attribute sets, with its comment", async () => {
		const hover = workspace();
		expect(await hover("record-id")).toBe(
			"```js\n@api recordId;\n```\nThe order to show.",
		);
		expect(await hover("title=")).toBe("```js\n@api get title()\n```");
		expect(await hover("compact>")).toBe("```js\n@api compact = false;\n```");
	});

	it("says nothing about built-in elements and their attributes", async () => {
		const hover = workspace();
		expect(await hover("div")).toBeUndefined();
		expect(await hover('title="y"')).toBeUndefined();
	});
});
