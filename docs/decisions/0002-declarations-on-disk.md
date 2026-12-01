# 2. Declarations are files on disk

The server writes `.tatzeroko/` in each Salesforce project: one `.d.ts` and declaration map per
`@AuraEnabled` method, shared shapes, and a `tsconfig.json` with `paths`. The folder ignores itself
in git. The plugin only resolves modules to these files.

## Why

TypeScript 7 has no tsserver (checked in 7.0.2), so the old plugin cannot run there. The virtual file
system also needed private tsserver state, kept one global namespace and lost files between projects.

`experiments/typings/run.mjs`, no plugin, path with a space, two projects with a same-named class:

| | 5.9.3 tsserver | 6.0.3 tsserver | 7.0.2 `tsc --lsp` |
|---|---|---|---|
| Only the deliberate type errors | yes | yes | yes |
| Import to the method in the `.cls` file | yes | yes | yes |
| `c/*` outside the config folder | yes | yes | yes |
| Other namespace, Apex and LWC | yes | yes | yes |

| NPSP | 0.2.0 | Now |
|---|---|---|
| Spawn to declarations ready | 2.0 s | 0.5-0.7 s |
| Server RSS | 433 MB | 123 MB |

## Consequences

- We write into the user's workspace. Writes are atomic, never follow a symlinked output folder and
  never recreate a deleted project.
- TypeScript 7 users extend the generated config, and must not include `.sfdx/typings/lwc/apex`,
  because ambient modules win over `paths`:
  `{ "extends": "../../../../.tatzeroko/tsconfig.json" }`. A config that sets its own `paths`
  replaces the generated ones. This step needs a better onboarding.
- The same files type-check in CI with plain `tsc`.
- Adding or removing a module reloads tsserver projects; edits do not.
- File watching moves to the LSP client. Clients without dynamic registration get only open files.

## Not done

Go to definition on a returned field lands in `shapes.d.ts`, not in Apex. `@salesforce/schema` and
labels are untouched. `@wire` parameters are not checked. LWC `isExposed` is not honoured across
namespaces. VS Code with the TypeScript 7 extension was not tested, only the compiler's own server.
