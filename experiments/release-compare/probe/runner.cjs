// Runs inside the VS Code extension host as the extension test entry point
// (--extensionTestsPath). Reads a task file named by TZ_PROBE_TASK, drives VS
// Code through its public commands (the same ones a user's clicks reach), and
// writes measurements to task.output. VS Code exits when run() returns.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const vscode = require("vscode");
const system = require("../lib/system.cjs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
class Timeout extends Error {}
/** VS Code commands can wait forever on a provider that never answers. */
const within = (promise, ms) =>
	Promise.race([
		Promise.resolve(promise),
		new Promise((_, reject) =>
			setTimeout(() => reject(new Timeout(`timeout after ${ms}ms`)), ms),
		),
	]);
const openDoc = (file) =>
	within(vscode.workspace.openTextDocument(file), 20000);
const showDoc = (doc, options) =>
	within(vscode.window.showTextDocument(doc, options), 20000);
const exec = (ms, ...args) =>
	within(vscode.commands.executeCommand(...args), ms);

exports.run = async function run() {
	const task = JSON.parse(fs.readFileSync(process.env.TZ_PROBE_TASK, "utf8"));
	const root = task.root;
	const t0 = now();
	const since = (t = now()) => Math.round(t - t0);
	const out = {
		vscodeVersion: vscode.version,
		exthostUptimeAtStartMs: Math.round(process.uptime() * 1000),
		errors: [],
	};
	const save = () =>
		fs.writeFileSync(task.output, JSON.stringify(out, null, 1));
	const phase = (name) => {
		out.phase = name;
		save();
	};
	phase("start");

	// ---- answers -----------------------------------------------------------
	const toLoc = (l) => {
		const uri = l.targetUri ?? l.uri;
		const range = l.targetSelectionRange ?? l.targetRange ?? l.range;
		let file = path.relative(root, uri.fsPath).split(path.sep).join("/");
		if (file.startsWith("..") || path.isAbsolute(file))
			file = `external:${path.basename(uri.fsPath)}`;
		return { file, start: range.start.line, end: range.end.line };
	};
	const key = (l) => `${l.file}:${l.start + 1}`;
	const answerOf = (locs) => [...new Set(locs.map(key))].sort();

	const locate = async (p) => {
		const abs = path.join(root, p.file);
		if (!fs.existsSync(abs)) return { status: "FILE-MISSING" };
		const doc = await openDoc(abs);
		if (p.position)
			return {
				doc,
				pos: new vscode.Position(p.position.line, p.position.character),
			};
		const m = new RegExp(p.pattern).exec(doc.getText());
		if (!m) return { doc, status: "NO-POSITION" };
		const at = m.index + m[0].indexOf(m[1]) + (p.offset ?? 1);
		return { doc, pos: doc.positionAt(at) };
	};

	const definition = async (doc, pos) => {
		const t = now();
		let result = [];
		try {
			result =
				(await exec(10000, "vscode.executeDefinitionProvider", doc.uri, pos)) ??
				[];
		} catch (error) {
			return {
				ms: Math.round(now() - t),
				locs: [],
				error: String(error),
				timedOut: error instanceof Timeout,
			};
		}
		return { ms: Math.round(now() - t), locs: result.map(toLoc) };
	};

	const verdictOf = (p, locs) => {
		if (!locs.length) return "missing";
		const e = p.expected;
		const ok = locs.some((l) =>
			e.folder
				? l.file.startsWith(`${e.folder}/`)
				: e.files
					? e.files.includes(l.file)
					: l.file === e.file &&
						(!e.lines.length ||
							e.lines.some((x) => x >= l.start && x <= l.end)),
		);
		return ok ? "correct" : "wrong";
	};
	const duplicates = (locs) => locs.length - new Set(locs.map(key)).size;

	const hoverOf = async (doc, at, p) => {
		const pos = p.hover?.position
			? new vscode.Position(p.hover.position.line, p.hover.position.character)
			: at;
		const t = now();
		let hovers = [];
		try {
			hovers =
				(await exec(10000, "vscode.executeHoverProvider", doc.uri, pos)) ?? [];
		} catch (error) {
			return {
				ms: Math.round(now() - t),
				verdict: "missing",
				error: String(error),
			};
		}
		const text = hovers
			.flatMap((h) => h.contents)
			.map((c) => (typeof c === "string" ? c : c.value))
			.join("\n")
			.trim();
		const lower = text.toLowerCase();
		const all = (p.hover?.mustInclude ?? []).every((w) =>
			lower.includes(w.toLowerCase()),
		);
		const any = p.hover?.mustIncludeAny
			? p.hover.mustIncludeAny.some((w) => lower.includes(w.toLowerCase()))
			: true;
		const typed = p.kind !== "apexImport" || /Promise</.test(text);
		const verdict = !text
			? "missing"
			: all && any && typed
				? "correct"
				: "wrong";
		return {
			ms: Math.round(now() - t),
			verdict,
			count: hovers.length,
			excerpt: text.replace(/\s+/g, " ").slice(0, 160),
		};
	};

	const completionOf = async (doc, p) => {
		const pos = new vscode.Position(
			p.completion.position.line,
			p.completion.position.character,
		);
		const t = now();
		let list;
		try {
			list = await exec(
				15000,
				"vscode.executeCompletionItemProvider",
				doc.uri,
				pos,
			);
		} catch (error) {
			return {
				ms: Math.round(now() - t),
				verdict: "missing",
				error: String(error),
			};
		}
		const labels = (list?.items ?? []).map((i) =>
			(typeof i.label === "string" ? i.label : i.label.label).replace(
				/^['"]|['"]$/g,
				"",
			),
		);
		// The bare name, or the whole module name of this probe's own target
		// (0.3.0 offers `@salesforce/apex/Class.method` for the whole string).
		const wants = new Set([p.completion.label.toLowerCase()]);
		if (p.completion.module) wants.add(p.completion.module.toLowerCase());
		if (p.kind === "apexImport" || p.kind === "schemaImport")
			wants.add(
				`@salesforce/${p.kind === "apexImport" ? "apex" : "schema"}/${p.key}`,
			);
		const expectedCount = labels.filter((l) =>
			wants.has(l.toLowerCase()),
		).length;
		const counts = new Map();
		for (const l of labels) counts.set(l, (counts.get(l) ?? 0) + 1);
		return {
			ms: Math.round(now() - t),
			verdict: !labels.length ? "missing" : expectedCount ? "correct" : "wrong",
			items: labels.length,
			sample: labels.slice(0, 5),
			expectedCount,
			duplicateLabels: [...counts.values()].filter((c) => c > 1).length,
		};
	};

	const referencesOf = async (p) => {
		const abs = path.join(root, p.expected.file);
		const doc = await openDoc(abs);
		const line = doc.lineAt(p.expected.lines[0]).text;
		const name = p.completion?.label ?? p.key.split(".").pop();
		const col = line.toLowerCase().indexOf(`${name.toLowerCase()}`);
		if (col < 0) return { status: "NO-POSITION" };
		const t = now();
		const locs = (
			(await exec(
				15000,
				"vscode.executeReferenceProvider",
				doc.uri,
				new vscode.Position(p.expected.lines[0], col + 1),
			)) ?? []
		).map(toLoc);
		return {
			ms: Math.round(now() - t),
			count: locs.length,
			duplicates: duplicates(locs),
			includesProbeFile: locs.some((l) => l.file === p.file),
		};
	};

	const answerFor = async (p) => {
		const at = await locate(p);
		if (at.status) return [at.status];
		return answerOf((await definition(at.doc, at.pos)).locs);
	};

	const tree = (label) => {
		try {
			return {
				label,
				sinceStartMs: since(),
				...system.sampleTree(process.pid),
			};
		} catch (error) {
			out.errors.push(`rss: ${error}`);
			return { label, error: String(error) };
		}
	};

	try {
		out.extensions = vscode.extensions.all
			.filter((e) => !e.packageJSON.isBuiltin && !e.id.startsWith("vscode."))
			.map((e) => ({
				id: e.id,
				version: e.packageJSON.version,
				active: e.isActive,
			}));

		// ---- activation and readiness ------------------------------------------
		phase("activation");
		out.timeline = {};
		const ext =
			task.extensionId && vscode.extensions.getExtension(task.extensionId);
		if (task.extensionId && !ext)
			throw new Error(`${task.extensionId} is not installed`);
		if (ext) {
			out.timeline.activeBeforeProbe = ext.isActive;
			const ta = now();
			try {
				await within(ext.activate(), 60000);
			} catch (error) {
				out.errors.push(`activate: ${error}`);
			}
			out.timeline.activateCallMs = Math.round(now() - ta);
		}
		for (const id of task.activateAlso ?? []) {
			const other = vscode.extensions.getExtension(id);
			const ta = now();
			await Promise.race([
				other
					?.activate()
					.then(undefined, (e) => out.errors.push(`activate ${id}: ${e}`)),
				sleep(60000),
			]);
			out.timeline[`activate:${id}`] = {
				ms: Math.round(now() - ta),
				active: other?.isActive ?? false,
			};
		}
		const readyFrom = now();
		out.timeline.readyFromMs = since(readyFrom);
		phase("readiness");
		if (task.readiness) {
			const p = task.readiness;
			const at = await locate(p);
			try {
				await showDoc(at.doc, { preview: false });
			} catch (error) {
				out.errors.push(`show readiness file: ${error}`);
			}
			let firstAnswerMs = null;
			let stableKey = "";
			let stableSince = now();
			let attempts = 0;
			let last;
			for (;;) {
				attempts++;
				out.timeline.readyAttempts = attempts;
				out.timeline.lastAttemptMs = Math.round(now() - readyFrom);
				save();
				const located = await locate(p);
				last = located.status
					? null
					: await definition(located.doc, located.pos);
				if (last?.locs.length && firstAnswerMs === null)
					firstAnswerMs = Math.round(now() - readyFrom);
				if (last && verdictOf(p, last.locs) === "correct") {
					out.timeline.readyMs = Math.round(now() - readyFrom);
					break;
				}
				// A non-empty answer that stays the same for 10 s will not turn
				// correct by waiting longer (0.2.0 answers with a virtual file).
				const key = last ? JSON.stringify(answerOf(last.locs)) : "";
				if (last?.locs.length && key === stableKey) {
					if (now() - stableSince > 10000) {
						out.timeline.readyMs = null;
						out.timeline.stableWrongAnswer = true;
						break;
					}
				} else {
					stableKey = key;
					stableSince = now();
				}
				if (now() - readyFrom > task.readyTimeoutMs) {
					out.timeline.readyMs = null;
					break;
				}
				await sleep(200);
			}
			out.timeline.readinessProbe = p.id;
			out.timeline.firstAnswerMs = firstAnswerMs;
			out.timeline.readyAttempts = attempts;
			out.timeline.readyAnswer = last ? answerOf(last.locs) : [];
			out.timeline.exthostUptimeAtReadyMs = Math.round(process.uptime() * 1000);
		}
		out.rss = [tree("ready")];
		out.typescript = tsInfo();
		save();

		if (task.settleMs) await sleep(task.settleMs);

		// The editor's own services (tsserver project load, HTML server) must
		// answer before accuracy is judged; the time they took is recorded.
		if (task.warmup?.length) {
			phase("warmup");
			out.timeline.warmup = [];
			for (const w of task.warmup) {
				const started = now();
				let items = 0;
				let doc;
				try {
					doc = await openDoc(path.join(root, w.file));
				} catch {}
				while (doc && now() - started < (task.warmupTimeoutMs ?? 60000)) {
					const at = new vscode.Position(w.position.line, w.position.character);
					try {
						if (w.language === "javascript") {
							// The syntax server answers completions while the project
							// loads; a hover without "(loading...)" means the program is in.
							const hovers =
								(await exec(
									15000,
									"vscode.executeHoverProvider",
									doc.uri,
									at,
								)) ?? [];
							const text = hovers
								.flatMap((h) => h.contents)
								.map((c) => (typeof c === "string" ? c : c.value))
								.join("\n");
							items = text && !text.includes("(loading...)") ? 1 : 0;
						} else {
							const list = await exec(
								15000,
								"vscode.executeCompletionItemProvider",
								doc.uri,
								at,
							);
							items = list?.items?.length ?? 0;
						}
					} catch {}
					if (items > 0) break;
					await sleep(500);
				}
				out.timeline.warmup.push({
					language: w.language,
					ms: Math.round(now() - started),
					items,
				});
			}
			out.rss.push(tree("warm"));
			save();
		}

		// ---- accuracy pass -----------------------------------------------------
		phase("probes");
		if (task.probes?.length) {
			out.probes = [];
			let referenceBudget = task.referencesLimit ?? 0;
			for (const p of task.probes) {
				const r = { id: p.id, kind: p.kind };
				try {
					const at = await locate(p);
					if (at.status) r.status = at.status;
					else {
						const d = await definition(at.doc, at.pos);
						r.definition = {
							ms: d.ms,
							verdict: verdictOf(p, d.locs),
							answer: answerOf(d.locs),
							duplicates: duplicates(d.locs),
							error: d.error,
						};
						if (p.hover) r.hover = await hoverOf(at.doc, at.pos, p);
						if (p.completion) r.completion = await completionOf(at.doc, p);
						if (p.kind === "apexImport" && referenceBudget > 0) {
							referenceBudget--;
							r.references = await referencesOf(p);
						}
					}
				} catch (error) {
					r.error = String(error);
				}
				out.probes.push(r);
			}
			out.rss.push(tree("afterProbes"));
			save();
		}

		// ---- fresh-window reference answers (scenario 4) -----------------------
		if (task.answerProbes?.length) {
			out.answers = {};
			for (const p of task.answerProbes) {
				let prev = await answerFor(p);
				const end = now() + (task.stabilizeMs ?? 20000);
				for (;;) {
					await sleep(1000);
					const next = await answerFor(p);
					if (JSON.stringify(next) === JSON.stringify(prev) || now() > end) {
						prev = next;
						break;
					}
					prev = next;
				}
				out.answers[p.id] = prev;
			}
			save();
		}

		// ---- long session with periodic edits (scenario 2) ---------------------
		phase("long");
		if (task.long) {
			const docs = [];
			for (const f of task.long.editFiles)
				docs.push(await openDoc(path.join(root, f)));
			out.long = { samples: [] };
			const start = now();
			for (let i = 0; now() - start < task.long.durationMs; i++) {
				const tick = now();
				const doc = docs[i % docs.length];
				const edit = new vscode.WorkspaceEdit();
				edit.insert(
					doc.uri,
					doc.lineAt(doc.lineCount - 1).range.end,
					`\n// tz edit ${i}`,
				);
				await vscode.workspace.applyEdit(edit);
				const sample = tree(`long-${i}`);
				if (task.readiness) {
					const at = await locate(task.readiness);
					if (!at.status) {
						const d = await definition(at.doc, at.pos);
						sample.definitionMs = d.ms;
						sample.verdict = verdictOf(task.readiness, d.locs);
					}
				}
				out.long.samples.push(sample);
				if (i % 4 === 0) save();
				await sleep(Math.max(0, task.long.intervalMs - (now() - tick)));
			}
			for (const doc of docs) {
				await showDoc(doc);
				await vscode.commands.executeCommand("workbench.action.files.revert");
			}
		}

		// ---- edits, deletions, renames, branch switches (scenario 4) -----------
		phase("steps");
		if (task.steps?.length) {
			out.steps = [];
			for (const step of task.steps) {
				const s = { name: step.name, action: step.action };
				const ta = now();
				try {
					if (step.action === "checkout")
						execFileSync("git", ["-C", root, "checkout", "-q", step.ref], {
							stdio: "ignore",
						});
					if (step.action === "write")
						for (const [rel, content] of Object.entries(step.files)) {
							const abs = path.join(root, rel);
							if (content === null)
								fs.rmSync(abs, { recursive: true, force: true });
							else {
								fs.mkdirSync(path.dirname(abs), { recursive: true });
								fs.writeFileSync(abs, content);
							}
						}
					if (step.action === "burst") {
						const doc = await openDoc(path.join(root, step.file));
						await showDoc(doc);
						for (let i = 0; i < step.count; i++) {
							const end = doc.lineAt(doc.lineCount - 1).range.end;
							const edit = new vscode.WorkspaceEdit();
							if (i % 2 === 0) edit.insert(doc.uri, end, "x");
							else
								edit.delete(
									doc.uri,
									new vscode.Range(end.translate(0, -1), end),
								);
							await vscode.workspace.applyEdit(edit);
							await sleep(step.intervalMs ?? 20);
						}
					}
				} catch (error) {
					s.error = String(error);
				}
				const actionEnd = now();
				s.actionMs = Math.round(actionEnd - ta);
				const pending = new Map(step.probes.map((p) => [p.id, p]));
				const results = {};
				for (;;) {
					for (const [id, p] of pending) {
						const answer = await answerFor(p);
						const expected = step.expect[id];
						results[id] = { answer, expected };
						if (JSON.stringify(answer) === JSON.stringify(expected)) {
							results[id].matchedMs = Math.round(now() - actionEnd);
							pending.delete(id);
						}
					}
					if (!pending.size || now() - actionEnd > (step.timeoutMs ?? 30000))
						break;
					await sleep(200);
				}
				s.probes = results;
				s.stale = [...pending.keys()];
				if (step.action === "burst") {
					await vscode.commands.executeCommand("workbench.action.files.revert");
				}
				out.steps.push(s);
				save();
			}
		}
		out.rss.push(tree("end"));
	} catch (error) {
		out.errors.push(String(error?.stack ?? error));
	}
	out.finishedMs = since();
	out.phase = "done";
	save();

	function tsInfo() {
		try {
			const list = system.listProcesses();
			const ts =
				list.find(
					(p) =>
						/typescript[\\/]lib[\\/]tsserver\.js/.test(p.command) &&
						!/partialSemantic|syntactic/.test(p.command),
				) ??
				list.find((p) => /typescript[\\/]lib[\\/]tsserver\.js/.test(p.command));
			const tsgo = list.some((p) => /native-preview/i.test(p.command));
			if (!ts) return { tsserver: null, tsgo };
			const idx = ts.command.search(/typescript[\\/]lib[\\/]tsserver\.js/);
			const startAt =
				Math.max(
					ts.command.lastIndexOf(" /", idx),
					ts.command.lastIndexOf(" ", ts.command.lastIndexOf(":\\", idx)),
				) + 1;
			const dir = ts.command.slice(startAt, idx + "typescript".length);
			const pkg = JSON.parse(
				fs.readFileSync(path.join(dir, "package.json"), "utf8"),
			);
			const origin = /[\\/]resources[\\/]app[\\/]extensions[\\/]/i.test(dir)
				? "bundled"
				: "tsdk";
			return { tsserver: pkg.version, origin, tsgo };
		} catch (error) {
			return { error: String(error) };
		}
	}
};
