import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

export const require = createRequire(import.meta.url);

export function load(corpus) {
	return execFileSync("git", ["-C", corpus, "ls-files", "-z", "*.cls"], {
		maxBuffer: 1e8,
	})
		.toString()
		.split("\0")
		.filter(Boolean)
		.map((f) => [f, readFileSync(path.join(corpus, f), "utf8")]);
}

const squash = (s) =>
	s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "").replace(/\s+/g, "");

/** Declarations as comparable strings, from a tree-sitter tree (0.2x node API). */
export function declsFromTree(root) {
	const out = [];
	const kids = (n) => n.namedChildren;
	const child = (n, t) => kids(n).find((c) => c.type === t);
	const params = (n) => {
		const ps = child(n, "formal_parameters");
		return ps
			? kids(ps)
					.filter((c) => c.type === "formal_parameter")
					.map((c) => squash(c.childForFieldName("type").text))
					.join(",")
			: "";
	};
	const body = (n, name) => {
		for (const c of kids(n)) {
			if (c.type === "method_declaration")
				out.push(
					`method ${name}.${c.childForFieldName("name").text}(${params(c)}):${squash(c.childForFieldName("type").text)}`,
				);
			else if (c.type === "constructor_declaration")
				out.push(`constructor ${name}(${params(c)})`);
			else if (c.type === "field_declaration") {
				const prop = child(c, "accessor_list");
				for (const d of kids(c).filter((x) => x.type === "variable_declarator"))
					out.push(
						`${prop ? "property" : "field"} ${name}.${d.childForFieldName("name").text}:${squash(c.childForFieldName("type").text)}`,
					);
			} else if (c.type === "enum_constant")
				out.push(
					`enumValue ${name}.${c.childForFieldName("name")?.text ?? c.text}`,
				);
			else visit(c, name);
		}
	};
	const visit = (n) => {
		if (/^(class|interface|enum)_declaration$/.test(n.type)) {
			const name = n.childForFieldName("name").text;
			out.push(`${n.type.split("_")[0]} ${name}`);
			const b = n.childForFieldName("body");
			if (b) body(b, name);
		}
	};
	for (const c of kids(root)) visit(c);
	return out;
}

export function declsFromFacts(facts) {
	const out = [];
	for (const t of facts.types) {
		if (t.kind === "trigger") continue;
		out.push(`${t.kind} ${t.name}`);
		for (const m of t.members) {
			const ps = m.params.map((p) => p.type).join(",");
			if (m.kind === "method")
				out.push(`method ${t.name}.${m.name}(${ps}):${m.type}`);
			else if (m.kind === "constructor")
				out.push(`constructor ${t.name}(${ps})`);
			else if (m.kind === "enumValue")
				out.push(`enumValue ${t.name}.${m.name}`);
			else out.push(`${m.kind} ${t.name}.${m.name}:${m.type}`);
		}
	}
	return out;
}

export async function engine(name) {
	if (name === "core") {
		const {
			extractApexFacts,
			SymbolPool,
		} = require("../../packages/core/dist/index.js");
		const pool = new SymbolPool();
		return {
			parse: (t) => extractApexFacts(t, pool),
			decls: declsFromFacts,
			errors: () => false,
		};
	}
	if (name === "native") {
		const r = createRequire(
			path.resolve(
				import.meta.dirname,
				"../../packages/language-server/package.json",
			),
		);
		const Parser = r("tree-sitter");
		const p = new Parser();
		p.setLanguage(r("tree-sitter-sfapex").apex);
		// Strings above 32 KiB need an explicit buffer size in this binding.
		return {
			parse: (t) =>
				p.parse(t, undefined, {
					bufferSize: Math.max(32768, t.length * 2 + 1),
				}),
			decls: (t) => declsFromTree(t.rootNode),
			errors: (t) => t.rootNode.hasError,
		};
	}
	const { Parser, Language } = await import("web-tree-sitter");
	await Parser.init();
	const lang = await Language.load(
		path.join(
			import.meta.dirname,
			"node_modules/web-tree-sitter-sfapex/tree-sitter-apex.wasm",
		),
	);
	const p = new Parser();
	p.setLanguage(lang);
	return {
		parse: (t) => p.parse(t),
		decls: (t) => declsFromTree(t.rootNode),
		errors: (t) => t.rootNode.hasError,
		free: (t) => t.delete(),
	};
}
