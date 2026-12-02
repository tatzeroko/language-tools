// Which compiler errors do our declarations add to components that work in production?
// Checks every script twice: with our types, and with each module we declare
// for Salesforce (Apex, schema, labels and the like) as `any`.
// node false-errors.mjs <project> <folder with node_modules/lwc> <typescript package> [strict]
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);
const [rootArg, lwcArg, tsArg, strict = "", only = "", decorators = ""] =
	process.argv.slice(2);
const ts = createRequire(import.meta.url)(path.resolve(tsArg));
const root = path.resolve(rootArg);
const scan = await core.scanWorkspace([root]);
const ws = new core.SemanticWorkspace();
ws.setModel(scan.model);
for (const f of [...scan.apexFiles, ...scan.lwcFiles, ...scan.sobjectFiles])
	ws.update(f, readFileSync(f, "utf8"));
for (const f of scan.linkFiles.filter((f) => core.namedKindOf(f)))
	ws.update(f, readFileSync(f, "utf8"));
const typings = scan.model.projects.map((p) =>
	core.expandTypings(
		core.generateTypings(
			{
				model: ws.model,
				index: ws.apex,
				sobjects: ws.sobjects,
				lwc: ws.lwc,
				named: ws.named,
			},
			p,
		),
	),
);
const modules = Object.assign({}, ...typings.map((t) => t.modules));
const generated = Object.assign({}, ...typings.map((t) => t.files));
const scripts = scan.lwcFiles.filter((f) => f.endsWith(".js"));

function run(ours, edit = (t) => t) {
	const files = new Map(
		Object.entries(generated).map(([f, t]) => [
			f,
			f.endsWith(".map") ? t : edit(t),
		]),
	);
	if (!ours)
		for (const [name, file] of Object.entries(modules))
			if (name.startsWith("@salesforce/"))
				files.set(file, "declare const x: any;\nexport default x;\n");
	const options = {
		allowJs: true,
		experimentalDecorators: decorators === "legacy",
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
/** Replaces `any` by `unknown` in one kind of place. */
const VARIANTS = {
	current: (t) => t,
	"record fields": (t) =>
		t.replace(/\[field: string\]: any/g, "[field: string]: unknown"),
	"method results": (t) => t.replace(/Promise<any>/g, "Promise<unknown>"),
	"shape fields": (t) =>
		t.replace(/^(\t\w+\??: )any(\[\])*;/gm, "$1unknown$2;"),
	parameters: (t) =>
		t
			.replace(/\?: any \| null/g, "?: unknown")
			.replace(/\?: any \| string \| null/g, "?: unknown"),
};
const without = run(false);
console.log(path.basename(root), ts.version, strict, {
	scripts: scripts.length,
	errorsWithAny: without.size,
	brokenDeclarations: declarationErrors(),
});
const decoratorErrors = (m) =>
	[...m.keys()].filter((k) => / TS12[0-9][0-9] /.test(k)).length;
console.log(
	"  decorator errors, any / ours:",
	decoratorErrors(without),
	decoratorErrors(run(true)),
	decorators || "standard",
);
for (const [name, edit] of Object.entries(VARIANTS)) {
	if (only && only !== name) continue;
	// The same error in the same place, whatever its message says of the types.
	const where = (k) => k.replace(/^(\S+ TS\d+) .*$/, "$1");
	const before = new Set([...without.keys()].map(where));
	const added = [...run(true, edit)].filter(([k]) => !before.has(where(k)));
	const places = Object.values(generated).reduce(
		(a, t) =>
			a +
			(edit(t) === t
				? 0
				: edit(t).split("unknown").length - t.split("unknown").length),
		0,
	);
	console.log(
		`  ${name.padEnd(15)} added ${added.length}`,
		name === "current" ? "" : `(${places} places)`,
	);
	for (const [k, line] of added.slice(0, only ? 30 : 0))
		console.log("     ", k, "\n          ", line);
}

/** Errors inside our own declarations. Any is a defect that would turn types into any. */
function declarationErrors() {
	const files = new Map(Object.entries(generated));
	const options = {
		strict: true,
		noEmit: true,
		skipLibCheck: false,
		target: ts.ScriptTarget.ES2022,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		types: [],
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
		folders.has(d) || o.directoryExists.call(host, d);
	host.getSourceFile = (f, l, ...r) =>
		files.has(f)
			? ts.createSourceFile(f, files.get(f), l, true)
			: o.getSourceFile.call(host, f, l, ...r);
	const program = ts.createProgram(
		[...files.keys()].filter((f) => f.endsWith(".d.ts")),
		options,
		host,
	);
	return ts
		.getPreEmitDiagnostics(program)
		.filter((d) => d.file && files.has(d.file.fileName))
		.map(
			(d) =>
				`${path.basename(d.file.fileName)} TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ").slice(0, 90)}`,
		);
}
