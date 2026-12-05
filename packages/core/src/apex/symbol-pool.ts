/**
 * Interns strings and gives each case-insensitive identifier a small id.
 *
 * Every stored string is copied: V8 substrings keep their whole source file
 * alive, which would otherwise pin the text of every indexed class in memory.
 */
export class SymbolPool {
	private readonly strings = new Map<string, string>();
	private readonly ids = new Map<string, number>();
	private readonly lists = new Map<string, ReadonlyArray<string>>();
	private readonly byLower = new Map<string, number>();

	/** The pool's copy of an equal string, made on first sight. */
	intern(value: string): string {
		const known = this.strings.get(value);
		if (known !== undefined) {
			return known;
		}

		const copy = Buffer.from(value, "utf8").toString("utf8");
		this.strings.set(copy, copy);
		return copy;
	}

	/**
	 * A dense id shared by every spelling of an identifier that differs only
	 * in case. Ids count up from 0 in order of first appearance.
	 */
	id(identifier: string): number {
		const known = this.ids.get(identifier);
		if (known !== undefined) {
			return known;
		}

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

	/**
	 * One frozen list for equal lists. Arrays built by pushing keep room for 17
	 * entries, which costs more than the few names they usually hold.
	 */
	list(values: ReadonlyArray<string>): ReadonlyArray<string> {
		const key = values.join("\0");
		const known = this.lists.get(key);
		if (known) {
			return known;
		}

		const copy = Object.freeze(values.slice());
		this.lists.set(key, copy);
		return copy;
	}

	/** The id of an identifier already seen in any case; never assigns one. */
	lookup(identifier: string): number | undefined {
		return this.byLower.get(identifier.toLowerCase());
	}

	/** The number of distinct case-insensitive identifiers, and so the next id. */
	get size() {
		return this.byLower.size;
	}
}
