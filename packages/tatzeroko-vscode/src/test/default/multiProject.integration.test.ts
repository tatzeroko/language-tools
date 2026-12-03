import * as assert from "node:assert";
import * as path from "node:path";
import * as vscode from "vscode";

// Three Salesforce DX projects below the fixture's own: `user` declares a
// dependency on `base`'s package, `other` does not.
suite("Apex across projects", () => {
	const root = process.env.TZ_TEST_WORKSPACE ?? "";

	async function definitions(file: string, marker: string) {
		const uri = vscode.Uri.file(path.join(root, file));
		const document = await vscode.workspace.openTextDocument(uri);
		const position = document.positionAt(document.getText().indexOf(marker));
		const found =
			(await vscode.commands.executeCommand<
				Array<vscode.Location | vscode.LocationLink>
			>("vscode.executeDefinitionProvider", uri, position)) ?? [];
		return found.map((location) =>
			path.relative(
				root,
				("targetUri" in location ? location.targetUri : location.uri).fsPath,
			),
		);
	}

	test("follows a declared package dependency into another project, and only that", async function () {
		this.timeout(120000);
		if (!root) {
			throw new Error("TZ_TEST_WORKSPACE is not set");
		}
		const extension = vscode.extensions.getExtension(
			"tatzeroko.tatzeroko-vscode",
		);
		assert.ok(extension);
		await extension.activate();
		const target = path.join("multi", "base", "src", "classes", "MpUtil.cls");
		let declared: string[] = [];
		// The server indexes after activation.
		for (let i = 0; i < 60 && declared.length === 0; i++) {
			declared = await definitions(
				"multi/user/src/classes/MpUse.cls",
				"MpUtil.go",
			);
			if (declared.length === 0) {
				await new Promise((resolve) => setTimeout(resolve, 500));
			}
		}
		assert.deepStrictEqual(declared, [target]);
		// Same reference, but `other` does not declare the dependency.
		assert.deepStrictEqual(
			await definitions("multi/other/src/classes/MpGuess.cls", "MpUtil.go"),
			[],
		);
	});
});
