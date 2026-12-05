/**
 * A functional stateful service in the context form: a factory builds one typed
 * `{ options, state }` context, keeps the state private and returns a small
 * public API.
 *
 * The context form pays off here because several module-level functions share
 * the state: queueing, refreshing, scheduling and publishing. In a real
 * codebase they would live in modules named after their responsibility
 * (`schedule.ts`, `indexing.ts`), so that the factory reads as a table of
 * contents. For a service whose logic fits in the factory, a plain closure is
 * simpler: see `createDebouncer` at the end of this file.
 */

/** Stable dependencies, fixed at creation. */
export type SymbolIndexOptions = {
	/** Reads a file from disk; undefined when it does not exist. */
	readonly readFile: (file: string) => Promise<string | undefined>;
	/** Names declared in a file's text. */
	readonly parse: (text: string) => ReadonlyArray<string>;
	/** Called with every declared name whenever the set of names changed. */
	readonly onPublish: (names: ReadonlyArray<string>) => void;
	/** Receives failures of queued tasks, which are otherwise not reported. */
	readonly log: (message: string) => void;
	/** Wait after an edit before publishing. */
	readonly delayMs?: number;
};

/** Keeps an index of declared names in step with files and editors. */
export type SymbolIndex = {
	readonly documentChanged: (file: string, text: string) => void;
	/** Returns a closed document to its text on disk. */
	readonly documentClosed: (file: string) => void;
	readonly fileChanged: (file: string) => void;
	readonly namesIn: (file: string) => ReadonlyArray<string>;
	/** Stops queued work and pending publication. */
	readonly dispose: () => void;
};

/**
 * Mutable runtime state of one index. Owned by the instance and changed only
 * by the functions in this file.
 */
type SymbolIndexState = {
	readonly namesByFile: Map<string, ReadonlyArray<string>>;
	/** Unsaved editor text, which outranks the file on disk. */
	readonly openDocuments: Map<string, string>;
	/** Names last published, to skip publishing unchanged results. */
	publishedNames: ReadonlyArray<string>;
	publishTimer?: ReturnType<typeof setTimeout>;
	/** Tail of the serialized task queue. */
	queue: Promise<void>;
	isDisposed: boolean;
};

type SymbolIndexContext = {
	readonly options: SymbolIndexOptions;
	readonly state: SymbolIndexState;
};

const DEFAULT_PUBLISH_DELAY_MS = 200;

/**
 * Creates an index that applies unsaved edits immediately, follows files on
 * disk through a serialized queue, and publishes names once edits pause.
 */
export const createSymbolIndex = (options: SymbolIndexOptions): SymbolIndex => {
	const context: SymbolIndexContext = {
		options,
		state: {
			namesByFile: new Map(),
			openDocuments: new Map(),
			publishedNames: [],
			queue: Promise.resolve(),
			isDisposed: false,
		},
	};
	const { state } = context;

	return {
		documentChanged: (file, text) => {
			state.openDocuments.set(file, text);
			state.namesByFile.set(file, options.parse(text));
			schedulePublish(context);
		},

		documentClosed: (file) => {
			if (!state.openDocuments.delete(file)) {
				return;
			}
			void enqueue(context, () => refresh(context, file));
		},

		fileChanged: (file) => {
			void enqueue(context, () => refresh(context, file));
		},

		namesIn: (file) => state.namesByFile.get(file) ?? [],

		dispose: () => {
			state.isDisposed = true;
			clearTimeout(state.publishTimer);
		},
	};
};

/**
 * Runs a task after every task queued before it, so that refreshes never
 * interleave. A failing task is logged and does not stop later ones.
 */
const enqueue = (
	{ options, state }: SymbolIndexContext,
	task: () => Promise<void>,
): Promise<void> => {
	state.queue = state.queue.then(async () => {
		if (state.isDisposed) {
			return;
		}

		try {
			await task();
		} catch (error) {
			options.log(`Index task failed: ${String(error)}`);
		}
	});

	return state.queue;
};

/**
 * Re-reads a file into the index unless an editor holds unsaved text for it.
 * Must run inside the queue.
 */
const refresh = async (
	context: SymbolIndexContext,
	file: string,
): Promise<void> => {
	const { options, state } = context;

	const text = await options.readFile(file);

	// An editor may have opened the file while it was read; its text wins.
	if (state.isDisposed || state.openDocuments.has(file)) {
		return;
	}

	if (text === undefined) {
		state.namesByFile.delete(file);
	} else {
		state.namesByFile.set(file, options.parse(text));
	}

	schedulePublish(context);
};

/** Publishes once edits pause, so typing does not publish on every keystroke. */
const schedulePublish = (context: SymbolIndexContext): void => {
	const { options, state } = context;

	clearTimeout(state.publishTimer);
	state.publishTimer = setTimeout(() => {
		state.publishTimer = undefined;
		publish(context);
	}, options.delayMs ?? DEFAULT_PUBLISH_DELAY_MS);
};

const publish = ({ options, state }: SymbolIndexContext): void => {
	if (state.isDisposed) {
		return;
	}

	const names = [...state.namesByFile.values()].flat().sort();
	if (haveSameItems(names, state.publishedNames)) {
		return;
	}

	state.publishedNames = names;
	options.onPublish(names);
};

const haveSameItems = (
	first: ReadonlyArray<string>,
	second: ReadonlyArray<string>,
): boolean =>
	first.length === second.length &&
	first.every((item, index) => item === second[index]);

/**
 * The closure form, for state that one small function owns: two `let`s are
 * clearer than a context, a state type and helper modules.
 *
 * Calls `action` once calls stop arriving for `delayMs`.
 */
export const createDebouncer = (action: () => void, delayMs: number) => {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let isCancelled = false;

	return {
		trigger: () => {
			if (isCancelled) {
				return;
			}
			clearTimeout(timer);
			timer = setTimeout(action, delayMs);
		},

		cancel: () => {
			isCancelled = true;
			clearTimeout(timer);
		},
	};
};
