// todo
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";

import * as vscode from "vscode";
import { assertTypedProbe } from "../typed-probe";

// The launcher's own copy of test-fixtures/apex-workspace.
const fixtureRoot = process.env.TZ_TEST_WORKSPACE ?? "";
if (!fixtureRoot) {
	throw new Error("TZ_TEST_WORKSPACE is not set");
}
const documentPath = path.join(
	fixtureRoot,
	"force-app",
	"main",
	"default",
	"lwc",
	"contactViewer",
	"contactViewer.js",
);
const documentUri = vscode.Uri.file(documentPath);
const packageDocumentPath = path.join(
	fixtureRoot,
	"packages",
	"feature-a",
	"main",
	"default",
	"lwc",
	"packageContactViewer",
	"packageContactViewer.js",
);
const packageDocumentUri = vscode.Uri.file(packageDocumentPath);

type FixtureCase = {
	readonly name: string;
	readonly documentPath: string;
	readonly documentUri: vscode.Uri;
	readonly assertText?: boolean;
};

const fixtureCases: FixtureCase[] = [
	{
		name: "root jsconfig project",
		documentPath,
		documentUri,
		assertText: true,
	},
	{
		name: "nested package project",
		documentPath: packageDocumentPath,
		documentUri: packageDocumentUri,
	},
];

async function activateExtension() {
	const extension = vscode.extensions.getExtension(
		"tatzeroko.tatzeroko-vscode",
	);
	assert.ok(extension, "expected Tatzeroko extension to be installed");
	await extension.activate();
	await vscode.extensions
		.getExtension("vscode.typescript-language-features")
		?.activate();
	return extension;
}

async function waitFor<T>(fn: () => Promise<T | undefined>, timeoutMs = 15000) {
	const started = Date.now();
	let lastValue: T | undefined;
	while (Date.now() - started < timeoutMs) {
		lastValue = await fn();
		if (lastValue !== undefined) {
			return lastValue;
		}
		await new Promise((resolve) => setTimeout(resolve, 200));
	}
	return lastValue;
}

async function expectApexTyping(documentUri: vscode.Uri, documentPath: string) {
	assert.ok(fs.existsSync(documentPath), `${documentPath} is missing`);
	const document = await vscode.workspace.openTextDocument(documentUri);
	await vscode.window.showTextDocument(document);
	const marker = "search({";
	const markerIndex = document.getText().indexOf(marker);
	assert.ok(markerIndex >= 0, `expected search call in ${documentPath}`);
	const position = document.positionAt(markerIndex);
	const hover = await waitFor(async () => {
		const hovers = (await vscode.commands.executeCommand(
			"vscode.executeHoverProvider",
			document.uri,
			position,
		)) as vscode.Hover[] | undefined;
		return hovers?.find((item) => hoverText(item).includes("query?: string"));
	});
	assert.ok(
		hover,
		`expected hover with generated Apex params type in ${documentPath}`,
	);
	const definitions = (
		(await vscode.commands.executeCommand(
			"vscode.executeDefinitionProvider",
			document.uri,
			position,
		)) as Array<vscode.Location | vscode.LocationLink>
	).map((l) =>
		path.basename("targetUri" in l ? l.targetUri.fsPath : l.uri.fsPath),
	);
	assert.deepStrictEqual(definitions, ["ContactController.cls"]);
	const diagnostics = await waitFor(async () => {
		const items = vscode.languages.getDiagnostics(document.uri);
		return items.some(
			(item) =>
				item.code === 2307 &&
				item.message.includes("@salesforce/apex/ContactController.search"),
		)
			? undefined
			: true;
	}, 15000);
	assert.strictEqual(
		diagnostics,
		true,
		`expected resolved Apex module to clear TS2307 in ${documentPath}`,
	);
}

function hoverText(hover: vscode.Hover | undefined) {
	if (!hover) {
		return "";
	}
	return hover.contents
		.map((content) => {
			if (typeof content === "string") {
				return content;
			}
			if ("value" in content) {
				return content.value;
			}
			return "";
		})
		.join("\n");
}

suite("Apex virtual types integration", () => {
	test("has exact types, none of them silently any", async () => {
		await activateExtension();
		await assertTypedProbe();
	}).timeout(90000);

	for (const fixtureCase of fixtureCases) {
		test(`exposes generated Apex typings in ${fixtureCase.name}`, async () => {
			await activateExtension();
			const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
			assert.ok(workspace, "expected a workspace folder to be open");
			// Through Uri, as VS Code lower-cases Windows drive letters.
			assert.strictEqual(workspace, vscode.Uri.file(fixtureRoot).fsPath);
			await expectApexTyping(fixtureCase.documentUri, fixtureCase.documentPath);
			if (fixtureCase.assertText) {
				const document = await vscode.workspace.openTextDocument(
					fixtureCase.documentUri,
				);
				const text = document.getText();
				assert.match(text, /search\(\{/);
			}
		});
	}
});
