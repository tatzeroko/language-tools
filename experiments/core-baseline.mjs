// What core answers on fixed inputs, to compare two builds of it.
//
//   node experiments/core-baseline.mjs record <core dist/index.js> <out folder> [corpora folder]
//   node experiments/core-baseline.mjs compare <out folder A> <out folder B>
//   node experiments/core-baseline.mjs time <core dist/index.js> <runs> [corpora folder]
//
// `record` writes one JSON-lines file per corpus: the scan, Apex facts, the
// resolution of every Apex identifier, definitions and hovers at sampled
// positions, references from a sample of names, LWC, link and named indexes,
// template answers, generated typings and their source maps, the answers on
// truncated copies of files (half-typed source), and the signals of
// incremental updates. A small in-memory corpus adds SObject describe files,
// which the public projects do not contain. Paths are written relative to the
// corpus. Long answers are hashed per file, so `compare` names the files that
// differ; record again with TZ_BASELINE_FULL=1 to see the answers themselves.
// `run.json` names the Node version, the core build and each corpus commit;
// `compare` reports a difference in them but does not fail on it.
//
// `time` reports the median of each phase over the runs (loading, Apex facts,
// resolving every identifier, typings and the sampled reference questions),
// for builds that change executable code. Run two builds alternately on an
// idle machine.
//
// To compare against an earlier commit, build it in a separate worktree
// (`git worktree add <dir> <commit> && pnpm -C <dir> install && pnpm -C <dir>
// -F @tatzeroko/core build`) and pass its packages/core/dist/index.js.
//
// The corpora are the test fixture of the VS Code extension and public
// projects pinned like those of accuracy.mjs, cloned into the corpora folder
// (default .corpora) on first use. Nothing is written into them; a clone with
// local changes is refused rather than reset.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);

const FIXTURE = {
	name: "vscode-fixture",
	folder: path.join(
		repositoryRoot,
		"packages/tatzeroko-vscode/test-fixtures/apex-workspace",
	),
};

/** Pinned public projects: Apex-heavy ones as in accuracy.mjs, and LWC. */
const PUBLIC_CORPORA = [
	{
		name: "NPSP",
		repository: "SalesforceFoundation/NPSP",
		commit: "f5072b44781e7f31cb396c6919cfa7d0ead0ec6a",
	},
	{
		name: "NebulaLogger",
		repository: "jongpie/NebulaLogger",
		commit: "b792ac8d8b4eb31b14a164a24951c3cb4125a616",
	},
	{
		name: "apex-recipes",
		repository: "trailheadapps/apex-recipes",
		commit: "2b45b379edd38169e599a496a902e516a61d26c9",
	},
	{
		name: "fflib-apex-common",
		repository: "apex-enterprise-patterns/fflib-apex-common",
		commit: "69ad914b24e1bcbcf5e3f2cb0795c9541895a3a9",
	},
	{
		name: "lwc-recipes",
		repository: "trailheadapps/lwc-recipes",
		commit: "50d63899b65a35f3eee688ba8c7a590fad2f1344",
	},
];

/** Bounds that keep a full record to minutes on the largest corpus. */
const DEFINITIONS_PER_APEX_FILE = 40;
const HOVERS_PER_APEX_FILE = 20;
const REFERENCE_QUERIES_PER_CORPUS = 120;
const POSITIONS_PER_OTHER_FILE = 120;
const INCREMENTAL_FILES = 30;
const INCREMENTAL_OTHER_FILES = 10;
const TRUNCATED_FILES_PER_KIND = 20;
const REFERENCE_QUERIES_FROM_OTHER_FILES = 60;
const SOURCE_MAP_POSITIONS_PER_FILE = 200;

/** `Kind.Ident` in packages/core/src/apex/lexer.ts, which core does not export. */
const IDENTIFIER_KIND = 1;

const isFull = process.env.TZ_BASELINE_FULL === "1";

function corpora(corporaFolder) {
	const folder = path.resolve(corporaFolder);
	mkdirSync(folder, { recursive: true });
	const clones = PUBLIC_CORPORA.map((corpus) => ({
		name: corpus.name,
		folder: checkout(folder, corpus),
	}));
	return [FIXTURE, ...clones];
}

function checkout(folder, { name, repository, commit }) {
	const root = path.join(folder, name);
	const git = (...gitArgs) =>
		execFileSync(
			"git",
			["-C", root, "-c", "core.hooksPath=/dev/null", ...gitArgs],
			{
				encoding: "utf8",
				stdio: ["ignore", "pipe", "inherit"],
			},
		).trim();
	if (!existsSync(path.join(root, ".git"))) {
		execFileSync(
			"git",
			[
				"clone",
				"-q",
				"--filter=blob:none",
				"--no-checkout",
				`https://github.com/${repository}.git`,
				root,
			],
			{ stdio: "inherit" },
		);
	}
	if (
		git("rev-parse", "HEAD") !== commit ||
		!existsSync(path.join(root, "sfdx-project.json"))
	) {
		git("checkout", "-q", commit);
	}
	if (git("rev-parse", "HEAD") !== commit) {
		throw new Error(`${name}: not at ${commit}`);
	}
	if (git("status", "--porcelain", "--untracked-files=all") !== "") {
		throw new Error(`${name}: ${root} has local changes; delete the clone`);
	}
	return root;
}

/**
 * Loads a corpus with the APIs the language server uses, in sorted file order.
 * The server's order differs, and order decides which of two equal answers
 * wins, so the records describe this order only.
 */
async function load(core, root) {
	const scan = await core.scanWorkspace([root]);
	const workspace = new core.SemanticWorkspace();
	workspace.setModel(scan.model);

	const files = [
		...scan.apexFiles,
		...scan.lwcFiles,
		...scan.sobjectFiles,
		...scan.linkFiles,
	].sort();
	const texts = new Map();
	const updateSignals = [];
	for (const file of files) {
		const text = core.isNamedByPath(file) ? "" : readFileSync(file, "utf8");
		texts.set(file, text);
		updateSignals.push(workspace.update(file, text) ? "1" : "0");
	}

	return { scan, workspace, texts, updateSignals: updateSignals.join("") };
}

async function record(corePath, outFolder, corporaFolder) {
	const core = createRequire(import.meta.url)(path.resolve(corePath));
	mkdirSync(outFolder, { recursive: true });

	const corpusList = corpora(corporaFolder);
	writeFileSync(
		path.join(outFolder, RUN_FILE),
		`${JSON.stringify(runDescription(corePath), null, 2)}\n`,
	);

	for (const corpus of corpusList) {
		const started = performance.now();
		const lines = await recordCorpus(core, corpus.folder);
		writeFileSync(
			path.join(outFolder, `${corpus.name}.jsonl`),
			`${lines.join("\n")}\n`,
		);
		console.log(
			`${corpus.name}: ${lines.length} records, ${Math.round(performance.now() - started)} ms`,
		);
	}

	const describedLines = recordDescribed(core);
	writeFileSync(
		path.join(outFolder, "described.jsonl"),
		`${describedLines.join("\n")}\n`,
	);
	console.log(`described: ${describedLines.length} records`);
}

const RUN_FILE = "run.json";

/** What a record depends on besides the corpora's content. */
function runDescription(corePath) {
	const coreFolder = path.dirname(path.resolve(corePath));
	const coreFiles = [];
	const collect = (folder) => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const entryPath = path.join(folder, entry.name);
			if (entry.isDirectory()) {
				collect(entryPath);
			} else if (entry.name.endsWith(".js")) {
				coreFiles.push(entryPath);
			}
		}
	};
	collect(coreFolder);

	const coreHash = createHash("sha256");
	for (const file of coreFiles.sort()) {
		coreHash.update(path.relative(coreFolder, file));
		coreHash.update(readFileSync(file));
	}

	return {
		node: process.version,
		core: coreHash.digest("hex").slice(0, 24),
		corpora: Object.fromEntries(
			PUBLIC_CORPORA.map(({ name, commit }) => [name, commit]),
		),
	};
}

async function recordCorpus(core, root) {
	const lines = [];
	const relative = (value) => value.split(root).join("<root>");
	const write = (section, key, value) => {
		const json = relative(stringify(value));
		const recorded =
			isFull || json.length <= 200 ? JSON.parse(json) : hash(json);
		lines.push(
			JSON.stringify({ section, key: relative(key), value: recorded }),
		);
	};

	const { scan, workspace, texts, updateSignals } = await load(core, root);
	write("scan", "projects", scan.model.projects);
	write("scan", "files", {
		apex: sorted(scan.apexFiles),
		lwc: sorted(scan.lwcFiles),
		sobject: sorted(scan.sobjectFiles),
		link: sorted(scan.linkFiles),
	});
	write("load", "update signals", updateSignals);
	write("load", "declaration version", workspace.apex.declarationVersion);
	write("load", "paths", sorted(workspace.paths()));

	recordApex(core, workspace, scan, texts, write);
	await recordReferences(core, workspace, scan, texts, write);
	await recordOtherFiles(core, workspace, scan, texts, write);
	recordTruncated(core, workspace, scan, texts, write);
	recordPaths(core, root, scan, write);

	for (const project of scan.model.projects) {
		const { model, apex, lwc, sobjects, named } = workspace;
		const typings = core.expandTypings(
			core.generateTypings(
				{ model, index: apex, lwc, sobjects, named },
				project,
			),
		);
		write("typings", `${project.root} modules`, typings.modules);
		for (const [file, content] of Object.entries(typings.files).sort()) {
			write("typings", file, content);
		}
		recordSourceMaps(core, typings.files, write);
		write("named", `${project.root} visible`, named.visible(project));
		write("lwc", `${project.root} components`, [...lwc.components(project)]);
	}

	recordIncremental(workspace, scan, texts, write);
	recordOtherIncremental(workspace, scan, texts, write);
	recordModelChanges(core, workspace, scan, texts, write);
	return lines;
}

function recordApex(core, workspace, scan, texts, write) {
	for (const file of sorted(scan.apexFiles)) {
		const text = texts.get(file);
		write("facts", file, core.extractApexFacts(text, new core.SymbolPool()));
		write("index facts", file, workspace.apex.facts(file));
		write(
			"types in",
			file,
			workspace.apex
				.typesIn(file)
				.map(({ type, unit }) => [type.name, type.outer, unit?.packageName]),
		);

		const { tokens, identifiers, resolutions, memberAccesses } = resolveAll(
			workspace,
			file,
			text,
		);
		write("resolve", file, resolutions);
		write("member accesses", file, memberAccesses);

		// Starts and ends: an offset touching the end of a name also finds it.
		const definitionOffsets = spread(
			identifiers,
			DEFINITIONS_PER_APEX_FILE,
		).flatMap((token) => [tokens.start[token], tokens.end[token]]);
		write(
			"definitions",
			file,
			definitionOffsets.map((offset) => [
				offset,
				workspace.definitions(file, text, offset),
			]),
		);
		const hoverOffsets = spread(identifiers, HOVERS_PER_APEX_FILE).map(
			(token) => tokens.start[token],
		);
		write(
			"apex hover",
			file,
			hoverOffsets.map((offset) => [
				offset,
				workspace.apexHover(file, text, offset),
			]),
		);
	}
}

/** Every identifier of a file resolved, as an unsaved text would be. */
function resolveAll(workspace, file, text) {
	const resolver = workspace.resolver(file, text);
	const { tokens } = resolver;
	const resolutions = [];
	const identifiers = [];
	for (let token = 0; token < tokens.count; token++) {
		if (tokens.kind[token] !== IDENTIFIER_KIND) {
			continue;
		}
		identifiers.push(token);
		const result = resolver.resolveToken(token);
		const undecided =
			result.references.length === 0
				? [
						resolver.isUndecided(token, false),
						resolver.isUndecided(token, true),
					]
				: [];
		resolutions.push([token, describeResult(result), undecided]);
	}

	return {
		tokens,
		identifiers,
		resolutions,
		memberAccesses: [...resolver.memberAccesses()],
	};
}

/**
 * References asked from a sample of declarations: Apex types and members, and
 * the start of each component script. Each is a file and a name's offset.
 */
function referenceQueries(workspace, scan, texts) {
	const candidates = [];
	for (const file of sorted(scan.apexFiles)) {
		for (const type of workspace.apex.typesIn(file)) {
			candidates.push([file, type.type.offset]);
			for (const member of type.type.members) {
				candidates.push([file, member.offset]);
			}
		}
	}
	for (const file of sorted(scan.lwcFiles).filter((file) =>
		file.endsWith(".js"),
	)) {
		candidates.push([file, 0]);
	}

	return spread(candidates, REFERENCE_QUERIES_PER_CORPUS).map(
		([file, offset]) => [
			file,
			offset === 0 ? 0 : identifierAt(texts.get(file), offset),
		],
	);
}

async function recordReferences(core, workspace, scan, texts, write) {
	const readText = async (file) =>
		texts.get(file) ?? readFileSync(file, "utf8");
	for (const [file, nameOffset] of referenceQueries(workspace, scan, texts)) {
		const report = await workspace.references(
			file,
			texts.get(file),
			nameOffset,
			readText,
		);
		write("references", `${file}@${nameOffset}`, report);
	}
	for (const file of sorted(scan.lwcFiles).filter((file) =>
		file.endsWith(".js"),
	)) {
		write("component uses", file, workspace.componentUses(file));
	}

	// Labels, fields, objects and component attributes, from where they are
	// declared or used outside Apex.
	const otherCandidates = [];
	for (const file of sorted(
		new Set([...scan.linkFiles, ...scan.sobjectFiles, ...scan.lwcFiles]),
	)) {
		const text = texts.get(file);
		const offsets = scan.lwcFiles.includes(file)
			? wordStarts(text)
			: core.metadataLinks(file, text).map(({ offset }) => offset);
		for (const offset of offsets) {
			otherCandidates.push([file, offset]);
		}
	}
	for (const [file, offset] of spread(
		otherCandidates,
		REFERENCE_QUERIES_FROM_OTHER_FILES,
	)) {
		const report = await workspace.references(
			file,
			texts.get(file),
			offset,
			readText,
		);
		write("references", `${file}@${offset}`, report);
	}
}

async function recordOtherFiles(core, workspace, scan, texts, write) {
	const readText = async (file) =>
		texts.get(file) ?? readFileSync(file, "utf8");

	for (const file of sorted(scan.lwcFiles)) {
		const text = texts.get(file);
		write("lwc entry", file, workspace.lwc.entry(file));
		const offsets = spread(wordStarts(text), POSITIONS_PER_OTHER_FILE);
		write(
			"definitions",
			file,
			offsets.map((offset) => [
				offset,
				workspace.definitions(file, text, offset),
			]),
		);
		write(
			"module at",
			file,
			offsets.map((offset) => [offset, workspace.moduleAt(file, text, offset)]),
		);

		if (file.endsWith(".html")) {
			const hovers = [];
			const completions = [];
			for (const offset of offsets) {
				hovers.push([
					offset,
					await workspace.templateHover(file, text, offset, readText),
				]);
				completions.push([
					offset,
					core.completeInTemplate(
						workspace.lwc,
						workspace.model,
						file,
						text,
						offset,
					),
				]);
			}
			write("template hover", file, hovers);
			write("template completion", file, completions);
		}
	}

	// Object and field files may be both: each is read once.
	for (const file of sorted(
		new Set([...scan.linkFiles, ...scan.sobjectFiles]),
	)) {
		const text = texts.get(file);
		const links = core.metadataLinks(file, text);
		write("links", file, links);
		const offsets = [
			...links.map(({ offset }) => offset),
			...spread(wordStarts(text), POSITIONS_PER_OTHER_FILE),
		];
		write(
			"definitions",
			file,
			spread(offsets, POSITIONS_PER_OTHER_FILE).map((offset) => [
				offset,
				workspace.definitions(file, text, offset),
			]),
		);
		for (const target of new Set(links.map((link) => link.target))) {
			write("link uses", `${file} ${target}`, workspace.links.usesOf(target));
		}
	}
}

/**
 * Answers on copies of files cut at a third and two thirds, as while typing:
 * unbalanced brackets, unterminated strings and comments, half a template.
 * The copies are unsaved text; the index keeps the whole files.
 */
function recordTruncated(core, workspace, scan, texts, write) {
	// Distinct cuts only, so that no key repeats; empty files have none.
	const cuts = (text) =>
		text.length < 3
			? []
			: [Math.floor(text.length / 3), Math.floor((text.length * 2) / 3)];

	for (const file of spread(sorted(scan.apexFiles), TRUNCATED_FILES_PER_KIND)) {
		const text = texts.get(file);
		for (const cut of cuts(text)) {
			const truncated = text.slice(0, cut);
			const key = `${file}@${cut}`;
			write(
				"truncated facts",
				key,
				core.extractApexFacts(truncated, new core.SymbolPool()),
			);
			const { resolutions, memberAccesses } = resolveAll(
				workspace,
				file,
				truncated,
			);
			write("truncated resolve", key, resolutions);
			write("truncated member accesses", key, memberAccesses);
		}
	}

	const otherFiles = sorted(
		new Set([...scan.lwcFiles, ...scan.linkFiles, ...scan.sobjectFiles]),
	);
	for (const file of spread(otherFiles, TRUNCATED_FILES_PER_KIND)) {
		const text = texts.get(file);
		for (const cut of cuts(text)) {
			const truncated = text.slice(0, cut);
			const key = `${file}@${cut}`;
			const offsets = spread(wordStarts(truncated), POSITIONS_PER_OTHER_FILE);
			write(
				"truncated definitions",
				key,
				offsets.map((offset) => [
					offset,
					workspace.definitions(file, truncated, offset),
					workspace.moduleAt(file, truncated, offset),
				]),
			);
			if (file.endsWith(".html")) {
				write(
					"truncated template completion",
					key,
					offsets.map((offset) =>
						core.completeInTemplate(
							workspace.lwc,
							workspace.model,
							file,
							truncated,
							offset,
						),
					),
				);
			}
		}
	}
}

/** Which paths a watcher passes on, for the corpus's files and edge cases. */
function recordPaths(core, root, scan, write) {
	const scanned = sorted(
		new Set([
			...scan.apexFiles,
			...scan.lwcFiles,
			...scan.sobjectFiles,
			...scan.linkFiles,
		]),
	);
	write(
		"relevant paths",
		"scanned",
		scanned
			.map((file) => (core.isRelevantPath(root, file) ? "1" : "0"))
			.join(""),
	);

	const syntheticPaths = [
		"force-app/main/default/classes/New.cls",
		"node_modules/pkg/classes/A.cls",
		".sfdx/tools/sobjects/standardObjects/Account.cls",
		".sfdx/tools/sobjects/customObjects/Thing__c.cls",
		".sfdx/other/A.cls",
		"force-app/main/default/lwc/widget/__tests__/widget.test.js",
		"force-app/main/default/lwc/widget/widget.js",
		"force-app/main/default/labels/CustomLabels.labels-meta.xml",
		"sfdx-project.json",
		"README.md",
	];
	write(
		"relevant paths",
		"synthetic",
		syntheticPaths.map((relativePath) => [
			relativePath,
			core.isRelevantPath(root, `${root}/${relativePath}`),
		]),
	);
}

/** The original position of sampled generated positions, for each map. */
function recordSourceMaps(core, files, write) {
	for (const [file, content] of Object.entries(files).sort()) {
		const map = files[`${file}.map`];
		if (map === undefined) {
			continue;
		}

		const positions = [];
		const lines = content.split("\n");
		for (let line = 0; line < lines.length; line++) {
			for (const match of lines[line].matchAll(/[\w$]+/g)) {
				positions.push([line, match.index]);
			}
		}
		write(
			"source map",
			file,
			spread(positions, SOURCE_MAP_POSITIONS_PER_FILE).map(([line, column]) => [
				line,
				column,
				core.originalPosition(map, line, column),
			]),
		);
	}
}

/**
 * Edits that keep declarations, edits that change them, and a removal, each
 * undone, with the answers before and after.
 */
function recordIncremental(workspace, scan, texts, write) {
	const files = spread(sorted(scan.apexFiles), INCREMENTAL_FILES);
	const signals = [];
	for (const file of files) {
		const text = texts.get(file);
		const before = workspace.apex.declarationVersion;
		signals.push([
			"body",
			workspace.update(file, `${text}\n// baseline edit\n`),
			workspace.apex.declarationVersion - before,
		]);
		signals.push([
			"declaration",
			workspace.update(
				file,
				`${text}\nclass BaselineAdded { void baselineMethod() {} }\n`,
			),
			workspace.apex.declarationVersion - before,
		]);
		signals.push([
			"restore",
			workspace.update(file, text),
			workspace.apex.declarationVersion - before,
		]);
	}
	write("incremental", "edits", signals);

	if (files.length > 0) {
		const [file] = files;
		const text = texts.get(file);
		workspace.remove(file);
		write("incremental", "after remove", {
			version: workspace.apex.declarationVersion,
			definitions: workspace.definitions(file, text, identifierAt(text, 0)),
			paths: sorted(workspace.paths()).length,
		});
		write("incremental", "re-add", workspace.update(file, text));
		const resolver = workspace.resolver(file, text);
		const resolutions = [];
		for (const token of resolver.memberAccesses()) {
			resolutions.push(describeResult(resolver.resolveToken(token)));
		}
		write("incremental", "resolve after re-add", resolutions);
	}
}

/**
 * LWC and metadata files edited, removed and added again, with the answers
 * that depend on them.
 */
function recordOtherIncremental(workspace, scan, texts, write) {
	const files = spread(
		sorted(new Set([...scan.lwcFiles, ...scan.linkFiles])),
		INCREMENTAL_OTHER_FILES,
	);
	const answersAt = (file, text) =>
		spread(wordStarts(text), 10).map((offset) =>
			workspace.definitions(file, text, offset),
		);

	for (const file of files) {
		const text = texts.get(file);
		const edited = `${text}\n`;
		const steps = [];
		steps.push([
			"edit",
			workspace.update(file, edited),
			answersAt(file, edited),
		]);
		steps.push([
			"restore",
			workspace.update(file, text),
			answersAt(file, text),
		]);
		workspace.remove(file);
		steps.push([
			"remove",
			sorted(workspace.paths()).length,
			answersAt(file, text),
			workspace.lwc.entry(file) !== undefined,
		]);
		steps.push(["re-add", workspace.update(file, text), answersAt(file, text)]);
		write("incremental other", file, steps);
	}
}

/** The same model set again, and manifests with problems. */
function recordModelChanges(core, workspace, scan, texts, write) {
	const [file] = sorted(scan.apexFiles);
	const answers = () =>
		file === undefined
			? []
			: spread(wordStarts(texts.get(file)), 20).map((offset) =>
					workspace.definitions(file, texts.get(file), offset),
				);

	workspace.setModel(scan.model);
	write("model", "answers after the model is set again", answers());

	const manifests = [
		"",
		"not json",
		"[]",
		"{}",
		'{"packageDirectories":[]}',
		'{"packageDirectories":[{"path":"../outside"}]}',
		'{"packageDirectories":[{"package":"NoPath"}]}',
		'{"namespace":7,"packageDirectories":[{"path":"app","package":"App","dependencies":[{"package":"Lib@1.0.0-1"},{"package":"04t000000000001AAA"},{"package":"Alias"},{"versionNumber":"1"}]}],"packageAliases":{"Alias":"04t000000000002AAA","Lib@1.0.0-1":"04t000000000003AAA","Bad":5}}',
	];
	write(
		"manifests",
		"parsed",
		manifests.map((manifest) =>
			core.parseProject("/m/sfdx-project.json", manifest),
		),
	);
}

/**
 * Standard objects described by Salesforce's extension, which none of the
 * pinned projects contains, so they are written here, in the form of
 * packages/core/test/soql-described.test.ts.
 */
function recordDescribed(core) {
	const lines = [];
	const write = (section, key, value) => {
		lines.push(
			JSON.stringify({ section, key, value: JSON.parse(stringify(value)) }),
		);
	};

	const describeFolder = "/w/.sfdx/tools/sobjects/standardObjects";
	const query = "/w/app/classes/Q.cls";
	const files = {
		[`${describeFolder}/Contact.cls`]: [
			"global class Contact {",
			"    global Id Id;",
			"    global Account Account;",
			"    global Id AccountId;",
			"    global String FirstName;",
			"    global SObject Owner;",
			"}",
		].join("\n"),
		[`${describeFolder}/Account.cls`]: [
			"global class Account {",
			"    global String Name;",
			"    global String AccountNumber;",
			"    global List<Contact> Contacts;",
			"}",
		].join("\n"),
		[query]: [
			"public class Q {",
			"\tvoid q() {",
			"\t\tList<Contact> found = [SELECT FirstName, Account.Name, Account.AccountNumber, Owner.Name,",
			"\t\t\t(SELECT Name FROM Contacts) FROM Contact c WHERE Account.AccountNumber != NULL];",
			"\t\tContact one = found[0];",
			"\t\tString name = one.Account.Name + one.FirstName;",
			"\t\tAccount account = new Account(Name = 'x');",
			"\t}",
			"}",
		].join("\n"),
		"/w/app/lwc/card/card.js": [
			"import { LightningElement, api } from 'lwc';",
			"import NAME from '@salesforce/schema/Account.Name';",
			"import FIRST from '@salesforce/schema/Contact.FirstName';",
			"import ACCOUNT_NAME from '@salesforce/schema/Contact.Account.Name';",
			"export default class Card extends LightningElement { @api recordId; }",
		].join("\n"),
	};

	const workspace = new core.SemanticWorkspace();
	const project = core.parseProject(
		"/w/sfdx-project.json",
		'{"packageDirectories":[{"path":"app"}]}',
	);
	workspace.setModel(new core.WorkspaceModel([project]));
	for (const [file, text] of Object.entries(files)) {
		write("update", file, workspace.update(file, text));
	}

	for (const [file, text] of Object.entries(files)) {
		const offsets = identifierStarts(text);
		write(
			"definitions",
			file,
			offsets.map((offset) => [
				offset,
				workspace.definitions(file, text, offset),
			]),
		);
	}
	write(
		"resolve",
		query,
		resolveAll(workspace, query, files[query]).resolutions,
	);
	write(
		"apex hover",
		query,
		identifierStarts(files[query]).map((offset) => [
			offset,
			workspace.apexHover(query, files[query], offset),
		]),
	);

	const { model, apex, lwc, sobjects, named } = workspace;
	const typings = core.expandTypings(
		core.generateTypings({ model, index: apex, lwc, sobjects, named }, project),
	);
	for (const [file, content] of Object.entries(typings.files).sort()) {
		write("typings", file, content);
	}

	workspace.remove(`${describeFolder}/Account.cls`);
	write(
		"definitions after removing Account",
		query,
		identifierStarts(files[query]).map((offset) =>
			workspace.definitions(query, files[query], offset),
		),
	);
	return lines;
}

async function time(corePath, runs, corporaFolder) {
	const core = createRequire(import.meta.url)(path.resolve(corePath));
	for (const corpus of corpora(corporaFolder)) {
		const phases = {
			load: [],
			facts: [],
			resolve: [],
			typings: [],
			references: [],
		};
		for (let run = 0; run < runs; run++) {
			let started = performance.now();
			const { scan, workspace, texts } = await load(core, corpus.folder);
			phases.load.push(performance.now() - started);

			started = performance.now();
			for (const file of scan.apexFiles) {
				core.extractApexFacts(texts.get(file), new core.SymbolPool());
			}
			phases.facts.push(performance.now() - started);

			started = performance.now();
			for (const file of scan.apexFiles) {
				const resolver = workspace.resolver(file, texts.get(file));
				for (let token = 0; token < resolver.tokens.count; token++) {
					if (resolver.tokens.kind[token] === IDENTIFIER_KIND) {
						resolver.resolveToken(token);
					}
				}
			}
			phases.resolve.push(performance.now() - started);

			started = performance.now();
			for (const project of scan.model.projects) {
				const { model, apex, lwc, sobjects, named } = workspace;
				core.generateTypings(
					{ model, index: apex, lwc, sobjects, named },
					project,
				);
			}
			phases.typings.push(performance.now() - started);

			started = performance.now();
			const readText = async (file) =>
				texts.get(file) ?? readFileSync(file, "utf8");
			for (const [file, nameOffset] of referenceQueries(
				workspace,
				scan,
				texts,
			)) {
				await workspace.references(file, texts.get(file), nameOffset, readText);
			}
			phases.references.push(performance.now() - started);
		}
		const medians = Object.entries(phases).map(
			([phase, samples]) => `${phase} ${median(samples).toFixed(0)} ms`,
		);
		console.log(`${corpus.name}: ${medians.join(", ")}`);
	}
}

function compare(folderA, folderB) {
	let isSame = true;
	const names = new Set([...readdirSync(folderA), ...readdirSync(folderB)]);
	names.delete(RUN_FILE);
	const runOf = (folder) =>
		existsSync(path.join(folder, RUN_FILE))
			? JSON.parse(readFileSync(path.join(folder, RUN_FILE), "utf8"))
			: {};
	const runA = runOf(folderA);
	const runB = runOf(folderB);
	for (const field of ["node", "core", "corpora"]) {
		if (stringify(runA[field]) !== stringify(runB[field])) {
			console.log(
				`note: ${field} differs: ${stringify(runA[field])} vs ${stringify(runB[field])}`,
			);
		}
	}

	for (const name of [...names].sort()) {
		const read = (folder) =>
			existsSync(path.join(folder, name))
				? readFileSync(path.join(folder, name), "utf8").trim().split("\n")
				: [];
		const linesA = read(folderA);
		const linesB = read(folderB);
		const recordsB = new Map(linesB.map((line) => [keyOf(line), line]));
		const differences = [];
		for (const line of linesA) {
			if (recordsB.get(keyOf(line)) !== line) {
				differences.push(keyOf(line));
			}
			recordsB.delete(keyOf(line));
		}
		differences.push(...[...recordsB.keys()].map((key) => `only in B: ${key}`));
		if (linesA.length !== linesB.length) {
			differences.push(`record count ${linesA.length} vs ${linesB.length}`);
		}
		console.log(
			`${differences.length === 0 ? "same" : "DIFF"} ${name}: ${linesA.length} records`,
		);
		for (const difference of differences.slice(0, 20)) {
			console.log(`  ${difference}`);
		}
		isSame &&= differences.length === 0;
	}
	return isSame;
}

/** Section and key of a record, which identify it within a corpus. */
function keyOf(line) {
	const { section, key } = JSON.parse(line);
	return `${section} ${key}`;
}

function describeResult({ references, receiver }) {
	return {
		receiver,
		references: references.map((reference) => {
			switch (reference.kind) {
				case "type":
					return [
						"type",
						describeType(reference.target),
						reference.target.visibility,
					];
				case "member":
					return [
						"member",
						describeType(reference.owner),
						reference.member.name,
						reference.member.offset,
						describeType(reference.via),
						reference.via.visibility,
					];
				case "sobjectField":
					return ["sobjectField", reference.object, reference.field];
				default:
					return ["variable", reference.offset, reference.use];
			}
		}),
	};
}

const describeType = ({ file, type }) => [
	file,
	type.outer,
	type.name,
	type.offset,
];

/** At most `count` items, spread evenly over the list, in order. */
function spread(items, count) {
	if (items.length <= count) {
		return items;
	}
	const step = items.length / count;
	return Array.from(
		{ length: count },
		(_, index) => items[Math.floor(index * step)],
	);
}

function sorted(items) {
	return [...items].sort();
}

/** Start of the identifier at or after an offset. */
function identifierAt(text, offset) {
	const match = /[A-Za-z_$][\w$]*/g;
	match.lastIndex = offset;
	return match.exec(text)?.index ?? offset;
}

/** Inside each word, which may span `.`, `:`, `/` and `-`. */
function wordStarts(text) {
	return [...text.matchAll(/[A-Za-z_$@<][\w$.:/-]*/g)].map(
		(match) => match.index + 1,
	);
}

/** The start of each identifier, including those after a `.`. */
function identifierStarts(text) {
	return [...text.matchAll(/[A-Za-z_$][\w$]*/g)].map((match) => match.index);
}

/** JSON with maps, sets and typed arrays written out, and projects by root. */
function stringify(value) {
	return JSON.stringify(value ?? null, (key, item) => {
		// Units point back at their project: name it by its root instead.
		if (key === "project" && typeof item?.root === "string") {
			return { root: item.root };
		}
		if (item instanceof Map) {
			return { map: [...item] };
		}
		if (item instanceof Set) {
			return { set: [...item] };
		}
		if (ArrayBuffer.isView(item)) {
			return { typed: Array.from(item) };
		}
		return item;
	});
}

const hash = (text) =>
	`sha256:${createHash("sha256").update(text).digest("hex").slice(0, 24)}`;

function median(samples) {
	const ordered = [...samples].sort((first, second) => first - second);
	return ordered[Math.floor(ordered.length / 2)];
}

const [command, ...args] = process.argv.slice(2);
if (command === "record") {
	await record(args[0], args[1], args[2] ?? ".corpora");
} else if (command === "compare") {
	process.exit(compare(args[0], args[1]) ? 0 : 1);
} else if (command === "time") {
	await time(args[0], Number(args[1] ?? 5), args[2] ?? ".corpora");
} else {
	console.error(
		"usage: record <core> <out> [corpora] | compare <a> <b> | time <core> <runs> [corpora]",
	);
	process.exit(2);
}
