import * as path from "node:path";
import { renderApexDocBlock } from "../apex/apex-doc";
import type { ApexMember } from "../apex/facts";
import type { Position } from "../apex/position";
import type { ApexIndex, IndexedType } from "../index/apex-index";
import type { LwcIndex } from "../lwc/lwc-index";
import { moduleOf, type NamedKind } from "../metadata/named";
import type { NamedIndex } from "../metadata/named-index";
import type { SObjectIndex } from "../metadata/sobject-index";
import type { SalesforceProject, WorkspaceModel } from "../workspace/model";
import { ApexTypeMapper, auraMethods } from "./apex-types";
import { type Mapping, sourceMap } from "./source-map";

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
	/** Labels, custom permissions, static resources and message channels. */
	readonly named?: NamedIndex;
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
				if (prefix === undefined) {
					continue;
				}
				const module = `${APEX_MODULE}${prefix}${indexed.type.name}.${method.name}`;
				const known = out.get(module);
				const isOwn = indexed.unit?.project === project;
				if (!known || (isOwn && known.indexed.unit?.project !== project)) {
					out.set(module, { module, indexed, method });
				}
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
	if (!unit) {
		return undefined;
	}
	const { namespace } = unit.project;
	if (unit.project === project || namespace === project.namespace) {
		return "";
	}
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
		renderMethod(file, method, mapper, files);
	}
	if (Object.keys(modules).length > 0) {
		renderShapes(`${out}shapes.d.ts`, mapper, files);
	}
	for (const [module, file] of input.lwc.components(project)) {
		modules[module] = file;
	}
	const entries: NamedEntry[] = [];
	const add = (entry: NamedEntry) => {
		if (modules[entry.module] !== undefined) {
			return;
		}
		modules[entry.module] =
			`${out}${NAMED_FOLDER}${namedExport(entry.module)}.d.ts`;
		entries.push(entry);
	};
	for (const definition of input.named?.visible(project) ?? []) {
		add({
			module: moduleOf(definition, definition.namespace),
			type: NAMED_TYPES[definition.kind],
			source: definition,
			...(definition.value !== undefined ? { doc: definition.value } : {}),
		});
	}
	for (const entry of schemaImports(input, project)) {
		add(entry);
	}
	if (entries.length > 0) {
		renderNamed(`${out}${NAMED_FILE}`, entries, files);
	}
	return { root: project.root, modules, files };
}

/**
 * Labels and the like are declared together in one file, the only one sent.
 * Each module's file is a one-line re-export that follows from its name, so
 * consumers make it themselves: see `namedStub`.
 */
export const NAMED_FILE = "named.d.ts";
export const NAMED_FOLDER = "named/";

/** Name of a module's declaration in the named file. Names never hold `$`. */
export const namedExport = (module: string) =>
	module
		.slice("@salesforce/".length)
		.replace(/[/.]/g, (c) => (c === "/" ? "$" : "$$"));

/** The text of a module's file in the named folder, or undefined for others. */
export function namedStub(file: string): string | undefined {
	const match = /\/named\/([\w$]+)\.d\.ts$/.exec(file);
	return match && file.includes(`${VIRTUAL_FOLDER}${NAMED_FOLDER}`)
		? `export { ${match[1]} as default } from "../named";\n`
		: undefined;
}

/** The typings with every file written out, stubs included. */
export function expandTypings(typings: ProjectTypings): ProjectTypings {
	const files = { ...typings.files };
	for (const file of Object.values(typings.modules)) {
		const stub = files[file] === undefined ? namedStub(file) : undefined;
		if (stub !== undefined) {
			files[file] = stub;
		}
	}
	return { ...typings, files };
}

/** Valid Apex method names that cannot name a JavaScript constant. */
const RESERVED = new Set(
	"arguments await case const debugger default delete enum eval export function import in let package typeof var void with yield".split(
		" ",
	),
);

/** Collects text and the positions of mapped names within it. */
class Writer {
	private readonly lines: string[] = [];
	private readonly mappings: Mapping[] = [];

	constructor(private readonly file: string) {}

	line(text: string) {
		this.lines.push(...text.split("\n"));
	}

	mapped(
		before: string,
		name: string,
		after: string,
		source: { readonly file: string; readonly position: Position },
		/** Offsets into `after` that lead to the same place. */
		also: ReadonlyArray<number> = [],
	) {
		const after_ = before.length + name.length;
		for (const column of [before.length, ...also.map((at) => after_ + at)]) {
			this.mappings.push({
				generated: { line: this.lines.length, column },
				source: path.posix.relative(path.posix.dirname(this.file), source.file),
				original: source.position,
				length: name.length,
			});
		}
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
	path_: string,
	{ indexed: { file }, method }: Method,
	mapper: ApexTypeMapper,
	files: Record<string, string>,
) {
	const writer = new Writer(path_);
	const types = method.params.map(
		(param) => [param.name, mapper.parameter(param.type, file)] as const,
	);
	const list = (render: (type: string) => string) =>
		types.map(([name, type]) => `${name}?: ${render(type)}`).join("; ");
	const call = list((type) => `${type} | null`);
	// A reactive "$property" is a string whatever it refers to, and legacy
	// decorators cannot tell which property that is.
	const wire = list((type) =>
		type === "string" ? "string | null" : `${type} | string | null`,
	);
	writer.line('import type * as _ from "../shapes";');
	const { exposed } = method;
	if (exposed?.docText) {
		writer.line(renderApexDocBlock(exposed.docText).trimEnd());
	}
	const name = RESERVED.has(method.name) ? `${method.name}_` : method.name;
	// Callable, and constructable because that is what `@wire` accepts.
	const signatures = `: { (${call ? `params: { ${call} }` : "params?: {}"}): Promise<${mapper.map(method.type, file)}>; new (callback: (value: any) => void, context?: any): _.ApexWire<{ ${wire} }> };`;
	writer.mapped(
		"declare const ",
		name,
		signatures,
		{ file, position: exposed ?? { line: 0, column: 0 } },
		// A call leads to its signature as well, not only to the constant.
		[signatures.indexOf("("), signatures.indexOf("new (")],
	);
	writer.line(`export default ${name};`);
	writer.finish(files);
}

/** What each kind of named metadata is at run time. */
const NAMED_TYPES: Record<NamedKind, string> = {
	label: "string",
	customPermission: "boolean",
	resource: "string",
	channel: "object",
};

/** A module whose default export is one value declared in metadata. */
type NamedEntry = {
	readonly module: string;
	readonly type: string;
	readonly source: { readonly file: string; readonly position: Position };
	/** Shown on hover, e.g. a label's text. */
	readonly doc?: string;
};

const SCHEMA_MODULE = "@salesforce/schema/";
const SCHEMA_FIELD =
	"{ readonly fieldApiName: string; readonly objectApiName: string }";

const SCHEMA_OBJECT = "{ readonly objectApiName: string }";

/**
 * Objects and fields that the project's components import; fields may follow
 * relationships: `Order__c.Parent__r.Total__c`. Only these are declared, as
 * the schema can be large. An object is declared when its metadata file is in
 * the workspace, which is where it leads.
 */
function* schemaImports(
	input: TypingInput,
	project: SalesforceProject,
): Generator<NamedEntry> {
	const from = `${project.root}/_`;
	const seen = new Set<string>();
	for (const file of input.lwc.paths()) {
		if (input.model.projectOf(file) !== project) {
			continue;
		}
		for (const { module } of input.lwc.entry(file)?.imports ?? []) {
			if (!module.startsWith(SCHEMA_MODULE) || seen.has(module)) {
				continue;
			}
			seen.add(module);
			const [object, ...path] = module.slice(SCHEMA_MODULE.length).split(".");
			if (path.length === 0) {
				const file = input.sobjects.object(object, from)?.file;
				if (file) {
					yield {
						module,
						type: SCHEMA_OBJECT,
						source: { file, position: { line: 0, column: 0 } },
						doc: `\`${object}\`: object`,
					};
				}
				continue;
			}
			let current = object;
			let field: ReturnType<SObjectIndex["field"]>;
			for (const name of path) {
				field = input.sobjects.field(current, name, from);
				if (!field) {
					break;
				}
				current = input.sobjects.target(field, from);
			}
			if (field && path.length > 0) {
				yield {
					module,
					type: SCHEMA_FIELD,
					source: field,
					doc: `\`${[object, ...path].join(".")}\`: ${fieldKind(field)}`,
				};
			}
		}
	}
}

/** `Currency`, `Lookup to Account`; a described field has only its Apex type. */
export function fieldKind(
	field: NonNullable<ReturnType<SObjectIndex["field"]>>,
) {
	const kind = field.type || field.apexType || "field";
	return field.referenceTo ? `${kind} to ${field.referenceTo}` : kind;
}

function renderNamed(
	path_: string,
	entries: ReadonlyArray<NamedEntry>,
	files: Record<string, string>,
) {
	const writer = new Writer(path_);
	for (const entry of entries) {
		if (entry.doc !== undefined) {
			// A comment cannot contain its own end.
			const text = entry.doc.replace(/\*\//g, "*\\/").split("\n");
			writer.line(
				["/**", ...text.map((line) => ` * ${line}`), " */"].join("\n"),
			);
		}
		writer.mapped(
			"export declare const ",
			namedExport(entry.module),
			`: ${entry.type};`,
			entry.source,
		);
	}
	writer.finish(files);
}

function renderShapes(
	path_: string,
	mapper: ApexTypeMapper,
	files: Record<string, string>,
) {
	const writer = new Writer(path_);
	writer.line('import type * as _ from "./shapes";');
	writer.line(
		"export interface ApexWire<Config> { update(config: Config, context?: any): void; connect(): void; disconnect(): void }",
	);
	writer.line("export interface SObjectRecord { [field: string]: any }");
	for (const shape of mapper.allShapes()) {
		const base = shape.base ? ` extends _.${shape.base}` : "";
		writer.line(`export interface ${shape.name}${base} {`);
		for (const field of shape.fields) {
			writer.mapped(
				"\t",
				field.name,
				`${field.optional ? "?" : ""}: ${field.type};`,
				field,
			);
		}
		writer.line("}");
	}
	writer.finish(files);
}
