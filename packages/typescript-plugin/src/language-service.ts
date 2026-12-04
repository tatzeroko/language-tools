import type * as ts from "typescript/lib/tsserverlibrary";
import { isVirtualMethod, type VirtualFiles } from "./virtual-files";

/** Matches every virtual file, wherever its project is. */
const VIRTUAL_FILE_PATTERN = "**/.tatzeroko-virtual/**";

/** Any `jest.*` call, so that `jest.mock`, `jest.requireActual` and the like take module names. */
const JEST_MODULE_CALL_PATTERN = /^jest\.\w+$/;

/**
 * Adjusts a project's language service to virtual declarations: definitions,
 * auto-imports and module-name completion.
 */
export const decorateLanguageService = (
	typescript: typeof ts,
	service: ts.LanguageService,
	virtualFiles: VirtualFiles,
): void => {
	decorateDefinitions(service, virtualFiles);
	decorateAutoImportExclusion(service);
	decorateModuleCompletion(typescript, service, virtualFiles);
};

/**
 * One Apex method is one declaration, but TypeScript answers with its constant
 * and its call signature. Both lead to the same place, so the first is enough.
 * A named module's stub leads on to its declaration, and so to the metadata.
 */
const decorateDefinitions = (
	service: ts.LanguageService,
	virtualFiles: VirtualFiles,
): void => {
	const getDefinitionAtPosition = service.getDefinitionAtPosition.bind(service);
	service.getDefinitionAtPosition = (...args) =>
		mergeDefinitions(virtualFiles, getDefinitionAtPosition(...args));

	const getDefinitionAndBoundSpan =
		service.getDefinitionAndBoundSpan.bind(service);
	service.getDefinitionAndBoundSpan = (...args) => {
		const result = getDefinitionAndBoundSpan(...args);
		if (!result) {
			return result;
		}

		return {
			...result,
			definitions: mergeDefinitions(virtualFiles, result.definitions),
		};
	};
};

/**
 * Redirects named modules' stubs to their declarations, then keeps the first
 * definition in each Apex method's file.
 */
const mergeDefinitions = <T extends { readonly fileName: string }>(
	virtualFiles: VirtualFiles,
	definitions: readonly T[] | undefined,
): T[] | undefined => {
	if (!definitions) {
		return undefined;
	}

	const seenMethodFiles = new Set<string>();
	const merged: T[] = [];

	for (const definition of definitions) {
		const target = toNamedDeclaration(virtualFiles, definition);

		if (isVirtualMethod(target.fileName)) {
			if (seenMethodFiles.has(target.fileName)) {
				continue;
			}
			seenMethodFiles.add(target.fileName);
		}

		merged.push(target);
	}

	return merged;
};

const toNamedDeclaration = <T extends { readonly fileName: string }>(
	virtualFiles: VirtualFiles,
	definition: T,
): T => {
	const declaration = virtualFiles.findNamedDeclaration(definition.fileName);
	if (!declaration) {
		return definition;
	}

	return {
		...definition,
		fileName: declaration.fileName,
		textSpan: { start: declaration.start, length: declaration.length },
	};
};

/**
 * Virtual files are reached by module name, never by path. Auto-imports would
 * offer each of their exports with a relative path to a file that is not on
 * disk, and indexing them for that costs tens of megabytes.
 */
const decorateAutoImportExclusion = (service: ts.LanguageService): void => {
	const getCompletionsAtPosition =
		service.getCompletionsAtPosition.bind(service);
	service.getCompletionsAtPosition = (fileName, position, options, ...rest) =>
		getCompletionsAtPosition(
			fileName,
			position,
			withVirtualFilesExcluded(options),
			...rest,
		);

	const getCompletionEntryDetails =
		service.getCompletionEntryDetails.bind(service);
	service.getCompletionEntryDetails = (
		fileName,
		position,
		name,
		format,
		source,
		preferences,
		...rest
	) =>
		getCompletionEntryDetails(
			fileName,
			position,
			name,
			format,
			source,
			withVirtualFilesExcluded(preferences),
			...rest,
		);

	const getCodeFixesAtPosition = service.getCodeFixesAtPosition.bind(service);
	service.getCodeFixesAtPosition = (
		fileName,
		start,
		end,
		errorCodes,
		format,
		preferences,
	) =>
		getCodeFixesAtPosition(
			fileName,
			start,
			end,
			errorCodes,
			format,
			withVirtualFilesExcluded(preferences),
		);

	const getCombinedCodeFix = service.getCombinedCodeFix.bind(service);
	service.getCombinedCodeFix = (scope, fixId, format, preferences) =>
		getCombinedCodeFix(
			scope,
			fixId,
			format,
			withVirtualFilesExcluded(preferences),
		);
};

const withVirtualFilesExcluded = <T extends ts.UserPreferences>(
	preferences: T | undefined,
): T =>
	// Spreading a possibly undefined `T` loses the type parameter.
	({
		...preferences,
		autoImportFileExcludePatterns: [
			...(preferences?.autoImportFileExcludePatterns ?? []),
			VIRTUAL_FILE_PATTERN,
		],
	}) as T;

/**
 * TypeScript completes ambient module names, as Salesforce's stubs declare
 * them, but not modules found by resolution. Virtual modules are offered where
 * a module name is being written and starts like one.
 */
const decorateModuleCompletion = (
	typescript: typeof ts,
	service: ts.LanguageService,
	virtualFiles: VirtualFiles,
): void => {
	const getCompletionsAtPosition =
		service.getCompletionsAtPosition.bind(service);

	service.getCompletionsAtPosition = (fileName, position, ...rest) => {
		const completions = getCompletionsAtPosition(fileName, position, ...rest);

		const sourceFile = service.getProgram()?.getSourceFile(fileName);
		const specifier =
			sourceFile && findModuleSpecifierAt(typescript, sourceFile, position);
		if (!sourceFile || !specifier) {
			return completions;
		}

		// The text starts after the opening quote.
		const textStart = specifier.getStart(sourceFile) + 1;
		const typedPrefix = specifier.text
			.slice(0, position - textStart)
			.toLowerCase();
		if (typedPrefix === "") {
			return completions;
		}

		const offeredNames = new Set(completions?.entries.map(({ name }) => name));
		const missingModules = [...virtualFiles.modulesOf(fileName)]
			.filter(
				(module) =>
					module.toLowerCase().startsWith(typedPrefix) &&
					!offeredNames.has(module),
			)
			.sort();
		if (missingModules.length === 0) {
			return completions;
		}

		const replacementSpan = { start: textStart, length: specifier.text.length };
		const moduleEntries = missingModules.map((name) => ({
			name,
			kind: typescript.ScriptElementKind.externalModuleName,
			kindModifiers: "",
			sortText: "0",
			replacementSpan,
		}));

		return {
			isGlobalCompletion: false,
			isMemberCompletion: false,
			isNewIdentifierLocation: true,
			...completions,
			entries: [...(completions?.entries ?? []), ...moduleEntries],
		};
	};
};

/**
 * The module name being written at a position: the string of an import,
 * export, `import()` or `jest.mock()`-style call around it.
 */
const findModuleSpecifierAt = (
	typescript: typeof ts,
	sourceFile: ts.SourceFile,
	position: number,
): ts.StringLiteralLike | undefined => {
	const isModuleSpecifier = (node: ts.StringLiteralLike): boolean => {
		const { parent } = node;
		if (
			typescript.isImportDeclaration(parent) ||
			typescript.isExportDeclaration(parent)
		) {
			return true;
		}
		if (!typescript.isCallExpression(parent) || parent.arguments[0] !== node) {
			return false;
		}

		return (
			parent.expression.kind === typescript.SyntaxKind.ImportKeyword ||
			JEST_MODULE_CALL_PATTERN.test(parent.expression.getText(sourceFile))
		);
	};

	const visit = (node: ts.Node): ts.StringLiteralLike | undefined => {
		if (position <= node.getStart(sourceFile) || position > node.getEnd()) {
			return undefined;
		}
		if (!typescript.isStringLiteralLike(node)) {
			return typescript.forEachChild(node, visit);
		}

		// Inside the quotes, not after the closing one.
		const isInside = position < node.getEnd();

		return isModuleSpecifier(node) && isInside ? node : undefined;
	};

	return visit(sourceFile);
};
