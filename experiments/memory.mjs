// What the Apex index retains, by part. node --expose-gc memory.mjs <project>
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import v8 from "node:v8";

const core = createRequire(import.meta.url)("../packages/core/dist/index.js");
const mb = () => {
	globalThis.gc();
	globalThis.gc();
	const m = process.memoryUsage();
	return (m.heapUsed + m.arrayBuffers) / 1e6;
};
const scan = await core.scanWorkspace([process.argv[2]]);
const texts = scan.apexFiles.map((f) => [f, readFileSync(f, "utf8")]);
const b0 = mb();
const pool = new core.SymbolPool();
const facts = texts.map(([, t]) => core.extractApexFacts(t, pool));
console.log("facts", (mb() - b0).toFixed(1), "MB", { symbols: pool.size });
let ids = 0;
let members = 0;
let types = 0;
let params = 0;
let _emptyish = 0;
let arrays = 0;
for (const f of facts) {
	ids += f.symbols.length;
	for (const t of f.types) {
		types++;
		for (const m of t.members) {
			members++;
			params += m.params.length;
			arrays +=
				(m.params.length ? 1 : 0) +
				(m.modifiers.length ? 1 : 0) +
				(m.annotations.length ? 1 : 0);
			if (!m.doc) _emptyish++;
		}
	}
}
console.log({
	types,
	members,
	params,
	arrays,
	symbolIdsMB: +((ids * 4) / 1e6).toFixed(2),
	typedArrays: facts.length,
});
const strings = new Set();
let chars = 0;
for (const f of facts)
	for (const t of f.types)
		for (const m of t.members)
			for (const s of [
				m.name,
				m.type,
				...m.modifiers,
				...m.params.flatMap((p) => [p.name, p.type]),
			])
				if (!strings.has(s)) {
					strings.add(s);
					chars += s.length;
				}
console.log({ distinctStrings: strings.size, kB: chars >> 10 });
const size = (keep) => {
	const b = mb();
	const held = keep();
	const d = mb() - b;
	globalThis.held = [...(globalThis.held ?? []), held];
	return +d.toFixed(2);
};
console.log(
	"copies: modifiers interned",
	size(() => {
		const m = new Map();
		return facts.map((f) =>
			f.types.map((t) =>
				t.members.map((x) => {
					const k = x.modifiers.join();
					if (!m.has(k)) m.set(k, x.modifiers.slice());
					return m.get(k);
				}),
			),
		);
	}),
	"MB vs separate",
	size(() =>
		facts.map((f) =>
			f.types.map((t) => t.members.map((x) => x.modifiers.slice())),
		),
	),
	"MB; doc ranges",
	size(() =>
		facts.map((f) => f.types.map((t) => t.members.map((x) => x.doc?.slice()))),
	),
	"MB; member objects",
	size(() =>
		facts.map((f) => f.types.map((t) => t.members.map((x) => ({ ...x })))),
	),
	"MB; params",
	size(() =>
		facts.map((f) =>
			f.types.map((t) => t.members.map((x) => x.params.map((p) => ({ ...p })))),
		),
	),
	"MB; symbol arrays",
	size(() => facts.map((f) => f.symbols.slice())),
	"MB",
);
console.log(
	"heap spaces",
	v8
		.getHeapSpaceStatistics()
		.filter((s) => s.space_used_size > 1e6)
		.map(
			(s) =>
				`${s.space_name} ${Math.round(s.space_used_size / 1e6)}/${Math.round(s.space_size / 1e6)}MB`,
		)
		.join(", "),
);
