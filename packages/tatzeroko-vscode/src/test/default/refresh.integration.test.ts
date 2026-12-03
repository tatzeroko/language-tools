import * as assert from "node:assert";
import * as path from "node:path";
import * as vscode from "vscode";
import { poll } from "../support";

const root = process.env.TZ_TEST_WORKSPACE ?? "";
const at = (file: string) =>
	vscode.Uri.file(path.join(root, "force-app/main/default", file));

suite("Open scripts when Apex changes", () => {
	test("drops an import error once the method exists, without touching the script", async function () {
		this.timeout(120000);
		await vscode.extensions
			.getExtension("tatzeroko.tatzeroko-vscode")
			?.activate();
		const probe = at("lwc/lateProbe/lateProbe.js");
		await vscode.window.showTextDocument(
			await vscode.workspace.openTextDocument(probe),
		);
		const missing = () =>
			vscode.languages
				.getDiagnostics(probe)
				.map((d) => d.message)
				.filter((m) => m.includes("Cannot find module"));
		// Only `later` is missing once Tatzeroko's declarations are in.
		const before = await poll(
			missing,
			(list) => list.length === 1 && list[0].includes("TypedController.later"),
		);
		assert.strictEqual(before.length, 1, JSON.stringify(before));

		// An unsaved edit in the Apex class, in another editor.
		const apex = await vscode.workspace.openTextDocument(
			at("classes/TypedController.cls"),
		);
		await vscode.window.showTextDocument(apex, { preview: false });
		const edit = new vscode.WorkspaceEdit();
		edit.insert(
			apex.uri,
			apex.positionAt(apex.getText().lastIndexOf("}")),
			"\t@AuraEnabled\n\tpublic static Integer later() {\n\t\treturn 1;\n\t}\n",
		);
		assert.ok(await vscode.workspace.applyEdit(edit));
		try {
			const after = await poll(missing, (list) => list.length === 0, 30000);
			assert.deepStrictEqual(after, []);
		} finally {
			await vscode.commands.executeCommand("workbench.action.files.revert");
		}
	});
});
