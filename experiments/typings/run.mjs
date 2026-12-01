// Do generated declarations work without a TypeScript plugin, on 5.9, 6.0 and 7.0?
// node run.mjs <work dir> <typescript package dir>...
import { execFileSync, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { scanWorkspace, ApexIndex, generateTypings } = createRequire(
	import.meta.url,
)("../../packages/core/dist/index.js");
const [workDir, ...compilers] = process.argv.slice(2);
const root = path.join(workDir, "mono repo");
rmSync(root, { recursive: true, force: true });
const write = (f, t) => {
	const p = path.join(root, f);
	mkdirSync(path.dirname(p), { recursive: true });
	writeFileSync(p, t);
	return p;
};
const jsconfig = (up) =>
	JSON.stringify({
		extends: `${up}.tatzeroko/tsconfig.json`,
		compilerOptions: {
			checkJs: true,
			noEmit: true,
			strict: true,
			target: "es2022",
			module: "esnext",
			moduleResolution: "bundler",
			allowJs: true,
			skipLibCheck: true,
			types: [],
		},
		include: ["**/*.js"],
	});
write("sfdx-project.json", '{"packageDirectories":[{"path":"app"}]}');
write(
	"managed/sfdx-project.json",
	'{"namespace":"p360","packageDirectories":[{"path":"src","package":"P360"}]}',
);
const ctl = write(
	"app/classes/Ctl.cls",
	`public with sharing class Ctl implements Foo {
	public enum Status { OPEN, DONE }
	public class Row { @AuraEnabled public String name; @AuraEnabled public List<Row> kids { get; set; } @AuraEnabled public Status status; public String hidden; }
	/** Finds rows. */
	@auraenabled(cacheable=true)
	public static List<Row> find(string query, Integer max) { return null; }
	@AuraEnabled public static void ping() {}
}`,
);
write(
	"managed/src/classes/Ctl.cls",
	"public class Ctl { @AuraEnabled public static Integer find(Boolean other) { return 1; } }",
);
write(
	"managed/src/classes/Api.cls",
	"global class Api { @AuraEnabled global static Integer count() { return 1; } @AuraEnabled public static void secret() {} }",
);
write("app/lwc/jsconfig.json", jsconfig("../../"));
write("managed/src/lwc/jsconfig.json", jsconfig("../../"));
const btn = write("app/more/lwc/btn/btn.js", "export const label = 'x';\n");
write("managed/src/lwc/grid/grid.js", "export const rows = 3;\n");
const src = `import find from "@salesforce/apex/Ctl.find";
import ping from "@salesforce/apex/Ctl.ping";
import count from "@salesforce/apex/p360.Api.count";
import { label } from "c/btn";
import { rows } from "p360/grid";
/** @type {string} */ export const ok1 = label;
/** @type {number} */ export const ok2 = rows;
export async function run() {
	const r = await find({ query: "a", max: 1 });
	/** @type {string} */ const n = r[0].kids[0].name;
	/** @type {"OPEN" | "DONE"} */ const s = r[0].status;
	await ping();
	/** @type {number} */ const c = await count();
	return [n, s, c];
}
`;
const main = write("app/lwc/main/main.js", src);
write(
	"managed/src/lwc/inner/inner.js",
	'import find from "@salesforce/apex/Ctl.find";\nexport const p = find({ other: true });\n',
);
const bad = write(
	"app/lwc/bad/bad.js",
	`import find from "@salesforce/apex/Ctl.find";
import secret from "@salesforce/apex/p360.Api.secret";
find({ query: 1, max: 1 });
find({ query: "" , max: 1 }).then((r) => r[0].hidden);
secret();
`,
);

const scan = await scanWorkspace([root]);
const index = new ApexIndex(scan.model);
for (const f of scan.apexFiles) index.update(f, readFileSync(f, "utf8"));
for (const project of scan.model.projects)
	for (const f of generateTypings(
		{
			model: scan.model,
			index,
			lwcFiles: scan.lwcFiles,
			readText: (p) => readFileSync(p, "utf8"),
		},
		project,
	)) {
		mkdirSync(path.dirname(f.path), { recursive: true });
		writeFileSync(f.path, f.content);
	}

const tsc = (pkg, dir) => {
	try {
		execFileSync(
			process.execPath,
			[path.join(pkg, "bin/tsc"), "-p", path.join(root, dir, "jsconfig.json")],
			{ encoding: "utf8" },
		);
		return [];
	} catch (e) {
		return e.stdout
			.split("\n")
			.filter((l) => /error TS/.test(l))
			.map((l) =>
				l.replace(
					/.*?([^/]+\.js|[^/]+\.json)\((\d+),.*?error (TS\d+).*/,
					"$1:$2 $3",
				),
			);
	}
};

const at = (needle, nth = 0) => {
	let i = -1;
	for (let k = 0; k <= nth; k++) i = src.indexOf(needle, i + 1);
	const b = src.slice(0, i).split("\n");
	return { line: b.length - 1, character: b.at(-1).length };
};
const queries = {
	"find → Ctl.cls": at("find({"),
	"label → btn.js": at("label;"),
	"count → Api.cls": at("count()"),
	"member name → ?": at(".name;"),
};
queries["member name → ?"].character += 1;

function rpc(cmd, args, framing) {
	const p = spawn(cmd, args, { cwd: root });
	let buf = Buffer.alloc(0);
	const waiting = new Map();
	let seq = 0;
	p.stderr.resume();
	p.stdout.on("data", (d) => {
		buf = Buffer.concat([buf, d]);
		for (;;) {
			const h = buf.indexOf("\r\n\r\n");
			if (h < 0) return;
			const len = +/Content-Length: (\d+)/i.exec(buf.subarray(0, h))[1];
			if (buf.length < h + 4 + len) return;
			const m = JSON.parse(buf.subarray(h + 4, h + 4 + len));
			buf = buf.subarray(h + 4 + len);
			const id = framing === "lsp" ? m.id : m.request_seq;
			if (m.method && m.id !== undefined)
				send({
					jsonrpc: "2.0",
					id: m.id,
					result:
						m.method === "workspace/configuration"
							? m.params.items.map(() => null)
							: null,
				});
			else waiting.get(id)?.(m);
		}
	});
	const send = (m) => {
		const s = JSON.stringify(m);
		p.stdin.write(
			framing === "lsp"
				? `Content-Length: ${Buffer.byteLength(s)}\r\n\r\n${s}`
				: `${s}\n`,
		);
	};
	const ask = (m, a) =>
		new Promise((ok, no) => {
			const id = ++seq;
			const t = setTimeout(() => no(new Error(`timeout ${m}`)), 20000);
			waiting.set(id, (r) => {
				clearTimeout(t);
				ok(framing === "lsp" ? (r.result ?? r.error) : (r.body ?? r.message));
			});
			send(
				framing === "lsp"
					? { jsonrpc: "2.0", id, method: m, params: a }
					: { seq: id, type: "request", command: m, arguments: a },
			);
		});
	const tell = (m, a) =>
		send(
			framing === "lsp"
				? { jsonrpc: "2.0", method: m, params: a }
				: { seq: ++seq, type: "request", command: m, arguments: a },
		);
	return { ask, tell, kill: () => p.kill() };
}
const show = (f, l, c) => `${path.relative(root, f)}:${l}:${c}`;

async function navigate(pkg) {
	const out = {};
	const server = path.join(pkg, "lib/tsserver.js");
	if (existsSync(server)) {
		const s = rpc(
			process.execPath,
			[server, "--disableAutomaticTypingAcquisition"],
			"ts",
		);
		s.tell("open", { file: main });
		for (const [k, p] of Object.entries(queries)) {
			const r = await s.ask("definition", {
				file: main,
				line: p.line + 1,
				offset: p.character + 1,
			});
			out[k] =
				(Array.isArray(r) ? r : [])
					.map((d) => show(d.file, d.start.line, d.start.offset))
					.join(" | ") || JSON.stringify(r);
		}
		s.kill();
		return { server: "tsserver", ...out };
	}
	const s = rpc(
		process.execPath,
		[path.join(pkg, "bin/tsc"), "--lsp", "--stdio"],
		"lsp",
	);
	const uri = pathToFileURL(main).href;
	await s.ask("initialize", {
		processId: process.pid,
		rootUri: pathToFileURL(root).href,
		capabilities: {},
	});
	s.tell("initialized", {});
	s.tell("textDocument/didOpen", {
		textDocument: { uri, languageId: "javascript", version: 1, text: src },
	});
	for (const [k, position] of Object.entries(queries)) {
		const r = await s.ask("textDocument/definition", {
			textDocument: { uri },
			position,
		});
		const a = Array.isArray(r) ? r : r ? [r] : [];
		out[k] =
			a
				.map((d) =>
					show(
						new URL(d.uri ?? d.targetUri).pathname.replaceAll("%20", " "),
						(d.range ?? d.targetSelectionRange).start.line + 1,
						(d.range ?? d.targetSelectionRange).start.character + 1,
					),
				)
				.join(" | ") || JSON.stringify(r);
	}
	s.kill();
	return { server: "tsc --lsp", ...out };
}
for (const pkg of compilers) {
	console.log(
		"==",
		JSON.parse(readFileSync(path.join(pkg, "package.json"))).version,
		{ app: tsc(pkg, "app/lwc"), managed: tsc(pkg, "managed/src/lwc") },
	);
	console.log(await navigate(pkg).catch((e) => e.message));
}
console.log(
	"expected Ctl.find at",
	readFileSync(ctl, "utf8")
		.split("\n")
		.findIndex((l) => l.includes(" find(")) + 1,
	"| expected type errors only in",
	path.basename(bad),
	"| btn",
	path.basename(btn),
);
