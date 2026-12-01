import * as path from "node:path";
import { renderApexDocBlock } from "../apex/apex-doc";
import type { ApexMember } from "../apex/facts";
import type { ApexIndex, IndexedType } from "../index/apex-index";
import type { LwcIndex } from "../lwc/lwc-index";
import type { SObjectIndex } from "../metadata/sobject-index";
import type { SalesforceProject, WorkspaceModel } from "../workspace/model";
import { ApexTypeMapper, auraMethods } from "./apex-types";
import { type Mapping, positionAt, sourceMap } from "./source-map";

/** Declarations of one project. Nothing here is written to disk. */
export type ProjectTypings = {
	readonly root: string;
	/** Module name to the file that declares it, virtual or real. */
	readonly modules: Readonly<Record<string, string>>;
	/** Virtual path to content. Paths are inside the project but do not exist. */
	readonly files: Readonly<Record<string, string>>;
};

export type TypingInput = {
	readonly model: WorkspaceModel;
	readonly index: ApexIndex;
	readonly sobjects: SObjectIndex;
	readonly lwc: LwcIndex;
	/** Current text of an indexed file. */
	readonly readText: (file: string) => string;
};

/** Marks virtual paths. Must match the TypeScript plugin. */
export const VIRTUAL_FOLDER = "/.tatzeroko-virtual/";

export const APEX_MODULE = "@salesforce/apex/";

type Method = {
	readonly module: string;
	readonly indexed: IndexedType;
	readonly method: ApexMember;
};

/** Apex methods a project's components can import. First declaration wins. */
export function importableMethods(
	index: ApexIndex,
	project: SalesforceProject,
): Method[] {
	const out = new Map<string, Method>();
	for (const file of index.paths()) {
		for (const indexed of index.typesIn(file)) {
			for (const method of auraMethods(indexed.type)) {
				const prefix = modulePrefix(project, indexed, method);
				if (prefix === undefined) continue;
				const module = `${APEX_MODULE}${prefix}${indexed.type.name}.${method.name}`;
				const known = out.get(module);
				const isOwn = indexed.unit?.project === project;
				if (!known || (isOwn && known.indexed.unit?.project !== project))
					out.set(module, { module, indexed, method });
			}
		}
	}
	return [...out.values()].sort((a, b) => (a.module < b.module ? -1 : 1));
}

/** Module prefix under which a project sees a method, or undefined if it cannot. */
function modulePrefix(
	project: SalesforceProject,
	{ unit, type }: IndexedType,
	method: ApexMember,
): string | undefined {
	if (!unit) return undefined;
	const { namespace } = unit.project;
	if (unit.project === project || namespace === project.namespace) return "";
	const global =
		type.modifiers.includes("global") && method.modifiers.includes("global");
	return namespace !== "" && global ? `${namespace}.` : undefined;
}

export function generateTypings(
	input: TypingInput,
	project: SalesforceProject,
): ProjectTypings {
	const out = `${project.root}${VIRTUAL_FOLDER}`;
	const mapper = new ApexTypeMapper(input.index, input.sobjects);
	const modules: Record<string, string> = {};
	const files: Record<string, string> = {};
	for (const method of importableMethods(input.index, project)) {
		const file = `${out}apex/${method.module.slice(APEX_MODULE.length)}.d.ts`;
		modules[method.module] = file;
		renderMethod(input, file, method, mapper, files);
	}
	if (Object.keys(modules).length > 0)
		renderShapes(input, `${out}shapes.d.ts`, mapper, files);
	for (const [module, file] of input.lwc.components(project))
		modules[module] = file;
	return { root: project.root, modules, files };
}

/** Collects text and the positions of mapped names within it. */
class Writer {
	private readonly lines: string[] = [];
	private readonly mappings: Mapping[] = [];
	private readonly texts = new Map<string, string>();

	constructor(
		private readonly file: string,
		private readonly readText: (file: string) => string,
	) {}

	line(text: string) {
		this.lines.push(...text.split("\n"));
	}

	mapped(
		before: string,
		name: string,
		after: string,
		source: { readonly file: string; readonly offset: number },
	) {
		let text = this.texts.get(source.file);
		if (text === undefined) {
			text = this.readText(source.file);
			this.texts.set(source.file, text);
		}
		this.mappings.push({
			generated: { line: this.lines.length, column: before.length },
			source: path.posix.relative(path.posix.dirname(this.file), source.file),
			original: positionAt(text, source.offset),
			length: name.length,
		});
		this.lines.push(before + name + after);
	}

	finish(files: Record<string, string>) {
		const base = path.posix.basename(this.file);
		files[this.file] =
			`${this.lines.join("\n")}\n//# sourceMappingURL=${base}.map\n`;
		files[`${this.file}.map`] = sourceMap(base, this.mappings);
	}
}

function renderMethod(
	{ readText }: TypingInput,
	path_: string,
	{ indexed: { file }, method }: Method,
	mapper: ApexTypeMapper,
	files: Record<string, string>,
) {
	const writer = new Writer(path_, readText);
	const params = method.params
		.map((param) => `${param.name}: ${mapper.map(param.type, file)}`)
		.join("; ");
	const result = mapper.map(method.type, file);
	writer.line('import type * as _ from "../shapes";');
	const comment = method.doc ? readText(file).slice(...method.doc) : "";
	if (comment.startsWith("/**"))
		writer.line(renderApexDocBlock(comment).trimEnd());
	writer.mapped(
		"export default function ",
		method.name,
		`(${params ? `params: { ${params} }` : ""}): Promise<${result}>;`,
		{ file, offset: method.offset },
	);
	writer.finish(files);
}

function renderShapes(
	{ readText }: TypingInput,
	path_: string,
	mapper: ApexTypeMapper,
	files: Record<string, string>,
) {
	const writer = new Writer(path_, readText);
	writer.line('import type * as _ from "./shapes";');
	writer.line(
		"export interface SObjectRecord { Id?: string; [field: string]: unknown }",
	);
	for (const shape of mapper.allShapes()) {
		const base = shape.base ? ` extends _.${shape.base}` : "";
		writer.line(`export interface ${shape.name}${base} {`);
		for (const field of shape.fields)
			writer.mapped(
				"\t",
				field.name,
				`${field.optional ? "?" : ""}: ${field.type};`,
				field,
			);
		writer.line("}");
	}
	writer.finish(files);
}
