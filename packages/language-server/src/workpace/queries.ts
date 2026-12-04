
	definitions(file: string, text: string, offset: number): Span[] {
		return this.workspace.definitions(file, text, offset);
	}

	templateCompletion(file: string, text: string, offset: number) {
		const { lwc, model } = this.workspace;
		return completeInTemplate(lwc, model, file, text, offset);
	}

	apexHover(file: string, text: string, offset: number) {
		return this.workspace.apexHover(file, text, offset);
	}

	templateHover(file: string, text: string, offset: number) {
		return this.workspace.templateHover(file, text, offset, (path) =>
			this.readText(path),
		);
	}

    /**
         * What a script's name refers to, for hovers TypeScript cannot give: the
         * declaration of an Apex method, or a label's or field's type and text.
         */
        signature(
            file: string,
            text: string,
            offset: number,
        ): { signature: string; documentation?: string } | undefined {
            const module = this.workspace.moduleAt(file, text, offset);
            const root = this.workspace.model.projectOf(file)?.root;
            const typings = this.typings.find((project) => project.root === root);
            if (!module || !typings) return undefined;
            const declaration = /^declare const (\w+): \{ (.*); new \(/m.exec(
                typings.files[typings.modules[module]] ?? "",
            );
            if (declaration)
                return {
                    signature: `${declaration[1]}${declaration[2]}`.replace(/\b_\./g, ""),
                };
            const named =
                typings.files[`${typings.root}${VIRTUAL_FOLDER}${NAMED_FILE}`];
            const name = namedExport(module);
            // A comment's lines all start with " *", so it cannot reach past the
            // declaration above.
            const found =
                named &&
                new RegExp(
                    `(?:^/\\*\\*\\n((?: \\*.*\\n)*?) \\*/\\n)?^export declare const ${name.replace(/\$/g, "\\$")}: (.*);$`,
                    "m",
                ).exec(named);
            if (!found) return undefined;
            const local =
                lwcImports(text).find((entry) => entry.module === module)?.local ??
                "default";
            const documentation = found[1]
                ?.trimEnd()
                .split("\n")
                .map((line) => line.replace(/^ \* ?/, ""))
                .join("\n")
                .replace(/\*\\\//g, "*/");
            return {
                signature: `const ${local}: ${found[2]}`,
                ...(documentation ? { documentation } : {}),
            };
        }
    
        async references(
            file: string,
            text: string,
            offset: number,
        ): Promise<ReadonlyArray<Span>> {
            const report = await this.workspace.references(file, text, offset, (path) =>
                this.readText(path),
            );
            return report.references;
        }
    