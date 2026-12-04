/** Runs one question at a time, and gives up rather than block an editor. */
    private ask<T>(
        file: string,
        question: (project: NativeProject, file: string) => Promise<T | undefined>,
    ): Promise<T | undefined> {
        const run = async () => {
            // Three failures in a row mean it will not work in this session.
            if (this.disposed || this.failures >= 3) return undefined;
            const script = normalizePath(file);
            const typings = this.projects.find(({ root }) =>
                script.startsWith(`${root}/`),
            );
            const config = typings && findConfig(script, typings.root);
            if (!typings || !config) return undefined;
            try {
                const answer = await withTimeout(
                    this.project(config, typings).then(
                        (project) => project && question(project, script),
                    ),
                    this.options.timeoutMs ?? 10000,
                );
                this.failures = 0;
                return answer;
            } catch (error) {
                this.failures++;
                this.options.log?.(`[tatzeroko] TypeScript 7: ${String(error)}`);
                this.closeAll();
                return undefined;
            } finally {
                this.restartIdleTimer();
            }
        };
        const result = this.queue.then(run, run);
        this.queue = result.catch(() => undefined);
        return result;
    }

    private restartIdleTimer() {
		clearTimeout(this.idle);
		if (this.disposed) return;
		this.idle = setTimeout(
			() => this.closeAll(),
			this.options.idleMs ?? 300000,
		);
		this.idle.unref?.();
	}


function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new Error(`no answer in ${ms} ms`)),
			ms,
		);
		promise.then(resolve, reject).finally(() => clearTimeout(timer));
	});
}
