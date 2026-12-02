import { fileURLToPath, pathToFileURL } from "node:url";
import { normalizePath, type Span } from "@tatzeroko/core";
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
import { NativeOverlay } from "./native-overlay";
import { WorkspaceService } from "./workspace-service";

type Options = {
	workspaceRoot?: string;
	/** Navigate from Apex to targets in other projects. */
	crossProjectApex?: boolean;
	/** Folder of the TypeScript 7.0 package the client runs, for typed answers. */
	nativeTypeScript?: string;
	/** The client has no TypeScript plugin, so answer in scripts as well. */
	scriptNavigation?: boolean;
};

const WATCHED = [
	"**/*.{cls,trigger}",
	"**/sfdx-project.json",
	"**/lwc/*/*.{js,ts,html}",
	"**/lwc/*/__tests__/**/*.{js,ts}",
	"**/aura/*/*.{cmp,app,js}",
	"**/*.{page,component,layout,flow,flexipage,permissionset,profile,quickAction}",
	"**/*-meta.xml",
	"**/.sfdx/tools/sobjects/*/*.cls",
];

/** Starts the Tatzeroko language server. */
export const startServer = () => {
	const connection = createConnection(ProposedFeatures.all);
	const documents = new TextDocuments(TextDocument);
	let service: WorkspaceService | undefined;
	let overlay: NativeOverlay | undefined;
	let options: Options = {};
	let canWatch = false;

	connection.onInitialize((params): InitializeResult => {
		options = (params.initializationOptions ?? {}) as Options;
		canWatch =
			params.capabilities.workspace?.didChangeWatchedFiles
				?.dynamicRegistration === true;
		service = new WorkspaceService({
			roots: workspaceRoots(params, options),
			onTypings: (projects) => {
				overlay?.setTypings(projects);
				void connection.sendNotification("tatzeroko/typings", { projects });
			},
			log: (message) => connection.console.error(message),
			onState: (state) =>
				void connection.sendNotification("tatzeroko/state", state),
		});
		if (options.nativeTypeScript)
			overlay = new NativeOverlay({
				typescript: options.nativeTypeScript,
				openText: (file) => service?.openText(normalizePath(file)),
				log: (message) => connection.console.warn(message),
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

	connection.onRequest("tatzeroko/status", () => ({
		...service?.status(),
		node: process.version,
		options: {
			crossProjectApex: options.crossProjectApex === true,
			scriptNavigation: options.scriptNavigation === true,
			nativeTypeScript: options.nativeTypeScript !== undefined,
		},
	}));

	connection.onShutdown(() => {
		overlay?.dispose();
		service?.dispose();
		service = undefined;
	});

	connection.onDidChangeWatchedFiles(({ changes }) =>
		service?.filesChanged(changes.flatMap(({ uri }) => toPath(uri) ?? [])),
	);

	documents.onDidChangeContent(({ document }) => {
		const file = toPath(document.uri);
		if (!file) return;
		service?.documentChanged(file, document.getText());
		overlay?.documentChanged(file);
	});

	documents.onDidClose(({ document }) => {
		const file = toPath(document.uri);
		if (!file) return;
		service?.documentClosed(file);
		overlay?.documentChanged(file);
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
		// TypeScript answers in scripts, but never with places in templates.
		if (/\.(js|ts)$/.test(from))
			return options.scriptNavigation === true || span.file.endsWith(".html");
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
			const signature = service.signature(file, text, offset) ?? null;
			const definitions = await locations(
				service.definitions(file, text, offset),
			);
			if (signature || definitions.length > 0)
				return { definitions, signature, hover: null };
			const hover = await overlay?.hover(file, offset);
			const target = hover?.definition;
			const start = target && { line: target.line, character: target.column };
			return {
				definitions: target
					? [
							{
								uri: pathToFileURL(target.file).href,
								range: {
									start,
									end: {
										line: target.line,
										character: target.column + target.length,
									},
								},
							},
						]
					: [],
				signature: null,
				hover: hover ? `${hover.name}: ${hover.type}` : null,
			};
		},
	);

	/** What TypeScript 7 would report with our declarations, or null. */
	connection.onRequest(
		"tatzeroko/diagnostics",
		async ({ uri }: { uri: string }) => {
			const document = documents.get(uri);
			const file = toPath(uri);
			if (!overlay || !document || !file) return null;
			const { version } = document;
			const found = await overlay.diagnostics(file);
			// The text moved on meanwhile, so the positions are not its own.
			if (!found || documents.get(uri)?.version !== version) return null;
			return found.map(({ start, end, ...rest }) => ({
				...rest,
				range: {
					start: document.positionAt(start),
					end: document.positionAt(end),
				},
			}));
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
