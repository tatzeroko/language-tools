import type * as ts from "typescript/lib/tsserverlibrary";
import { createResolver } from "./resolver";

const RELOAD_COMMAND = "_tatzeroko/reload";

const SFDX_APEX_STUBS = "/.sfdx/typings/lwc/apex/";

const handledSessions = new WeakSet<ts.server.Session>();

/**
 * Resolves Salesforce modules to the declarations the language server writes to
 * `.tatzeroko`. A jsconfig that extends `.tatzeroko/tsconfig.json` needs no
 * plugin; this covers configs that do not, on TypeScript 6 and older.
 */
function init({ typescript }: { typescript: typeof ts }) {
	const resolver = createResolver(typescript.sys);

	function create(info: ts.server.PluginCreateInfo) {
		const host = info.languageServiceHost;
		const original = host.resolveModuleNameLiterals?.bind(host);
		if (original) {
			host.resolveModuleNameLiterals = (literals, containingFile, ...rest) => {
				const resolved = original(literals, containingFile, ...rest);
				return resolved.map((resolution, i) => {
					const file = resolver.resolve(literals[i].text, containingFile);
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
			};
		}
		// An ambient declaration beats any resolution, so the sfdx stubs must go.
		const scriptFileNames = host.getScriptFileNames.bind(host);
		host.getScriptFileNames = () =>
			scriptFileNames().filter(
				(file) => !file.includes(SFDX_APEX_STUBS) || !resolver.hasApex(file),
			);
		handleReload(info.session, () => {
			resolver.clear();
			info.project.projectService.reloadProjects();
		});
		return info.languageService;
	}

	return { create };
}

function replaceable({
	resolvedModule,
}: ts.ResolvedModuleWithFailedLookupLocations): boolean {
	return (
		!resolvedModule ||
		resolvedModule.resolvedFileName.includes("/.sfdx/typings/lwc/")
	);
}

function extensionOf(typescript: typeof ts, file: string): string {
	if (file.endsWith(".d.ts")) return typescript.Extension.Dts;
	return file.endsWith(".ts")
		? typescript.Extension.Ts
		: typescript.Extension.Js;
}

function handleReload(
	session: ts.server.Session | undefined,
	reload: () => void,
) {
	if (!session || handledSessions.has(session)) return;
	handledSessions.add(session);
	try {
		session.addProtocolHandler(RELOAD_COMMAND, () => {
			reload();
			return { response: { success: true }, responseRequired: true };
		});
	} catch {
		// Another plugin instance in this session already registered it.
	}
}

export = init;
