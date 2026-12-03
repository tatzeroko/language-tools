import { describe, expect, it } from "vitest";
import {
	completesInTemplate,
	isOurs,
	type ProjectLookup,
} from "../src/routing";

const span = (file: string) => ({ file, offset: 0, length: 1 });
const projects = (elsewhere: string[] = []): ProjectLookup => ({
	sameProject: (a, b) => a.split("/")[1] === b.split("/")[1],
	nameDeclaredElsewhere: (file) => elsewhere.includes(file),
	// As if only project /a were Salesforce's LWC server's.
	knownToOfficialLwc: (file) => file.startsWith("/a/"),
	// And only /a is read by its Apex server.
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

	it("leaves templates to Salesforce's LWC extension where it knows the component", () => {
		const options = { officialLwc: true };
		const tag = span("/a/lwc/card/card.js");
		expect(isOurs({}, projects(), "/a/lwc/host/host.html", tag)).toBe(true);
		expect(isOurs(options, projects(), "/a/lwc/host/host.html", tag)).toBe(
			false,
		);
		// Nested and other projects it does not read.
		expect(
			isOurs(
				options,
				projects(),
				"/b/lwc/host/host.html",
				span("/b/lwc/c/c.js"),
			),
		).toBe(true);
		// Labels and Apex from templates it does not answer.
		expect(
			isOurs(options, projects(), "/a/lwc/host/host.html", span("/a/L.labels")),
		).toBe(true);
	});

	it("completes in templates where Salesforce's LWC extension does not", () => {
		const root = "/a/lwc/host/host.html";
		const nested = "/b/lwc/host/host.html";
		expect(completesInTemplate({}, projects(), root)).toBe(true);
		expect(completesInTemplate({ officialLwc: true }, projects(), root)).toBe(
			false,
		);
		expect(completesInTemplate({ officialLwc: true }, projects(), nested)).toBe(
			true,
		);
		expect(completesInTemplate({}, projects(), "/a/aura/x/x.cmp")).toBe(false);
	});

	it("completes components Salesforce's LWC server does not find, also in its templates", () => {
		// As if /a/flat/lwc/… were a package directory's `lwc` folder, which
		// that server skips.
		const lookup: ProjectLookup = {
			...projects(),
			knownToOfficialLwc: (file) =>
				file.startsWith("/a/") && !file.startsWith("/a/flat/"),
		};
		const host = "/a/lwc/host/host.html";
		const options = { officialLwc: true };
		expect(
			completesInTemplate(options, lookup, host, "/a/lwc/card/card.js"),
		).toBe(false);
		expect(
			completesInTemplate(options, lookup, host, "/a/flat/lwc/card/card.js"),
		).toBe(true);
		expect(
			isOurs(options, lookup, host, span("/a/flat/lwc/card/card.js")),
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
