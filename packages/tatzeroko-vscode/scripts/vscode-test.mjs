// biome-ignore-all lint/style/useNamingConvention: environment variable names
// The only way the extension's tests start VS Code.
//
//   node scripts/vscode-test.mjs <default|native|coexistence> [--vsix <file>]
//
// With --vsix, the tests run against that packaged extension instead of this
// folder: it is installed into the run's own extensions folder, as a user
// installs it, and the tests are hosted by an empty extension, so nothing of
// the source tree is loaded.
//
// Every run gets a fresh root folder holding its own profile (user data),
// extensions, home folder and copy of the test workspace, and VS Code sees an
// environment pointing there. The launch is refused unless every one of those
// is inside the root and the executable is the downloaded test copy: the
// user's own VS Code, profile and extensions are never used, not even to ask
// for a version.
//
// Environment: TZ_VSCODE_VERSION (default "stable"), TZ_TEST_TIMEOUT_MINUTES
// (default 15), TZ_KEEP_TEST_ROOT=1 to keep the root after a passing run.
import { spawn, spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	globSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	downloadAndUnzipVSCode,
	resolveCliArgsFromVSCodeExecutablePath,
} from "@vscode/test-electron";
import { assertIsolated, IsolationError, isolatedEnv } from "./isolation.mjs";

const packageRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);
const cacheRoot = path.join(packageRoot, ".vscode-test");

const SUITES = {
	default: [],
	native: ["TypeScriptTeam.native-preview"],
	coexistence: [
		"salesforce.salesforcedx-vscode-core",
		"salesforce.salesforcedx-vscode-apex",
		"salesforce.salesforcedx-vscode-lwc",
	],
	// Investigation, not in CI: what Salesforce's LWC extension completes.
	"lwc-completion": [
		"salesforce.salesforcedx-vscode-core",
		"salesforce.salesforcedx-vscode-lwc",
	],
	// Investigation, not in CI: which Apex definitions cross projects.
	"apex-cross": [
		"salesforce.salesforcedx-vscode-core",
		"salesforce.salesforcedx-vscode-apex",
	],
};

/** Suites with a workspace of their own; the rest use apex-workspace. */
const FIXTURES = {
	"lwc-completion": "lwc-completion-workspace",
	"apex-cross": "apex-cross-workspace",
};

function createRoot(label) {
	// Short: macOS caps the IPC socket path in the profile at 104 bytes.
	const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "tzvt-")));
	const dirs = {
		root,
		userData: path.join(root, "ud"),
		extensions: path.join(root, "ext"),
		home: path.join(root, "home"),
		workspace: path.join(root, "workspace"),
	};
	for (const dir of Object.values(dirs)) {
		mkdirSync(dir, { recursive: true });
	}
	for (const sub of [
		"AppData/Roaming",
		"AppData/Local",
		".config",
		".local/share",
	]) {
		mkdirSync(path.join(dirs.home, sub), { recursive: true });
	}
	cpSync(
		path.join(
			packageRoot,
			"test-fixtures",
			FIXTURES[label] ?? "apex-workspace",
		),
		dirs.workspace,
		{
			recursive: true,
		},
	);
	const settings = path.join(packageRoot, "test-fixtures/user", label);
	if (existsSync(settings)) {
		cpSync(settings, dirs.userData, { recursive: true });
	}
	// Every profile: no telemetry, and no npm downloads for type acquisition.
	const settingsFile = path.join(dirs.userData, "User", "settings.json");
	const userSettings = existsSync(settingsFile)
		? JSON.parse(readFileSync(settingsFile, "utf8"))
		: {};
	mkdirSync(path.dirname(settingsFile), { recursive: true });
	writeFileSync(
		settingsFile,
		JSON.stringify(
			{
				"telemetry.telemetryLevel": "off",
				"typescript.disableAutomaticTypeAcquisition": true,
				...userSettings,
			},
			null,
			"\t",
		),
	);
	if (Buffer.byteLength(path.join(dirs.userData, "1.999-main.sock")) > 100) {
		rmSync(root, { recursive: true, force: true });
		throw new IsolationError(
			`profile path too long for macOS: ${dirs.userData}`,
		);
	}
	return dirs;
}

function installExtensions(executable, isolation, env, extensions, root) {
	if (extensions.length === 0) {
		return;
	}
	// With reuseMachineInstall the helper adds no profile arguments of its own.
	const [cli] = resolveCliArgsFromVSCodeExecutablePath(executable, {
		reuseMachineInstall: true,
	});
	const args = [
		...isolation,
		...extensions.flatMap((id) => ["--install-extension", id]),
	];
	assertIsolated({ executable, cacheRoot, args, env, roots: [root] });
	const result = spawnSync(cli, args, {
		env,
		encoding: "utf8",
		shell: process.platform === "win32",
		timeout: 10 * 60_000,
	});
	if (result.status !== 0) {
		throw new Error(
			`installing ${extensions.join(", ")} failed (status ${result.status}, signal ${result.signal}):\n${result.stdout}\n${result.stderr}`,
		);
	}
}

/** Runs VS Code to completion or the deadline, and reports how it ended. */
function launch(executable, args, env, minutes) {
	return new Promise((resolve) => {
		const started = Date.now();
		const child = spawn(executable, args, {
			env,
			stdio: ["ignore", "inherit", "inherit"],
			// Its own process group, so the deadline ends helpers too.
			detached: process.platform !== "win32",
		});
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			try {
				if (process.platform === "win32") {
					child.kill("SIGKILL");
				} else {
					process.kill(-child.pid, "SIGKILL");
				}
			} catch {}
		}, minutes * 60_000);
		child.on("error", (error) => {
			clearTimeout(timer);
			resolve({ code: null, signal: null, error: String(error), seconds: 0 });
		});
		child.on("exit", (code, signal) => {
			clearTimeout(timer);
			// Helpers left behind (TypeScript's type installer, servers) go too.
			if (process.platform !== "win32") {
				try {
					process.kill(-child.pid, "SIGTERM");
				} catch {}
			}
			resolve({
				code,
				signal,
				timedOut,
				seconds: Math.round((Date.now() - started) / 1000),
			});
		});
	});
}

/**
 * A test copy killed on macOS has so far always been Gatekeeper refusing it:
 * a modified bundle ("damaged" dialog), or a failed first-launch check of a
 * freshly extracted one. Its verdict is in syspolicyd's log; show it.
 */
function explainKill() {
	const log = spawnSync(
		"/usr/bin/log",
		[
			"show",
			"--last",
			"5m",
			"--style",
			"compact",
			"--predicate",
			'process == "syspolicyd" AND eventMessage CONTAINS "com.microsoft.VSCode"',
		],
		{ encoding: "utf8", timeout: 120_000 },
	);
	const lines = (log.stdout ?? "")
		.split("\n")
		.filter((line) =>
			/denial|mismatch|Unable|Prompt shown|evaluateScanResult/.test(line),
		);
	console.log(
		lines.length > 0
			? `[vscode-test] Gatekeeper on the test copy:\n${lines.join("\n")}`
			: "[vscode-test] killed, and Gatekeeper logged nothing about the test copy",
	);
}

/** An extension with no code, to host the tests when the VSIX is tested. */
function createTestHost(root) {
	const host = path.join(root, "host");
	mkdirSync(host, { recursive: true });
	writeFileSync(
		path.join(host, "package.json"),
		JSON.stringify({
			name: "test-host",
			publisher: "tatzeroko-test",
			version: "0.0.0",
			engines: { vscode: "*" },
		}),
	);
	return host;
}

async function main() {
	const label = process.argv[2];
	const vsixAt = process.argv.indexOf("--vsix");
	const vsix =
		vsixAt > 0 ? path.resolve(process.argv[vsixAt + 1] ?? "") : undefined;
	if (vsix !== undefined && !existsSync(vsix)) {
		throw new Error(`no VSIX at ${vsix}`);
	}
	if (!(label in SUITES)) {
		throw new Error(`suite must be one of ${Object.keys(SUITES).join(", ")}`);
	}
	const files = globSync(`out/test/test/${label}/**/*.test.js`, {
		cwd: packageRoot,
	}).map((file) => path.join(packageRoot, file));
	if (files.length === 0) {
		throw new Error(`no compiled tests for ${label}; run test:compile first`);
	}

	const version = process.env.TZ_VSCODE_VERSION ?? "stable";
	const executable = await downloadAndUnzipVSCode({
		version,
		cachePath: cacheRoot,
	});
	const dirs = createRoot(label);
	const env = {
		...isolatedEnv(dirs.home),
		TZ_TEST_FILES: JSON.stringify(files),
		TZ_TEST_WORKSPACE: dirs.workspace,
		// The runner refuses to start unless the extension comes from there.
		...(vsix !== undefined ? { TZ_PACKAGED_IN: dirs.extensions } : {}),
	};
	const isolation = [
		`--user-data-dir=${dirs.userData}`,
		`--extensions-dir=${dirs.extensions}`,
	];
	let developmentPath = packageRoot;
	const extensions = [...SUITES[label]];
	if (vsix !== undefined) {
		// Copied into the run's root, so every path VS Code is given is the run's.
		const copy = path.join(dirs.root, path.basename(vsix));
		cpSync(vsix, copy);
		extensions.push(copy);
		developmentPath = createTestHost(dirs.root);
		console.log(`[vscode-test] testing the packaged extension ${vsix}`);
	}
	installExtensions(executable, isolation, env, extensions, dirs.root);

	// As @vscode/test-electron launches tests, plus the isolation.
	const args = [
		dirs.workspace,
		...isolation,
		"--no-sandbox",
		"--disable-gpu-sandbox",
		"--disable-updates",
		"--skip-welcome",
		"--skip-release-notes",
		"--no-cached-data",
		"--disable-workspace-trust",
		// No keychain in the isolated home: without this macOS shows a blocking dialog.
		...(process.platform === "darwin" ? ["--use-mock-keychain"] : []),
		`--extensionDevelopmentPath=${developmentPath}`,
		`--extensionTestsPath=${path.join(packageRoot, "out/test/test/runner.js")}`,
	];
	assertIsolated({
		executable,
		cacheRoot,
		args,
		env,
		roots: [dirs.root],
	});

	console.log(
		`[vscode-test] ${label}: ${executable}\n[vscode-test] root ${dirs.root}`,
	);
	const minutes = Number(process.env.TZ_TEST_TIMEOUT_MINUTES ?? 15);
	const result = await launch(executable, args, env, minutes);
	console.log(`[vscode-test] ${label} ended: ${JSON.stringify(result)}`);
	if (result.signal && !result.timedOut && process.platform === "darwin") {
		explainKill();
	}
	const passed = result.code === 0 && !result.timedOut;
	if (passed && process.env.TZ_KEEP_TEST_ROOT !== "1") {
		rmSync(dirs.root, { recursive: true, force: true });
	} else if (!passed) {
		console.log(
			`[vscode-test] logs kept in ${path.join(dirs.userData, "logs")}`,
		);
	}
	process.exitCode = passed ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.error(`[vscode-test] ${error.message}`);
		process.exitCode = 1;
	});
}
