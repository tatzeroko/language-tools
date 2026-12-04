import { expandTypings, normalizePath } from "@tatzeroko/core";
import { queryDiagnostics, queryHover } from "./queries";
import { closeAllSessions } from "./session";
import type {
	NativeOverlay,
	NativeOverlayOptions,
	OverlayContext,
} from "./types";

export type { NativeOverlay, OriginalDefinition } from "./types";

/**
 * Creates an overlay that type-checks scripts with TypeScript 7 as if
 * Tatzeroko's declarations existed, without writing them anywhere.
 *
 * Compiler sessions start lazily on the first query, follow changes through
 * incremental snapshots, and close after an idle period, on failure and on
 * disposal.
 */
export const createNativeOverlay = (
	options: NativeOverlayOptions,
): NativeOverlay => {
	const context: OverlayContext = {
		options,
		state: {
			virtualFiles: new Map(),
			projects: [],
			sessions: new Map(),
			changedFiles: new Set(),
			isStale: true,
			queue: Promise.resolve(),
			consecutiveFailures: 0,
			isDisposed: false,
		},
	};
	const { state } = context;

	return {
		setTypings: (projects) => {
			state.projects = [...projects].sort(
				(first, second) => second.root.length - first.root.length,
			);
			state.virtualFiles = new Map(
				projects.flatMap((project) =>
					Object.entries(expandTypings(project).files),
				),
			);
			state.isStale = true;
		},

		documentChanged: (file) => {
			state.changedFiles.add(normalizePath(file));
		},

		diagnostics: (file) => queryDiagnostics(context, file),
		hover: (file, offset) => queryHover(context, file, offset),

		dispose: () => {
			state.isDisposed = true;
			clearTimeout(state.idleTimer);
			closeAllSessions(state);
		},
	};
};
