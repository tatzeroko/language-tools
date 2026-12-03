# Independent checkers

Each script judges core's answers against something other than core itself:
a text scan, metadata file names, another language server, a compiler or a
traced test run. They run on public Salesforce projects or on synthetic files;
none is in CI except through `../accuracy.mjs` (floors) and the core unit tests
named below. Run `pnpm build` first; each script loads
`packages/core/dist/index.js`.

| script | judges | against |
|---|---|---|
| `apex-classes.mjs` | Apex class references (`new Foo(`, `Foo.bar`, `Foo x`, …) in the same project | file names and a text scan |
| `probes-core.mjs` | every probe kind of `../release-compare` (imports, tags, labels, `@api` attributes, markup Apex, custom metadata fields, class references) | expectations derived from files alone |
| `soql-fields.mjs` | plain field names and the `FROM` object of top-level inline queries | metadata file names; any answer outside the object is wrong |
| `soql-subqueries.mjs` | child-relationship subqueries: the relationship and the child's fields | lookups' `relationshipName` and `referenceTo` |
| `labels.mjs`, `custom-metadata.mjs`, `cross-language.mjs`, `links-*.{mjs,py}` | labels, custom metadata records, component/Apex/field links | text scans |
| `definitions.mjs`, `types.mjs`, `references.mjs`, `false-errors.mjs` | member definitions, receiver types, references, added compiler errors | another server or checker (`lsp.mjs`, `glade.mjs`) |
| `runtime.mjs` | definitions against the methods a traced test run entered | a test run |

What these do not cover is covered, on synthetic files, by
`packages/core/test/adversarial.test.ts`: inner classes hiding top-level
ones, overloads, inherited and `super` calls, generics, strings and comments,
a project's own `Database` class, SOQL aliases, relationship paths, the same
field name inside and outside a subquery, `TYPEOF`, standard relationships and
binds.

## Reading the numbers

The class-reference checks judge the easiest positions: a top-level class of
the same project, used as a type. Names that are also variables or platform
types are counted but not judged. "0 wrong" there says nothing about members;
that is what the other checkers and the adversarial tests are for.

## Results for v0.3.0 (2026-12-03)

Public projects: NPSP f5072b4, NebulaLogger, apex-recipes 2b45b37,
apex-trigger-actions-framework 22e2ea7, lwc-recipes 50d6389,
fflib-apex-mocks d81e9e1, soql-lib 7374702, at4dx 8c109e4 (the last five were
not used during development).

- `probes-core.mjs`, five held-out projects: 0 wrong, 0 missing on every kind.
- `soql-fields.mjs`: 0 wrong, 0 missing (NPSP 2,374 fields and 512 objects;
  52 of its 2,157 queries skipped for subqueries or `TYPEOF`).
- `soql-subqueries.mjs`: 0 wrong, 0 missing (NPSP 13 relationships, 36
  fields; NebulaLogger 9 and 131).
- `adversarial.test.ts`: 33 of 33.
