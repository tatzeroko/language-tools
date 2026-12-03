import * as assert from "node:assert";
import * as path from "node:path";
import * as vscode from "vscode";

suite("Template completion", () => {
	test("offers the project's components as tags without Salesforce's LWC extension", async function () {
		this.timeout(120000);
		const root = process.env.TZ_TEST_WORKSPACE;
		if (!root) {
			throw new Error("TZ_TEST_WORKSPACE is not set");
		}
		const extension = vscode.extensions.getExtension(
			"tatzeroko.tatzeroko-vscode",
		);
		assert.ok(extension);
		await extension.activate();
		const uri = vscode.Uri.file(
			path.join(
				root,
				"force-app/main/default/lwc/contactViewer/contactViewer.html",
			),
		);
		const document = await vscode.workspace.openTextDocument(uri);
		await vscode.window.showTextDocument(document);
		const edit = new vscode.WorkspaceEdit();
		edit.replace(
			uri,
			new vscode.Range(0, 0, document.lineCount, 0),
			"<template>\n\t<c-ty\n</template>\n",
		);
		await vscode.workspace.applyEdit(edit);
		let labels: string[] = [];
		// The server indexes after activation.
		for (let i = 0; i < 60 && !labels.includes("c-typed-probe"); i++) {
			const list = await vscode.commands.executeCommand<vscode.CompletionList>(
				"vscode.executeCompletionItemProvider",
				uri,
				new vscode.Position(1, 5),
			);
			labels = list.items.map((item) =>
				typeof item.label === "string" ? item.label : item.label.label,
			);
			if (!labels.includes("c-typed-probe")) {
				await new Promise((resolve) => setTimeout(resolve, 500));
			}
		}
		assert.ok(labels.includes("c-typed-probe"), labels.join(", "));
		await vscode.commands.executeCommand(
			"workbench.action.revertAndCloseActiveEditor",
		);
	});

	test("describes a component's tag on hover without Salesforce's LWC extension", async function () {
		this.timeout(120000);
		const root = process.env.TZ_TEST_WORKSPACE;
		if (!root) {
			throw new Error("TZ_TEST_WORKSPACE is not set");
		}
		const uri = vscode.Uri.file(
			path.join(
				root,
				"force-app/main/default/lwc/contactViewer/contactViewer.html",
			),
		);
		const document = await vscode.workspace.openTextDocument(uri);
		await vscode.window.showTextDocument(document);
		const edit = new vscode.WorkspaceEdit();
		edit.replace(
			uri,
			new vscode.Range(0, 0, document.lineCount, 0),
			"<template>\n\t<c-typed-probe></c-typed-probe>\n</template>\n",
		);
		await vscode.workspace.applyEdit(edit);
		let text = "";
		for (let i = 0; i < 60 && !text.includes("c/typedProbe"); i++) {
			const hovers =
				(await vscode.commands.executeCommand<vscode.Hover[]>(
					"vscode.executeHoverProvider",
					uri,
					new vscode.Position(1, 4),
				)) ?? [];
			text = hovers
				.flatMap((hover) => hover.contents)
				.map((c) => (typeof c === "string" ? c : c.value))
				.join("\n");
			if (!text.includes("c/typedProbe")) {
				await new Promise((resolve) => setTimeout(resolve, 500));
			}
		}
		assert.ok(text.includes("Lightning web component `c/typedProbe`"), text);
		await vscode.commands.executeCommand(
			"workbench.action.revertAndCloseActiveEditor",
		);
	});
});
