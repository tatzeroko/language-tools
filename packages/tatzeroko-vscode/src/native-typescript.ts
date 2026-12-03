import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";

/** The part of the TypeScript 7 extension API used here. It is a preview. */
type NativeApi = {
	registerLspMiddleware(
		method: string,
		transform: (
			result: unknown,
			context: { readonly params: unknown },
		) => unknown,
	): vscode.Disposable;
};

type Typings = {
	readonly root: string;
	readonly modules: Readonly<Record<string, string>>;
};

type Position = { readonly line: number; readonly character: number };

type ScriptAnswer = {
	readonly definitions: ReadonlyArray<unknown>;
	readonly signature: string | null;
	/** Shown below the signature: a label's text, what a field is. */
	readonly documentation?: string | null;
	readonly hover: string | null;
} | null;

type Diagnostic = {
	readonly code?: unknown;
	readonly message?: string;
	readonly severity?: number;
	readonly source?: string;
	readonly range: { readonly start: Position; readonly end: Position };
};

const EXTENSION = "TypeScriptTeam.native-preview";
/** "Cannot find module" in its variants. */
const UNRESOLVED = new Set([2307, 2792, 7016]);

export const usesNativeTypeScript = () =>
	vscode.workspace
		.getConfiguration("js/ts")
		.get<boolean>("experimental.useTsgo", false);

/** Errors that depend on types, which only a program with our types can judge. */
const isSemantic = (code: unknown) => {
	const n = Number(code);
	return (n >= 2000 && n < 3000) || (n >= 7000 && n < 7100) || n >= 18000;
};

/** Folder of the TypeScript package inside its extension. */
export const nativeTypeScriptPath = () => {
	const extension = vscode.extensions.getExtension(EXTENSION);
	return (
		extension &&
		vscode.Uri.joinPath(extension.extensionUri, "node_modules", "typescript")
			.fsPath
	);
};

/** The API when TypeScript 7 runs and allows its answers to be changed. */
export async function nativeTypeScript(): Promise<NativeApi | undefined> {
	if (!usesNativeTypeScript()) {
		return undefined;
	}
	try {
		const api = (await vscode.extensions.getExtension(EXTENSION)?.activate()) as
			| Partial<NativeApi>
			| undefined;
		return typeof api?.registerLspMiddleware === "function"
			? (api as NativeApi)
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * TypeScript 7 loads no plugins. This corrects its answers about modules we
 * know and leaves every other answer exactly as it was.
 */
export function correctNativeTypeScript(
	api: NativeApi,
	client: LanguageClient,
	typings: () => ReadonlyArray<Typings>,
): vscode.Disposable[] {
	const ask = async (params: unknown): Promise<ScriptAnswer> => {
		try {
			return await client.sendRequest<ScriptAnswer>("tatzeroko/script", params);
		} catch {
			return null;
		}
	};
	// A preview may drop a method: that one goes, the others and activation stay.
	const register = (
		method: string,
		transform: Parameters<NativeApi["registerLspMiddleware"]>[1],
	): vscode.Disposable[] => {
		try {
			return [api.registerLspMiddleware(method, transform)];
		} catch {
			return [];
		}
	};
	return [
		...register("textDocument/definition", async (result, { params }) => {
			const answer = await ask(params);
			return answer && answer.definitions.length > 0
				? answer.definitions
				: result;
		}),
		...register("textDocument/hover", async (result, { params }) => {
			const answer = await ask(params);
			// A typed answer replaces only one that fell back to `any`.
			const typed =
				answer?.hover && (!result || /\bany\b/.test(hoverValue(result)))
					? answer.hover
					: undefined;
			const signature = answer?.signature ?? typed;
			if (!signature) {
				return result;
			}
			const documentation = answer?.signature
				? answer.documentation
				: undefined;
			const value = `\`\`\`typescript\n${signature}\n\`\`\`${documentation ? `\n\n${documentation}` : ""}`;
			const range = (result as { range?: unknown } | null)?.range;
			return {
				contents: { kind: "markdown", value },
				...(range ? { range } : {}),
			};
		}),
		// TypeScript 7 loads no plugin, so module names come from here.
		...register("textDocument/completion", async (result, { params }) => {
			const items = moduleCompletions(params, typings());
			if (items.length === 0) {
				return result;
			}
			const list = Array.isArray(result)
				? { isIncomplete: false, items: result }
				: ((result as {
						items?: unknown[];
						isIncomplete?: boolean;
					} | null) ?? {
						isIncomplete: false,
						items: [],
					});
			const known = new Set(
				(list.items ?? []).map((item) => (item as { label?: unknown }).label),
			);
			return {
				...list,
				items: [
					...(list.items ?? []),
					...items.filter((item) => !known.has(item.label)),
				],
			};
		}),
		...register("textDocument/diagnostic", async (result, { params }) => {
			const report = result as { items?: ReadonlyArray<Diagnostic> } | null;
			const uri = (params as { textDocument?: { uri?: string } }).textDocument
				?.uri;
			if (!report?.items || !uri) {
				return result;
			}
			const known = report.items.filter(
				(item) => !isKnownModule(uri, item, typings()),
			);
			const items = withTypes(known, await askDiagnostics(client, uri));
			return items.length === report.items.length &&
				items.every((item, i) => item === report.items?.[i])
				? result
				: { ...report, items };
		}),
	];
}

/** Text of a hover, whichever of the protocol's forms it has. */
function hoverValue(hover: unknown): string {
	const contents = (hover as { contents?: unknown }).contents;
	return (Array.isArray(contents) ? contents : [contents])
		.map((part: unknown) =>
			typeof part === "string"
				? part
				: ((part as { value?: string } | null)?.value ?? ""),
		)
		.join("\n");
}

async function askDiagnostics(
	client: LanguageClient,
	uri: string,
): Promise<ReadonlyArray<Diagnostic> | null> {
	try {
		return await client.sendRequest("tatzeroko/diagnostics", { uri });
	} catch {
		return null;
	}
}

/**
 * TypeScript's own report, corrected by one made with our types. Errors both
 * agree on stay as they are, with TypeScript's own details.
 */
function withTypes(
	items: ReadonlyArray<Diagnostic>,
	typed: ReadonlyArray<Diagnostic> | null,
): ReadonlyArray<Diagnostic> {
	if (!typed) {
		return items;
	}
	const key = ({ code, range: { start } }: Diagnostic) =>
		`${code}:${start.line}:${start.character}`;
	const expected = new Set(typed.map(key));
	const reported = new Set(items.map(key));
	const errors = (item: Diagnostic) => item.severity === 1;
	return [
		...items.filter(
			(item) =>
				!errors(item) || !isSemantic(item.code) || expected.has(key(item)),
		),
		...typed
			.filter((item) => isSemantic(item.code) && !reported.has(key(item)))
			.map(({ code, message, range, severity }) => ({
				code,
				message,
				range,
				severity: String(severity) === "warning" ? 2 : 1,
				source: "ts",
			})),
	];
}

/** Whether a diagnostic says a module we have declarations for is missing. */
/** Before a module name: `from "`, `import "`, `import("`, `jest.mock("`. */
const MODULE_CONTEXT =
	/(?:\bfrom|\bimport|\bimport\s*\(|\bjest\.mock\s*\()\s*$/;

/**
 * Module names of the document's project that start with what is typed in
 * an import's string, as the TypeScript plugin offers them.
 */
function moduleCompletions(
	params: unknown,
	typings: ReadonlyArray<Typings>,
): Array<{
	label: string;
	kind: number;
	sortText: string;
	textEdit: { range: { start: Position; end: Position }; newText: string };
}> {
	const { textDocument, position } = params as {
		textDocument?: { uri?: string };
		position?: Position;
	};
	if (!textDocument?.uri || !position) {
		return [];
	}
	const target = vscode.Uri.parse(textDocument.uri);
	const document = vscode.workspace.textDocuments.find(
		(candidate) => candidate.uri.toString() === target.toString(),
	);
	if (!document) {
		return [];
	}
	const line = document.lineAt(position.line).text;
	const before = line.slice(0, position.character);
	const open = Math.max(before.lastIndexOf('"'), before.lastIndexOf("'"));
	if (open < 0 || !MODULE_CONTEXT.test(before.slice(0, open))) {
		return [];
	}
	const typed = before.slice(open + 1);
	if (typed === "" || /["'`]/.test(typed)) {
		return [];
	}
	const close = line.indexOf(line[open], position.character);
	const end = close < 0 ? position.character : close;
	const path = target.fsPath.replace(/\\/g, "/").toLowerCase();
	const project = [...typings]
		.sort((a, b) => b.root.length - a.root.length)
		.find(({ root }) => path.startsWith(`${root.toLowerCase()}/`));
	if (!project) {
		return [];
	}
	const range = {
		start: { line: position.line, character: open + 1 },
		end: { line: position.line, character: end },
	};
	return Object.keys(project.modules)
		.filter((name) => name.toLowerCase().startsWith(typed.toLowerCase()))
		.sort()
		.map((name) => ({
			label: name,
			// CompletionItemKind.Module
			kind: 9,
			sortText: "0",
			textEdit: { range, newText: name },
		}));
}

function isKnownModule(
	uri: string,
	{ code, range }: Diagnostic,
	typings: ReadonlyArray<Typings>,
): boolean {
	if (!UNRESOLVED.has(Number(code))) {
		return false;
	}
	const target = vscode.Uri.parse(uri);
	const document = vscode.workspace.textDocuments.find(
		(candidate) => candidate.uri.toString() === target.toString(),
	);
	if (!document) {
		return false;
	}
	const text = document.getText(
		new vscode.Range(
			range.start.line,
			range.start.character,
			range.end.line,
			range.end.character,
		),
	);
	const path = target.fsPath.replace(/\\/g, "/").toLowerCase();
	const project = [...typings]
		.sort((a, b) => b.root.length - a.root.length)
		.find(({ root }) => path.startsWith(`${root.toLowerCase()}/`));
	return (
		project !== undefined &&
		Object.hasOwn(project.modules, text.replace(/^["']|["']$/g, ""))
	);
}
