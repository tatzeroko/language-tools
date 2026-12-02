# Tatzeroko release comparison

v0.2.0 (A) vs v0.3.0-candidate (B), measured 2026-12-02 on darwin-arm64, Apple M5 Pro (18 CPUs, 64 GB), VS Code 1.149.0, Node v24.22.1 (harness).
All figures are **measured** in real VS Code sessions unless marked otherwise. Times in ms, memory in MB (RSS).
Sessions: 31; flagged noisy (machine busy > 20% before or after): 1; noisy sessions are left out of medians when a quiet one exists.

## VSIX provenance

- A `tatzeroko-vscode-0.2.0.vsix` sha256 `43fd08c2e7997349168c576f9aa8728d59fbbe5393fcfea7fea9067460745cb5`. Marketplace serves byte-identical bytes. Open VSX: not listed (404 Not Found).
- B `tatzeroko-vscode-0.3.0-c58b8c5.vsix` sha256 `94bb4f5127fa7fda667301ba4c59425352ad0a5248a8259f58035c5a0ff66c7b`, 519 KB (A: 3939 KB).

## 1. Startup and indexing; memory at ready

Ready = first *correct* go-to-definition answer for the readiness probe, counted from the end of `activate()`; first answer = first non-empty answer. `–` = never within the timeout. Median over quiet rounds (range in brackets).

| corpus | probe | A ready | B ready | A first answer | B first answer | A server MB | B server MB | A tsserver MB | B tsserver MB | rounds A/B |
|---|---|---|---|---|---|---|---|---|---|---|
| NPSP | apexImport | – (–) 2×– | 2661 (2646–2675) | 658 | 2661 | 150 | 144 | 405 | 580 | 2/2 |
| NebulaLogger | apexImport | – (–) 2×– | 689 (681–696) | 400 | 689 | 102 | 107 | 203 | 216 | 2/2 |
| apex-recipes | apexImport | – (–) 2×– | 625 (610–639) | 405 | 625 | 91 | 91 | 201 | 207 | 2/2 |
| fflib-apex-common | apexClassRef | – (–) 2×– | – (–) 2×– | – | – | 90 | 96 | – | – | 2/2 |
| ebikes-lwc | apexImport | – (–) 1×– | 633 (632–633) | 391 | 633 | 88 | 83 | 191 | 193 | 1/2 |
| dreamhouse-lwc | apexImport | – (–) 2×– | 688 (644–732) | 386 | 688 | 87 | 84 | 204 | 215 | 2/2 |
| coral-cloud | apexImport | – (–) 2×– | 663 (650–675) | 389 | 663 | 88 | 86 | 191 | 202 | 2/2 |
| EDA | apexImport | – (–) 1×– | 997 (997–997) | 456 | 997 | 124 | 114 | 267 | 310 | 1/1 |

## 5. Accuracy probes (definition / hover / completion)

Cells are correct/wrong/missing. Probes and expected targets are generated from the files (see README). From the last quiet round (completion scoring was corrected after round 1 of the 2026-12-02 run; see README); `flaky` counts probes whose definition verdict changed between rounds.

| corpus | kind | n | A definition | B definition | A hover | B hover | A completion | B completion | flaky A/B |
|---|---|---|---|---|---|---|---|---|---|
| NPSP | apexImport | 20 | 0/20/0 | 20/0/0 | 19/1/0 | 19/1/0 | 0/0/8 | 0/8/0 | 0/0 |
| NPSP | schemaImport | 20 | 0/0/20 | 0/20/0 | 0/20/0 | 0/20/0 | 0/0/8 | 0/8/0 | 0/0 |
| NPSP | childTag | 20 | 0/0/20 | 20/0/0 | 0/0/20 | 0/0/20 | 0/8/0 | 0/8/0 | 0/0 |
| NPSP | apexClassRef | 20 | 0/0/20 | 0/0/20 | 0/0/20 | 0/0/20 | n/a | n/a | 0/0 |
| NebulaLogger | apexImport | 20 | 0/20/0 | 20/0/0 | 20/0/0 | 20/0/0 | 0/0/8 | 8/0/0 | 0/0 |
| NebulaLogger | schemaImport | 15 | 0/0/15 | 0/14/1 | 0/15/0 | 0/15/0 | 0/0/7 | 7/0/0 | 0/0 |
| NebulaLogger | childTag | 3 | 0/0/3 | 3/0/0 | 0/0/3 | 0/0/3 | 0/3/0 | 0/3/0 | 0/0 |
| NebulaLogger | apexClassRef | 20 | 0/0/20 | 0/0/20 | 0/0/20 | 0/0/20 | n/a | n/a | 0/0 |
| apex-recipes | apexImport | 3 | 0/3/0 | 3/0/0 | 3/0/0 | 3/0/0 | 0/0/3 | 3/0/0 | 0/0 |
| apex-recipes | childTag | 5 | 0/0/5 | 5/0/0 | 0/0/5 | 0/0/5 | 0/5/0 | 0/5/0 | 0/0 |
| apex-recipes | apexClassRef | 20 | 0/0/20 | 0/0/20 | 0/0/20 | 0/0/20 | n/a | n/a | 0/0 |
| fflib-apex-common | apexClassRef | 11 | 0/0/11 | 0/0/11 | 0/0/11 | 0/0/11 | n/a | n/a | 0/0 |
| ebikes-lwc | apexImport | 6 | 0/6/0 | 6/0/0 | 6/0/0 | 6/0/0 | 0/0/6 | 6/0/0 | 0/0 |
| ebikes-lwc | schemaImport | 20 | 0/0/20 | 0/18/2 | 0/20/0 | 0/20/0 | 0/0/7 | 7/0/0 | 0/0 |
| ebikes-lwc | childTag | 9 | 0/0/9 | 9/0/0 | 0/0/9 | 0/0/9 | 0/8/0 | 0/8/0 | 0/0 |
| ebikes-lwc | apexClassRef | 4 | 0/0/4 | 0/0/4 | 0/0/4 | 0/0/4 | n/a | n/a | 0/0 |
| dreamhouse-lwc | apexImport | 4 | 0/4/0 | 4/0/0 | 4/0/0 | 4/0/0 | 0/0/4 | 4/0/0 | 0/0 |
| dreamhouse-lwc | schemaImport | 13 | 0/0/13 | 0/13/0 | 0/13/0 | 0/13/0 | 0/0/8 | 8/0/0 | 0/0 |
| dreamhouse-lwc | childTag | 3 | 0/0/3 | 3/0/0 | 0/0/3 | 0/0/3 | 0/3/0 | 0/3/0 | 0/0 |
| dreamhouse-lwc | apexClassRef | 5 | 0/0/5 | 0/0/5 | 0/0/5 | 0/0/5 | n/a | n/a | 0/0 |
| coral-cloud | apexImport | 6 | 0/6/0 | 6/0/0 | 6/0/0 | 6/0/0 | 0/0/6 | 6/0/0 | 0/0 |
| coral-cloud | schemaImport | 6 | 0/0/6 | 0/6/0 | 0/6/0 | 0/6/0 | 0/0/6 | 6/0/0 | 0/0 |
| coral-cloud | childTag | 5 | 0/0/5 | 5/0/0 | 0/0/5 | 0/0/5 | 0/5/0 | 0/5/0 | 0/0 |
| coral-cloud | apexClassRef | 13 | 0/0/13 | 0/0/13 | 0/0/13 | 0/0/13 | n/a | n/a | 0/0 |
| EDA | apexImport | 20 | 0/20/0 | 20/0/0 | 19/1/0 | 19/1/0 | 0/0/8 | 0/8/0 | 0/0 |
| EDA | schemaImport | 1 | 0/0/1 | 0/1/0 | 0/1/0 | 0/1/0 | 0/0/1 | 0/1/0 | 0/0 |
| EDA | childTag | 20 | 0/0/20 | 20/0/0 | 0/0/20 | 0/0/20 | 0/8/0 | 0/8/0 | 0/0 |
| EDA | apexClassRef | 20 | 0/0/20 | 0/0/20 | 0/0/20 | 0/0/20 | n/a | n/a | 0/0 |

## 7. Zero configuration, zero workspace writes

Every file of the workspace copy (dotfiles included) hashed before and after each session. Paths created/modified/deleted, by installed extension set:

| extensions | sessions | created | modified | deleted |
|---|---|---|---|---|
| v0.2.0 | 15 | none | none | none |
| v0.3.0-candidate | 16 | none | none | none |

## Machine load

Busy fraction of all CPUs over 3 s, sampled before and after every session (VS Code not running): before median 8% (6–16%), after median 9%.

## Session problems

- 031-startup-EDA-B-r1: exit SIGKILL, no probe result

