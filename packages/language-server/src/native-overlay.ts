import { existsSync, readFileSync, realpathSync } from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import {
	expandTypings,
	normalizePath,
	originalPosition,
	type ProjectTypings,
	VIRTUAL_FOLDER,
} from "@tatzeroko/core";

/** The part of TypeScript 7.0's API used here. It is marked unstable. */
type NativeApi = {
	parseConfigFile(file: string): Promise<{ options: Record<string, unknown> }>;
	updateSnapshot(params: object): Promise<NativeSnapshot>;
	close(): Promise<void>;
};

type NativeSnapshot = { getProject(file: string): NativeProject | undefined };

type NativeProject = {
	readonly program: {
		getSemanticDiagnostics(file: string): Promise<
			ReadonlyArray<{
				code: number;
				pos: number;
				end: number;
				text: string;
				category: number;
			}>
		>;
	};
	readonly checker: {
		getSymbolAtPosition(
			file: string,
			position: number,
		): Promise<NativeSymbol | undefined>;
		getTypeAtPosition(
			file: string,
			position: number,
		): Promise<object | undefined>;
		typeToString(type: object): Promise<string>;
	};
};

type NativeSymbol = {
	readonly name: string;
	readonly declarations: ReadonlyArray<{
		readonly path: string;
		resolve(): Promise<
			{ readonly pos: number; getStart(): number } | undefined
		>;
	}>;
};

export type OverlayDiagnostic = {
	readonly code: number;
	readonly start: number;
	readonly end: number;
	readonly message: string;
	readonly severity: "error" | "warning";
};

export type OverlayHover = {
	readonly name: string;
	readonly type: string;
	readonly definition?: {
		readonly file: string;
		readonly line: number;
		readonly column: number;
		readonly length: number;
	};
};

export type OverlayOptions = {
	/** Folder of a TypeScript 7.0 package. */
	readonly typescript: string;
	/** Unsaved text of a file, if an editor has any. */
	readonly openText: (file: string) => string | undefined;
	readonly log?: (message: string) => void;
	readonly idleMs?: number;
	readonly timeoutMs?: number;
};

type Session = { readonly api: NativeApi; readonly config: string };

/**
 * Type-checks scripts with TypeScript 7 as if the declarations existed, through
 * its file system callbacks. Nothing is written. Every answer is optional: on
 * any problem the overlay returns undefined and the editor's own answer stands.
 */
export class NativeOverlay {
	private files = new Map<string, string>();
	private projects: ReadonlyArray<ProjectTypings> = [];
	private readonly sessions = new Map<string, Session>();
	private readonly changed = new Set<string>();
	private stale = true;
	private queue: Promise<unknown> = Promise.resolve();
	private idle?: ReturnType<typeof setTimeout>;
	private failures = 0;
	private disposed = false;

	constructor(private readonly options: OverlayOptions) {}

	setTypings(projects: ReadonlyArray<ProjectTypings>) {
		this.projects = [...projects].sort((a, b) => b.root.length - a.root.length);
		this.files = new Map(
			projects.flatMap((p) => Object.entries(expandTypings(p).files)),
		);
		this.stale = true;
	}

	documentChanged(file: string) {
		this.changed.add(normalizePath(file));
	}

	/** Semantic errors of a script, or undefined when not known. */
	diagnostics(
		file: string,
	): Promise<ReadonlyArray<OverlayDiagnostic> | undefined> {
		return this.ask(file, async (project, name) =>
			(await project.program.getSemanticDiagnostics(name)).map((d) => ({
				code: d.code,
				start: d.pos,
				end: d.end,
				message: d.text,
				severity: d.category === 0 ? ("warning" as const) : ("error" as const),
			})),
		);
	}

	/** Type at an offset, and the Apex or field declaration it comes from. */
	hover(file: string, offset: number): Promise<OverlayHover | undefined> {
		return this.ask(file, async (project, name) => {
			const [symbol, type] = [
				await project.checker.getSymbolAtPosition(name, offset),
				await project.checker.getTypeAtPosition(name, offset),
			];
			if (!symbol || !type) return undefined;
			const definition = await this.definitionOf(symbol);
			return {
				name: symbol.name,
				type: await project.checker.typeToString(type),
				...(definition ? { definition } : {}),
			};
		});
	}

	dispose() {
		this.disposed = true;
		clearTimeout(this.idle);
		this.closeAll();
	}

	private async definitionOf(symbol: NativeSymbol) {
		for (const declaration of symbol.declarations) {
			// Paths come back in lower case where the file system ignores case.
			if (!declaration.path.includes(VIRTUAL_FOLDER)) continue;
			const wanted = declaration.path.toLowerCase();
			const file = [...this.files.keys()].find(
				(f) => f.toLowerCase() === wanted || real(f).toLowerCase() === wanted,
			);
			const text = file && this.files.get(file);
			const map = file && this.files.get(`${file}.map`);
			const node = await declaration.resolve();
			if (!file || !text || !map || !node) continue;
			const before = text.slice(0, node.getStart());
			const original = originalPosition(
				map,
				before.split("\n").length - 1,
				before.length - before.lastIndexOf("\n") - 1,
			);
			if (!original) continue;
			return {
				file: path.posix.normalize(
					`${path.posix.dirname(file)}/${original.source}`,
				),
				line: original.line,
				column: original.column,
				length: symbol.name.length,
			};
		}
		return undefined;
	}

	/** Runs one question at a time, and gives up rather than block an editor. */
	private ask<T>(
		file: string,
		question: (project: NativeProject, file: string) => Promise<T | undefined>,
	): Promise<T | undefined> {
		const run = async () => {
			// Three failures in a row mean it will not work in this session.
			if (this.disposed || this.failures >= 3) return undefined;
			const script = normalizePath(file);
			const typings = this.projects.find(({ root }) =>
				script.startsWith(`${root}/`),
			);
			const config = typings && findConfig(script, typings.root);
			if (!typings || !config) return undefined;
			try {
				const answer = await withTimeout(
					this.project(config, typings).then(
						(project) => project && question(project, script),
					),
					this.options.timeoutMs ?? 10000,
				);
				this.failures = 0;
				return answer;
			} catch (error) {
				this.failures++;
				this.options.log?.(`[tatzeroko] TypeScript 7: ${String(error)}`);
				this.closeAll();
				return undefined;
			} finally {
				this.restartIdleTimer();
			}
		};
		const result = this.queue.then(run, run);
		this.queue = result.catch(() => undefined);
		return result;
	}

	private async project(
		config: string,
		typings: ProjectTypings,
	): Promise<NativeProject | undefined> {
		let session = this.sessions.get(config);
		const isNew = session === undefined;
		if (!session) {
			session = await this.start(config, typings);
			if (!session) return undefined;
			this.sessions.set(config, session);
		}
		const invalidateAll = isNew || this.stale;
		if (invalidateAll) {
			// Other sessions are stale too, and cheap to start again.
			for (const [other, { api }] of this.sessions)
				if (other !== config) {
					this.sessions.delete(other);
					void api.close().catch(() => undefined);
				}
		}
		const snapshot = await session.api.updateSnapshot({
			...(isNew ? { openProjects: [config] } : {}),
			fileChanges: invalidateAll
				? { invalidateAll: true }
				: { changed: [...this.changed] },
		});
		this.stale = false;
		this.changed.clear();
		return snapshot.getProject(config);
	}

	private async start(
		config: string,
		typings: ProjectTypings,
	): Promise<Session | undefined> {
		const entry = `${this.options.typescript}/dist/api/async/api.js`;
		if (!existsSync(entry)) return undefined;
		const { API } = (await import(pathToFileURL(entry).href)) as {
			API: new (options: object) => NativeApi & { createSnapshot?: unknown };
		};
		let overlay: string | undefined;
		const hidden = `${typings.root}/.sfdx/typings/lwc/apex`;
		const api = new API({
			cwd: typings.root,
			fs: {
				readFile: (file: string) =>
					file === config
						? overlay
						: (this.files.get(file) ?? this.options.openText(file)),
				fileExists: (file: string) =>
					file.includes(VIRTUAL_FOLDER)
						? this.files.has(file)
						: file.startsWith(hidden)
							? false
							: undefined,
				directoryExists: (folder: string) =>
					`${folder}/`.includes(VIRTUAL_FOLDER)
						? [...this.files.keys()].some((f) => f.startsWith(`${folder}/`))
						: undefined,
				// An ambient declaration beats any path, so the sfdx stubs must go.
				getAccessibleEntries: (folder: string) =>
					folder.startsWith(hidden)
						? { files: [], directories: [] }
						: undefined,
				realpath: (file: string) =>
					file.includes(VIRTUAL_FOLDER) ? file : undefined,
			},
		});
		// Later versions changed this API; their answers are not trusted yet.
		if (typeof api.updateSnapshot !== "function" || api.createSnapshot) {
			await api.close();
			return undefined;
		}
		const { options } = await api.parseConfigFile(config);
		const raw = parseJsonc(readFileSync(config, "utf8"));
		if (!raw) {
			await api.close();
			return undefined;
		}
		const compilerOptions = (raw.compilerOptions ?? {}) as object;
		overlay = JSON.stringify({
			...raw,
			compilerOptions: {
				...compilerOptions,
				paths: {
					...Object.fromEntries(
						Object.entries(typings.modules).map(([name, file]) => [
							name,
							[file],
						]),
					),
					// The user's own mapping wins, as it does in the editor.
					...((options.paths ?? {}) as object),
				},
			},
		});
		return { api, config };
	}

	private restartIdleTimer() {
		clearTimeout(this.idle);
		if (this.disposed) return;
		this.idle = setTimeout(
			() => this.closeAll(),
			this.options.idleMs ?? 300000,
		);
		this.idle.unref?.();
	}

	private closeAll() {
		for (const { api } of this.sessions.values())
			void api.close().catch(() => undefined);
		this.sessions.clear();
		this.stale = true;
	}
}

/** Nearest jsconfig or tsconfig at or below the project root. */
function findConfig(file: string, root: string): string | undefined {
	for (
		let folder = path.posix.dirname(file);
		folder.length >= root.length;
		folder = path.posix.dirname(folder)
	)
		for (const name of ["tsconfig.json", "jsconfig.json"])
			if (existsSync(`${folder}/${name}`)) return `${folder}/${name}`;
	return undefined;
}

function parseJsonc(text: string): Record<string, unknown> | undefined {
	const plain = text.replace(
		/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
		(_, string: string | undefined) => string ?? "",
	);
	try {
		const value: unknown = JSON.parse(plain.replace(/,(\s*[}\]])/g, "$1"));
		return typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

/** Resolves links in the part of a virtual path that does exist. */
function real(file: string): string {
	const at = file.indexOf(VIRTUAL_FOLDER);
	try {
		return normalizePath(realpathSync(file.slice(0, at))) + file.slice(at);
	} catch {
		return file;
	}
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new Error(`no answer in ${ms} ms`)),
			ms,
		);
		promise.then(resolve, reject).finally(() => clearTimeout(timer));
	});
}
