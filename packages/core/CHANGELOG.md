# @tatzeroko/core

## 0.1.0

### Minor Changes

- d84422f: Hover in Apex for labels and inline queries: a label shows its text; a field in `[SELECT …]` its object and type, also along relationship paths and in child subqueries; a child relationship what it holds; the object after `FROM` that it is an object. Salesforce's Apex server shows nothing at these places, so the hovers do not overlap.
- c6cdc52: Go to definition in inline SOQL: fields lead to their metadata, along relationship paths (`Parent__r.Total__c`), and the object after `FROM` to its object. Bind expressions (`:name`) stay Apex. Names in a query are no longer resolved as Apex names, which could lead to a class or variable of the same name. In child-relationship subqueries (`(SELECT … FROM Kids__r)`), the relationship leads to the lookup that names it and fields to the child object's fields.
- 9468ec3: Completion in Lightning web component templates: component tags (`c-…`, and `ns-…` for a namespaced project's components) and a component's `@api` properties as attributes, named as the LWC compiler maps them.
- ac06d51: Hover in Lightning web component templates: a component's tag shows its module and attributes, and an attribute the `@api` declaration it sets, with its doc comment. Like template completion, it answers only where Salesforce's LWC extension does not: without it, or in projects other than the one it reads.
