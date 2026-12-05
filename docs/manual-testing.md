# Manual testing of a release candidate

Every step runs VS Code with its own user-data and extensions folders under one
temporary folder, so your normal VS Code profile, settings and extensions are
never touched. Delete the folder when done. Nothing here connects to a
Salesforce org.

## 1. Get the VSIX

Either a CI artifact (`vsix` from the CI run or a release workflow dry run), or
built locally from a clean checkout:

```sh
pnpm install --frozen-lockfile
pnpm package:vsix --version 0.3.0 --out vsix/tatzeroko-vscode-0.3.0.vsix
shasum -a 256 -c vsix/tatzeroko-vscode-0.3.0.vsix.sha256   # Linux: sha256sum -c
```

`vsix/tatzeroko-vscode-0.3.0.vsix.json` names the revision it was built from
and whether the tree had uncommitted changes (`"dirty"`).

## 2. An isolated VS Code with a test workspace

```sh
VSIX="$PWD/vsix/tatzeroko-vscode-0.3.0.vsix"
T="$(mktemp -d)"
cp -R packages/tatzeroko-vscode/test-fixtures/apex-workspace "$T/ws"
code --user-data-dir "$T/user" --extensions-dir "$T/ext" --install-extension "$VSIX"
code --user-data-dir "$T/user" --extensions-dir "$T/ext" --list-extensions --show-versions
code --user-data-dir "$T/user" --extensions-dir "$T/ext" --new-window "$T/ws"
```

`--list-extensions` should show only `tatzeroko.tatzeroko-vscode@0.3.0`. Pass
the same two folder options to every later `code` call. On Windows use
PowerShell with `$T = New-Item -ItemType Directory (Join-Path $env:TEMP "tz-rc")`
and the same options.

## 3. Checks without Salesforce's extensions

| # | where | do | expect |
|---|---|---|---|
| 1 | Command palette | **Tatzeroko: Show Status** | `Server: ready`, `Projects: 4` (the root, `multi/base`, `multi/user`, `multi/other`), Apex file counts, "TypeScript with the Tatzeroko plugin" |
| 2 | `force-app/main/default/lwc/typedProbe/typedProbe.js` | wait a few seconds after opening | Only the control error on the last line (`doesNotExist`); no "Cannot find module" and no unused `@ts-expect-error` |
| 3 | same file | hover `rows` in the import | A function taking `{ size: number }` and returning a `Promise` of rows |
| 4 | same file | go to definition (F12) on `rows` in the import | `classes/TypedController.cls`, on `rows(` |
| 5 | `lwc/lateProbe/lateProbe.js`, opened first thing after a window reload | wait, do not edit | Errors on the imports clear by themselves once the status bar settles |
| 6 | `classes/ContactController.cls` | find all references (Shift+F12) on `search` | `contactViewer.js`, `nativeProbe.js`, `packages/feature-a/.../packageContactViewer.js` and `ContactCaller.cls` |
| 7 | `multi/user/src/classes/MpUse.cls` | F12 on `MpUtil` | `multi/base/.../MpUtil.cls` (a declared dependency, followed by default) |
| 8 | same file | F12 on `MpUserHelper` | `multi/user/.../MpUserHelper.cls` |
| 9 | `multi/other/src/classes/MpGuess.cls` | F12 on `MpUtil` | No answer: `multi/other` does not declare `mp-base` (setting `tatzeroko.experimental.crossProjectApex` and reloading makes it answer) |
| 10 | The workspace folder in a terminal | `git status` or `ls -a` before and after | No new files (`.sfdx`, `node_modules`, `*.d.ts`) |

## 4. Beside Salesforce's extensions (optional)

Installs Salesforce's extensions from the Marketplace into the same isolated
folder. Their Apex server needs Java 11 or later. No org is needed or used.

```sh
code --user-data-dir "$T/user" --extensions-dir "$T/ext" \
  --install-extension salesforce.salesforcedx-vscode-core \
  --install-extension salesforce.salesforcedx-vscode-apex \
  --install-extension salesforce.salesforcedx-vscode-lwc
```

Reload the window, wait for the Apex server to finish indexing, then repeat
checks 4, 7 and 8 and:

| # | where | do | expect |
|---|---|---|---|
| 11 | `force-app/.../classes/ContactCaller.cls` | F12 on `search` (once Salesforce's server answers, which can take minutes) | One location, not two (Salesforce's server answers; Tatzeroko stays out) |
| 12 | `multi/user/.../MpUse.cls` | F12 on `MpUserHelper` | Exactly one location: `MpUserHelper.cls` (Salesforce's server does not read nested projects; Tatzeroko answers) |
| 13 | same file | Ctrl+Space after `MpUtil.`; hover on `MpUtil` | No Apex completion and no type hover: known limitation in nested projects |

## 5. TypeScript 7 native preview (optional, experimental)

```sh
code --user-data-dir "$T/user" --extensions-dir "$T/ext" --install-extension TypeScriptTeam.native-preview
```

Set `"js/ts.experimental.useTsgo": true` in the workspace settings
(`$T/ws/.vscode/settings.json`), reload, and open
`lwc/contactViewer/nativeProbe.js`:

- "Cannot find module" only on the deliberate `ContactController.doesNotExist`
  import;
- hover on `search` shows the Apex signature, on `greeting` the label's text;
- F12 on `search` leads to `ContactController.cls`, once;
- typing `import x from "@salesforce/apex/Con` offers module names.

Remove the extension or the setting and reload: everything still works through
the plugin.

## 6. Your own projects

Open a copy of a public project (for example
[NPSP](https://github.com/SalesforceFoundation/NPSP) or
[lwc-recipes](https://github.com/trailheadapps/lwc-recipes)) in the same
isolated VS Code. Use only public or synthetic code in reports.

## Clean up

```sh
rm -rf "$T"
```

## Reporting

For each failure: the check number, OS, VS Code version (`code --version`),
the VSIX's SHA-256, and the **Tatzeroko** output channel (View → Output).
