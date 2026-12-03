// Prototype of editor-independent questions over @tatzeroko/core. Not an API.
// Rules: every place is path:line:column, lists are sorted and capped with the full
// count, what is not known is said, and equal input gives equal bytes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);

export async function open(rootArg) {
	const root = path.resolve(rootArg);
	const scan = await core.scanWorkspace([root]);
	const ws = new core.SemanticWorkspace();
	ws.setModel(scan.model);
	const texts = new Map();
	const hash = createHash("sha256");
	const files = new Set([
		...scan.apexFiles,
		...scan.lwcFiles,
		...scan.sobjectFiles,
		...scan.linkFiles,
	]);
	for (const f of files) {
		// The path says all there is to know, so the text is not read.
		const text = core.isNamedByPath(f) ? "" : readFileSync(f, "utf8");
		texts.set(f, text);
		hash.update(f.slice(root.length)).update("\0").update(text).update("\0");
		ws.update(f, text);
	}
	return new Engine(
		root,
		ws,
		texts,
		scan.model,
		hash.digest("hex").slice(0, 12),
	);
}

class Engine {
	constructor(root, ws, texts, model, snapshot) {
		Object.assign(this, { root, ws, texts, model, snapshot });
	}

	loc(file, offset) {
		const before = (this.texts.get(file) ?? readFileSync(file, "utf8")).slice(
			0,
			offset,
		);
		const line = before.split("\n").length;
		return `${path.relative(this.root, file)}:${line}:${offset - before.lastIndexOf("\n")}`;
	}

	/** Innermost named declaration around an offset, e.g. `Class.method`. */
	within(file, offset) {
		const types = this.ws.apex
			.typesIn(file)
			.filter(({ type }) => type.offset <= offset && offset < type.end);
		if (types.length === 0) return path.basename(file);
		const { type } = types.reduce((a, b) =>
			b.type.offset > a.type.offset ? b : a,
		);
		const member = type.members.filter((m) => m.offset <= offset).at(-1);
		const name = core.qualifiedName(type);
		return member ? `${name}.${member.name}` : name;
	}

	/** Declarations of `Type`, `Type.member`, `Outer.Inner.member`, `Object__c.Field__c` or `c/component`. */
	find(full) {
		// `Type.method(String, Integer)` picks one overload.
		const [, query, types] = /^([^(]*)(?:\((.*)\))?$/.exec(full.trim()) ?? [
			"",
			full,
		];
		const spell = (t) => t.replace(/\s+/g, "").toLowerCase();
		const picked = types === undefined ? undefined : spell(types);
		const fits = (m) =>
			picked === undefined ||
			spell(m.params.map((p) => p.type).join(",")) === picked;
		const out = [];
		const wanted = query.toLowerCase();
		if (wanted.includes("/")) {
			const seen = new Set();
			for (const project of this.model.projects)
				for (const [module, file] of this.ws.lwc.components(project))
					if (
						module.toLowerCase() === wanted &&
						!seen.has(file) &&
						seen.add(file)
					)
						out.push({ kind: "component", name: module, file, offset: 0 });
			return out;
		}
		for (const file of this.ws.apex.paths())
			for (const { type, unit } of this.ws.apex.typesIn(file)) {
				const name = core.qualifiedName(type);
				const namespace = unit?.project.namespace;
				const names = namespace ? [name, `${namespace}.${name}`] : [name];
				for (const n of names) {
					if (n.toLowerCase() === wanted)
						out.push({
							kind: type.kind,
							name: n,
							file,
							offset: type.offset,
							type,
						});
					if (wanted.startsWith(`${n.toLowerCase()}.`))
						for (const m of type.members)
							if (`${n}.${m.name}`.toLowerCase() === wanted && fits(m))
								out.push({
									kind: m.kind,
									name: `${n}.${m.name}`,
									file,
									offset: m.offset,
									type,
									member: m,
								});
				}
			}
		const [object, field] = query.split(".");
		if (out.length === 0)
			for (const project of this.model.projects) {
				const view = this.ws.sobjects.object(object, `${project.root}/_`);
				const f = field && view?.fields.get(field.toLowerCase());
				if (f && !out.some((o) => o.file === f.file))
					out.push({
						kind: "field",
						name: `${view.name}.${f.name}`,
						file: f.file,
						offset: f.offset,
						field: f,
					});
				else if (view && !field)
					out.push({ kind: "object", name: view.name, view });
			}
		return out;
	}

	symbol(query) {
		const found = this.find(query);
		return this.answer({
			query,
			declarations: found.map((d) => this.describe(d)),
			...(found.length === 0
				? {
						unknown:
							"not declared in this workspace; it may be a platform or managed type",
					}
				: {}),
		});
	}

	describe(d) {
		const at = d.file ? { at: this.loc(d.file, d.offset) } : {};
		const unit = d.file ? this.model.unitOf(d.file) : undefined;
		const owner = {
			...(unit?.packageName ? { package: unit.packageName } : {}),
			...(unit?.project.namespace ? { namespace: unit.project.namespace } : {}),
		};
		if (d.member) {
			const { member: m } = d;
			const params = m.params.map((p) => `${p.type} ${p.name}`).join(", ");
			return {
				kind: d.kind,
				name: d.name,
				signature: [
					...m.annotations.map((a) => `@${a.name}`),
					...m.modifiers,
					m.type,
					m.kind === "method" ? `${m.name}(${params})` : m.name,
				]
					.filter(Boolean)
					.join(" "),
				...at,
				...owner,
			};
		}
		if (d.type)
			return {
				kind: d.kind,
				name: d.name,
				...(d.type.superTypes.length ? { extends: d.type.superTypes } : {}),
				...this.subtypes(d),
				members: d.type.members.map((m) =>
					m.kind === "method"
						? `${m.name}(${m.params.map((p) => p.type).join(", ")}): ${m.type}`
						: m.type
							? `${m.name}: ${m.type}`
							: m.name,
				),
				...at,
				...owner,
			};
		if (d.field)
			return {
				kind: d.kind,
				name: d.name,
				type: d.field.apexType ?? d.field.type,
				...(d.field.referenceTo ? { referenceTo: d.field.referenceTo } : {}),
				...at,
				...owner,
			};
		if (d.view)
			return {
				kind: d.kind,
				name: d.name,
				fields: [...d.view.fields.values()]
					.map(
						(f) =>
							`${f.name}: ${f.apexType ?? f.type}${f.referenceTo ? ` -> ${f.referenceTo}` : ""}`,
					)
					.sort(),
			};
		return { kind: d.kind, name: d.name, ...at, ...owner };
	}

	/** All descendants, at any depth. */
	subtypes(d) {
		const owner = this.ws.apex
			.typesIn(d.file)
			.find(({ type }) => type === d.type);
		const names = owner
			? this.ws.apex
					.descendants(owner)
					.map(({ type }) => core.qualifiedName(type))
					.sort()
			: [];
		return names.length ? { subtypes: { total: names.length, names } } : {};
	}

	async uses(d) {
		if (d.kind === "component")
			return {
				references: this.ws.componentUses(d.file).map((r) => ({
					...r,
					relation: "direct",
					certain: true,
					within: path.basename(r.file),
				})),
				undecided: [],
				complete: true,
			};
		const report = await this.ws.references(
			d.file,
			this.texts.get(d.file),
			d.offset,
			async (f) => this.texts.get(f),
		);
		return {
			...report,
			references: report.references.map((r) => ({
				...r,
				within: this.within(r.file, r.offset),
			})),
		};
	}

	/**
	 * Files outside the index that mention a name as text: metadata, pages, tests.
	 * They may or may not mean the symbol, so they are counted, not claimed.
	 */
	elsewhere(name) {
		let out = "";
		try {
			out = execFileSync(
				"git",
				["-C", this.root, "grep", "-lwIF", "-z", "--untracked", "-e", name],
				{
					encoding: "utf8",
					maxBuffer: 1e9,
					stdio: ["ignore", "pipe", "ignore"],
				},
			);
		} catch {}
		const files = out
			.split("\0")
			.filter((f) => f && !this.texts.has(path.join(this.root, f)))
			.sort();
		const kinds = {};
		for (const f of files) {
			const kind =
				/\/(__tests__|__mocks__)\//.exec(f)?.[1] ??
				/\.([\w]+)(?:-meta\.xml)?$/.exec(f)?.[1] ??
				"other";
			kinds[kind] = (kinds[kind] ?? 0) + 1;
		}
		return { total: files.length, kinds, at: files.slice(0, 5) };
	}

	/** Uses grouped by the declaration they are in, which is what one edits. */
	async references(query, { limit = 50 } = {}) {
		const found = this.find(query).filter((d) => d.file);
		const groups = new Map();
		const undecided = new Map();
		let complete = found.length > 0;
		for (const d of found) {
			const report = await this.uses(d);
			complete &&= report.complete;
			for (const r of report.references) {
				const key = `${r.file}\0${r.within}`;
				const g = groups.get(key) ?? {
					in: r.within,
					at: [],
					...(r.relation === "direct" ? {} : { relation: r.relation }),
					...(r.certain ? {} : { uncertain: true }),
				};
				g.at.push(r);
				groups.set(key, g);
			}
			for (const u of report.undecided)
				undecided.set(`${u.file}\0${u.offset}`, u);
		}
		const list = [...groups.values()]
			.map((g) => {
				const places = [
					...new Set(
						g.at
							.sort((a, b) => a.offset - b.offset)
							.map((r) => this.loc(r.file, r.offset)),
					),
				];
				const [file] = places[0].split(":");
				return {
					...g,
					at: `${file}:${places
						.map((p) => p.split(":")[1])
						.filter((x, i, a) => a.indexOf(x) === i)
						.join(",")}`,
				};
			})
			.sort((a, b) => (a.at < b.at ? -1 : 1));
		const open_ = [...undecided.values()]
			.map((u) => this.loc(u.file, u.offset))
			.sort();
		const elsewhere = this.elsewhere(query.split(/[./]/).at(-1));
		return this.answer({
			query,
			declarations: found.map((d) => `${d.kind} ${this.loc(d.file, d.offset)}`),
			total: list.length,
			uses: list.slice(0, limit),
			...(open_.length
				? {
						undecided: {
							total: open_.length,
							why: "same name on a receiver of unknown type",
							at: open_.slice(0, 10),
						},
					}
				: {}),
			indexed: ["apex", "lwc", "objects", "metadata", "jest"],
			...(elsewhere.total
				? {
						elsewhere: {
							...elsewhere,
							why: "not indexed; mentions the name as text",
						},
					}
				: {}),
			complete: complete && open_.length === 0 && elsewhere.total === 0,
			...(complete
				? {}
				: {
						incomplete: found.length
							? "a type outside the workspace may declare or call it"
							: "no declaration found",
					}),
		});
	}

	/** Type and target at path:line:column. */
	at(place) {
		const [, file, line, column] = /^(.*):(\d+):(\d+)$/.exec(place) ?? [];
		const full = path.join(this.root, file);
		const text = this.texts.get(full);
		if (text === undefined)
			return this.answer({ at: place, unknown: "file is not indexed" });
		const offset =
			text
				.split("\n")
				.slice(0, line - 1)
				.reduce((a, l) => a + l.length + 1, 0) +
			Number(column) -
			1;
		const targets = this.ws.definitions(full, text, offset).map((t) => ({
			name: this.within(t.file, t.offset),
			at: this.loc(t.file, t.offset),
		}));
		const variable = /\.(cls|trigger)$/.test(full)
			? this.ws
					.resolver(full, text)
					.at(offset)
					.references.find((r) => r.kind === "variable")
			: undefined;
		return this.answer({
			at: place,
			...(variable ? { variable: variable.use.type } : {}),
			targets,
			...(targets.length || variable
				? targets.length > 1
					? { uncertain: "several targets fit" }
					: {}
				: { unknown: "platform member, or a receiver of unknown type" }),
		});
	}

	/** Declarations changed since a git revision, and what reaches them. */
	async impact(base, { depth = 3, limit = 60 } = {}) {
		const changed = execFileSync(
			"git",
			[
				"-C",
				this.root,
				"diff",
				"--name-only",
				"-z",
				base,
				"--",
				"*.cls",
				"*.trigger",
			],
			{ encoding: "utf8" },
		)
			.split("\0")
			.filter(Boolean);
		const roots = [];
		const removed = [];
		for (const f of changed) {
			const full = path.join(this.root, f);
			const old = new Map();
			let before = "";
			try {
				before = execFileSync(
					"git",
					["-C", this.root, "show", `${base}:${f}`],
					{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
				);
			} catch {}
			const collect = (text, into) => {
				const pool = new core.SymbolPool();
				for (const type of core.extractApexFacts(text, pool).types)
					for (const [i, m] of type.members.entries()) {
						const end = type.members[i + 1]?.offset ?? type.end;
						const key = `${core.qualifiedName(type)}.${m.name}(${m.params.map((p) => p.type.toLowerCase())})`;
						into.set(key, {
							m,
							head: JSON.stringify([m.type, m.modifiers, m.annotations]),
							body: text.slice(m.offset, end).replace(/\s+/g, " "),
						});
					}
			};
			collect(before, old);
			const now = new Map();
			if (this.texts.has(full)) collect(this.texts.get(full), now);
			for (const [key, n] of now) {
				const o = old.get(key);
				if (o && o.head === n.head && o.body === n.body) continue;
				roots.push({
					file: full,
					offset: n.m.offset,
					name: key,
					change: !o ? "added" : o.head === n.head ? "body" : "declaration",
				});
			}
			for (const key of old.keys()) if (!now.has(key)) removed.push(key);
		}
		const reached = new Map();
		let frontier = roots;
		let undecided = 0;
		let complete = true;
		for (let d = 1; d <= depth && frontier.length > 0; d++) {
			const next = [];
			for (const r of frontier) {
				const report = await this.uses(r);
				undecided += report.undecided.length;
				complete &&= report.complete;
				for (const u of report.references) {
					const key = `${u.file}\0${u.within}`;
					if (
						reached.has(key) ||
						roots.some(
							(x) => `${x.file}\0${this.within(x.file, x.offset)}` === key,
						)
					)
						continue;
					reached.set(key, {
						in: u.within,
						at: this.loc(u.file, u.offset),
						distance: d,
						...(u.certain ? {} : { uncertain: true }),
					});
					const owner = this.ws.apex
						.typesIn(u.file)
						.flatMap(({ type }) => type.members.map((m) => ({ type, m })))
						.filter(({ m }) => m.offset <= u.offset)
						.sort((a, b) => b.m.offset - a.m.offset)[0];
					if (owner && /\.cls$/.test(u.file))
						next.push({ file: u.file, offset: owner.m.offset, name: u.within });
				}
			}
			frontier = next;
		}
		const list = [...reached.values()].sort(
			(a, b) => a.distance - b.distance || (a.at < b.at ? -1 : 1),
		);
		return this.answer({
			base,
			changed: roots.map((r) => `${r.change} ${r.name}`).sort(),
			...(removed.length ? { removed: removed.sort() } : {}),
			total: list.length,
			tests: list.filter((x) => /test/i.test(x.in)).length,
			reached: list.slice(0, limit),
			depth,
			undecided,
			complete: complete && undecided === 0 && frontier.length === 0,
		});
	}

	/**
	 * Problems that are certain from source alone. Anything a managed package, the org
	 * or an unindexed file could explain is left out.
	 */
	check() {
		const problems = [];
		for (const project of this.model.projects) {
			const importable = new Set(
				core
					.importableMethods(this.ws.apex, project)
					.map((m) => m.module.toLowerCase()),
			);
			for (const file of this.ws.lwc.paths()) {
				if (this.model.projectOf(file) !== project) continue;
				for (const { module, offset } of this.ws.lwc.entry(file)?.imports ??
					[]) {
					const m = /^@salesforce\/apex\/(\w+)\.(\w+)$/.exec(module);
					if (!m || importable.has(module.toLowerCase())) continue;
					const classes = this.find(m[1]).filter(
						(d) => d.type?.kind === "class",
					);
					// Without the class here, it may come from a package.
					if (classes.length !== 1) continue;
					const method = classes[0].type.members.find(
						(x) => x.name.toLowerCase() === m[2].toLowerCase(),
					);
					problems.push({
						at: this.loc(file, offset),
						code: method ? "apex-not-importable" : "apex-method-missing",
						message: method
							? `${m[1]}.${method.name} is not a static @AuraEnabled method`
							: `${m[1]} has no method ${m[2]}`,
						related: this.loc(
							classes[0].file,
							method?.offset ?? classes[0].offset,
						),
					});
				}
			}
		}
		return this.answer({
			total: problems.length,
			problems: problems.sort((a, b) => (a.at < b.at ? -1 : 1)).slice(0, 50),
			covers: ["@salesforce/apex imports of classes in this workspace"],
		});
	}

	/** Whether source in one place may use another, by declared packages. */
	packages() {
		return this.answer({
			projects: this.model.projects.map((p) => ({
				root: path.relative(this.root, p.root) || ".",
				...(p.namespace ? { namespace: p.namespace } : {}),
				packages: p.units.map((u) => ({
					path: path.relative(this.root, u.root),
					...(u.packageName ? { package: u.packageName } : {}),
					dependsOn: u.dependencies.map((d) => d.name),
				})),
				...(p.problems.length ? { problems: p.problems } : {}),
			})),
		});
	}

	answer(body) {
		return { snapshot: this.snapshot, ...body };
	}
}
