// Packs the publishable packages, installs them the way users do, outside the
// workspace, and checks that the installed server generates declarations.
import { execFileSync, execSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const repo = path.resolve(import.meta.dirname, "..");
const dir = mkdtempSync(path.join(tmpdir(), "tz smoke "));
for (const name of ["language-server", "typescript-plugin"])
	execSync(`pnpm pack --pack-destination "${dir}"`, {
		cwd: path.join(repo, "packages", name),
		stdio: "ignore",
	});
writeFileSync(path.join(dir, "package.json"), '{"private":true}');
const archives = readdirSync(dir).filter((f) => f.endsWith(".tgz"));
execSync(
	`npm install --no-audit --no-fund ${archives.map((f) => `"./${f}"`).join(" ")}`,
	{ cwd: dir, stdio: "inherit" },
);
console.log(
	execFileSync(
		process.execPath,
		[
			path.join(repo, "scripts/check-native.mjs"),
			path.join(dir, "node_modules"),
		],
		{ encoding: "utf8" },
	),
);

const work = path.join(dir, "sf project");
mkdirSync(path.join(work, "app/classes"), { recursive: true });
writeFileSync(
	path.join(work, "sfdx-project.json"),
	'{"packageDirectories":[{"path":"app"}]}',
);
writeFileSync(
	path.join(work, "app/classes/Ctl.cls"),
	"public with sharing class Ctl implements Foo { @AuraEnabled public static string go(Id x) { return null; } }",
);
const installed = path.join(dir, "node_modules/@tatzeroko");
execFileSync(process.execPath, [
	"-e",
	`require(${JSON.stringify(path.join(installed, "typescript-plugin"))})`,
]);

const server = spawn(process.execPath, [
	path.join(installed, "language-server/bin/server.js"),
	"--stdio",
]);
server.stderr.pipe(process.stderr);
const send = (m) => {
	const s = JSON.stringify({ jsonrpc: "2.0", ...m });
	server.stdin.write(`Content-Length: ${Buffer.byteLength(s)}\r\n\r\n${s}`);
};
send({
	id: 1,
	method: "initialize",
	params: {
		processId: process.pid,
		capabilities: {},
		rootUri: null,
		workspaceFolders: [{ uri: pathToFileURL(work).href, name: "w" }],
	},
});
send({ method: "initialized", params: {} });
let received = "";
server.stdout.on("data", (chunk) => {
	received += chunk;
});
const expected = "go: { (params: { x?: string | null }): Promise<string>";
for (let i = 0; i < 100 && !received.includes(expected); i++)
	await new Promise((r) => setTimeout(r, 100));
server.kill();
if (!received.includes(expected))
	throw new Error(
		`Unexpected output on ${process.platform}-${process.arch}: ${received}`,
	);
const entries = readdirSync(work).sort().join();
if (entries !== "app,sfdx-project.json")
	throw new Error(`The server wrote to the project: ${entries}`);
console.log(`ok on ${process.platform}-${process.arch}`);
