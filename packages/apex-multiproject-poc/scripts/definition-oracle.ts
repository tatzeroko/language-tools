// Second, independent judge of our definitions: Salesforce's own Apex server.
// APEX_LS_TAG=... node definition-oracle.ts <project> <sample> <show> [dotted|overridable]
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { discoverProjects } from "../src/discovery.ts";
import {
	ApexServerInstance,
	apexInitOptions,
	tsServerSpec,
} from "../src/server-host.ts";
import { fetchServer } from "./fetch-server.ts";

const core = createRequire(import.meta.url)("../../core/dist/index.js");
const [rootArg, sampleArg, showArg = "0", mode = "dotted"] =
	process.argv.slice(2);
const root = path.resolve(rootArg);
const scan = await core.scanWorkspace([root]);
const ws = new core.SemanticWorkspace();
ws.setModel(scan.model);
const texts = new Map<string, string>();
for (const f of [...scan.apexFiles, ...scan.sobjectFiles]) {
	const t = readFileSync(f, "utf8");
	texts.set(f, t);
	ws.update(f, t);
}
const text = (f: string) => texts.get(f) ?? readFileSync(f, "utf8");
const line = (f: string, o: number) => text(f).slice(0, o).split("\n").length;
type Case = {
	file: string;
	offset: number;
	name: string;
	ours: string[];
	control?: boolean;
};
const cases: Case[] = [];
for (const file of scan.apexFiles.filter((f: string) => f.endsWith(".cls"))) {
	const t = text(file);
	const r = ws.resolver(file, t);
	for (const token of r.memberAccesses()) {
		const refs = r.resolveToken(token).references;
		if (
			refs.length === 0 ||
			refs.some((x: { kind: string }) => x.kind !== "member")
		)
			continue;
		if (
			mode === "overridable" &&
			!refs.some(
				(x: { owner: unknown; member: { kind: string } }) =>
					x.member.kind === "method" &&
					ws.apex.overrideFamily(x).members.length > 1,
			)
		)
			continue;
		const offset = r.offsetOf(token);
		cases.push({
			file,
			offset,
			name: /^\w+/.exec(t.slice(offset))?.[0] ?? "",
			ours: refs.map(
				(x: { owner: { file: string }; member: { offset: number } }) =>
					`${x.owner.file}:${line(x.owner.file, x.member.offset)}`,
			),
		});
	}
}
let seed = 5;
const random = () => {
	seed = (seed * 1103515245 + 12345) & 0x7fffffff;
	return seed / 0x7fffffff;
};
for (let i = cases.length - 1; i > 0; i--) {
	const j = Math.floor(random() * (i + 1));
	[cases[i], cases[j]] = [cases[j], cases[i]];
}
const ext = fetchServer();
const project =
	discoverProjects(root).find((p) => path.resolve(p.root) === root) ??
	discoverProjects(root)[0];
const server = new ApexServerInstance(
	project,
	tsServerSpec(path.join(ext, "dist", "server.node.js")),
	{ initializationOptions: apexInitOptions(ext) },
);
await server.start();
await server.initializeWorkspace(
	{
		apex: {
			environment: { runtimePlatform: "desktop", serverMode: "development" },
		},
	},
	300000,
);
const opened = new Set<string>();
const ask = async (file: string, offset: number) => {
	const uri = pathToFileURL(file).toString();
	if (!opened.has(file)) {
		opened.add(file);
		server.openFile(file);
		await new Promise((r) => setTimeout(r, 400));
	}
	const before = text(file).slice(0, offset);
	const position = {
		line: before.split("\n").length - 1,
		character: offset - before.lastIndexOf("\n") - 1,
	};
	const answer = (await Promise.race([
		server.connection.sendRequest("textDocument/definition", {
			textDocument: { uri },
			position,
		}),
		new Promise((r) => setTimeout(() => r(null), 20000)),
	])) as
		| Array<{ uri: string; range: { start: { line: number } } }>
		| { uri: string; range: { start: { line: number } } }
		| null;
	return (Array.isArray(answer) ? answer : answer ? [answer] : []).flatMap(
		(l) =>
			l.uri?.startsWith("file:")
				? [`${fileURLToPath(l.uri)}:${l.range.start.line + 1}`]
				: [],
	);
};
const count = {
	candidates: cases.length,
	asked: 0,
	agree: 0,
	sameFileNear: 0,
	differ: 0,
	silent: 0,
};
const notes: string[] = [];
for (const c of cases.slice(0, Number(sampleArg))) {
	count.asked++;
	const theirs = await ask(c.file, c.offset + 1);
	if (theirs.length === 0) {
		count.silent++;
		continue;
	}
	const exact = theirs.some((t) => c.ours.includes(t));
	// They point at annotations or modifiers above the name in some declarations.
	const near = theirs.some((t) =>
		c.ours.some(
			(o) =>
				o.slice(0, o.lastIndexOf(":")) === t.slice(0, t.lastIndexOf(":")) &&
				Math.abs(
					Number(o.slice(o.lastIndexOf(":") + 1)) -
						Number(t.slice(t.lastIndexOf(":") + 1)),
				) <= 3,
		),
	);
	if (exact) count.agree++;
	else if (near) count.sameFileNear++;
	else {
		count.differ++;
		const short = (x: string[]) => x.map((y) => path.basename(y)).join("|");
		if (notes.length < Number(showArg))
			notes.push(
				`${path.basename(c.file)}:${line(c.file, c.offset)} [${c.name}] ours=${short(c.ours)} theirs=${short(theirs)}  ${text(c.file).split("\n")[line(c.file, c.offset) - 1].trim().slice(0, 100)}`,
			);
	}
}
console.log(path.basename(root), mode, count);
for (const n of notes) console.log("  ", n);
await server.stop(2000);
process.exit(0);
