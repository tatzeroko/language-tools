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

/** The kind and name a target joins. */
export function parseLinkTarget(target: LinkTarget): {
	readonly kind: LinkKind;
	readonly name: string;
} {
	const colon = target.indexOf(":");
	return {
		// A target is typed `${LinkKind}:…`, so the part before the first colon is one.
		kind: target.slice(0, colon) as LinkKind,
		name: target.slice(colon + 1),
	};
}
