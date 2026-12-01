// Compares lwcImports with TypeScript's own ts.preProcessFile on every component script.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const { lwcImports } = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);
const ts = createRequire(
	path.resolve(import.meta.dirname, "../../packages/core/package.json"),
)("typescript");
let files = 0;
let total = 0;
const bad = [];
for (const root of process.argv.slice(2))
	for (const f of execFileSync("git", ["-C", root, "ls-files", "-z", "*.js"])
		.toString()
		.split("\0")
		.filter((x) => x.includes("/lwc/") && !x.includes("__tests__"))) {
		const text = readFileSync(path.join(root, f), "utf8");
		const raw = ts
			.preProcessFile(text, true, true)
			.importedFiles.map((i) => i.fileName)
			.sort()
			.join();
		const got = lwcImports(text);
		files++;
		total += got.length;
		if (
			got
				.map((g) => g.module)
				.sort()
				.join() !== raw ||
			got.some(
				(g) => text.slice(g.offset, g.offset + g.module.length) !== g.module,
			)
		)
			bad.push([
				f,
				raw.slice(0, 120),
				got
					.map((g) => g.module)
					.sort()
					.join()
					.slice(0, 120),
			]);
	}
console.log({ files, imports: total, mismatches: bad.length });
for (const b of bad.slice(0, 6)) console.log(b);
