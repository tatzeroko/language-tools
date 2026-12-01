import type * as ts from "typescript/lib/tsserverlibrary";
import { type ProjectTypings, VirtualFiles } from "./virtual-files";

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
		// An ambient declaration beats any resolution, so the sfdx stubs must go.
		const scriptFileNames = host.getScriptFileNames.bind(host);
		host.getScriptFileNames = () =>
			scriptFileNames().filter(
				(file) => !file.includes(SFDX_APEX_STUBS) || !virtual.covers(file),
			);
		return info.languageService;
	}

	return { create, onConfigurationChanged: apply };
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

export = init;
