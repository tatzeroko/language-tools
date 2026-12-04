/** Counts, timings and manifest problems. */
    status(): ServiceStatus {
        const { model, named } = this.workspace;
        const files: Record<string, number> = {};
        for (const file of this.workspace.paths()) {
            const kind = /\.(cls|trigger)$/i.test(file)
                ? "apex"
                : /\/lwc\//.test(file)
                    ? "lwc"
                    : /\/objects\/|\/sobjects\//.test(file)
                        ? "objects"
                        : "metadata";
            files[kind] = (files[kind] ?? 0) + 1;
        }
        const counts: Record<string, number> = {};
        for (const { kind } of named.all()) counts[kind] = (counts[kind] ?? 0) + 1;
        const memory = process.memoryUsage();
        return {
            indexing: this.indexing,
            projects: model.projects.length,
            manifests: model.projects.map((project) => ({
                root: project.root,
                namespace: project.namespace,
                packageDirectories: project.units.length,
                problems: project.problems,
            })),
            files,
            named: counts,
            modules: this.typings.reduce(
                (sum, { modules }) => sum + Object.keys(modules).length,
                0,
            ),
            ...(this.lastScan ? { lastScan: this.lastScan } : {}),
            memoryMB: {
                heap: Math.round(memory.heapUsed / 1048576),
                rss: Math.round(memory.rss / 1048576),
            },
        };
    }

    private setIndexing(indexing: boolean) {
        this.indexing = indexing;
        this.options.onState?.({
            indexing,
            projects: this.workspace.model.projects.length,
        });
    }