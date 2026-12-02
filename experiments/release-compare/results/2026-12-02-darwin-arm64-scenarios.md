# Tatzeroko release comparison

v0.2.0 (A) vs v0.3.0-candidate (B), measured 2026-12-02 on darwin-arm64, Apple M5 Pro (18 CPUs, 64 GB), VS Code 1.149.0, Node v24.22.1 (harness).
All figures are **measured** in real VS Code sessions unless marked otherwise. Times in ms, memory in MB (RSS).
Sessions: 27; flagged noisy (machine busy > 20% before or after): 1; noisy sessions are left out of medians when a quiet one exists.

## VSIX provenance

- A `tatzeroko-vscode-0.2.0.vsix` sha256 `43fd08c2e7997349168c576f9aa8728d59fbbe5393fcfea7fea9067460745cb5`. Marketplace serves byte-identical bytes. Open VSX: not listed (404 Not Found).
- B `tatzeroko-vscode-0.3.0-c58b8c5.vsix` sha256 `94bb4f5127fa7fda667301ba4c59425352ad0a5248a8259f58035c5a0ff66c7b`, 519 KB (A: 3939 KB).

## 2. Memory over a long session with periodic edits

RSS sampled every interval while an unsaved edit is applied and a definition is requested. Medians over quiet rounds of: value at ready, peak, last sample. Growth = last minus first sample.

| version | corpus | rounds | server ready | server peak | server last | server growth | tsserver ready | tsserver peak | tsserver last | VS Code tree peak | definition ms (median of samples) | wrong/missing samples |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| v0.2.0 | NPSP | 1 | 149 | 149 | 111 | -38 | 403 | 404 | 313 | 3233 | 5 | 40/40 |
| v0.3.0-candidate | NPSP | 1 | 138 | 141 | 121 | -17 | 577 | 580 | 333 | 3373 | 8 | 0/19 |

## 3. Multi-project workspace

Projects: `apex-recipes`, `ebikes-lwc`, `ebikes-lwc/nested/dreamhouse-lwc`. Definition correct/wrong/missing; *other project* = a wrong answer whose file has the expected name but lies in another project (the planted twin or a same-named class).

| layout | version | rounds | ready | definition | other project | hover | completion |
|---|---|---|---|---|---|---|---|
| multi-folder | v0.2.0 | 1 | – | 0/0/67 | 0 | 0/33/34 | 0/8/15 |
| multi-folder | v0.3.0-candidate | 1 | 1333 | 27/19/21 | 0 | 13/20/34 | 15/8/0 |
| multi-multiRoot | v0.2.0 | 1 | – | 0/13/54 | 0 | 13/20/34 | 0/8/15 |
| multi-multiRoot | v0.3.0-candidate | 1 | 630 | 27/19/21 | 0 | 13/20/34 | 15/8/0 |

## 4. Edits, deletions, renames, branch switches

Plan: deletedClass `force-app/main/default/classes/ProductRecordInfoController.cls`; renamedClass `force-app/main/default/classes/NavigationController.cls -> force-app/main/default/classes/NavigationControllerRenamed.cls`; renamedComponent `force-app/main/default/lwc/errorPanel -> force-app/main/default/lwc/errorPanelRenamed`; deletedComponent `force-app/main/default/lwc/navigationMenuLogo`; editedClass `force-app/main/default/classes/OrderController.cls`; newComponent `force-app/main/default/lwc/tzChurnProbe`.
Each step is compared with a fresh window opened on the same tree state (same version). *matched* = probes whose answer equalled the fresh window's within 30 s; latency = median time from the end of the step to a matching answer; *stale* lists probes that never matched (from the first quiet round; counts summed over rounds in brackets).

| step | A matched | A latency | A stale | B matched | B latency | B stale |
|---|---|---|---|---|---|---|
| write: add method and new component | 7/7 | 41 | none [0] | 7/7 | 35 | none [0] |
| write: rename method | 7/7 | 2 | none [0] | 7/7 | 56 | none [0] |
| write: revert edits, delete new component | 7/7 | 2 | none [0] | 7/7 | 13 | none [0] |
| burst: 40 unsaved keystrokes | 7/7 | 25 | none [0] | 7/7 | 8 | none [0] |
| checkout tz-mutate | 7/7 | 3 | none [0] | 7/7 | 5 | none [0] |
| checkout tz-base | 7/7 | 3 | none [0] | 7/7 | 451 | none [0] |
| checkout tz-mutate (again) | 7/7 | 3 | none [0] | 7/7 | 5 | none [0] |
| checkout tz-base (again) | 7/7 | 3 | none [0] | 7/7 | 452 | none [0] |

## 6. Coexistence with the Salesforce extensions

Installed: salesforce.salesforcedx-vscode-apex@68.14.1, salesforce.salesforcedx-vscode-core@68.14.1, salesforce.salesforcedx-vscode-lwc@68.14.1, salesforce.salesforcedx-vscode-services@68.14.1. Duplicates: definition answers listing the same location twice; completion lists offering the expected label more than once; reference lists with repeated locations. Log errors: `[error]`/Error/Exception lines in the session's VS Code logs (all sources), and lines mentioning Tatzeroko with an error word.

| variant | rounds | definition c/w/m | hover c/w/m | completion c/w/m | dup definitions | dup completions | dup references | log error lines | Tatzeroko error lines |
|---|---|---|---|---|---|---|---|---|---|
| SF | 1 | 11/7/21 | 8/30/1 | 8/13/0 | 0 | 0 | 0 | 67 | 15 |
| v0.2.0+SF | 1 | 11/7/21 | 8/30/1 | 8/13/0 | 0 | 0 | 0 | 72 | 15 |
| v0.3.0-candidate+SF | 1 | 17/19/3 | 8/30/1 | 21/0/0 | 0 | 0 | 0 | 71 | 15 |

## 7. Zero configuration, zero workspace writes

Every file of the workspace copy (dotfiles included) hashed before and after each session. Paths created/modified/deleted, by installed extension set:

| extensions | sessions | created | modified | deleted |
|---|---|---|---|---|
| v0.2.0 | 6 | none | none | none |
| v0.3.0-candidate | 6 | none | none | none |
| sf | 1 | `.sfdx/indexes/lwc/custom-components.json`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/Action.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/Component.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/ComponentIteration.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/IdeaStandardController.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/IdeaStandardSetController.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/KnowledgeArticleVersionStandardController.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/Message.cls` … (+2932) | none | none |
| v0.2.0-sf | 1 | `.sfdx/indexes/lwc/custom-components.json`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/Action.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/Component.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/ComponentIteration.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/IdeaStandardController.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/IdeaStandardSetController.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/KnowledgeArticleVersionStandardController.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/Message.cls` … (+2932) | none | none |
| v0.3.0-candidate-sf | 1 | `.sfdx/indexes/lwc/custom-components.json`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/Action.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/Component.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/ComponentIteration.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/IdeaStandardController.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/IdeaStandardSetController.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/KnowledgeArticleVersionStandardController.cls`, `.sfdx/tools/264/StandardApexLibrary/ApexPages/Message.cls` … (+2932) | none | none |
| v0.2.0-native | 1 | none | none | none |
| v0.3.0-candidate-native | 1 | none | none | none |

## 8. TypeScript versions

Same probes without Apex class references. tsserver = version of the running tsserver process (from its package.json), `tsgo` = TypeScript 7 native preview process seen.

| variant | version | rounds | tsserver | ready | definition c/w/m | hover c/w/m | completion c/w/m |
|---|---|---|---|---|---|---|---|
| bundled | v0.2.0 | 1 | 6.0.3 (bundled) | – | 0/6/29 | 6/20/9 | 0/8/13 |
| bundled | v0.3.0-candidate | 1 | 6.0.3 (bundled) | 616 | 15/18/2 | 6/20/9 | 13/8/0 |
| ts-5.9 | v0.2.0 | 1 | 5.9.3 (tsdk) | – | 0/6/29 | 6/20/9 | 0/8/13 |
| ts-5.9 | v0.3.0-candidate | 1 | 5.9.3 (tsdk) | 604 | 15/18/2 | 6/20/9 | 13/8/0 |
| ts-6.0 | v0.2.0 | 1 | 6.0.3 (tsdk) | – | 0/6/29 | 6/20/9 | 0/8/13 |
| ts-6.0 | v0.3.0-candidate | 1 | 6.0.3 (tsdk) | 647 | 15/18/2 | 6/20/9 | 13/8/0 |
| ts-7-native | v0.2.0 | 1 | – + tsgo | – | 0/0/35 | 0/0/35 | 0/8/13 |
| ts-7-native | v0.3.0-candidate | 1 | – + tsgo | 503 | 33/0/2 | 6/0/29 | 0/8/13 |

## Machine load

Busy fraction of all CPUs over 3 s, sampled before and after every session (VS Code not running): before median 8% (6–13%), after median 6%.

- multi: apex-recipes and ebikes-lwc side by side, dreamhouse-lwc nested at ebikes-lwc/nested/dreamhouse-lwc, plus one Apex class and its component copied into the nested project.
