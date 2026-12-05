import {
	completeInTemplate,
	lwcImports,
	NAMED_FILE,
	namedExport,
	normalizePath,
	type ProjectTypings,
	type Span,
	type TemplateCompletion,
	VIRTUAL_FOLDER,
} from "@tatzeroko/core";
import { readText } from "./indexing";
import type { ScriptSignature, WorkspaceState } from "./types";

/**
 * An Apex method's module declares a constant whose call signature comes
 * first: `declare const name: { (params: …): Promise<…>; new (…`.
 */
const APEX_METHOD_DECLARATION_PATTERN =
	/^declare const (\w+): \{ (.*); new \(/m;

/** References to the shared namespace of the generated declarations. */
const NAMESPACE_PREFIX_PATTERN = /\b_\./g;

/** Comment closers are escaped as `*\/` inside generated JSDoc. */
const ESCAPED_COMMENT_END_PATTERN = /\*\\\//g;

export const definitions = (
	state: WorkspaceState,
	file: string,
	text: string,
	offset: number,
): Span[] => state.workspace.definitions(file, text, offset);

export const references = async (
	state: WorkspaceState,
	file: string,
	text: string,
	offset: number,
): Promise<ReadonlyArray<Span>> => {
	const report = await state.workspace.references(file, text, offset, (path) =>
		readText(state, path),
	);
	return report.references;
};

export const templateCompletion = (
	state: WorkspaceState,
	file: string,
	text: string,
	offset: number,
): TemplateCompletion | undefined => {
	const { lwc, model } = state.workspace;
	return completeInTemplate(lwc, model, file, text, offset);
};

export const templateHover = (
	state: WorkspaceState,
	file: string,
	text: string,
	offset: number,
): Promise<string | undefined> =>
	state.workspace.templateHover(file, text, offset, (path) =>
		readText(state, path),
	);

/**
 * What a script's import refers to, for hovers TypeScript cannot give: the
 * declaration of an Apex method, or a label's or field's type and text.
 *
 * Read from the published declarations, so it agrees with what TypeScript is
 * told.
 */
export const describeScriptImport = (
	state: WorkspaceState,
	file: string,
	text: string,
	offset: number,
): ScriptSignature | undefined => {
	const { workspace } = state;

	const module = workspace.moduleAt(file, text, offset);
	const projectRoot = workspace.model.projectOf(file)?.root;
	const typings = state.typings.find(({ root }) => root === projectRoot);
	if (!module || !typings) {
		return undefined;
	}

	const moduleFile = typings.modules[module];
	const apexMethod = APEX_METHOD_DECLARATION_PATTERN.exec(
		typings.files[moduleFile] ?? "",
	);
	if (apexMethod) {
		const [, name, callSignature] = apexMethod;
		return {
			signature: `${name}${callSignature}`.replace(
				NAMESPACE_PREFIX_PATTERN,
				"",
			),
		};
	}

	const namedDeclaration = findNamedDeclaration(typings, namedExport(module));
	if (!namedDeclaration) {
		return undefined;
	}

	const localName =
		lwcImports(text).find((entry) => entry.module === module)?.local ??
		"default";

	return {
		signature: `const ${localName}: ${namedDeclaration.type}`,
		...(namedDeclaration.documentation
			? { documentation: namedDeclaration.documentation }
			: {}),
	};
};

/**
 * Finds `export declare const name: type;` in the project's named file, with
 * the text of the JSDoc comment directly above it.
 */
const findNamedDeclaration = (
	typings: ProjectTypings,
	exportName: string,
): { readonly type: string; readonly documentation?: string } | undefined => {
	const namedText =
		typings.files[`${typings.root}${VIRTUAL_FOLDER}${NAMED_FILE}`];
	if (!namedText) {
		return undefined;
	}

	// A comment's lines all start with " *", so it cannot reach past the
	// declaration above. Export names may contain `$`, never other specials.
	const escapedName = exportName.replace(/\$/g, "\\$");
	const pattern = new RegExp(
		`(?:^/\\*\\*\\n((?: \\*.*\\n)*?) \\*/\\n)?^export declare const ${escapedName}: (.*);$`,
		"m",
	);
	const match = pattern.exec(namedText);
	if (!match) {
		return undefined;
	}

	const [, commentLines, type] = match;
	const documentation = commentLines
		?.trimEnd()
		.split("\n")
		.map((line) => line.replace(/^ \* ?/, ""))
		.join("\n")
		.replace(ESCAPED_COMMENT_END_PATTERN, "*/");

	return { type, documentation };
};

/** True when both files belong to the same Salesforce project. */
export const sameProject = (
	state: WorkspaceState,
	sourceFile: string,
	targetFile: string,
): boolean => {
	const { model } = state.workspace;
	return model.projectOf(sourceFile) === model.projectOf(targetFile);
};

/**
 * True when the package of `sourceFile` declares a dependency on the package
 * of `targetFile`, so the org compiles one against the other.
 */
export const declaresDependency = (
	state: WorkspaceState,
	sourceFile: string,
	targetFile: string,
): boolean => {
	const { model } = state.workspace;
	const sourceUnit = model.unitOf(normalizePath(sourceFile));
	const targetUnit = model.unitOf(normalizePath(targetFile));

	if (sourceUnit === undefined || targetUnit === undefined) {
		return false;
	}

	return model.visibility(sourceUnit, targetUnit) === "declared";
};
