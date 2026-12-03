// What does an answer cost an agent, compared with searching text? Bytes stand in for
// tokens (about 4 bytes each). "Search" is ripgrep's lines for the name, which is the
// least an agent would read; it would still have to open files to judge each hit.
import { execFileSync, spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";

const root = path.resolve(process.argv[2]);
const script = path.join(import.meta.dirname, "query.mjs");
const rg = (pattern) => {
	try {
		return execFileSync(
			"rg",
			[
				"-n",
				"-w",
				"--no-heading",
				pattern,
				".",
				"-g",
				"*.{cls,trigger,js,html,xml}",
			],
			{ cwd: root, encoding: "utf8", maxBuffer: 1e9 },
		);
	} catch {
		return "";
	}
};
const CASES = [
	["symbol", "UTIL_Namespace.getNamespace", "getNamespace"],
	["references", "UTIL_Namespace.getNamespace", "getNamespace"],
	[
		"references",
		"GE_GiftEntryController.retrieveDefaultSGERenderWrapper",
		"retrieveDefaultSGERenderWrapper",
	],
	[
		"references",
		"DataImport__c.Payment_Elevate_Batch_ID__c",
		"Payment_Elevate_Batch_ID__c",
	],
	["references", "c/geFormService", "geFormService"],
	["references", "TDTM_Runnable.run", "run"],
	["symbol", "Allocation__c", "Allocation__c"],
];
const cold = performance.now();
const child = spawn(process.execPath, [script, root, "serve"], {
	stdio: ["pipe", "pipe", "inherit"],
});
const waiting = new Map();
createInterface({ input: child.stdout }).on("line", (line) => {
	const m = JSON.parse(line);
	waiting.get(m.id)?.(line);
});
let id = 0;
const ask = (method, argument) =>
	new Promise((ok) => {
		waiting.set(++id, ok);
		child.stdin.write(`${JSON.stringify({ id, method, argument })}\n`);
	});
await ask("packages");
console.log(
	"cold start to first answer",
	Math.round(performance.now() - cold),
	"ms; memory",
	Math.round(
		+execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)]) / 1024,
	),
	"MB",
);
for (const [method, argument, name] of CASES) {
	const times = [];
	const answers = new Set();
	for (let i = 0; i < 5; i++) {
		const t = performance.now();
		const line = await ask(method, argument);
		times.push(performance.now() - t);
		answers.add(line.replace(/^\{"id":\d+,/, ""));
	}
	const [text] = answers;
	const { result } = JSON.parse(`{${text}`);
	const hits = rg(name);
	console.log(
		`${method} ${argument}`.padEnd(70),
		`${text.length} B`,
		`| search ${hits.length} B in ${hits.split("\n").length - 1} lines`,
		`| uses ${result.total ?? "-"}`,
		`undecided ${result.undecided?.total ?? 0}`,
		`complete ${result.complete ?? "-"}`,
		`| ${times.sort((a, b) => a - b)[2].toFixed(1)} ms`,
		answers.size === 1 ? "deterministic" : "VARIES",
	);
}
const mcp = execFileSync(process.execPath, [script, root, "mcp"], {
	input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n',
	encoding: "utf8",
});
console.log("MCP tool list:", mcp.length, "B");
child.kill();
