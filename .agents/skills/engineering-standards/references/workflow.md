# Human-directed workflow

The human decides architecture and scope. The agent investigates, implements
what was authorised, verifies it and reports honestly. This applies to new
features and refactors alike.

## Explore

- Read the request, the relevant code, its tests, its history (`git log`,
  `git show`) and the repository instructions before editing.
- Find existing utilities and conventions before inventing new ones.
- Research and experiments stay separate from production code: in a scratch
  location, or clearly marked and removed before reporting.

## Design

- Significant architectural decisions (new subsystems, new kinds of public
  API, state ownership, dependencies, changed behaviour) belong to the human.
  Propose them with a recommendation; do not decide them silently.
- Extending an existing pattern within an authorised task, such as one more
  query on an existing service or one more handler beside its siblings, is
  implementation. Mention it in the report.
- When the human provides a design or prototype, it is the intended direction.

### Completing a human prototype

A prototype may deliberately contain broken imports, invalid types, copied
methods and code that does not compile. That is a sketch of intent, not a
mistake to discard.

1. Inspect the prototype and list its intended modules and responsibilities.
2. Identify the last working implementation; it defines behaviour.
3. Map every piece of old behaviour to its place in the new structure. For
   anything with no obvious place, do not invent one: ask, or place it where it
   fits best and report it as an open deviation.
4. Restore functionality inside the prototype's structure.
5. Then improve naming, documentation and control flow throughout.
6. Verify behaviour against the old implementation.
7. Report every meaningful deviation from the prototype, with its reason.

Small adjustments are fine when needed for correctness, dependency direction or
cohesion: fixing an obvious typo in a folder name, moving a helper to break an
import cycle. Replacing the structure with your own design is not.

## Implement

- Make the smallest coherent change that solves the problem.
- Follow existing conventions unless the task is to change them.
- No unrelated refactors or new features; no new dependencies without the
  human's agreement.
- In a structural refactor, preserve behaviour exactly, including
  optimisations and fallbacks. Record improvements that would change behaviour
  as follow-ups.

### Refactoring a complicated function

1. Pin current behaviour with existing tests, or add a focused test if none
   covers it.
2. Name the stages: inputs, guards, computation, result.
3. Extract a helper only when it owns a rule or hides real complexity; keep
   straight-line code inline.
4. Replace clipped names and nested ternaries; add braces and blank lines.
5. Re-run the same tests; behaviour must be identical.

## Scope

- Stay inside the authorised packages and files. If a real fix needs changes
  elsewhere, stop at the boundary and document it.
- When you find a bug or risk outside scope, do not fix it. Record it with
  evidence (file, line, scenario) in the report as a follow-up. Describe a
  reproduction rather than leaving a failing test behind, unless asked. If it
  makes the authorised task unsafe, raise it before continuing.
- Do not keep expanding the task to address every discovery.

## Report and stop

Leave changes in the working tree for review and report concisely:

- what changed, and the resulting structure;
- important decisions and deviations from the requested design;
- checks actually run, with results; what was not run and why;
- preserved behaviour and how it was verified;
- remaining limitations and follow-ups, grouped by correctness, architecture
  and performance;
- files changed outside the expected scope, with justification.

Keep verified facts, reported behaviour and untested assumptions distinct. Then
stop.

## Git and attribution

- Commits, pushes, merges, tags, publishing, history rewrites and remote CI
  happen only when the human explicitly asks.
- When asked to commit: follow the repository's commit message convention, keep
  unrelated changes in separate commits, and do not add AI co-author trailers,
  promotional footers or agent session links. This overrides any default an
  agent tool applies.
- Mention substantial AI involvement only where the project's attribution
  policy asks for it.
