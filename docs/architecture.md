# Architecture (v0.3.0)

How the pieces fit at run time. The reasons behind them are in
[`decisions/`](decisions/README.md).

## Packages

| package | published | role |
|---|---|---|
| `packages/core` (`@tatzeroko/core`) | no, private, 0.0.0 | Everything Salesforce-specific: project discovery from `sfdx-project.json`, the Apex extractor and resolver, SOQL, metadata, LWC, typings. No editor or LSP code. Bundled into the language server by esbuild. |
| `packages/language-server` (`@tatzeroko/language-server`) | npm | An LSP server over core: definitions, references, hover, completion, file watching, routing beside Salesforce's servers, the status request, typings for the plugin, answers for TypeScript 7. Ships one bundle, `dist/index.js`. |
| `packages/typescript-plugin` (`@tatzeroko/typescript-plugin`) | npm | A tsserver plugin that serves the typed declarations (`@salesforce/apex/…`, labels, schema, …) from memory. |
| `packages/tatzeroko-vscode` | Marketplace | The extension: starts the server, hands typings to the plugin, adds the status command and the TypeScript 7 middleware. |
| `packages/apex-multiproject-poc` | no | An experiment with Salesforce's Apex server per project ([decision 3](decisions/0003-apex-language-server.md)). Not shipped. |

The extension's VSIX carries the server and the plugin from the workspace, not
from npm (`scripts/package-vsix.mjs`), so the extension and the npm packages of
one release hold the same code.

## Flow

```
VS Code ── LSP ──► language server (core) ── reads ──► workspace files (never writes)
   │                     │
   │  tatzeroko/typings  │  (notification: declarations per project)
   ◄─────────────────────┘
   │
   ├─ TypeScript 5.9 / 6.x: configurePlugin ──► tsserver + @tatzeroko/typescript-plugin
   │                                              (declarations in memory; tells VS Code
   │                                               to re-check open files when they change)
   │
   └─ TypeScript 7 native preview (loads no plugins): registerLspMiddleware
        definition, hover, diagnostics, module-name completion
        ── tatzeroko/script ──► language server answers for known modules
```

- **Nothing is written to the workspace** ([decision 2](decisions/0002-no-workspace-writes.md)):
  declarations live in the plugin's memory; nothing goes in `.sfdx` or
  `node_modules`.
- **Projects:** every `sfdx-project.json` is a project with its own namespace and
  package directories. Answers stay inside a project, except along a
  package's declared `dependencies` (on by default) and, with
  `tatzeroko.experimental.crossProjectApex`, into any project.
- **Never guess** ([decision 4](decisions/0004-resolution-and-references.md)):
  where the files do not decide an answer (standard objects without metadata,
  `TYPEOF`, dynamic SOQL, a class name declared by two dependencies), there is
  none rather than a likely one.

## Beside Salesforce's extensions

`language-server/src/routing.ts` decides per request whether Tatzeroko answers:
not in component scripts (the TypeScript plugin does), and from Apex into
another project only along declared package dependencies or when asked to.

It does not ask whether Salesforce's Apex or LWC extension is installed.
Their servers read only the first workspace folder's `sfdx-project.json`, and
even there leave answers out (measured on apex-recipes: no definition at 234 of
some 3,000 Apex references Tatzeroko resolves). Both extensions answer, and
VS Code merges the results: definitions and references that lead to the same
file and range are shown once, which they do for Apex, as both servers point at
the declared name. Completions and hovers in templates are shown from both.

Salesforce's servers keep their own answers: from a nested project, Salesforce's
Apex server can also lead to a same-named class of the first folder's project.
Apex completion and hover on Apex types come only from Salesforce's server, so
nested projects have neither.

## TypeScript 7

Experimental. TypeScript 7's native server loads no tsserver plugins, so the
extension asks `TypeScriptTeam.native-preview` for its `registerLspMiddleware` API
and corrects definition, hover, diagnostics and module-name completion for the
modules Tatzeroko knows. If the API is missing or changes, or a method cannot be
registered, that method keeps TypeScript's own answer and everything else still
works. TypeScript 7 itself still sees those modules as unresolved, so its own
checking, inference and quick fixes treat imported values as `any`; Tatzeroko
removes the unresolved-module errors, adds the diagnostics it computes for those
imports, and replaces hovers that fell back to `any`.

## Tests

- Unit tests per package (`pnpm test`), including
  `core/test/adversarial.test.ts`.
- VS Code integration suites (`packages/tatzeroko-vscode/scripts/vscode-test.mjs`),
  each in a throw-away profile: `default`; `coexistence` (Salesforce's Apex and
  LWC extensions); `native` (TypeScript 7). `--vsix` runs a suite against an
  installed VSIX.
- CI: units and `default` on three systems; the VSIX built once and tested
  installed on three systems; `coexistence` and `native` on pull requests that
  touch sources and on `develop/next`.
- Accuracy on public projects: `experiments/accuracy.mjs` (floors in CI) and
  `experiments/oracle/` (independent checkers).
