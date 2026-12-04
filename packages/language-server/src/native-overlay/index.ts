constructor(private readonly options: OverlayOptions) {}

	setTypings(projects: ReadonlyArray<ProjectTypings>) {
		this.projects = [...projects].sort((a, b) => b.root.length - a.root.length);
		this.files = new Map(
			projects.flatMap((p) => Object.entries(expandTypings(p).files)),
		);
		this.stale = true;
	}

	documentChanged(file: string) {
		this.changed.add(normalizePath(file));
	}


	dispose() {
		this.disposed = true;
		clearTimeout(this.idle);
		this.closeAll();
	}
