/** Scans and indexes everything, then publishes declarations. */
	initialize(): Promise<void> {
		return this.enqueue(() => this.rescan());
	}

	dispose() {
		this.disposed = true;
		clearTimeout(this.timer);
	}

	/** Resolves when all work queued so far is done. */
	async idle() {
		await this.queue;
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = undefined;
			this.publish();
		}
	}