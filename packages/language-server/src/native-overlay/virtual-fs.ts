import { VIRTUAL_FOLDER } from "@tatzeroko/core";
import type { NativeFileSystem } from "./native-api";
import type { OverlayState } from "./types";

/** Where the Salesforce extensions write their own Apex module stubs. */
const SFDX_APEX_STUBS_FOLDER = "/.sfdx/typings/lwc/apex";

type VirtualFileSystemOptions = {
	readonly state: OverlayState;
	readonly projectRoot: string;
	readonly configFile: string;
	/**
	 * Text served in place of the config file. Undefined until the session has
	 * read the user's own config, which it then reads from disk.
	 */
	readonly getConfigOverlay: () => string | undefined;
	readonly openText: (file: string) => string | undefined;
};

const isVirtual = (file: string) => file.includes(VIRTUAL_FOLDER);

/**
 * File system callbacks for one compiler session. They serve the virtual
 * declarations, unsaved editor text and the config overlay, and hide the
 * Salesforce extensions' Apex stubs. Everything else is left to the disk.
 *
 * Virtual files are read from `state` on every call, so new declarations need
 * no new session.
 */
export const createVirtualFileSystem = ({
	state,
	projectRoot,
	configFile,
	getConfigOverlay,
	openText,
}: VirtualFileSystemOptions): NativeFileSystem => {
	const hiddenFolder = `${projectRoot}${SFDX_APEX_STUBS_FOLDER}`;

	return {
		readFile: (file) => {
			if (file === configFile) {
				return getConfigOverlay();
			}
			return state.virtualFiles.get(file) ?? openText(file);
		},

		fileExists: (file) => {
			if (isVirtual(file)) {
				return state.virtualFiles.has(file);
			}
			if (file.startsWith(hiddenFolder)) {
				return false;
			}
			return undefined;
		},

		directoryExists: (folder) => {
			const prefix = `${folder}/`;
			if (!isVirtual(prefix)) {
				return undefined;
			}
			for (const file of state.virtualFiles.keys()) {
				if (file.startsWith(prefix)) {
					return true;
				}
			}
			return false;
		},

		// An ambient declaration beats any path, so the sfdx stubs must go.
		getAccessibleEntries: (folder) => {
			if (folder.startsWith(hiddenFolder)) {
				return { files: [], directories: [] };
			}
			return undefined;
		},

		realpath: (file) => (isVirtual(file) ? file : undefined),
	};
};
