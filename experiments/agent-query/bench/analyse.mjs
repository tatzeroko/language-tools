// Summarises benchmark results. node analyse.mjs <results.jsonl>
import { readFileSync } from "node:fs";
import { TASKS } from "./tasks.mjs";

/** Same rule as run.mjs, applied again so that results can be rescored. */
const score = (answer) => {
	const name = String(answer).trim().split("/").pop().toLowerCase();
	return /\.(?:cls|js|xml|permissionset)(?::\d+)?$/.test(name)
		? name
		: name.split(".").pop();
};

const rows = readFileSync(process.argv[2], "utf8")
	.trim()
	.split("\n")
	.map((line) => JSON.parse(line))
	.filter((r) => !r.failed && r.cost > 0)
	.map((r) => {
		const want = new Set(TASKS.find((t) => t.id === r.task).answer.map(score));
		const got = new Set((r.given ?? []).map(score));
		const hit = [...want].filter((x) => got.has(x)).length;
		return {
			...r,
			missed: want.size - hit,
			extra: got.size - hit,
			correct: hit === want.size && got.size === want.size,
		};
	});

const group = (key) => {
	const out = new Map();
	for (const r of rows) {
		const k = key(r);
		out.set(k, [...(out.get(k) ?? []), r]);
	}
	return [...out].sort(([a], [b]) => (a < b ? -1 : 1));
};

const tokens = (r) =>
	(r.input ?? 0) + (r.cacheRead ?? 0) + (r.cacheWrite ?? 0) + (r.output ?? 0);

const summary = (list) => {
	const average = (f) =>
		list.reduce((a, r) => a + (f(r) ?? 0), 0) / list.length;
	return {
		runs: list.length,
		correct: list.filter((r) => r.correct).length,
		missed: list.reduce((a, r) => a + r.missed, 0),
		extra: list.reduce((a, r) => a + r.extra, 0),
		calls: +average((r) => r.toolCalls).toFixed(1),
		tokens: Math.round(average(tokens)),
		cost: +average((r) => r.cost).toFixed(4),
		seconds: Math.round(average((r) => r.seconds)),
	};
};

console.log("By model, kind of task and condition");
for (const [key, list] of group(
	(r) => `${r.model.replace("claude-", "")} ${r.kind} ${r.condition}`,
))
	console.log(key.padEnd(28), JSON.stringify(summary(list)));

console.log("\nBy task and condition, both models");
for (const [key, list] of group((r) => `${r.task} ${r.condition}`)) {
	const s = summary(list);
	console.log(
		key.padEnd(24),
		`${s.correct}/${s.runs} correct`,
		`missed ${s.missed} extra ${s.extra}`,
		`calls ${s.calls}`,
		`tokens ${s.tokens}`,
		`$${s.cost}`,
		`${s.seconds}s`,
	);
}

console.log("\nWrong answers");
for (const r of rows.filter((x) => !x.correct))
	console.log(
		r.model.replace("claude-", ""),
		r.task,
		r.condition,
		`missed ${r.missed} extra ${r.extra}`,
		JSON.stringify(r.given)?.slice(0, 150),
		JSON.stringify(r.calls),
	);

const withTool = rows.filter((r) => r.condition === "tz");
console.log(
	"\nRuns offered tz that used it:",
	withTool.filter((r) => r.calls.tz).length,
	"of",
	withTool.length,
);
