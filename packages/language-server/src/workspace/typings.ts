import { generateTypings } from "@tatzeroko/core";
import type { WorkspaceContext } from "./types";

/**
 * Generates declarations for every project and publishes them, unless they
 * are identical to the last published declarations.
 */
export const publishTypings = ({ options, state }: WorkspaceContext): void => {
	if (state.isDisposed) {
		return;
	}

	const { model, apex, lwc, sobjects, named } = state.workspace;
	const projects = model.projects.map((project) =>
		generateTypings({ model, index: apex, lwc, sobjects, named }, project),
	);

	const projectsJson = JSON.stringify(projects);
	if (projectsJson === state.publishedJson) {
		return;
	}

	state.publishedJson = projectsJson;
	state.typings = projects;
	options.onTypings(projects);
};
