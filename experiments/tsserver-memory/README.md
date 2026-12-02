# What the plugin's declarations cost tsserver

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
