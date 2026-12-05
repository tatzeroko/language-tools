import type { NamedKind } from "./named";

/** What a link names. */
export type LinkKind =
	| "class"
	| "method"
	| "object"
	| "field"
	| "component"
	| "flow"
	| NamedKind;

/**
 * What a name in metadata, markup or a test stands for, as one string
 * `kind:name`, so that the link index can key its uses by it:
 *
 * - `class:Name`, `object:Name` and `flow:Name`;
 * - `method:Class.name` and `field:Object.Field`, where `*` stands for an
 *   owner the text does not name;
 * - `component:namespace/name`;
 * - `label:namespace.name` and the like for named metadata, with an empty
 *   namespace when none is written.
 *
 * Targets are compared without regard to case.
 */
export type LinkTarget = `${LinkKind}:${string}`;

/** Stands for the owner of a method or field the text names without it. */
export const UNKNOWN_OWNER = "*";

/** The target of a name of a kind: `class:Name`. */
export const linkTarget = (kind: LinkKind, name: string): LinkTarget =>
	`${kind}:${name}`;

/**
 * The target of a name qualified by its owner or namespace:
 * `method:Class.name`, `field:Object.Field`, `label:namespace.name`.
 */
export const qualifiedTarget = (
	kind: "method" | "field" | NamedKind,
	qualifier: string,
	name: string,
): LinkTarget => `${kind}:${qualifier}.${name}`;

/** The kind and name a target joins. */
export function parseLinkTarget(target: LinkTarget): {
	readonly kind: LinkKind;
	readonly name: string;
} {
	const colon = target.indexOf(":");
	return {
		// The part before the first colon is the kind the target was built with.
		kind: target.slice(0, colon) as LinkKind,
		name: target.slice(colon + 1),
	};
}
