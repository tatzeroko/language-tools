import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ProjectTypings } from "@tatzeroko/core";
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
	let published: ReadonlyArray<ProjectTypings>[];
	let service: WorkspaceService;

	const at = (file: string) => path.join(root, file);
	const write = (file: string, text: string) => {
		fs.mkdirSync(path.dirname(at(file)), { recursive: true });
		fs.writeFileSync(at(file), text);
	};
	const listing = () =>
		fs.readdirSync(root, { recursive: true }).map(String).sort();
	const project = (suffix = "") =>
		published.at(-1)?.find(({ root: r }) => r.endsWith(`/${suffix || "tz"}`));
	const declaration = (module: string, from = project()) =>
		from?.files[from.modules[module]] ?? "";
	const changed = async (...files: string[]) => {
		service.filesChanged(files.map(at));
		await service.idle();
	};

	beforeEach(async () => {
		// The space matters: URIs used to be handled without decoding.
		const base = fs.mkdtempSync(path.join(os.tmpdir(), "tz ls "));
		root = path.join(fs.realpathSync(base), "tz");
		published = [];
		write("sfdx-project.json", '{"packageDirectories":[{"path":"app"}]}');
		write("app/classes/Ctl.cls", CLASS);
		write("app/lwc/btn/btn.js", "export const a = 1;");
		service = new WorkspaceService({
			roots: [root],
			onTypings: (projects) => published.push(projects),
		});
		await service.initialize();
	});

	afterEach(() => {
		service.dispose();
		fs.rmSync(path.dirname(root), { recursive: true, force: true });
	});

	it("publishes documented, typed declarations", () => {
		const text = declaration("@salesforce/apex/Ctl.search");
		expect(text).toContain("search: { (params: { query?: string | null })");
		expect(text).toContain("Promise<_.SObjectRecord[]>");
		expect(text).toContain("@param params.query - The search term.");
		expect(project()?.modules["c/btn"]).toMatch(/lwc\/btn\/btn\.js$/);
	});

	it("describes label and schema imports for TypeScript 7's hover", async () => {
		write(
			"app/labels/CustomLabels.labels-meta.xml",
			"<CustomLabels><labels><fullName>Hi</fullName><value>Hello */ there</value></labels></CustomLabels>",
		);
		const script =
			'import greeting from "@salesforce/label/c.Hi";\nconst x = greeting;\n';
		write("app/lwc/btn/btn.js", script);
		await changed(
			"app/labels/CustomLabels.labels-meta.xml",
			"app/lwc/btn/btn.js",
		);
		const answer = service.signature(
			at("app/lwc/btn/btn.js"),
			script,
			script.lastIndexOf("greeting"),
		);
		expect(answer).toEqual({
			signature: "const greeting: string",
			documentation: "Hello */ there",
		});
		expect(
			service.signature(at("app/lwc/btn/btn.js"), script, script.length - 1),
		).toBeUndefined();
	});

	it("tells declared package dependencies between projects from guesses", async () => {
		write(
			"base/sfdx-project.json",
			'{"packageDirectories":[{"path":"src","package":"base","versionNumber":"1.0.0.NEXT"}]}',
		);
		write("base/src/classes/Util.cls", "public class Util {}");
		write(
			"user/sfdx-project.json",
			'{"packageDirectories":[{"path":"src","package":"user","versionNumber":"1.0.0.NEXT","dependencies":[{"package":"base"}]}]}',
		);
		write("user/src/classes/Use.cls", "public class Use { Util u; }");
		write(
			"other/sfdx-project.json",
			'{"packageDirectories":[{"path":"src","package":"other","versionNumber":"1.0.0.NEXT"}]}',
		);
		write("other/src/classes/Guess.cls", "public class Guess { Util u; }");
		const again = new WorkspaceService({ roots: [root], onTypings: () => {} });
		await again.initialize();
		const util = at("base/src/classes/Util.cls");
		const defined = (file: string) => {
			const text = fs.readFileSync(at(file), "utf8");
			return again
				.definitions(at(file), text, text.indexOf("Util u") + 1)
				.map((span) => span.file);
		};
		const use = defined("user/src/classes/Use.cls");
		const guess = defined("other/src/classes/Guess.cls");
		const declared = (file: string) => again.declaresDependency(at(file), util);
		const results = {
			use,
			guess,
			useDeclared: declared("user/src/classes/Use.cls"),
			guessDeclared: declared("other/src/classes/Guess.cls"),
		};
		again.dispose();
		expect(results).toEqual({
			use: [util],
			// Found, but only as an undeclared candidate: routing keeps it back.
			guess: [util],
			useDeclared: true,
			guessDeclared: false,
		});
	});

	it("knows which components Salesforce's LWC server finds", async () => {
		// Its server takes the folder up to `/lwc/` from paths relative to the
		// package directory, so `app/lwc/…` (as in beforeEach) is not found.
		write("app/main/default/lwc/card/card.js", "export const a = 1;");
		write(
			"nested/sfdx-project.json",
			'{"packageDirectories":[{"path":"src"}]}',
		);
		write("nested/src/main/default/lwc/deep/deep.js", "export const a = 1;");
		await changed(
			"app/main/default/lwc/card/card.js",
			"nested/sfdx-project.json",
			"nested/src/main/default/lwc/deep/deep.js",
		);
		const known = (file: string) => service.knownToOfficialLwc(at(file));
		expect({
			flat: known("app/lwc/btn/btn.js"),
			standard: known("app/main/default/lwc/card/card.js"),
			nested: known("nested/src/main/default/lwc/deep/deep.js"),
		}).toEqual({ flat: false, standard: true, nested: false });
	});

	it("reports counts, timings and manifest problems", async () => {
		write("other/sfdx-project.json", '{"packageAliases":{"X":"nope"}}');
		write(
			"app/labels/CustomLabels.labels-meta.xml",
			"<CustomLabels><labels><fullName>Hi</fullName></labels></CustomLabels>",
		);
		const states: boolean[] = [];
		const again = new WorkspaceService({
			roots: [root],
			onTypings: () => {},
			onState: ({ indexing }) => states.push(indexing),
		});
		await again.initialize();
		const status = again.status();
		again.dispose();
		expect(states).toEqual([true, false]);
		expect(status).toMatchObject({
			indexing: false,
			projects: 2,
			files: { apex: 1, lwc: 1, metadata: 1 },
			named: { label: 1 },
		});
		expect(status.modules).toBeGreaterThanOrEqual(3);
		expect(status.lastScan?.files).toBe(3);
		expect(
			status.manifests.find((m) => m.root.endsWith("/other"))?.problems,
		).toEqual([
			"packageAliases X is not a package ID",
			"No packageDirectories",
		]);
	});

	it("never writes to the workspace", async () => {
		const before = listing();
		service.documentChanged(
			at("app/classes/Ctl.cls"),
			CLASS.replace("string query", "Integer query"),
		);
		await service.idle();
		service.documentClosed(at("app/classes/Ctl.cls"));
		await service.idle();
		expect(published.length).toBeGreaterThan(2);
		expect(listing()).toEqual(before);
	});

	it("follows unsaved edits and returns to the saved text on close", async () => {
		const file = at("app/classes/Ctl.cls");
		service.documentChanged(file, CLASS.replace("string query", "Id[] query"));
		await service.idle();
		expect(declaration("@salesforce/apex/Ctl.search")).toContain(
			"query?: string[]",
		);
		service.documentClosed(file);
		await service.idle();
		expect(declaration("@salesforce/apex/Ctl.search")).toContain(
			"query?: string | null }",
		);
	});

	it("adds and removes modules", async () => {
		const file = "app/classes/New.cls";
		write(file, "class New { @AuraEnabled public static void go() {} }");
		await changed(file);
		expect(declaration("@salesforce/apex/New.go")).toContain(
			"go: { (params?: {}): Promise<void>",
		);
		fs.rmSync(at(file));
		await changed(file);
		expect(project()?.modules).not.toHaveProperty("@salesforce/apex/New.go");
	});

	it("forgets everything below a deleted folder", async () => {
		fs.rmSync(at("app"), { recursive: true });
		await changed("app");
		expect(project()?.modules).toEqual({});
	});

	it("does not publish for irrelevant files or unchanged results", async () => {
		await changed("node_modules/x/A.cls", ".sfdx/A.cls", "README.md");
		await changed("app/classes/Ctl.cls");
		expect(published).toHaveLength(1);
	});

	it("keeps same-named classes in different projects apart", async () => {
		write(
			"pkg/sfdx-project.json",
			'{"namespace":"ns","packageDirectories":[{"path":"src"}]}',
		);
		write("pkg/src/Ctl.cls", CLASS.replace("string query", "Boolean other"));
		await changed("pkg/sfdx-project.json");
		const module = "@salesforce/apex/Ctl.search";
		expect(declaration(module)).toContain("query?: string");
		expect(declaration(module, project("pkg"))).toContain("other?: boolean");
		// Where a server without projects may pick the wrong one.
		expect(service.nameDeclaredElsewhere(at("app/classes/Ctl.cls"))).toBe(true);
		expect(service.nameDeclaredElsewhere(at("pkg/src/Ctl.cls"))).toBe(true);
		fs.rmSync(at("pkg"), { recursive: true });
		await changed("pkg");
		expect(project("pkg")).toBeUndefined();
		expect(service.nameDeclaredElsewhere(at("app/classes/Ctl.cls"))).toBe(
			false,
		);
	});
});
