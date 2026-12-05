import { isRelevantPath, normalizePath } from "@tatzeroko/core";
import { hasProjectBelow, knownFilesBelow, refresh, rescan } from "./indexing";
import { enqueue, schedulePublish } from "./schedule";
import type { WorkspaceContext } from "./types";

const PROJECT_MANIFEST_SUFFIX = "/sfdx-project.json";

const isRelevant = ({ options }: WorkspaceContext, file: string): boolean =>
	options.roots.some((root) => isRelevantPath(root, file));

/**
 * Applies unsaved editor text at once, without queueing, so that requests see
 * it immediately. Declarations follow after the publish delay.
 */
export const documentChanged = (
	context: WorkspaceContext,
	path: string,
	text: string,
): void => {
	const file = normalizePath(path);
	if (!isRelevant(context, file)) {
		return;
	}

	context.state.openDocuments.set(file, text);
	if (context.state.workspace.update(file, text)) {
		schedulePublish(context);
	}
};

/** Returns a closed document to its text on disk. */
export const documentClosed = (
	context: WorkspaceContext,
	path: string,
): void => {
	const file = normalizePath(path);
	if (!context.state.openDocuments.delete(file)) {
		return;
	}

	void enqueue(context, () => refresh(context, file));
};

/**
 * Follows changes on disk. A changed manifest, or a change to a folder that
 * holds a project, rescans everything; other changes refresh file by file.
 */
export const filesChanged = (
	context: WorkspaceContext,
	paths: ReadonlyArray<string>,
): void => {
	const { state } = context;

	const relevantFiles = paths
		.map(normalizePath)
		.filter(
			(file) =>
				isRelevant(context, file) ||
				knownFilesBelow(state, file).length > 0 ||
				hasProjectBelow(state, file),
		);
	if (relevantFiles.length === 0) {
		return;
	}

	void enqueue(context, async () => {
		const haveProjectsChanged = relevantFiles.some(
			(file) =>
				file.endsWith(PROJECT_MANIFEST_SUFFIX) || hasProjectBelow(state, file),
		);

		if (haveProjectsChanged) {
			await rescan(context);
			return;
		}

		for (const file of relevantFiles) {
			await refresh(context, file);
		}
	});
};
