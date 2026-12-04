import { fileURLToPath, pathToFileURL } from "node:url";
import type { Span } from "@tatzeroko/core";
import type {
	Connection,
	Location,
	Position,
	TextDocuments,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { NativeOverlay } from "./native-overlay";
import type { RoutingOptions } from "./routing";
import type { WorkspaceService } from "./workspace";

/** Initialization options the client sends. */
export type ServerOptions = RoutingOptions & {
	readonly workspaceRoot?: string;
	/** Folder of the TypeScript 7.0 package the client runs, for typed answers. */
	readonly nativeTypeScript?: string;
};

/**
 * Runtime state set during initialization. Handlers read it on every request,
 * never at registration, as none of it exists before the client initializes.
 */
type ServerState = {
	service?: WorkspaceService;
	overlay?: NativeOverlay;
	options: ServerOptions;
	canWatchFiles: boolean;
};

/** What every decorator registers against. */
export type ServerContext = {
	readonly connection: Connection;
	readonly documents: TextDocuments<TextDocument>;
	readonly state: ServerState;
};

/** A position in an open document, as the workspace service takes it. */
type DocumentPosition = {
	readonly file: string;
	readonly text: string;
	readonly offset: number;
};

/** The file path of a `file:` URI, or undefined for any other URI. */
export const toPath = (uri: string): string | undefined => {
	if (!uri.startsWith("file:")) {
		return undefined;
	}

	try {
		return fileURLToPath(uri);
	} catch {
		return undefined;
	}
};

/** Undefined unless the document is open and on disk. */
export const resolveDocumentPosition = (
	documents: TextDocuments<TextDocument>,
	uri: string,
	position: Position,
): DocumentPosition | undefined => {
	const document = documents.get(uri);
	const file = toPath(uri);
	if (!document || !file) {
		return undefined;
	}

	return {
		file,
		text: document.getText(),
		offset: document.offsetAt(position),
	};
};

/**
 * Converts spans to LSP locations, reading each target file once. Spans in
 * files that cannot be read are left out.
 */
export const toLocations = async (
	spans: ReadonlyArray<Span>,
	readText: (file: string) => Promise<string | undefined>,
): Promise<Location[]> => {
	const locations: Location[] = [];
	const targetDocuments = new Map<string, TextDocument>();

	for (const span of spans) {
		const uri = pathToFileURL(span.file).href;

		let targetDocument = targetDocuments.get(uri);
		if (!targetDocument) {
			const text = await readText(span.file);
			if (text === undefined) {
				continue;
			}
			targetDocument = TextDocument.create(uri, "", 0, text);
			targetDocuments.set(uri, targetDocument);
		}

		locations.push({
			uri,
			range: {
				start: targetDocument.positionAt(span.offset),
				end: targetDocument.positionAt(span.offset + span.length),
			},
		});
	}

	return locations;
};
