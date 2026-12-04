import * as fs from "node:fs/promises";
import {
	completeInTemplate,
	generateTypings,
	isInside,
	isNamedByPath,
	isRelevantPath,
	lwcImports,
	NAMED_FILE,
	namedExport,
	namedKindOf,
	normalizePath,
	type ProjectTypings,
	SemanticWorkspace,
	type Span,
	scanWorkspace,
	VIRTUAL_FOLDER,
} from "@tatzeroko/core";

export type ServiceOptions = {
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
	readonly lastScan?: {
		readonly files: number;
		/** Until navigation and declarations work. */
		readonly declarationsMs: number;
		/** Until metadata references are complete too. */
		readonly totalMs: number;
	};
	readonly memoryMB: { readonly heap: number; readonly rss: number };
};

const READ_CONCURRENCY = 32;

/** Keeps a semantic workspace in step with files and editors. Never writes. */
export class WorkspaceService {
	private workspace = new SemanticWorkspace();
	/** Unsaved editor text, which outranks the file on disk. */
	private readonly open = new Map<string, string>();
	private published = "";
	private typings: ReadonlyArray<ProjectTypings> = [];
	private timer?: ReturnType<typeof setTimeout>;
	private queue: Promise<void> = Promise.resolve();
	private disposed = false;
	private indexing = false;
	private lastScan: ServiceStatus["lastScan"];

	constructor(private readonly options: ServiceOptions) {}

	

	


	/** Unsaved text of an open file. */
	openText(file: string): string | undefined {
		return this.open.get(file);
	}

	
	declaresDependency(from: string, target: string): boolean {
		const { model } = this.workspace;
		const asker = model.unitOf(normalizePath(from));
		const owner = model.unitOf(normalizePath(target));
		return (
			asker !== undefined &&
			owner !== undefined &&
			model.visibility(asker, owner) === "declared"
		);
	}

	/** True when both files belong to the same Salesforce project. */
	sameProject(a: string, b: string): boolean {
		const { model } = this.workspace;
		return model.projectOf(a) === model.projectOf(b);
	}

	async readText(file: string): Promise<string | undefined> {
		return (
			this.open.get(file) ??
			(await fs.readFile(file, "utf8").catch(() => undefined))
		);
	}

	private isRelevant(file: string): boolean {
		return this.options.roots.some((root) => isRelevantPath(root, file));
	}

	

	

	

	
}
