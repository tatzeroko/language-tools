# 1. One core, with Apex facts in TypeScript

`@tatzeroko/core` holds the workspace model (projects, ownership, namespaces, package
visibility), Apex facts, the index and the declaration generator. It has no editor, tsserver or
native dependency. It is private and bundled into the language server.

## Why not tree-sitter

0.2.0 shipped a grammar that loads on 1 of 6 VS Code targets (`scripts/check-native.mjs` on the
unpacked VSIX): the release job compiles it on Linux x64, and `node-gyp-build` prefers that local
build everywhere. Other users silently got a regex fallback. `tree-sitter-sfapex` 3.0.2 still has
no Linux prebuild.

| 1,450 classes, 18.4 MB | First run | Warm | Peak RSS |
|---|---|---|---|
| tree-sitter 2.4.1, native, plus declarations | 881 ms | 887 ms | 1,332 MB |
| tree-sitter 3.0.2, WASM, plus declarations | 1,515 ms | 1,469 ms | 405 MB |
| Core: declarations and identifier sets | 143 ms | 104 ms | 181 MB |

The tree-sitter figures include walking the tree from JavaScript, which is much of their cost.

Accuracy: all 25,752 declarations in the 1,447 files that tree-sitter parses without errors match,
with none extra. The oracle was mutation-tested; one of three mutants survived because the corpora
do not contain that case, which is now a unit test. 6,000 corrupted inputs: no exception, worst 1.3 ms.

## Why not Rust, yet

The hot loop (lex and intern) takes 35 ms in Rust and about 103 ms in JavaScript for 18.4 MB. That
saves 70 ms once per start, against 0.09 ms for a typical edit. It does not pay for six prebuilt
binaries. Facts are plain data and `Uint32Array`s, so a Rust or WASM extractor can replace
`extractApexFacts` alone. Reconsider for expression-level type inference, many revisions at once,
or multi-million-line workspaces.

## Index

Files keep a sorted set of symbol ids, not positions; positions come from re-scanning matches.
1,488 files: 0.74 s to scan, read and index; 21 MB retained; name resolution 2 µs; files
mentioning a symbol 15 µs.

Resolution returns all equally ranked candidates and never guesses. Order: own, declared
dependency, undeclared. Namespaced code is visible outside only if `global`, or
`@NamespaceAccessible` within the namespace.

## Known gaps

Package dependencies by id (not name) are not linked. Symlinked folders are not followed.

## Memory, later measurement

Facts of NPSP's 1,070 classes cost 15.4 MB, about 6 MB of content: arrays grown by pushing keep room for 17 entries,
and every member had its own modifier list. Trimmed arrays and one shared list per set of modifiers: 10.4 MB. The
server's resident size was mostly V8's young generation: with `--max-semi-space-size=4`, which the extension now
passes, NPSP took 109-118 MB instead of 171-175 MB, with no measurable change in start or query time. 7,570 metadata
files add 6.5 MB. Rust would save memory only on the facts; nothing measured makes that worth native builds.
