/**
 * Interns strings and gives each case-insensitive identifier a small id.
 *
 * Every stored string is copied: V8 substrings keep their whole source file
 * alive, which would otherwise pin the text of every indexed class in memory.
 */
export class SymbolPool {
	private readonly strings = new Map<string, string>();
	private readonly ids = new Map<string, number>();
	private readonly byLower = new Map<string, number>();

	intern(value: string): string {
		const known = this.strings.get(value);
		if (known !== undefined) return known;
		const copy = Buffer.from(value, "utf8").toString("utf8");
		this.strings.set(copy, copy);
		return copy;
	}

	id(identifier: string): number {
		const known = this.ids.get(identifier);
		if (known !== undefined) return known;
		const copy = this.intern(identifier);
		const lower = this.intern(copy.toLowerCase());
		let id = this.byLower.get(lower);
		if (id === undefined) {
			id = this.byLower.size;
			this.byLower.set(lower, id);
		}
		this.ids.set(copy, id);
		return id;
	}

	lookup(identifier: string): number | undefined {
		return this.byLower.get(identifier.toLowerCase());
	}

	get size() {
		return this.byLower.size;
	}
}
