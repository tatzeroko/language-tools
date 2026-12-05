/**
 * A small composition root: create the long-lived objects, let decorators
 * register behaviour, start. Nothing is hidden behind a builder or container.
 */

import {
	type Connection,
	decorateLanguageHandlers,
	decorateLifecycle,
	type ServerContext,
} from "./decorators";

// Stand-in for the external library's factory.
declare const createConnection: () => Connection;

/** Starts the language server on the process's standard streams. */
export const startServer = (): void => {
	const connection = createConnection();

	const context: ServerContext = {
		connection,
		state: { isScriptNavigationEnabled: false },
	};

	decorateLifecycle(context);
	decorateLanguageHandlers(context);

	connection.listen();
};
