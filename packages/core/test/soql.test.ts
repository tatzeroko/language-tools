import { describe, expect, it } from "vitest";
import { soqlAt } from "../src/index/soql";

/** What `|` (placed before a name's last character) points at. */
function at(source: string) {
	const offset = source.indexOf("|");
	return soqlAt(source.replace("|", ""), offset);
}

describe("names in inline SOQL", () => {
	it("reads field paths against the queried object", () => {
		expect(at("x = [SELECT Na|me FROM Account];")).toEqual({
			kind: "field",
			object: "Account",
			path: ["Name"],
			segment: 0,
		});
		expect(
			at("x = [select Id, Owner.Manager.Na|me from Contact where Id != null];"),
		).toMatchObject({
			object: "Contact",
			path: ["Owner", "Manager", "Name"],
			segment: 2,
		});
		expect(
			at("x = [SELECT Id FROM Contact WHERE Acc|ount.Name = 'a']"),
		).toMatchObject({
			path: ["Account", "Name"],
			segment: 0,
		});
		expect(
			at("x = [SELECT Id FROM Order__c ORDER BY Total__|c DESC]"),
		).toMatchObject({
			object: "Order__c",
			path: ["Total__c"],
		});
		// Inside functions, and with the object's alias.
		expect(at("x = [SELECT COUNT(I|d) FROM Account]")).toMatchObject({
			path: ["Id"],
		});
		expect(at("x = [SELECT a.Na|me FROM Account a]")).toMatchObject({
			object: "Account",
			path: ["Name"],
			segment: 0,
		});
	});

	it("reads child-relationship subqueries through their parent", () => {
		const query =
			"x = [SELECT Id, (SELECT Na|me, Owner.Id FROM Kids__r WHERE Total__c > 1) FROM Order__c]";
		expect(at(query)).toEqual({
			kind: "field",
			object: "Kids__r",
			parent: "Order__c",
			path: ["Name"],
			segment: 0,
		});
		expect(
			at("x = [SELECT Id, (SELECT Id FROM Kid|s__r) FROM Order__c]"),
		).toEqual({
			kind: "relationship",
			parent: "Order__c",
			relationship: "Kids__r",
		});
	});

	it("reads the object after FROM, and objects of semi-joins", () => {
		expect(at("x = [SELECT Id FROM Accou|nt]")).toEqual({
			kind: "object",
			object: "Account",
		});
		expect(
			at(
				"x = [SELECT Id FROM Account WHERE Id IN (SELECT Accoun|tId FROM Contact)]",
			),
		).toMatchObject({ object: "Contact", path: ["AccountId"] });
	});

	it("leaves Apex to Apex, and answers nothing where the object is unclear", () => {
		// Bind expressions are Apex.
		expect(
			at("x = [SELECT Id FROM Account WHERE Name = :na|me]"),
		).toBeUndefined();
		expect(
			at("x = [SELECT Id FROM Account WHERE Id IN :acc.Ids|s]"),
		).toBeUndefined();
		// Outside any query.
		expect(at("String na|me = 'x';")).toBeUndefined();
		expect(at("list[i|]; Integer[] a = new Integer[] { 1 };")).toBeUndefined();
		// Polymorphic fields: not resolved here.
		expect(
			at("x = [SELECT TYPEOF What WHEN Account THEN Na|me END FROM Event]"),
		).toEqual({ kind: "other" });
		// Strings, keywords and aliases of aggregates are not fields.
		expect(at("x = [SELECT Id FROM Account WHERE Name = 'Na|me']")).toEqual({
			kind: "other",
		});
		expect(at("x = [SELECT COUNT(Id) tota|l FROM Account]")).toEqual({
			kind: "other",
		});
		expect(at("x = [SELECT Id FROM Account LIMI|T 1]")).toEqual({
			kind: "other",
		});
		// SOSL is another language.
		expect(
			at("x = [FIND 'a' IN ALL FIELDS RETURNING Accou|nt(Name)]"),
		).toBeUndefined();
	});
});
