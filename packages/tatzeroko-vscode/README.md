# Tatzeroko Language Tools

Salesforce workspace awareness for VS Code. Tatzeroko connects Apex, Lightning web components, Aura, Visualforce,
flows and metadata, so that go to definition, hover, completion and types work across them. It needs no
configuration and writes nothing to your project.

## What it does

**Typed imports in Lightning web components.** `@salesforce/apex/…` imports get the parameter and return types of the
`@AuraEnabled` method, including wrapper classes, enums and records. Labels, schema fields, static resources, message
channels and custom permissions get types too. Go to definition leads to the Apex method or the metadata file;
hover shows a label's text and a field's type.

**Navigation between languages.**

- From templates: component tags and `@api` attributes to the component's script.
- From Apex: labels (`Label.Name`) to their definition, and fields and objects in inline SOQL (`[SELECT … FROM …]`),
  including relationship paths, semi-joins and child-relationship subqueries.
  Hover there shows a label's text and a field's type.
- From Aura and Visualforce: `$Label` expressions, and `controller` and `extensions` attributes to their Apex classes.
- From flows: Apex actions to their classes.
- From custom metadata records: fields to their definitions.

**Completion and hover in templates.** Tags of the project's components, their `@api` attributes, and a hover that shows
the component's attributes or the `@api` declaration an attribute sets.

**Several Salesforce projects in one workspace.** Every `sfdx-project.json` in the workspace is a project, with its own
namespace and package directories, and answers stay within it. A package that lists another package under
`dependencies` in its `sfdx-project.json` is followed into that package's project.

## With Salesforce's extensions

Tatzeroko runs next to the Salesforce Extension Pack.

- **Templates:** Tatzeroko always completes, describes and navigates component tags and `@api` attributes. Where
  Salesforce's LWC server answers too, VS Code shows both: a tag or attribute can appear twice in completion, and a
  hover can have two sections. Template expressions (`{property}`) and standard components are Salesforce's.
- **Apex:** Tatzeroko answers go to definition and references in every project, as Salesforce's Apex server leaves
  some references unanswered and reads only the first workspace folder's project. Where both lead to the same place,
  VS Code shows it once. Where they differ, both are listed: for `new Name(…)` Salesforce's server leads to the
  constructor and Tatzeroko to the class.

Salesforce's Apex server looks up class names from every file in the first workspace folder's project. From a nested
project it can therefore also lead to a same-named class of that project, next to Tatzeroko's answer. Tatzeroko cannot
remove answers another extension gives.

## TypeScript versions

Works with the TypeScript version bundled with VS Code and with a workspace version (5.9 and 6.0 are tested), through a
TypeScript server plugin.

**TypeScript 7 native preview (experimental).** The preview loads no plugins. Tatzeroko corrects its answers for the
modules it knows through the preview's middleware API: diagnostics, go to definition, hover and module-name completion.
TypeScript 7's own type checking still treats those imports as `any`. If a preview changes or drops that API, the
affected answers fall back to TypeScript's own and nothing else stops working.

## Commands and settings

- **Tatzeroko: Show Status** lists the projects found, their namespaces and package directories, file counts and any
  problems in `sfdx-project.json`.
- Declared package dependencies are followed by default, with no setting.
- `tatzeroko.experimental.crossProjectApex` (off by default): also go to definition from Apex into classes of other
  projects that the package does not declare as a dependency. Reload the window after changing it.

## Limits

Tatzeroko answers only when the files in your workspace decide the answer, and otherwise gives none. So:

- Standard fields and relationships in inline SOQL (`Account.AccountNumber`) are resolved from the describe files
  Salesforce's extension writes to `.sfdx/tools/sobjects` (**SFDX: Refresh SObject Definitions**) when the project has
  them, and otherwise not. Child relationships of standard objects (`Contacts` in a subquery), the standard object after
  `FROM`, `TYPEOF` clauses and dynamic queries in strings are not resolved.
- Template expressions (`{property}`): completion and go to definition come from Salesforce's LWC extension, in the
  project it reads; Tatzeroko does not provide them, nor types for them.
- Apex local variables and parameters, Apex completion and hover on Apex classes and methods are left to Salesforce's
  Apex extension. It reads only the first workspace folder's project, so in nested projects there is no Apex completion
  and no type hover in Apex; go to definition works there.
- From a nested project, Salesforce's Apex server may also offer a same-named class of the first folder's project.
  Tatzeroko cannot remove another extension's answers.
- When two declared dependencies both define a class of the same name, go to definition lists both, and members
  reached through that class are not resolved.
- Other editors than VS Code are not supported yet.
