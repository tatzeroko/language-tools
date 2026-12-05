import { type ApexMember, type ApexType, isAuraEnabled } from "../apex/facts";
import type { Position } from "../apex/position";
import type { ApexIndex, IndexedType } from "../index/apex-index";
import { elementType } from "../index/infer";
import {
	fieldTypeScript,
	type SObjectIndex,
	type SObjectView,
} from "../metadata/sobject-index";

/** Names the shapes file declares itself. */
const RESERVED = new Set(["SObjectRecord", "ApexWire"]);

const PRIMITIVES: Record<string, string> = {
	string: "string",
	id: "string",
	integer: "number",
	long: "number",
	double: "number",
	decimal: "number",
	boolean: "boolean",
	date: "string",
	datetime: "string",
	time: "string",
	blob: "string",
	object: "any",
	void: "void",
	sobject: "_.SObjectRecord",
};

/** Methods LWC can import. */
export const auraMethods = (type: ApexType): ApexMember[] =>
	type.kind === "class" && type.outer === undefined
		? type.members.filter(
				(member) =>
					member.kind === "method" &&
					member.modifiers.includes("static") &&
					isAuraEnabled(member),
			)
		: [];

export type ShapeField = {
	readonly name: string;
	readonly type: string;
	readonly optional: boolean;
	readonly file: string;
	readonly position: Position;
};

export type Shape = {
	readonly name: string;
	readonly base?: string;
	readonly fields: ReadonlyArray<ShapeField>;
};

/**
 * Maps Apex types to TypeScript and records the class and object shapes they
 * need. Shape references are written `_.Name`, so no class name can shadow a
 * global type.
 */
export class ApexTypeMapper {
	private readonly shapes = new Map<string, Shape | undefined>();
	private readonly names = new Map<ApexType, string>();
	private readonly objects = new Map<string, string>();

	constructor(
		private readonly index: ApexIndex,
		private readonly sobjects: SObjectIndex,
	) {}

	/** In name order, so output does not depend on discovery order. */
	allShapes(): Shape[] {
		return [...this.shapes.values()]
			.filter((shape): shape is Shape => shape !== undefined)
			.sort((a, b) => (a.name < b.name ? -1 : 1));
	}

	map(apexType: string, fromFile: string): string {
		const type = apexType.replace(/\s+/g, "");
		const primitive = PRIMITIVES[type.toLowerCase()];
		if (primitive) {
			return primitive;
		}
		const map = /^(?:system\.)?map<[^,]+,(.+)>$/i.exec(type);
		if (map) {
			return `Record<string, ${this.map(map[1], fromFile)}>`;
		}
		const element = elementType(type);
		if (element !== undefined) {
			return array(this.map(element, fromFile));
		}
		const resolved = this.index.resolveType(type, fromFile);
		if (resolved.length === 1) {
			return this.classShape(resolved[0]);
		}
		if (resolved.length > 1 || !/^\w+$/.test(type)) {
			return "any";
		}
		const object = this.sobjects.object(type, fromFile);
		// An unknown plain name is almost always an SObject without metadata here.
		return object ? this.objectShape(object, fromFile) : "_.SObjectRecord";
	}

	/**
	 * Type of a parameter. Apex accepts missing and null values, subclasses and
	 * partial objects, so only simple values are checked.
	 */
	parameter(apexType: string, fromFile: string): string {
		const type = this.map(apexType, fromFile);
		// `unknown` takes the same values as `any` here and cannot spread from it.
		return /^(?:string|number|boolean)(?:\[\])*$/.test(type) ? type : "unknown";
	}

	private reserve(base: string): string {
		let name = base;
		for (let n = 2; this.shapes.has(name) || RESERVED.has(name); n++) {
			name = `${base}_${n}`;
		}
		// Reserved before its members are mapped, because shapes may be recursive.
		this.shapes.set(name, undefined);
		return name;
	}

	private objectShape(view: SObjectView, fromFile: string): string {
		const known = this.objects.get(view.name.toLowerCase());
		if (known) {
			return `_.${known}`;
		}
		const name = this.reserve(view.name);
		this.objects.set(view.name.toLowerCase(), name);
		const fields: ShapeField[] = [];
		for (const field of view.fields.values()) {
			const { file, position } = field;
			if (field.apexType) {
				if (fields.some(({ name: known }) => known === field.name)) {
					continue;
				}
				fields.push({
					name: field.name,
					type: describedType(field.apexType),
					optional: false,
					file,
					position,
				});
				continue;
			}
			// Unqueried fields are absent, but optional ones would flag valid reads.
			fields.push({
				name: field.name,
				type: fieldTypeScript(field.type),
				optional: false,
				file,
				position,
			});
			if (!field.referenceTo || !field.name.endsWith("__c")) {
				continue;
			}
			fields.push({
				name: `${field.name.slice(0, -1)}r`,
				type: this.map(field.referenceTo, fromFile),
				optional: false,
				file,
				position,
			});
		}
		this.shapes.set(name, { name, base: "SObjectRecord", fields });
		return `_.${name}`;
	}

	private classShape({ type, file }: IndexedType): string {
		const known = this.names.get(type);
		if (known) {
			return `_.${known}`;
		}
		if (type.kind === "enum") {
			return (
				type.members.map(({ name }) => JSON.stringify(name)).join(" | ") ||
				"never"
			);
		}
		if (type.kind !== "class") {
			return "any";
		}
		const name = this.reserve(
			[type.outer, type.name].filter(Boolean).join("_"),
		);
		this.names.set(type, name);
		const fields = new Map<string, ShapeField>();
		// Inherited properties are serialised too; the subclass one wins.
		const seen = new Set<ApexType>();
		let level: IndexedType | undefined = { type, file, unit: undefined };
		while (level && !seen.has(level.type)) {
			seen.add(level.type);
			const owner: IndexedType = level;
			for (const member of owner.type.members) {
				const { exposed } = member;
				const serialised =
					(member.kind === "field" || member.kind === "property") &&
					!member.modifiers.includes("static");
				if (!serialised || !exposed || fields.has(member.name)) {
					continue;
				}
				fields.set(member.name, {
					name: member.name,
					type: this.map(member.type, owner.file),
					optional: false,
					file: owner.file,
					position: exposed,
				});
			}
			level = owner.type.superTypes
				.map((superType) => this.index.resolveType(superType, owner.file))
				.find(
					(found) => found.length === 1 && found[0].type.kind === "class",
				)?.[0];
		}
		// A subclass instance may be returned, with more properties than we list.
		const open = type.modifiers.some(
			(m) => m === "virtual" || m === "abstract",
		);
		this.shapes.set(name, {
			name,
			...(open ? { base: "SObjectRecord" } : {}),
			fields: [...fields.values()],
		});
		return `_.${name}`;
	}
}

/** Objects are not expanded, or one would bring the whole schema with it. */
function describedType(apexType: string): string {
	const simple = PRIMITIVES[apexType.toLowerCase()];
	if (simple) {
		return simple;
	}
	return elementType(apexType) === undefined ? "any" : "any[]";
}

const array = (element: string) =>
	element.includes("|") ? `(${element})[]` : `${element}[]`;
