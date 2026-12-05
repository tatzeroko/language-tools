/*
 * The package's public names. Core is private to this repository, so each
 * name is here because something outside the package uses it: the language
 * server, the TypeScript plugin's tests, or the scripts in experiments/.
 * Core's own tests import what they test from its module.
 */

// Apex internals that the scripts in experiments/ measure.
export { extractApexFacts } from "./apex/facts";
export { SymbolPool } from "./apex/symbol-pool";
export { FileResolver } from "./index/infer";
// Components and metadata, as the language server reads them.
export { lwcImports } from "./lwc/facts";
export {
	completeInTemplate,
	type TemplateCompletion,
	type TemplateCompletionItem,
} from "./lwc/template-completion";
export { isNamedByPath, metadataLinks } from "./metadata/links";
export {
	labelUsesInApex,
	namedKindOf,
	namedUsesInMarkup,
} from "./metadata/named";
// Indexing a workspace and asking questions of it.
export { SemanticWorkspace, type Span } from "./semantic";
// Declarations for TypeScript.
export {
	expandTypings,
	generateTypings,
	NAMED_FILE,
	namedExport,
	type ProjectTypings,
	VIRTUAL_FOLDER,
} from "./typings/generate";
export { originalPosition } from "./typings/source-map";
export { parseProject, WorkspaceModel } from "./workspace/model";
export { isInside, normalizePath } from "./workspace/paths";
export { isApexFile, isRelevantPath, scanWorkspace } from "./workspace/scan";
