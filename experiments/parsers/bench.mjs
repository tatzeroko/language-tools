import { engine, load } from "./common.mjs";

const [name, ...corpora] = process.argv.slice(2);
const files = corpora.flatMap(load);
const t0 = performance.now();
const e = await engine(name);
const init = performance.now() - t0;
const runs = [];
for (let r = 0; r < 4; r++) {
	const t = performance.now();
	for (const [, text] of files) {
		const x = e.parse(text);
		if (name !== "core") e.decls(x);
		e.free?.(x);
	}
	runs.push(Math.round(performance.now() - t));
}
globalThis.gc?.();
console.log(
	JSON.stringify({
		name,
		files: files.length,
		MB: +(files.reduce((a, f) => a + f[1].length, 0) / 1e6).toFixed(1),
		initMs: Math.round(init),
		firstMs: runs[0],
		warmMs: Math.min(...runs.slice(1)),
		peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
	}),
);
