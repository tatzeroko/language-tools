// biome-ignore-all lint/style/useNamingConvention: environment variable names
// The only way the extension's tests start VS Code.
//
//   node scripts/vscode-test.mjs <default|native|coexistence>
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
};

class IsolationError extends Error {}

const isInside = (child, parent) => {
	const relative = path.relative(parent, child);
	return (
		relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
	);
};

/** Where VS Code keeps a user's own profile and extensions, on every platform. */
function userLocations() {
	const home = os.homedir();
	const appData = process.env.APPDATA ?? path.join(home, "AppData", "Roaming");
	return [
		home,
		path.join(home, ".vscode"),
		path.join(home, ".vscode-shared"),
		path.join(home, "Library", "Application Support", "Code"),
		path.join(home, ".config", "Code"),
		path.join(appData, "Code"),
	];
}

/** Values of `--name=value` or `--name value` arguments. */
function argumentValues(args, name) {
	const out = [];
	for (const [i, arg] of args.entries()) {
		if (arg === `--${name}`) {
			out.push(args[i + 1]);
		} else if (arg.startsWith(`--${name}=`)) {
			out.push(arg.slice(name.length + 3));
		}
	}
	return out;
}

/**
 * Throws unless the launch is isolated: the downloaded executable, exactly
 * one profile and one extensions folder, both in the run's root, a home
 * folder in the root, and nothing pointing at the user's own locations.
 */
export function assertIsolated({ executable, args, env, root }) {
	const problems = [];
	if (!isInside(executable, cacheRoot)) {
		problems.push(`executable outside ${cacheRoot}: ${executable}`);
	}
	for (const name of ["user-data-dir", "extensions-dir"]) {
		const values = argumentValues(args, name);
		if (values.length !== 1) {
			problems.push(`--${name} given ${values.length} times`);
		}
		for (const value of values) {
			if (!value || !isInside(path.resolve(value), root)) {
				problems.push(`--${name} outside the run's root: ${value}`);
			}
		}
	}
	for (const name of ["HOME", "USERPROFILE", "APPDATA", "XDG_CONFIG_HOME"]) {
		if (!env[name] || !isInside(path.resolve(env[name]), root)) {
			problems.push(`${name} outside the run's root: ${env[name]}`);
		}
	}
	for (const [name, value] of Object.entries(env)) {
		if (value !== undefined && /^(VSCODE_|ELECTRON_)/.test(name)) {
			problems.push(`inherited ${name}`);
		}
	}
	const paths = [
		...argumentValues(args, "user-data-dir"),
		...argumentValues(args, "extensions-dir"),
		...args.filter((arg) => !arg.startsWith("-") && path.isAbsolute(arg)),
	];
	for (const value of paths) {
		const resolved = path.resolve(value);
		if (isInside(resolved, root)) {
			continue;
		}
		for (const location of userLocations()) {
			if (resolved === location || isInside(resolved, location)) {
				problems.push(`${value} is in the user's own ${location}`);
			}
		}
	}
	if (problems.length > 0) {
		throw new IsolationError(
			`Refusing to start VS Code without isolation:\n  ${problems.join("\n  ")}`,
		);
	}
}

/** The run's environment: the parent's, minus VS Code's own, homed in the root. */
function isolatedEnv(home) {
	const env = {};
	for (const [name, value] of Object.entries(process.env)) {
		if (!/^(VSCODE_|ELECTRON_)/.test(name)) {
			env[name] = value;
		}
	}
	return {
		...env,
		HOME: home,
		USERPROFILE: home,
		APPDATA: path.join(home, "AppData", "Roaming"),
		LOCALAPPDATA: path.join(home, "AppData", "Local"),
		XDG_CONFIG_HOME: path.join(home, ".config"),
		XDG_DATA_HOME: path.join(home, ".local", "share"),
	};
}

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
		path.join(packageRoot, "test-fixtures/apex-workspace"),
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
	assertIsolated({ executable, args, env, root });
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

async function main() {
	const label = process.argv[2];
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
	};
	const isolation = [
		`--user-data-dir=${dirs.userData}`,
		`--extensions-dir=${dirs.extensions}`,
	];
	installExtensions(executable, isolation, env, SUITES[label], dirs.root);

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
		`--extensionDevelopmentPath=${packageRoot}`,
		`--extensionTestsPath=${path.join(packageRoot, "out/test/test/runner.js")}`,
	];
	assertIsolated({ executable, args, env, root: dirs.root });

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

// Imported by its test for assertIsolated only.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.error(`[vscode-test] ${error.message}`);
		process.exitCode = 1;
	});
}
