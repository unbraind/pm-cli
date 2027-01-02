# SDK context coordination primitives

Trackers: [pm-e200](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-e200.toon), [pm-ez1dfg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ez1dfg.toon), [pm-4ri6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-4ri6.toon), [pm-hcrmye](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hcrmye.toon), [pm-gh1485](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1485.toon), and [pm-xj80p9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xj80p9.toon).

Tracker records live in the repository and are excluded from the npm package.

`pm` treats project management as context management. These primitives let an
agent learn what changed, avoid creating redundant work, and keep that work
bounded at scale without shelling out from an SDK host.

## Agent quick context

- Use `pm events` for cross-process mutation facts instead of repeatedly
  requesting whole-workspace context.
- Persist the returned cursor and resume with `--since`; cursors are bound to
  their filters and cannot be reused for a different query accidentally.
- Duplicate governance is disabled by the minimal preset, advisory by default,
  and strict under the strict preset. Configure `advisory` to report likely
  matches or `strict` to require an explicit `--allow-duplicate` bypass.
- Authoritative TOON item documents and JSONL history remain the source of
  truth. SQLite indexes are rebuildable projections.

## Durable mutation events

Integrity contracts: [pm-gh1593](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1593.toon).

Read committed history facts as newline-delimited JSON:

```bash
pm events --type create --author agent-a --limit 100
pm events --since <cursor> --item pm-abcd
pm events --since <cursor> --follow --interval-ms 250
pm events --cursor-mode row --since <cursor>
```

By default, event rows carry `item_id`, `version`, `ts`, `author`, `type`, and
`patch_count`, followed by one `pm.stream.trailer` record with `count`,
`has_more`, `next_cursor`, `source`, and `integrity`. Persist the trailer cursor only after
the batch is durable. A crash before cursor persistence can replay the last
batch repeatedly, including across multiple crashes. Consumers must process
idempotently or deduplicate replays. `--cursor-mode row` preserves the previous
shape with one `cursor` per event and no trailer for consumers that checkpoint
every row. Already issued version-1 cursors remain accepted by `--since`.

Every SDK page declares `integrity: "unverified"` by default. Full-file content
matching prevents a stale cache from hiding same-length edits to any record,
including an earlier record when the final record is unchanged. This freshness
check alone does not verify the chain.
The public `readHistorySnapshot` result retains `raw_bytes` alongside decoded
`raw` and `entries`. Content receipts use those original bytes, including when
UTF-8 decoding replaces an invalid byte; parsing behavior remains unchanged.

Use `listMutationEvents({ item: "pm-abcd", verify: true })` or
`pm events --item pm-abcd --verify --json` before acting on verified events.
The SDK reads authoritative bytes and verifies each complete selected stream
before applying operation, author, timestamp, cursor, or row-limit filters.
Selected-record failures are detected even outside the returned page. JSON
parsing failures from `readHistorySnapshot` report `history_json_invalid`, and a
line that is valid JSON but not an object reports `history_record_invalid`;
chain-verification failures report `event_history_integrity_failed` with
history-inspection recovery. Follow the returned typed recovery guidance. Select
`item` to bound verification cost and exclude unrelated streams. With no item
filter, all available item and workspace streams are checked. Successful pages
return `integrity: "verified"`, `verified_streams`, and
`source: "authoritative_history"`; this proves the recorded chain, not agreement
with the current materialized item or an external author signature. Empty
selections report zero verified streams. Every verified page also names the
state it certifies in `verified_state`, a digest of the selected streams and
their exact bytes. Pages with the same value certify the same state, so a reader
that follows the cursor compares it once per page. Another value means that
history was added, rewritten or removed in between; start again when all pages
have to describe one state.

A verified call reads and hashes every selected stream. The first call of a
process also verifies every selected chain, which is by far the larger part;
a later one verifies only streams whose bytes changed since this process
verified them, so an unchanged journal is verified once however many pages it is
read in. The evidence never leaves the process: each `pm events --verify` command
verifies everything it selects
([pm-gh1894](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1894.toon)).
Pass `full: true, recorded: true` to receive entries exactly as recorded without
that verification, for example to check them with `verifyHistoryEntries`. A full
read with neither option normalizes the timestamp in each `entry` to UTC, which
changes the hash of an entry recorded with another offset. The `ts` of the event
row beside it is always UTC. Subscriptions verify each yielded
batch with the same options. MCP `pm_events` accepts `verify: true` too.
Both strict reads and the authoritative fallback preserve typed history refusals
and report other host read failures as `event_index_unavailable`. Cache receipts
and ordered rows are published together, including across concurrent reads.
Batch-mode NDJSON trailers retain the integrity receipt; compatibility row mode
has no trailer, so use JSON or batch mode when persisting page receipts.

Cursor ordering uses recorded timestamps, stream ids, and offsets.
Events of the same instant are ordered by the bytes of their stream ids, whether
a page is verified, recorded, read from the index or from the files, so each page
continues any other. These cursors have version 2. Earlier releases ordered some
pages by the language of the host, so they refuse such a cursor with
`event_cursor_query_mismatch` instead of skipping an event. Their own version-1
cursors remain accepted, but do not say which events of their instant were read.
The pages after one go through the events that other streams have at that
instant, so an event of that instant, the one the cursor names included, may
come once more. None is skipped, and events of any later instant come once.
A fact committed later with an older timestamp falls before an advanced cursor.
Clock-independent ordering and late-commit recovery remain tracked by
[pm-10l1vm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-10l1vm.toon). Hosts needing complete concurrent
observation can retain a fixed lower boundary and deduplicate snapshots by
`item_id` and `version` while work is being committed.

Runtimes exposing `node:sqlite` use the rebuildable SQLite event projection.
Runtimes without it transparently scan the authoritative history
streams with the same ordering, filters, pagination, and cursor contract; pages
identify that path with `source: "authoritative_history"`.
Writers without SQLite use the same pending and committed invalidation protocol,
so a later Node writer cannot certify a cache that omitted their facts.
Incremental writes also verify the previous full-content receipt before advancing it,
so merged history cannot be hidden by a later append. Upgraded runtimes rebuild
legacy projections that could contain omitted facts with apparently current
receipts; authoritative history does not require a format migration.

Index readers take a synchronous SQLite read transaction containing both event
rows and their full-stream SHA-256 content receipts, then close the database before checking
authoritative files. They acquire neither history-index writer lock. File
identity and write timestamps, complete authoritative content digests, and pending or
committed invalidations must still match before a snapshot is returned. A
concurrent change refuses the optional snapshot; it cannot certify older rows
using a newer size receipt.

Incremental projection writes also use a zero SQLite busy timeout. Native
reader or writer contention falls back to the authoritative append and
invalidation protocol instead of spending a separate SQLite wait budget.
An unexpired, token-owned append lease marks ordinary incremental work as
active until its commit or invalidation completes. Native contention retains
the cache file and a committed contention marker; a zero-wait native probe
distinguishes an ongoing contender from settled damage before requesting repair.

Authoritative writers fail fast when an active owner holds the projection writer
lock, including when a full repair owns it. They publish an invalidation instead.
Stale-owner recovery follows the built-in lock policy. A repair
refuses publication if those markers changed during its scan. Full projection
construction yields between batches, and marker cleanup occurs outside the
short invalidation publication lock.
After a refused full publication or failed repair, a best effort per-tracker runtime receipt
defers automatic repair for five seconds. Busy periods therefore do not restart
a complete SQLite build on every read. Pages and recency reads continue using
authoritative history; after the cooldown, a later read can repair during a
quiet interval. This backoff bounds repair frequency, not index availability
during continuous writes.

Transient generation changes and SQLite contention use authoritative fallback
directly. Missing, incompatible, or damaged projections receive one optional
repair attempt without waiting for either projection lock. Repair failure or
invalidation after rebuilding
falls back to authoritative JSONL with the same filters and cursor format.
Pages may change `source` between calls. A fallback still reports malformed or
inaccessible authoritative history as an error. A successful repair may scan
the workspace; this protocol bounds lock waiting, not total execution time.

`--full` also includes the complete authoritative history entry.
`--type`, `--author`, and `--item` accept repeatable or comma-separated values.
`--since` accepts either a cursor or an ISO timestamp. The CLI emits only event
rows and the typed terminal record, so consumers can distinguish data from
recovery metadata without relying on position alone. Under `--follow`, every
non-empty page ends at the same batch boundary and an empty boundary is emitted
as an idle heartbeat.

The public SDK provides bounded pages and an abortable async iterator:

```ts
import {
  listMutationEvents,
  subscribeMutationEventBatches,
  subscribeMutationEvents,
} from "@unbrained/pm-cli/sdk";

const eventTypes = ["create", "update"] as const;
let cursor: string | undefined;
let hasMore = true;
while (hasMore) {
  const page = await listMutationEvents({
    pmRoot,
    type: eventTypes,
    limit: 100,
    ...(cursor === undefined ? {} : { since: cursor }),
  });
  await consumeBatch(page.events);
  await persistCursor(page.next_cursor);
  cursor = page.next_cursor;
  hasMore = page.has_more;
}

const controller = new AbortController();
for await (const batch of subscribeMutationEventBatches({
  pmRoot,
  type: eventTypes,
  ...(cursor === undefined ? {} : { since: cursor }),
  signal: controller.signal,
})) {
  await consumeBatch(batch.events);
  await persistCursor(batch.next_cursor);
}
```

`subscribeMutationEvents` remains the per-event compatibility iterator and
defaults to row cursors. `subscribeMutationEventBatches` is the token-efficient
coordination primitive; it exposes the same boundaries used by the CLI.

The `pm_events` MCP tool exposes the same bounded page contract. Consumers such
as notification packages can store `next_cursor`, catch up after a restart,
then follow without requiring a daemon. A pm-slack migration can replace
workspace polling with this SDK iterator while keeping delivery state in the
package.

The derived event index orders every history stream by timestamp, stream id,
and stream offset. Appends update it incrementally; audited history rewrites
invalidate it; a missing or stale index rebuilds from JSONL. Cursor fingerprints
include the filters, preventing silent skips when a caller changes scope.

## Similarity and duplicate governance

Package authors can query the same scorer used by create/copy and the bundled
governance audit:

```ts
import { findSimilarItems, scoreItemSimilarity } from "@unbrained/pm-cli/sdk";

const score = scoreItemSimilarity("Fix OAuth refresh", "Fix oauth refresh");
const matches = await findSimilarItems(
  { title: "Fix OAuth refresh", excludeIds: ["pm-source"] },
  { pmRoot, threshold: 0.8, limit: 3 },
);
```

`findSimilarItems` returns deterministic ranked records with id, title, status,
and score evidence. A warm metadata query index uses bounded SQLite FTS
candidates. Explicit SDK queries can fall back to authoritative metadata when
that projection is unavailable. Exact normalized titles and matching issue
codes receive stable high-confidence scores; other lexical matches use token
overlap. `pm-governance-audit` imports these same pure runtime exports, so
create-time and post-hoc duplicate detection cannot drift.

Configure create/copy behavior with discoverable scalar settings:

```bash
pm config project set governance-duplicate-detection-mode advisory
pm config project set governance-duplicate-detection-threshold 0.8
pm config project set governance-duplicate-detection-limit 3
```

Modes:

- `off`: no create-path query; this is the minimal preset behavior.
- `advisory`: create/copy succeeds and reports the top matches in warnings and
  the structured `similarity_advisory` result.
- `strict`: a threshold match rejects the mutation unless the caller supplies
  `--allow-duplicate` (or `allowDuplicate: true` through SDK/MCP).

The strict governance preset enables strict duplicate detection. The bypass is
deliberate and visible at the mutation boundary; it does not claim
transactional content uniqueness, so post-hoc dedupe remains useful for truly
simultaneous creates.

The documented config spelling is kebab-case. Underscore spellings remain
accepted aliases for existing automation.

## Scale contract

The mixed-reader acceptance used 100 fixed-boundary snapshot observers,
five SDK writer lanes, and five CLI writer lanes, with five updates per lane.
Both separate traced and untraced cohorts passed 5,000 unique observations,
duplicate-free pages, strict history integrity, and a 2,000 ms first-observation
ceiling. These are bounded host measurements recorded in
[pm-gh1485](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1485.toon).

The native regression suspends filesystem validation and requires an
authoritative writer to finish before that reader resumes. Run it with:

```bash
node scripts/run-tests.mjs test -- tests/unit/core/history/event-index-snapshots.spec.ts
```

Event catch-up reads from a persistent ordered projection and follows only new
rows. Each page compares that projection with the histories. A history is hashed
when it changed since its digest was last taken, also by hand and also when its
size stays the same. The digests are kept in the process. A read of all histories
stores them for the next one in `runtime/history-stream-digests.json`, once it
hashed 4 MiB and unless it writes no cache, under the stat signature, the two-second
margin and the trust rules of the stream summary. On 3,700 histories of 152 MB a
page takes 0.1 CPU seconds instead of 0.9
([pm-gh1967](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1967.toon)).
`verify: true` still reads every byte for each page. Similarity governance is zero-cost when off and index-bounded when
enabled on an indexed workspace. Production bundles are syntax-, whitespace-,
and identifier-minified, and command-family registration loads only the create
surface for a cold `pm create`.

The fixed 10,000-item latency, RSS, correctness, and token budgets remain
unchanged. See [Performance and scale](https://github.com/unbraind/pm-cli/blob/main/docs/PERFORMANCE.md) (repository-only, excluded from npm) for the reproducible
gate; never relax a budget to accommodate a new context primitive.

## Contract discovery

Do not copy flag or tool schemas into package code:

```bash
pm events --help --json
pm contracts --command events --flags-only --json
pm contracts --runtime-only --json
```

The main SDK barrel is the high-level application surface. Package adapters
that need dependency-light host primitives can import
`@unbrained/pm-cli/sdk/runtime`; the similarity scoring exports are available
there without importing the tracker query implementation.
