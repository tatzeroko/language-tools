import type { ApexIndex } from "../index/apex-index";
import type { LwcIndex } from "../lwc/lwc-index";
import type { LinkIndex } from "../metadata/link-index";
import type { NamedIndex } from "../metadata/named-index";
import type { SObjectIndex } from "../metadata/sobject-index";
import type { WorkspaceModel } from "../workspace/model";

/** A range of a file. */
export type Span = {
	readonly file: string;
	readonly offset: number;
	readonly length: number;
};

/** How a use reaches the declaration asked about. */
export type Relation =
	/** Resolves to the declaration itself. */
	| "direct"
	/** A call through a supertype, which may run the declaration. */
	| "mayDispatch"
	/** A use of a declaration that overrides it. */
	| "override";

/** A use of a declaration and how it reaches it. */
export type Reference = Span & {
	readonly relation: Relation;
	/** False when the use also fits a declaration that is not related. */
	readonly certain: boolean;
};

/** The answer to a references question, with what it could not decide. */
export type ReferenceReport = {
	readonly references: ReadonlyArray<Reference>;
	/** Same-named uses whose receiver has no known type. */
	readonly undecided: ReadonlyArray<Span>;
	/** False when a type outside the workspace may declare the symbol too. */
	readonly complete: boolean;
};

/** Reads a file other than the one asked about; undefined when unreadable. */
export type ReadText = (file: string) => Promise<string | undefined>;

/**
 * What questions read: the model and the indexes built from it. The indexes
 * are fixed for a workspace's life, but setting a new model replaces `model`,
 * so an async question must not hold `model` across an `await`.
 */
export type WorkspaceIndexes = {
	readonly model: WorkspaceModel;
	readonly apex: ApexIndex;
	readonly lwc: LwcIndex;
	readonly sobjects: SObjectIndex;
	readonly links: LinkIndex;
	readonly named: NamedIndex;
};
