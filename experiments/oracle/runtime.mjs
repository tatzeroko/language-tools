// Checks definitions against what actually runs: a traced test run reports every
// statement and the method each call entered. Sources are not changed.
// node runtime.mjs <project copy> <max test classes> <show> <trace file in a writable place> -- <oracle command...>
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);
const split = process.argv.indexOf("--");
const [rootArg, maxArg, showArg, traceFile] = process.argv.slice(2, split);
const [bin, ...args] = process.argv.slice(split + 1);
const root = path.resolve(rootArg);
const scan = await core.scanWorkspace([root]);
const ws = new core.SemanticWorkspace();
ws.setModel(scan.model);
const texts = new Map();
for (const f of [...scan.apexFiles, ...scan.sobjectFiles]) {
	texts.set(f, readFileSync(f, "utf8"));
	ws.update(f, texts.get(f));
}
const resolvers = new Map();
const resolver = (f) => {
	if (!resolvers.has(f)) resolvers.set(f, ws.resolver(f, texts.get(f)));
	return resolvers.get(f);
};
const position = (f, offset) => {
	const before = texts.get(f).slice(0, offset);
	return `${f}:${before.split("\n").length}`;
};
/** Declared members by file and line, and the methods of a file. */
const declared = new Map();
for (const f of ws.apex.paths())
	for (const owner of ws.apex.typesIn(f))
		for (const member of owner.type.members)
			if (member.kind === "method") {
				const key = `${f}\0${member.name.toLowerCase()}`;
				declared.set(key, [...(declared.get(key) ?? []), { owner, member }]);
			}
function offsetAt(file, line, column) {
	const text = texts.get(file) ?? "";
	let at = 0;
	for (let i = 1; i < line; i++) {
		at = text.indexOf("\n", at) + 1;
		if (at === 0) return -1;
	}
	return at + column - 1;
}
/** The declaration whose header starts at a reported line and column. */
function entered(file, name, line, column) {
	const offset = offsetAt(file, line, column);
	// The tool points at the start of the declaration, the name follows it.
	return (declared.get(`${file}\0${name}`) ?? [])
		.filter(({ member }) => member.offset >= offset)
		.sort((a, b) => a.member.offset - b.member.offset)[0];
}
/** Offsets of calls of a name within the statement at an offset. */
function callsIn(file, start, name) {
	const { tokens: t, pairs } = resolver(file);
	let i = 0;
	let high = t.count;
	while (i < high) {
		const mid = (i + high) >> 1;
		if (t.start[mid] < start) i = mid + 1;
		else high = mid;
	}
	const out = [];
	let depth = 0;
	for (; i < t.count; i++) {
		const k = t.kind[i];
		if (k === 40 || k === 91) depth++;
		else if (k === 41 || k === 93) depth--;
		else if (k === 59 && depth === 0) break;
		else if (k === 123 && depth === 0) {
			// Initialiser braces belong to the statement, blocks do not.
			const before = t.kind[i - 1];
			if (before === 62 || before === 93) continue;
			break;
		}
		if (
			k === 1 &&
			t.kind[i + 1] === 40 &&
			t.text.slice(t.start[i], t.end[i]).toLowerCase() === name &&
			pairs[i + 1] > 0
		)
			out.push(i);
	}
	return out;
}
const count = {
	classes: 0,
	calls: 0,
	distinctSites: 0,
	agree: 0,
	agreeOneOf: 0,
	dispatched: 0,
	uncertainAgree: 0,
	wrong: 0,
	unresolved: 0,
	noSite: 0,
};
const sites = new Set();
const notes = new Map();
/** Judged call sites as `file:offset`, with the verdict. */
const verified = new Map();
const note = (kind, text) => {
	const e = notes.get(text) ?? { kind, n: 0 };
	e.n++;
	notes.set(text, e);
};
function judge(caller, statement, target, name) {
	const tokens = callsIn(caller, statement, name);
	if (tokens.length === 0) {
		count.noSite++;
		return;
	}
	const r = resolver(caller);
	const site = `${caller}:${r.offsetOf(tokens[0])}:${target.member.offset}`;
	if (sites.has(site)) return;
	sites.add(site);
	count.distinctSites++;
	let best = "unresolved";
	for (const token of tokens) {
		const refs = r
			.resolveToken(token)
			.references.filter((x) => x.kind === "member");
		if (refs.length === 0) continue;
		const direct = refs.some((x) => x.member === target.member);
		const dispatched = refs.some(
			(x) =>
				ws.apex
					.overrideFamily(x)
					.members.some((m) => m.member === target.member) &&
				ws.apex.isSubtype(target.owner, x.owner) === true,
		);
		const verdict = direct
			? refs.length === 1
				? "agree"
				: "uncertainAgree"
			: dispatched
				? "dispatched"
				: "wrong";
		const order = [
			"unresolved",
			"wrong",
			"uncertainAgree",
			"dispatched",
			"agree",
		];
		if (order.indexOf(verdict) > order.indexOf(best)) best = verdict;
	}
	for (const token of tokens)
		verified.set(
			`${caller}:${r.offsetOf(token)}`,
			tokens.length > 1 ? `${best}, one of ${tokens.length}` : best,
		);
	if (best === "agree" && tokens.length > 1) count.agreeOneOf++;
	else count[best]++;
	if (best === "wrong" || best === "unresolved") {
		const at = r.offsetOf(tokens[0]);
		const refs = r
			.resolveToken(tokens[0])
			.references.map((x) =>
				x.member
					? `${x.owner.type.name}.${x.member.name}(${x.member.params.map((p) => p.type)})`
					: x.kind,
			);
		note(
			best,
			`${best.toUpperCase()} ${path.basename(position(caller, at))} ran ${target.owner.type.name}.${target.member.name}(${target.member.params.map((p) => p.type)}) ours=${refs.slice(0, 3)}  ${texts.get(caller).split("\n")[texts.get(caller).slice(0, at).split("\n").length - 1].trim().slice(0, 95)}`,
		);
	}
}
const tests = [...scan.apexFiles].filter(
	(f) =>
		f.endsWith(".cls") &&
		/@istest/i.test(texts.get(f)) &&
		ws.apex.typesIn(f)[0]?.type.annotations.some((a) => /istest/i.test(a.name)),
);
for (const test of tests.slice(0, +maxArg)) {
	rmSync(traceFile, { force: true });
	try {
		execFileSync(
			bin,
			[
				...args,
				"test",
				"--project",
				root,
				"--no-serve",
				"--class",
				path.basename(test, ".cls"),
				"--no-parallel-methods",
				"--json",
				"--quiet",
				"--trace",
				traceFile,
			],
			{ stdio: ["ignore", "ignore", "ignore"], timeout: 120000 },
		);
	} catch {}
	if (!existsSync(traceFile)) continue;
	let events;
	try {
		events = JSON.parse(readFileSync(traceFile, "utf8")).traceEvents;
	} catch {
		continue;
	}
	if (!events) continue;
	count.classes++;
	const stacks = new Map();
	for (const e of events) {
		const stack = stacks.get(e.tid) ?? [];
		stacks.set(e.tid, stack);
		if (e.cat === "apex.statement") {
			const top = stack.at(-1);
			if (top) top.statement = offsetAt(top.file, e.args.line, e.args.column);
		} else if (e.cat === "apex.method" && e.ph === "i") {
			const name = e.name.split(".").at(-1).toLowerCase();
			const file = e.args.file;
			const target = file && entered(file, name, e.args.line, e.args.column);
			const caller = stack.at(-1);
			stack.push({ file, name: e.name, statement: undefined });
			if (
				!target ||
				!caller?.file ||
				caller.statement === undefined ||
				caller.statement < 0 ||
				!texts.has(caller.file)
			)
				continue;
			count.calls++;
			judge(caller.file, caller.statement, target, name);
		} else if (e.cat === "apex.method" && e.ph === "X") {
			const i = stack.findLastIndex((f) => f.name === e.name);
			if (i >= 0) stack.length = i;
		}
	}
}
rmSync(traceFile, { force: true });
if (process.env.SITES)
	writeFileSync(process.env.SITES, JSON.stringify([...verified]));
console.log(path.basename(root), count);
for (const [t, _e] of [...notes]
	.sort((a, b) =>
		a[1].kind === b[1].kind ? b[1].n - a[1].n : a[1].kind === "wrong" ? -1 : 1,
	)
	.slice(0, +showArg))
	console.log(`   ${t}`);
