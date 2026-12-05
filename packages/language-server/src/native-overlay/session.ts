import { readFileSync } from "node:fs";
import type { ProjectTypings } from "@tatzeroko/core";
import { createConfigOverlay, parseJsonc } from "./config";
import {
	createNativeApi,
	type NativeApi,
	type NativeProject,
} from "./native-api";
import type { OverlayContext, OverlayState } from "./types";
import { createVirtualFileSystem } from "./virtual-fs";

/**
 * The compiler's project for a config file, from a snapshot that includes
 * every change since the last one. Starts a session for the config on first
 * use.
 *
 * Only one session is kept up to date: when declarations change or a new
 * session starts, the others are closed rather than invalidated, as they are
 * cheap to start again.
 */
export const getProject = async (
	context: OverlayContext,
	configFile: string,
	typings: ProjectTypings,
): Promise<NativeProject | undefined> => {
	const { state } = context;

	let api = state.sessions.get(configFile);
	const isNewSession = api === undefined;
	if (!api) {
		api = await startSession(context, configFile, typings);
		if (!api) {
			return undefined;
		}
		state.sessions.set(configFile, api);
	}

	const shouldInvalidateAll = isNewSession || state.isStale;
	if (shouldInvalidateAll) {
		closeOtherSessions(state, configFile);
	}

	const snapshot = await api.updateSnapshot({
		...(isNewSession ? { openProjects: [configFile] } : {}),
		fileChanges: shouldInvalidateAll
			? { invalidateAll: true }
			: { changed: [...state.changedFiles] },
	});
	state.isStale = false;
	state.changedFiles.clear();

	return snapshot.getProject(configFile);
};

/**
 * Starts a compiler session whose config maps Tatzeroko's modules to their
 * virtual declarations. Undefined when TypeScript 7 is unusable or the config
 * cannot be read.
 */
const startSession = async (
	{ options, state }: OverlayContext,
	configFile: string,
	typings: ProjectTypings,
): Promise<NativeApi | undefined> => {
	let configOverlay: string | undefined;

	const fileSystem = createVirtualFileSystem({
		state,
		projectRoot: typings.root,
		configFile,
		getConfigOverlay: () => configOverlay,
		openText: options.openText,
	});
	const api = await createNativeApi(
		options.typescript,
		typings.root,
		fileSystem,
	);
	if (!api) {
		return undefined;
	}

	// The overlay does not exist yet, so this parses the user's config as it is
	// on disk, with paths resolved the way TypeScript resolves them.
	const { options: parsedOptions } = await api.parseConfigFile(configFile);

	const userConfig = parseJsonc(readFileSync(configFile, "utf8"));
	if (!userConfig) {
		await api.close();
		return undefined;
	}

	configOverlay = createConfigOverlay(userConfig, typings, parsedOptions.paths);
	return api;
};

const closeSession = (api: NativeApi) => {
	// Closing is best effort: the session is abandoned either way.
	void api.close().catch(() => undefined);
};

const closeOtherSessions = (state: OverlayState, configFile: string) => {
	for (const [otherConfigFile, api] of state.sessions) {
		if (otherConfigFile !== configFile) {
			state.sessions.delete(otherConfigFile);
			closeSession(api);
		}
	}
};

/** Closes every session. The next query starts afresh. */
export const closeAllSessions = (state: OverlayState): void => {
	for (const api of state.sessions.values()) {
		closeSession(api);
	}
	state.sessions.clear();
	state.isStale = true;
};
