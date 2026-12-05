/**
 * Return types of common platform members, written from the public Apex
 * reference. A missing entry means "unknown", never a wrong type, so overloads
 * with different results are left out. experiments/oracle checks the entries.
 */
const SIGNATURES: Record<string, string> = {
	// Receivers are lower case; `system.` and `schema.` prefixes are removed.
	string:
		"String: abbreviate capitalize center deletewhitespace difference escapecsv escapehtml4 escapejava escapesinglequotes escapexml format join left leftpad mid normalizespace remove removeend removestart repeat replace replaceall replacefirst reverse right rightpad striphtmltags substring substringafter substringafterlast substringbefore substringbeforelast substringbetween swapcase tolowercase touppercase trim uncapitalize unescapehtml4 valueof valueofgmt; Boolean: contains containsany containsignorecase containsnone containsonly endswith endswithignorecase equals equalsignorecase isalllowercase isalluppercase isalpha isalphanumeric isblank isempty isnotblank isnotempty isnumeric iswhitespace startswith startswithignorecase; Integer: charat codepointat compareto countmatches getlevenshteindistance hashcode indexof indexofignorecase lastindexof length; List<String>: split splitbycharactertype",
	id: "Id: valueof; Schema.SObjectType: getsobjecttype; String: to15",
	integer: "Integer: valueof; String: format",
	long: "Long: valueof; Integer: intvalue; String: format",
	double: "Double: valueof; Integer: intvalue; String: format",
	decimal:
		"Decimal: valueof setscale striptrailingzeros divide; Integer: intvalue scale precision; Double: doublevalue; Long: longvalue; String: format toplainstring",
	date: "Date: today newinstance adddays addmonths addyears tostartofmonth tostartofweek valueof parse; Integer: day month year daysbetween daysinmonth dayofyear monthsbetween; Boolean: isleapyear issameday; String: format",
	datetime:
		"Datetime: now newinstance newinstancegmt adddays addhours addminutes addmonths addseconds addyears valueof valueofgmt parse; Date: date dategmt; Time: time timegmt; Long: gettime; Integer: day daygmt hour hourgmt minute minutegmt month monthgmt second millisecond year yeargmt; String: format formatgmt formatlong; Boolean: issameday",
	time: "Time: newinstance addhours addminutes addseconds addmilliseconds; Integer: hour minute second millisecond",
	blob: "Blob: valueof topdf; Integer: size; String: tostring",
	system:
		"Datetime: now; Date: today; Boolean: isbatch isfuture isqueueable isscheduled; Long: currenttimemillis; String: schedule; Id: enqueuejob",
	math: "Double: random",
	json: "String: serialize serializepretty; Object: deserializeuntyped; JSONGenerator: creategenerator; JSONParser: createparser",
	type: "System.Type: forname; String: getname; Object: newinstance",
	userinfo:
		"String: getdefaultcurrency getfirstname getlanguage getlastname getlocale getname getorganizationid getorganizationname getprofileid getsessionid getuitheme getuserid getusername getuseremail getuserroleid getusertype; System.TimeZone: gettimezone; Boolean: ismulticurrencyorganization",
	timezone: "String: getid getdisplayname; Integer: getoffset",
	uuid: "System.UUID: randomuuid fromstring; String: tostring",
	url: "System.URL: getcurrentrequesturl getorgdomainurl; String: getauthority getfile gethost getpath getprotocol getquery getref toexternalform",
	pattern:
		"System.Pattern: compile; System.Matcher: matcher; Boolean: matches; String: pattern quote; List<String>: split",
	matcher:
		"Boolean: find hitend lookingat matches requireend; Integer: end groupcount start; String: group replaceall replacefirst",
	request:
		"System.Request: getcurrent; String: getrequestid; Quiddity: getquiddity",
	test: "Boolean: isrunningtest; Id: getstandardpricebookid",
	database:
		"Database.QueryLocator: getquerylocator; Savepoint: setsavepoint; Integer: countquery; Id: executebatch",
	limits:
		"Integer: getaggregatequeries getcallouts getcputime getdmlrows getdmlstatements getfuturecalls getheapsize getlimitaggregatequeries getlimitcallouts getlimitcputime getlimitdmlrows getlimitdmlstatements getlimitfuturecalls getlimitheapsize getlimitqueries getlimitqueryrows getlimitqueueablejobs getlimitsoslqueries getqueries getqueryrows getqueueablejobs getsoslqueries",
	"database.saveresult":
		"List<Database.Error>: geterrors; Id: getid; Boolean: issuccess",
	"database.deleteresult":
		"List<Database.Error>: geterrors; Id: getid; Boolean: issuccess",
	"database.undeleteresult":
		"List<Database.Error>: geterrors; Id: getid; Boolean: issuccess",
	"database.upsertresult":
		"List<Database.Error>: geterrors; Id: getid; Boolean: issuccess iscreated",
	"database.error":
		"List<String>: getfields; String: getmessage; StatusCode: getstatuscode",
	http: "HttpResponse: send",
	httprequest:
		"String: getbody getendpoint getheader getmethod; Blob: getbodyasblob",
	httpresponse:
		"String: getbody getheader getstatus; Integer: getstatuscode; Blob: getbodyasblob; List<String>: getheaderkeys",
	sobject:
		"Schema.SObjectType: getsobjecttype; Map<String,Object>: getpopulatedfieldsasmap; Boolean: isclone isset haserrors; Id: getclonesourceid; List<Database.Error>: geterrors; SObject: getsobject; List<SObject>: getsobjects; Object: get put",
	sobjecttype: "Schema.DescribeSObjectResult: getdescribe; SObject: newsobject",
	sobjectfield: "Schema.DescribeFieldResult: getdescribe; String: tostring",
	describesobjectresult:
		"Schema.SObjectTypeFields: .fields; Schema.SObjectTypeFieldSets: .fieldsets; String: getkeyprefix getlabel getlabelplural getlocalname getname; Boolean: isaccessible iscreateable iscustom iscustomsetting isdeletable isqueryable issearchable isundeletable isupdateable; Schema.SObjectType: getsobjecttype; List<Schema.ChildRelationship>: getchildrelationships; List<Schema.RecordTypeInfo>: getrecordtypeinfos; Map<String,Schema.RecordTypeInfo>: getrecordtypeinfosbyname getrecordtypeinfosbydevelopername; Map<Id,Schema.RecordTypeInfo>: getrecordtypeinfosbyid",
	sobjecttypefields: "Map<String,Schema.SObjectField>: getmap",
	sobjecttypefieldsets: "Map<String,Schema.FieldSet>: getmap",
	describefieldresult:
		"String: getcalculatedformula getinlinehelptext getlabel getlocalname getname getrelationshipname; Integer: getbytelength getdigits getlength getprecision getscale getrelationshiporder; Boolean: isaccessible isautonumber iscalculated iscasesensitive iscreateable iscustom isexternalid isfilterable isgroupable ishtmlformatted isidlookup isnamefield isnamepointing isnillable issortable isunique isupdateable; Schema.SObjectField: getsobjectfield getcontroller; List<Schema.SObjectType>: getreferenceto; List<Schema.PicklistEntry>: getpicklistvalues; Schema.SObjectType: getsobjecttype; Schema.DisplayType: gettype; Schema.SOAPType: getsoaptype",
	childrelationship:
		"Schema.SObjectType: getchildsobject; Schema.SObjectField: getfield; String: getrelationshipname; Boolean: iscascadedelete",
	recordtypeinfo:
		"String: getname getdevelopername; Id: getrecordtypeid; Boolean: isactive isavailable isdefaultrecordtypemapping ismaster",
	picklistentry: "String: getlabel getvalue; Boolean: isactive isdefaultvalue",
	fieldset:
		"List<Schema.FieldSetMember>: getfields; String: getdescription getlabel getname getnamespace; Schema.SObjectType: getsobjecttype",
	fieldsetmember:
		"String: getfieldpath getlabel; Schema.DisplayType: gettype; Schema.SObjectField: getsobjectfield",
	schema: "Map<String,Schema.SObjectType>: getglobaldescribe",
	exception:
		"String: getmessage getstacktracestring gettypename; Exception: getcause; Integer: getlinenumber",
};

/** Members that are accessed without a call. */
const PROPERTIES = new Set(["fields", "fieldsets"]);

/**
 * `SIGNATURES` parsed once at load: receiver key to lower-case member name to
 * result type. A leading `.` marks a property and is dropped from the name.
 */
const RETURN_TYPES = new Map<string, ReadonlyMap<string, string>>();
for (const [receiver, groups] of Object.entries(SIGNATURES)) {
	const members = new Map<string, string>();
	for (const group of groups.split("; ")) {
		const separator = group.indexOf(": ");
		const result = group.slice(0, separator);
		for (const entry of group.slice(separator + 2).split(" ")) {
			members.set(entry.replace(/^\./, ""), result);
		}
	}
	RETURN_TYPES.set(receiver, members);
}

/** A type name as `SIGNATURES` spells receivers. */
const receiverKey = (type: string) =>
	type.toLowerCase().replace(/^(?:system|schema)\./, "");

/** Whether a name can be a platform class used for static calls. */
export const isPlatformClass = (name: string) =>
	RETURN_TYPES.has(receiverKey(name));

/**
 * Whether a type name has a suffix only SObjects carry (custom objects, events,
 * metadata types, shares, history and the like). Standard objects such as
 * `Account` have no suffix and are not recognised here.
 */
export const isSObjectName = (type: string) =>
	/__(?:c|e|mdt|b|x|share|history|feed|changeevent)$/i.test(type);

/**
 * Type of a platform member, or undefined when not known for certain.
 *
 * A call never matches `fields` or `fieldsets`, and a non-call matches only
 * those two. When the receiver has no entry, or its entry lacks the member,
 * the lookup falls back to the members every SObject has when `isSObject` is
 * set or its name has an SObject suffix, and otherwise to those of
 * `Exception` when its name ends in `Exception`.
 */
export function platformMember(
	receiver: string,
	name: string,
	isCall: boolean,
	isSObject: boolean,
): string | undefined {
	const receiverType = receiverKey(receiver);
	const memberName = name.toLowerCase();

	const isRightAccessForm = isCall !== PROPERTIES.has(memberName);
	if (!isRightAccessForm) {
		return undefined;
	}

	const declared = RETURN_TYPES.get(receiverType)?.get(memberName);
	if (declared) {
		return declared;
	}

	if (isSObject || isSObjectName(receiverType)) {
		return RETURN_TYPES.get("sobject")?.get(memberName);
	}

	return /^\w*exception$/.test(receiverType)
		? RETURN_TYPES.get("exception")?.get(memberName)
		: undefined;
}
