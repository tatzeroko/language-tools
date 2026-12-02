// Compares a local VSIX with the one the VS Code Marketplace (and Open VSX, if
// listed there) serves for the same version. Never fails when offline: the
// result says what could not be checked.
//   node verify-vsix.mjs <file.vsix> [--publisher tatzeroko] [--name tatzeroko-vscode] [--version 0.2.0]
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync, inflateRawSync } from "node:zlib";
import { parseArgs } from "./lib/args.mjs";

/** name -> {crc, size} from a zip's central directory (no inflating needed). */
export function zipEntries(buf) {
	let eocd = buf.length - 22;
	while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
	if (eocd < 0) throw new Error("not a zip file");
	const count = buf.readUInt16LE(eocd + 10);
	let at = buf.readUInt32LE(eocd + 16);
	const entries = new Map();
	for (let i = 0; i < count; i++) {
		const nameLength = buf.readUInt16LE(at + 28);
		const extra = buf.readUInt16LE(at + 30);
		const comment = buf.readUInt16LE(at + 32);
		const name = buf.toString("utf8", at + 46, at + 46 + nameLength);
		entries.set(name, {
			crc: buf.readUInt32LE(at + 16),
			size: buf.readUInt32LE(at + 24),
		});
		at += 46 + nameLength + extra + comment;
	}
	return entries;
}

/** Reads one file out of a zip buffer (stored or deflated). */
export function readZipFile(buf, wanted) {
	let eocd = buf.length - 22;
	while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
	const count = buf.readUInt16LE(eocd + 10);
	let at = buf.readUInt32LE(eocd + 16);
	for (let i = 0; i < count; i++) {
		const method = buf.readUInt16LE(at + 10);
		const compressed = buf.readUInt32LE(at + 20);
		const nameLength = buf.readUInt16LE(at + 28);
		const extra = buf.readUInt16LE(at + 30);
		const comment = buf.readUInt16LE(at + 32);
		const offset = buf.readUInt32LE(at + 42);
		const name = buf.toString("utf8", at + 46, at + 46 + nameLength);
		if (name === wanted) {
			const start =
				offset +
				30 +
				buf.readUInt16LE(offset + 26) +
				buf.readUInt16LE(offset + 28);
			const data = buf.subarray(start, start + compressed);
			return method === 0 ? data : inflateRawSync(data);
		}
		at += 46 + nameLength + extra + comment;
	}
	return null;
}

export function compareVsix(a, b) {
	const ea = zipEntries(a);
	const eb = zipEntries(b);
	const onlyLocal = [...ea.keys()].filter((k) => !eb.has(k));
	const onlyRemote = [...eb.keys()].filter((k) => !ea.has(k));
	const differing = [...ea.keys()].filter(
		(k) =>
			eb.has(k) &&
			(ea.get(k).crc !== eb.get(k).crc || ea.get(k).size !== eb.get(k).size),
	);
	return {
		entries: ea.size,
		identicalContents:
			!onlyLocal.length && !onlyRemote.length && !differing.length,
		onlyLocal,
		onlyRemote,
		differing,
	};
}

const sha256 = (b) => createHash("sha256").update(b).digest("hex");

async function fetchBuffer(url) {
	const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
	if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
	let buf = Buffer.from(await res.arrayBuffer());
	if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
	return buf;
}

export async function verifyVsix(
	file,
	{ publisher = "tatzeroko", name = "tatzeroko-vscode", version } = {},
) {
	const local = readFileSync(file);
	const result = {
		file: file.split(/[\\/]/).pop(),
		sha256: sha256(local),
		version,
		sources: {},
	};
	const sources = {
		marketplace: `https://marketplace.visualstudio.com/_apis/public/gallery/publishers/${publisher}/vsextensions/${name}/${version}/vspackage`,
		openVsx: `https://open-vsx.org/api/${publisher}/${name}/${version}/file/${publisher}.${name}-${version}.vsix`,
	};
	for (const [source, url] of Object.entries(sources)) {
		try {
			const remote = await fetchBuffer(url);
			result.sources[source] = {
				url,
				sha256: sha256(remote),
				identicalBytes: sha256(remote) === result.sha256,
				...compareVsix(local, remote),
			};
		} catch (error) {
			result.sources[source] = {
				url,
				unavailable: String(error.message ?? error),
			};
		}
	}
	return result;
}

if (process.argv[1] === import.meta.filename) {
	const args = parseArgs();
	const file = args._?.[0] ?? args.vsixA;
	if (!file || !args.version) {
		console.error("usage: node verify-vsix.mjs <file.vsix> --version <x.y.z>");
		process.exit(2);
	}
	console.log(JSON.stringify(await verifyVsix(file, args), null, 1));
}
