# 3. Salesforce's Apex server stays a separate experiment

PR #22's prototype is archived ([research](../research/README.md)), with its [feasibility report](../research/apex-multiproject-poc.md). Nothing in the
extension depends on it. Retested with hash-pinned releases:

| | 0.11.85 (Nov 22) | 0.12.0 (Dec 1) |
|---|---|---|
| Five identical completions (5 runs each) | `2,2,2,0,0` | `2,2,2,0,0` |
| Diagnostics after an edit, syntax error, reopen | fail | fail |
| Unsaved-edit diagnostics after restart | fail (4/4) | pass (4/4) |
| RSS, 15 s after loading apex-recipes / NPSP | not measured | 2.3 GB / 4.3 GB |

The prototype's report recorded `2,0,0,0,0` on Linux, so the defect is timing-dependent. "Edit
detected" (check 2) passed once in four runs on 0.11.85 and never on 0.12.0.

Both versions advertise completion only in `development` server mode; the default is `production`.

Cross-project go to definition (#24) does not need this server. It is answered by the core index,
behind `tatzeroko.experimental.crossProjectApex` (off by default), only for targets in *another*
project, so it does not duplicate the Salesforce extension. Retest on each upstream minor release.
