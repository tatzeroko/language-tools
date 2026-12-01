// Reports which VS Code targets can load the native modules in a folder, for
// example an unpacked VSIX. Reads file headers only; never loads a binary.
// Exits 1 if any target is broken.   node scripts/check-native.mjs <folder>
import {
	closeSync,
	existsSync,
	openSync,
	readdirSync,
	readSync,
} from "node:fs";
import path from "node:path";

const TARGETS = [
	"darwin-arm64",
	"darwin-x64",
	"linux-arm64",
	"linux-x64",
	"win32-arm64",
	"win32-x64",
];

function header(file) {
	const fd = openSync(file, "r");
	const b = Buffer.alloc(4096);
	readSync(fd, b, 0, b.length, 0);
	closeSync(fd);
	if (b.readUInt32BE(0) === 0x7f454c46)
		return [`linux-${{ 62: "x64", 183: "arm64" }[b.readUInt16LE(18)]}`];
	if (b.readUInt32LE(0) === 0xfeedfacf)
		return [
			`darwin-${{ 16777223: "x64", 16777228: "arm64" }[b.readUInt32LE(4)]}`,
		];
	if (b.readUInt32BE(0) === 0xcafebabe) {
		const out = [];
		for (let i = 0; i < b.readUInt32BE(4); i++)
			out.push(
				`darwin-${{ 16777223: "x64", 16777228: "arm64" }[b.readUInt32BE(8 + i * 20)]}`,
			);
		return out;
	}
	if (b.toString("latin1", 0, 2) === "MZ")
		return [
			`win32-${{ 34404: "x64", 43620: "arm64" }[b.readUInt16LE(b.readUInt32LE(60) + 4)]}`,
		];
	return ["unknown"];
}

const nodeFiles = (dir) =>
	existsSync(dir)
		? readdirSync(dir)
				.filter((f) => f.endsWith(".node"))
				.map((f) => path.join(dir, f))
		: [];

/** The file node-gyp-build would pick: a local build first, then a prebuild. */
function pick(pkg, target) {
	const [platform, arch] = target.split("-");
	const local =
		nodeFiles(path.join(pkg, "build/Release"))[0] ??
		nodeFiles(path.join(pkg, "build/Debug"))[0];
	if (local) return local;
	const prebuilds = path.join(pkg, "prebuilds");
	const dirs = existsSync(prebuilds) ? readdirSync(prebuilds) : [];
	const dir = dirs
		.map((d) => ({
			d,
			p: d.split("-")[0],
			a: (d.split("-")[1] ?? "").split("+"),
		}))
		.filter((x) => x.p === platform && x.a.includes(arch))
		.sort((x, y) => x.a.length - y.a.length)[0];
	return dir && nodeFiles(path.join(prebuilds, dir.d))[0];
}

function packages(dir, found = new Set()) {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) packages(p, found);
		else if (e.name.endsWith(".node"))
			found.add(p.replace(/[\\/](build|prebuilds)[\\/].*$/, ""));
	}
	return found;
}

const root = process.argv[2];
let broken = 0;
for (const pkg of packages(root)) {
	console.log(path.relative(root, pkg));
	for (const target of TARGETS) {
		const file = pick(pkg, target);
		const has = file ? header(file) : [];
		const ok = has.includes(target);
		if (!ok) broken++;
		console.log(
			`  ${target.padEnd(13)}${ok ? "ok    " : "BROKEN"} ${file ? `${path.relative(pkg, file)} (${has.join(", ")})` : "no binary"}`,
		);
	}
}
console.log(broken ? `${broken} broken target(s)` : "No broken native modules");
process.exit(broken ? 1 : 0);
