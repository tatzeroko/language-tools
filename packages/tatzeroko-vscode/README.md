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

Tatzeroko is designed to run next to the Salesforce Extension Pack without giving the same answer twice. Where
Salesforce's Apex or LWC language server already answers, Tatzeroko leaves it to that server:

- Apex within a project, unless the same class name is also declared in another project of the workspace.
- Template completion, hover and definitions in the project Salesforce's LWC server reads: the first workspace folder's.

In other projects of the workspace, and without those extensions, Tatzeroko answers itself.

Salesforce's Apex server looks up class names from every file in the first workspace folder's project. From a nested
project it can therefore also lead to a same-named class of that project, next to Tatzeroko's answer. Tatzeroko cannot
remove answers another extension gives.

## TypeScript versions

Works with the TypeScript version bundled with VS Code and with a workspace version (5.9 and 6.0 are tested), through a
TypeScript server plugin. With the TypeScript 7 native preview, which loads no plugins, Tatzeroko corrects its answers
for the modules it knows: diagnostics, go to definition, hover and module-name completion.

## Commands and settings

- **Tatzeroko: Show Status** lists the projects found, their namespaces and package directories, file counts and any
  problems in `sfdx-project.json`.
- `tatzeroko.experimental.crossProjectApex` (off by default): also go to definition from Apex into classes of other
  projects that the package does not declare as a dependency. Reload the window after changing it.

## Limits

Tatzeroko answers only when the files in your workspace decide the answer, and otherwise gives none. So:

- Standard objects, fields and relationships without metadata files in the project (for example `Contacts` in a
  subquery) are not resolved, nor are `TYPEOF` clauses and dynamic queries in strings.
- Apex local variables and parameters, and Apex completion, are left to Salesforce's Apex extension. It reads only
  the first workspace folder's project, so in nested projects there is no Apex completion.
- Other editors than VS Code are not supported yet.
