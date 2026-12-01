# Architecture decisions on `develop/next`

Status of everything here: **proposed**, pending the review before `main`.
Measurements: Apple M5 Pro, macOS, Node 24, single runs unless noted.
Corpora: NPSP `f5072b4`, NebulaLogger `b792ac8`, apex-recipes `2b45b37`, fflib `69ad914`.

| # | Decision |
|---|---|
| [1](0001-core-index.md) | One editor-independent core, with Apex facts from a hand-written TypeScript extractor |
| [2](0002-declarations-on-disk.md) | Declarations are files on disk, not a virtual file system in tsserver |
| [3](0003-apex-language-server.md) | Salesforce's Apex server stays a separate experiment |
