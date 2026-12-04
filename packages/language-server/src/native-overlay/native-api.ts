/** The part of TypeScript 7.0's API used here. It is marked unstable. */
type NativeApi = {
    parseConfigFile(file: string): Promise<{ options: Record<string, unknown> }>;
    updateSnapshot(params: object): Promise<NativeSnapshot>;
    close(): Promise<void>;
};

type NativeSnapshot = { getProject(file: string): NativeProject | undefined };

type NativeProject = {
    readonly program: {
        getSemanticDiagnostics(file: string): Promise<
            ReadonlyArray<{
                code: number;
                pos: number;
                end: number;
                text: string;
                category: number;
            }>
        >;
    };
    readonly checker: {
        getSymbolAtPosition(
            file: string,
            position: number,
        ): Promise<NativeSymbol | undefined>;
        getTypeAtPosition(
            file: string,
            position: number,
        ): Promise<object | undefined>;
        typeToString(type: object): Promise<string>;
    };
};

type NativeSymbol = {
    readonly name: string;
    readonly declarations: ReadonlyArray<{
        readonly path: string;
        resolve(): Promise<
            { readonly pos: number; getStart(): number } | undefined
        >;
    }>;
};