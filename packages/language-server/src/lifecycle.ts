export default function decorateLifecycle(connection) {
    decorateInitialize(connection);
    decorateInitialized(connection);
    decorateShutdown(connection);

    decorateFiles(connection);
}

const decorateInitialize = ({connection, state}) => {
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
                    // Tags and attributes in templates, as completion is.
                    hoverProvider: true,
                    completionProvider: { triggerCharacters: ["<", "-", " "] },
                    referencesProvider: true,
                },
            };
        });
};

const decorateInitialized = ({connection, state}) => {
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
    
    }

    const decorateShutdown = ({connection, state}) => {

	connection.onShutdown(() => {
		overlay?.dispose();
		service?.dispose();
		service = undefined;
	});
    };

const decorateFiles = ({connection, state}) => {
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
}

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

    const ours = (from: string, span: Span) =>
        isOurs(options, service, from, span);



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