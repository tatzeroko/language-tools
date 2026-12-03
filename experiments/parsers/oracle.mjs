import { engine, load } from "./common.mjs";

const [ref, test, ...corpora] = process.argv.slice(2);
const a = await engine(ref);
const b = await engine(test);
let total = 0;
let hit = 0;
let extra = 0;
let skipped = 0;
let files = 0;
const miss = [];
const ext = [];
for (const c of corpora)
	for (const [f, text] of load(c)) {
		const x = a.parse(text);
		if (a.errors(x)) {
			skipped++;
			a.free?.(x);
			continue;
		}
		files++;
		const want = a.decls(x);
		const got = b.decls(b.parse(text));
		a.free?.(x);
		const bag = new Map();
		for (const g of got) bag.set(g, (bag.get(g) ?? 0) + 1);
		for (const w of want) {
			total++;
			const n = bag.get(w) ?? 0;
			if (n) {
				hit++;
				bag.set(w, n - 1);
			} else if (miss.length < 12) miss.push(`${f}: ${w}`);
		}
		for (const [k, n] of bag)
			if (n) {
				extra += n;
				if (ext.length < 12) ext.push(`${f}: ${k}`);
			}
	}
console.log({
	ref,
	test,
	files,
	skippedWithParseErrors: skipped,
	declarations: total,
	matched: hit,
	missing: total - hit,
	extra,
});
console.log("missing", miss);
console.log("extra", ext);
