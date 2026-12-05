import { describe, expect, it } from "vitest";
import {
	metadataLinks,
	parseProject,
	SemanticWorkspace,
	WorkspaceModel,
} from "../src";
import { metadataKind } from "../src/metadata/links";

/** Links as `target written-text`, with ? when not certain. */
const links = (path: string, text: string) =>
	metadataLinks(path, text).map(
		(l) =>
			`${l.target} ${text.slice(l.offset, l.offset + l.length)}${l.certain ? "" : " ?"}`,
	);

describe("metadataLinks", () => {
	it("reads the fields of custom metadata records", () => {
		expect(
			links(
				"/w/customMetadata/Route.Default.md-meta.xml",
				'<CustomMetadata><label>Default</label><values><field>Target__c</field><value xsi:type="xsd:string">Order__c</value></values><values><field>Note__c</field><value xsi:nil="true"/></values></CustomMetadata>',
			),
		).toEqual([
			"field:route__mdt.target__c Target__c",
			"object:order__c Order__c ?",
			"field:*.order__c Order__c ?",
			"field:route__mdt.note__c Note__c",
		]);
	});

	it("reads permissions and layouts", () => {
		expect(
			links(
				"/w/permissionsets/P.permissionset-meta.xml",
				"<PermissionSet><classAccesses><apexClass>Svc</apexClass></classAccesses><fieldPermissions><field>A__c.B__c</field></fieldPermissions><userPermissions><name>X</name></userPermissions></PermissionSet>",
			),
		).toEqual(["class:svc Svc", "field:a__c.b__c A__c.B__c"]);
		expect(
			links(
				"/w/layouts/A__c-My Layout.layout-meta.xml",
				"<Layout><!-- <field>No__c</field> --><layoutItems><field> B__c </field></layoutItems><field>%%%NAMESPACE%%%C__c</field></Layout>",
			),
		).toEqual(["field:a__c.b__c B__c", "field:a__c.c__c %%%NAMESPACE%%%C__c"]);
	});

	it("gives a related list's fields to its child object", () => {
		expect(
			links(
				"/w/layouts/Log__c-Log Layout.layout-meta.xml",
				"<Layout><layoutItems><field>Name__c</field></layoutItems><relatedLists><fields>Message__c</fields><relatedList>LogEntry__c.Log__c</relatedList></relatedLists><relatedLists><fields>NAME</fields><relatedList>RelatedContactList</relatedList></relatedLists></Layout>",
			),
		).toEqual([
			"field:log__c.name__c Name__c",
			"field:logentry__c.log__c LogEntry__c.Log__c",
			"field:logentry__c.message__c Message__c",
			"field:*.name NAME ?",
		]);
	});

	it("reads flows, with the object stated after the fields", () => {
		expect(
			links(
				"/w/flows/F.flow-meta.xml",
				"<Flow><actionCalls><actionName>Do_It</actionName><actionType>apex</actionType></actionCalls><actionCalls><actionName>chatterPost</actionName><actionType>chatterPost</actionType></actionCalls><recordLookups><filters><field>B__c</field></filters><object>A__c</object></recordLookups><formulas><expression>{!x.C__c} + 1</expression></formulas></Flow>",
			),
		).toEqual([
			"class:do_it Do_It",
			"object:a__c A__c",
			"field:*.c__c C__c ?",
			"field:a__c.b__c B__c",
		]);
	});

	it("reads pages, Aura and Jest tests", () => {
		expect(
			links(
				"/w/pages/P.page",
				'<apex:page controller="Ctl" extensions="E1, E2"><!-- <c:no/> --><c:thing/>{!rec.B__c}</apex:page>',
			),
		).toEqual([
			"class:ctl Ctl",
			"class:e1 E1",
			"class:e2 E2",
			"component:c/thing c:thing",
			"field:*.b__c B__c ?",
		]);
		expect(
			links(
				"/w/lwc/a/__tests__/a.test.js",
				'import find from "@salesforce/apex/Svc.find";\njest.mock("c/other", () => ({}));',
			),
		).toEqual(["method:svc.find Svc.find", "component:c/other c/other"]);
	});

	it("keeps guesses apart from statements", () => {
		expect(
			links(
				"/w/objects/A__c/validationRules/V.validationRule-meta.xml",
				"<ValidationRule><errorConditionFormula>AND(B__c, P__r.C__c)</errorConditionFormula></ValidationRule>",
			),
		).toEqual(["field:a__c.b__c B__c ?", "field:*.c__c C__c ?"]);
	});

	it("takes translations from their path and ignores source attributes", () => {
		expect(
			links(
				"/w/objectTranslations/A__c-en_US/B__c.fieldTranslation-meta.xml",
				"",
			),
		).toEqual(["field:a__c.b__c "]);
		expect(metadataKind("/w/classes/A.cls-meta.xml")).toBeUndefined();
	});
});

describe("references from metadata", () => {
	const files: Record<string, string> = {
		"/w/app/classes/Svc.cls":
			"public class Svc { @InvocableMethod public static void go(List<Id> i) {} @AuraEnabled public static void find() {} }",
		"/w/app/classes/Other.cls":
			"public class Other { @AuraEnabled public static void find() {} }",
		"/w/app/objects/A__c/fields/B__c.field-meta.xml":
			"<CustomField><fullName>B__c</fullName><type>Text</type></CustomField>",
		"/w/app/flows/F.flow-meta.xml":
			"<Flow><actionCalls><actionName>Svc</actionName><actionType>apex</actionType></actionCalls></Flow>",
		"/w/app/layouts/A__c-L.layout-meta.xml":
			"<Layout><field>B__c</field></Layout>",
		"/w/app/layouts/Z__c-L.layout-meta.xml":
			"<Layout><field>B__c</field></Layout>",
		"/w/app/aura/One/One.cmp": '<aura:component controller="Svc"/>',
		"/w/app/aura/One/OneController.js":
			'({ a: function(c) { c.get("c.find"); } })',
		"/w/app/aura/Two/Two.cmp": '<aura:component controller="Other"/>',
		"/w/app/aura/Two/TwoController.js":
			'({ a: function(c) { c.get("c.find"); } })',
		"/w/app/lwc/item/item.js": "export default class {}",
		"/w/app/flexipages/P.flexipage-meta.xml":
			"<FlexiPage><componentName>item</componentName></FlexiPage>",
		"/w/ns/src/layouts/A__c-L.layout-meta.xml":
			"<Layout><field>B__c</field></Layout>",
		"/w/app/pages/P.page":
			'<apex:page controller="Svc" extensions="Other, Missing"></apex:page>',
		"/w/app/objects/R__mdt/fields/F__c.field-meta.xml":
			"<CustomField><fullName>F__c</fullName><type>Text</type></CustomField>",
		"/w/app/customMetadata/R.X.md-meta.xml":
			"<CustomMetadata><values><field>F__c</field><value>1</value></values></CustomMetadata>",
	};
	const ws = new SemanticWorkspace();
	ws.setModel(
		new WorkspaceModel([
			parseProject(
				"/w/sfdx-project.json",
				'{"packageDirectories":[{"path":"app"}]}',
			),
			parseProject(
				"/w/ns/sfdx-project.json",
				'{"namespace":"ns","packageDirectories":[{"path":"src"}]}',
			),
		]),
	);
	for (const [file, text] of Object.entries(files)) ws.update(file, text);
	const uses = async (file: string, needle: string) =>
		(
			await ws.references(
				file,
				files[file],
				files[file].indexOf(needle),
				async (f) => files[f],
			)
		).references
			.map((r) => `${r.file.replace(/^.*\//, "")}${r.certain ? "" : " ?"}`)
			.sort();

	it("links classes, invocable methods and Aura controllers", async () => {
		expect(await uses("/w/app/classes/Svc.cls", "Svc")).toEqual([
			"F.flow-meta.xml",
			"One.cmp",
			"P.page",
		]);
		expect(await uses("/w/app/classes/Svc.cls", "go(")).toEqual([
			"F.flow-meta.xml",
		]);
		expect(await uses("/w/app/classes/Svc.cls", "find()")).toEqual([
			"OneController.js ?",
		]);
	});

	it("links a field of one object in one namespace only", async () => {
		expect(
			await uses("/w/app/objects/A__c/fields/B__c.field-meta.xml", "B__c"),
		).toEqual(["A__c-L.layout-meta.xml"]);
	});

	it("goes from metadata and markup to what they name", () => {
		const define = (file: string, needle: string, delta = 1) =>
			ws
				.definitions(file, files[file], files[file].indexOf(needle) + delta)
				.map((d) => d.file.replace(/^.*\//, ""));
		expect(define("/w/app/flows/F.flow-meta.xml", "Svc")).toEqual(["Svc.cls"]);
		expect(define("/w/app/aura/One/One.cmp", "Svc")).toEqual(["Svc.cls"]);
		expect(define("/w/app/pages/P.page", "Svc")).toEqual(["Svc.cls"]);
		expect(define("/w/app/pages/P.page", "Other")).toEqual(["Other.cls"]);
		expect(define("/w/app/pages/P.page", "Missing")).toEqual([]);
		expect(define("/w/app/layouts/A__c-L.layout-meta.xml", "B__c")).toEqual([
			"B__c.field-meta.xml",
		]);
		expect(define("/w/app/customMetadata/R.X.md-meta.xml", "F__c")).toEqual([
			"F__c.field-meta.xml",
		]);
		expect(define("/w/app/flexipages/P.flexipage-meta.xml", "item")).toEqual([
			"item.js",
		]);
		// No such field on that object, or in that project; and guesses stay guesses.
		expect(define("/w/app/layouts/Z__c-L.layout-meta.xml", "B__c")).toEqual([]);
		expect(define("/w/ns/src/layouts/A__c-L.layout-meta.xml", "B__c")).toEqual(
			[],
		);
		expect(define("/w/app/aura/One/OneController.js", "find")).toEqual([]);
	});

	it("links components and forgets removed files", () => {
		const find = () =>
			ws.componentUses("/w/app/lwc/item/item.js").map((r) => r.file);
		expect(find()).toEqual(["/w/app/flexipages/P.flexipage-meta.xml"]);
		ws.remove("/w/app/flexipages/P.flexipage-meta.xml");
		expect(find()).toEqual([]);
	});
});
