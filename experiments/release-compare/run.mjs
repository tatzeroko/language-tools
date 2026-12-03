// Release comparison of two Tatzeroko VSIXs inside real VS Code.
//   node run.mjs --vsix-a <0.2.0.vsix> --vsix-b <candidate.vsix> --corpora <folder>
//                [--corpora <folder>] [--scenarios startup,long,multi,churn,coexistence,typescript]
//                [--rounds 3] [--only ebikes-lwc,NPSP] [--out <results.json>] [--config <file.json>]
// See README.md. Sessions run one at a time; A and B alternate within a round
// and the order flips every round.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { readLock, resolveCorpora } from "./corpora.mjs";
import { parseArgs } from "./lib/args.mjs";
import { generateProbes } from "./lib/probes.mjs";
import {
	copyTree,
	diffSnapshots,
	getVSCode,
	prepareExtensions,
	runSession,
	snapshot,
} from "./lib/session.mjs";
import system from "./lib/system.cjs";
import { readZipFile, verifyVsix } from "./verify-vsix.mjs";

const SALESFORCE = [
	"salesforce.salesforcedx-vscode-core",
	"salesforce.salesforcedx-vscode-apex",
	"salesforce.salesforcedx-vscode-lwc",
];
const NATIVE = "TypeScriptTeam.native-preview";
const TATZEROKO = "tatzeroko.tatzeroko-vscode";
const ALL_SCENARIOS = [
	"startup",
	"long",
	"multi",
	"churn",
	"coexistence",
	"typescript",
];

const args = parseArgs();
const scenarios = args.scenarios ?? ALL_SCENARIOS;
if (!args.vsixA || !args.vsixB)
	throw new Error("--vsix-a and --vsix-b are required");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const runDir = path.join(args.work, `run-${stamp}`);
mkdirSync(runDir, { recursive: true });
const sessionRoot = path.resolve(
	args.sessionRoot ?? path.join(os.tmpdir(), "tzrc"),
);
const outFile = path.resolve(args.out ?? path.join(runDir, "results.json"));
const corpora = resolveCorpora(args.corpora, undefined);
const byName = Object.fromEntries(corpora.map((c) => [c.name, c]));
const selected = corpora.filter(
	(c) => !args.only || args.only.includes(c.name),
);

// Results are meant to be shareable: strip machine paths.
const sanitize = (s) => {
	let t = String(s);
	for (const [from, to] of [
		[runDir, "<run>"],
		[args.work, "<work>"],
		[args.cache, "<cache>"],
		...corpora.map((c) => [c.path, `<corpus:${c.name}>`]),
		[os.homedir(), "~"],
	])
		t = t.split(from).join(to);
	return t
		.replace(/\/Users\/[^/\s]+/g, "/Users/<user>")
		.replace(/C:\\Users\\[^\\\s]+/gi, "C:\\Users\\<user>");
};

const vsixInfo = (file) => {
	const buf = readFileSync(file);
	const pkg = JSON.parse(readZipFile(buf, "extension/package.json"));
	return {
		file: path.basename(file),
		version: pkg.version,
		sha256: createHash("sha256").update(buf).digest("hex"),
		bytes: buf.length,
	};
};
const A = vsixInfo(args.vsixA);
const B = vsixInfo(args.vsixB);
const label = { A: `v${A.version}`, B: `v${B.version}-candidate` };

const vscode = await getVSCode(args.vscodeVersion, args.cache);
const harnessHead = (() => {
	try {
		return execFileSync(
			"git",
			["-C", import.meta.dirname, "rev-parse", "HEAD"],
			{ encoding: "utf8" },
		).trim();
	} catch {
		return null;
	}
})();

const results = {
	schema: 1,
	startedAt: new Date().toISOString(),
	measured:
		"All numbers in `sessions` are measured on the machine in `meta.system`; nothing is estimated unless a field says so.",
	meta: {
		system: system.systemInfo(),
		vscode: { version: vscode.version, requested: args.vscodeVersion },
		vsix: { A, B },
		labels: label,
		corpora: readLock().corpora,
		harness: { head: harnessHead },
		options: Object.fromEntries(
			Object.entries(args).filter(
				([k]) =>
					![
						"corpora",
						"work",
						"cache",
						"config",
						"vsixA",
						"vsixB",
						"sessionRoot",
						"buildDir",
						"_",
						"out",
					].includes(k),
			),
		),
	},
	vsixVerification: null,
	extensions: {},
	probeSets: {},
	sessions: [],
	notes: [],
};
const save = () =>
	writeFileSync(outFile, `${JSON.stringify(results, null, 1)}\n`);

if (args.verify !== "false") {
	results.vsixVerification = await verifyVsix(args.vsixA, {
		version: A.version,
	});
	results.vsixVerification.file = A.file;
}
save();

// ---- extension sets ---------------------------------------------------------
const envCache = {};
const env = (name) => {
	if (envCache[name]) return envCache[name];
	const spec = { vsix: [], marketplace: [] };
	if (name.includes("A")) spec.vsix.push(args.vsixA);
	if (name.includes("B")) spec.vsix.push(args.vsixB);
	if (name.includes("sf")) spec.marketplace.push(...SALESFORCE);
	if (name.includes("native")) spec.marketplace.push(NATIVE);
	console.log(`[env] preparing ${name}`);
	envCache[name] = prepareExtensions(vscode, args.work, name, spec);
	results.extensions[name] = envCache[name].installed;
	return envCache[name];
};

// ---- load control -------------------------------------------------------------
async function load(when) {
	const l = await system.machineLoad(3000);
	return { when, ...l };
}
async function waitQuiet() {
	for (let i = 0; i < 6; i++) {
		const l = await load("pre-check");
		if (l.busyFraction <= args.maxForeign) return l;
		console.log(
			`[load] busy ${(l.busyFraction * 100).toFixed(0)}% > ${args.maxForeign * 100}%, waiting`,
		);
		await system.sleep(10000);
	}
	return load("pre-check");
}

const order = (round) => (round % 2 === 0 ? ["A", "B"] : ["B", "A"]);
let sessionCounter = 0;

/** One session with load before/after, writes, and a compact record. */
async function session({
	scenario,
	round,
	variant,
	corpus,
	envName,
	target,
	root,
	task,
	settings,
	snapshotRoot,
	timeoutMs,
}) {
	const id = `${String(++sessionCounter).padStart(3, "0")}-${scenario}-${corpus ?? "x"}-${variant}-r${round}`;
	// VS Code's IPC socket lives in --user-data-dir; macOS caps socket paths at
	// 104 bytes, so profiles go under a short root.
	const sessionDir = path.join(
		sessionRoot,
		`${stamp.slice(11, 19)}-${String(sessionCounter).padStart(3, "0")}`,
	);
	const extensions = env(envName);
	const before = await waitQuiet();
	const snapBefore = snapshotRoot ? snapshot(snapshotRoot) : null;
	console.log(`[session] ${id}`);
	const r = await runSession({
		vscode,
		extensions,
		target,
		task: { root, readyTimeoutMs: args.readyTimeoutSeconds * 1000, ...task },
		settings: args.tsserverLog
			? { ...settings, "typescript.tsserver.log": "verbose" }
			: settings,
		sessionDir,
		// Profiles are under sessionRoot; workspace copies and extensions under work.
		roots: [sessionRoot, args.work],
		timeoutMs: timeoutMs ?? 15 * 60000,
		sanitize,
	});
	const after = await load("after");
	const record = {
		id,
		scenario,
		round,
		variant,
		corpus,
		env: envName,
		load: { before, after },
		noisy:
			r.userActivity ||
			before.busyFraction > args.maxForeign ||
			after.busyFraction > args.maxForeign,
		userActivity: r.userActivity,
		exit: r.exit,
		timedOut: r.timedOut,
		keychainPrompt: r.keychainPrompt,
		wallMs: r.wallMs,
		logs: r.logs,
		result: r.result && JSON.parse(sanitize(JSON.stringify(r.result))),
	};
	if (!r.result) record.stderrTail = r.stderrTail;
	if (snapBefore)
		record.writes = diffSnapshots(snapBefore, snapshot(snapshotRoot));
	results.sessions.push(record);
	save();
	if (r.keychainPrompt)
		throw new Error(
			`${id}: a macOS Keychain prompt appeared; stopped so it does not repeat`,
		);
	const t = r.result?.timeline;
	console.log(
		`  exit=${r.exit} wall=${r.wallMs}ms ready=${t?.readyMs ?? "-"} first=${t?.firstAnswerMs ?? "-"} ` +
			`probes=${r.result?.probes?.length ?? 0} errors=${r.result?.errors?.length ?? "?"} noisy=${record.noisy}` +
			(record.writes
				? ` writes=${record.writes.created.length}+${record.writes.modified.length}`
				: ""),
	);
	if (!args.keep)
		rmSync(path.join(sessionDir, "user-data"), {
			recursive: true,
			force: true,
		});
	return record;
}

const READINESS_ORDER = [
	"apexImport",
	"schemaImport",
	"childTag",
	"apexClassRef",
];
const pickReadiness = (probes) =>
	READINESS_ORDER.map((k) => probes.find((p) => p.kind === k)).find(Boolean) ??
	null;

const probeSet = (name, root) => {
	if (!results.probeSets[name]) {
		const generated = generateProbes(root, {
			limit: args.probeLimit,
			completionLimit: args.completionLimit,
		});
		results.probeSets[name] = generated;
		save();
	}
	return results.probeSets[name];
};

const freshCopy = (corpus, dirName, opts) => {
	const dest = path.join(runDir, "ws", dirName);
	rmSync(dest, { recursive: true, force: true });
	return copyTree(corpus.path, dest, opts);
};

// ---- scenario 1 (+5, +7): startup, indexing and accuracy per corpus ------------
if (scenarios.includes("startup")) {
	for (let round = 0; round < args.rounds; round++) {
		for (const corpus of selected) {
			const set = probeSet(corpus.name, corpus.path);
			for (const v of order(round)) {
				const ws = freshCopy(corpus, `${corpus.name}-${v}-${round}`);
				await session({
					scenario: "startup",
					round,
					variant: v,
					corpus: corpus.name,
					envName: `tz-${v}`,
					target: ws,
					root: ws,
					snapshotRoot: ws,
					task: {
						extensionId: TATZEROKO,
						readiness: pickReadiness(set.probes),
						probes: set.probes,
						warmup: set.warmup,
						referencesLimit: 5,
					},
				});
				rmSync(ws, { recursive: true, force: true });
			}
		}
	}
}

// ---- scenario 7 attribution: the Salesforce extensions alone ------------------
// (Run inside "coexistence" below; Tatzeroko-only writes come from "startup".)

// ---- scenario 2: long-running session with periodic edits ---------------------
if (scenarios.includes("long")) {
	const corpus = byName[args.longCorpus ?? "NPSP"];
	const set = probeSet(corpus.name, corpus.path);
	const readiness = pickReadiness(set.probes);
	const apex =
		set.probes.find((p) => p.kind === "apexClassRef")?.file ??
		readiness.expected.file;
	for (
		let round = 0;
		round < (args.longRounds ? Number(args.longRounds) : args.rounds);
		round++
	) {
		for (const v of order(round)) {
			const ws = freshCopy(corpus, `long-${v}-${round}`);
			await session({
				scenario: "long",
				round,
				variant: v,
				corpus: corpus.name,
				envName: `tz-${v}`,
				target: ws,
				root: ws,
				snapshotRoot: ws,
				timeoutMs: (args.longMinutes + 10) * 60000,
				task: {
					extensionId: TATZEROKO,
					readiness,
					long: {
						durationMs: args.longMinutes * 60000,
						intervalMs: args.sampleSeconds * 1000,
						editFiles: [readiness.file, apex].filter(Boolean),
					},
				},
			});
			rmSync(ws, { recursive: true, force: true });
		}
	}
}

// ---- scenario 3: multi-project workspace with a nested project ------------------
if (scenarios.includes("multi")) {
	const [first, second, nested] = (
		args.multi ?? "apex-recipes,ebikes-lwc,dreamhouse-lwc"
	)
		.split(",")
		.map((n) => byName[n]);
	const build = (dest) => {
		rmSync(dest, { recursive: true, force: true });
		copyTree(first.path, path.join(dest, first.name));
		copyTree(second.path, path.join(dest, second.name));
		const inner = path.join(dest, second.name, "nested", nested.name);
		copyTree(nested.path, inner);
		// Same class and component in two projects: answers must stay in their own.
		const twin = generateProbes(path.join(dest, second.name), {
			limit: 50,
		}).probes.find((p) => p.kind === "apexImport");
		if (twin) {
			const outer = path.join(dest, second.name);
			const cls = twin.expected.file;
			const comp = path.dirname(twin.file);
			for (const rel of [cls, `${cls}-meta.xml`]) {
				if (existsSync(path.join(outer, rel)))
					copyTree(
						path.join(outer, rel),
						path.join(
							inner,
							"force-app/main/default/classes",
							path.basename(rel),
						),
					);
			}
			copyTree(
				path.join(outer, comp),
				path.join(inner, "force-app/main/default/lwc", path.basename(comp)),
			);
		}
		return dest;
	};
	const template = build(path.join(runDir, "multi-template"));
	const set = probeSet("multi", template);
	results.notes.push(
		`multi: ${first.name} and ${second.name} side by side, ${nested.name} nested at ${second.name}/nested/${nested.name}, plus one Apex class and its component copied into the nested project.`,
	);
	for (let round = 0; round < args.rounds; round++) {
		for (const layout of ["folder", "multiRoot"]) {
			for (const v of order(round)) {
				const ws = build(
					path.join(runDir, "ws", `multi-${layout}-${v}-${round}`),
				);
				let target = ws;
				if (layout === "multiRoot") {
					target = path.join(
						runDir,
						"ws",
						`multi-${layout}-${v}-${round}.code-workspace`,
					);
					writeFileSync(
						target,
						JSON.stringify({
							folders: [
								{ path: path.join(ws, first.name) },
								{ path: path.join(ws, second.name) },
							],
						}),
					);
				}
				await session({
					scenario: "multi",
					round,
					variant: v,
					corpus: `multi-${layout}`,
					envName: `tz-${v}`,
					target,
					root: ws,
					snapshotRoot: ws,
					task: {
						extensionId: TATZEROKO,
						readiness: pickReadiness(set.probes),
						probes: set.probes,
						warmup: set.warmup,
					},
				});
				rmSync(ws, { recursive: true, force: true });
			}
		}
	}
}

// ---- scenario 4: edits, deletions, renames and branch switches -----------------
if (scenarios.includes("churn")) {
	const { prepareChurn } = await import("./lib/churn.mjs");
	const corpus = byName[args.churnCorpus ?? "ebikes-lwc"];
	const set = probeSet(corpus.name, corpus.path);
	const repoCopy = path.join(runDir, "churn-repo");
	rmSync(repoCopy, { recursive: true, force: true });
	copyTree(corpus.path, repoCopy, { withGit: true });
	const plan = prepareChurn(repoCopy, set.probes);
	results.churnPlan = JSON.parse(sanitize(JSON.stringify(plan.summary)));
	save();
	const clone = (name, ref) => {
		const dest = path.join(runDir, "ws", name);
		rmSync(dest, { recursive: true, force: true });
		copyTree(repoCopy, dest, { withGit: true });
		execFileSync("git", ["-C", dest, "checkout", "-q", "-f", ref], {
			stdio: "ignore",
		});
		return dest;
	};
	// Fresh-window answers for every state, per version (once; they are the reference).
	const fresh = { A: {}, B: {} };
	for (const v of ["A", "B"]) {
		for (const [state, ref] of Object.entries(plan.states)) {
			const ws = clone(`churn-fresh-${v}-${state}`, ref);
			const rec = await session({
				scenario: "churn-fresh",
				round: 0,
				variant: v,
				corpus: `${corpus.name}@${state}`,
				envName: `tz-${v}`,
				target: ws,
				root: ws,
				task: {
					extensionId: TATZEROKO,
					readiness: plan.readiness,
					answerProbes: plan.probes,
					stabilizeMs: 15000,
					warmup: set.warmup,
				},
			});
			fresh[v][state] = rec.result?.answers ?? {};
			rmSync(ws, { recursive: true, force: true });
		}
	}
	for (let round = 0; round < args.rounds; round++) {
		for (const v of order(round)) {
			const ws = clone(`churn-live-${v}-${round}`, plan.states.base);
			const steps = plan.steps.map((s) => ({
				...s,
				probes: plan.probes,
				expect: fresh[v][s.state],
			}));
			await session({
				scenario: "churn",
				round,
				variant: v,
				corpus: corpus.name,
				envName: `tz-${v}`,
				target: ws,
				root: ws,
				task: {
					extensionId: TATZEROKO,
					readiness: plan.readiness,
					steps,
					warmup: set.warmup,
				},
			});
			rmSync(ws, { recursive: true, force: true });
		}
	}
}

// ---- scenario 6 (+7): coexistence with the Salesforce extensions ---------------
if (scenarios.includes("coexistence")) {
	const corpus = byName[args.coexCorpus ?? "ebikes-lwc"];
	const set = probeSet(corpus.name, corpus.path);
	for (let round = 0; round < args.rounds; round++) {
		const variants = round % 2 === 0 ? ["sf", "A", "B"] : ["B", "A", "sf"];
		for (const v of variants) {
			const ws = freshCopy(corpus, `coex-${v}-${round}`);
			await session({
				scenario: "coexistence",
				round,
				variant: v === "sf" ? "SF" : `${v}+SF`,
				corpus: corpus.name,
				envName: v === "sf" ? "sf" : `tz-${v}-sf`,
				target: ws,
				root: ws,
				snapshotRoot: ws,
				timeoutMs: 20 * 60000,
				task: {
					extensionId: v === "sf" ? null : TATZEROKO,
					activateAlso: SALESFORCE,
					readiness: pickReadiness(set.probes),
					readyTimeoutMs: v === "sf" ? 60000 : args.readyTimeoutSeconds * 1000,
					settleMs: 20000,
					probes: set.probes,
					warmup: set.warmup,
					referencesLimit: 5,
				},
			});
			rmSync(ws, { recursive: true, force: true });
		}
	}
}

// ---- scenario 8: TypeScript versions -----------------------------------------
if (scenarios.includes("typescript")) {
	const corpus = byName[args.tsCorpus ?? "ebikes-lwc"];
	const set = probeSet(corpus.name, corpus.path);
	const probes = set.probes.filter((p) => p.kind !== "apexClassRef");
	const tsdk = (version) => {
		const prefix = path.join(args.cache, "typescript", version);
		const lib = path.join(prefix, "node_modules", "typescript", "lib");
		if (!existsSync(lib)) {
			mkdirSync(prefix, { recursive: true });
			writeFileSync(path.join(prefix, "package.json"), '{"private":true}');
			execFileSync(
				"npm",
				["install", "--no-audit", "--no-fund", `typescript@${version}`],
				{
					cwd: prefix,
					stdio: "ignore",
					shell: process.platform === "win32",
				},
			);
		}
		return lib;
	};
	const variants = {
		bundled: { suffix: "", settings: {} },
		"ts-5.9": {
			suffix: "",
			settings: { "typescript.tsdk": tsdk(args.ts59 ?? "5.9.3") },
		},
		"ts-6.0": {
			suffix: "",
			settings: { "typescript.tsdk": tsdk(args.ts60 ?? "6.0.3") },
		},
		"ts-7-native": {
			suffix: "-native",
			settings: {
				"js/ts.experimental.useTsgo": true,
				"typescript.experimental.useTsgo": true,
			},
		},
	};
	for (let round = 0; round < args.rounds; round++) {
		for (const [name, variant] of Object.entries(variants)) {
			for (const v of order(round)) {
				const ws = freshCopy(corpus, `ts-${name}-${v}-${round}`);
				await session({
					scenario: "typescript",
					round,
					variant: v,
					corpus: `${corpus.name}:${name}`,
					envName: `tz-${v}${variant.suffix}`,
					target: ws,
					root: ws,
					snapshotRoot: ws,
					settings: variant.settings,
					task: {
						extensionId: TATZEROKO,
						activateAlso: variant.suffix ? [NATIVE] : [],
						readiness: pickReadiness(probes),
						probes,
						warmup: set.warmup,
					},
				});
				rmSync(ws, { recursive: true, force: true });
			}
		}
	}
}

results.finishedAt = new Date().toISOString();
save();
console.log(`results: ${outFile}`);
const { summarize } = await import("./summarize.mjs");
writeFileSync(outFile.replace(/\.json$/, ".md"), summarize(results));
console.log(`summary: ${outFile.replace(/\.json$/, ".md")}`);
