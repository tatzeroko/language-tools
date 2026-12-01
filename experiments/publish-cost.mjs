// Where does an Apex edit's time go on its way to TypeScript? node publish-cost.mjs <project>
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const core = createRequire(import.meta.url)("../packages/core/dist/index.js");
const scan = await core.scanWorkspace([process.argv[2]]);
const ws = new core.SemanticWorkspace();
ws.setModel(scan.model);
for (const f of [...scan.apexFiles, ...scan.lwcFiles, ...scan.sobjectFiles])
	ws.update(f, readFileSync(f, "utf8"));
const input = () => ({
	model: ws.model,
	index: ws.apex,
	sobjects: ws.sobjects,
	lwc: ws.lwc,
});
const p50 = (fn, n = 25) => {
	const t = [];
	for (let i = 0; i < n; i++) {
		const s = performance.now();
		fn(i);
		t.push(performance.now() - s);
	}
	return +t.sort((a, b) => a - b)[n >> 1].toFixed(2);
};
let projects;
const generate = p50(() => {
	projects = ws.model.projects.map((p) => core.generateTypings(input(), p));
});
let json;
const stringify = p50(() => {
	json = JSON.stringify(projects);
});
const parse = p50(() => JSON.parse(json));
console.log({
	generateMs: generate,
	stringifyMs: stringify,
	parseMs: parse,
	kB: json.length >> 10,
	files: Object.keys(projects[0].files).length,
});
const svc =
	scan.apexFiles.find((f) => /GE_GiftEntryController\.cls$/.test(f)) ??
	scan.apexFiles[0];
const before = projects;
ws.update(svc, `// moved\n${readFileSync(svc, "utf8")}`);
const after = ws.model.projects.map((p) => core.generateTypings(input(), p));
let changed = 0;
let bytes = 0;
let types = 0;
for (const [i, p] of after.entries())
	for (const [f, t] of Object.entries(p.files))
		if (before[i].files[f] !== t) {
			changed++;
			bytes += t.length;
			if (!f.endsWith(".map")) types++;
		}
console.log("one-line shift in a controller:", {
	changedFiles: changed,
	changedKB: +(bytes / 1024).toFixed(1),
	declarationsChanged: types,
});
