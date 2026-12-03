// Custom labels on a real project, against an independent text scan.
// node experiments/oracle/labels.mjs <sfdx project folder> [more folders...]
//
// The oracle reads label names with plain regular expressions over raw files
// (it does not tokenize, so it also sees names in comments and strings) and
// label definitions with a separate XML scan. Every oracle use must resolve
// through core's definitions to the label of that name ("missing" otherwise);
// every use core extracts must be one the oracle saw ("extra" otherwise).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);

const APEX =
	/(?<![\w.])(?:System\s*\.\s*)?Label\s*\.\s*(\w+)\b(?:\s*\.\s*(\w+)\b)?(?!\s*\()/gi;
const LWC = /@salesforce\/label\/(\w+)\.(\w+)/g;
const MARKUP = /\$Label\.(?:(\w+)\.)?(\w+)\b/g;

async function run(root) {
	const scan = await core.scanWorkspace([root]);
	const ws = new core.SemanticWorkspace();
	ws.setModel(scan.model);
	const files = [
		...scan.apexFiles,
		...scan.lwcFiles,
		...scan.sobjectFiles,
		...scan.linkFiles,
	];
	const texts = new Map();
	for (const file of files) {
		const text = readFileSync(file, "utf8");
		texts.set(file, text);
		ws.update(file, text);
	}
	// Independent definitions: every <fullName> inside <labels>.
	const defined = new Set();
	for (const [file, text] of texts)
		if (file.endsWith(".labels-meta.xml"))
			for (const m of text.matchAll(
				/<labels>[\s\S]*?<fullName>\s*(\w+)\s*<\/fullName>/g,
			))
				defined.add(m[1].toLowerCase());
	const ours = [...ws.named.all()].filter((d) => d.kind === "label");
	const oracle = [];
	for (const [file, text] of texts) {
		const apex = /\.(cls|trigger)$/.test(file);
		const pattern = apex
			? APEX
			: /\/lwc\/.*\.(js|ts)$/.test(file)
				? LWC
				: MARKUP;
		for (const m of text.matchAll(pattern)) {
			// The regex stops before `(`, so a second name here is a namespaced label.
			const name = m[2] ?? m[1];
			const offset = m.index + m[0].lastIndexOf(name);
			oracle.push({ file, offset, name });
		}
	}
	const seen = new Set(oracle.map((u) => `${u.file}\0${u.offset}`));
	const missing = [];
	let resolved = 0;
	let undefinedTargets = 0;
	for (const use of oracle) {
		if (!defined.has(use.name.toLowerCase())) {
			undefinedTargets++;
			continue;
		}
		const found = ws.definitions(use.file, texts.get(use.file), use.offset);
		if (found.some((d) => d.file.endsWith("labels-meta.xml"))) resolved++;
		else missing.push(use);
	}
	// What core extracts on its own.
	const extracted = [];
	for (const [file, text] of texts) {
		if (/\.(cls|trigger)$/.test(file))
			for (const u of core.labelUsesInApex(text).uses)
				extracted.push({ file, offset: u.offset, name: u.name });
		else if (!/\/lwc\//.test(file))
			for (const u of core.namedUsesInMarkup(text))
				if (u.kind === "label")
					extracted.push({ file, offset: u.offset, name: u.name });
	}
	const extra = extracted.filter((u) => !seen.has(`${u.file}\0${u.offset}`));
	// End to end, for the most used labels.
	const counts = new Map();
	for (const u of oracle)
		counts.set(
			u.name.toLowerCase(),
			(counts.get(u.name.toLowerCase()) ?? 0) + 1,
		);
	const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3);
	const timings = [];
	for (const [name, expected] of top) {
		const definition = ours.find((d) => d.name.toLowerCase() === name);
		if (!definition) continue;
		const started = performance.now();
		const report = await ws.references(
			definition.file,
			texts.get(definition.file),
			definition.offset,
			async (f) => texts.get(f),
		);
		timings.push({
			label: definition.name,
			oracle: expected,
			found: report.references.length,
			undecided: report.undecided.length,
			complete: report.complete,
			ms: Math.round(performance.now() - started),
		});
	}
	return {
		project: path.basename(root),
		definitions: { ours: ours.length, oracle: defined.size },
		uses: oracle.length,
		usesOfUndefinedLabels: undefinedTargets,
		resolved,
		missing: missing.length,
		missingSample: missing.slice(0, 8).map((u) => ({
			file: path.relative(root, u.file),
			name: u.name,
			context: texts
				.get(u.file)
				.slice(u.offset - 30, u.offset + u.name.length + 10),
		})),
		extra: extra.length,
		extraSample: extra.slice(0, 5).map((u) => ({
			file: path.relative(root, u.file),
			name: u.name,
		})),
		references: timings,
	};
}

for (const root of process.argv.slice(2))
	console.log(JSON.stringify(await run(path.resolve(root)), null, 1));
