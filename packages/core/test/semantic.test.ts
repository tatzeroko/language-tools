import { describe, expect, it } from "vitest";
import {
	generateTypings,
	lwcImports,
	parseProject,
	SemanticWorkspace,
	type Span,
	WorkspaceModel,
} from "../src";
import { lwcTags } from "../src/lwc/facts";

const field = (name: string, type: string, extra = "") =>
	`<CustomField><fullName>${name}</fullName><type>${type}</type>${extra}</CustomField>`;

function workspace(extra: Record<string, string> = {}) {
	const files: Record<string, string> = {
		"/w/app/objects/Order__c/Order__c.object-meta.xml": "<CustomObject/>",
		"/w/app/objects/Order__c/fields/Total__c.field-meta.xml": field(
			"Total__c",
			"Currency",
		),
		"/w/app/objects/Order__c/fields/Parent__c.field-meta.xml": field(
			"Parent__c",
			"Lookup",
			"<referenceTo>Order__c</referenceTo><relationshipName>Kids</relationshipName>",
		),
		"/w/app/classes/Base.cls":
			"public virtual class Base { @AuraEnabled public String id; public Base self() { return this; } public void run(Integer i) {} public void run() {} }",
		"/w/app/classes/Svc.cls": `public class Svc extends Base {
	public class Row { @AuraEnabled public Order__c order; @AuraEnabled public List<Row> kids; }
	@AuraEnabled public Status state;
	public enum Status { OPEN, DONE }
	@AuraEnabled public static List<Row> load(Id orderId) { return null; }
	@AuraEnabled public static Svc one() { return null; }
}`,
		"/w/app/classes/Use.cls": `public class Use {
	private Map<String, List<Svc>> cache;
	void go(Svc arg) {
		Base base = new Svc();
		base.self().run(1);
		arg.self().run();
		cache.get('a')[0].run(2);
		for (Svc item : cache.get('b')) { item.run(); }
		((Svc) thing).run(3);
		Svc.load(null);
		for (Order__c order : [SELECT Total__c FROM Order__c]) { Decimal d = order.Parent__r.Total__c; }
		unknown.run();
		String run = 'run';
	}
}`,
		"/w/app/lwc/parent/parent.js":
			'import load from "@salesforce/apex/Svc.load";\nimport TOTAL from "@salesforce/schema/Order__c.Total__c";\nimport { a } from "c/childItem";\nload();\n',
		"/w/app/lwc/parent/parent.html":
			"<template><c-child-item></c-child-item></template>",
		"/w/app/lwc/childItem/childItem.js": "export const a = 1;",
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
				"/w/ns/sfdx-project.json",
				'{"namespace":"ns","packageDirectories":[{"path":"src"}]}',
			),
		]),
	);
	for (const [file, text] of Object.entries(files)) ws.update(file, text);
	const text = (file: string) => files[file];
	const show = (spans: Span[]) =>
		spans
			.map(({ file, offset, length }) => {
				const line = text(file).slice(0, offset).split("\n").length;
				const name = text(file).slice(offset, offset + length);
				return `${file.replace(/^.*\//, "")}:${line} ${name}`;
			})
			.sort();
	const position = (file: string, needle: string, nth = 0) => {
		let i = -1;
		for (let k = 0; k <= nth; k++) i = text(file).indexOf(needle, i + 1);
		if (i < 0) throw new Error(`no ${needle}`);
		return i + 1;
	};
	return {
		ws,
		text,
		define: (file: string, needle: string, nth = 0) =>
			show(ws.definitions(file, text(file), position(file, needle, nth))),
		references: async (file: string, needle: string, nth = 0) =>
			show([
				...(
					await ws.references(
						file,
						text(file),
						position(file, needle, nth),
						async (f) => text(f),
					)
				).references,
			]),
		report: (file: string, needle: string, nth = 0) =>
			ws.references(file, text(file), position(file, needle, nth), async (f) =>
				text(f),
			),
		show,
	};
}

const USE = "/w/app/classes/Use.cls";
const SVC = "/w/app/classes/Svc.cls";
const BASE = "/w/app/classes/Base.cls";
const PARENT = "/w/app/lwc/parent/parent";

describe("expression resolution", () => {
	const { define } = workspace();

	it("follows locals, chains and overloads to inherited members", () => {
		expect(define(USE, "run(1)")).toEqual(["Base.cls:1 run"]);
		expect(define(USE, "run();")).toEqual(["Base.cls:1 run"]);
		expect(define(USE, "self()", 1)).toEqual(["Base.cls:1 self"]);
	});

	it("follows collections, loops, casts and static calls", () => {
		for (const needle of ["run(2)", "run(); }", "run(3)"])
			expect(define(USE, needle)).toEqual(["Base.cls:1 run"]);
		expect(define(USE, "load(null)")).toEqual(["Svc.cls:5 load"]);
	});

	it("follows relationships to field metadata", () => {
		expect(define(USE, "Total__c;")).toEqual([
			"Total__c.field-meta.xml:1 Total__c",
		]);
	});

	it("reads names in inline SOQL as the queried object's fields", () => {
		const QUERY = "/w/app/classes/Query.cls";
		const { define } = workspace({
			[QUERY]: `public class Query {
	void go(Decimal total__c) {
		List<Order__c> rows = [SELECT Total__c, Parent__r.Total__c FROM Order__c WHERE Total__c > :total__c AND Id IN :Svc.load(null)];
	}
}`,
		});
		// Not the parameter of the same name, which only the bind names.
		expect(define(QUERY, "Total__c,")).toEqual([
			"Total__c.field-meta.xml:1 Total__c",
		]);
		expect(define(QUERY, "Parent__r")).toEqual([
			"Parent__c.field-meta.xml:1 Parent__c",
		]);
		expect(define(QUERY, "Total__c FROM")).toEqual([
			"Total__c.field-meta.xml:1 Total__c",
		]);
		expect(define(QUERY, "Order__c WHERE")).toEqual([
			"Order__c.object-meta.xml:1 ",
		]);
		// Bind expressions stay Apex.
		expect(define(QUERY, ":total__c")).toEqual([]);
		expect(define(QUERY, ":Svc")).toEqual(["Svc.cls:1 Svc"]);
		expect(define(QUERY, "SELECT")).toEqual([]);
	});

	it("describes labels and inline query names on hover in Apex", () => {
		const QUERY = "/w/app/classes/Hover.cls";
		const source = `public class Hover {
	String a = Label.Greeting;
	List<Order__c> rows = [SELECT Total__c, Parent__r.Total__c, (SELECT Id FROM Kids__r) FROM Order__c WHERE Total__c > :limit];
	String b = Label.Missing;
}`;
		const { ws } = workspace({
			[QUERY]: source,
			"/w/app/labels/CustomLabels.labels-meta.xml":
				"<CustomLabels><labels><fullName>Greeting</fullName><value>Hello there</value></labels></CustomLabels>",
		});
		const hover = (needle: string, nth = 0) => {
			let at = -1;
			for (let k = 0; k <= nth; k++) at = source.indexOf(needle, at + 1);
			return ws.apexHover(QUERY, source, at + 1);
		};
		expect(hover("Greeting")).toBe(
			"```apex\nString Label.Greeting\n```\nHello there",
		);
		expect(hover("Total__c")).toBe("`Order__c.Total__c`: Currency");
		expect(hover("Total__c", 1)).toBe("`Order__c.Total__c`: Currency");
		expect(hover("Parent__r")).toBe("`Order__c.Parent__c`: Lookup to Order__c");
		expect(hover("Kids__r")).toBe(
			"`Kids__r`: `Order__c` records whose `Parent__c` is this `Order__c`",
		);
		expect(hover("Order__c WHERE")).toBe("`Order__c`: object");
		// Not certain, or Apex's own: no hover.
		expect(hover("Missing")).toBeUndefined();
		expect(hover("limit")).toBeUndefined();
		expect(hover("rows")).toBeUndefined();
		expect(hover("SELECT")).toBeUndefined();
	});

	it("reads child-relationship subqueries through the child's lookup", () => {
		const QUERY = "/w/app/classes/Children.cls";
		const { define } = workspace({
			[QUERY]: `public class Children {
	List<Order__c> rows = [SELECT Id, (SELECT Total__c FROM Kids__r) FROM Order__c];
	List<Order__c> none = [SELECT Id, (SELECT Total__c FROM Others__r) FROM Order__c];
}`,
		});
		expect(define(QUERY, "Total__c FROM Kids")).toEqual([
			"Total__c.field-meta.xml:1 Total__c",
		]);
		// The relationship leads to the lookup that names it.
		expect(define(QUERY, "Kids__r")).toEqual([
			"Parent__c.field-meta.xml:1 Parent__c",
		]);
		expect(define(QUERY, "Total__c FROM Others")).toEqual([]);
		expect(define(QUERY, "Others__r")).toEqual([]);
	});

	it("gives nothing for unknown receivers and variables", () => {
		expect(define(USE, "run();\n\t\tString")).toEqual([]);
		expect(define(USE, "run = 'run'")).toEqual([]);
	});

	it("lets a local hide a type only after its own statement", () => {
		const file = "/w/app/classes/Hide.cls";
		const { define: find } = workspace({
			[file]:
				"class Hide { static Svc make() { return null; } void f() { Svc svc = Svc.one(); svc.run(); } }",
		});
		expect(find(file, "one()")).toEqual(["Svc.cls:6 one"]);
		expect(find(file, "run()")).toEqual(["Base.cls:1 run"]);
	});
});

describe("scopes", () => {
	const file = "/w/app/classes/Scope.cls";
	const { define } = workspace({
		[file]: `public class Scope {
	void f(Svc a, Svc b) {
		for (Svc each : new Set<Svc>{ a, b }) { each.run(1); }
		for (Svc other : new Svc[]{ a }) { other.run(2); }
		List<Svc> all = new List<Svc>{ a }; all[0].run(3);
		for (Svc only : all) only.run(4);
		each.run(5);
	}
}`,
	});

	it("keeps loop variables when the loop iterates over a new collection", () => {
		for (const call of ["run(1)", "run(2)", "run(3)", "run(4)"])
			expect(define(file, call)).toEqual(["Base.cls:1 run"]);
	});

	it("ends them with the loop", () => {
		expect(define(file, "run(5)")).toEqual([]);
	});
});

describe("names without a receiver", () => {
	const file = "/w/app/classes/Bare.cls";
	const { define } = workspace({
		[file]: `public class Bare {
	private static final String NAME = 'x';
	private Account rec;
	private Integer size;
	private Svc svc;
	void f(Integer i) {
		Id a = [SELECT Id FROM Profile WHERE Name = :NAME LIMIT 1].Id;
		insert rec as user;
		if (size < i) { return; }
		while (size > i) { i++; }
		Boolean b = size < i && i > 2;
		List<Svc> all = new List<Svc>();
		Svc local;
	}
	void g(Svc svc) { Svc copy = svc; }
}`,
	});

	it("finds members in binds, DML and comparisons", () => {
		expect(define(file, "NAME LIMIT")).toEqual(["Bare.cls:2 NAME"]);
		expect(define(file, "rec as user")).toEqual(["Bare.cls:3 rec"]);
		for (const needle of ["size < i)", "size > i", "size < i &&"])
			expect(define(file, needle)).toEqual(["Bare.cls:4 size"]);
	});

	it("still reads types in declarations and generics", () => {
		for (const needle of ["Svc> all", "Svc>()", "Svc local"])
			expect(define(file, needle)).toEqual(["Svc.cls:1 Svc"]);
	});

	it("reads a type before a variable of the same name", () => {
		// Apex names are case-insensitive: `Svc svc` declares a type, then a name.
		expect(define(file, "Svc svc)")).toEqual(["Svc.cls:1 Svc"]);
		expect(define(file, "Svc copy")).toEqual(["Svc.cls:1 Svc"]);
		// The use is the variable, which is not navigated, and not the class.
		expect(define(file, "svc; }")).toEqual([]);
	});
});

describe("workspace classes named like platform types", () => {
	const ws = new SemanticWorkspace();
	ws.setModel(
		new WorkspaceModel([
			parseProject(
				"/n/sfdx-project.json",
				'{"packageDirectories":[{"path":"core","package":"Core"},{"path":"extra"}]}',
			),
		]),
	);
	const body =
		"{ void f() { Object a = Schema.SoapType.STRING; Object b = SoapType.STRING; } }";
	ws.update(
		"/n/extra/SoapType.cls",
		"public class SoapType { public static String STRING = ''; }",
	);
	const at = (file: string, needle: string) => {
		const text = `public class X ${body}`;
		return ws
			.definitions(file, text, text.indexOf(needle) + needle.length - 1)
			.map((d) => d.file);
	};

	it("never stand for a name qualified with a platform namespace", () => {
		expect(at("/n/extra/X.cls", "Schema.SoapType.STRING")).toEqual([]);
		expect(at("/n/extra/X.cls", "b = SoapType.STRING")).toEqual([
			"/n/extra/SoapType.cls",
		]);
	});

	it("are invisible to a package when they are not packaged", () => {
		expect(at("/n/core/X.cls", "b = SoapType.STRING")).toEqual([]);
	});
});

describe("cross-language navigation", () => {
	const { define, references } = workspace();

	it("goes from scripts and templates to Apex, fields and components", () => {
		expect(define(`${PARENT}.js`, "Svc.load")).toEqual(["Svc.cls:5 load"]);
		expect(define(`${PARENT}.js`, "load();")).toEqual(["Svc.cls:5 load"]);
		expect(define(`${PARENT}.js`, "Order__c.T")).toEqual([
			"Total__c.field-meta.xml:1 Total__c",
		]);
		expect(define(`${PARENT}.js`, "c/childItem")).toEqual(["childItem.js:1 "]);
		expect(define(`${PARENT}.html`, "c-child")).toEqual(["childItem.js:1 "]);
	});

	it("goes from an object import to the object, and back", async () => {
		const file = "/w/app/lwc/orders/orders.js";
		const text =
			'import ORDER from "@salesforce/schema/Order__c";\nimport NONE from "@salesforce/schema/Missing__c";\n';
		const { ws, define: find } = workspace({
			[file]: text,
			"/w/app/layouts/Order__c-L.layout-meta.xml": "<Layout/>",
		});
		expect(find(file, 'Order__c"')).toEqual(["Order__c.object-meta.xml:1 "]);
		expect(find(file, "Missing__c")).toEqual([]);
		const report = await ws.references(
			"/w/app/objects/Order__c/Order__c.object-meta.xml",
			"<CustomObject/>",
			1,
			async () => undefined,
		);
		expect(report.references.map((r) => r.file)).toContain(file);
		expect(report.complete).toBe(false);
	});

	it("finds uses of an Apex method in Apex and components", async () => {
		expect(await references(SVC, "load(")).toEqual([
			"Use.cls:10 load",
			"parent.js:1 @salesforce/apex/Svc.load",
		]);
	});

	it("finds uses of one overload, leaving out same-named variables", async () => {
		expect(await references(BASE, "run(Integer")).toEqual([
			"Use.cls:5 run",
			"Use.cls:7 run",
			"Use.cls:9 run",
		]);
		expect(await references(BASE, "run() {}")).toEqual([
			"Use.cls:6 run",
			"Use.cls:8 run",
		]);
	});

	it("finds uses of fields and components", async () => {
		expect(
			await references(
				"/w/app/objects/Order__c/fields/Total__c.field-meta.xml",
				"Total__c",
			),
		).toEqual([
			"Use.cls:11 Total__c",
			"parent.js:2 @salesforce/schema/Order__c.Total__c",
		]);
		expect(await references(`${PARENT}.html`, "c-child")).toEqual([
			"parent.html:1 c-child-item",
			"parent.js:3 c/childItem",
		]);
	});
});

describe("overloads, overriding and polymorphism", () => {
	const files = {
		"/w/app/classes/I.cls":
			"public interface I { void act(); String over(Integer i); }",
		"/w/app/classes/P.cls":
			"public virtual class P implements I { public void run() {} public virtual void act() {} public virtual String over(Integer i) { return null; } public String over(String s) { return null; } public static void act(Integer i) {} }",
		"/w/app/classes/S.cls":
			"public class S extends P { public void run(Integer i) {} public override void act() { super.act(); } }",
		"/w/app/classes/T.cls":
			"public class T extends P { public override void act() {} }",
		"/w/app/classes/Out.cls":
			"public class Out extends Managed { public void act() {} void f() { act(); } }",
		"/w/app/classes/Go.cls": `public class Go {
	void f(I i, P p, S s, T t) {
		s.run(); s.run(1); s.run(1, 2);
		i.act();
		p.act();
		s.act();
		t.act();
		p.over('x'); p.over(1); p.over(unknown.value());
		unknown.act();
	}
}`,
	};
	const { define, report, show } = workspace(files);
	const GO = "/w/app/classes/Go.cls";
	const at = (name: string) => `/w/app/classes/${name}.cls`;

	it("picks an inherited overload over a nearer one that does not fit", () => {
		expect(define(GO, "run();")).toEqual(["P.cls:1 run"]);
		expect(define(GO, "run(1);")).toEqual(["S.cls:1 run"]);
		expect(define(GO, "run(1, 2)")).toEqual([]);
	});

	it("picks overloads by argument type, and all of them when undecided", () => {
		const { ws, text } = workspace(files);
		const offsets = (needle: string) =>
			ws
				.definitions(GO, text(GO), text(GO).indexOf(needle) + 2)
				.map((d) => text(d.file).slice(d.offset, d.offset + 8));
		expect(offsets("over('x')")).toEqual(["over(Str"]);
		expect(offsets("over(1)")).toEqual(["over(Int"]);
		expect(offsets("over(unk")).toHaveLength(2);
	});

	const relations = async (name: string, needle: string) => {
		const { references, undecided, complete } = await report(at(name), needle);
		return {
			uses: references
				.map((r) => `${show([r])[0].replace(/ .*/, "")} ${r.relation}`)
				.sort(),
			undecided: show([...undecided]),
			complete,
		};
	};

	it("relates calls through supertypes and to overrides", async () => {
		expect(await relations("I", "act()")).toEqual({
			uses: [
				"Go.cls:4 direct",
				"Go.cls:5 override",
				"Go.cls:6 override",
				"Go.cls:7 override",
				"S.cls:1 override",
			],
			undecided: ["Go.cls:9 act"],
			complete: true,
		});
		expect((await relations("S", "act()")).uses).toEqual([
			"Go.cls:4 mayDispatch",
			"Go.cls:5 mayDispatch",
			"Go.cls:6 direct",
			"S.cls:1 mayDispatch",
		]);
	});

	it("marks uses that fit an unrelated overload as uncertain", async () => {
		const { references } = await report(at("P"), "over(String");
		expect(references.map((r) => [show([r])[0], r.certain])).toEqual([
			["Go.cls:8 over", true],
			["Go.cls:8 over", false],
		]);
	});

	it("lists calls through a platform interface as possible", async () => {
		const { report: find, show: lines } = workspace({
			"/w/app/classes/Call.cls":
				"public class Call implements System.Callable { public Object call(String a, Map<String, Object> m) { return null; } }",
			"/w/app/classes/Through.cls":
				"public class Through { void f(Callable c, System.Callable d, Comparable e, List<String> l) { c.call('x', null); d.call('y', null); e.call('z', null); l.call('q', null); } }",
		});
		const { references, complete } = await find(
			"/w/app/classes/Call.cls",
			"call(String",
		);
		expect(references.map((r) => [r.relation, r.certain])).toEqual([
			["mayDispatch", false],
			["mayDispatch", false],
		]);
		expect(lines([...references])).toHaveLength(2);
		expect(complete).toBe(false);
	});

	it("says when a type outside the workspace may be involved", async () => {
		expect((await relations("Out", "act()")).complete).toBe(false);
	});
});

describe("generated declarations", () => {
	it("types wrapper classes, inheritance, enums and objects, with maps", () => {
		const { ws } = workspace();
		const typings = generateTypings(
			{
				model: ws.model,
				index: ws.apex,
				sobjects: ws.sobjects,
				lwc: ws.lwc,
			},
			ws.model.projects.find(({ root }) => root === "/w") as never,
		);
		// Imported fields, also through relationships; not every field.
		const named = typings.files["/w/.tatzeroko-virtual/named.d.ts"];
		expect(typings.modules["@salesforce/schema/Order__c.Total__c"]).toBe(
			"/w/.tatzeroko-virtual/named/schema$Order__c$$Total__c.d.ts",
		);
		expect(named).toContain(
			"export declare const schema$Order__c$$Total__c: { readonly fieldApiName: string; readonly objectApiName: string };",
		);
		// Hover names the field and what it is.
		expect(named).toMatch(
			/\/\*\*\n \* `Order__c\.Total__c`: \w+[^\n]*\n \*\/\nexport declare const schema\$Order__c\$\$Total__c/,
		);
		expect(named).not.toContain("Parent__c");
		expect(typings.files["/w/.tatzeroko-virtual/named.d.ts.map"]).toContain(
			"Total__c.field-meta.xml",
		);
		const shapes = typings.files["/w/.tatzeroko-virtual/shapes.d.ts"];
		expect(shapes).toContain("order: _.Order__c;");
		expect(shapes).toContain("kids: _.Svc_Row[];");
		expect(shapes).toContain('state: "OPEN" | "DONE";');
		expect(shapes).toMatch(/interface Svc \{\n\tstate: .*\n\tid: string;/);
		expect(shapes).toContain("Total__c: number;");
		expect(shapes).toContain("Parent__r: _.Order__c;");
		const map = JSON.parse(
			typings.files["/w/.tatzeroko-virtual/shapes.d.ts.map"],
		);
		expect(map.sources).toContain(
			"../app/objects/Order__c/fields/Total__c.field-meta.xml",
		);
		expect(typings.modules["@salesforce/apex/Svc.load"]).toBe(
			"/w/.tatzeroko-virtual/apex/Svc.load.d.ts",
		);
	});
});

describe("SObject namespaces", () => {
	const { ws } = workspace({
		"/w/ns/src/objects/Thing__c/fields/A__c.field-meta.xml": field(
			"A__c",
			"Text",
		),
		"/w/ns/src/objects/Account/fields/Extra__c.field-meta.xml": field(
			"Extra__c",
			"Checkbox",
		),
	});

	it("prefixes managed names outside their namespace only", () => {
		const outside = "/w/app/x.cls";
		const inside = "/w/ns/src/x.cls";
		const has = (object: string, name: string, from: string) =>
			ws.sobjects.field(object, name, from) !== undefined;
		expect(has("Thing__c", "A__c", inside)).toBe(true);
		expect(has("ns__Thing__c", "ns__A__c", outside)).toBe(true);
		expect(has("Thing__c", "A__c", outside)).toBe(false);
		expect(has("Account", "ns__Extra__c", outside)).toBe(true);
		expect(has("Account", "Extra__c", inside)).toBe(true);
	});
});

describe("described objects", () => {
	const describe_ = (name: string, body: string) =>
		`// This file is generated\nglobal class ${name} {\n${body}\n\n    global ${name} () \n    {\n    }\n}`;
	const folder = "/w/.sfdx/tools/sobjects/standardObjects";
	const { ws, define } = workspace({
		[`${folder}/Account.cls`]: describe_(
			"Account",
			"    global Id Id;\n    global String Name;\n    global User Owner;\n    /* help */\n    global List<Contact> Contacts;\n    global Decimal AnnualRevenue;",
		),
		[`${folder}/User.cls`]: describe_("User", "    global String Email;"),
		"/w/app/classes/Acc.cls":
			"public class Acc { @AuraEnabled public static Account get() { Account a; a.Owner.Email.trim(); a.Contacts.size(); return a; } }",
	});
	const ACC = "/w/app/classes/Acc.cls";

	it("types standard fields and relationships", () => {
		expect(define(ACC, "Email")).toEqual(["User.cls:3 Email"]);
		expect(define(ACC, "Owner")).toEqual(["Account.cls:5 Owner"]);
		expect(ws.apex.resolveType("Account", ACC)).toEqual([]);
	});

	it("gives components standard fields without expanding relationships", () => {
		const [project] = ws.model.projects.filter(({ root }) => root === "/w");
		const { files } = generateTypings(
			{ model: ws.model, index: ws.apex, sobjects: ws.sobjects, lwc: ws.lwc },
			project,
		);
		const shapes = files["/w/.tatzeroko-virtual/shapes.d.ts"];
		expect(shapes).toContain("AnnualRevenue: number;");
		expect(shapes).toContain("Owner: any;");
		expect(shapes).toContain("Contacts: any[];");
		expect(shapes).not.toContain("interface User");
	});

	it("keeps one project's org out of another", () => {
		expect(ws.sobjects.object("Account", "/w/ns/src/x.cls")).toBeUndefined();
	});
});

describe("component facts", () => {
	it("ignores comments, strings and regular expressions", () => {
		const text = `// import x from "c/no";
/* import y from "c/no2" */
const s = 'import z from "c/no3"'; const r = /"/; import a, { b } from "c/one";
export { c } from 'c/two'; import "c/three"; const d = import("c/four");`;
		const found = lwcImports(text);
		expect(found.map((i) => i.module)).toEqual([
			"c/one",
			"c/two",
			"c/three",
			"c/four",
		]);
		expect(found[0].local).toBe("a");
		for (const { module, offset } of found)
			expect(text.slice(offset, offset + module.length)).toBe(module);
	});

	it("reads custom tags, not commented or base ones", () => {
		expect(
			lwcTags(
				"<!-- <c-no></c-no> --><lightning-card><c-a-b-item></c-a-b-item></lightning-card>",
			).map((t) => t.module),
		).toEqual(["c/aBItem"]);
	});
});
