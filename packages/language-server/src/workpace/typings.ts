private publish() {
		if (this.disposed) return;
		const { model, apex: index, lwc, sobjects, named } = this.workspace;
		const projects = model.projects.map((project) =>
			generateTypings({ model, index, lwc, sobjects, named }, project),
		);
		const state = JSON.stringify(projects);
		if (state === this.published) return;
		this.published = state;
		this.typings = projects;
		this.options.onTypings(projects);
	}