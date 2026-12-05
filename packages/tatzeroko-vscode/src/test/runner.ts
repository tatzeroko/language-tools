import * as path from "node:path";
import Mocha from "mocha";
import * as vscode from "vscode";

/**
 * Loaded by VS Code through --extensionTestsPath; scripts/vscode-test.mjs
 * passes the suite's compiled test files in TZ_TEST_FILES.
 */
export async function run(): Promise<void> {
	const files: unknown = JSON.parse(process.env.TZ_TEST_FILES ?? "[]");
	if (!Array.isArray(files) || files.length === 0) {
		throw new Error(
			"TZ_TEST_FILES lists no tests: start with scripts/vscode-test.mjs",
		);
	}
	// Testing a VSIX: the extension must be the installed one, not a source tree.
	const packagedIn = process.env.TZ_PACKAGED_IN;
	if (packagedIn) {
		const at = vscode.extensions.getExtension(
			"tatzeroko.tatzeroko-vscode",
		)?.extensionPath;
		const relative = at ? path.relative(packagedIn, at) : "..";
		if (relative.startsWith("..") || path.isAbsolute(relative)) {
			throw new Error(
				`expected the installed VSIX in ${packagedIn}, got ${at}`,
			);
		}
		console.log(`[runner] testing the installed extension at ${at}`);
	}
	const mocha = new Mocha({ ui: "tdd", color: true, timeout: 120000 });
	for (const file of files) {
		mocha.addFile(String(file));
	}
	const { failures, passes, pending } = await new Promise<{
		failures: number;
		passes: number;
		pending: number;
	}>((resolve) => {
		const runner = mocha.run(() =>
			resolve({
				failures: runner.stats?.failures ?? 0,
				passes: runner.stats?.passes ?? 0,
				pending: runner.stats?.pending ?? 0,
			}),
		);
	});
	// A skipped test is not a passing one: the run fails rather than hide it.
	if (failures > 0 || pending > 0 || passes === 0) {
		throw new Error(`${failures} failed, ${pending} skipped, ${passes} passed`);
	}
}
