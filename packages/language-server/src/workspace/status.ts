import { isApexFile } from "@tatzeroko/core";
import type { ServiceStatus, WorkspaceContext, WorkspaceState } from "./types";

const BYTES_PER_MEGABYTE = 1048576;

const LWC_PATH_PATTERN = /\/lwc\//;
const OBJECTS_PATH_PATTERN = /\/objects\/|\/sobjects\//;

/** The coarse category a known file is counted under in the status. */
const fileCategoryOf = (file: string): string => {
	if (isApexFile(file)) {
		return "apex";
	}
	if (LWC_PATH_PATTERN.test(file)) {
		return "lwc";
	}
	if (OBJECTS_PATH_PATTERN.test(file)) {
		return "objects";
	}
	return "metadata";
};

const countBy = <T>(
	values: Iterable<T>,
	keyOf: (value: T) => string,
): Record<string, number> => {
	const counts: Record<string, number> = {};
	for (const value of values) {
		const key = keyOf(value);
		counts[key] = (counts[key] ?? 0) + 1;
	}
	return counts;
};

const toMegabytes = (bytes: number) => Math.round(bytes / BYTES_PER_MEGABYTE);

/** Counts, timings and manifest problems, for people diagnosing a problem. */
export const createStatus = (state: WorkspaceState): ServiceStatus => {
	const { model, named } = state.workspace;
	const memory = process.memoryUsage();

	const moduleCount = state.typings.reduce(
		(sum, { modules }) => sum + Object.keys(modules).length,
		0,
	);

	return {
		indexing: state.isIndexing,
		projects: model.projects.length,
		manifests: model.projects.map((project) => ({
			root: project.root,
			namespace: project.namespace,
			packageDirectories: project.units.length,
			problems: project.problems,
		})),
		files: countBy(state.workspace.paths(), fileCategoryOf),
		named: countBy(named.all(), ({ kind }) => kind),
		modules: moduleCount,
		...(state.lastScan ? { lastScan: state.lastScan } : {}),
		memoryMB: {
			heap: toMegabytes(memory.heapUsed),
			rss: toMegabytes(memory.rss),
		},
	};
};

/** Records whether a scan is running and tells the client. */
export const setIndexing = (
	{ options, state }: WorkspaceContext,
	isIndexing: boolean,
): void => {
	state.isIndexing = isIndexing;
	options.onState?.({
		indexing: isIndexing,
		projects: state.workspace.model.projects.length,
	});
};
