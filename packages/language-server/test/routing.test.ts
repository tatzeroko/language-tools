import { describe, expect, it } from "vitest";
import {
	isLwcTemplate,
	type ProjectLookup,
	shouldReturnNavigationResult,
} from "../src/routing";

const span = (file: string) => ({ file, offset: 0, length: 1 });
const projects = (): ProjectLookup => ({
	sameProject: (a, b) => a.split("/")[1] === b.split("/")[1],
	// As if /a's package declared a dependency on /c's.
	declaresDependency: (from, target) =>
		from.startsWith("/a/") && target.startsWith("/c/"),
});

describe("which answers are ours", () => {
	it("answers within an Apex project, whether or not Salesforce's Apex extension does", () => {
		// Salesforce's server leaves some references unanswered; VS Code shows
		// a definition both give once.
		expect(
			shouldReturnNavigationResult(
				{},
				projects(),
				"/a/Use.cls",
				span("/a/Svc.cls"),
			),
		).toBe(true);
		expect(
			shouldReturnNavigationResult(
				{},
				projects(),
				"/a/Use.cls",
				span("/a/.sfdx/tools/sobjects/standardObjects/Contact.cls"),
			),
		).toBe(true);
	});

	it("leads into other projects only when asked to", () => {
		const target = span("/b/Svc.cls");
		expect(
			shouldReturnNavigationResult({}, projects(), "/a/Use.cls", target),
		).toBe(false);
		expect(
			shouldReturnNavigationResult(
				{ crossProjectApex: true },
				projects(),
				"/a/Use.cls",
				target,
			),
		).toBe(true);
	});

	it("leads into a package the asker's package declares as a dependency", () => {
		const target = span("/c/Svc.cls");
		expect(
			shouldReturnNavigationResult({}, projects(), "/a/Use.cls", target),
		).toBe(true);
		// Not the other way round.
		expect(
			shouldReturnNavigationResult(
				{},
				projects(),
				"/c/Use.cls",
				span("/a/Svc.cls"),
			),
		).toBe(false);
	});

	it("answers in every template, whether or not Salesforce's LWC extension does", () => {
		expect(isLwcTemplate("/a/lwc/host/host.html")).toBe(true);
		expect(isLwcTemplate("/b/src/lwc/host/host.html")).toBe(true);
		expect(isLwcTemplate("/a/aura/x/x.cmp")).toBe(false);
		for (const target of ["/a/lwc/card/card.js", "/a/lwc/card/card.html"])
			expect(
				shouldReturnNavigationResult(
					{},
					projects(),
					"/a/lwc/host/host.html",
					span(target),
				),
			).toBe(true);
	});

	it("answers in Aura scripts, which TypeScript does not cover", () => {
		const from = "/a/aura/x/xHelper.js";
		expect(
			shouldReturnNavigationResult(
				{},
				projects(),
				from,
				span("/a/labels/L.labels"),
			),
		).toBe(true);
		expect(
			shouldReturnNavigationResult(
				{},
				projects(),
				"C:\\a\\aura\\x\\xHelper.js",
				span("/a/L"),
			),
		).toBe(true);
	});

	it("leaves scripts to TypeScript, except places in templates", () => {
		const from = "/a/lwc/x/x.js";
		expect(
			shouldReturnNavigationResult({}, projects(), from, span("/a/Svc.cls")),
		).toBe(false);
		expect(
			shouldReturnNavigationResult(
				{},
				projects(),
				from,
				span("/a/lwc/x/x.html"),
			),
		).toBe(true);
		expect(
			shouldReturnNavigationResult(
				{ scriptNavigation: true },
				projects(),
				from,
				span("/a/Svc.cls"),
			),
		).toBe(true);
	});

	it("answers from markup and metadata", () => {
		expect(
			shouldReturnNavigationResult(
				{},
				projects(),
				"/a/x.page",
				span("/a/Svc.cls"),
			),
		).toBe(true);
	});
});
