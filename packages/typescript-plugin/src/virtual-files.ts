/**
 * Marks virtual paths. Must match `VIRTUAL_FOLDER` in `@tatzeroko/core`, which
 * the plugin cannot import at run time: it ships without dependencies.
 */
const VIRTUAL_FOLDER = "/.tatzeroko-virtual/";

/** Declarations of one project, as the client pushes them. */
export type ProjectTypings = {
	readonly root: string;
	/** Module name to the file that declares it. */
	readonly modules: Readonly<Record<string, string>>;
	/** Virtual path to content. */
	readonly files: Readonly<Record<string, string>>;
};

/** Where a named module's stub leads: its declaration in the shared file. */
type NamedDeclaration = {
	readonly fileName: string;
	readonly start: number;
	readonly length: number;
};

/** What a replacement changed, so that tsserver reloads only what it must. */
type DeclarationChanges = {
	/** Virtual files that existed before and now have other content. */
	readonly changedFiles: ReadonlyArray<string>;
	/** Whether any project's module names changed, so imports resolve anew. */
	readonly haveModulesChanged: boolean;
};

/**
 * Declarations held in memory for every project of the tsserver process.
 * Nothing is written to disk.
 */
export type VirtualFiles = {
	/** Replaces every project's declarations at once. */
	readonly replace: (
		projects: ReadonlyArray<ProjectTypings>,
	) => DeclarationChanges;

	readonly readFile: (path: string) => string | undefined;
	readonly fileExists: (path: string) => boolean;
	/** Expects a path without a trailing slash. */
	readonly folderExists: (path: string) => boolean;
	/** When the declarations were last replaced; every virtual file shares it. */
	readonly lastModified: () => Date;

	/** The file declaring a module for the project of `containingFile`. */
	readonly resolveModule: (
		module: string,
		containingFile: string,
	) => string | undefined;
	/** Modules declared for a file's project. */
	readonly modulesOf: (file: string) => Iterable<string>;
	/** Whether a file's project declares any module starting with `prefix`. */
	readonly declaresModulesWithPrefix: (file: string, prefix: string) => boolean;
	/** Whether a file belongs to a project with generated declarations. */
	readonly hasTypingsFor: (file: string) => boolean;
	/** Where a named module's one-line stub leads, for navigation. */
	readonly findNamedDeclaration: (
		stubFile: string,
	) => NamedDeclaration | undefined;
};

type ProjectModules = {
	readonly root: string;
	readonly modules: ReadonlyMap<string, string>;
};

/** A named module's stub file (labels and the like), capturing its export. */
const NAMED_STUB_PATTERN = /\/named\/([\w$]+)\.d\.ts$/;

/** The same stub, only inside a virtual folder. */
const VIRTUAL_NAMED_STUB_PATTERN =
	/\/\.tatzeroko-virtual\/named\/([\w$]+)\.d\.ts$/;

/** The part of a stub's path that the shared `named.d.ts` replaces. */
const NAMED_STUB_SUFFIX_PATTERN = /named\/[\w$]+\.d\.ts$/;

const DECLARATION_PREFIX = "export declare const ";

/**
 * Creates the store. Its state changes only through `replace`, which swaps
 * every project's declarations together.
 */
export const createVirtualFiles = (): VirtualFiles => {
	let files = new Map<string, string>();
	let folders = new Set<string>();
	/** Deepest roots first, so nested projects win. */
	let projects: ReadonlyArray<ProjectModules> = [];
	let modifiedAt = new Date();

	const projectOf = (file: string): ProjectModules | undefined => {
		const path = file.replace(/\\/g, "/");
		return projects.find(({ root }) => path.startsWith(`${root}/`));
	};

	return {
		replace: (typings) => {
			const nextFiles = collectVirtualFiles(typings);
			const changedFiles = findChangedFiles(files, nextFiles);
			const previousModules = moduleSignature(projects);

			projects = toProjectModules(typings);
			files = nextFiles;
			folders = new Set([...nextFiles.keys()].flatMap(virtualFoldersAbove));
			modifiedAt = new Date();

			return {
				changedFiles,
				haveModulesChanged: moduleSignature(projects) !== previousModules,
			};
		},

		readFile: (path) => files.get(path),
		fileExists: (path) => files.has(path),
		folderExists: (path) => folders.has(path),
		lastModified: () => modifiedAt,

		resolveModule: (module, containingFile) =>
			projectOf(containingFile)?.modules.get(module),

		modulesOf: (file) => projectOf(file)?.modules.keys() ?? [],

		declaresModulesWithPrefix: (file, prefix) => {
			const modules = projectOf(file)?.modules;
			if (!modules) {
				return false;
			}

			for (const module of modules.keys()) {
				if (module.startsWith(prefix)) {
					return true;
				}
			}
			return false;
		},

		hasTypingsFor: (file) => projectOf(file) !== undefined,

		findNamedDeclaration: (stubFile) => findNamedDeclaration(files, stubFile),
	};
};

/** Whether a path lies in a virtual folder. */
export const isVirtual = (path: string): boolean =>
	path.includes(VIRTUAL_FOLDER);

/** Whether a file declares a single Apex method. */
export const isVirtualMethod = (path: string): boolean =>
	path.includes(`${VIRTUAL_FOLDER}apex/`);

/**
 * Every project's virtual files, plus a stub for each named module. Labels and
 * the like come as one shared file; each module's stub re-exports from it.
 */
const collectVirtualFiles = (
	projects: ReadonlyArray<ProjectTypings>,
): Map<string, string> => {
	const files = new Map<string, string>();

	for (const project of projects) {
		for (const [path, content] of Object.entries(project.files)) {
			if (isVirtual(path)) {
				files.set(path, content);
			}
		}
	}

	for (const project of projects) {
		for (const path of Object.values(project.modules)) {
			const stub = files.has(path) ? undefined : namedStub(path);
			if (stub !== undefined) {
				files.set(path, stub);
			}
		}
	}

	return files;
};

/** Files present in both sets whose content differs. */
const findChangedFiles = (
	previousFiles: ReadonlyMap<string, string>,
	nextFiles: ReadonlyMap<string, string>,
): string[] => {
	const changedFiles: string[] = [];

	for (const [path, content] of nextFiles) {
		const previousContent = previousFiles.get(path);
		if (previousContent !== undefined && previousContent !== content) {
			changedFiles.push(path);
		}
	}

	return changedFiles;
};

const toProjectModules = (
	projects: ReadonlyArray<ProjectTypings>,
): ProjectModules[] =>
	projects
		.map(({ root, modules }) => ({
			root,
			modules: new Map(Object.entries(modules)),
		}))
		.sort((first, second) => second.root.length - first.root.length);

/** Every project's module names, in one string, to detect any change. */
const moduleSignature = (projects: ReadonlyArray<ProjectModules>): string =>
	JSON.stringify(projects.map(({ root, modules }) => [root, ...modules]));

/**
 * Every virtual folder above a file, the outermost being the virtual folder
 * itself. TypeScript does not look for files in a folder that does not exist.
 */
const virtualFoldersAbove = (path: string): string[] => {
	const folders: string[] = [];
	const outermostEnd = path.indexOf(VIRTUAL_FOLDER) + VIRTUAL_FOLDER.length - 1;

	for (
		let slash = path.lastIndexOf("/");
		slash >= outermostEnd;
		slash = path.lastIndexOf("/", slash - 1)
	) {
		folders.push(path.slice(0, slash));
	}

	return folders;
};

/** The text of a named module's stub. Must match `namedStub` in core. */
const namedStub = (path: string): string | undefined => {
	const match = VIRTUAL_NAMED_STUB_PATTERN.exec(path);
	if (!match) {
		return undefined;
	}

	return `export { ${match[1]} as default } from "../named";\n`;
};

/**
 * Finds a named module's declaration in the shared `named.d.ts`, which has a
 * source map leading to the metadata.
 */
const findNamedDeclaration = (
	files: ReadonlyMap<string, string>,
	stubFile: string,
): NamedDeclaration | undefined => {
	const exportName = NAMED_STUB_PATTERN.exec(stubFile)?.[1];
	if (exportName === undefined) {
		return undefined;
	}

	const fileName = stubFile.replace(NAMED_STUB_SUFFIX_PATTERN, "named.d.ts");
	const declarationStart =
		files.get(fileName)?.indexOf(`${DECLARATION_PREFIX}${exportName}:`) ?? -1;
	if (declarationStart < 0) {
		return undefined;
	}

	return {
		fileName,
		start: declarationStart + DECLARATION_PREFIX.length,
		length: exportName.length,
	};
};
