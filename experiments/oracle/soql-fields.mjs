// Go to definition in inline SOQL, judged from the query text and metadata
// file names alone (independent of core's SOQL code).
// node experiments/oracle/soql-fields.mjs <sfdx project folder>...   (pnpm build first)
//
// Judged: plain names (no dot) in a top-level query, and its FROM object.
//   expected  objects/<FROM>/fields/<name>.field-meta.xml when that file exists;
//             the object's .object-meta.xml for the FROM object.
//   wrong     any other answer. A name without a field file (a standard field)
//             may only lead into objects/<FROM>/; anything else, an Apex class
//             included, is wrong.
//   missing   no answer where the file exists.
// Not judged, and counted as `skippedQueries`: queries with a subquery or
// TYPEOF (see soql-subqueries.mjs), relationship paths and aliases (see
// packages/core/test/adversarial.test.ts).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);
const KEYWORDS = new Set(
	"select from where and or not in includes excludes like order by asc desc nulls first last limit offset group having with for update all rows using scope typeof when then else end null true false count sum avg min max tolabel format convertcurrency calendar_year day_only distance geolocation".split(
		" ",
	),
);

for (const root of process.argv.slice(2)) {
	const scan = await core.scanWorkspace([root]);
	const ws = new core.SemanticWorkspace();
	ws.setModel(scan.model);
	for (const f of [
		...scan.apexFiles,
		...scan.lwcFiles,
		...scan.sobjectFiles,
		...scan.linkFiles,
	])
		ws.update(f, readFileSync(f, "utf8"));
	// Field and object files by lower-case object/field.
	const fieldFiles = new Map();
	const objectFiles = new Map();
	for (const f of scan.sobjectFiles) {
		const m = /\/objects\/([^/]+)\/fields\/([^/]+)\.field-meta\.xml$/.exec(f);
		if (m) fieldFiles.set(`${m[1]}.${m[2]}`.toLowerCase(), f);
		const o = /\/objects\/([^/]+)\/\1\.object-meta\.xml$/.exec(f);
		if (o) objectFiles.set(o[1].toLowerCase(), f);
	}
	const n = {
		queries: 0,
		skippedQueries: 0,
		names: 0,
		expected: 0,
		correct: 0,
		wrong: 0,
		missing: 0,
		answeredOther: 0,
		objects: 0,
		objectsCorrect: 0,
		objectsWrong: 0,
	};
	const samples = { wrong: [], missing: [] };
	for (const file of scan.apexFiles) {
		const text = readFileSync(file, "utf8");
		for (const q of text.matchAll(/\[\s*select\b[^\]]*\]/gi)) {
			n.queries++;
			const body = q[0];
			if (/\(\s*select\b|\btypeof\b/i.test(body)) {
				n.skippedQueries++;
				continue;
			}
			const from = /\bfrom\s+([A-Za-z_]\w*)/i.exec(body);
			if (!from) continue;
			const object = from[1];
			// The FROM object.
			const objectOffset =
				q.index + from.index + from[0].length - object.length;
			const objectAnswer = ws.definitions(file, text, objectOffset + 1);
			const objectFile = objectFiles.get(object.toLowerCase());
			if (objectFile) {
				n.objects++;
				if (objectAnswer.length === 1 && objectAnswer[0].file === objectFile)
					n.objectsCorrect++;
				else if (objectAnswer.length > 0) n.objectsWrong++;
			}
			// Plain names, outside strings and binds.
			const blanked = body.replace(/'(?:\\.|[^'\\])*'/g, (m) =>
				" ".repeat(m.length),
			);
			for (const m of blanked.matchAll(
				/(^|[^\w.:])([A-Za-z_]\w*)(?![\w.(])/g,
			)) {
				const name = m[2];
				const at = q.index + m.index + m[1].length;
				if (KEYWORDS.has(name.toLowerCase()) || at === objectOffset) continue;
				const prev = blanked.slice(0, m.index + m[1].length).trimEnd();
				if (prev.endsWith(":") || prev.endsWith(")")) continue;
				n.names++;
				const answer = ws.definitions(file, text, at + 1);
				const expected = fieldFiles.get(`${object}.${name}`.toLowerCase());
				const where = `${path.relative(root, file)}:${text.slice(0, at).split("\n").length} ${object}.${name}`;
				if (expected) {
					n.expected++;
					if (answer.length === 1 && answer[0].file === expected) n.correct++;
					else if (answer.length === 0) {
						n.missing++;
						if (samples.missing.length < 5) samples.missing.push(where);
					} else {
						n.wrong++;
						if (samples.wrong.length < 5)
							samples.wrong.push(
								`${where} -> ${answer.map((a) => path.relative(root, a.file)).join(",")}`,
							);
					}
				} else if (answer.length > 0) {
					// Standard fields have no file; an answer must still be a field of the object.
					const ok = answer.every((a) =>
						new RegExp(`/objects/${object}/`, "i").test(a.file),
					);
					n.answeredOther++;
					if (!ok) {
						n.wrong++;
						if (samples.wrong.length < 5)
							samples.wrong.push(
								`${where} -> ${answer.map((a) => path.relative(root, a.file)).join(",")}`,
							);
					}
				}
			}
		}
	}
	console.log(JSON.stringify({ corpus: path.basename(root), ...n, samples }));
}
