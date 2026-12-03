// Recall self-check: a name without a receiver that equals a member of an enclosing
// type should resolve to something. Prints those that do not, by what surrounds them.
import { readFileSync } from "node:fs";
import { require } from "./common.mjs";

const core = require("../../packages/core/dist/index.js");
for (const root of process.argv.slice(2)) {
	const scan = await core.scanWorkspace([root]);
	const ws = new core.SemanticWorkspace();
	ws.setModel(scan.model);
	for (const f of [...scan.apexFiles, ...scan.sobjectFiles])
		ws.update(f, readFileSync(f, "utf8"));
	let total = 0;
	let resolved = 0;
	const odd = new Map();
	for (const f of scan.apexFiles) {
		const text = readFileSync(f, "utf8");
		const r = ws.resolver(f, text);
		const t = r.tokens;
		const word = (i) =>
			i >= 0 && i < t.count ? t.text.slice(t.start[i], t.end[i]) : "";
		const types = ws.apex.typesIn(f);
		for (let i = 0; i < t.count; i++) {
			if (t.kind[i] !== 1 || t.kind[i - 1] === 46) continue;
			const name = word(i).toLowerCase();
			const called = word(i + 1) === "(";
			// Named arguments and SOQL fields share names with members legitimately.
			if (word(i + 1) === "=" && /[(,]/.test(word(i - 1))) continue;
			const inside = types.filter(
				({ type }) => type.offset < t.start[i] && t.start[i] < type.end,
			);
			const match = inside.some(({ type }) =>
				type.members.some(
					(m) =>
						m.name.toLowerCase() === name &&
						(m.kind === "method") === called &&
						m.kind !== "constructor" &&
						m.kind !== "enumValue",
				),
			);
			if (!match) continue;
			total++;
			const got = r.resolveToken(i).references;
			if (got.some((x) => x.kind === "member" || x.kind === "variable"))
				resolved++;
			else {
				const key = `${word(i - 1).slice(0, 12)} _ ${word(i + 1).slice(0, 12)} -> ${got[0]?.kind ?? "nothing"}`;
				const e = odd.get(key) ?? {
					n: 0,
					at: `${f.split("/").pop()}:${text.slice(0, t.start[i]).split("\n").length} ${word(i)}`,
				};
				e.n++;
				odd.set(key, e);
			}
		}
	}
	console.log(root.split("/").pop(), {
		total,
		resolved,
		odd: total - resolved,
	});
	for (const [k, e] of [...odd].sort((a, b) => b[1].n - a[1].n).slice(0, 12))
		console.log(`   ${e.n}x  ${k}   ${e.at}`);
}
