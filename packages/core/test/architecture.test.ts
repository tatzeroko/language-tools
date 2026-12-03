import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const source = path.resolve(__dirname, "../src");
const LAYERS = ["workspace", "apex", "lwc", "metadata", "index", "typings"];
/** Lower layers may not import higher ones; files at the top may use all. */
const ALLOWED: Record<string, ReadonlyArray<string>> = {
	workspace: ["workspace", "metadata"],
	apex: ["apex"],
	// The component index sits beside the component facts.
	lwc: ["lwc", "workspace"],
	metadata: ["metadata", "apex", "lwc", "workspace"],
	index: ["index", "apex", "workspace"],
	typings: LAYERS,
};

function files(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)],
	);
}

describe("core layers", () => {
	it("import only downwards", () => {
		const broken: string[] = [];
		for (const file of files(source)) {
			const layer = path.relative(source, file).split(path.sep)[0];
			if (!ALLOWED[layer]) continue;
			for (const [, target] of readFileSync(file, "utf8").matchAll(
				/from "(\.[^"]+)"/g,
			)) {
				const into = path
					.relative(source, path.resolve(path.dirname(file), target))
					.split(path.sep)[0];
				if (LAYERS.includes(into) && !ALLOWED[layer].includes(into))
					broken.push(`${path.relative(source, file)} -> ${into}`);
			}
		}
		expect(broken).toEqual([]);
	});

	it("stay free of editor, TypeScript and native dependencies", () => {
		const imports = files(source).flatMap((file) =>
			[...readFileSync(file, "utf8").matchAll(/from "([^".][^"]*)"/g)].map(
				([, name]) => name,
			),
		);
		expect([...new Set(imports)].sort()).toEqual([
			"node:fs",
			"node:fs/promises",
			"node:path",
		]);
	});
});
