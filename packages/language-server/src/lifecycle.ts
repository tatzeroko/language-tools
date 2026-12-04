import { normalizePath } from "@tatzeroko/core";
import {
	DidChangeWatchedFilesNotification,
	type InitializeParams,
	type InitializeResult,
	TextDocumentSyncKind,
	WatchKind,
} from "vscode-languageserver/node";
import { type ServerContext, type ServerOptions, toPath } from "./context";
import { createNativeOverlay } from "./native-overlay";
import { createWorkspaceService } from "./workspace";

/** Files whose changes on disk the workspace service follows. */
const WATCHED_FILE_PATTERNS = [
	"**/*.{cls,trigger}",
	"**/sfdx-project.json",
	"**/lwc/*/*.{js,ts,html}",
	"**/lwc/*/__tests__/**/*.{js,ts}",
	"**/aura/*/*.{cmp,app,js}",
	"**/*.{page,component,layout,flow,flexipage,permissionset,profile,quickAction}",
	"**/*-meta.xml",
	"**/.sfdx/tools/sobjects/*/*.cls",
];

/**
 * Registers initialization, shutdown and the synchronization of open
 * documents and files on disk with the workspace service and the overlay.
 */
export const decorateLifecycle = (context: ServerContext): void => {
	decorateInitialize(context);
	decorateInitialized(context);
	decorateShutdown(context);
	decorateFileSynchronization(context);
};

/**
 * Creates the workspace service, and the TypeScript 7 overlay when the client
 * names a TypeScript 7 package. Indexing waits for `initialized`.
 */
const decorateInitialize = ({ connection, state }: ServerContext) => {
	connection.onInitialize((params): InitializeResult => {
		const options: ServerOptions = params.initializationOptions ?? {};
		state.options = options;
		state.canWatchFiles =
			params.capabilities.workspace?.didChangeWatchedFiles
				?.dynamicRegistration === true;

		state.service = createWorkspaceService({
			roots: workspaceRoots(params, options),
			onTypings: (projects) => {
				state.overlay?.setTypings(projects);
				void connection.sendNotification("tatzeroko/typings", { projects });
			},
			log: (message) => connection.console.error(message),
			onState: (indexState) =>
				void connection.sendNotification("tatzeroko/state", indexState),
		});

		if (options.nativeTypeScript) {
			state.overlay = createNativeOverlay({
				typescript: options.nativeTypeScript,
				openText: (file) => state.service?.openText(normalizePath(file)),
				log: (message) => connection.console.warn(message),
			});
		}

		return {
			capabilities: {
				textDocumentSync: TextDocumentSyncKind.Incremental,
				definitionProvider: true,
				// Tags and attributes in templates, as completion is.
				hoverProvider: true,
				completionProvider: { triggerCharacters: ["<", "-", " "] },
				referencesProvider: true,
			},
		};
	});
};

const decorateInitialized = ({ connection, state }: ServerContext) => {
	connection.onInitialized(() => {
		if (state.canWatchFiles) {
			void connection.client.register(DidChangeWatchedFilesNotification.type, {
				watchers: [
					...WATCHED_FILE_PATTERNS.map((globPattern) => ({ globPattern })),
					// Deleted folders, which match none of the patterns above.
					{ globPattern: "**/*", kind: WatchKind.Delete },
				],
			});
		}

		void state.service?.initialize();
	});
};

const decorateShutdown = ({ connection, state }: ServerContext) => {
	connection.onShutdown(() => {
		state.overlay?.dispose();
		state.service?.dispose();
		state.service = undefined;
	});
};

/**
 * Forwards open-document edits and closes, and file changes on disk. Unsaved
 * text reaches the workspace service and marks the script as changed for the
 * overlay.
 */
const decorateFileSynchronization = ({
	connection,
	documents,
	state,
}: ServerContext) => {
	connection.onDidChangeWatchedFiles(({ changes }) => {
		const files = changes.flatMap(({ uri }) => toPath(uri) ?? []);
		state.service?.filesChanged(files);
	});

	documents.onDidChangeContent(({ document }) => {
		const file = toPath(document.uri);
		if (!file) {
			return;
		}
		state.service?.documentChanged(file, document.getText());
		state.overlay?.documentChanged(file);
	});

	documents.onDidClose(({ document }) => {
		const file = toPath(document.uri);
		if (!file) {
			return;
		}
		state.service?.documentClosed(file);
		state.overlay?.documentChanged(file);
	});
};

/**
 * The folders to index: the `workspaceRoot` option, or else the client's
 * workspace folders, or else its root URI.
 */
const workspaceRoots = (
	params: InitializeParams,
	options: ServerOptions,
): string[] => {
	if (typeof options.workspaceRoot === "string") {
		return [options.workspaceRoot];
	}

	const uris = params.workspaceFolders?.map(({ uri }) => uri) ?? [];
	if (uris.length === 0 && params.rootUri) {
		uris.push(params.rootUri);
	}

	return uris.flatMap((uri) => toPath(uri) ?? []);
};
