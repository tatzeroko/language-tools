import { describe, expect, it } from "vitest";
import { parseProject, SemanticWorkspace, WorkspaceModel } from "../src";

// Constructs where a name-based resolver is tempted to answer wrongly. Each
// expectation is what Apex itself resolves (or nothing, where the answer is
// not decided by these files). Written for the v0.3.0 release review.

const field = (name: string, type: string, extra = "") =>
	`<CustomField><fullName>${name}</fullName><type>${type}</type>${extra}</CustomField>`;
const C = "/w/app/classes";
const O = "/w/app/objects";

const files: Record<string, string> = {
	[`${C}/Util.cls`]: `public class Util {
	public static void go() {}
	public static Util make() { return new Util(); }
	public void inst() {}
	public static void over(Integer i) {}
	public static void over(String s) {}
	public String name;
	public String prop { get; set; }
}`,
	[`${C}/Base.cls`]: `public virtual class Base {
	public virtual void fromBase() {}
}`,
	[`${C}/Child.cls`]: `public class Child extends Base {
	public override void fromBase() { super.fromBase(); }
}`,
	[`${C}/Outer.cls`]: `public class Outer {
	public class Util {
		public void innerOnly() {}
	}
	public enum Color { RED, BLUE }
	public static void f() {
		Util.go();
		new Util().innerOnly();
		Color c = Color.RED;
	}
}`,
	[`${C}/Database.cls`]: `public class Database {
	public static void mine() {}
}`,
	[`${C}/Use.cls`]: `public class Use {
	public static void run(List<Util> us, Child ch) {
		Util util = Util.make();
		util.inst();
		Util.make().inst();
		Util.over(1);
		Util.over('x');
		for (Util u : us) { u.inst(); }
		us[0].inst();
		ch.fromBase();
		String s = 'Util.go()';
		// Util.go();
		List<Account> a = [SELECT Id FROM Account WHERE Name = :util.name];
		Database.query('SELECT Id FROM Account');
		Database.mine();
		System.debug(util.prop);
		Outer.Util ou = new Outer.Util();
		ou.innerOnly();
		Outer.Color c = Outer.Color.BLUE;
		String outer = 'x';
	}
}`,
	[`${C}/Q.cls`]: `public class Q {
	public static void q(Decimal Total__c) {
		List<Order__c> a = [SELECT Customer__r.Tier__c FROM Order__c];
		List<Order__c> b = [SELECT o.Total__c FROM Order__c o];
		List<Order__c> c = [SELECT Id FROM Order__c WHERE Customer__c IN (SELECT Id FROM Account WHERE Tier__c = 'x')];
		List<Account> d = [SELECT Total__c, (SELECT Total__c FROM Orders__r) FROM Account];
		List<Order__c> e = [SELECT Total__c, (SELECT Total__c FROM Lines__r) FROM Order__c];
		List<Event> f = [SELECT TYPEOF What WHEN Account THEN Tier__c END FROM Event];
		List<Order__c> g = [SELECT Owner.Name FROM Order__c WHERE Total__c > :Total__c];
		List<Line__c> h = [SELECT Order__r.Customer__r.Tier__c FROM Line__c];
	}
}`,
	[`${O}/Order__c/Order__c.object-meta.xml`]: "<CustomObject/>",
	[`${O}/Order__c/fields/Total__c.field-meta.xml`]: field(
		"Total__c",
		"Currency",
	),
	[`${O}/Order__c/fields/Customer__c.field-meta.xml`]: field(
		"Customer__c",
		"Lookup",
		"<referenceTo>Account</referenceTo><relationshipName>Orders</relationshipName>",
	),
	[`${O}/Account/fields/Tier__c.field-meta.xml`]: field("Tier__c", "Text"),
	[`${O}/Account/fields/Total__c.field-meta.xml`]: field("Total__c", "Number"),
	[`${O}/Line__c/Line__c.object-meta.xml`]: "<CustomObject/>",
	[`${O}/Line__c/fields/Order__c.field-meta.xml`]: field(
		"Order__c",
		"MasterDetail",
		"<referenceTo>Order__c</referenceTo><relationshipName>Lines</relationshipName>",
	),
	[`${O}/Line__c/fields/Total__c.field-meta.xml`]: field(
		"Total__c",
		"Currency",
	),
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

/** Where go to definition leads from `token`, found right after `before`. */
function define(file: string, before: string, token: string): string[] {
	const text = files[file];
	const at = text.indexOf(before + token);
	if (at < 0) throw new Error(`no ${before + token}`);
	return ws
		.definitions(file, text, at + before.length + 1)
		.map(({ file: target, offset }) => {
			const line = files[target].slice(0, offset).split("\n").length;
			return `${target.replace("/w/app/", "")}:${line}`;
		});
}

describe("Apex where names mislead", () => {
	it.each([
		["util.", "inst", ["classes/Util.cls:4"]],
		// The name a local variable declares, also when a class shares it.
		["Util ", "util = Util.make", []],
		["String ", "outer = 'x'", []],
		["Util.make().", "inst", ["classes/Util.cls:4"]],
		["Util.", "over(1)", ["classes/Util.cls:5"]],
		["Util.", "over('x')", ["classes/Util.cls:6"]],
		["{ u.", "inst", ["classes/Util.cls:4"]],
		["us[0].", "inst", ["classes/Util.cls:4"]],
		["ch.", "fromBase", ["classes/Child.cls:2"]],
		["String s = 'Util.", "go", []],
		["// Util.", "go", []],
		[":util.", "name", ["classes/Util.cls:7"]],
		// A project's own Database class hides System.Database.
		["Database.", "query", []],
		["Database.", "mine", ["classes/Database.cls:2"]],
		["util.", "prop", ["classes/Util.cls:8"]],
		["ou.", "innerOnly", ["classes/Outer.cls:3"]],
		["Outer.Color.", "BLUE", ["classes/Outer.cls:5"]],
	])("Use.cls: %s%s", (before, token, expected) => {
		expect(define(`${C}/Use.cls`, before, token)).toEqual(expected);
	});

	it.each([
		// The inner class hides the top-level one, which has `go`.
		["\t\t", "Util.go", ["classes/Outer.cls:2"]],
		["\t\tUtil.", "go", []],
		["new Util().", "innerOnly", ["classes/Outer.cls:3"]],
		["Color c = Color.", "RED", ["classes/Outer.cls:5"]],
	])("Outer.cls: %s%s", (before, token, expected) => {
		expect(define(`${C}/Outer.cls`, before, token)).toEqual(expected);
	});

	it("follows super to the overridden method", () => {
		expect(define(`${C}/Child.cls`, "super.", "fromBase")).toEqual([
			"classes/Base.cls:2",
		]);
	});
});

describe("inline SOQL where names mislead", () => {
	it.each([
		[
			"a = [SELECT Customer__r.",
			"Tier__c",
			["objects/Account/fields/Tier__c.field-meta.xml:1"],
		],
		[
			"a = [SELECT ",
			"Customer__r",
			["objects/Order__c/fields/Customer__c.field-meta.xml:1"],
		],
		[
			"b = [SELECT o.",
			"Total__c",
			["objects/Order__c/fields/Total__c.field-meta.xml:1"],
		],
		[
			"FROM Account WHERE ",
			"Tier__c",
			["objects/Account/fields/Tier__c.field-meta.xml:1"],
		],
		// The same field name on the outer and the inner object.
		[
			"d = [SELECT ",
			"Total__c",
			["objects/Account/fields/Total__c.field-meta.xml:1"],
		],
		[
			"d = [SELECT Total__c, (SELECT ",
			"Total__c",
			["objects/Order__c/fields/Total__c.field-meta.xml:1"],
		],
		[
			"e = [SELECT Total__c, (SELECT ",
			"Total__c",
			["objects/Line__c/fields/Total__c.field-meta.xml:1"],
		],
		[
			"e = [SELECT Total__c, (SELECT Total__c FROM ",
			"Lines__r",
			["objects/Line__c/fields/Order__c.field-meta.xml:1"],
		],
		// TYPEOF and standard relationships are not decided by these files.
		["THEN ", "Tier__c", []],
		["g = [SELECT Owner.", "Name", []],
		// A bind is Apex: the parameter, left to Apex's own server.
		["WHERE Total__c > :", "Total__c", []],
		[
			"g = [SELECT Owner.Name FROM Order__c WHERE ",
			"Total__c",
			["objects/Order__c/fields/Total__c.field-meta.xml:1"],
		],
		[
			"h = [SELECT Order__r.Customer__r.",
			"Tier__c",
			["objects/Account/fields/Tier__c.field-meta.xml:1"],
		],
	])("Q.cls: %s%s", (before, token, expected) => {
		expect(define(`${C}/Q.cls`, before, token)).toEqual(expected);
	});
});
