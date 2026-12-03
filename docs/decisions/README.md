# Architecture decisions

Decisions 1 to 4 are what v0.3.0 implements. Decisions 5 and 6 are proposals that v0.3.0 does not implement.
Measurements: Apple M5 Pro, macOS, Node 24, single runs unless noted.
Corpora: NPSP `f5072b4`, NebulaLogger `b792ac8`, apex-recipes `2b45b37`, fflib `69ad914`.

| # | Decision |
|---|---|
| [1](0001-core-index.md) | One editor-independent core, with Apex facts from a hand-written TypeScript extractor |
| [2](0002-no-workspace-writes.md) | Nothing is written to the workspace; declarations live in memory |
| [3](0003-apex-language-server.md) | Salesforce's Apex server stays a separate experiment |
| [4](0004-resolution-and-references.md) | Resolve expressions and references across languages, and never guess |
| [5](0005-agents.md) | Semantic answers for coding agents, as a prototype only |
| [6](0006-shared-core.md) | One shared core, layered by folders, as a proposal |
