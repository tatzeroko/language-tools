// Checks component-to-Apex, component and field links against plain text search
// and the file system, not against our own index. node cross-language.mjs <project>...
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);
for (const rootArg of process.argv.slice(2)) {
	const root = path.resolve(rootArg);
	const scan = await core.scanWorkspace([root]);
	const ws = new core.SemanticWorkspace();
	ws.setModel(scan.model);
	for (const f of [...scan.apexFiles, ...scan.lwcFiles, ...scan.sobjectFiles])
		ws.update(f, readFileSync(f, "utf8"));
	const git = (...a) =>
		execFileSync("git", ["-C", root, "ls-files", "-z", ...a])
			.toString()
			.split("\0")
			.filter(Boolean)
			.map((f) => path.join(root, f));
	const all = git("*.js", "*.html").filter((f) =>
		/\/lwc\/[^/]+\/[^/]+$/.test(f),
	);
	const classes = new Map(
		git("*.cls").map((f) => [path.basename(f, ".cls").toLowerCase(), f]),
	);
	const bundles = new Map(
		git("*.js").flatMap((f) => {
			const m = /\/lwc\/([^/]+)\/([^/]+)\.js$/.exec(f);
			return m && m[1] === m[2] ? [[m[1], f]] : [];
		}),
	);
	const n = {
		apexImports: 0,
		apexDefined: 0,
		apexAbsent: 0,
		apexReferenced: 0,
		componentImports: 0,
		componentDefined: 0,
		componentAbsent: 0,
		tags: 0,
		tagsDefined: 0,
		tagsAbsent: 0,
		fields: 0,
		fieldsDefined: 0,
		fieldsAbsent: 0,
	};
	const wrong = [];
	for (const f of all) {
		const text = readFileSync(f, "utf8");
		const define = (offset) => ws.definitions(f, text, offset);
		const where = (o) =>
			`${path.basename(f)}:${text.slice(0, o).split("\n").length}`;
		for (const m of text.matchAll(
			/^import\s[^;]*?from\s+['"](@salesforce\/apex\/(?:\w+\.)?(\w+)\.(\w+)|c\/(\w+)|@salesforce\/schema\/(\w+)\.(\w+))['"]/gm,
		)) {
			const at = m.index + m[0].lastIndexOf(m[1]);
			const got = define(at + 2);
			if (m[2]) {
				n.apexImports++;
				const source = classes.get(m[2].toLowerCase());
				const body = source && readFileSync(source, "utf8");
				// Nothing but the text decides whether the method exists.
				const exists =
					body &&
					new RegExp(`@AuraEnabled[^;{]*?\\b${m[3]}\\s*\\(`, "i").test(body);
				if (!exists) {
					n.apexAbsent++;
					if (got.length)
						wrong.push(
							`${where(at)} ${m[1]} resolved, but text search finds no method`,
						);
					continue;
				}
				if (got.length === 1 && got[0].file === source) {
					n.apexDefined++;
					const refs = await ws.references(
						source,
						body,
						got[0].offset,
						async (x) => readFileSync(x, "utf8"),
					);
					if (refs.some((r) => r.file === f && r.offset === at))
						n.apexReferenced++;
					else wrong.push(`${where(at)} ${m[1]} missing from references`);
				} else
					wrong.push(
						`${where(at)} ${m[1]} -> ${got.map((g) => path.basename(g.file))}`,
					);
			} else if (m[4]) {
				n.componentImports++;
				const want = bundles.get(m[4]);
				if (!want) n.componentAbsent++;
				else if (got.length === 1 && got[0].file === want) n.componentDefined++;
				else wrong.push(`${where(at)} c/${m[4]} -> ${got.map((g) => g.file)}`);
			} else {
				n.fields++;
				const want = git(`*/objects/${m[5]}/fields/${m[6]}.field-meta.xml`);
				if (!want.length) {
					n.fieldsAbsent++;
					if (got.length)
						wrong.push(`${where(at)} ${m[1]} resolved without a file`);
				} else if (got.length === 1 && want.includes(got[0].file))
					n.fieldsDefined++;
				else wrong.push(`${where(at)} ${m[1]} -> ${got.map((g) => g.file)}`);
			}
		}
		if (!f.endsWith(".html")) continue;
		for (const m of text
			.replace(/<!--[\s\S]*?-->/g, (c) => " ".repeat(c.length))
			.matchAll(/<c-([a-z0-9-]+)/g)) {
			n.tags++;
			const name = m[1].replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
			const got = define(m.index + 3);
			const want = bundles.get(name);
			if (!want) {
				n.tagsAbsent++;
				if (got.length)
					wrong.push(`${where(m.index)} <c-${m[1]}> resolved without a bundle`);
			} else if (got.length === 1 && got[0].file === want) n.tagsDefined++;
			else
				wrong.push(
					`${where(m.index)} <c-${m[1]}> -> ${got.map((g) => g.file)}`,
				);
		}
	}
	console.log(path.basename(root), n, "wrong", wrong.length);
	for (const w of wrong.slice(0, 8)) console.log("  ", w);
}
