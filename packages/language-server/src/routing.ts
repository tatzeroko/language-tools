import type { Span } from "@tatzeroko/core";

/** What the client says about the answers other extensions give. */
export type RoutingOptions = {
	/** The client has no TypeScript plugin, so answer in scripts as well. */
	readonly scriptNavigation?: boolean;
	/** Answer from Apex in one project with places in another. */
	readonly crossProjectApex?: boolean;
	/**
	 * Salesforce's Apex extension is installed and answers within Apex. Absent
	 * for clients that do not say, which then get every answer.
	 */
	readonly officialApex?: boolean;
};

/** What routing needs to know about the workspace. */
export type ProjectLookup = {
	sameProject(a: string, b: string): boolean;
	/** Whether the class of an Apex file is also declared in another project. */
	nameDeclaredElsewhere(file: string): boolean;
};

const APEX = /\.(cls|trigger)$/i;

/**
 * Whether an answer is ours to give: other extensions already answer in
 * scripts (the TypeScript plugin) and within an Apex project (Salesforce's
 * Apex server, where installed).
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
		return options.crossProjectApex === true;
	// Within a project, Salesforce's Apex server answers, except where the
	// same class name in another project may lead it astray.
	return (
		options.officialApex !== true ||
		projects?.nameDeclaredElsewhere(span.file) === true
	);
}
