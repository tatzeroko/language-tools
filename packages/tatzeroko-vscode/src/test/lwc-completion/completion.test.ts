import * as assert from "node:assert";
import * as path from "node:path";
import * as vscode from "vscode";

// Investigation, not a check of Tatzeroko: which tags and attributes
// Salesforce's LWC extension completes in a root project and in a nested,
// namespaced one. It reports what it finds; it fails only if the LWC server
// never answers, so that silence is not reported as a finding.
const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";

async function completeAt(file: string, text: string): Promise<string[]> {
	const uri = vscode.Uri.file(path.join(root, file));
	const document = await vscode.workspace.openTextDocument(uri);
	await vscode.window.showTextDocument(document);
	const edit = new vscode.WorkspaceEdit();
	edit.replace(
		uri,
		new vscode.Range(0, 0, document.lineCount, 0),
		`<template>\n\t${text}\n</template>\n`,
	);
	await vscode.workspace.applyEdit(edit);
	const at = new vscode.Position(1, 1 + text.length);
	const list = await vscode.commands.executeCommand<vscode.CompletionList>(
		"vscode.executeCompletionItemProvider",
		uri,
		at,
	);
	return (list?.items ?? []).map((item) =>
		typeof item.label === "string" ? item.label : item.label.label,
	);
}

/** Definition answers at `marker` in `text`, as `file:line`, repeats kept. */
async function defineAt(file: string, text: string, marker: string) {
	const uri = vscode.Uri.file(path.join(root, file));
	const document = await vscode.workspace.openTextDocument(uri);
	await vscode.window.showTextDocument(document);
	const edit = new vscode.WorkspaceEdit();
	edit.replace(
		uri,
		new vscode.Range(0, 0, document.lineCount, 0),
		`<template>\n\t${text}\n</template>\n`,
	);
	await vscode.workspace.applyEdit(edit);
	const at = new vscode.Position(1, 1 + text.indexOf(marker) + 1);
	const answers =
		(await vscode.commands.executeCommand<
			(vscode.Location | vscode.LocationLink)[]
		>("vscode.executeDefinitionProvider", uri, at)) ?? [];
	return answers.map((a) => {
		const target = "targetUri" in a ? a.targetUri : a.uri;
		const range = "targetUri" in a ? a.targetRange : a.range;
		return `${path.relative(root, target.fsPath)}:${range.start.line}`;
	});
}

/** Hover texts at `marker` in `text`, one per provider that answered. */
async function hoverAt(file: string, text: string, marker: string) {
	const uri = vscode.Uri.file(path.join(root, file));
	const document = await vscode.workspace.openTextDocument(uri);
	await vscode.window.showTextDocument(document);
	const edit = new vscode.WorkspaceEdit();
	edit.replace(
		uri,
		new vscode.Range(0, 0, document.lineCount, 0),
		`<template>\n\t${text}\n</template>\n`,
	);
	await vscode.workspace.applyEdit(edit);
	const at = new vscode.Position(1, 1 + text.indexOf(marker) + 1);
	const hovers =
		(await vscode.commands.executeCommand<vscode.Hover[]>(
			"vscode.executeHoverProvider",
			uri,
			at,
		)) ?? [];
	return hovers.map((h) =>
		h.contents
			.map((c) => (typeof c === "string" ? c : c.value))
			.join(" | ")
			.slice(0, 200),
	);
}

const ROOT_HOST = "force-app/main/default/lwc/rootHost/rootHost.html";
const NESTED_HOST = "nested/src/lwc/nestedHost/nestedHost.html";
const tags = (labels: string[]) =>
	labels.filter((l) => /^(c|ns)-/.test(l)).sort();

suite("what Salesforce's LWC extension completes", () => {
	test("tags and attributes, root and nested project", async function () {
		this.timeout(240000);
		const lwc = vscode.extensions.getExtension(
			"salesforce.salesforcedx-vscode-lwc",
		);
		assert.ok(lwc, "Salesforce's LWC extension is not installed");
		await lwc.activate();
		let rootTags: string[] = [];
		const started = Date.now();
		while (Date.now() - started < 180000) {
			rootTags = tags(await completeAt(ROOT_HOST, "<c-"));
			if (rootTags.length > 0) {
				break;
			}
			await new Promise((resolve) => setTimeout(resolve, 2000));
		}
		assert.ok(rootTags.length > 0, "the LWC server never completed a tag");
		const report = {
			lwcVersion: lwc.packageJSON.version,
			readyMs: Date.now() - started,
			rootTags,
			rootAttributes: (await completeAt(ROOT_HOST, "<c-root-card ")).filter(
				(l) => /title|record|label/i.test(l),
			),
			nestedTags: tags(await completeAt(NESTED_HOST, "<c-")),
			nestedNamespacedTags: tags(await completeAt(NESTED_HOST, "<ns-")),
			nestedAttributes: (
				await completeAt(NESTED_HOST, "<c-nested-card ")
			).filter((l) => /title|record|label/i.test(l)),
			// Tatzeroko answers these too: a location listed twice means
			// Salesforce's server answered as well.
			rootTagDefinition: await defineAt(
				ROOT_HOST,
				'<c-root-card title="x"></c-root-card>',
				"root-card",
			),
			rootAttributeDefinition: await defineAt(
				ROOT_HOST,
				'<c-root-card title="x"></c-root-card>',
				"title",
			),
			nestedTagDefinition: await defineAt(
				NESTED_HOST,
				'<c-nested-card label="x"></c-nested-card>',
				"nested-card",
			),
			nestedAttributeDefinition: await defineAt(
				NESTED_HOST,
				'<c-nested-card label="x"></c-nested-card>',
				"label",
			),
			rootTagHover: await hoverAt(
				ROOT_HOST,
				'<c-root-card title="x"></c-root-card>',
				"root-card",
			),
			rootAttributeHover: await hoverAt(
				ROOT_HOST,
				'<c-root-card title="x"></c-root-card>',
				"title",
			),
			nestedTagHover: await hoverAt(
				NESTED_HOST,
				'<c-nested-card label="x"></c-nested-card>',
				"nested-card",
			),
			nestedAttributeHover: await hoverAt(
				NESTED_HOST,
				'<c-nested-card label="x"></c-nested-card>',
				"label",
			),
		};
		console.log(`LWC-COMPLETION ${JSON.stringify(report)}`);
	});
});
