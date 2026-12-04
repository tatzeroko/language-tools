import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";

/** One project's modules, as the server sends them with its typings. */
export type ProjectTypings = {
	readonly root: string;
	/** Module name to the file that declares it. */
	readonly modules: Readonly<Record<string, string>>;
};

/**
 * The typings the server sent last. Written only by the typings handler; read
 * by the TypeScript 7 middleware at each request.
 */
export type TypingsState = {
	projects: ReadonlyArray<ProjectTypings>;
};

/** The part of VS Code's TypeScript extension API used here. */
type TypeScriptExtension = {
	getAPI(
		version: 0,
	):
		| { configurePlugin(pluginId: string, configuration: object): void }
		| undefined;
};

const TYPESCRIPT_EXTENSION_ID = "vscode.typescript-language-features";
const PLUGIN_NAME = "@tatzeroko/typescript-plugin";
const TYPINGS_NOTIFICATION = "tatzeroko/typings";

/**
 * Keeps the latest typings from the server in `state`, and hands each set to
 * the TypeScript plugin as it arrives.
 */
export const decorateTypings = (
	client: LanguageClient,
	output: vscode.OutputChannel,
	state: TypingsState,
): void => {
	const typeScriptExtension =
		vscode.extensions.getExtension<TypeScriptExtension>(
			TYPESCRIPT_EXTENSION_ID,
		);

	client.onNotification(
		TYPINGS_NOTIFICATION,
		async (typings: { projects: ReadonlyArray<ProjectTypings> }) => {
			state.projects = typings.projects;

			try {
				const api = (await typeScriptExtension?.activate())?.getAPI(0);
				// VS Code repeats this whenever tsserver restarts.
				api?.configurePlugin(PLUGIN_NAME, typings);
			} catch (error) {
				output.appendLine(`[tatzeroko] typings: ${String(error)}`);
			}
		},
	);
};
