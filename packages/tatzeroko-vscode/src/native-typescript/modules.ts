import * as vscode from "vscode";
import type { ProjectTypings } from "../typings";

/** An LSP position, as the middleware receives it. */
export type LspPosition = { readonly line: number; readonly character: number };

/** An LSP range, as the middleware receives it. */
export type LspRange = {
	readonly start: LspPosition;
	readonly end: LspPosition;
};

/** A completion item for a module name, in the protocol's shape. */
export type ModuleCompletionItem = {
	readonly label: string;
	readonly kind: number;
	readonly sortText: string;
	readonly textEdit: { readonly range: LspRange; readonly newText: string };
};

/** What comes before a module name: `from "`, `import "`, `import("`, `jest.mock("`. */
const MODULE_CONTEXT_PATTERN =
	/(?:\bfrom|\bimport|\bimport\s*\(|\bjest\.mock\s*\()\s*$/;

/** `CompletionItemKind.Module` in the protocol. */
const MODULE_COMPLETION_KIND = 9;

/**
 * Module names of the document's project that start with what is typed in an
 * import's string, as the TypeScript plugin offers them.
 */
export const completeModuleNames = (
	params: unknown,
	projects: ReadonlyArray<ProjectTypings>,
): ModuleCompletionItem[] => {
	const { textDocument, position } = params as {
		textDocument?: { uri?: string };
		position?: LspPosition;
	};
	if (!textDocument?.uri || !position) {
		return [];
	}

	const documentUri = vscode.Uri.parse(textDocument.uri);
	const document = findOpenDocument(documentUri);
	if (!document) {
		return [];
	}

	const line = document.lineAt(position.line).text;
	const textBefore = line.slice(0, position.character);
	const openingQuote = Math.max(
		textBefore.lastIndexOf('"'),
		textBefore.lastIndexOf("'"),
	);
	if (
		openingQuote < 0 ||
		!MODULE_CONTEXT_PATTERN.test(textBefore.slice(0, openingQuote))
	) {
		return [];
	}

	const typedPrefix = textBefore.slice(openingQuote + 1);
	if (typedPrefix === "" || /["'`]/.test(typedPrefix)) {
		return [];
	}

	const project = findProjectOf(documentUri, projects);
	if (!project) {
		return [];
	}

	const closingQuote = line.indexOf(line[openingQuote], position.character);
	const range = {
		start: { line: position.line, character: openingQuote + 1 },
		end: {
			line: position.line,
			character: closingQuote < 0 ? position.character : closingQuote,
		},
	};

	return Object.keys(project.modules)
		.filter((name) => name.toLowerCase().startsWith(typedPrefix.toLowerCase()))
		.sort()
		.map((name) => ({
			label: name,
			kind: MODULE_COMPLETION_KIND,
			sortText: "0",
			textEdit: { range, newText: name },
		}));
};

/**
 * Whether the quoted text at `range` names a module that the document's
 * project declares.
 */
export const isDeclaredModuleAt = (
	uri: string,
	range: LspRange,
	projects: ReadonlyArray<ProjectTypings>,
): boolean => {
	const documentUri = vscode.Uri.parse(uri);
	const document = findOpenDocument(documentUri);
	if (!document) {
		return false;
	}

	const quotedName = document.getText(
		new vscode.Range(
			range.start.line,
			range.start.character,
			range.end.line,
			range.end.character,
		),
	);
	const project = findProjectOf(documentUri, projects);

	return (
		project !== undefined &&
		Object.hasOwn(project.modules, quotedName.replace(/^["']|["']$/g, ""))
	);
};

const findOpenDocument = (
	documentUri: vscode.Uri,
): vscode.TextDocument | undefined =>
	vscode.workspace.textDocuments.find(
		(candidate) => candidate.uri.toString() === documentUri.toString(),
	);

/** The deepest project containing the document, ignoring case. */
const findProjectOf = (
	documentUri: vscode.Uri,
	projects: ReadonlyArray<ProjectTypings>,
): ProjectTypings | undefined => {
	const path = documentUri.fsPath.replace(/\\/g, "/").toLowerCase();

	return [...projects]
		.sort((first, second) => second.root.length - first.root.length)
		.find(({ root }) => path.startsWith(`${root.toLowerCase()}/`));
};
