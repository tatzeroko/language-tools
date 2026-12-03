---
"@tatzeroko/typescript-plugin": patch
---

Errors in open scripts are checked again when Tatzeroko's declarations change. A script opened before the declarations arrived, or one importing an Apex method that was added later, kept showing "Cannot find module" until it was edited.
