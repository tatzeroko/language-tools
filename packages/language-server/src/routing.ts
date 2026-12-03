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
	/**
	 * Whether Salesforce's Apex server indexes an Apex file: it reads the
	 * first workspace folder's project, not nested ones.
	 */
	knownToOfficialApex?(file: string): boolean;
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
 * Whether an answer is ours to give: other extensions already answer in
 * scripts (the TypeScript plugin) and within an Apex project (Salesforce's
 * Apex server, where installed).
 */
export function isOurs(
	options: RoutingOptions,
	projects: ProjectLookup | undefined,
	from: string,
	span: Span,
	/** The request is inside an inline SOQL query in Apex. */
	place: { readonly inQuery?: boolean } = {},
): boolean {
	// Salesforce's Apex server answers nothing inside a query (checked with
	// its extension installed), so every answer there is ours, also one that
	// leads into its describe classes in .sfdx/tools/sobjects.
	if (place.inQuery === true && APEX.test(from)) return true;
	// TypeScript answers in component scripts, but never with places in
	// templates. Aura's scripts (`$A.get("$Label.c.x")`) have no such plugin.
	if (/\.(js|ts)$/.test(from) && !/[\\/]aura[\\/]/.test(from))
		return options.scriptNavigation === true || span.file.endsWith(".html");
	// Templates: always ours. Salesforce's LWC server may answer too; VS Code
	// merges both, and drops definitions that lead to the same place.
	if (!APEX.test(from) || !APEX.test(span.file)) return true;
	if (projects?.sameProject(from, span.file) === false)
		return (
			options.crossProjectApex === true ||
			projects.declaresDependency?.(from, span.file) === true
		);
	// Within the project it reads, Salesforce's Apex server answers, except
	// where the same class name in another project may lead it astray. In
	// other projects it finds none of their classes, so the answer is ours.
	return (
		options.officialApex !== true ||
		projects?.knownToOfficialApex?.(from) === false ||
		projects?.nameDeclaredElsewhere(span.file) === true
	);
}

/** Templates of Lightning web components, where tags and attributes are ours. */
export const isTemplate = (file: string) => LWC_TEMPLATE.test(file);
