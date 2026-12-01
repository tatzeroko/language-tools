import { fileURLToPath, pathToFileURL } from "node:url";
import type { Span } from "@tatzeroko/core";
import {
	createConnection,
	DidChangeWatchedFilesNotification,
	type InitializeParams,
	type InitializeResult,
	type Location,
	type Position,
	ProposedFeatures,
	type TextDocumentPositionParams,
	TextDocumentSyncKind,
	TextDocuments,
	WatchKind,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { WorkspaceService } from "./workspace-service";

type Options = {
	workspaceRoot?: string;
	/** Navigate from Apex to targets in other projects. */
	crossProjectApex?: boolean;
	/** The client has no TypeScript plugin, so answer in scripts as well. */
	scriptNavigation?: boolean;
};

const WATCHED = [
	"**/*.{cls,trigger}",
	"**/sfdx-project.json",
	"**/lwc/*/*.{js,ts,html}",
	"**/.sfdx/tools/sobjects/*/*.cls",
	"**/objects/*/*.object-meta.xml",
	"**/objects/*/fields/*.field-meta.xml",
];

/** Starts the Tatzeroko language server. */
export const startServer = () => {
	const connection = createConnection(ProposedFeatures.all);
	const documents = new TextDocuments(TextDocument);
	let service: WorkspaceService | undefined;
	let options: Options = {};
	let canWatch = false;

	connection.onInitialize((params): InitializeResult => {
		options = (params.initializationOptions ?? {}) as Options;
		canWatch =
			params.capabilities.workspace?.didChangeWatchedFiles
				?.dynamicRegistration === true;
		service = new WorkspaceService({
			roots: workspaceRoots(params, options),
			onTypings: (projects) =>
				void connection.sendNotification("tatzeroko/typings", { projects }),
			log: (message) => connection.console.error(message),
		});
		return {
			capabilities: {
				textDocumentSync: TextDocumentSyncKind.Incremental,
				definitionProvider: true,
				referencesProvider: true,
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

	const at = (uri: string, position: Position) => {
		const document = documents.get(uri);
		const file = toPath(uri);
		return document && file
			? { file, text: document.getText(), offset: document.offsetAt(position) }
			: undefined;
	};

	const locations = async (spans: ReadonlyArray<Span>) => {
		const out: Location[] = [];
		const sources = new Map<string, TextDocument>();
		for (const span of spans) {
			const uri = pathToFileURL(span.file).href;
			let source = sources.get(uri);
			if (!source) {
				const text = await service?.readText(span.file);
				if (text === undefined) continue;
				source = TextDocument.create(uri, "", 0, text);
				sources.set(uri, source);
			}
			out.push({
				uri,
				range: {
					start: source.positionAt(span.offset),
					end: source.positionAt(span.offset + span.length),
				},
			});
		}
		return out;
	};

	/**
	 * Answers only what other extensions do not: Salesforce's Apex extension
	 * covers Apex within a project, and the TypeScript plugin covers scripts.
	 */
	const isOurs = (from: string, span: Span) => {
		if (/\.(js|ts)$/.test(from)) return options.scriptNavigation === true;
		const isApex = /\.(cls|trigger)$/i;
		if (!isApex.test(from) || !isApex.test(span.file)) return true;
		return (
			options.crossProjectApex === true &&
			service?.sameProject(from, span.file) === false
		);
	};

	connection.onDefinition(async ({ textDocument, position }) => {
		const request = at(textDocument.uri, position);
		if (!service || !request) return null;
		const { file, text, offset } = request;
		return locations(
			service
				.definitions(file, text, offset)
				.filter((span) => isOurs(file, span)),
		);
	});

	// For clients that replace TypeScript 7's own answers in scripts.
	connection.onRequest(
		"tatzeroko/script",
		async ({ textDocument, position }: TextDocumentPositionParams) => {
			const request = at(textDocument.uri, position);
			if (!service || !request) return null;
			const { file, text, offset } = request;
			return {
				definitions: await locations(service.definitions(file, text, offset)),
				signature: service.signature(file, text, offset) ?? null,
			};
		},
	);

	connection.onReferences(async ({ textDocument, position }) => {
		const request = at(textDocument.uri, position);
		if (!service || !request) return null;
		const { file, text, offset } = request;
		const spans = await service.references(file, text, offset);
		return locations(spans.filter((span) => isOurs(file, span)));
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
