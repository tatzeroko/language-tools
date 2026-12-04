import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import { createLanguageClient, resolveServerModule } from "./language-client";
import {
	activateNativeTypeScript,
	decorateNativeTypeScript,
	describeTypeScriptMode,
	findNativeTypeScriptPath,
	usesNativeTypeScript,
} from "./native-typescript";
import { decorateStatus } from "./status";
import { decorateTypings, type TypingsState } from "./typings";

/*
 * Kept at module level because VS Code calls `deactivate` without the context
 * that `activate` received: this is how it reaches what activation started.
 */
let client: LanguageClient | undefined;
let output: vscode.OutputChannel | undefined;

/**
 * Starts the language server and connects it to the editor's TypeScript: the
 * plugin through VS Code's TypeScript extension, or TypeScript 7's middleware.
 * Every handler is registered before the client starts.
 */
export async function activate(context: vscode.ExtensionContext) {
	output = vscode.window.createOutputChannel("Tatzeroko");
	output.appendLine("[tatzeroko] activating extension");

	// Before TypeScript 7 is activated: a missing server fails activation first.
	const serverModule = resolveServerModule(context);
	const nativeTypeScript = await activateNativeTypeScript();
	client = createLanguageClient(serverModule, {
		isScriptNavigationEnabled: usesNativeTypeScript() && !nativeTypeScript,
		nativeTypeScriptPath: nativeTypeScript
			? findNativeTypeScriptPath()
			: undefined,
	});

	const typings: TypingsState = { projects: [] };
	decorateTypings(client, output, typings);
	if (nativeTypeScript) {
		decorateNativeTypeScript(
			nativeTypeScript,
			client,
			typings,
			context.subscriptions,
		);
	}
	decorateStatus(context, client, output, () =>
		describeTypeScriptMode(nativeTypeScript),
	);

	client.start();
}

export function deactivate() {
	client?.stop();
	output?.dispose();
}
