/**
 * Sends `projectsUpdatedInBackground` for the open files, as tsserver does
 * after changes it notices itself. The method is internal to tsserver (present
 * in TypeScript 5.9 and 6.0), hence the checks: where it is missing or fails,
 * declarations are still applied and editors refresh on the next edit, as
 * before. Returns whether the editor was told.
 */
export function notifyEditor(service: unknown): boolean {
	const internal = service as
		| { sendProjectsUpdatedInBackgroundEvent?: unknown }
		| undefined;
	if (typeof internal?.sendProjectsUpdatedInBackgroundEvent !== "function") {
		return false;
	}

	try {
		internal.sendProjectsUpdatedInBackgroundEvent();
		return true;
	} catch {
		return false;
	}
}
