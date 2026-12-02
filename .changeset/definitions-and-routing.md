---
"@tatzeroko/language-server": minor
"@tatzeroko/typescript-plugin": minor
---

Go to definition from Aura, Visualforce, flows, layouts, custom metadata records and Lightning pages to the Apex, fields and components they name. Object-only schema imports (`@salesforce/schema/Product__c`) are typed and lead to the object. Label and schema module names lead to their metadata rather than to generated declarations, and generated declarations no longer appear in auto-imports. Apex navigation is answered when Salesforce's Apex extension is not installed, and for classes whose name is also declared in another project. Template attributes map to `@api` properties as the LWC compiler maps them. In Apex, `Type name` reads `Type` as a type even beside a variable of the same name, and code outside package directories (recipes, scratch-org configuration) resolves its project's classes in the project's namespace.
