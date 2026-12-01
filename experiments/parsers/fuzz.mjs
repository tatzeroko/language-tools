import { engine, load } from "./common.mjs";

const e = await engine("core");
let seed = 7;
const rnd = (n) => {
	seed = (seed * 1103515245 + 12345) & 0x7fffffff;
	return seed % n;
};
const files = process.argv.slice(2).flatMap(load);
let n = 0;
let slow = 0;
let worst = 0;
const run = (t) => {
	const s = performance.now();
	e.parse(t);
	const d = performance.now() - s;
	n++;
	if (d > worst) worst = d;
	if (d > 50) slow++;
};
for (let i = 0; i < 6000; i++) {
	const t = files[rnd(files.length)][1];
	const a = rnd(t.length + 1);
	const b = rnd(40);
	run(
		i % 3
			? t.slice(0, a) + "{<([,'/*".charAt(rnd(8)) + t.slice(a + b)
			: t.slice(0, a),
	);
}
const deep = {};
for (const [k, s] of Object.entries({
	generics: `class A { ${"a<".repeat(20000)}`,
	classes: "class A { ".repeat(20000),
	parens: `class A { void f${"(".repeat(100000)}`,
	at: "@a(".repeat(20000),
	junk: `class A {${"@ . , < ".repeat(50000)}`,
})) {
	const t0 = performance.now();
	try {
		e.parse(s);
		deep[k] = `${Math.round(performance.now() - t0)}ms`;
	} catch (x) {
		deep[k] = `THROWS ${x.message}`;
	}
}
console.log({ inputs: n, over50ms: slow, worstMs: +worst.toFixed(1), deep });
