import { describe, expect, it } from "vitest";
import {
	expandTypings,
	generateTypings,
	labelUsesInApex,
	namedUsesInMarkup,
	parseProject,
	SemanticWorkspace,
	type Span,
	WorkspaceModel,
} from "../src";
import { namedDefinitions, namedModule } from "../src/metadata/named";
import { namedStub } from "../src/typings/generate";

const LABELS = `<?xml version="1.0" encoding="UTF-8"?>
<CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata">
    <labels>
        <fullName>Greeting</fullName>
        <language>en_US</language>
        <protected>false</protected>
        <shortDescription>Greeting</shortDescription>
        <value>Hello &amp; welcome */ friend</value>
    </labels>
    <!-- <labels><fullName>Commented</fullName></labels> -->
    <labels>
        <fullName>Secret</fullName>
        <protected>true</protected>
        <value>Only ours</value>
    </labels>
</CustomLabels>`;

const LABEL_FILE = "/w/app/labels/CustomLabels.labels-meta.xml";
const PKG_LABELS = "/w/pkg/src/labels/CustomLabels.labels-meta.xml";

function workspace(extra: Record<string, string> = {}) {
	const files: Record<string, string> = {
		[LABEL_FILE]: LABELS,
		[PKG_LABELS]: LABELS.replace("Greeting", "Shared"),
		"/w/app/customPermissions/Approve.customPermission-meta.xml":
			"<CustomPermission><label>Approve</label></CustomPermission>",
		"/w/app/staticresources/logo.resource-meta.xml": "<StaticResource/>",
		"/w/app/messageChannels/Orders.messageChannel-meta.xml":
			"<LightningMessageChannel/>",
		"/w/app/classes/Use.cls": `public class Use {
	void go(String key) {
		String a = Label.Greeting;
		String b = System.Label.greeting.trim();
		String c = Label.get('', 'Greeting');
		String d = Label.get('', key);
		String e = other.Label.Greeting;
	}
}`,
		"/w/app/lwc/card/card.js": `import GREETING from "@salesforce/label/c.Greeting";
import SHARED from "@salesforce/label/pkg.Shared";
import SECRET from "@salesforce/label/pkg.Secret";
import CAN from "@salesforce/customPermission/Approve";
import LOGO from "@salesforce/resourceUrl/logo";
import ORDERS from "@salesforce/messageChannel/Orders__c";
`,
		"/w/app/aura/box/box.cmp":
			'<aura:component><p>{!$Label.c.Greeting}</p><img src="{!$Resource.logo}"/></aura:component>',
		"/w/app/flows/Go.flow-meta.xml":
			"<Flow><formulas><expression>{!$Label.Greeting}</expression></formulas></Flow>",
		...extra,
	};
	const ws = new SemanticWorkspace();
	ws.setModel(
		new WorkspaceModel([
			parseProject(
				"/w/sfdx-project.json",
				'{"packageDirectories":[{"path":"app"}]}',
			),
			parseProject(
				"/w/pkg/sfdx-project.json",
				'{"namespace":"pkg","packageDirectories":[{"path":"src"}]}',
			),
		]),
	);
	for (const [file, text] of Object.entries(files)) ws.update(file, text);
	const read = async (file: string) => files[file];
	return { ws, files, read };
}

const at = (text: string, needle: string, delta = 0) =>
	text.indexOf(needle) + delta;

const text = (files: Record<string, string>, span: Span) =>
	files[span.file].slice(span.offset, span.offset + span.length);

describe("named metadata facts", () => {
	it("reads labels with offsets, values and protection, ignoring comments", () => {
		const found = namedDefinitions(LABEL_FILE, LABELS);
		expect(found.map((d) => d.name)).toEqual(["Greeting", "Secret"]);
		const [greeting, secret] = found;
		expect(
			LABELS.slice(greeting.offset, greeting.offset + greeting.length),
		).toBe("Greeting");
		expect(greeting.position).toEqual({ line: 3, column: 18 });
		expect(greeting.value).toBe("Hello & welcome */ friend");
		expect(greeting.protected).toBeUndefined();
		expect(secret.protected).toBe(true);
	});

	it("reads decomposed labels and other kinds from the file name", () => {
		expect(
			namedDefinitions(
				"/w/app/labels/Hi.label-meta.xml",
				"<CustomLabel><fullName>Hi</fullName><value>Hey</value></CustomLabel>",
			),
		).toMatchObject([{ kind: "label", name: "Hi", value: "Hey" }]);
		expect(
			namedDefinitions(
				"/w/app/staticresources/logo.resource-meta.xml",
				"<StaticResource/>",
			),
		).toMatchObject([{ kind: "resource", name: "logo", length: 0 }]);
		expect(namedDefinitions("/w/app/classes/A.cls", "")).toEqual([]);
	});

	it("parses module names", () => {
		expect(namedModule("@salesforce/label/c.Greeting")).toMatchObject({
			kind: "label",
			namespace: "c",
			name: "Greeting",
		});
		expect(namedModule("@salesforce/customPermission/ns__Go")).toMatchObject({
			kind: "customPermission",
			namespace: "ns",
			name: "Go",
		});
		expect(namedModule("@salesforce/messageChannel/Orders__c")).toMatchObject({
			kind: "channel",
			name: "Orders",
		});
		expect(namedModule("@salesforce/messageChannel/Orders")).toBeUndefined();
		expect(namedModule("@salesforce/label/Greeting")).toBeUndefined();
		expect(namedModule("@salesforce/apex/A.b")).toBeUndefined();
	});

	it("finds labels in Apex, and says which uses are dynamic", () => {
		const source = `Label.A; System.Label.B; x.Label.C; Label.D.trim(); Label.ns.E;
Label.get('ns', 'F'); Label.get(ns, 'G'); Label.translationExists('', 'H', 'de');`;
		const { uses, dynamic } = labelUsesInApex(source);
		expect(uses.map((u) => [u.namespace, u.name, u.certain])).toEqual([
			[undefined, "A", true],
			[undefined, "B", true],
			[undefined, "D", true],
			["ns", "E", false],
			["ns", "F", true],
			[undefined, "H", true],
		]);
		for (const use of uses)
			expect(source.slice(use.offset, use.offset + use.length)).toBe(use.name);
		expect(dynamic).toEqual([at(source, "Label.get(ns")]);
	});

	it("finds labels in Visualforce that Apex writes, as uncertain", () => {
		const source = "String s = '{!$Label.Add}' + x.escapeHtml4();";
		expect(labelUsesInApex(source).uses).toEqual([
			{
				kind: "label",
				name: "Add",
				offset: at(source, "Add}"),
				length: 3,
				certain: false,
			},
		]);
	});

	it("finds labels, resources and permissions in markup", () => {
		const markup =
			"{!$Label.A} {!$Label.c.B} {!$Label.ns.C} {!$Resource.d} {!$Permission.E} {!$Resource.a.b}";
		expect(
			namedUsesInMarkup(markup).map((u) => [u.kind, u.namespace, u.name]),
		).toEqual([
			["label", undefined, "A"],
			["label", "c", "B"],
			["label", "ns", "C"],
			["resource", undefined, "d"],
			["customPermission", undefined, "E"],
		]);
	});
});

describe("named metadata in the workspace", () => {
	it("goes to a label from Apex, components, markup and flows", () => {
		const { ws, files } = workspace();
		const apex = files["/w/app/classes/Use.cls"];
		const js = files["/w/app/lwc/card/card.js"];
		const cmp = files["/w/app/aura/box/box.cmp"];
		const target = { file: LABEL_FILE, offset: at(LABELS, "Greeting") };
		for (const [file, source, needle, delta] of [
			["/w/app/classes/Use.cls", apex, "Label.Greeting", 7],
			["/w/app/classes/Use.cls", apex, "greeting.trim", 2],
			["/w/app/classes/Use.cls", apex, "'Greeting'", 3],
			["/w/app/lwc/card/card.js", js, "c.Greeting", 4],
			["/w/app/aura/box/box.cmp", cmp, "Greeting", 2],
			[
				"/w/app/flows/Go.flow-meta.xml",
				files["/w/app/flows/Go.flow-meta.xml"],
				"Greeting",
				1,
			],
		] as const)
			expect(
				ws.definitions(file, source, at(source, needle, delta)),
				`${file} ${needle}`,
			).toMatchObject([target]);
		// Something else's field that happens to be named Label.
		expect(
			ws.definitions(
				"/w/app/classes/Use.cls",
				apex,
				at(apex, "other.Label.Greeting", 14),
			),
		).toEqual([]);
	});

	it("respects namespaces and protected labels", () => {
		const { ws, files } = workspace();
		const js = files["/w/app/lwc/card/card.js"];
		expect(
			ws.definitions("/w/app/lwc/card/card.js", js, at(js, "pkg.Shared", 5)),
		).toMatchObject([{ file: PKG_LABELS }]);
		// Protected labels cannot be used from outside the namespace.
		expect(
			ws.definitions("/w/app/lwc/card/card.js", js, at(js, "pkg.Secret", 5)),
		).toEqual([]);
	});

	it("goes to permissions, resources and channels", () => {
		const { ws, files } = workspace();
		const js = files["/w/app/lwc/card/card.js"];
		for (const [needle, file] of [
			["customPermission/Approve", "customPermissions/Approve"],
			["resourceUrl/logo", "staticresources/logo"],
			["messageChannel/Orders", "messageChannels/Orders"],
		])
			expect(
				ws.definitions("/w/app/lwc/card/card.js", js, at(js, needle, 3)),
			).toMatchObject([{ file: expect.stringContaining(file) }]);
	});

	it("lists every use of a label, with dynamic ones as undecided", async () => {
		const { ws, files, read } = workspace();
		const report = await ws.references(
			LABEL_FILE,
			LABELS,
			at(LABELS, "Greeting", 2),
			read,
		);
		expect(
			report.references
				.map((r) => `${r.file.replace(/.*\//, "")}:${text(files, r)}`)
				.sort(),
		).toEqual([
			"Go.flow-meta.xml:Greeting",
			"Use.cls:Greeting",
			"Use.cls:Greeting",
			"Use.cls:greeting",
			"box.cmp:Greeting",
			"card.js:Greeting",
		]);
		expect(report.undecided).toHaveLength(1);
		expect(report.complete).toBe(false);
	});

	it("goes to labels from formulas and from Jest mocks", async () => {
		const formula =
			"<CustomField><formula>IF(x, $Label.Greeting, '')</formula></CustomField>";
		const mock =
			'jest.mock("@salesforce/label/c.Greeting", () => ({ default: "Hi" }), { virtual: true });';
		const { ws, files, read } = workspace({
			"/w/app/objects/Order__c/fields/State__c.field-meta.xml": formula,
			"/w/app/lwc/card/__tests__/card.test.js": mock,
		});
		const target = [{ file: LABEL_FILE }];
		expect(
			ws.definitions(
				"/w/app/objects/Order__c/fields/State__c.field-meta.xml",
				formula,
				at(formula, "Greeting", 1),
			),
		).toMatchObject(target);
		expect(
			ws.definitions(
				"/w/app/lwc/card/__tests__/card.test.js",
				mock,
				at(mock, "c.Greeting", 3),
			),
		).toMatchObject(target);
		const report = await ws.references(
			LABEL_FILE,
			LABELS,
			at(LABELS, "Greeting"),
			read,
		);
		const names = report.references.map((r) => r.file.replace(/.*\//, ""));
		expect(names).toContain("State__c.field-meta.xml");
		expect(names).toContain("card.test.js");
		expect(files).toBeDefined();
	});

	it("leaves Label alone when the workspace declares a class of that name", () => {
		const { ws, files } = workspace({
			"/w/app/classes/Label.cls":
				"public class Label { public static String Greeting; }",
		});
		const apex = files["/w/app/classes/Use.cls"];
		expect(
			ws.definitions(
				"/w/app/classes/Use.cls",
				apex,
				at(apex, "Label.Greeting", 7),
			),
		).not.toMatchObject([{ file: LABEL_FILE }]);
	});

	it("declares typed modules that lead to the definition", () => {
		const { ws } = workspace();
		const project = ws.model.projects.find(({ root }) => root === "/w");
		const { modules, files } = generateTypings(
			{
				model: ws.model,
				index: ws.apex,
				sobjects: ws.sobjects,
				lwc: ws.lwc,
				named: ws.named,
			},
			project as never,
		);
		// Only the shared file is sent; each module's file follows from its name.
		const named = files["/w/.tatzeroko-virtual/named.d.ts"];
		const greeting = modules["@salesforce/label/c.Greeting"];
		expect(files[greeting]).toBeUndefined();
		expect(namedStub(greeting)).toBe(
			'export { label$c$$Greeting as default } from "../named";\n',
		);
		expect(expandTypings({ root: "/w", modules, files }).files[greeting]).toBe(
			namedStub(greeting),
		);
		expect(named).toContain("export declare const label$c$$Greeting: string;");
		// The text is shown on hover, and cannot end the comment early.
		expect(named).toContain(" * Hello & welcome *\\/ friend");
		expect(files["/w/.tatzeroko-virtual/named.d.ts.map"]).toContain(
			"CustomLabels.labels-meta.xml",
		);
		expect(named).toContain("label$pkg$$Shared: string;");
		expect(modules["@salesforce/label/pkg.Shared"]).toBeDefined();
		expect(modules["@salesforce/label/pkg.Secret"]).toBeUndefined();
		expect(named).toContain("customPermission$Approve: boolean;");
		expect(named).toContain("resourceUrl$logo: string;");
		expect(named).toContain("messageChannel$Orders__c: object;");
		// Only files in the named folder are stubs.
		expect(namedStub("/w/app/named/x.d.ts")).toBeUndefined();
	});
});
