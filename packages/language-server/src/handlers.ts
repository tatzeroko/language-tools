export default function decorateLanguageHandlers(context: ServerContext) {
    decorateDefinitions(context);
    decorateCompletion(context);
    decorateHover(context);
    decorateReferences(context);
}

const decorateDefinitions = ({connection, state}: ServerContext) => {
    connection.onDefinition(async ({ textDocument, position }) => {
		const request = at(textDocument.uri, position);
		if (!service || !request) return null;
		const { file, text, offset } = request;
		return locations(
			service
				.definitions(file, text, offset)
				.filter((span) => ours(file, span)),
		);
	});
};

const decorateCompletion = ({connection, state}: ServerContext) => {
    connection.onCompletion(({ textDocument, position }) => {
            const request = at(textDocument.uri, position);
            if (!service || !request) return null;
            const { file, text, offset } = request;
            if (!isTemplate(file)) return null;
            const result = service.templateCompletion(file, text, offset);
            const document = documents.get(textDocument.uri);
            if (!result || result.items.length === 0 || !document) return null;
            const range = {
                start: document.positionAt(result.replace.offset),
                end: document.positionAt(result.replace.offset + result.replace.length),
            };
            return result.items.map((item) => ({
                label: item.label,
                kind:
                    item.kind === "tag"
                        ? CompletionItemKind.Class
                        : CompletionItemKind.Property,
                detail: item.kind === "tag" ? "Lightning web component" : "@api property",
                textEdit: { range, newText: item.label },
            }));
        });
};

const decorateHover = ({connection, state}: ServerContext) => {
    connection.onHover(async ({ textDocument, position }) => {
            const request = at(textDocument.uri, position);
            if (!service || !request) return null;
            const { file, text, offset } = request;
            // Labels and query names, which Apex's own hover does not describe.
            if (/\.(cls|trigger)$/i.test(file)) {
                const value = service.apexHover(file, text, offset);
                return value ? { contents: { kind: "markdown", value } } : null;
            }
            if (!isTemplate(file)) return null;
            const value = await service.templateHover(file, text, offset);
            return value ? { contents: { kind: "markdown", value } } : null;
        });
    
    }

 

 const decorateReferences = ({connection, state}: ServerContext) => {
        	connection.onReferences(async ({ textDocument, position }) => {
		const request = at(textDocument.uri, position);
		if (!service || !request) return null;
		const { file, text, offset } = request;
		const spans = await service.references(file, text, offset);
		return locations(spans.filter((span) => ours(file, span)));
	});
    }