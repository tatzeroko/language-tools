# TypeScript, naming and control flow

## What tools enforce, and what they do not

Apply this guidance to code you write or change. Do not restyle untouched code
in the same change. A task that is itself a code-quality refactor of a package
authorises formatting and style fixes throughout that package.

Run the repository's formatter and linter; never change their configuration
without authorisation. They settle indentation, quotes and wrapping. They
usually do not settle the rules below, which you apply by hand. If the tooling
and these preferences conflict, follow the tooling and report the conflict.

## Naming

- Name what a value is or what a function decides: `declarationFiles`,
  `remainingFiles`, `virtualFiles`, `changedFiles`, `consecutiveFailures`,
  `resolveOriginalDefinition`, `shouldReturnNavigationResult`.
- Booleans and predicates read as yes/no questions: `isLwcTemplate`,
  `hasProjectBelow`, `isDisposed`, `shouldRetry`. The common prefixes are
  examples, not a closed list; `haveModulesChanged` or `needsReload` are fine
  when they read better.
- Avoid vague or clipped names where a precise one exists: `a`, `b`, `f`, `p`,
  `k`, `at`, `out`, `own`, `ours`, `real`, `ask`. Names an external API
  establishes (such as `info` for a plugin's create info) are fine.
- Conventional names are fine in narrow scopes: `i` in an index loop, `error`
  in a catch, `_` for an ignored parameter, `rest` or `args` for variadic
  arguments forwarded unchanged.
- Pair related names: `sourceFile`/`targetFile`, `startedAt`/`totalMs`.
- Do not pad names with the type or the module: `workspaceServiceStateObject`
  says nothing `state` does not.

## Control flow and whitespace

- Always use braces for `if`, `else`, `for` and `while` bodies.
- Guard first and return early; keep the main path unindented.
- Separate stages with one blank line: gather inputs, guard, compute, return.
- No nested ternaries. One ternary choosing between two simple values is fine.
- One idea per expression. Give intermediate values names when a chain or a
  long condition would otherwise need re-reading.
- Prefer a plain loop to `reduce` when the loop is clearer.

```ts
// Avoid
return doc && file ? { file, text: doc.getText(), offset: doc.offsetAt(p) } : undefined;

// Prefer
if (!document || !file) {
	return undefined;
}

return { file, text: document.getText(), offset: document.offsetAt(position) };
```

## Constants

Name operational limits and defaults, and say why they exist when it is not
obvious: `READ_CONCURRENCY`, `DEFAULT_TIMEOUT_MS`, `MAX_CONSECUTIVE_FAILURES`.
Leave self-evident literals (`0`, `1`, `""`) inline.

Name other literals, including regular expressions, when the name says what
the pattern means, when it is repeated, or when it must be kept in step with
another format. A one-off pattern whose meaning is obvious, such as `/\/$/`,
can stay inline.

## Types

- Explicit types on exported functions, factory return values, public types and
  module boundaries. Let local values infer.
- `import type` for type-only imports.
- `readonly` for stable dependencies and immutable contracts.
- Declare a service's public API as a type; return it from the factory.
- `unknown` for genuinely unknown data, then narrow. Never `any`.
- Validate untrusted input at the boundary (client options, files, network
  responses) rather than asserting its shape.
- Type assertions only where TypeScript cannot know what you know, such as a
  dynamic `import()` of an external API; keep them at the boundary. No non-null
  assertions to silence a possible `undefined`: handle it.
- No complicated generics or type-level programming without a demonstrated
  benefit. Never suppress type errors (`@ts-ignore`, `as any`) to make a build
  pass.
- Keep exports minimal. Export a type when another module uses it, or when it
  is part of an exported API's contract (a parameter, result or field type that
  consumers may need to name). Keep implementation types private.

## Simplicity and failure handling

- Prefer structured representations and existing parsers when the data has
  structure, and do not turn structured data into a string only to parse it
  again. A regular expression is the right tool for a bounded textual pattern,
  such as a file name or an identifier, especially where interoperability
  requires matching a format defined elsewhere.
- Search the codebase for an existing utility before writing one, and reuse it
  only when its contract matches.
- Expected failures (a missing file, an unsupported version, a timeout) are
  part of the contract: return a documented fallback. Unexpected failures are
  logged or propagated, never swallowed silently.
- `catch {}` or `.catch(() => undefined)` needs a comment or JSDoc saying which
  failures it covers and why ignoring them is right.
- Make asynchronous ordering visible: a named queue, an awaited sequence, a
  comment where order matters.
- Necessary complexity is fine. Isolate it in a named function and document why
  it is needed.
