import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	generateTypings,
	normalizePath,
	parseProject,
	SemanticWorkspace,
	WorkspaceModel,
} from "@tatzeroko/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNativeOverlay, type NativeOverlay } from "../src/native-overlay";

const typescript = path.dirname(
	require.resolve("typescript-native/package.json"),
);

const APEX = `public class Ctl {
	public class Row { @AuraEnabled public String name; @AuraEnabled public List<Row> kids; }
	@AuraEnabled public static List<Row> find(String q) { return null; }
}`;
const SCRIPT = `/* æøå 😀 */ import find from "@salesforce/apex/Ctl.find";
export async function f() {
	const list = await find({ q: "" });
	list[0].kids[0].name;
	list[0].gone;
}
`;

describe("NativeOverlay", () => {
	let root: string;
	let overlay: NativeOverlay;
	let logs: string[];
	const open = new Map<string, string>();
	const at = (file: string) => `${root}/${file}`;
	const write = (file: string, text: string) => {
		fs.mkdirSync(path.dirname(at(file)), { recursive: true });
		fs.writeFileSync(at(file), text);
		return at(file);
	};
	const typings = (apex: string) => {
		const ws = new SemanticWorkspace();
		const manifest = '{"packageDirectories":[{"path":"app"}]}';
		ws.setModel(
			new WorkspaceModel([parseProject(at("sfdx-project.json"), manifest)]),
		);
		ws.update(at("app/Ctl.cls"), apex);
		return ws.model.projects.map((project) =>
			generateTypings(
				{ model: ws.model, index: ws.apex, sobjects: ws.sobjects, lwc: ws.lwc },
				project,
			),
		);
	};
	const codes = async (file: string) =>
		(await overlay.diagnostics(file))?.map(({ code }) => code);

	beforeEach(() => {
		// Capitals and a space: paths come back in lower case on some systems.
		root = normalizePath(
			fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "TZ Native "))),
		);
		logs = [];
		open.clear();
		write(
			"app/lwc/jsconfig.json",
			'{ // comment\n"compilerOptions":{"checkJs":true,"strict":true,"target":"es2022","module":"esnext","moduleResolution":"bundler","types":[],"paths":{"own/*":["./own/*"]},},"include":["**/*.js","../../.sfdx/typings/lwc/**/*.d.ts"]}',
		);
		write("app/lwc/own/thing.js", "export const thing = 1;\n");
		write(
			".sfdx/typings/lwc/apex/Ctl.d.ts",
			'declare module "@salesforce/apex/Ctl.find" { export default function find(p: any): Promise<any>; }',
		);
		overlay = createNativeOverlay({
			typescript,
			openText: (file) => open.get(file),
			log: (message) => logs.push(message),
		});
		overlay.setTypings(typings(APEX));
	});

	afterEach(() => {
		overlay.dispose();
		fs.rmSync(root, { recursive: true, force: true });
	});

	const listing = () => fs.readdirSync(root, { recursive: true }).sort();

	it("checks scripts against Apex types, over sfdx stubs, without writing", async () => {
		const file = write("app/lwc/main/main.js", SCRIPT);
		const before = listing();
		const found = await overlay.diagnostics(file);
		expect(logs).toEqual([]);
		expect(found?.map((d) => [d.code, SCRIPT.slice(d.start, d.end)])).toEqual([
			[2339, "gone"],
		]);
		expect(listing()).toEqual(before);
	}, 30000);

	it("knows the type and Apex declaration of a member", async () => {
		const file = write("app/lwc/main/main.js", SCRIPT);
		const hover = await overlay.hover(file, SCRIPT.indexOf("name;") + 1);
		expect(hover).toMatchObject({ name: "name", type: "string" });
		expect(hover?.definition).toMatchObject({
			file: at("app/Ctl.cls"),
			line: 1,
			column: APEX.split("\n")[1].indexOf("name"),
		});
		const list = await overlay.hover(file, SCRIPT.indexOf("list =") + 1);
		expect(list).toMatchObject({ name: "list", type: "Ctl_Row[]" });
	}, 30000);

	it("follows unsaved text and new declarations", async () => {
		const file = write("app/lwc/main/main.js", SCRIPT);
		expect(await codes(file)).toEqual([2339]);
		open.set(file, SCRIPT.replace("list[0].gone", "list[0].name"));
		overlay.documentChanged(file);
		expect(await codes(file)).toEqual([]);
		overlay.setTypings(typings(APEX.replace("String name", "String title")));
		expect(await codes(file)).toEqual([2339, 2339]);
	}, 30000);

	it("keeps the user's own paths", async () => {
		const file = write(
			"app/lwc/main/main.js",
			'import { thing } from "own/thing"; thing.toFixed();\n',
		);
		expect(await codes(file)).toEqual([]);
	}, 30000);

	it("answers nothing without a config, a project or a usable TypeScript", async () => {
		fs.rmSync(at("app/lwc/jsconfig.json"));
		const file = write("app/lwc/main/main.js", SCRIPT);
		expect(await codes(file)).toBeUndefined();
		expect(await codes("/elsewhere/a.js")).toBeUndefined();
		const none = createNativeOverlay({
			typescript: at("nothing"),
			openText: () => undefined,
		});
		none.setTypings(typings(APEX));
		write("app/lwc/jsconfig.json", "{}");
		expect(await none.diagnostics(file)).toBeUndefined();
		none.dispose();
	}, 30000);
});
