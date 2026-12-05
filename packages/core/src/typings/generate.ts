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

/** The indexes declarations are generated from. */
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

/** Prefix of the modules through which components import Apex methods. */
export const APEX_MODULE = "@salesforce/apex/";

/** An importable Apex method and the module name a project imports it by. */
type Method = {
	readonly module: string;
	readonly indexed: IndexedType;
	readonly method: ApexMember;
};

/**
 * Apex methods a project's components can import, sorted by module. When
 * several declarations share a module, the project's own wins, then the first.
 */
export function importableMethods(
	index: ApexIndex,
	project: SalesforceProject,
): Method[] {
	const methodsByModule = new Map<string, Method>();
	for (const file of index.paths()) {
		for (const indexed of index.typesIn(file)) {
			for (const method of auraMethods(indexed.type)) {
				const prefix = modulePrefix(project, indexed, method);
				if (prefix === undefined) {
					continue;
				}

				const module = `${APEX_MODULE}${prefix}${indexed.type.name}.${method.name}`;
				const existing = methodsByModule.get(module);
				const isOwn = indexed.unit?.project === project;
				if (
					!existing ||
					(isOwn && existing.indexed.unit?.project !== project)
				) {
					methodsByModule.set(module, { module, indexed, method });
				}
			}
		}
	}

	return [...methodsByModule.values()].sort((left, right) =>
		left.module < right.module ? -1 : 1,
	);
}

/**
 * Module prefix under which a project sees a method, or undefined if it
 * cannot. Its own namespace needs none; another namespace's method needs the
 * namespace, and both it and its class must be global.
 */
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

	const isGlobal =
		type.modifiers.includes("global") && method.modifiers.includes("global");
	return namespace !== "" && isGlobal ? `${namespace}.` : undefined;
}

/**
 * Declarations for the modules a project's components can import: Apex
 * methods and the shapes they use, components, named metadata and imported
 * schema. Named metadata and schema never replace a module already declared.
 */
export function generateTypings(
	input: TypingInput,
	project: SalesforceProject,
): ProjectTypings {
	const virtualFolder = `${project.root}${VIRTUAL_FOLDER}`;
	const mapper = new ApexTypeMapper(input.index, input.sobjects);
	const modules: Record<string, string> = {};
	const files: Record<string, string> = {};
	for (const method of importableMethods(input.index, project)) {
		const file = `${virtualFolder}apex/${method.module.slice(APEX_MODULE.length)}.d.ts`;
		modules[method.module] = file;
		renderMethod(file, method, mapper, files);
	}

	// Shapes are collected while methods render, so they are written after.
	if (Object.keys(modules).length > 0) {
		renderShapes(`${virtualFolder}shapes.d.ts`, mapper, files);
	}

	for (const [module, file] of input.lwc.components(project)) {
		modules[module] = file;
	}

	const entries: NamedEntry[] = [];
	const addNamedEntry = (entry: NamedEntry) => {
		if (modules[entry.module] !== undefined) {
			return;
		}

		modules[entry.module] =
			`${virtualFolder}${NAMED_FOLDER}${namedExport(entry.module)}.d.ts`;
		entries.push(entry);
	};
	for (const definition of input.named?.visible(project) ?? []) {
		addNamedEntry({
			module: moduleOf(definition, definition.namespace),
			type: NAMED_TYPES[definition.kind],
			source: definition,
			...(definition.value !== undefined ? { doc: definition.value } : {}),
		});
	}
	for (const entry of schemaImports(input, project)) {
		addNamedEntry(entry);
	}

	if (entries.length > 0) {
		renderNamed(`${virtualFolder}${NAMED_FILE}`, entries, files);
	}

	return { root: project.root, modules, files };
}

/**
 * Labels and the like are declared together in one file, the only one sent.
 * Each module's file is a one-line re-export that follows from its name, so
 * consumers make it themselves: see `namedStub`.
 */
export const NAMED_FILE = "named.d.ts";
/** Folder of the named modules' re-export files, beside `NAMED_FILE`. */
export const NAMED_FOLDER = "named/";

/**
 * Name of a module's declaration in the named file: `/` becomes `$` and `.`
 * becomes `$$`. Names never hold `$`, so no two modules share one.
 */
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
const RESERVED_WORDS = new Set(
	"arguments await case const debugger default delete enum eval export function import in let package typeof var void with yield".split(
		" ",
	),
);

/**
 * Collects a declaration file's lines and the positions of mapped names within
 * them, then writes the file and its declaration map.
 */
class Writer {
	private readonly lines: string[] = [];
	private readonly mappings: Mapping[] = [];

	constructor(private readonly file: string) {}

	line(text: string) {
		this.lines.push(...text.split("\n"));
	}

	/** A line holding `name`, which leads to `source`. */
	mapped(
		before: string,
		name: string,
		after: string,
		source: { readonly file: string; readonly position: Position },
		/** Offsets into `after` that lead to the same place. */
		also: ReadonlyArray<number> = [],
	) {
		const nameEnd = before.length + name.length;
		for (const column of [
			before.length,
			...also.map((offsetInAfter) => nameEnd + offsetInAfter),
		]) {
			this.mappings.push({
				generated: { line: this.lines.length, column },
				source: path.posix.relative(path.posix.dirname(this.file), source.file),
				original: source.position,
				length: name.length,
			});
		}

		this.lines.push(before + name + after);
	}

	/** Adds the file and its map to `files`, under the writer's path. */
	finish(files: Record<string, string>) {
		const base = path.posix.basename(this.file);
		files[this.file] =
			`${this.lines.join("\n")}\n//# sourceMappingURL=${base}.map\n`;
		files[`${this.file}.map`] = sourceMap(base, this.mappings);
	}
}

/**
 * One method's module: a default export that can be called with its
 * parameters, or used with `@wire`, whose configuration may also hold reactive
 * strings.
 */
function renderMethod(
	declarationFile: string,
	{ indexed: { file }, method }: Method,
	mapper: ApexTypeMapper,
	files: Record<string, string>,
) {
	const writer = new Writer(declarationFile);
	const parameters = method.params.map(
		(param) => [param.name, mapper.parameter(param.type, file)] as const,
	);
	const renderParameters = (render: (type: string) => string) =>
		parameters.map(([name, type]) => `${name}?: ${render(type)}`).join("; ");
	const callParameters = renderParameters((type) => `${type} | null`);
	// A reactive "$property" is a string whatever it refers to, and legacy
	// decorators cannot tell which property that is.
	const wireParameters = renderParameters((type) =>
		type === "string" ? "string | null" : `${type} | string | null`,
	);

	writer.line('import type * as _ from "../shapes";');
	const { exposed } = method;
	if (exposed?.docText) {
		writer.line(renderApexDocBlock(exposed.docText).trimEnd());
	}
	const name = RESERVED_WORDS.has(method.name)
		? `${method.name}_`
		: method.name;
	const callParameterList = callParameters
		? `params: { ${callParameters} }`
		: "params?: {}";
	// Callable, and constructable because that is what `@wire` accepts.
	const signatures = `: { (${callParameterList}): Promise<${mapper.map(method.type, file)}>; new (callback: (value: any) => void, context?: any): _.ApexWire<{ ${wireParameters} }> };`;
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

/** Prefix of the modules through which components import objects and fields. */
export const SCHEMA_MODULE = "@salesforce/schema/";

/** What a schema import of a field is at run time. */
const SCHEMA_FIELD =
	"{ readonly fieldApiName: string; readonly objectApiName: string }";
/** What a schema import of an object is at run time. */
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
	// A file inside the project, so names resolve as the project sees them.
	const from = `${project.root}/_`;
	const seenModules = new Set<string>();
	for (const file of input.lwc.paths()) {
		if (input.model.projectOf(file) !== project) {
			continue;
		}

		for (const { module } of input.lwc.entry(file)?.imports ?? []) {
			if (!module.startsWith(SCHEMA_MODULE) || seenModules.has(module)) {
				continue;
			}

			seenModules.add(module);
			const [object, ...fieldPath] = module
				.slice(SCHEMA_MODULE.length)
				.split(".");
			if (fieldPath.length === 0) {
				const objectFile = input.sobjects.object(object, from)?.file;
				if (objectFile) {
					yield {
						module,
						type: SCHEMA_OBJECT,
						source: { file: objectFile, position: { line: 0, column: 0 } },
						doc: `\`${object}\`: object`,
					};
				}
				continue;
			}

			// Each field but the last is a relationship to the next object.
			let current = object;
			let field: ReturnType<SObjectIndex["field"]>;
			for (const name of fieldPath) {
				field = input.sobjects.field(current, name, from);
				if (!field) {
					break;
				}

				current = input.sobjects.target(field, from);
			}

			if (field && fieldPath.length > 0) {
				yield {
					module,
					type: SCHEMA_FIELD,
					source: field,
					doc: `\`${[object, ...fieldPath].join(".")}\`: ${fieldKind(field)}`,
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

/** The named file: one exported constant per entry, with its doc. */
function renderNamed(
	declarationFile: string,
	entries: ReadonlyArray<NamedEntry>,
	files: Record<string, string>,
) {
	const writer = new Writer(declarationFile);
	for (const entry of entries) {
		if (entry.doc !== undefined) {
			// A comment cannot contain its own end.
			const docLines = entry.doc.replace(/\*\//g, "*\\/").split("\n");
			writer.line(
				["/**", ...docLines.map((line) => ` * ${line}`), " */"].join("\n"),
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

/**
 * The shapes file: the interfaces every method module refers to as `_.Name`,
 * and the shapes the mapper collected.
 */
function renderShapes(
	declarationFile: string,
	mapper: ApexTypeMapper,
	files: Record<string, string>,
) {
	const writer = new Writer(declarationFile);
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
