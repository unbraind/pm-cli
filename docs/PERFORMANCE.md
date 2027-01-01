# Performance and scale

Tracker: [pm-mi2x](../.agents/pm/chores/pm-mi2x.toon) under the [pm-9rxu scale-out initiative](../.agents/pm/epics/pm-9rxu.toon). CLI transport overhead is tracked by [pm-yse5dt](../.agents/pm/tasks/pm-yse5dt.toon).

`pm` treats wall time, memory, and agent token cost as one performance contract: project management is context management, so a fast command that emits an unbounded payload is still slow for its caller.

## Current targets

Every measured CLI and SDK operation targets:

- p95 wall time at or below 1,000 ms;
- default output at or below 5,000 estimated tokens;
- no feature, flag, output, history, or validation loss.

The committed regression budgets in [`scripts/bench/scale-budgets.json`](../scripts/bench/scale-budgets.json) protect the current baseline while the product targets stay fixed. Baseline refreshes use the Node major pinned by release and primary CI workflows (currently Node 24); newer supported runtimes remain compatibility targets, but their startup and memory characteristics must not silently rewrite the release baseline. Short local checks use the best observed latency as a regression floor; statistically meaningful runs of 20 or more use p95. Both receive 25% baseline headroom plus a 25 ms scheduler/filesystem noise margin. Reports always retain min/p50/p95, and product-target status always uses p95. This lets a busy workstation detect deterministic code slowdowns without pretending that three samples produce a meaningful p95 or hiding the real tail-latency target.

## Reproducible fixtures

Generate a deterministic isolated workspace without touching the current tracker:

```bash
pnpm build
pnpm benchmark:scale:generate --output /tmp/pm-scale --items 10000 --mode direct
PM_PATH=/tmp/pm-scale/.agents/pm PM_GLOBAL_PATH=/tmp/pm-scale-global pm validate --json
```

Named tiers are `smoke` (100), `ci` (10,000), `large` (100,000), and `million` (1,000,000). The `ci` name describes the fixture size for compatibility with existing benchmark data; these performance workloads run locally and are intentionally absent from GitHub Actions. `direct` writes bounded batches for large fixtures; `sdk` uses the public SDK atomic-write and history primitives. Both modes serialize the same deterministic item and history bytes.

The fixture models built-in item types, open/in-progress/blocked/closed/canceled states, parents, dependencies, tags, bodies, comments, notes, learnings, and one valid history stream per item. It refuses to generate inside this repository. `--force` replaces a non-empty target only when that target already contains the scale-fixture manifest, so a mistyped arbitrary directory is never recursively removed.

## Benchmark runner

Run CLI cold-process and SDK warm-process measurements together:

```bash
pnpm benchmark:scale --items ci --iterations 3 --transport both --check
```

The JSON report records fixture generation time plus one excluded warmup observation and measured p50/p95/min/max latency, peak RSS on Linux, output bytes, and estimated tokens for `list`, `get`, `next`, `context`, `search`, `create`, and `claim`. The warmup exposes initial index-build cost while regression percentiles measure the continuously warm derived-index contract across real cold CLI processes and in-process SDK calls. Run the committed local regression check with `pnpm benchmark:scale:check`. GitHub-hosted runners do not execute the scale suite, which keeps expensive performance work off Actions and avoids consuming hosted-runner capacity.

The scale report also records the CLI-minus-SDK transport delta for each common
operation and gates it independently from the absolute CLI/SDK budgets. This
separates process/bootstrap cost from storage or domain cost instead of allowing
one transport to hide a regression in the other. The synthetic workspace has no
installed extensions, while the SDK client explicitly opts out, so both paths
measure the same core operation without project package work. CLI mutations do
not inject `PM_AUTHOR`; they exercise the normal harness/default attribution
resolver. The 10,000-item delta budgets are measured ratchets. The 100,000-item
delta bounds are conservative ceilings derived from the existing absolute CLI
budgets until a stable large-fixture measurement can replace them; they do not
weaken either transport's existing absolute gate.

For a fast, deterministic one-item cold-start floor covering `get`, `list`,
`context`, `next`, `create`, and `claim`, run:

```bash
pnpm benchmark:transport:check
```

The committed [CLI transport report](https://github.com/unbraind/pm-cli/blob/main/docs/performance/cli-transport-overhead.md)
contains best/p50/p95 measurements and a stage breakdown. SDK entrypoint import
costs are independently gated with `pnpm benchmark:sdk-entrypoints:check` and
documented in the
[SDK entrypoint report](https://github.com/unbraind/pm-cli/blob/main/docs/performance/sdk-entrypoint-import-costs.md). The committed reports under `docs/performance/` are repository-only and excluded from npm.

Recent-activity reads are gated on history volume rather than item count
(GH-1664). `node scripts/bench/history-read-costs.mjs --check`, part of
`pnpm quality:static`, measures `pm context --for orient --limit 3` on a
fixture with 2,000 history streams and over 100 MiB of history, once with
trusted derived stream bounds and once with the summary path blocked before
every sample, which forces a complete traversal that persists nothing. The bounded p50 must stay below 0.6 of the same runner's full-scan p50;
on a qualified runner whose full scan exceeds the declared ceiling it must also
stay below that ceiling, and elsewhere the absolute check is reported as
unverified. See the
[history read report](https://github.com/unbraind/pm-cli/blob/main/docs/performance/history-read-costs.md). The bounds live in
`runtime/history-stream-summary.json`, a checksummed derived file trusted per
stream only while the stream's stat signature (device, inode, size, mtime,
ctime and the reader's credentials) is unchanged; it is safe to delete, and trackers
under 500 history streams never write it.

A scan that parses many item files resolves the schema once
([pm-gh1969](../.agents/pm/issues/pm-gh1969.toon)); before, each file paid for it,
which was more than half of a cold listing. The index keeps the SHA-256 of the
bytes each row was read from, so a file with the same bytes is not decoded again:
the storage check of `pm validate` and `verifyItemHistories` read every item file
and decode only those the index does not know. A new optional field decodes, of
the files the index knows, only those that name it or hold an escaped character,
because their stored values are judged; a required one decodes every file. Times and
sizes of files do not count there, nor what the index says about an item.

The metadata read cache is rebuildable derived state. Workspaces with at least
500 indexed items use its directory-validated fast path to avoid per-item
stats; validation and recovery can force a canonical source scan. Every
metadata, body, and collection tier carries one `source_cursor`. A small
manifest exposes the base cursor and item count without parsing the full index.
A supported create, update, move, or delete acquires the cross-process
derived-index writer lock before the authoritative item commit and atomically
publishes one collapsed delta containing every compatible tier projection,
directory signatures, and the next cursor before releasing the lock. Mutation
cost for this metadata projection therefore follows changed items rather than total workspace size. A torn,
corrupt, or base-mismatched delta is rejected and rebuilt from source.

A mutation publishes only what it knows. Right before the item is stored it
compares the item folders with the signatures the index was recorded under. When
they differ, as after a `git pull` or a branch switch, or when another index was
published by the time the item is stored, the mutation withdraws the index
instead of publishing changes it never saw as seen
([pm-dt6atk](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dt6atk.toon);
repository tracker record, excluded from npm). A write or delete that a storage
service answers itself withdraws it too. The next read then checks every item
file, parses only the changed ones, and publishes the index again. An item file
edited in place, without a new file replacing it, changes no folder: run
`pm reindex` after such an edit.

Large indexes also carry `runtime/metadata-query-index.sqlite`, a rebuildable
row/index projection with the same context fingerprint and effective
`source_cursor`. Source scans replace it atomically; supported mutations update
it inside the existing derived-index writer critical section. Bounded
default-order light `list` pages query only their result window plus a count,
instead of parsing the full JSON cache. Unsupported filters, heavy
body/collection projections, trees, runtime fields, active read hooks, missing
files, stale cursors, and corrupt databases fail closed to the established
authoritative/JSON path. The SQLite file is optimization state and is safe to
delete or rebuild with `pm reindex`.

The same database carries bounded FTS candidate retrieval for the opt-in
create/copy duplicate-governance probe. Minimal/default governance keeps the
probe off and performs no query on the create path; advisory/strict modes reuse
one dependency-light SDK scorer with the package-owned dedupe audit. Mutation
history events use a separate rebuildable ordered SQLite projection so
`pm events --since <cursor>` retrieves only matching rows from the index.
As required by [pm-gh1593](../.agents/pm/issues/pm-gh1593.toon), cache validation
hashes the complete authoritative bytes of selected streams on every read;
its cost therefore grows with selected history size. An `--item` filter bounds
that source population. Opt-in `--verify` additionally replays each selected
chain, before filtering or pagination. These checks detect same-length rewrites
without trusting timestamps or a last-record hash. The version-7 schema retains
substantive-versus-maintenance indexing, so context recency still retrieves only
the latest substantive row per requested stream after content validation.

An indexed history append reads and SHA-256-hashes the complete affected stream
before the append to certify its existing index base, then reads and hashes it
again after the authoritative append to publish the new content receipt. Both
checks run under the history-index writer lock. This history validation cost is
O(stream bytes), in addition to the changed-item metadata projection work.
Unfiltered follow queries repeat selected-stream validation on every iteration;
use an item filter and an explicit interval appropriate to the history size.
Further append and follow measurements are tracked by
[pm-history-receipt-cost](../.agents/pm/tasks/pm-history-receipt-cost.toon).
See [SDK Context Coordination](SDK_CONTEXT_COORDINATION.md).

SDK hosts that commit authoritative item documents outside the stock mutation
commands use `acquireItemMetadataDerivedIndexLock` and
`refreshItemMetadataDerivedIndex` from `@unbrained/pm-cli/sdk` around the same
commit boundary. A host whose item folders can also change outside pm calls
`readVerifiedItemMetadataGeneration` with what the lock returned, right before it
stores the item, and hands the result to `publishItemMetadataDerivedIndex` instead of
refreshing, as pm's own commands do. Repeated writes collapse by item path in the delta instead of
growing an event log; a later source scan compacts the projection into fresh
base tiers. Projection failure removes the rebuildable tiers, delta, and
manifest and returns a warning; it never rolls back or outranks the
authoritative item/history write. Small workspaces without an active index
receive a no-op release function and retain direct external-edit detection.

Context-signal snapshots follow the same rule: they are versioned and
cursor-stamped, never authoritative, and rebuild from the metadata index or
source-scan fallback when missing, stale, or corrupt. The stock `context` and
`next` projections use separate snapshot namespaces, persist only
caller-independent signals, and recompute author, time, semantic, and usage
overlays on every read. SDK hosts can use `readWorkspaceContextSignals` for the
same automatic cursor binding or compose `ContextSignalStore` directly, while
retaining explicit `fresh`/`rebuilt` and `derived_index`/`scan_fallback`
diagnostics. See [Context relevance and packing](CONTEXT_RELEVANCE.md).

At 10,000 items, `context` and `search` also build
`runtime/workspace-memory.json`: compact calendar-epoch and epic-lineage
summaries over completed history. The snapshot is cursor-bound, token-bounded
when attached to context, searchable without expanding closed rows, and skipped
entirely below the threshold. Missing, stale, corrupt, or unwritable memory
state rebuilds or degrades without outranking item documents or history.

To refresh a baseline after an intentional, measured improvement:

```bash
pnpm benchmark:scale --items ci --iterations 5 --transport both --update --headroom 1.25
```

Review the report and budget diff together. Before a refresh, compare the delivery head with its exact base commit using the same runtime, fixture shape, and transport set; retain that evidence on the owning PM item. Never update a budget merely to silence a regression.

## Startup and observability

Sentry is loaded only when an error-reporting path actually initializes it. Disabled and normal successful commands do not resolve or compile the `@sentry/node` → OpenTelemetry → Undici graph. The loader uses the package's supported CommonJS export after the opt-out gate, preserving the repo-wide ban on dynamic/inline imports while keeping enabled capture, sanitization, and flush behavior intact.

## Invocation timing

Tracked by [pm-ag9nka](../.agents/pm/issues/pm-ag9nka.toon).

Use `pm --profile list --limit 5` to print diagnostics on stderr while retaining
normal stdout (including JSON). Every executable invocation with `--profile`
emits one final receipt on normal process drain, including help, version, and
handled refusals:

```text
profile:command=list took_ms=20
profile:invocation total_ms=324.125 scope=process_start_to_output_drain command_took_ms_scope=handler
```

`total_ms` uses monotonic runtime uptime, starting before module initialization
and ending after pending command output and event-loop work drain. It includes
bootstrap, settings/schema and extension loading, dispatch, rendering, and
foreground cleanup. Existing `profile:command` records retain their compatible
`took_ms` field; `command_took_ms_scope=handler` explicitly labels those narrower
spans. Extension discovery timing is another component, never an invocation
total. Components may overlap and must not be added to the total.

The total excludes parent-side scheduling/spawn, final OS teardown, and remote
telemetry delivery after a detached flush. A forcibly terminated process may
never reach the drain callback. In-process SDK calls do not emit a process-total
receipt: their host owns the lifetime. `--profile` after the `--` positional
terminator does not enable the receipt.

The real-process regression compares the reported total against external wall
time across query, mutation, configuration, schema, health, discovery, and
refusal paths. It permits parent/teardown overhead of the greater of 250 ms or
25% of external wall time, and no more than 5 ms of clock rounding above it.
This is an instrument agreement tolerance, not a performance budget. Existing
transport/scale gates retain external end-to-end process wall time and their
unchanged stricter regression budgets; never gate invocation latency on handler
`took_ms`.
