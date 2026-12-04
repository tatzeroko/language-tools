import type * as ts from "typescript/lib/tsserverlibrary";
import { decorateLanguageService } from "./language-service";
import { decorateLanguageServiceHost } from "./language-service-host";
import { notifyEditor } from "./notify";
import { createVirtualFileHost } from "./server-host";
import { createVirtualFiles, type ProjectTypings } from "./virtual-files";

/** What the client pushes with `configurePlugin`. */
type Configuration = { readonly projects?: ReadonlyArray<ProjectTypings> };

/*
 * Process-wide state, shared by every plugin instance. tsserver loads this
 * module once but calls `init` for each project, and every project shares the
 * project service's host. Declarations, watchers and the decorated host must
 * therefore be shared too, or each project would see its own copy.
 */
const virtualFiles = createVirtualFiles();
const virtualFileHost = createVirtualFileHost(virtualFiles);
/**
 * The configuration last applied, serialized. Every project reports each
 * configuration; it is applied once.
 */
let appliedConfigurationJson = "";

/**
 * Serves Salesforce declarations from memory. The client pushes them with
 * `configurePlugin`, which editors repeat when tsserver restarts.
 *
 * Called by tsserver once per project.
 */
function init({ typescript }: { typescript: typeof ts }) {
	/** Set by `create`; the same object for every project of the process. */
	let projectService: ts.server.ProjectService | undefined;

	/**
	 * Replaces the declarations unless this configuration was applied already,
	 * then reloads changed files and projects and tells the editor. Until
	 * `create` has recorded the project service, only the store and the file
	 * watchers are updated.
	 */
	const applyConfiguration = (configuration: Configuration | undefined) => {
		const projects = configuration?.projects;
		if (!Array.isArray(projects)) {
			return;
		}

		const configurationJson = JSON.stringify(projects);
		if (configurationJson === appliedConfigurationJson) {
			return;
		}
		appliedConfigurationJson = configurationJson;

		const { changedFiles, haveModulesChanged } = virtualFiles.replace(projects);
		for (const file of changedFiles) {
			const scriptInfo = projectService?.getScriptInfo(file);
			if (scriptInfo) {
				scriptInfo.reloadFromFile();
				scriptInfo.markContainingProjectsAsDirty();
			} else {
				virtualFileHost.notifyWatchers(
					file,
					typescript.FileWatcherEventKind.Changed,
				);
			}
		}

		if (haveModulesChanged) {
			projectService?.reloadProjects();
		}

		// Editors check open files again only when tsserver says projects changed
		// in the background, which neither reloadProjects() nor a reloaded file
		// does: errors from before the declarations arrived would stay shown.
		if (haveModulesChanged || changedFiles.length > 0) {
			notifyEditor(projectService);
		}
	};

	const create = (info: ts.server.PluginCreateInfo): ts.LanguageService => {
		virtualFileHost.decorateServerHost(info.serverHost);

		// Only to seed the store, before this project is built. tsserver records
		// a new configuration after it has notified plugins, so a project
		// reloaded meanwhile is given the old one.
		if (appliedConfigurationJson === "") {
			applyConfiguration(info.config);
		}
		projectService = info.project.projectService;

		decorateLanguageServiceHost(
			typescript,
			info.languageServiceHost,
			virtualFiles,
		);
		decorateLanguageService(typescript, info.languageService, virtualFiles);

		return info.languageService;
	};

	return { create, onConfigurationChanged: applyConfiguration };
}

export = init;
