import { fileURLToPath, pathToFileURL } from "node:url";
import { normalizePath, type Span } from "@tatzeroko/core";
import {
	CompletionItemKind,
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
import { isOurs, isTemplate, type RoutingOptions } from "./routing";
import { WorkspaceService } from "./workspace-service";
import decorateLanguageHandlers from "./handlers";

type Options = RoutingOptions & {
	workspaceRoot?: string;
	/** Folder of the TypeScript 7.0 package the client runs, for typed answers. */
	nativeTypeScript?: string;
};

export type ServerState = {
	service?: WorkspaceService;
	overlay?: NativeOverlay;
	options: Options;
	canWatch: boolean;
};

export type ServerContext = {
	readonly connection: ReturnType<typeof createConnection>;
	readonly documents: TextDocuments<TextDocument>;
	readonly state: ServerState;
};

/** Starts the Tatzeroko language server. */
export const startServer = () => {
	const connection = createConnection(ProposedFeatures.all);
	const documents = new TextDocuments(TextDocument);
	

	const context: ServerContext = {
		connection,
		documents,
		state: {  options: {}, canWatch: false },
	};

	decorateLifecycle(context);
	decorateLanguageHandlers(context);
	decorateRequest(context);


	documents.listen(connection);
	connection.listen();
};
