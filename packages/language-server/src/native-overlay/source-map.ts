
    private async definitionOf(symbol: NativeSymbol) {
        for (const declaration of symbol.declarations) {
            // Paths come back in lower case where the file system ignores case.
            if (!declaration.path.includes(VIRTUAL_FOLDER)) continue;
            const wanted = declaration.path.toLowerCase();
            const file = [...this.files.keys()].find(
                (f) => f.toLowerCase() === wanted || real(f).toLowerCase() === wanted,
            );
            const text = file && this.files.get(file);
            const map = file && this.files.get(`${file}.map`);
            const node = await declaration.resolve();
            if (!file || !text || !map || !node) continue;
            const before = text.slice(0, node.getStart());
            const original = originalPosition(
                map,
                before.split("\n").length - 1,
                before.length - before.lastIndexOf("\n") - 1,
            );
            if (!original) continue;
            return {
                file: path.posix.normalize(
                    `${path.posix.dirname(file)}/${original.source}`,
                ),
                line: original.line,
                column: original.column,
                length: symbol.name.length,
            };
        }
        return undefined;
    }

    /** Resolves links in the part of a virtual path that does exist. */
function real(file: string): string {
	const at = file.indexOf(VIRTUAL_FOLDER);
	try {
		return normalizePath(realpathSync(file.slice(0, at))) + file.slice(at);
	} catch {
		return file;
	}
}