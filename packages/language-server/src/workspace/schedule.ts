import type { WorkspaceContext } from "./types";
import { publishTypings } from "./typings";

const DEFAULT_PUBLISH_DELAY_MS = 200;

/**
 * Runs a task after all tasks queued before it, so that scans and refreshes
 * never interleave. A failing task is logged and does not stop later ones;
 * tasks queued after disposal do not run.
 */
export const enqueue = (
	{ options, state }: WorkspaceContext,
	task: () => Promise<void>,
): Promise<void> => {
	state.queue = state.queue.then(async () => {
		if (state.isDisposed) {
			return;
		}

		try {
			await task();
		} catch (error) {
			options.log?.(`[tatzeroko] ${String(error)}`);
		}
	});

	return state.queue;
};

/**
 * Publishes declarations once edits pause, so that typing does not generate
 * them on every keystroke.
 */
export const schedulePublish = (context: WorkspaceContext): void => {
	const { options, state } = context;

	clearTimeout(state.publishTimer);
	state.publishTimer = setTimeout(() => {
		state.publishTimer = undefined;
		void enqueue(context, async () => publishTypings(context));
	}, options.delayMs ?? DEFAULT_PUBLISH_DELAY_MS);
};
