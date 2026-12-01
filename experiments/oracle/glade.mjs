// Adapter for one oracle: Glade's checker. Any checker that can name the type of
// an initialiser fits the same two functions.
import { execFileSync } from "node:child_process";

export function check(command, root) {
	const [bin, ...args] = command;
	let out;
	try {
		out = execFileSync(
			bin,
			[
				...args,
				"check",
				"--project",
				root,
				"--json",
				"--no-progress",
				"--no-cache",
			],
			{ encoding: "utf8", maxBuffer: 1e9, stdio: ["ignore", "pipe", "ignore"] },
		);
	} catch (e) {
		out = e.stdout; // Exit 1 means it found problems.
	}
	return JSON.parse(out).diagnostics;
}

/** Map of probe name to the type the checker reports for it. */
export function probeTypes(diagnostics) {
	const out = new Map();
	for (const { message } of diagnostics) {
		const m = /initializes (?:TzProbe local )?"?(tz\d+)"? with (.+)$/i.exec(
			message ?? "",
		);
		if (m) out.set(m[1], m[2].trim());
	}
	return out;
}
