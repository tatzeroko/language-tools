# 4. Resolve expressions and references, and never guess

`FileResolver` types receivers: locals, parameters, fields, loops, `catch`, casts, `new`, chains,
collections, SOQL, SObject relationships and inherited members. Overloads that disagree on a type give
none. Nothing is stored; a file is tokenized when asked about.

References cover Apex, LWC imports, template tags, `@salesforce/schema` and field metadata. An Apex use
whose receiver is unknown is left out, so results are precise but not complete: do not build rename on
them. The server answers only what others do not: cross-language always, Apex to Apex only between
projects and only with `tatzeroko.experimental.crossProjectApex`.

## Evidence (`experiments/parsers/resolve-eval.mjs`)

A *contradiction* is a receiver resolved to a workspace type that lacks the member. Valid code has none.

| | Member accesses | Resolved to a workspace member | Contradictions | All accesses resolved in |
|---|---|---|---|---|
| NPSP | 129,021 | 40,843 | 6 | 1.0 s |
| NebulaLogger | 65,138 | 15,227 | 87 | 1.4 s |
| apex-recipes | 5,357 | 1,124 | 1 | 37 ms |
| fflib | 4,538 | 1,383 | 0 | 38 ms |

The metric found four wrong rules during development. It cannot see a wrong type that happens to have
the member, or missing answers: 30-55% of accesses have a receiver we do not type, many of them platform
types. There is no comparison with a compiler yet.

LWC imports equal `ts.preProcessFile` on all 1,976 imports of 171 scripts (Jest tests excluded).
References over LSP on NPSP: 5-110 ms.

## Rust, NAPI-RS, WASM

Not adopted. Resolving every access of NPSP takes about a second; an editor asks for one. No measured
step is slow enough to pay for native builds. Rust was measured only for lexing (decision 1); NAPI-RS and
a WASM build of our own were not. Reconsider for whole-workspace diagnostics on every keystroke.
