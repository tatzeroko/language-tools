import path from "node:path";
import * as vscode from "vscode";

import {
	LanguageClient,
	type LanguageClientOptions,
	type ServerOptions,
	TransportKind,
} from "vscode-languageclient/node";

/** The part of VS Code's TypeScript extension API used here. */
type TypeScriptExtension = {
	getAPI(
		version: 0,
	):
		| { configurePlugin(pluginId: string, configuration: object): void }
		| undefined;
};

let client: LanguageClient | undefined;
let outputChannel: vscode.OutputChannel | undefined;

function resolveServerModule(context: vscode.ExtensionContext) {
	try {
		return require.resolve("@tatzeroko/language-server/server");
	} catch {
		/** ignore */
	}

	const bundled = path.join(
		context.extensionUri.fsPath,
		"language-server",
		"dist",
		"index.js",
	);

	try {
		return require.resolve(bundled);
	} catch {
		/** ignore */
	}

	throw new Error("Could not resolve language server module");
}

export async function activate(context: vscode.ExtensionContext) {
	outputChannel = vscode.window.createOutputChannel("Tatzeroko");
	outputChannel.appendLine("[tatzeroko] activating extension");

	const serverModule = resolveServerModule(context);
	const serverOptions: ServerOptions = {
		run: {
			module: serverModule,
			transport: TransportKind.ipc,
		},
		debug: {
			module: serverModule,
			transport: TransportKind.ipc,
		},
	};

	const clientOptions: LanguageClientOptions = {
		documentSelector: [
			{ scheme: "file", language: "javascript" },
			{ scheme: "file", language: "typescript" },
			// By pattern, so this works without a Salesforce extension installed.
			{ scheme: "file", pattern: "**/*.{cls,trigger}" },
			{ scheme: "file", pattern: "**/lwc/*/*.html" },
			{ scheme: "file", pattern: "**/*.field-meta.xml" },
		],
		initializationOptions: {
			crossProjectApex: vscode.workspace
				.getConfiguration("tatzeroko")
				.get<boolean>("experimental.crossProjectApex", false),
			// TypeScript 7 runs no plugins, so the server navigates from scripts.
			scriptNavigation: vscode.workspace
				.getConfiguration("js/ts")
				.get<boolean>("experimental.useTsgo", false),
		},
	};

	client = new LanguageClient(
		"tatzeroko-language-client",
		"Tatzeroko Language Client",
		serverOptions,
		clientOptions,
	);

	const typescript = vscode.extensions.getExtension<TypeScriptExtension>(
		"vscode.typescript-language-features",
	);
	client.onNotification(
		"tatzeroko/typings",
		async (typings: { projects: ReadonlyArray<unknown> }) => {
			try {
				const api = (await typescript?.activate())?.getAPI(0);
				// VS Code repeats this whenever tsserver restarts.
				api?.configurePlugin("@tatzeroko/typescript-plugin", typings);
			} catch (error) {
				outputChannel?.appendLine(`[tatzeroko] typings: ${String(error)}`);
			}
		},
	);

	client.start();
}

export function deactivate() {
	client?.stop();
	outputChannel?.dispose();
}
