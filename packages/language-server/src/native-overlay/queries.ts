import { runQuery } from "./scheduler";
import { resolveOriginalDefinition } from "./source-map";
import type { OverlayContext, OverlayDiagnostic, OverlayHover } from "./types";

/** `DiagnosticCategory.Warning` in TypeScript; other categories are errors. */
const WARNING_CATEGORY = 0;

export const queryDiagnostics = (
	context: OverlayContext,
	file: string,
): Promise<ReadonlyArray<OverlayDiagnostic> | undefined> =>
	runQuery(context, file, async (project, scriptFile) => {
		const diagnostics =
			await project.program.getSemanticDiagnostics(scriptFile);

		return diagnostics.map(
			(diagnostic): OverlayDiagnostic => ({
				code: diagnostic.code,
				start: diagnostic.pos,
				end: diagnostic.end,
				message: diagnostic.text,
				severity:
					diagnostic.category === WARNING_CATEGORY ? "warning" : "error",
			}),
		);
	});

export const queryHover = (
	context: OverlayContext,
	file: string,
	offset: number,
): Promise<OverlayHover | undefined> =>
	runQuery(context, file, async (project, scriptFile) => {
		const { checker } = project;

		const symbol = await checker.getSymbolAtPosition(scriptFile, offset);
		const type = await checker.getTypeAtPosition(scriptFile, offset);
		if (!symbol || !type) {
			return undefined;
		}

		const definition = await resolveOriginalDefinition(
			context.state.virtualFiles,
			symbol,
		);

		return {
			name: symbol.name,
			type: await checker.typeToString(type),
			...(definition ? { definition } : {}),
		};
	});
