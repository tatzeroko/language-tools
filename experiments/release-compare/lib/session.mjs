// One VS Code session: throwaway --user-data-dir, a prepared --extensions-dir,
// an isolated HOME (so no Salesforce CLI auth, global config or typings cache
// of the machine's user is visible), and the probe as test runner.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import {
	assertIsolated,
	isolatedEnv,
} from "../../../packages/tatzeroko-vscode/scripts/isolation.mjs";

const here = import.meta.dirname;
const repo = path.resolve(here, "../../..");
// Reuse the extension package's devDependency; nothing is added anywhere.
const requireFromExtension = createRequire(
	path.join(repo, "packages/tatzeroko-vscode/package.json"),
);
const testElectron = requireFromExtension("@vscode/test-electron");

// VS Code runs in its own process group; take it down if the harness stops.
const live = new Set();
process.on("exit", () => {
	for (const pid of live) killTree(pid);
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
	process.on(signal, () => process.exit(130));

export const PROBE_DIR = path.join(here, "../probe");

export async function getVSCode(version, cache) {
	const cacheRoot = path.join(cache, "vscode");
	const exe = await testElectron.downloadAndUnzipVSCode({
		version,
		cachePath: cacheRoot,
	});
	const [cli] = testElectron.resolveCliArgsFromVSCodeExecutablePath(exe, {
		reuseMachineInstall: true,
	});
	const product = findProduct(exe) ?? findUp(path.dirname(exe), "product.json");
	const pkg =
		product &&
		JSON.parse(
			readFileSync(path.join(path.dirname(product), "package.json"), "utf8"),
		);
	return { exe, cli, cacheRoot, version: pkg?.version ?? version };
}

function findUp(dir, name) {
	for (let d = dir; d !== path.dirname(d); d = path.dirname(d)) {
		const p = path.join(d, name);
		if (existsSync(p)) return p;
	}
	return null;
}
function findProduct(exe) {
	const candidates = [
		path.join(path.dirname(exe), "../Resources/app/product.json"),
		path.join(path.dirname(exe), "resources/app/product.json"),
	];
	return candidates.find(existsSync) ?? null;
}

// The CLI script sets ELECTRON_RUN_AS_NODE itself.
const cliRun = (vscode, args, env) =>
	execFileSync(vscode.cli, args, {
		encoding: "utf8",
		env,
		shell: process.platform === "win32",
		stdio: ["ignore", "pipe", "pipe"],
		maxBuffer: 64 << 20,
	});

/**
 * An extensions folder holding exactly `vsix` files and Marketplace ids.
 * Built once per spec under work/extensions and reused across rounds.
 */
export function prepareExtensions(
	vscode,
	work,
	name,
	{ vsix = [], marketplace = [] },
) {
	const dir = path.join(work, "extensions", name);
	const spec = JSON.stringify({
		vsix: vsix.map((f) => sha(readFileSync(f))),
		marketplace,
		vscode: vscode.version,
	});
	const marker = path.join(dir, ".tz-spec.json");
	if (existsSync(marker) && readFileSync(marker, "utf8") === spec)
		return JSON.parse(readFileSync(path.join(dir, ".tz-list.json"), "utf8"));
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	const profile = mkdtempSync(path.join(os.tmpdir(), "tz-install-"));
	const home = path.join(profile, "home");
	mkdirSync(home, { recursive: true });
	const userData = path.join(profile, "user-data");
	const base = [`--extensions-dir=${dir}`, `--user-data-dir=${userData}`];
	const env = isolatedEnv(home);
	const roots = [profile, path.join(work, "extensions")];
	const run = (args) => {
		assertIsolated({
			executable: vscode.exe,
			cacheRoot: vscode.cacheRoot,
			args,
			env,
			roots,
		});
		return cliRun(vscode, args, env);
	};
	for (const id of [...vsix, ...marketplace])
		run([...base, "--install-extension", id, "--force"]);
	const list = run([...base, "--list-extensions", "--show-versions"])
		.split(/\r?\n/)
		.filter(Boolean);
	rmSync(profile, { recursive: true, force: true });
	const info = { name, dir, installed: list };
	writeFileSync(path.join(dir, ".tz-list.json"), JSON.stringify(info));
	writeFileSync(marker, spec);
	return info;
}

const sha = (b) => createHash("sha1").update(b).digest("hex");

/** Copies a corpus; `.git` only when asked (scenario 4 needs it). */
export function copyTree(from, to, { withGit = false } = {}) {
	cpSync(from, to, {
		recursive: true,
		filter: (src) => withGit || path.basename(src) !== ".git",
	});
	return to;
}

/** Every file (dotfiles included) with size and SHA-1. */
export function snapshot(root) {
	const files = {};
	const walk = (dir) => {
		for (const e of readdirSync(dir, { withFileTypes: true })) {
			const p = path.join(dir, e.name);
			if (e.isDirectory()) walk(p);
			else if (e.isFile() || e.isSymbolicLink()) {
				const rel = path.relative(root, p).split(path.sep).join("/");
				try {
					const buf = readFileSync(p);
					files[rel] = `${buf.length}:${sha(buf)}`;
				} catch {
					files[rel] = "unreadable";
				}
			}
		}
	};
	walk(root);
	return files;
}

export function diffSnapshots(before, after) {
	const created = Object.keys(after).filter((f) => !(f in before));
	const deleted = Object.keys(before).filter((f) => !(f in after));
	const modified = Object.keys(after).filter(
		(f) => f in before && before[f] !== after[f],
	);
	return { created, modified, deleted };
}

export const BASE_SETTINGS = {
	"telemetry.telemetryLevel": "off",
	"update.mode": "none",
	"extensions.autoUpdate": false,
	"extensions.autoCheckUpdates": false,
	"extensions.ignoreRecommendations": true,
	"workbench.enableExperiments": false,
	"workbench.startupEditor": "none",
	"workbench.tips.enabled": false,
	"security.workspace.trust.enabled": false,
	"git.enabled": false,
	"git.autoRepositoryDetection": false,
	"files.hotExit": "off",
	// No network typings, and only language-service completions are judged.
	"typescript.disableAutomaticTypeAcquisition": true,
	"editor.wordBasedSuggestions": "off",
	"salesforcedx-vscode-core.telemetry.enabled": false,
	"redhat.telemetry.enabled": false,
};

function javaHome() {
	if (process.env.JAVA_HOME) return process.env.JAVA_HOME;
	if (process.platform === "darwin") {
		try {
			return execFileSync("/usr/libexec/java_home", {
				encoding: "utf8",
			}).trim();
		} catch {}
	}
	return undefined;
}

/**
 * Launches VS Code on `target` (folder or .code-workspace) and returns the
 * probe's result plus log findings. Kills the process tree on timeout.
 */
export async function runSession({
	vscode,
	extensions,
	target,
	task,
	settings = {},
	sessionDir,
	roots,
	timeoutMs,
	sanitize = (s) => s,
}) {
	mkdirSync(sessionDir, { recursive: true });
	const userData = path.join(sessionDir, "user-data");
	const home = path.join(sessionDir, "home");
	mkdirSync(path.join(userData, "User"), { recursive: true });
	mkdirSync(home, { recursive: true });
	const java = javaHome();
	writeFileSync(
		path.join(userData, "User", "settings.json"),
		JSON.stringify(
			{
				...BASE_SETTINGS,
				...(java ? { "salesforcedx-vscode-apex.java.home": java } : {}),
				...settings,
			},
			null,
			"\t",
		),
	);
	const output = path.join(sessionDir, "probe-result.json");
	const taskFile = path.join(sessionDir, "task.json");
	writeFileSync(taskFile, JSON.stringify({ ...task, output }));
	const args = [
		target,
		`--user-data-dir=${userData}`,
		`--extensions-dir=${extensions.dir}`,
		"--no-sandbox",
		"--disable-gpu-sandbox",
		"--disable-updates",
		"--skip-welcome",
		"--skip-release-notes",
		"--disable-workspace-trust",
		"--new-window",
		// With an isolated HOME, macOS has no login keychain to offer Electron's
		// safe storage and shows a blocking system prompt; Chromium's mock
		// keychain avoids it. (The guard below stops a session if one appears.)
		...(process.platform === "darwin" ? ["--use-mock-keychain"] : []),
		`--extensionDevelopmentPath=${PROBE_DIR}`,
		`--extensionTestsPath=${path.join(PROBE_DIR, "runner.cjs")}`,
	];
	const env = isolatedEnv(home, {
		TZ_PROBE_TASK: taskFile,
		SF_DISABLE_TELEMETRY: "true",
		SFDX_DISABLE_TELEMETRY: "true",
		...(java ? { JAVA_HOME: java } : {}),
	});
	assertIsolated({
		executable: vscode.exe,
		cacheRoot: vscode.cacheRoot,
		args,
		env,
		roots: [sessionDir, ...roots],
	});
	const started = Date.now();
	const child = spawn(vscode.exe, args, {
		env,
		detached: process.platform !== "win32",
		stdio: ["ignore", "pipe", "pipe"],
	});
	live.add(child.pid);
	let stderr = "";
	child.stdout.on("data", () => {});
	child.stderr.on("data", (d) => {
		stderr = (stderr + d).slice(-20000);
	});
	let timedOut = false;
	let keychainPrompt = false;
	// Someone unlocking the screen also brings up SecurityAgent: that marks the
	// session as disturbed, but is no reason to stop.
	let userActivity = false;
	let agentSince = 0;
	const promptBefore = keychainPromptShown();
	const exit = await new Promise((resolve) => {
		const timer = setTimeout(() => {
			timedOut = true;
			killTree(child.pid);
		}, timeoutMs);
		const guard = setInterval(() => {
			if (promptBefore || !keychainPromptShown()) {
				agentSince = 0;
				return;
			}
			if (screenUnlocking()) {
				userActivity = true;
				return;
			}
			agentSince ||= Date.now();
			// A Keychain prompt waits for an answer; an unlock is logged within seconds.
			if (Date.now() - agentSince >= 10000) {
				keychainPrompt = true;
				killTree(child.pid);
			}
		}, 1000);
		child.on("exit", (code, signal) => {
			clearTimeout(timer);
			clearInterval(guard);
			resolve(code ?? signal);
		});
	});
	// Helpers (tsserver, language servers) may outlive the main process briefly.
	killTree(child.pid);
	live.delete(child.pid);
	await new Promise((r) => setTimeout(r, 2000));
	const result = existsSync(output)
		? JSON.parse(readFileSync(output, "utf8"))
		: null;
	return {
		exit,
		timedOut,
		keychainPrompt,
		userActivity,
		wallMs: Date.now() - started,
		result,
		logs: scanLogs(path.join(userData, "logs"), sanitize),
		stderrTail: sanitize(stderr.split("\n").slice(-30).join("\n")),
	};
}

/** A macOS Keychain dialog (SecurityAgent) is on screen. */
function keychainPromptShown() {
	if (process.platform !== "darwin") return false;
	try {
		execFileSync("pgrep", ["-x", "SecurityAgent"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

/**
 * The screen is locked, or authd let loginwindow unlock it in the last two
 * minutes: SecurityAgent is then the login dialog, not a Keychain prompt.
 */
function screenUnlocking() {
	try {
		const users = execFileSync("ioreg", ["-n", "Root", "-d1", "-a"], {
			encoding: "utf8",
		});
		if (/<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(users))
			return true;
		const log = execFileSync(
			"/usr/bin/log",
			[
				"show",
				"--last",
				"2m",
				"--style",
				"compact",
				"--predicate",
				'process == "authd" AND eventMessage CONTAINS "authorizing right \'system.login."',
			],
			{ encoding: "utf8", timeout: 30000 },
		);
		return /loginwindow/.test(log);
	} catch {
		return false;
	}
}

function killTree(pid) {
	try {
		if (process.platform === "win32")
			execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
				stdio: "ignore",
			});
		else process.kill(-pid, "SIGKILL");
	} catch {}
}

/** Error lines per log file, and those that mention Tatzeroko (sanitized). */
export function scanLogs(dir, sanitize) {
	const out = { errorLines: {}, tatzeroko: [], salesforceErrors: 0 };
	if (!existsSync(dir)) return out;
	const walk = (d) => {
		for (const e of readdirSync(d, { withFileTypes: true })) {
			const p = path.join(d, e.name);
			if (e.isDirectory()) walk(p);
			else if (e.name.endsWith(".log")) {
				const text = readFileSync(p, "utf8");
				const name = path.relative(dir, p).split(path.sep).slice(1).join("/");
				const errors = text
					.split("\n")
					.filter((l) => /\[error\]|\bError:|\bERROR\b|\bException\b/.test(l));
				if (errors.length) out.errorLines[name] = errors.length;
				for (const l of text.split("\n")) {
					if (
						/tatzeroko/i.test(l) &&
						/error|fail|exception|unhandled/i.test(l) &&
						out.tatzeroko.length < 30
					)
						out.tatzeroko.push(
							sanitize(`${path.basename(p)}: ${l}`).slice(0, 400),
						);
				}
				if (/salesforce/i.test(name)) out.salesforceErrors += errors.length;
			}
		}
	};
	try {
		walk(dir);
	} catch {}
	return out;
}

export const fileSize = (p) => (existsSync(p) ? statSync(p).size : 0);
