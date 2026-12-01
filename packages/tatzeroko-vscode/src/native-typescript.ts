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
} | null;

type Diagnostic = {
	readonly code?: unknown;
	readonly range: { readonly start: Position; readonly end: Position };
};

const EXTENSION = "TypeScriptTeam.native-preview";
/** "Cannot find module" in its variants. */
const UNRESOLVED = new Set([2307, 2792, 7016]);

export const usesNativeTypeScript = () =>
	vscode.workspace
		.getConfiguration("js/ts")
		.get<boolean>("experimental.useTsgo", false);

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
	return [
		api.registerLspMiddleware(
			"textDocument/definition",
			async (result, { params }) => {
				const answer = await ask(params);
				return answer && answer.definitions.length > 0
					? answer.definitions
					: result;
			},
		),
		api.registerLspMiddleware(
			"textDocument/hover",
			async (result, { params }) => {
				const signature = (await ask(params))?.signature;
				if (!signature) {
					return result;
				}
				const value = `\`\`\`typescript\n${signature}\n\`\`\``;
				const range = (result as { range?: unknown } | null)?.range;
				return {
					contents: { kind: "markdown", value },
					...(range ? { range } : {}),
				};
			},
		),
		api.registerLspMiddleware(
			"textDocument/diagnostic",
			(result, { params }) => {
				const report = result as { items?: ReadonlyArray<Diagnostic> } | null;
				const uri = (params as { textDocument?: { uri?: string } }).textDocument
					?.uri;
				if (!report?.items || !uri) {
					return result;
				}
				const items = report.items.filter(
					(item) => !isKnownModule(uri, item, typings()),
				);
				return items.length === report.items.length
					? result
					: { ...report, items };
			},
		),
	];
}

/** Whether a diagnostic says a module we have declarations for is missing. */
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
