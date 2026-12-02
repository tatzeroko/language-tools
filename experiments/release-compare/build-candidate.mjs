// Builds a candidate VSIX the way .github/workflows/release.yml and
// release.extensions.yml would, without publishing anything and without
// touching the repository: everything happens in a copy under --work.
//
//   node build-candidate.mjs [--ref <commit>] [--work <folder>] [--extension-version 0.3.0] [--out <file.vsix>]
//
// Steps (workflow step in brackets):
//  1. copy the working tree (tracked + untracked, not ignored files)
//  2. pnpm install --frozen-lockfile (offline first)         [Install dependencies]
//  3. changeset version: bumps the npm packages as the       [changesets/action, version]
//     release PR would (the extension is ignored by changesets)
//  4. pnpm build                                             [Build all packages]
//  5. pnpm pack language-server and typescript-plugin        [changeset publish]  (*)
//  6. set the extension version                              [Prepare VS Code extension version]
//  7. remove workspace files, point the two dependencies     [Prepare isolated install]   (*)
//     at the packed tarballs, npm install
//  8. vsce package (runs vscode:prepublish)                  [Publish to Marketplace]     (*)
// (*) Deviations, all forced by "do not publish": the workflow installs
// @tatzeroko/* "*" from the npm registry after publishing them; here npm
// installs the same packed tarballs from disk (what a local registry such as
// .verdaccio/ would serve). `vsce package` instead of `vsce publish`.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "./lib/args.mjs";

const args = parseArgs();
const repo = path.resolve(import.meta.dirname, "../..");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
// npm masks path segments that look like tokens (UUIDs) as *** in
// `npm list --parseable`, which vsce reads; such a build folder packages
// nothing. Hence a separate --build-dir, plain by default.
const buildDir = path.resolve(
	args.buildDir ?? path.join(tmpdir(), "tz-release-compare-build"),
);
if (
	/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(buildDir)
)
	throw new Error(
		`--build-dir must not contain a UUID-like segment: ${buildDir}`,
	);
const root = path.join(buildDir, `candidate-${stamp}`);
const copy = path.join(root, "repo");
const packs = path.join(root, "packs");
const version = String(args.extensionVersion);
const out = path.resolve(
	args.out ??
		path.join(args.work, `tatzeroko-vscode-${version}-candidate.vsix`),
);
const log = [];

const run = (cmd, argv, cwd, { allowFail = false } = {}) => {
	const started = Date.now();
	console.log(
		`$ (${path.relative(root, cwd) || "."}) ${cmd} ${argv.join(" ")}`,
	);
	try {
		const output = execFileSync(cmd, argv, {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			shell: process.platform === "win32",
			env: { ...process.env, CI: "true", HUSKY: "0" },
			maxBuffer: 256 << 20,
		});
		log.push({
			cmd: `${cmd} ${argv.join(" ")}`,
			cwd: path.relative(root, cwd),
			ms: Date.now() - started,
			ok: true,
		});
		return output;
	} catch (error) {
		log.push({
			cmd: `${cmd} ${argv.join(" ")}`,
			cwd: path.relative(root, cwd),
			ms: Date.now() - started,
			ok: false,
		});
		if (allowFail) return null;
		console.error(error.stdout, error.stderr);
		throw error;
	}
};
const git = (...a) => run("git", a, repo).trim();
const editJson = (file, edit) => {
	const json = JSON.parse(readFileSync(file, "utf8"));
	edit(json);
	writeFileSync(file, `${JSON.stringify(json, null, "\t")}\n`);
};

// 1. Copy the sources: a commit (--ref, via `git archive`, so no checkout
// is touched) or the working tree (tracked + untracked, not ignored).
let head;
let branch;
let dirty;
mkdirSync(copy, { recursive: true });
if (args.ref) {
	head = git("rev-parse", "--verify", `${args.ref}^{commit}`);
	branch = String(args.ref);
	dirty = false;
	const tar = path.join(root, "source.tar");
	execFileSync("git", ["-C", repo, "archive", "--format=tar", "-o", tar, head]);
	execFileSync("tar", ["-xf", tar, "-C", copy]);
	rmSync(tar);
} else {
	head = git("rev-parse", "HEAD");
	branch = git("rev-parse", "--abbrev-ref", "HEAD");
	dirty = git("status", "--porcelain").length > 0;
	const files = git(
		"ls-files",
		"-z",
		"--cached",
		"--others",
		"--exclude-standard",
	)
		.split("\0")
		.filter(Boolean)
		// The harness itself is not part of the release.
		.filter((f) => !f.startsWith("experiments/release-compare/"));
	for (const f of files) {
		const from = path.join(repo, f);
		const to = path.join(copy, f);
		mkdirSync(path.dirname(to), { recursive: true });
		try {
			copyFileSync(from, to);
		} catch (error) {
			if (error.code !== "ENOENT") throw error; // deleted but still tracked
		}
	}
}

// 2. Install.
if (
	!run("pnpm", ["install", "--offline", "--frozen-lockfile"], copy, {
		allowFail: true,
	})
)
	run("pnpm", ["install", "--frozen-lockfile"], copy);

// 3. Version the npm packages as the release PR would.
run("pnpm", ["exec", "changeset", "version"], copy);
const versions = Object.fromEntries(
	["language-server", "typescript-plugin"].map((p) => [
		`@tatzeroko/${p}`,
		JSON.parse(
			readFileSync(path.join(copy, "packages", p, "package.json"), "utf8"),
		).version,
	]),
);

// 4. Build.
run("pnpm", ["build"], copy);

// 5. Pack what `changeset publish` would publish.
mkdirSync(packs, { recursive: true });
const tarballs = {};
for (const p of ["language-server", "typescript-plugin"]) {
	run(
		"pnpm",
		["pack", "--pack-destination", packs],
		path.join(copy, "packages", p),
	);
	const name = readdirSync(packs).find(
		(f) => f.includes(p) && f.endsWith(".tgz"),
	);
	tarballs[`@tatzeroko/${p}`] = path.join(packs, name);
}

// 6. Extension version.
const ext = path.join(copy, "packages", "tatzeroko-vscode");
editJson(path.join(ext, "package.json"), (j) => {
	j.version = version;
});

// 7. Isolated install, as end users resolve dependencies.
rmSync(path.join(ext, "node_modules"), { recursive: true, force: true });
for (const f of ["pnpm-workspace.yaml", "pnpm-lock.yaml", "package.json"])
	rmSync(path.join(copy, f), { force: true });
editJson(path.join(ext, "package.json"), (j) => {
	for (const [name, tgz] of Object.entries(tarballs))
		j.dependencies[name] = `file:${tgz}`;
});
run("npm", ["install", "--no-audit", "--no-fund"], ext);

// 8. Package.
mkdirSync(path.dirname(out), { recursive: true });
run("npx", ["vsce", "package", "--out", out], ext);

const listing = run("npx", ["vsce", "ls"], ext);
if (!/^dist\/extension\.js$/m.test(listing))
	throw new Error("the packaged file list lacks dist/extension.js");
const sha256 = createHash("sha256").update(readFileSync(out)).digest("hex");
const info = {
	vsix: out,
	sha256,
	extensionVersion: version,
	packageVersions: versions,
	source: { head, branch, dirty },
	node: process.version,
	platform: `${process.platform}-${process.arch}`,
	builtAt: new Date().toISOString(),
	steps: log,
	deviations: [
		"@tatzeroko/language-server and typescript-plugin installed from local `pnpm pack` tarballs (file:) instead of the npm registry",
		"vsce package instead of vsce publish",
	],
};
writeFileSync(`${out}.json`, `${JSON.stringify(info, null, "\t")}\n`);
console.log(JSON.stringify({ vsix: out, sha256, versions }, null, 2));
