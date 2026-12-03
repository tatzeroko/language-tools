//@ts-check
// Each expected error is one that only real types produce. If a type became `any`,
// the compiler reports the unused expectation instead, so this file is clean only
// while types are exact.

import rows from "@salesforce/apex/TypedController.rows";

export async function probe() {
	const list = await rows({ size: 1 });
	/** @type {string} */
	const name = list[0].children[0].name;
	// @ts-expect-error
	list[0].gone;
	// @ts-expect-error
	list[0].children[0].name.gone;
	// @ts-expect-error
	await rows({ size: "x" });
	// @ts-expect-error
	await rows({ nope: 1 });
	return name;
}

// The control: proves that diagnostics run in this file.
export const control = probe.doesNotExist;
