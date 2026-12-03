# What the plugin's declarations cost tsserver

> Archived. The scripts are at [experiments/tsserver-memory](https://github.com/tatzeroko/tatzeroko/tree/7a4801f09cfe02f30b4b9f7b6c25b79e44d624a8/experiments/tsserver-memory); commands below refer to them.

`run.mjs` starts a real tsserver for each variant on one workspace, opens the
same LWC scripts and does what VS Code does with them: hover on each import,
diagnostics, and completion with auto-imports. It then samples the server's
resident memory (median of three samples). See the header of `run.mjs` for
the variants.

```sh
pnpm build
node experiments/tsserver-memory/run.mjs <workspace> --files 20 --rounds 2
```

## NPSP, 20 scripts, TypeScript 5.9.3, Node 24, macOS arm64 (2026-12-02)

Resident memory in MB (two rounds). Times are for the whole workload.

| variant | before (3d52ab0+) | after excluding virtual files from auto-imports |
|---|---|---|
| no plugin | 485, 487 | 485, 486 |
| plugin, no declarations | 485, 484 | 487, 495 |
| all declarations | 568, 565 (1.94 s) | 519, 519 (1.58 s) |
| without Apex | 560, 557 | 512, 511 |
| without labels and schema | 497, 498 | 505, 501 |
| shared file trimmed to imported names | 528, 534 | 517, 514 |

- Completion offered 43,737 auto-import entries from virtual files across 20
  requests, against 5,499 genuine ones in total. Each would have imported from a path
  that is not on disk. Indexing them cost about 47 MB. Virtual files are now
  excluded with TypeScript's `autoImportFileExcludePatterns`.
- What remains (about 25–33 MB over no plugin here) types about 1,000
  imports: roughly 16 MB for labels and schema (one stub per imported module
  plus the shared file) and 8 MB for Apex. Declaring only the imported names
  would save 3–5 MB; not worth regenerating on every new import.

## NPSP, 20 scripts, TypeScript 6.0.3 (VS Code 1.149's), heap after a forced GC (2026-12-03)

`--typescript <VS Code's or a cached TypeScript lib folder>`; the heap is read
through the inspector after two full collections. Two rounds, identical.

| variant | heap MB | RSS MB | program files |
|---|---|---|---|
| plugin, no declarations | 225 | 529 | 363 |
| all declarations | 249 | 541–547 | 1,356 |
| without Apex | 245 | 532 | 1,251 |
| without labels and schema | 233 | 526 | 468 |
| shared file trimmed to imported names | 243 | 536–539 | 1,356 |
| without other components' modules (`-lwc`) | – | 542 | 1,356 |

- The declarations retain 24 MB of heap: labels and schema 16 MB (about 890
  one-line stub files and the shared file), Apex 4 MB, the rest 4 MB.
- The extra program files are the declarations themselves (one-line stubs
  and shared files held in memory), not more source files of the project.
- In packaged sessions (`../release-compare`), NPSP's tsserver reached
  ~580 MB RSS against ~405 MB for v0.2.0. That compares different workloads
  (v0.2.0's probes failed, the candidate's resolved and were checked), so it
  is not the declarations' cost, which the equal-workload rows here measure.
  What the remaining difference consists of has not been measured.
- Not pursued: one ambient file instead of the stubs (at most part of
  16 MB, and ambient declarations would override a project's own typings);
  trimming the shared file (6 MB, and a new import would show errors until
  the declarations are regenerated).

## NPSP, 20 scripts, TypeScript 6.0.3, independent re-run (2026-12-03)

`--variants none,empty,full --rounds 2`, NPSP at f5072b4, macOS arm64, Node 24.

| variant | RSS MB (median) | heap MB | program files |
|---|---|---|---|
| no plugin | 497 | 204 | 363 |
| plugin, no declarations | 496 | 204 | 363 |
| all declarations | 519 | 227 | 1,356 |

Same workload in every row: the declarations cost about 22 MB RSS and 23 MB
of heap.
