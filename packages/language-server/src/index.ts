import { fileURLToPath, pathToFileURL } from "node:url";
import {
	createConnection,
	DidChangeWatchedFilesNotification,
	type InitializeParams,
	type InitializeResult,
	type Location,
	ProposedFeatures,
	TextDocumentSyncKind,
	TextDocuments,
	WatchKind,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { WorkspaceService } from "./workspace-service";

type Options = {
	workspaceRoot?: string;
	/** Answer "go to definition" in Apex for targets in other projects. */
	crossProjectApex?: boolean;
};

const WATCHED = [
	"**/*.{cls,trigger}",
	"**/sfdx-project.json",
	"**/lwc/*/*.{js,ts,html}",
];

/** Starts the Tatzeroko language server. */
export const startServer = () => {
	const connection = createConnection(ProposedFeatures.all);
	const documents = new TextDocuments(TextDocument);
	let service: WorkspaceService | undefined;
	let canWatch = false;

	connection.onInitialize((params): InitializeResult => {
		const options = (params.initializationOptions ?? {}) as Options;
		canWatch =
			params.capabilities.workspace?.didChangeWatchedFiles
				?.dynamicRegistration === true;
		service = new WorkspaceService({
			roots: workspaceRoots(params, options),
			onModulesChanged: () =>
				connection.sendNotification("tsserver/request", [
					0,
					"_tatzeroko/reload",
					[],
				]),
			log: (message) => connection.console.error(message),
		});
		return {
			capabilities: {
				textDocumentSync: TextDocumentSyncKind.Incremental,
				definitionProvider: options.crossProjectApex === true,
			},
		};
	});

	connection.onInitialized(() => {
		if (canWatch)
			void connection.client.register(DidChangeWatchedFilesNotification.type, {
				watchers: [
					...WATCHED.map((globPattern) => ({ globPattern })),
					// Deleted folders, which match none of the patterns above.
					{ globPattern: "**/*", kind: WatchKind.Delete },
				],
			});
		void service?.initialize();
	});

	connection.onShutdown(() => {
		service?.dispose();
		service = undefined;
	});

	connection.onDidChangeWatchedFiles(({ changes }) =>
		service?.filesChanged(changes.flatMap(({ uri }) => toPath(uri) ?? [])),
	);

	documents.onDidChangeContent(({ document }) => {
		const file = toPath(document.uri);
		if (file) service?.documentChanged(file, document.getText());
	});

	documents.onDidClose(({ document }) => {
		const file = toPath(document.uri);
		if (file) service?.documentClosed(file);
	});

	connection.onDefinition(async ({ textDocument, position }) => {
		const document = documents.get(textDocument.uri);
		const file = toPath(textDocument.uri);
		if (!service || !document || !file) return null;
		const locations: Location[] = [];
		for (const target of service.definitions(
			file,
			document.getText(),
			document.offsetAt(position),
		)) {
			// Same-project answers belong to the Salesforce extension.
			if (service.sameProject(file, target.file)) continue;
			const text = await service.readText(target.file);
			if (text === undefined) continue;
			const uri = pathToFileURL(target.file).href;
			const source = TextDocument.create(uri, "apex", 0, text);
			locations.push({
				uri,
				range: {
					start: source.positionAt(target.offset),
					end: source.positionAt(target.offset + target.length),
				},
			});
		}
		return locations;
	});

	documents.listen(connection);
	connection.listen();
};

function toPath(uri: string): string | undefined {
	try {
		return uri.startsWith("file:") ? fileURLToPath(uri) : undefined;
	} catch {
		return undefined;
	}
}

function workspaceRoots(params: InitializeParams, options: Options): string[] {
	if (typeof options.workspaceRoot === "string") return [options.workspaceRoot];
	const uris = params.workspaceFolders?.map(({ uri }) => uri) ?? [];
	if (uris.length === 0 && params.rootUri) uris.push(params.rootUri);
	return uris.flatMap((uri) => toPath(uri) ?? []);
}
