# 2. Nothing is written to the workspace

Supersedes an earlier experiment on this branch that wrote a `.tatzeroko` folder per project.

The server generates declarations and sends them to the client. The client passes them to the
TypeScript plugin with `configurePlugin`. The plugin answers `fileExists`, `readFile` and
`watchFile` on tsserver's host for paths below `.tatzeroko-virtual/`, which exist nowhere. TypeScript
then treats them as ordinary files, so script infos, invalidation and declaration maps work unaided.
A CI check fails if the server adds anything to a project.

## Alternatives

| Option | Zero config | Finding |
|---|---|---|
| Virtual files at the tsserver host | yes, TypeScript 5 and 6 | **Chosen.** Tested on 5.9.3 and 6.0.3 |
| 0.2.0's language service host override | yes, TypeScript 5 and 6 | Opened script infos by hand; one namespace for all projects |
| Files in VS Code extension storage or a cache | yes, TypeScript 5 and 6 | Works the same, but adds cleanup, stale state and races between windows, for no gain. Not built |
| VS Code virtual documents | - | tsserver and TypeScript 7 resolve imports from their own file system, not from editor documents. Not tested |
| Files in the workspace, with `extends` | no | Works on 5.9, 6.0 and 7.0. Rejected: modifies repositories |
| `node_modules` in a parent folder | partly | Rejected: changes resolution for unrelated projects |

Lessons the tests now hold:
- tsserver creates the plugin once per project but shares its host, so the store is per process.
- tsserver records a new configuration *after* notifying plugins. A project reloaded meanwhile is
  given the old one, so a plugin may only use it to seed an empty store.

## TypeScript 7

| | 7.0.2 | 7.1.0-beta |
|---|---|---|
| tsserver plugins | no | no |
| Change a running server's module resolution from an extension | none found | content mappers, for other file extensions |
| Change its answers from an extension | no | `registerLspMiddleware`: hover, completion, definition, references, diagnostics and more |
| Own compiler process with file system callbacks | yes (`typescript/unstable`) | yes (`typescript/sync`), incompatible API |

`experiments/ts7-overlay` runs the last row with an **unmodified** `jsconfig.json` and no files: all
declarations and an adjusted config come from memory. The result equals tsserver's on both versions.
On NPSP: 134 ms to open and check, 113 MB for the compiler process.

**Unavoidable on 7.0, as far as we found:** an extension cannot stop the editor's own server from
reporting an unresolved `@salesforce/apex` import in TypeScript files or with `checkJs`, and its hover
says `any`. Plain JavaScript components show no error. Our server still navigates (the extension turns
this on with `js/ts.experimental.useTsgo`).

**Path for 7.1:** run the overlay process and correct answers through the middleware. Not built: it
is a beta, its API changed between 7.0 and 7.1, and the contract was only read, not run in VS Code.

## Numbers

NPSP, 1,044 classes, 765 fields: 0.55-1.4 s from spawn to declarations (4 runs), 144-149 MB, 332 KB
sent. 0.2.0 took 2.0 s and 433 MB for untyped results.

## Known gaps

The whole state is sent on every change that moves an offset (332 KB on NPSP, after a 200 ms pause).
Clients other than VS Code must forward `tatzeroko/typings` themselves. `@wire` parameters are not
checked, and standard fields without local metadata stay `unknown`.
