// Accuracy on pinned public projects, with limits that may only be tightened.
// Needs nothing but git and npm; the external checker in experiments/oracle is separate.
// node accuracy.mjs <folder for clones>
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const core = createRequire(import.meta.url)("../packages/core/dist/index.js");
const CORPORA = [
	{
		name: "NPSP",
		repository: "SalesforceFoundation/NPSP",
		commit: "f5072b4",
		contradictions: 2,
		resolved: 41151,
		// 43965 until e57cd8c: it counted 32 type names in type positions
		// (`GiftBatch(GiftBatchId giftBatchId)`) read as same-named variables.
		bareNames: 43933,
	},
	{
		name: "NebulaLogger",
		repository: "jongpie/NebulaLogger",
		commit: "b792ac8",
		contradictions: 98,
		resolved: 15228,
		bareNames: 7189,
	},
	{
		name: "apex-recipes",
		repository: "trailheadapps/apex-recipes",
		commit: "2b45b37",
		contradictions: 1,
		resolved: 1150,
		bareNames: 1264,
	},
	{
		name: "fflib-apex-common",
		repository: "apex-enterprise-patterns/fflib-apex-common",
		commit: "69ad914",
		contradictions: 0,
		resolved: 1395,
		bareNames: 1828,
	},
];
const BUILT_IN =
	/^(tostring|equals|hashcode|clone|name|ordinal|values|valueof|getmessage|class|this|adderror|gettypename|getstacktracestring|getcause|getlinenumber|setmessage|initcause)$/i;
const folder = path.resolve(process.argv[2] ?? ".corpora");
mkdirSync(folder, { recursive: true });
let failed = false;

for (const corpus of CORPORA) {
	const root = path.join(folder, corpus.name);
	const git = (...args) =>
		execFileSync(
			"git",
			["-C", root, "-c", "core.hooksPath=/dev/null", ...args],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
		).trim();
	if (!existsSync(path.join(root, ".git")))
		execFileSync(
			"git",
			[
				"clone",
				"-q",
				"--filter=blob:none",
				"--no-checkout",
				`https://github.com/${corpus.repository}.git`,
				root,
			],
			{ stdio: "inherit" },
		);
	if (
		!git("rev-parse", "HEAD").startsWith(corpus.commit) ||
		!existsSync(path.join(root, "sfdx-project.json"))
	)
		git("checkout", "-q", corpus.commit);

	const started = performance.now();
	const scan = await core.scanWorkspace([root]);
	const ws = new core.SemanticWorkspace();
	ws.setModel(scan.model);
	for (const f of [...scan.apexFiles, ...scan.lwcFiles, ...scan.sobjectFiles])
		ws.update(f, readFileSync(f, "utf8"));
	const complete = (owner) => ws.apex.ancestors(owner).complete;
	const found = { contradictions: 0, resolved: 0, bareNames: 0 };
	for (const file of scan.apexFiles) {
		const text = readFileSync(file, "utf8");
		const resolver = new core.FileResolver(ws.apex, file, text);
		const { tokens } = resolver;
		for (const token of resolver.memberAccesses()) {
			const { references, receiver } = resolver.resolveToken(token);
			if (references[0]?.kind === "member") found.resolved++;
			if (references.length > 0 || !receiver || receiver.type.endsWith("[]"))
				continue;
			const target = ws.apex.resolveType(receiver.type, receiver.file);
			// Valid code has no member that its receiver's type lacks.
			if (
				target.length === 1 &&
				complete(target[0]) &&
				!BUILT_IN.test(text.slice(tokens.start[token], tokens.end[token]))
			)
				found.contradictions++;
		}
		const full = ws.resolver(file, text);
		const word = (i) =>
			i >= 0 && i < tokens.count
				? text.slice(tokens.start[i], tokens.end[i])
				: "";
		const types = ws.apex.typesIn(file);
		for (let i = 0; i < tokens.count; i++) {
			if (tokens.kind[i] !== 1 || tokens.kind[i - 1] === 46) continue;
			if (word(i + 1) === "=" && /[(,]/.test(word(i - 1))) continue;
			const name = word(i).toLowerCase();
			const called = word(i + 1) === "(";
			const inside = types.filter(
				({ type }) =>
					type.offset < tokens.start[i] && tokens.start[i] < type.end,
			);
			const isMember = inside.some(({ type }) =>
				type.members.some(
					(m) =>
						m.name.toLowerCase() === name &&
						(m.kind === "method") === called &&
						m.kind !== "constructor" &&
						m.kind !== "enumValue",
				),
			);
			if (
				isMember &&
				full
					.resolveToken(i)
					.references.some((r) => r.kind === "member" || r.kind === "variable")
			)
				found.bareNames++;
		}
	}
	const problems = [];
	if (found.contradictions > corpus.contradictions)
		problems.push(
			`contradictions ${found.contradictions} > ${corpus.contradictions}`,
		);
	if (found.resolved < corpus.resolved)
		problems.push(`resolved ${found.resolved} < ${corpus.resolved}`);
	if (found.bareNames < corpus.bareNames)
		problems.push(`bareNames ${found.bareNames} < ${corpus.bareNames}`);
	if (problems.length) failed = true;
	console.log(
		problems.length ? "FAIL" : "ok  ",
		corpus.name,
		JSON.stringify(found),
		`${Math.round(performance.now() - started)}ms`,
		problems.join("; "),
	);
}
process.exit(failed ? 1 : 0);
