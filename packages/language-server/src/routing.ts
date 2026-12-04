import { isApexFile, type Span } from "@tatzeroko/core";

/**
 * Controls which navigation results the language server is allowed to
 * provide, given the answers other extensions already give.
 */
export type RoutingOptions = {
	/**
	 * Enables navigation from JavaScript and TypeScript files, for clients
	 * without the TypeScript plugin.
	 */
	readonly scriptNavigation?: boolean;

	/** Enables Apex navigation across undeclared project dependencies. */
	readonly crossProjectApex?: boolean;
};

/** Project ownership and dependency information for navigation routing. */
export type ProjectLookup = {
	/** Determines whether two files belong to the same project. */
	sameProject(sourceFile: string, targetFile: string): boolean;

	/**
	 * Whether the package of `sourceFile` declares a dependency on the package
	 * of `targetFile` in its `sfdx-project.json`, so the org compiles one
	 * against the other.
	 */
	declaresDependency?(sourceFile: string, targetFile: string): boolean;
};

// Paths reach routing as the client sent them, so separators may be either.
const LWC_TEMPLATE_PATTERN = /[\\/]lwc[\\/][^\\/]+[\\/][^\\/]+\.html$/;
const SCRIPT_FILE_PATTERN = /\.(js|ts)$/;
const AURA_PATH_PATTERN = /[\\/]aura[\\/]/;

/** Templates of Lightning web components, where tags and attributes are ours. */
export const isLwcTemplate = (file: string): boolean =>
	LWC_TEMPLATE_PATTERN.test(file);

/**
 * Component scripts, which the TypeScript plugin answers in. Aura's scripts
 * (`$A.get("$Label.c.x")`) have no such plugin.
 */
const isComponentScript = (file: string): boolean =>
	SCRIPT_FILE_PATTERN.test(file) && !AURA_PATH_PATTERN.test(file);

/**
 * Whether a navigation result from `sourceFile` to `target` is ours to give:
 * the TypeScript plugin already answers in scripts, and Apex stays within its
 * project unless asked or declared.
 *
 * Beside Salesforce's Apex and LWC extensions Tatzeroko answers too, as they
 * do not answer everywhere. VS Code merges the answers, and shows a definition
 * that both give with the same place once.
 */
export const shouldReturnNavigationResult = (
	options: RoutingOptions,
	projects: ProjectLookup | undefined,
	sourceFile: string,
	target: Span,
): boolean => {
	const targetFile = target.file;

	// Script navigation is normally handled by the TypeScript plugin, which
	// never answers with places in templates.
	if (isComponentScript(sourceFile)) {
		return options.scriptNavigation === true || targetFile.endsWith(".html");
	}

	// Project restrictions only apply to Apex-to-Apex navigation.
	if (!isApexFile(sourceFile) || !isApexFile(targetFile)) {
		return true;
	}

	if (projects?.sameProject(sourceFile, targetFile) === false) {
		return (
			options.crossProjectApex === true ||
			projects.declaresDependency?.(sourceFile, targetFile) === true
		);
	}

	return true;
};
