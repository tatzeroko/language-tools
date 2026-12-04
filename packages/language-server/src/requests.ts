import { pathToFileURL } from "node:url";
import type {
	Location,
	TextDocumentPositionParams,
} from "vscode-languageserver/node";
import {
	resolveDocumentPosition,
	type ServerContext,
	toLocations,
	toPath,
} from "./context";
import type { OriginalDefinition } from "./native-overlay";

/**
 * Registers Tatzeroko's own requests: `tatzeroko/status` for diagnosing the
 * server, and `tatzeroko/script` and `tatzeroko/diagnostics` for clients that
 * replace TypeScript 7's own answers in scripts.
 */
export const decorateRequests = (context: ServerContext): void => {
	decorateStatus(context);
	decorateScript(context);
	decorateDiagnostics(context);
};

const decorateStatus = ({ connection, state }: ServerContext) => {
	connection.onRequest("tatzeroko/status", () => {
		const { service, options } = state;

		return {
			...service?.status(),
			node: process.version,
			options: {
				crossProjectApex: options.crossProjectApex === true,
				scriptNavigation: options.scriptNavigation === true,
				nativeTypeScript: options.nativeTypeScript !== undefined,
			},
		};
	});
};

/**
 * Registers `tatzeroko/script`: definitions and hover text in a script.
 *
 * Tatzeroko's own index answers first. Only when it knows nothing at the
 * position does the TypeScript 7 overlay describe the type there, with the
 * Apex or field declaration it comes from.
 */
const decorateScript = ({ connection, documents, state }: ServerContext) => {
	connection.onRequest(
		"tatzeroko/script",
		async ({ textDocument, position }: TextDocumentPositionParams) => {
			const { service, overlay } = state;
			const request = resolveDocumentPosition(
				documents,
				textDocument.uri,
				position,
			);
			if (!service || !request) {
				return null;
			}

			const { file, text, offset } = request;
			const described = service.signature(file, text, offset);
			const signature = described?.signature ?? null;
			const documentation = described?.documentation ?? null;
			const definitions = await toLocations(
				service.definitions(file, text, offset),
				service.readText,
			);
			if (signature || definitions.length > 0) {
				return { definitions, signature, documentation, hover: null };
			}

			const hover = await overlay?.hover(file, offset);
			const target = hover?.definition;

			return {
				definitions: target ? [toOriginalLocation(target)] : [],
				signature: null,
				hover: hover ? `${hover.name}: ${hover.type}` : null,
			};
		},
	);
};

const toOriginalLocation = (target: OriginalDefinition): Location => ({
	uri: pathToFileURL(target.file).href,
	range: {
		start: { line: target.line, character: target.column },
		end: { line: target.line, character: target.column + target.length },
	},
});

/**
 * Registers `tatzeroko/diagnostics`: what TypeScript 7 would report with
 * Tatzeroko's declarations, or null when that is not known.
 */
const decorateDiagnostics = ({
	connection,
	documents,
	state,
}: ServerContext) => {
	connection.onRequest(
		"tatzeroko/diagnostics",
		async ({ uri }: { uri: string }) => {
			const { overlay } = state;
			const document = documents.get(uri);
			const file = toPath(uri);
			if (!overlay || !document || !file) {
				return null;
			}

			const { version } = document;
			const diagnostics = await overlay.diagnostics(file);

			// The text moved on meanwhile, so the positions are not its own.
			if (!diagnostics || documents.get(uri)?.version !== version) {
				return null;
			}

			return diagnostics.map(({ code, start, end, message, severity }) => ({
				code,
				message,
				severity,
				range: {
					start: document.positionAt(start),
					end: document.positionAt(end),
				},
			}));
		},
	);
};
