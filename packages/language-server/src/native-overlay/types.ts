
export type OverlayDiagnostic = {
    readonly code: number;
    readonly start: number;
    readonly end: number;
    readonly message: string;
    readonly severity: "error" | "warning";
};

export type OverlayHover = {
    readonly name: string;
    readonly type: string;
    readonly definition?: {
        readonly file: string;
        readonly line: number;
        readonly column: number;
        readonly length: number;
    };
};

export type OverlayOptions = {
    /** Folder of a TypeScript 7.0 package. */
    readonly typescript: string;
    /** Unsaved text of a file, if an editor has any. */
    readonly openText: (file: string) => string | undefined;
    readonly log?: (message: string) => void;
    readonly idleMs?: number;
    readonly timeoutMs?: number;
};


type Session = { readonly api: NativeApi; readonly config: string };
