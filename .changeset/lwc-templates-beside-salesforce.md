---
"@tatzeroko/language-server": patch
---

Templates: completion, hover and go to definition of components and their `@api` attributes are always offered, also with Salesforce's LWC extension installed. They were left to that extension in the first workspace folder's project, where its server does not always answer (for example components in an `lwc` folder directly inside a package directory, or attribute hovers). Where both answer, VS Code shows both completions and hovers.
