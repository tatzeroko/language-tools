import path from "node:path";
import * as vscode from "vscode";
import {
	LanguageClient,
	type LanguageClientOptions,
	type ServerOptions,
	TransportKind,
} from "vscode-languageclient/node";

/** What the extension tells the server about the editor's TypeScript. */
export type TypeScriptOptions = {
	/** Whether the server answers navigation in scripts itself. */
	readonly isScriptNavigationEnabled: boolean;
	/** TypeScript 7's package folder, when its middleware can correct answers. */
	readonly nativeTypeScriptPath: string | undefined;
};

const CLIENT_ID = "tatzeroko-language-client";
const CLIENT_NAME = "Tatzeroko Language Client";

/**
 * Indexing allocates far more than it keeps, and V8 answers by growing the
 * young generation. A small one takes a third less memory on large projects.
 */
const SERVER_EXEC_ARGV = ["--max-semi-space-size=4"];

/**
 * The files the server answers for: scripts by language, Salesforce files by
 * pattern, so that it works without a Salesforce extension installed.
 */
const DOCUMENT_SELECTOR: LanguageClientOptions["documentSelector"] = [
	{ scheme: "file", language: "javascript" },
	{ scheme: "file", language: "typescript" },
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
];

/** Creates the client for the language server, not yet started. */
export const createLanguageClient = (
	serverModule: string,
	typeScript: TypeScriptOptions,
): LanguageClient => {
	const serverProcess = {
		module: serverModule,
		transport: TransportKind.ipc,
		options: { execArgv: SERVER_EXEC_ARGV },
	};
	const serverOptions: ServerOptions = {
		run: serverProcess,
		debug: serverProcess,
	};

	const clientOptions: LanguageClientOptions = {
		documentSelector: DOCUMENT_SELECTOR,
		initializationOptions: {
			crossProjectApex: vscode.workspace
				.getConfiguration("tatzeroko")
				.get<boolean>("experimental.crossProjectApex", false),
			scriptNavigation: typeScript.isScriptNavigationEnabled,
			nativeTypeScript: typeScript.nativeTypeScriptPath,
		},
	};

	return new LanguageClient(
		CLIENT_ID,
		CLIENT_NAME,
		serverOptions,
		clientOptions,
	);
};

/**
 * The installed `@tatzeroko/language-server` package: the workspace's link
 * during development, the copy in the VSIX's `node_modules` otherwise. Then an
 * older layout with the server beside the extension. Throws when neither
 * exists.
 */
export const resolveServerModule = (
	context: vscode.ExtensionContext,
): string => {
	const candidates = [
		"@tatzeroko/language-server/server",
		path.join(
			context.extensionUri.fsPath,
			"language-server",
			"dist",
			"index.js",
		),
	];

	for (const candidate of candidates) {
		try {
			return require.resolve(candidate);
		} catch {
			// Not there: try the next place.
		}
	}

	throw new Error("Could not resolve language server module");
};
