# Concluded research

Experiments from the v0.3.0 cycle whose questions are answered. Their code is no longer in the repository; each link
below leads to it as it was on `main` at `7a4801f`, the commit that brought v0.3.0's functionality into `main`.
Their findings are recorded where listed.

| Experiment | Question | Finding recorded in | Source |
|---|---|---|---|
| Apex server per project (`apex-multiproject-poc`) | Can one Salesforce Apex server per DX project serve a multi-project workspace? | [decision 3](../decisions/0003-apex-language-server.md), [feasibility report](apex-multiproject-poc.md) | [packages/apex-multiproject-poc](https://github.com/tatzeroko/tatzeroko/tree/7a4801f09cfe02f30b4b9f7b6c25b79e44d624a8/packages/apex-multiproject-poc) |
| Resolution evaluation (`parsers`) | Do resolved receivers contradict the workspace's own types? | [decision 4](../decisions/0004-resolution-and-references.md) | [experiments/parsers](https://github.com/tatzeroko/tatzeroko/tree/7a4801f09cfe02f30b4b9f7b6c25b79e44d624a8/experiments/parsers) |
| TypeScript 7 overlay (`ts7-overlay`) | Can TypeScript 7 check scripts with declarations from memory and an unmodified `jsconfig.json`? | [decision 2](../decisions/0002-no-workspace-writes.md) | [experiments/ts7-overlay](https://github.com/tatzeroko/tatzeroko/tree/7a4801f09cfe02f30b4b9f7b6c25b79e44d624a8/experiments/ts7-overlay) |
| Agent queries (`agent-query`) | Do semantic answers help coding agents? | [decision 5](../decisions/0005-agents.md) | [experiments/agent-query](https://github.com/tatzeroko/tatzeroko/tree/7a4801f09cfe02f30b4b9f7b6c25b79e44d624a8/experiments/agent-query) |
| tsserver memory (`tsserver-memory`) | What do the plugin's declarations cost tsserver on an equal workload? | [report](tsserver-memory.md) | [experiments/tsserver-memory](https://github.com/tatzeroko/tatzeroko/tree/7a4801f09cfe02f30b4b9f7b6c25b79e44d624a8/experiments/tsserver-memory) |
| Salesforce's LWC completion (`lwc-completion` suite) | Which tags and attributes does Salesforce's LWC extension complete, in root and nested projects? | Superseded: v0.3.0 answers in every template beside it ([architecture](../architecture.md)) | [src/test/lwc-completion](https://github.com/tatzeroko/tatzeroko/tree/7a4801f09cfe02f30b4b9f7b6c25b79e44d624a8/packages/tatzeroko-vscode/src/test/lwc-completion) |
| Salesforce's Apex across projects (`apex-cross` suite) | Which Apex definitions does Salesforce's server give across DX projects? | Its answer from nested projects to same-named root classes is a documented limit (extension README) | [src/test/apex-cross](https://github.com/tatzeroko/tatzeroko/tree/7a4801f09cfe02f30b4b9f7b6c25b79e44d624a8/packages/tatzeroko-vscode/src/test/apex-cross) |
| Index memory (`memory.mjs`) | What does the Apex index retain, by part? | the commit "perf: keep a third less memory for facts and server" | [experiments/memory.mjs](https://github.com/tatzeroko/tatzeroko/tree/7a4801f09cfe02f30b4b9f7b6c25b79e44d624a8/experiments/memory.mjs) |
| Publish cost (`publish-cost.mjs`) | Where does an Apex edit's time go on its way to TypeScript? | decision 2 | [experiments/publish-cost.mjs](https://github.com/tatzeroko/tatzeroko/tree/7a4801f09cfe02f30b4b9f7b6c25b79e44d624a8/experiments/publish-cost.mjs) |
| Server benchmark (`server-bench.mjs`) | Startup and answers of the real server over LSP on a project | decision 2 | [experiments/server-bench.mjs](https://github.com/tatzeroko/tatzeroko/tree/7a4801f09cfe02f30b4b9f7b6c25b79e44d624a8/experiments/server-bench.mjs) |

Still in `experiments/`, because they check releases: `accuracy.mjs` (accuracy floors in CI), `oracle/` (independent
checkers) and `release-compare/` (packaged builds compared in real VS Code).
