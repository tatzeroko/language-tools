---
"@tatzeroko/language-server": patch
---

Apex: go to definition and references are answered also with Salesforce's Apex extension installed. They were left to its server within the first workspace folder's project, but it leaves some references unanswered (on apex-recipes, 234 that Tatzeroko resolves, such as `DMLRecipes.upsertAccountViaDatabaseMethod(…)` and `Iterable<RecordPage>`). Where both lead to the same place, VS Code shows it once. The name a local variable declares no longer leads to a class spelled alike (`String jsonResult` to `JSONResult`).
