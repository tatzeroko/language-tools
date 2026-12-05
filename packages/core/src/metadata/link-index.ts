import { normalizePath } from "../workspace/paths";
import type { LinkTarget } from "./link-target";
import { metadataLinks } from "./links";

/** A place in a metadata file that names code. */
export type LinkUse = {
	readonly file: string;
	readonly offset: number;
	readonly length: number;
	/** False where the name only probably refers to the target. */
	readonly certain: boolean;
};

/**
 * Links from metadata to code, by target. Each use is three numbers in one array
 * per target, because large projects have tens of thousands of them.
 */
export class LinkIndex {
	/** File ids are never reused, so an id stays valid after its file is removed. */
	private readonly fileIds = new Map<string, number>();
	private readonly files: Array<string | undefined> = [];
	/** The targets each indexed file links to, so removal touches only those. */
	private readonly targetsOf = new Map<number, ReadonlySet<string>>();
	/** Target to [file id, offset, length * 2 + certain] repeated. */
	private readonly uses = new Map<string, number[]>();

	/** The number of indexed files. */
	get size() {
		return this.targetsOf.size;
	}

	*paths(): Generator<string> {
		for (const id of this.targetsOf.keys()) {
			const file = this.files[id];
			if (file !== undefined) {
				yield file;
			}
		}
	}

	/** Indexes a metadata file, replacing what was known of it. */
	update(path: string, text: string) {
		const file = normalizePath(path);
		this.remove(file);

		const links = metadataLinks(file, text);
		let id = this.fileIds.get(file);
		if (id === undefined) {
			id = this.files.push(file) - 1;
			this.fileIds.set(file, id);
		}
		this.files[id] = file;

		for (const { target, offset, length, certain } of links) {
			const packedUses = this.uses.get(target);
			const newUse = [id, offset, length * 2 + (certain ? 1 : 0)];
			if (packedUses) {
				packedUses.push(...newUse);
			} else {
				this.uses.set(target, newUse);
			}
		}
		this.targetsOf.set(id, new Set(links.map(({ target }) => target)));
	}

	/** Forgets a file's links. Returns true when the file was indexed. */
	remove(path: string): boolean {
		const id = this.fileIds.get(normalizePath(path));
		const targets = id === undefined ? undefined : this.targetsOf.get(id);
		if (id === undefined || !targets) {
			return false;
		}

		this.targetsOf.delete(id);
		for (const target of targets) {
			const packedUses = this.uses.get(target) ?? [];
			const remainingUses: number[] = [];
			for (let i = 0; i < packedUses.length; i += 3) {
				if (packedUses[i] !== id) {
					remainingUses.push(
						packedUses[i],
						packedUses[i + 1],
						packedUses[i + 2],
					);
				}
			}
			if (remainingUses.length > 0) {
				this.uses.set(target, remainingUses);
			} else {
				this.uses.delete(target);
			}
		}

		return true;
	}

	/** Uses of a target, matched without regard to case, in indexing order. */
	usesOf(target: LinkTarget): LinkUse[] {
		const packedUses = this.uses.get(target.toLowerCase()) ?? [];
		const linkUses: LinkUse[] = [];
		for (let i = 0; i < packedUses.length; i += 3) {
			const file = this.files[packedUses[i]];
			if (file === undefined) {
				continue;
			}
			linkUses.push({
				file,
				offset: packedUses[i + 1],
				length: packedUses[i + 2] >> 1,
				certain: (packedUses[i + 2] & 1) === 1,
			});
		}

		return linkUses;
	}
}
