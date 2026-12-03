// Builds the VS Code extension's VSIX from this checkout: the workspace's own
// packages and the versions pinned in pnpm-lock.yaml, nothing fetched by
// range. CI, the release workflow and release candidates all use this script,
// so the VSIX that is tested is the VSIX that is published.
//
//   node scripts/package-vsix.mjs --version 0.3.0 [--out file.vsix] [--skip-build]
//
// Steps:
//  1. pnpm build, then the extension's production bundle (unless --skip-build;
//     run `pnpm install --frozen-lockfile` first).
//  2. pnpm deploy --prod of the extension into a temporary folder, with a flat
//     node_modules (as npm lays it out, which vsce reads): the language server
//     and TypeScript plugin are copied from the workspace, everything else is
//     taken from the lockfile.
//  3. In that copy only: the bundle, the version, exact dependency versions,
//     no prepublish step.
//  4. vsce package, then checks that every file the extension loads at run
//     time is inside, and writes <vsix>.sha256 and <vsix>.json.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
	options: {
		version: { type: "string" },
		out: { type: "string" },
		"skip-build": { type: "boolean", default: false },
		"keep-folder": { type: "boolean", default: false },
	},
});
const version = values.version;
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
	throw new Error(
		"--version must be MAJOR.MINOR.PATCH (VS Code has no prerelease versions)",
	);
}
const repo = path.resolve(import.meta.dirname, "..");
const extension = path.join(repo, "packages", "tatzeroko-vscode");
const out = path.resolve(
	values.out ?? path.join(repo, "vsix", `tatzeroko-vscode-${version}.vsix`),
);
const windows = process.platform === "win32";

const run = (cmd, args, cwd) => {
	console.log(
		`$ (${path.relative(repo, cwd) || "."}) ${cmd} ${args.join(" ")}`,
	);
	return execFileSync(cmd, args, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "inherit"],
		shell: windows,
		env: { ...process.env, HUSKY: "0" },
		maxBuffer: 256 << 20,
	});
};
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file, value) =>
	writeFileSync(file, `${JSON.stringify(value, null, "\t")}\n`);

// A copy without git (experiments/release-compare) names its source itself.
const inGit = existsSync(path.join(repo, ".git"));
const revision = inGit
	? run("git", ["rev-parse", "HEAD"], repo).trim()
	: (process.env.TZ_REVISION ?? "unknown");
const dirty = inGit
	? run("git", ["status", "--porcelain"], repo).trim() !== ""
	: undefined;
if (dirty) console.warn("warning: the working tree has uncommitted changes");

// 1. Build.
if (!values["skip-build"]) {
	run("pnpm", ["build"], repo);
	run("pnpm", ["--filter", "tatzeroko-vscode", "run", "package"], repo);
}
const bundle = path.join(extension, "dist", "extension.js");
if (!existsSync(bundle)) throw new Error(`missing ${bundle}: build first`);

// 2. Deploy. A folder without UUID-like names: npm masks those in
// `npm list --parseable`, which vsce reads, and then packages nothing.
const folder = mkdtempSync(path.join(os.tmpdir(), "tz-vsix-"));
const copy = path.join(folder, "extension");
try {
	run(
		"pnpm",
		[
			"--filter",
			"tatzeroko-vscode",
			"deploy",
			"--prod",
			"--config.node-linker=hoisted",
			"--config.inject-workspace-packages=true",
			copy,
		],
		repo,
	);

	// 3. The copy's manifest: version, exact versions of what was installed.
	cpSync(path.join(extension, "dist"), path.join(copy, "dist"), {
		recursive: true,
		filter: (file) => !file.endsWith(".map"),
	});
	rmSync(path.join(copy, "pnpm-lock.yaml"), { force: true });
	const manifest = readJson(path.join(copy, "package.json"));
	manifest.version = version;
	manifest.private = undefined;
	// Built already; and development tools are not part of the extension.
	manifest.scripts = undefined;
	manifest.devDependencies = undefined;
	const installed = {};
	for (const name of Object.keys(manifest.dependencies ?? {})) {
		installed[name] = readJson(
			path.join(copy, "node_modules", name, "package.json"),
		).version;
		manifest.dependencies[name] = installed[name];
	}
	writeJson(path.join(copy, "package.json"), manifest);

	// 4. Package with the workspace's pinned vsce.
	const vsce = path.join(
		extension,
		"node_modules",
		".bin",
		windows ? "vsce.cmd" : "vsce",
	);
	mkdirSync(path.dirname(out), { recursive: true });
	run(vsce, ["package", "--out", out], copy);
	const listing = run(vsce, ["ls"], copy)
		.split(/\r?\n/)
		.map((line) => line.trim().replace(/\\/g, "/"))
		.filter(Boolean);
	const required = [
		"package.json",
		"dist/extension.js",
		"node_modules/vscode-languageclient/package.json",
		"node_modules/@tatzeroko/language-server/package.json",
		"node_modules/@tatzeroko/language-server/bin/server.js",
		"node_modules/@tatzeroko/language-server/dist/index.js",
		"node_modules/vscode-languageserver/package.json",
		"node_modules/vscode-languageserver-textdocument/package.json",
		"node_modules/@tatzeroko/typescript-plugin/package.json",
		"node_modules/@tatzeroko/typescript-plugin/dist/index.js",
	];
	const missing = required.filter((file) => !listing.includes(file));
	if (missing.length > 0)
		throw new Error(`the VSIX lacks runtime files: ${missing.join(", ")}`);
	const forbidden = listing.filter((file) =>
		/^(src|test-fixtures|scripts|out)\/|\.map$|\.ts$/.test(file),
	);
	if (forbidden.length > 0)
		throw new Error(
			`the VSIX contains files it should not: ${forbidden.join(", ")}`,
		);

	const sha256 = createHash("sha256").update(readFileSync(out)).digest("hex");
	writeFileSync(`${out}.sha256`, `${sha256}  ${path.basename(out)}\n`);
	const info = {
		vsix: path.basename(out),
		sha256,
		version,
		revision,
		dirty,
		dependencies: installed,
		files: listing.length,
		node: process.version,
		builtAt: new Date().toISOString(),
	};
	writeJson(`${out}.json`, info);
	console.log(JSON.stringify(info, null, 2));
} finally {
	if (values["keep-folder"]) console.log(`kept ${copy}`);
	else rmSync(folder, { recursive: true, force: true });
}
