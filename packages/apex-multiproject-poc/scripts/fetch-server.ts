import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

const REPO = "forcedotcom/apex-language-support";
/** Release tags with the SHA-256 digest GitHub publishes for the desktop VSIX. */
const PINNED: Record<string, { version: string; sha256: string }> = {
	"v0.11.85-nightly.20261122": {
		version: "0.11.85",
		sha256: "221a755901a488dd0d38f3791797944bc9094d977867a4845ffcebd3155c8709",
	},
	"v0.11.94-nightly.20261201": {
		version: "0.11.94",
		sha256: "f02a524482068e84a517ccb2e2e6b8e25168785f46c4c32612d8fd57e4817dab",
	},
	"apex-language-server-extension-v0.12.0": {
		version: "0.12.0",
		sha256: "a0ba967c2b1ee26d60ceea6f8eaf48bcf8ae7e3d1c60dc80948917b30024109c",
	},
};
const TAG = process.env.APEX_LS_TAG ?? "v0.11.85-nightly.20261122";
const cacheDir = path.resolve(import.meta.dirname, "..", ".cache", "servers");

/** Downloads a pinned desktop VSIX into the gitignored cache. Returns the extension dir. */
export function fetchServer(): string {
	const pinned = PINNED[TAG];
	if (!pinned) throw new Error(`No pinned digest for ${TAG}`);
	const out = path.join(cacheDir, pinned.version);
	const extension = path.join(out, "extension");
	if (existsSync(path.join(extension, "dist", "server.node.js")))
		return extension;
	mkdirSync(out, { recursive: true });
	const asset = `apex-language-server-extension-${pinned.version}.vsix`;
	execFileSync(
		"gh",
		[
			"release",
			"download",
			TAG,
			"--repo",
			REPO,
			"--clobber",
			"--pattern",
			asset,
			"--dir",
			out,
		],
		{ stdio: "inherit" },
	);
	const vsix = path.join(out, asset);
	const actual = createHash("sha256").update(readFileSync(vsix)).digest("hex");
	if (actual !== pinned.sha256)
		throw new Error(`VSIX hash mismatch: ${actual} != ${pinned.sha256}`);
	execFileSync("unzip", ["-q", "-o", vsix, "-d", out]);
	return extension;
}

if (import.meta.main) {
	console.log(fetchServer());
}
