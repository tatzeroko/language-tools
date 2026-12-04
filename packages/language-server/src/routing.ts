import type { Span } from "@tatzeroko/core";

/**
 * Controls which navigation results the language server
 * is allowed to provide.
 */
export type RoutingOptions = {
    /** Enables navigation from JavaScript and TypeScript files. */
    readonly scriptNavigation?: boolean;

    /** Enables Apex navigation across undeclared project dependencies. */
    readonly crossProjectApex?: boolean;
};

/**
 * Provides project ownership and dependency information
 * for navigation routing.
 */
export type ProjectLookup = {
    /** Determines whether two files belong to the same project. */
    sameProject(sourceFile: string, targetFile: string): boolean;

    /** Determines whether the source package depends on the target package. */
    declaresDependency?(sourceFile: string, targetFile: string): boolean;
};

const LWC_TEMPLATE_PATTERN = /[\\/]lwc[\\/][^\\/]+[\\/][^\\/]+\.html$/;
const APEX_FILE_PATTERN = /\.(cls|trigger)$/i;
const SCRIPT_FILE_PATTERN = /\.(js|ts)$/;
const AURA_PATH_PATTERN = /[\\/]aura[\\/]/;

/**
 * Determines whether the language server should return
 * a navigation result for the requesting file.
 */
export const shouldReturnNavigationResult = (
    options: RoutingOptions,
    projects: ProjectLookup | undefined,
    sourceFile: string,
    target: Span,
): boolean => {
    const targetFile = target.file;

    // Script navigation is normally handled by the TypeScript plugin.
    if (isScriptFile(sourceFile) && !isAuraFile(sourceFile)) {
        return options.scriptNavigation === true
            || targetFile.endsWith(".html");
    }

    // Project restrictions only apply to Apex-to-Apex navigation.
    if (!isApexFile(sourceFile) || !isApexFile(targetFile)) {
        return true;
    }

    if (projects?.sameProject(sourceFile, targetFile) === false) {
        return options.crossProjectApex === true
            || projects.declaresDependency?.(sourceFile, targetFile) === true;
    }

    return true;
};

/**
 * Determines whether a file is an LWC HTML template.
 */
export const isLwcTemplate = (file: string): boolean => {
    return LWC_TEMPLATE_PATTERN.test(file);
};

/**
 * Determines whether a file is an Apex class or trigger.
 */
const isApexFile = (file: string): boolean => {
    return APEX_FILE_PATTERN.test(file);
};

/**
 * Determines whether a file is a JavaScript or TypeScript file.
 */
const isScriptFile = (file: string): boolean => {
    return SCRIPT_FILE_PATTERN.test(file);
};

/**
 * Determines whether a file belongs to an Aura directory.
 */
const isAuraFile = (file: string): boolean => {
    return AURA_PATH_PATTERN.test(file);
};