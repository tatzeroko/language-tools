import * as fs from "node:fs/promises";
import {
	generateTypings,
	isInside,
	isNamedByPath,
	isRelevantPath,
	namedKindOf,
	normalizePath,
	type ProjectTypings,
	SemanticWorkspace,
	type Span,
	scanWorkspace,
} from "@tatzeroko/core";

export type ServiceOptions = {
	readonly roots: ReadonlyArray<string>;
	/** Called with the declarations of every project whenever any changed. */
	readonly onTypings: (projects: ReadonlyArray<ProjectTypings>) => void;
	readonly log?: (message: string) => void;
	/** Wait after an edit before generating declarations. */
	readonly delayMs?: number;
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

	/** Unsaved text of an open file. */
	openText(file: string): string | undefined {
		return this.open.get(file);
	}

	/** Declaration of the Apex method a script's name refers to. */
	signature(file: string, text: string, offset: number): string | undefined {
		const module = this.workspace.moduleAt(file, text, offset);
		const root = this.workspace.model.projectOf(file)?.root;
		const typings = this.typings.find((project) => project.root === root);
		if (!module || !typings) return undefined;
		const declaration = /^declare const (\w+): \{ (.*); new \(/m.exec(
			typings.files[typings.modules[module]] ?? "",
		);
		return declaration
			? `${declaration[1]}${declaration[2]}`.replace(/\b_\./g, "")
			: undefined;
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

	private async rescan() {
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
		// Declarations do not depend on these, so they must not wait for them.
		const known = new Set(files);
		await this.load(
			workspace,
			scan.linkFiles.filter((file) => !known.has(file)),
		);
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
