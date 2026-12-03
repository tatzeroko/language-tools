import * as assert from "node:assert";
import * as path from "node:path";
import * as vscode from "vscode";
import { hoverText, poll } from "../support";
import { assertTypedProbe, typedProbePath } from "../typed-probe";

const file = path.join(
	vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "",
	"force-app/main/default/lwc/contactViewer/nativeProbe.js",
);

suite("TypeScript 7", () => {
	let document: vscode.TextDocument;

	suiteSetup(async () => {
		const native = vscode.extensions.getExtension(
			"TypeScriptTeam.native-preview",
		);
		assert.ok(native, "TypeScript 7 extension is not installed");
		document = await vscode.workspace.openTextDocument(file);
		await vscode.window.showTextDocument(document);
		await vscode.extensions
			.getExtension("tatzeroko.tatzeroko-vscode")
			?.activate();
		const api = (await native.activate()) as Record<string, unknown>;
		console.log(
			`native ${native.packageJSON.version} api: ${Object.keys(api ?? {})}`,
		);
	});

	test("hides only the import errors of modules that exist", async () => {
		const unresolved = () =>
			vscode.languages
				.getDiagnostics(document.uri)
				.filter((d) => /Cannot find module/.test(d.message))
				.map((d) => document.getText(d.range));
		// The missing one is the control: it proves diagnostics are running.
		const found = await poll(
			() => unresolved(),
			(list) => list.length === 1 && list[0].includes("doesNotExist"),
		);
		assert.deepStrictEqual(found, [
			'"@salesforce/apex/ContactController.doesNotExist"',
		]);
	});

	test("shows the Apex signature on hover", async () => {
		const position = document.positionAt(
			document.getText().indexOf("search({"),
		);
		const text = await poll(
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
		assert.match(text, /search\(params: \{ query\?: string \| null \}\)/);
	});

	test("shows a label's type and text on hover", async () => {
		const position = document.positionAt(
			document.getText().indexOf("greeting.toUpperCase"),
		);
		const text = await poll(
			async () =>
				hoverText(
					await vscode.commands.executeCommand<vscode.Hover[]>(
						"vscode.executeHoverProvider",
						document.uri,
						position,
					),
				),
			(value) => value.includes("Hello from the fixture"),
		);
		assert.match(text, /const greeting: string/);
		assert.match(text, /Hello from the fixture/);
	});

	test("goes to the Apex method, with one answer", async () => {
		const position = document.positionAt(
			document.getText().indexOf("search({"),
		);
		const targets = await poll(
			async () =>
				(
					await vscode.commands.executeCommand<
						Array<vscode.Location | vscode.LocationLink>
					>("vscode.executeDefinitionProvider", document.uri, position)
				).map((l) =>
					path.basename("targetUri" in l ? l.targetUri.fsPath : l.uri.fsPath),
				),
			(list) => list.includes("ContactController.cls"),
		);
		assert.deepStrictEqual(targets, ["ContactController.cls"]);
	});

	test("has exact types, none of them silently any", async () => {
		await assertTypedProbe();
	});

	test("knows the type and declaration of a member", async () => {
		const probe = await vscode.workspace.openTextDocument(typedProbePath());
		const at = probe.positionAt(probe.getText().indexOf("].name;") + 3);
		const hover = await poll(
			async () =>
				hoverText(
					await vscode.commands.executeCommand<vscode.Hover[]>(
						"vscode.executeHoverProvider",
						probe.uri,
						at,
					),
				),
			(value) => value.includes("string"),
		);
		assert.match(hover, /name: string/);
		const targets = (
			await vscode.commands.executeCommand<
				Array<vscode.Location | vscode.LocationLink>
			>("vscode.executeDefinitionProvider", probe.uri, at)
		).map((l) => {
			const [uri, range] =
				"targetUri" in l ? [l.targetUri, l.targetRange] : [l.uri, l.range];
			return `${path.basename(uri.fsPath)}:${range.start.line + 1}`;
		});
		assert.deepStrictEqual(targets, ["TypedController.cls:4"]);
	});
});
