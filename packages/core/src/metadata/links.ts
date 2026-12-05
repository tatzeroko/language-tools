import { lwcImports } from "../lwc/facts";
import { type NamedKind, namedModule, namedUsesInMarkup } from "./named";

/** A name in metadata, markup or a test, and what it stands for. */
export type MetadataLink = {
	/**
	 * Lower case: `class:x`, `method:x.y`, `object:o`, `field:o.f`,
	 * `component:ns/name` or `flow:f`. A field without its object is `field:*.f`.
	 * Labels, permissions and resources are `label:ns.name`, with an empty
	 * namespace when none is written.
	 */
	readonly target: string;
	readonly offset: number;
	readonly length: number;
	/** False when the format does not say what the name means, as in a formula. */
	readonly certain: boolean;
};

/** Records a link; `name` is as the reader found it, before cleaning. */
type Emit = (
	kind:
		| "class"
		| "method"
		| "object"
		| "field"
		| "component"
		| "flow"
		| NamedKind,
	name: string,
	offset: number,
	certain: boolean,
) => void;

/** The kind part of a metadata file name: `flow` in `x.flow-meta.xml`. */
const METADATA_SUFFIX = /\.([\w]+?)(?:-meta\.xml)?$/;

/** Kind of a metadata file by extension, e.g. `flow`; undefined when not read. */
export function metadataKind(path: string): string | undefined {
	if (/\/__tests__\/.*\.(?:js|ts)$/.test(path)) {
		return "jest";
	}
	if (/\/aura\/[^/]+\/[^/]+\.js$/.test(path)) {
		return "auraScript";
	}
	const kind = METADATA_SUFFIX.exec(path)?.[1];
	if (kind === undefined) {
		return undefined;
	}
	// Attributes of source that is indexed itself.
	if (/\.(?:cls|trigger|page|component|cmp|app|js)-meta\.xml$/.test(path)) {
		return undefined;
	}

	return READERS[kind] || kind === "fieldTranslation" ? kind : undefined;
}

/**
 * Links of a file. Text is not needed for kinds named by their path. Names
 * that are not plain API names (spaces, merge syntax, empty) are dropped.
 */
export function metadataLinks(path: string, text: string): MetadataLink[] {
	const kind = metadataKind(path);
	const links: MetadataLink[] = [];
	const emit: Emit = (type, name, offset, certain) => {
		// Build tokens such as %%%NAMESPACE%%% stand for the project's own prefix.
		const cleanName = name.replace(/%%%\w+%%%/g, "");
		if (!/^[\w./*:]+$/.test(cleanName) || cleanName === "") {
			return;
		}

		links.push({
			target: `${type}:${cleanName.toLowerCase()}`,
			offset,
			length: writtenLength(text, offset, name),
			certain,
		});
	};

	if (kind === "fieldTranslation") {
		const match =
			/\/objectTranslations\/(.+)-[a-z]{2}(?:_[A-Z]{2})?\/([^/]+)\.fieldTranslation/.exec(
				path,
			);
		if (match) {
			emit("field", `${match[1]}.${match[2]}`, 0, true);
		}
		return links;
	}

	if (kind) {
		READERS[kind]?.(text, path, emit);
	}
	if (kind && kind !== "jest") {
		for (const use of namedUsesInMarkup(text)) {
			emit(
				use.kind,
				`${use.namespace ?? ""}.${use.name}`,
				use.offset,
				use.certain,
			);
		}
	}

	return links;
}

/** Whether the links of a file can be known without reading it. */
export const isNamedByPath = (path: string) =>
	path.includes("/objectTranslations/") && path.includes(".fieldTranslation");

/**
 * Length in the text of a name that may have been qualified by us. A name
 * not found at `offset` as written, nor with its `/` written as `:`, is taken
 * to be its last segment only.
 */
function writtenLength(text: string, offset: number, name: string): number {
	const colonForm = name.replace("/", ":");
	for (const form of [name, colonForm]) {
		if (text.startsWith(form, offset)) {
			return form.length;
		}
	}

	return (
		name.length - Math.max(name.lastIndexOf("."), name.lastIndexOf("/")) - 1
	);
}

/** Finds the links of one kind of metadata file and reports each to `emit`. */
type Reader = (text: string, path: string, emit: Emit) => void;

/**
 * Calls back for every leaf element with non-blank text: its tag, trimmed
 * text and the offset of that text. `parents` are its open ancestors, outermost
 * first; each holds the values of its leaf children read so far. The array is
 * the parser's own stack, so a callback that keeps it must copy it.
 */
function leaves(
	xml: string,
	visit: (
		tag: string,
		value: string,
		offset: number,
		parents: XmlElement[],
	) => void,
) {
	const stack: XmlElement[] = [];
	// A comment, or a tag with the text after it; group 5 is set when a closing
	// tag follows that text, which makes the element a leaf.
	const pattern =
		/<!--[\s\S]*?-->|<(\/?)([\w:]+)[^<>]*?(\/?)>([^<]*)(?=(<\/)?)/g;
	for (const match of xml.matchAll(pattern)) {
		const [whole, close, tag, selfClosing, text] = match;
		if (tag === undefined) {
			continue;
		}
		if (close) {
			stack.pop();
			continue;
		}
		if (selfClosing) {
			continue;
		}

		const isLeaf = match[5] !== undefined && text.trim() !== "";
		// Where the trimmed text starts.
		const offset =
			match.index +
			whole.length -
			text.length +
			(text.length - text.trimStart().length);
		if (isLeaf) {
			visit(tag, text.trim(), offset, stack);
			const parent = stack[stack.length - 1];
			if (parent) {
				parent.values.set(tag, text.trim());
			}
		}
		stack.push({ tag, values: new Map() });
	}
}

/** An open element and the values of its leaf children read so far. */
type XmlElement = {
	readonly tag: string;
	readonly values: Map<string, string>;
};

/** A custom name (`__c`, `__r`, `__e`), possibly after a dotted path. */
const CUSTOM_NAME = /\b(?:\w+\.)*\w+__[cre]\b/g;

/**
 * Custom names in free text, which may mean the fields of that name. Each is
 * emitted as uncertain; a field is put on `object` only when written alone.
 */
function possibleFields(
	text: string,
	base: number,
	object: string | undefined,
	emit: Emit,
) {
	for (const match of text.matchAll(CUSTOM_NAME)) {
		const parts = match[0].split(".");
		const field = parts[parts.length - 1];
		if (!field.endsWith("__c")) {
			continue;
		}

		const offset = base + match.index + match[0].length - field.length;
		// `Other__r.Field__c` belongs to an object the text does not name.
		const owner = parts.length === 1 ? object : undefined;
		emit("field", `${owner ?? "*"}.${field}`, offset, false);
	}
}

/** The object a file belongs to: its folder under `objects/`, or its own name. */
const objectInPath = (path: string) =>
	/\/objects\/([^/]+)\//.exec(path)?.[1] ??
	/\/([^/]+)\.object(?:-meta\.xml)?$/.exec(path)?.[1];

/**
 * Replaces XML entities with spaces of the same length, so that offsets into
 * the value stay offsets into the file and an entity never joins two names.
 */
const blankEntities = (value: string) =>
	value.replace(/&quot;|&apos;|&amp;|&lt;|&gt;/g, (entity) =>
		" ".repeat(entity.length),
	);

/** Permission sets, their groups and profiles: classes, objects and fields granted. */
const permissions: Reader = (text, _path, emit) =>
	leaves(text, (tag, value, offset, parents) => {
		const parent = parents[parents.length - 1]?.tag;
		if (tag === "apexClass") {
			emit("class", value, offset, true);
		} else if (tag === "field" && parent === "fieldPermissions") {
			emit("field", value, offset, true);
		} else if (tag === "object" && parent === "objectPermissions") {
			emit("object", value, offset, true);
		}
	});

/**
 * Files about one object whose `field` elements are its fields. `object`
 * finds that object from the path; fields are uncertain where it cannot.
 */
const fieldsOf =
	(object: (path: string) => string | undefined): Reader =>
	(text, path, emit) => {
		const owner = object(path);
		// A related list's fields belong to its child object, named after them.
		const listed: Array<{ value: string; offset: number; list: XmlElement }> =
			[];
		leaves(text, (tag, value, offset, parents) => {
			if (/^(?:field|fields|columns|valueField|masterLabelField)$/.test(tag)) {
				if (!/^[\w%]+$/.test(value)) {
					return;
				}
				const list = [...parents]
					.reverse()
					.find((parent) => parent.tag === "relatedLists");
				if (list) {
					listed.push({ value, offset, list });
				} else {
					emit(
						"field",
						`${owner ?? "*"}.${value}`,
						offset,
						owner !== undefined,
					);
				}
			} else if (/formula|filter/i.test(tag)) {
				possibleFields(blankEntities(value), offset, owner, emit);
			}
			// Only `Child__c.Lookup__c` names a field; standard lists name none.
			else if (tag === "relatedList" && value.includes(".")) {
				emit("field", value, offset, true);
			} else if (
				/^(?:lightningComponent|lightningWebComponent|lwc)$/.test(tag)
			) {
				emit(
					"component",
					value.includes(":") ? value.replace(":", "/") : `c/${value}`,
					offset,
					true,
				);
			} else if (tag === "targetObject") {
				emit("object", value, offset, true);
			}
		});

		for (const { value, offset, list } of listed) {
			// `Child__c.Lookup__c` names the child; standard lists such as
			// RelatedContactList do not, so their fields stay untyped.
			const child = /^([\w%]+)\.[\w%]+$/.exec(
				list.values.get("relatedList") ?? "",
			)?.[1];
			emit("field", `${child ?? "*"}.${value}`, offset, child !== undefined);
		}
	};

/** `Account-Account Layout.layout` belongs to `Account`. */
const layoutObject = (path: string) =>
	decodeURIComponent(
		/\/([^/]+)\.layout(?:-meta\.xml)?$/.exec(path)?.[1] ?? "",
	).split("-")[0] || undefined;

/** `Account.Call.quickAction` belongs to `Account`; global actions to none. */
const actionObject = (path: string) => {
	const name = /\/([^/]+)\.quickAction(?:-meta\.xml)?$/.exec(path)?.[1];
	return name?.includes(".") ? name.split(".")[0] : undefined;
};

/** Flows: classes, objects, subflows, components, record fields and formulas. */
const flow: Reader = (text, _path, emit) => {
	// The object of a record element may follow the fields it applies to.
	const pending: Array<{ value: string; offset: number; node: XmlElement }> =
		[];
	leaves(text, (tag, value, offset, parents) => {
		const parent = parents[parents.length - 1];
		if (tag === "apexClass") {
			emit("class", value, offset, true);
		} else if (tag === "object" || tag === "objectType") {
			emit("object", value, offset, true);
		} else if (tag === "flowName") {
			emit("flow", value, offset, true);
		} else if (tag === "field" && /^[\w]+$/.test(value)) {
			const record = [...parents]
				.reverse()
				.find(({ tag: ancestorTag }) => /^record|^start$/.test(ancestorTag));
			if (record) {
				pending.push({ value, offset, node: record });
			}
		} else if (tag === "extensionName" && value.includes(":")) {
			emit("component", value.replace(":", "/"), offset, true);
		} else if (tag === "actionName") {
			// The kind of action is stated next to it, usually afterwards.
			const following = text.slice(offset, offset + 400);
			const actionType =
				/^[^<]*<\/actionName>\s*<actionType>(\w+)/.exec(following)?.[1] ??
				parent?.values.get("actionType");
			if (actionType === "apex") {
				emit("class", value, offset, true);
			} else if (actionType === "flow") {
				emit("flow", value, offset, true);
			}
		} else if (/expression|elementReference|formula|text/i.test(tag)) {
			possibleFields(blankEntities(value), offset, undefined, emit);
		}
	});

	for (const { value, offset, node } of pending) {
		const object = node.values.get("object");
		emit("field", `${object ?? "*"}.${value}`, offset, object !== undefined);
	}
};

/** Lightning pages: components, record fields and the page's object. */
const flexipage: Reader = (text, _path, emit) => {
	const object = /<sobjectType>([^<]+)</.exec(text)?.[1];
	leaves(text, (tag, value, offset) => {
		if (tag === "componentName") {
			const [namespace, name] = value.split(":");
			// Without a prefix it is the project's own component.
			emit(
				"component",
				name ? `${namespace}/${name}` : `c/${value}`,
				offset,
				true,
			);
		} else if (tag === "fieldItem" && value.startsWith("Record.")) {
			emit(
				"field",
				`${object ?? "*"}.${value.slice(7)}`,
				offset + 7,
				object !== undefined && !value.slice(7).includes("."),
			);
		} else if (tag === "sobjectType") {
			emit("object", value, offset, true);
		} else if (tag === "leftValue" || tag === "rightValue") {
			possibleFields(blankEntities(value), offset, undefined, emit);
		}
	});
};

/** Visualforce and Aura markup. */
const markup: Reader = (text, _path, emit) => {
	const uncommented = text.replace(/<!--[\s\S]*?-->/g, (comment) =>
		" ".repeat(comment.length),
	);

	for (const match of uncommented.matchAll(
		/\b(controller|extensions)\s*=\s*"([^"]*)"/g,
	)) {
		// `extensions` lists classes separated by commas.
		let partOffset = match.index + match[0].length - 1 - match[2].length;
		for (const part of match[2].split(",")) {
			const name = part.trim();
			if (name) {
				emit("class", name, partOffset + part.indexOf(name), true);
			}
			partOffset += part.length + 1;
		}
	}
	for (const match of uncommented.matchAll(
		/\bstandardController\s*=\s*"(\w+)"/g,
	)) {
		emit(
			"object",
			match[1],
			match.index + match[0].length - 1 - match[1].length,
			true,
		);
	}
	for (const match of uncommented.matchAll(/<(c|\w+):(\w+)/g)) {
		// Salesforce's own namespaces and XML ones are not project components.
		if (
			!/^(?:apex|aura|lightning|force|ui|ltng|forceChatter|flexipage|design|chatter|messaging|site|social|support|topics|knowledge|liveAgent|wave|clients|auraStorage|forceCommunity|lightningsnapin|lightningcommunity|sfdc|slds|xsl|xlink|svg)$/i.test(
				match[1],
			)
		) {
			emit("component", `${match[1]}/${match[2]}`, match.index + 1, true);
		}
	}
	for (const match of uncommented.matchAll(/\{!([^}]*)\}/g)) {
		possibleFields(match[1], match.index + 2, undefined, emit);
	}
	for (const match of uncommented.matchAll(
		/\$RemoteAction\.(?:\w+\.)?(\w+)\.(\w+)/g,
	)) {
		emit(
			"method",
			`${match[1]}.${match[2]}`,
			match.index + match[0].lastIndexOf(match[2]),
			false,
		);
	}
};

/** Aura controllers and helpers: `c.name` actions and custom names. */
const auraScript: Reader = (text, _path, emit) => {
	// `c.name` is an Apex method of the bundle's controller, or a client handler.
	for (const match of text.matchAll(/\.get\(\s*(["'])c\.(\w+)\1/g)) {
		emit(
			"method",
			`*.${match[2]}`,
			match.index + match[0].lastIndexOf(match[2]),
			false,
		);
	}
	possibleFields(text, 0, undefined, emit);
};

/** Jest tests: modules they import or mock, read as the components, Apex and schema they name. */
const jest: Reader = (text, _path, emit) => {
	const modules = lwcImports(text).map(({ module, offset }) => ({
		module,
		offset,
	}));
	for (const match of text.matchAll(/jest\.\w+\(\s*(["'])([^"'\n]+)\1/g)) {
		modules.push({
			module: match[2],
			offset: match.index + match[0].length - 1 - match[2].length,
		});
	}

	for (const { module, offset } of modules) {
		const named = namedModule(module);
		if (named) {
			emit(
				named.kind,
				`${named.namespace ?? ""}.${named.name}`,
				offset + named.at,
				true,
			);
		}
		const apex = /^@salesforce\/apex\/(?:\w+\.)?(\w+\.\w+)$/.exec(module);
		const schema = /^@salesforce\/schema\/(\w+\.\w+)$/.exec(module);
		if (apex) {
			emit("method", apex[1], offset + module.length - apex[1].length, true);
		} else if (schema) {
			emit("field", schema[1], offset + module.length - schema[1].length, true);
		} else if (/^c\/\w+$/.test(module)) {
			emit("component", module, offset, true);
		}
	}
};

/** Objects and fields: lookups, roll-up summaries and formulas. */
const formulaOf: Reader = (text, path, emit) => {
	const object = objectInPath(path);
	leaves(text, (tag, value, offset) => {
		if (/formula|filter/i.test(tag)) {
			possibleFields(blankEntities(value), offset, object, emit);
		} else if (tag === "referenceTo") {
			emit("object", value, offset, true);
		} else if (
			/^(?:summarizedField|summaryForeignKey|field)$/.test(tag) &&
			value.includes(".")
		) {
			emit("field", value, offset, true);
		}
	});
};

/** Values of custom metadata records are often names used dynamically. */
const record: Reader = (text, path, emit) => {
	// `customMetadata/Type.Record.md-meta.xml` is a record of `Type__mdt`.
	const typeName = /\/customMetadata\/(\w+)\.[^/]+$/.exec(path)?.[1];
	leaves(text, (tag, value, offset) => {
		if (tag === "field" && typeName !== undefined && /^\w+$/.test(value)) {
			emit("field", `${typeName}__mdt.${value}`, offset, true);
			return;
		}
		if (tag !== "value" || !/^[\w.]{3,80}$/.test(value)) {
			return;
		}

		if (value.endsWith("__c")) {
			emit("object", value, offset, false);
			const parts = value.split(".");
			emit(
				"field",
				`${parts.length === 2 ? parts[0] : "*"}.${parts[parts.length - 1]}`,
				offset + value.length - parts[parts.length - 1].length,
				false,
			);
		} else if (/^[A-Za-z]\w*$/.test(value)) {
			emit("class", value, offset, false);
		}
	});
};

const inObject = fieldsOf(objectInPath);

/** Readers by the kind `metadataKind` derives from a file name. */
const READERS: Record<string, Reader> = {
	permissionset: permissions,
	permissionsetgroup: permissions,
	mutingpermissionset: permissions,
	profile: permissions,
	layout: fieldsOf(layoutObject),
	quickAction: fieldsOf(actionObject),
	compactLayout: inObject,
	fieldSet: inObject,
	listView: inObject,
	recordType: inObject,
	validationRule: inObject,
	webLink: inObject,
	workflow: fieldsOf((path) => /\/([^/]+)\.workflow/.exec(path)?.[1]),
	object: formulaOf,
	field: formulaOf,
	flow,
	flexipage,
	page: markup,
	component: markup,
	cmp: markup,
	app: markup,
	auraScript,
	jest,
	md: record,
};
