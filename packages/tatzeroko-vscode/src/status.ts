import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";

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

/** Extensions whose presence changes what users see next to ours. */
const RELATED = [
	"salesforce.salesforcedx-vscode-core",
	"salesforce.salesforcedx-vscode-apex",
	"salesforce.salesforcedx-vscode-lwc",
	"salesforce.salesforcedx-vscode-lightning",
	"salesforce.salesforcedx-vscode-visualforce",
];

export const SHOW_STATUS = "tatzeroko.showStatus";

/**
 * A status bar item, shown only once a Salesforce project is found, and a
 * command that writes what the server knows to the output channel.
 */
export function registerStatus(
	context: vscode.ExtensionContext,
	client: LanguageClient,
	output: vscode.OutputChannel,
	typeScriptMode: () => string,
): vscode.Disposable[] {
	const item = vscode.window.createStatusBarItem(
		"tatzeroko.status",
		vscode.StatusBarAlignment.Left,
		-100,
	);
	item.name = "Tatzeroko";
	item.command = SHOW_STATUS;
	const show = ({ indexing, projects }: IndexState) => {
		if (projects === 0 && !indexing) {
			item.hide();
			return;
		}
		item.text = indexing
			? "$(sync~spin) Tatzeroko"
			: "$(symbol-class) Tatzeroko";
		item.tooltip = indexing
			? "Tatzeroko is indexing Salesforce projects"
			: `Tatzeroko: ${projects} Salesforce project${projects === 1 ? "" : "s"}. Click for details.`;
		item.show();
	};
	client.onNotification("tatzeroko/state", show);

	const command = vscode.commands.registerCommand(SHOW_STATUS, async () => {
		let status: ServerStatus | undefined;
		try {
			status = await client.sendRequest<ServerStatus>("tatzeroko/status");
		} catch (error) {
			output.appendLine(`[tatzeroko] status: ${String(error)}`);
		}
		const text = report(context, status, typeScriptMode());
		output.appendLine(text);
		output.show(true);
		return text;
	});
	return [item, command];
}

function report(
	context: vscode.ExtensionContext,
	status: ServerStatus | undefined,
	typeScriptMode: string,
): string {
	const lines = [
		`Tatzeroko status, ${new Date().toISOString()}`,
		`  Extension ${context.extension.packageJSON.version}, VS Code ${vscode.version}, ${process.platform}-${process.arch}`,
		`  TypeScript: ${typeScriptMode}`,
	];
	const related = RELATED.flatMap((id) => {
		const found = vscode.extensions.getExtension(id);
		return found
			? [`${id.replace(/^salesforce\./, "")} ${found.packageJSON.version}`]
			: [];
	});
	lines.push(`  Salesforce extensions: ${related.join(", ") || "none"}`);
	if (!status) {
		lines.push("  The language server did not answer.");
		return lines.join("\n");
	}
	const counts = (record: Readonly<Record<string, number>> | undefined) =>
		Object.entries(record ?? {})
			.map(([kind, count]) => `${count} ${kind}`)
			.join(", ") || "none";
	lines.push(
		`  Server: ${status.indexing ? "indexing" : "ready"}, Node ${status.node ?? "?"}, ${status.memoryMB?.heap ?? "?"} MB heap, ${status.memoryMB?.rss ?? "?"} MB resident`,
	);
	if (status.lastScan) {
		lines.push(
			`  Last scan: ${status.lastScan.files} files; navigation and types after ${status.lastScan.declarationsMs} ms, everything after ${status.lastScan.totalMs} ms`,
		);
	}
	lines.push(
		`  Files: ${counts(status.files)}`,
		`  Labels and the like: ${counts(status.named)}`,
		`  Modules declared for scripts: ${status.modules ?? 0}`,
		`  Options: ${
			Object.entries(status.options ?? {})
				.filter(([, on]) => on)
				.map(([name]) => name)
				.join(", ") || "defaults"
		}`,
		`  Projects: ${status.projects}`,
	);
	for (const manifest of status.manifests ?? []) {
		lines.push(
			`    ${manifest.root}: namespace ${manifest.namespace || "(none)"}, ${manifest.packageDirectories} package director${manifest.packageDirectories === 1 ? "y" : "ies"}`,
		);
		for (const problem of manifest.problems) {
			lines.push(`      ! ${problem}`);
		}
	}
	return lines.join("\n");
}
