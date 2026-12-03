import { describe, expect, it } from "vitest";
import { notifyEditor } from "../src/notify";

// TypeScript versions without the internal method, or where it fails, must
// still get their declarations: only the editor's refresh is skipped.
describe("telling the editor about changed declarations", () => {
	it("calls tsserver's event once where it exists", () => {
		let calls = 0;
		const service = { sendProjectsUpdatedInBackgroundEvent: () => calls++ };
		expect(notifyEditor(service)).toBe(true);
		expect(calls).toBe(1);
	});

	it("does nothing where tsserver lacks it", () => {
		expect(notifyEditor(undefined)).toBe(false);
		expect(notifyEditor({})).toBe(false);
		expect(notifyEditor({ sendProjectsUpdatedInBackgroundEvent: 1 })).toBe(
			false,
		);
	});

	it("does not fail where it throws", () => {
		const service = {
			sendProjectsUpdatedInBackgroundEvent: () => {
				throw new Error("changed internals");
			},
		};
		expect(notifyEditor(service)).toBe(false);
	});
});
