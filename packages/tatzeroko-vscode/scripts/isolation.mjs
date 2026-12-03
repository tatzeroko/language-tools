// biome-ignore-all lint/style/useNamingConvention: environment variable names
// The check every launch of a test copy of VS Code goes through, in this
// package's tests and in experiments/release-compare: it is refused unless it
// is the downloaded copy, with its own profile, extensions and home, and an
// environment that names nothing of the user's own VS Code.
import os from "node:os";
import path from "node:path";

export class IsolationError extends Error {}

export const isInside = (child, parent) => {
	const relative = path.relative(parent, child);
	return (
		relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
	);
};

const VSCODE_VARIABLE = /^(VSCODE_|ELECTRON_)/;

/** Where VS Code keeps a user's own profile and extensions, on every platform. */
function userLocations() {
	const home = os.homedir();
	const appData = process.env.APPDATA ?? path.join(home, "AppData", "Roaming");
	return [
		home,
		path.join(home, ".vscode"),
		path.join(home, ".vscode-shared"),
		path.join(home, "Library", "Application Support", "Code"),
		path.join(home, ".config", "Code"),
		path.join(appData, "Code"),
	];
}

/** Values of `--name=value` or `--name value` arguments. */
function argumentValues(args, name) {
	const out = [];
	for (const [i, arg] of args.entries()) {
		if (arg === `--${name}`) {
			out.push(args[i + 1]);
		} else if (arg.startsWith(`--${name}=`)) {
			out.push(arg.slice(name.length + 3));
		}
	}
	return out;
}

/**
 * Throws unless a launch is isolated: the executable is in `cacheRoot`
 * (where the test copy was downloaded), there is exactly one profile and one
 * extensions folder, those and the home and config folders are inside one of
 * `roots` (folders made for the run), nothing VS Code set in a parent process
 * is passed on, and no path names the user's own VS Code locations.
 */
export function assertIsolated({ executable, cacheRoot, args, env, roots }) {
	const problems = [];
	const inRoots = (value) =>
		Boolean(value) && roots.some((root) => isInside(path.resolve(value), root));
	for (const root of roots) {
		const resolved = path.resolve(root);
		for (const location of userLocations()) {
			if (
				resolved === location ||
				(location !== os.homedir() && isInside(resolved, location))
			) {
				problems.push(`root ${root} is the user's own ${location}`);
			}
		}
	}
	if (!isInside(executable, cacheRoot)) {
		problems.push(`executable outside ${cacheRoot}: ${executable}`);
	}
	for (const name of ["user-data-dir", "extensions-dir"]) {
		const values = argumentValues(args, name);
		if (values.length !== 1) {
			problems.push(`--${name} given ${values.length} times`);
		}
		for (const value of values) {
			if (!inRoots(value)) {
				problems.push(`--${name} outside the run's root: ${value}`);
			}
		}
	}
	for (const name of ["HOME", "USERPROFILE", "APPDATA", "XDG_CONFIG_HOME"]) {
		if (!inRoots(env[name])) {
			problems.push(`${name} outside the run's root: ${env[name]}`);
		}
	}
	for (const [name, value] of Object.entries(env)) {
		if (value !== undefined && VSCODE_VARIABLE.test(name)) {
			problems.push(`inherited ${name}`);
		}
	}
	const paths = [
		...argumentValues(args, "user-data-dir"),
		...argumentValues(args, "extensions-dir"),
		...args.filter((arg) => !arg.startsWith("-") && path.isAbsolute(arg)),
	];
	for (const value of paths) {
		if (inRoots(value)) {
			continue;
		}
		const resolved = path.resolve(value);
		for (const location of userLocations()) {
			if (resolved === location || isInside(resolved, location)) {
				problems.push(`${value} is in the user's own ${location}`);
			}
		}
	}
	if (problems.length > 0) {
		throw new IsolationError(
			`Refusing to start VS Code without isolation:\n  ${problems.join("\n  ")}`,
		);
	}
}

/**
 * The parent's environment without what VS Code set in it, with home and
 * config folders under `home`.
 */
export function isolatedEnv(home, extra = {}) {
	const env = {};
	for (const [name, value] of Object.entries(process.env)) {
		if (!VSCODE_VARIABLE.test(name)) {
			env[name] = value;
		}
	}
	return {
		...env,
		HOME: home,
		USERPROFILE: home,
		APPDATA: path.join(home, "AppData", "Roaming"),
		LOCALAPPDATA: path.join(home, "AppData", "Local"),
		XDG_CONFIG_HOME: path.join(home, ".config"),
		XDG_DATA_HOME: path.join(home, ".local", "share"),
		XDG_CACHE_HOME: path.join(home, ".cache"),
		...extra,
	};
}
