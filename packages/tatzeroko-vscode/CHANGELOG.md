# Changelog

## 0.3.0

### Added

- Typed `@salesforce/apex/…` imports held in memory: parameter and return types of `@AuraEnabled` methods, including
  wrapper classes, enums and records, with go to definition into the Apex method. Nothing is written to the project.
- Labels, custom permissions, static resources, message channels and schema imports are typed; a label's hover shows
  its text, a field's its type. Completion of their module names.
- Go to definition and references across Apex, LWC scripts and templates, Aura, Visualforce, flows, layouts, Lightning
  pages and custom metadata records.
- Inline SOQL in Apex: go to definition and hover for fields, relationship paths, child-relationship subqueries and the
  `FROM` object.
- Templates: completion and hover for component tags and `@api` attributes.
- Several Salesforce projects in one workspace, each with its own namespace; packages' declared `dependencies` are
  followed by default. `tatzeroko.experimental.crossProjectApex` reaches undeclared projects.
- Experimental support for the TypeScript 7 native preview.
- **Tatzeroko: Show Status**.

### Changed

- Runs beside Salesforce's Apex and LWC extensions without answering twice; nested projects, which those do not read,
  are answered by Tatzeroko.
- No native dependencies: the 0.2.0 grammar loaded on only some platforms.

### Fixed

- Errors shown in open scripts before the declarations arrived now clear without an edit.

### Known limitations

- No Apex completion and no hover on Apex types in nested projects (Salesforce's Apex server reads only the first
  workspace folder's project).
- Standard objects and fields without metadata files, `TYPEOF` and dynamic SOQL are not resolved.
- A class name defined by two declared dependencies: both are listed, members are not resolved.
- TypeScript 7: imports are typed in hover and diagnostics only, not in TypeScript's own checking.

Earlier releases: [GitHub releases](https://github.com/tatzeroko/tatzeroko/releases).
