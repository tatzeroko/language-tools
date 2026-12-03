---
"@tatzeroko/language-server": patch
---

Go to definition and references in Apex are answered in nested Salesforce DX projects when Salesforce's Apex extension is installed. That extension's server reads only the first workspace folder's project, so leaving nested projects to it left them without answers.
