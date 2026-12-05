import { normalizePath } from "../workspace/paths";
import { metadataLinks } from "./links";

export type LinkUse = {
	readonly file: string;
	readonly offset: number;
	readonly length: number;
	readonly certain: boolean;
};

/**
 * Links from metadata to code, by target. Each use is three numbers in one array
 * per target, because large projects have tens of thousands of them.
 */
export class LinkIndex {
	private readonly fileIds = new Map<string, number>();
	private readonly files: Array<string | undefined> = [];
	private readonly targetsOf = new Map<number, ReadonlySet<string>>();
	/** Target to [file id, offset, length * 2 + certain] repeated. */
	private readonly uses = new Map<string, number[]>();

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
			const list = this.uses.get(target);
			const entry = [id, offset, length * 2 + (certain ? 1 : 0)];
			if (list) {
				list.push(...entry);
			} else {
				this.uses.set(target, entry);
			}
		}
		this.targetsOf.set(id, new Set(links.map(({ target }) => target)));
	}

	remove(path: string): boolean {
		const id = this.fileIds.get(normalizePath(path));
		const targets = id === undefined ? undefined : this.targetsOf.get(id);
		if (id === undefined || !targets) {
			return false;
		}
		this.targetsOf.delete(id);
		for (const target of targets) {
			const list = this.uses.get(target) ?? [];
			const rest: number[] = [];
			for (let i = 0; i < list.length; i += 3) {
				if (list[i] !== id) {
					rest.push(list[i], list[i + 1], list[i + 2]);
				}
			}
			if (rest.length > 0) {
				this.uses.set(target, rest);
			} else {
				this.uses.delete(target);
			}
		}
		return true;
	}

	usesOf(target: string): LinkUse[] {
		const list = this.uses.get(target.toLowerCase()) ?? [];
		const out: LinkUse[] = [];
		for (let i = 0; i < list.length; i += 3) {
			const file = this.files[list[i]];
			if (file === undefined) {
				continue;
			}
			out.push({
				file,
				offset: list[i + 1],
				length: list[i + 2] >> 1,
				certain: (list[i + 2] & 1) === 1,
			});
		}
		return out;
	}
}
