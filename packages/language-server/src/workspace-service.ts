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

	/** Scans and indexes everything, then publishes declarations. */
	initialize(): Promise<void> {
		return this.enqueue(() => this.rescan());
	}

	dispose() {
		this.disposed = true;
		clearTimeout(this.timer);
	}

	/** Resolves when all work queued so far is done. */
	async idle() {
		await this.queue;
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = undefined;
			this.publish();
		}
	}

	documentChanged(path: string, text: string) {
		const file = normalizePath(path);
		if (!this.isRelevant(file)) return;
		this.open.set(file, text);
		if (this.workspace.update(file, text)) this.schedule();
	}

	documentClosed(path: string) {
		const file = normalizePath(path);
		if (!this.open.delete(file)) return;
		void this.enqueue(() => this.refresh(file));
	}

	filesChanged(paths: ReadonlyArray<string>) {
		const relevant = paths
			.map(normalizePath)
			.filter(
				(file) =>
					this.isRelevant(file) ||
					this.knownBelow(file).length > 0 ||
					this.hasProjectBelow(file),
			);
		if (relevant.length === 0) return;
		void this.enqueue(async () => {
			const projectsChanged = relevant.some(
				(file) =>
					file.endsWith("/sfdx-project.json") || this.hasProjectBelow(file),
			);
			if (projectsChanged) await this.rescan();
			else for (const file of relevant) await this.refresh(file);
		});
	}

	definitions(file: string, text: string, offset: number): Span[] {
		return this.workspace.definitions(file, text, offset);
	}

	templateCompletion(file: string, text: string, offset: number) {
		const { lwc, model } = this.workspace;
		return completeInTemplate(lwc, model, file, text, offset);
	}

	apexHover(file: string, text: string, offset: number) {
		return this.workspace.apexHover(file, text, offset);
	}

	templateHover(
		file: string,
		text: string,
		offset: number,
		options: { readonly attributesOnly?: boolean } = {},
	) {
		return this.workspace.templateHover(
			file,
			text,
			offset,
			(path) => this.readText(path),
			options,
		);
	}

	/** Unsaved text of an open file. */
	openText(file: string): string | undefined {
		return this.open.get(file);
	}

	/**
	 * What a script's name refers to, for hovers TypeScript cannot give: the
	 * declaration of an Apex method, or a label's or field's type and text.
	 */
	signature(
		file: string,
		text: string,
		offset: number,
	): { signature: string; documentation?: string } | undefined {
		const module = this.workspace.moduleAt(file, text, offset);
		const root = this.workspace.model.projectOf(file)?.root;
		const typings = this.typings.find((project) => project.root === root);
		if (!module || !typings) return undefined;
		const declaration = /^declare const (\w+): \{ (.*); new \(/m.exec(
			typings.files[typings.modules[module]] ?? "",
		);
		if (declaration)
			return {
				signature: `${declaration[1]}${declaration[2]}`.replace(/\b_\./g, ""),
			};
		const named =
			typings.files[`${typings.root}${VIRTUAL_FOLDER}${NAMED_FILE}`];
		const name = namedExport(module);
		// A comment's lines all start with " *", so it cannot reach past the
		// declaration above.
		const found =
			named &&
			new RegExp(
				`(?:^/\\*\\*\\n((?: \\*.*\\n)*?) \\*/\\n)?^export declare const ${name.replace(/\$/g, "\\$")}: (.*);$`,
				"m",
			).exec(named);
		if (!found) return undefined;
		const local =
			lwcImports(text).find((entry) => entry.module === module)?.local ??
			"default";
		const documentation = found[1]
			?.trimEnd()
			.split("\n")
			.map((line) => line.replace(/^ \* ?/, ""))
			.join("\n")
			.replace(/\*\\\//g, "*/");
		return {
			signature: `const ${local}: ${found[2]}`,
			...(documentation ? { documentation } : {}),
		};
	}

	async references(
		file: string,
		text: string,
		offset: number,
	): Promise<ReadonlyArray<Span>> {
		const report = await this.workspace.references(file, text, offset, (path) =>
			this.readText(path),
		);
		return report.references;
	}

	/** True when both files belong to the same Salesforce project. */
	/**
	 * Whether the class in an Apex file is also declared in another project of
	 * the workspace, where a server that does not know projects may pick the
	 * wrong one.
	 */
	nameDeclaredElsewhere(file: string): boolean {
		const name = /([^/]+)\.(?:cls|trigger)$/i.exec(file)?.[1];
		if (name === undefined) return false;
		const { model, apex } = this.workspace;
		const own = model.projectOf(file);
		return apex
			.declarationsOf(name)
			.some((declaration) => model.projectOf(declaration.file) !== own);
	}

	/**
	 * Salesforce's LWC server reads the first workspace folder's
	 * `sfdx-project.json` and finds components in its package directories,
	 * but only where a folder lies between the package directory and `lwc`
	 * (`app/main/default/lwc/x`, not `app/lwc/x`): it takes the module folder
	 * from paths relative to the package directory with `/^(.*\/lwc)\//`.
	 */
	knownToOfficialLwc(file: string): boolean {
		if (!this.inFirstFolderProject(file)) return false;
		const path = normalizePath(file);
		const unit = this.workspace.model.unitOf(path);
		if (!unit || !path.startsWith(`${unit.root}/`)) return false;
		return /^.+\/lwc\//.test(path.slice(unit.root.length + 1));
	}

	/** Salesforce's Apex server indexes the same project, and only it. */
	knownToOfficialApex(file: string): boolean {
		return this.inFirstFolderProject(file);
	}

	private inFirstFolderProject(file: string): boolean {
		const { model } = this.workspace;
		const first = this.options.roots[0];
		return (
			first !== undefined &&
			model.projectOf(file)?.root === normalizePath(first) &&
			model.unitOf(file) !== undefined
		);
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

	private enqueue(task: () => Promise<void>): Promise<void> {
		this.queue = this.queue.then(async () => {
			if (this.disposed) return;
			try {
				await task();
			} catch (error) {
				this.options.log?.(`[tatzeroko] ${String(error)}`);
			}
		});
		return this.queue;
	}

	private schedule() {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.timer = undefined;
			void this.enqueue(async () => this.publish());
		}, this.options.delayMs ?? 200);
	}

	/** Counts, timings and manifest problems. */
	status(): ServiceStatus {
		const { model, named } = this.workspace;
		const files: Record<string, number> = {};
		for (const file of this.workspace.paths()) {
			const kind = /\.(cls|trigger)$/i.test(file)
				? "apex"
				: /\/lwc\//.test(file)
					? "lwc"
					: /\/objects\/|\/sobjects\//.test(file)
						? "objects"
						: "metadata";
			files[kind] = (files[kind] ?? 0) + 1;
		}
		const counts: Record<string, number> = {};
		for (const { kind } of named.all()) counts[kind] = (counts[kind] ?? 0) + 1;
		const memory = process.memoryUsage();
		return {
			indexing: this.indexing,
			projects: model.projects.length,
			manifests: model.projects.map((project) => ({
				root: project.root,
				namespace: project.namespace,
				packageDirectories: project.units.length,
				problems: project.problems,
			})),
			files,
			named: counts,
			modules: this.typings.reduce(
				(sum, { modules }) => sum + Object.keys(modules).length,
				0,
			),
			...(this.lastScan ? { lastScan: this.lastScan } : {}),
			memoryMB: {
				heap: Math.round(memory.heapUsed / 1048576),
				rss: Math.round(memory.rss / 1048576),
			},
		};
	}

	private setIndexing(indexing: boolean) {
		this.indexing = indexing;
		this.options.onState?.({
			indexing,
			projects: this.workspace.model.projects.length,
		});
	}

	private async rescan() {
		const started = performance.now();
		this.setIndexing(true);
		try {
			await this.scanAndLoad(started);
		} finally {
			this.setIndexing(false);
		}
	}

	private async scanAndLoad(started: number) {
		const scan = await scanWorkspace(this.options.roots);
		const workspace = new SemanticWorkspace();
		workspace.setModel(scan.model);
		const files = [
			...scan.apexFiles,
			...scan.lwcFiles,
			...scan.sobjectFiles,
			// Labels and the like are declarations too, so they load first.
			...scan.linkFiles.filter((file) => namedKindOf(file) !== undefined),
		];
		await this.load(workspace, files);
		for (const [file, text] of this.open) workspace.update(file, text);
		this.workspace = workspace;
		this.publish();
		const declarationsMs = Math.round(performance.now() - started);
		// Declarations do not depend on these, so they must not wait for them.
		const known = new Set(files);
		const rest = scan.linkFiles.filter((file) => !known.has(file));
		await this.load(workspace, rest);
		this.lastScan = {
			files: files.length + rest.length,
			declarationsMs,
			totalMs: Math.round(performance.now() - started),
		};
	}

	private async load(
		workspace: SemanticWorkspace,
		files: ReadonlyArray<string>,
	) {
		for (let i = 0; i < files.length; i += READ_CONCURRENCY) {
			const batch = files.slice(i, i + READ_CONCURRENCY);
			const texts = await Promise.all(
				batch.map((file) => (isNamedByPath(file) ? "" : this.readText(file))),
			);
			for (const [k, text] of texts.entries())
				if (text !== undefined) workspace.update(batch[k], text);
		}
	}

	private hasProjectBelow(folder: string): boolean {
		return this.workspace.model.projects.some(({ root }) =>
			isInside(root, folder),
		);
	}

	/** Known files inside a folder. Editors report a deleted folder only once. */
	private knownBelow(folder: string): string[] {
		// Files have their own events, and this is a scan over every known path.
		if (/\.\w+$/.test(folder)) return [];
		return [...this.workspace.paths()].filter((file) => isInside(file, folder));
	}

	private async refresh(file: string) {
		for (const known of this.knownBelow(file)) await this.refresh(known);
		const text = await this.readText(file);
		if (text === undefined) this.workspace.remove(file);
		else this.workspace.update(file, text);
		this.schedule();
	}

	private publish() {
		if (this.disposed) return;
		const { model, apex: index, lwc, sobjects, named } = this.workspace;
		const projects = model.projects.map((project) =>
			generateTypings({ model, index, lwc, sobjects, named }, project),
		);
		const state = JSON.stringify(projects);
		if (state === this.published) return;
		this.published = state;
		this.typings = projects;
		this.options.onTypings(projects);
	}
}
