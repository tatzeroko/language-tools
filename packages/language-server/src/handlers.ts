import { isApexFile, type TemplateCompletionItem } from "@tatzeroko/core";
import {
	type CompletionItem,
	CompletionItemKind,
	type Hover,
	MarkupKind,
	type Range,
} from "vscode-languageserver/node";
import {
	resolveDocumentPosition,
	type ServerContext,
	toLocations,
} from "./context";
import { isLwcTemplate, shouldReturnNavigationResult } from "./routing";

/**
 * Registers the standard LSP language features. Each handler answers only
 * where the navigation policy in `routing.ts` leaves the answer to Tatzeroko.
 */
export const decorateLanguageHandlers = (context: ServerContext): void => {
	decorateDefinition(context);
	decorateCompletion(context);
	decorateHover(context);
	decorateReferences(context);
};

const decorateDefinition = ({
	connection,
	documents,
	state,
}: ServerContext) => {
	connection.onDefinition(async ({ textDocument, position }) => {
		const { service } = state;
		const request = resolveDocumentPosition(
			documents,
			textDocument.uri,
			position,
		);
		if (!service || !request) {
			return null;
		}

		const { file, text, offset } = request;
		const definitions = service
			.definitions(file, text, offset)
			.filter((span) =>
				shouldReturnNavigationResult(state.options, service, file, span),
			);

		return toLocations(definitions, service.readText);
	});
};

/** Registers completion of component tags and `@api` attributes in templates. */
const decorateCompletion = ({
	connection,
	documents,
	state,
}: ServerContext) => {
	connection.onCompletion(({ textDocument, position }) => {
		const { service } = state;
		const request = resolveDocumentPosition(
			documents,
			textDocument.uri,
			position,
		);
		if (!service || !request) {
			return null;
		}

		const { file, text, offset } = request;
		if (!isLwcTemplate(file)) {
			return null;
		}

		const completion = service.templateCompletion(file, text, offset);
		const document = documents.get(textDocument.uri);
		if (!completion || completion.items.length === 0 || !document) {
			return null;
		}

		const { replace } = completion;
		const range: Range = {
			start: document.positionAt(replace.offset),
			end: document.positionAt(replace.offset + replace.length),
		};

		return completion.items.map((item) => toCompletionItem(item, range));
	});
};

const toCompletionItem = (
	item: TemplateCompletionItem,
	range: Range,
): CompletionItem => {
	const isTag = item.kind === "tag";

	return {
		label: item.label,
		kind: isTag ? CompletionItemKind.Class : CompletionItemKind.Property,
		detail: isTag ? "Lightning web component" : "@api property",
		textEdit: { range, newText: item.label },
	};
};

/**
 * Registers hovers on labels and query names in Apex, which Apex's own hover
 * does not describe, and on tags and attributes in templates.
 */
const decorateHover = ({ connection, documents, state }: ServerContext) => {
	connection.onHover(async ({ textDocument, position }) => {
		const { service } = state;
		const request = resolveDocumentPosition(
			documents,
			textDocument.uri,
			position,
		);
		if (!service || !request) {
			return null;
		}

		const { file, text, offset } = request;
		if (isApexFile(file)) {
			return toMarkdownHover(service.apexHover(file, text, offset));
		}
		if (!isLwcTemplate(file)) {
			return null;
		}

		return toMarkdownHover(await service.templateHover(file, text, offset));
	});
};

const toMarkdownHover = (value: string | undefined): Hover | null =>
	value ? { contents: { kind: MarkupKind.Markdown, value } } : null;

const decorateReferences = ({
	connection,
	documents,
	state,
}: ServerContext) => {
	connection.onReferences(async ({ textDocument, position }) => {
		const { service } = state;
		const request = resolveDocumentPosition(
			documents,
			textDocument.uri,
			position,
		);
		if (!service || !request) {
			return null;
		}

		const { file, text, offset } = request;
		const references = await service.references(file, text, offset);
		const routedReferences = references.filter((span) =>
			shouldReturnNavigationResult(state.options, service, file, span),
		);

		return toLocations(routedReferences, service.readText);
	});
};
