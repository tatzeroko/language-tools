# 4. Resolve expressions and references, and never guess

`FileResolver` types receivers: locals, parameters, fields, loops, `catch`, casts, `new`, chains,
collections, SOQL, SObject relationships and inherited members. Overloads that disagree on a type give
none. Nothing is stored; a file is tokenized when asked about.

References cover Apex, LWC imports, template tags, `@salesforce/schema` and field metadata. An Apex use
whose receiver is unknown is left out, so results are precise but not complete: do not build rename on
them. The server answers only what others do not: cross-language always, Apex to Apex only between
projects and only with `tatzeroko.experimental.crossProjectApex`.

## Evidence (`experiments/parsers/resolve-eval.mjs`, archived: see [research](../research/README.md))

A *contradiction* is a receiver resolved to a workspace type that lacks the member. Valid code has none.

| | Member accesses | Resolved to a workspace member | Contradictions | All accesses resolved in |
|---|---|---|---|---|
| NPSP | 129,021 | 40,843 | 6 | 1.0 s |
| NebulaLogger | 65,138 | 15,227 | 87 | 1.4 s |
| apex-recipes | 5,357 | 1,124 | 1 | 37 ms |
| fflib | 4,538 | 1,383 | 0 | 38 ms |

The metric found four wrong rules during development. It cannot see a wrong type that happens to have
the member, or missing answers: 30-55% of accesses have a receiver we do not type, many of them platform
types. There is no comparison with a compiler yet.

LWC imports equal `ts.preProcessFile` on all 1,976 imports of 171 scripts (Jest tests excluded).
References over LSP on NPSP: 5-110 ms.

## Rust, NAPI-RS, WASM

Not adopted. Resolving every access of NPSP takes about a second; an editor asks for one. No measured
step is slow enough to pay for native builds. Rust was measured only for lexing (decision 1); NAPI-RS and
a WASM build of our own were not. Reconsider for whole-workspace diagnostics on every keystroke.

## Independent check (`experiments/oracle`)

A checker (Glade 0.3.18, sandboxed, optional, behind a two-function adapter) reports the type of each probed
receiver through a deliberately wrong declaration.

| | Answered probes | Agree | Differ | We have no type |
|---|---|---|---|---|
| NPSP | 17,424 | 17,326 | 2 | 96 |
| NebulaLogger | 8,339 | 8,255 | 0 | 84 |
| apex-recipes | 1,066 | 1,050 | 0 | 16 |
| fflib | 1,112 | 1,106 | 0 | 6 |

Both differences are the checker's: the source declares `Map<String, Contact>`. A sabotaged resolver produced
47 differences, so the harness can fail. Not covered: unanswered probes, class names used as receivers, and
constructs the checker itself misunderstands. Its `definition` request guesses by name and is no oracle.

References, by renaming 231 fflib and 260 apex-recipes declarations: no use the checker reported was missed.
387 methods we reported are places where the checker stays silent even for a wrong name. 40 more it did not
confirm; all 40 were read and are real uses, 37 of them unqualified uses within one class. Overridable members and
NebulaLogger and NPSP were not tested this way, so rename stays off.

Links between languages (`cross-language.mjs`), against text search and the file system: 145 Apex imports, 209
component imports, 169 template tags and 410 field imports. Two differ, both because the field's file name has other
letter case, which Salesforce ignores.

## Errors we add to working code (`false-errors.mjs`)

Production components type-checked with our declarations and with `any` instead, TypeScript 5.9.3, real `lwc` types:

| | Scripts | Added, strict | Added, not strict |
|---|---|---|---|
| NPSP | 138 | 11 | 4 |
| NebulaLogger | 21 | 0 | 0 |
| apex-recipes | 7 | 0 | 0 |

None comes from a wrong type of ours. One is a parameter the Apex method does not have; the others come from what
TypeScript infers for untyped JavaScript, such as a field first set to `null`.

## Corrections to the above

Three earlier statements were true only at a coarser grain than they claimed:

- *"No false positives in references"* compared names: the oracle renamed all overloads together. `sub.run()` did go to
  `run(Integer)` in a subclass although `run()` in its base was meant. Members are now resolved by signature, overloads
  by argument types where those decide, and the oracle renames one signature or one override family.
- *"No wrong types"* skipped class names as receivers. `Schema.SoapType` went to a workspace class of that name, giving
  9,865 contradictions in NebulaLogger instead of 87, and no unit test saw it. CI now runs these counts on pinned projects.
- *"Nothing was missed"* held for fflib and apex-recipes only. NebulaLogger showed a member in a SOQL bind that was
  neither found nor reported as undecided; `index < size` and `insert rec as user` were siblings.

References now say how they relate (`direct`, `mayDispatch` through a supertype, `override`) and whether they are
certain, and undecided uses are listed. **Rename stays off:** undecided uses, platform supertypes and files outside the
index all have to be empty first, and the checker is blind at many overridable calls.

## Final counts on this build

References, one signature or one override family renamed at a time, compared per method:

| | Renamed | Confirmed | Checker silent even for a wrong name | Unconfirmed | Missed |
|---|---|---|---|---|---|
| fflib, single / family | 250 / 101 | 555 / 140 | 186 / 92 | 23 / 19 | 0 (1 listed as undecided) |
| apex-recipes | 250 / 8 | 547 / 0 | 48 / 36 | 7 / 0 | 0 |
| NebulaLogger | 120 / 37 | 661 / 37 | 43 / 494 | 26 / 0 | 0 |
| NPSP | 100 / 60 | 316 / 44 | 141 / 129 | 59 / 10 | 0 |

Of 144 unconfirmed, 105 are unqualified uses within a class, where the checker is known to be inconsistent; these were
not read one by one this time. Families are weakly supported: 751 of 1,001 of their places are ones the checker does
not judge, so overridable members rest mostly on unit tests.

Types: NPSP 17,341 of 17,430 agree and 2 differ, both the checker's error; NebulaLogger 6,325 of 6,344 and none differ.

## Execution as the judge (`experiments/oracle/runtime.mjs`)

The checker cannot judge most polymorphic calls, and Salesforce's own server was no help: it returns the first
overload, or a variable or class instead of a member. A traced test run can: Glade reports each executed statement and
the declaration each call entered, so what ran is compared with what we resolved, without changing the source.

| | Test classes | Distinct call sites | Agree | Through an override | Wrong | Unresolved |
|---|---|---|---|---|---|---|
| fflib | 10 | 1,251 | 1,136 | 115 | 0 | 0 |
| apex-recipes | 61 | 790 | 765 | 25 | 0 | 0 |
| NebulaLogger | 73 | 14,180 | 13,783 | 339 | 0 | 58 |
| NPSP | 40 | 4,111 | 3,638 | 472 | 0 | 1 |

"Agree" includes 489 uses we marked uncertain whose candidates contained the method that ran. Breaking overload choice
or override families in a copy gave 115 wrong each, so the judge can fail. The NebulaLogger rows were all calls through
platform interfaces such as `System.Callable`; those are now listed as possible uses. The NPSP one was a loop variable
lost in `for (T x : new Set<T>{...})`, now fixed. Not covered: code no test runs, properties (not traced), triggers,
and whether Glade dispatches exactly as Salesforce does.

Crossing the earlier unconfirmed uses with executed sites: in fflib 37 of 42 ran into the method we named, the rest
were not executed; in apex-recipes the remaining ones are properties.

## Intentional `any`

Result values whose Apex type we cannot map (interfaces, platform classes), the index signature of records, and fields
of objects only known by name are `any`. `unknown` there made valid code fail (see decision 2). Parameters use `unknown`.
