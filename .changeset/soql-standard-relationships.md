---
"@tatzeroko/language-server": patch
---

Inline SOQL follows standard relationships (`Account.AccountNumber`) through the describe files Salesforce's extension writes to `.sfdx/tools/sobjects`, and these definitions are no longer withheld when Salesforce's Apex extension is installed: its server answers nothing inside queries.
