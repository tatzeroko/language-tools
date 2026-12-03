# tatzeroko-language-tools

Tatzeroko is a unified language tooling foundation for Salesforce projects,
designed to improve the developer experience by extending TypeScript and editor tooling
with Salesforce workspace awareness and custom resolution capabilities.

The project focuses on building the **infrastructure required for Salesforce-aware tooling** —
such as generated declarations, custom module resolution, and editor integration —
with deeper Salesforce-specific type intelligence planned for future releases.

## ✨ What it does (today)

- **Typed imports in Lightning web components**: `@salesforce/apex/…` gets the `@AuraEnabled` method's parameter and
  return types (wrapper classes, enums, records); labels, schema fields, static resources, message channels and custom
  permissions are typed too. Everything stays in memory: nothing is written to your project.
- **Navigation across languages**: go to definition and references between Apex, LWC scripts and templates, Aura,
  Visualforce, flows, custom metadata and field metadata; fields and objects in inline SOQL.
- **Several Salesforce projects in one workspace**, each with its own namespace and package directories, following
  packages' declared `dependencies` by default.
- **Beside Salesforce's extensions**, leaving to their Apex and LWC servers what they already answer.
- **TypeScript 5.9 and 6.x** through a tsserver plugin; **TypeScript 7 native preview** experimentally, through the
  preview's middleware API.

What it does not do yet, and why, is listed under
[Limits](packages/tatzeroko-vscode/README.md#limits). How it is built: [docs/architecture.md](docs/architecture.md).

## 📦 Monorepo structure

| Package | Description |
| - | - |
| <code><a href="packages/tatzeroko-vscode">tatzeroko-vscode</a></code> | The VS Code extension. Ships the language server and the TypeScript plugin built from this repository. |
| <code><a href="packages/language-server">@tatzeroko/language-server</a></code> | Language server providing editor-facing features (npm). |
| <code><a href="packages/typescript-plugin">@tatzeroko/typescript-plugin</a></code> | TypeScript server plugin serving the typed declarations from memory (npm). |
| <code><a href="packages/core">@tatzeroko/core</a></code> | Salesforce workspace model, Apex, SOQL and metadata. Private; bundled into the language server. |

Releases: Changesets versions the npm packages; the extension is released from an `extension-X.Y.Z` tag on `main`,
built once with `pnpm package:vsix`, tested as installed on Linux, macOS and Windows, and that same file published.

## 🚀 Getting started

### VS Code
Search for **Tatzeroko Language Tools** in the VS Code Marketplace and install the extension.

This will automatically enable the TypeScript plugin and language server for supported projects.

### Other editors
Support for editors beyond VS Code is not yet provided. Manual configuration may be possible,
and documentation for additional editors may be added in the future.

## ❤️ Support the project

If you find this project useful or interesting, consider supporting its development:

- GitHub Sponsors: https://github.com/sponsors/Tatzeroko

Support helps keep the project open, maintained, and community-focused.
