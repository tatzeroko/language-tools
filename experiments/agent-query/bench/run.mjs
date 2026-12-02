// Runs the tasks with and without the query command, using Claude Code headlessly.
// node run.mjs <folder with projects> <model> <repeats> <out.jsonl> [task ids...]
// Read-only tools, no user settings, no MCP, a budget per run. Costs money.
import { spawn } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	mkdirSync,
	mkdtempSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { TASKS } from "./tasks.mjs";

const [projects, model, repeats, out, ...only] = process.argv.slice(2);
const bin = mkdtempSync(path.join(tmpdir(), "tz-bin-"));
mkdirSync(bin, { recursive: true });
writeFileSync(
	path.join(bin, "tz"),
	`#!/bin/sh\nexec "${process.execPath}" "${path.resolve(import.meta.dirname, "../query.mjs")}" . "$@"\n`,
);
chmodSync(path.join(bin, "tz"), 0o755);
const READ = [
	"Read",
	"Grep",
	"Glob",
	...[
		"rg",
		"grep",
		"sed -n",
		"cat",
		"ls",
		"find",
		"wc",
		"head",
		"tail",
		"sort",
		"uniq",
		"awk",
		"cut",
	].map((c) => `Bash(${c}:*)`),
];
const HELP = `You also have the command \`tz\`, which answers from a semantic index of this project as JSON:
- \`tz symbol X\`: declaration of Type (with all subtypes), Type.member, Object__c.Field__c or c/component
- \`tz references X\`: uses of one, grouped by the method or file they are in ("at" is path:lines; relation and uncertain are marked). Type.method(String, Integer) picks one overload
- \`tz at path:line:column\`: what the name at a place resolves to
It does not replace reading or text search where those are simpler.`;

function run(task, condition) {
	const prompt = `${task.ask}\n\n${condition === "tz" ? `${HELP}\n\n` : ""}Work only in the current folder and do not change files. End with one line: ANSWER: followed by a JSON array of strings.`;
	const tools = condition === "tz" ? [...READ, "Bash(tz:*)"] : READ;
	const started = performance.now();
	return new Promise((resolve) => {
		const child = spawn(
			"claude",
			[
				"-p",
				prompt,
				"--model",
				model,
				"--output-format",
				"stream-json",
				"--verbose",
				"--no-session-persistence",
				"--setting-sources",
				"",
				"--strict-mcp-config",
				"--tools",
				"Bash,Read,Grep,Glob",
				"--allowedTools",
				...tools,
				"--max-budget-usd",
				"0.6",
			],
			{
				cwd: path.join(projects, task.project),
				env: {
					...process.env,
					PATH: `${bin}:${process.env.PATH}`,
					CLAUDECODE: "",
				},
				stdio: ["ignore", "pipe", "ignore"],
			},
		);
		const timer = setTimeout(() => child.kill(), 400000);
		let buffer = "";
		const calls = {};
		let denied = 0;
		let last;
		child.stdout.on("data", (d) => {
			buffer += d;
			const list = buffer.split("\n");
			buffer = list.pop();
			for (const l of list) {
				let m;
				try {
					m = JSON.parse(l);
				} catch {
					continue;
				}
				for (const c of m.type === "assistant"
					? (m.message?.content ?? [])
					: [])
					if (c.type === "tool_use") {
						const name =
							c.name === "Bash"
								? /\btz\b/.test(c.input?.command ?? "")
									? "tz"
									: "Bash"
								: c.name;
						calls[name] = (calls[name] ?? 0) + 1;
					}
				for (const c of m.type === "user" && Array.isArray(m.message?.content)
					? m.message.content
					: [])
					if (c.type === "tool_result" && c.is_error) denied++;
				if (m.type === "result") last = m;
			}
		});
		child.on("close", () => {
			clearTimeout(timer);
			const text = last?.result ?? "";
			let given;
			try {
				given = JSON.parse(/ANSWER:\s*(\[[\s\S]*\])/.exec(text)?.[1] ?? "null");
			} catch {}
			const norm = (x) => score(String(x));
			const got = new Set((given ?? []).map(norm));
			const want = new Set(task.answer.map(norm));
			const hit = [...want].filter((x) => got.has(x)).length;
			const u = last?.usage ?? {};
			resolve({
				task: task.id,
				kind: task.kind,
				condition,
				model,
				answered: given !== undefined && given !== null,
				want: want.size,
				got: got.size,
				hit,
				missed: want.size - hit,
				extra: got.size - hit,
				correct: hit === want.size && got.size === want.size,
				calls,
				toolCalls: Object.values(calls).reduce((a, b) => a + b, 0),
				errors: denied,
				turns: last?.num_turns,
				input: u.input_tokens,
				cacheRead: u.cache_read_input_tokens,
				cacheWrite: u.cache_creation_input_tokens,
				output: u.output_tokens,
				cost: last?.total_cost_usd,
				seconds: Math.round((performance.now() - started) / 1000),
				stop: last?.subtype,
				given,
			});
		});
	});
}
/**
 * One spelling per answer: the file name of a path, and the simple name of an inner
 * class (`Outer.Inner` and `Inner` are the same answer).
 */
export function score(answer) {
	const name = path.basename(answer.trim()).toLowerCase();
	return /\.(?:cls|js|xml|permissionset)(?::\d+)?$/.test(name)
		? name
		: name.split(".").pop();
}

const jobs = [];
for (let i = 0; i < +repeats; i++)
	for (const t of TASKS)
		if (t.answer && (only.length === 0 || only.includes(t.id)))
			for (const c of i % 2 ? ["tz", "plain"] : ["plain", "tz"])
				jobs.push([t, c]);
let next = 0;
await Promise.all(
	Array.from({ length: 3 }, async () => {
		while (next < jobs.length) {
			const [t, c] = jobs[next++];
			let r = await run(t, c);
			// A run that cost nothing never reached the model, as when a limit is hit.
			for (let attempt = 1; !(r.cost > 0) && attempt <= 3; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 60000 * attempt));
				r = await run(t, c);
			}
			r.failed = !(r.cost > 0);
			appendFileSync(out, `${JSON.stringify(r)}\n`);
			console.log(
				t.id.padEnd(17),
				c.padEnd(6),
				r.correct ? "correct" : `missed ${r.missed} extra ${r.extra}`.padEnd(7),
				`calls ${r.toolCalls}`,
				`$${r.cost?.toFixed(3)}`,
				`${r.seconds}s`,
				r.stop,
			);
		}
	}),
);
