// References from custom metadata type fields to the records that set them,
// against an independent text scan of `<field>` in record files.
// node experiments/oracle/custom-metadata.mjs <sfdx project folder> [more folders...]
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);

async function run(root) {
	const scan = await core.scanWorkspace([root]);
	const ws = new core.SemanticWorkspace();
	ws.setModel(scan.model);
	const texts = new Map();
	for (const file of [
		...scan.apexFiles,
		...scan.lwcFiles,
		...scan.sobjectFiles,
		...scan.linkFiles,
	]) {
		const text = readFileSync(file, "utf8");
		texts.set(file, text);
		ws.update(file, text);
	}
	// Records are `Type.Record.md-meta.xml`, or `.md` in Metadata API format;
	// a type in the project's own namespace may carry its prefix.
	const own = (file) => ws.model.projectOf(file)?.namespace.toLowerCase();
	const expected = new Map();
	for (const [file, text] of texts) {
		const match = /\/customMetadata\/(\w+)\.[^/]+\.md(?:-meta\.xml)?$/.exec(
			file,
		);
		if (!match) continue;
		const prefix = `${own(file)}__`;
		const bare = (name) =>
			prefix !== "__" && name.startsWith(prefix)
				? name.slice(prefix.length)
				: name;
		const type = bare(match[1].toLowerCase());
		for (const field of text.matchAll(/<field>\s*(\w+)\s*<\/field>/g)) {
			const key = `${type}__mdt.${bare(field[1].toLowerCase())}`;
			expected.set(key, (expected.get(key) ?? 0) + 1);
		}
	}
	let fields = 0;
	let exact = 0;
	const different = [];
	for (const [file, text] of texts) {
		const match = /\/objects\/(\w+__mdt)\/fields\/(\w+)\.field-meta\.xml$/.exec(
			file,
		);
		if (!match) continue;
		fields++;
		const report = await ws.references(
			file,
			text,
			text.indexOf("<fullName>") + "<fullName>".length + 1,
			async (other) => texts.get(other),
		);
		const records = report.references.filter((r) =>
			r.file.includes("/customMetadata/"),
		);
		const found = records.filter((r) => r.certain).length;
		const wanted = expected.get(`${match[1]}.${match[2]}`.toLowerCase()) ?? 0;
		if (found === wanted && found === records.length) exact++;
		else different.push(`${match[1]}.${match[2]}: ${found} of ${wanted}`);
	}
	return { project: path.basename(root), fields, exact, different };
}

for (const root of process.argv.slice(2))
	console.log(JSON.stringify(await run(path.resolve(root))));
