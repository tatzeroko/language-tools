# 6. A shared Tatzeroko core

Status: **proposal**, for the comparison with the CLI. Nothing has moved between repositories.

## What exists

`@tatzeroko/core` is about 4,900 lines of TypeScript with no runtime dependencies. Its only platform needs are
`node:path` (in typings) and `node:fs` (in discovery). Its internal layers, measured from imports, have no cycles:

| Layer | Modules | Knows nothing of |
|---|---|---|
| Discovery | `workspace/paths`, `model`, `scan` (folders and manifests, never writes) | languages |
| Facts | `apex/lexer`, `facts`, `lwc/facts`, `metadata/links` | other files, projects |
| Indexes | `index/apex-index`, `lwc-index`, `sobject-index`, `link-index` | editors, TypeScript |
| Resolution | `index/infer`, `platform`, `semantic` | presentation |
| Output | `typings/*` (declarations and maps) | how they are delivered |

Above it sit three presentations: the language server, the TypeScript plugin (memory only) and the TypeScript 7
overlay. Agent queries in `experiments/agent-query` would be a fourth. Each is a few hundred lines.

## Proposal

One package, `core`, with these layers kept as folders, not packages. Split only when a consumer needs one layer
without the rest, for example a browser host without `scan`. Rules that already hold and should be tested:

- Facts are pure functions of `(path, text)`. This allows caching by content hash, any revision without a checkout,
  and moving an extractor to Rust or WASM without changing callers.
- Indexes are incremental per file and never read files themselves. Whoever owns I/O feeds them.
- Every answer carries certainty: certain, possible, undecided or outside the index. Nothing guesses silently.
- Places are file plus offset in core, and `path:line:column` at the edge.

## How the consumers would use it

| Consumer | Uses | Owns |
|---|---|---|
| Language server | all layers | documents, watching, protocol |
| VS Code extension | nothing directly | TypeScript bridges, settings |
| CLI | discovery, facts, indexes, queries | git, org access, output formats |
| Tests and accuracy | everything | pinned projects, oracles, limits |
| Agents | queries | transport: one-shot JSON first |

A revision-aware CLI needs facts of a file at any commit. Facts are already pure, so `git cat-file` input works
without a working tree; the indexes accept them unchanged.

## Not decided

Whether discovery should be strict (the CLI rejects broken manifests) or tolerant (an editor must not). Both are
needed: keep the tolerant model in core and let a consumer reject on `problems`. How package dependencies by ID are
linked. Whether the query layer belongs in core or beside it. Whether one oracle harness serves both repositories.
