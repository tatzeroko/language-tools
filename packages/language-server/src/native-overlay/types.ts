import type { ProjectTypings } from "@tatzeroko/core";
import type { NativeApi } from "./native-api";

export type OverlayDiagnostic = {
	readonly code: number;
	readonly start: number;
	readonly end: number;
	readonly message: string;
	readonly severity: "error" | "warning";
};

/** Where in an original Salesforce file a declaration comes from. */
export type OriginalDefinition = {
	readonly file: string;
	readonly line: number;
	readonly column: number;
	readonly length: number;
};

export type OverlayHover = {
	readonly name: string;
	readonly type: string;
	readonly definition?: OriginalDefinition;
};

/** Stable dependencies of a native overlay, fixed at creation. */
export type NativeOverlayOptions = {
	/** Folder of a TypeScript 7.0 package. */
	readonly typescript: string;
	/** Unsaved text of a file, if an editor has any. */
	readonly openText: (file: string) => string | undefined;
	readonly log?: (message: string) => void;
	/** Idle time after which compiler sessions are closed. */
	readonly idleMs?: number;
	/** Longest wait for one answer before giving up on the session. */
	readonly timeoutMs?: number;
};

/**
 * Type-checks scripts with TypeScript 7 as if the declarations existed, through
 * its file system callbacks. Nothing is written. Every answer is optional: on
 * any problem the overlay returns undefined and the editor's own answer stands.
 */
export type NativeOverlay = {
	/** Replaces the declarations that scripts are checked against. */
	readonly setTypings: (projects: ReadonlyArray<ProjectTypings>) => void;
	/** Marks a script as changed, for the next snapshot. */
	readonly documentChanged: (file: string) => void;
	/** Semantic errors of a script, or undefined when not known. */
	readonly diagnostics: (
		file: string,
	) => Promise<ReadonlyArray<OverlayDiagnostic> | undefined>;
	/** Type at an offset, and the Apex or field declaration it comes from. */
	readonly hover: (
		file: string,
		offset: number,
	) => Promise<OverlayHover | undefined>;
	/** Closes every compiler session; later queries answer nothing. */
	readonly dispose: () => void;
};

/**
 * Mutable runtime state of one overlay. Owned by the overlay instance and
 * changed only by the functions in this folder.
 */
export type OverlayState = {
	/** Virtual path to content, for every project's declarations. */
	virtualFiles: Map<string, string>;
	/** Deepest project root first, so nested projects win. */
	projects: ReadonlyArray<ProjectTypings>;
	/** Running compiler sessions, keyed by config file. */
	readonly sessions: Map<string, NativeApi>;
	/** Scripts changed since the last snapshot. */
	readonly changedFiles: Set<string>;
	/** Declarations changed since the last snapshot, so every file is stale. */
	isStale: boolean;
	/** Tail of the serialized query queue. */
	queue: Promise<unknown>;
	idleTimer?: ReturnType<typeof setTimeout>;
	consecutiveFailures: number;
	isDisposed: boolean;
};

export type OverlayContext = {
	readonly options: NativeOverlayOptions;
	readonly state: OverlayState;
};
