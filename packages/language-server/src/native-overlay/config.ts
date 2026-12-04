import { existsSync } from "node:fs";
import * as path from "node:path";
import type { ProjectTypings } from "@tatzeroko/core";

const CONFIG_FILE_NAMES = ["tsconfig.json", "jsconfig.json"];

/** Strings, which are kept, or line and block comments, which are dropped. */
const STRING_OR_COMMENT_PATTERN =
	/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

const TRAILING_COMMA_PATTERN = /,(\s*[}\]])/g;

type JsonObject = Record<string, unknown>;

/**
 * The nearest tsconfig or jsconfig at or above a script's folder, but not
 * above the project root.
 */
export const findCompilerConfig = (
	file: string,
	projectRoot: string,
): string | undefined => {
	for (
		let folder = path.posix.dirname(file);
		folder.length >= projectRoot.length;
		folder = path.posix.dirname(folder)
	) {
		for (const name of CONFIG_FILE_NAMES) {
			const configFile = `${folder}/${name}`;
			if (existsSync(configFile)) {
				return configFile;
			}
		}
	}

	return undefined;
};

/**
 * Reads a config file's JSON with comments and trailing commas, as TypeScript
 * accepts it. Undefined when the text is not a JSON object.
 */
export const parseJsonc = (text: string): JsonObject | undefined => {
	const withoutComments = text.replace(
		STRING_OR_COMMENT_PATTERN,
		(_, string: string | undefined) => string ?? "",
	);
	const json = withoutComments.replace(TRAILING_COMMA_PATTERN, "$1");

	let value: unknown;
	try {
		value = JSON.parse(json);
	} catch {
		return undefined;
	}

	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return undefined;
	}
	return value as JsonObject;
};

/**
 * The text the compiler reads in place of the user's config: the same config,
 * with `paths` that map every Tatzeroko module to its virtual declaration.
 *
 * `userPaths` are the paths TypeScript parsed from the user's config. They are
 * spread last, so the user's own mapping wins, as it does in the editor.
 */
export const createConfigOverlay = (
	userConfig: JsonObject,
	typings: ProjectTypings,
	userPaths: unknown,
): string => {
	const compilerOptions = (userConfig.compilerOptions ?? {}) as object;

	const modulePaths = Object.fromEntries(
		Object.entries(typings.modules).map(([module, file]) => [module, [file]]),
	);

	return JSON.stringify({
		...userConfig,
		compilerOptions: {
			...compilerOptions,
			paths: {
				...modulePaths,
				...((userPaths ?? {}) as object),
			},
		},
	});
};
