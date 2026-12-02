// Every release-comparison probe candidate, answered by core directly (no
// editor). Separates the engine's answers from the editor integration's.
// node experiments/oracle/probes-core.mjs <workspace folder> [kind,kind]
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import {
	findProjects,
	projectCandidates,
} from "../release-compare/lib/probes.mjs";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);

const root = path.resolve(process.argv[2]);
const only = process.argv[3]?.split(",");
const scan = await core.scanWorkspace([root]);
const ws = new core.SemanticWorkspace();
ws.setModel(scan.model);
const texts = new Map();
const read = (f) => {
	if (!texts.has(f)) texts.set(f, readFileSync(f, "utf8"));
	return texts.get(f);
};
for (const f of [
	...scan.apexFiles,
	...scan.lwcFiles,
	...scan.sobjectFiles,
	...scan.linkFiles,
	...(scan.namedFiles ?? []),
])
	ws.update(f, read(f));

const lineOf = (text, offset) => text.slice(0, offset).split("\n").length - 1;
const offsetOf = (text, { line, character }) => {
	let at = 0;
	for (let i = 0; i < line; i++) at = text.indexOf("\n", at) + 1;
	return at + character;
};
const tally = {};
const samples = {};
for (const p of findProjects(root).flatMap((project) =>
	projectCandidates(project, root),
)) {
	if (only && !only.includes(p.kind)) continue;
	const file = path.join(root, p.file);
	const text = read(file);
	const found = ws.definitions(file, text, offsetOf(text, p.position));
	const locs = found.map((d) => {
		const t = read(d.file);
		return {
			file: path.relative(root, d.file).split(path.sep).join("/"),
			start: lineOf(t, d.offset),
			end: lineOf(t, d.offset + d.length),
		};
	});
	const e = p.expected;
	const verdict = !locs.length
		? "missing"
		: locs.some((l) =>
					e.folder
						? l.file.startsWith(`${e.folder}/`)
						: e.files
							? e.files.includes(l.file)
							: l.file === e.file &&
								(!e.lines.length ||
									e.lines.some((x) => x >= l.start && x <= l.end)),
				)
			? "correct"
			: "wrong";
	tally[p.kind] ??= { correct: 0, wrong: 0, missing: 0 };
	tally[p.kind][verdict]++;
	if (verdict !== "correct") {
		samples[`${p.kind} ${verdict}`] ??= [];
		const list = samples[`${p.kind} ${verdict}`];
		if (list.length < 4)
			list.push({
				at: `${p.file}:${p.position.line + 1}`,
				text: text
					.split("\n")
					[p.position.line].trim()
					.slice(0, 110),
				expected: e.file ?? e.files?.[0] ?? e.folder,
				got: locs.map((l) => `${l.file}:${l.start + 1}`).slice(0, 2),
			});
	}
}
console.log(JSON.stringify({ workspace: path.basename(root), tally, samples }, null, 1));
