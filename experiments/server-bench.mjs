// node server-bench.mjs <project> <ms to wait>: real server over LSP on a project.
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(process.argv[2]);
const server = path.resolve(
	import.meta.dirname,
	"../packages/language-server/bin/server.js",
);
const p = spawn(process.execPath, [server, "--stdio"]);
let buf = Buffer.alloc(0);
let seq = 0;
const waiting = new Map();
const send = (m) => {
	const s = JSON.stringify({ jsonrpc: "2.0", ...m });
	p.stdin.write(`Content-Length: ${Buffer.byteLength(s)}\r\n\r\n${s}`);
};
const ask = (method, params) =>
	new Promise((ok) => {
		const id = ++seq;
		waiting.set(id, ok);
		send({ id, method, params });
	});
const t0 = performance.now();
let typings;
const ready = new Promise((ok) => {
	typings = ok;
});
p.stdout.on("data", (d) => {
	buf = Buffer.concat([buf, d]);
	for (;;) {
		const h = buf.indexOf("\r\n\r\n");
		if (h < 0) return;
		const n = +/Content-Length: (\d+)/i.exec(buf.subarray(0, h))[1];
		if (buf.length < h + 4 + n) return;
		const m = JSON.parse(buf.subarray(h + 4, h + 4 + n));
		buf = buf.subarray(h + 4 + n);
		if (m.method === "tatzeroko/typings")
			typings({
				ms: Math.round(performance.now() - t0),
				payloadKB: n >> 10,
				modules: m.params.projects.map((x) => Object.keys(x.modules).length),
			});
		else if (waiting.has(m.id) && !m.method) waiting.get(m.id)(m.result);
	}
});
const before = execFileSync("git", [
	"-C",
	root,
	"status",
	"--short",
	"--ignored",
]).toString();
await ask("initialize", {
	processId: process.pid,
	capabilities: {},
	workspaceFolders: [{ uri: pathToFileURL(root).href, name: "x" }],
	initializationOptions: { crossProjectApex: true },
});
send({ method: "initialized", params: {} });
console.log("ready", await ready);
await new Promise((r) => setTimeout(r, +process.argv[3] || 3000));
console.log(
	"rssMB",
	Math.round(+execFileSync("ps", ["-o", "rss=", "-p", String(p.pid)]) / 1024),
);
for (const spec of process.argv.slice(4)) {
	const [file, needle] = spec.split("::");
	const full = path.join(root, file);
	const text = readFileSync(full, "utf8");
	const i = text.indexOf(needle);
	const lines = text.slice(0, i).split("\n");
	const uri = pathToFileURL(full).href;
	send({
		method: "textDocument/didOpen",
		params: { textDocument: { uri, languageId: "x", version: 1, text } },
	});
	const position = {
		line: lines.length - 1,
		character: lines.at(-1).length + 1,
	};
	const t = performance.now();
	const refs = await ask("textDocument/references", {
		textDocument: { uri },
		position,
		context: { includeDeclaration: false },
	});
	console.log(
		needle,
		"refs",
		refs?.length,
		`${Math.round(performance.now() - t)}ms`,
		refs
			?.slice(0, 2)
			.map((r) => `${r.uri.split("/").pop()}:${r.range.start.line + 1}`),
	);
}
console.log(
	"workspace changed on disk:",
	execFileSync("git", [
		"-C",
		root,
		"status",
		"--short",
		"--ignored",
	]).toString() !== before,
);
p.kill();
