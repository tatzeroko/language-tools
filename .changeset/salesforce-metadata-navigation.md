---
"@tatzeroko/language-server": minor
"@tatzeroko/typescript-plugin": minor
---

Custom labels, custom permissions, static resources and message channels: typed imports that show a label's text and lead to its XML, completion of their module names, and references from Apex, components, Aura, Visualforce, flows and formulas, with dynamic `Label.get` calls reported as undecided. Imported schema fields are typed and lead to their metadata. Template attributes lead to the `@api` members they set, and back. References to custom metadata fields include the records that set them. Package dependencies resolve through `packageAliases` and package IDs. The server reports its status for troubleshooting.
