import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@vscode/test-cli";

const packageRoot = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(packageRoot, "test-fixtures/apex-workspace");

/** A throwaway profile, so settings and extensions never reach the user's own. */
const profile = (name) => {
	const directory = mkdtempSync(path.join(tmpdir(), `tz-${name}-`));
	if (name === "native") {
		cpSync(path.join(packageRoot, "test-fixtures/user/native"), directory, {
			recursive: true,
		});
	}
	return ["--user-data-dir", directory];
};

const suite = (label, installExtensions = []) => ({
	label,
	files: `out/test/test/${label}/**/*.test.js`,
	launchArgs: [fixture, ...profile(label)],
	workspaceFolder: fixture,
	installExtensions,
	mocha: { timeout: 120000 },
});

export default defineConfig([
	suite("default"),
	suite("native", ["TypeScriptTeam.native-preview"]),
	suite("coexistence", [
		"salesforce.salesforcedx-vscode-core",
		"salesforce.salesforcedx-vscode-apex",
		"salesforce.salesforcedx-vscode-lwc",
	]),
]);
