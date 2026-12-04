# Agent instructions

Tatzeroko gives Salesforce projects semantic code intelligence: navigation,
references, hovers, completion and typed declarations across Apex, Lightning web
components and metadata. How the packages fit together is in
[docs/architecture.md](docs/architecture.md); why, in
[docs/decisions/](docs/decisions/README.md).

## Packages

| Package | Role |
|---|---|
| `packages/core` | Everything Salesforce-specific; no editor or LSP code. Bundled into the server. |
| `packages/language-server` | LSP server over core; also answers the extension's TypeScript 7 requests. |
| `packages/typescript-plugin` | tsserver plugin serving declarations from memory. |
| `packages/tatzeroko-vscode` | The VS Code extension. |

## Commands

```sh
pnpm install
pnpm build                      # every package
pnpm test                       # unit tests, without the extension
pnpm typecheck
pnpm lint                       # Biome lint and format; pnpm lint:fix applies fixes
pnpm -C packages/<name> test    # one package
```

Extension integration suites run only through
`packages/tatzeroko-vscode/scripts/vscode-test.mjs` (`default`, `native`,
`coexistence`), which isolates VS Code in a throw-away profile. Manual checks
follow [docs/manual-testing.md](docs/manual-testing.md). There are no
performance benchmarks; `experiments/accuracy.mjs` measures accuracy, not
speed. Measure performance with reproducible commands on public projects.

## Project constraints

These apply to every change and take precedence over general guidance.

- **Never guess.** Where the files do not decide an answer, give none rather
  than a likely one. Misleading navigation or types are worse than missing
  ones.
- **Never write to the user's workspace.** Declarations and other generated
  content live in memory
  ([decision 2](docs/decisions/0002-no-workspace-writes.md)).
- **Coexist with Salesforce's extensions.** Routing decides where Tatzeroko
  answers beside them; do not duplicate or suppress their answers without
  reason.
- **Keep editors responsive.** Bound work, defer what can wait, and fall back
  to the editor's own answer rather than block it.
- **Respect project and package boundaries.** Answers cross into another
  project only along a declared package dependency or when the user enables
  it.
- **Never touch the developer's own editor.** Editor tests use the isolated
  infrastructure above, never a personal VS Code profile or extensions.

## Engineering standards

Use the `engineering-standards` skill
(`.agents/skills/engineering-standards/`) when writing, refactoring or reviewing
code. `packages/language-server` is the reference implementation of its
patterns: start with `src/index.ts`, `src/context.ts`, `src/handlers.ts`,
`src/workspace/index.ts` and `src/native-overlay/index.ts`.

It still contains known debt. Do not copy these as approved patterns:

- regular-expression parsing of generated declarations
  (`workspace/queries.ts`);
- `.catch(() => undefined)` around file reads, which hides unexpected errors;
- `changedFiles` cleared after an `await` in `native-overlay/session.ts`, which
  can lose a change;
- linear scans over virtual files (`native-overlay/source-map.ts`,
  `virtual-fs.ts`).

A new language-server feature usually needs its capability declared in `src/lifecycle.ts`, a `decorate*` handler beside its siblings, and consideration of routing in src/routing.ts. Preserve independent provider behavior and verify coexistence with Salesforce's extensions.

## Git

- Do not commit, push, merge, tag, publish or trigger remote CI unless asked.
- Commit messages follow Conventional Commits (commitlint).
- Do not add AI co-author trailers, promotional footers or agent session links
  to commits or pull requests.
- Do not rewrite history without explicit permission.
