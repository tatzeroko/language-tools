---
"@tatzeroko/core": minor
"@tatzeroko/language-server": minor
---

Go to definition in inline SOQL: fields lead to their metadata, along relationship paths (`Parent__r.Total__c`), and the object after `FROM` to its object. Bind expressions (`:name`) stay Apex. Names in a query are no longer resolved as Apex names, which could lead to a class or variable of the same name. In child-relationship subqueries (`(SELECT … FROM Kids__r)`), the relationship leads to the lookup that names it and fields to the child object's fields.
