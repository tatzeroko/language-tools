// Scenario 4 plan, built in a throwaway git copy of a corpus:
//   tz-base    the locked commit
//   tz-edit1   base + a new @AuraEnabled method in class W + a new component importing it
//   tz-edit2   edit1 with that method renamed (class and import)
//   tz-mutate  base with class X deleted, class Z renamed to ZRenamed (and its
//              import updated), component C renamed to CRenamed (and its tags
//              updated), component D deleted (its tags left dangling)
// Probes are located by pattern so they survive the edits. The live session
// moves through the states by writing files and by `git checkout`; the
// expected answers come from fresh windows opened on each state.
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { walk } from "./probes.mjs";

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const kebab = (camel) => camel.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export function prepareChurn(repo, probes) {
	const git = (...a) =>
		execFileSync(
			"git",
			[
				"-C",
				repo,
				"-c",
				"core.hooksPath=/dev/null",
				"-c",
				"commit.gpgsign=false",
				"-c",
				"user.name=release-compare",
				"-c",
				"user.email=release-compare@example.invalid",
				...a,
			],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
		);
	const read = (rel) => readFileSync(path.join(repo, rel), "utf8");
	const write = (rel, text) => {
		mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
		writeFileSync(path.join(repo, rel), text);
	};
	const className = (rel) => path.basename(rel, ".cls");
	const compDir = (rel) => path.dirname(rel);

	git("checkout", "-q", "-f", "-B", "tz-base");

	const imports = probes.filter((p) => p.kind === "apexImport");
	const tags = probes.filter((p) => p.kind === "childTag");
	if (imports.length < 2 || tags.length < 2)
		throw new Error(
			"churn needs a corpus with two Apex imports and two child tags",
		);
	const x = imports[0];
	const z = imports.find(
		(p) => p.expected.file !== x.expected.file && p.file !== x.file,
	);
	if (!z) throw new Error("churn: no second Apex class");
	const used = new Set([x.file, z.file].map(compDir));
	const c = tags.find(
		(p) => !used.has(p.expected.folder) && !used.has(compDir(p.file)),
	);
	const d = tags.find(
		(p) =>
			p !== c &&
			p.key !== c.key &&
			!used.has(p.expected.folder) &&
			p.expected.folder !== compDir(c.file) &&
			compDir(p.file) !== c.expected.folder,
	);
	if (!c || !d) throw new Error("churn: no suitable components");
	const touched = new Set([x.file, z.file, c.file, d.file]);
	const touchedDirs = new Set([
		c.expected.folder,
		d.expected.folder,
		...[...touched].map(compDir),
	]);
	const control = probes.filter(
		(p) =>
			p.kind !== "apexClassRef" &&
			p.kind !== "childTag" &&
			!touched.has(p.file) &&
			!touchedDirs.has(compDir(p.file)) &&
			p.expected.file !== x.expected.file &&
			p.expected.file !== z.expected.file,
	);
	const controls = [
		control.find((p) => p.kind === "apexImport"),
		control.find((p) => p.kind === "schemaImport"),
	].filter(Boolean);
	const readiness = controls[0];
	if (!readiness) throw new Error("churn: no control probe");
	const w =
		control.find((p) => p.kind === "apexImport")?.expected.file ??
		z.expected.file;
	const wName = className(w);

	// ---- edit states ----
	const wBase = read(w);
	const lwcRoot = path.dirname(compDir(x.file));
	const newDir = `${lwcRoot}/tzChurnProbe`;
	const jsFor = (method) =>
		`import { LightningElement } from 'lwc';\nimport probe from '@salesforce/apex/${wName}.${method}';\n\nexport default class TzChurnProbe extends LightningElement {\n    probe = probe;\n}\n`;
	const meta =
		'<?xml version="1.0" encoding="UTF-8"?>\n<LightningComponentBundle xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>62.0</apiVersion>\n    <isExposed>false</isExposed>\n</LightningComponentBundle>\n';
	const withMethod = (method) => {
		const end = wBase.lastIndexOf("}");
		return `${wBase.slice(0, end)}\n    @AuraEnabled(cacheable=true)\n    public static String ${method}() {\n        return 'tz';\n    }\n${wBase.slice(end)}`;
	};
	const edit1 = {
		[w]: withMethod("tzChurnProbe"),
		[`${newDir}/tzChurnProbe.js`]: jsFor("tzChurnProbe"),
		[`${newDir}/tzChurnProbe.js-meta.xml`]: meta,
	};
	const edit2 = {
		[w]: withMethod("tzChurnProbeRenamed"),
		[`${newDir}/tzChurnProbe.js`]: jsFor("tzChurnProbeRenamed"),
	};
	git("checkout", "-q", "-b", "tz-edit1", "tz-base");
	for (const [rel, text] of Object.entries(edit1)) write(rel, text);
	git("add", "-A");
	git("commit", "-q", "-m", "tz: edit1");
	git("checkout", "-q", "-b", "tz-edit2", "tz-edit1");
	for (const [rel, text] of Object.entries(edit2)) write(rel, text);
	git("add", "-A");
	git("commit", "-q", "-m", "tz: edit2");

	// ---- mutate state ----
	git("checkout", "-q", "-b", "tz-mutate", "tz-base");
	const xName = className(x.expected.file);
	git(
		"rm",
		"-q",
		"--",
		x.expected.file,
		...(existsSync(path.join(repo, `${x.expected.file}-meta.xml`))
			? [`${x.expected.file}-meta.xml`]
			: []),
	);
	const zName = className(z.expected.file);
	const zNew = `${zName}Renamed`;
	const zTo = path.posix.join(
		path.posix.dirname(z.expected.file),
		`${zNew}.cls`,
	);
	git("mv", z.expected.file, zTo);
	if (existsSync(path.join(repo, `${z.expected.file}-meta.xml`)))
		git("mv", `${z.expected.file}-meta.xml`, `${zTo}-meta.xml`);
	write(zTo, read(zTo).replace(new RegExp(`\\b${esc(zName)}\\b`, "g"), zNew));
	write(
		z.file,
		read(z.file)
			.split(`@salesforce/apex/${zName}.`)
			.join(`@salesforce/apex/${zNew}.`),
	);
	const cName = path.posix.basename(c.expected.folder);
	const cNew = `${cName}Renamed`;
	const cTo = path.posix.join(path.posix.dirname(c.expected.folder), cNew);
	git("mv", c.expected.folder, cTo);
	for (const f of readdirSync(path.join(repo, cTo)))
		if (f.startsWith(`${cName}.`))
			git("mv", `${cTo}/${f}`, `${cTo}/${cNew}${f.slice(cName.length)}`);
	const tagRe = new RegExp(`(</?c-)${esc(kebab(cName))}(?=[\\s>/])`, "g");
	for (const abs of walk(repo).filter((f) => f.endsWith(".html"))) {
		const text = readFileSync(abs, "utf8");
		const next = text.replace(tagRe, `$1${kebab(cNew)}`);
		if (next !== text) writeFileSync(abs, next);
	}
	git("rm", "-q", "-r", "--", d.expected.folder);
	git("add", "-A");
	git("commit", "-q", "-m", "tz: mutate");
	git("checkout", "-q", "-f", "tz-base");

	const churnProbes = [
		{
			id: "deletedClassImport",
			file: x.file,
			pattern: `@salesforce/apex/${esc(xName)}\\.(\\w+)`,
		},
		{
			id: "renamedClassImport",
			file: z.file,
			pattern: `@salesforce/apex/${esc(zName)}(?:Renamed)?\\.(\\w+)`,
		},
		{
			id: "renamedComponentTag",
			file: c.file,
			pattern: `<c-(${esc(kebab(cName))})(?:-renamed)?(?=[\\s>/])`,
		},
		{
			id: "deletedComponentTag",
			file: d.file,
			pattern: `<c-(${esc(kebab(path.posix.basename(d.expected.folder)))})(?=[\\s>/])`,
		},
		{
			id: "newMethodImport",
			file: `${newDir}/tzChurnProbe.js`,
			pattern: `@salesforce/apex/${esc(wName)}\\.(tzChurnProbe\\w*)`,
		},
		...controls.map((p, i) => ({
			id: `control${i}`,
			file: p.file,
			position: p.position,
		})),
	];
	const readinessProbe = { ...readiness, id: "readiness" };
	const steps = [
		{
			name: "write: add method and new component",
			action: "write",
			state: "edit1",
			files: edit1,
		},
		{
			name: "write: rename method",
			action: "write",
			state: "edit2",
			files: edit2,
		},
		{
			name: "write: revert edits, delete new component",
			action: "write",
			state: "base",
			files: { [w]: wBase, [newDir]: null },
		},
		{
			name: "burst: 40 unsaved keystrokes",
			action: "burst",
			state: "base",
			file: x.file,
			count: 40,
			intervalMs: 20,
		},
		{
			name: "checkout tz-mutate",
			action: "checkout",
			ref: "tz-mutate",
			state: "mutate",
		},
		{
			name: "checkout tz-base",
			action: "checkout",
			ref: "tz-base",
			state: "base",
		},
		{
			name: "checkout tz-mutate (again)",
			action: "checkout",
			ref: "tz-mutate",
			state: "mutate",
		},
		{
			name: "checkout tz-base (again)",
			action: "checkout",
			ref: "tz-base",
			state: "base",
		},
	];
	return {
		states: {
			base: "tz-base",
			edit1: "tz-edit1",
			edit2: "tz-edit2",
			mutate: "tz-mutate",
		},
		readiness: readinessProbe,
		probes: churnProbes,
		steps,
		summary: {
			deletedClass: x.expected.file,
			renamedClass: `${z.expected.file} -> ${zTo}`,
			renamedComponent: `${c.expected.folder} -> ${cTo}`,
			deletedComponent: d.expected.folder,
			editedClass: w,
			newComponent: newDir,
			probes: churnProbes.map(({ id, file }) => ({ id, file })),
			steps: steps.map(({ name, state }) => ({ name, state })),
		},
	};
}
