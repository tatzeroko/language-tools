# Changelog

## 0.3.0

### Minor Changes

- d84422f: Hover in Apex for labels and inline queries: a label shows its text; a field in `[SELECT …]` its object and type, also along relationship paths and in child subqueries; a child relationship what it holds; the object after `FROM` that it is an object. Salesforce's Apex server shows nothing at these places, so the hovers do not overlap.
- c34f5b5: Go to definition from Apex follows a package's declared dependencies (`dependencies` in `sfdx-project.json`) into other projects of the workspace by default. Classes of packages that are not declared dependencies are still reached only with `tatzeroko.experimental.crossProjectApex`.
- 8f6f901: Go to definition from Aura, Visualforce, flows, layouts, custom metadata records and Lightning pages to the Apex, fields and components they name. Object-only schema imports (`@salesforce/schema/Product__c`) are typed and lead to the object. Label and schema module names lead to their metadata rather than to generated declarations, and generated declarations no longer appear in auto-imports. Template attributes map to `@api` properties as the LWC compiler maps them. In Apex, `Type name` reads `Type` as a type even beside a variable of the same name, and code outside package directories (recipes, scratch-org configuration) resolves its project's classes in the project's namespace. Hover on schema imports names the field or object.
- 1e7d9c3: Typed Apex declarations held in memory, with go to definition into Apex and fields, references across Apex and components, isolated Salesforce projects, and no native dependencies.
- c58b8c5: Custom labels, custom permissions, static resources and message channels: typed imports that show a label's text and lead to its XML, completion of their module names, and references from Apex, components, Aura, Visualforce, flows and formulas, with dynamic `Label.get` calls reported as undecided. Imported schema fields are typed and lead to their metadata. Template attributes lead to the `@api` members they set, and back. References to custom metadata fields include the records that set them. Package dependencies resolve through `packageAliases` and package IDs. The server reports its status for troubleshooting.
- c6cdc52: Go to definition in inline SOQL: fields lead to their metadata, along relationship paths (`Parent__r.Total__c`), and the object after `FROM` to its object. Bind expressions (`:name`) stay Apex. Names in a query are no longer resolved as Apex names, which could lead to a class or variable of the same name. In child-relationship subqueries (`(SELECT … FROM Kids__r)`), the relationship leads to the lookup that names it and fields to the child object's fields.
- 9468ec3: Completion in Lightning web component templates: component tags (`c-…`, and `ns-…` for a namespaced project's components) and a component's `@api` properties as attributes, named as the LWC compiler maps them.
- ac06d51: Hover in Lightning web component templates: a component's tag shows its module and attributes, and an attribute the `@api` declaration it sets, with its doc comment. Like template completion, it answers only where Salesforce's LWC extension does not: without it, or in projects other than the one it reads.

### Patch Changes

- 36749f4: Apex: go to definition and references are answered also with Salesforce's Apex extension installed. They were left to its server within the first workspace folder's project, but it leaves some references unanswered (on apex-recipes, 234 that Tatzeroko resolves, such as `DMLRecipes.upsertAccountViaDatabaseMethod(…)` and `Iterable<RecordPage>`). Where both lead to the same place, VS Code shows it once. The name a local variable declares no longer leads to a class spelled alike (`String jsonResult` to `JSONResult`).
- c54168e: Templates: completion, hover and go to definition of components and their `@api` attributes are always offered, also with Salesforce's LWC extension installed. They were left to that extension in the first workspace folder's project, where its server does not always answer (for example components in an `lwc` folder directly inside a package directory, or attribute hovers). Where both answer, VS Code shows both completions and hovers.
- 372d556: With the TypeScript 7 native preview, hover on a label or schema import shows its type and its text (the label's value, or which field it is and what kind), as hover with TypeScript's own server already does.
- ca20658: Go to definition and references in Apex are answered in nested Salesforce DX projects when Salesforce's Apex extension is installed. That extension's server reads only the first workspace folder's project, so leaving nested projects to it left them without answers.
- 339528f: Inline SOQL follows standard relationships (`Account.AccountNumber`) through the describe files Salesforce's extension writes to `.sfdx/tools/sobjects`, and these definitions are no longer withheld when Salesforce's Apex extension is installed: its server answers nothing inside queries.

## 0.2.0

### Minor Changes

- 26e6db4: Generate TypeScript declarations from @AuraEnabled Apex methods, resolve @salesforce/apex/_ and c/_ LWC imports, and keep virtual typings in sync across the VS Code extension ↔ language server ↔ TS plugin pipeline.

## 0.1.1

### Patch Changes

- 4a148fa: Fix publishing to include compiled output

See [releases](https://github.com/tatzeroko/tatzeroko/releases).
