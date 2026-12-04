documentChanged(path: string, text: string) {
        const file = normalizePath(path);
        if (!this.isRelevant(file)) return;
        this.open.set(file, text);
        if (this.workspace.update(file, text)) this.schedule();
    }

    documentClosed(path: string) {
        const file = normalizePath(path);
        if (!this.open.delete(file)) return;
        void this.enqueue(() => this.refresh(file));
    }

    filesChanged(paths: ReadonlyArray<string>) {
        const relevant = paths
            .map(normalizePath)
            .filter(
                (file) =>
                    this.isRelevant(file) ||
                    this.knownBelow(file).length > 0 ||
                    this.hasProjectBelow(file),
            );
        if (relevant.length === 0) return;
        void this.enqueue(async () => {
            const projectsChanged = relevant.some(
                (file) =>
                    file.endsWith("/sfdx-project.json") || this.hasProjectBelow(file),
            );
            if (projectsChanged) await this.rescan();
            else for (const file of relevant) await this.refresh(file);
        });
    }