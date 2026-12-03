// Where a one-shot query spends its time and memory. node --expose-gc startup.mjs <project>
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);
const mb = () => {
	globalThis.gc?.();
	globalThis.gc?.();
	const m = process.memoryUsage();
	return +((m.heapUsed + m.arrayBuffers) / 1e6).toFixed(1);
};
let t = performance.now();
let base = mb();
const step = (name) => {
	const now = performance.now();
	const used = mb();
	console.log(
		name.padEnd(22),
		`${Math.round(now - t)} ms`.padStart(8),
		`retained +${(used - base).toFixed(1)} MB`,
		`rss ${Math.round(process.memoryUsage().rss / 1e6)} MB`,
	);
	base = used;
	t = performance.now();
};
step("node and core");
const scan = await core.scanWorkspace([process.argv[2]]);
step("scan folders");
const ws = new core.SemanticWorkspace();
ws.setModel(scan.model);
const load = (files) => {
	for (const f of files)
		ws.update(f, core.isNamedByPath(f) ? "" : readFileSync(f, "utf8"));
};
load(scan.apexFiles);
step(`apex ${scan.apexFiles.length}`);
load(scan.lwcFiles);
step(`lwc ${scan.lwcFiles.length}`);
load(scan.sobjectFiles);
step(`objects ${scan.sobjectFiles.length}`);
const known = new Set([
	...scan.apexFiles,
	...scan.lwcFiles,
	...scan.sobjectFiles,
]);
const rest = scan.linkFiles.filter((f) => !known.has(f));
load(rest);
step(`links ${rest.length}`);
console.log("held", ws.apex.size, ws.links.size);
