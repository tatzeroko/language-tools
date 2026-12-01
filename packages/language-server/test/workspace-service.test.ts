import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkspaceService } from "../src/workspace-service";

const CLASS = `public with sharing class Ctl implements Schedulable {
	/**
	 * Finds contacts.
	 * @param query - The search term.
	 */
	@auraenabled(cacheable=true)
	public static List<Contact> search(string query) { return null; }
}`;

describe("WorkspaceService", () => {
	let root: string;
	let reloads: number;
	let service: WorkspaceService;

	const at = (file: string) => path.join(root, file);
	const write = (file: string, text: string) => {
		fs.mkdirSync(path.dirname(at(file)), { recursive: true });
		fs.writeFileSync(at(file), text);
	};
	const read = (file: string) => fs.readFileSync(at(file), "utf8");
	const SEARCH = ".tatzeroko/types/apex/Ctl.search.d.ts";

	beforeEach(async () => {
		// The space matters: URIs used to be handled without decoding.
		root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tz ls ")));
		reloads = 0;
		write("sfdx-project.json", '{"packageDirectories":[{"path":"app"}]}');
		write("app/classes/Ctl.cls", CLASS);
		write("app/lwc/btn/btn.js", "export const a = 1;");
		service = new WorkspaceService({
			roots: [root],
			onModulesChanged: () => {
				reloads++;
			},
		});
		await service.initialize();
	});

	afterEach(() => {
		service.dispose();
		fs.rmSync(root, { recursive: true, force: true });
	});

	it("writes documented, typed declarations and ignores its own folder in git", () => {
		const text = read(SEARCH);
		expect(text).toContain("search(params: { query: string })");
		expect(text).toContain("Promise<_.SObjectRecord[]>");
		expect(text).toContain("@param params.query - The search term.");
		expect(read(".tatzeroko/.gitignore")).toBe("*\n");
		expect(read(".tatzeroko/tsconfig.json")).toContain('"c/btn"');
		expect(reloads).toBe(1);
	});

	it("follows unsaved edits without reloading tsserver", async () => {
		service.documentChanged(
			at("app/classes/Ctl.cls"),
			CLASS.replace("string query", "Integer query"),
		);
		await service.idle();
		expect(read(SEARCH)).toContain("query: number");
		expect(reloads).toBe(1);
	});

	it("returns to the saved text when an unsaved document closes", async () => {
		const file = at("app/classes/Ctl.cls");
		service.documentChanged(file, CLASS.replace("string query", "Id[] query"));
		await service.idle();
		service.documentClosed(file);
		await service.idle();
		await service.idle();
		expect(read(SEARCH)).toContain("query: string");
	});

	it("adds and removes modules, reloading once each time", async () => {
		write(
			"app/classes/New.cls",
			"public class New { @AuraEnabled public static void go() {} }",
		);
		service.filesChanged([at("app/classes/New.cls")]);
		await service.idle();
		await service.idle();
		expect(reloads).toBe(2);
		expect(read(".tatzeroko/types/apex/New.go.d.ts")).toContain("go()");
		fs.rmSync(at("app/classes/New.cls"));
		service.filesChanged([at("app/classes/New.cls")]);
		await service.idle();
		await service.idle();
		expect(fs.existsSync(at(".tatzeroko/types/apex/New.go.d.ts"))).toBe(false);
		expect(reloads).toBe(3);
	});

	it("forgets everything below a deleted folder", async () => {
		fs.rmSync(at("app"), { recursive: true });
		service.filesChanged([at("app")]);
		await service.idle();
		await service.idle();
		expect(fs.existsSync(at(SEARCH))).toBe(false);
		expect(read(".tatzeroko/tsconfig.json")).not.toContain("c/btn");
	});

	it("does not recreate a deleted project", async () => {
		write(
			"pkg/sfdx-project.json",
			'{"namespace":"ns","packageDirectories":[{"path":"src"}]}',
		);
		service.filesChanged([at("pkg/sfdx-project.json")]);
		await service.idle();
		expect(fs.existsSync(at("pkg/.tatzeroko"))).toBe(true);
		fs.rmSync(at("pkg"), { recursive: true });
		service.documentChanged(at("app/classes/Ctl.cls"), CLASS);
		await service.idle();
		service.filesChanged([at("pkg")]);
		await service.idle();
		expect(fs.existsSync(at("pkg"))).toBe(false);
	});

	it("ignores changes in dependency and hidden folders", async () => {
		const stamp = fs.statSync(at(SEARCH)).mtimeMs;
		service.filesChanged([
			at("node_modules/x/A.cls"),
			at(".sfdx/A.cls"),
			at("README.md"),
		]);
		await service.idle();
		expect(fs.statSync(at(SEARCH)).mtimeMs).toBe(stamp);
		expect(reloads).toBe(1);
	});

	it("keeps same-named classes in different projects apart", async () => {
		write(
			"pkg/sfdx-project.json",
			'{"namespace":"ns","packageDirectories":[{"path":"src"}]}',
		);
		write("pkg/src/Ctl.cls", CLASS.replace("string query", "Boolean other"));
		service.filesChanged([at("pkg/sfdx-project.json")]);
		await service.idle();
		expect(read(SEARCH)).toContain("query: string");
		expect(read(`pkg/${SEARCH}`)).toContain("other: boolean");
	});

	it("does not write through a symlinked output folder", async () => {
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), "tz-out-"));
		fs.rmSync(at(".tatzeroko"), { recursive: true });
		fs.symlinkSync(outside, at(".tatzeroko"), "junction");
		const other = new WorkspaceService({
			roots: [root],
			onModulesChanged: () => {},
		});
		await other.initialize();
		other.dispose();
		expect(fs.readdirSync(outside)).toEqual([]);
		fs.rmSync(outside, { recursive: true });
	});

	it("finds definitions in other projects but not for variables", async () => {
		write(
			"pkg/sfdx-project.json",
			'{"namespace":"ns","packageDirectories":[{"path":"src"}]}',
		);
		write(
			"pkg/src/Api.cls",
			"global class Api { global static void run() {} }",
		);
		service.filesChanged([at("pkg/sfdx-project.json")]);
		await service.idle();
		const file = at("app/classes/Use.cls");
		const find = (text: string, needle: string) =>
			service
				.definitions(file, text, text.indexOf(needle) + 1)
				.map((d) => path.basename(d.file) + d.offset);
		expect(find("class Use { void f() { ns.Api.run(); } }", "run")).toEqual([
			"Api.cls38",
		]);
		expect(find("class Use { void f() { ns.Api x; } }", "Api")).toEqual([
			"Api.cls13",
		]);
		expect(find("class Use { void f(X ns) { ns.Api.run(); } }", "run")).toEqual(
			[],
		);
	});
});
