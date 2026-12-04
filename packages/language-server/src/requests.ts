export default function decorateRequest({connection, state}: ServerContext) {
    connection.onRequest("tatzeroko/status", () => ({
		...service?.status(),
		node: process.version,
		options: {
			crossProjectApex: options.crossProjectApex === true,
			scriptNavigation: options.scriptNavigation === true,
			nativeTypeScript: options.nativeTypeScript !== undefined,
		},
	}));

        connection.onRequest(
                "tatzeroko/script",
                async ({ textDocument, position }: TextDocumentPositionParams) => {
                    const request = at(textDocument.uri, position);
                    if (!service || !request) return null;
                    const { file, text, offset } = request;
                    const described = service.signature(file, text, offset);
                    const signature = described?.signature ?? null;
                    const documentation = described?.documentation ?? null;
                    const definitions = await locations(
                        service.definitions(file, text, offset),
                    );
                    if (signature || definitions.length > 0)
                        return { definitions, signature, documentation, hover: null };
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
    }