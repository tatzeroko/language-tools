/**
 * State whose lifetime the host decides, and decoration of objects the host
 * owns. The host loads this module once, calls `init` once per project, and
 * gives every project the same file host.
 *
 * The types below stand in for an external plugin API so that the example is
 * self-contained.
 */

export type FileHost = {
	readFile(path: string, encoding?: string): string | undefined;
};

export type Project = { readonly name: string; reload(): void };

export type PluginInfo = {
	readonly project: Project;
	/** The same object for every project. */
	readonly fileHost: FileHost;
};

/** Generated files kept in memory; a stand-in for a store in its own module. */
type MemoryFiles = {
	readonly replace: (files: ReadonlyMap<string, string>) => void;
	readonly read: (path: string) => string | undefined;
};

const createMemoryFiles = (): MemoryFiles => {
	let files: ReadonlyMap<string, string> = new Map();

	return {
		replace: (nextFiles) => {
			files = nextFiles;
		},
		read: (path) => files.get(path),
	};
};

/*
 * Shared by every project for the life of the process: the host loads this
 * module once and shares one file host, so the files it serves and the record
 * of decorated hosts must be shared too. Built with ordinary factories, so
 * tests can still create fresh ones.
 */
const memoryFiles = createMemoryFiles();
const decoratedHosts = new WeakSet<FileHost>();

/** Called by the host once per project. */
export function init() {
	// Per project: each call of `init` has its own.
	let project: Project | undefined;

	const create = (info: PluginInfo): void => {
		decorateFileHost(info.fileHost, memoryFiles, decoratedHosts);
		project = info.project;
	};

	const onConfigurationChanged = (files: ReadonlyMap<string, string>) => {
		memoryFiles.replace(files);
		project?.reload();
	};

	return { create, onConfigurationChanged };
}

/**
 * Serves in-memory files through the host; every other path is left to it.
 * Decorates each host once, however many projects share it.
 */
const decorateFileHost = (
	host: FileHost,
	files: MemoryFiles,
	decoratedHosts: WeakSet<FileHost>,
): void => {
	if (decoratedHosts.has(host)) {
		return;
	}
	decoratedHosts.add(host);

	// Keep the receiver, and forward the arguments this wrapper does not use.
	const readFile = host.readFile.bind(host);
	host.readFile = (path, ...rest) =>
		isInMemory(path) ? files.read(path) : readFile(path, ...rest);
};

const isInMemory = (path: string): boolean => path.includes("/.generated/");
