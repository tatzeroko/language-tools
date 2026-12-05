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

const META = /\.([\w]+?)(?:-meta\.xml)?$/;

/** Kind of a metadata file by extension, e.g. `flow`; undefined when not read. */
export function metadataKind(path: string): string | undefined {
	if (/\/__tests__\/.*\.(?:js|ts)$/.test(path)) {
		return "jest";
	}
	if (/\/aura\/[^/]+\/[^/]+\.js$/.test(path)) {
		return "auraScript";
	}
	const kind = META.exec(path)?.[1];
	if (kind === undefined) {
		return undefined;
	}
	// Attributes of source that is indexed itself.
	if (/\.(?:cls|trigger|page|component|cmp|app|js)-meta\.xml$/.test(path)) {
		return undefined;
	}
	return READERS[kind] || kind === "fieldTranslation" ? kind : undefined;
}

/** Links of a file. Text is not needed for kinds named by their path. */
export function metadataLinks(path: string, text: string): MetadataLink[] {
	const kind = metadataKind(path);
	const out: MetadataLink[] = [];
	const emit: Emit = (type, name, offset, certain) => {
		// Build tokens such as %%%NAMESPACE%%% stand for the project's own prefix.
		const clean = name.replace(/%%%\w+%%%/g, "");
		if (!/^[\w./*:]+$/.test(clean) || clean === "") {
			return;
		}
		out.push({
			target: `${type}:${clean.toLowerCase()}`,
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
		return out;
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
	return out;
}

/** Whether the links of a file can be known without reading it. */
export const isNamedByPath = (path: string) =>
	path.includes("/objectTranslations/") && path.includes(".fieldTranslation");

/** Length in the text of a name that may have been qualified by us. */
function writtenLength(text: string, offset: number, name: string): number {
	const asWritten = name.replace("/", ":");
	for (const form of [name, asWritten]) {
		if (text.startsWith(form, offset)) {
			return form.length;
		}
	}
	return (
		name.length - Math.max(name.lastIndexOf("."), name.lastIndexOf("/")) - 1
	);
}

type Reader = (text: string, path: string, emit: Emit) => void;

/** Calls back for every leaf element, with the values of its siblings so far. */
function leaves(
	xml: string,
	visit: (tag: string, value: string, offset: number, parents: Node_[]) => void,
) {
	const stack: Node_[] = [];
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

type Node_ = { readonly tag: string; readonly values: Map<string, string> };

const CUSTOM = /\b(?:\w+\.)*\w+__[cre]\b/g;

/** Custom names in free text, which may mean the fields of that name. */
function possibleFields(
	text: string,
	base: number,
	object: string | undefined,
	emit: Emit,
) {
	for (const match of text.matchAll(CUSTOM)) {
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

const objectInPath = (path: string) =>
	/\/objects\/([^/]+)\//.exec(path)?.[1] ??
	/\/([^/]+)\.object(?:-meta\.xml)?$/.exec(path)?.[1];

const decode = (value: string) =>
	value.replace(/&quot;|&apos;|&amp;|&lt;|&gt;/g, (e) => " ".repeat(e.length));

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

/** Files about one object whose `field` elements are its fields. */
const fieldsOf =
	(object: (path: string) => string | undefined): Reader =>
	(text, path, emit) => {
		const owner = object(path);
		// A related list's fields belong to its child object, named after them.
		const listed: Array<{ value: string; offset: number; list: Node_ }> = [];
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
				possibleFields(decode(value), offset, owner, emit);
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

const layoutObject = (path: string) =>
	decodeURIComponent(
		/\/([^/]+)\.layout(?:-meta\.xml)?$/.exec(path)?.[1] ?? "",
	).split("-")[0] || undefined;

const actionObject = (path: string) => {
	const name = /\/([^/]+)\.quickAction(?:-meta\.xml)?$/.exec(path)?.[1];
	return name?.includes(".") ? name.split(".")[0] : undefined;
};

const flow: Reader = (text, _path, emit) => {
	// The object of a record element may follow the fields it applies to.
	const pending: Array<{ value: string; offset: number; node: Node_ }> = [];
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
				.find(({ tag: t }) => /^record|^start$/.test(t));
			if (record) {
				pending.push({ value, offset, node: record });
			}
		} else if (tag === "extensionName" && value.includes(":")) {
			emit("component", value.replace(":", "/"), offset, true);
		} else if (tag === "actionName") {
			// The kind of action is stated next to it, usually afterwards.
			const rest = text.slice(offset, offset + 400);
			const type =
				/^[^<]*<\/actionName>\s*<actionType>(\w+)/.exec(rest)?.[1] ??
				parent?.values.get("actionType");
			if (type === "apex") {
				emit("class", value, offset, true);
			} else if (type === "flow") {
				emit("flow", value, offset, true);
			}
		} else if (/expression|elementReference|formula|text/i.test(tag)) {
			possibleFields(decode(value), offset, undefined, emit);
		}
	});
	for (const { value, offset, node } of pending) {
		const object = node.values.get("object");
		emit("field", `${object ?? "*"}.${value}`, offset, object !== undefined);
	}
};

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
			possibleFields(decode(value), offset, undefined, emit);
		}
	});
};

/** Visualforce and Aura markup. */
const markup: Reader = (text, _path, emit) => {
	const blank = text.replace(/<!--[\s\S]*?-->/g, (m) => " ".repeat(m.length));
	for (const match of blank.matchAll(
		/\b(controller|extensions)\s*=\s*"([^"]*)"/g,
	)) {
		let at = match.index + match[0].length - 1 - match[2].length;
		for (const part of match[2].split(",")) {
			const name = part.trim();
			if (name) {
				emit("class", name, at + part.indexOf(name), true);
			}
			at += part.length + 1;
		}
	}
	for (const match of blank.matchAll(/\bstandardController\s*=\s*"(\w+)"/g)) {
		emit(
			"object",
			match[1],
			match.index + match[0].length - 1 - match[1].length,
			true,
		);
	}
	for (const match of blank.matchAll(/<(c|\w+):(\w+)/g)) {
		if (
			!/^(?:apex|aura|lightning|force|ui|ltng|forceChatter|flexipage|design|chatter|messaging|site|social|support|topics|knowledge|liveAgent|wave|clients|auraStorage|forceCommunity|lightningsnapin|lightningcommunity|sfdc|slds|xsl|xlink|svg)$/i.test(
				match[1],
			)
		) {
			emit("component", `${match[1]}/${match[2]}`, match.index + 1, true);
		}
	}
	for (const match of blank.matchAll(/\{!([^}]*)\}/g)) {
		possibleFields(match[1], match.index + 2, undefined, emit);
	}
	for (const match of blank.matchAll(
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

const formulaOf: Reader = (text, path, emit) => {
	const object = objectInPath(path);
	leaves(text, (tag, value, offset) => {
		if (/formula|filter/i.test(tag)) {
			possibleFields(decode(value), offset, object, emit);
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
	const type = /\/customMetadata\/(\w+)\.[^/]+$/.exec(path)?.[1];
	leaves(text, (tag, value, offset) => {
		if (tag === "field" && type !== undefined && /^\w+$/.test(value)) {
			emit("field", `${type}__mdt.${value}`, offset, true);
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
