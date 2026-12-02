// Corpora lock: public Salesforce projects pinned to a commit.
//   node corpora.mjs lock <clone>...      print a lock for existing clones
//   node corpora.mjs fetch <folder>       clone every locked corpus into <folder>
//   node corpora.mjs check <folder>       verify clones in <folder> match the lock
// Reading a clone's HEAD needs no git binary; fetching does.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export const LOCK_PATH = path.join(import.meta.dirname, "corpora.lock.json");
export const readLock = () => JSON.parse(readFileSync(LOCK_PATH, "utf8"));

/** HEAD commit and origin URL of a clone, read from its git directory. */
export function inspectClone(dir) {
	let gitDir = path.join(dir, ".git");
	if (!existsSync(gitDir)) return null;
	if (statSync(gitDir).isFile()) {
		const dotGit = readFileSync(gitDir, "utf8").trim();
		gitDir = path.resolve(dir, dotGit.replace(/^gitdir:\s*/, ""));
	}
	return { commit: readHead(gitDir), url: readOrigin(gitDir) };
}

function readHead(gitDir) {
	const head = readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
	if (!head.startsWith("ref:")) return head;
	const ref = head.slice(4).trim();
	const loose = path.join(gitDir, ref);
	if (existsSync(loose)) return readFileSync(loose, "utf8").trim();
	const packed = readFileSync(path.join(gitDir, "packed-refs"), "utf8");
	const line = packed.split("\n").find((l) => l.endsWith(` ${ref}`));
	return line?.split(" ")[0] ?? null;
}

function readOrigin(gitDir) {
	const config = readFileSync(path.join(gitDir, "config"), "utf8");
	const section = config
		.split(/^\[/m)
		.find((s) => s.startsWith('remote "origin"'));
	const url = section?.match(/url\s*=\s*(\S+)/)?.[1] ?? null;
	return url && publicUrl(url);
}

/** git@github.com:o/r.git -> https://github.com/o/r */
const publicUrl = (url) =>
	url.replace(/^git@github\.com:/, "https://github.com/").replace(/\.git$/, "");

/** Folder of a locked corpus; throws when the clone is missing or moved. */
export function corpusPath(folder, entry, { strict = true } = {}) {
	const dir = path.join(folder, entry.name);
	const found = inspectClone(dir);
	if (!found) throw new Error(`${entry.name}: no clone at ${dir}`);
	if (strict && found.commit !== entry.commit)
		throw new Error(
			`${entry.name}: HEAD ${found.commit} differs from lock ${entry.commit}`,
		);
	return dir;
}

/** Resolves corpora given as several folders (first match wins). */
export function resolveCorpora(folders, names) {
	const lock = readLock();
	return lock.corpora
		.filter((c) => !names || names.includes(c.name))
		.map((entry) => {
			for (const folder of folders) {
				if (existsSync(path.join(folder, entry.name)))
					return { ...entry, path: corpusPath(folder, entry) };
			}
			throw new Error(`${entry.name}: not found in ${folders.join(", ")}`);
		});
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
	const [command, ...args] = process.argv.slice(2);
	if (command === "lock") {
		const corpora = args.map((dir) => {
			const found = inspectClone(path.resolve(dir));
			if (!found) throw new Error(`not a clone: ${dir}`);
			return {
				name: path.basename(dir),
				repository: found.url,
				commit: found.commit,
			};
		});
		console.log(JSON.stringify({ corpora }, null, "\t"));
	} else if (command === "fetch" || command === "check") {
		const folder = path.resolve(args[0] ?? ".corpora");
		for (const entry of readLock().corpora) {
			const dir = path.join(folder, entry.name);
			if (command === "fetch" && !existsSync(dir)) {
				execFileSync("git", ["clone", "-q", `${entry.repository}.git`, dir], {
					stdio: "inherit",
				});
			}
			if (command === "fetch" && inspectClone(dir)?.commit !== entry.commit)
				execFileSync("git", ["-C", dir, "checkout", "-q", entry.commit], {
					stdio: "inherit",
				});
			const found = inspectClone(dir);
			console.log(
				`${entry.name}: ${found?.commit === entry.commit ? "ok" : `MISMATCH ${found?.commit}`}`,
			);
		}
	} else {
		console.error(
			"usage: node corpora.mjs lock <clone>... | fetch <folder> | check <folder>",
		);
		process.exit(2);
	}
}
