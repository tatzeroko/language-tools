import { describe, expect, it } from "vitest";
import { parseProject, SemanticWorkspace, WorkspaceModel } from "../src";
import { lwcApi, lwcTags, propertyOfAttribute } from "../src/lwc/facts";

const CHILD = `import { LightningElement, api } from "lwc";
// @api commented
const s = "@api inString";
export default class ChildItem extends LightningElement {
	@api recordId;
	@api
	get label() { return this._label; }
	set label(value) { this._label = value; }
	@api async refresh() {}
	internal;
}
`;

const PARENT = `<template>
	<c-child-item record-id={id} label="a > b" class="x" onclick={go} data-x="1" internal="no"></c-child-item>
	<c-child-item lwc:spread={props}></c-child-item>
	<!-- <c-child-item record-id={commented}></c-child-item> -->
	<c-other record-id={id}></c-other>
</template>`;

function workspace() {
	const files: Record<string, string> = {
		"/w/app/lwc/childItem/childItem.js": CHILD,
		"/w/app/lwc/parent/parent.html": PARENT,
		"/w/app/lwc/parent/parent.js":
			"import { LightningElement } from 'lwc';\nexport default class P extends LightningElement {}",
		"/w/app/lwc/other/other.js":
			"import { LightningElement, api } from 'lwc';\nexport default class O extends LightningElement { @api recordId; }",
	};
	const ws = new SemanticWorkspace();
	ws.setModel(
		new WorkspaceModel([
			parseProject(
				"/w/sfdx-project.json",
				'{"packageDirectories":[{"path":"app"}]}',
			),
		]),
	);
	for (const [file, text] of Object.entries(files)) ws.update(file, text);
	return { ws, files };
}

const at = (text: string, needle: string, delta = 0) =>
	text.indexOf(needle) + delta;

describe("component facts", () => {
	it("finds @api members, not in comments or strings", () => {
		expect(
			lwcApi(CHILD).map((a) => CHILD.slice(a.offset, a.offset + a.length)),
		).toEqual(["recordId", "label", "refresh"]);
	});

	it("reads attributes of tags, also while one is being typed", () => {
		expect(
			lwcTags(PARENT)[0].attributes.map((a) =>
				PARENT.slice(a.offset, a.offset + a.name.length),
			),
		).toEqual(["record-id", "label", "class", "onclick", "data-x", "internal"]);
		expect(lwcTags("<c-a b={x} c").map((t) => t.attributes)).toEqual([
			[
				{ name: "b", offset: 5 },
				{ name: "c", offset: 11 },
			],
		]);
	});

	it("maps attributes to the properties they set, but not HTML's own", () => {
		expect(propertyOfAttribute("record-id")).toBe("recordId");
		expect(propertyOfAttribute("label")).toBe("label");
		// HTML's global attributes set a component's members of that name too.
		expect(propertyOfAttribute("title")).toBe("title");
		expect(propertyOfAttribute("tabindex")).toBe("tabIndex");
		expect(propertyOfAttribute("aria-describedby")).toBe("ariaDescribedBy");
		expect(propertyOfAttribute("for")).toBe("htmlFor");
		for (const name of ["class", "style", "slot", "key", "exportparts"])
			expect(propertyOfAttribute(name)).toBeUndefined();
		for (const name of ["onclick", "data-x", "lwc:if", "for:each"])
			expect(propertyOfAttribute(name)).toBeUndefined();
	});
});

describe("@api in templates", () => {
	it("goes from an attribute to the member it sets", () => {
		const { ws } = workspace();
		const go = (needle: string, delta = 1) =>
			ws
				.definitions(
					"/w/app/lwc/parent/parent.html",
					PARENT,
					at(PARENT, needle, delta),
				)
				.map(
					(s) =>
						`${s.file.split("/").pop()}:${CHILD.slice(s.offset, s.offset + s.length)}`,
				);
		expect(go("record-id")).toEqual(["childItem.js:recordId"]);
		expect(go('label="')).toEqual(["childItem.js:label"]);
		// HTML's own attributes, and fields that are not public, lead nowhere.
		expect(go('class="')).toEqual([]);
		expect(go("internal=")).toEqual([]);
	});

	it("lists the attributes that set a member, and spreads as undecided", async () => {
		const { ws, files } = workspace();
		const report = await ws.references(
			"/w/app/lwc/childItem/childItem.js",
			CHILD,
			at(CHILD, "recordId", 2),
			async (file) => files[file],
		);
		expect(
			report.references.map((r) => PARENT.slice(r.offset, r.offset + r.length)),
		).toEqual(["record-id"]);
		expect(report.references[0].offset).toBe(at(PARENT, "record-id"));
		expect(report.undecided).toEqual([
			{
				file: "/w/app/lwc/parent/parent.html",
				offset: at(PARENT, "lwc:spread"),
				length: "lwc:spread".length,
			},
		]);
		// Scripts may set it too.
		expect(report.complete).toBe(false);
	});
});
