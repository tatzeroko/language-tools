import { normalizePath } from "@tatzeroko/core";
import { findCompilerConfig } from "./config";
import type { NativeProject } from "./native-api";
import { closeAllSessions, getProject } from "./session";
import type { OverlayContext } from "./types";

const DEFAULT_TIMEOUT_MS = 10000;
const DEFAULT_IDLE_MS = 300000;

/** Failures in a row after which the overlay stops asking in this session. */
const MAX_CONSECUTIVE_FAILURES = 3;

type Query<T> = (
	project: NativeProject,
	file: string,
) => Promise<T | undefined>;

/**
 * Runs one query at a time against the project that owns `file`, and gives up
 * rather than block an editor.
 *
 * A query that fails or exceeds the timeout closes every session and answers
 * undefined; after {@link MAX_CONSECUTIVE_FAILURES} such failures in a row
 * the overlay answers nothing at all. Every query that reaches a project,
 * failed or not, restarts the idle timer that closes sessions.
 */
export const runQuery = <T>(
	context: OverlayContext,
	file: string,
	query: Query<T>,
): Promise<T | undefined> => {
	const { options, state } = context;

	const run = async (): Promise<T | undefined> => {
		if (
			state.isDisposed ||
			state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES
		) {
			return undefined;
		}

		const scriptFile = normalizePath(file);
		const typings = state.projects.find(({ root }) =>
			scriptFile.startsWith(`${root}/`),
		);
		const configFile = typings && findCompilerConfig(scriptFile, typings.root);
		if (!typings || !configFile) {
			return undefined;
		}

		try {
			const answer = await withTimeout(
				getProject(context, configFile, typings).then(
					(project) => project && query(project, scriptFile),
				),
				options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
			);
			state.consecutiveFailures = 0;
			return answer;
		} catch (error) {
			state.consecutiveFailures++;
			options.log?.(`[tatzeroko] TypeScript 7: ${String(error)}`);
			closeAllSessions(state);
			return undefined;
		} finally {
			restartIdleTimer(context);
		}
	};

	const result = state.queue.then(run, run);
	state.queue = result.catch(() => undefined);
	return result;
};

/** Closes compiler sessions once queries stop, to release their memory. */
const restartIdleTimer = ({ options, state }: OverlayContext): void => {
	clearTimeout(state.idleTimer);
	if (state.isDisposed) {
		return;
	}

	state.idleTimer = setTimeout(
		() => closeAllSessions(state),
		options.idleMs ?? DEFAULT_IDLE_MS,
	);
	state.idleTimer.unref?.();
};

/**
 * Rejects when `promise` does not settle in time. The work itself is not
 * cancelled.
 */
const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
	new Promise((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new Error(`no answer in ${ms} ms`)),
			ms,
		);
		promise.then(resolve, reject).finally(() => clearTimeout(timer));
	});
