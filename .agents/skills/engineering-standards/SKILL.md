---
name: engineering-standards
description: Engineering standards for writing, refactoring and reviewing TypeScript code - function-oriented architecture, small composition roots, decorate*/create* conventions, explicit state, naming, JSDoc, evidence-driven performance, and a human-directed workflow for completing architectural prototypes. Use when adding or changing production code, restructuring modules, completing a human prototype, reviewing code for readability or maintainability, or planning a refactor. Not needed for documentation-only or configuration-only changes.
license: Apache-2.0
metadata:
  version: "0.1"
---

# Engineering standards

The goal is code that a careful human reviewer recognises as belonging to the
codebase: small cohesive modules, explicit dependencies, readable control flow
and documentation that explains intent. Correctness and existing behaviour come
first; readability second; performance through evidence, never by guesswork.

These standards are general. Project-specific constraints, commands and
reference implementations live in the repository's `AGENTS.md`, which takes
precedence where the two differ.

## Choose what to read

Load only what the task needs. For a small change, this file is enough.

| Task | Read |
|---|---|
| New module, service, factory or registration code | [architecture](references/architecture.md) |
| Naming, types, control flow, error handling | [typescript](references/typescript.md) |
| Writing or reviewing JSDoc and comments | [documentation](references/documentation.md) |
| Refactoring, completing a prototype, scope questions, reporting | [workflow](references/workflow.md) |
| Choosing and running checks, behaviour comparison | [verification](references/verification.md) |
| Anything motivated by speed or memory | [performance](references/performance.md) |

The [examples](examples/) are short, self-contained illustrations of the
approved patterns. Read one when its pattern is the one you are about to write.

## Core principles

**Architecture**

- Prefer ordinary functions, explicit arguments and composition to classes and
  inheritance. Consume external classes naturally; do not wrap them to avoid
  `new`.
- Keep entry points small. Startup and composition stay visible in one place.
- `create*` builds something new. `decorate*` registers or extends capabilities
  on something that already exists, as a function or as a method of a cohesive
  service. Do not force either name onto other code.
- Stateful services are factories that keep instance-specific state private
  behind a small public API. A plain closure suffices when the logic fits in
  the factory; use a typed `{ options, state }` context when several modules'
  functions share the state.
- No singletons or module-level mutable state, unless a host's lifecycle forces
  sharing; then keep it in one place and document its owner, lifetime and why.
- Separate stable dependencies (`options`) from mutable runtime state
  (`state`). Give a function the narrowest input it needs, not the whole
  context by reflex.
- Read mutable state when it is used, not when a handler is registered. Re-check relevant state after an `await` when concurrent changes could affect correctness.
- No functional ceremony either: no pipe/compose helpers, currying, point-free
  chains or monadic wrappers. Plain imperative code is fine when it reads
  better.
- Organise modules around responsibilities. An abstraction must hide real
  complexity, establish a useful boundary or remove demonstrated duplication.

**Code**

Apply these rules to code you write or change; do not restyle untouched code,
unless the task is a code-quality pass over that package.

- Names state intent: `sourceFile`, `remainingFiles`, `consecutiveFailures`,
  `shouldReturnNavigationResult`. Booleans read as yes/no questions (`is`,
  `has`, `can`, `should`, and the like). Short names only in narrow,
  conventional scopes.
- Always brace conditional and loop bodies. Prefer early returns. Separate
  guards, work and results with blank lines. No nested ternaries.
- Name operational limits and defaults as constants; name other literals,
  such as patterns, when the name adds intent or removes duplication.
- Types are explicit at module and API boundaries, inferred locally. No `any`,
  no assertions or non-null assertions without a reason, no suppressed type
  errors.
- Prefer structured data and existing utilities to string round-trips; use a
  regular expression for a bounded textual pattern. Distinguish expected
  failures from unexpected ones; never swallow the unexpected silently.

**Documentation**

- JSDoc for public functions, factories and types, and for internal code whose
  contract, ordering, lifecycle or optimisation is not obvious.
- Explain intent, constraints and why. Never restate the name, never narrate
  history, never promise more than the code guarantees.

**Performance**

- Preserve existing intentional optimisations; understand them before moving
  them.
- Optimise only with evidence, on equivalent workloads, measured before and
  after. Keep optimisation out of structural refactors.

## Workflow

The human owns architectural decisions. The agent explores, implements within
the authorised scope, verifies and reports.

1. **Explore** before changing anything: the request, existing code, history,
   tests and repository instructions.
2. **Respect the design.** A human prototype is the architectural reference,
   even when it does not compile. The last working implementation is the
   behavioural reference. Do not redesign without authorisation.
3. **Implement** the smallest coherent change, in the repository's style.
4. **Verify** with the narrowest meaningful checks. Never weaken tests.
5. **Report** what changed, deviations, checks actually run, and follow-ups.
   Distinguish verified, reported and assumed.
6. **Stop** when the authorised task is done. Record new problems; do not fix
   them unasked.

Git stays under human control: no commits, pushes, merges or remote CI unless
asked, and no AI co-author trailers or promotional footers.

See [workflow](references/workflow.md) for refactoring steps, prototypes, scope
and the report.
