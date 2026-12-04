# Performance

Performance matters, and it is earned with evidence. Correctness is never
traded for speed.

## Before changing anything

- Find and understand the optimisations already present: bounded concurrency,
  staged loading, debouncing, change detection, incremental updates, lazy
  start-up, idle clean-up. Preserve them through refactors and document them
  where they live.
- State the suspected bottleneck as a hypothesis with a workload: "publishing
  declarations takes 300 ms per keystroke on project X".
- Measure it. Distinguish wall-clock time, CPU, I/O, allocation and retained
  memory, and contention. Use the repository's benchmarks where they exist, or
  a reproducible command with a benchmarking tool.

## Choosing a remedy

In rough order of preference:

1. Do less: avoid repeated work, skip unchanged inputs, stop early.
2. Better algorithms and data structures: an index for repeated lookups instead
   of a linear scan, a set instead of an array search.
3. Incremental computation, when inputs change a little at a time and the
   bookkeeping is simpler than the cost it saves.
4. Bounded concurrency for I/O, with a named limit.
5. Caching, with a clear owner, size bound and invalidation rule.
6. Native code or another language, only after the above.

None of these is a default. Each must be justified by the measurement. Report
the measurement and proposed remedy before implementing 5 or 6, or any change
that adds state or dependencies: those need the human's agreement.

## Making the change

- Keep optimisation separate from structural refactoring: different tasks,
  different commits.
- Measure before and after on equivalent workloads, more than once when
  variance is plausible, and report both numbers with the conditions.
- Watch allocations and memory as well as time: copying a large map on every
  call, serialising to compare, retaining old snapshots.
- Bound resources: concurrency, queue length, cache size, session lifetime.
- Document an intentional optimisation in JSDoc at the place it lives, so it
  survives later refactors.

## Reporting

Separate measured improvements (before and after, with the workload, machine
and number of runs) from theoretical opportunities ("linear scan per lookup;
likely to matter on large inputs, not measured"). Record the theoretical ones
as follow-ups.
