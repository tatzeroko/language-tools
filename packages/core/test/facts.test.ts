import { describe, expect, it } from "vitest";
import { extractApexFacts, SymbolPool } from "../src";
import { findIdentifier } from "../src/apex/facts";

const facts = (text: string) => extractApexFacts(text, new SymbolPool());
const only = (text: string) => facts(text).types[0];
const summary = (text: string) =>
	only(text).members.map((m) => `${m.kind} ${m.name}:${m.type}`);

describe("extractApexFacts", () => {
	it("reads headers, annotations, parameters and the preceding doc comment", () => {
		const text = `/* license */
@RestResource(urlMapping='/x/*')
global with sharing class Foo extends Base implements A, Batchable<Map<Id, B>> {
	/** Finds it. */
	@AuraEnabled(cacheable=true)
	public static List<Map<String, Id>> find(final String q, List<Id> ids) { return new List<X>{ a < b }; }
}`;
		const type = only(text);
		expect(type.superTypes).toEqual(["Base", "A", "Batchable<Map<Id,B>>"]);
		expect(type.modifiers).toEqual(["global", "with sharing"]);
		const [method] = type.members;
		expect(method.type).toBe("List<Map<String,Id>>");
		expect(method.params).toEqual([
			{ name: "q", type: "String" },
			{ name: "ids", type: "List<Id>" },
		]);
		expect(method.annotations).toEqual([
			{ name: "AuraEnabled", args: "cacheable=true" },
		]);
		expect(text.slice(...(method.doc ?? [0, 0]))).toBe("/** Finds it. */");
		expect(text.slice(method.offset, method.offset + 4)).toBe("find");
	});

	it("is case-insensitive about keywords", () => {
		expect(summary("PUBLIC CLASS Foo { STATIC string s; }")).toEqual([
			"field s:string",
		]);
	});

	it("separates declarators from commas inside generic initialisers", () => {
		expect(
			summary(
				"class A { Map<String, Integer> m = new Map<String, Integer>(), n = null, o; Integer x = 1, y = 2; }",
			),
		).toEqual([
			"field m:Map<String,Integer>",
			"field n:Map<String,Integer>",
			"field o:Map<String,Integer>",
			"field x:Integer",
			"field y:Integer",
		]);
	});

	it("keeps inner types, properties, constructors, initialisers and enums apart", () => {
		const { types } = facts(
			"class A { static { run(); } A(Integer i) {} public B p { get { return x; } set; } class B { void m() {} } enum E { ONE, TWO } }",
		);
		expect(types.map((t) => [t.name, t.outer, t.kind])).toEqual([
			["A", undefined, "class"],
			["B", "A", "class"],
			["E", "A", "enum"],
		]);
		expect(types[0].members.map((m) => m.kind)).toEqual([
			"constructor",
			"property",
		]);
		expect(types[2].members.map((m) => m.name)).toEqual(["ONE", "TWO"]);
	});

	it("ignores braces in strings and comments, and recovers after broken members", () => {
		expect(
			summary(
				"class A { String s = '}\\'{'; // }\n /* { */ public Foo. @@ ; void ok() { String t = 'it'; } }",
			),
		).toContain("method ok:void");
	});

	it("survives truncation at every offset", () => {
		const text =
			"public class A { /* c */ List<Map<Id, B>> f(String s) { return x['a']; } enum E { X } }";
		for (let i = 0; i <= text.length; i++)
			expect(() => facts(text.slice(0, i))).not.toThrow();
	});

	it("bounds recursion on pathological input", () => {
		expect(() => facts("class A { ".repeat(20000))).not.toThrow();
		expect(() => facts(`class A { ${"a<".repeat(20000)}`)).not.toThrow();
	});

	it("finds identifiers without matching strings, comments or substrings", () => {
		expect(findIdentifier("foo 'foo' /*foo*/ Foo fooBar", "foo")).toEqual([
			0, 18,
		]);
	});
});
