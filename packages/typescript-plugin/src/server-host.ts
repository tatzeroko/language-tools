import type * as ts from "typescript/lib/tsserverlibrary";
import { isVirtual, type VirtualFiles } from "./virtual-files";

/** Serves virtual files through tsserver's host. */
export type VirtualFileHost = {
	/**
	 * Makes a host serve virtual paths from memory; every other path is left to
	 * the host. A host is decorated once, however many projects ask.
	 */
	readonly decorateServerHost: (host: ts.server.ServerHost) => void;
	/** Tells everything watching a virtual file that it changed. */
	readonly notifyWatchers: (
		path: string,
		kind: ts.FileWatcherEventKind,
	) => void;
};

/**
 * Creates the adapter that owns the set of decorated hosts and the watchers of
 * virtual files. One instance serves the whole process, because every project
 * shares the project service's host.
 */
export const createVirtualFileHost = (
	virtualFiles: VirtualFiles,
): VirtualFileHost => {
	const decoratedHosts = new WeakSet<ts.server.ServerHost>();
	const watchersByPath = new Map<string, Set<ts.FileWatcherCallback>>();

	const watchVirtualFile = (
		path: string,
		callback: ts.FileWatcherCallback,
	): ts.FileWatcher => {
		const watchers = watchersByPath.get(path) ?? new Set();
		watchersByPath.set(path, watchers);
		watchers.add(callback);

		return {
			close: () => {
				watchers.delete(callback);
				if (watchers.size === 0) {
					watchersByPath.delete(path);
				}
			},
		};
	};

	const decorateServerHost = (host: ts.server.ServerHost): void => {
		if (decoratedHosts.has(host)) {
			return;
		}
		decoratedHosts.add(host);

		const fileExists = host.fileExists.bind(host);
		const directoryExists = host.directoryExists.bind(host);
		const readFile = host.readFile.bind(host);
		const watchFile = host.watchFile.bind(host);
		const getFileSize = host.getFileSize?.bind(host);
		const getModifiedTime = host.getModifiedTime?.bind(host);

		host.fileExists = (path) =>
			isVirtual(path) ? virtualFiles.fileExists(path) : fileExists(path);

		host.directoryExists = (path) =>
			isVirtual(`${path}/`)
				? virtualFiles.folderExists(path.replace(/\/$/, ""))
				: directoryExists(path);

		host.readFile = (path, encoding) =>
			isVirtual(path) ? virtualFiles.readFile(path) : readFile(path, encoding);

		host.watchFile = (path, callback, ...rest) =>
			isVirtual(path)
				? watchVirtualFile(path, callback)
				: watchFile(path, callback, ...rest);

		if (getFileSize) {
			host.getFileSize = (path) =>
				isVirtual(path)
					? (virtualFiles.readFile(path)?.length ?? 0)
					: getFileSize(path);
		}

		if (getModifiedTime) {
			host.getModifiedTime = (path) =>
				isVirtual(path) ? virtualFiles.lastModified() : getModifiedTime(path);
		}
	};

	return {
		decorateServerHost,

		notifyWatchers: (path, kind) => {
			for (const callback of watchersByPath.get(path) ?? []) {
				callback(path, kind);
			}
		},
	};
};
