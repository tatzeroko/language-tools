// Asks an independent checker for the type of every probed receiver and compares.
// node types.mjs <project copy to modify> <max probes per method> <show> -- <oracle command...>
// The project must be a disposable copy: probes are written into it and removed again.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { check, probeTypes } from "./glade.mjs";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);
const split = process.argv.indexOf("--");
const [rootArg, perMethodArg, showArg = "0"] = process.argv.slice(2, split);
const command = process.argv.slice(split + 1);
const root = path.resolve(rootArg);
const scan = await core.scanWorkspace([root]);
const ws = new core.SemanticWorkspace();
ws.setModel(scan.model);
const texts = new Map();
for (const f of [...scan.apexFiles, ...scan.lwcFiles, ...scan.sobjectFiles]) {
	texts.set(f, readFileSync(f, "utf8"));
	ws.update(f, texts.get(f));
}

/** Offset of the statement containing `offset`, or -1 if a probe cannot go there. */
function statementStart(r, offset) {
	const { tokens: t, pairs } = r;
	let i = 0;
	while (i < t.count && t.start[i] < offset) i++;
	let prev = -1;
	for (i--; i >= 0; i--) {
		const k = t.kind[i];
		if (
			k === 41 ||
			k === 93 ||
			(k === 125 && pairs[i] >= 0 && isInitializer(t, pairs[i]))
		) {
			i = pairs[i];
			if (i < 0) return -1;
			prev = i;
			continue;
		}
		if (k === 91) return -1; // Inside SOQL or an index.
		if (k === 40) {
			if (["for", "catch", "when", "switch"].includes(word(t, i - 1)))
				return -1;
			prev = i;
			continue;
		}
		if (k === 123 && isInitializer(t, i)) {
			prev = i;
			continue;
		}
		if (k === 59 || k === 123 || k === 125) break;
		prev = i;
	}
	if (prev < 0 || i < 0) return -1;
	if (
		/^(else|catch|finally|while|when|case|get|set|static|public|private|protected|global|final|super|this)$/.test(
			word(t, prev),
		) &&
		!/^this$/.test(word(t, prev))
	)
		return -1;
	return t.start[prev];
}
const word = (t, i) =>
	i >= 0 && t.kind[i] === 1
		? t.text.slice(t.start[i], t.end[i]).toLowerCase()
		: "";
function isInitializer(t, open) {
	const k = t.kind[open - 1];
	if (k === 62 || k === 93) return true;
	if (k !== 1) return false;
	let i = open - 1;
	while (t.kind[i - 1] === 46) i -= 2;
	return word(t, i - 1) === "new";
}

const probes = [];
const edits = new Map();
for (const [f, text] of texts) {
	if (!f.endsWith(".cls")) continue;
	const r = ws.resolver(f, text);
	const perMethod = new Map();
	const seen = new Set();
	for (const token of r.memberAccesses()) {
		const { value, start, end } = r.receiverOf(token);
		if (start < 0 || value?.isType) continue;
		const source = text.slice(start, end);
		if (
			source.includes("\n") ||
			source.length > 200 ||
			/^(this|super)$/i.test(source)
		)
			continue;
		const types = ws.apex
			.typesIn(f)
			.filter(({ type }) => type.offset <= start && start < type.end)
			.sort((a, b) => b.type.offset - a.type.offset);
		const member = types[0]?.type.members
			.filter((m) => m.offset < start)
			.sort((a, b) => b.offset - a.offset)[0];
		if (!member || member.kind !== "method") continue;
		// An untyped plain name is probably a class; probing it would only add noise.
		if (!value && /^[\w.]+$/.test(source)) continue;
		const at = statementStart(r, start);
		if (at < member.offset) continue;
		const key = `${f}:${member.offset}`;
		const n = perMethod.get(key) ?? 0;
		if (n >= +perMethodArg || seen.has(`${at}:${source}`)) continue;
		perMethod.set(key, n + 1);
		seen.add(`${at}:${source}`);
		const name = `tz${probes.length}`;
		probes.push({
			name,
			f,
			start,
			source,
			ours: value && canonical(value.use),
		});
		if (!edits.has(f)) edits.set(f, []);
		edits.get(f).push([at, `TzProbe ${name} = ${source}; `, key]);
	}
}
/** Qualifies workspace types, so `Row` inside `Svc` equals the checker's `Svc.Row`. */
function canonical({ type, file }) {
	return type.replace(/[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/g, (name) => {
		const found = ws.apex.resolveType(name, file);
		return found.length === 1
			? [found[0].type.outer, found[0].type.name].filter(Boolean).join(".")
			: name;
	});
}
/** One spelling per type: no spaces, system prefixes, own namespace or `X[]`. */
const namespaces = scan.model.projects.map((p) => p.namespace).filter(Boolean);
function normal(type) {
	if (!type) return type;
	let out = type.replace(/\s+/g, "").replace(/\b(system|schema)\./gi, "");
	for (const n of namespaces)
		out = out.replace(new RegExp(`\\b${n}__(?=\\w+__)`, "gi"), "");
	for (let before = ""; before !== out; ) {
		before = out;
		out = out.replace(
			/([\w.]+(?:<[^<>]*(?:<[^<>]*>[^<>]*)*>)?)\[\]/g,
			"List<$1>",
		);
	}
	return out.toLowerCase();
}

const baseline = check(command, root).length;
const unit = scan.model.unitOf(scan.apexFiles[0]);
const marker = path.join(
	path.dirname(scan.apexFiles.find((f) => f.endsWith(".cls"))),
	"TzProbe.cls",
);
// Checkers cap their output, so probes go in batches.
const BATCH = 400;
const diagnostics = [];
const all = [...edits].flatMap(([f, list]) => list.map((e) => [f, ...e]));
const rounds = [];
for (const [f, at, insert, key] of all) {
	// One probe per method and round keeps a failing one from hiding others.
	let round = rounds.find((r) => r.size < BATCH && !r.methods.has(key));
	if (!round) {
		round = { size: 0, list: [], methods: new Set() };
		rounds.push(round);
	}
	round.size++;
	round.methods.add(key);
	round.list.push([f, at, insert]);
}
try {
	writeFileSync(marker, "public class TzProbe {}\n");
	writeFileSync(
		`${marker}-meta.xml`,
		'<?xml version="1.0"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>',
	);
	for (const { list } of rounds) {
		const files = new Map();
		for (const [f, at, insert] of list) {
			if (!files.has(f)) files.set(f, []);
			files.get(f).push([at, insert]);
		}
		for (const [f, l] of files) {
			let text = texts.get(f);
			for (const [at, insert] of l.sort((a, b) => b[0] - a[0]))
				text = text.slice(0, at) + insert + text.slice(at);
			writeFileSync(f, text);
		}
		diagnostics.push(...check(command, root));
		for (const f of files.keys()) writeFileSync(f, texts.get(f));
	}
} finally {
	for (const f of edits.keys()) writeFileSync(f, texts.get(f));
	rmSync(marker, { force: true });
	rmSync(`${marker}-meta.xml`, { force: true });
}
const theirs = probeTypes(diagnostics);
const other = new Map();
for (const { message } of diagnostics) {
	const m = /"(tz\d+)"/.exec(message ?? "");
	if (m && !theirs.has(m[1])) other.set(m[1], message);
}
const silent = new Map();
for (const p of probes) {
	if (theirs.has(p.name)) continue;
	const key = other.has(p.name)
		? `error: ${other
				.get(p.name)
				.replace(/"[^"]*"/g, "*")
				.slice(0, 60)}`
		: `silent, ours=${p.ours ? (/^[A-Za-z]+$/.test(p.ours) && ws.apex.resolveType(p.ours, p.f).length ? "workspace class" : ws.sobjects.object(p.ours, p.f) ? "sobject" : p.ours.slice(0, 40)) : "unknown"}`;
	const e = silent.get(key) ?? {
		n: 0,
		example: `${path.basename(p.f)}:${texts.get(p.f).slice(0, p.start).split("\n").length} ${p.source.slice(0, 60)}`,
	};
	e.n++;
	silent.set(key, e);
}
const count = {
	probes: probes.length,
	answered: theirs.size,
	agree: 0,
	wrong: 0,
	missing: 0,
};
const missing = new Map();
const wrong = [];
for (const p of probes) {
	const t = theirs.get(p.name);
	if (t === undefined) continue;
	if (!p.ours) {
		count.missing++;
		const shape = `${t}`;
		const e = missing.get(shape) ?? {
			n: 0,
			example: `${path.basename(p.f)} ${p.source.slice(0, 80)}`,
		};
		e.n++;
		missing.set(shape, e);
	} else if (normal(p.ours) === normal(t)) count.agree++;
	else {
		count.wrong++;
		wrong.push(
			`${path.basename(p.f)}:${texts.get(p.f).slice(0, p.start).split("\n").length} ours=${p.ours} theirs=${t}  ${p.source.slice(0, 90)}`,
		);
	}
}
console.log(path.basename(root), {
	baseline,
	...count,
	unit: unit?.packageName,
});
for (const w of wrong.slice(0, +showArg)) console.log("  wrong", w);
for (const [t, e] of [...missing]
	.sort((a, b) => b[1].n - a[1].n)
	.slice(0, +showArg))
	console.log(`  missing ${e.n}x ${t}   e.g. ${e.example}`);
for (const [t, e] of [...silent]
	.sort((a, b) => b[1].n - a[1].n)
	.slice(0, +showArg))
	console.log(`  unanswered ${e.n}x ${t}   e.g. ${e.example}`);
