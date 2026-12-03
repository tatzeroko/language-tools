import * as path from "node:path";
import * as vscode from "vscode";

// Investigation, not in CI: which Apex definitions cross projects, and from
// whom, with Salesforce's Apex extension installed.
const root = process.env.TZ_TEST_WORKSPACE ?? "";

async function defineAt(file: string, marker: string) {
	const uri = vscode.Uri.file(path.join(root, file));
	const document = await vscode.workspace.openTextDocument(uri);
	await vscode.window.showTextDocument(document);
	const offset = document.getText().indexOf(marker);
	const found =
		(await vscode.commands.executeCommand<
			Array<vscode.Location | vscode.LocationLink>
		>("vscode.executeDefinitionProvider", uri, document.positionAt(offset))) ??
		[];
	return found.map((l) => {
		const target = "targetUri" in l ? l.targetUri : l.uri;
		const range = "targetUri" in l ? l.targetRange : l.range;
		return `${path.relative(root, target.fsPath)}:${range.start.line + 1}`;
	});
}

async function hoverAt(file: string, marker: string, skip = 0) {
	const uri = vscode.Uri.file(path.join(root, file));
	const document = await vscode.workspace.openTextDocument(uri);
	await vscode.window.showTextDocument(document);
	const offset = document.getText().indexOf(marker) + skip;
	const hovers =
		(await vscode.commands.executeCommand<vscode.Hover[]>(
			"vscode.executeHoverProvider",
			uri,
			document.positionAt(offset),
		)) ?? [];
	return hovers.map((hover) =>
		hover.contents
			.map((c) => (typeof c === "string" ? c : c.value))
			.join(" | ")
			.slice(0, 200),
	);
}

suite("Cross-project Apex", () => {
	test("reports definitions", async function () {
		this.timeout(600000);
		const started = Date.now();
		let within: string[] = [];
		// Salesforce's Apex server takes a while to index.
		while (Date.now() - started < 300000) {
			within = await defineAt(
				"force-app/main/default/classes/RootUse.cls",
				"RootHelper.go",
			);
			if (within.length > 0) {
				break;
			}
			await new Promise((resolve) => setTimeout(resolve, 2000));
		}
		// Let both servers settle once the first answers.
		await new Promise((resolve) => setTimeout(resolve, 5000));
		const report = {
			readyAfterMs: Date.now() - started,
			within: await defineAt(
				"force-app/main/default/classes/RootUse.cls",
				"RootHelper.go",
			),
			declared: await defineAt("user/src/classes/Use.cls", "Util.go"),
			undeclared: await defineAt("other/src/classes/Guess.cls", "Util.go"),
			nestedWithin: await defineAt("user/src/classes/Use.cls", "Use {"),
		};
		const probe = "force-app/main/default/classes/HoverProbe.cls";
		const hovers = {
			label: await hoverAt(probe, "Greeting", 1),
			soqlField: await hoverAt(probe, "Total__c FROM", 1),
			soqlObject: await hoverAt(probe, "Order__c WHERE", 1),
			returnType: await hoverAt(probe, "Order__c> big", 1),
		};
		const definitions = {
			label: await defineAt(probe, "Greeting"),
			soqlField: await defineAt(probe, "Total__c FROM"),
		};
		console.log(`HOVER ${JSON.stringify({ hovers, definitions })}`);
		console.log(`CROSS ${JSON.stringify(report)}`);
	});
});
