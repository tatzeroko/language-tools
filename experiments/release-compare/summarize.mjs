// Markdown summary of a results.json written by run.mjs.
//   node summarize.mjs <results.json> [> summary.md]
import { readFileSync } from "node:fs";
import { KINDS } from "./lib/probes.mjs";

const median = (xs) => {
	const v = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
	if (!v.length) return null;
	const m = Math.floor(v.length / 2);
	return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2);
};
const range = (xs) => {
	const v = xs.filter((x) => typeof x === "number");
	return v.length ? `${Math.min(...v)}–${Math.max(...v)}` : "–";
};
const mb = (kb) => (typeof kb === "number" ? Math.round(kb / 1024) : null);
const fmt = (x, unit = "") =>
	x === null || x === undefined ? "–" : `${x}${unit}`;
const role = (sample, r) => sample?.roles?.[r]?.rssKb;
const tally = (list, field) => {
	const t = { correct: 0, wrong: 0, missing: 0 };
	for (const p of list) {
		const v = p[field]?.verdict;
		if (v) t[v]++;
	}
	return t;
};
const ratio = (t) => `${t.correct}/${t.wrong}/${t.missing}`;

export function summarize(results) {
	const L = results.meta.labels;
	const name = (v) => L[v] ?? v;
	const s = results.sessions;
	const good = (list) => {
		const quiet = list.filter((x) => !x.noisy && x.result);
		return quiet.length ? quiet : list.filter((x) => x.result);
	};
	const lines = [];
	const out = (...l) => lines.push(...l);
	const m = results.meta;
	out(
		"# Tatzeroko release comparison",
		"",
		`${L.A} (A) vs ${L.B} (B), measured ${results.startedAt.slice(0, 10)} on ${m.system.platform}-${m.system.arch}, ${m.system.cpuModel} (${m.system.cpus} CPUs, ${Math.round(m.system.totalMemMb / 1024)} GB), VS Code ${m.vscode.version}, Node ${m.system.node} (harness).`,
		"All figures are **measured** in real VS Code sessions unless marked otherwise. Times in ms, memory in MB (RSS).",
		`Sessions: ${s.length}; flagged noisy (machine busy > ${Math.round((m.options.maxForeign ?? 0.2) * 100)}% before or after): ${s.filter((x) => x.noisy).length}; noisy sessions are left out of medians when a quiet one exists.`,
		"",
	);
	const ver = results.vsixVerification;
	if (ver) {
		const mk = ver.sources.marketplace;
		out(
			"## VSIX provenance",
			"",
			`- A \`${m.vsix.A.file}\` sha256 \`${m.vsix.A.sha256}\`. Marketplace ${mk?.unavailable ? `unavailable (${mk.unavailable})` : mk.identicalBytes ? "serves byte-identical bytes" : mk.identicalContents ? "serves identical file contents (different zip bytes)" : `DIFFERS: ${mk.differing.length} files differ, ${mk.onlyLocal.length} only local, ${mk.onlyRemote.length} only remote`}. Open VSX: ${ver.sources.openVsx?.unavailable ? `not listed (${ver.sources.openVsx.unavailable})` : ver.sources.openVsx.identicalContents ? "identical contents" : "differs"}.`,
			`- B \`${m.vsix.B.file}\` sha256 \`${m.vsix.B.sha256}\`, ${Math.round(m.vsix.B.bytes / 1024)} KB (A: ${Math.round(m.vsix.A.bytes / 1024)} KB).`,
			"",
		);
	}

	// ---- 1 startup ----
	const startup = s.filter((x) => x.scenario === "startup");
	if (startup.length) {
		out(
			"## 1. Startup and indexing; memory at ready",
			"",
			"Ready = first *correct* go-to-definition answer for the readiness probe, counted from the end of `activate()`; first answer = first non-empty answer. `–` = never within the timeout. Median over quiet rounds (range in brackets).",
			"",
			"| corpus | probe | A ready | B ready | A first answer | B first answer | A server MB | B server MB | A tsserver MB | B tsserver MB | rounds A/B |",
			"|---|---|---|---|---|---|---|---|---|---|---|",
		);
		for (const corpus of [...new Set(startup.map((x) => x.corpus))]) {
			const row = (v) =>
				good(startup.filter((x) => x.corpus === corpus && x.variant === v));
			const a = row("A");
			const b = row("B");
			const t = (list, f) => list.map((x) => x.result.timeline?.[f]);
			const ready = (list) => {
				const vals = t(list, "readyMs");
				const med = median(vals);
				return `${fmt(med)} (${range(vals)})${vals.some((v) => v === null) ? ` ${vals.filter((v) => v === null).length}×–` : ""}`;
			};
			const rss = (list, r) =>
				median(list.map((x) => mb(role(x.result.rss?.[0], r))));
			const kind = a[0]?.result.timeline?.readinessProbe?.split(":")[0] ?? "–";
			out(
				`| ${corpus} | ${kind} | ${ready(a)} | ${ready(b)} | ${fmt(median(t(a, "firstAnswerMs")))} | ${fmt(median(t(b, "firstAnswerMs")))} | ${fmt(rss(a, "tatzerokoServer"))} | ${fmt(rss(b, "tatzerokoServer"))} | ${fmt(rss(a, "tsserverSemantic"))} | ${fmt(rss(b, "tsserverSemantic"))} | ${a.length}/${b.length} |`,
			);
		}
		out("");

		// ---- 5 accuracy ----
		out(
			"## 5. Accuracy probes (definition / hover / completion)",
			"",
			"Cells are correct/wrong/missing. Probes and expected targets are generated from the files (see README). From the last quiet round (completion scoring was corrected after round 1 of the 2026-12-02 run; see README); `flaky` counts probes whose definition verdict changed between rounds.",
			"",
			"| corpus | kind | n | A definition | B definition | A hover | B hover | A completion | B completion | flaky A/B |",
			"|---|---|---|---|---|---|---|---|---|---|",
		);
		for (const corpus of [...new Set(startup.map((x) => x.corpus))]) {
			const first = (v) =>
				good(startup.filter((x) => x.corpus === corpus && x.variant === v)).at(
					-1,
				);
			const a = first("A")?.result.probes ?? [];
			const b = first("B")?.result.probes ?? [];
			const flaky = (v) => {
				const runs = startup.filter(
					(x) => x.corpus === corpus && x.variant === v && x.result?.probes,
				);
				const by = new Map();
				for (const r of runs)
					for (const p of r.result.probes) {
						if (!by.has(p.id)) by.set(p.id, new Set());
						by.get(p.id).add(p.definition?.verdict);
					}
				return [...by.values()].filter((x) => x.size > 1).length;
			};
			for (const kind of KINDS) {
				const ka = a.filter((p) => p.kind === kind);
				const kb = b.filter((p) => p.kind === kind);
				if (!ka.length && !kb.length) continue;
				const comp = (list) => {
					const withC = list.filter((p) => p.completion);
					return withC.length ? ratio(tally(withC, "completion")) : "n/a";
				};
				out(
					`| ${corpus} | ${kind} | ${Math.max(ka.length, kb.length)} | ${ratio(tally(ka, "definition"))} | ${ratio(tally(kb, "definition"))} | ${ratio(tally(ka, "hover"))} | ${ratio(tally(kb, "hover"))} | ${comp(ka)} | ${comp(kb)} | ${flaky("A")}/${flaky("B")} |`,
				);
			}
		}
		out("");
	}

	// ---- 2 long ----
	const long = s.filter((x) => x.scenario === "long");
	if (long.length) {
		out(
			"## 2. Memory over a long session with periodic edits",
			"",
			"RSS sampled every interval while an unsaved edit is applied and a definition is requested. Medians over quiet rounds of: value at ready, peak, last sample. Growth = last minus first sample.",
			"",
			"| version | corpus | rounds | server ready | server peak | server last | server growth | tsserver ready | tsserver peak | tsserver last | VS Code tree peak | definition ms (median of samples) | wrong/missing samples |",
			"|---|---|---|---|---|---|---|---|---|---|---|---|---|",
		);
		for (const v of ["A", "B"]) {
			const list = good(long.filter((x) => x.variant === v));
			if (!list.length) continue;
			const per = (fn) => median(list.map(fn));
			const series = (x, r) =>
				(x.result.long?.samples ?? [])
					.map((p) => mb(role(p, r)))
					.filter((n) => n !== null);
			const bad = list.reduce(
				(n, x) =>
					n +
					(x.result.long?.samples ?? []).filter(
						(p) => p.verdict && p.verdict !== "correct",
					).length,
				0,
			);
			const total = list.reduce(
				(n, x) => n + (x.result.long?.samples?.length ?? 0),
				0,
			);
			out(
				`| ${name(v)} | ${list[0].corpus} | ${list.length} | ${fmt(per((x) => mb(role(x.result.rss?.[0], "tatzerokoServer"))))} | ${fmt(per((x) => Math.max(...series(x, "tatzerokoServer"), 0) || null))} | ${fmt(per((x) => series(x, "tatzerokoServer").at(-1) ?? null))} | ${fmt(
					per((x) => {
						const q = series(x, "tatzerokoServer");
						return q.length ? q.at(-1) - q[0] : null;
					}),
				)} | ${fmt(per((x) => mb(role(x.result.rss?.[0], "tsserverSemantic"))))} | ${fmt(per((x) => Math.max(...series(x, "tsserverSemantic"), 0) || null))} | ${fmt(per((x) => series(x, "tsserverSemantic").at(-1) ?? null))} | ${fmt(per((x) => Math.max(...(x.result.long?.samples ?? []).map((p) => mb(p.totalKb) ?? 0))))} | ${fmt(median(list.flatMap((x) => (x.result.long?.samples ?? []).map((p) => p.definitionMs))))} | ${bad}/${total} |`,
			);
		}
		out("");
	}

	// ---- 3 multi ----
	const multi = s.filter((x) => x.scenario === "multi");
	if (multi.length) {
		const set = results.probeSets.multi;
		const expected = new Map(set.probes.map((p) => [p.id, p.expected]));
		out(
			"## 3. Multi-project workspace",
			"",
			`Projects: ${set.projects.map((p) => `\`${p.root}\``).join(", ")}. Definition correct/wrong/missing; *other project* = a wrong answer whose file has the expected name but lies in another project (the planted twin or a same-named class).`,
			"",
			"| layout | version | rounds | ready | definition | other project | hover | completion |",
			"|---|---|---|---|---|---|---|---|",
		);
		for (const layout of [...new Set(multi.map((x) => x.corpus))])
			for (const v of ["A", "B"]) {
				const list = good(
					multi.filter((x) => x.corpus === layout && x.variant === v),
				);
				if (!list.length) continue;
				const probes = list.at(-1).result.probes ?? [];
				const other = probes.filter((p) => {
					const e = expected.get(p.id);
					if (p.definition?.verdict !== "wrong" || !e?.file) return false;
					const base = e.file.split("/").pop();
					return p.definition.answer.some((a) =>
						a.split(":")[0].endsWith(`/${base}`),
					);
				}).length;
				out(
					`| ${layout} | ${name(v)} | ${list.length} | ${fmt(median(list.map((x) => x.result.timeline?.readyMs)))} | ${ratio(tally(probes, "definition"))} | ${other} | ${ratio(tally(probes, "hover"))} | ${ratio(
						tally(
							probes.filter((p) => p.completion),
							"completion",
						),
					)} |`,
				);
			}
		out("");
	}

	// ---- 4 churn ----
	const churn = s.filter((x) => x.scenario === "churn");
	if (churn.length) {
		out(
			"## 4. Edits, deletions, renames, branch switches",
			"",
			`Plan: ${Object.entries(results.churnPlan ?? {})
				.filter(([k]) => !["probes", "steps"].includes(k))
				.map(([k, v]) => `${k} \`${v}\``)
				.join("; ")}.`,
			"Each step is compared with a fresh window opened on the same tree state (same version). *matched* = probes whose answer equalled the fresh window's within 30 s; latency = median time from the end of the step to a matching answer; *stale* lists probes that never matched (from the first quiet round; counts summed over rounds in brackets).",
			"",
			"| step | A matched | A latency | A stale | B matched | B latency | B stale |",
			"|---|---|---|---|---|---|---|",
		);
		const runs = {
			A: good(churn.filter((x) => x.variant === "A")),
			B: good(churn.filter((x) => x.variant === "B")),
		};
		const steps = runs.B[0]?.result.steps ?? runs.A[0]?.result.steps ?? [];
		steps.forEach((step, i) => {
			const cell = (v) => {
				const all = runs[v].map((r) => r.result.steps?.[i]).filter(Boolean);
				if (!all.length) return ["–", "–", "–"];
				const first = all[0];
				const total = Object.keys(first.probes).length;
				const matched = total - first.stale.length;
				const lat = median(
					all.flatMap((st) => Object.values(st.probes).map((p) => p.matchedMs)),
				);
				const staleSum = all.reduce((n, st) => n + st.stale.length, 0);
				return [
					`${matched}/${total}`,
					fmt(lat),
					`${first.stale.join(", ") || "none"} [${staleSum}]`,
				];
			};
			out(
				`| ${step.name} | ${cell("A").join(" | ")} | ${cell("B").join(" | ")} |`,
			);
		});
		out("");
	}

	// ---- 6 coexistence ----
	const coex = s.filter((x) => x.scenario === "coexistence");
	if (coex.length) {
		out(
			"## 6. Coexistence with the Salesforce extensions",
			"",
			`Installed: ${(results.extensions.sf ?? []).join(", ")}. Duplicates: definition answers listing the same location twice; completion lists offering the expected label more than once; reference lists with repeated locations. Log errors: \`[error]\`/Error/Exception lines in the session's VS Code logs (all sources), and lines mentioning Tatzeroko with an error word.`,
			"",
			"| variant | rounds | definition c/w/m | hover c/w/m | completion c/w/m | dup definitions | dup completions | dup references | log error lines | Tatzeroko error lines |",
			"|---|---|---|---|---|---|---|---|---|---|",
		);
		for (const variant of ["SF", "A+SF", "B+SF"]) {
			const list = good(coex.filter((x) => x.variant === variant));
			if (!list.length) continue;
			const probes = list.at(-1).result.probes ?? [];
			const label = variant.replace("A", name("A")).replace("B", name("B"));
			const logErr = median(
				list.map((x) =>
					Object.values(x.logs?.errorLines ?? {}).reduce((a, b) => a + b, 0),
				),
			);
			const tz = median(list.map((x) => x.logs?.tatzeroko?.length ?? 0));
			out(
				`| ${label} | ${list.length} | ${ratio(tally(probes, "definition"))} | ${ratio(tally(probes, "hover"))} | ${ratio(
					tally(
						probes.filter((p) => p.completion),
						"completion",
					),
				)} | ${probes.filter((p) => p.definition?.duplicates > 0).length} | ${probes.filter((p) => p.completion?.expectedCount > 1).length} | ${probes.filter((p) => p.references?.duplicates > 0).length} | ${fmt(logErr)} | ${fmt(tz)} |`,
			);
		}
		out("");
	}

	// ---- 7 writes ----
	const withWrites = s.filter((x) => x.writes);
	if (withWrites.length) {
		out(
			"## 7. Zero configuration, zero workspace writes",
			"",
			"Every file of the workspace copy (dotfiles included) hashed before and after each session. Paths created/modified/deleted, by installed extension set:",
			"",
			"| extensions | sessions | created | modified | deleted |",
			"|---|---|---|---|---|",
		);
		for (const envName of [...new Set(withWrites.map((x) => x.env))]) {
			const list = withWrites.filter((x) => x.env === envName);
			const union = (k) => [...new Set(list.flatMap((x) => x.writes[k]))];
			const show = (xs) =>
				xs.length
					? xs
							.slice(0, 8)
							.map((f) => `\`${f}\``)
							.join(", ") + (xs.length > 8 ? ` … (+${xs.length - 8})` : "")
					: "none";
			const label = envName
				.replace("tz-A", name("A"))
				.replace("tz-B", name("B"));
			out(
				`| ${label} | ${list.length} | ${show(union("created"))} | ${show(union("modified"))} | ${show(union("deleted"))} |`,
			);
		}
		out("");
	}

	// ---- 8 typescript ----
	const ts = s.filter((x) => x.scenario === "typescript");
	if (ts.length) {
		out(
			"## 8. TypeScript versions",
			"",
			"Same probes without Apex class references. tsserver = version of the running tsserver process (from its package.json), `tsgo` = TypeScript 7 native preview process seen.",
			"",
			"| variant | version | rounds | tsserver | ready | definition c/w/m | hover c/w/m | completion c/w/m |",
			"|---|---|---|---|---|---|---|---|",
		);
		for (const variant of [...new Set(ts.map((x) => x.corpus))])
			for (const v of ["A", "B"]) {
				const list = good(
					ts.filter((x) => x.corpus === variant && x.variant === v),
				);
				if (!list.length) continue;
				const probes = list.at(-1).result.probes ?? [];
				const info = list[0].result.typescript ?? {};
				out(
					`| ${variant.split(":")[1]} | ${name(v)} | ${list.length} | ${info.tsserver ? `${info.tsserver} (${info.origin})` : "–"}${info.tsgo ? " + tsgo" : ""} | ${fmt(median(list.map((x) => x.result.timeline?.readyMs)))} | ${ratio(tally(probes, "definition"))} | ${ratio(tally(probes, "hover"))} | ${ratio(
						tally(
							probes.filter((p) => p.completion),
							"completion",
						),
					)} |`,
				);
			}
		out("");
	}

	// ---- load ----
	out(
		"## Machine load",
		"",
		`Busy fraction of all CPUs over 3 s, sampled before and after every session (VS Code not running): before median ${fmt(median(s.map((x) => Math.round(x.load.before.busyFraction * 100))), "%")} (${range(s.map((x) => Math.round(x.load.before.busyFraction * 100)))}%), after median ${fmt(median(s.map((x) => Math.round(x.load.after.busyFraction * 100))), "%")}.`,
		"",
	);
	const failed = s.filter(
		(x) => !x.result || x.result.errors?.length || x.timedOut,
	);
	if (failed.length) {
		out("## Session problems", "");
		for (const x of failed.slice(0, 40))
			out(
				`- ${x.id}: exit ${x.exit}${x.timedOut ? ", timed out" : ""}${x.result ? "" : ", no probe result"}${
					x.result?.errors?.length
						? `, errors: ${x.result.errors
								.map((e) => e.split("\n")[0])
								.join("; ")
								.slice(0, 300)}`
						: ""
				}`,
			);
		out("");
	}
	for (const n of results.notes ?? []) out(`- ${n}`);
	return `${lines.join("\n")}\n`;
}

if (process.argv[1] === import.meta.filename) {
	process.stdout.write(
		summarize(JSON.parse(readFileSync(process.argv[2], "utf8"))),
	);
}
