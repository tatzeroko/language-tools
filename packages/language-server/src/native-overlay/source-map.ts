import { realpathSync } from "node:fs";
import * as path from "node:path";
import {
	normalizePath,
	originalPosition,
	VIRTUAL_FOLDER,
} from "@tatzeroko/core";
import type { NativeSymbol } from "./native-api";
import type { OriginalDefinition } from "./types";

/**
 * The place in an original Salesforce file, such as an Apex class, that a
 * symbol's virtual declaration was generated from. Undefined when no
 * declaration is virtual or none maps back.
 */
export const resolveOriginalDefinition = async (
	virtualFiles: ReadonlyMap<string, string>,
	symbol: NativeSymbol,
): Promise<OriginalDefinition | undefined> => {
	for (const declaration of symbol.declarations) {
		if (!declaration.path.includes(VIRTUAL_FOLDER)) {
			continue;
		}

		const declarationFile = findVirtualFile(virtualFiles, declaration.path);
		const declarationText =
			declarationFile && virtualFiles.get(declarationFile);
		const sourceMap =
			declarationFile && virtualFiles.get(`${declarationFile}.map`);
		const node = await declaration.resolve();
		if (!declarationFile || !declarationText || !sourceMap || !node) {
			continue;
		}

		const textBefore = declarationText.slice(0, node.getStart());
		const line = textBefore.split("\n").length - 1;
		const column = textBefore.length - textBefore.lastIndexOf("\n") - 1;
		const original = originalPosition(sourceMap, line, column);
		if (!original) {
			continue;
		}

		return {
			file: path.posix.normalize(
				`${path.posix.dirname(declarationFile)}/${original.source}`,
			),
			line: original.line,
			column: original.column,
			length: symbol.name.length,
		};
	}

	return undefined;
};

/**
 * The virtual file a compiler path names. Paths come back in lower case where
 * the file system ignores case, and with links resolved.
 */
const findVirtualFile = (
	virtualFiles: ReadonlyMap<string, string>,
	compilerPath: string,
): string | undefined => {
	const wanted = compilerPath.toLowerCase();

	for (const file of virtualFiles.keys()) {
		if (
			file.toLowerCase() === wanted ||
			resolveRealPath(file).toLowerCase() === wanted
		) {
			return file;
		}
	}
	return undefined;
};

/**
 * Resolves links in the part of a virtual path that exists on disk. The path
 * is returned unchanged when that part cannot be resolved.
 */
const resolveRealPath = (virtualFile: string): string => {
	const virtualStart = virtualFile.indexOf(VIRTUAL_FOLDER);

	try {
		const realFolder = realpathSync(virtualFile.slice(0, virtualStart));
		return normalizePath(realFolder) + virtualFile.slice(virtualStart);
	} catch {
		return virtualFile;
	}
};
