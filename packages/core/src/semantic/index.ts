import { ApexIndex } from "../index/apex-index";
import type { FileResolver } from "../index/infer";
import { lwcImports } from "../lwc/facts";
import { LwcIndex } from "../lwc/lwc-index";
import { LinkIndex } from "../metadata/link-index";
import { metadataKind } from "../metadata/links";
import { NamedIndex } from "../metadata/named-index";
import {
	isDescribeFile,
	isSObjectFile,
	SObjectIndex,
} from "../metadata/sobject-index";
import { WorkspaceModel } from "../workspace/model";
import { normalizePath } from "../workspace/paths";
import { isApexFile, isLwcFile } from "../workspace/scan";
import { apexHoverAt, templateHoverAt } from "./hovers";
import { componentUses, referencesAt } from "./references";
import { createResolver, importAt, symbolsAt } from "./resolution";
import { spanOf } from "./symbols";
import type {
	ReadText,
	Reference,
	ReferenceReport,
	Span,
	WorkspaceIndexes,
} from "./types";

export type { Reference, ReferenceReport, Relation, Span } from "./types";

/**
 * Everything known about a workspace, and questions across its languages.
 *
 * The workspace owns the model and one index per kind of source, and it
 * decides which index takes a file. Questions are answered by the modules
 * beside it, which read the indexes and keep no state between questions.
 * Questions, `update` and `remove` accept paths in any form; `resolver`
 * passes its path on unchanged.
 */
export class SemanticWorkspace implements WorkspaceIndexes {
	/** Only `setModel` replaces it, so that the indexes always share it. */
	private currentModel = new WorkspaceModel([]);
	readonly apex = new ApexIndex(this.currentModel);
	readonly lwc = new LwcIndex(this.currentModel);
	readonly sobjects = new SObjectIndex(this.currentModel);
	readonly links = new LinkIndex();
	readonly named = new NamedIndex(this.currentModel);

	/** The projects and package directories files are read against. */
	get model(): WorkspaceModel {
		return this.currentModel;
	}

	/** Replaces the model; every index that reads it follows. */
	setModel(model: WorkspaceModel) {
		this.currentModel = model;
		this.named.setModel(model);
		this.apex.setModel(model);
		this.lwc.setModel(model);
		this.sobjects.setModel(model);
	}

	/**
	 * Gives a file's text to the indexes that read it. Links are recorded for
	 * any metadata file; then the first index that claims the file takes it.
	 * Returns true when generated declarations may have changed.
	 */
	update(path: string, text: string): boolean {
		const file = normalizePath(path);
		if (metadataKind(file) !== undefined) {
			this.links.update(file, text);
		}

		// Generated declarations include a module per definition.
		if (this.named.update(file, text)) {
			return true;
		}

		if (isDescribeFile(file)) {
			this.sobjects.update(file, text);
			return true;
		}

		if (isApexFile(file)) {
			this.apex.update(file, text);
			// Offsets move with any edit, and declaration maps follow them.
			return true;
		}

		if (isSObjectFile(file)) {
			this.sobjects.update(file, text);
			return true;
		}

		return isLwcFile(file) && this.lwc.update(file, text);
	}

	/** Forgets a file in every index. */
	remove(path: string) {
		this.apex.remove(path);
		this.sobjects.remove(path);
		this.lwc.remove(path);
		this.links.remove(path);
		this.named.remove(path);
	}

	/** Files the indexes hold; a file held by several is listed by each. */
	*paths(): Generator<string> {
		yield* this.apex.paths();
		yield* this.lwc.paths();
		yield* this.sobjects.paths();
		yield* this.links.paths();
		yield* this.named.paths();
	}

	/** Module a script's name refers to, at its import or at a use of its binding. */
	moduleAt(path: string, text: string, offset: number): string | undefined {
		const file = normalizePath(path);
		if (!isLwcFile(file) || file.endsWith(".html")) {
			return undefined;
		}

		return importAt(lwcImports(text), text, offset)?.module;
	}

	/**
	 * Targets of the name at an offset, one per declaration. Empty rather than
	 * a guess.
	 */
	definitions(path: string, text: string, offset: number): Span[] {
		const file = normalizePath(path);
		const spansByKey = new Map<string, Span>();
		for (const symbol of symbolsAt(this, file, text, offset)) {
			const span = spanOf(symbol);
			spansByKey.set(`${span.file}\0${span.offset}`, span);
		}

		return [...spansByKey.values()];
	}

	/**
	 * Uses of the symbol at an offset, without its declaration, together with the
	 * places that could not be decided. Nothing is answered when the offset
	 * names declarations of different names.
	 *
	 * Apex is searched only in files that mention the name; `text` stands in
	 * for the file asked about, which may be unsaved.
	 */
	references(
		path: string,
		text: string,
		offset: number,
		readText: ReadText,
	): Promise<ReferenceReport> {
		return referencesAt(this, normalizePath(path), text, offset, readText);
	}

	/** Imports and template tags of the component whose main script this is. */
	componentUses(path: string): Reference[] {
		return componentUses(this, normalizePath(path));
	}

	/**
	 * Markdown about a component's tag or an attribute that sets one of its
	 * `@api` members, in a template. Undefined for built-in elements and
	 * anything not certain.
	 */
	templateHover(
		path: string,
		text: string,
		offset: number,
		readText: ReadText,
	): Promise<string | undefined> {
		return templateHoverAt(this, normalizePath(path), text, offset, readText);
	}

	/**
	 * Markdown for a label or a name in inline SOQL in Apex: a label's text,
	 * a field's type, what a child relationship holds. Undefined for anything
	 * else, which Apex's own tools describe.
	 */
	apexHover(path: string, text: string, offset: number): string | undefined {
		return apexHoverAt(this, normalizePath(path), text, offset);
	}

	/**
	 * Resolves names in one Apex file's text, with SObject fields and types
	 * answered from the workspace's objects. The path is not normalised.
	 */
	resolver(file: string, text: string): FileResolver {
		return createResolver(this, file, text);
	}
}
