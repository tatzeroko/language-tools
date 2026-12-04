private async rescan() {
		const started = performance.now();
		this.setIndexing(true);
		try {
			await this.scanAndLoad(started);
		} finally {
			this.setIndexing(false);
		}
	}

	private async scanAndLoad(started: number) {
		const scan = await scanWorkspace(this.options.roots);
		const workspace = new SemanticWorkspace();
		workspace.setModel(scan.model);
		const files = [
			...scan.apexFiles,
			...scan.lwcFiles,
			...scan.sobjectFiles,
			// Labels and the like are declarations too, so they load first.
			...scan.linkFiles.filter((file) => namedKindOf(file) !== undefined),
		];
		await this.load(workspace, files);
		for (const [file, text] of this.open) workspace.update(file, text);
		this.workspace = workspace;
		this.publish();
		const declarationsMs = Math.round(performance.now() - started);
		// Declarations do not depend on these, so they must not wait for them.
		const known = new Set(files);
		const rest = scan.linkFiles.filter((file) => !known.has(file));
		await this.load(workspace, rest);
		this.lastScan = {
			files: files.length + rest.length,
			declarationsMs,
			totalMs: Math.round(performance.now() - started),
		};
	}

	private async load(
		workspace: SemanticWorkspace,
		files: ReadonlyArray<string>,
	) {
		for (let i = 0; i < files.length; i += READ_CONCURRENCY) {
			const batch = files.slice(i, i + READ_CONCURRENCY);
			const texts = await Promise.all(
				batch.map((file) => (isNamedByPath(file) ? "" : this.readText(file))),
			);
			for (const [k, text] of texts.entries())
				if (text !== undefined) workspace.update(batch[k], text);
		}
	}

	private hasProjectBelow(folder: string): boolean {
		return this.workspace.model.projects.some(({ root }) =>
			isInside(root, folder),
		);
	}

	/** Known files inside a folder. Editors report a deleted folder only once. */
	private knownBelow(folder: string): string[] {
		// Files have their own events, and this is a scan over every known path.
		if (/\.\w+$/.test(folder)) return [];
		return [...this.workspace.paths()].filter((file) => isInside(file, folder));
	}

	private async refresh(file: string) {
		for (const known of this.knownBelow(file)) await this.refresh(known);
		const text = await this.readText(file);
		if (text === undefined) this.workspace.remove(file);
		else this.workspace.update(file, text);
		this.schedule();
	}