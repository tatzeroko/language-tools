// Per-OS process and load sampling. CommonJS, so the orchestrator (ESM) and the
// probe that runs inside the VS Code extension host can both load it.
// macOS and Linux use `ps`; Linux reads /proc/stat for machine CPU; Windows
// uses PowerShell CIM queries (untested here, kept deliberately small).
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @returns {{pid:number, ppid:number, rssKb:number, cpuSec:number, command:string}[]} */
function listProcesses() {
	if (process.platform === "win32") {
		const script =
			"Get-CimInstance Win32_Process | ForEach-Object { '{0}`t{1}`t{2}`t{3}`t{4}' -f $_.ProcessId,$_.ParentProcessId,$_.WorkingSetSize,(($_.KernelModeTime+$_.UserModeTime)/1e7),$_.CommandLine }";
		const out = execFileSync(
			"powershell.exe",
			["-NoProfile", "-Command", script],
			{ encoding: "utf8", maxBuffer: 64 << 20 },
		);
		return out
			.split(/\r?\n/)
			.filter(Boolean)
			.map((line) => {
				const [pid, ppid, ws, cpu, ...rest] = line.split("\t");
				return {
					pid: Number(pid),
					ppid: Number(ppid),
					rssKb: Math.round(Number(ws) / 1024),
					cpuSec: Number(cpu) || 0,
					command: rest.join("\t"),
				};
			});
	}
	// `time` is cumulative CPU; macOS prints [[dd-]hh:]mm:ss.cc, procps hh:mm:ss.
	const out = execFileSync(
		"ps",
		["-A", "-ww", "-o", "pid=,ppid=,rss=,time=,args="],
		{ encoding: "utf8", maxBuffer: 64 << 20 },
	);
	return out
		.split("\n")
		.filter((l) => l.trim())
		.map((line) => {
			const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
			if (!m) return undefined;
			return {
				pid: Number(m[1]),
				ppid: Number(m[2]),
				rssKb: Number(m[3]),
				cpuSec: parseCpuTime(m[4]),
				command: m[5],
			};
		})
		.filter(Boolean);
}

function parseCpuTime(text) {
	let days = 0;
	let rest = text;
	if (rest.includes("-")) {
		const [d, r] = rest.split("-");
		days = Number(d);
		rest = r;
	}
	const parts = rest.split(":").map(Number);
	let sec = 0;
	for (const p of parts) sec = sec * 60 + p;
	return days * 86400 + sec;
}

/** Pid set of `root` and all its descendants. */
function descendants(processes, root) {
	const children = new Map();
	for (const p of processes) {
		if (!children.has(p.ppid)) children.set(p.ppid, []);
		children.get(p.ppid).push(p.pid);
	}
	const set = new Set([root]);
	const stack = [root];
	while (stack.length) {
		for (const c of children.get(stack.pop()) ?? []) {
			if (!set.has(c)) {
				set.add(c);
				stack.push(c);
			}
		}
	}
	return set;
}

/** The VS Code main process: the topmost ancestor whose command has no --type=. */
function findMainProcess(processes, startPid) {
	const byPid = new Map(processes.map((p) => [p.pid, p]));
	let current = byPid.get(startPid);
	let main = current;
	while (current && byPid.has(current.ppid)) {
		const parent = byPid.get(current.ppid);
		if (!/electron|code|visual studio/i.test(parent.command)) break;
		current = parent;
		if (!/--type=/.test(current.command)) main = current;
	}
	return main;
}

/** Classifies a process of the VS Code tree by its command line. */
function classify(p, extensionHostPid) {
	const c = p.command;
	if (p.pid === extensionHostPid) return "extensionHost";
	if (/@tatzeroko[\\/]+language-server[\\/]/i.test(c)) return "tatzerokoServer";
	if (/tsserver(library)?\.js/.test(c)) {
		if (/--serverMode\s+partialSemantic|--serverMode\s+syntactic/.test(c))
			return "tsserverSyntax";
		return "tsserverSemantic";
	}
	if (/native-preview|[\\/]tsgo(\.exe)?\b/i.test(c)) return "tsgo";
	if (/apex-jorje|salesforcedx-vscode-apex/i.test(c) && /java/i.test(c))
		return "apexJorje";
	if (/lwc-language-server|salesforcedx-vscode-lwc/i.test(c))
		return "lwcServer";
	if (/salesforcedx/i.test(c)) return "salesforceOther";
	if (/--type=renderer/.test(c)) return "renderer";
	if (/--type=gpu-process/.test(c)) return "gpu";
	if (/--type=utility/.test(c)) return "utility";
	if (!/--type=/.test(c)) return "main";
	return "other";
}

/**
 * RSS of every process in the VS Code tree that contains `fromPid`, grouped
 * by role. Commands are reduced to the role, never stored.
 */
function sampleTree(fromPid = process.pid) {
	const processes = listProcesses();
	const main = findMainProcess(processes, fromPid);
	const tree = descendants(processes, main?.pid ?? fromPid);
	const roles = {};
	let totalKb = 0;
	let cpuSec = 0;
	for (const p of processes) {
		if (!tree.has(p.pid)) continue;
		const role = classify(p, fromPid);
		roles[role] ??= { count: 0, rssKb: 0, cpuSec: 0 };
		roles[role].count++;
		roles[role].rssKb += p.rssKb;
		roles[role].cpuSec += p.cpuSec;
		totalKb += p.rssKb;
		cpuSec += p.cpuSec;
	}
	return { t: Date.now(), totalKb, cpuSec, roles };
}

/** Machine-wide CPU busy fraction (0..1 of all cores) over `ms`. */
async function machineBusy(ms = 3000) {
	if (process.platform === "linux") {
		const read = () => {
			const f = fs.readFileSync("/proc/stat", "utf8").split("\n")[0];
			const n = f.trim().split(/\s+/).slice(1).map(Number);
			const idle = n[3] + (n[4] ?? 0);
			return { idle, total: n.reduce((a, b) => a + b, 0) };
		};
		const a = read();
		await sleep(ms);
		const b = read();
		return 1 - (b.idle - a.idle) / (b.total - a.total || 1);
	}
	// macOS and Windows: sum of per-process CPU time deltas.
	const a = listProcesses();
	const t0 = Date.now();
	await sleep(ms);
	const b = listProcesses();
	const wall = (Date.now() - t0) / 1000;
	const before = new Map(a.map((p) => [p.pid, p.cpuSec]));
	let used = 0;
	for (const p of b) {
		const prev = before.get(p.pid);
		if (prev !== undefined && p.cpuSec >= prev) used += p.cpuSec - prev;
	}
	return Math.min(1, used / (wall * os.cpus().length));
}

/** Load figures without process names (results are meant to be public). */
async function machineLoad(ms = 3000) {
	const busy = await machineBusy(ms);
	return {
		t: new Date().toISOString(),
		loadavg: process.platform === "win32" ? null : os.loadavg(),
		cpus: os.cpus().length,
		busyFraction: Number(busy.toFixed(4)),
		freeMemMb: Math.round(os.freemem() / 2 ** 20),
	};
}

function systemInfo() {
	const cpus = os.cpus();
	return {
		platform: process.platform,
		arch: process.arch,
		osRelease: os.release(),
		osVersion: typeof os.version === "function" ? os.version() : null,
		cpuModel: cpus[0]?.model ?? null,
		cpus: cpus.length,
		totalMemMb: Math.round(os.totalmem() / 2 ** 20),
		node: process.version,
	};
}

module.exports = {
	listProcesses,
	sampleTree,
	machineBusy,
	machineLoad,
	systemInfo,
	classify,
	sleep,
};
