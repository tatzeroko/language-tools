
	private async project(
		config: string,
		typings: ProjectTypings,
	): Promise<NativeProject | undefined> {
		let session = this.sessions.get(config);
		const isNew = session === undefined;
		if (!session) {
			session = await this.start(config, typings);
			if (!session) return undefined;
			this.sessions.set(config, session);
		}
		const invalidateAll = isNew || this.stale;
		if (invalidateAll) {
			// Other sessions are stale too, and cheap to start again.
			for (const [other, { api }] of this.sessions)
				if (other !== config) {
					this.sessions.delete(other);
					void api.close().catch(() => undefined);
				}
		}
		const snapshot = await session.api.updateSnapshot({
			...(isNew ? { openProjects: [config] } : {}),
			fileChanges: invalidateAll
				? { invalidateAll: true }
				: { changed: [...this.changed] },
		});
		this.stale = false;
		this.changed.clear();
		return snapshot.getProject(config);
	}

	private async start(
		config: string,
		typings: ProjectTypings,
	): Promise<Session | undefined> {
		const entry = `${this.options.typescript}/dist/api/async/api.js`;
		if (!existsSync(entry)) return undefined;
		const { API } = (await import(pathToFileURL(entry).href)) as {
			API: new (options: object) => NativeApi & { createSnapshot?: unknown };
		};
		let overlay: string | undefined;
		const hidden = `${typings.root}/.sfdx/typings/lwc/apex`;
		const api = new API({
			cwd: typings.root,
			fs: {
				readFile: (file: string) =>
					file === config
						? overlay
						: (this.files.get(file) ?? this.options.openText(file)),
				fileExists: (file: string) =>
					file.includes(VIRTUAL_FOLDER)
						? this.files.has(file)
						: file.startsWith(hidden)
							? false
							: undefined,
				directoryExists: (folder: string) =>
					`${folder}/`.includes(VIRTUAL_FOLDER)
						? [...this.files.keys()].some((f) => f.startsWith(`${folder}/`))
						: undefined,
				// An ambient declaration beats any path, so the sfdx stubs must go.
				getAccessibleEntries: (folder: string) =>
					folder.startsWith(hidden)
						? { files: [], directories: [] }
						: undefined,
				realpath: (file: string) =>
					file.includes(VIRTUAL_FOLDER) ? file : undefined,
			},
		});
		// Later versions changed this API; their answers are not trusted yet.
		if (typeof api.updateSnapshot !== "function" || api.createSnapshot) {
			await api.close();
			return undefined;
		}
		const { options } = await api.parseConfigFile(config);
		const raw = parseJsonc(readFileSync(config, "utf8"));
		if (!raw) {
			await api.close();
			return undefined;
		}
		const compilerOptions = (raw.compilerOptions ?? {}) as object;
		overlay = JSON.stringify({
			...raw,
			compilerOptions: {
				...compilerOptions,
				paths: {
					...Object.fromEntries(
						Object.entries(typings.modules).map(([name, file]) => [
							name,
							[file],
						]),
					),
					// The user's own mapping wins, as it does in the editor.
					...((options.paths ?? {}) as object),
				},
			},
		});
		return { api, config };
	}

    private closeAll() {
		for (const { api } of this.sessions.values())
			void api.close().catch(() => undefined);
		this.sessions.clear();
		this.stale = true;
	}