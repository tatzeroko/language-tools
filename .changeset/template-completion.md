---
"@tatzeroko/core": minor
"@tatzeroko/language-server": minor
---

Completion in Lightning web component templates: component tags (`c-…`, and `ns-…` for a namespaced project's components) and a component's `@api` properties as attributes, named as the LWC compiler maps them. Where Salesforce's LWC extension is installed, Tatzeroko completes only in templates it does not cover: projects other than the first workspace folder's, such as nested ones.
