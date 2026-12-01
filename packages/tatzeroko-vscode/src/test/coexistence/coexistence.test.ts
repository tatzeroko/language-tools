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
		assert.ok(definitions.some((d) => d.startsWith("ContactController.cls:")));
		assert.strictEqual(new Set(definitions).size, definitions.length);
	});

	test("adds component uses without duplicating Apex references", async () => {
		const document = await open("classes/ContactController.cls");
		const position = document.positionAt(
			document.getText().indexOf("search(String") + 1,
		);
		const references = names(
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

	test("leaves the same Apex definition to Salesforce", async () => {
		const document = await open("classes/ContactController.cls");
		const position = document.positionAt(
			document.getText().indexOf("ContactController") + 1,
		);
		const definitions = names(
			(await vscode.commands.executeCommand<Answer[]>(
				"vscode.executeDefinitionProvider",
				document.uri,
				position,
			)) ?? [],
		);
		console.log(`class definition: ${definitions}`);
		assert.ok(definitions.length <= 1, String(definitions));
	});
});
