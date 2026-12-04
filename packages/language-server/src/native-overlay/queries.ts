/** Semantic errors of a script, or undefined when not known. */
    diagnostics(
        file: string,
    ): Promise<ReadonlyArray<OverlayDiagnostic> | undefined> {
        return this.ask(file, async (project, name) =>
            (await project.program.getSemanticDiagnostics(name)).map((d) => ({
                code: d.code,
                start: d.pos,
                end: d.end,
                message: d.text,
                severity: d.category === 0 ? ("warning" as const) : ("error" as const),
            })),
        );
    }

    /** Type at an offset, and the Apex or field declaration it comes from. */
    hover(file: string, offset: number): Promise<OverlayHover | undefined> {
        return this.ask(file, async (project, name) => {
            const [symbol, type] = [
                await project.checker.getSymbolAtPosition(name, offset),
                await project.checker.getTypeAtPosition(name, offset),
            ];
            if (!symbol || !type) return undefined;
            const definition = await this.definitionOf(symbol);
            return {
                name: symbol.name,
                type: await project.checker.typeToString(type),
                ...(definition ? { definition } : {}),
            };
        });
    }