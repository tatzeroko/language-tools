// Can TypeScript 7 type-check Salesforce imports from memory, with no files written?
// node run.mjs <sfdx project> <jsconfig dir> <file.js> <typescript 7 package dir>
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);
const [root, configDir, file, pkg] = process.argv
	.slice(2)
	.map((p) => path.resolve(p));
const t0 = performance.now();
const scan = await core.scanWorkspace([root]);
const ws = new core.SemanticWorkspace();
ws.setModel(scan.model);
for (const f of [...scan.apexFiles, ...scan.lwcFiles, ...scan.sobjectFiles])
	ws.update(f, readFileSync(f, "utf8"));
const { modules, files: generated } = core.generateTypings(
	{
		model: ws.model,
		index: ws.apex,
		sobjects: ws.sobjects,
		lwc: ws.lwc,
		readText: (p) => readFileSync(p, "utf8"),
	},
	scan.model.projects.find((p) => p.root === root),
);
const VIRTUAL = `${root}/.tatzeroko-virtual`;
const files = new Map(Object.entries(generated));
const absolute = Object.fromEntries(
	Object.entries(modules).map(([name, file]) => [name, [file]]),
);
const configPath = path.join(configDir, "jsconfig.json");
const original = JSON.parse(readFileSync(configPath, "utf8"));
const { baseUrl: _, ...compilerOptions } = original.compilerOptions ?? {};
const overlay = JSON.stringify({
	...original,
	include: (original.include ?? ["**/*"]).filter(
		(i) => !i.includes(".sfdx/typings"),
	),
	compilerOptions: {
		...compilerOptions,
		checkJs: true,
		allowJs: true,
		noEmit: true,
		strict: true,
		target: "es2022",
		module: "esnext",
		moduleResolution: "bundler",
		types: [],
		paths: absolute,
	},
});
files.set(configPath, overlay);
const dirs = new Map();
for (const f of files.keys()) {
	if (!f.startsWith(VIRTUAL)) continue;
	for (
		let d = path.dirname(f), c = path.basename(f), leaf = true;
		;
		c = path.basename(d), d = path.dirname(d), leaf = false
	) {
		const e = dirs.get(d) ?? { files: new Set(), directories: new Set() };
		(leaf ? e.files : e.directories).add(c);
		dirs.set(d, e);
		if (d === VIRTUAL) break;
	}
}
const tGen = performance.now() - t0;

const major = JSON.parse(readFileSync(path.join(pkg, "package.json"), "utf8"));
const { API } = await import(
	pathToFileURL(path.join(pkg, "dist/api/sync/api.js")).href
);
let calls = 0;
const fs = {
	readFile: (f) => {
		calls++;
		return files.get(f);
	},
	fileExists: (f) => {
		calls++;
		return files.has(f) ? true : f.startsWith(VIRTUAL) ? false : undefined;
	},
	directoryExists: (d) => {
		calls++;
		return dirs.has(d) ? true : d.startsWith(VIRTUAL) ? false : undefined;
	},
	getAccessibleEntries: (d) => {
		calls++;
		const e = dirs.get(d);
		return e
			? { files: [...e.files], directories: [...e.directories] }
			: undefined;
	},
	realpath: (f) => (f.startsWith(VIRTUAL) ? f : undefined),
};
// 7.1 replaced "undefined means fall through" with an explicit sentinel.
const fsModule = await import(
	pathToFileURL(path.join(pkg, "dist/api/fs.js")).href
);
if (fsModule.serverFS) {
	const { useOS, fakeStat, noop } = fsModule.serverFS;
	for (const k of ["readFile", "fileExists", "directoryExists", "realpath"]) {
		const f = fs[k];
		fs[k] = (x) => f(x) ?? useOS;
	}
	const g = fs.getAccessibleEntries;
	fs.getAccessibleEntries = (d) => {
		const e = g(d);
		return e ? { ...e, symlinks: undefined } : useOS;
	};
	Object.assign(fs, { stat: fakeStat, writeFile: noop, removeFile: noop });
}
const t1 = performance.now();
const api = new API({ cwd: root, fs });
const snapshot = api.createSnapshot
	? api.createSnapshot({ openProjects: [configPath] })
	: api.updateSnapshot({ openProjects: [configPath] });
const project = (snapshot.getConfiguredProject ?? snapshot.getProject).call(
	snapshot,
	configPath,
);
const diags = project.program.getSemanticDiagnostics(file);
console.log(major.version, {
	generateMs: Math.round(tGen),
	openAndCheckMs: Math.round(performance.now() - t1),
	fsCallbacks: calls,
});
console.log(
	"diagnostics",
	diags
		.map(
			(d) =>
				`${path.basename(file)} TS${d.code} ${(d.text ?? d.messageText ?? "").slice(0, 110)}`,
		)
		.slice(0, 8),
);
const { execFileSync } = await import("node:child_process");
const rss = execFileSync("ps", ["-axo", "ppid=,rss=,comm="])
	.toString()
	.split("\n")
	.map((l) => l.trim().split(/\s+/))
	.filter((l) => l[0] === String(process.pid) && /tsc/.test(l[2] ?? ""))
	.map((l) => `${Math.round(l[1] / 1024)}MB`);
console.log(
	"programFiles",
	project.program.getSourceFileNames().length,
	"tscRss",
	rss.join(),
	"selfRss",
	`${Math.round(process.memoryUsage().rss / 1e6)}MB`,
);
const text = readFileSync(file, "utf8");
for (const m of text.matchAll(
	/import\s+(\w+)\s+from\s+["'](@salesforce\/apex\/[^"']+|c\/[^"']+)["']/g,
)) {
	const at = text.indexOf(m[1], m.index);
	const t = performance.now();
	const type = project.checker.getTypeAtPosition(file, at);
	console.log(
		`${m[1]}: ${type ? project.checker.typeToString(type).slice(0, 160) : "?"}  (${(performance.now() - t).toFixed(1)}ms)`,
	);
	if (calls > 1e9) break;
}
api.close();
