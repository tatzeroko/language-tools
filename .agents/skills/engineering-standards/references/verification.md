# Verification

Verify against the real artifact before saying something works, and say
exactly what was checked.

## Choosing checks

- Start narrow: the formatter and linter on changed files, type checking of the
  affected package, its unit tests.
- Widen only with a reason: a build when packaging or exports may change,
  integration tests when behaviour crosses a process or editor boundary.
- Prefer the repository's own scripts and test infrastructure to ad hoc
  commands.
- Run an expensive suite once, deliberately. Re-run it only after a change that
  could affect its result.
- Type-check tests too when the package's config excludes them.

## Preserving behaviour

- Existing assertions are a specification. Do not weaken, delete or rewrite
  expected values to fit an implementation. Changing test call sites for a
  renamed API is fine; say so.
- Add a focused regression test when a refactor touches behaviour no existing
  test covers.
- For structural refactors, compare old and new behaviour on the same inputs
  where practical: build the previous commit's code in a scratch location, drive
  both through the same session and diff normalised outputs. Mask only values
  that are random by design, and confirm the probes return real answers, not
  empty ones.
- Check guarantees directly: if the code must never write to a workspace, list
  the workspace before and after.

## Isolation

- Run editor and integration tests only through isolated infrastructure: a
  fresh profile, fresh extensions and a copy of the test workspace. Never use
  the human's own editor profile or extensions.
- Copy fixtures before mutating them. Keep scratch scripts and outputs out of
  the repository.

## Reporting results

- List each check with its outcome: "22/22 tests pass", "lint clean",
  "build succeeds".
- Say what was not run and why.
- Separate verified behaviour ("the old and new transcripts are identical"),
  reported behaviour ("the docs say symlinks are supported") and assumptions.
- Never claim performance or correctness beyond what the checks show.
