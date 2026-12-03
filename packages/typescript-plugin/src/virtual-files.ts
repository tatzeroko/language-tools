import type * as ts from "typescript/lib/tsserverlibrary";

/** Must match VIRTUAL_FOLDER in @tatzeroko/core. */
const VIRTUAL_FOLDER = "/.tatzeroko-virtual/";

export type ProjectTypings = {
	readonly root: string;
	readonly modules: Readonly<Record<string, string>>;
	readonly files: Readonly<Record<string, string>>;
};

type Project = {
	readonly root: string;
	readonly modules: ReadonlyMap<string, string>;
};

/**
 * Declarations held in memory. One store serves the whole tsserver process,
 * because tsserver creates the plugin once per project but shares its host.
 */
export class VirtualFiles {
	private files = new Map<string, string>();
	private folders = new Set<string>();
	/** Deepest roots first. */
	private projects: Project[] = [];
	private readonly watchers = new Map<string, Set<ts.FileWatcherCallback>>();
	private readonly patched = new WeakSet<ts.server.ServerHost>();
	private modifiedAt = new Date();

	/** Makes the host serve virtual paths. Every other path is untouched. */
	attach(host: ts.server.ServerHost) {
		if (this.patched.has(host)) return;
		this.patched.add(host);
		const fileExists = host.fileExists.bind(host);
		const directoryExists = host.directoryExists.bind(host);
		const readFile = host.readFile.bind(host);
		const watchFile = host.watchFile.bind(host);
		const getFileSize = host.getFileSize?.bind(host);
		const getModifiedTime = host.getModifiedTime?.bind(host);
		host.fileExists = (path) =>
			isVirtual(path) ? this.files.has(path) : fileExists(path);
		// TypeScript does not look for files in a folder that does not exist.
		host.directoryExists = (path) =>
			isVirtual(`${path}/`)
				? this.folders.has(path.replace(/\/$/, ""))
				: directoryExists(path);
		host.readFile = (path, encoding) =>
			isVirtual(path) ? this.files.get(path) : readFile(path, encoding);
		host.watchFile = (path, callback, ...rest) =>
			isVirtual(path)
				? this.watch(path, callback)
				: watchFile(path, callback, ...rest);
		if (getFileSize)
			host.getFileSize = (path) =>
				isVirtual(path)
					? (this.files.get(path)?.length ?? 0)
					: getFileSize(path);
		if (getModifiedTime)
			host.getModifiedTime = (path) =>
				isVirtual(path) ? this.modifiedAt : getModifiedTime(path);
	}

	/** Returns the changed files, and whether modules need to be resolved again. */
	replace(projects: ReadonlyArray<ProjectTypings>) {
		const files = new Map<string, string>();
		for (const project of projects)
			for (const [path, content] of Object.entries(project.files))
				if (isVirtual(path)) files.set(path, content);
		// Labels and the like come as one file; each module re-exports from it.
		for (const project of projects)
			for (const path of Object.values(project.modules)) {
				const stub = files.has(path) ? undefined : namedStub(path);
				if (stub !== undefined) files.set(path, stub);
			}
		const changed = [...files].flatMap(([path, content]) => {
			const before = this.files.get(path);
			return before !== undefined && before !== content ? [path] : [];
		});
		const modules = moduleState(this.projects);
		this.projects = projects
			.map(({ root, modules }) => ({
				root,
				modules: new Map(Object.entries(modules)),
			}))
			.sort((a, b) => b.root.length - a.root.length);
		this.files = files;
		this.folders = new Set(
			[...files.keys()].flatMap((path) => virtualFolders(path)),
		);
		this.modifiedAt = new Date();
		return { changed, modulesChanged: modules !== moduleState(this.projects) };
	}

	notify(path: string, kind: ts.FileWatcherEventKind) {
		for (const callback of this.watchers.get(path) ?? []) callback(path, kind);
	}

	resolve(module: string, containingFile: string): string | undefined {
		return this.projectOf(containingFile)?.modules.get(module);
	}

	/**
	 * Where a module's one-line stub leads: its declaration in the shared file,
	 * which has a source map.
	 */
	namedDeclaration(
		stub: string,
	): { fileName: string; start: number; length: number } | undefined {
		const name = /\/named\/([\w$]+)\.d\.ts$/.exec(stub)?.[1];
		if (name === undefined) return undefined;
		const fileName = stub.replace(/named\/[\w$]+\.d\.ts$/, "named.d.ts");
		const text = this.files.get(fileName);
		const at = text?.indexOf(`export declare const ${name}:`) ?? -1;
		if (at < 0) return undefined;
		const start = at + "export declare const ".length;
		return { fileName, start, length: name.length };
	}

	/** Modules declared for a file's project. */
	modulesOf(file: string): Iterable<string> {
		return this.projectOf(file)?.modules.keys() ?? [];
	}

	/** Whether a file's project has generated declarations for a module prefix. */
	declares(file: string, prefix: string): boolean {
		const modules = this.projectOf(file)?.modules;
		if (!modules) return false;
		for (const module of modules.keys())
			if (module.startsWith(prefix)) return true;
		return false;
	}

	/** Whether a file belongs to a project with generated declarations. */
	covers(file: string): boolean {
		return this.projectOf(file) !== undefined;
	}

	private projectOf(file: string): Project | undefined {
		const path = file.replace(/\\/g, "/");
		return this.projects.find(({ root }) => path.startsWith(`${root}/`));
	}

	private watch(
		path: string,
		callback: ts.FileWatcherCallback,
	): ts.FileWatcher {
		const set = this.watchers.get(path) ?? new Set();
		this.watchers.set(path, set);
		set.add(callback);
		return {
			close: () => {
				set.delete(callback);
				if (set.size === 0) this.watchers.delete(path);
			},
		};
	}
}

/** Every virtual folder above a file, the outermost being VIRTUAL_FOLDER. */
function virtualFolders(path: string): string[] {
	const out: string[] = [];
	const top = path.indexOf(VIRTUAL_FOLDER) + VIRTUAL_FOLDER.length - 1;
	for (
		let i = path.lastIndexOf("/");
		i >= top;
		i = path.lastIndexOf("/", i - 1)
	)
		out.push(path.slice(0, i));
	return out;
}

/** Whether a file declares a single Apex method. */
export const isVirtualMethod = (path: string) =>
	path.includes(`${VIRTUAL_FOLDER}apex/`);

const isVirtual = (path: string) => path.includes(VIRTUAL_FOLDER);

const moduleState = (projects: ReadonlyArray<Project>) =>
	JSON.stringify(projects.map(({ root, modules }) => [root, ...modules]));

/** Must match namedStub in @tatzeroko/core. */
function namedStub(path: string): string | undefined {
	const match = /\/\.tatzeroko-virtual\/named\/([\w$]+)\.d\.ts$/.exec(path);
	return match
		? `export { ${match[1]} as default } from "../named";\n`
		: undefined;
}
