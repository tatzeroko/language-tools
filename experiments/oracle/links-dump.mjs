// Prints certain metadata links as "relative path<TAB>target", for links-check.py.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);
const root = path.resolve(process.argv[2]);
const { linkFiles } = await core.scanWorkspace([root]);
for (const f of linkFiles) {
	const text = readFileSync(f, "utf8");
	for (const l of core.metadataLinks(f, text)) {
		const written = text
			.slice(l.offset, l.offset + l.length)
			.replace(/%%%\w+%%%/g, "")
			.toLowerCase();
		const last = l.target.split(/[:./]/).at(-1);
		// A place that does not show the name is a wrong offset.
		const misplaced =
			!core.isNamedByPath(f) &&
			!written.replace(/[:./]/g, "").endsWith(last.replace(/[:./]/g, ""));
		console.log(
			[
				path.relative(root, f),
				l.target,
				l.certain ? "certain" : "possible",
				misplaced ? "MISPLACED" : "",
			].join("\t"),
		);
	}
}
