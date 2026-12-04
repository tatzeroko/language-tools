import type * as ts from "typescript/lib/tsserverlibrary";
import type { VirtualFiles } from "./virtual-files";

/** Where Salesforce's extensions generate their own module stubs. */
const SFDX_STUBS_FOLDER = "/.sfdx/typings/lwc/";
const SFDX_APEX_STUBS_FOLDER = `${SFDX_STUBS_FOLDER}apex/`;

/** Salesforce's other generated stubs, by the module prefix they declare. */
const SFDX_STUB_PREFIXES: ReadonlyArray<readonly [RegExp, string]> = [
	[/\/customlabels\.d\.ts$/, "@salesforce/label/"],
	[/\.resource\.d\.ts$/, "@salesforce/resourceUrl/"],
	[/\.messageChannel\.d\.ts$/, "@salesforce/messageChannel/"],
];

/**
 * Makes a project resolve Tatzeroko's modules to their virtual declarations,
 * and hides the Salesforce stubs those declarations replace.
 */
export const decorateLanguageServiceHost = (
	typescript: typeof ts,
	host: ts.LanguageServiceHost,
	virtualFiles: VirtualFiles,
): void => {
	decorateModuleResolution(typescript, host, virtualFiles);
	decorateScriptFileNames(host, virtualFiles);
};

/**
 * Resolves modules to virtual declarations where TypeScript found nothing or
 * only a Salesforce stub typed `any`. The user's own configuration wins
 * otherwise.
 */
const decorateModuleResolution = (
	typescript: typeof ts,
	host: ts.LanguageServiceHost,
	virtualFiles: VirtualFiles,
): void => {
	const resolveModuleNameLiterals = host.resolveModuleNameLiterals?.bind(host);
	if (!resolveModuleNameLiterals) {
		return;
	}

	host.resolveModuleNameLiterals = (literals, containingFile, ...rest) => {
		const resolutions = resolveModuleNameLiterals(
			literals,
			containingFile,
			...rest,
		);

		return resolutions.map((resolution, index) => {
			const declarationFile = virtualFiles.resolveModule(
				literals[index].text,
				containingFile,
			);
			if (!declarationFile || !canReplaceResolution(resolution)) {
				return resolution;
			}

			return {
				...resolution,
				resolvedModule: {
					resolvedFileName: declarationFile,
					extension: extensionOf(typescript, declarationFile),
					isExternalLibraryImport: false,
				},
			};
		});
	};
};

/**
 * Leaves out the Salesforce stubs that virtual declarations replace. An ambient
 * declaration beats any resolution, so a stub declaring the same module would
 * otherwise win.
 */
const decorateScriptFileNames = (
	host: ts.LanguageServiceHost,
	virtualFiles: VirtualFiles,
): void => {
	const getScriptFileNames = host.getScriptFileNames.bind(host);

	host.getScriptFileNames = () =>
		getScriptFileNames().filter((file) => !isReplacedStub(virtualFiles, file));
};

/** Whether TypeScript found nothing, or only a Salesforce stub. */
const canReplaceResolution = ({
	resolvedModule,
}: ts.ResolvedModuleWithFailedLookupLocations): boolean =>
	!resolvedModule ||
	resolvedModule.resolvedFileName.includes(SFDX_STUBS_FOLDER);

/**
 * Whether a Salesforce stub declares modules that the file's project has
 * virtual declarations for. Apex stubs are replaced wherever the project has
 * any declarations; the others only where it declares their kind of module.
 */
const isReplacedStub = (virtualFiles: VirtualFiles, file: string): boolean => {
	if (!file.includes(SFDX_STUBS_FOLDER)) {
		return false;
	}
	if (file.includes(SFDX_APEX_STUBS_FOLDER)) {
		return virtualFiles.hasTypingsFor(file);
	}

	const prefix = SFDX_STUB_PREFIXES.find(([pattern]) =>
		pattern.test(file),
	)?.[1];

	return (
		prefix !== undefined && virtualFiles.declaresModulesWithPrefix(file, prefix)
	);
};

const extensionOf = (typescript: typeof ts, file: string): ts.Extension => {
	if (file.endsWith(".d.ts")) {
		return typescript.Extension.Dts;
	}
	if (file.endsWith(".ts")) {
		return typescript.Extension.Ts;
	}
	return typescript.Extension.Js;
};
