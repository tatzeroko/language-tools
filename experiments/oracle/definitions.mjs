// Compares our definitions with another server's on a seeded sample of member accesses.
// node definitions.mjs <project> <sample> <show> -- <server command...>
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startLsp } from "./lsp.mjs";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);
const split = process.argv.indexOf("--");
const [rootArg, sampleArg, showArg = "0"] = process.argv.slice(2, split);
const command = process.argv.slice(split + 1);
const root = path.resolve(rootArg);
const scan = await core.scanWorkspace([root]);
const ws = new core.SemanticWorkspace();
ws.setModel(scan.model);
const texts = new Map();
for (const f of [...scan.apexFiles, ...scan.lwcFiles, ...scan.sobjectFiles]) {
	const text = readFileSync(f, "utf8");
	texts.set(f, text);
	ws.update(f, text);
}
const text = (f) => texts.get(f) ?? readFileSync(f, "utf8");
const lineOf = (f, offset) => text(f).slice(0, offset).split("\n").length;

const accesses = [];
for (const f of scan.apexFiles.filter((x) => x.endsWith(".cls"))) {
	const resolver = ws.resolver(f, text(f));
	for (const token of resolver.memberAccesses())
		accesses.push([f, resolver.offsetOf(token)]);
}
let seed = 42;
const random = () => {
	seed = (seed * 1103515245 + 12345) & 0x7fffffff;
	return seed / 0x7fffffff;
};
for (let i = accesses.length - 1; i > 0; i--) {
	const j = Math.floor(random() * (i + 1));
	[accesses[i], accesses[j]] = [accesses[j], accesses[i]];
}

const lsp = startLsp(command[0], command.slice(1), root);
await lsp.ask("initialize", {
	processId: null,
	rootUri: pathToFileURL(root).href,
	workspaceFolders: [{ uri: pathToFileURL(root).href, name: "x" }],
	capabilities: { workspace: { configuration: true } },
});
lsp.tell("initialized", {});
const opened = new Set();
const count = {
	agree: 0,
	disagree: 0,
	oursOnly: 0,
	oracleOnly: 0,
	neither: 0,
	oracleError: 0,
};
const samples = { disagree: [], oursOnly: [], oracleOnly: [] };
for (const [f, offset] of accesses.slice(0, +sampleArg)) {
	const uri = pathToFileURL(f).href;
	if (!opened.has(f)) {
		opened.add(f);
		lsp.tell("textDocument/didOpen", {
			textDocument: { uri, languageId: "apex", version: 1, text: text(f) },
		});
	}
	const before = text(f).slice(0, offset);
	const position = {
		line: before.split("\n").length - 1,
		character: offset - before.lastIndexOf("\n") - 1,
	};
	const answer = await lsp.ask("textDocument/definition", {
		textDocument: { uri },
		position,
	});
	if (answer?.error) {
		count.oracleError++;
		continue;
	}
	const theirs = (
		Array.isArray(answer) ? answer : answer ? [answer] : []
	).flatMap((l) => {
		const u = l.uri ?? l.targetUri;
		if (!u?.startsWith("file:")) return [];
		const file = fileURLToPath(u);
		// Declarations outside the project are platform stubs, which we do not have.
		return file.startsWith(`${root}/`)
			? [`${file}:${(l.range ?? l.targetSelectionRange).start.line + 1}`]
			: [];
	});
	const ours = ws
		.definitions(f, text(f), offset)
		.map((s) => `${s.file}:${lineOf(s.file, s.offset)}`);
	const key =
		ours.length && theirs.length
			? ours.some((o) => theirs.includes(o))
				? "agree"
				: "disagree"
			: ours.length
				? "oursOnly"
				: theirs.length
					? "oracleOnly"
					: "neither";
	count[key]++;
	const short = (x) => x.map((y) => y.slice(y.lastIndexOf("/") + 1)).join("|");
	if (samples[key] && samples[key].length < +showArg) {
		const line = text(f).split("\n")[position.line].trim().slice(0, 110);
		const name = /^\w+/.exec(text(f).slice(offset))[0];
		samples[key].push(
			`${path.basename(f)}:${position.line + 1} [${name}] ours=${short(ours)} theirs=${short(theirs)}  ${line}`,
		);
	}
}
console.log(path.basename(root), count);
for (const [k, list] of Object.entries(samples))
	for (const s of list) console.log(`  ${k}: ${s}`);
lsp.child.kill();
process.exit(0);
