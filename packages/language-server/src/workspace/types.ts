import type {
	ProjectTypings,
	SemanticWorkspace,
	Span,
	TemplateCompletion,
} from "@tatzeroko/core";

/** Stable dependencies of a workspace service, fixed at creation. */
export type WorkspaceServiceOptions = {
	readonly roots: ReadonlyArray<string>;
	/** Called with the declarations of every project whenever any changed. */
	readonly onTypings: (projects: ReadonlyArray<ProjectTypings>) => void;
	readonly log?: (message: string) => void;
	/** Wait after an edit before generating declarations. */
	readonly delayMs?: number;
	/** Called when indexing starts and ends. */
	readonly onState?: (state: IndexState) => void;
};

export type IndexState = {
	readonly indexing: boolean;
	readonly projects: number;
};

/** Durations of the last full scan. */
type ScanTimings = {
	readonly files: number;
	/** Until navigation and declarations work. */
	readonly declarationsMs: number;
	/** Until metadata references are complete too. */
	readonly totalMs: number;
};

/** What the server knows, for people diagnosing a problem. */
export type ServiceStatus = IndexState & {
	readonly manifests: ReadonlyArray<{
		readonly root: string;
		readonly namespace: string;
		readonly packageDirectories: number;
		readonly problems: ReadonlyArray<string>;
	}>;
	readonly files: Readonly<Record<string, number>>;
	readonly named: Readonly<Record<string, number>>;
	readonly modules: number;
	readonly lastScan?: ScanTimings;
	readonly memoryMB: { readonly heap: number; readonly rss: number };
};

/** Hover text for a script import that TypeScript cannot describe itself. */
export type ScriptSignature = {
	readonly signature: string;
	readonly documentation?: string;
};

/**
 * Keeps a semantic workspace in step with files and editors, and publishes
 * TypeScript declarations for it. Never writes to the workspace.
 */
export type WorkspaceService = {
	/** Scans and indexes everything, then publishes declarations. */
	readonly initialize: () => Promise<void>;
	/** Stops queued work and pending publication. */
	readonly dispose: () => void;
	/**
	 * Resolves when all work queued so far is done, publishing at once any
	 * declarations still waiting for their debounce delay.
	 */
	readonly idle: () => Promise<void>;

	readonly documentChanged: (path: string, text: string) => void;
	readonly documentClosed: (path: string) => void;
	readonly filesChanged: (paths: ReadonlyArray<string>) => void;

	readonly definitions: (file: string, text: string, offset: number) => Span[];
	readonly references: (
		file: string,
		text: string,
		offset: number,
	) => Promise<ReadonlyArray<Span>>;
	readonly templateCompletion: (
		file: string,
		text: string,
		offset: number,
	) => TemplateCompletion | undefined;
	readonly apexHover: (
		file: string,
		text: string,
		offset: number,
	) => string | undefined;
	readonly templateHover: (
		file: string,
		text: string,
		offset: number,
	) => Promise<string | undefined>;
	readonly signature: (
		file: string,
		text: string,
		offset: number,
	) => ScriptSignature | undefined;

	/** True when both files belong to the same Salesforce project. */
	readonly sameProject: (sourceFile: string, targetFile: string) => boolean;
	/**
	 * True when the package of `sourceFile` declares a dependency on the package
	 * of `targetFile` in its `sfdx-project.json`.
	 */
	readonly declaresDependency: (
		sourceFile: string,
		targetFile: string,
	) => boolean;

	/** Unsaved text of an open file, keyed by normalized path. */
	readonly openText: (file: string) => string | undefined;
	/** Unsaved text of a file, or its text on disk. */
	readonly readText: (file: string) => Promise<string | undefined>;
	/** Counts, timings and manifest problems. */
	readonly status: () => ServiceStatus;
};

/**
 * Mutable runtime state of one workspace service. Owned by the service
 * instance and changed only by the functions in this folder.
 */
export type WorkspaceState = {
	/** Replaced as a whole by a rescan, updated in place otherwise. */
	workspace: SemanticWorkspace;
	/** Unsaved editor text, which outranks the file on disk. */
	readonly openDocuments: Map<string, string>;
	/** Declarations last published, serialized to detect real changes. */
	publishedJson: string;
	typings: ReadonlyArray<ProjectTypings>;
	publishTimer?: ReturnType<typeof setTimeout>;
	/** Tail of the serialized task queue. */
	queue: Promise<void>;
	isDisposed: boolean;
	isIndexing: boolean;
	lastScan?: ScanTimings;
};

export type WorkspaceContext = {
	readonly options: WorkspaceServiceOptions;
	readonly state: WorkspaceState;
};
