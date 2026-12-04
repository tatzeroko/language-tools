import type { LanguageClient } from "vscode-languageclient/node";
import type { ProjectTypings } from "../typings";
import { isDeclaredModuleAt, type LspRange } from "./modules";

/** An LSP diagnostic, as the middleware and the server report it. */
type Diagnostic = {
	readonly code?: unknown;
	readonly message?: string;
	readonly severity?: number;
	readonly source?: string;
	readonly range: LspRange;
};

type DiagnosticReport = { readonly items?: ReadonlyArray<Diagnostic> };

/** "Cannot find module" in its variants. */
const UNRESOLVED_MODULE_CODES = new Set([2307, 2792, 7016]);

/** `DiagnosticSeverity.Error` and `Warning` in the protocol. */
const ERROR_SEVERITY = 1;
const WARNING_SEVERITY = 2;

/**
 * Corrects TypeScript 7's diagnostics for a document. TypeScript 7 sees the
 * modules Tatzeroko declares as unresolved, so in open documents their import
 * errors go. When the server answers, type errors that it does not confirm go
 * and those it finds with Tatzeroko's types are added; warnings and other
 * errors are kept. An unchanged report is returned as the same object.
 */
export const correctDiagnostics = async (
	client: LanguageClient,
	projects: ReadonlyArray<ProjectTypings>,
	result: unknown,
	params: unknown,
): Promise<unknown> => {
	const report = result as DiagnosticReport | null;
	const uri = (params as { textDocument?: { uri?: string } }).textDocument?.uri;
	if (!report?.items || !uri) {
		return result;
	}

	const reportedItems = report.items;
	const remainingItems = reportedItems.filter(
		(item) => !isDeclaredModuleError(uri, item, projects),
	);
	const items = reconcileWithTypes(
		remainingItems,
		await requestTypedDiagnostics(client, uri),
	);

	const isUnchanged =
		items.length === reportedItems.length &&
		items.every((item, index) => item === reportedItems[index]);

	return isUnchanged ? result : { ...report, items };
};

/** Whether a diagnostic says that a module the project declares is missing. */
const isDeclaredModuleError = (
	uri: string,
	{ code, range }: Diagnostic,
	projects: ReadonlyArray<ProjectTypings>,
): boolean =>
	UNRESOLVED_MODULE_CODES.has(Number(code)) &&
	isDeclaredModuleAt(uri, range, projects);

/**
 * The server's diagnostics for the document, made with Tatzeroko's types; null
 * when it cannot answer, for example while it starts.
 */
const requestTypedDiagnostics = async (
	client: LanguageClient,
	uri: string,
): Promise<ReadonlyArray<Diagnostic> | null> => {
	try {
		return await client.sendRequest("tatzeroko/diagnostics", { uri });
	} catch {
		return null;
	}
};

/**
 * TypeScript's own report, corrected by one made with Tatzeroko's types. Errors
 * both agree on stay as they are, with TypeScript's own details.
 */
const reconcileWithTypes = (
	items: ReadonlyArray<Diagnostic>,
	typedItems: ReadonlyArray<Diagnostic> | null,
): ReadonlyArray<Diagnostic> => {
	if (!typedItems) {
		return items;
	}

	const expectedKeys = new Set(typedItems.map(diagnosticKey));
	const reportedKeys = new Set(items.map(diagnosticKey));

	const keptItems = items.filter(
		(item) =>
			item.severity !== ERROR_SEVERITY ||
			!isSemantic(item.code) ||
			expectedKeys.has(diagnosticKey(item)),
	);
	const addedItems = typedItems
		.filter(
			(item) => isSemantic(item.code) && !reportedKeys.has(diagnosticKey(item)),
		)
		.map(({ code, message, range, severity }) => ({
			code,
			message,
			range,
			severity:
				String(severity) === "warning" ? WARNING_SEVERITY : ERROR_SEVERITY,
			source: "ts",
		}));

	return [...keptItems, ...addedItems];
};

const diagnosticKey = ({ code, range: { start } }: Diagnostic): string =>
	`${code}:${start.line}:${start.character}`;

/** Errors that depend on types, which only a program with Tatzeroko's types can judge. */
const isSemantic = (code: unknown): boolean => {
	const numericCode = Number(code);

	return (
		(numericCode >= 2000 && numericCode < 3000) ||
		(numericCode >= 7000 && numericCode < 7100) ||
		numericCode >= 18000
	);
};
