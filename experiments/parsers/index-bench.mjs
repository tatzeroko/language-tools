import { readFileSync } from "node:fs";
import { require } from "./common.mjs";

const {
	scanWorkspace,
	ApexIndex,
} = require("../../packages/core/dist/index.js");
const mb = () => {
	gc();
	gc();
	const m = process.memoryUsage();
	return (m.heapUsed + m.arrayBuffers) / 1e6;
};
const base = mb();
let t = performance.now();
const scan = await scanWorkspace(process.argv.slice(2));
const tScan = performance.now() - t;
t = performance.now();
const ix = new ApexIndex(scan.model);
for (const f of scan.apexFiles) ix.update(f, readFileSync(f, "utf8"));
const tIndex = performance.now() - t;
const mem = mb() - base;
const f =
	scan.apexFiles.find((x) => x.endsWith("CRLP_Operation_SVC.cls")) ??
	scan.apexFiles[0];
const src = readFileSync(f, "utf8");
const big = scan.apexFiles
	.map((x) => [x, readFileSync(x, "utf8")])
	.sort((a, b) => b[1].length - a[1].length)[0];
const time = (fn, n = 300) => {
	const s = [];
	for (let i = 0; i < n; i++) {
		const t = performance.now();
		fn(i);
		s.push(performance.now() - t);
	}
	s.sort((a, b) => a - b);
	return `p50 ${s[n >> 1].toFixed(3)} p95 ${s[Math.floor(n * 0.95)].toFixed(3)}ms`;
};
console.log({
	projects: scan.model.projects.length,
	files: ix.size,
	scanMs: Math.round(tScan),
	readAndIndexMs: Math.round(tIndex),
	retainedMB: +mem.toFixed(1),
	edit: time((i) => ix.update(f, `${src}\n// ${i}`)),
	editLargest: `${(big[1].length / 1e3) | 0}kB ${time((i) => ix.update(big[0], `${big[1]}\n// ${i}`))}`,
	resolveType: time(() => ix.resolveType("UTIL_Describe", f)),
	filesMentioning: time(() => ix.filesMentioning("Account")),
	mentionCount: ix.filesMentioning("Account").length,
});
