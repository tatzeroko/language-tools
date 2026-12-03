import { describe, expect, it } from "vitest";
import { isOurs, isTemplate, type ProjectLookup } from "../src/routing";

const span = (file: string) => ({ file, offset: 0, length: 1 });
const projects = (elsewhere: string[] = []): ProjectLookup => ({
	sameProject: (a, b) => a.split("/")[1] === b.split("/")[1],
	nameDeclaredElsewhere: (file) => elsewhere.includes(file),
	// As if only /a were read by Salesforce's Apex server.
	knownToOfficialApex: (file) => file.startsWith("/a/"),
	// As if /a's package declared a dependency on /c's.
	declaresDependency: (from, target) =>
		from.startsWith("/a/") && target.startsWith("/c/"),
});

describe("which answers are ours", () => {
	it("answers within Apex unless Salesforce's Apex extension does", () => {
		const target = span("/a/Svc.cls");
		expect(isOurs({}, projects(), "/a/Use.cls", target)).toBe(true);
		expect(
			isOurs({ officialApex: true }, projects(), "/a/Use.cls", target),
		).toBe(false);
	});

	it("answers in inline SOQL, where Salesforce's Apex server does not", () => {
		// A field of a standard object leads into Salesforce's own describe class.
		const target = span("/a/.sfdx/tools/sobjects/standardObjects/Contact.cls");
		const officialApex = { officialApex: true };
		expect(isOurs(officialApex, projects(), "/a/Use.cls", target)).toBe(false);
		expect(
			isOurs(officialApex, projects(), "/a/Use.cls", target, { inQuery: true }),
		).toBe(true);
	});

	it("answers within projects Salesforce's Apex server does not read", () => {
		// Nested project /b: that server finds none of its classes.
		expect(
			isOurs(
				{ officialApex: true },
				projects(),
				"/b/Use.cls",
				span("/b/Svc.cls"),
			),
		).toBe(true);
	});

	it("still answers when the class name is also declared in another project", () => {
		expect(
			isOurs(
				{ officialApex: true },
				projects(["/a/Svc.cls"]),
				"/a/Use.cls",
				span("/a/Svc.cls"),
			),
		).toBe(true);
	});

	it("leads into other projects only when asked to", () => {
		const target = span("/b/Svc.cls");
		expect(isOurs({}, projects(), "/a/Use.cls", target)).toBe(false);
		expect(
			isOurs({ crossProjectApex: true }, projects(), "/a/Use.cls", target),
		).toBe(true);
	});

	it("leads into a package the asker's package declares as a dependency", () => {
		const target = span("/c/Svc.cls");
		expect(isOurs({}, projects(), "/a/Use.cls", target)).toBe(true);
		expect(
			isOurs({ officialApex: true }, projects(), "/a/Use.cls", target),
		).toBe(true);
		// Not the other way round.
		expect(isOurs({}, projects(), "/c/Use.cls", span("/a/Svc.cls"))).toBe(
			false,
		);
	});

	it("answers in every template, whether or not Salesforce's LWC extension does", () => {
		expect(isTemplate("/a/lwc/host/host.html")).toBe(true);
		expect(isTemplate("/b/src/lwc/host/host.html")).toBe(true);
		expect(isTemplate("/a/aura/x/x.cmp")).toBe(false);
		for (const target of ["/a/lwc/card/card.js", "/a/lwc/card/card.html"])
			expect(
				isOurs({}, projects(), "/a/lwc/host/host.html", span(target)),
			).toBe(true);
	});

	it("answers in Aura scripts, which TypeScript does not cover", () => {
		const from = "/a/aura/x/xHelper.js";
		expect(isOurs({}, projects(), from, span("/a/labels/L.labels"))).toBe(true);
		expect(
			isOurs({}, projects(), "C:\\a\\aura\\x\\xHelper.js", span("/a/L")),
		).toBe(true);
	});

	it("leaves scripts to TypeScript, except places in templates", () => {
		const from = "/a/lwc/x/x.js";
		expect(isOurs({}, projects(), from, span("/a/Svc.cls"))).toBe(false);
		expect(isOurs({}, projects(), from, span("/a/lwc/x/x.html"))).toBe(true);
		expect(
			isOurs({ scriptNavigation: true }, projects(), from, span("/a/Svc.cls")),
		).toBe(true);
	});

	it("answers from markup and metadata", () => {
		expect(
			isOurs(
				{ officialApex: true },
				projects(),
				"/a/x.page",
				span("/a/Svc.cls"),
			),
		).toBe(true);
	});
});
