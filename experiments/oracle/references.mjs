// Renames one declaration, or one whole override family, and asks a checker which
// methods stop compiling. Compares with our references.
// node references.mjs <disposable project copy> <targets> <show> <family|single> -- <oracle command...>
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { check } from "./glade.mjs";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);
const split = process.argv.indexOf("--");
const [rootArg, targetArg, showArg = "0", mode = "single"] = process.argv.slice(
	2,
	split,
);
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
const read = async (f) => texts.get(f) ?? readFileSync(f, "utf8");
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

const PLATFORM = /istest|testsetup|future|invocable|http|remoteaction/i;
const targets = [];
const taken = new Set();
for (const f of ws.apex.paths()) {
	if (!f.endsWith(".cls")) continue;
	for (const owner of ws.apex.typesIn(f))
		for (const member of owner.type.members) {
			if (
				!["method", "field", "property"].includes(member.kind) ||
				taken.has(member)
			)
				continue;
			if (
				member.modifiers.includes("testmethod") ||
				member.annotations.some((a) => PLATFORM.test(a.name))
			)
				continue;
			const family = ws.apex.overrideFamily({ owner, member });
			// A platform type may demand the name, and then renaming proves nothing.
			if (!family.complete) continue;
			const isFamily = family.members.length > 1;
			if (isFamily !== (mode === "family")) continue;
			for (const m of family.members) taken.add(m.member);
			targets.push(family.members);
		}
}
let seed = 23;
const random = () => {
	seed = (seed * 1103515245 + 12345) & 0x7fffffff;
	return seed / 0x7fffffff;
};
for (let i = targets.length - 1; i > 0; i--) {
	const j = Math.floor(random() * (i + 1));
	[targets[i], targets[j]] = [targets[j], targets[i]];
}

function withEdits(edits, run) {
	const byFile = new Map();
	for (const e of edits) byFile.set(e.file, [...(byFile.get(e.file) ?? []), e]);
	try {
		for (const [f, list] of byFile) {
			let t = texts.get(f);
			for (const e of list.sort((a, b) => b.offset - a.offset))
				t = `${t.slice(0, e.offset)}${e.name}Zz${t.slice(e.offset + e.name.length)}`;
			writeFileSync(f, t);
		}
		return run();
	} finally {
		for (const f of byFile.keys()) writeFileSync(f, texts.get(f));
	}
}
const id = (d) => `${d.file}:${d.code}:${d.message}`;
const errors = () => check(command, root).filter((d) => d.severity === "error");
const baseline = new Set(errors().map(id));
const count = {
	candidates: targets.length,
	targets: 0,
	capped: 0,
	confirmed: 0,
	confirmedUncertain: 0,
	checkerBlind: 0,
	unconfirmed: 0,
	missedButUndecided: 0,
	missed: 0,
	otherRule: 0,
};
const notes = [];
const unconfirmed = [];
/** Places neither confirmed nor refuted: [kind, file:offset, certain, source line]. */
const unproven = [];
for (const members of targets.slice(0, +targetArg)) {
	const name = members[0].member.name;
	const ours = new Map();
	const undecided = new Set();
	for (const { owner, member } of members) {
		const report = await ws.references(
			owner.file,
			texts.get(owner.file),
			member.offset,
			read,
		);
		for (const r of report.references) {
			if (!/\.(cls|trigger)$/.test(r.file)) continue;
			const at = memberAt(r.file, lineOf(r.file, r.offset));
			const known = ours.get(at) ?? { certain: false, spans: [] };
			known.certain ||= r.certain;
			if (!known.spans.some((s) => s.file === r.file && s.offset === r.offset))
				known.spans.push(r);
			ours.set(at, known);
		}
		for (const u of report.undecided)
			undecided.add(memberAt(u.file, lineOf(u.file, u.offset)));
	}
	const found = withEdits(
		members.map(({ owner, member }) => ({
			file: owner.file,
			offset: member.offset,
			name: member.name,
		})),
		errors,
	);
	if (found.length >= 490) {
		count.capped++;
		continue;
	}
	count.targets++;
	const broken = found.filter(
		(d) =>
			!baseline.has(id(d)) && d.line && /\.(cls|trigger)$/.test(d.file ?? ""),
	);
	const theirs = new Map(
		broken.map((d) => [memberAt(path.join(root, d.file), d.line), d.message]),
	);
	for (const [at, use] of ours) {
		if (!theirs.has(at))
			unconfirmed.push({ name, at, spans: use.spans, certain: use.certain });
		else if (use.certain) count.confirmed++;
		else count.confirmedUncertain++;
	}
	for (const [at, message] of theirs) {
		if (ours.has(at)) continue;
		if (/must implement|does not override|override/i.test(message))
			count.otherRule++;
		else if (undecided.has(at)) count.missedButUndecided++;
		else {
			count.missed++;
			if (notes.length < +showArg)
				notes.push(
					`MISSED ${members[0].owner.type.name}.${name}  ${at}  ${message.slice(0, 140)}`,
				);
		}
	}
}
// Control: make unconfirmed uses themselves wrong. Silence means the checker does not
// look there. Only one per method in a round, because it reports one kind per method.
let pending = unconfirmed;
while (pending.length > 0) {
	const methods = new Set();
	const round = [];
	const rest = [];
	for (const u of pending) {
		if (round.length < 150 && !methods.has(u.at)) {
			methods.add(u.at);
			round.push(u);
		} else rest.push(u);
	}
	const seen = withEdits(
		round.flatMap((u) =>
			u.spans.map((s) => ({
				file: s.file,
				offset: s.offset,
				name: texts.get(s.file).slice(s.offset, s.offset + s.length),
			})),
		),
		errors,
	);
	const blamed = new Set(
		seen
			.filter((d) => !baseline.has(id(d)) && d.line)
			.map((d) => memberAt(path.join(root, d.file), d.line)),
	);
	for (const u of round) {
		for (const x of u.spans)
			unproven.push([
				blamed.has(u.at) ? "unconfirmed" : "blind",
				`${x.file}:${x.offset}`,
				u.certain,
				texts
					.get(x.file)
					.split("\n")
					[lineOf(x.file, x.offset) - 1].trim()
					.slice(0, 90),
			]);
		if (!blamed.has(u.at)) count.checkerBlind++;
		else {
			count.unconfirmed++;
			const s = u.spans[0];
			const line = texts
				.get(s.file)
				.split("\n")
				[lineOf(s.file, s.offset) - 1].trim();
			const qualified = /[.]\s*$/.test(
				texts.get(s.file).slice(Math.max(0, s.offset - 3), s.offset),
			);
			count[qualified ? "unconfirmedQualified" : "unconfirmedBare"] =
				(count[qualified ? "unconfirmedQualified" : "unconfirmedBare"] ?? 0) +
				1;
			if (qualified && notes.length < +showArg)
				notes.push(
					`UNCONFIRMED${u.certain ? "" : " (uncertain)"} ${u.name}  ${path.basename(s.file)}:${lineOf(s.file, s.offset)}  ${line.slice(0, 100)}`,
				);
		}
	}
	pending = rest;
}
if (process.env.UNCONFIRMED)
	writeFileSync(process.env.UNCONFIRMED, JSON.stringify(unproven));
console.log(path.basename(root), mode, count);
for (const n of notes) console.log("  ", n);
