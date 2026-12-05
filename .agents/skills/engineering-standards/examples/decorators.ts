/**
 * Decorator-based registration: functions that add capabilities to an existing
 * connection. Grouped by concern, each reading late state at request time.
 *
 * The types below stand in for an external LSP library so that the example is
 * self-contained.
 */

export type Position = { readonly line: number; readonly character: number };
export type PositionParams = {
	readonly uri: string;
	readonly position: Position;
};
export type Hover = { readonly markdown: string };

export type ClientOptions = { readonly scriptNavigation?: boolean };

export type Connection = {
	onInitialize(handler: (options: ClientOptions) => void): void;
	onShutdown(handler: () => void): void;
	onHover(handler: (params: PositionParams) => Promise<Hover | null>): void;
	onDefinition(handler: (params: PositionParams) => Promise<string[]>): void;
	listen(): void;
};

/** The parts of the language service the handlers use. */
export type LanguageService = {
	readonly describe: (
		uri: string,
		position: Position,
	) => Promise<string | undefined>;
	readonly definitions: (uri: string, position: Position) => string[];
	readonly dispose: () => void;
};

// Stand-in for a factory in another module of the application.
declare const createLanguageService: () => LanguageService;

/**
 * Runtime state set during initialization. Handlers read it on every request,
 * never at registration, because none of it exists before the client
 * initializes.
 */
export type ServerState = {
	service?: LanguageService;
	isScriptNavigationEnabled: boolean;
};

/** What every decorator registers against. */
export type ServerContext = {
	readonly connection: Connection;
	readonly state: ServerState;
};

/**
 * Creates the language service when the client initializes, and disposes of it
 * on shutdown. Until then, handlers find no service and answer nothing.
 */
export const decorateLifecycle = ({
	connection,
	state,
}: ServerContext): void => {
	connection.onInitialize((options) => {
		state.isScriptNavigationEnabled = options.scriptNavigation === true;
		state.service = createLanguageService();
	});

	connection.onShutdown(() => {
		state.service?.dispose();
		state.service = undefined;
	});
};

/** Registers the standard language features. */
export const decorateLanguageHandlers = (context: ServerContext): void => {
	decorateHover(context);
	decorateDefinition(context);
};

/** Registers hovers on names the editor's own language support cannot describe. */
const decorateHover = ({ connection, state }: ServerContext) => {
	connection.onHover(async ({ uri, position }) => {
		// Read at request time: the service is created after registration.
		const { service } = state;
		if (!service) {
			return null;
		}

		const description = await service.describe(uri, position);

		return description ? { markdown: description } : null;
	});
};

const decorateDefinition = ({ connection, state }: ServerContext) => {
	connection.onDefinition(async ({ uri, position }) => {
		const { service } = state;
		if (!service) {
			return [];
		}

		const definitions = service.definitions(uri, position);

		return definitions.filter((targetUri) =>
			shouldReturnDefinition(uri, targetUri, state.isScriptNavigationEnabled),
		);
	});
};

/**
 * Leaves script-to-script navigation to the editor's script support unless the
 * client asks for it, so the editor does not show duplicate answers.
 */
const shouldReturnDefinition = (
	sourceUri: string,
	targetUri: string,
	isScriptNavigationEnabled: boolean,
): boolean => {
	if (!isScript(sourceUri)) {
		return true;
	}

	return isScriptNavigationEnabled || !isScript(targetUri);
};

const isScript = (uri: string): boolean =>
	uri.endsWith(".js") || uri.endsWith(".ts");
