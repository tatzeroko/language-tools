# 5. Semantic answers for coding agents

Status: **prototype** in `experiments/agent-query`. No public API, no server product, nothing shipped.

`@tatzeroko/core` already answers without an editor. The prototype adds a thin layer with one-shot JSON, a persistent
line protocol and a minimal MCP listing over the same five questions: `symbol`, `references`, `at`, `impact`, `packages`.

## Measured on NPSP

| Question | Answer | Text search for the name | Time, persistent |
|---|---|---|---|
| Declaration of `UTIL_Namespace.getNamespace` | 279 B | 11,297 B, 87 lines | 0.9 ms |
| References to it | 5,059 B, 38 places | 11,297 B | 5.6 ms + sweep |
| References to `TDTM_Runnable.run` | 1,736 B, 7 places | 381,269 B, 733 lines | 12 ms + sweep |
| References to a field | 1,920 B, 8 places | 3,149 B, 21 lines | 29 ms + sweep |
| References to `c/geFormService` | 1,524 B, 9 places | **1,396 B, 12 lines** | 190 ms + sweep |
| Fields of `Allocation__c` | 424 B | 140,044 B | 0.6 ms |

Cold start 0.45-0.8 s, 145 MB. Equal input gave equal bytes in five repeats. The MCP tool list costs 619 B of context
before any question. The sweep (below) takes about 0.8 s on NPSP and dominates.

What it shows:
- The gain is large for common names and small for distinctive ones. For a component import, text search is smaller.
- The first version said `complete: true` while Jest tests, permission sets and layouts named the symbol. Answers now
  carry `indexed`, `undecided` (same name, unknown receiver) and `elsewhere` (text mentions outside the index), and
  `complete` requires all three to be empty. On these five questions that is never, which is the truth.
- One process per question is fine for an agent: about 0.5 s of 0.8 s is indexing. A daemon is worth it for many
  questions or for an editor, not as a first step.

## Boundary this suggests

Facts and questions in core; protocols outside it. Every place is `path:line:column`, lists are sorted and capped with a
total, uncertainty is a field and not prose. A CLI, an editor, an MCP server and a test runner can then differ only in
transport. This does not depend on whether repositories are merged.

## Before anything is made permanent

Index flows, layouts, permission sets, Visualforce, Aura and Jest tests, or keep saying they are not. Measure whether
agents finish tasks better, not only with fewer bytes; nothing here shows that. Diagnostics for agents were not built.
