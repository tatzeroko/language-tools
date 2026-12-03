import { describe, expect, it } from "vitest";
import { parseProject, SemanticWorkspace, WorkspaceModel } from "../src";

// Standard objects usually have no metadata files in a project. Salesforce's
// extension writes their describe to .sfdx/tools/sobjects (SFDX: Refresh
// SObject Definitions); Tatzeroko reads those files and nothing else.
const D = "/w/.sfdx/tools/sobjects/standardObjects";
const files: Record<string, string> = {
	[`${D}/Contact.cls`]: `global class Contact {
    global Id Id;
    global Account Account;
    global Id AccountId;
    global String FirstName;
    global SObject Owner;
}`,
	[`${D}/Account.cls`]: `global class Account {
    global String Name;
    global String AccountNumber;
}`,
	"/w/app/classes/Q.cls": `public class Q {
	void q() {
		List<Contact> a = [SELECT FirstName, Account.Name, Account.AccountNumber, Owner.Name
			FROM Contact WHERE Account.AccountNumber != NULL];
	}
}`,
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

const Q = "/w/app/classes/Q.cls";
const define = (before: string, token: string) => {
	const text = files[Q];
	const at = text.indexOf(before + token);
	if (at < 0) throw new Error(before + token);
	return ws
		.definitions(Q, text, at + before.length + 1)
		.map(({ file, offset, length }) => {
			const line = files[file].slice(0, offset).split("\n").length;
			return `${file.replace(`${D}/`, "")}:${line} ${files[file].slice(offset, offset + length)}`;
		});
};

describe("inline SOQL over described standard objects", () => {
	it.each([
		["SELECT ", "FirstName", ["Contact.cls:5 FirstName"]],
		["FirstName, ", "Account", ["Contact.cls:3 Account"]],
		["FirstName, Account.", "Name", ["Account.cls:2 Name"]],
		["Name, Account.", "AccountNumber", ["Account.cls:3 AccountNumber"]],
		["WHERE Account.", "AccountNumber", ["Account.cls:3 AccountNumber"]],
		// Polymorphic: the describe says SObject, so the object is not decided.
		["AccountNumber, Owner.", "Name", []],
	])("%s%s", (before, token, expected) => {
		expect(define(before, token)).toEqual(expected);
	});

	it("hovers a field reached through a standard relationship", () => {
		const text = files[Q];
		const at = text.indexOf("Account.AccountNumber") + "Account.".length + 1;
		expect(ws.apexHover(Q, text, at)).toContain("AccountNumber");
	});
});
