// Minimal LSP client for any server command. Nothing here is specific to one oracle.
import { spawn } from "node:child_process";

export function startLsp(command, args, cwd) {
	const child = spawn(command, args, {
		cwd,
		stdio: ["pipe", "pipe", "ignore"],
	});
	let buffer = Buffer.alloc(0);
	let id = 0;
	const waiting = new Map();
	const listeners = new Map();
	const send = (message) => {
		const text = JSON.stringify({ jsonrpc: "2.0", ...message });
		child.stdin.write(
			`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
		);
	};
	child.stdout.on("data", (data) => {
		buffer = Buffer.concat([buffer, data]);
		for (;;) {
			const header = buffer.indexOf("\r\n\r\n");
			if (header < 0) return;
			const length = +/Content-Length: (\d+)/i.exec(
				buffer.subarray(0, header),
			)[1];
			if (buffer.length < header + 4 + length) return;
			const m = JSON.parse(buffer.subarray(header + 4, header + 4 + length));
			buffer = buffer.subarray(header + 4 + length);
			if (m.method && m.id !== undefined)
				send({
					id: m.id,
					result:
						m.method === "workspace/configuration"
							? m.params.items.map(() => ({}))
							: null,
				});
			else if (m.method) listeners.get(m.method)?.(m.params);
			else {
				waiting.get(m.id)?.(m.error ? { error: m.error.message } : m.result);
				waiting.delete(m.id);
			}
		}
	});
	return {
		child,
		on: (method, listener) => listeners.set(method, listener),
		tell: (method, params) => send({ method, params }),
		ask: (method, params, timeout = 60000) =>
			new Promise((resolve) => {
				const i = ++id;
				const timer = setTimeout(() => resolve({ error: "timeout" }), timeout);
				waiting.set(i, (result) => {
					clearTimeout(timer);
					resolve(result);
				});
				send({ id: i, method, params });
			}),
	};
}
