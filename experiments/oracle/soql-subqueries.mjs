// Go to definition in child-relationship subqueries of inline SOQL, judged
// from the query text and metadata files alone.
// node experiments/oracle/soql-subqueries.mjs <sfdx project folder>...   (pnpm build first)
//
// The child object of `(SELECT … FROM Rel__r) FROM Parent` is the one object
// folder with a field whose XML says <relationshipName>Rel</relationshipName>
// and <referenceTo>Parent</referenceTo>. Expected: the relationship leads to
// that field; a plain name in the subquery to objects/<child>/fields/<name>.
// A name without a field file may only lead into objects/<child>/. A
// relationship no field declares (standard ones such as Contacts) must have
// no answer: any is counted in relUnknownAnswered and listed.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);
const KEYWORDS = new Set(
	"select from where and or not in includes excludes like order by asc desc nulls first last limit offset group having with for update all rows using scope typeof when then else end null true false count sum avg min max tolabel format convertcurrency".split(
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
	const fieldFiles = new Map();
	const lookups = new Map(); // "parent rel" -> [{child, file}]
	for (const f of scan.sobjectFiles) {
		const m = /\/objects\/([^/]+)\/fields\/([^/]+)\.field-meta\.xml$/.exec(f);
		if (!m) continue;
		fieldFiles.set(`${m[1]}.${m[2]}`.toLowerCase(), f);
		const xml = readFileSync(f, "utf8");
		const rel = /<relationshipName>([^<]+)</.exec(xml)?.[1];
		for (const to of xml.matchAll(/<referenceTo>([^<]+)</g)) {
			if (!rel) continue;
			const key = `${to[1]} ${rel}__r`.toLowerCase();
			lookups.set(key, [...(lookups.get(key) ?? []), { child: m[1], file: f }]);
		}
	}
	const n = {
		subqueries: 0,
		relationships: 0,
		relCorrect: 0,
		relWrong: 0,
		relMissing: 0,
		relUnknownAnswered: 0,
		expected: 0,
		correct: 0,
		wrong: 0,
		missing: 0,
	};
	const samples = [];
	for (const file of scan.apexFiles) {
		const text = readFileSync(file, "utf8");
		for (const q of text.matchAll(/\[\s*select\b[^\]]*\]/gi)) {
			const body = q[0].replace(/'(?:\\.|[^'\\])*'/g, (m) =>
				" ".repeat(m.length),
			);
			const outer = /\bfrom\s+([A-Za-z_]\w*)/i.exec(
				body.replace(/\([^()]*\)/g, (m) => " ".repeat(m.length)),
			);
			if (!outer) continue;
			for (const sub of body.matchAll(
				/\(\s*select\b([^()]*?)\bfrom\s+([A-Za-z_]\w*)([^()]*)\)/gi,
			)) {
				if (/\bin\s*$/i.test(body.slice(0, sub.index))) continue; // semi-join
				n.subqueries++;
				const rel = sub[2];
				const relAt =
					q.index +
					sub.index +
					sub[0].indexOf(rel, sub[0].toLowerCase().indexOf("from"));
				const found = lookups.get(`${outer[1]} ${rel}`.toLowerCase()) ?? [];
				const unique =
					new Set(found.map((x) => x.child)).size === 1 ? found : [];
				const answer = ws.definitions(file, text, relAt + 1);
				if (unique.length > 0) {
					n.relationships++;
					if (
						answer.length === 1 &&
						unique.some((x) => x.file === answer[0].file)
					)
						n.relCorrect++;
					else if (answer.length === 0) n.relMissing++;
					else {
						n.relWrong++;
						samples.push(`rel ${path.relative(root, file)} ${rel}`);
					}
				} else if (answer.length > 0) {
					n.relUnknownAnswered++;
					samples.push(
						`unexpected rel answer ${path.relative(root, file)} ${outer[1]}.${rel} -> ${answer.map((a) => path.relative(root, a.file))}`,
					);
				}
				if (unique.length === 0) continue;
				const child = unique[0].child;
				const selectStart = q.index + sub.index + sub[0].search(/select/i) + 6;
				for (const m of sub[1].matchAll(
					/(^|[^\w.:])([A-Za-z_]\w*)(?![\w.(])/g,
				)) {
					const name = m[2];
					if (KEYWORDS.has(name.toLowerCase())) continue;
					const at = selectStart + m.index + m[1].length;
					const expected = fieldFiles.get(`${child}.${name}`.toLowerCase());
					if (!expected) {
						const elsewhere = ws
							.definitions(file, text, at + 1)
							.filter(
								(a) => !new RegExp(`/objects/${child}/`, "i").test(a.file),
							);
						if (elsewhere.length > 0) {
							n.wrong++;
							samples.push(
								`wrong ${path.relative(root, file)} ${child}.${name} -> ${elsewhere.map((x) => path.relative(root, x.file))}`,
							);
						}
						continue;
					}
					n.expected++;
					const a = ws.definitions(file, text, at + 1);
					if (a.length === 1 && a[0].file === expected) n.correct++;
					else if (a.length === 0) {
						n.missing++;
						if (samples.length < 8)
							samples.push(
								`missing ${path.relative(root, file)} ${child}.${name}`,
							);
					} else {
						n.wrong++;
						samples.push(
							`wrong ${path.relative(root, file)} ${child}.${name} -> ${a.map((x) => path.relative(root, x.file))}`,
						);
					}
				}
			}
		}
	}
	console.log(
		JSON.stringify({
			corpus: path.basename(root),
			...n,
			samples: samples.slice(0, 8),
		}),
	);
}
