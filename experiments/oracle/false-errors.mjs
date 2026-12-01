// Which compiler errors do our declarations add to components that work in production?
// Checks every script twice: with our types, and with each Apex module as `any`.
// node false-errors.mjs <project> <folder with node_modules/lwc> <typescript package> [strict]
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);
const [rootArg, lwcArg, tsArg, strict = ""] = process.argv.slice(2);
const ts = createRequire(import.meta.url)(path.resolve(tsArg));
const root = path.resolve(rootArg);
const scan = await core.scanWorkspace([root]);
const ws = new core.SemanticWorkspace();
ws.setModel(scan.model);
for (const f of [...scan.apexFiles, ...scan.lwcFiles, ...scan.sobjectFiles])
	ws.update(f, readFileSync(f, "utf8"));
const typings = scan.model.projects.map((p) =>
	core.generateTypings(
		{ model: ws.model, index: ws.apex, sobjects: ws.sobjects, lwc: ws.lwc },
		p,
	),
);
const modules = Object.assign({}, ...typings.map((t) => t.modules));
const generated = Object.assign({}, ...typings.map((t) => t.files));
const scripts = scan.lwcFiles.filter((f) => f.endsWith(".js"));

function run(ours) {
	const files = new Map(Object.entries(generated));
	if (!ours)
		for (const [name, file] of Object.entries(modules))
			if (name.startsWith("@salesforce/apex/"))
				files.set(file, "declare const x: any;\nexport default x;\n");
	const options = {
		allowJs: true,
		checkJs: true,
		noEmit: true,
		strict: strict === "strict",
		noImplicitAny: false,
		target: ts.ScriptTarget.ES2022,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		types: [],
		skipLibCheck: true,
		baseUrl: undefined,
		paths: {
			lwc: [path.resolve(lwcArg, "node_modules/lwc")],
			...Object.fromEntries(Object.entries(modules).map(([k, v]) => [k, [v]])),
		},
	};
	const host = ts.createCompilerHost(options);
	const o = {
		fileExists: host.fileExists,
		readFile: host.readFile,
		directoryExists: host.directoryExists,
		getSourceFile: host.getSourceFile,
	};
	const folders = new Set([...files.keys()].map((f) => path.dirname(f)));
	host.fileExists = (f) => files.has(f) || o.fileExists.call(host, f);
	host.readFile = (f) => files.get(f) ?? o.readFile.call(host, f);
	host.directoryExists = (d) =>
		folders.has(d) ||
		d.endsWith(".tatzeroko-virtual") ||
		o.directoryExists.call(host, d);
	host.getSourceFile = (f, l, ...r) =>
		files.has(f)
			? ts.createSourceFile(f, files.get(f), l, true)
			: o.getSourceFile.call(host, f, l, ...r);
	const program = ts.createProgram(scripts, options, host);
	const out = new Map();
	for (const d of ts.getPreEmitDiagnostics(program)) {
		if (!d.file) continue;
		const p = d.file.getLineAndCharacterOfPosition(d.start);
		const name = d.file.fileName.replace(`${root}/`, "");
		out.set(
			`${name}:${p.line + 1} TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ").slice(0, 150)}`,
			d.file.text.split("\n")[p.line].trim().slice(0, 110),
		);
	}
	return out;
}
const withTypes = run(true);
const without = run(false);
const added = [...withTypes].filter(([k]) => !without.has(k));
console.log(path.basename(root), ts.version, strict, {
	scripts: scripts.length,
	apexModules: Object.keys(modules).filter((m) =>
		m.startsWith("@salesforce/apex/"),
	).length,
	errorsWithAny: without.size,
	errorsWithTypes: withTypes.size,
	addedByUs: added.length,
});
for (const [k, line] of added.slice(0, 20))
	console.log("  ", k, "\n       ", line);
