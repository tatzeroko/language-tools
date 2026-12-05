import { extractApexFacts } from "../apex/facts";
import { type Position, positionAt } from "../apex/position";
import { SymbolPool } from "../apex/symbol-pool";
import type { WorkspaceModel } from "../workspace/model";
import { normalizePath } from "../workspace/paths";

export type SObjectField = {
	/** API name as its project writes it, without the namespace prefix. */
	readonly name: string;
	/** Metadata type, e.g. `Text`. Empty for described fields. */
	readonly type: string;
	/** Apex type, when the field comes from a describe. */
	readonly apexType?: string;
	readonly referenceTo?: string;
	readonly relationshipName?: string;
	readonly file: string;
	readonly offset: number;
	readonly position: Position;
};

export type SObjectView = {
	readonly name: string;
	/** The object's own metadata file, when the workspace has one. */
	readonly file?: string;
	/** Fields as seen from the asking project, by lower-case API name. */
	readonly fields: ReadonlyMap<string, SObjectField>;
};

type Described = {
	readonly root: string;
	readonly name: string;
	readonly fields: ReadonlyMap<string, SObjectField>;
};

type Source = { readonly object: string; readonly field?: SObjectField };

const FIELD = /\/objects\/([^/]+)\/fields\/[^/]+\.field-meta\.xml$/;
const OBJECT = /\/objects\/([^/]+)\/[^/]+\.object-meta\.xml$/;

/**
 * Classes the Salesforce extension writes to describe an org's objects. They are
 * only read, and only used for the project they belong to.
 */
const DESCRIBED =
	/^(.*)\/\.sfdx\/tools\/sobjects\/(?:standardObjects|customObjects)\/([^/]+)\.cls$/;

export const isDescribeFile = (path: string) => DESCRIBED.test(path);

export const isSObjectFile = (path: string) =>
	FIELD.test(path) || OBJECT.test(path);

const tag = (xml: string, name: string) =>
	new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`).exec(xml)?.[1];

/** Objects and fields declared as source metadata. */
export class SObjectIndex {
	private readonly files = new Map<string, Source>();
	private readonly described = new Map<string, Described>();
	/** Project root and lower-case object name to the describe file. */
	private readonly describedBy = new Map<string, string>();
	private readonly pool = new SymbolPool();
	/** Lower-case object name to the files that mention it. */
	private readonly byObject = new Map<string, Set<string>>();

	constructor(private model: WorkspaceModel) {}

	get size() {
		return this.files.size;
	}

	setModel(model: WorkspaceModel) {
		this.model = model;
	}

	*paths(): Generator<string> {
		yield* this.files.keys();
		yield* this.described.keys();
	}

	update(path: string, xml: string) {
		const file = normalizePath(path);
		this.remove(file);
		const describe = DESCRIBED.exec(file);
		if (describe) {
			this.updateDescribed(file, describe[1], xml);
			return;
		}
		const match = FIELD.exec(file) ?? OBJECT.exec(file);
		if (!match) {
			return;
		}
		const object = match[1];
		let field: SObjectField | undefined;
		if (FIELD.test(file)) {
			const name = tag(xml, "fullName");
			if (!name) {
				return;
			}
			const referenceTo = tag(xml, "referenceTo");
			const relationshipName = tag(xml, "relationshipName");
			const offset = Math.max(0, xml.indexOf(name, xml.indexOf("<fullName>")));
			field = {
				name,
				type: tag(xml, "type") ?? "",
				...(referenceTo ? { referenceTo } : {}),
				...(relationshipName ? { relationshipName } : {}),
				file,
				offset,
				position: positionAt(xml, offset),
			};
		}
		this.files.set(file, { object, ...(field ? { field } : {}) });
		const key = object.toLowerCase();
		const list = this.byObject.get(key);
		if (list) {
			list.add(file);
		} else {
			this.byObject.set(key, new Set([file]));
		}
	}

	private updateDescribed(file: string, root: string, text: string) {
		const [type] = extractApexFacts(text, this.pool).types;
		if (!type) {
			return;
		}
		const fields = new Map<string, SObjectField>();
		let line = 0;
		let lineStart = 0;
		for (const member of type.members) {
			if (member.kind !== "field") {
				continue;
			}
			// Members are in order, so the file is walked once.
			for (;;) {
				const next = text.indexOf("\n", lineStart);
				if (next < 0 || next >= member.offset) {
					break;
				}
				lineStart = next + 1;
				line++;
			}
			fields.set(this.pool.intern(member.name.toLowerCase()), {
				name: member.name,
				type: "",
				apexType: member.type,
				file,
				offset: member.offset,
				position: { line, column: member.offset - lineStart },
			});
		}
		this.described.set(file, { root, name: type.name, fields });
		this.describedBy.set(`${root}\0${type.name.toLowerCase()}`, file);
	}

	remove(path: string): boolean {
		const file = normalizePath(path);
		const describe = this.described.get(file);
		if (describe) {
			this.described.delete(file);
			this.describedBy.delete(
				`${describe.root}\0${describe.name.toLowerCase()}`,
			);
			return true;
		}
		const source = this.files.get(file);
		if (!source) {
			return false;
		}
		this.files.delete(file);
		const key = source.object.toLowerCase();
		const list = this.byObject.get(key);
		list?.delete(file);
		if (list?.size === 0) {
			this.byObject.delete(key);
		}
		return true;
	}

	/** An object as code in `fromFile` can name it, or undefined if unknown. */
	object(name: string, fromFile: string): SObjectView | undefined {
		const from = this.model.projectOf(fromFile);
		const wanted = name.toLowerCase();
		const fields = new Map<string, SObjectField>();
		let display: string | undefined;
		let objectFile: string | undefined;
		const namespaces = new Map(
			this.model.projects.map(({ namespace }) => [
				namespace.toLowerCase(),
				namespace,
			]),
		);
		for (const namespace of namespaces.keys()) {
			const own = namespace === (from?.namespace.toLowerCase() ?? "");
			const prefix = namespace && !own ? `${namespace}__` : "";
			// A managed field can extend an object it does not own, e.g. Account.
			const names = new Set([wanted]);
			if (prefix && wanted.startsWith(prefix)) {
				names.add(wanted.slice(prefix.length));
			}
			for (const local of names) {
				for (const file of this.byObject.get(local) ?? []) {
					const project = this.model.projectOf(file);
					if ((project?.namespace.toLowerCase() ?? "") !== namespace) {
						continue;
					}
					const source = this.files.get(file);
					if (!source) {
						continue;
					}
					const custom = /__\w+$/.test(source.object);
					// Unprefixed custom names belong to the asker's own namespace.
					if (custom && prefix && local === wanted) {
						continue;
					}
					display ??= custom ? prefix + source.object : source.object;
					if (!source.field && OBJECT.test(file)) {
						objectFile ??= file;
					}
					if (source.field) {
						fields.set(prefix + source.field.name.toLowerCase(), {
							...source.field,
							name: prefix + source.field.name,
						});
					}
				}
			}
		}
		const describe = this.described.get(
			this.describedBy.get(`${from?.root}\0${wanted}`) ?? "",
		);
		if (describe) {
			display ??= describe.name;
			// Source metadata is nearer to the code than the last describe.
			for (const [key, field] of describe.fields) {
				if (!fields.has(key)) {
					fields.set(key, field);
				}
			}
		}
		if (display === undefined) {
			return undefined;
		}
		return objectFile
			? { name: display, file: objectFile, fields }
			: { name: display, fields };
	}

	/** A field, also reached by relationship name (`Parent__r`). */
	field(
		object: string,
		field: string,
		fromFile: string,
	): SObjectField | undefined {
		const view = this.object(object, fromFile);
		if (!view) {
			return undefined;
		}
		const wanted = field.toLowerCase();
		return (
			view.fields.get(wanted) ??
			(wanted.endsWith("__r")
				? view.fields.get(`${wanted.slice(0, -1)}c`)
				: undefined)
		);
	}

	/**
	 * The lookup behind a child relationship (`parent.Children__r`), and the
	 * child object it is on. Undefined unless exactly one lookup of the
	 * asker's project gives the parent that relationship.
	 */
	childRelationship(
		object: string,
		relationship: string,
		fromFile: string,
	): { readonly object: string; readonly field: SObjectField } | undefined {
		if (!/__r$/i.test(relationship)) {
			return undefined;
		}
		const wanted = relationship.slice(0, -3).toLowerCase();
		const target = object.toLowerCase();
		const project = this.model.projectOf(fromFile);
		const found = new Map<string, SObjectField>();
		for (const { object: child, field } of this.files.values()) {
			if (
				field?.relationshipName?.toLowerCase() === wanted &&
				field.referenceTo?.toLowerCase() === target &&
				this.model.projectOf(field.file) === project
			) {
				found.set(child, field);
			}
		}
		// Two lookups with the same relationship name cannot both be meant.
		if (found.size !== 1) {
			return undefined;
		}
		const [[child, field]] = found;
		return { object: child, field };
	}

	/** `parent.Children__r`, from the child's lookup. */
	private childType(
		object: string,
		relationship: string,
		fromFile: string,
	): string | undefined {
		const child = this.childRelationship(object, relationship, fromFile);
		return child ? `List<${child.object}>` : undefined;
	}

	/**
	 * The object a field leads to along a path (`Parent__r.Name`,
	 * `Account.Name`): its lookup's `referenceTo`, or for a described field
	 * its Apex type when that names one object (not `SObject`, `Name` or a
	 * list). Empty when the field leads nowhere decided.
	 */
	target(field: SObjectField, fromFile: string): string {
		if (field.referenceTo) {
			return field.referenceTo;
		}
		const type = field.apexType;
		if (!type || !/^\w+$/.test(type) || /^sobject$/i.test(type)) {
			return "";
		}
		return this.object(type, fromFile) ? type : "";
	}

	/** Apex type of a field access, for chained resolution. */
	fieldType(
		object: string,
		field: string,
		fromFile: string,
	): string | undefined {
		const found = this.field(object, field, fromFile);
		if (!found) {
			return this.childType(object, field, fromFile);
		}
		if (found.apexType) {
			return found.apexType;
		}
		if (field.toLowerCase().endsWith("__r")) {
			return found.referenceTo ?? "SObject";
		}
		return APEX_TYPES[found.type.toLowerCase()] ?? "String";
	}
}

const APEX_TYPES: Record<string, string> = {
	checkbox: "Boolean",
	currency: "Decimal",
	date: "Date",
	datetime: "Datetime",
	lookup: "Id",
	masterdetail: "Id",
	metadatarelationship: "Id",
	number: "Decimal",
	percent: "Decimal",
	summary: "Decimal",
	time: "Time",
	location: "Location",
	formula: "Object",
};

/** TypeScript type of a field in JSON sent to a component. */
export function fieldTypeScript(type: string): string {
	switch (type.toLowerCase()) {
		case "checkbox":
			return "boolean";
		case "currency":
		case "number":
		case "percent":
		case "summary":
			return "number";
		case "location":
			return "{ latitude: number; longitude: number }";
		default:
			return "string";
	}
}
