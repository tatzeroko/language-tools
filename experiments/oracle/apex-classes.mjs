// Apex class references in Apex, on real projects, against an independent scan.
// node experiments/oracle/apex-classes.mjs <sfdx project folder> [more folders...]
//
// The oracle blanks comments and strings with its own regular expressions and
// takes, per project, the top-level class names from file names. It judges two
// kinds of positions:
//   type uses      `new Foo(`, `Foo.bar`, `Foo x`, `<Foo>`, `(Foo)`, where Foo is
//                  a class file of the project and not a variable of the file:
//                  core must lead to Foo.cls ("missing" or "wrong" otherwise).
//   shadowed names a name that is also a variable in scope (`Foo foo = Foo.x()`),
//                  used before `.member`. Whether Apex reads the variable or the
//                  type depends on the member, which a text scan cannot tell:
//                  counted by where core leads (class, variable, nowhere), not
//                  judged.
//                  `X.class` is a type literal and judged as a type use.
// Names that are also platform types (a project's own `Database` class, say)
// are ambiguous to a text scan and only counted, not judged.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const core = createRequire(import.meta.url)(
	"../../packages/core/dist/index.js",
);

// System and Schema names that projects sometimes shadow with their own class.
const PLATFORM = new Set(
	"account apexclass approval auth cache contact crypto database domain eventbus http httprequest httpresponse json limits messaging network organization pattern profile schema search site string system test trigger type url user userinfo".split(
		" ",
	),
);

// Comments, strings, and inline SOQL and SOSL, where `LoginHistory.UserId`
// names an object's field, not a class.
const blank = (text) =>
	text
		.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'/g, (m) =>
			m.replace(/[^\n]/g, " "),
		)
		.replace(/\[\s*(?:SELECT|FIND)\b[^\]]*\]/gi, (m) =>
			m.replace(/[^\n]/g, " "),
		);

async function run(root) {
	const scan = await core.scanWorkspace([root]);
	const ws = new core.SemanticWorkspace();
	ws.setModel(scan.model);
	const texts = new Map();
	for (const file of [...scan.apexFiles, ...scan.sobjectFiles]) {
		const text = readFileSync(file, "utf8");
		texts.set(file, text);
		ws.update(file, text);
	}
	const apex = [...texts.keys()].filter((f) => /\.(cls|trigger)$/i.test(f));
	const projectOf = (f) => scan.model.projectOf(f)?.root;
	const classes = new Map(); // project -> lowercase name -> file
	for (const f of apex) {
		if (!f.endsWith(".cls")) continue;
		const p = projectOf(f);
		if (!classes.has(p)) classes.set(p, new Map());
		classes.get(p).set(path.basename(f, ".cls").toLowerCase(), f);
	}
	const result = {
		correct: 0,
		wrong: 0,
		missing: 0,
		shadowClass: 0,
		shadowVariable: 0,
		shadowNowhere: 0,
		platformNames: 0,
	};
	const samples = { wrong: [], missing: [] };
	const note = (kind, file, offset, extra) => {
		if (samples[kind].length < 12)
			samples[kind].push({
				file: path.relative(root, file),
				at: texts
					.get(file)
					.slice(Math.max(0, offset - 25), offset + 30)
					.replace(/\s+/g, " "),
				...extra,
			});
	};
	let ms = 0;
	let queries = 0;
	for (const file of apex) {
		const text = texts.get(file);
		const b = blank(text);
		const own = classes.get(projectOf(file)) ?? new Map();
		const self = path
			.basename(file)
			.replace(/\.\w+$/, "")
			.toLowerCase();
		// Blocks: where each `{` closes.
		const close = new Map();
		const open = [];
		for (let i = 0; i < b.length; i++) {
			if (b[i] === "{") open.push(i);
			else if (b[i] === "}") close.set(open.pop(), i);
		}
		const enclosing = (at) => {
			let best = [0, b.length];
			for (const [from, to] of close)
				if (from < at && at < to && from > best[0]) best = [from, to];
			return best;
		};
		// Variables, parameters and properties: `Type name` followed by = ; , ) : or {.
		// Generics are matched lazily, or `Map<A, B> a, C c, Map<D, E> d` would read
		// as one type; arrays may be written `Type [] name`.
		// A parameter's scope is the block after its parentheses, others' the
		// enclosing block from the declaration on.
		const variables = new Map(); // name -> [from, to][]
		for (const m of b.matchAll(
			/\b[A-Za-z_][\w.]*(?:<[\w<>,.\s]*?>)?(?:\s*\[\s*\])?\s+([A-Za-z_]\w*)\s*(?=[=;,):{])/g,
		)) {
			if (/^(?:return|new|else|throw)$/i.test(m[0].split(/\s/)[0])) continue;
			const at = m.index + m[0].length;
			const depth = [...b.slice(enclosing(at)[0], at)].reduce(
				(d, c) => d + (c === "(" ? 1 : c === ")" ? -1 : 0),
				0,
			);
			let range;
			if (depth > 0) {
				const body = b.indexOf("{", at);
				range = body < 0 ? [at, at] : [body, close.get(body) ?? b.length];
			} else {
				const [from, to] = enclosing(at);
				// Fields are visible throughout their class, locals from their declaration.
				const isClassBody = /\b(?:class|interface|enum)\s+\w+[^{;]*$/i.test(
					b.slice(Math.max(0, from - 300), from),
				);
				range = [isClassBody ? from : m.index, to];
			}
			const name = m[1].toLowerCase();
			if (!variables.has(name)) variables.set(name, []);
			variables.get(name).push(range);
		}
		const inScope = (name, at) =>
			(variables.get(name) ?? []).some(([from, to]) => from <= at && at <= to);
		// Inner types of this file shadow top-level classes of the same name.
		const inner = new Set(
			[...b.matchAll(/\b(?:class|interface|enum)\s+(\w+)/gi)]
				.map((m) => m[1].toLowerCase())
				.filter((n) => n !== self),
		);
		const ask = (offset) => {
			const t = performance.now();
			const found = ws.definitions(file, text, offset);
			ms += performance.now() - t;
			queries++;
			return found;
		};
		const typeUse =
			/(?<![\w.])([A-Za-z_]\w*)(?=\s*(?:\.\s*[A-Za-z_]|\s[A-Za-z_]\w*\s*[=;,)]|>|\)\s*[A-Za-z_(])|\s*\()|(?<=\bnew\s+)([A-Za-z_]\w*)/g;
		for (const m of b.matchAll(typeUse)) {
			const name = (m[1] ?? m[2]).toLowerCase();
			if (name === self) continue;
			const target = inner.has(name) ? file : own.get(name);
			if (!target) continue;
			if (PLATFORM.has(name)) {
				result.platformNames++;
				continue;
			}
			const after = b.slice(m.index + name.length);
			if (inScope(name, m.index) && !/^\s*\.\s*class\b/i.test(after)) {
				// The name is also a variable here: only member access on it is judged.
				if (!/^\s*\.\s*[a-z]/.test(after)) continue;
				const found = ask(m.index + 1);
				if (found.length === 0) result.shadowNowhere++;
				else if (found.some((d) => d.file === target)) result.shadowClass++;
				else result.shadowVariable++;
				continue;
			}
			// A call `Foo(` that is not after `new` is a method, not the class.
			if (m[1] && /^\s*\(/.test(after)) continue;
			const found = ask(m.index + 1);
			if (found.length === 0) {
				result.missing++;
				note("missing", file, m.index);
			} else if (found.some((d) => d.file === target)) result.correct++;
			else {
				result.wrong++;
				note("wrong", file, m.index, {
					got: found.map((d) => path.relative(root, d.file)),
				});
			}
		}
	}
	return {
		project: path.basename(root),
		...result,
		queries,
		meanMs: +(ms / queries).toFixed(3),
		samples,
	};
}

for (const root of process.argv.slice(2))
	console.log(JSON.stringify(await run(path.resolve(root)), null, 1));
