import type * as ts from "typescript/lib/tsserverlibrary";
import {
	isVirtualMethod,
	type ProjectTypings,
	VirtualFiles,
} from "./virtual-files";

type Configuration = { readonly projects?: ReadonlyArray<ProjectTypings> };

const SFDX_STUBS = "/.sfdx/typings/lwc/";
const SFDX_APEX_STUBS = `${SFDX_STUBS}apex/`;

const virtual = new VirtualFiles();
/** Serialised, so each change is applied once although every project reports it. */
let applied = "";

/**
 * Serves Salesforce declarations from memory. The client pushes them with
 * `configurePlugin`, which editors repeat when tsserver restarts.
 */
function init({ typescript }: { typescript: typeof ts }) {
	let service: ts.server.ProjectService | undefined;

	function apply(configuration: Configuration | undefined) {
		const projects = configuration?.projects;
		if (!Array.isArray(projects)) return;
		const state = JSON.stringify(projects);
		if (state === applied) return;
		applied = state;
		const { changed, modulesChanged } = virtual.replace(projects);
		for (const path of changed) {
			const info = service?.getScriptInfo(path);
			if (info) {
				info.reloadFromFile();
				info.markContainingProjectsAsDirty();
			} else virtual.notify(path, typescript.FileWatcherEventKind.Changed);
		}
		if (modulesChanged) service?.reloadProjects();
		// Editors check open files again only when tsserver says projects changed
		// in the background, which neither reloadProjects() nor a reloaded file
		// does: errors from before the declarations arrived would stay shown.
		if (modulesChanged || changed.length > 0) notifyEditor(service);
	}

	function create(info: ts.server.PluginCreateInfo) {
		virtual.attach(info.serverHost);
		// Only to seed the store. tsserver records a new configuration after it has
		// notified plugins, so a project reloaded meanwhile is given the old one.
		if (applied === "") apply(info.config);
		service = info.project.projectService;

		const host = info.languageServiceHost;
		const original = host.resolveModuleNameLiterals?.bind(host);
		if (original) {
			host.resolveModuleNameLiterals = (literals, containingFile, ...rest) =>
				original(literals, containingFile, ...rest).map((resolution, i) => {
					const file = virtual.resolve(literals[i].text, containingFile);
					// User configuration wins, except over the sfdx stubs typed `any`.
					if (!file || !replaceable(resolution)) return resolution;
					return {
						...resolution,
						resolvedModule: {
							resolvedFileName: file,
							extension: extensionOf(typescript, file),
							isExternalLibraryImport: false,
						},
					};
				});
		}
		// An ambient declaration beats any resolution, so the sfdx stubs must go
		// where ours declare the same modules from the same source.
		const scriptFileNames = host.getScriptFileNames.bind(host);
		host.getScriptFileNames = () =>
			scriptFileNames().filter((file) => !isReplacedStub(file));
		mergeDefinitions(info.languageService);
		excludeFromAutoImports(info.languageService);
		completeModules(typescript, info.languageService);
		return info.languageService;
	}

	return { create, onConfigurationChanged: apply };
}

/**
 * Sends `projectsUpdatedInBackground` for the open files, as tsserver does
 * after changes it notices itself. The method is internal to tsserver (present
 * from TypeScript 2.x to 6.x), hence the check.
 */
function notifyEditor(service: ts.server.ProjectService | undefined) {
	const internal = service as
		| { sendProjectsUpdatedInBackgroundEvent?: () => void }
		| undefined;
	if (typeof internal?.sendProjectsUpdatedInBackgroundEvent === "function")
		internal.sendProjectsUpdatedInBackgroundEvent();
}

/**
 * One Apex method is one declaration, but TypeScript answers with its constant
 * and its call signature. Both lead to the same place, so the first is enough.
 */
function mergeDefinitions(service: ts.LanguageService) {
	const first = <T extends { readonly fileName: string }>(
		definitions: readonly T[] | undefined,
	) => {
		const seen = new Set<string>();
		return definitions?.map(toNamedDeclaration).filter(({ fileName }) => {
			if (!isVirtualMethod(fileName)) return true;
			const isNew = !seen.has(fileName);
			seen.add(fileName);
			return isNew;
		});
	};
	const atPosition = service.getDefinitionAtPosition.bind(service);
	service.getDefinitionAtPosition = (...args) => first(atPosition(...args));
	const withSpan = service.getDefinitionAndBoundSpan.bind(service);
	service.getDefinitionAndBoundSpan = (...args) => {
		const result = withSpan(...args);
		return result && { ...result, definitions: first(result.definitions) };
	};
}

/** Matches every virtual file, wherever its project is. */
const VIRTUAL_PATTERN = "**/.tatzeroko-virtual/**";

const withExclusion = <T extends ts.UserPreferences>(
	preferences: T | undefined,
): T =>
	({
		...preferences,
		autoImportFileExcludePatterns: [
			...(preferences?.autoImportFileExcludePatterns ?? []),
			VIRTUAL_PATTERN,
		],
	}) as T;

/**
 * Virtual files are reached by module name, never by path. Auto-imports would
 * offer each of their exports with a relative path to a file that is not on
 * disk, and indexing them for that costs tens of megabytes.
 */
function excludeFromAutoImports(service: ts.LanguageService) {
	const completions = service.getCompletionsAtPosition.bind(service);
	service.getCompletionsAtPosition = (fileName, position, options, ...rest) =>
		completions(fileName, position, withExclusion(options), ...rest);
	const details = service.getCompletionEntryDetails.bind(service);
	service.getCompletionEntryDetails = (
		fileName,
		position,
		name,
		format,
		source,
		preferences,
		...rest
	) =>
		details(
			fileName,
			position,
			name,
			format,
			source,
			withExclusion(preferences),
			...rest,
		);
	const fixes = service.getCodeFixesAtPosition.bind(service);
	service.getCodeFixesAtPosition = (
		fileName,
		start,
		end,
		codes,
		format,
		preferences,
	) => fixes(fileName, start, end, codes, format, withExclusion(preferences));
	const combined = service.getCombinedCodeFix.bind(service);
	service.getCombinedCodeFix = (scope, fixId, format, preferences) =>
		combined(scope, fixId, format, withExclusion(preferences));
}

/**
 * TypeScript completes ambient module names, as Salesforce's stubs declare
 * them, but not modules found by resolution. Ours are offered where a module
 * name is being written and starts like one.
 */
function completeModules(typescript: typeof ts, service: ts.LanguageService) {
	const original = service.getCompletionsAtPosition.bind(service);
	service.getCompletionsAtPosition = (fileName, position, ...rest) => {
		const result = original(fileName, position, ...rest);
		const file = service.getProgram()?.getSourceFile(fileName);
		const literal = file && moduleStringAt(typescript, file, position);
		if (!file || !literal) return result;
		const typed = literal.text
			.slice(0, position - literal.getStart(file) - 1)
			.toLowerCase();
		if (typed === "") return result;
		const known = new Set(result?.entries.map(({ name }) => name));
		const replacementSpan = {
			start: literal.getStart(file) + 1,
			length: literal.text.length,
		};
		const entries = [...virtual.modulesOf(fileName)]
			.filter(
				(name) => name.toLowerCase().startsWith(typed) && !known.has(name),
			)
			.sort()
			.map((name) => ({
				name,
				kind: typescript.ScriptElementKind.externalModuleName,
				kindModifiers: "",
				sortText: "0",
				replacementSpan,
			}));
		if (entries.length === 0) return result;
		return {
			isGlobalCompletion: false,
			isMemberCompletion: false,
			isNewIdentifierLocation: true,
			...result,
			entries: [...(result?.entries ?? []), ...entries],
		};
	};
}

/** The module name of an import, export, `import()` or `jest.mock()` around a position. */
function moduleStringAt(
	typescript: typeof ts,
	file: ts.SourceFile,
	position: number,
): ts.StringLiteralLike | undefined {
	const visit = (node: ts.Node): ts.StringLiteralLike | undefined => {
		if (position <= node.getStart(file) || position > node.getEnd())
			return undefined;
		if (typescript.isStringLiteralLike(node)) {
			const parent = node.parent;
			const isModule =
				typescript.isImportDeclaration(parent) ||
				typescript.isExportDeclaration(parent) ||
				(typescript.isCallExpression(parent) &&
					parent.arguments[0] === node &&
					(parent.expression.kind === typescript.SyntaxKind.ImportKeyword ||
						/^jest\.\w+$/.test(parent.expression.getText(file))));
			return isModule && position < node.getEnd() ? node : undefined;
		}
		return typescript.forEachChild(node, visit);
	};
	return visit(file);
}

/** Salesforce's generated stubs, by the module prefix they declare. */
const STUBS: ReadonlyArray<[RegExp, string]> = [
	[/\/customlabels\.d\.ts$/, "@salesforce/label/"],
	[/\.resource\.d\.ts$/, "@salesforce/resourceUrl/"],
	[/\.messageChannel\.d\.ts$/, "@salesforce/messageChannel/"],
];

function isReplacedStub(file: string): boolean {
	if (!file.includes(SFDX_STUBS)) return false;
	if (file.includes(SFDX_APEX_STUBS)) return virtual.covers(file);
	const prefix = STUBS.find(([pattern]) => pattern.test(file))?.[1];
	return prefix !== undefined && virtual.declares(file, prefix);
}

const replaceable = ({
	resolvedModule,
}: ts.ResolvedModuleWithFailedLookupLocations) =>
	!resolvedModule || resolvedModule.resolvedFileName.includes(SFDX_STUBS);

function extensionOf(typescript: typeof ts, file: string): string {
	if (file.endsWith(".d.ts")) return typescript.Extension.Dts;
	return file.endsWith(".ts")
		? typescript.Extension.Ts
		: typescript.Extension.Js;
}

/** A module's stub leads on to its mapped declaration, and so to the metadata. */
function toNamedDeclaration<T extends { readonly fileName: string }>(
	definition: T,
): T {
	const target = virtual.namedDeclaration(definition.fileName);
	return target
		? {
				...definition,
				fileName: target.fileName,
				textSpan: { start: target.start, length: target.length },
			}
		: definition;
}

export = init;
