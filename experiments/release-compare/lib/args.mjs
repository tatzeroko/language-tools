// Options come from (lowest to highest precedence) defaults, a JSON file given
// with --config, TZ_* environment variables, and command-line flags. No path
// is built in; corpora, VSIXs and folders are always supplied.
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const DEFAULTS = {
	corpora: [],
	only: undefined,
	scenarios: undefined,
	rounds: 3,
	probeLimit: 20,
	completionLimit: 8,
	longMinutes: 10,
	sampleSeconds: 15,
	readyTimeoutSeconds: 180,
	maxForeign: 0.2,
	vscodeVersion: "stable",
	extensionVersion: "0.3.0",
	full: false,
	keep: false,
	// Verbose tsserver logs in each kept profile (use with --keep).
	tsserverLog: false,
};

const LISTS = new Set(["corpora", "only", "scenarios"]);
const NUMBERS = new Set([
	"rounds",
	"probeLimit",
	"completionLimit",
	"longMinutes",
	"sampleSeconds",
	"readyTimeoutSeconds",
	"maxForeign",
]);

const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

export function parseArgs(argv = process.argv.slice(2)) {
	const flags = {};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (!a.startsWith("--")) {
			flags._ = [...(flags._ ?? []), a];
			continue;
		}
		const [rawKey, inline] = a.slice(2).split(/=(.*)/s);
		const key = camel(rawKey);
		const value =
			inline ??
			(argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true);
		flags[key] = LISTS.has(key)
			? [...(flags[key] ?? []), ...String(value).split(",")]
			: value;
	}
	const file = flags.config
		? JSON.parse(readFileSync(path.resolve(flags.config), "utf8"))
		: {};
	const env = {};
	const e = process.env;
	if (e.TZ_CORPORA) env.corpora = e.TZ_CORPORA.split(path.delimiter);
	if (e.TZ_VSIX_A) env.vsixA = e.TZ_VSIX_A;
	if (e.TZ_VSIX_B) env.vsixB = e.TZ_VSIX_B;
	if (e.TZ_WORK) env.work = e.TZ_WORK;
	if (e.TZ_CACHE) env.cache = e.TZ_CACHE;
	if (e.TZ_VSCODE_VERSION) env.vscodeVersion = e.TZ_VSCODE_VERSION;
	const merged = { ...DEFAULTS, ...file, ...env, ...flags };
	for (const k of LISTS)
		if (typeof merged[k] === "string") merged[k] = merged[k].split(",");
	for (const k of NUMBERS) merged[k] = Number(merged[k]);
	merged.corpora = merged.corpora.map((c) => path.resolve(c));
	merged.work = path.resolve(
		merged.work ?? path.join(tmpdir(), "tz-release-compare"),
	);
	merged.cache = path.resolve(merged.cache ?? path.join(merged.work, "cache"));
	return merged;
}
