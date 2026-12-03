// What the TypeScript plugin's declarations cost tsserver, by part.
// node experiments/tsserver-memory/run.mjs <workspace> [--files 40] [--rounds 3] [--variants a,b]
//      [--typescript <folder holding tsserver.js>]
//
// Starts a real tsserver (the repository's TypeScript) for each variant, opens
// the same LWC scripts, asks for quick info at every import binding (which
// builds the program and checks what is used), then samples the server's
// resident memory and, through a forced GC, its V8 heap. Variants:
//   none      no plugin
//   empty     plugin without declarations
//   full      every declaration core generates
//   -apex / -named / -schema / -lwc   full without that part
// Unless --no-editor, every opened script is also checked and completed at its
// end, with auto-imports, as VS Code does.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const core = require(path.join(repo, "packages/core/dist/index.js"));
const args = process.argv.slice(2);
const option = (name, fallback) => {
	const i = args.indexOf(`--${name}`);
	return i < 0 ? fallback : args[i + 1];
};
// --typescript <lib folder>, e.g. the one VS Code bundles; else the repository's.
const tsserver = option("typescript")
	? path.join(path.resolve(option("typescript")), "tsserver.js")
	: require.resolve("typescript/lib/tsserver.js", {
			paths: [path.join(repo, "packages/typescript-plugin")],
		});
const root = path.resolve(args[0]);
const fileCount = Number(option("files", 40));
const rounds = Number(option("rounds", 3));
const editorLike = !args.includes("--no-editor");
const variants = option(
	"variants",
	"none,empty,full,-apex,-named,-schema",
).split(",");

// Declarations, as the language server would send them.
const scan = await core.scanWorkspace([root]);
const ws = new core.SemanticWorkspace();
ws.setModel(scan.model);
for (const f of [
	...scan.apexFiles,
	...scan.lwcFiles,
	...scan.sobjectFiles,
	...scan.linkFiles,
])
	ws.update(f, readFileSync(f, "utf8"));
const typings = ws.model.projects.map((project) =>
	core.generateTypings(
		{
			model: ws.model,
			index: ws.apex,
			sobjects: ws.sobjects,
			lwc: ws.lwc,
			named: ws.named,
		},
		project,
	),
);
const without = (prefix) =>
	typings.map((t) => ({
		...t,
		modules: Object.fromEntries(
			Object.entries(t.modules).filter(([m]) => !m.startsWith(prefix)),
		),
	}));
// Export names of the modules that scripts import.
const imported = new Set();
for (const file of ws.lwc.paths())
	for (const { module } of ws.lwc.entry(file)?.imports ?? [])
		if (module.startsWith("@salesforce/"))
			imported.add(core.namedExport(module));
const rewriteNamed = (edit) =>
	typings.map((t) => ({
		...t,
		files: Object.fromEntries(
			Object.entries(t.files).map(([f, text]) => [
				f,
				f.endsWith("/named.d.ts") ? edit(text) : text,
			]),
		),
	}));
const NAMED =
	/^@salesforce\/(label|customPermission|resourceUrl|messageChannel)\//;
const declarations = {
	none: undefined,
	empty: [],
	full: typings,
	"-apex": without("@salesforce/apex/"),
	"-schema": without("@salesforce/schema/"),
	// Imports of other components left unresolved, as without the plugin.
	"-lwc": without("c/"),
	// Diagnostic variants of the shared file (positions no longer map).
	nodoc: rewriteNamed((text) => text.replace(/\/\*\*[\s\S]*?\*\/\n?/g, "")),
	trim: rewriteNamed((text) =>
		text
			.split(/(?=\/\*\*|export declare const )/)
			.filter((part) => {
				const name = /export declare const ([\w$]+):/.exec(part)?.[1];
				return name === undefined
					? !part.startsWith("/**")
					: imported.has(name);
			})
			.join(""),
	),
	"-named-schema": typings.map((t) => ({
		...t,
		modules: Object.fromEntries(
			Object.entries(t.modules).filter(
				([m]) => !NAMED.test(m) && !m.startsWith("@salesforce/schema/"),
			),
		),
	})),
	"-named": typings.map((t) => ({
		...t,
		modules: Object.fromEntries(
			Object.entries(t.modules).filter(([m]) => !NAMED.test(m)),
		),
	})),
};

// The same scripts every time: spread over the workspace, sorted.
const scripts = scan.lwcFiles
	.filter((f) => /\.js$/.test(f) && !f.includes("__tests__"))
	.sort();
const step = Math.max(1, scripts.length / fileCount);
const opened = [];
for (let i = 0; i < scripts.length && opened.length < fileCount; i += step)
	opened.push(scripts[Math.floor(i)]);

const probe = mkdtempSync(path.join(os.tmpdir(), "tzmem-"));
mkdirSync(path.join(probe, "node_modules/@tatzeroko"), { recursive: true });
symlinkSync(
	path.join(repo, "packages/typescript-plugin"),
	path.join(probe, "node_modules/@tatzeroko/typescript-plugin"),
);

function server(withPlugin) {
	const child = spawn(process.execPath, [
		"--expose-gc",
		"--inspect=127.0.0.1:0",
		tsserver,
		"--disableAutomaticTypingAcquisition",
		...(withPlugin
			? [
					"--globalPlugins",
					"@tatzeroko/typescript-plugin",
					"--pluginProbeLocations",
					probe,
					"--allowLocalPluginLoads",
				]
			: []),
	]);
	// The inspector's address, for heapAfterGC.
	const inspector = new Promise((resolve) => {
		let err = "";
		child.stderr.on("data", (chunk) => {
			err += chunk;
			const m = /ws:\/\/[^\s]+/.exec(err);
			if (m) resolve(m[0]);
		});
	});
	const waiting = new Map();
	let buffer = "";
	let seq = 0;
	child.stdout.on("data", (chunk) => {
		buffer += chunk;
		const lines = buffer.split("\n");
		buffer = lines.pop() ?? "";
		for (const line of lines) {
			if (!line.startsWith("{")) continue;
			const m = JSON.parse(line);
			if (m.type === "response") waiting.get(m.request_seq)?.(m);
		}
	});
	const send = (command, args_) => {
		const id = ++seq;
		child.stdin.write(
			`${JSON.stringify({ seq: id, type: "request", command, arguments: args_ })}\n`,
		);
		return id;
	};
	const ask = (command, args_) =>
		new Promise((resolve) => waiting.set(send(command, args_), resolve));
	return { child, send, ask, inspector };
}

/** V8 heap in use after a full garbage collection, through the inspector. */
async function heapAfterGC(inspector) {
	const ws = new WebSocket(await inspector);
	await new Promise((resolve, reject) => {
		ws.onopen = resolve;
		ws.onerror = reject;
	});
	let id = 0;
	const call = (method) =>
		new Promise((resolve) => {
			const mine = ++id;
			ws.addEventListener("message", function on({ data }) {
				const m = JSON.parse(data);
				if (m.id !== mine) return;
				ws.removeEventListener("message", on);
				resolve(m.result);
			});
			ws.send(JSON.stringify({ id: mine, method }));
		});
	await call("HeapProfiler.collectGarbage");
	await call("HeapProfiler.collectGarbage");
	const { usedSize } = await call("Runtime.getHeapUsage");
	ws.close();
	return Math.round(usedSize / 1024 / 1024);
}

const rssMB = (pid) => {
	try {
		const out = require("node:child_process").execFileSync("ps", [
			"-o",
			"rss=",
			"-p",
			String(pid),
		]);
		return Math.round(Number(String(out).trim()) / 1024);
	} catch {
		return undefined;
	}
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const results = {};
for (let round = 0; round < rounds; round++)
	for (const variant of variants) {
		const s = server(variant !== "none");
		await s.ask("configure", {
			preferences: {
				includeCompletionsForModuleExports: true,
				includeCompletionsWithInsertText: true,
				includePackageJsonAutoImports: "auto",
			},
		});
		if (variant !== "none")
			await s.ask("configurePlugin", {
				pluginName: "@tatzeroko/typescript-plugin",
				configuration: { projects: declarations[variant] },
			});
		const started = performance.now();
		const autoImports = { total: 0, virtual: 0 };
		let infos = 0;
		let typed = 0;
		for (const file of opened) {
			const text = readFileSync(file, "utf8");
			s.send("open", { file, fileContent: text });
			const lines = text.split("\n");
			for (const [i, line] of lines.entries()) {
				const m = /^\s*import\s+(\w+)\s+from\s+['"]@salesforce\//.exec(line);
				if (!m) continue;
				const r = await s.ask("quickinfo", {
					file,
					line: i + 1,
					offset: line.indexOf(m[1]) + 1,
				});
				infos++;
				if (r.body && !/\bany\b/.test(r.body.displayString)) typed++;
			}
		}
		// What VS Code also asks of every open script: diagnostics, and completion
		// with auto-imports, which indexes the exports of every module in the program.
		if (editorLike)
			for (const file of opened) {
				await s.ask("semanticDiagnosticsSync", { file });
				const lines = readFileSync(file, "utf8").split("\n");
				const completion = await s.ask("completionInfo", {
					file,
					line: lines.length,
					offset: lines.at(-1).length + 1,
				});
				for (const entry of completion.body?.entries ?? []) {
					if (!entry.source) continue;
					autoImports.total++;
					if (entry.source.includes(".tatzeroko-virtual")) {
						autoImports.virtual++;
						autoImports.sample ??= `${entry.name} from ${entry.source.replace(/^.*\.tatzeroko-virtual/, "<virtual>")}`;
					}
				}
			}
		else await s.ask("semanticDiagnosticsSync", { file: opened[0] });
		const ms = Math.round(performance.now() - started);
		await sleep(1500);
		const projects = (
			await s.ask("projectInfo", { file: opened[0], needFileNameList: true })
		).body;
		const samples = [];
		for (let i = 0; i < 3; i++) {
			samples.push(rssMB(s.child.pid));
			await sleep(500);
		}
		const heapMB = await heapAfterGC(s.inspector);
		s.child.kill();
		results[variant] ??= [];
		results[variant].push({
			rssMB: median(samples),
			heapMB,
			ms,
			infos,
			typed,
			programFiles: projects?.fileNames?.length,
			autoImports,
		});
	}

console.log(
	JSON.stringify(
		{
			workspace: path.basename(root),
			typescript: require(path.join(path.dirname(tsserver), "../package.json"))
				.version,
			node: process.version,
			opened: opened.length,
			modules: typings.reduce((n, t) => n + Object.keys(t.modules).length, 0),
			results: Object.fromEntries(
				Object.entries(results).map(([v, rs]) => [
					v,
					{
						rssMB: rs.map((r) => r.rssMB),
						medianRssMB: median(rs.map((r) => r.rssMB)),
						heapMB: rs.map((r) => r.heapMB),
						medianMs: median(rs.map((r) => r.ms)),
						typedImports: `${rs[0].typed}/${rs[0].infos}`,
						programFiles: rs[0].programFiles,
						autoImports: rs[0].autoImports,
					},
				]),
			),
		},
		null,
		1,
	),
);
