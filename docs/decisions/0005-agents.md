# 5. Semantic answers for coding agents

Status: **prototype**, archived ([research](../research/README.md)). No public API, no server product, nothing shipped.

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

## Benchmark with coding agents (`experiments/agent-query/bench`, archived)

Claude Code, headless, read-only tools, no user settings, 10 questions on public projects with answers that do not
come from our index (text search, an XML parser, a closure script, reading, traced runs). Five are questions text
search answers well; five involve overloads, interfaces, inheritance or same-named methods. Each was asked with and
without `tz` (five lines in the prompt), Haiku 3 times and Sonnet twice: 104 completed runs.

| | Correct, without / with | Tokens per run | Cost per run | Tool calls |
|---|---|---|---|---|
| Haiku, text questions | 15/15 / 15/15 | 31k / 32k | $0.0016 / $0.0019 | 2.3 / 2.9 |
| Haiku, semantic questions | 15/15 / 15/15 | 54k / **67k** | $0.0034 / $0.0037 | 4.6 / 4.4 |
| Sonnet, text questions | 11/11 / 11/11 | 22k / 24k | $0.019 / $0.020 | 1.9 / 1.7 |
| Sonnet, semantic questions | 11/11 / 11/11 | 33k / **26k** | $0.032 / **$0.018** | 2.5 / 2.1 |

What this shows, and does not:
- **No accuracy gain.** Both models answered everything correctly without help. The semantic questions were
  answerable by searching and reading, because these projects are small and their names fairly distinct. Questions
  that defeat text search (variables of unknown type over thousands of files, dispatch through platform interfaces,
  metadata plus code) were not part of the set and are the next thing to measure.
- Sonnet used 21% fewer tokens and 43% less money on semantic questions. Haiku used 23% more tokens: it read the
  JSON and then searched anyway. On text questions the tool added a little.
- Agents used the tool in 38 of 52 runs where it was offered.
- A first scoring counted `Outer.Inner` as wrong; it was right, and the tool was blamed for it. Only rescoring from the
  recorded answers caught that.

So: a one-shot command is enough to test this further. It does not yet justify a service or an MCP server.
