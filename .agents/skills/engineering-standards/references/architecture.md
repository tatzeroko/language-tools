# Architecture

Function-oriented, explicitly composed code with clearly owned state. The aim is
that a reader can find where something starts, what it depends on and who may
change its state, without tracing hidden wiring.

## Composition roots

An entry point creates the few long-lived objects, hands them to the functions
that register behaviour, and starts. Nothing else.

- Keep creation, registration and startup visible in one short function. See
  [composition.ts](../examples/composition.ts).
- Do not hide startup behind a builder, container or "bootstrap" layer.
- Configuration that only exists after a handshake (for example LSP
  `initialize`) is created by the lifecycle code and stored in state, not
  faked at startup.

## Decorators and factories

| Prefix | Meaning | Example |
|---|---|---|
| `create*` | Builds and returns a new instance or service | `createWorkspaceService(options)` |
| `decorate*` | Registers or extends capabilities on an existing object, connection, service or plugin; returns nothing new | `decorateHover(context)` |

- Group decorators by concern: one `decorateLanguageHandlers` calls
  `decorateDefinition`, `decorateHover`, and so on. See
  [decorators.ts](../examples/decorators.ts).
- A decorator registers; the work happens in the handler it registers. Keep
  handlers short by moving conversions into named helpers.
- Use neither prefix for ordinary computations (`resolveDocumentPosition`,
  `toLocations`, `findCompilerConfig`).

## Stateful services

A stateful service is a factory that returns a small public API of closures
over private state. Choose the lighter form that fits:

- **Closure**: the logic fits in the factory, and a few `let`s are the whole
  state. No context, no state type, no helper modules.
- **Context**: several functions in separate modules share the state. Then
  build one typed context, as below.

Both forms are in [stateful-service.ts](../examples/stateful-service.ts).

- **Context** = `{ options, state }`. `options` are stable dependencies, typed
  `readonly`, fixed at creation. `state` is mutable, typed, and owned by exactly
  one instance.
- **Public type** first. Declare the service's API as a type and have the
  factory return it, so internals cannot leak by accident.
- **Module functions** take the context, or only what they need: `state`, one
  value, or a callback. See
  [explicit-dependencies.ts](../examples/explicit-dependencies.ts).
- **No module-level mutable state.** Two instances must never share state by
  accident, and tests must be able to create fresh ones. The exception is state
  a host's lifecycle forces to be shared (for example, one plugin module loaded
  for many projects); keep it, and document why.
- **Late values** (things created after registration) are read from state at
  use, never captured in a closure at registration.
- **Await boundaries.** State read before an `await` may have changed after it.
  Re-check it before acting on it, and snapshot and clear shared collections
  before awaiting, not after.
- **Document** who owns the state, which functions may mutate it, and any
  ordering requirement (for example "must run inside the task queue").

### A cohesive factory, not a class in disguise

Avoid a factory that declares many `let` variables and hundreds of lines of
nested closures. It is the same god object without the class keyword.

```ts
// Avoid: everything inline, state scattered across closure variables.
export const createIndexer = (options: IndexerOptions) => {
	let workspace = createEmptyWorkspace();
	let isIndexing = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	// ...dozens more lines of state and nested helper closures...
	return { scan: async () => { /* 80 lines */ }, refresh: async () => { /* 60 lines */ } };
};
```

Prefer a factory that creates one typed state object and delegates to functions
in modules named after their responsibility (`indexing.ts`, `schedule.ts`,
`queries.ts`). The factory then reads as a table of contents.

## Module boundaries

Split by responsibility and dependency direction, not by line count.

- A folder for a subsystem with an `index.ts` that holds its factory and public
  type. Re-export only what consumers use; no barrel files that merely forward
  everything.
- Dependencies point one way: entry → composition → subsystem modules → shared
  types. If two modules import each other, the shared part belongs in a third,
  or one of them has the wrong responsibility.
- Avoid one-function modules unless the function is a genuine boundary (for
  example the only code that touches an unstable external API).
- Do not create symmetrical structures for their own sake. Two subsystems with
  similar responsibilities need not have identical files.

## When an abstraction earns its place

Introduce one when it does at least one of:

- hides real complexity behind a simpler contract,
- isolates something unstable or external,
- removes duplication that already exists, not duplication that might appear.

```ts
// Avoid: a wrapper that renames without adding anything.
const getDocument = (documents: Documents, uri: string) => documents.get(uri);

// Prefer: a helper that owns a real rule the callers would otherwise repeat.
/** Undefined unless the document is open and on disk. */
const resolveDocumentPosition = (documents: Documents, uri: string, position: Position) => {
	const document = documents.get(uri);
	const file = toPath(uri);
	if (!document || !file) {
		return undefined;
	}

	return { file, text: document.getText(), offset: document.offsetAt(position) };
};
```

Never introduce dependency-injection frameworks, plugin systems, event buses or
generic repositories without a demonstrated need and the human's agreement.
