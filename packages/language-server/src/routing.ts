import type { Span } from "@tatzeroko/core";

/** What the client says about the answers other extensions give. */
export type RoutingOptions = {
	/** The client has no TypeScript plugin, so answer in scripts as well. */
	readonly scriptNavigation?: boolean;
	/** Answer from Apex in one project with places in another. */
	readonly crossProjectApex?: boolean;
};

/** What routing needs to know about the workspace. */
export type ProjectLookup = {
	sameProject(a: string, b: string): boolean;
	/**
	 * Whether the package of `from` declares a dependency on the package of
	 * `target` in its `sfdx-project.json`, so the org compiles one against the
	 * other.
	 */
	declaresDependency?(from: string, target: string): boolean;
};

const LWC_TEMPLATE = /[\\/]lwc[\\/][^\\/]+[\\/][^\\/]+\.html$/;

const APEX = /\.(cls|trigger)$/i;

/**
 * Whether an answer is ours to give: the TypeScript plugin already answers in
 * scripts, and Apex stays within its project unless asked or declared.
 *
 * Beside Salesforce's Apex and LWC extensions Tatzeroko answers too, as they
 * do not answer everywhere. VS Code merges the answers, and shows a definition
 * that both give with the same place once.
 */
export function isOurs(
	options: RoutingOptions,
	projects: ProjectLookup | undefined,
	from: string,
	span: Span,
): boolean {
	// TypeScript answers in component scripts, but never with places in
	// templates. Aura's scripts (`$A.get("$Label.c.x")`) have no such plugin.
	if (/\.(js|ts)$/.test(from) && !/[\\/]aura[\\/]/.test(from))
		return options.scriptNavigation === true || span.file.endsWith(".html");
	if (!APEX.test(from) || !APEX.test(span.file)) return true;
	if (projects?.sameProject(from, span.file) === false)
		return (
			options.crossProjectApex === true ||
			projects.declaresDependency?.(from, span.file) === true
		);
	return true;
}

/** Templates of Lightning web components, where tags and attributes are ours. */
export const isTemplate = (file: string) => LWC_TEMPLATE.test(file);
