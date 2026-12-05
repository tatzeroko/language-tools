import { type ApexMember, type ApexType, isAuraEnabled } from "../apex/facts";
import type { Position } from "../apex/position";
import type { ApexIndex, IndexedType } from "../index/apex-index";
import { elementType } from "../index/infer";
import {
	fieldTypeScript,
	type SObjectIndex,
	type SObjectView,
} from "../metadata/sobject-index";

/** Names the shapes file declares itself, which no shape may take. */
const RESERVED_SHAPE_NAMES = new Set(["SObjectRecord", "ApexWire"]);

/** TypeScript for Apex's built-in types, by lower-case Apex name. */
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

/**
 * Methods LWC can import: static, `@AuraEnabled` methods of top-level classes.
 */
export const auraMethods = (type: ApexType): ApexMember[] =>
	type.kind === "class" && type.outer === undefined
		? type.members.filter(
				(member) =>
					member.kind === "method" &&
					member.modifiers.includes("static") &&
					isAuraEnabled(member),
			)
		: [];

/** A property of a shape, and the declaration it leads to. */
export type ShapeField = {
	readonly name: string;
	readonly type: string;
	readonly optional: boolean;
	readonly file: string;
	readonly position: Position;
};

/** An interface in the shapes file, for an Apex class or an SObject. */
export type Shape = {
	readonly name: string;
	/** Another shape it extends, by name without the `_.` prefix. */
	readonly base?: string;
	readonly fields: ReadonlyArray<ShapeField>;
};

/**
 * Maps Apex types to TypeScript and records the class and object shapes they
 * need. Shape references are written `_.Name`, so no class name can shadow a
 * global type.
 */
export class ApexTypeMapper {
	/** By shape name; undefined while a shape's members are still being mapped. */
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

	/**
	 * TypeScript for an Apex type as written in `fromFile`. Maps are keyed by
	 * string; a type that resolves to several declarations, or to none and is
	 * not a plain name, is `any`.
	 */
	map(apexType: string, fromFile: string): string {
		const type = apexType.replace(/\s+/g, "");
		const primitive = PRIMITIVES[type.toLowerCase()];
		if (primitive) {
			return primitive;
		}

		const mapMatch = /^(?:system\.)?map<[^,]+,(.+)>$/i.exec(type);
		if (mapMatch) {
			return `Record<string, ${this.map(mapMatch[1], fromFile)}>`;
		}

		const element = elementType(type);
		if (element !== undefined) {
			return arrayOf(this.map(element, fromFile));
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

	/** A free shape name: `base`, or `base_2`, `base_3` and so on. */
	private reserve(base: string): string {
		let name = base;
		for (
			let suffix = 2;
			this.shapes.has(name) || RESERVED_SHAPE_NAMES.has(name);
			suffix++
		) {
			name = `${base}_${suffix}`;
		}

		// Reserved before its members are mapped, because shapes may be recursive.
		this.shapes.set(name, undefined);
		return name;
	}

	/**
	 * A shape for an object's records, once per object. A custom
	 * lookup's relationship (`Parent__r` beside `Parent__c`) is mapped too; of
	 * described fields with the same name, the first is kept.
	 */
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
				if (fields.some(({ name: existing }) => existing === field.name)) {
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

	/**
	 * A shape for a class's serialised instances, once per class: its non-static
	 * `@AuraEnabled` fields and properties, its superclasses' included. An enum
	 * is a union of its value names; interfaces and the like are `any`.
	 */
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
				const isSerialised =
					(member.kind === "field" || member.kind === "property") &&
					!member.modifiers.includes("static");
				if (!isSerialised || !exposed || fields.has(member.name)) {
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

			// The first supertype that resolves to exactly one class.
			level = owner.type.superTypes
				.map((superType) => this.index.resolveType(superType, owner.file))
				.find(
					(found) => found.length === 1 && found[0].type.kind === "class",
				)?.[0];
		}

		// A subclass instance may be returned, with more properties than we list.
		const isOpen = type.modifiers.some(
			(modifier) => modifier === "virtual" || modifier === "abstract",
		);
		this.shapes.set(name, {
			name,
			...(isOpen ? { base: "SObjectRecord" } : {}),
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

/** An array type, parenthesising a union element. */
const arrayOf = (element: string) =>
	element.includes("|") ? `(${element})[]` : `${element}[]`;
