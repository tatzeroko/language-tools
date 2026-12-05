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
- TypeScript skips folders that do not exist, so the host must report virtual folders too. Without that, shared
  shapes were silently `any`, while hover still named them.
- `@wire` needs something constructable, so declarations are callable constants. A call then has two definitions,
  which the plugin merges. Wire values also accept strings, because legacy decorators cannot check `"$property"`.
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

`experiments/ts7-overlay` (archived: see [research](../research/README.md)) runs the last row with an **unmodified** `jsconfig.json` and no files: all
declarations and an adjusted config come from memory. The result equals tsserver's on both versions.
On NPSP: 134 ms to open and check, 113 MB for the compiler process.

**Correction:** an earlier version of this record called 7.0's errors unavoidable. The TypeScript 7
extension (1.0.2, bundling 7.0.2) already offers `registerLspMiddleware`. With it, hover, definition and
missing-module errors are corrected for modules we know, and nothing else; a VS Code test checks that a
truly missing module is still reported. Without that API the server only adds navigation. Types of
members (`rows[0].name`) come from a second TypeScript 7.0 process in the server, the extension's own copy, which sees
the declarations through file system callbacks. Its semantic errors (2000-2999, 7000-7099, from 18000) replace
TypeScript's; everything else stays. It starts on first use, stops when idle, and is abandoned after three failures,
leaving TypeScript's answers as they were. 7.1 beta is not accepted: after an edit its API returned old diagnostics in
our use of it.

## Numbers

NPSP, 1,044 classes, 765 fields: 0.55-1.4 s from spawn to declarations (4 runs), 144-149 MB, 332 KB
sent. 0.2.0 took 2.0 s and 433 MB for untyped results.

## Known gaps

The whole state is sent on every change that moves an offset. On NPSP that is 332 KB, 0.2 ms to write and
0.3 ms to parse, so deltas, which can go stale when tsserver restarts, are not worth it. Generation takes 5 ms.
Clients other than VS Code must forward `tatzeroko/typings` themselves. Standard fields are typed from
`.sfdx/tools/sobjects` when the Salesforce extension wrote it, and are `any` otherwise.

## With the official Salesforce extensions

Tested in VS Code 1.148 with the core, Apex and LWC extensions 68.12.0 and their Apex server answering: one definition
per request, no repeated references, and component uses added to Apex references. Not tested: an authorised org,
their refreshed object definitions, and the separate TypeScript Apex extension.

## `any`, `unknown` and silent failure

`unknown` was tried in each place separately on three projects. For parameters it added no error, and values only flow
in, so parameters are `unknown` where unchecked. For record fields it added 3 errors to working NPSP code, and for
results 2 to NebulaLogger, so those stay `any`. Shape fields added none, but only four exist; they stay `any` as results.

Hover is no evidence of a type: it printed `_.Row` while the checker saw `any`. Tests now use exact-type assertions,
require every generated declaration to check without `skipLibCheck`, and contain `@ts-expect-error` lines in VS Code
on TypeScript 6 and 7, where a silent `any` becomes an unused expectation. Reintroducing two such defects failed them.

## Decorators

With `experimentalDecorators`, which Salesforce's default config sets, the `lwc` 9.6.1 types reject `@api`, `@track` and
`@wire` (TS1240, TS1241). A file without any of our declarations fails the same way on 5.9, 6.0 and 7.0, and passes
without the option. On real components our types add none: 674 before and after in NPSP, 45 in NebulaLogger. This is
upstream, so it is not hidden. Ours was accepting only functions in `@wire`, and number values without `"$property"`.
