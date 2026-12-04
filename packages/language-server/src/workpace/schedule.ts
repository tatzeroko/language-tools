private enqueue(task: () => Promise<void>): Promise<void> {
		this.queue = this.queue.then(async () => {
			if (this.disposed) return;
			try {
				await task();
			} catch (error) {
				this.options.log?.(`[tatzeroko] ${String(error)}`);
			}
		});
		return this.queue;
	}

	private schedule() {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.timer = undefined;
			void this.enqueue(async () => this.publish());
		}, this.options.delayMs ?? 200);
	}