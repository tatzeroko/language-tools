import path from "node:path";
import * as vscode from "vscode";

import {
	LanguageClient,
	type LanguageClientOptions,
	type ServerOptions,
	TransportKind,
} from "vscode-languageclient/node";
import {
	correctNativeTypeScript,
	nativeTypeScript,
	nativeTypeScriptPath,
	usesNativeTypeScript,
} from "./native-typescript";
import { registerStatus } from "./status";

type ProjectTypings = {
	readonly root: string;
	readonly modules: Readonly<Record<string, string>>;
};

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
	const serverProcess = {
		module: serverModule,
		transport: TransportKind.ipc,
		// Indexing allocates far more than it keeps, and V8 answers by growing the
		// young generation. A small one takes a third less memory on large projects.
		options: { execArgv: ["--max-semi-space-size=4"] },
	};
	const serverOptions: ServerOptions = {
		run: serverProcess,
		debug: serverProcess,
	};

	const native = await nativeTypeScript();
	let latest: ReadonlyArray<ProjectTypings> = [];

	const clientOptions: LanguageClientOptions = {
		documentSelector: [
			{ scheme: "file", language: "javascript" },
			{ scheme: "file", language: "typescript" },
			// By pattern, so this works without a Salesforce extension installed.
			{ scheme: "file", pattern: "**/*.{cls,trigger}" },
			{ scheme: "file", pattern: "**/lwc/*/*.html" },
			{ scheme: "file", pattern: "**/*.field-meta.xml" },
			// Labels and the like, and markup and flows that name them.
			{
				scheme: "file",
				pattern:
					"**/*.{labels-meta.xml,label-meta.xml,customPermission-meta.xml,resource-meta.xml,messageChannel-meta.xml,flow-meta.xml}",
			},
			// Metadata that names classes, objects, fields and components.
			{
				scheme: "file",
				pattern:
					"**/*.{object-meta.xml,md-meta.xml,md,layout-meta.xml,flexipage-meta.xml,permissionset-meta.xml,permissionsetgroup-meta.xml,mutingpermissionset-meta.xml,profile-meta.xml,quickAction-meta.xml,compactLayout-meta.xml,fieldSet-meta.xml,listView-meta.xml,recordType-meta.xml,validationRule-meta.xml,webLink-meta.xml,workflow-meta.xml}",
			},
			{ scheme: "file", pattern: "**/aura/*/*.{cmp,app}" },
			{ scheme: "file", pattern: "**/*.{page,component}" },
		],
		initializationOptions: {
			crossProjectApex: vscode.workspace
				.getConfiguration("tatzeroko")
				.get<boolean>("experimental.crossProjectApex", false),
			// Within Apex, Salesforce's server answers where it is installed.
			officialApex:
				vscode.extensions.getExtension(
					"salesforce.salesforcedx-vscode-apex",
				) !== undefined,
			// In templates of the components it finds, so does its LWC server.
			officialLwc:
				vscode.extensions.getExtension("salesforce.salesforcedx-vscode-lwc") !==
				undefined,
			// Without plugin or middleware, the server adds answers of its own.
			scriptNavigation: usesNativeTypeScript() && !native,
			nativeTypeScript: native ? nativeTypeScriptPath() : undefined,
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
		async (typings: { projects: ReadonlyArray<ProjectTypings> }) => {
			latest = typings.projects;
			try {
				const api = (await typescript?.activate())?.getAPI(0);
				// VS Code repeats this whenever tsserver restarts.
				api?.configurePlugin("@tatzeroko/typescript-plugin", typings);
			} catch (error) {
				outputChannel?.appendLine(`[tatzeroko] typings: ${String(error)}`);
			}
		},
	);

	if (native) {
		context.subscriptions.push(
			...correctNativeTypeScript(native, client, () => latest),
		);
	}

	context.subscriptions.push(
		...registerStatus(context, client, outputChannel, () =>
			native
				? "TypeScript 7, with types and answers corrected by Tatzeroko"
				: usesNativeTypeScript()
					? "TypeScript 7 without its API: Tatzeroko answers navigation in scripts itself"
					: "TypeScript with the Tatzeroko plugin",
		),
	);
	client.start();
}

export function deactivate() {
	client?.stop();
	outputChannel?.dispose();
}
