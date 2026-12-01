import * as path from "node:path";

type Files = {
	fileExists(path: string): boolean;
	readFile(path: string): string | undefined;
};

const APEX = "@salesforce/apex/";
const COMPONENT_EXTENSIONS = [".d.ts", ".ts", ".js"];

/** Looks modules up in the `.tatzeroko` folder of the project owning a file. */
export function createResolver(files: Files) {
	const roots = new Map<string, string | undefined>();
	const components = new Map<string, ReadonlyMap<string, string>>();

	function rootOf(directory: string): string | undefined {
		if (roots.has(directory)) return roots.get(directory);
		const parent = path.posix.dirname(directory);
		const root = files.fileExists(`${directory}/sfdx-project.json`)
			? directory
			: parent === directory
				? undefined
				: rootOf(parent);
		roots.set(directory, root);
		return root;
	}

	function componentsOf(root: string): ReadonlyMap<string, string> {
		const known = components.get(root);
		if (known) return known;
		const out = new Map<string, string>();
		try {
			const base = `${root}/.tatzeroko`;
			const config = JSON.parse(
				files.readFile(`${base}/tsconfig.json`) ?? "{}",
			) as { compilerOptions?: { paths?: Record<string, string[]> } };
			for (const [name, targets] of Object.entries(
				config.compilerOptions?.paths ?? {},
			)) {
				if (name.startsWith(APEX) || !targets[0]) continue;
				out.set(name, path.posix.join(base, targets[0]));
			}
		} catch {
			// Half-written file: the next reload picks it up.
		}
		components.set(root, out);
		return out;
	}

	return {
		clear() {
			roots.clear();
			components.clear();
		},

		/** Whether the project owning this file has generated declarations. */
		hasApex(file: string): boolean {
			const root = rootOf(path.posix.dirname(file));
			return (
				root !== undefined &&
				files.fileExists(`${root}/.tatzeroko/tsconfig.json`)
			);
		},

		resolve(module: string, containingFile: string): string | undefined {
			if (module.startsWith(".")) return undefined;
			const directory = path.posix.dirname(containingFile.replace(/\\/g, "/"));
			const root = rootOf(directory);
			if (root === undefined) return undefined;
			if (module.startsWith(APEX)) {
				const file = `${root}/.tatzeroko/types/apex/${module.slice(APEX.length)}.d.ts`;
				return files.fileExists(file) ? file : undefined;
			}
			const base = componentsOf(root).get(module);
			if (base === undefined) return undefined;
			return COMPONENT_EXTENSIONS.map((extension) => base + extension).find(
				(file) => files.fileExists(file),
			);
		},
	};
}
