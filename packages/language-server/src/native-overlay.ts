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

	

	


	


	

	
}

