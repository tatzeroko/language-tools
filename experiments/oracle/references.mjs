// Renames one declaration at a time and asks a checker which methods stop compiling.
// node references.mjs <disposable project copy> <targets> <show> -- <oracle command...>
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { check } from "./glade.mjs";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);
const split = process.argv.indexOf("--");
const [rootArg, targetArg, showArg = "0"] = process.argv.slice(2, split);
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
const lineOf = (f, o) => texts.get(f).slice(0, o).split("\n").length;
/** Innermost member containing a line, as the checker would blame it. */
function memberAt(f, line) {
	let best;
	for (const { type } of ws.apex.typesIn(f))
		for (const m of type.members)
			if (lineOf(f, m.offset) <= line && (!best || m.offset > best.offset))
				best = m;
	return best
		? `${path.relative(root, f)}#${best.name}@${lineOf(f, best.offset)}`
		: `${path.relative(root, f)}#`;
}

// Overridable members break callers and overriders alike, so they are left out.
const overridden = new Set();
for (const f of ws.apex.paths())
	for (const { type } of ws.apex.typesIn(f))
		for (const s of type.superTypes)
			for (const r of ws.apex.resolveType(s, f))
				for (const m of r.type.members)
					overridden.add(`${m.name.toLowerCase()}`);
const targets = [];
for (const f of ws.apex.paths()) {
	if (!f.endsWith(".cls")) continue;
	for (const { type } of ws.apex.typesIn(f)) {
		if (type.kind !== "class") continue;
		const byName = new Map();
		for (const m of type.members) {
			if (!["method", "field", "property"].includes(m.kind)) continue;
			const key = m.name.toLowerCase();
			byName.set(key, [...(byName.get(key) ?? []), m]);
		}
		for (const [key, members] of byName) {
			if (
				overridden.has(key) ||
				members.some(
					(m) =>
						m.modifiers.some((x) => /virtual|abstract|override/.test(x)) ||
						m.annotations.some((a) =>
							/istest|testsetup|future|invocable|http|remoteaction/i.test(
								a.name,
							),
						),
				)
			)
				continue;
			if (members[0].modifiers.includes("testmethod")) continue;
			targets.push({ f, type, members });
		}
	}
}
let seed = 11;
const random = () => {
	seed = (seed * 1103515245 + 12345) & 0x7fffffff;
	return seed / 0x7fffffff;
};
for (let i = targets.length - 1; i > 0; i--) {
	const j = Math.floor(random() * (i + 1));
	[targets[i], targets[j]] = [targets[j], targets[i]];
}
const id = (d) => `${d.file}:${d.line}:${d.column}:${d.code}:${d.message}`;
const baseline = new Set(
	check(command, root)
		.filter((d) => d.severity === "error")
		.map(id),
);
const count = {
	targets: 0,
	capped: 0,
	both: 0,
	checkerBlind: 0,
	falsePositive: 0,
	interfaceRule: 0,
	oracleOnly: 0,
};
const notes = [];
for (const { f, type, members } of targets.slice(0, +targetArg)) {
	const text = texts.get(f);
	const name = members[0].name;
	const spans = await ws.references(
		f,
		text,
		members[0].offset,
		async (x) => texts.get(x) ?? readFileSync(x, "utf8"),
	);
	const ours = new Set(
		spans
			.filter((s) => /\.(cls|trigger)$/.test(s.file))
			.map((s) => memberAt(s.file, lineOf(s.file, s.offset))),
	);
	let mutated = text;
	for (const m of [...members].sort((a, b) => b.offset - a.offset))
		mutated = `${mutated.slice(0, m.offset)}${name}Zz${mutated.slice(m.offset + name.length)}`;
	let diagnostics;
	try {
		writeFileSync(f, mutated);
		diagnostics = check(command, root);
	} finally {
		writeFileSync(f, text);
	}
	const broken = diagnostics.filter(
		(d) =>
			d.severity === "error" &&
			!baseline.has(id(d)) &&
			d.line &&
			/\.(cls|trigger)$/.test(d.file ?? ""),
	);
	if (diagnostics.length >= 490) {
		count.capped++;
		continue;
	}
	const theirs = new Set(
		broken.map((d) => memberAt(path.join(root, d.file), d.line)),
	);
	count.targets++;
	const oursOnly = [];
	for (const o of ours) {
		if (theirs.has(o)) count.both++;
		else oursOnly.push(o);
	}
	for (const t of theirs)
		if (!ours.has(t)) {
			const message = broken.find(
				(d) => memberAt(path.join(root, d.file), d.line) === t,
			).message;
			if (/must implement/.test(message)) {
				count.interfaceRule++;
				continue;
			}
			count.oracleOnly++;
			if (notes.length < +showArg)
				notes.push(
					`oracle only ${type.name}.${name}  ${t}  ${broken.find((d) => memberAt(path.join(root, d.file), d.line) === t).message.slice(0, 120)}`,
				);
		}
	// Control: make each unconfirmed use itself wrong. Silence means the checker
	// does not look there; a complaint means our claim should have shown up.
	for (const o of oursOnly) {
		const uses = spans.filter(
			(s) => memberAt(s.file, lineOf(s.file, s.offset)) === o,
		);
		const file = uses[0].file;
		let edited = texts.get(file);
		for (const u of [...uses].sort((a, b) => b.offset - a.offset))
			edited = `${edited.slice(0, u.offset)}${name}Zz${edited.slice(u.offset + u.length)}`;
		let seen;
		try {
			writeFileSync(file, edited);
			seen = check(command, root);
		} finally {
			writeFileSync(file, texts.get(file));
		}
		const complained = seen.some(
			(d) =>
				d.severity === "error" &&
				!baseline.has(id(d)) &&
				memberAt(path.join(root, d.file ?? ""), d.line) === o,
		);
		if (!complained) count.checkerBlind++;
		else {
			count.falsePositive++;
			if (notes.length < +showArg)
				notes.push(
					`FALSE POSITIVE? ${type.name}.${name}  ${o}  line ${lineOf(file, uses[0].offset)}`,
				);
		}
	}
}
console.log(path.basename(root), { candidates: targets.length, ...count });
for (const n of notes) console.log("  ", n);
