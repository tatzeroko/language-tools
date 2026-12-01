import type { ApexMember, ApexType } from "../apex/facts";
import type { ApexIndex, IndexedType } from "../index/apex-index";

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
	object: "unknown",
	void: "void",
	sobject: "_.SObjectRecord",
};

const isAuraEnabled = (member: ApexMember) =>
	member.annotations.some(({ name }) => name.toLowerCase() === "auraenabled");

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

/**
 * Maps Apex types to TypeScript and records the class shapes they need. Shape
 * references are written `_.Name`, so no class name can shadow a global type.
 */
export class ApexTypeMapper {
	/** Interface name to declaration text. */
	readonly shapes = new Map<string, string>();
	private readonly names = new Map<ApexType, string>();

	constructor(private readonly index: ApexIndex) {}

	map(apexType: string, fromFile: string): string {
		const type = apexType.replace(/\s+/g, "");
		if (type.endsWith("[]"))
			return array(this.map(type.slice(0, -2), fromFile));
		const primitive = PRIMITIVES[type.toLowerCase()];
		if (primitive) return primitive;
		const generic = /^(?:system\.)?(list|set|iterable|map)<(.+)>$/i.exec(type);
		if (generic) {
			const args = splitArguments(generic[2]);
			const values = this.map(args[args.length - 1], fromFile);
			return generic[1].toLowerCase() === "map"
				? `Record<string, ${values}>`
				: array(values);
		}
		const resolved = this.index.resolveType(type, fromFile);
		if (resolved.length === 1) return this.shape(resolved[0]);
		// An unknown plain name is almost always an SObject, e.g. Account.
		return resolved.length === 0 && /^\w+$/.test(type)
			? "_.SObjectRecord"
			: "unknown";
	}

	private shape({ type, file }: IndexedType): string {
		const known = this.names.get(type);
		if (known) return `_.${known}`;
		if (type.kind === "enum")
			return (
				type.members.map(({ name }) => JSON.stringify(name)).join(" | ") ||
				"never"
			);
		if (type.kind !== "class") return "unknown";
		const base = [type.outer, type.name].filter(Boolean).join("_");
		let name = base;
		for (let n = 2; this.shapes.has(name); n++) name = `${base}_${n}`;
		// Registered before its members, because shapes may be recursive.
		this.names.set(type, name);
		this.shapes.set(name, "");
		const lines = type.members
			.filter(
				(member) =>
					(member.kind === "field" || member.kind === "property") &&
					!member.modifiers.includes("static") &&
					isAuraEnabled(member),
			)
			.map((member) => `\t${member.name}: ${this.map(member.type, file)};`);
		this.shapes.set(name, `export interface ${name} {\n${lines.join("\n")}\n}`);
		return `_.${name}`;
	}
}

const array = (element: string) =>
	element.includes("|") ? `(${element})[]` : `${element}[]`;

function splitArguments(text: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let from = 0;
	for (let i = 0; i < text.length; i++) {
		if (text[i] === "<") depth++;
		else if (text[i] === ">") depth--;
		else if (text[i] === "," && depth === 0) {
			out.push(text.slice(from, i));
			from = i + 1;
		}
	}
	out.push(text.slice(from));
	return out;
}
