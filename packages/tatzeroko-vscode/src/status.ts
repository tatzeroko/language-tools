import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";

/** What the server reports while it indexes; see `tatzeroko/state`. */
type IndexState = { readonly indexing: boolean; readonly projects: number };

/** What the server reports; see ServiceStatus in the language server. */
type ServerStatus = IndexState & {
	readonly manifests?: ReadonlyArray<{
		readonly root: string;
		readonly namespace: string;
		readonly packageDirectories: number;
		readonly problems: ReadonlyArray<string>;
	}>;
	readonly files?: Readonly<Record<string, number>>;
	readonly named?: Readonly<Record<string, number>>;
	readonly modules?: number;
	readonly lastScan?: {
		readonly files: number;
		readonly declarationsMs: number;
		readonly totalMs: number;
	};
	readonly memoryMB?: { readonly heap: number; readonly rss: number };
	readonly node?: string;
	readonly options?: Readonly<Record<string, boolean>>;
};

const SHOW_STATUS_COMMAND = "tatzeroko.showStatus";
const STATUS_ITEM_ID = "tatzeroko.status";
/** Right of most items on the left side of the status bar. */
const STATUS_ITEM_PRIORITY = -100;

/** Extensions whose presence changes what users see next to Tatzeroko's answers. */
const SALESFORCE_EXTENSION_IDS = [
	"salesforce.salesforcedx-vscode-core",
	"salesforce.salesforcedx-vscode-apex",
	"salesforce.salesforcedx-vscode-lwc",
	"salesforce.salesforcedx-vscode-lightning",
	"salesforce.salesforcedx-vscode-visualforce",
];

/**
 * Adds a status bar item, shown only once a Salesforce project is found, and a
 * command that writes what the server knows to the output channel and returns
 * it. Both are added to the extension's subscriptions.
 *
 * `describeTypeScript` is called each time the command runs.
 */
export const decorateStatus = (
	context: vscode.ExtensionContext,
	client: LanguageClient,
	output: vscode.OutputChannel,
	describeTypeScript: () => string,
): void => {
	const item = vscode.window.createStatusBarItem(
		STATUS_ITEM_ID,
		vscode.StatusBarAlignment.Left,
		STATUS_ITEM_PRIORITY,
	);
	item.name = "Tatzeroko";
	item.command = SHOW_STATUS_COMMAND;

	client.onNotification("tatzeroko/state", (state: IndexState) =>
		showIndexState(item, state),
	);

	const command = vscode.commands.registerCommand(
		SHOW_STATUS_COMMAND,
		async () => {
			const status = await requestStatus(client, output);
			const text = formatStatusReport(context, status, describeTypeScript());

			output.appendLine(text);
			output.show(true);

			return text;
		},
	);

	context.subscriptions.push(item, command);
};

const showIndexState = (
	item: vscode.StatusBarItem,
	{ indexing, projects }: IndexState,
): void => {
	if (projects === 0 && !indexing) {
		item.hide();
		return;
	}

	if (indexing) {
		item.text = "$(sync~spin) Tatzeroko";
		item.tooltip = "Tatzeroko is indexing Salesforce projects";
	} else {
		const projectsNoun = projects === 1 ? "project" : "projects";
		item.text = "$(symbol-class) Tatzeroko";
		item.tooltip = `Tatzeroko: ${projects} Salesforce ${projectsNoun}. Click for details.`;
	}
	item.show();
};

/** The server's status; undefined, after logging why, when it does not answer. */
const requestStatus = async (
	client: LanguageClient,
	output: vscode.OutputChannel,
): Promise<ServerStatus | undefined> => {
	try {
		return await client.sendRequest<ServerStatus>("tatzeroko/status");
	} catch (error) {
		output.appendLine(`[tatzeroko] status: ${String(error)}`);
		return undefined;
	}
};

/** A plain-text report for people diagnosing a problem. */
const formatStatusReport = (
	context: vscode.ExtensionContext,
	status: ServerStatus | undefined,
	typeScriptDescription: string,
): string => {
	const lines = [
		`Tatzeroko status, ${new Date().toISOString()}`,
		`  Extension ${context.extension.packageJSON.version}, VS Code ${vscode.version}, ${process.platform}-${process.arch}`,
		`  TypeScript: ${typeScriptDescription}`,
		`  Salesforce extensions: ${describeSalesforceExtensions()}`,
	];
	if (!status) {
		lines.push("  The language server did not answer.");
		return lines.join("\n");
	}

	const memory = status.memoryMB;
	lines.push(
		`  Server: ${status.indexing ? "indexing" : "ready"}, Node ${status.node ?? "?"}, ${memory?.heap ?? "?"} MB heap, ${memory?.rss ?? "?"} MB resident`,
	);

	const { lastScan } = status;
	if (lastScan) {
		lines.push(
			`  Last scan: ${lastScan.files} files; navigation and types after ${lastScan.declarationsMs} ms, everything after ${lastScan.totalMs} ms`,
		);
	}

	const enabledOptions = Object.entries(status.options ?? {})
		.filter(([, isEnabled]) => isEnabled)
		.map(([name]) => name);
	lines.push(
		`  Files: ${formatCounts(status.files)}`,
		`  Labels and the like: ${formatCounts(status.named)}`,
		`  Modules declared for scripts: ${status.modules ?? 0}`,
		`  Options: ${enabledOptions.join(", ") || "defaults"}`,
		`  Projects: ${status.projects}`,
	);

	for (const manifest of status.manifests ?? []) {
		const directoriesNoun =
			manifest.packageDirectories === 1 ? "directory" : "directories";
		lines.push(
			`    ${manifest.root}: namespace ${manifest.namespace || "(none)"}, ${manifest.packageDirectories} package ${directoriesNoun}`,
		);
		for (const problem of manifest.problems) {
			lines.push(`      ! ${problem}`);
		}
	}

	return lines.join("\n");
};

/** Installed Salesforce extensions with their versions, or "none". */
const describeSalesforceExtensions = (): string => {
	const installed = SALESFORCE_EXTENSION_IDS.flatMap((id) => {
		const extension = vscode.extensions.getExtension(id);
		if (!extension) {
			return [];
		}

		return [
			`${id.replace(/^salesforce\./, "")} ${extension.packageJSON.version}`,
		];
	});

	return installed.join(", ") || "none";
};

/** `3 apex, 2 lwc`, or "none". */
const formatCounts = (
	counts: Readonly<Record<string, number>> | undefined,
): string =>
	Object.entries(counts ?? {})
		.map(([kind, count]) => `${count} ${kind}`)
		.join(", ") || "none";
