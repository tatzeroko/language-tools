import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import type { TypingsState } from "../typings";
import { correctDiagnostics } from "./diagnostics";
import { completeModuleNames } from "./modules";

/** The part of the TypeScript 7 extension API used here. It is a preview. */
export type NativeTypeScriptApi = {
	registerLspMiddleware(
		method: string,
		transform: MiddlewareTransform,
	): vscode.Disposable;
};

type MiddlewareTransform = (
	result: unknown,
	context: { readonly params: unknown },
) => unknown;

/** What the server knows about a position in a script. */
type ScriptAnswer = {
	readonly definitions: ReadonlyArray<unknown>;
	readonly signature: string | null;
	/** Shown below the signature: a label's text, what a field is. */
	readonly documentation?: string | null;
	readonly hover: string | null;
} | null;

const NATIVE_EXTENSION_ID = "TypeScriptTeam.native-preview";

/** Matches a hover that fell back to `any`. */
const ANY_TYPE_PATTERN = /\bany\b/;

/** Whether the user has switched VS Code to TypeScript 7. Read at each call. */
export const usesNativeTypeScript = (): boolean =>
	vscode.workspace
		.getConfiguration("js/ts")
		.get<boolean>("experimental.useTsgo", false);

/** Folder of the TypeScript package inside the TypeScript 7 extension. */
export const findNativeTypeScriptPath = (): string | undefined => {
	const extension = vscode.extensions.getExtension(NATIVE_EXTENSION_ID);
	if (!extension) {
		return undefined;
	}

	return vscode.Uri.joinPath(
		extension.extensionUri,
		"node_modules",
		"typescript",
	).fsPath;
};

/**
 * The API when TypeScript 7 runs and lets its answers be changed; undefined
 * otherwise, including when its extension fails to activate.
 */
export const activateNativeTypeScript = async (): Promise<
	NativeTypeScriptApi | undefined
> => {
	if (!usesNativeTypeScript()) {
		return undefined;
	}

	try {
		const api = (await vscode.extensions
			.getExtension(NATIVE_EXTENSION_ID)
			?.activate()) as Partial<NativeTypeScriptApi> | undefined;

		return typeof api?.registerLspMiddleware === "function"
			? (api as NativeTypeScriptApi)
			: undefined;
	} catch {
		return undefined;
	}
};

/** How Tatzeroko works with the editor's TypeScript, for the status report. */
export const describeTypeScriptMode = (
	nativeTypeScript: NativeTypeScriptApi | undefined,
): string => {
	if (nativeTypeScript) {
		return "TypeScript 7, with types and answers corrected by Tatzeroko";
	}
	if (usesNativeTypeScript()) {
		return "TypeScript 7 without its API: Tatzeroko answers navigation in scripts itself";
	}
	return "TypeScript with the Tatzeroko plugin";
};

/**
 * TypeScript 7 loads no plugins. This corrects its answers about the modules
 * Tatzeroko declares and leaves every other answer exactly as it was. The
 * registrations are added to `subscriptions`.
 */
export const decorateNativeTypeScript = (
	api: NativeTypeScriptApi,
	client: LanguageClient,
	typings: TypingsState,
	subscriptions: vscode.Disposable[],
): void => {
	// A preview may drop a method: that one goes, the others and activation stay.
	const register = (
		method: string,
		transform: MiddlewareTransform,
	): vscode.Disposable[] => {
		try {
			return [api.registerLspMiddleware(method, transform)];
		} catch {
			return [];
		}
	};

	subscriptions.push(
		...register("textDocument/definition", async (result, { params }) => {
			const answer = await requestScriptAnswer(client, params);

			return answer && answer.definitions.length > 0
				? answer.definitions
				: result;
		}),
		...register("textDocument/hover", async (result, { params }) =>
			correctHover(result, await requestScriptAnswer(client, params)),
		),
		// TypeScript 7 loads no plugin, so module names come from here.
		...register("textDocument/completion", async (result, { params }) =>
			addModuleCompletions(
				result,
				completeModuleNames(params, typings.projects),
			),
		),
		...register("textDocument/diagnostic", (result, { params }) =>
			correctDiagnostics(client, typings.projects, result, params),
		),
	);
};

/** The server's answer; null when it cannot answer, for example while it starts. */
const requestScriptAnswer = async (
	client: LanguageClient,
	params: unknown,
): Promise<ScriptAnswer> => {
	try {
		return await client.sendRequest<ScriptAnswer>("tatzeroko/script", params);
	} catch {
		return null;
	}
};

/**
 * The server's signature, when it has one, replaces TypeScript's hover. Its
 * typed hover replaces only one that is missing or fell back to `any`.
 */
const correctHover = (result: unknown, answer: ScriptAnswer): unknown => {
	const isTypeScriptHoverUntyped =
		!result || ANY_TYPE_PATTERN.test(hoverText(result));
	const typedHover =
		answer?.hover && isTypeScriptHoverUntyped ? answer.hover : undefined;
	const signature = answer?.signature ?? typedHover;
	if (!signature) {
		return result;
	}

	const documentation = answer?.signature ? answer.documentation : undefined;
	const documentationText = documentation ? `\n\n${documentation}` : "";
	const value = `\`\`\`typescript\n${signature}\n\`\`\`${documentationText}`;
	const range = (result as { range?: unknown } | null)?.range;

	return {
		contents: { kind: "markdown", value },
		...(range ? { range } : {}),
	};
};

/** Text of a hover, whichever of the protocol's forms it has. */
const hoverText = (hover: unknown): string => {
	const contents = (hover as { contents?: unknown }).contents;
	const parts = Array.isArray(contents) ? contents : [contents];

	return parts
		.map((part: unknown) => {
			if (typeof part === "string") {
				return part;
			}

			return (part as { value?: string } | null)?.value ?? "";
		})
		.join("\n");
};

/** Adds module names that TypeScript's own completions lack. */
const addModuleCompletions = (
	result: unknown,
	moduleItems: ReadonlyArray<{ readonly label: string }>,
): unknown => {
	if (moduleItems.length === 0) {
		return result;
	}

	const list = Array.isArray(result)
		? { isIncomplete: false, items: result }
		: ((result as { items?: unknown[]; isIncomplete?: boolean } | null) ?? {
				isIncomplete: false,
				items: [],
			});
	const offeredLabels = new Set(
		(list.items ?? []).map((item) => (item as { label?: unknown }).label),
	);

	return {
		...list,
		items: [
			...(list.items ?? []),
			...moduleItems.filter((item) => !offeredLabels.has(item.label)),
		],
	};
};
