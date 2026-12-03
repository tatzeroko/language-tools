# Release comparison in real VS Code

Compares two packaged builds of the Tatzeroko VS Code extension (A: the
published v0.2.0, B: a v0.3.0 candidate built from this branch) inside real
VS Code, on pinned public Salesforce projects. Plain Node ESM scripts; the only
library used is `@vscode/test-electron`, taken from the existing devDependency
of `packages/tatzeroko-vscode`. Nothing is added to any package.

Every session runs with a throwaway `--user-data-dir`, a prepared
`--extensions-dir`, and an isolated `HOME`, so the user's own VS Code profile,
extensions, Salesforce CLI configuration and authorizations are never seen. No
session contacts a Salesforce org: no org is authorized in the isolated `HOME`,
and nothing runs a deploy, retrieve or org command.

## Files

| file | purpose |
|---|---|
| `corpora.lock.json` | public projects (repository URL + commit) |
| `corpora.mjs` | `lock` existing clones, `fetch` clones from the lock, `check` them |
| `build-candidate.mjs` | builds the candidate VSIX the way the release workflows do (see below) |
| `verify-vsix.mjs` | compares a VSIX with what the Marketplace and Open VSX serve |
| `probes.mjs` | prints the generated accuracy probes of each corpus |
| `run.mjs` | runs the scenarios and writes `results.json` + `results.md` |
| `summarize.mjs` | re-renders `results.md` from a `results.json` |
| `lib/system.cjs` | per-OS process RSS / CPU and machine-load sampling (`ps` on macOS and Linux, `/proc/stat` on Linux, PowerShell CIM on Windows) |
| `lib/probes.mjs` | probe generation and expected targets |
| `lib/session.mjs` | VS Code download, extension sets, launch, workspace snapshots, log scan |
| `lib/churn.mjs` | scenario 4 branches (edits, deletions, renames) |
| `probe/` | a dev extension whose test entry (`runner.cjs`) drives VS Code inside the extension host |
| `results/` | results of a run on one machine |

## Reproduce

Requirements: Node 24, pnpm 10, git, network access to download VS Code and
Marketplace extensions, and a JDK 21 for the Salesforce Apex extension
(scenario 6). On Linux run under `xvfb-run -a`.

```sh
pnpm install --frozen-lockfile                  # repository root
cd experiments/release-compare

# corpora at the locked commits
node corpora.mjs fetch /tmp/tz-corpora

# A: v0.2.0 from the Marketplace (or any copy, then verify it)
curl -sSL https://marketplace.visualstudio.com/_apis/public/gallery/publishers/tatzeroko/vsextensions/tatzeroko-vscode/0.2.0/vspackage | gunzip > /tmp/tatzeroko-vscode-0.2.0.vsix
node verify-vsix.mjs /tmp/tatzeroko-vscode-0.2.0.vsix --version 0.2.0

# B: the candidate, built from a commit (git archive; no checkout is touched)
node build-candidate.mjs --ref c58b8c5 --work /tmp/tz-work --build-dir /tmp/tz-build \
  --extension-version 0.3.0 --out /tmp/tz-work/tatzeroko-vscode-0.3.0-candidate.vsix
# (without --ref it copies the current working tree instead)

# everything (several hours, see "Duration")
node run.mjs --vsix-a /tmp/tatzeroko-vscode-0.2.0.vsix \
  --vsix-b /tmp/tz-work/tatzeroko-vscode-0.3.0-candidate.vsix \
  --corpora /tmp/tz-corpora --work /tmp/tz-work --rounds 3

# a quick pass
node run.mjs ... --scenarios startup,churn --only ebikes-lwc,dreamhouse-lwc --rounds 1
```

Options may also come from a JSON file (`--config file.json` with keys
`corpora`, `vsixA`, `vsixB`, `work`, `cache`, …) or the environment
(`TZ_CORPORA` path-list, `TZ_VSIX_A`, `TZ_VSIX_B`, `TZ_WORK`, `TZ_CACHE`,
`TZ_VSCODE_VERSION`). No path is built in.

| option | default | meaning |
|---|---|---|
| `--scenarios` | all | `startup,long,multi,churn,coexistence,typescript` |
| `--rounds` | 3 | A/B rounds per scenario; order alternates AB, BA, … |
| `--only` | all | corpora for `startup` |
| `--vscode-version` | `stable` | resolved and recorded; pin it (e.g. `1.149.0`) to repeat a run |
| `--probe-limit` / `--completion-limit` | 20 / 8 | probes per kind and corpus |
| `--long-minutes` / `--sample-seconds` / `--long-corpus` / `--long-rounds` | 10 / 15 / `NPSP` / rounds | scenario 2 |
| `--ready-timeout-seconds` | 180 | give up waiting for the first correct answer |
| `--max-foreign` | 0.2 | machine busy fraction above which a session is flagged noisy |
| `--session-root` | `<tmp>/tzrc` | short folder for profiles (macOS caps socket paths at 104 bytes) |
| `--multi`, `--churn-corpus`, `--coex-corpus`, `--ts-corpus` | see `run.mjs` | corpora of scenarios 3, 4, 6, 8 |
| `--keep` | off | keep each session's VS Code profile and logs |

## Building the candidate

`build-candidate.mjs` builds B in a copy of the working tree (tracked and
untracked, not ignored, files) or of `--ref`, so the repository is never
modified:

1. `pnpm install --frozen-lockfile` (offline first)
2. `pnpm exec changeset version`: the version bump the release PR would make
   (`@tatzeroko/language-server` and `typescript-plugin` 0.2.0 → 0.3.0)
3. `scripts/package-vsix.mjs`: the same build CI and
   `release.extensions.yml` use (workspace packages, frozen lockfile,
   `pnpm deploy`, `vsce package`)

The only deviation from a release is that step 2 runs in the copy, where the
release PR runs it on `main`. The build folder
must not contain UUID-like path segments: npm masks them as `***` in
`npm list --parseable`, which `vsce` reads, and the VSIX then lacks every file.
The script checks that `dist/extension.js` is packaged and writes
`<vsix>.json` with the source commit, versions and steps.

## Running VS Code here: three pitfalls the harness handles

- VS Code 1.149 on macOS names its binary `Contents/MacOS/Code`;
  `@vscode/test-electron` 2.5.2 still returns `…/MacOS/Electron`.
  `lib/session.mjs` falls back to the binary that exists.
- VS Code's IPC socket lives in `--user-data-dir`, and macOS caps socket paths
  at 104 bytes. A long profile path makes VS Code exit at once
  (`claimInstance`); profiles therefore go under `--session-root`.
- With an isolated `HOME`, macOS finds no login keychain for Electron's safe
  storage and shows a blocking Keychain dialog; VS Code then hangs without
  output (documents never open). The harness passes Chromium's
  `--use-mock-keychain` on macOS, watches for the `SecurityAgent` dialog
  during every session, kills the session and stops the run if it appears.

Every VS Code command the probe sends has a timeout (definition and hover
10 s, completion and references 15 s, opening a document 20 s), so a provider
that never answers is recorded as missing instead of hanging the run.

## Scenarios and what is measured

All sessions run one at a time. Before and after each session the machine's
busy fraction is sampled over 3 s (all processes, while no harness VS Code is
running), together with the load average. A session waits up to a minute for
the machine to go quiet; sessions with more than `--max-foreign` busy before or
after are flagged `noisy` and left out of medians when a quiet repeat exists.
Process names of other programs are never recorded.

1. **startup** (also 5 and 7): for each corpus, a fresh copy without `.git`;
   the probe calls `activate()` on Tatzeroko, opens the readiness probe's file
   and requests go-to-definition every 200 ms. *Ready* is the first *correct*
   answer, counted from the end of `activate()`; *first answer* is the first
   non-empty one. Process RSS of the VS Code tree is then sampled and grouped
   by role (Tatzeroko server, tsserver semantic/syntax, extension host, …).
   The readiness probe is the first Apex import probe, else schema import,
   child tag, Apex class reference. A non-empty answer that stays the same
   for 10 s ends the wait as *not ready* (0.2.0 answers Apex imports with its
   virtual `.d.ts`, which never becomes the `.cls`). *Ready* is therefore a
   feature-specific probe, "go to definition reaches the Apex source", not a
   startup time: 0.2.0 started and answered, by design with its generated
   declaration, so its *not ready* means it does not lead to source. Startup
   time of 0.2.0 was not measured. Then a *warm-up* waits,
   up to 60 s, until VS Code's own services answer: a hover in an LWC file
   that no longer says `(loading...)` (tsserver's project is loaded; the
   syntax server answers completions earlier) and completion in a template
   (HTML server). Its duration is recorded; accuracy is judged only after it.
2. **long**: one corpus (`NPSP` by default) for `--long-minutes`; every
   `--sample-seconds` an unsaved edit is appended to an LWC file or an Apex
   class, a definition is requested and RSS is sampled. Edits are reverted, not
   saved.
3. **multi**: one folder holding two corpora side by side, a third nested
   inside the second (`<second>/nested/<third>`, its own `sfdx-project.json`),
   plus one Apex class and the component importing it copied into the nested
   project, so the same `@salesforce/apex/…` import exists in two projects.
   Run as a single folder and as a multi-root `.code-workspace`. Expected
   targets always lie in the probe's own project.
4. **churn**: a git copy of one corpus with branches built by `lib/churn.mjs`
   (`tz-edit1`: new `@AuraEnabled` method + new component importing it;
   `tz-edit2`: method renamed; `tz-mutate`: one class deleted, one class and
   one component renamed with their uses updated, one component deleted). A
   live window goes through: write edit1, write edit2, revert, 40 unsaved
   keystrokes, `git checkout tz-mutate`, `tz-base`, `tz-mutate`, `tz-base`.
   After each step every churn probe is polled until its answer equals the
   answer of a *fresh window* opened on that tree state with the same version
   (fresh windows run once per version and state); the latency to match is
   recorded, probes that never match within 30 s are *stale*.
5. **accuracy**: probes generated from the files (below); for each one,
   definition, hover and (for the first 8 per kind) completion. Up to five Apex
   import probes also request references at the Apex method.
6. **coexistence**: `salesforce.salesforcedx-vscode-core`, `-apex`, `-lwc`
   from the Marketplace, alone and with A or B, same probes plus 20 s settle
   time for the Apex language server. Duplicate definitions/completions/
   references are counted, and the session's VS Code logs are scanned for
   error lines (all, and those mentioning Tatzeroko).
7. **writes**: every session that opens a workspace copy hashes all its files,
   dotfiles included, before and after. Sessions with only Tatzeroko come from
   scenario 1, only Salesforce and both from scenario 6, so writes can be
   attributed. (`.sf/` and `.sfdx/` are written by the Salesforce extensions.)
8. **typescript**: one corpus with VS Code's bundled TypeScript, a
   `typescript.tsdk` (user setting) TypeScript 5.9.3 and 6.0.3 installed under
   `--cache`, and the TypeScript 7 native preview extension
   (`TypeScriptTeam.native-preview`, with the same `useTsgo` settings as
   `packages/tatzeroko-vscode/test-fixtures/user/native`). The running tsserver's
   version is read from its package.json to confirm which one served.
9. **cross-platform**: the harness uses `path`, no shell syntax, and per-OS
   process sampling in `lib/system.cjs`. It was run on macOS only.

### Probes and expected targets

Generated by `lib/probes.mjs` from source text and metadata file names, with no
Tatzeroko code involved; deterministic for a locked commit. Per kind, one probe
per distinct target, sorted by file and line, `--probe-limit` evenly spaced.

| kind | position | expected definition | hover counted correct when | completion |
|---|---|---|---|---|
| `apexImport` | method name in `@salesforce/apex/Class.method` (LWC JS/TS) | `Class.cls` of the same sfdx project, a line declaring `method(` with a modifier | it names the method and shows a `Promise<…>` type | after `Class.` offers `method` |
| `schemaImport` | last segment of `@salesforce/schema/Object.Field` or `/Object` | `objects/Object/fields/Field.field-meta.xml` / `Object.object-meta.xml` in the project; relationship paths and standard fields without a metadata file are not probed | it names the field or object | after `Object.` offers `Field` |
| `childTag` | tag name of `<c-foo-bar` in an LWC template | any file of `lwc/fooBar/` in the project | it names the component | after `<c-` offers `c-foo-bar` |
| `apexClassRef` | `Foo` in `new Foo(` or `Foo.bar(` in Apex | `Foo.cls` on its `class Foo` line | it names the class | – |

Comments and strings are blanked before Apex is scanned. Namespaced imports are
probed only for the project's own namespace. Definition and completion run at
the position in the table; hover for imports runs on the imported name
(`import name from …`), because on the specifier string TypeScript only ever
shows `module "…"`. *correct*: some returned location (or completion label)
matches; *wrong*: answers, none matching (for completion: items offered, the
expected one not among them); *missing*: no answer (or none within the
timeout).

Completion inside an import string counts as correct when the bare name or the
probe's whole module name (`@salesforce/apex/Class.method`,
`@salesforce/schema/Object.Field`) is offered; 0.3.0 completes whole module
names. In the 2026-12-02 run this rule was added while it ran: the quiet
NPSP and EDA sessions had all run before, so their B completion cells use the bare-name rule
(scored *wrong*); the other corpora use the final rule.

The probe kinds predate the candidate's newer features (custom labels,
permissions, static resources, message channels, `@api` attribute navigation,
custom metadata records, package aliases, Aura and Visualforce files); those
have no probes yet, so this harness says nothing about them.

## Reading the results

Two kinds of numbers come out of this repository's benchmarks; keep them apart.

- **Feature-specific probes** (this harness): each variant answers the same
  positions, but the work behind an answer differs. A probe that resolves to a
  real type makes tsserver check what that type depends on; a probe that fails
  costs little. Memory and timing of A and B here therefore compare *different
  workloads*: they show what using each version costs, not what a feature
  costs. In particular, NPSP's tsserver at ~405 MB (A) against ~580 MB (B) is
  not the cost of Tatzeroko's declarations.
- **Equivalent-workload measurements** ([docs/research/tsserver-memory.md](../../docs/research/tsserver-memory.md)): the same
  scripts, the same requests, one tsserver per variant, with and without the
  plugin's declarations. These isolate the declarations' own cost: about
  +22 MB RSS and +23 MB heap on NPSP (TypeScript 6.0.3).

TypeScript's program for NPSP grows from 363 to about 1,356 files with the
declarations. The extra files are the plugin's in-memory declarations (about
890 one-line label and schema modules, about 100 Apex method modules and the
shared files), not additional source files of the project.

## CI

The VSIX this harness builds is the one CI tests (`vscode-packaged` in
`.github/workflows/ci.yml`). The comparison itself is not in CI:

a job would look like this (Ubuntu, one at a time, results as an artifact):

```yaml
  release-compare:
    runs-on: ubuntu-latest
    timeout-minutes: 360
    steps:
      - uses: actions/checkout@v6
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24, cache: pnpm }
      - uses: actions/setup-java@v5
        with: { distribution: temurin, java-version: 21 }
      - run: pnpm install --frozen-lockfile
      - run: node experiments/release-compare/corpora.mjs fetch "$RUNNER_TEMP/corpora"
      - run: |
          curl -sSL https://marketplace.visualstudio.com/_apis/public/gallery/publishers/tatzeroko/vsextensions/tatzeroko-vscode/0.2.0/vspackage | gunzip > "$RUNNER_TEMP/a.vsix"
          node experiments/release-compare/build-candidate.mjs --work "$RUNNER_TEMP/work" --build-dir "$RUNNER_TEMP/build"
      - run: >
          xvfb-run -a node experiments/release-compare/run.mjs
          --vsix-a "$RUNNER_TEMP/a.vsix"
          --vsix-b "$RUNNER_TEMP/work/tatzeroko-vscode-0.3.0-candidate.vsix"
          --corpora "$RUNNER_TEMP/corpora" --work "$RUNNER_TEMP/work"
          --out "$RUNNER_TEMP/results.json" --rounds 3
      - uses: actions/upload-artifact@v4
        with: { name: release-compare, path: "${{ runner.temp }}/results.*" }
```

A matrix over `ubuntu-latest`, `macos-latest` and `windows-latest` covers the
platforms; shared runners are noisy, so CI numbers are only comparable within
one job, and `noisy` flags should be read before any timing.
