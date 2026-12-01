import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const { scanWorkspace, ApexIndex, generateTypings } = createRequire(
	import.meta.url,
)("../../packages/core/dist/index.js");
for (const root of process.argv.slice(2)) {
	const s = await scanWorkspace([root]);
	const ix = new ApexIndex(s.model);
	for (const f of s.apexFiles) ix.update(f, readFileSync(f, "utf8"));
	const t = performance.now();
	let n = 0;
	let b = 0;
	let unk = 0;
	for (const p of s.model.projects)
		for (const f of generateTypings(
			{
				model: s.model,
				index: ix,
				lwcFiles: s.lwcFiles,
				readText: (x) => readFileSync(x, "utf8"),
			},
			p,
		)) {
			n++;
			b += f.content.length;
			if (/apex\/.*d\.ts$/.test(f.path) && /unknown/.test(f.content)) unk++;
		}
	console.log(root.split("/").pop(), {
		files: n,
		kB: b >> 10,
		ms: Math.round(performance.now() - t),
		methodsWithUnknown: unk,
	});
}
