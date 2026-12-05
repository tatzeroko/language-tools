import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The part of TypeScript 7.0's API used here. It is marked unstable. */
export type NativeApi = {
	parseConfigFile(file: string): Promise<{ options: Record<string, unknown> }>;
	updateSnapshot(params: object): Promise<NativeSnapshot>;
	close(): Promise<void>;
};

type NativeSnapshot = { getProject(file: string): NativeProject | undefined };

export type NativeProject = {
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

export type NativeSymbol = {
	readonly name: string;
	readonly declarations: ReadonlyArray<{
		readonly path: string;
		resolve(): Promise<
			{ readonly pos: number; getStart(): number } | undefined
		>;
	}>;
};

/**
 * File system callbacks the compiler asks before its own file system. An
 * undefined answer lets the compiler use the disk.
 */
export type NativeFileSystem = {
	readonly readFile: (file: string) => string | undefined;
	readonly fileExists: (file: string) => boolean | undefined;
	readonly directoryExists: (folder: string) => boolean | undefined;
	readonly getAccessibleEntries: (
		folder: string,
	) => { files: string[]; directories: string[] } | undefined;
	readonly realpath: (file: string) => string | undefined;
};

type NativeApiConstructor = new (options: {
	readonly cwd: string;
	readonly fs: NativeFileSystem;
}) => NativeApi & { createSnapshot?: unknown };

/** Location of the asynchronous API inside a TypeScript 7.0 package. */
const API_ENTRY = "dist/api/async/api.js";

/**
 * Starts TypeScript 7's API from the package in `typescriptFolder`. Undefined
 * when the package has no such API, or a version whose API differs from the
 * one this overlay was written against.
 */
export const createNativeApi = async (
	typescriptFolder: string,
	cwd: string,
	fileSystem: NativeFileSystem,
): Promise<NativeApi | undefined> => {
	const entry = `${typescriptFolder}/${API_ENTRY}`;
	if (!existsSync(entry)) {
		return undefined;
	}

	const { API } = (await import(pathToFileURL(entry).href)) as {
		API: NativeApiConstructor;
	};
	const api = new API({ cwd, fs: fileSystem });

	// Later versions changed this API; their answers are not trusted yet.
	if (typeof api.updateSnapshot !== "function" || api.createSnapshot) {
		await api.close();
		return undefined;
	}

	return api;
};
