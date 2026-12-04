import { SemanticWorkspace } from "@tatzeroko/core";
import { documentChanged, documentClosed, filesChanged } from "./documents";
import { readText, rescan } from "./indexing";
import {
	declaresDependency,
	definitions,
	describeScriptImport,
	references,
	sameProject,
	templateCompletion,
	templateHover,
} from "./queries";
import { enqueue } from "./schedule";
import { createStatus } from "./status";
import type {
	WorkspaceContext,
	WorkspaceService,
	WorkspaceServiceOptions,
} from "./types";
import { publishTypings } from "./typings";

export type { WorkspaceService } from "./types";

/**
 * Creates a service that keeps a semantic workspace in step with files and
 * editors and publishes TypeScript declarations for it. Nothing is indexed
 * until `initialize` is called. Never writes to the workspace.
 *
 * Scans and refreshes run one at a time in a task queue. Unsaved editor text
 * is applied immediately and outranks the file on disk.
 */
export const createWorkspaceService = (
	options: WorkspaceServiceOptions,
): WorkspaceService => {
	const context: WorkspaceContext = {
		options,
		state: {
			workspace: new SemanticWorkspace(),
			openDocuments: new Map(),
			publishedJson: "",
			typings: [],
			queue: Promise.resolve(),
			isDisposed: false,
			isIndexing: false,
		},
	};
	const { state } = context;

	return {
		initialize: () => enqueue(context, () => rescan(context)),

		dispose: () => {
			state.isDisposed = true;
			clearTimeout(state.publishTimer);
		},

		idle: async () => {
			await state.queue;

			if (state.publishTimer) {
				clearTimeout(state.publishTimer);
				state.publishTimer = undefined;
				publishTypings(context);
			}
		},

		documentChanged: (path, text) => documentChanged(context, path, text),
		documentClosed: (path) => documentClosed(context, path),
		filesChanged: (paths) => filesChanged(context, paths),

		definitions: (file, text, offset) => definitions(state, file, text, offset),
		references: (file, text, offset) => references(state, file, text, offset),
		templateCompletion: (file, text, offset) =>
			templateCompletion(state, file, text, offset),
		apexHover: (file, text, offset) =>
			state.workspace.apexHover(file, text, offset),
		templateHover: (file, text, offset) =>
			templateHover(state, file, text, offset),
		signature: (file, text, offset) =>
			describeScriptImport(state, file, text, offset),

		sameProject: (sourceFile, targetFile) =>
			sameProject(state, sourceFile, targetFile),
		declaresDependency: (sourceFile, targetFile) =>
			declaresDependency(state, sourceFile, targetFile),

		openText: (file) => state.openDocuments.get(file),
		readText: (file) => readText(state, file),
		status: () => createStatus(state),
	};
};
