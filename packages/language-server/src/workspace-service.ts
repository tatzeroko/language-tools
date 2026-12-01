import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
	type ApexDefinition,
	ApexIndex,
	findDefinitions,
	type GeneratedFile,
	generateTypings,
	isApexFile,
	isInside,
	isLwcFile,
	isRelevantPath,
	normalizePath,
	OUTPUT_DIRECTORY,
	scanWorkspace,
	WorkspaceModel,
} from "@tatzeroko/core";

export type ServiceOptions = {
	readonly roots: ReadonlyArray<string>;
	/** Called when modules appeared or disappeared, so tsserver must re-resolve. */
	readonly onModulesChanged: () => void;
	readonly log?: (message: string) => void;
	/** Wait after an edit before writing declarations. */
	readonly delayMs?: number;
};

/** Keeps the Apex index and the generated declarations in step with a workspace. */
export class WorkspaceService {
	private model = new WorkspaceModel([]);
	private index = new ApexIndex(this.model);
	private lwcFiles = new Set<string>();
	/** Unsaved editor text, which outranks the file on disk. */
	private readonly open = new Map<string, string>();
	private readonly written = new Map<string, string>();
	private timer?: ReturnType<typeof setTimeout>;
	private queue: Promise<void> = Promise.resolve();
	private disposed = false;

	constructor(private readonly options: ServiceOptions) {}

	/** Scans and indexes everything, then writes declarations. */
	initialize(): Promise<void> {
		return this.enqueue(() => this.rescan());
	}

	dispose() {
		this.disposed = true;
		clearTimeout(this.timer);
	}

	/** Resolves when all work queued so far is done. */
	async idle() {
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = undefined;
			void this.enqueue(() => this.write());
		}
		await this.queue;
	}

	documentChanged(file: string, text: string) {
		const path = normalizePath(file);
		if (!isApexFile(path)) return;
		this.open.set(path, text);
		this.index.update(path, text);
		this.schedule();
	}

	documentClosed(file: string) {
		const path = normalizePath(file);
		if (!this.open.delete(path)) return;
		void this.enqueue(() => this.refresh(path));
	}

	filesChanged(files: ReadonlyArray<string>) {
		const relevant = files
			.map(normalizePath)
			.filter(
				(file) =>
					this.options.roots.some((root) => isRelevantPath(root, file)) ||
					this.knownBelow(file).length > 0 ||
					this.hasProjectBelow(file),
			);
		if (relevant.length === 0) return;
		void this.enqueue(async () => {
			const projectsChanged = relevant.some(
				(file) =>
					file.endsWith("/sfdx-project.json") || this.hasProjectBelow(file),
			);
			if (projectsChanged) {
				await this.rescan();
				return;
			}
			for (const file of relevant) await this.refresh(file);
		});
	}

	definitions(file: string, text: string, offset: number): ApexDefinition[] {
		return findDefinitions(this.index, normalizePath(file), text, offset);
	}

	/** True when both files belong to the same Salesforce project. */
	sameProject(a: string, b: string): boolean {
		return this.model.projectOf(a) === this.model.projectOf(b);
	}

	async readText(file: string): Promise<string | undefined> {
		return (
			this.open.get(file) ??
			(await fs.readFile(file, "utf8").catch(() => undefined))
		);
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
			void this.enqueue(() => this.write());
		}, this.options.delayMs ?? 200);
	}

	private async rescan() {
		const scan = await scanWorkspace(this.options.roots);
		const index = new ApexIndex(scan.model);
		for (const file of scan.apexFiles) {
			const text = await this.readText(file);
			if (text !== undefined) index.update(file, text);
		}
		for (const [file, text] of this.open) index.update(file, text);
		this.model = scan.model;
		this.index = index;
		this.lwcFiles = new Set(scan.lwcFiles);
		await this.write();
	}

	private hasProjectBelow(folder: string): boolean {
		return this.model.projects.some(({ root }) => isInside(root, folder));
	}

	/** Known files inside a folder. Editors report a deleted folder only once. */
	private knownBelow(folder: string): string[] {
		// Files have their own events, and this is a scan over every known path.
		if (/\.\w+$/.test(folder)) return [];
		return [...this.index.paths(), ...this.lwcFiles].filter((file) =>
			isInside(file, folder),
		);
	}

	private async refresh(file: string) {
		for (const known of this.knownBelow(file)) await this.refresh(known);
		const exists = await fs.stat(file).then(
			(stat) => stat.isFile(),
			() => false,
		);
		if (isApexFile(file)) {
			const text = exists ? await this.readText(file) : this.open.get(file);
			if (text === undefined) this.index.remove(file);
			else this.index.update(file, text);
		} else if (isLwcFile(file)) {
			if (exists) this.lwcFiles.add(file);
			else this.lwcFiles.delete(file);
		}
		this.schedule();
	}

	private async write() {
		const texts = new Map<string, string>();
		// Only files with LWC-facing methods are read, through the generator.
		const wanted = new Set<string>();
		const input = {
			model: this.model,
			index: this.index,
			lwcFiles: [...this.lwcFiles].sort(),
			readText: (file: string) => {
				wanted.add(file);
				return texts.get(file) ?? "";
			},
		};
		for (const project of this.model.projects) generateTypings(input, project);
		for (const file of wanted)
			texts.set(file, (await this.readText(file)) ?? "");

		let modulesChanged = false;
		for (const project of this.model.projects) {
			const files = generateTypings(input, project);
			if (await this.writeProject(project.root, files)) modulesChanged = true;
		}
		if (modulesChanged) this.options.onModulesChanged();
	}

	private async writeProject(
		root: string,
		files: ReadonlyArray<GeneratedFile>,
	): Promise<boolean> {
		const out = `${root}/${OUTPUT_DIRECTORY}`;
		// The project may be gone; writing would bring its folder back.
		const manifest = `${root}/sfdx-project.json`;
		if (!(await fs.stat(manifest).catch(() => undefined))) return false;
		// A committed link could redirect our writes and deletions elsewhere.
		for (const directory of [out, `${out}/types`, `${out}/types/apex`]) {
			const existing = await fs.lstat(directory).catch(() => undefined);
			if (existing && !existing.isDirectory()) return false;
		}
		let changed = await this.writeFile(`${out}/.gitignore`, "*\n");
		for (const file of files)
			changed = (await this.writeFile(file.path, file.content)) || changed;
		const keep = new Set(files.map((file) => path.posix.basename(file.path)));
		const apex = `${out}/types/apex`;
		for (const name of await fs.readdir(apex).catch(() => [] as string[])) {
			if (keep.has(name) || !/\.d\.ts(\.map)?$/.test(name)) continue;
			await fs.rm(`${apex}/${name}`, { force: true });
			this.written.delete(`${apex}/${name}`);
			changed = true;
		}
		return changed;
	}

	/** Returns true when the file did not exist or is the module map. */
	private async writeFile(file: string, content: string): Promise<boolean> {
		if (this.written.get(file) === content) return false;
		const before = await fs.readFile(file, "utf8").catch(() => undefined);
		this.written.set(file, content);
		if (before === content) return false;
		await fs.mkdir(path.posix.dirname(file), { recursive: true });
		const temporary = `${file}.${randomUUID()}.tmp`;
		await fs.writeFile(temporary, content);
		await fs.rename(temporary, file);
		return before === undefined || file.endsWith("/tsconfig.json");
	}
}
