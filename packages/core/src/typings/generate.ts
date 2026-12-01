import * as path from "node:path";
import { renderApexDocBlock } from "../apex/apex-doc";
import type { ApexMember } from "../apex/facts";
import type { ApexIndex, IndexedType } from "../index/apex-index";
import type { SalesforceProject, WorkspaceModel } from "../workspace/model";
import { ApexTypeMapper, auraMethods } from "./apex-types";
import { positionAt, singleMapping } from "./source-map";

export type GeneratedFile = { readonly path: string; readonly content: string };

export type TypingInput = {
	readonly model: WorkspaceModel;
	readonly index: ApexIndex;
	readonly lwcFiles: ReadonlyArray<string>;
	/** Current text of an indexed Apex file. */
	readonly readText: (file: string) => string;
};

export const OUTPUT_DIRECTORY = ".tatzeroko";

/**
 * Declarations for one project, as plain files that need no TypeScript plugin.
 * Declaration maps send "go to definition" to the Apex source.
 */
export function generateTypings(
	input: TypingInput,
	project: SalesforceProject,
): GeneratedFile[] {
	const out = `${project.root}/${OUTPUT_DIRECTORY}`;
	const mapper = new ApexTypeMapper(input.index);
	const files: GeneratedFile[] = [];
	const modules = new Set<string>();

	for (const file of input.index.paths()) {
		for (const indexed of input.index.typesIn(file)) {
			for (const method of auraMethods(indexed.type)) {
				const prefix = modulePrefix(project, indexed, method);
				if (prefix === undefined) continue;
				const module = `${prefix}${indexed.type.name}.${method.name}`;
				// First declaration wins; a duplicate does not deploy either.
				if (modules.has(module)) continue;
				modules.add(module);
				files.push(
					...renderMethod(input, out, module, indexed, method, mapper),
				);
			}
		}
	}

	files.push({
		path: `${out}/types/shapes.d.ts`,
		content: `${[
			'import type * as _ from "./shapes";',
			"export type SObjectRecord = { Id?: string; [field: string]: unknown };",
			...[...mapper.shapes.entries()].sort().map(([, text]) => text),
		].join("\n")}\n`,
	});
	files.push({
		path: `${out}/tsconfig.json`,
		content: `${JSON.stringify(
			{
				compilerOptions: {
					paths: {
						"@salesforce/apex/*": ["./types/apex/*"],
						...componentPaths(input, project, out),
					},
				},
			},
			null,
			"\t",
		)}\n`,
	});
	return files;
}

/** Module prefix under which a project sees a method, or undefined if it cannot. */
function modulePrefix(
	project: SalesforceProject,
	{ unit, type }: IndexedType,
	method: ApexMember,
): string | undefined {
	if (!unit) return undefined;
	if (unit.project === project) return "";
	const { namespace } = unit.project;
	if (namespace === project.namespace) return "";
	const global =
		type.modifiers.includes("global") && method.modifiers.includes("global");
	return namespace !== "" && global ? `${namespace}.` : undefined;
}

function renderMethod(
	{ readText }: TypingInput,
	out: string,
	module: string,
	{ file }: IndexedType,
	method: ApexMember,
	mapper: ApexTypeMapper,
): GeneratedFile[] {
	const text = readText(file);
	const params = method.params
		.map((param) => `${param.name}: ${mapper.map(param.type, file)}`)
		.join("; ");
	const result = mapper.map(method.type, file);
	const comment = method.doc ? text.slice(...method.doc) : "";
	const doc = comment.startsWith("/**") ? renderApexDocBlock(comment) : "";
	const lines = [
		'import type * as _ from "../shapes";',
		...(doc ? doc.trimEnd().split("\n") : []),
	];
	const signature = params ? `params: { ${params} }` : "";
	const head = "export default function ";
	const path_ = `${out}/types/apex/${module}.d.ts`;
	const base = path.posix.basename(path_);
	const source = path.posix.relative(path.posix.dirname(path_), file);
	const generated = { line: lines.length, column: head.length };
	lines.push(
		`${head}${method.name}(${signature}): Promise<${result}>;`,
		`//# sourceMappingURL=${base}.map`,
	);
	return [
		{ path: path_, content: `${lines.join("\n")}\n` },
		{
			path: `${path_}.map`,
			content: singleMapping(
				base,
				source,
				generated,
				positionAt(text, method.offset),
				method.name.length,
			),
		},
	];
}

function componentPaths(
	{ model, lwcFiles }: TypingInput,
	project: SalesforceProject,
	out: string,
): Record<string, string[]> {
	const paths = new Map<string, string[]>();
	for (const file of lwcFiles) {
		const match = /^(.*\/lwc\/([^/]+)\/)([^/]+)\.(js|ts)$/.exec(file);
		if (!match || match[2] !== match[3]) continue;
		const owner = model.projectOf(file);
		if (!owner) continue;
		const own = owner === project || owner.namespace === project.namespace;
		if (!own && owner.namespace === "") continue;
		const module = `${own ? "c" : owner.namespace}/${match[2]}`;
		const target = path.posix.relative(out, `${match[1]}${match[3]}`);
		const entry = target.startsWith(".") ? target : `./${target}`;
		const list = paths.get(module) ?? [];
		if (list.includes(entry)) continue;
		// The project's own component outranks one from a sibling project.
		if (owner === project) list.unshift(entry);
		else list.push(entry);
		paths.set(module, list);
	}
	return Object.fromEntries([...paths].sort(([a], [b]) => (a < b ? -1 : 1)));
}
