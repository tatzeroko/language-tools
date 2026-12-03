import * as assert from "node:assert";
import * as path from "node:path";
import * as vscode from "vscode";
import { hoverText, poll } from "../support";

const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
const open = async (file: string) => {
	const document = await vscode.workspace.openTextDocument(
		path.join(root, "force-app/main/default", file),
	);
	await vscode.window.showTextDocument(document);
	return document;
};

type Answer = vscode.Location | vscode.LocationLink;
const names = (answers: ReadonlyArray<Answer>) =>
	answers.map((l) => {
		const [uri, range] =
			"targetUri" in l ? [l.targetUri, l.targetRange] : [l.uri, l.range];
		return `${path.basename(uri.fsPath)}:${range.start.line + 1}`;
	});
/**
 * The places VS Code shows: it merges answers of several extensions that lead
 * to the same file and range, so each place must be listed once after that.
 */
const shown = (answers: ReadonlyArray<Answer>) => {
	const exact = new Map<string, Answer>();
	for (const l of answers) {
		const [uri, range] =
			"targetUri" in l ? [l.targetUri, l.targetRange] : [l.uri, l.range];
		exact.set(
			`${uri.toString()}#${range.start.line}:${range.start.character}-${range.end.line}:${range.end.character}`,
			l,
		);
	}
	return names([...exact.values()]);
};

suite("with the official Salesforce extensions", () => {
	suiteSetup(async () => {
		const ids = vscode.extensions.all
			.filter(({ id }) => /^salesforce\./i.test(id))
			.map((e) => e);
		assert.ok(
			ids.some(({ id }) => /salesforcedx-vscode-apex$/i.test(id)),
			"Salesforce extensions are not installed",
		);
		await vscode.extensions
			.getExtension("tatzeroko.tatzeroko-vscode")
			?.activate();
		await open("classes/ContactController.cls");
		for (const extension of ids) {
			const started = Date.now();
			await Promise.race([
				extension.activate().then(
					() => undefined,
					(error) => console.log(`activate ${extension.id}: ${error}`),
				),
				new Promise((resolve) => setTimeout(resolve, 60000)),
			]);
			console.log(
				`${extension.id} ${extension.packageJSON.version} active=${extension.isActive} ${Date.now() - started}ms`,
			);
		}
	});

	test("keeps typed imports and one definition in components", async () => {
		const document = await open("lwc/contactViewer/contactViewer.js");
		const position = document.positionAt(
			document.getText().indexOf("search({"),
		);
		const hover = await poll(
			async () =>
				hoverText(
					await vscode.commands.executeCommand<vscode.Hover[]>(
						"vscode.executeHoverProvider",
						document.uri,
						position,
					),
				),
			(value) => value.includes("query?: string"),
		);
		console.log(`hover: ${JSON.stringify(hover)}`);
		assert.match(hover, /query\?: string/);
		const definitions = names(
			await vscode.commands.executeCommand<Answer[]>(
				"vscode.executeDefinitionProvider",
				document.uri,
				position,
			),
		);
		console.log(`definitions: ${definitions}`);
		assert.deepStrictEqual(definitions, ["ContactController.cls:8"]);
	});

	test("adds component uses without duplicating Apex references", async () => {
		const document = await open("classes/ContactController.cls");
		const position = document.positionAt(
			document.getText().indexOf("search(String") + 1,
		);
		const references = shown(
			await poll(
				async () =>
					(await vscode.commands.executeCommand<Answer[]>(
						"vscode.executeReferenceProvider",
						document.uri,
						position,
					)) ?? [],
				(list) =>
					names(list).some((name) => name.startsWith("contactViewer.js")),
			),
		);
		console.log(`references: ${references}`);
		assert.ok(references.some((name) => name.startsWith("contactViewer.js")));
		const apex = references.filter((name) => name.includes(".cls:"));
		assert.strictEqual(new Set(apex).size, apex.length);
	});

	test("answers Apex beside Salesforce, each place shown once", async function () {
		this.timeout(240000);
		const caller = await open("classes/ContactCaller.cls");
		const call = caller.positionAt(caller.getText().indexOf("search(") + 1);
		const started = Date.now();
		// Tatzeroko gives no hover on an Apex class, so a hover is Salesforce's
		// server answering, and from then on its definitions too.
		const hover = hoverText(
			await poll(
				async () =>
					(await vscode.commands.executeCommand<vscode.Hover[]>(
						"vscode.executeHoverProvider",
						caller.uri,
						caller.positionAt(caller.getText().indexOf("ContactController")),
					)) ?? [],
				(list) => hoverText(list).trim() !== "",
				180000,
			),
		);
		console.log(
			`apex server ready after ${Date.now() - started}ms: ${hover.replace(/\s+/g, " ").slice(0, 80)}`,
		);
		if (hover.trim() === "") {
			console.log("SKIPPED: the Salesforce Apex server never answered");
			this.skip();
		}
		const answers =
			(await vscode.commands.executeCommand<Answer[]>(
				"vscode.executeDefinitionProvider",
				caller.uri,
				call,
			)) ?? [];
		console.log(`apex definition: ${names(answers)}`);
		// Both lead to the same place, which VS Code shows once.
		assert.deepStrictEqual(shown(answers), ["ContactController.cls:8"]);

		const target = await open("classes/ContactController.cls");
		const references = shown(
			(await vscode.commands.executeCommand<Answer[]>(
				"vscode.executeReferenceProvider",
				target.uri,
				target.positionAt(target.getText().indexOf("search(String") + 1),
			)) ?? [],
		);
		console.log(`references with Apex server: ${references}`);
		assert.ok(references.some((name) => name.startsWith("contactViewer.js")));
		assert.strictEqual(new Set(references).size, references.length);
	});

	// Salesforce's Apex server reads the first folder's project only, so in a
	// nested project nobody else answers: leaving it to that server is silence.
	test("answers Apex within a nested project, once", async function () {
		this.timeout(120000);
		const document = await vscode.workspace.openTextDocument(
			path.join(root, "multi/user/src/classes/MpUse.cls"),
		);
		await vscode.window.showTextDocument(document);
		const call = document.positionAt(
			document.getText().indexOf("MpUserHelper.go"),
		);
		const definitions = names(
			await poll(
				async () =>
					(await vscode.commands.executeCommand<Answer[]>(
						"vscode.executeDefinitionProvider",
						document.uri,
						call,
					)) ?? [],
				(list) => list.length > 0,
				60000,
			),
		);
		console.log(`nested apex definition: ${definitions}`);
		assert.deepStrictEqual(definitions, ["MpUserHelper.cls:1"]);
	});
});
