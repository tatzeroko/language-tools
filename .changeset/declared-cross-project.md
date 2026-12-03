---
"@tatzeroko/language-server": minor
---

Go to definition from Apex follows a package's declared dependencies (`dependencies` in `sfdx-project.json`) into other projects of the workspace by default. Classes of packages that are not declared dependencies are still reached only with `tatzeroko.experimental.crossProjectApex`.
