// biome-ignore-all lint/style/useNamingConvention: environment variable names
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assertIsolated } from "./isolation.mjs";

const packageRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);
const executable = path.join(
	packageRoot,
	".vscode-test/vscode-darwin-arm64-1.0.0/Visual Studio Code.app/Contents/MacOS/Code",
);
const root = path.join(os.tmpdir(), "tzvt-default-abc");
const home = path.join(root, "home");
const env = {
	PATH: "/usr/bin",
	HOME: home,
	USERPROFILE: home,
	APPDATA: path.join(home, "AppData", "Roaming"),
	XDG_CONFIG_HOME: path.join(home, ".config"),
};
const args = [
	path.join(root, "workspace"),
	`--user-data-dir=${path.join(root, "user-data")}`,
	`--extensions-dir=${path.join(root, "extensions")}`,
	"--extensionTestsPath=/x",
];
const cacheRoot = path.join(packageRoot, ".vscode-test");
const launch = { executable, cacheRoot, args, env, roots: [root] };

const refused = (change, reason) =>
	assert.throws(() => assertIsolated({ ...launch, ...change }), reason);

test("accepts a launch kept inside the run's root", () => {
	assert.doesNotThrow(() => assertIsolated(launch));
});

test("refuses an executable other than the downloaded test copy", () => {
	refused(
		{ executable: "/Applications/Visual Studio Code.app/Contents/MacOS/Code" },
		/executable outside/,
	);
});

test("refuses a missing, repeated or outside profile or extensions folder", () => {
	for (const name of ["user-data-dir", "extensions-dir"]) {
		const without = args.filter((arg) => !arg.startsWith(`--${name}`));
		refused({ args: without }, new RegExp(`--${name} given 0 times`));
		refused(
			{ args: [...args, `--${name}=${path.join(root, "again")}`] },
			new RegExp(`--${name} given 2 times`),
		);
		const own = path.join(os.homedir(), "Library/Application Support/Code");
		refused(
			{ args: [...without, `--${name}`, own] },
			new RegExp(`--${name} outside the run's root`),
		);
	}
});

test("refuses a home or config folder outside the root", () => {
	for (const name of ["HOME", "USERPROFILE", "APPDATA", "XDG_CONFIG_HOME"]) {
		refused({ env: { ...env, [name]: os.homedir() } }, new RegExp(name));
		refused({ env: { ...env, [name]: undefined } }, new RegExp(name));
	}
});

test("refuses VS Code's own variables inherited from a parent VS Code", () => {
	refused(
		{ env: { ...env, VSCODE_IPC_HOOK_CLI: "/x.sock" } },
		/inherited VSCODE_IPC_HOOK_CLI/,
	);
	refused(
		{ env: { ...env, ELECTRON_RUN_AS_NODE: "1" } },
		/inherited ELECTRON_RUN_AS_NODE/,
	);
});

test("refuses opening a folder in the user's own VS Code locations", () => {
	refused(
		{ args: [path.join(os.homedir(), ".vscode"), ...args.slice(1)] },
		/user's own/,
	);
});

test("refuses a root that is the user's home or VS Code folder", () => {
	refused({ roots: [os.homedir()] }, /is the user's own/);
	refused(
		{ roots: [root, path.join(os.homedir(), ".vscode", "x")] },
		/is the user's own/,
	);
});
