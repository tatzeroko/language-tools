// Accuracy probes with expected targets derived from the files alone (regular
// expressions over source text and metadata file names). Nothing here imports
// Tatzeroko code, so the expectations are independent of what is measured.
//
// Kinds (a position, the expected target, and how hover/completion are judged):
//   apexImport   `@salesforce/apex/Class.method` in LWC JS/TS. Target: the
//                Class.cls of the same sfdx project, on a line that declares
//                `method(`. Completion after `Class.` must offer `method`.
//   schemaImport `@salesforce/schema/Object.Field` (two segments) or
//                `@salesforce/schema/Object` whose .field-meta.xml /
//                .object-meta.xml exists in the project. Relationship paths
//                (three or more segments) and standard fields without a
//                metadata file are not probed.
//   childTag     `<c-foo-bar` in an LWC template. Target: any file of the
//                component folder lwc/fooBar in the same project.
//                Completion after `<c-` must offer `c-foo-bar`.
//   apexClassRef `new Foo(` or `Foo.bar(` in Apex, where Foo.cls is a
//                top-level class of the same project (not the current class).
//                Target: Foo.cls on its `class Foo` line. No completion probe.
//                Names that are also variables of the file (`Foo foo`, Apex is
//                case-insensitive) or platform types are left out: ambiguous.
//   labelImport  `@salesforce/label/c.Name` in LWC scripts. Target: the
//                `<fullName>` line of that label. Hover must show `string`.
//   apexLabel    `Label.Name` / `System.Label.Name` in Apex. Same target.
//   markupLabel  `$Label.c.Name` (Aura markup and JS) or `$Label.Name`
//                (Visualforce). Same target.
//   permissionImport / resourceImport / channelImport
//                `@salesforce/customPermission/Name`, `.../resourceUrl/Name`,
//                `.../messageChannel/Name__c`. Target: the metadata file (any
//                file of a static resource). Permission hover must show
//                `boolean`.
//   apiAttribute `<c-foo record-id=` in a template, where foo's script has
//                `@api recordId`. Target: that line of the script.
//   cmdtField    `<field>Name__c</field>` in a custom metadata record. Target:
//                the field file of `Type__mdt`.
//   markupApex   Aura `controller="Foo"`, Visualforce `controller="Foo"` and
//                `extensions="A,B"`, Flow apex action `<actionName>Foo`.
//                Target: Foo.cls on its `class Foo` line.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const SKIP_DIRS = new Set([
	".git",
	"node_modules",
	".sfdx",
	".sf",
	".vscode",
	".husky",
	"__tests__",
	"__mocks__",
	"jest-mocks",
	".localdevserver",
]);

export function walk(root, out = []) {
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			if (!SKIP_DIRS.has(entry.name)) walk(path.join(root, entry.name), out);
		} else if (entry.isFile()) out.push(path.join(root, entry.name));
	}
	return out;
}

/** sfdx projects under `root`: { root, namespace, files }. Nested ones own their subtree. */
export function findProjects(root) {
	const files = walk(root);
	const roots = files
		.filter((f) => path.basename(f) === "sfdx-project.json")
		.map((f) => path.dirname(f))
		.sort((a, b) => b.length - a.length);
	const projects = roots.map((r) => {
		let namespace = "";
		try {
			namespace =
				JSON.parse(readFileSync(path.join(r, "sfdx-project.json"), "utf8"))
					.namespace ?? "";
		} catch {}
		return { root: r, namespace, files: [] };
	});
	for (const f of files) {
		const owner = projects.find((p) => f.startsWith(p.root + path.sep));
		owner?.files.push(f);
	}
	return projects.sort((a, b) => a.root.localeCompare(b.root));
}

const lineCol = (text, offset) => {
	const before = text.slice(0, offset);
	const line = before.split("\n").length - 1;
	return { line, character: offset - before.lastIndexOf("\n") - 1 };
};

/** Replaces comments and string contents with spaces, keeping offsets. */
function blankApex(text) {
	return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'/g, (m) =>
		m.replace(/[^\n]/g, " "),
	);
}

const MODIFIER =
	"(?:public|private|global|protected|static|override|virtual|abstract|webservice|testmethod|final|transient)";

const memo = new Map();
const cached = (key, compute) => {
	if (!memo.has(key)) memo.set(key, compute());
	return memo.get(key);
};
const readCached = (f) => cached(`text:${f}`, () => readFileSync(f, "utf8"));

function methodLines(text, method) {
	const re = new RegExp(
		`^[ \\t]*(?:@\\w+(?:\\([^)]*\\))?\\s*)*(?:${MODIFIER}\\s+)+[\\w<>\\[\\],.\\s]*?\\b${method}\\s*\\(`,
		"gim",
	);
	const blank = blankApex(text);
	const lines = new Set();
	for (const m of blank.matchAll(re)) {
		const at = m.index + m[0].search(new RegExp(`\\b${method}\\s*\\($`, "i"));
		lines.add(lineCol(text, at).line);
	}
	return [...lines];
}

function classLine(text, name) {
	const m = blankApex(text).match(
		new RegExp(`\\b(?:class|interface|enum)\\s+${name}\\b`, "i"),
	);
	return m ? [lineCol(text, m.index).line] : [];
}

export const KINDS = [
	"apexImport",
	"schemaImport",
	"childTag",
	"apexClassRef",
	"labelImport",
	"apexLabel",
	"markupLabel",
	"permissionImport",
	"resourceImport",
	"channelImport",
	"apiAttribute",
	"cmdtField",
	"markupApex",
];

// System and Schema names that projects sometimes shadow with their own class.
const PLATFORM = new Set(
	"account apexclass approval auth cache contact crypto database domain eventbus http httprequest httpresponse json label limits messaging network organization pattern profile schema search site string system test trigger type url user userinfo".split(
		" ",
	),
);

/** Lower-case names declared as variables, parameters or properties. */
function variablesOf(blank) {
	const out = new Set();
	for (const m of blank.matchAll(
		/\b[A-Za-z_][\w.]*(?:<[\w<>,.\s]*>)?(?:\[\])?\s+([A-Za-z_]\w*)\s*(?=[=;,):{])/g,
	))
		out.add(m[1].toLowerCase());
	return out;
}

const blankXml = (text) =>
	text.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " "));

const kebabToCamel = (s) =>
	s.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());

/** Every probe candidate in one sfdx project, before sampling. */
export function projectCandidates(project, workspaceRoot) {
	const rel = (f) => path.relative(workspaceRoot, f).split(path.sep).join("/");
	const classes = new Map();
	const components = new Map();
	const objects = new Map();
	const fields = new Map();
	const labels = new Map();
	const permissions = new Map();
	const channels = new Map();
	const resources = new Map();
	for (const f of project.files) {
		const base = path.basename(f);
		if (base.endsWith(".cls")) classes.set(base.slice(0, -4).toLowerCase(), f);
		const lwc = f.match(/[\\/]lwc[\\/]([^\\/]+)[\\/][^\\/]+$/);
		if (lwc) {
			if (!components.has(lwc[1])) components.set(lwc[1], []);
			components.get(lwc[1]).push(f);
		}
		const obj = f.match(/[\\/]objects[\\/]([^\\/]+)[\\/]\1\.object-meta\.xml$/);
		if (obj) objects.set(obj[1].toLowerCase(), f);
		const fld = f.match(
			/[\\/]objects[\\/]([^\\/]+)[\\/]fields[\\/]([^\\/]+)\.field-meta\.xml$/,
		);
		if (fld) fields.set(`${fld[1]}.${fld[2]}`.toLowerCase(), f);
		if (base.endsWith(".labels-meta.xml")) {
			const text = readCached(f);
			for (const m of text.matchAll(
				/<labels>\s*<fullName>\s*(\w+)\s*<\/fullName>/g,
			)) {
				const at = m.index + m[0].lastIndexOf(m[1]);
				labels.set(m[1].toLowerCase(), {
					file: f,
					lines: [lineCol(text, at).line],
				});
			}
		}
		const meta = (suffix, map) => {
			if (base.endsWith(suffix))
				map.set(base.slice(0, -suffix.length).toLowerCase(), [f]);
		};
		meta(".customPermission-meta.xml", permissions);
		meta(".messageChannel-meta.xml", channels);
		const res = f.match(/[\\/]staticresources[\\/]([^\\/.]+)(?:[.\\/]|$)/);
		if (res) {
			const key = res[1].toLowerCase();
			if (!resources.has(key)) resources.set(key, []);
			resources.get(key).push(f);
		}
	}
	/** `@api` members of a component's script: lower-case name -> line. */
	const apiOf = (name) =>
		cached(`api:${project.root}:${name}`, () => {
			const script = (components.get(name) ?? []).find(
				(f) => f.endsWith(`${name}.js`) || f.endsWith(`${name}.ts`),
			);
			const out = new Map();
			if (!script) return { script, members: out };
			const text = readCached(script);
			const blank = text.replace(
				/\/\*[\s\S]*?\*\/|\/\/[^\n]*|(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g,
				(m) => m.replace(/[^\n]/g, " "),
			);
			for (const m of blank.matchAll(
				/@api\s+(?:(?:static|async|get|set)\s+)*\*?\s*([A-Za-z_$][\w$]*)/g,
			)) {
				const key = m[1].toLowerCase();
				if (!out.has(key))
					out.set(key, [lineCol(text, m.index + m[0].lastIndexOf(m[1])).line]);
			}
			return { script, members: out };
		});
	const stripNs = (name) => {
		const parts = name.split(".");
		if (
			parts.length === 3 &&
			project.namespace &&
			parts[0] === project.namespace
		)
			return parts.slice(1);
		return parts.length === 2 ? parts : null;
	};
	const ownNs = (ns) =>
		ns === "c" || (project.namespace && ns === project.namespace);
	const classTarget = (name) => {
		const target = classes.get(name.toLowerCase());
		if (!target) return undefined;
		const lines = cached(`c:${target}`, () =>
			classLine(readCached(target), name),
		);
		return lines.length ? { file: rel(target), lines } : undefined;
	};
	const out = [];
	for (const f of project.files) {
		const isMarkup = /\.(cmp|app|page|component)$/.test(f);
		const isAuraJs = /[\\/]aura[\\/][^\\/]+[\\/][^\\/]+\.js$/.test(f);
		const isRecord = /[\\/]customMetadata[\\/][^\\/]+\.md(?:-meta\.xml)?$/.test(
			f,
		);
		const isFlow = f.endsWith(".flow-meta.xml");
		if (isMarkup || isAuraJs || isRecord || isFlow) {
			const text = readCached(f);
			const blank = isAuraJs ? blankApex(text) : blankXml(text);
			if (isMarkup || isAuraJs) {
				const vf = /\.(page|component)$/.test(f);
				const re = vf ? /\$Label\.(\w+)\b(?!\.)/g : /\$Label\.c\.(\w+)\b/g;
				for (const m of (isAuraJs ? text : blank).matchAll(re)) {
					const target = labels.get(m[1].toLowerCase());
					if (!target) continue;
					out.push({
						kind: "markupLabel",
						key: m[1].toLowerCase(),
						file: rel(f),
						position: lineCol(text, m.index + m[0].lastIndexOf(m[1]) + 1),
						expected: { file: rel(target.file), lines: target.lines },
					});
				}
			}
			if (isMarkup) {
				for (const m of blank.matchAll(
					/<(?:aura:(?:component|application)|apex:(?:page|component))\b[^>]*?\b(controller|extensions)\s*=\s*"([^"]+)"/g,
				)) {
					let at = m.index + m[0].length - m[2].length - 1;
					for (const part of m[2].split(",")) {
						const name = part.trim();
						const offset = at + part.indexOf(name);
						at += part.length + 1;
						if (!/^\w+$/.test(name)) continue;
						const target = classTarget(name);
						if (!target) continue;
						out.push({
							kind: "markupApex",
							key: name.toLowerCase(),
							file: rel(f),
							position: lineCol(text, offset + 1),
							expected: target,
						});
					}
				}
			}
			if (isRecord) {
				const type = path.basename(f).split(".")[0];
				for (const m of blank.matchAll(/<field>\s*(\w+)\s*<\/field>/g)) {
					const target = fields.get(`${type}__mdt.${m[1]}`.toLowerCase());
					if (!target) continue;
					out.push({
						kind: "cmdtField",
						key: `${type}.${m[1]}`.toLowerCase(),
						file: rel(f),
						position: lineCol(text, m.index + m[0].indexOf(m[1]) + 1),
						expected: { file: rel(target), lines: [] },
					});
				}
			}
			if (isFlow) {
				for (const call of blank.matchAll(
					/<actionCalls>[\s\S]*?<\/actionCalls>/g,
				)) {
					if (!/<actionType>\s*apex\s*<\/actionType>/.test(call[0])) continue;
					const m = /<actionName>\s*(\w+)\s*<\/actionName>/.exec(call[0]);
					if (!m) continue;
					const target = classTarget(m[1]);
					if (!target) continue;
					out.push({
						kind: "markupApex",
						key: m[1].toLowerCase(),
						file: rel(f),
						position: lineCol(
							text,
							call.index + m.index + m[0].indexOf(m[1]) + 1,
						),
						expected: target,
					});
				}
			}
			continue;
		}
		const isScript = /[\\/]lwc[\\/][^\\/]+[\\/][^\\/]+\.(js|ts)$/.test(f);
		const isTemplate = /[\\/]lwc[\\/][^\\/]+[\\/][^\\/]+\.html$/.test(f);
		const isApex = f.endsWith(".cls");
		if (!isScript && !isTemplate && !isApex) continue;
		const text = readFileSync(f, "utf8");
		if (isScript) {
			for (const m of text.matchAll(
				/(?:\bimport\s+(\w+)\s+)?\bfrom\s+(['"])@salesforce\/(label|customPermission|resourceUrl|messageChannel)\/([\w.]+)\2/g,
			)) {
				const [, local, , kind, spec] = m;
				const parts = spec.split(".");
				let name = parts.at(-1);
				if (parts.length > 2) continue;
				if (
					kind === "label"
						? parts.length !== 2 || !ownNs(parts[0])
						: parts.length !== 1 && !ownNs(parts[0])
				)
					continue;
				if (kind === "messageChannel") name = name.replace(/__c$/i, "");
				const key = name.toLowerCase();
				const specStart = m.index + m[0].indexOf("@salesforce");
				const nameAt =
					specStart + `@salesforce/${kind}/`.length + spec.lastIndexOf(".") + 1;
				const hoverAt = local
					? lineCol(text, m.index + m[0].indexOf(local) + 1)
					: undefined;
				let probe;
				if (kind === "label") {
					const target = labels.get(key);
					if (!target) continue;
					probe = {
						kind: "labelImport",
						expected: { file: rel(target.file), lines: target.lines },
						hover: local
							? { position: hoverAt, mustInclude: ["string"] }
							: undefined,
						completion: {
							position: lineCol(text, nameAt),
							label: parts[1],
							module: `@salesforce/label/${spec}`,
						},
					};
				} else {
					const map = {
						customPermission: permissions,
						resourceUrl: resources,
						messageChannel: channels,
					}[kind];
					const files = map.get(key);
					if (!files) continue;
					probe = {
						kind: {
							customPermission: "permissionImport",
							resourceUrl: "resourceImport",
							messageChannel: "channelImport",
						}[kind],
						expected: { files: files.map(rel), lines: [] },
						hover:
							kind === "customPermission" && local
								? { position: hoverAt, mustInclude: ["boolean"] }
								: undefined,
					};
				}
				out.push({
					key,
					file: rel(f),
					position: lineCol(text, nameAt + 1),
					...probe,
				});
			}
			for (const m of text.matchAll(
				/(?:\bimport\s+(\w+)\s+)?\bfrom\s+(['"])@salesforce\/(apex|schema)\/([\w.]+)\2/g,
			)) {
				const spec = m[4];
				// Hover goes on the imported name, where the type shows; the
				// specifier string only ever shows `module "..."`.
				const local = m[1];
				const hoverAt = local
					? lineCol(text, m.index + m[0].indexOf(local) + 1)
					: undefined;
				const specStart = m.index + m[0].indexOf("@salesforce");
				const prefix = `@salesforce/${m[3]}/`;
				if (m[3] === "apex") {
					const parts = stripNs(spec);
					if (!parts) continue;
					const [cls, method] = parts;
					const target = classes.get(cls.toLowerCase());
					if (!target) continue;
					const lines = cached(`m:${target}:${method.toLowerCase()}`, () =>
						methodLines(readCached(target), method),
					);
					if (!lines.length) continue;
					const nameAt = specStart + prefix.length + spec.lastIndexOf(".") + 1;
					out.push({
						kind: "apexImport",
						key: spec.toLowerCase(),
						file: rel(f),
						position: lineCol(text, nameAt + 1),
						completion: { position: lineCol(text, nameAt), label: method },
						hover: { position: hoverAt, mustInclude: [method] },
						expected: { file: rel(target), lines },
					});
				} else {
					const parts = spec.split(".");
					if (parts.length > 2) continue;
					const target =
						parts.length === 2
							? fields.get(spec.toLowerCase())
							: objects.get(spec.toLowerCase());
					if (!target) continue;
					const lastAt = specStart + prefix.length + spec.lastIndexOf(".") + 1;
					out.push({
						kind: "schemaImport",
						key: spec.toLowerCase(),
						file: rel(f),
						position: lineCol(text, lastAt + 1),
						completion:
							parts.length === 2
								? { position: lineCol(text, lastAt), label: parts[1] }
								: undefined,
						hover: { position: hoverAt, mustInclude: [parts.at(-1)] },
						expected: { file: rel(target), lines: [] },
					});
				}
			}
		}
		if (isTemplate) {
			const blank = text.replace(/<!--[\s\S]*?-->/g, (c) =>
				c.replace(/[^\n]/g, " "),
			);
			for (const m of blank.matchAll(/<c-([a-z0-9_-]+)([^>]*)/g)) {
				const { members } = apiOf(kebabToCamel(m[1]));
				for (const a of m[2].matchAll(/(?<=\s)([a-z][a-z0-9-]*)(?=\s*=)/g)) {
					const lines = members.get(kebabToCamel(a[1]).toLowerCase());
					if (!lines) continue;
					const script = apiOf(kebabToCamel(m[1])).script;
					out.push({
						kind: "apiAttribute",
						key: `${m[1]}.${a[1]}`,
						file: rel(f),
						position: lineCol(text, m.index + 3 + m[1].length + a.index + 1),
						expected: { file: rel(script), lines },
					});
				}
			}
			for (const m of blank.matchAll(/<c-([a-z0-9_-]+)/g)) {
				const name = kebabToCamel(m[1]);
				const files = components.get(name);
				if (!files) continue;
				const tagAt = m.index + 1;
				out.push({
					kind: "childTag",
					key: name,
					file: rel(f),
					position: lineCol(text, tagAt + 3),
					completion: {
						position: lineCol(text, tagAt + 2),
						label: `c-${m[1]}`,
					},
					hover: { mustIncludeAny: [name, `c-${m[1]}`] },
					expected: { folder: rel(path.dirname(files[0])), lines: [] },
				});
			}
		}
		if (isApex) {
			const self = path.basename(f, ".cls").toLowerCase();
			const blank = blankApex(text);
			const variables = variablesOf(blank);
			if (!variables.has("label"))
				for (const m of blank.matchAll(
					/(?<![\w.])(?:System\s*\.\s*)?Label\s*\.\s*(\w+)\b(?!\s*[.(])/gi,
				)) {
					const target = labels.get(m[1].toLowerCase());
					if (!target) continue;
					out.push({
						kind: "apexLabel",
						key: m[1].toLowerCase(),
						file: rel(f),
						position: lineCol(text, m.index + m[0].lastIndexOf(m[1]) + 1),
						expected: { file: rel(target.file), lines: target.lines },
					});
				}
			// Not after a dot: `Outer.Name.x(` and `Enum.VALUE.name()` are not Name.
			for (const m of blank.matchAll(
				/\bnew\s+(\w+)\s*\(|(?<!\.\s*)(?<![\w$])(\w+)\.\w+\s*\(/g,
			)) {
				const name = m[1] ?? m[2];
				const lower = name.toLowerCase();
				if (lower === self || variables.has(lower) || PLATFORM.has(lower))
					continue;
				const target = classes.get(lower);
				if (!target) continue;
				const lines = cached(`c:${target}`, () =>
					classLine(readCached(target), name),
				);
				if (!lines.length) continue;
				const at = m.index + m[0].indexOf(name);
				out.push({
					kind: "apexClassRef",
					key: lower,
					file: rel(f),
					position: lineCol(text, at + 1),
					hover: { mustInclude: [name] },
					expected: { file: rel(target), lines },
				});
			}
		}
	}
	return out;
}

/**
 * A fixed sample: per kind, one probe per distinct target key, sorted by
 * (file, line), then `limit` evenly spaced picks. Deterministic for a commit.
 */
export function sampleProbes(
	candidates,
	{ limit = 20, completionLimit = 8 } = {},
) {
	const byKind = new Map();
	for (const c of candidates) {
		if (!byKind.has(c.kind)) byKind.set(c.kind, new Map());
		const keyed = byKind.get(c.kind);
		const prev = keyed.get(c.key);
		const order = (p) =>
			`${p.file}\u0000${String(p.position.line).padStart(6, "0")}`;
		if (!prev || order(c) < order(prev)) keyed.set(c.key, c);
	}
	const out = [];
	for (const kind of KINDS) {
		const list = [...(byKind.get(kind)?.values() ?? [])].sort((a, b) =>
			a.file === b.file
				? a.position.line - b.position.line
				: a.file.localeCompare(b.file),
		);
		const step = Math.max(1, list.length / limit);
		const picked = [];
		for (let i = 0; i < list.length && picked.length < limit; i += step)
			picked.push(list[Math.floor(i)]);
		picked.forEach((p, i) => {
			if (i >= completionLimit) p.completion = undefined;
			out.push({
				id: `${kind}:${p.file}:${p.position.line + 1}:${p.position.character + 1}`,
				...p,
			});
		});
	}
	return out;
}

/** Control positions: completion there must answer before probes run. */
function warmupPositions(projects, workspaceRoot) {
	const rel = (f) => path.relative(workspaceRoot, f).split(path.sep).join("/");
	const out = [];
	const files = projects.flatMap((p) => p.files).sort();
	const js = files.find(
		(f) =>
			/[\\/]lwc[\\/][^\\/]+[\\/][^\\/]+\.js$/.test(f) &&
			/\bLightningElement\b/.test(readCached(f)),
	);
	if (js) {
		// Hover on the imported LightningElement; see the runner's warm-up.
		const text = readCached(js);
		out.push({
			language: "javascript",
			file: rel(js),
			position: lineCol(text, text.indexOf("LightningElement") + 1),
		});
	}
	for (const f of files.filter((f) =>
		/[\\/]lwc[\\/][^\\/]+[\\/][^\\/]+\.html$/.test(f),
	)) {
		const m = /<template[^>]*>\s*<(\w)/.exec(readCached(f));
		if (m) {
			out.push({
				language: "html",
				file: rel(f),
				position: lineCol(readCached(f), m.index + m[0].length - 1),
			});
			break;
		}
	}
	return out;
}

export function generateProbes(workspaceRoot, options) {
	memo.clear();
	const projects = findProjects(workspaceRoot);
	const candidates = projects.flatMap((p) =>
		projectCandidates(p, workspaceRoot),
	);
	return {
		projects: projects.map((p) => ({
			root:
				path.relative(workspaceRoot, p.root).split(path.sep).join("/") || ".",
			files: p.files.length,
		})),
		candidates: Object.fromEntries(
			KINDS.map((k) => [k, candidates.filter((c) => c.kind === k).length]),
		),
		probes: sampleProbes(candidates, options),
		warmup: warmupPositions(projects, workspaceRoot),
	};
}

export const fileExists = (p) => existsSync(p) && statSync(p).isFile();
