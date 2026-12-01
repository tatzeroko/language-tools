import * as assert from "node:assert";
import * as path from "node:path";
import * as vscode from "vscode";
import { poll } from "./support";

export const typedProbePath = () =>
	path.join(
		vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "",
		"force-app/main/default/lwc/typedProbe/typedProbe.js",
	);

/** Requires exact types in a file where a silent `any` is itself an error. */
export async function assertTypedProbe() {
	const document = await vscode.workspace.openTextDocument(typedProbePath());
	await vscode.window.showTextDocument(document);
	const messages = () =>
		vscode.languages
			.getDiagnostics(document.uri)
			.map((d) => d.message.replace(/ on type .*/s, ""));
	const only = ["Property 'doesNotExist' does not exist"];
	const found = await poll(
		messages,
		(list) => JSON.stringify(list) === JSON.stringify(only),
	);
	assert.deepStrictEqual(found, only);
}
