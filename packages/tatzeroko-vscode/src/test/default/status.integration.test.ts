import * as assert from "node:assert";
import * as vscode from "vscode";

suite("Show Status", () => {
	test("reports the fixture's projects once indexing is done", async () => {
		const extension = vscode.extensions.getExtension(
			"tatzeroko.tatzeroko-vscode",
		);
		assert.ok(extension);
		await extension.activate();
		let text = "";
		// Indexing runs after activation; the report says when it is done.
		for (let i = 0; i < 60 && !/Server: ready/.test(text); i++) {
			text = await vscode.commands.executeCommand<string>(
				"tatzeroko.showStatus",
			);
			if (!/Server: ready/.test(text)) {
				await new Promise((resolve) => setTimeout(resolve, 500));
			}
		}
		assert.match(text, /Server: ready/);
		assert.match(text, /Projects: [1-9]/);
		assert.match(text, /Files: .*\d+ apex/);
		assert.match(text, /TypeScript with the Tatzeroko plugin/);
	});
});
