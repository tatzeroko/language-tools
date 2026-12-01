// Questions with answers that were not taken from our own index: plain text search,
// an XML parser, a closure script, reading the source, or a traced run (see `truth`).
const lines = (file, ...n) => n.map((x) => `${file}:${x}`);
export const TASKS = [
	{
		id: "find-class",
		kind: "text",
		project: "NPSP",
		truth: "file name",
		ask: "Which file declares the Apex class UTIL_Namespace? Answer with the file name.",
		answer: ["UTIL_Namespace.cls"],
	},
	{
		id: "lwc-imports",
		kind: "text",
		project: "NPSP",
		truth: "text search",
		ask: "Which LWC bundles import any Apex method of GE_GiftEntryController? Ignore files in __tests__. Answer with bundle names.",
		answer:
			"geBatchWizard geElevateBatch geFormRenderer geFormService geGatewaySelectWidget geGatewaySettings geGift geGiftBatch geGiftEntryFormApp geListView geReviewDonations geSettings geTemplateBuilder geTemplateBuilderService geTemplateBuilderTemplateInfo utilTemplateBuilder".split(
				" ",
			),
	},
	{
		id: "perm-field",
		kind: "text",
		project: "NPSP",
		truth: "XML parser",
		ask: "Which permission set files have field permissions for DataImport__c.Payment_Elevate_Batch_ID__c? Field names may carry a build-time namespace token. Answer with file names.",
		answer: [
			"Edit_Donations",
			"NPSP_Data_Import",
			"Edit_Donations_and_Payments",
			"View_Donations",
			"Gift_Entry_Recommended",
		].map((x) => `${x}.permissionset`),
	},
	{
		id: "flow-apex",
		kind: "text",
		project: "NebulaLogger",
		truth: "XML parser",
		ask: "Which flow files call the Apex action FlowLogEntry? Answer with file names.",
		answer: [
			"Account_Process_Logger_Example.flow-meta.xml",
			"LogEntryHandler_Screen_Tests_for_Flow.flow-meta.xml",
		],
	},
	{
		id: "subclasses",
		kind: "semantic",
		project: "NPSP",
		truth: "closure over extends",
		ask: "List every class (including inner and test classes) that extends TDTM_Runnable directly or through other classes. Answer with class names.",
		answer:
			"ACCT_AccountMerge_TDTM ACCT_Accounts_TDTM ACCT_CascadeDeleteLookups_TDTM ACCT_IndividualAccounts_TDTM ADDR_Account_TDTM ADDR_Addresses_TDTM ADDR_Contact_TDTM ADDR_Validator_TDTM AFFL_Affiliations_TDTM ALLO_Allocations_TDTM ALLO_Multicurrency_TDTM ALLO_PaymentSync_TDTM AN_AutoNumber_TDTM BDI_DataImportBatchStatus_TDTM BDI_DataImportBatch_TDTM BGE_FormTemplate_TDTM CAM_CascadeDeleteLookups_TDTM CDL_CascadeDeleteLookups_TDTM CON_CascadeDeleteLookups_TDTM CON_ContactMerge_TDTM CON_DoNotContact_TDTM CRLP_Rollup_TDTM EP_EngagementPlanTaskValidation_TDTM EP_EngagementPlans_TDTM EP_TaskDependency_TDTM EP_TaskRollup_TDTM ERR_ParentAccountUpdater2_TEST ERR_ParentAccountUpdater_TEST GAU_TDTM HH_HHObject_TDTM HH_Households_TDTM HH_OppContactRoles_TDTM LVL_Level_TDTM MTCH_Opportunity_TDTM OPP_AccountSoftCredit_TDTM OPP_CampaignMember_TDTM OPP_CascadeDeleteLookups_TDTM OPP_OpportunityContactRoles_TDTM PMT_CascadeDeleteLookups_TDTM PMT_Payment_TDTM PSC_Opportunity_TDTM PSC_PartialSoftCredit_TDTM RD2_RecurringDonationsOpp_TDTM RD2_RecurringDonations_TDTM RD_CascadeDeleteLookups_TDTM RD_RecurringDonations_Opp_TDTM RD_RecurringDonations_TDTM REL_Relationships_Cm_TDTM REL_Relationships_Con_TDTM REL_Relationships_TDTM RLLP_OppRollup_TDTM TEST_Account_TDTM USER_InActiveUser_TDTM".split(
				" ",
			),
	},
	{
		id: "overload-calls",
		kind: "semantic",
		project: "fflib-apex-common",
		truth: "read, and traced",
		ask: "fflib_QueryFactory.selectFields has four overloads. List every call that invokes the overload taking List<String>. Answer with File.cls:line of the method name in each call.",
		answer: lines("fflib_QueryFactoryTest.cls", 37, 228, 521, 652),
	},
	{
		id: "same-name",
		kind: "semantic",
		project: "fflib-apex-common",
		truth: "read, and traced",
		ask: "List every call to a getField method of the class fflib_SObjectDescribe (any overload, not getField of other classes). Answer with File.cls:line, each line once.",
		answer: [
			...lines("fflib_SecurityUtils.cls", 224, 257, 291),
			...lines("fflib_SObjectDescribe.cls", 102),
			...lines("fflib_QueryFactory.cls", 106, 123, 867),
			...lines("fflib_SObjectDescribeTest.cls", 215, 240, 243, 247, 250),
		],
	},
	{
		id: "which-overload",
		kind: "semantic",
		project: "fflib-apex-common",
		truth: "traced run",
		ask: "In fflib_SObjectUnitOfWorkTest.cls line 498, which declaration in fflib_SObjectUnitOfWork.cls does the call to registerDirty invoke? Answer with File.cls:line of the declared method name.",
		answer: lines("fflib_SObjectUnitOfWork.cls", 461),
	},
	{
		id: "interface-calls",
		kind: "semantic",
		project: "fflib-apex-common",
		truth: "read, and traced",
		ask: "List every call that invokes registerRelationship(SObject, SObjectField, SObject), through the class or its interface. Answer with File.cls:line.",
		answer: [
			...lines("fflib_SObjectUnitOfWork.cls", 384, 517, 638),
			...lines("fflib_SObjectUnitOfWorkTest.cls", 287),
		],
	},
	{
		id: "field-everywhere",
		kind: "text",
		project: "NPSP",
		truth: "text search, all hits are this field",
		ask: "List every Apex class, LWC script and field metadata file that uses or declares the custom field Payment_Elevate_Batch_ID__c (letter case varies). Ignore translations, permission sets, and files in __tests__. Answer with file names.",
		answer: [
			"Gifts.cls",
			"geFormRenderer.js",
			"Gifts_TEST.cls",
			"GiftBatch_TEST.cls",
			"GiftSelector.cls",
			"Gift_Test.cls",
			"GiftSelector_TEST.cls",
			"Gift.cls",
			"geElevateBatch.js",
			"Payment_Elevate_Batch_ID__c.field-meta.xml",
		],
	},
];
