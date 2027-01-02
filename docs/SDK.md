# SDK

The supported programmatic surface is `@unbrained/pm-cli/sdk`.

API reference consolidation is tracked by
[pm-4g4qv0](../.agents/pm/tasks/pm-4g4qv0.toon).

Current SDK initialization and migration additions are tracked by
[pm-1w3ljt](../.agents/pm/issues/pm-1w3ljt.toon) and
[pm-s79kel](../.agents/pm/issues/pm-s79kel.toon). Tiered entrypoints and the
public-surface compatibility gate are tracked by
[pm-38bskj](../.agents/pm/tasks/pm-38bskj.toon) and
[pm-e6tm5c](../.agents/pm/tasks/pm-e6tm5c.toon). Aggregate completeness,
published surface data, embedded concurrency, and duplicate discovery are
tracked by [pm-obbh43](../.agents/pm/issues/pm-obbh43.toon),
[pm-lnswp0](../.agents/pm/issues/pm-lnswp0.toon),
[pm-zpoyg9](../.agents/pm/issues/pm-zpoyg9.toon), and
[pm-n13lzc](../.agents/pm/issues/pm-n13lzc.toon). Public package-runtime
imports, list projection contracts, merge-fence schema scope, and linked-test
source coordinates are tracked by
[pm-w7mqzt](../.agents/pm/features/pm-w7mqzt.toon),
[pm-pjnu91](../.agents/pm/issues/pm-pjnu91.toon),
[pm-mkzw1x](../.agents/pm/issues/pm-mkzw1x.toon), and
[pm-uawujr](../.agents/pm/issues/pm-uawujr.toon). Lean read envelopes,
service-override compatibility, and mutation-aware drift-cache invalidation are
tracked by [pm-oi4zs3](../.agents/pm/issues/pm-oi4zs3.toon),
[pm-u2tqn6](../.agents/pm/issues/pm-u2tqn6.toon), and
[pm-ajaskl](../.agents/pm/issues/pm-ajaskl.toon). Fresh-clone directory
semantics are tracked by [pm-xyuhh7](../.agents/pm/issues/pm-xyuhh7.toon) and
[pm-0k4o8t](../.agents/pm/issues/pm-0k4o8t.toon). Reproducible recipes and
content-addressed snapshots are tracked by
[pm-rbcvt2](../.agents/pm/features/pm-rbcvt2.toon) and
[pm-dkrmzv](../.agents/pm/features/pm-dkrmzv.toon); see
[Reproducible Workspaces and Snapshots](REPRODUCIBLE_WORKSPACES.md).

Extension migration receipts, install-source identity, and scoped preflight
ownership are tracked by [pm-ig5cfe](../.agents/pm/issues/pm-ig5cfe.toon),
[pm-495lkc](../.agents/pm/issues/pm-495lkc.toon), and
[pm-miy5k6](../.agents/pm/issues/pm-miy5k6.toon).

Shared item addressing, lossless recovery, explicit-empty create policy,
semantic command discovery, and append-stable linked tests are tracked by
[pm-mkinft](../.agents/pm/issues/pm-mkinft.toon),
[pm-p316vn](../.agents/pm/issues/pm-p316vn.toon),
[pm-st7wgu](../.agents/pm/issues/pm-st7wgu.toon),
[pm-g543](../.agents/pm/issues/pm-g543.toon), and
[pm-x2vx](../.agents/pm/issues/pm-x2vx.toon).
The supported CLI entrypoint boundary, truthful context-intent receipts, and
first-class recurrence relationships are tracked by
[pm-rf120g](../.agents/pm/tasks/pm-rf120g.toon),
[pm-3crymx](../.agents/pm/issues/pm-3crymx.toon), and
[pm-ouyq3n](../.agents/pm/issues/pm-ouyq3n.toon).
Fail-closed whole-corpus reads and package-catalog output controls are tracked by
[pm-y4aaol](../.agents/pm/issues/pm-y4aaol.toon) and
[pm-2firut](../.agents/pm/issues/pm-2firut.toon).
Positional command signatures, action-scoped discovery, and MCP/CLI option
parity are tracked by [pm-ya7x55](../.agents/pm/tasks/pm-ya7x55.toon),
[pm-2tan](../.agents/pm/issues/pm-2tan.toon), and
[pm-y0htkd](../.agents/pm/issues/pm-y0htkd.toon).
Terminal recurrence and executable recovery are tracked by
[pm-83cz0o](../.agents/pm/features/pm-83cz0o.toon),
[pm-qljv](../.agents/pm/issues/pm-qljv.toon), and
[pm-surv](../.agents/pm/issues/pm-surv.toon); see
[Recurrence and Executable Recovery Contracts](RECURRENCE_RECOVERY_CONTRACTS.md).

Linked-resource argument recovery and assignment-only test admission are tracked
by [pm-t2dqzijokl31](../.agents/pm/issues/pm-t2dqzijokl31.toon) and
[pm-gh1555](../.agents/pm/issues/pm-gh1555.toon).

Use it for extension authoring, package authoring, command/action contract discovery, and deterministic app or CI automation. Do not import private `src/core/...` modules from external integrations or packages.

MCP hosts can build on the public stateless protocol, MRTR, cache/schema, and
durable task primitives described in
[MCP Interaction and Task SDK](SDK_MCP_INTERACTIONS.md). Those contracts are
owned by [pm-rz9gep](../.agents/pm/features/pm-rz9gep.toon),
[pm-rzs24j](../.agents/pm/features/pm-rzs24j.toon), and
[pm-hv1x1x](../.agents/pm/features/pm-hv1x1x.toon).

## Install

```bash
npm install @unbrained/pm-cli
```

The SDK ships inside the CLI package. There is no separate
`@unbrained/pm-sdk` package; package authors should depend on
`@unbrained/pm-cli` and import the public subpaths below.

The shipped declarations reference Node globals and `node:*` modules. TypeScript
consumers must declare `@types/node` as a development dependency matching their
supported Node major. The package declares the bounded optional peer
`^22 || ^24 || ^26`; CLI-only installs do not require type packages.
Use `"moduleResolution": "node16"`, `"nodenext"`, or `"bundler"` so the
`exports`-mapped `./sdk` types resolve.

```bash
npm install --save-dev typescript @types/node@26
```

## Import Surfaces

```ts
import { defineExtension } from "@unbrained/pm-cli/sdk";
```

Choose the narrowest stable entrypoint that owns the capability you need. This
keeps package startup and memory proportional to its purpose while the aggregate
barrel remains source-compatible:

| Package export                              | Intended capability family                                                 |
| ------------------------------------------- | -------------------------------------------------------------------------- |
| `@unbrained/pm-cli/sdk/authoring`           | Extension blueprints, builders, manifests, and package-author helpers      |
| `@unbrained/pm-cli/sdk/contracts`           | Static CLI command/action contracts and expected-error protocol            |
| `@unbrained/pm-cli/sdk/core`                | Broad item, schema, profile, transaction, and runtime primitives           |
| `@unbrained/pm-cli/sdk/governance`          | Validation, health, garbage collection, and transaction cleanup            |
| `@unbrained/pm-cli/sdk/graph`               | Relationship stores, graph assembly, traversal, analytics, and remediation |
| `@unbrained/pm-cli/sdk/merge`               | VCS-neutral tracker merge contracts                                        |
| `@unbrained/pm-cli/sdk/query`               | List/search engines, filtering, pagination, and query rendering            |
| `@unbrained/pm-cli/sdk/runtime`             | Embedded command execution and package runtime helpers                     |
| `@unbrained/pm-cli/sdk/testing`             | Package and extension assertion/invocation helpers                         |
| `@unbrained/pm-cli/sdk/public-surface.json` | Published machine-readable SDK compatibility snapshot                      |
| `@unbrained/pm-cli/sdk`                     | Compatibility aggregate containing every supported SDK export              |

`@unbrained/pm-cli/cli` is the supported embeddable CLI entrypoint and exports
only `runPmCli`. Repository tests import their internal seams from source; those
helpers are not package API. The surface snapshot records the subpath under the
`executable_entry` classification, so any future exposure is a classified
surface change. The bare
`@unbrained/pm-cli` root export is recorded as an `aggregate_alias` of
`@unbrained/pm-cli/sdk`: its symbols are not duplicated, but a retarget of its
declaration path is a snapshot change. The committed
[entrypoint import-cost table](https://github.com/unbraind/pm-cli/blob/main/docs/performance/sdk-entrypoint-import-costs.md) (repository-only, excluded from npm)
records fresh-process latency, RSS, and reduction versus the aggregate barrel.
Every narrow entrypoint is bundled and type-tested independently.

Package runtime modules use ordinary static ESM imports from these public
entrypoints. They do not locate copied source files through
`PM_CLI_PACKAGE_ROOT`, generate loader shims, or dynamically import host
internals. The package installer provides the host SDK link for copied
extensions, so the same source works from npm, GitHub, a bundled package, or a
local directory.

List consumers can inspect `LIST_COMMAND_DEFAULT_PROJECTIONS` instead of
copying command-specific defaults. Every compact or field-projected list result
now echoes the applied `projection`; `brief` remains distinct from `compact`,
and `DEFAULT_COMPACT_LIST_FIELDS` / `BRIEF_LIST_FIELDS` provide the canonical
field sets. `pm contracts --command list --flags-only --json` includes the
same per-command projection surface.

### Public-surface compatibility

[`sdk/public-surface.json`](../sdk/public-surface.json)
is the semantic public API snapshot for every supported SDK entrypoint. It
records exported names, declaration kinds, normalized signatures and type
parameters, support classification, and stable SDK error codes. Run:

```bash
pnpm sdk:surface:check
```

The gate classifies new exports as additive, declaration-kind-preserving
signature evolution as compatible only when the semantic signature is
unchanged, and removals or signature changes as breaking. Intentional additive
changes use `pnpm sdk:surface:update`. An intentional breaking change must use
`pnpm sdk:surface:update -- --acknowledge-breaking "<release rationale>"`;
the reason, affected surface, package version, and date remain reviewable in the
snapshot. Breaking SDK changes require a date-based release and matching
package compatibility bounds or migration guidance. Never refresh the snapshot
merely to silence an unexplained diff.

The mutation-admission update adds optional `changed?: false` to
`PmCliErrorContext`. The conservative signature gate records this interface
addition with a breaking acknowledgement; existing context objects and error
codes remain valid. Consumers need no data migration or new dependency bounds.
When adopting this update, read `error.context?.changed === false` as proof of a
preflight refusal. An absent property gives no guarantee about writes; do not
coerce it to `false` or treat an executed failure as safe to retry. Consumers
that enumerate error keys should accept the additional optional property.

The telemetry consent update (pm-gh1660) records two conservative breaking
acknowledgements. `WriteSettingsOptions` gains optional `omitSections` and
`skipIfStored`; existing calls compile and behave unchanged. `ConfigResult.values`
becomes `Partial`, because project-scope `list` and `export` omit the global-only
`telemetry_tracking` key: treat that key as possibly absent, and read consent
from a global-scope export. No data migration or new dependency bounds are needed.

The collection-mutation receipt update (pm-gh1700) records a breaking
acknowledgement for `runTest`, `runFiles`, `runDocs` and their option and result
types. A write (`add`, `addJson`, `addGlob`, `remove`, `removeIndex`, `migrate`,
or a linked-test edit) now returns only the entries it added or rewrote:
`count` equals the entries returned, `total_count` the entries stored, and
`mutation_receipt` (`changed_count`, `removed_count`, `full_history_included`)
plus the annotation-style `omission_receipt` describe the rest. Pass
`fullHistory: true` (CLI `--full-history`, MCP `full`) to receive the whole
collection after a write, or read it with a call that has no mutation options;
list reads are unchanged. `TestResult.failure_categories` is present only when
the call ran linked tests, so read it as `result.failure_categories?.timeout`.
The implicit post-write path validation covers the returned entries, while
`validatePaths: true` still checks every stored path. No data migration or new
dependency bounds are needed: on 2026-11-11 the released pm-vcs and pm-web read
stored lists only from list calls. `projectLinkedCollectionMutation` and
`writtenLinkedEntries` are exported so a package can bound its own collection
writes the same way.

The note-conflict and post-commit attribution update (GH-1716, GH-1706) records
a breaking acknowledgement for `FilesCommandOptions`, `DocsCommandOptions`,
`LinkedCollectionMutationReceipt`, `projectLinkedCollectionMutation` and
`ClaimResult`; every change is an optional member. One behaviour changes: a
`runFiles` or `runDocs` add on a link stored with a different note now refuses
with `linked_artifact_note_conflict` instead of overwriting the note. Pass
`noteConflict: "replace"` to keep the earlier overwrite, or `"append"` to join
the notes; an identical or note-less repeat is unchanged. Files and docs write
receipts add `mutation_receipt.link_outcomes`, and `ClaimResult` may carry
`suggestions` beside a post-commit attribution warning. `reviseLinkedNote` and
`LINKED_ARTIFACT_NOTE_CONFLICT_MODES` are exported so a package that writes
links applies the same policy. No data migration or new dependency bounds are
needed.

The waiver notice update (pm-xcndcu) records a breaking acknowledgement for
`BoundaryFixtureRegistry`, `BoundaryFixtureReport`, `DefectRecurrencePolicy`
and `DefectGateEvidenceReport`. Both inputs gain an optional whole-day
`waiver_notice_days` (0 to 366, absent means 0), and both reports gain a
required `waiver_notices` array of live waivers expiring inside that window.
Notices never change `ok`, so existing readers and gates behave unchanged; code
that constructs either report, such as a test double, must add
`waiver_notices: []`. An expired gate-evidence finding's `detail` now names the
recorded expiry. No data migration or new dependency bounds are needed.
`isWaiverNoticeDays`, `waiverNoticeFor` and `sortWaiverNotices` are exported so
a package can apply the same notice window to its own waivers.

Validation refusals for item status and priority carry producer-owned
`code: "invalid_argument_value"` and `context.field`, `context.value` and
`context.allowed`. The allowed spellings come from the active status schema or
priority domain; values are represented as strings, including numeric priority
input. Missing-item lookups carry `code: "item_not_found"` and `context.id`.
These are the same codes as the corresponding CLI envelopes. SDK status
messages name `status` rather than a CLI flag, and callers can handle these
refusals through `isPmCliExpectedError` without parsing the message. Existing
document-parse and ownership diagnostics retain their separate codes.

`resolvePmCommandScopeArgs({ path, noExtensions }, cwd?)` builds portable
tracker and extension arguments for package-authored guidance. It preserves an
explicit path's spelling, omits the implicit cwd tracker, and expresses a
different environment-selected tracker relative to the invocation directory.
An environment-selected root-layout tracker at that directory is rendered as
`--pm-path .` when a nested default tracker also exists.
Completion corrections, missing close-evidence updates and lifecycle-verb
examples share this formatter. SDK dispatch preserves the original scope before
resolving storage paths, so copied commands retain relative selection and
`--no-extensions` without adding a redundant absolute host path.

`pmRoot` of `PmClient`, `path` of an SDK or MCP call, `--pm-path` and `PM_PATH`
select the same tracker for the same value, including a project folder that holds
another tool's `settings.json` ([tracker selection](CONFIGURATION.md)).

JavaScript create/update callers must also remove misspelled keys and move
mutation fields into `options` on generic `run` calls: these requests now fail
instead of silently dropping fields. See [Robust Automation Pattern](#robust-automation-pattern)
for supported aliases and runtime schema discovery.

The snapshot also records an aggregate-completeness census. Every public symbol
from every non-testing SDK subpath must be available from
`@unbrained/pm-cli/sdk`; deliberate test-only exclusions require a named reason.
Consumers and release tooling can read the exact shipped artifact from
`@unbrained/pm-cli/sdk/public-surface.json` without locating repository files.

The snapshot also records a signature-type census
(`signature_type_reachability`). Every package type named by an exported
function's parameters, return type, or type-parameter constraints must be
importable from the same entrypoint, so `import type { ProjectedGraphResult }
from "@unbrained/pm-cli/sdk/graph"` works beside `runGraph` instead of forcing
`Awaited<ReturnType<typeof runGraph>>`. Identity is by declaration, so a
same-named but different type does not count. `pnpm sdk:surface:check` refuses
a gap and names the type, where it is declared, and the functions that name it
([pm-gh1667](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1667.toon),
tracker record excluded from npm). The merge receipt's `conflict_resolution`
field is typed by the exported `ItemScalarConflictResolution`.

The denominator is the package export map itself, not a list inside the
generator. Every `exports` entry that declares a `types` path must carry a
classification, and `pnpm sdk:surface:check` refuses to run while any published
code export is unclassified — so adding a public entrypoint cannot ship it
ungoverned.

## Public Exports

The published [SDK surface snapshot](../sdk/public-surface.json) records every
export, subpath, signature and support classification. Import its installed copy
from `@unbrained/pm-cli/sdk/public-surface.json` when building discovery or
compatibility tooling. It is generated from the package export map and checked
against declarations; consumers do not need a second manually maintained list
of symbols. Start with `PmClient` for typed actions, then choose a narrow
entrypoint from [Import Surfaces](#import-surfaces) for direct primitives.

Use these focused guides to choose the primitive and understand its policy:

| Capability | Reference |
| --- | --- |
| Item lifecycle, schema, profiles and initialization | [Customization primitives](SDK_CUSTOMIZATION_PRIMITIVES.md), [Lifecycle](SDK_LIFECYCLE.md) |
| History, whole-item input, transactions and previews | [Audited mutations](SDK_AUDITED_MUTATIONS.md), [Atomic transactions](#atomic-workspace-transactions), [Schema evolution](#schema-evolution-and-workspace-history) |
| Context ranking, packing, memory and evaluation | [Context relevance](#context-relevance-and-evaluation), [Context coordination](SDK_CONTEXT_COORDINATION.md) |
| Annotations, linked files/docs and dependencies | [Linked resources](#linked-resources-and-dependency-governance), [Evidence contracts](SDK_CONTEXT_EVIDENCE_CONTRACTS.md) |
| Relationships, graph queries, adapters and federation | [Relationship graph](RELATIONSHIP_GRAPH.md) |
| Merge drivers and immutable history convergence | [Merge safety](MERGE_SAFETY.md) |
| Execution, diagnostics and linked tests | [Execution](#execution-and-diagnostics), [Linked-test edits](LINKED_TEST_EDITS.md) |
| Plans and materialization | [Plan workflows](#plan-workflows) |
| Extension builders and declarative packages | [Authoring builders](#authoring-builders), [Declarative authoring](#declarative-authoring) |
| Package installation, activation and upgrade | [Extensions](EXTENSIONS.md), [Runtime boundaries](SDK_RUNTIME_BOUNDARIES.md) |
| Flags, output budgets and deterministic refusals | [Flag contracts](#flag-contracts), [Output budgets](#agent-output-budgets-and-discovery), [Expected errors](#expected-cli-errors) |
| Package and extension assertions | [Testing helpers](#testing-helpers) |

`PmClient.run` is the wide action adapter; typed convenience methods retain their
exact option contracts. Runtime custom fields use repeatable `field` assignments.
New symbols require classified surface evidence, and exhaustive consumers must
follow the migration guidance for changed unions or error codes. The shared
[primitive inventory](SDK_PRIMITIVE_INVENTORY.md) records CLI/MCP ownership:
presentation modules import the SDK and have zero private-core edges.

Bulk recovery is tracked by [pm-gh1563](../.agents/pm/issues/pm-gh1563.toon)
and [pm-gh1564](../.agents/pm/issues/pm-gh1564.toon). `PmUpdateManyActionOptions`
and `PmCloseManyActionOptions` accept `rollback: "checkpoint-id"`; boolean
values are refused before dispatch. The shared SDK inverse writer verifies
attributed history and current field postimages under the item lock, preserving
unrelated peer context. Rollback rows can now be `skipped` when no committed
effect remains. Exhaustive consumers should handle that additional row state.
See [bulk operations](COMMANDS.md#bulk-operations) for conflict, collection,
legacy-checkpoint and ownership semantics.

### Lock ownership and recovery

Use the public `acquireLock` primitive when a package must serialize its own
state changes. Always await its release in `finally`:

```ts
import { acquireLock } from "@unbrained/pm-cli/sdk";

async function writePackageState(pmRoot: string, write: () => Promise<void>) {
  const release = await acquireLock(pmRoot, "example.state", 3600, "example-package", false, true, 30_000);
  try {
    await write();
  } finally {
    await release();
  }
}
```

The built-in provider automatically recovers a provably dead original Linux
owner before TTL, including an owner killed inside its commit fence. Recovery
retains the gate generation as evidence so concurrent recoverers cannot
remove its replacement, including recovery after the age grace when a dead PID
or verified PID reuse establishes abandonment. A readable gate with a live PID
and unavailable start identity is retained regardless of age. An unreadable
gate owner is also retained; age and failed reads do not prove abandonment.
Recorded host coordinates must be verified; a local PID comparison cannot
authorize recovery of foreign or unverifiable host evidence.
Acquisition, commit-gate and release wait budgets use
a monotonic clock; wall-clock adjustments do not extend those budgets.
Unknown owners retain the existing lease policy. Conflicts
expose the lock identity, observed process state, `waited_ms`, observed
`owner_handoffs` and wait advice through `PmCliError.context`. The wait budget
is a fixed total by default. Pass `{ waitPolicy: "progress" }` in the options
object to treat it as a no-progress window instead: each observed owner handoff
restarts it, so a queue of live writers drains while a stalled owner still
refuses after the budget. Without an explicit `maxWaitMs` such a wait is capped
at 120 seconds (or the budget, when larger). Item mutations, restore and the
hierarchy lock use the progress policy. Force does not bypass an unexpired lock whose owner is
alive or unverifiable. TTL expiry permits removal regardless of owner liveness.
The TTL that counts is the one the caller passes. With `{ respectOwner: "lease" }`
a caller also waits for the TTL the owner recorded, where that is longer, and with
`{ respectOwner: true }` for as long as the owner is known to run.

An expired holder can keep running, so fence the protected write with
`acquireLockLease`. With the built-in lock provider, `fence(commit)` runs
`commit` only while this lease still owns its lock generation; after a TTL or
forced takeover it refuses with `lock_lost` (exit 4, `context.lease` and
`context.current_owner`) and never runs `commit`. Takeover and fencing share one
per-lock gate, so a takeover cannot interleave with a fenced commit. When an
extension `lock_acquire` override handles the acquisition, the extension owns
the lock lifecycle and `fence(commit)` runs `commit` unfenced: such a provider
must itself exclude or fence concurrent commits, or perform an atomic
compare-and-write at the storage boundary. A revision check made before the
write is not a substitute, because another writer can commit between the check
and the write. `mutateItem` and `deleteItem` additionally refuse with
`stale_revision` when the stored item bytes changed after the locked read; that
narrows, but does not close, the window for an unfenced override-held lock. `restore` fences its write with the lease
(`lock_lost`) and re-verifies item and history under its lock, refusing with its
own "changed while waiting for lock" conflict rather than `stale_revision`:

```ts
import { acquireLockLease } from "@unbrained/pm-cli/sdk";

const lease = await acquireLockLease(pmRoot, "example.state", 3600, "example-package", false, true, 30_000);
try {
  const next = await computeNextState(); // may outlive the TTL
  await lease.fence(() => writeState(next)); // refuses instead of overwriting a newer owner
} finally {
  await lease.release();
}
```

Locks are confined to the tracker
([pm-gh1647](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1647.toon),
a repository-only tracker record excluded from npm). The built-in provider
never follows a symlink below the tracker root. If `locks/` or any other
component between the tracker root and the lock entry is a symlink or not a
directory, or the lock entry itself is a symlink, `acquireLock` and
`acquireLockLease` refuse with `lock_path_unsafe` (exit 4). A regular-file lock
entry is a peer's lock, not a refusal. The refusal carries `context.reason`
(`lock_directory_symlink`, `lock_directory_not_directory`,
`lock_entry_symlink` or `lock_path_outside_tracker`), the tracker-relative
`context.lock_component`, and `context.required` recovery text for that reason.
For these four reasons nothing is created outside the tracker and no cleanup
gate remains.

Later steps are bound to the directory that check verified
([pm-jd2zim](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jd2zim.toon),
a repository-only tracker record excluded from npm).
On Linux each acquisition attempt, each `pm gc --scope locks` sweep and each
`pm health` locks scan holds a descriptor on the verified lock directory and
reaches its entries through `/proc/self/fd`. A swap of the path after the check
cannot redirect them. Where no descriptor can be bound, the provider walks the
tracker path again right before each step and refuses if it no longer names the
verified directory. That covers macOS, Windows, Linux without procfs, and a
process whose Node permission model does not allow reading and writing through
`/proc/self/fd`. A swap in the moment between that walk and the step is a
window that pathname access cannot close. When locks live directly in the
tracker root, that root may itself be a symlink, as everywhere else.

| Operation | Linux with procfs | Other hosts |
| --- | --- | --- |
| Create the lock and its cleanup gate | Created through the held descriptor, so a swap cannot move them outside the tracker. | Created by path. The path is walked again before each step of the cleanup gate, before the exclusive create, and before a failed initialization removes its file; the walk-to-step window remains. |
| Prove the new lock is confined | The entry is read through the descriptor. The path must still name the directory, and the new file must have no second link. The path is checked again after the lock is written, and after the `lock:create` hook, before the lease is returned. | The path must still name the directory, the entry must hold the new file, and that file must have no second link. The path is checked again after the lock is written, and after the `lock:create` hook, before the lease is returned. |
| Inspect a peer's lock while waiting | Through the descriptor. | By path, after a walk before the probe and before the read. |
| Read, gate and remove a stale lock while acquiring | Through the descriptor. The path is re-checked before the gate, the read and the unlink. | By path, after a walk before each gate step, the read, the recovery audit and the unlink. |
| `pm gc --scope locks` reads and removals | Through the descriptor. The path is re-checked before each removal. | By path, after a walk before each read, each gate step, the recovery audit and each removal. |
| `pm health` locks scan (read-only) | Reads through the descriptor. | Reads by path, after a walk before each read. |

Below the verified lock directory, pm never follows a symlink. Every lock
entry read (acquisition, release, the commit fence, the sweep and the health
scan) and every cleanup-gate owner read refuses a final symlink with
`O_NOFOLLOW`, and the gate owner is created exclusively. A runtime without
`O_NOFOLLOW` (Windows) reads a symlinked entry's target as before; creating a
symlink there needs a privilege that pm does not use. Each
subdirectory pm works inside, a cleanup gate or `recoveries/`, must be a real
directory right before each step inside it, and a gate being removed must
still be the directory first seen; otherwise that step does not happen. A
symlinked lock entry, which pm never creates, reads as unreadable:
`pm gc --scope locks` retains it with a `lock_unreadable:<file>` warning,
`pm health` counts it in `unreadable_lock_count`, and release treats it as not
owned. A symlinked gate or owner file makes the gate's owner unknown, so it is
never retired, and a symlinked `recoveries/` makes the recovery step fail. The link rule
means a hard link placed at the tracker path, while the create landed
elsewhere, cannot pass as the confined entry. An entry found by name always
has at least one link; a reported count of zero comes only from a filesystem
that does not count links, so it passes rather than ending locking there. While waiting on a
peer's lock, only a missing entry (ENOENT) counts as absent. On Windows, EPERM,
EACCES and EBUSY can mean a released lock is still delete-pending, so these
codes do not end the acquisition at this check. The lock read that follows
counts an entry it cannot read there as held and waits for it with growing pauses, up to the wait
budget; then it refuses with `lock_conflict` and the reason
`lock_info_delete_pending`
([pm-rv1syq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rv1syq.toon),
tracker record excluded from npm). A lock file that is empty or half written can
be one its owner is only now writing. For 10 seconds after its last change it is
held in the same way (reason `lock_info_invalid_json`), also with `force`, and so is
one whose date is ahead of the clock; after
that the stale-lock policy decides, which recovers the file a crash left behind. A
lock file that cannot be read for any other reason, such as its permissions, is
held at any age (reason `lock_info_read_failed`, on Windows
`lock_info_delete_pending` as above), because its owner can still be
running and nothing says how long its lease lasts. An acquisition with force takes
it once it is older than the TTL of the caller, on Windows as well. The refusal
names the file to remove when no pm command is running any more
([pm-w35ygc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-w35ygc.toon),
tracker record excluded from npm). Any other failure to inspect the entry ends the
acquisition with a generic failure rather than waiting on a lock nobody can
read. A step whose
re-check fails refuses with the same `lock_path_unsafe` code and the fifth
reason, `lock_directory_replaced`, with `context.lock_component` naming the
replaced tracker-relative directory. The lease is never returned, and a gc
sweep stops there. The `pm health` locks check reports such a refusal as a
`warn` with `details.scan_failed: true`, and never classifies what a symlinked
`locks/` points at. When the acquisition had already created its lock file, the
refusal identifies it
([GH-1652](https://github.com/unbraind/pm-cli/issues/1652)):
`details.lock_residue.dev` and `details.lock_residue.ino` give the created
file's device and inode as decimal strings, and are always present.
`details.lock_residue.path` gives the file's absolute path in the verified
directory, wherever that directory is now. The path is omitted when the file
was created somewhere else (an unbound create that a swap redirected), when the
verified directory cannot be located (without a descriptor, a moved directory
cannot be found), or when the path's JSON encoding is longer than 1024 bytes
(a control character encodes as six), so the rendered diagnostics always fit
their budget. pm never reads an entry outside the
verified directory to find the file, and never names a peer's lock. The
`details` channel is rendered in `--json`, text and MCP error output, and it is
never sent to telemetry or crash reporting. On Linux the bound create lands in
the verified directory, wherever that directory was moved, so nothing is
created in the swap target.

pm never deletes the residue. Node has no descriptor-relative conditional
unlink, and any check followed by an unlink, even through a bound directory,
could remove a peer's lock that replaced the entry in between. Remove the
residue yourself after checking its device and inode. A cleanup gate created
before a swap can also remain in the displaced directory. `pm gc --scope locks`
refuses to sweep through a symlinked `locks/` directory. The tracker root itself
may be a symlink: confinement is relative to the root you pass.

See
[Configuration](CONFIGURATION.md#common-settings) for host identity, local
recovery audit receipts and `PM_LOCK_WAIT_MS` precedence. Extension lock
providers retain responsibility for their own ownership and recovery policy.

### Process identity and owner liveness

A package that records which process owns something, such as a lease, a worker
or a training run, can later ask whether that process still runs. A PID alone
does not answer that, because the system gives it to another process after the
first one ended ([pm-gh1908](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1908.toon);
tracker record excluded from npm).

```ts
import { captureProcessIdentity, inspectProcessOwner } from "@unbrained/pm-cli/sdk/runtime";

const owner = await captureProcessIdentity();            // this process
await once(child, "spawn");                              // a child that failed to start has no PID
const worker = await captureProcessIdentity(child.pid);  // the child, right after its start
await saveRecord({ owner, worker });                     // plain JSON

const state = await inspectProcessOwner((await readRecord()).owner);
// "alive": keep out. "dead": the resource is free. "unknown": apply your own expiry.
```

| Host    | What an identity holds                                                       | What `inspectProcessOwner` answers |
| ------- | ---------------------------------------------------------------------------- | ---------------------------------- |
| Linux   | PID, `host_identity` (boot, PID and time namespace), `process_start_identity` | `alive`, `dead` or `unknown`       |
| macOS   | PID alone                                                                    | `unknown`                          |
| Windows | PID alone                                                                    | `unknown`                          |

- `dead` needs proof: the boot, PID namespace and time namespace of the capture,
  and a PID that is free or belongs to a process with another start. `alive`
  needs the same PID and start. A process that ended counts as alive until its
  parent has collected its exit status.
- `unknown` covers another host, another boot of the same host, another PID or
  time namespace, a missing or malformed coordinate and a probe the system
  denied. Do not take a resource over at once because of it: that can start a
  second owner. Give the record an expiry its owner renews, as the locks of the
  tracker do with their TTL.
- A sandbox with a PID namespace of its own that still shows the outer `/proc`
  behaves like macOS: that `/proc` numbers other processes, so the identity
  holds the PID alone.
- Neither function reads the clock, so a stepped or corrected system time
  changes no answer.
- `inspectProcessOwner` accepts any value from a stored record and sends no
  signal. `captureProcessIdentity` refuses a PID that is no positive integer
  with a `TypeError`, the `undefined` of a child that failed to start included.
  Only a call without an argument means the own process.

The locks above use the same two functions, so a package and the tracker agree
on whether an owner lives.

### Portable merge settlement

Tracked by [pm-gh1475](../.agents/pm/issues/pm-gh1475.toon) and
[pm-gh1491](../.agents/pm/issues/pm-gh1491.toon). Import `runMergeInstall`,
`runMergeReconcile`, and `inspectMergeReceiptEvidence` from
`@unbrained/pm-cli/sdk/merge`. `runMergeInstall({ preCommitHook: true }, global)`
explicitly installs the merge-aware pre-commit hook; the default installs no hook.
`runMergeReconcile({ stage: true }, global)` previews first and stages only
verified lossless history and receipt artifacts. It refuses forced acceptance,
competing values, unrelated drift, dirty reconciliation paths and unresolved Git
paths. `staged_paths` reports exactly which relative paths were added to the index.
Git-ignored artifacts refuse before staging or auditing with
`merge_settlement_review_required`, `reason: ignored_merge_artifacts`, relative
`paths`, and owning ignore-rule coordinates. The same check applies to
`{ stage: true, dryRun: true }`; health reports legacy directory rules before a
merge exists. This recovery is tracked by
[pm-gh1556](../.agents/pm/issues/pm-gh1556.toon).

`mergeHistoryStreams` preserves validated whole-field assignment/removal intent
when another branch removed its target. Nested or conditional patches that
cannot replay refuse with `history_union_rebase_conflict` and typed
`PmCliError.context.history_merge` coordinates, retaining source inputs for
deliberate recovery. See [history semantics](MERGE_SAFETY.md#artifact-semantics)
and [pm-gh1553](../.agents/pm/issues/pm-gh1553.toon).

The single-commit journey pauses Git with `git merge --no-commit --no-ff` before
reconciliation or an opted-in pre-commit hook runs. `durable_receipt_ids` on the
inspection result reports counterparts with matching immutable provenance in
the active Git index. `unstaged_durable_receipt_ids` separates valid filesystem
sidecars that a read-only preview may inspect. Guarded staging prepares new
sidecars before auditing and restores their new index entries if apply fails.
Inspection lists indexed candidates once and reads bounded object batches.
Guarded settlement resolves tracker aliases before preview, proof verification
and apply, so every phase uses the same physical tracker root.
Ordinary apply requires indexed proof first. Missing portable proof
refuses an audit write even with `force`; local receipts alone cannot authorize
committed history references. See [Merge safety](MERGE_SAFETY.md#settle-a-lossless-merge-in-one-commit)
for the complete operator workflow and recovery boundaries.

### Build an entire custom project tool

The [SDK-only custom-tool exemplar](examples/sdk-custom-tool/README.md)
is the acceptance reference for applications that use pm as a universal
context engine rather than as an extension host. It imports only
`@unbrained/pm-cli/sdk` and composes schema customization, custom workflow
statuses, lifecycle mutations, annotations, linked resources, dependency
graphs, bounded context, search, health, and validation into a standalone
domain CLI.

Copy its reusable client pattern when building a company workflow,
domain-specific tracker, VCS-like system, or other application whose durable
state and business rules fit pm's public primitives. Keep the executable layer
thin: domain logic belongs in a reusable SDK client, while argv parsing and
rendering stay at the edge.

Embedded hosts can also import the SDK-owned bootstrap normalization primitives
(`normalizeBootstrapInvocation`, `parseBootstrapGlobalOptions`, and related
contracts) when they intentionally expose pm-compatible argv. Every
`runPmCli()` call constructs a fresh Commander graph and restores the host's
existing `process.exitCode` after both successful and failed invocations, so
extension state and CLI exit state from one workspace cannot leak into the next
in-process invocation.

### Build a non-PM temporal domain

Tracked: [pm-kr3t](../.agents/pm/features/pm-kr3t.toon),
[pm-8ngt](../.agents/pm/stories/pm-8ngt.toon), and
[pm-j3swnb](../.agents/pm/issues/pm-j3swnb.toon).

The installable
[digital-twin exemplar](../packages/pm-digital-twin/README.md) is the
acceptance reference for a domain that is not project management. It models a
production facility using public SDK contracts only: custom entity types and
fields, a project profile, application-defined relationship kinds, durable
event history, point-in-time projections, graph impact, package-owned
invariants, crash-consistent multi-step mutations, offline replica merge, and
tamper-evident bounded export.

Timestamp snapshots select every event whose event time is at or before the
requested boundary while retaining append order among the selected events.
This matters for offline systems: a late-arriving historical event becomes
visible in its historical view without admitting an earlier-appended event from
the future. Version snapshots and cursors remain append-sequence based.

Use the exemplar when evaluating whether a domain belongs in pm core. Entity
and policy concepts stay package-owned; stable identity, schema, immutable
history, graph semantics, attribution, transactions, and bounded context are
the reusable SDK primitives. Its
[gap report](../packages/pm-digital-twin/GAP_REPORT.md) maps each domain need to
the public primitive and canonical pm lineage so future packages can extend the
platform without duplicating work.

### Plan workflows

Tracked: [pm-qd3woa](../.agents/pm/issues/pm-qd3woa.toon) and [pm-ypuc39](../.agents/pm/issues/pm-ypuc39.toon).

Custom tools can manage durable plans without shelling out or importing CLI internals. The typed façade uses the same engine and result envelopes as `pm plan` and MCP `pm_plan`:

```ts
import { PmClient } from "@unbrained/pm-cli/sdk";

const pm = new PmClient({ pmRoot, author: "planning-agent" });
await pm.schemaAddField("acceptance_owner", {
  type: "string",
  requiredOnCreate: true,
  requiredTypes: ["Task"],
});
const created = await pm.planCreate({
  title: "Ship governed workflow",
  createMode: "progressive",
  acceptanceCriteria: "Every materialized task passes its linked tests",
  comment: ["text=Plan created through the shared mutation contract"],
  step: ["Implement", "Verify"],
});
await pm.planUpdateStep(created.plan.id, "plan-step-001", {
  stepStatus: "in_progress",
});
const result = await pm.planMaterialize(created.plan.id, {
  steps: "all",
  materializeType: "Task",
  field: ["acceptance_owner=planning-agent"],
});
```

Plan creation accepts the shared typed mutation metadata and linked-resource fields and forwards them through normal schema-aware create validation. `field` is repeatable and also forwards `name=value` pairs through that validation for every materialized child. Required-on-create fields remain mandatory. Each `materialized` entry includes `id`, `title`, `type`, `parent`, `tags`, and `from_step`, so an agent can confirm the created work without extra `get` calls.

Promoted Plan links retain their graph semantics: `depends_on` canonicalizes to `blocked_by`, while `implements` and `verifies` are built-in directed relationship kinds. Custom graph tools therefore receive the same meaning advertised by `PlanStepLinkKind` instead of a lossy `related` fallback.

### Immutable history and rich item reads

`runHistory(id, { compact: true }, global)` and `{ provenance: true }` default
to newest-first rows, with or without `limit`. Full SDK reads (`runHistory(id,
{}, global)`) and `runAction` with `full: true` default to chronological rows.
Set `order: "oldest_first"` or `order: "newest_first"` explicitly to use the same
direction across every projection, including value diffs. `limit` selects the
latest N matching entries before ordering; it never changes the direction.
CLI and `runAction` defaults use compact rows. The result declares `order` and
a complete matching `total`; physical indices and durable versions stay unchanged.
Read-output continuations traverse the chosen order without changing it.
Verification and value-diff reconstruction still consume the authoritative chain.

Compatibility: compact/provenance reads with a limit previously returned
chronological rows. Replay consumers must now request `order: "oldest_first"`
(or CLI `--order oldest_first`) explicitly. Full reads retain their prior default.
Tracked by [pm-gh1617](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1617.toon)
(tracker record excluded from npm).

Tracked: [pm-4a7m](../.agents/pm/features/pm-4a7m.toon),
[pm-hib1](../.agents/pm/features/pm-hib1.toon),
[pm-y4z5](../.agents/pm/issues/pm-y4z5.toon), and
[pm-x1g5](../.agents/pm/issues/pm-x1g5.toon).

History rewrite ownership lives in the SDK. The CLI `history-redact`,
`history-repair`, and `history-compact` modules are thin compatibility shims
over `runHistoryRedact`, `runHistoryRepair` / `runHistoryRepairAll`, and
`runHistoryCompact` / `runHistoryCompactBulk`. Applications normally use the
typed `PmClient` methods (or matching top-level `historyRedact`,
`historyRepair`, `historyRepairAll`, `historyCompact`, and
`historyCompactBulk` helpers), while package authors can call the `run*`
primitives when they already own `GlobalOptions`.

```ts
import { PmClient, getItemAt } from "@unbrained/pm-cli/sdk";

const pm = new PmClient({ pmRoot, author: "records-agent" });

// Normal get projection, reconstructed at a one-based version.
const historical = await pm.get(itemId, {
  at: "7",
  fields: "id,title,status,body",
});
// historical.reconstructed === true
// historical.as_of_version === 7

// Direct canonical document primitive for a custom provenance/VCS interface.
const snapshot = await getItemAt(itemId, "2026-07-01T12:00:00.000Z", {
  pmRoot,
});

await pm.historyRedact(itemId, {
  literal: ["private.example"],
  replacement: "[redacted-host]",
  dryRun: true,
});
await pm.historyRepairAll({ dryRun: true });
await pm.historyCompactBulk({
  scope: "closed",
  allOver: 500,
  dryRun: true,
});
```

`getItemAt` and restore share `resolveHistoryTarget`, `applyHistoryPatch`, and
`replayHistoryToTarget`: every patch is normalized, applied strictly, and
checked against the recorded before/after hashes. The read primitive never
acquires a lock, rewrites an item, appends history, or mutates a derived index.
It returns the canonical `ItemDocument` plus `reconstructed`,
`as_of_version`, `as_of_timestamp`, normalized target metadata, and the current
stream length. Invalid and future targets throw `PmCliError` with a structured
`context.valid_range`.

The shared resolver accepts explicit caller policy: immutable reads reject
timestamps after the final recorded entry, while restore preserves
latest-entry-at-or-before semantics so a current wall-clock timestamp restores
the latest available state. Restore also retains command-specific diagnostics.

Generic reads also expose two composable SDK facets:

- `GetResult.item.notes_count` makes omitted note context explicit at brief and
  standard depth without paying for note bodies. Deep/full reads expose
  `item.notes` and omit the redundant count; `GetOptions.fields` accepts
  `notes_count` for narrow agent reads.
- `buildItemSchedule` normalizes deadlines, reminders, and events into a stable
  schedule projection with convenient earliest-event `start_at`, `end_at`, and
  `location` aliases. `pm get` includes it at standard/deep depth and supports
  narrow fields such as `schedule.start_at`.
- `buildItemChildrenRollup` accepts metadata supplied by the persistent derived
  index or a source scan and returns type-agnostic direct-child totals, active
  counts, status groups, a deterministic id-sorted sample, and explicit
  truncation/continuation metadata. The primitive caps input at
  `MAX_CHILD_PROJECTION_ITEMS` (one million) and never guesses which schema
  types are containers.

The CLI automatically computes that workspace projection for container-oriented
built-ins and custom types. Built-in leaf reads stay constant-cost unless the
caller explicitly projects `children`; SDK consumers remain fully type-agnostic.

History reconciliation results distinguish changed fields whose replayed value
is still structurally present from fields that were genuinely overwritten.
`HistoryRepairReconciliationReport` exposes `reconciled_*`, `preserved_*`, and
legacy-compatible `reverted_*`/`discarded_*` partitions. Append-only collection
unions and pure reordering are preserved context, so they do not emit discard
warnings or recovery guidance; actual scalar replacement and removal remain
loud with attributed events and authors.

### Linked resources and dependency governance

Tracked: [pm-jcvg](../.agents/pm/tasks/pm-jcvg.toon),
[pm-2ler](../.agents/pm/issues/pm-2ler.toon),
[pm-chyh](../.agents/pm/issues/pm-chyh.toon), and
[pm-p9sc](../.agents/pm/issues/pm-p9sc.toon). Conflicting batch refusal is
tracked by [pm-c6urop](../.agents/pm/issues/pm-c6urop.toon).

Custom tools can use the same domain primitives as the CLI without dispatching a
command action. The direct functions accept the typed command options plus a
`GlobalOptions` tracker path, while `PmClient` remains the ergonomic façade for
applications that want shared workspace/author defaults:

A client's default `author` attributes every write in history. On a create it
supplies the item's `author` only when neither the request nor a selected template
supplies or clears one. A template's `author` is stored instead, and a template's
clear of the author stands, because the request never stated the default. An `author` the request
does state, at the top level or in its options, is a value for the item, so a
template's clear of the author still refuses it. Where a create schema
field reads the `author` option, the client default counts as stated, because that
option feeds the project's own field. An `author: undefined` the request
carries states nothing: in the options, the client default still attributes the write; at
the top level of `client.run`, it replaces that default, so history records the template's
author when it gives one, else the configured or detected identity ([pm-u3f7di](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u3f7di.toon); repository tracker record, excluded from npm).

The example assumes the host application already provides `id`, `pmRoot`,
`items`, and its schema-aware `terminalStatuses` set.

```ts
import {
  PmClient,
  collectDanglingDependencyReferences,
  runDeps,
  runDocs,
  runFiles,
} from "@unbrained/pm-cli/sdk";

await runFiles(
  id,
  { add: ["src/domain.ts"], note: "implementation" },
  { path: pmRoot },
);
await runDocs(id, { add: ["docs/domain.md"] }, { path: pmRoot });
const graph = await runDeps(id, { format: "graph" }, { path: pmRoot });

const pm = new PmClient({ pmRoot, author: "integration-agent" });
await pm.filesDiscover(id, { apply: true });

const references = collectDanglingDependencyReferences(items, (status) =>
  terminalStatuses.has(status),
);
// references.active gates work; references.legacy_terminal is historical debt.
```

Local file and documentation paths have one storage contract: relative inputs
are resolved from the invocation directory and stored relative to the workspace
that owns `.agents/pm`. Absolute paths and remote references stay absolute.
Globs, discovery, removal, and `validatePaths` use the same anchoring rule, so a
tool invoked from a nested package never records a path that changes meaning
when another agent runs from the repository root. Root-layout trackers use the
tracker directory itself as their workspace.

Add and remove sets are compared after invocation-root anchoring, slash
normalization, glob expansion, and requested migrations. If the same path is in
both sets, `runFiles`, `runDocs`, and `runLinkedArtifacts` throw
`PmCliError` code `linked_artifact_mutation_conflict` before calling the item
store. This contract deliberately refuses to guess whether replacement or
removal should win and guarantees that no item or history write is published.

`runDeps` also projects missing `parent` and legacy `blocked_by` references as
typed missing edges, alongside structured dependencies. Tree and graph payloads
apply shared depth/node/edge/token bounds and expose deterministic truncation
reasons, effective limits, full totals, and omitted counts; summary mode obtains
the same unique-node/edge census without materializing the tree. All formats
therefore share the same relationship-integrity view. Token accounting renders
the selected transport first, so JSON, TOON, tree, graph, and context enforce
their ceilings against emitted UTF-8 bytes rather than an internal-object
approximation. Context packets report that exact transport cost in
`context.meta.usedTokens`.

`pm validate --check-lifecycle` uses the same classification. Its
`dependency_references` check warns only when
`active_dangling_reference_count` is non-zero. Terminal-holder debt is reported
under `legacy_terminal_dangling_reference_count` and receives no mutation hint,
so an agent is never told to rewrite a closed item merely to silence validation.
The backward-compatible `dangling_reference_count` remains the total of active
and terminal-holder rows; use the explicit active field for gating.
`no_active_blocker_sentinel_count` separately identifies the legacy scalar
sentinel rather than presenting it as a mistyped pm id.

### Agent output budgets and discovery

Package-defined packets can use `fitOutputEnvelope` from the query entrypoint
or `CommandHandlerContext.sdk.fitOutputEnvelope` to fit complete JSON/TOON
renderings, including self-accounting receipts and framing. See
[complete envelope fitting](READ_OUTPUT_CONTRACTS.md#package-defined-complete-envelopes)
for policies, work ceilings and refusal contracts, tracked by
[pm-gh1567](../.agents/pm/issues/pm-gh1567.toon).
Session receipts now advertise `pm get <item-id> --depth brief`; the
`restore_reference_with` literal type changes accordingly. Hosts constructing
`ExtensionCommandSdk` implementations must supply `fitOutputEnvelope` from the
public SDK, plus `readSettingsSection` and `writeSettingsSection` bound to the
invocation tracker; host-created command contexts already provide all three.

Tracked by [pm-5t33or](../.agents/pm/features/pm-5t33or.toon),
[pm-gmdzaa](../.agents/pm/issues/pm-gmdzaa.toon), and
[pm-dpqa3h](../.agents/pm/chores/pm-dpqa3h.toon).

`PM_COMMAND_OUTPUT_BUDGET_CONTRACTS` declares generated TOON and JSON
estimated-token ceilings for every built-in command. Each row also carries its workload class,
the stable `ceil(UTF-8 bytes / 4)` estimate, whether an explicit unbounded
request is allowed, and the shared deterministic degradation ladder:
`full → compact → brief → summary → counts`. These contracts are policy data,
not renderer-specific code, so package authors can reuse
`createPmCommandOutputBudget`, `definePmCommandOutputBudget`,
`resolvePmCommandOutputBudget`, and
`estimatePmOutputTokens` in custom transports.

Read-output, context-intent, recurrence and diagnostic string compaction retain
Unicode-safe prefixes. A cutoff through a surrogate pair backs up one UTF-16
code unit before adding its suffix. Rendering and token receipts use the actual
retained text; unbounded reads and preserved-string exceptions are unchanged.
Tracked by [pm-gh1478](../.agents/pm/issues/pm-gh1478.toon).

```ts
import {
  definePmCommandOutputBudget,
  parseMutationReceipt,
  estimatePmOutputTokens,
  resolvePmCommandOutputBudget,
} from "@unbrained/pm-cli/sdk/contracts";

const compactRead = definePmCommandOutputBudget({
  command: "get",
  budget_class: "read",
  default_max_estimated_tokens: 800,
  default_max_estimated_tokens_by_format: { toon: 800, json: 1200 },
  degradation_ladder: ["compact", "summary"],
  allows_unbounded_opt_out: false,
  token_estimate: "ceil(utf8_bytes / 4)",
} as const);

const builtIn = resolvePmCommandOutputBudget("contracts --summary");
const measured = estimatePmOutputTokens(
  new TextEncoder().encode(JSON.stringify(result)).byteLength,
);

const receipt = parseMutationReceipt(mutationStdout);
// receipt.id and receipt.changedFieldCount are typed; wrapped read envelopes
// throw instead of silently producing an undefined id.
```

`PM_COMMAND_OUTPUT_ENVELOPE_CONTRACTS` and
`resolvePmCommandOutputEnvelope` declare whether the default structured result
is a flat mutation receipt, wrapped entity, collection, diagnostic, or stream.
The contracts command keeps summary bootstrap output compact and publishes
complete budget/envelope pairs under `command_output_contracts` only in the
explicit full projection. Active package commands receive deterministic
fallback contracts, so extension authors can discover a bounded surface before
they invoke it.

`runActivity` defaults to a 15-item digest over the last 24 hours. `raw: true`
selects compact events (20 by default); `raw: true, compact: false` selects full
history entries (five by default). CLI equivalents are `--raw` and `--full`.
Results disclose `total_count`, `count`, `page_start`, `omitted_count`,
`has_more`, `next_cursor`, and `applied_bound`. Continue with the same options
and `after: result.next_cursor` (CLI/MCP: `--after` / `after`). Page size may
change. `omitted_count` counts rows remaining after the current page.

Activity's `window` publishes the original evaluation `anchor`, inclusive
`from`, and exclusive `to`. Bounded reads without an explicit upper bound pin
`to` to that anchor. Relative bounds resolve against the same clock on every
page. Later writes outside the window do not disturb continuation. Query,
projection, workspace, or matching-content changes refuse the old cursor with
`invalid_query_cursor`; start the query again without `after`. This is checked
continuation over an unchanged matching set, not a persisted snapshot or an
atomic cross-file read. Backdated writes within the window and current metadata
changes affecting digest rows can require a restart. `unbounded: true`
intentionally removes the row bound and cannot be combined with a limit.

Queries collect the matching rows and scan them on each page to detect changes.
Content fingerprints hash canonical rows incrementally, bounding additional
serialization storage to the largest row. Digest activity also hashes its full
source events incrementally so hidden patch changes still invalidate a cursor.

On a tracker with 500 or more history streams, `runActivity` parses only the
streams its window can reach, using derived per-stream bounds that are trusted
only while each stream's stat signature is unchanged; rows, totals, cursors and
errors are those of a complete read. A stream the window reaches is parsed in
full, so the cost follows the streams with entries in the window, not the
archive. A read that could not be bounded carries
`history_read: { reason, streams_read, streams_total }`, where `reason` is
`summary_missing`, `summary_invalid`, `summary_stale` or
`irregular_timestamps` (named by the larger cause, when more than half of all
streams lack usable regular bounds as the read opens, or when the read parsed
most streams and more than half of those it parsed were stale or irregular),
`read_hooks_active` (read hooks were active when the read opened, or became
active while it ran, which ends pruning), `unwindowed_query`
(no `from` bound and most streams parsed; pass one to bound the read), or
`window_reaches_most_streams` (current bounds, but the window still reached
most streams).
`readRecentActivity({ limit }, global)` returns the newest compact rows (the
first page of `raw: true`) without totals or a cursor. `limit` caps the rows
returned, not the streams parsed: with usable stream bounds and no active read
hooks it prunes streams that cannot reach those rows, while under 500 streams
or with read hooks it parses every stream. `pm context` builds its activity
section with it and reports a fallback as `activity_history_read`. Repository tracking:
[pm-gh1664](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1664.toon).

`runCalendar` uses the same `after` contract and frozen clock. `total_count`
counts matching expanded rows within the selected window and recurrence caps;
`count`, `page_start`, `omitted_count`, `has_more`, and `next_cursor` describe
the page. `summary_scope: "returned_rows"` labels `summary` and `days` as
page-local. Exact-full and empty results have `has_more: false`. A zero limit
returns counts without rows or a new cursor; repeat with `limit: "1"` or larger
to fetch rows. Existing recurrence expansion limits remain separate from
pagination, and calendar mutations affecting matching rows require a restart.
A rule's `occurrenceLimit` counts the occurrences inside the window, however old
the series is. Beside the rows of the returned page, a call builds one row for
each matching source, such as an event or a deadline, however often it recurs:
the cursor names the whole result by them, also at a zero limit.

`readCalendarAgenda(options, global, includes)` returns the first `limit` of the
same rows without totals or a cursor. It follows a recurring event only until it
fills the limit, so its cost does not grow with the occurrences in the window,
and builds only the rows it returns.
`includes` receives the `id`, `type` and `status` of an item and leaves it out
before it takes up rows; every other condition has an option. `pm context`
builds its agenda with it.
Repository tracking (PM records are excluded from the npm package):
[pm-gh1554](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1554.toon)
and [pm-gh1562](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1562.toon).

The required `quality:token-budget` gate keeps discovery and answer cost
separate. Help and contract discovery surfaces use ratcheted baselines;
representative medium-workspace answers use the live
`default_max_estimated_tokens` returned by
`pm contracts --command ... --summary`. A full, unbounded activity read is the
negative control: the gate fails unless that deliberately unsafe request
exceeds the default contract.

Named read intents additionally return `context_intent`. The receipt separates
the declaration (`declared_token_budget`) from the effective ceiling
(`token_budget`) and reports their signed `token_budget_override`. Row-oriented
reads clamp an explicit limit to the budget-derived ceiling and identify the
binding constraint. `declaration_feasible` evaluates the useful projection
against the declared ceiling independently of whether a lower or higher caller
override is effective. `within_budget` evaluates that same projection against
the effective `token_budget`, so it can legitimately differ from declaration
feasibility. If even compacted useful output cannot fit,
`result_omitted` is true, `estimated_tokens` retains the measured pre-omission
size (and is therefore greater than `token_budget`), and
`budget_exceeded.restore_with` is an executable bounded retry rather than a
generic suggestion.

Unfiltered `pm contracts` now selects the summary projection by default. It
returns canonical commands, terse intents, the most useful flags for the core
agent loop, per-command ceilings, and the shared output policy. Use
`pm contracts --command <name> --flags-only` for the complete flag surface,
`--schema-only` for tool schemas, or the explicit `--full` escape for the
historical complete payload. The SDK `getContracts({ full: true })` uses the
same opt-in.

The committed `scripts/agent-token-surface-baseline.json` covers root help,
every advertised command help payload, all contracts projections, and MCP
`tools/list`. `pnpm quality:token-surface` fails on a missing or exceeded
surface; `pnpm quality:token-surface:update` intentionally refreshes the
versioned baseline after a reviewed output change. The context-quality CI and
release gates run the check, so a new command cannot silently expand the agent
context surface.

Testing helper exports (also under `@unbrained/pm-cli/sdk/testing`):

- `createExtensionTestHarness`
- `activateExtensionForTest`
- `deactivateExtensionForTest`
- `runRegisteredCommandForTest`
- `runRegisteredHookForTest`
- `runRegisteredParserOverrideForTest`
- `runRegisteredPreflightOverrideForTest`
- `runRegisteredCommandOverrideForTest`
- `runRegisteredRendererOverrideForTest`
- `runRegisteredServiceOverrideForTest`
- `runRegisteredSearchProviderForTest`
- `runRegisteredVectorStoreAdapterForTest`
- `runRegisteredMigrationForTest`
- `runRegisteredImporterForTest`
- `runRegisteredExporterForTest`
- `assertExtensionDeactivated`
- `assertPackageManifest`
- `assertRegisteredCommandContract`
- `assertRegisteredFlags`
- `assertRegisteredCommandOverride`
- `assertRegisteredParserOverride`
- `assertRegisteredPreflightOverride`
- `assertRegisteredRendererOverride`
- `assertRegisteredHook`
- `assertRegisteredSearchProvider`
- `assertRegisteredImporter`
- `assertRegisteredExporter`
- `assertRegisteredVectorStoreAdapter`
- `assertRegisteredItemField`
- `assertRegisteredItemType`
- `assertRegisteredProfile`
- `assertRegisteredServiceOverride`
- `assertRegisteredMigration`
- `assertExtensionCapabilityUsage`
- `assertExtensionBlueprint` (throwing preflight; pairs with `lintExtensionBlueprint`)
- `assertExtensionManifestMatchesBlueprint` (strict manifest↔blueprint capability guard)
- `assertExtensionManifestCompatible` (throwing version-bound guard; pairs with `checkExtensionManifestCompatibility`)
- `assertExtensionPreflight` (one-line throwing capstone over `preflightExtension`; replaces chaining the three asserts above)
- `describeExtensionActivation`
- `describeExtensionBlueprint` / `lintExtensionBlueprint` (also surfaced here for the full author → describe → preflight → test loop)
- `renderExtensionSurfaceMarkdown` (render the describe summary to a drift-free Markdown reference; powers `describe --markdown`)

`createExtensionTestHarness(module, options)` is the recommended entry point and
the ergonomic capstone over every standalone helper below: it activates the
module once and returns a fluent `ExtensionTestHarness` whose `assert*`/`run*`
methods are pre-bound to the correct activation sub-registry, so a package author
never threads `activation.registrations` vs `activation.commands` vs
`activation.hooks` (etc.) by hand — picking the wrong one is a common footgun that
surfaces as a confusing `available: (none)` error. Write
`const ext = await createExtensionTestHarness(module, { capabilities: ["commands"] })`,
then `ext.assertCommandContract({ name: command })`, `await ext.runCommand({ command })`,
`ext.activationSummary()`, `ext.renderMarkdown({ title: "My package" })`, and
`await ext.deactivate()`. `activationSummary()` returns the same
`ExtensionActivationSummary` as `describeExtensionActivation(ext.activation)`;
`renderMarkdown()` feeds that summary through `renderExtensionSurfaceMarkdown`,
with an optional `extensionName` filter for scoped package docs. The methods do
not use `this`, so they remain safe to destructure
(`const { runCommand, renderMarkdown } = ext;`), and the raw `ext.activation`
stays public as an escape hatch to the standalone helpers for any surface a
convenience method does not cover.

`assertExtensionCapabilityUsage(activation, { declared })` is the least-privilege
counterpart of the per-surface `assertRegistered*` helpers: pass the same
capabilities as your `manifest.capabilities` and it fails the test when the
manifest grants a capability the extension never registers against. Use
`allowUnused` for capabilities a runtime registers only behind a config flag.

`deactivateExtensionForTest(module, options)` is the teardown counterpart to
`activateExtensionForTest`: it runs pm's real `deactivateExtensions` engine
(including the bounded per-hook timeout and best-effort failure capture) over the
module and returns the `ExtensionDeactivationResult`, so a package can prove its
`deactivate` releases the resources `activate` opened. `assertExtensionDeactivated(result)`
asserts the single-extension happy path (one extension deactivated, none failed)
by default; pass `{ deactivated, failed }` to assert other counts. Forward the
`activation` result and `deactivateTimeoutMs` to mirror real host teardown.

`runRegisteredCommandForTest(activation.commands, { command, args, options, global, pmRoot })`
is the "invoke" verb that completes the package-author testing loop —
`activateExtensionForTest` → `assertRegisteredCommandContract` → **run** →
`deactivateExtensionForTest`. It dispatches a registered command handler through
pm's real engine and returns the `CommandHandlerResult`, so a test can assert
_behavior_ (`result.result`) rather than only that the command is wired. The
`CommandHandlerContext` is built with agent-safe global defaults
(`{ json: true, quiet: true, noPager: true }`) that callers may override. When
`commands` comes from `activateExtensionForTest`, `options` pass through the
same normalizer as CLI dispatch and `PmClient.run`: `"status-filter"` reaches
the handler as `statusFilter`, declared defaults and coercion apply, and two
spellings with different values are refused (see
[Handler keys and ownership](#handler-keys-and-ownership)). On a command that
declares flags, an undeclared key with a defined value is refused with
`unknown_option` (exit 2) before the handler runs, exactly as the CLI refuses
an unknown flag (a key whose value is `undefined` counts as omitted and is
forwarded as it is), and an
array for a flag that is not `list` or `repeatable` is refused with
`extension_flag_value_invalid`; host-owned keys (the reserved host flags such
as `json` or `quiet`) skip extension-option normalization once host validation
accepts them, and host validation still refuses a read-output control such as
`outputLimit` on a command that neither declares `read_output` nor extends a
native read contract (a handler extending `notes` admits it on a read
invocation through the native contract). Undeclared keys pass through
verbatim in three cases only: a command that declares no flags
([pm-4of199](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4of199.toon),
tracker record excluded from npm, owns that refusal), a hand-built registry
with no flag registrations, and a native command path such as `list` that an
extension extends or overrides. To unit-test a handler with a free option bag,
call the handler function directly; to exercise the dispatch contract, declare
every option the test passes
([pm-gh1780](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1780.toon),
tracker record excluded from npm). A clean
run yields `{ handled: true, result, warnings: [] }`; a handler that throws a
non-exit error yields `{ handled: false, warnings: [code], errorMessage }` so the
failure can be asserted. Operands the command does not declare are refused with
`too_many_arguments` before the handler runs, as in native dispatch. Returned
objects may declare `exit_code` from `1`
through `255` plus optional string `code` and `remediation` fields; the runner
preserves the structured result and exposes those values as
`exitCode`/`errorCode`/`remediation`. A thrown plain object preserves its
`code`/`remediation`, while an error carrying a numeric `exitCode` propagates
the throw. An unregistered command throws a descriptive
error listing the available handler command paths. Because
`registerImporter`/`registerExporter` register handlers under `"<name> import"` /
`"<name> export"`, the same helper exercises importer and exporter handlers too.

Production command, importer, and exporter contexts also expose `sdk`: a host-bound native-action
`PmClient`, point-in-time `getItemAt`, and durable relationship-store factory.
The host client deliberately reuses the current extension activation instead of
recursively loading packages, preserving registered schema while avoiding
activation-queue re-entry.

The remaining runtime surfaces an extension can register have matching invoke
helpers, so the "invoke" verb covers the whole command pipeline — not just
command handlers:

- `runRegisteredHookForTest(activation.hooks, { kind, context })` fires every
  registered lifecycle hook of a `kind` (`before_command` | `after_command` |
  `on_read` | `on_write` | `on_index`) through pm's real hook runner and returns
  the warnings array (`[]` = clean; a thrown hook contributes one
  `extension_hook_failed:*` warning while the others still run). The `context` is
  type-safe per `kind`.
- `runRegisteredParserOverrideForTest(activation.parsers, context)` returns the
  rewritten `ParserOverrideResult` (args/options/global the override produces
  before dispatch).
- `runRegisteredPreflightOverrideForTest(activation.preflight, context)` returns
  the `PreflightOverrideResult` (the migration/format gate decision).
- `runRegisteredCommandOverrideForTest(activation.commands, context)` returns the
  `CommandOverrideResult` (the transformed command result payload).
- `runRegisteredRendererOverrideForTest(activation.renderers, context)` returns
  the `RendererOverrideResult` (the custom string rendered for an output
  format); the same command/result ownership metadata enforced by the host
  determines whether the override is eligible before its callback runs.
- `runRegisteredServiceOverrideForTest(activation.services, context)` returns the
  `ServiceOverrideResult` (how the override handles an internal service payload).

Each override helper guards that a matching override is registered for the target
(command / format / service), so a typo surfaces as a descriptive error rather
than a silent `overridden: false` / `handled: false`.

The _executable registration_ surfaces — search providers, vector store
adapters, schema migrations, importers, and exporters — also have invoke helpers,
so every executable register\* method has both an `assertRegistered*` and a
`runRegistered*ForTest` counterpart. Each exercises the real registered behavior,
not a re-implementation, but along two execution paths that mirror how the host
runs them. Providers, adapters, and migrations are resolved through the same
runtime resolver the host uses and invoked via their `runtime_definition` (the
clone that preserves live functions). Importers and exporters have no standalone
`runtime_definition` — `registerImporter`/`registerExporter` wrap their handler
into a command path, so their helpers resolve by name and dispatch through the
command runner instead, returning a `CommandHandlerResult`:

- `runRegisteredSearchProviderForTest(activation.registrations, { provider, operation, context })`
  resolves a registered provider by name (case-insensitive, last registration
  wins) and invokes one `operation` — `query`, `embed`, `embedBatch`,
  `queryExpansion`, or `rerank` — returning that operation's result. The
  `context` and return type are inferred from `operation`, and the camelCase /
  snake_case spellings the host accepts (`embedBatch`/`embed_batch`,
  `queryExpansion`/`query_expansion`) both resolve.
- `runRegisteredVectorStoreAdapterForTest(activation.registrations, { adapter, operation, context })`
  resolves a registered adapter by name and invokes `query` (returns
  `VectorStoreQueryHit[]`), `upsert`, or `delete`.
- `runRegisteredMigrationForTest(activation.registrations, { migration, extensionName?, pmRoot? })`
  resolves a registered migration by id and invokes its `run` with a context
  mirroring the host's (`command: "migration"`, the registering extension's
  layer/name, the supplied `pmRoot`, and the migration's normalized status),
  returning whatever `run` returns. Unlike the host — which skips applied
  migrations and folds a throw into a warning — it always invokes `run` and lets a
  throw propagate, so both success and failure are assertable.
- `runRegisteredImporterForTest(activation, { importer, extensionName?, args?, options?, global?, pmRoot? })`
  and `runRegisteredExporterForTest(activation, { exporter, ... })` resolve a
  registered importer/exporter by name, derive the `"<name> import"` /
  `"<name> export"` command path internally — so authors never hand-build it — and
  validate that the name is genuinely a registered importer/exporter before
  dispatching. They take the whole `activation` because resolution spans two
  sub-registries (`registrations` proves it exists, `commands` holds the wrapped
  handler), and they return the command runner's `CommandHandlerResult` verbatim,
  so `handled`/`warnings`/`errorMessage` semantics and `exitCode` propagation match
  invoking the importer/exporter as a command.

Each surface helper guards that the named provider / adapter / migration /
importer / exporter is registered (and, for providers and adapters, implements the
requested operation), so a typo surfaces as a descriptive error rather than a
silent no-op. All invoke helpers are `async`, so a test always `await`s them.

`describeExtensionActivation(activation, { extensionName })` is the **describe**
(enumerate-all) verb that complements the `assertRegistered*` (verify-one) and
`runRegistered*ForTest` (invoke-one) helpers. The activation result already
carries per-surface _counts_; this returns the _names_. It walks every
sub-registry once and returns a flat `ExtensionActivationSummary` whose arrays
are de-duplicated and locale-sorted (except `hooks`, emitted in canonical
lifecycle order to mirror `hook_counts`) of every registered surface's
identifiers — command paths, hook kinds, item-type /
field names, migration ids, importer / exporter / provider / adapter names,
overridden service names and renderer formats, flag target-commands, and the
preflight-override count — plus scoped `preflight_ownership` command rows and
`renderer_ownership` rows (format,
normalized commands, and whether a result discriminator exists) and the
`capabilities` those surfaces exercise. Two
uses:

```ts
import { describeExtensionActivation } from "@unbrained/pm-cli/sdk/testing";

const summary = describeExtensionActivation(activation);
// Least-privilege check: assert the WHOLE registration surface in one deepEqual.
assert.deepEqual(summary.commands, ["greet hello"]);
assert.deepEqual(summary.hooks, ["after_command"]);
assert.deepEqual(summary.capabilities, ["commands", "hooks"]);
```

Without `extensionName` the summary unions every extension in the activation;
with it (matched case-insensitively after trimming, like
`collectUsedExtensionCapabilities`) only that extension's registrations
contribute. The three command fields capture distinct dimensions and can
overlap: `commands` lists definitions declared via `registerCommand(definition)`,
`command_handlers` lists every command path backed by an extension handler (a
superset that also includes the synthesized `"<name> import"` / `"<name> export"`
importer/exporter paths), and `command_overrides` lists built-in commands
replaced via `registerCommand(name, override)`. For agents, one call returns the
entire surface instead of traversing fifteen-plus sub-registries — keeping the context
window lean ("project management = context management").

The same verb is reachable from the CLI and MCP without writing a test:
`pm extension describe [name]` / `pm package describe [name]` (and `pm_run` with
`action: "extension"`/`"package"` and `describe: true`) activate the workspace's
extensions and return each loaded extension's `ExtensionActivationSummary` under
`details.extensions[].surfaces`, plus a deduplicated `details.union`. Omit the name
to map every loaded package; pass one to scope to it. This is the agent-facing answer
to "what does this installed package add to my context?" — distinct from
`pm package doctor` (errors/policy) and `pm package manage` (update metadata), which
report only command/action paths, not the full registration surface.

`renderExtensionSurfaceMarkdown(summary, options?)` is the **render** leg of the
describe verb: it projects any `ExtensionActivationSummary` to a deterministic
Markdown reference document — a title heading, a one-line capabilities summary,
and a section per registered surface. Pipe `describeExtensionBlueprint(blueprint)`
straight into it during a build or test step and embed the result in your
README, and the "commands & capabilities" reference can never drift from the
surface the loader actually registers ("project management = context
management"). `options.title` / `options.headingLevel` (an integer in `[1, 6]`,
default `2`; section headings render one level deeper) control nesting, and
`options.includeEmpty` renders every section (as `_None._`) rather than omitting
empty ones.

```ts
import {
  describeExtensionBlueprint,
  renderExtensionSurfaceMarkdown,
} from "@unbrained/pm-cli/sdk";

const reference = renderExtensionSurfaceMarkdown(
  describeExtensionBlueprint(blueprint),
  { title: "my-pkg", headingLevel: 2 },
);
// → "## my-pkg\n\nCapabilities: `commands`, `schema`\n\n### Commands\n\n- `greet hello`\n…"
```

The same renderer powers `pm extension describe --markdown` / `pm package
describe --markdown`, which compose a per-extension section plus a union section
across every loaded extension. Add `--output docs/package-reference.md` to write
the generated Markdown directly to a file for README/reference-doc refreshes.
`--markdown` is a presentation format (it cannot be combined with `--json`);
MCP `describe` keeps returning the structured summary, which a caller can hand to
`renderExtensionSurfaceMarkdown` itself.

Commander option contract exports:

- `CREATE_COMMANDER_OPTION_REGISTRATION_CONTRACTS`
- `UPDATE_COMMANDER_OPTION_REGISTRATION_CONTRACTS`
- `CREATE_COMMANDER_STRING_OPTION_CONTRACTS`
- `CREATE_COMMANDER_REPEATABLE_OPTION_CONTRACTS`
- `UPDATE_COMMANDER_STRING_OPTION_CONTRACTS`
- `UPDATE_COMMANDER_REPEATABLE_OPTION_CONTRACTS`
- `LIST_COMMANDER_STRING_OPTION_CONTRACTS`
- `SEARCH_COMMANDER_STRING_OPTION_CONTRACTS`
- `CALENDAR_COMMANDER_STRING_OPTION_CONTRACTS`
- `CONTEXT_COMMANDER_STRING_OPTION_CONTRACTS`
- `ACTIVITY_COMMANDER_STRING_OPTION_CONTRACTS`
- `readFirstStringFromCommanderOptions`
- `readStringArrayFromCommanderOptions`

Extension runtime contract exports:

- `PM_EXTENSION_CAPABILITY_CONTRACTS`
- `PM_EXTENSION_SERVICE_NAME_CONTRACTS`
- `PM_EXTENSION_POLICY_MODE_CONTRACTS`
- `PM_EXTENSION_POLICY_SURFACE_CONTRACTS`
- `PM_EXTENSION_TRUST_MODE_CONTRACTS`
- `PM_EXTENSION_SANDBOX_PROFILE_CONTRACTS`

Least-privilege capability reconciliation exports (map declared capabilities to
the registration surfaces a package actually exercises at activation):

- `EXTENSION_CAPABILITY_REGISTRATION_SURFACES`
- `collectUsedExtensionCapabilities`
- `reconcileExtensionCapabilityUsage`

Common types:

- `ExtensionApi`
- `ExtensionActivationSummary`
- `ExtensionManifest`
- `ExtensionManifestEngines`
- `CommandDefinition`
- `FlagDefinition`
- `ImportExportRegistrationOptions`
- `ServiceOverrideContext`
- `ServiceOverrideDecision`
- `PmCliExpectedError`
- `CreatePmCliExpectedErrorOptions`
- `SchemaFieldDefinition`
- `SchemaItemTypeDefinition`
- `SearchProviderDefinition`
- `VectorStoreAdapterDefinition`
- `GlobalOptions`
- `ItemDocument`
- `PmSettings`

## Static And Runtime Contracts

`PM_TOOL_ACTIONS` and `PM_TOOL_PARAMETERS_SCHEMA` describe the always-on static core action surface. They include core project-management primitives, package lifecycle actions, and `upgrade`. `analyzeSdkActionCoverage()` derives every native or alias dispatch route from the live runtime registries; the release test matrix combines it with `PM_TOOL_ACTION_PARAMETER_CONTRACTS` so a new action or parameter cannot silently lack an executable SDK route or schema property.

Package-owned actions such as `beads-import`, `todos-export`, `calendar`, and `templates-save` are intentionally not advertised as static core actions. Discover installed package actions with runtime contracts:

```bash
pm contracts --runtime-only --json
pm contracts --action calendar --runtime-only --schema-only --json
pm contracts --command templates --runtime-only --flags-only --json
```

The SDK owns template persistence independently of the presentation package.
`runTemplatesSave(name, options: TemplatesSaveOptions, global)` accepts priority
as an integer `0..4`, a numeric string, or a named priority such as `critical`.
It validates priority before writing and stores its normalized numeric string;
`0` therefore survives save, show, and item creation. Invalid priority values
refuse with exit code 2 and the accepted forms, preserving the template and
workspace history. Other template keys retain the existing string/string-array
storage contract, including extension-defined fields. Import the input type
and function from `@unbrained/pm-cli/sdk/runtime` or the aggregate SDK.
Tracked by [pm-gh1561](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1561.toon)
(repository-only tracker record, excluded from npm).

Use static SDK contracts for baseline validation, then use runtime contracts in the target project before invoking package-provided commands or actions. Embedded SDK consumers can avoid subprocesses:

```ts
import { getContracts } from "@unbrained/pm-cli/sdk";

const contracts = await getContracts("/path/to/project/.agents/pm", {
  runtimeOnly: true,
  flagsOnly: true,
});
```

To execute pm from an embedded tool without spawning `pm`, use `PmClient` (or
the lower-level `runAction`) from `@unbrained/pm-cli/sdk/runtime`. It uses the
same compact, extension-aware dispatcher as the MCP `pm_run` tool:

```ts
import { PmClient } from "@unbrained/pm-cli/sdk/runtime";

const pm = new PmClient({ pmRoot: "/workspace/.agents/pm" });
const corpus = await pm.listAllComplete({ includeBody: true });
const context = await pm.context({ limit: "10" });
await pm.run("test", { id: "pm-example", options: { run: true } });
```

`run()` takes the operands of a package command by the names its contract
publishes, or all of them in order as `args`; see
[Operands of package commands](MCP_CAPABILITY_SURFACES.md#operands-of-package-commands).

Mutation convenience methods default to compact changed-field output for agent
efficiency. Pass `fullChangedFields: true` alongside the command options when an
embedded SDK consumer needs the full `changed_fields` array.

Read convenience methods and the matching top-level read functions (`get`,
`list`, `search`, `context`, `next`, `aggregate`, `stats`) are foundational
SDK PM primitives: they return the same structured data the CLI/MCP surfaces
use, but with stable TypeScript contracts exported from
`@unbrained/pm-cli/sdk` and `@unbrained/pm-cli/sdk/runtime`. Use them instead of
spawning `pm get`, `pm list`, `pm search`, `pm context`, `pm next`,
`pm aggregate`, or `pm stats` when building a custom project-management tool, CI
integration, or agent runtime. Presentation stays outside the SDK primitive:
callers choose their own rendering while the data shape remains shared with the
CLI.

The `next` result excludes the recommended item from the `ready` tail, assigns
stable one-based ranks, reports foreign-owned work in `held_by_others`, and
treats dangling dependency ids as unresolved blockers. Human-gated decisions
remain visible in `decision_needed` but stay outside the agent-ready queue unless
the caller explicitly opts in. `PmClient.claimNext()` and top-level `claimNext()`
compose the same ranking result and atomic claim mutation, accept the next-work
filters, and bound the race-loss candidate walk with `maxAttempts` (1 through
100 inclusive), so custom SDK
tools do not need to reproduce CLI concurrency policy.

Stale work uses one activity clock and one threshold
(`mutation_guard.stale_in_progress_hours`, exported as
`STALE_WORK_THRESHOLD_SETTING`) everywhere. Advisory results (`pm health`,
`pm context`, `inspectInProgressWork`/`scanInProgressWork`, `held_by_others`)
can still call an item idle when the takeover would refuse it: advisory reads
degrade an unreadable history stream to metadata activity, while the ownership
evaluation fails closed (`claim_activity.history_unreadable`, never stale).
The takeover anchors on the holder's own claim record. A readable stream that
cannot prove the holder's idleness from that record onward also fails closed
(`claim_activity.unproven_activity`, never stale). The reasons are
`claim_record_unavailable`, `discarded_history_tail`, `rewritten_history` and
`workspace_restored`. `unprovenClaimActivity()` returns the reason a stream
gives, and `UNPROVEN_ACTIVITY_REASONS` lists all of them. Establish takeover eligibility only through `resolveItemOwnershipActivity()` or
the locked `pm claim --takeover-stale` decision, never from an advisory row. Each `held_by_others` row is a
`NextHeldRow` with `claimed_at`, `idle_hours` and `stale`.
`runClaim(id, false, global, { takeoverStale: true })` takes over only an idle
claim and returns a `StaleClaimTakeoverReceipt` as `takeover`; an active claim
throws `STALE_CLAIM_TAKEOVER_REFUSED_CODE` (`stale_claim_takeover_refused`) with
`context.claim_activity`. `evaluateClaimActivity()` returns that evidence
directly; `resolveItemOwnershipActivity()` returns an `ItemOwnershipActivity`
(holder, `source` and `since`) that carries it as `.activity`, so read
`.activity.history_unreadable`, `.activity.unproven_activity` and
`.activity.stale_policy` there. `inspectInProgressWork()`
and `scanInProgressWork()` classify in-progress work into `unowned`, `idle` and
`stale` groups (pass `status_registry` so stored status aliases resolve the way
the `in_progress` counters resolve them), and `buildInProgressSweepCommands()` returns the exact list
sweeps `pm health` prints.

Lifecycle convenience methods and the matching top-level functions (`create`,
`update`, `reopen`, `close`, `claim`, `release`, `copy`, `deleteItem`, `restore`,
`focus`, `startTask`, `pauseTask`, and `closeTask`) use the same mutation paths
as the CLI and MCP dispatcher. They are the baseline primitives for custom PM
tools that need to own item state without spawning `pm`. `reopen` requires a
recurrence reason, accepts only the workspace open or in-progress target, and
returns the terminal evidence captured atomically before the update path clears
it from active metadata.

Literal mutation data and runtime value admission are tracked by
[pm-gh1614](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1614.toon)
and [pm-gh1606](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1606.toon)
(repository-only tracker records excluded from npm).
SDK `create`, `update`, and `append` inputs are data: `"-"` remains text,
`"none"` and `"null"` remain text where the field's domain permits them, and
`"@file"` remains text. These calls do not implicitly consume stdin or read a
file. This also applies to the corresponding `runCreate`, `runUpdate`,
`runAppend` operations and update-many mutation values. Normal field validation,
whitespace handling, structured collection syntax, and project schemas still
apply. Clear a scalar field with `unset: ["assignee"]`, or pass JavaScript
`null` for any option the command's `unset` list covers: `{ parent: null }` is
`unset: ["parent"]`, and `tags: null` clears the tags (`tags` takes a CSV string,
not an array, and has no `clearTags`).
The nullable keys are exactly the unset table's option keys
(`CreateNullClearableOptionKey`, `UpdateNullClearableOptionKey`). `rank` is only
an unset alias of `order`, so `rank: null` is refused (pass `order: null`), and
create accepts `unset: ["author"]` but refuses `author: null`. `null` on any
other option (`title`, `author`, collection options such as `comment` or `dep`)
refuses by name; clear collections with their `clear*` options. When typed input
stores a former clear sentinel (`"none"`, `"null"` or `"-"`) in a clearable
field, the result warns `literal_sentinel_stored:<field>:<value>`: the value is
now data (an assignee called `none`). The advisory appears only while the
document pm committed and recorded in history still holds the value, so an
`item_store_write` override that rewrites stored contents can drop it from
storage while the advisory still reports it. Typed SDK and MCP refusals name the
option key and the `unset` remedy both accept, for example `parent must not be
the placeholder "none". Pass unset: ["parent"] to clear it, or omit parent.`;
CLI refusals keep their flag wording. A strict create that clears a required
scalar (`unset: ["estimated_minutes"]`) is refused with reason
`strict_required_scalar_cleared`, `missing: ["estimatedMinutes"]`, and next
steps that name a concrete value; `defer`/`deferReason` when the field is
deferrable and no schema field the deferral cannot exempt holds it; and
`createMode: "progressive"` only when progressive mode permits every cleared
option to be missing (no explicit type policy or create-required schema field
keeps it) (pm-gh1838). A strict create that omits a deferrable option gets the
same typed deferral step, which repeats the fields already deferred (by the
request or its template) because a new `defer` list replaces them, and is
withheld, with progressive mode, when one of them could not stay deferred (pm-24v8le). Neither refusal offers a
deferral or progressive mode for a field an enforced `require_fields` workflow
policy still demands of the create, judged by the stored field (`tests` for
`test`), by the canonical id of the destination status (an aliased
`workflow.open_status` included) unless `blockedBy`, a refusal asking for
`status` or `blockedBy`, or a schema field storing `status` leaves it
undecided. A create schema field storing `type` leaves the stored type
unknown, so both routes are withheld (pm-pmozlf). No deferral is offered when
the create may not write one: a create schema field that stores
`deferred_fields` or reads `defer`/`deferReason`, a custom type option named
`defer` or `deferReason`, an enforced `field_writers` declaration that
reserves `deferred_fields` or `pm_format_version` to other authors, or a project runtime pin that
cannot refuse the deferral's item format. Beside a `defer` list already in
effect, progressive mode is withheld too. A clear inherited from the selected `template` is named as the
template's; a value or `defer` in the request overrides it (a `defer` only the clear of the stored field it defers, and a
value the selected type takes as a custom type option never), a schema field's
value under any of its option names included, unless the template also holds
its own value for that field, under another name or through a schema field
that stores it. A template that sets the cleared field through a schema field
storing it, or through a companion (`addTags`, `rank`), conflicts with itself: create refuses that contradiction before
the strict contract, as it refuses every contradiction in its options, and names the template, so no refusal offers a
retry that meets it (pm-t4m959). A clear is judged by the stored field it empties, whichever
name it uses (pm-u3f7di): a clear of a schema field storing `tags` meets the template's own `addTags`, and a clear of a
schema field storing the author (`unset: ["byline"]`) is a clear of the author, which no value overrides, so while the
type or an enforced policy requires the author no retry is offered with that template.
`PmCreateActionOptions`,
`PmUpdateActionOptions`, `CreateOperationOptions` and `UpdateOperationOptions`
type the clearable fields as nullable, so `runCreate`/`runUpdate` accept the
same input as `PmClient.create`/`update`. `update-many` follows the same rule
in every typed spelling (pm-w7clh6): a direct SDK `runUpdateMany`, and
`runAction("update-many")` with flat fields or a nested `update` record, clear a
clearable built-in field given `null` on every matched row and refuse a `null`
on any other built-in update option by name before a row changes, so
`PmUpdateManyActionOptions` types the clearable fields as nullable.
`runAction("update-many")` also refuses, by name, a `null` that would otherwise
be read as absent or stored as text: on a selection or control key (`ids`,
`list`, `update`, `limit`, `offset`, `dryRun`, `rollback`, the checkpoint keys,
any `filter*` key, any key of a nested `list` record), on an outer key beside a
nested `update` record, and on a key that is no declared update option, such as
a schema or extension field (clear those with `unset`). Those refusals belong
to action dispatch; a direct `runUpdateMany` does not add them.
MCP tools are unchanged: they never clear a field from a `null`, so use `unset`
there.
CLI adapters retain `--description -`, append stdin, file flags, and legacy
clear-token compatibility. Values inside CLI `--stdin-json` documents are
literal data, including `"none"` and `"null"`. Explicit CLI flags override
document values and retain CLI interpretation, including legacy clear tokens.
Use explicit clear/unset flags when the intent is to remove a field.

Native create/update/reopen values are checked against the SDK-owned option contracts
before normalization and writes. A malformed append body or option value throws
`PmCliError` with `code: "invalid_argument_value"`, usage exit code 2, the
affected `context.field`, corrective guidance, and `context.changed: false`.
For example, `estimatedMinutes` requires `"45"`, while `priority` accepts a
string or finite number. JavaScript and JSON bridge callers must correct invalid
types instead of relying on coercion. Integrations that previously used `"-"`
to request stdin should read that input themselves and pass the resulting text;
integrations that used `"none"` to clear must migrate to `unset` or `null`.
Direct `runCreate`/`runUpdate` calls require the declared string arrays for
repeatable fields. Generic action dispatch retains its documented scalar-to-array
normalization before invoking those operations.

Adapter authors can import `withCliMutationInput` and
`withLiteralMutationInput` from the SDK root or runtime entrypoint. Both return
cloned option bags and collection values with an in-process input policy. Use
the first only for explicit CLI parsing, and the second for decoded JSON or
other literal data inside that adapter. Existing literal data and already-resolved stdin fields
retain their policy through the clone; no marker is serialized into an item.
Reusing a collection in a fresh CLI option bag does not inherit literal policy
from another call or modify the caller's collection.

Create focus policy is tracked by [pm-gh1577](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1577.toon)
(this tracker record is repository-only and excluded from npm).
Programmatic `create`, `PmClient.create`, `runCreate`, and MCP `pm_create`
ignore saved session focus unless `inheritFocus: true` is supplied. An explicit
parent, a parent from the selected template, or `unset: ["parent"]` takes
precedence. Create receipts report `parent_source: "focus"`; the effective
parent remains in the item and immutable create event. Plan results expose the
effective parent as `plan.parent`. `pm create` and
`pm plan create` enable this convenience by default; `--no-inherit-focus` or
`--parent none` suppresses it (`pm create` also accepts `--unset parent`).
SDK `planCreate` and MCP plan creation follow the same explicit opt-in policy.
SDK scheduling shortcuts follow the same opt-in policy; package scheduling
commands retain their focused creation convenience.

Other create defaults still apply: an explicitly selected template supplies
options before explicit caller values, workspace governance selects the default
type/create mode, the type workflow selects its initial status, priority defaults
to 2, tags to an empty array, and author identity comes from invocation/workspace
policy. There is no implicit saved assignee or tag default outside the selected
template. Importers should supply explicit type, status, priority, tags, assignee,
and parent/unset policy when those values are part of their source contract.

Lifecycle handoff and receipt guidance are tracked by
[pm-gh1465](../.agents/pm/features/pm-gh1465.toon) and
[pm-gh1464](../.agents/pm/issues/pm-gh1464.toon). Register a project-specific
queue with `client.schemaAddStatus("review", { role: ["active"] })`, then call
`client.release(id, { handoff: "review", message: "Implemented; run linked verification" })`.
The SDK atomically changes status and clears ownership in one release history
event, applying project ownership, type-transition, and workflow policies.
`ReleaseMutationOptions` declares the handoff option; `ReleaseResult.handoff`
identifies the source and destination states and evidence. `client.list({ status:
"review" })` selects the verifier queue; context preserves its status without
counting it as in-progress work. The destination must already exist, be
non-terminal, and differ from the configured in-progress status. Handoff needs
a claimed source and evidence message, and cannot be combined with pause.

A successful warning-mode close with missing evidence returns optional
`follow_up: CloseEvidenceFollowUp`. Its `kind` is `complete_close_evidence` and
`suggested_command_args` selects an evidence-only update of the same item and
tracker. Consumers migrating from successful-close `recovery` should read
`follow_up` instead; a successful close never asks for a retry. Failed close
commands retain failure recovery. See [close evidence guidance](CLOSE_EVIDENCE_RECOVERY.md).

### Atomic workspace transactions

Tracked by [pm-4e12](../.agents/pm/features/pm-4e12.toon), with the VCS
acceptance story [pm-8ngt](../.agents/pm/stories/pm-8ngt.toon) and the structured
SDK adapters tracked by [pm-xm7c](../.agents/pm/features/pm-xm7c.toon) and
[pm-kipd](../.agents/pm/features/pm-kipd.toon), versioned batch-local
references tracked by [pm-o8z748](../.agents/pm/issues/pm-o8z748.toon), and
atomic evidence-backed completion tracked by
[pm-cyn0y6](../.agents/pm/issues/pm-cyn0y6.toon).

`commitWorkspaceTransaction` is the public unit-of-work primitive for domain
commands that must coordinate several SDK mutations. A plan supplies a stable
transaction id plus ordered steps. Each step can inspect its durable state,
apply an idempotent forward mutation, and append an idempotent compensation.
The coordinator serializes transaction coordinators with one workspace lock and
records every step durably in `.agents/pm/transactions/sdk/<transaction-id>.json`.
The file holds the plan and the progress when it was last written whole, as JSON.
While the transaction runs, one line per step transition follows that JSON, so
the bytes a step writes do not grow with the batch
([GH-1893](https://github.com/unbraind/pm-cli/issues/1893), tracked by
[pm-gh1893](../.agents/pm/issues/pm-gh1893.toon)). Read progress through
`readWorkspaceTransaction` or `client.itemTransactions.status` rather than by
parsing the file. Each line carries a digest over everything before it, so a file
edited after its first step line is refused with `transaction_journal_invalid`;
only a last line cut short by a crash is ignored. When the file was removed or
changed in size since the last write, the next step stores the whole journal
again. A finished transaction is plain JSON again, as every version reads it.
Finish or abandon an interrupted transaction with this version before installing
an earlier one, which refuses a journal with step lines with the same code.
That lock does not exclude ordinary writers ([GH-1620](https://github.com/unbraind/pm-cli/issues/1620)):
`update`, `close`, `pm comments --add` and every other SDK, CLI or MCP mutation
take per-item locks, so a peer can commit between a step's `inspect()` and
`apply()`. A step that decides from what it read guards its write with an
[expected item revision](#expected-item-revisions): in `inspect()`, take both
the decision data and `item_hash` from one `get()`, then run the write inside
`withExpectedItemRevisions()`. The
write then refuses with `item_revision_conflict` instead of overwriting the
peer's change, and the transaction compensates. The coordinator invokes
`compensate()`, including during recovery, without an expected revision.
Built-in item compensations detect intervening writes. A custom adapter must
fence or reconcile its own compensation, or it can restore a stale value over a
peer's write.
Before invoking a pending step, it also persists that step's durable ownership
marker. Recovery and compensation therefore distinguish mutations begun by
this transaction from matching domain state that existed before the attempt.
Steps that must restore prior values implement `prepareCompensation()`; its
JSON-safe result is stored atomically with that ownership marker before
`apply()` begins and is passed back to `compensate(data)` after a restart.
`apply(captured)`, a repeated `prepareCompensation(captured)` and, as its second
argument, `inspect(recorded, captured)` receive it too. A step that looks its
target up by a name should record the target there and read it back, so that all
of its calls act on one record when another writer deletes or replaces it. Every
call receives a copy: changing it does not change what a rollback restores.
A mutation that finds out only on its way what else it changes awaits the second
argument of `apply(captured, recapture)` before it does: `recapture(data)`
durably replaces what the start captured. An `inspect()` that finds the mutation
stored, but not yet all that follows from it, answers
`{ state: "pending", unfinished: true }`: the coordinator then applies the step
again to finish it, keeps its receipt, and compensates it like an applied one.
`lockTtlSeconds` (default `30`) and `lockWaitMs` (default `3000`) let callers
size the writer lease above their longest expected attempt and choose their
contention budget; both must be positive integers.
Another coordinator, or a snapshot restore, waits until the time the holder asked
for has passed, also when it asks for less itself; only a holder that is proven
dead is replaced sooner. Every journal write is fenced with that lease. An
attempt that took longer and lost the lock stops with `lock_lost` before its next
journal write or the undo of its next step, since another coordinator may continue
the same journal by then. The write of a step is not fenced: one that was under
way when the lease ended, an undo included, still lands. Choose `lockTtlSeconds`
above the longest expected attempt. Repeat the interrupted commit or abandonment
to continue it
([pm-wisa26](../.agents/pm/issues/pm-wisa26.toon)).

If a process stops between the domain write and the journal update, rerunning
the same plan discovers the already-applied step and continues. An ordinary
error switches the journal to compensation mode and runs applied steps in
reverse order, limited to steps whose forward attempt was durably recorded.
Adapters can opt into `compensatePending: true` when `apply()` may fail after
an internal write while inspection still reports `pending`. Such compensators
must handle absent and partial effects idempotently. The default preserves
applied-only compensation; an inspected `compensated` step is skipped.
If compensation refuses, the journal retains its started steps
and recovery data in `compensating` state instead of claiming a rollback.
Compensations are new item-history or relationship events: the
coordinator never deletes or rewrites immutable history. A crash during
compensation resumes compensation before a new attempt begins.

A resumed transaction passes `inspect()` the result it journaled for the step.
Report `applied` with it when tracker state cannot show that the step finished,
for example because it found nothing to change. Only the leading applied steps
count as done; a later one is inspected again when its turn comes, since the
steps before it can still change what it finds. When a crash left a part of a
step behind that `apply()` would repeat, report `state: "pending"` with
`partial: true`: the coordinator runs `compensate()` first and then applies the
step from the start.

Guarded terminal updates are tracked by
[pm-pllp78](../.agents/pm/issues/pm-pllp78.toon). A bulk update's `match` guard
is checked under each item lock and advances to the operation's own committed
key value before its next internal lifecycle write. A stale starting value
still refuses without item or history writes. Item updates opt into pending
compensation and attribute every internal write in immutable history. New
receipts bind the history fingerprint, integer prefix length and exact version, so writes sharing
one timestamp remain distinguishable. Recovery restores exclusively owned
effects and preserves peer-only changes. Mixed ownership, rewritten receipts,
or a peer write before the restore reads the item's history refuse with
`transaction_partial_mutation`. A peer write that lands while the restore
waits for the item lock surfaces instead as restore's own history-changed
conflict, which has no code of its own. Either way the peer's write stands
and the journal keeps recovery data. When the refusal follows a failure of the
same call's apply or inspection, the surfaced `AggregateError` retains both
failures; abandoning, or resuming a journal that is already compensating,
rejects with the compensation's refusal itself. A receipt that records its target's storage id without the
restore point or history fingerprint written beside it is damaged and refuses
with `transaction_journal_invalid`, never falling back to the timestamp check
kept for older receipts. Repeated compensation recognizes
its durable marker even when a peer adds context afterward. Legacy timestamp
receipts remain supported, with ambiguous partial effects refused.

### Expected item revisions

Expected-revision preconditions are tracked by
[pm-gh1576](../.agents/pm/features/pm-gh1576.toon).

Read-decide-write agents and packages guard a write with the revision their
decision was based on. Every current `pm get` / `PmClient.get` read reports
`item_hash`, the SHA-256 of the canonical item document and the same value as
the item's latest history `after_hash` (a field-projected read includes it only
when the selection names the bare `item_hash`, for example `--fields title,tags,item_hash`;
the item-qualified `item.item_hash` still projects a custom metadata field of that name).
`readItemRevision(id)` returns it alone. Take the hash from the same read your
decision uses: a separate read could observe a newer revision than the data you
decided on. Run the write inside `withExpectedItemRevisions`:

```ts
import { PmClient, isItemRevisionConflict } from "@unbrained/pm-cli/sdk";

const pm = new PmClient({ pmRoot });
// Decide from the same read that reports the revision, never from a separate one.
const read = await pm.get(id);
const reason = `Delivered by ${read.item.tags?.find((tag) => tag.startsWith("delivery-pr:"))}`;
try {
  const { result, unchecked } = await pm.withExpectedItemRevisions(
    [{ id, itemHash: read.item_hash! }],
    () => pm.close(id, reason),
  );
} catch (error) {
  if (!isItemRevisionConflict(error)) throw error;
  // error.context.current_revision and error.context.details.changes_since
  // describe what changed; re-read, decide again, retry with the new hash.
}
```

The check runs inside the locked item store, after the item lock is held and
before that write. It therefore covers every item write the wrapped
operation makes: lifecycle commands, annotations, linked files/docs/tests,
dependency edits, `restore`, `delete`, history maintenance (`history-redact`,
`history-repair`, `history-compact`, checked under the stream lock), bulk
transactions and extension commands that mutate through the SDK. A `delete`
advances the expectation to the item's absent (tombstone) revision, and a
`restore` of a deleted item is judged under its own id, so a peer deletion
between the read and the restore refuses instead of being resurrected over. A mismatch refuses that write with `item_revision_conflict`
(exit 4); writes the operation already committed stay durable. The refusal carries `item_id`, `expected_revision`,
`current_revision` and `details` with `changes_since`, the newest
10 history entries after the declared revision
(`op`, `author`, `ts`, top-level `fields`), plus `changes_since_omitted`.
`expected_revision_recorded: false` means no history entry ever had that hash.
Its `required`, `examples` and `nextSteps` re-read the item with `get` and
`history`, naming the tracker the caller selected
([pm-gh1677](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1677.toon);
this tracker record is repository-only and excluded from npm). An explicit
`pmRoot` or `cwd` on `withExpectedItemRevisions()`, and every
`PmClient.withExpectedItemRevisions()` call, add `--pm-path <tracker>`, so the
commands read the same tracker wherever the caller's process runs.
After one of the operation's own writes commits, the expectation advances to
that revision, so a multi-write composition such as `claim --start` does not
refuse itself; an interleaved peer write still refuses the next step. The
result lists `checked` ids and `unchecked` ids that the operation never wrote:
an unchecked expectation proved nothing. Expectations bind to the item's embedded id, so every
spelling that locates the item (a short id, or a case variant on a
case-insensitive filesystem) is guarded. The scope is shared process-wide across the
published SDK entrypoints (`/sdk`, `/sdk/core`, ...), and
`isItemRevisionConflict` checks the refusal structurally, so mixing entrypoints
neither drops a guard nor hides its conflict. Trackers are compared by physical
path (`realpath`), so a symlinked spelling of the same tracker is guarded too. `PmClient.readItemRevision` and
`PmClient.withExpectedItemRevisions` resolve targets inside the client's
extension context, so extension item types bind exactly as `get` reads them,
then run the operation outside it, so its own actions (extension commands
included) activate and dispatch normally. The standalone `readItemRevision` /
`withExpectedItemRevisions` functions use the registrations already active in
the calling context. A deleted item with retained history binds too: its
revision is the empty tombstone its `delete` recorded (the delete entry's
`after_hash`), so a guarded `restore` or history maintenance of a deleted item
can declare it. Bulk `update-many`
and `close-many` keep their partial-success semantics: a stale row fails with
`error_code: "item_revision_conflict"` plus its `expected_revision`,
`current_revision` and the same `details` (`changes_since`,
`changes_since_omitted`) a single-item refusal carries, while fresh rows
proceed. The exported `ItemRevisionConflictRowFields` type declares those row
fields; `HistoryCompactBulkItemResult` and `HistoryRepairAllStreamResult` extend
it. When an `item_store_write` or `item_store_delete` override transforms,
redirects or skips a guarded write, the scope advances to the revision read back
from storage under the item lock: its own next write is admitted, a competing
one refuses. If the item cannot be read back, or its embedded id was rewritten,
the next guarded write refuses (fail closed). When a peer writes while `restore` or history maintenance waits for
its lock, a declared revision turns the generic drift refusal into this typed
conflict. Linked-test result recording (`test --run`, `test-all` with
`test_result_tracking` enabled) stays best-effort, except that a stale declared
revision refuses with `item_revision_conflict` instead of a warning. A guard cannot reach a `--background` test worker,
which runs in another process, so `test`/`test-all --background` with an
expected revision refuses with `expect_hash_background_unsupported`. Only the CLI invocation scope reads `GlobalOptions.expectHash`;
direct `run*` SDK calls ignore it, so guard SDK writes with the functions above
or `runAction`/MCP `expectHash`.

Transports use the same grammar. The CLI's global `--expect-hash <item_hash>`
binds to the command's `<id>`; `--expect-hash <id>=<item_hash>` (repeatable or
comma-separated) names targets explicitly and is required for bulk commands.
MCP tools and `PmClient.run` accept `expectHash` (string or string array) on
every item-writing action, at the top level or inside `options`; either
placement is enforced. A native read action refuses the flag with
`expect_hash_requires_mutation`, and a malformed, supplied-but-empty or `null`
value (for example an unset shell variable) refuses with `expect_hash_invalid`
rather than silently dropping the guard. An expectation no write reached is reported as the
warning `expect_hash_unchecked:<id>:no_locked_write_reached_this_item`. This
precondition guards the gap between an agent's read and its write; lease
fencing ([pm-gh1549](../.agents/pm/issues/pm-gh1549.toon)) still guards the
write itself against lock takeover, and the two compose.

### Schema evolution and workspace history

Tracked by [pm-dijg](../.agents/pm/features/pm-dijg.toon) and
[pm-klo8](../.agents/pm/features/pm-klo8.toon).

`pm.schemaAddField` refuses a registration that stored items decide with exit
4 and one of two typed codes, so a caller never parses the message
([pm-gh1846](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1846.toon);
tracker record excluded from npm). `schema_field_unreadable_items` means items
that are read today would no longer be read once the field is registered as
defined. `schema_field_unchecked_items` means item files or type folders could
not be read, so their stored values were not checked. Each file is read once
and both registries judge the same bytes: an item counts as unreadable only
when today's registry reads what the proposed one refuses, and a file that
could not be read, or that today's registry refuses too, is unchecked. Both carry
`error.context.details` as `{ field, total, sample, truncated }`:

- `sample` holds at most five entries, as many as fit in 2048 bytes of JSON
  (`STORED_ITEM_DETAILS_MAX_BYTES`):
  `{ id, reason }` for an unreadable item and `{ path, kind }` with `kind`
  `file` or `folder` for an unchecked entry.
- `total` counts every entry, and `truncated` says that `sample` holds fewer.
  An entry too long for the budget leaves `sample` empty; the message still
  names it. The CLI fits its redacted copy to the same 2048 bytes again,
  dropping trailing entries, since removing a credential can lengthen one.
- A reason, and `field`, are cut to 240 characters (JSON units). URL userinfo
  is removed before the cut, so a cut never keeps part of a password. Then the
  URL rule decides where the cut ends: words leave its end until the rule keeps
  the sample unchanged, so the CLI never reads a cut, or a whole JSON word the
  ellipsis touches, as a credential. The cut does not depend on the
  invocation, so the SDK and the CLI start from the same sample; the CLI's
  refit after redaction (above) can then only drop its trailing entries.
  The key is in `details.field` only, never a top-level `field`, which reads
  as a flag. A lone surrogate in any sampled text, ids and paths included,
  becomes U+FFFD; ids and paths are never cut.

The message is unchanged and still names the first five as they are, and
`required` and the first next step name the same five, each cut to 240
characters, and count the rest. They name fewer, or leave out the quoted key,
when the URL rule would otherwise read across two cut names, or a name and the
key or the punctuation after it, so each such sentence is one the rule keeps
unchanged; where no name passes, they say "each item the message lists". A
name with a blank at either end is quoted in `required` and the steps, since
the CLI trims each sentence. The unreadable-items step says that the
definition or the stored values must change before a retry, and names no key.
No single change is promised: a definition can store the value under another
key that another definition still reads, normalize a value before judging it,
accept no value at all, or be dropped by the registry, and then no stored
value passes. Neither refusal offers an example or a second route, and the CLI infers none
from the message. There is no `pm get <id>`: an id as stored can name another item once
the CLI reads it (a leading `#` or blank, a bare option such as `json=…`, an
extension's case, a control character), and `details.sample` already carries
each id as stored. There is no `pm validate`: without the invocation's tracker
scope it judges another tracker. There is no staged registration either: it
needs `update` among its commands, the same storage key, and a value the final
rule reads. The CLI's `--json` error output
carries the same `code` and `details`, under a fixed title that it keeps even
where an argument repeats it, and infers no
missing or rejected flag from these messages, since a flag spelled there
belongs to a stored value or a definition (`STORED_ITEM_REFUSAL_CODES`). Where the CLI removes an invocation's
URL credentials from the output, each removed run becomes `[redacted]`, so a
redacted value can pass these bounds. A stored path that itself reads as a URL
credential is masked in `details` without the credential-restoration step when
the invocation carries no credentials; the detail names and a `kind` of `file`
or `folder` are constants it keeps, under these two codes only
(`PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS_BY_CODE`,
`PM_CLI_ERROR_DETAIL_CLOSED_VALUES_BY_CODE`). As for every refusal, the
`--json` output replaces `details` with `details_omitted` (reason
`diagnostic_budget`) when the whole envelope would pass its diagnostic budget,
for example beside a very long `--definition`; the SDK error keeps them
([Expected CLI Errors](#expected-cli-errors)). Its shortest rendering keeps
the code, a `required` cut to 160 characters, the first next step and that
receipt as written where they fit. Where they do not, the receipt is the
first field given up and its name stays in `diagnostic_output.omitted_fields`.
The corrective action and the exit code are given up only where 2026.12.12
gave them up. The receipt's further names are paid for by cutting `code` and
`required` instead. The one exception is where a field cannot fit beside an
accurate receipt even with both cut to four bytes, as when control characters
are written six bytes each. There the field is given up and named, and the
rendering stays within the budget.
Every value `projectPmDiagnosticOutput` keeps is the diagnostic's own, so its
type is the `Partial` view the releases had. Releases up to 2026.12.12 raised
both refusals without a code of their own: the SDK error had no `code`, and
the CLI derived its code from the message (for example
`invalid_argument_value`, `command_failed` or `lock_conflict`), with no
`details`. A caller that supports those releases matches exit 4 there:

```ts
try {
  await pm.schemaAddField("evidence_state", { type: "number" });
} catch (error) {
  const refusal = error as PmCliError;
  if (refusal.code === "schema_field_unreadable_items") {
    const { sample, total } = refusal.context.details as {
      sample: Array<{ id: string; reason: string }>;
      total: number;
    };
    // Correct evidence_state on sample[].id (total items in all), then retry.
  } else if (refusal.code === undefined && refusal.exitCode === 4) {
    // Up to 2026.12.12: the same refusal without a code or details. Its message names the items.
  } else {
    throw error;
  }
}
```

Custom schema definitions can evolve without leaving existing items on stale
type, field, or status values. Use a stable `migrationId`: it names the durable
plan and transaction journal, so retrying after interruption resumes the same
fingerprinted item set instead of planning against partially migrated state.

```ts
const preview = await pm.schemaRenameField(
  "severity",
  "impact",
  { migrationId: "severity-to-impact-v2", dryRun: true },
  "Issue",
);

if (preview.affected_item_count > 0) {
  await pm.schemaRenameField(
    "severity",
    "impact",
    { migrationId: "severity-to-impact-v2" },
    "Issue",
  );
}
```

`rename-type`, `rename-field`, and `remap-status` stage the target definition,
mutate only affected items through the canonical item store, and retire the
source definition. Field collisions and changed concurrent state fail before
data is overwritten. Candidate selection uses the derived metadata index,
including its metadata-key projection for field renames, and falls back to an
authoritative scan when the index is absent or stale.

Workspace singleton mutations are recorded at
`.agents/pm/history/_workspace.jsonl`. The stream uses the normal
`HistoryEntry` patch and before/after hash contract, is protected by its own
writer lock, and caches unchanged verification results during drift scans. The
`writeWorkspaceJsonWithHistory` primitive holds that lock across the singleton
snapshot, atomic write, history append, and any compensating restore, so
competing SDK writers cannot split persisted state from its audit chain. The
stream participates in the history merge driver, appears in `pm activity`, and
can be checked with
`pm history _workspace --verify`. Verification also replays the latest document
map and compares every governed JSON singleton with disk; a valid chain is not
reported healthy when the live document differs. Package authors that persist their own
singleton JSON should call `writeWorkspaceJsonWithHistory`; use
`appendWorkspaceHistoryChange` only when another primitive already owns the
document write. Recovery code uses `inspectWorkspaceHistoryState` for the
read-only classification, `reconcileWorkspaceJsonHistory` only when a terminal
Decision explicitly authorizes adoption of the reviewed disk value, and
`restoreWorkspaceJsonFromHistory` to reject drift and replace the singleton
from a verified version. Reconciliation and restoration append new entries and
compensate failed writes; neither edits historical rows.

```ts
import {
  PmClient,
  commitWorkspaceTransaction,
  type WorkspaceTransactionStep,
} from "@unbrained/pm-cli/sdk";

const pmRoot = "/workspace/.agents/pm";
const pm = new PmClient({ pmRoot, author: "billing-agent" });
const steps: WorkspaceTransactionStep[] = [
  {
    id: "approve-invoice",
    async inspect() {
      const invoice = await pm.get("invoice-42", { depth: "deep" });
      if (invoice.item.status === "approved")
        return { state: "applied", result: { status: "approved" } };
      if (invoice.item.status !== "open")
        throw new TypeError("Invoice must be open before approval");
      return { state: "pending" };
    },
    async apply() {
      await pm.update("invoice-42", { status: "approved" });
      return { status: "approved" };
    },
    async compensate() {
      await pm.update("invoice-42", {
        status: "open",
        message: "Compensate interrupted invoice approval",
      });
    },
  },
];

await commitWorkspaceTransaction({
  pmRoot,
  transactionId: "approve-invoice-42",
  author: "billing-agent",
  steps,
});
```

Logical atomicity is defined at the journal/replay boundary: callers publish a
successful domain result only after the journal reaches `committed`, while
failed attempts converge to compensated domain state. The filesystem adapter is
not a database MVCC layer, so raw readers that bypass the coordinator are not
snapshot-isolated during the short forward/compensation window. Use stable step
ids, deterministic event ids, state-based inspection, and append-only inverse
events. A step may return `undefined` when it has no journal result to retain.
The optional transition observer exposes `step_compensating` immediately before
each inverse mutation, which supports telemetry and semantic failure injection
without coupling tests to storage call counts.
`WorkspaceTransactionInterruptedError` leaves the journal resumable instead of
triggering the normal in-process compensation path. A step throws it where a
read fails that can succeed later, and a crash-boundary test throws it from the
transition observer. The rows of an item batch throw it for an I/O error of any
read before their first command starts, with that error as its `cause`, so the same call finishes
the batch once the file can be read ([pm-6qfx5v](../.agents/pm/issues/pm-6qfx5v.toon)).
A damaged history, a refused precondition and an error of the path itself, such as
`ENAMETOOLONG`, stay failures.

Extension commands receive the same coordinator as
`context.sdk.commitWorkspaceTransaction(...)`, already bound to the invoking
tracker root. The bundled `pm-vcs` merge command is the reference implementation:
it commits the changeset lifecycle transition and `commits_to` relationship
together, compensates both streams on failure, and resumes a crash or a
previously compensated retry without package-private file access.

For the ubiquitous "commit N item mutations atomically" case (bulk import,
bulk sync), `commitItemMutations` wraps the coordinator so callers describe
the mutations instead of hand-writing a step array. The helper wires the
crash-consistency contract for you: creates use their resolved stable `id` as
the idempotency key and are compensated by closing the item (or deleting it
with `createCompensation: "delete"`). A rollback close completes no work, so it
skips close validation and does not auto-unblock the items the compensated
item blocks: those may be other writers' items, and keep it as a closed
blocker. The dependents that a closing row unblocked are a part of that row
([pm-22pvb2](../.agents/pm/issues/pm-22pvb2.toon)): its receipt names them in
`dependents`, the history entry of each names the step, and undoing the row
blocks them again once the item itself is as it was before the row. One that an earlier
row of the batch had written, and nobody else since, goes back to what that row left in
any case, because the undo of that row needs it ([pm-1z9zue](../.agents/pm/issues/pm-1z9zue.toon)). Where another writer changed
such a dependent meanwhile, only the fields that unblocking changed and nobody
changed since return, and where another writer closed the item again, the
dependents that this undo had blocked are unblocked again too. A batch that
stopped after a closure but before the unblocking finishes it when it resumes;
a dependent that the row had unblocked and somebody blocked again stays blocked,
and so does an item whose history shows that somebody blocked it after the
closure, or another one that a peer created at the id of a dependent. Where the
receipt names no dependents yet, the times in both histories decide, so the
clocks of the writers have to agree. An item that was blocked before the closure
is unblocked even if somebody made it wait for the closed one only afterwards.
One whose history no longer shows that, as after a compaction in between, stays
blocked, and so does one that was blocked in the same moment.
Where it names them, every entry after the last one it knew counts as later, also one
that a git merge or a salvaged history brings in during the pause, so an item that
such an entry blocked stays blocked. One that a merge sorts in before counts as earlier.
Once another writer ends a wait that a dependent had again, for an item it had
waited for before, an undo no longer changes it. A block that names no item is
such a wait only where a link of the closed item had made the dependent wait.
A note of the unblocking that somebody changed stays as well.
The receipt holds the blocked fields themselves, every item the dependent waited
for, whether a link of the closed item made it wait, and the open status and the
note that the row gave, so an undo rebuilds nothing from the history of the dependent, and a changed
`workflow.open_status` does not mislead it. It reads the history to tell which writes happened.
Where the file cannot be read, a resume or an undo stops with a
`WorkspaceTransactionInterruptedError`, and the same call finishes it later. Where a
failed row had started the undo, the call rejects with an `AggregateError` whose
`errors` hold the row's error and this one, and `abandon` or the same call finishes the undo.
A history that can be read but is damaged, as by a merge conflict, counts as an
empty one, so the item alone decides. A kill between an item file and its history entry can mislead it
([pm-eqlsg9](../.agents/pm/issues/pm-eqlsg9.toon)). On a dependent that takes
another writer's change as well. On the item of the row the kill is enough: a
closure without its entry stays when the batch is undone, a resume then leaves
the dependents blocked, and a rollback without its entry is refused each time it
is repeated. Compare the items of such a batch before you go on.
While a batch is unfinished, history maintenance leaves the items it names as
they are ([pm-1o19vg](../.agents/pm/issues/pm-1o19vg.toon)): `historyCompact`,
`historyRedact` and `historyRepair` refuse a rewrite of recorded entries with
`history_transaction_unfinished` and list the batches in
`context.transaction_ids`, and bulk compaction skips these streams. A repair that
only appends runs, as does one with `salvageTail`, which removes only a damaged
end that no reader accepts. With `force` the rewrite runs and names the batches
in its warnings; it can remove what they need to be finished or undone. A retry
refuses a started row with `transaction_partial_mutation` when a forced rewrite
left no proof whether the row wrote; a close or release row counts as done where
its item is closed or released. Inspection decides
ownership from immutable history: an existing item counts as the row's own create only when
its history opens with a create carrying that transaction step's marker (a
marker match, which a create copying the marker can imitate until
[pm-ze28j4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ze28j4.toon)
lands), and every create outcome
reports a `disposition`, except in a replay of a batch committed before
dispositions existed, which returns its stored results unchanged (see
[Create ownership](#item-transaction-create-ownership)). A retry refuses
with `transaction_create_compensated` while a creation's latest closure belongs
to compensation, even if its close prose was edited. Review its immutable history
and explicitly reopen it before retrying; the SDK preserves later lifecycle
decisions instead of silently reopening the item or reporting it committed.
A later explicit user close or status update takes precedence over the earlier
compensation close and is preserved when the transaction resumes.
The outcome of an update, close or release row also carries what the single
command reports for that change: `released_claim` when an update or close row
cleared another principal's claim, `completion` and `follow_up` for a close row,
and `warnings`. A member is absent when there is nothing to report. A release
row with `pause` returns the item to the open status first, and a close row with
`releaseAssignment` releases the claim after it closed the item. Where both
changes are needed, the row is two writes: a batch that stopped between them
runs the missing release when it resumes, and a rollback undoes both. The row
releases the claim of whoever held the item after its first write, also when
that holder claimed it again since. The one exception is a row with `pause` after a
close ended the batch author's own latest claim on the item. If the holder that
the first write left has claimed the item again, a resumed row keeps that claim,
with the warning `release_claim_ended_by_close`. A new row is refused before its
first write while another principal holds the item. The claim of anyone else is
kept, and the row is then done without the release.
The row is refused before its first write when the file of its item records
another id, because the release would reach the item with that id. A
close row whose item was closed before the row started is taken for done and
releases nothing. A resumed batch keeps the receipts its journal recorded and
never runs a recorded row again; a row written or half written just before the
interruption, with no recorded result, reports only `id` and `op`, and the
warnings of a release it still ran. A row of two writes that
kept the claim of someone else reports only `id` and `op` as well
([pm-dox5dd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-dox5dd.toon)).
Each row's history event names its step in `context.item_transaction_step`,
which recovery reads to tell an applied row. Its message is the `message` of the
row, or the same step marker where the row gives none. A create row that unsets
fields appends ` | explicit_unset=` and their names to either. Only the events of a
rollback, and of a create row applied again after its rollback deleted the item,
name the step in the message alone. The marker is never
stored as a close reason. While `governance.require_close_reason` is on, an
update row that closes an open item needs `closeReason`, `message` or a schema
field that stores the reason, or it is refused with `close_reason_required`. In
a new batch that happens before the first write for the first update or close
row that can close a stored item. A release row with `pause` in a workspace whose
open status is its close status, a later row of the same item, a row whose id can
also reach an item that an earlier row creates, a create row with a closed
status, and a row of a resumed batch are refused by their own write, which undoes
the batch. Finish a batch with the release that
began it or a later one: releases up to 2026.12.25 look for the step in the
message alone, so they would run a row that has a message of its own a second
time. Those releases also let a hook's own write to the item of a running row
name that row's step. Finish or undo a batch before the upgrade when an
extension writes items from its hooks.
Updates are compensated by restoring the captured pre-mutation version; closes treat an already closed target as
applied and are likewise compensated by version restore; releases restore the
prior claim when a later step fails. A version-restore receipt records the
storage id the row changed, which the row's write and every later inspection use
as well. Releases up to 2026.12.26 looked the id up again for the write; a row
they wrote on another item is adopted there, and a rollback refuses it with
`transaction_partial_mutation`, because nothing recorded that item's state before.
Rollback restores exactly the recorded item (a target
already absent when rollback reads it, such as one a peer deleted, is not
restored, and the step counts as compensated): the
restore resolves that storage id alone, never another item the store's lookup
would reach from the same operand (a prefix spelling, a stripped leading `#`,
a lowercased spelling). A peer write to it after rollback read it is never
overwritten: it refuses with `transaction_partial_mutation`, or, when it lands
while the restore waits for the item lock, surfaces as restore's own
history-changed conflict, which has no code of its own. So a prefix change while the batch runs
cannot point the rollback at another item. The recorded id may be any id
the store holds, including an imported one create would not accept for a new
item; a damaged journal whose recorded id names no single storage file refuses
rollback with `transaction_journal_invalid` before any path is built from it.
A receipt recorded before the id was retained restores the row's id as
rollback resolves it. The journal step identity includes a
canonical mutation fingerprint, so reusing a transaction id with changed
payload fails before new work. A stable
`transactionId` makes interrupted batches resumable across processes and
agents.

When a direct SDK operation must observe extension-owned item types, fields,
hooks, parsers, or services, wrap it with `runWithActiveExtensions`. The scope
loads and tears down the workspace extensions once, serializes the global
registries across concurrent requests, and is reentrant: SDK primitives called
inside the callback reuse the active scope instead of attempting a nested
activation cycle.

A scope belongs to the tracker it was opened for (pm-zi34i1). Nested work for
the same tracker, under any path spelling that resolves to the same directory,
reuses the scope without a second activation, including a nested extension
action. Nested work for another tracker (`runAction`, `runWithActiveExtensions`,
`runInActiveExtensionScope` and `PmClient` item-transaction methods) activates
that tracker's extensions in request-local registries for the nested call, so
its guards and extension fields judge the write and the caller's registrations
are back afterwards. `runAction` publishes the scope its own dispatch holds: a
command handler, including one dispatched with an explicit `cwd`, can start
nested work for its tracker without waiting for a second activation slot.

Three rules bound that reuse. A nested call that passes `noExtensions: true`
runs in empty registries even for the scope's own tracker, so the per-call
override holds under a caller's live scope. A nested call cannot change the
process working directory, which needs exclusive use of the activation gate
its caller holds: a `cwd` naming the current directory is accepted, any other
is refused before dispatch with `context.reason = "nested_cwd_unavailable"`;
address the tracker with `path` instead. A scope ends when its callback
settles: a timer or promise it left behind activates for itself instead of
reusing registrations that were already torn down, under a still-open
ancestor scope's slot when there is one and through the gate otherwise. Await
nested work inside the callback that started it; work left running after
every enclosing scope has settled no longer holds the activation gate. An
injected extension-host client (`context.sdk.client`) shares its host's
registrations for the host's tracker only; a call it addresses to another
tracker is activated and judged like any other nested call, and so is a call
it makes from work resumed after the scope it was captured in has settled,
because that context no longer carries the host's registrations. Its direct
item transactions take the same decision as its dispatched actions. An `activate()` or
`deactivate()` callback that runs SDK work for its own tracker inside a nested
activation is refused with `context.reason = "extension_scope_not_ready"`,
because that tracker's guards are not all in place. A relative
`cwd` is resolved once, before activation, so the scope records the tracker
that was activated.

`runInActiveExtensionScope(pmRoot, run)` is the reentrant form for code that
writes through the item store without dispatching an action: it reuses the
caller's open scope when that scope belongs to `pmRoot`, and otherwise
activates that tracker's extensions for the one call. The SDK's own `finalize`
step uses it, so guards and extension fields judge the write the same way
whether or not the caller opened a scope.

```ts
import {
  commitItemMutations,
  runWithActiveExtensions,
} from "@unbrained/pm-cli/sdk";

await runWithActiveExtensions({ cwd: projectRoot }, () =>
  commitItemMutations({ pmRoot, transactionId, author, mutations }),
);
```

```ts
import { commitItemMutations } from "@unbrained/pm-cli/sdk";

const result = await commitItemMutations({
  pmRoot,
  transactionId: "sync-jira-batch-2026-07-19",
  author: "jira-sync",
  mutations: [
    {
      op: "create",
      id: "jira-1042",
      options: { title: "Imported: fix login flow", type: "Issue" },
    },
    { op: "update", id: "pm-a1b2", options: { priority: "1" } },
    { op: "close", id: "pm-c3d4", reason: "Resolved upstream in Jira" },
  ],
});
// result.results is keyed by outcome key (position, op, target): { "1-create-jira-1042": { id, op, disposition }, "3-close-pm-c3d4": { id, op, completion }, ... }
```

`commitWorkspaceTransaction` remains the escape hatch for arbitrary domains
(relationship events, foreign stores, mixed-step plans); `commitItemMutations`
covers the item-mutation 90% case with correct-by-construction wiring.

##### Finalization steps

An importer often has to write fields that `update` reserves for the lifecycle
commands: exact source clocks (`created_at`, `closed_at`, `completed_at`), a
terminal `status` with its `close_reason`, or extension fields. Writing them
beside the transaction (for example from an `onTransition` observer) leaves an
event the transaction does not own, so a later failure refuses compensation
with `transaction_partial_mutation` and the tracker stays half-imported. A
`finalize` row makes that write a journaled step (GH-1656):

```ts
await commitItemMutations({
  pmRoot,
  transactionId: "github-import-1042",
  author: "pm-github",
  mutations: [
    { op: "update", id: itemId, options: { title: "Fix login flow" } },
    {
      op: "finalize",
      id: itemId,
      set: {
        status: "closed",
        close_reason: "Closed on GitHub as completed",
        created_at: "2025-03-01T09:00:00.000Z",
        closed_at: "2025-03-04T16:20:00.000Z",
        github_number: 1042,
      },
      unset: ["assignee"],
      match: { key: "github_url", value: issueUrl },
    },
  ],
});
```

- `set` writes each front-matter field as given and `unset` removes fields
  (a field the item format always stores, such as `tags`, is left empty). A
  row needs at least one of them. Values are retained in the journal, so they
  must be plain JSON data (no class instances, sparse arrays, or `__proto__`,
  `constructor` and `prototype` keys) and must not be secrets.
- Field names are letters, digits and underscores, so an extension field keeps
  its registered spelling (`legacyId`). `id`, `updated_at`, `pm_format_version`
  and `type` are refused: the writer
  derives the first three, and `type` selects the storage location, so it
  changes through an `update` row. `null` is refused; remove a field with
  `unset`.
- The patched document is read back through the item reader under the
  workspace schema before it is stored, and every `set` value must be stored
  in its own JSON shape, an array with every entry. A value the reader
  refuses, or one that normalization would drop, shorten or replace
  (`tags: "a"`, `tags: [1]`, duplicate tags, a blank `assignee`), or a set
  field named like a part of the item format (`front_matter`), refuses the
  step with `finalization_invalid_document` and writes nothing. `unset`
  refuses `body` and `front_matter` at admission. Other
  canonicalization (tag order, status aliases, trimmed strings) applies as it
  does for every write.
- A finalization is a raw front-matter write. Workflow policies and
  `beforeMutation` guards judge it, with the workspace's extensions active on
  every call path, but the checks the lifecycle commands add (dependency target
  resolution, close validation, deferral rules) do not run. Use `update`,
  `close` and `release` rows for everything those commands can express.
- A deferral that the same write resolves (`assignee` set beside a
  `deferred_fields` entry for `assignee`) is pruned by the store, so the row is
  refused as not stored as declared.
- `match` is re-checked under the item lock and refuses with
  `upsert_match_changed` when the item no longer carries that field value.
  `force: true` overrides the assignee-ownership check, as it does for an
  update.
- The step is compensated like an update: the journal captures the version
  before the write and a failure restores it. The ownership guard is unchanged,
  so a write by anyone else between the finalization and its compensation
  still refuses with `transaction_partial_mutation`.
- The event is recorded under the native `import` history operation, with the
  step marker as its message and in `context.item_transaction_step`. Mutation
  guards and workflow policies judge it as an `import` operation.
- Every finalization appends its event, even when no field changes. The event
  is what recovery reads, so a completed row is adopted and never re-evaluated
  against state a later row produced. Leave a row out of the batch when the
  plan already knows it changes nothing.

`finalize` is an SDK row. Structured mutation documents (`pm item mutate`, MCP
`pm_mutate`) accept `create`, `update`, `close` and `release` only.
Update mutation options use the same lossless acceptance-criteria contract as
the CLI: criteria are stored in one string with semicolons as boundaries, so
each `addAc`/`removeAc` entry must be semicolon-free. Every removal must match or
the complete mutation rejects with `acceptance_criteria_remove_unmatched` and
structured `unmatched` recovery data. Whole-value `acceptanceCriteria`
replacement is mutually exclusive with additive edits and returns an
`acceptance_criteria_replaced:<before-count>:<after-count>` warning when it
changes existing criteria.

Create and update mutation options also resolve every newly supplied local
dependency target before persistence. Use `source_kind: "external"` for a
cross-workspace endpoint. A staged local import must opt in with
`allowUnresolvedDeps: true`; successful results then retain one
`dependency_target_unresolved:<id>` warning per missing target. Bulk dry-runs
perform the identical validation before producing a plan.

`parseItemMutationBatch` is the strict legacy JSON boundary for that primitive. It
accepts either a non-empty mutation array or `{ "mutations": [...] }`, derives
allowed option names from the exported create/update/close command contracts,
and rejects unknown row or option keys with a did-you-mean diagnostic before a
workspace lock or write is attempted. This lets embedded tools expose the same
safe batch format without duplicating validation:

```ts
import {
  commitItemMutations,
  parseItemMutationBatch,
} from "@unbrained/pm-cli/sdk";

const mutations = parseItemMutationBatch(batchJson);
await commitItemMutations({
  pmRoot,
  author: "sync-agent",
  transactionId: "upstream-sync-2026-07-20-001",
  mutations,
});
```

For coherent heterogeneous specifications, use
`resolveItemMutationDocument`. It accepts the legacy array or a versioned
`{ schema_version: 1, mutations }` document. Create rows may declare a unique
`ref`, omit `id`, and use exact `@ref` values in target ids, `parent`,
`blockedBy`, and dependency `id` fields. Omitted ids are derived from the
transaction id, alias, and workspace prefix; explicit ids are normalized.
Malformed, duplicate, unknown, and cyclic references fail before tracker
mutation. Commit the returned mutations and retain its alias-to-id receipt:

```ts
import {
  commitItemMutations,
  resolveItemMutationDocument,
} from "@unbrained/pm-cli/sdk";
import path from "node:path";

const pmRoot = path.join(process.cwd(), ".agents", "pm");
const specificationJson = JSON.stringify({
  schema_version: 1,
  mutations: [
    {
      op: "create",
      ref: "initiative",
      options: { title: "Initiative", type: "Epic" },
    },
    {
      op: "create",
      ref: "delivery",
      options: {
        title: "Delivery",
        type: "Feature",
        parent: "@initiative",
      },
    },
  ],
});

const resolved = resolveItemMutationDocument(specificationJson, {
  transactionId: "specification-2026-08-05-001",
  idPrefix: "pm-",
});
await commitItemMutations({
  pmRoot,
  author: "specification-agent",
  transactionId: "specification-2026-08-05-001",
  mutations: resolved.mutations,
});
```

For imports, use `planItemMutationDocument` (tracked by
[pm-gh1456](../.agents/pm/features/pm-gh1456.toon)). It reads the workspace
schema so declared custom fields route through their option targets, accepts
JSON Lines and op-less create documents (records shaped like `pm create
--stdin-json` input, optionally wrapped as `{ ref, item }`), synthesizes
`row-<n>` aliases for records without `ref`/`id`, derives a stable
`transaction_id` from the document bytes when none is supplied, and resolves
`upsertKey` against existing items so matching create records become updates;
core camelCase option names (such as `acceptanceCriteria`) and declared field
keys or option targets resolve to the stored metadata key before candidate
reads and lock-held guards.
An explicitly supplied blank `upsertKey` is a usage error; omit it to select plain creation.
Unrelated extension metadata keys retain their exact spelling, including camelCase.
Item documents also accept known core camelCase option names, including inside
`{ item }` wrappers. Exact stored metadata keys win when both spellings appear.
Records that match nothing carry a `unique` guard that `commitItemMutations`
re-checks under the writer lock and refuses with `upsert_key_conflict` when a
concurrent writer created the key value after planning (a retried row whose own
item a peer restored is judged `recovered` before that check, which would find
the item itself, and a `createConflict: "refuse"` row refuses another writer's
item at its own id with `transaction_create_conflict` before it); matched records become
updates carrying a `match` guard checked against the locked target document,
after acquiring its item lock. It refuses with `upsert_match_changed` when the
target's key changed in between, including changes made by ordinary item updates.
Successful update, close and release steps invalidate cached unique-key scans
inside a mixed batch, so subsequent creates see the current persisted values,
including changes to earlier creates in that batch.
Every create also advances cached scans from its returned metadata, including
unguarded creates and records guarded on a different key, without a new project scan.
The returned `rows` receipt maps every input record, in order, to its resolved
`id` and `op`:

```ts
import {
  commitItemMutations,
  planItemMutationDocument,
} from "@unbrained/pm-cli/sdk";

const plan = await planItemMutationDocument({
  pmRoot,
  input: [
    '{"title":"Imported A","type":"Task","external_id":"ext-1"}',
    '{"ref":"b","title":"Imported B","type":"Feature","parent":"@row-1","external_id":"ext-2"}',
  ].join("\n"),
  upsertKey: "external_id",
});
const result = await commitItemMutations({
  pmRoot,
  author: "import-agent",
  transactionId: plan.transaction_id,
  mutations: plan.mutations,
});
console.log(plan.transaction_id_source, plan.rows, result.recovered);
```

After a successful commit, reuse its transaction id and unchanged resolved
mutation plan to replay it (`recovered: true`). A formatting-only edit changes
the derived id; pass the original id explicitly to replay an unchanged plan.
The planner excludes items created by that transaction from upsert matching,
retaining those create rows.
If document edits, external matches, or schema context change the resolved
plan under that committed id, the coordinator refuses with
`transaction_plan_mismatch`; use a new transaction id for the changed import.
Corrupt journal JSON, stored schema version/transaction identity, lifecycle state or metadata instead refuses with
`transaction_journal_invalid`. Preserve and inspect or restore the journal;
starting a new id can duplicate work whose durable state cannot be verified.

`buildItemCompletionMutations` creates the ordered evidence/update, close, and
release plan for inspection. `commitItemCompletion` executes that plan through
the same durable coordinator, restoring annotations, linked artifacts,
lifecycle fields, and claim ownership on failure. It is the SDK primitive
behind `pm item complete`.

Host-bound batch and recovery APIs are tracked by
[pm-gh1598](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1598.toon) and
[pm-gh1597](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1597.toon)
(tracker records excluded from npm). A `PmClient` acquired from an
extension host supports the same batch coordinator without reconstructing its
tracker root or overriding the host author policy:

```ts
const plan = { transactionId: "sync-42", mutations };
const preview = await client.previewItemMutations(plan);
await client.commitItemMutations(plan);
const receipt = await client.itemTransactions.status("sync-42");
```

The client's `previewItemMutations`, `commitItemMutations` and
`itemTransactions.match` take their options and rows as supplied when called,
before any await: each declared option is read once (a getter on an options
class is kept, and a method stays bound to its object), and each plain-data
row is copied, so a caller that edits or reuses its rows or options while the
call is pending changes nothing a preview or commit judges or writes from a
copied row; an object
two fields share is copied once, as shared, and a null-prototype object keeps
its null prototype, so the validator judges the shape supplied. `match` alone checks the rows again
when the call completes, so a copied row whose edit changes its operation,
target or payload gives `different_rows`, as described below. A row a copy would change (one with accessors,
non-enumerable or symbol-keyed properties, class instances, a proxy or a
cycle) is left as supplied, so the batch validator judges the
row itself, as it does for a direct SDK call. A direct `commitItemMutations` or
`previewItemMutations` call copies every row before its first await, but the
client hands such a row on only after its own setup, so an edit to it (or to
an accessor's backing value) while a client call is pending can reach what it
judges; fixing those rows at entry is tracked by
[pm-yp5lim](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-yp5lim.toon). Every refusal arrives as a rejection of the
returned promise, never a synchronous throw: an option whose read throws
rejects the call with that error (a thrown value that is not an error arrives
as an `Error` whose `cause` is that value), so a batch never runs without a control its
caller declared, and missing options or malformed rows are refused by the
batch validator.

Preview and status setup use configuration-only source reads, so activation
does not open optional schema files before preview validates their storage.

Each mutation in a newly staged batch contributes a `records` row with its
original `index`, canonical `id`, operation, and full public `item` projection
including body after the complete batch. Repeated targets therefore show the
same final staged state. `execution` distinguishes a newly `applied` mutation
from `adopted` existing state; adopted values do not certify the unused create
options. `commit_time_fields` lists JSON pointers to potentially
regenerated clocks, conservatively including existing or explicitly supplied
clocks. These preview values are observations, not reserved commit values.
Compare normalized intent separately from those clocks; commit still evaluates
current state, attribution, extension policy and concurrency. A committed replay returns an empty
`records` array, not a reconstruction of its original write values. While the
committed journal is retained, replaying the identical plan performs no item
write; changing its ordered payload under the same id refuses with
`transaction_plan_mismatch`. If transaction GC removes that committed journal,
the coordinator can treat its id as new; replay guarantees do not survive that
removal.

The workspace transaction lock serializes transaction coordinators. Ordinary
SDK and CLI item writers can still interleave between a step's read and write;
the lock does not provide a general read-decide-write critical section.

New item journals retain their original mutation plan and compensation policy.
History redaction does not rewrite transaction journals: values removed from
item history can remain in interrupted or abandoned journals. GC retains those
recovery receipts. Do not include secrets in batch mutations. The receipt of a
closing row also copies the blocked reason, the unblock note and the links of the
dependents it unblocked, which no row has to name. A committed journal keeps them,
also after a redaction of the item, until transaction GC removes it. `pm gc`
takes only journals older than `checkpoints.retention_days`, 14 days unless you
lower it; a direct call of `runWorkspaceTransactionGc` uses the `retentionDays` it
is given, so a shorter one makes a committed journal eligible earlier.
The status receipt contains the validated journal and a SHA-256 `planDigest`
over its ordered payload-bound step identifiers. Started/completed lists report
persisted coordinator progress: a crash after apply but before recording can
leave an applied step listed only as started. Recovery re-inspects durable item
history before compensation. No retained journal returns `undefined`; corrupt
journals refuse instead of appearing absent.

```ts
await client.itemTransactions.supersede("interrupted-sync", "sync-43", {
  reason: "Re-plan against the current item revision",
});
// Read current items and build the replacement only after retirement succeeds.
await client.commitItemMutations({ transactionId: "sync-43", mutations: replanned });
```

`abandon(id, { reason })` durably fences forward replay before compensating
interrupted owned effects in reverse order,
records a workspace audit event, and marks the identity `abandoned`. Retirement
upgrades the journal to schema version 2 so older coordinators refuse the pending
intent instead of silently resuming it.
`supersede(id, newId, { reason })` performs that retirement and records the
replacement identity; it does not atomically commit the replacement plan or
reserve its id. Repeating the same retirement is idempotent. Committed journals
cannot be abandoned. A pending-retirement refusal keeps the
`transaction_abandoned` code, reports `retirement.state: "pending"` and the
recorded `superseded_by` value (`null` for abandonment without a replacement),
and explains how to retry the original intent. Finish that retirement before
re-planning. During compensation, a later peer edit refuses with
`transaction_partial_mutation` and retains recovery data; it is never silently
overwritten. Legacy journals without a retained item plan require the original
plan and adapter for replay. Abandoned receipts remain retained by transaction
GC, including pending retirement intents, so their identities cannot silently
become reusable. Mutation inputs are copied before coordinator admission; later
caller edits cannot change the payload whose identity and recovery plan were
recorded.

`previewItemMutations` validates an ordered plan with the same transaction
coordinator and lifecycle primitives as apply, using a disposable copy of the
tracker. Earlier staged creates, evidence updates and closures participate in
later validation. Existing journals retain the coordinator's replay and
plan-identity behavior. The preview coordinator writes no source item, history,
claim, lock or journal data, so it also works in a tracker that can only be read
([pm-preview-read-only-tracker](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-preview-read-only-tracker.toon); tracker record, not in the npm package). Active declarative extension registrations are preserved;
executable extension guards, hooks, service overrides, and package command
handlers remain disabled. Package-backed `--template` create input cannot be
semantically previewed through its package handler; expand it into explicit core
mutation options before preview.

Actionable previews are tracked by [pm-ekf2gu](../.agents/pm/issues/pm-ekf2gu.toon),
[pm-fa9olc](../.agents/pm/tasks/pm-fa9olc.toon), and
[pm-jhkzk0](../.agents/pm/features/pm-jhkzk0.toon).
`previewItemMutations` returns `warnings` grouped by zero-based operation
`index`, canonical `id`, and `op`. These are the original create lifecycle
warnings, including advisory `likely_duplicates` and duplicate-recovery tokens.
Earlier staged creates participate in later duplicate checks. Strict policy
still refuses duplicates; preview never changes the configured policy.

For a document resolved with `planItemMutationDocument`, call
`previewItemMutationDocument({ pmRoot, author, plan })` from the aggregate SDK.
It returns `{ validation, rows }`; affected rows retain their source `index`
and `ref` and gain `warnings`. Rows without warnings omit that property. The
input plan stays unchanged. Both `pm item mutate --dry-run` and MCP `pm_mutate`
use this same projection. A `replayed_committed_plan` has no newly evaluated
warnings; an empty warning list in that state does not certify current policy.

Staging excludes derived `search` and `locks` content and unrelated runtime state,
plus `extensions/<directory>/node_modules` dependency trees. These trees are
excluded before entry inspection or traversal, including dependency links;
configured schema files and registered item folders take precedence and retain
the regular-file safety checks even inside a dependency tree. Extension source,
manifests and managed-package metadata remain in the snapshot. The receipt
declares `derived_extension_dependencies_excluded` among its unresolved commit
constraints because executable package dependencies are not validated.
Staging retains registered item folders, explicitly configured schema files, and
`runtime/session.json` for core focus and inherited-parent semantics. Root-layout
trackers copy only tracker-owned files and directories, including standard and
custom item folders and configured schema files; unrelated project content is
excluded. Preview accepts regular files and directories. Entry checks reject
existing interior symbolic links and special files; an explicitly selected root
link is resolved once to establish the tracker boundary. Absolute configured
schema paths inside that resolved boundary are
remapped only in the staged settings. Schema files configured outside the
tracker fail with `transaction_preview_external_schema`; relocate them inside
the selected tracker root before retrying.

`transaction_preview_non_regular_file` includes `preview_storage` in SDK error
context and the CLI JSON error envelope. It reports a fixed `storage_area`,
`entry_redacted`, and, when safe, `relative_entry` using `/` separators relative
to the selected tracker root. Coordinates are limited to 160 ASCII characters
from letters, digits, `.`, `_`, `-`, and separators. Absolute paths, traversal,
control characters and overlong or otherwise unsafe names are withheld; the
storage category remains available. Diagnostics never include link targets.
Inspect that entry without following links, restore the intended regular file
or directory, and retry the dry run. Native filesystem errors retain their
existing diagnostics.

Preview requires trusted, stable directory entries and ancestors. Where Node
exposes `O_NOFOLLOW` and `O_NONBLOCK`, descriptor opens request those POSIX guards.
Windows retains entry checks, regular-file descriptor checks and snapshot
comparisons without these flags. Portable Node APIs do not pin directory entries
or ancestors, and later fingerprints cannot prevent hostile path redirection
before a read. Use a caller-owned isolated copy when an untrusted actor can
concurrently replace workspace paths.

Durable source bytes are fingerprinted before and after copying and compared
with the staged copy. An inconsistent copy or a file disappearing during the
scan fails with `transaction_preview_snapshot_changed` and can be retried.
File contents are hashed in bounded streams so large history files do not
require whole-file buffers. `PmCliError` failures from staged step inspection,
compensation preparation and apply preserve their lifecycle classification and
include a structured `transaction_operation` with the zero-based index,
operation and requested target ID from the mutation plan, after any batch-local
reference resolution. That ID need not be prefix-normalized. Native errors and
compensation or recovery failures retain the coordinator's error semantics; if
compensation also fails, its `AggregateError` preserves the decorated primary
error.

CLI `item mutate --dry-run`, `item complete --dry-run`, and MCP `pm_mutate`
with `dryRun: true` share this validation. CLI structured previews use
`runWithConfigurationOnlySettings(pmRoot, run, isEnabled?)` across bootstrap,
command execution and error cleanup. The optional predicate defaults to enabled.
Scoped settings reads validate `settings.json` and
merge inline configuration with defaults, without loading or scaffolding optional
schema files, running settings-read hooks, or consulting or populating hydrated
settings caches. Only selected bootstrap/action tracker roots, the actual global
tracker root, and their resolved aliases are scoped.

Nested async-local scopes compose through new policy layers without modifying
their ancestors. Matching-root reads evaluate live predicates, so returning
`false` disables that layer while an enabled caller-owned ancestor can still
protect the same root. Concurrent invocations keep separate policies, and scopes
restore when the callback returns or throws. A layer also expires once the
`runWithConfigurationOnlySettings` call itself has completed (reactions the
callback attached to its own returned promise still run inside the scope): a
continuation created inside the scope and run afterwards
(for example a read an extension deferred during a preview's activation) reads
the tracker normally, including file-backed schema fields, unless an enclosing
scope is still running. Staged and unrelated roots retain
normal settings behavior, including schema-file hydration.

CLI bootstrap conservatively protects normalized invocations in the `item`
namespace that contain a literal `--dry-run`, before extension option contracts
are available. These settings policies cover command registration, invocation
base-settings reads and parser-error cleanup. The earliest root `preAction` hook
then settles invocation-owned policies from the actual selected command path and
effective `optsWithGlobals()` values, before host-owned consent, migration and
telemetry preparation. The real parser owns required-option values, `--`
boundaries, positional child selection and inherited option precedence. For
example, an extension's required `--package-note --dry-run` consumes `--dry-run`
as its value. Without a separate preview flag, ordinary apply disables its own
policy layers and resumes normal source/global settings hydration, consent,
identity initialization and migration preparation. Explicit caller-owned layers
remain effective. Genuine previews remain scoped when extension options are
present.
Structured CLI previews skip host-owned extension
migration execution, first-use telemetry consent persistence and installation-ID
initialization. Pending migration effects on a later commit remain unvalidated.
Existing consented telemetry with a persisted identity still
enters derived local queues; preview schedules no flush worker, and later normal
commands retain delivery. Normal CLI extension discovery and activation happen
before staged execution and retain their existing policy. CLI parser/preflight
overrides and before/after-command hooks are also outside staged
suppression; `--no-extensions` disables those executable paths.

`ItemMutationPreviewValidation`
reports `validated: true, state: "staged_snapshot"` when the coordinator
executes the staged plan. An already committed journal instead returns
`validated: false, state: "replayed_committed_plan"`, matching idempotent apply
without freshly executing or validating the supplied lifecycle steps. Both
results disclose
`unresolved_commit_constraints: ["concurrent_tracker_changes",
"extension_write_hooks", ...]`. Newly staged validation proves core
semantic validity at that snapshot; commit still checks current state and runs
every extension hook. The caller's `beforeMutation` guards are the exception
(GH-1719): a newly staged preview evaluates them against the staged plan with
`dry_run: true` and the same `actor` the commit presents, so a guard denial
surfaces at preview time. Inside a preview, the guard's `pm_root` and `sdk`
read the disposable staged tracker. Every other hook kind stays suppressed.

### Item transaction create ownership

Tracked by
[pm-gh1827](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1827.toon),
[pm-gh1829](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1829.toon) and
[pm-gh1828](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1828.toon)
(tracker records excluded from npm). A create opens its item's history stream
exclusively, and the transaction writes its step marker into that first entry,
so history names the writer that created an id. The marker is read from that
entry's message, and an ordinary create can store any message: a create that
deliberately copies a step's marker (its transaction id and payload-bound step
id) is indistinguishable from the step's own until creation attribution is
coordinator-only, tracked by
[pm-ze28j4](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-ze28j4.toon).
Every create outcome carries a `disposition`, except in a replay of a batch
committed before dispositions existed, which returns its stored results
unchanged. A resume re-inspects every row of the interrupted journal, so each
create result reports what that call found: a create written before the call,
by an earlier call or by the interrupted part of the same attempt, reports
`recovered`, whatever it reported then:

| Disposition | Meaning |
| --- | --- |
| `applied` | This attempt created the item. |
| `reapplied` | This attempt restored the step's own creation after its delete compensation. |
| `recovered` | The current item's first entry (after any delete that a later create or import replaced) is a create carrying this step's apply marker, written before this call, and the item is live when this call inspects it, or when a peer restored it after inspection: before the re-apply, while the re-apply read its history, or before the row's uniqueness check found it as the key's only holder, judged by the file each holder was read from (a key another item holds keeps `upsert_key_conflict`, even one whose damaged document embeds the step's id). A replacement another writer created or imported after deleting the step's item is that writer's item: `adopted`, or a conflict under `refuse`. The re-apply judges ownership from the same read as the item it finds, so an item a peer created or imported in the meantime is a late occupant, never `recovered` or `adopted`. Both hold only while the replacement's history does not open with a `create` entry carrying a copy of the step's apply marker: one that does is reported `recovered`, at inspection and on a late re-apply, also under `refuse` (see the marker note below). An opening `import` that carries the marker is judged as another writer's item. A resume that finds the step's creation compensated re-applies it and reports `reapplied`. |
| `adopted` | An existing item that no history ties to the step was accepted (`createConflict: "adopt"`). |

Ownership is judged by that marker: another writer whose item's history opens
with a `create` entry carrying a copy of the step's apply marker is reported
`recovered`, and is not refused under `createConflict: "refuse"`. An item whose
history opens with an `import` carrying the marker proves no such origin.

`createConflict` decides what a create row does with an existing item it did
not create. `adopt` (the default) accepts it without writing and reports
`adopted`, except an item that is closed and whose latest close (since any
delete a later create or import replaced) records this transaction's
compensation reason (`Compensated: interrupted bulk transaction <id>`), which
it refuses with `transaction_create_compensated`, as earlier versions did. The
check reads the recorded close reason, not who closed the item, so another
writer's close that records the same reason is refused as well; an item
reopened since that close is adopted. `refuse` stops the batch with `transaction_create_conflict`. An
occupant found during initial discovery stops it before any row writes. An occupant
that another writer creates or imports after it (found by the inspection just
before that row applies, or by the row's create) refuses that row's create
(under `refuse` with `transaction_create_conflict`, also where the occupant
first meets strict duplicate detection, the row's key guard, or a re-apply's
ownership check or restore, or when apply's own resolution of the row finds it,
as for an imported id create cannot write, and naming the item the row's
lookup found, as inspection does; a similar item or key holder at another id, and an absent id
that history reserves, keep their own refusal); the coordinator then rolls
back the rows the batch already applied, and their history stays. Either way
the refused row writes nothing: an occupant no earlier row of the attempt
changed stays byte-identical with its history, one an earlier row wrote is
rolled back with that row, and the journal ends `compensated` once that
rollback succeeds. A row whose rollback cannot prove
the item is still its own (see below) leaves it `compensating`. `previewItemMutations` accepts the same option and
`createCompensation`, and the CLI and MCP dry runs pass both through, so a dry
run refuses what the commit's staged ownership and control checks refuse and
simulates recovering an interrupted journal (an extension write hook, which a
preview suppresses, can still refuse the commit). A preview does not load the journal's controls: pass the recorded
`createCompensation` and `createConflict` (from `status().plan`, or for a
journal without a typed plan from `status().journal.recoveryData`, which the
`transaction_plan_mismatch` refusal also names), since a preview under others
refuses with `transaction_plan_mismatch` as the commit would. The simulation runs on the disposable staged
copy: the workspace journal stays interrupted until a commit resumes it or
`abandon` retires it. A create row judges the identity create will write:
its id normalized under the `id_prefix` the batch recorded, not whatever the
raw id resolves to (an unfinished journal recorded before the prefix was
retained resolves its rows as the version that wrote it did, described
below), and the dry run reports the record at exactly that storage id (the
one inspection judged, or the one the row wrote). Any other row's record is read at
the storage id its own id resolved to when it applied, so a later row that
writes another spelling of the same id does not change which item it reports. A row
id that create refuses before normalizing (empty, a bare `#` shorthand, or a
placeholder token such as `none`) names no identity, so the row reaches create and gets its usage
refusal; an id the store can hold but create would not accept for a new item,
such as an imported dotted id, still names the item stored there. Such a row can
only adopt or refuse, so it judges the first spelling in the store's lookup
order (as written, canonical, normalized) that holds a live item, the item
`get` of the row id reaches (`legacy.1.2` imported without the prefix, named
`legacy.1.2` or `LEGACY.1.2`), and judges the item that choice read. Only when none does are the spellings' histories read: one that outlived
its item refuses as `transaction_create_reserved`, and with nothing at any
spelling the row reaches create's usage refusal. An item
whose history ends in its deletion while the store holds it (a write stopped
before its history append) is refused with `transaction_partial_mutation`
whoever created it, after a second read. When
another writer creates and deletes the id between inspection and the create,
the row refuses with `transaction_create_reserved` under either policy.
Inspection reads items as `get` does, so in a tracker without its settings file
a row refuses with `tracker_not_initialized` instead of adopting or rolling back
the files left there.

The journal records `createConflict`, `createCompensation` and the workspace
`id_prefix` with its rows. Resuming, compensating or replaying a journal under
other controls refuses with `transaction_plan_mismatch` before any write; its
`details` name the `recorded` and `supplied` controls. A changed `id_prefix`
(spellings that normalize alike, such as `pm-` and `PM`, are the same prefix)
refuses with the same code and `details` naming the `recorded` and `current`
prefix when an unfinished journal resumes, whatever its rows, since a create,
update or close row's id can name another item under another prefix. A journal
recorded before the prefix was retained has no prefix to compare, so it
resumes under the current prefix: do not rely on this check to protect such a
resume. The check also refuses a create write that runs after the prefix
changed while the batch runs, when the change lands before the check reads the
settings. The check and the create read the settings separately, so a change
landing between those reads goes unseen and the create uses the new prefix,
the race of a settings write against a single store write tracked by
[pm-kl19](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kl19.toon).
The batch's other rows are not rechecked. A committed journal replays its
stored results under any prefix, since a replay resolves no id. Abandoning locates
created items under the recorded prefix, so an interrupted batch can still be
rolled back after a prefix change. The writer records the prefix in its
normalized spelling; a journal holding any other recorded spelling (an empty
string would normalize to `pm-`) is damaged, so it has no `plan`, a resume
refuses with `transaction_plan_mismatch` and `abandon` refuses with
`transaction_recovery_plan_missing`. Step ids name only the rows, so without
this check a retry that omits `createConflict: "refuse"` would adopt the items
the strict batch refuses. A journal recorded without item recovery data keeps
resuming by its step ids. A journal that records `createCompensation` but no
`createConflict` reads as `adopt`, so a retry under `createConflict: "refuse"`
refuses with `transaction_plan_mismatch` before any write. A committed journal
cannot be abandoned, so that refusal offers only a replay under the recorded
controls. One recorded before the prefix was retained
resolves each create row as the pm version that wrote it located items: the
row's exact spelling as written, then its canonical id under the current
prefix, then its normalized spelling, skipping a spelling that names no single
storage file. The
stream the step's own create opened wins, then the first candidate in that
order that holds a live item (which that version recovered or adopted) or an
unreadable stream, then the canonical id. Each candidate is read on its own, so
an unreadable stream refuses unless another candidate proves the step's own
create; a live item at a later spelling does not outrank it, since that version
reached the earlier spelling first. Only such a journal reads the stream at a
row's exact spelling for an id create can write. A fresh batch, a batch
recorded with its prefix, and the retry of a compensated attempt read only the
canonical id, apart from a row whose canonical id create refuses (above). Only
a call that finds the journal already compensated may supply other controls:
its retry starts afresh under the current controls and prefix. A call that
finds the rollback still pending must supply the recorded controls, which
decide how the rollback retires created items, and the attempt it starts after
finishing that rollback (including a legacy journal's) runs under them and the
current prefix.
Custom adapters get the same check through
`commitWorkspaceTransaction`'s `assertRecordedRecoveryData(recorded, journal)`,
which runs under the coordinator lock for every journal except a compensated
attempt and a retired one (an abandoned journal, or one whose abandonment
began, refuses with `transaction_abandoned` before the check runs), receives a detached copy of the recorded data and the journal's
`status`, and may be async. It is a commit option only: `abandonWorkspaceTransaction`
and `itemTransactions.abandon` do not accept it, since abandoning compensates
the recorded plan whatever controls a caller holds.

Ownership is decided only from positive proof, judged on the item the id holds
now: a `create` or `import` that follows a `delete` starts a new item at the
same id, while a `restore` continues the item it restores. So another writer's
replacement of the step's deleted item is not `recovered`, and rollback
leaves it alone, unless the replacement's create copies the step's apply
marker, which ownership judged by that marker cannot tell apart. A started create whose id
another writer took is left alone during rollback only when that item opens
with the other writer's `create` or an `import` of a new item, carries no entry of this step, and ends in
the state the item holds; a stream that opens with anything else proves no
origin, and the rollback fails closed with `transaction_partial_mutation`. A
journal recorded before the prefix was retained does not take this exemption:
its row resolves under the current prefix, so another writer's item there does
not show that the started create wrote nothing (it may have created its item
under the earlier prefix). Its rollback of a started create whose item carries
no marker of the step fails closed as earlier versions did, unless
`createCompensation: "close"` finds that item already closed in the state its
history records, which every rollback leaves as it is. The
same refusal applies, during rollback and when a create row inspects its own
item, whenever history does not record the item's state: the item differs from
the newest entry's state, or an entry starts from a state its predecessor did
not produce, which is what a later write leaves after a store write that landed
without its history event. Inspection judges another writer's item as it
stands: `adopt` accepts it and `refuse` refuses it as a conflict, whatever state
its history records, unless that history records it deleted while the store
holds it, which refuses with `transaction_partial_mutation` under either policy. The canonical history verifier
judges both, so entries recorded under another hash algorithm or item-hash
epoch still chain. It checks the first entry against the empty document, so an
`import` that rewrote a live document proves no origin. A create row whose id
create can write reads the item stored under exactly its identity, the
canonical id create writes; another item that answers to a fallback spelling
of that id, live or deleted, does not stand in for it, except in an unfinished
journal recorded before the prefix was retained, which resolves its rows as
the version that wrote it did (described above). This is a change from
earlier pm versions, which adopted the item `get` of the row id reached: an
item stored under another spelling of the row id (imported without the
prefix, such as `alpha` where create writes `pm-alpha`, or created under an
earlier prefix) is no longer adopted or refused, and the row creates the
canonical id beside it. Address such an item with an update or finalize row,
which still resolves the row id as `get` does. A row whose id create cannot write (an imported dotted id) judges the
first spelling that holds a live item, as described above, before any
spelling's history. Such an item is never reported
`recovered` and never treated as already rolled back, closed or not.
Inspection and rollback read history and item without the item lock, so they
judge a second read before refusing a pair that an ordinary write landing in
between made disagree. Every rollback and re-apply write is checked under the item lock
against the proven state at the proven id. A version restore (an update, close
or finalize rollback, or a create's re-apply) resolves exactly the proven
storage id: an update, close or finalize receipt records the storage id the
store's lookup resolved, which keys the item's history, not the embedded id
its document projects. Inspection reads the target and its storage id from
one lookup, looks for the row's applied marker in that same stream, and a
finalization writes exactly that storage id, never another item a fallback
spelling of it names (a stripped leading `#`), as an update, close or release
row's write reaches the item its own lookup reaches; a finalize target that is
gone by apply is looked up by its row id, which gives the store's refusal. A target the lookup does
not locate is absent, with `get`'s refusal for a malformed operand; the operand
is never probed as a file name, and one the lookup resolves through directory
parts is refused as an invalid item id before any history read. Where the embedded id names that same file (a case
alias of the row's spelling on a case-insensitive filesystem), the receipt
records the embedded id, which restore accepts. Restore refuses a document
whose embedded id names another file, so such a rollback stays `compensating`
instead of skipping the restore. A create rollback's delete or close that the store resolves to
the spelling the current prefix gives a vanished id refuses with
`transaction_partial_mutation` instead of reaching a different item.

After a delete compensation the id's history stays as a tombstone, so a plain
create can never reuse it. An exact retry re-applies the create instead: when
the id's history opens with the step's own create, every entry carries this
transaction's marker prefix (`bulk-item-transaction <transactionId> `) in its
message or step context, and the newest entry is the step's compensation
delete, the
step restores the version its create produced under the same apply marker,
appending history and removing nothing. The prefix is a text match, not
attribution: a write whose message copies it passes, and only that delete is
checked for attribution. That delete must carry the
`transaction_compensation` attribution only a coordinator-owned compensation
writes, so an ordinary delete that repeats the marker text does not qualify.
The locked restore rechecks the exact history bytes, so a writer that lands in
between refuses the re-apply. An item that is live while its history still
ends in that delete is a re-apply interrupted between its item write and its
history append: neither resuming nor abandoning reports it recovered or
compensated. Abandoning refuses with `transaction_partial_mutation`. Resuming
rejects with an `AggregateError` that has no code of its own; its `errors`
hold the inspection's and the rollback's `transaction_partial_mutation`
refusals. Any
other absent id with history that inspection finds refuses before any row
writes with `transaction_create_reserved`; one that appears after inspection
refuses at that row's create, after earlier rows may have written, and
rollback then attempts to compensate them: when rollback fails, the journal
stays `compensating` and the call rejects with an `AggregateError` whose
`errors` hold this refusal and the rollback failure. Either way its `details` carry `disposition:
"successor_id_required"` and `created_by_step`, and its next steps name
supersession under a new transaction id with a successor item id. A plan
with two create rows for the same id re-applies only through the first: an
exact retry after a delete compensation refuses with
`transaction_create_reserved` before any write, and supersession recovers it
(tracked by
[pm-652164](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-652164.toon)).

### Typed replay plan and compensation attribution

`status()` returns `plan` beside the journal when it can represent the
journal's rows (it is optional: check it before reading its controls; the
journals without one are listed below): a versioned
(`kind: "item-mutations"`, `version: 1`) view of the retained controls
(`createCompensation`, `createConflict`, and `idPrefix` when the journal
recorded one; a journal recorded before `createConflict` was retained reads as
`adopt`) and rows. Each row carries its `index`, opaque `stepId`, `outcomeKey`, the
journaled `mutation`, and its `state` (`pending`, `started` or `completed`;
every row is `pending` after a rollback). Rows passed the batch validator a
commit runs, and each create and update row carries an options object; option
values are judged by each operation when it applies, as on a fresh commit, so
an ill-typed value a JavaScript caller journaled reads back as recorded. A
journal without supported item recovery data (written by another adapter, or before item recovery data
existed), one whose rows no longer reproduce the journaled step ids, one
with a row the plan does not represent (such as an update row without an
options object, which a JavaScript caller can journal), or one that records a
prefix in other than its normalized spelling, has no `plan`, and `match`
returns `no_plan` for it.

A source that returns the same rows in another order on a retry would
otherwise be refused with `transaction_plan_mismatch`.
`client.itemTransactions.match(id, mutations)` (or
`matchItemTransactionPlan(status, mutations)` with a status read by
`readItemTransaction`)
compares a candidate with the retained plan by operation, target and payload
(judged against the journal's recorded step ids, which a commit enforces, as
the status was read, so editing or reordering its `plan.rows` or
`journal.stepIds` changes no match; a status built elsewhere is judged by the
step ids it carries)
and returns `exact` or `reordered` with the candidate's own rows in the
recorded order, ready to commit under the same id, or `mismatch` with
`different_rows` or `no_plan`. A non-empty candidate is validated like a
batch first, so an invalid one (two creates with the same uniqueness key, say)
refuses with the validator's error, also against a journal without a plan:
for a non-empty candidate, `no_plan` and `different_rows` mean it passed
validation. An empty candidate is not validated: it returns `no_plan` without
a plan and `different_rows` with one. The client's `match` judges the rows as
supplied when called, and returns them only if they still match when the
call completes, extension teardown included; a copied row whose edit changes
its operation, target or payload gives `different_rows` (a row left as
supplied, such as a class instance, is read by both checks, so an edit during
the read can be judged):

```ts
// One read supplies both the recorded controls and the row match.
const status = await client.itemTransactions.status("sync-42");
const match = matchItemTransactionPlan(status, refetched);
// An abandoned journal, or one whose retirement began, keeps its plan but never commits again.
const retired = status?.journal.status === "abandoned" || status?.journal.abandonment !== undefined;
if (match.kind !== "mismatch" && status?.plan !== undefined && !retired) {
  const { createCompensation, createConflict } = status.plan;
  await client.commitItemMutations({ transactionId: "sync-42", mutations: match.mutations, createCompensation, createConflict });
}
```

Pass the recorded controls with the matched rows: a resume under other
controls refuses with `transaction_plan_mismatch`. A retired journal refuses
with `transaction_abandoned`, so commit its rows under a new transaction id.

Every write an owned compensation makes (the create's close or delete, and an
update's restore bound to the history its receipt recorded) records
`context.transaction_compensation` with the
`transaction_id`, `step_id` and the guard or policy refusals it `overridden`
(an empty list when none). An ordinary write under the same id never carries
it, so a consumer tells an SDK compensation from a local deletion by this
structure, not by the history message. An update receipt written before
receipts recorded `target_history_hash` restores without that attribution;
only its compensation marker in the history message identifies that restore.

### Actor-aware mutation guards

Every `beforeMutation` context carries a frozen `actor` (GH-1719). Its
`author`, `author_source` and `agent` provenance are exactly what the
mutation's history entry records, and `principal` is the ownership identity the
claim check compares. A package can therefore enforce actor-aware policy, such
as letting only the claimant close an item:

```ts
api.hooks.beforeMutation(({ operation, before, actor }) => {
  const holder = before?.metadata.claim_principal ?? before?.metadata.assignee;
  if (operation !== "close" || !holder || holder === actor.principal) return { allow: true };
  return { allow: false, code: "close_requires_claimant", remediation: `Ask ${holder} to close it, or claim it first.` };
});
```

An update that closes an item is one write that performs two operations. When it
changes other fields too, the guard runs first with `operation: "update"`, from
the item as it was to the item with those fields changed, and then with
`"close"`, from there to the closed item. For the `"close"` guard, `sdk.get` and
`sdk.list` return the edited item before its closure, the guard's `before`. A
refusal of either stores nothing
([pm-9u18ud](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9u18ud.toon)).

Hosts never supply a placeholder: an unattributed write reports
`author: "unknown"` with `author_source: "unknown"`. `runRegisteredMutationGuardForTest`
resolves an omitted test `actor` from the context's `author` the same way.

#### Transaction rollbacks

A guard that denies `close`, `delete` or `restore` must not wedge a refused
batch half-applied (pm-wb6ktl). When a later step of `commitItemMutations` is
refused, the coordinator compensates the steps it applied. It closes or deletes
the items it created and restores the items it updated. The exemption needs
three proofs. The coordinator itself must be compensating that step, and the
step must be one the SDK built from the batch plan for that item and operation,
never a step a caller supplied to `commitWorkspaceTransaction`. The item's immutable history must prove the effects are the step's own:
a create whose whole history belongs to the transaction, or a restore receipt
bound to the history prefix the journal captured. Finally, the ownership check
must have held against the locked item stored under that id. Only that write
carries `compensation: { transaction_id, step_id }` in the guard context, which
the host builds from an allowlist, so a caller cannot supply the field.
Guards still judge it. A denial, a thrown error or a timeout is recorded instead
of refusing the rollback, and so is an unsatisfied workflow-policy refusal. The
rollback's history entry lists each one under
`context.transaction_compensation.overridden`, for example
`{ source: "mutation_guard", guard: "project:claimant-close", code: "close_requires_claimant" }`.
The batch then reports the original refusal. All of the following are judged
normally: a write to another item, a write that proposes the scoped id for a
different stored item, another operation, an ordinary close that reuses the
compensation history message, a direct call of a compensation helper, a
caller-supplied coordinator step that calls one, and a legacy receipt identified
by its message alone. Pass `compensation` to `runRegisteredMutationGuardForTest` (or
`harness.runMutationGuard`) to exercise a guard's rollback branch: it then
resolves the recorded overrides instead of refusing, while an ordinary context
still resolves `undefined`. As on a host, a dry-run context is never exempted. Preview cost is proportional to the tracker data
staged, rather than unrelated root-layout project content.

`itemDocumentToMutationOptions` is the companion full-document adapter. It
accepts either a direct `ItemDocument` or the envelope returned by
`pm get <id> --json`, strips read-only metadata, maps canonical snake-case item
fields to typed mutation options, and serializes linked facets through the same
repeatable option forms as create/update. Explicit options win over document
values. Pass `resolveRuntimeFieldRegistry(settings.schema).definitions` as the
fourth argument to route workspace metadata keys through their declared SDK
option names. CLI stdin automatically resolves the selected workspace schema.
Schema aliases override document values through the same field registry.
Declared extension fields use raw `name=value` assignments; explicit `field`
entries override only matching names, preserving other document fields. Strings
retain commas, equals signs, quotes, Unicode, and newlines; numbers, booleans,
objects, and arrays retain their types. Unknown fields and near-miss built-in
keys refuse before item or history writes.

Tracked by [pm-stdin-schema-fields](../.agents/pm/issues/pm-stdin-schema-fields.toon).
Stored schema containers retain their decoded shape; repeated CLI container
flags still select the final supplied value. Normal SDK item operations refuse
ahead-of-runtime storage markers before schema or body validation and retain
item identity/path in the structured error. Integrity diagnostics preserve
future markers for inspection.

The built-in adapters stay deliberately thin:

- `pm item mutate --transaction-id <stable-id> --stdin-json` resolves aliases,
  validates, and commits a versioned batch; `--dry-run` returns the concrete
  graph and alias receipt without writes.
- `pm item complete <id> <reason> --transaction-id <stable-id>` records linked
  evidence, closes, and releases a claim as one compensating transaction.
- `pm create --stdin-json` and `pm update <id> --stdin-json` accept a whole item
  document. This supports the lossless `get → edit → update` agent workflow
  without translating every field into argv.
- MCP `pm_mutate` accepts the decoded mutation array plus the same transaction,
  compensation, dry-run, and lock controls. It calls the same validator and SDK
  primitive rather than spawning the CLI.

The batch is logically atomic at the durable journal boundary described above,
not an MVCC snapshot. Use stable transaction and create ids, size the lock TTL
above the longest mutation attempt, and keep the JSON batch deterministic so a
different agent or process can safely resume it.

Package and extension lifecycle convenience methods are the SDK primitive layer
for custom PM tools that need to manage their own package surface without
shelling out. Use `pm.packageList`, `pm.packageInstall`,
`pm.packageUninstall`, `pm.packageDoctor`, `pm.packageManage`,
`pm.packageDescribe`, `pm.packageReload`, `pm.packageCatalog`,
`pm.packageActivate`, `pm.packageDeactivate`, and `pm.upgrade` for package-mode
automation; use `pm.extensionList`, `pm.extensionActivate`, and
`pm.extensionDeactivate` when the UI vocabulary is explicitly extension-focused.
The matching top-level helpers (`packageLifecycle`, `packageList`,
`packageInstall`, `packageUninstall`, `packageDoctor`, `packageManage`,
`packageDescribe`, `packageReload`, `packageCatalog`, `packageActivate`,
`packageDeactivate`, `extension`, `extensionList`, `extensionActivate`,
`extensionDeactivate`, and `upgrade`) construct a short-lived `PmClient` for
one-off calls. Package helpers return `PackageCommandResult` and extension
helpers return `ExtensionCommandResult`; both names describe the same lifecycle
payload shape with vocabulary-appropriate SDK signatures. `UpgradeResult` is the
same structured payload rendered by the CLI, so embedded tools can own their
presentation layer while sharing pm's package/install/doctor semantics.
`packageCatalog` is a read surface and accepts the universal output controls;
the CLI-equivalent `pm --output-budget unbounded package --catalog --json`
therefore composes with the same output contract while catalog-plus-mutation
invocations fail before any package state can change.

Annotation and relationship convenience methods turn "project management =
context management" into a typed SDK surface. Use `pm.comments`, `pm.notes`,
`pm.learnings`, `pm.files`, `pm.docs`, `pm.deps`, and `pm.append` when an
embedded agent, package, or custom UI needs to add durable rationale, link
changed files/docs/tests, or inspect the item graph. `pm.filesDiscover` exposes
the same file-candidate discovery used by the CLI, so a custom tool can present
reviewable link suggestions instead of scraping git output itself.
Comments, notes, and learnings share the exported annotation kernel, including
plain/stdin/file input resolution for CLI and embedded SDK calls, one-based
edit/delete semantics, ownership guidance, history mutation metadata, and stable
list pagination. MCP tool actions intentionally omit file input to prevent host
filesystem access. Package authors can build custom annotation presentation
layers without importing CLI modules.
`CommentsCommandOptions.ifAbsent`, `NotesCommandOptions.ifAbsent`, and
`LearningsCommandOptions.ifAbsent` give retrying agents one explicit idempotent
annotation append contract. Equality is evaluated under the item writer lock
after author resolution and text normalization, using the resolved author plus
exact stored text. The first append returns `changed: true` and
`mutation_receipt.changed_count: 1`; an exact retry returns the existing entry,
`changed: false`, and `changed_count: 0` without changing the item, history, or
derived search state. Different authors remain distinct, and the default
without `ifAbsent` continues to append intentional duplicates. The option is
valid only for append input and fails closed for list, edit, or delete modes.
CLI `comments|notes|learnings --if-absent` and the corresponding MCP actions
with `options.ifAbsent: true` are thin transports over this SDK behavior.
`PmClient.notes` also accepts `addJson` for a validated structured context event. The persisted entry remains backward-readable through canonical `text` while exposing typed `format: "json"`, `data`, and `event_type` fields. `since`, `eventType`, `limit`, and `includeMeta` form the bounded query contract; the collection continues to use field-aware union merge semantics for concurrent branches.

Customization convenience methods are the SDK baseline for project-specific pm
tools. `pm.init` stages a tracker, `pm.config` reads/writes settings,
`pm.schema*` methods manage types/statuses/fields/presets, and `pm.profile*`
methods list, inspect, apply, and lint project archetypes. These helpers let a
package or app construct an opinionated project-management experience while
staying on the same schema/profile primitives the CLI and MCP use.
The schema mutation and inspection engine is owned by `src/sdk/schema.ts`; the
CLI schema module is a presentation-compatible re-export. Embedded runtimes can
therefore compose schema operations without importing CLI code, while CLI, MCP,
and `PmClient` continue to share the same validation, locking, persistence, and
result contracts.
`pm.init` accepts `workspace` to initialize `<workspace>/.agents/pm`; path-target
calls retain tracker-root semantics. `InitResult.target` exposes the resolved
mode, tracker root, optional workspace root, discovery provenance, invocation directory, and safe current-directory tracker suggestion, while every explicit-target
`next_steps` command carries `--pm-path` so embedded tools can display runnable
recovery without depending on the caller's current directory.

Use [SDK Agent Session and Episode Context](SDK_AGENT_SESSION_CONTEXT.md) to
declare role/topic provenance once, propagate it across SDK, CLI-child, and MCP
boundaries, and reconstruct deterministic nested work episodes from immutable
history.

Package install results include `details.verification`, a light doctor-equivalent
projection of activation, registered commands/actions/item types, target tracker
root, and health verdict. Treat `ok: false` or `verification.status: "degraded"`
as an install failure even when files were copied successfully; use
`activation_diagnostics` and `command_discovery.next_steps` for remediation.
Registry dependency inputs are parsed through npm's package-spec grammar,
reject option-leading names and shell syntax, and are passed after an explicit
`--` fence. Verification imports a temporary snapshot of the complete installed
extension directory, including transitive ESM files, and reports
`module_graph_verification: "fresh_snapshot"` so a same-process upgrade cannot
pass against stale cached dependencies.

Governance and maintenance convenience methods expose the operational floor a
custom PM host should run before it trusts or publishes tracker state.
`pm.validate` checks resolution/history invariants, `pm.health` performs
read-only diagnostics, and `pm.gc` runs dry-run or explicit cleanup paths through
the same bounded maintenance engine as the CLI. Prefer these typed calls over
shelling out when building CI, editor integrations, or long-running agent
runtimes.

Health treats committed structural tracker directories (`schema` and
`history`) as required. Clone-local `search` and `locks`, plus an empty
`extensions` directory, are clone-optional because Git cannot preserve empty
directories and runtime caches are rebuilt locally. Registered item-type
folders follow the same rule; missing optional directories become warnings
only with `strictDirectories: true` (CLI `--strict-directories`). A later item
write or runtime operation recreates its directory.

### Complete and budgeted reads

A read through `PmClient` or `runAction` returns everything its own options
select. `client.list()` returns every active item, `limit` keeps its meaning,
and `client.get(id)` returns the item with its whole body.

```ts
const { items, total } = await pm.list({ status: "all" }); // every item
const page = await pm.list({ limit: "50" }); // 50 rows, total and next_cursor
const found = await pm.search("login", { mode: "keyword", limit: "500" }); // total counts every match
```

Without a limit, a search returns `search.max_results` rows (50 by default), and
`has_more` and `total` say that more matched. Semantic and hybrid search rank
the nearest items, so their `total` counts the candidates they ranked. A page
that `after` continues does not repeat `total`.

Command output and MCP answers are different: an agent reads them, so they keep
the [default output budget](READ_OUTPUT_CONTRACTS.md#precedence-and-compatibility)
of the command. A program that passes rows on to an agent names a budget itself.
The page then says how to continue:

```ts
import { isReadOutputBudgetExceeded } from "@unbrained/pm-cli/sdk";

const outputBudget = 4000; // estimated tokens per page
let next = {};
for (;;) {
  const page = await pm.list({ status: "all", outputBudget, ...next });
  if (isReadOutputBudgetExceeded(page)) throw new Error("The budget is too small for one row");
  show(page.items); // the first page has the total of all matching items
  if (!page.next_cursor) break;
  next = page.continuation_kind === "output_cursor"
    ? { outputCursor: page.next_cursor }
    : { after: page.next_cursor };
}
```

`resolvePmCommandOutputBudget("list", { generateFallback: true })` from
`@unbrained/pm-cli/sdk/contracts` gives the budget that the command line uses.

A package command follows the same rule: what it reads through its `sdk` is
complete. The host applies the budget to what the command returns when the
command declares [`read_output`](#minimal-command-extension). Declare it for a
command that hands rows on, because without it the answer is not cut.

#### Reads that change nothing

A read keeps caches below the tracker root for the next one. A preview, a
diagnosis, or a tracker on a read-only file system needs a read that leaves
every byte as it is ([pm-gh1971](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1971.toon),
repository tracker record, excluded from npm):

```ts
const pm = new PmClient({ pmRoot, cacheWrites: false });
const { items } = await pm.listAllComplete({ includeBody: true });
```

No read of this client writes, repairs or removes a file, or creates a folder.
The rows, the completeness receipt and the cost are those of any other client
while the index is valid; what the index does not cover is read from the item
files, each time. A missing history reads as an empty one, as it does for any
other client, and is not created; only the checks of histories report it. Work that is asked to write, such as a mutation, its preview, a reindex
or `graph index` with `rebuild`, runs as it does for any other client: a preview
changes no item, but it takes and releases the lock of the item.
`runWithoutCacheWrites(() => ...)` gives the same to functions without a client,
such as `listMutationEvents`.

#### Histories of many items

`verifyItemHistories` answers whether the histories of these items, or of all,
are intact and match the stored items
([pm-gh1970](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1970.toon),
repository tracker record, excluded from npm):

```ts
const report = await pm.verifyItemHistories(); // or verifyItemHistories(pmRoot, { ids })
if (!report.ok) for (const { id, code, errors } of report.findings) refuse(id, code, errors);
```

The verdict for each item is the one of `verifyHistoryEntries` with the current
item, which stays the call for one history a program already holds. This one
reads every byte too, but replays only what no earlier check verified: with
3,700 items a repeated call takes about 1.7 CPU seconds, where
`readHistorySnapshot` and `verifyHistoryEntries` in a loop take about 50 seconds. `code` is
`item_missing`, `item_unreadable`, `item_folder_unreadable`, `history_missing`,
`history_unreadable`, `history_chain_invalid`, `history_item_mismatch` or
`item_busy`. An item that is being written is waited for as long as
`PM_LOCK_WAIT_MS` or `locks.wait_ms` says, and only then reported as busy; one that matches its
history is intact, also while a writer holds it. Only the locks pm stores
itself can be seen without taking them: a writer behind a `lock_acquire`
service of a package shows by the files it changes. The items come from the
files: what an index holds counts only for the bytes it was read from. `cacheWrites: false` keeps the
call from storing what it verified.

A program that parses many item files itself resolves the schema once with
`withResolvedItemSchema({ schema })` and spreads the result into the options of
each `parseItemDocument` call, which otherwise resolves it for every file.

Migration note: up to 2026.12.28 these reads applied the agent budget of about
4,000 tokens without being asked. A listing stopped after roughly a hundred rows
and an item with a long body was withheld. A tracker of 10,000 items or more
gave 20 rows. Code that asked for
`outputBudget: "unbounded"` or `noTruncate: true` to avoid that keeps working.
Code that relied on the small answer passes `outputBudget`. The first
page of a search now names `total` also when no row was left out. Tracked by
[pm-gh1916](../.agents/pm/issues/pm-gh1916.toon).

### Query execution

Tracked by [pm-rjqr](../.agents/pm/features/pm-rjqr.toon) and the SDK boundary
capstone [pm-9x6e](../.agents/pm/tasks/pm-9x6e.toon).

`runList` and `runSearch` are SDK-owned query engines, including filtering,
projection, pagination, keyword and semantic ranking, extension-provider
dispatch, and token-efficient response metadata. Their historical CLI module
paths are identity-preserving compatibility exports, while `runEval` consumes
the SDK search engine directly. Package authors can import these functions and
their typed result contracts from `@unbrained/pm-cli/sdk` without importing CLI
implementation modules.

Read projections also accept metadata names registered by active extensions with
`registerItemFields`, including `item.<name>` selectors. For example,
`client.get(id, { fields: "id,probe_score" })` returns the declared numeric value
without requiring a full item read. `list` and `search` use the same active field
vocabulary; search retains the requested selector spelling in its row keys.
Disabling the extension removes its selectors from validation and recovery.
Unknown names still refuse, and recovery retains valid requested custom fields.
Tracked by [pm-gh1571](../.agents/pm/issues/pm-gh1571.toon).

Settings reads load optional schema files without creating missing files. Missing
sections use configured or built-in defaults in memory, and later file creation
invalidates the settings cache. Explicit `pm init --defaults` scaffolds missing
sections while preserving existing schema definitions. This applies to shared
SDK settings reads and CLI read commands; derived query caches and normal
observability retain their own policies. Tracked by
[pm-gh1568](../.agents/pm/issues/pm-gh1568.toon).

The shared query cursor contract treats every published list, context, and
search flag as query-semantic by default: it changes the matched or ordered
result and therefore invalidates a cursor. Only page-size and rendering flags
carry `CliFlagContract.cursor_semantics: "presentation"`, keeping the public
contract compact and fail-safe for newly added flags. Use
`selectCursorSemanticOptions` before `createQueryFingerprint` for a
package-authored query surface. `encodeQueryCursor`, `decodeQueryCursorState`, and
`paginateQueryRows` remain the transport-neutral continuation primitives.

A flag with a closed value domain declares it in `CliFlagContract.values`. For
example, `get` and `context` declare `--depth brief|standard|deep|full`, and
`plan` declares `--depth brief|standard|deep`, so `pm contracts --command <c>
--flags-only --json` shows the accepted spellings without parsing help prose.
`resolveReadCompletenessControls(command)` combines that domain with the
command's read-output projection modes. `resolveReadOptionRetryArgs` uses the
result to correct a completeness spelling only into a flag the attempted
command declares
([pm-gh1626](../.agents/pm/issues/pm-gh1626.toon)). A flag that accepts a
comma-separated value list declares `list: true`. `--unset` on create, update
and update-many does, so repeated flags and comma lists reach the parser as the
same field set ([pm-gh1633](../.agents/pm/issues/pm-gh1633.toon)).

`decodeQueryCursorEnvelope`, `decodeQueryCursorState`, and
`resolveQueryCursorStart` accept an optional final `cursorFlag` argument
(`"--after"`, the default, or `"--cursor"`) so package-authored queries can
name their actual producer flag in refusal guidance. Relationship packets use
`--cursor`. The deps action additionally returns a scoped executable
`recovery.suggested_retry_args` for a fresh query after a malformed or mismatched
cursor; it preserves traversal and output policy while removing the rejected
producer cursor and stale output continuation. See
[pm-ohgg1b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ohgg1b.toon).

At the storage boundary, the metadata cache maintains a rebuildable SQLite
query projection under the same source cursor and cross-process writer lock as
the JSON metadata/body/collection tiers. Bounded default-order light `list`
pages consume this index directly. Heavy projections, extension read hooks,
trees, custom runtime fields, dependency-aware filtering, unsupported filters,
and stale/missing indexes take the canonical fallback path with identical
result contracts. An index published under another read context (another
schema, type-folder map or item format) is stale too, because its rows hold
statuses resolved through that schema: pm's own readers of index rows (`list`,
schema migrations, similarity, `files lookup`) admit the index only when it
was published under their own context. `readItemMetadataDerivedIndexState`
returns the cursor without that check, so a custom host that reads rows after
changing the schema must rebuild the index or read authoritative storage. Custom hosts may call `queryItemMetadataIndex` directly, but
must treat `null` as an instruction to rebuild or use authoritative storage.
The separate history-event index is also optional. Recognized native SQLite
failures while starting its write transaction invalidate that projection before
appending authoritative history. Native lock contention retains its existing
invalidation protocol; unrelated adapter exceptions and authoritative append
failures propagate. A later index rebuild restores accelerated history reads.
(Repository tracker: [pm-0orupq](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0orupq.toon);
tracker records are excluded from npm.)

List results always expose `total`, `has_more`, `truncated`, and a nullable
`next_cursor`, whether or not the page was truncated; unset filter echoes are
omitted. This stable, lean envelope lets agents plan continuation without
branching on key presence. Result rows are modeled by projection:
`ListFullResult` contains complete
`ListedItem` records, tree ordering may enrich them with `ListTreeMetadata`, and
compact or `fields` projections return `ListProjectedItem` dictionaries. Use
`completeness.status` to distinguish an authoritative `complete` source scan,
a `partial` scan, and an `unchecked` derived-index page. A partial scan counts
the unreadable items and directories. When the tracker holds items of a type that
nothing registers, `completeness.unregistered_type_item_count` counts those too
([pm-gh1933](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1933.toon),
tracker record excluded from npm). Where only a package registers a type, that happens
to its items in every read with `noExtensions: true` (CLI `--no-extensions`) and in
every read after the package was removed. A type that the schema of the tracker
declares, for example through `pm schema add-type`, stays known. The field is
absent when there are none, and each folder has a warning
`item_list_type_unregistered:<folder>:<count>`, also on an index page. The histories
name the items: one counts when its history does not end with its deletion, no folder
of a known type holds it, and its file lies elsewhere in the tracker. So notes, data
and copies a package keeps beside its items do not count. The search does not enter
`.git`, `node_modules`, the copies in workspace snapshots or the folders below a directory link.
Set `ListOptions.strictRead` (CLI `--strict-read`) when an
automation must fail instead of accepting omissions. It refuses with
`list_source_incomplete`, whose next steps name the two ways to the missing items:
load or install the package, or declare the type with
`pm schema add-type <Type> --folder <folder>` where that command takes its name. A type has one folder, so when it is
known and keeps its items elsewhere, or has items in several folders, a step says
where to move the files. Aggregates and
`FilesLookupOptions.strictRead` refuse in the same cases.
Use `full: true` when an integration requires complete item metadata; the overload
then returns `ListFullResult` without an assertion or cast.

The options of `client.search(query, options)` decide the type of its rows the
same way:

| Options | Row type | Fields |
| --- | --- | --- |
| none, or `compact: true` | `SearchCompactHit` | `id`, `title`, `status`, `type`, `priority`, `updated_at`, `score`, `matched_fields` |
| `full: true` | `SearchHit` | `item` (the whole item), `score`, `matched_fields` |
| `fields: "id,score"` | `Record<string, unknown>` | the ones you name |

`highlight: true` adds `highlights` (`field` and `snippet`) to both typed forms.

```ts
const { items } = await pm.search("login");
for (const hit of items) console.log(hit.id, hit.title, hit.score.toFixed(1));

const full = await pm.search("login", { full: true });
for (const hit of full.items) console.log(hit.item.title, hit.item.deadline);
```

When a boolean is known only at run time, the row can have either form, and
`"item" in hit` tells them apart. `full: false` and `brief: false` ask for no
form, so they give the short rows, on `list` as well
([pm-i3th24](../.agents/pm/issues/pm-i3th24.toon)). The same goes for options that can be
`undefined`, which give the short form; only a project with `strictNullChecks`
sees that a variable can be. `outputInclude` removes fields, so its rows have
the general type `SearchResultItem`. A function that is generic over the options
names its row type with `SearchRowFor<Options>`.

When correctness depends on the entire workspace rather than a page, use the
certifying primitive instead of rebuilding these conditions at every call site:

```ts
import {
  PmClient,
  certifyCompleteListResult,
  createCompleteListOptions,
} from "@unbrained/pm-cli/sdk/runtime";

const pm = new PmClient({ pmRoot: "/workspace/.agents/pm" });
const corpus = await pm.listAllComplete({ includeBody: true });
corpus.complete_list.source_complete; // true, otherwise the call throws

// Custom transports can apply the same request and certificate independently.
const candidate = await pm.list(createCompleteListOptions());
const certified = certifyCompleteListResult(candidate);
```

`PmCompleteListValidationError.receipt` lists every failed invariant and carries
the exact recovery command
`pm list --all --output-include full --strict-read --no-truncate --output-budget unbounded --output-limit unbounded --json`
with its SDK equivalent `await client.listAllComplete()`. `--no-truncate` is
load-bearing here: it lifts `pm list`'s own page limit and is the flag that
echoes `filters.no_truncate`, which certification requires. A refused request that
asked for bodies gets a recovery that asks for them too (`--include-body` and
`listAllComplete({ includeBody: true })`): pass the request's options as
`certifyCompleteListResult(candidate, { includeBody: true })`, or let the
certifier read the `filters.include_body` record the list envelope carries
([pm-gh1728](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1728.toon),
tracker record excluded from npm).
The helper never infers completeness from a large limit: derived-index reads,
items of an unregistered type (`unregistered_type_items`), terminal-state filtering, duplicate ids, cursor/session projection, compaction,
and any omission receipt all prevent certification.

CLI JSON consumers can add `--lean` to compact null and empty values. On
item-list envelopes, lean output also removes request echoes (`filters`, `now`,
`projection`, and `sorting`), never a key the result declares as a row
collection, and removes `next_cursor` when `has_more` is not true. The normal JSON envelope remains unchanged, and an actionable cursor is
always retained. A row in a declared row collection (`items`,
`details.extensions`, an extension's `read_output` rows) keeps its position
even when all its fields compact away: it stays as `{}` (a null row as `null`,
a list row as `[]`; an object-map collection keeps the entry under its key), so
lean JSON delivers the same page as ordinary JSON (an unassigned array slot as
`null`, as ordinary JSON writes it). TOON keeps the entries of a declared
object-map collection the same way, in the budget it measures and in the page
it renders, writing an empty row as a bare `healthy:` that decodes as an empty
object. Every TOON key is spelled as the canonical encoder spells it: a key the
grammar cannot read bare (a URL, `events[2]`, a leading dash) is quoted and
escaped, so the strict decoder reads the same key back. The paths are every collection pagination pages, `row_keys` and
`continuation_row_keys` alike, in pagination's grammar: a numeric segment
indexes an array (`groups.0.rows`), and every element of an array such a path
runs through keeps its position, so the index still addresses the same element. The collections are identified on the result
that is delivered (the structured result of an `output_format` service that
replaces the command's), before any projection, so an `--output-include` that
drops the facts naming them (a lifecycle result's `action`) keeps them too. An
extension command's `read_output` decides first, then a valid row contract the
result already carries (an `output_format` service's declaration), then the
native declaration, where a dashed lifecycle alias binds the rows of the
surface it reads (`package-doctor` with `doctor: false, manage: true` binds
package-manage's), as finalization decides. Only the CLI's own
lifecycle-root read (`pm package --manage`) declares its row fields
unsupported, and it changes nothing else in the contract that precedence
selects, so it pages the same rows as `pm package manage`; a result an SDK
caller prints keeps the field support it declares. SDK query functions continue returning their full typed
results; lean projection belongs to the CLI presentation boundary.

Custom agent hosts can import `projectPmBriefListEnvelope` from
`@unbrained/pm-cli/sdk` to apply the same list presentation without mutating
the original result. It covers the brief default, `--compact` and `--fields`
row projections alike
([GH-1674](https://github.com/unbraind/pm-cli/issues/1674)), so a narrower
`--fields` page never carries more envelope than the default. It retains
unchecked source status and actionable continuation, and leaves partial,
custom, or inconsistent envelopes intact. The projection echo is dropped
because the row header already lists the fields; an empty `--fields` page
keeps it, since no row shows them. A `filters.fields` echo equal to that
projection is dropped too. `projectPmBriefSearchEnvelope` does the same for
compact and `--fields` search pages. It drops `truncated` when it repeats
`has_more`, a `filters.limit` echo of `applied_limit`, and on `--fields` pages
the projection, `now`, and a `mode_source` other than `settings`. It replaces
the single default `projection_metadata` or `full_item_fields` omission
receipt with `details: "--full"`. SDK `runSearch` results for a `fields`
projection echo only the filters the caller set, like the compact default;
`--full` keeps the complete resolved filter echo. For flat default lists, the list
projection replaces the default ascending sort's legacy `sort`/`order` echo with
one `effective_keys` comparator line, so the effective default order stays
visible. Tree-mode lists carry no `effective_keys`, because hierarchy traversal
overrides flat ordering; there the default sort echo is simply omitted.
The CLI applies these projections only to TOON; ordinary JSON and SDK query
results retain their complete contracts. The public `encodePmTableRows` and
`decodePmTableRows` primitives distinguish explicit null and empty cells from
missing keys. TOON rendering preserves those row facts before selecting the
smaller expanded or tabular encoding. `decodePmTableRows` accepts a
`PmRenderedTableCellEncoding`: the TOON form that omits empty `json_columns`
and `absent` and groups missing fields in `absent_rows`, as well as every block
shape earlier releases emitted.

Migration note: before this contract, `total` was present only when pagination
omitted rows, a completed page omitted `next_cursor`, and verbose results
emitted unset filter keys with `null` values. Consumers must use `has_more` or
`next_cursor != null` for continuation, read `total` as the unconditional
pre-pagination match count, and use key presence for filter diagnostics;
`"total" in result`, strict `next_cursor !== undefined`, and
`filters.<key> === null` checks do not express the stable envelope semantics.

### Execution and diagnostics

Workspace assurance composes `createAssuranceWorkspaceContext`,
`evaluateMeasurement` and `evaluateAssuranceGate` from the public governance
surface. Strict and ordinary workspace reads both include item bodies alongside
metadata, comments, notes and learnings. Prose relationship measurements match
complete case-insensitive IDs, including numeric prefixes and multiple hyphens;
a longer identifier never creates a gap for its shorter prefix. Pair deduplication,
explicit/implicit partitions and exact exemptions share this same context.
Tracked by [pm-jprn58](../.agents/pm/issues/pm-jprn58.toon) and
[pm-axotea](../.agents/pm/issues/pm-axotea.toon).

Tracked by [pm-oslr](../.agents/pm/features/pm-oslr.toon), the SDK boundary
capstone [pm-9x6e](../.agents/pm/tasks/pm-9x6e.toon), and quantitative test
evidence [pm-ygerpy](../.agents/pm/issues/pm-ygerpy.toon).

Test execution, background-run supervision, search evaluation, telemetry
inspection, and tracker statistics are SDK-owned primitives. A custom CI host or
project-specific tool can compose the same sandboxing, context-preflight,
deduplication, failure classification, progress, consent, and structured-result
behavior as the CLI without spawning `pm` or importing `src/core` modules:

Filtered linked-test runs require positive execution evidence when
`failOnEmptyTestRun` is enabled. Successful `TestRunResult.execution_receipt`
records the recognized summary `code` and its `stdout` or `stderr` stream.
Bun's positive pass count and executed-test summary are recognized, including
summaries with filtered tests. Explicit zero-test output, nonzero exits, and
failed configured assertions still fail. See
[pm-gh1418](../.agents/pm/issues/pm-gh1418.toon).
Under `--test-name-pattern` of Node's runner the receipt also carries
`executed_tests`, which leaves out the files Node lists as passed tests because
nothing in them matched, and skipped tests. A command with several runs of Node
gets no count once any test ran, and is an `empty_run` only when it is certain
that none did ([pm-gh1964](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1964.toon); tracker record, not in the npm package). A filter that selects no test, and of which the
shell fills in nothing, is an `empty_run`; one that selects only skipped tests passes with `executed_tests: 0`
([pm-gh1960](../.agents/pm/issues/pm-gh1960.toon)).

```ts
import {
  runEval,
  runTelemetry,
  runTest,
  runTestAll,
  runTestRunsStatus,
  type GlobalOptions,
} from "@unbrained/pm-cli/sdk";

const pmRoot = "/path/to/project/.agents/pm";
const itemId = "pm-example";
const runId = "test-run-example";
const global: GlobalOptions = { path: pmRoot };

const itemRun = await runTest(
  itemId,
  {
    run: true,
    autoPmContext: true,
    checkContext: true,
    failOnEmptyTestRun: true,
    measure: [
      "coverage=100,unit=percent,threshold=100",
      "p95_latency=42,unit=ms,threshold=50",
    ],
    metricBelow: "coverage=100",
    metricDiff: "p95_latency",
  },
  global,
);

const workspaceRun = await runTestAll(
  { status: "open", autoPmContext: true, failOnSkipped: true },
  global,
);
const background = await runTestRunsStatus(runId, global);
const relevance = await runEval({ mode: "keyword", k: 10 }, global);
const telemetry = await runTelemetry(
  { subcommand: "stats", limit: 20 },
  global,
);
```

`runTest` and `runTestAll` always execute linked commands in isolated project and
global tracker roots. `pm_context_mode`, run-level overrides, automatic tracker
context, assertion requirements, empty-run detection, and failure categories are
part of the SDK result contract rather than presentation-layer behavior.
Workspace results distinguish the run-level requested mode from the effective
per-test mode. `isolated` executes from an empty disposable directory;
`snapshot` executes from a filtered disposable workspace. Trust preflight
failures report `trust_refusal`, while malformed or incomplete provenance uses
the additive `provenance_invalid` storage marker and fail-closed
`invalid_provenance` trust reason. Package mutation adapters can call
`attachLinkedTestMutationProvenance` so Git inspection occurs only when commands
are added; `resolveLinkedTestSourceWorkspaceRoot` keeps their source-ref lookup
aligned with CLI execution and `PM_SOURCE_WORKSPACE_ROOT` overrides.
When item test-result tracking is enabled, `measure` persists typed numeric
evidence on the producing run. Each entry has a stable name, finite numeric
value, optional unit and threshold, and the run timestamp. Run history remains
bounded; measurements are sorted, de-duplicated by name within a run, and capped
at 32 entries. `metricBelow` returns run-attributed values below a
`name=value` budget, while `metricDiff` returns the newest value, previous
value, and delta. Package authors can use `parseTestRunMeasurements`,
`queryTestRunMeasurementsBelow`, and `diffTestRunMeasurements` directly.
Background-run helpers return durable records and health/log projections; the
host remains responsible for its own rendering and exit-code policy.

`runTelemetry` retains consent and storage ownership inside the primitive:
`status` and `stats` are observational, `flush` uses the consent-aware queue
runtime, and `clear` disables telemetry and removes runtime artifacts. `runEval`
uses the same live search path and unrounded gate decision as `pm eval`, returning
compact rounded report metrics for stable machine output.

### Context relevance and evaluation

Context test health is tracked by
[pm-gh1535](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1535.toon)
(repository tracker records are excluded from npm). `ContextResult.tests` counts
the complete matching active population, independently of the focus page and
token selection. `scope: "matching_active_items"` and `total_items` declare its
denominator, including active items without tests. Draft, blocked-lifecycle and
terminal items are excluded unless the project schema classifies their status
as active. The main summary still counts every matching lifecycle status.
Consumers constructing `TestHealthSummary` values must supply the new scope and
denominator fields; consumers reading results can use them directly.
Markdown limits failing-item identities to the effective focus limit (or the
default context limit) and native token budget, with `items_failing_omitted`
when detail is withheld. Population counters remain exact. Structured SDK and
MCP results retain the complete failing-item collection before their normal
read-output budget handling.

Tracked by [pm-4k6b](../.agents/pm/features/pm-4k6b.toon),
[pm-h3no](../.agents/pm/tasks/pm-h3no.toon),
[pm-3hps](../.agents/pm/tasks/pm-3hps.toon),
[pm-801d](../.agents/pm/features/pm-801d.toon),
[pm-atfm](../.agents/pm/features/pm-atfm.toon), and
[pm-qyc6](../.agents/pm/issues/pm-qyc6.toon).

`pm context` and `pm next` share the public deterministic relevance model.
Candidate order is the structural baseline; normalized metadata signals add
explainable weighted contributions. Package authors can call
`buildItemContextRelevanceCandidates(items, { statusRegistry, now, author,
semanticSimilarity })`
to derive the exact built-in metadata signals, then call
`scoreContextCandidates` with a scorer callback, while installed extensions can
register the governed `context_relevance` service override. A malformed or
throwing override degrades to the deterministic default and emits an
`extension_context_relevance_invalid_result` warning instead of breaking the
read path.

For persistent derived signals, use `ContextSignalStore` with a caller-owned
`ContextSignalStoreAdapter`, or use `JsonFileContextSignalStoreAdapter` for a
same-directory atomic JSON snapshot. Each snapshot carries both a
`format_version` and `signal_set_version`, the authoritative history or index
`source_cursor`, a deterministic `recency_evidence_fingerprint`, the stable
caller clock, and whether its items came from the `derived_index` or
`scan_fallback` path. Item rows are deterministic and sorted; the snapshot never
replaces item or history data.

`readOrRebuild(items, options)` reuses a snapshot only when its format and
signal-set metadata are supported, its item source matches, and its cursor,
complete item-id set, and substantive recency-evidence fingerprint match.
Missing, stale, version-incompatible, or corrupt state is rebuilt from the
authoritative items and atomically replaced. The result reports `cache_status`
without a warning for a successful missing/stale refresh
([pm-gh1581](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1581.toon);
this tracker record is repository-only and excluded from npm). Rebuilt signals are used in
the current response; another read is unnecessary. With `explainRanking`,
`ranking.feature_store.cache_status` exposes the refresh on context receipts.
Corrupt/unreadable state and failed persistence retain actionable
`context_signal_store_invalid` and `context_signal_store_write_failed` warnings.
The exported stale-warning descriptor remains for compatibility with older
receipts. A write failure still serves the in-memory rebuilt candidates because
the snapshot is derived, never authoritative. Optional maps for activity density,
graph proximity, claim/focus, knowledge density, author affinity, usage
affinity, and semantic similarity let an index or application-specific host
supply richer signals without changing the canonical scorer contract.

Large workspaces also receive a separate historical-memory tier. It groups
completed items into deterministic calendar-quarter and nearest-epic rollups,
retains only bounded item references and outcome strings, and shares the
metadata source cursor. `readWorkspaceMemory` reports
`fresh`/`rebuilt`/`skipped`; `selectWorkspaceMemoryRollups` applies an
approximate token budget for context packets, while `searchWorkspaceMemory`
matches rollup labels, outcomes, representative ids, and titles. This file is
derived runtime state: it never replaces closed items or immutable history.

```ts
import {
  ContextSignalStore,
  JsonFileContextSignalStoreAdapter,
  readSettings,
  resolvePmRoot,
  resolveRuntimeStatusRegistry,
  scoreContextCandidates,
} from "@unbrained/pm-cli/sdk";

const pmRoot = resolvePmRoot(process.cwd());
const statusRegistry = resolveRuntimeStatusRegistry(
  (await readSettings(pmRoot)).schema,
);
const store = new ContextSignalStore(
  new JsonFileContextSignalStoreAdapter(
    ".agents/pm/runtime/context-signals.json",
  ),
);
const signalRead = await store.readOrRebuild(itemsFromDerivedIndex, {
  statusRegistry,
  now: "2026-07-21T12:00:00.000Z",
  source: "derived_index",
  sourceCursor: historyCursor,
  activityDensity,
  graphProximity,
  semanticSimilarity,
});

const report = await scoreContextCandidates(signalRead.candidates);
```

`pm next` applies a ranking policy after scoring: `priority_floor` (the
default, from `context.next_ranking_policy` or the `rankingPolicy` option)
resumes in-progress work (items in the status a start writes, as the internal
`resolveStartedItemStatus` classifies it: none when the in-progress role only
falls back to the open status), then orders by priority tier with relevance inside a
tier; `weighted` keeps the blended score order. The response discloses it as
`filters.ranking_policy`, and the recommendation reasons name the disagreement
when the score leader differs from the recommendation (GH-1618).

Use `--explain-ranking --json` on `pm context` or `pm next` to include the model,
available signals, baseline rank, final rank, score, and per-signal
contributions. Explanation data is opt-in so default agent output stays bounded.

The opt-in explanation also carries a compact `packing` envelope: the derived
token budget, estimated usage, included projection depths, omitted ids, active
task-set profile, and completeness. Packing still governs every default call;
only its accounting envelope is omitted to preserve the token budget.
`packContextCandidates` exposes the same
deterministic optimizer to SDK consumers. It admits required anchors first,
penalizes redundant clusters, applies uncertainty-aware value, and buys
identity → summary → full upgrades so relevant rows lose detail before they are
omitted. Built-in `context` and `next` profiles select intent-appropriate
diversity and uncertainty policies while required safety anchors remain
mask-immune. An optional `latencyBudgetMs` bounds candidate comparisons; the
report discloses `selection_complete`, `termination_reason`, evaluated rows,
the active profile, and the full projection-degradation ladder.

The optional context-usage feedback loop is a derived runtime artifact under
`.agents/pm/runtime/context-usage.jsonl`. Serving events retain only author,
timestamp, surface, profile, item id, rank, and inclusion; subsequent reads and
mutations record item id and command intent. The bounded ledger compacts by age and count,
never enters item history, and feeds a decayed `usage_affinity` signal with an
exploration floor. SDK hosts can use `recordContextUsageServing`,
`recordContextUsageTouch`, `recordContextUsageTouches`, and
`readContextUsageAffinity` directly. Set
`PM_CONTEXT_USAGE_DISABLED=1` for a zero-read/zero-write opt-out.

Custom tools can evaluate the same behavior without shelling out:

```ts
import {
  runContextEvaluationCorpus,
} from "@unbrained/pm-cli/sdk";

const report = await runContextEvaluationCorpus([{
  id: "returning-agent",
  surface: "context",
  options: { limit: "5" },
  judgments: { "pm-current": 3, "pm-support": 2 },
  required_ids: ["pm-current"],
  continuity_ids: ["pm-current", "pm-support"],
  token_budget: 1200,
  rationale: "Resume claimed work with its supporting context.",
}], pm, {
  ndcg: 0.9, reciprocal_rank: 0.9, required_recall: 1,
  continuity_coverage: 1, token_budget_adherence: 1,
});
if (!report.passed) throw new Error(report.failures.join(", "));
```

`PmClient` directly satisfies `ContextEvaluationReader`, including universal
budget receipts. The evaluator preserves the complete packet and refuses
whole-result omissions with `context_evaluation_read_incomplete` before scoring,
including omissions caused by a shared session despite an unbounded per-read
budget. Increase the budget or start a fresh session before retrying. Ordinary
bounded row selection remains evaluable. Tracked by
[pm-i4kxx1](../.agents/pm/tasks/pm-i4kxx1.toon).
See [SDK consumer receipts](SDK_CONSUMER_RECEIPTS.md) for recovery and package-generation contracts.

The evaluator calls only the public `context()` / `next()` reader contract. It
scores nDCG, reciprocal rank, required-item recall, returning-agent continuity,
and deterministic `ceil(UTF-8 JSON bytes / 4)` token-budget adherence. Reports
retain attribution only for served items, while token accounting measures the
normal packet without the opt-in ranking explanation.

`PmClient` and `runAction` isolate extension registries per asynchronous request.
Clients that provide `pmRoot` can activate unrelated workspaces concurrently
without registration leakage. Calls that explicitly override `cwd` remain
serialized because Node's `process.chdir` is process-global; omit `cwd` when an
explicit `pmRoot` fully identifies the workspace and parallel throughput matters.

`PmClient` convenience methods (`list`, `create`, `update`, and the rest) accept
command options only. For per-call runtime overrides such as `cwd`, `path`, or
`noExtensions`, use `run` or call `runAction` directly:

```ts
await pm.run("list", { cwd: "/path/to/project", options: { status: "open" } });
await pm.run("create", { title: "Capture SDK input", type: "Task" });
```

For `create`, `PmClient.run` also accepts the common structured top-level item
keys (`title`, `type`, `status`, `description`, `body`, `priority`, `tags`,
`parent`, `createMode`, and `allowMissingParent`) and maps them to command
options. This keeps dynamic SDK callers ergonomic while the typed `pm.create`
method remains the preferred fully documented path.

For item-type context, use the CLI inspection primitives before issuing custom-domain mutations:

```bash
pm schema list --json
pm schema show Experiment --json
```

`schema list/show` include built-in, persisted custom, and extension-provided item types. Extension-provided types include provenance (`layer` and package/extension name) in `show --json`, which helps agents decide whether a missing type should be registered persistently with `pm schema add-type`, added through `pm init --type-preset`, or provided by an installed package.

When a package-owned command is missing at runtime, CLI usage guidance now includes a deterministic install hint (for example `pm install calendar` or `pm install search-advanced`) so agents can recover in one retry.

Package installs currently activate only extension resources. Additional package resource kinds (`docs`, `examples`, `assets`, `prompts`) are metadata-first and available through package manifest/catalog inspection.

Package tests can assert the normalized manifest through the SDK without
reimplementing resource sorting, alias normalization, or package.json parsing:

```ts
import {
  assertPackageManifest,
  readPmPackageManifest,
} from "@unbrained/pm-cli/sdk";

const manifest = await readPmPackageManifest(packageRoot);

assertPackageManifest(manifest, {
  packageName: "@acme/pm-incident-workflow",
  aliases: ["incident-workflow"],
  resources: {
    extensions: ["extensions/incident-workflow"],
    docs: ["README.md"],
    examples: ["examples/basic.md"],
    assets: ["assets/workflow-diagram.png"],
    prompts: ["prompts/triage.md"],
  },
});
```

Package tests can also assert extension registrations without importing private
loader internals. Prefer `createExtensionTestHarness` — its `assert*`/`run*`
methods bind to the right sub-registry for you:

```ts
import { createExtensionTestHarness } from "@unbrained/pm-cli/sdk/testing";

const ext = await createExtensionTestHarness(extensionModule, {
  capabilities: ["commands", "schema"],
});

ext.assertCommandContract({
  name: "incident triage",
  flags: ["--severity"],
});
ext.assertFlags({ name: "list", flags: ["--incident-filter"] });
const { result } = await ext.runCommand({
  command: "incident triage",
  options: { severity: "high" },
});
const summary = ext.activationSummary();
const reference = ext.renderMarkdown({ title: "incident package surfaces" });
await ext.deactivate();
```

For provider-safe schemas, use `PM_PROVIDER_TOOL_PARAMETERS_SCHEMA`. It is flat and avoids advanced schema constructs such as root `oneOf`.

## Capability Requirements

| Registration                 | Manifest capability |
| ---------------------------- | ------------------- |
| `registerCommand`            | `commands`          |
| inline command flags         | `schema`            |
| `registerFlags`              | `schema`            |
| `registerItemFields`         | `schema`            |
| `registerItemTypes`          | `schema`            |
| `registerRelationshipKinds`  | `schema`            |
| `registerMigration`          | `schema`            |
| `registerProfile`            | `schema`            |
| `registerImporter`           | `importers`         |
| `registerExporter`           | `importers`         |
| `registerParser`             | `parser`            |
| `registerPreflight`          | `preflight`         |
| `registerService`            | `services`          |
| `registerRenderer`           | `renderers`         |
| lifecycle hooks              | `hooks`             |
| `registerSearchProvider`     | `search`            |
| `registerVectorStoreAdapter` | `search`            |

Some override surfaces are single-winner: command overrides, parser overrides,
preflight overrides, and output renderers. Preflight overrides can declare
static command ownership, allowing disjoint packages to compose without false
collisions or unrelated callback invocations:

```ts
const preflight = definePreflightOverride({
  commands: ["incident triage", "incident close"],
  run: (context) => ({
    enforce_mandatory_migration_gate:
      context.decision.enforce_mandatory_migration_gate,
  }),
});

api.registerPreflight(preflight);
```

Command paths are normalized. Two scoped overrides collide only when their
ownership overlaps; an empty or omitted `commands` list retains legacy global
behavior and collides with every other override. Activation summaries and
persisted contribution inventories expose `preflight_ownership`, so doctor and
static tooling can explain the decision. Keep handlers narrowly scoped and
verify package combinations with:

```bash
pm package doctor --project --detail deep --trace
pm package doctor --project --isolated --detail deep --trace
pm health --check-only --brief
```

Use `--isolated` (alias `--ignore-global`) for hermetic package smoke tests:
project diagnostics skip global registrations and avoid machine-local
renderer/service overrides. The same isolation can be applied to a whole
subprocess suite by setting `PM_GLOBAL_PATH` to a temporary directory.

Collision warnings are deterministic and include package names plus deactivation guidance.
Renderer ownership is independently scoped inside that single-winner format:
declare `commands`, a `resultDiscriminator`, or both so the host can skip the
callback for unrelated output. Doctor warns only for unscoped legacy renderers;
collision reporting still applies when packages compete for the same format.
If extension code calls a `register*` API without declaring the matching
manifest capability, activation fails with
`extension_capability_missing:<name>:<capability>` in doctor triage. Run doctor
with `--trace` to see the exact method, `missing_capability`, and manifest
capability entry to add before publishing.

## Minimal Command Extension

Read-only command handlers can opt into the host output contract with
`read_output: { row_keys: ["items"] }`. This public declaration is tracked by
[pm-extension-read-output-controls](../.agents/pm/features/pm-extension-read-output-controls.toon).
It supports `outputInclude`, `outputLimit`, `outputBudget`, `outputFormat`,
`outputSession`, `outputCursor`, and `outputRowContract` through CLI flags,
`PmClient.run(action, { options })`, and MCP `pm_run`. Inspect the active
command's flags and schemas with `pm contracts --command "<path>" --full`.

```ts
api.registerCommand({
  name: "inventory rows",
  read_output: { row_keys: ["items"] },
  run: () => ({ items: [{ id: "asset-1", title: "Camera" }], count: 1, total: 1 }),
});
```

Add `continuation: { option: "after", row_field: "id" }` when the command can
continue after any of its rows: pm then gives a page that `--output-limit` cut the
cursor after its last row. A command that cannot do this, but changes nothing, adds
`read_only: true`, and pm names the limit to repeat the read with. See
[extension commands that continue a cut page](READ_OUTPUT_CONTRACTS.md#extension-commands-that-continue-a-cut-page).

A command that only reads but returns no rows declares `read_only: true`
instead. A pm that is older than the project's pin counts a command without either
declaration as a write and refuses it there. Only the package commands pm knows by
name, such as `calendar`, `templates` and `changelog`, need none; a package that
replaces a command of pm, such as `list`, does. See
[what counts as a write](SDK_RUNTIME_BOUNDARIES.md#what-counts-as-a-write).

The handler must return a structured object. Each declared path must contain
an array or object map; paths may be nested, unique and non-overlapping. Use
`row_keys: []` for a singleton result. Activation snapshots the declaration,
and the host validates the collections of the result it delivers before
projecting them or rendering them. That result is the handler's own unless an
`output_format` service returns a structured replacement: the replacement is
then validated in its place, so a replacement that supplies the declared rows
is admitted even when the handler's result lacks them, while a string rendering
replaces nothing and the handler's result is validated. A command that
delivers a compact receipt (for example `{ ok: true, output: "report.md" }`
after writing a file) keeps returning its rows, or an empty collection, and
lets its `output_format` service render the receipt; a receipt-only result is
refused with `extension_read_output_invalid`. `runRegisteredCommandForTest`
and `createExtensionTestHarness().runCommand()` run a handled read-output
result through native `formatOutput` itself, inside an isolated runtime that
holds the activation's commands, services and registrations: the
mutation-receipt projection, command-result overrides, suppressed host
output, `output_format` services and encoding resolution apply as they do
natively, so a package test fails exactly where the native CLI would
([pm-gh1729](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1729.toon),
tracker record excluded from npm). Before the handler runs, and before
extension flags are normalized as native dispatch orders it, the harness also
applies the native admission of universal output controls, read from
`global` and from `options`, in any spelling a caller uses for a declared or
host key: a command without `read_output` given a control that shapes a read
is refused with `read_output_surface_unsupported` (exit 2, the native
message) while a renderer-only `outputFormat` stays accepted, a malformed
value such as `outputFormat: "yaml"` is refused, and a
native hybrid surface an extension extends refuses a mutation combined with
them as `read_output_mutation_conflict`, positional annotation text
(`args: ["pm-x", "text"]` on `comments`, `notes` or `learnings`) included. The
harness runs the handler registered at the exact path, so it judges the call
as SDK dispatch judges an extension dispatch, by presence, whatever native
surface the path resolves to: an `item notes` handler given `stdin:
"markdown"` is refused like one registered at `notes`. A registry built by hand instead of
through `activateExtensionForTest` carries no declarations and is not checked
([pm-gh1769](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1769.toon),
tracker record excluded from npm). For an extension command the refusal names
the command and its owner ("Universal output controls apply only to read
commands; extension command glossary resolve (pm-glossary) declares no
read_output.") and carries `details.extension`, `details.extension_package`,
`details.declared_read_output: false` and `details.author_recovery`, the
declaration that fixes a command that only reads; a core command's refusal is
unchanged
([pm-gh1814](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1814.toon),
tracker record excluded from npm). To catch a missing declaration in the
package's own suite, call `assertNoUndeclaredReadSurfaces(activation.commands)`
after the command tests, for example in `afterAll`. It throws for every command
`runRegisteredCommandForTest` ran successfully whose runs never changed the
tracker and that declares no `read_output`, naming the declaration to add. A
change means changed contents, permission bits or owning user and group
(on a shared tracker a repair that only regroups `settings.json` changes who
can edit it; contents are compared by
SHA-256, so a same-length rewrite that keeps its timestamp counts; timestamps
alone do not) in any file under the tracker root other than the caches pm reads
maintain themselves, matched by exact name (metadata caches and their context
shards, the metadata query index, context signals and usage, the history drift
cache, event index and stream summary, the graph query cache, and the package
update observations an online `package manage` records). Installed
`node_modules` and `.git` directories are not hashed file by file; every entry
in them counts by its stat signature (path, kind, permission bits, size, inode
and change time, read without following links), so a write inside one, a
same-size rewrite included, counts at the file system's timestamp granularity,
and an unchanged tree leaves the run eligible (a regular `.git` pointer file,
as in a Git worktree, or a link by either name is fingerprinted by contents). A tracker root that exists but cannot be
reached (under an unsearchable parent, or a link to such a target) is
unobserved, never an absent tracker. A directory counts by its presence,
permission bits and owner (never its timestamps), the tracker root included,
so creating an empty directory or changing a directory's mode or ownership
counts. A symlinked tracker
root also counts by its link target and the link's own owner, read before
following the link, so retargeting it to another tracker with identical
contents, or between two unavailable targets, or regrouping only the link,
counts; a root link that cannot be read is unobserved. Only creating the
`runtime/` directory is exempt, because reads create it for their caches;
changing an existing `runtime/` directory's mode, removing it, or creating
one the harness cannot read counts. A symbolic link is
identified by its target and its own owner as well as by what it reaches, so
retargeting it or regrouping only the link (`lchown`) counts, even at a cache
path: only a regular file there is exempt. The run
evidence is attached to the registry at activation, so a test may freeze
`activation.commands` and still run commands and read findings. A tracker file
or directory the harness cannot read, and any entry that is neither a file nor
a directory (a FIFO, socket or device, which it never reads because a read
could block), counts as changed in every run, so no command run while one
exists is reported as a reader. Everything else counts, including
the rest of `runtime/` (workspace snapshots, a saved graph audit baseline,
session state), so a cache missing from that list can only hide a reader,
never report a writer; `findUndeclaredReadSurfaces`
returns the same findings as data. `pmRoot` is trimmed as the SDK trims an
explicit root, so a blank one selects no tracker, and resolved once as native
dispatch resolves it (a workspace root redirects into its `.agents/pm`, which
may link to a shared tracker): the handler's `context.pm_root`, the command
SDK and the fingerprint all use that tracker. A `pmRoot` without a
`global.path` runs as `pm --path <pmRoot>` does, so the handler's
`context.global.path` names it and a writer the handler hands `context.global`
writes the observed tracker, whatever `PM_PATH` names. A run whose `pmRoot` and
explicit `global.path` resolve to different trackers, before or after the
handler runs, is unobserved. The harness observes `pmRoot`, or, when a
test passes none, the tracker an explicit `global.path` or a non-blank
`PM_PATH` selects, as the SDK resolves them (a handler that forwards
`context.global` to an SDK writer changes that one); with none of them, it
observes no tracker and never discovers the workspace's own. A run is
observed when the harness observes a tracker and the test passed no `sdk` or
`sdkFactory`; a successful observed run that left the tracker unchanged is
read evidence. Any unobserved run, successful or failed, withholds the
command's finding, since its handler may have written to a tracker the harness
never saw. A run that changed the tracker clears the command whoever built the
SDK, even when the handler then failed or threw; an observed failed run that
wrote nothing proves nothing. Native command paths (an alias path such as
`item comments` resolves to its native operation, whose read controls it
inherits), commands bound to a native action, and importer or exporter commands (`registerImporter` and
`registerExporter` accept no `read_output`; judged by the handler dispatch
runs, so a `registerCommand` that replaces the path is reported as itself,
and marked on that handler entry under a registry-wide symbol, so every SDK
copy loaded in the process recognizes it)
cannot declare `read_output` and are never reported. Writes outside
the tracker root are not observed. The evidence assumes runs on one tracker do
not overlap: an overlapping run can undo another's write (one creates a file
the other removes) and leave both looking like reads, so concurrently running
tests each need their own tracker. Pass
`{ allow: ["<command>"] }` for a command that writes outside the tracker, such
as a file export or a network call. Avoid
reserved metadata and prototype property names. The declaration promises a
read-only handler; writers and undeclared commands keep refusing read controls,
and native commands/actions retain their existing contracts. A declaration
cannot shadow native dispatch; choose a distinct package action.

Receipts and continuation cursors identify the canonical extension command.
Resume with the returned cursor and the same semantic inputs; changed rows
refuse stale continuation. A command may own an ordinary `--after` operand,
such as a second snapshot file. The host treats that value as a producer
cursor only when it carries the SDK query-cursor envelope that
`paginateQueryRows` and `encodeQueryCursor` issue. Only then does the page get
the sparse `continuation_contract` envelope. Any other value keeps the requested
row contract and every first-page field
([pm-gh1798](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1798.toon);
tracker record excluded from npm). A budget that cannot fit useful content returns the
shared `output_budget_exceeded` branch, and CLI exits 2. SDK consumers should
check `isReadOutputBudgetExceeded` before treating the payload as their result.
Packages can describe their own omitted groups with the existing
`OutputProjectionDeclaration`; the host also discloses reductions caused by
its output controls. JSON and TOON estimates include their receipts. A scoped
`registerRenderer` replacement or `output_format` service is measured too: the
estimate, compaction and omission describe the string it returns, and an
infeasible budget returns the native refusal rather than the renderer's output
(see [Read Output Contracts](READ_OUTPUT_CONTRACTS.md#delivered-bytes-intent-budgets-and-complete-receipts)).
For a read that declares read output, the host calls a scoped renderer once
for every estimate it measures. That includes each compaction candidate as
well as the final delivery, so such a renderer must be pure, idempotent and
cheap: no counters, file writes or timestamps in its output, and no expensive
work per call. If the final rendering costs more than its receipts measured,
the host re-measures the read and delivers it natively instead.
Read intents report an omitted result either through `output_budget_exceeded`
or through `budget_exceeded`; `isReadResultOmittedForBudget` recognizes both.

```ts
import { defineExtension } from "@unbrained/pm-cli/sdk";

export default defineExtension({
  activate(api) {
    api.registerCommand({
      name: "hello",
      action: "hello",
      tier: "standard",
      family: "extensions",
      description: "Return a deterministic hello payload.",
      intent: "verify SDK extension activation",
      examples: ["pm hello"],
      failure_hints: [
        "Run pm package doctor --detail deep --trace on activation failures.",
      ],
      run: async () => ({ ok: true, message: "hello" }),
    });
  },
});
```

Manifest:

```json
{
  "name": "hello",
  "version": "0.1.0",
  "entry": "./index.ts",
  "pm_min_version": "2026.5.31",
  "trusted": true,
  "sandbox_profile": "strict",
  "permissions": {
    "fs_read": false,
    "fs_write": false,
    "network": false,
    "env_read": false,
    "env_write": false,
    "process_spawn": false
  },
  "capabilities": ["commands"]
}
```

`pm_min_version` is an inclusive minimum pm CLI version. When the installed CLI is older than the manifest requires, discovery emits `extension_pm_min_version_unmet:<layer>:<name>:required=<version>:current=<version>` and does not load the extension. Use a plain numeric version such as `2026.5.31`; `>=2026.5.31` is accepted for compatibility with `engines.pm`, but ranges beyond an inclusive minimum are not interpreted.

Manifest typing also accepts optional `engines` metadata:

```json
{
  "engines": {
    "pm": ">=2026.5.31",
    "node": ">=22.18"
  }
}
```

Use `pm_min_version` for the loader gate. Keep `engines` as package-manager and tooling metadata.
For pure command packages, keep `trusted: true`, `sandbox_profile: "strict"`, and all six permissions set to `false`; relax only the permission keys the package actually needs and verify the result with `pm package doctor --project --detail deep --trace`.

For a complete commands-capability package that combines `registerCommand`,
`registerFlags`, and `registerParser`, see the first-party
[pm-command-kit exemplar](../packages/pm-command-kit/README.md).

Every command definition can declare its agent-surface `tier` (`core`,
`standard`, `full`, or `internal`) and capability `family`. These are the same
fields projected into CLI help, completion, MCP profiles, workspace contracts,
and generated routing documentation. Omitted package values normalize to
`standard` and `extensions`.

For a generated starter, use `pm package init ./my-package`. Pass
`--capability hooks` to scaffold a command plus an `afterCommand` lifecycle
reactor and a runnable `node:test` file that exercises
`activateExtensionForTest`, `assertRegisteredHook`, `runRegisteredHookForTest`,
and `deactivateExtensionForTest`. Pass `--capability search` to scaffold a
command plus a deterministic search provider/vector-store adapter pair and a
runnable `node:test` file that exercises `assertRegisteredSearchProvider`,
`assertRegisteredVectorStoreAdapter`, `runRegisteredSearchProviderForTest`, and
`runRegisteredVectorStoreAdapterForTest`. Pass `--capability importers` to
scaffold paired import/export commands with example flag metadata and a runnable
`node:test` file that exercises `assertRegisteredImporter`,
`assertRegisteredExporter`, `runRegisteredImporterForTest`, and
`runRegisteredExporterForTest`; the generated manifest declares both `importers`
and `schema` because extension flag metadata is schema-governed. Pass
`--capability schema` to scaffold a command plus a custom item type, item field,
and migration (via `registerItemTypes`/`registerItemFields`/`registerMigration`)
and a runnable `node:test` file that exercises `assertRegisteredItemType`,
`assertRegisteredItemField`, `assertRegisteredMigration`, and
`runRegisteredMigrationForTest` — a copyable starting point for modeling a
project domain. Pass `--capability profile` to scaffold a command plus a complete
project-profile archetype (item types, statuses, fields, a per-type workflow,
config, a create template, and package recommendations via `registerProfile`) and
a `node:test` file exercising the harness-bound `assertProfile` (the public
`assertRegisteredProfile`); it omits
`activation.commands` (granted by the same `schema` capability) so the contributed
profile resolves through `pm profile list/show/apply` and `pm profile apply <name>`
tailors a fresh tracker in one shot — the broadest customization primitive in one
copyable starter.

The four override surfaces complete the matrix to one starter per SDK
registration capability. Pass `--capability renderers` to scaffold a `toon`
output renderer override (via `registerRenderer`, scoped to its own command so
other output passes through) with a `node:test` file exercising
`assertRegisteredRendererOverride` and `runRegisteredRendererOverrideForTest`;
`--capability parser` for a parser override (via `registerParser`) that rewrites
the command's parsed options — the starter command declares matching
`--shout`/`--upper` flags (so the manifest also declares `schema`) and surfaces
the normalized value, making the override runnable through `pm <command> --shout`
— exercising `assertRegisteredParserOverride` and
`runRegisteredParserOverrideForTest`; `--capability preflight` for a preflight
override (via `registerPreflight`) over pm's pre-run migration/format gate
decision, exercising `assertRegisteredPreflightOverride` and
`runRegisteredPreflightOverrideForTest`; and `--capability services` for an
`output_format` service override (via `registerService`, scoped to its own
command), exercising `assertRegisteredServiceOverride` and
`runRegisteredServiceOverrideForTest`.

`--capability` is repeatable so layered shell/config invocations compose
predictably. Repeating one value is idempotent. Supplying two distinct starter
capabilities fails with a usage error instead of silently choosing the last
value; select one starter and add further blueprint surfaces after scaffolding.

Every command-bearing variant's generated `manifest.json` also declares
`activation.commands` — the exact command paths the starter registers — so pm
activates the package lazily, importing and running `activate` only when an
invoked command matches. This mirrors every first-party bundled package and is
the contract authors keep in sync with their registrations: an omitted or stale
entry means the matching command will not dispatch from the CLI (globally-scoped
surfaces such as hooks and search providers for built-in search commands still
activate regardless). The `schema` starter is the deliberate exception: it omits
`activation.commands` so its custom item type — a global contribution that
built-in commands like `pm create <type>` must see — activates conservatively for
every command rather than gating on the package's own commands.

Each `--capability` starter authors an imperative `activate` body. To scaffold the
declarative `composeExtension` form instead, pass `--declarative` to
`pm package init` / `pm package scaffold` (it is an init/scaffold flag, package-mode
only — every `--capability` variant emits its blueprint form, since `composeExtension`
is a runtime SDK value import that only package-mode authoring links) — see
[Declarative Authoring](#declarative-authoring). See [EXTENSIONS.md](EXTENSIONS.md)
for the manifest-field reference.

## Self-Identity and Lifecycle

`activate(api)` receives a read-only `api.extension` describing the extension it
was created for, so authors can emit self-identifying logs, gate on their own
version, and build better error messages without re-reading the manifest:

```ts
export default defineExtension({
  activate(api) {
    // api.extension: { name, layer, version, capabilities, pm_min_version?, pm_max_version?, source_package? }
    if (api.extension.version.startsWith("0.")) {
      api.hooks.afterCommand(() => {
        // ...pre-1.0 behaviour, labelled with api.extension.name
      });
    }
  },
});
```

`api.extension.capabilities` is filtered to the canonical capability set, and both
the object and its `capabilities` array are frozen.

Modules may also export an optional VS Code-style `deactivate` teardown hook. The
host runs it on shutdown/reload — the long-running MCP server invokes it between
native-action requests — so an extension can close connections, clear timers, and
release buffers opened during `activate`. `deactivate` runs only for extensions
that activated successfully (a failed `activate` never fully initialized), and
teardowns run concurrently. Teardown is best-effort: a throwing `deactivate` is
recorded as a warning, never propagated, and each hook is bounded by a host
timeout so one extension cannot block another's cleanup or a host reload. Hosts
that call `deactivateExtensions` directly may pass `deactivate_timeout_ms: 0` or
`Infinity` only when they intentionally want to wait indefinitely.

```ts
export default defineExtension({
  activate(api) {
    /* open resources */
  },
  async deactivate() {
    /* close connections, flush sinks, clear timers */
  },
});
```

## Flag Contracts

`FlagDefinition` (used by `registerFlags` and inline command `flags`) supports the
same list/default semantics as core flags:

- Flag and schema authoring interfaces are closed contracts: misspelled
  properties fail TypeScript excess-property checks instead of surviving until
  runtime activation. Use only documented top-level fields and translate
  package-private metadata before registration.
- `value_type` is the canonical coercion kind (`string` | `number` | `boolean`;
  the aliases `int`/`integer`/`float` and `bool` are also accepted). The
  deprecated `type` alias is still read, but `value_type` wins when both are set
  (`value_type ?? type`). An unrecognized value type is rejected at registration.
- `list: true` makes a repeated, comma-joined flag accumulate into an array —
  parity with core list flags such as `--tags`. `--scope a,b --scope c` resolves
  to `["a", "b", "c"]`, with each element coerced by `value_type`. Long and
  short aliases share one accumulator, so `-s a --scope b,c --scope=d` preserves
  command-line order as `["a", "b", "c", "d"]`.
- `default` (a scalar, or an array of scalars for a `list` flag) is applied when
  the flag is omitted; for a `list` flag the default is flattened into the
  accumulated array exactly like a provided value — comma-joined strings (e.g.
  `default: "a,b"` or `default: ["a,b", "c"]`) are split into elements. A default
  that would not cleanly coerce under the declared `value_type` (e.g.
  `value_type: "number", default: "abc"`) is rejected at registration.
  Declared defaults are discoverable without running the command: text help
  shows `(default: ...)`, JSON help uses `default_value`, and runtime flag
  contracts and command schemas use `default`, preserving strings, numbers,
  booleans, empty strings and arrays. These are declaration values; runtime
  coercion and list flattening still apply during execution. Explicit values
  replace omitted-flag defaults, including list defaults. Tracked by
  [pm-gh1560](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1560.toon)
  (repository-only tracker record, excluded from npm).
- `value_validation` (`"coerce"` | `"strict"`, tracked by
  [pm-extension-scalar-validation](../.agents/pm/features/pm-extension-scalar-validation.toon))
  decides what happens to a `number`/`boolean` token that does not coerce.
  `coerce` is the compatible default: the raw token reaches the handler for its
  own validation (`--limit abc` arrives as `"abc"`). `strict` refuses the
  invocation before dispatch with `extension_flag_value_invalid` (exit 2),
  naming the flag, the command, the expected grammar, and the received token;
  list entries are checked one by one, including attached values on boolean
  list switches. CSV boolean lists accept `true,false`; repeatable boolean
  lists keep each occurrence as one value. Switch presence (`--verbose`,
  `--no-verbose`), the legacy `bool` optional-value grammar (`--enabled` alone
  is `true`), declared defaults, and string flags are unaffected. `strict` on a
  `string` or untyped flag is rejected at registration because there is nothing
  to validate.

```ts
api.registerFlags("report", [
  {
    long: "--scope",
    short: "-s",
    value_type: "string",
    list: true,
    default: "all",
  },
  { long: "--limit", value_type: "number", default: 20, value_validation: "strict" },
]);
```

Dynamic extension commands follow the same end-of-options contract as core
commands. Put `--` before variadic content that begins with a dash or resembles a
pm flag: `pm query run -- RETURN -h --json`. Everything after the separator is
delivered to the registered positional arguments unchanged.

### Handler keys and ownership

A declared flag reaches the handler in `context.options` under one **handler
key**: the long flag in camel case (`--status-filter` becomes `statusFilter`;
a legacy underscore spelling such as `--include_history` keeps it). A flag with
only a short letter uses that letter in lower case (`-S` becomes `s`; argv also
delivers `S`). Every caller
gets the same key, defaults, and coercion, because CLI argv dispatch,
`PmClient.run`, MCP tool calls, and `runRegisteredCommandForTest` share one
definition-driven normalizer
([pm-gh1665](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1665.toon),
tracker record excluded from npm). A direct caller should pass the handler key.
The flag's own spellings (`status-filter`, `--status-filter`, or its short
letter) fold into the same key. Two
spellings of one flag with different values are refused with
`extension_option_spelling_conflict` (exit 2) instead of silently picking one.
CLI argv gets the same refusal: `pm demo-brief --status-filter open -s closed`
exits 2 instead of running with whichever value Commander kept last. Equal
values after the declared coercion (`--count 1 -c 1.0`), repeats of one
spelling, and `list` flags keep their accumulation
([pm-wlxf8f](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-wlxf8f.toon),
tracker record excluded from npm):

```ts
const client = new PmClient({ pmRoot });
await client.run("demo-brief", { options: { statusFilter: "closed" } }); // handler key
await client.run("demo-brief", { options: { "status-filter": "closed" } }); // same result
```

Direct callers get the refusals CLI argv gets, with the same codes and exit 2,
before the handler runs
([pm-gh1726](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1726.toon),
[pm-gh1727](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1727.toon),
tracker records excluded from npm). Match on the code, never the message:

| Condition | Code | Structured fields |
| --- | --- | --- |
| Required flags are missing (an empty array counts as missing for a `list` flag) | `missing_required_option` | `details.missing`: `flag` and `field` (the handler key) of each one; `recovery.missing`: every flag; `flag`, `field`: the first one |
| A key is neither a declared spelling nor host-owned | `unknown_option` | `flag` (dashed form of the key) |
| A disabled flag is supplied | `extension_option_disabled` | `flag` |
| An array is passed to a flag that is not `list`/`repeatable`, or a strict value is malformed | `extension_flag_value_invalid` | `flag` |

Host-owned keys pass through untouched: every reserved host flag in camel case,
snake_case or dashed form (`json`, `outputBudget`, `output_budget`, `pmPath`,
`--json`), the positive key of each `--no-*` switch, and the action-transport
keys `force`, `subcommand`, `inputResponses` and `requestState`. The
unknown-key refusal applies to extension-created commands only: on a command
path core itself registers that an extension extends or overrides (`list`;
package-owned compatibility paths such as `calendar` or `guide` stay strict),
the native contract
(its aliases, negated flags and settings-dependent runtime fields) owns every
key the extension does not declare, so those keys keep passing through. A
command that declares no flags still receives every key (pm-4of199, below).
A `repeatable` declaration counts as `list` for these checks, as the loader
expands it, also when `normalizeDirectExtensionCommandOptions` is called
directly. An
extension action also keeps the caller's values as given: the native
`tags`-to-CSV and `dep`-to-array rewrites of core commands do not apply to it.
On the CLI, each bare occurrence of a repeatable boolean switch reaches the
handler as `true` (`--many --many` is `[true, true]`), and bare and attached
occurrences keep their argv order: `--many=false --many` is `[false, true]` and
`--many --many=false` is `[true, false]`. The order comes from the same argv
scan that resolves spelling conflicts, so a token another option consumed as
its value (`--from-tracker --many`) is not a switch occurrence
([pm-g2zzus](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-g2zzus.toon),
tracker record excluded from npm). A direct caller's negated
spelling of a declared boolean (`no-many`, `--no-many`) inverts token by token
and is then judged exactly as the canonical spelling: on a `list` boolean,
`{ "no-many": "true,false" }` is `{ many: [false, true] }`, a blank segment is
refused under `value_validation: "strict"` and dropped otherwise, and
`{ many: false, "no-many": true }` is one value, not a spelling conflict. A
`repeatable` boolean keeps each occurrence atomic, so `"true,false"` is one
malformed token under either spelling. A value that is not a boolean token
(`"bogus"`) cannot be inverted and is refused with `extension_flag_value_invalid`.

`pm contracts --command <command> --flags-only --json` publishes the key as
`sdk_option` on every extension-declared row, and marks the row `owner:
"extension"`. The same entry lists the host flags the command inherits under
`inherited_flags`, each marked `owner: "host"` because it arrives in
`context.global`, not in `context.options`
([pm-gh1666](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1666.toon),
tracker record excluded from npm):

```json
{
  "command": "demo-brief",
  "flags": [{ "flag": "--status-filter", "owner": "extension", "sdk_option": "statusFilter", "default": "open" }],
  "inherited_flags": [
    { "flag": "--json", "owner": "host", "reservation_scope": "inherited", "value_arity": "none" },
    { "flag": "--pm-path", "aliases": ["--path"], "owner": "host", "reservation_scope": "inherited", "value_arity": "required", "value_name": "path" }
  ]
}
```

`pm help <command> --json` carries the same split as `options` and
`inherited_options`, and text help prints an "Inherited host flags" section.
Core commands publish the same split when the request names one command, with
`--no-extensions` included (a core command survives it), the read-output
controls only on read surfaces (help lists them on the `package`, `packages`
and `extension` roots by command path, each described as applying only with
`--catalog`, or with `--manage` without `--fix-managed-state`; runtime
admission refuses them in any other mode),
and `--expect-hash` where the runtime admits it (not on reads, the static
inventory, read-only subcommands, or native writers that write no existing
item, such as `create`, `copy`, `config` and `gc`; pm-oehf5s). `schema`
admits it only with `subcommand` `rename-field`, `rename-type`,
`remap-status` or `policy-approve`, which write existing items, read with the
handler's precedence (a top-level `subcommand` wins over `options.subcommand`),
and its contract row says so; the strict MCP schema encodes the same condition
for every placement dispatch reads (`expectHash` or `expect_hash`, top-level or
inside `options`), where an empty list counts as no guard, as it does at dispatch.
The package roots (`package`, `extension`) and the install and upgrade spellings
keep the guard, because the package code they run may write existing items; an
SDK alias is judged by its own name, so `package-catalog` refuses it as
`pm package catalog` does. An
SDK or MCP caller that passes `expectHash` to one of the refusing actions now
receives `expect_hash_requires_mutation` instead of an `expect_hash_unchecked`
warning; drop the guard there, since those actions never evaluated it
([pm-6vk110](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6vk110.toon),
tracker record excluded from npm).
For an extension command the inherited set is derived from the reserved
host-flag table: read-output controls (`--output-include`, `--output-limit`,
`--output-budget`, `--output-session`, `--output-cursor`,
`--output-row-contract`) appear only on commands that declare `read_output`,
`--no-extensions` never appears because it removes the command itself, and
root-only flags (`--version`, `--all`, `--explain`) are refused as unknown
unless the command declares them.

On the CLI, a command with declared flags refuses any other option with
`unknown_option` (exit 2), and the refusal lists exactly what the command
accepts: its declared flags, then its inherited host flags, never
`--no-extensions` or, on a command without `read_output`, the read-output
controls
([pm-4of199](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4of199.toon),
tracker record excluded from npm). A command that declares no flags still
receives undeclared options in `context.options`, because released packages
read options they never declared; pm-4of199 tracks refusing them once those
packages declare their flags. Declare every option a handler reads with
`api.registerFlags` or inline `flags`, so the command keeps working when that
refusal lands.

## Output Ownership

Unicode output policy ([pm-gh1624](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1624.toon), tracker record excluded from npm):
the built-in JSON and TOON formatters refuse unpaired UTF-16 surrogates in
structured output values or object keys with `text_unpaired_surrogate` and a
field path. Custom `toJSON()` values and boxed primitives are materialized once
per render using their native JSON semantics; the resulting snapshot is validated
and shared by both formatters. Valid astral characters and caller data are preserved. Extension
producers can call `assertWellFormedOutputText(value)` before returning
JSON-compatible data. When replacing malformed external text is intentional,
use `toWellFormedText(text)` from `@unbrained/pm-cli/sdk/core` (also available from
`@unbrained/pm-cli/sdk`); it replaces lone
surrogates with U+FFFD without splitting valid pairs. Apply normalization before
constructing object keys so the producer can handle possible key collisions.

Command handlers should normally return structured data and let the host select
TOON, JSON, service, or registered renderer output. A renderer override returns a
string when it owns the matching payload and `null` to fall back to native
rendering. Prefer declarative ownership so the host never calls it for unrelated
output:

```ts
api.registerRenderer("toon", (result) => `archive: ${JSON.stringify(result)}`, {
  commands: ["archive show"],
});
```

`commands` are normalized command paths. `resultDiscriminator` can additionally
recognize a package-owned result shape; when both are present, both must match.
`defineRendererOverride` accepts the equivalent
`{ commands, resultDiscriminator?, run }` object for declarative blueprints.
Unscoped callbacks remain source-compatible, but `pm package doctor` reports
them as globally owning the format.

When a command must write directly — for example, a streaming export,
binary response, or already-rendered protocol — return `suppressHostOutput()` so
the CLI does not append a second payload:

```ts
import { suppressHostOutput } from "@unbrained/pm-cli/sdk";

api.registerCommand({
  name: "archive stream",
  async run() {
    await writeArchiveToStdout();
    return suppressHostOutput({ records: 42 });
  },
});
```

The optional structured result remains available to command-result hooks,
telemetry, and embedded hosts, while the CLI writes no host-rendered output. The
marker is structural rather than identity-based, so separately installed
packages and custom SDK-built hosts can exchange it safely.

Service overrides should return an explicit `ServiceOverrideDecision` when
claiming or declining a payload:

```ts
api.registerService("output_format", (context) =>
  context.command === "archive show"
    ? { handled: true, result: JSON.stringify(context.payload) }
    : { handled: false },
);
```

For compatibility, `null` and `undefined` still decline `output_format`.
Legacy overrides that return the exact `context.payload` object now also
decline and emit a deprecation warning instead of accidentally claiming the
payload. Migrate those callbacks to `{ handled: false }` (or the exported
`declineServiceOverride()` helper) so intent does not depend on object identity.

`registerItemFields` and persisted runtime schema fields share one exported type
union (`string`, `number`, `boolean`, `string_array`, `array`, `object`). The
`string_array` kind is a repeatable string collection; `array` and `object`
preserve validated JSON containers. Extension declarations are compile-time
closed for TypeScript authors and validated again at activation for JavaScript.
A typo fails activation with a did-you-mean hint (e.g. `type: "strnig"` →
`Did you mean "string"?`) instead of silently passing and failing opaquely at use
time.

## Package Error Provenance

Expected package errors retain their structured `context` across separately
bundled SDK copies. Use `createPmCliExpectedError` to declare an expected refusal.
A custom exception carrying only `code`, `exitCode: 1` and `remediation` remains
an unexpected fault. Sentry error attribution uses the same bounded source
context as telemetry without requiring telemetry delivery or command tracing, with host version
and the registered command owner's manifest version. Noninteractive traffic
uses `automation`; explicit `test`/`dogfood` contexts retain their own environments.
Error events and usage logs tagged `user` use `production`, including when CI was inferred at initialization.
Early errors retain `--json` and `--quiet` automation attribution. Original
extension causes remain available locally through the SDK; Sentry's extra error
data integration does not copy cause payload fields into diagnostic contexts.
Explicit `SENTRY_ENVIRONMENT`, consent and test isolation remain authoritative.
Sequential commands clear previous extension attribution. Tracked by
[pm-gh1625](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1625.toon)
(tracker record excluded from npm).

`resolveTelemetrySourceAttribution(options?, env?, interactive?)` exposes that
same pure attribution policy to custom SDK hosts without reading configuration,
creating an installation identity, or sending data. Expected refusals use
`createPmCliExpectedError`; unexpected handler failures retain their original
non-enumerable `cause` in `CommandHandlerResult` and become
`ExtensionCommandError` in the CLI host. The host preserves structured diagnostics
and reports these faults as exceptions. An exception name alone cannot declare
an expected refusal when the original error violates the public contract.
SDK extension actions and delegated template reads retain the same failure kind.

## Expected CLI Errors

A package that echoes caller input in its own refusals or recovery commands
should remove URL credentials with the rule that the CLI and telemetry use
([pm-nhauur](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nhauur.toon); tracker record excluded from npm).
Apply `redactUrlCredentialsInToken(token)` to each argv token. Apply
`redactUrlCredentialsInText(text)` to free text. Both replace the span between
a URL's first `:` and its last `@` with `URL_CREDENTIAL_PLACEHOLDER`
(`[redacted]`). The token rule is complete for every spelling a URL parser
normalizes, and it is idempotent. A token with blanks keeps that one span, but
it starts after the longest provably public prefix that ends before a word that
starts a URL. Such a word has a scheme of two or more characters, then a colon
and a slash or backslash. A slashless URL such as `https:u:p@h` keeps the one
span. That prefix holds only words without a `:` or special-scheme URLs
whose host, with at most a numeric port, a `/` ends inside the word, no tab or
line break, and no possible userinfo of its own. So a public URL before a
separate credential URL is kept
([pm-gh1799](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1799.toon);
tracker record excluded from npm). A token that is one whole JSON object or
array, alone or after an inline option's `=`, is judged one string at a time,
keys included: each string is read as decoded, by the rule for a whole token
and by the authority reading described below, so the colon between a key and
its value never pairs with an `@` in a later string
([pm-3f6rre](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3f6rre.toon);
tracker record excluded from npm). `{"note":"see @scope/pkg"}` is returned unchanged, and
`{"url":"https://user:pass@host"}` becomes
`{"url":"https://[redacted]@host"}`, still valid JSON. A string that is
itself a JSON document is read the same way, up to four documents deep. A
document is told from other text in linear time, however many long member
names of one length it holds. A
nested string that opens like a document but is not read as one (it does not
parse, or it lies deeper) keeps one span from its start to its last at sign
(written, percent-encoded or spelled as a JSON unicode escape, which only a
reader of that document would decode),
so no credential the whole-token rule removed can reappear, and a second
pass finds nothing new. Inside a document the userinfo of every
scheme-relative authority (`//token@host/path`) is removed as well, since
such a URL has no scheme colon for the token rule to find: two or more
slashes or backslashes, with the tabs and line breaks a URL parser drops,
then everything before the last at sign of that authority. Text such as
`// see docs @bob` therefore loses the words before the at sign, while
`// @ts-expect-error` and `//registry.example/@scope/pkg` are kept: userinfo
made only of white space, of any kind, holds no secret, although a parser
reports it as a username. A URL
with a scheme is redacted as when it is given alone, and its authority is
read the same way for the registry (after `http`, `https`, `ws`, `wss` and
`ftp` behind any number of slashes, the scheme read through the tabs and
line breaks a parser drops), so a bare token before a host port
(`https://SECRET4@host:8443/path@tag`) is still removed from an echo, as the
whole-document reading removed it. A secret shorter than six characters that
holds no blank is the exception: it is below the fragment the registry
searches for, so its echo is printed, as it is for the same URL given alone. The authority is read in every way a
parser ends it: at the next slash or backslash, at the first `?` or `#`, and,
for a scheme that is not special, with a backslash as userinfo, also where
the backslash opens it behind the two slashes (`git://\token@host`). Each reading
is made with and without `%40` as the end of the userinfo, so a token before
a query that holds a colon and an at sign (`https://token@host?next=a:b@c`)
and one before a host that holds `%40` are registered as well. The secret is
also registered as a parser reads it after dropping tabs and line breaks, so
`token:<tab>@host` is a token before an empty password. Those readings find
the userinfo in the text as written. A string with such a span is also given
to the platform's own URL parser, as a URL and as a reference against a
special and another scheme, and what that reads as the password, or as the
username when there is none, is registered as it reports it and
percent-decoded, forgivingly: each escape of two hex digits is decoded, also
beside one that is not. So the secret a parser would send from a string that is one
URL is registered by construction, however the string spells it. A seeded
property in the spec composes secrets, slashes and dropped characters at
random and checks each against that parser. For a URL inside prose only the
written spelling is registered, as before. There a URL also ends at white
space, so the userinfo of a URL in a sentence is registered on its own when
a colon and a later at sign follow it
(`See https://SECRET4@host:8443 or mail team@example.org`). The rule is applied
until the token no longer changes, so one call returns a fixed point even
when a replaced span took the end of an authority with it: a
scheme-relative host with a port before a path that holds an at sign
(`//host:8443/path@tag`) becomes `//[redacted]@tag`, the host included,
where a single pass left `//host:[redacted]@tag` and a second pass changed
it. A scheme-relative
token given by
itself is unchanged, as before. A secret written with a JSON escape is registered
as it decodes and as it is written. Identity values keep the whole-value
rule. The text rule judges whitespace-delimited
words. A JSON object or array that holds a blank and stands as a word of its
own, or follows an inline option's `=`
(`--gate-evidence={"msg":"two words","pkg":"@org/pkg"}`), may instead be read
in one of three other ways: as one token, which reads each string whole; as
each string's words after their JSON lead; or as each string's words read as
nested strings. The reading that keeps the most text is used, but only among
readings that keep every unit the word-by-word reading keeps. Where no such
reading exists, the document is read word by word, byte for byte as before.
These other readings apply only when the text given to the call is shorter
than 65,536 UTF-16 units. A longer text is read word by word, as 2026.12.11
read it, so a document in it can lose public members beside a kept drive
path
([pm-az06nx](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-az06nx.toon)).
It first joins a URL whose authority opens with a `user:` prefix, or
with a single-label username, across whitespace through the word that holds
its last `@` or `%40`
([pm-gh1773](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1773.toon);
tracker record excluded from npm), so `https://user:pass words@host` is
redacted in free text. A whitespace-bearing bare token (`https://my token@host`)
or a separator beyond 16 words or 512 characters is still complete only when you
redact the original token before interpolating it into text. A quote that a
rendering dialect escaped inside a URL (PowerShell `''`, POSIX `'\''`, a
backslash-escaped `\"` or cmd's `\^"`) never ends that URL. Do not echo a
value you extracted from a raw token, such as a parsed password or a
fragment cut at a delimiter. Build diagnostics from redacted tokens, or omit
the extracted value. When a retry
would lose credentials this way, withhold the retry instead of emitting one
that runs a different command.

Render a recovery command from tokens with `renderPmCommand(argv)` or quote
one token with `quoteCommandArg(token)`, never by hand
([pm-kjoudp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-kjoudp.toon);
tracker record excluded from npm). Both quote for the shell
`resolveCommandShellDialect()` declares: `PM_COMMAND_SHELL` (`posix`, `cmd`
or `powershell`), otherwise `cmd` on Windows and `posix` elsewhere. Pass a
`CommandShellDialect` as the third argument to render for one shell
explicitly. `quoteCmdCommandArg` caret-escapes an argument that holds `%` or
`"`, so cmd.exe can neither expand `%VAR%` nor split the line.
`quotePowerShellCommandArg` emits a single-quoted literal, and
`quotePosixCommandArg` single-quotes an argument that holds `!` or a line
break, or ends in a backslash, the spellings bash 3.2's history scanner
would misread in double quotes. The
redaction rules above recognize a credential in every one of these
spellings, also when the rendered command is embedded in a JSON string.

`callerClaimEndedByClose(pmRoot, storageId, callerPrincipal)` reports whether
the caller's latest claim on an item was ended by a close. A package
mutation that should act only on the caller's own claim passes a
`CallerClaimScope` as `callerClaimScope` to `mutateItem`. When that resolves
true under the item lock, the assignee-conflict policy and `--force` do not
apply. The callback then receives `callerClaimScoped: true` and must leave
the holder's ownership unchanged. A scoped mutation that changes nothing
writes nothing, not even implicit deferral cleanup. `pm release` uses this,
so a close's holder never clears a later holder's claim and a status-changing
release in that state is refused. The scope holds only while the item's
history can prove that a close ended the caller's claim. After
`history-compact` folds the claim and the close into a baseline, or when the
stream cannot be replayed, the ownership policy applies
([GH-1774](https://github.com/unbraind/pm-cli/issues/1774)).

`resolveLifecycleVerbRecovery(verb, availablePaths)` returns explicit argument
templates and next steps for unsupported `block` and `unblock` verbs. It checks
the SDK's update flag contracts and declines installed verbs, unknown paths,
and runtimes without update. Templates require actual identifiers and never
execute a mutation. Unblocking uses `--unset blocked-by` to clear all blocker
edges, followed by stale-reason cleanup and an optional explanatory note
([pm-gh1607](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1607.toon); tracker record excluded from npm).

Packages and adapters can derive explicit retries for misplaced linked-resource
values with the public SDK:

```ts
import { resolveLinkedResourcePositionalRecovery } from "@unbrained/pm-cli/sdk";

const recovery = resolveLinkedResourcePositionalRecovery("docs", [
  "docs", "pm-example", "design, notes.md", "--json",
]);
// recovery.retryArgs retains the item and presentation flags, with an explicit
// --add value that preserves the literal comma through structured parsing.
```

The helper returns `undefined` for ambiguous input. When a positional test value
contains metadata without its actual command, the receipt retains `itemId` and
`value` and omits `retryArgs`. Its `templateArgs` retains the selected tracker
and output options while requiring the actual-command placeholder to be filled.
The adapter can request that command using the receipt. Explicit `command=` or
`cmd=` entries retain their structured metadata; empty commands receive templates.
Suggested test retries pass the same command-admission guard as registration;
assignment/comment-only candidates receive command-required templates.
`runTestAll()` retains these legacy configuration refusals as per-test results
and continues valid tests and later items. Refused entries retain their owning
item and result position; aggregate and per-item tracking still report failure.
Linked tests containing only assignments or shell comments fail with
`linked_test_command_not_executable` before registration or execution; quoted
environment assignments and later-line real commands remain supported. The
guard also recognizes assignment-only lists separated by `;`, `&&`, `||`, `|`
or `&`, including a trailing semicolon. Quoted and escaped separators stay
inside assignment values; lists containing executable commands remain supported.

Package commands should throw expected user/action errors with the public SDK shape so the CLI can preserve exit codes and Sentry can filter expected retry failures:

```ts
import { EXIT_CODE, createPmCliExpectedError } from "@unbrained/pm-cli/sdk";

throw createPmCliExpectedError("hello requires --name", {
  exitCode: EXIT_CODE.USAGE,
  context: {
    code: "missing_name",
    why: "The command needs a target name.",
  },
});
```

The helper returns an `Error` whose public name is `PmCliError` and whose `exitCode` is structural. That makes it safe for bundled, linked, and separately installed package code even when class identity is not shared with the running CLI.

For example, the SDK command layer settles relationship token counts after alias
counts, read disclosure, encoding and optional lean/token-accounting policies.
It converts an impossible rendered context budget into an expected
`invalid_argument_value` usage error. The public `PmTokenBudgetRecovery` type and
`isPmTokenBudgetRecovery` guard describe `context.recovery.token_budget`: requested
tokens, a verified feasible retry value, and an exact minimum only when every
smaller positive budget has been checked. Larger searches report `feasible_only`;
query cost limits, exhausted searches or independent output constraints can report
`unavailable`. Both states leave the unproved minimum `null`. The bounded search
uses the real packer and output policy, including alias disclosure.
The public type is a discriminated union: checking `minimum_status` narrows the
verified budgets and requires a reason for `unavailable`. Package authors cannot
declare unavailable advice with a numeric budget or omit its cause. The runtime
guard additionally checks positive safe integers and equal budgets for `exact`;
those numeric invariants cannot be expressed by the declaration alone.
`suggested_retry_args` preserves the selected tracker, query and output options
with the verified feasible budget so it works from another workspace.
Retry probes consume canonical summary/full include modes before packing and
retain only residual field selectors, matching the emitted CLI command. Recovery
work estimates include repeated dangling-reference renders; summary probes count
only their single rendering pass. Expensive queries return explicit unavailable
budget advice and retain the compact inspection fallback.
`next_best_command` retains a separate compact tree-summary inspection, which
also supplies the fallback when no working context budget is established.
CLI JSON and MCP preserve that recovery. The lower-level
`buildRelationshipContext` primitive retains its `TypeError` validation contract;
unrelated runtime errors still propagate.
(Repository tracker: [pm-odw3j8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-odw3j8.toon),
[pm-0bbc53](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0bbc53.toon),
[pm-k6uglj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-k6uglj.toon),
[pm-8jzcwv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-8jzcwv.toon);
tracker records are excluded from npm.)

For policy, lint, or verification commands that should render their full result
and report failure without throwing, return a structured object instead:

```ts
return {
  ok: false,
  findings,
  exit_code: EXIT_CODE.CONFLICT,
  code: "policy_findings",
  remediation: "Resolve the reported findings and rerun the command.",
};
```

The CLI renders this payload unchanged, ends the process with that exit code,
whichever of `1` through `255` it is, and propagates `code` and `remediation`
through the command-handler result contract.
Invalid `exit_code` values are rejected rather than truncated or silently
treated as success.

### Producer-owned diagnostics (`context.details`)

Tracked by [pm-gh1631](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1631.toon)
(tracker record excluded from npm). Host fields such as `code`, `required` and
`recovery` describe the refusal in the host's own vocabulary. Facts that belong
to the package go in `context.details`, a plain JSON object the host never
interprets:

```ts
import { createPmCliExpectedError } from "@unbrained/pm-cli/sdk/runtime";

throw createPmCliExpectedError("No changelog section for 2026.11.1", {
  exitCode: 1,
  context: {
    code: "release_notes_missing",
    details: {
      selection_report: { filters: { version: "2026.11.1" }, excluded: { status: 1 } },
    },
  },
});
```

- **Shape.** Values are `null`, booleans, finite numbers, well-formed strings,
  arrays and plain objects, nested at most `PM_CLI_ERROR_DETAILS_LIMITS.max_depth`
  (8) containers deep. `__proto__` keys and accessor properties are refused;
  getters are never run. `createPmCliExpectedError` throws a `TypeError` whose
  message names only the reason (`unsupported_value`, `non_finite_number`,
  `malformed_unicode`, `reserved_key`, `depth_limit`, `not_plain_object`); the
  offending path is on its non-enumerable `path` property, so crash reporting
  of that fault never carries your keys. A well-formed value is kept as a
  detached copy, so later changes to your object do not alter a raised
  refusal; an oversized one is replaced at construction by the host-set
  receipt `context.details_omitted: { reason: "byte_limit", byte_limit }`, so a
  later change cannot alter the refusal either. `isPmCliErrorDetails(value)`
  performs the same check.
- **Rendering.** `--json` errors carry the object as `details`, text output
  renders it as an indented JSON `Details:` block, and MCP tool errors carry it
  inside the forwarded context. Diagnostics are rendered whole or not at all:
  above `PM_CLI_ERROR_DETAILS_LIMITS.max_bytes` (4,096 bytes of compact UTF-8
  JSON), or when a separately bundled error carries a malformed shape, the
  envelope carries `details_omitted: { reason, path?, byte_limit }` instead.
  Admitted details that would push the pretty-printed `--json` envelope past
  the error diagnostic budget are replaced the same way, with reason
  `diagnostic_budget`, and the receipt stays at every degradation stage,
  `action_only` included, wherever it fits. The shortest renderings give it up
  first and name it among the omitted fields.
  The size is counted while walking and the walk stops at the ceiling, so
  shared or repeated structures cannot amplify the work; `path` is capped at
  160 bytes. The CLI and MCP read a separately bundled error's context once as
  plain data (`snapshotPmCliErrorContext`): getters are never run, and a
  context that cannot be inspected becomes empty. MCP admits `details` from that
  snapshot with the same bounded walk before serializing anything, then
  serializes the remaining host fields once (a context-level `toJSON` is
  ignored), so no serializer can expand or replace the diagnostics; a context
  JSON cannot encode (for example a bigint member) is forwarded as
  `{ code, context_unserializable: true }` so the response is still written. When the text output exceeds its token ceiling, the
  text renderer drops the explanation (`why`) first and then the `Details:`
  block (together with the example and next-step limits). A block dropped this
  way gets no `Details omitted:` line, only the generic notice that points to
  `--json`, which keeps the details. Custom SDK hosts apply the
  same bound with `projectPmCliErrorDetails(value)` (returns `{ details }`,
  `{ details_omitted }` or `undefined`) or, for a context forwarded as-is,
  `projectPmCliErrorContextDetails(context)`.
- **Privacy.** Telemetry and Sentry never receive `details`. The telemetry
  classification is built without it. A crash report carries an error
  context only as its top-level primitive fields, read without running
  getters or `toJSON`, so diagnostics cannot reach it under another key: this
  applies to `error_context` and to the error-data entry, which is rebuilt
  whole from the original exception (its own primitive fields plus the safe
  context), because the integration serializes the error, including any
  error-level `toJSON`, before `beforeSend`. Serialized copies whose original
  cannot be recovered are discarded: embedded contexts in console-capture
  data, breadcrumbs and transactions are sent as empty objects, and complete
  serialized console `arguments` are sent as empty arrays, because an error's
  own `toJSON` can move diagnostics out of any named slot. The custom-host
  projections drop a context-level `toJSON` for the same reason.

## Package Runtime Imports

Third-party packages should import from stable public SDK subpaths:

```ts
import { defineExtension } from "@unbrained/pm-cli/sdk";
import { createPmCliExpectedError } from "@unbrained/pm-cli/sdk/runtime";
```

`PM_CLI_PACKAGE_ROOT` is reserved for first-party packages bundled inside this repository. External packages must not depend on `PM_CLI_PACKAGE_ROOT`, `dist/` paths, or `src/core/...`; declare `@unbrained/pm-cli` as a dependency or peer dependency and import the public SDK subpaths instead. Every copied extension is linked to the exact running host package at `node_modules/@unbrained/pm-cli`, so standard imports from `@unbrained/pm-cli/sdk`, `/sdk/runtime`, and `/sdk/testing` resolve without downloading a second CLI copy into the project.

## Authoring Builders

Tracked: [pm-12tj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-12tj.toon) (design rationale: ADR [pm-3mph](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/decisions/pm-3mph.toon)); exactness and literal inference: [pm-gh1539](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1539.toon).
These repository-only tracking records are excluded from npm.

The `define*` builders are the authoring half of the `author → register → test`
loop: they type a registration definition where you write it, before it ever
reaches `api.register*`. Each is a zero-cost identity function (it returns its
argument unchanged), exactly like `defineExtension` and the wider
`defineConfig`/`defineComponent` ecosystem convention — the value is entirely at
the type level.

pm packages are authored **and loaded** as TypeScript (ADR
[pm-2c28](../.agents/pm/decisions/pm-2c28.toon) / [pm-m1uz](../.agents/pm/decisions/pm-m1uz.toon)). A bare `const cmd = { ... }`
satisfies the registration types only structurally and widens its literals;
wrapping it in a builder checks the object against the contract _and_ preserves
the narrow literal types, while inferring the nested handler's `context`
parameter from the builder signature — the same ergonomics `defineConfig` gives a
Vite config. It also lets you colocate, export, reuse, and unit-test a definition
apart from `activate`:

```ts
import { defineCommand, defineAfterCommandHook } from "@unbrained/pm-cli/sdk";
import type { ExtensionApi } from "@unbrained/pm-cli/sdk";

// `context` is inferred from the builder signature; the literal name/action are preserved.
export const greetCommand = defineCommand({
  name: "greet hello",
  action: "greet-hello",
  description: "Say hello.",
  run: (context) => ({ greeting: `hi ${context.args[0] ?? "world"}` }),
});

export const auditHook = defineAfterCommandHook((context) => {
  if (!context.ok) return;
  // react to context.affected — "project management = context management"
});

export function activate(api: ExtensionApi): void {
  api.registerCommand(greetCommand);
  api.hooks.afterCommand(auditHook);
}
```

Object-definition builders (`defineExtensionManifest`, `defineCommand`,
`defineFlag`, `defineItemType`, `defineItemField`, `defineMigration`,
`defineSearchProvider`, `defineVectorStoreAdapter`, `defineProjectProfile`) use
const type parameters to preserve the narrow literal
type. `defineExtensionManifest` additionally contract-checks the in-module
manifest mirror where it is authored and pairs with `deriveExtensionCapabilities`
(see [Declarative Authoring](#declarative-authoring)). Function-definition
builders (`defineCommandOverride`, `defineParserOverride`,
`definePreflightOverride`, `defineServiceOverride`, `defineRendererOverride`,
`defineImporter`, `defineExporter`, and the five hook builders
`defineBeforeCommandHook` / `defineAfterCommandHook` / `defineOnWriteHook` /
`defineOnReadHook` / `defineOnIndexHook`) are non-generic so a bare arrow's
parameter is contextually typed instead of falling back to `any`. The
[`assertRegistered*`](#testing-helpers) helpers below verify these same
definitions once registered.

The object builders reject unknown top-level keys, including command, manifest,
and profile definitions and separately authored variables. This catches
misspellings without changing the runtime registry's storage boundary. Keep
package-specific annotations beside the registration definition. Existing values
already typed as a registration contract remain usable; a builder cannot recover
literal information that was widened before the call. Flag builders support
`repeatable` and `value_validation`; schema builders include their supported
`default`/`values` and item-type description/default-status fields. Scoped renderer
and preflight object builders also retain literal command ownership while
contextually typing their callbacks.

## Declarative Authoring

Tracked: [pm-iqq0](../.agents/pm/features/pm-iqq0.toon).

`composeExtension` is the capstone of the `author → register → test` loop. Instead
of hand-wiring each `api.register*` call inside an imperative `activate(api)`
body — calling the right method, in the right order, without forgetting one —
describe **what** to register as a plain `ExtensionBlueprint` object and let the
SDK generate the `activate` for you. Every field is optional; populate the
surfaces you use (ideally with `define*`-authored definitions) and leave the rest
out:

```ts
import {
  composeExtension,
  defineCommand,
  deriveExtensionCapabilities,
} from "@unbrained/pm-cli/sdk";
import type { ExtensionBlueprint } from "@unbrained/pm-cli/sdk";

const echo = defineCommand({
  name: "command-kit echo",
  action: "command-kit-echo",
  description: "Echo a message as structured output.",
  run: (context) => ({ message: context.args.join(" ") }),
});

const blueprint: ExtensionBlueprint = {
  commands: [echo],
  parsers: { "command-kit echo": (context) => ({ options: context.options }) },
  flags: {
    list: [{ long: "--kit-note", value_type: "string", value_name: "text" }],
  },
};

// The generated `activate` registers commands → overrides → flags → parsers →
// renderers → services → preflights → item types → item fields → migrations →
// search providers → vector store adapters → importers → exporters → hooks, then
// awaits any imperative `activate` you also pass (an escape hatch run last).
export default composeExtension(blueprint);
```

`deriveExtensionCapabilities(blueprint)` returns the exact least-privilege
capability set the blueprint exercises (sorted, de-duplicated), so you can author
`manifest.json` `capabilities` with zero declared-but-unused or used-but-undeclared
drift. It is the author-time inverse of the runtime
[`reconcileExtensionCapabilityUsage`](#capability-requirements) check, and the set
it returns is the set `composeExtension`'s generated `activate` requires — they
agree by construction:

```ts
deriveExtensionCapabilities(blueprint); // ["commands", "parser", "schema"]
```

The blueprint's record-keyed fields (`commandOverrides`, `flags`, `parsers`,
`renderers`, `services`) map a routing key to its handler, mirroring the
two-argument `api.register*` overloads; `hooks` groups the five lifecycle kinds.
Renderer entries may be a legacy callback or a scoped
`{ commands, resultDiscriminator?, run }` definition. The composed activation
passes that ownership to the host, and `describeExtensionBlueprint` reports the
same `renderer_ownership` metadata as the live activation summary.
The array-valued `relationshipKinds` field registers application-defined graph
semantics and contributes the `schema` capability just like `itemTypes`,
`itemFields`, and `profiles`.
`composeExtension` is a pure assembler: it does not validate definitions —
per-surface contract enforcement stays in `api.register*` and the loader, so a
malformed definition surfaces the same activation diagnostic as a hand-written
`activate`. The bundled first-party packages intentionally keep import-free
hand-written `activate` bodies so they load in extension-only installs; reach for
`composeExtension` in npm package-mode authoring where the SDK is a dependency.

For a generated starting point, `pm package init <path> --declarative` scaffolds
this loop end to end for any `--capability`: an `index.ts` that authors a
`defineExtensionBlueprint` blueprint (the capability's surfaces wired through the
`define*` builders) and exports `composeExtension(blueprint)`, plus an
`index.test.ts` that guards it with the author-time `assertExtensionPreflight`
capstone and exercises the composed module through `createExtensionTestHarness`. It
is package-mode only (`composeExtension` is a runtime SDK value import, so it belongs
in package-mode authoring where the SDK is a linked dependency, not the import-free
extension-only starters).
The generated test imports `manifest.json` with JSON import attributes and calls
`assertExtensionManifestMatchesBlueprint`, while its emitted TypeScript config
enables `resolveJsonModule`; a capability edit therefore cannot leave the
checked-in manifest stale.

### Modular blueprints

Tracked: [pm-high](../.agents/pm/tasks/pm-high.toon),
[pm-nvgy](../.agents/pm/tasks/pm-nvgy.toon).

A large extension's surface does not have to live in one object. `mergeExtensionBlueprints(...blueprints)`
combines several partial blueprints into one — a commands module, a search module,
a hooks module — so each concern is authored (and tested) in its own file and
assembled at the entry point. Wrap each fragment in `defineExtensionBlueprint(...)`
so it is contract-checked at its own definition site (with editor completion) —
the blueprint-level companion to `defineExtension` (a whole module) and
`defineExtensionManifest` (a manifest):

```ts
// commands.ts
import { defineExtensionBlueprint } from "@unbrained/pm-cli/sdk";
export const commandsModule = defineExtensionBlueprint({
  commands: [{ name: "kit run", action: "kit-run", run: () => ({ ok: true }) }],
});
```

```ts
// index.ts — the manifest entry; import sibling .ts modules by their real extension (loaded directly via native type stripping).
import {
  composeExtension,
  mergeExtensionBlueprints,
} from "@unbrained/pm-cli/sdk";
import { commandsModule } from "./commands.ts";
import { searchModule } from "./search.ts";

export default composeExtension(
  mergeExtensionBlueprints(commandsModule, searchModule),
);
```

The merge is pure, deterministic, and never mutates an input. Each surface combines
the way its `api.register*` call composes: array surfaces (`commands`, `itemTypes`,
`migrations`, `searchProviders`, `importers`, …) concatenate in order; `flags`
concatenates the flag arrays of a shared target command; single-handler records
(`commandOverrides`, `parsers`, `renderers`, `services`) take last-defined-wins
precedence on a key collision; `hooks` concatenate per lifecycle kind; imperative
`activate` hatches chain forward (acquisition order) while `deactivate` hooks chain
in reverse (LIFO teardown); the `manifest` mirror is last-defined-wins. Because the
result is an ordinary blueprint, every downstream helper (`deriveExtensionCapabilities`,
`describeExtensionBlueprint`, `lintExtensionBlueprint`, `preflightExtension`) reads it
exactly as it would a hand-written one — a command two modules both define survives
as a duplicate and `lintExtensionBlueprint` flags it. Merging zero blueprints returns
an empty blueprint (`{}`).

### Generate the manifest (author once)

Tracked: [pm-u5le](../.agents/pm/features/pm-u5le.toon).

`deriveExtensionCapabilities` gives you only the capability set; every other
manifest field is still yours to hand-write. `synthesizeExtensionManifest(blueprint, identity)`
closes that gap — it is the **generate** verb that completes the declarative loop
(`compose → derive → describe/lint → synthesize`). Supply the identity fields a
blueprint cannot determine (`name`, `version`, `entry`, `priority`, plus any
optional `engines`/`permissions`/version floors/etc.) and it returns a complete
`ExtensionManifest` with `capabilities` derived, sorted, and de-duplicated. Write
the blueprint once; never hand-sync `capabilities` again:

```ts
import { synthesizeExtensionManifest } from "@unbrained/pm-cli/sdk";

const manifest = synthesizeExtensionManifest(blueprint, {
  name: "command-kit",
  version: "1.0.0",
  entry: "./index.ts",
  priority: 0,
});
manifest.capabilities; // ["commands", "parser", "schema"] — derived, not hand-written
```

Where `defineExtensionManifest` only _types_ a manifest you wrote by hand, this
_generates_ it. For the rare surface registered through the imperative `activate`
escape hatch (invisible to static derivation — e.g. a renderer wired in
`activate`), pass `additionalCapabilities` and they are unioned in (legacy-alias
resolved, unknown names dropped). Use the result as the on-disk `manifest.json`
content or the in-module `manifest` mirror; guard a hand-maintained manifest
against drift with `assertExtensionManifestMatchesBlueprint` (below).

### Ship both halves (author once)

Tracked: [pm-cn0c](../.agents/pm/tasks/pm-cn0c.toon).

`composeExtension` produces the runtime module; `synthesizeExtensionManifest`
produces the manifest. `composeExtensionPackage(blueprint, identity)` is the
author-once capstone that returns both halves of a shippable package from one call,
with the synthesized manifest set as the module's authoritative in-module mirror —
so the runtime module and the on-disk `manifest.json` are generated from one source
and cannot drift:

```ts
import { composeExtensionPackage } from "@unbrained/pm-cli/sdk";

const { module, manifest } = composeExtensionPackage(blueprint, {
  name: "command-kit",
  version: "1.0.0",
  entry: "./index.ts",
  priority: 0,
});
export default module; // the package entry's default export
// write `manifest` verbatim as manifest.json — capabilities derived, never hand-synced
```

It is a pure assembler (no validation, loading, or filesystem access), exactly like
the two functions it composes; pair it with `preflightExtension` /
`assertExtensionPreflight` for the author-time verify step. Combined with
`mergeExtensionBlueprints`, the full declarative loop is: author each concern with
`define*`, assemble them modularly with `mergeExtensionBlueprints`, then ship both
halves with `composeExtensionPackage`.

### Author-time introspection and preflight

Tracked: [pm-tlpv](../.agents/pm/features/pm-tlpv.toon),
[pm-9ect](../.agents/pm/features/pm-9ect.toon),
[pm-4oio](../.agents/pm/decisions/pm-4oio.toon).

Two pure, no-activation helpers complete the loop, so a blueprint is fully
inspectable and verifiable before it is ever loaded — the author-time inverse of
the runtime guardrails (the same discipline as `deriveExtensionCapabilities`
inverting [`reconcileExtensionCapabilityUsage`](#capability-requirements)):

```ts
import {
  describeExtensionBlueprint,
  lintExtensionBlueprint,
} from "@unbrained/pm-cli/sdk";

// describeExtensionBlueprint returns the same ExtensionActivationSummary shape as
// the runtime describeExtensionActivation — but from the blueprint data alone, no
// activation. It is to the named surfaces what deriveExtensionCapabilities is to
// the capability set.
describeExtensionBlueprint(blueprint).command_handlers; // ["command-kit echo", ...]

// lintExtensionBlueprint preflights for the footguns activation would otherwise
// surface late: a capability a surface exercises but the manifest omits is an
// `error` (the loader throws extension_capability_missing); a declared-but-unused
// capability, a duplicate command, a command/override conflict, and a present-but-
// empty surface are `warning`s. Pass declaredCapabilities or set manifest.capabilities.
const report = lintExtensionBlueprint(blueprint, {
  declaredCapabilities: ["commands", "parser", "schema"],
});
report.ok; // false if any error-severity finding
report.findings; // [{ code, severity, message, capability?/command?/field? }, ...]
```

Both read only the declarative data, so the imperative `activate` escape hatch is
invisible to them — a blueprint that registers everything through that hatch
summarizes as empty and lints clean. In a package test, `assertExtensionBlueprint`
(below) turns the lint into a one-line CI guard.

## Testing Helpers

Use `@unbrained/pm-cli/sdk/testing` for package assertions and runtime invocation.
The aggregate SDK also exports these helpers. Assertions normalize names, return
the matched entry, and throw with the available registrations when a match is
missing. Named expectations use `{ name }`; historical surface-specific aliases
remain supported. Optional `extensionName` limits a match to one extension.
The published surface snapshot contains the complete helper signatures.

Output codecs are tracked by [pm-gh1462](../.agents/pm/features/pm-gh1462.toon).
`decodeToon` and `encodeToon` use the exact TOON implementation shipped by the
host. They are exported from `/sdk/testing` and `/sdk`, with `ToonDecodeOptions`,
`ToonEncodeOptions` and `ToonJsonValue` types. Compare decoded values instead of
matching spaces or quoted scalars, and retain strict decoder errors for malformed
output:

```ts
import assert from "node:assert/strict";
import { decodeToon, encodeToon } from "@unbrained/pm-cli/sdk/testing";

const stdout = "status: open\n"; // Replace with captured host output.
assert.deepEqual(decodeToon(stdout), { status: "open" });
assert.deepEqual(decodeToon(encodeToon({ enabled: false })), { enabled: false });
```

Prefer `createExtensionTestHarness` when testing a package. Its bound methods
select the correct registry, preventing accidental use of a command registry for
hooks or services:

```ts
import { createExtensionTestHarness } from "@unbrained/pm-cli/sdk/testing";

const ext = await createExtensionTestHarness(extensionModule, {
  capabilities: ["commands", "schema"],
});
try {
  ext.assertCommandContract({ name: "hello", action: "hello", flags: ["--name"] });
  const invocation = await ext.runCommand({
    command: "hello", options: { name: "ada" },
  });
  // invocation.handled and invocation.result are the real dispatch receipt.
} finally {
  await ext.deactivate();
}
```

`activateExtensionForTest` is the lower-level in-memory activation primitive. It
uses the real capability guardrails, without filesystem discovery or package
installation. Keep `pm package doctor` and runtime contract checks in integration
tests: registration shape alone does not prove an install works.

Author-time checks run without activation:

- `assertExtensionBlueprint` returns `lintExtensionBlueprint` findings and
  throws on errors; undeclared capabilities block, while unused capabilities
  remain advisory.
- `assertExtensionManifestMatchesBlueprint` requires the manifest capability
  set to match exactly, failing for both missing and unused declarations. It
  reconciles capabilities only, the field the blueprint determines.
- `checkExtensionManifestCompatibility` returns per-bound findings against a
  target `pmVersion`. `assertExtensionManifestCompatible` throws for malformed
  bounds, an unmet minimum, or a maximum exceeded in block mode; unchecked and
  exceeded-warning outcomes remain advisory.
- `lintExtensionManifestSchema` inspects vocabulary alone, with stable
  `manifest_unknown_key` and `no_version_bounds_declared` findings.
- `preflightExtension` composes blueprint lint, optional identity-based
  least-privilege manifest synthesis, and optional target compatibility. Its
  report retains the original stage results plus source-tagged findings.
  `assertExtensionPreflight` throws for every blocking finding and returns the
  report otherwise. Without an identity, target checks use the blueprint's
  manifest mirror.

```ts
import { assertExtensionPreflight } from "@unbrained/pm-cli/sdk/testing";

const report = assertExtensionPreflight(blueprint, {
  identity: { name: "command-kit", version: "1.0.0", entry: "./index.ts", priority: 0 },
  target: { pmVersion: "2026.10.11" },
});
```

When a custom harness needs individual registries, use this ownership map:

| Surface | Registry from `activateExtensionForTest` | Assertion / invocation |
| --- | --- | --- |
| Commands, schema types/fields, migrations, importers/exporters, search/vector providers | `registrations` | `assertRegisteredCommandContract`, corresponding `assertRegistered*` |
| Command overrides | `commands` | `assertRegisteredCommandOverride`, `runRegisteredCommandOverrideForTest` |
| Parser overrides | `parsers` | `assertRegisteredParserOverride`, `runRegisteredParserOverrideForTest` |
| Preflight overrides | `preflight` | `assertRegisteredPreflightOverride`, `runRegisteredPreflightOverrideForTest` |
| Renderers | `renderers` | `assertRegisteredRendererOverride`, `runRegisteredRendererOverrideForTest` |
| Services | `services` | `assertRegisteredServiceOverride`, `runRegisteredServiceOverrideForTest` |
| Lifecycle hooks | `hooks` | `assertRegisteredHook`, `runRegisteredHookForTest` |

`runRegisteredCommandForTest` uses the real dispatcher and returns
`CommandHandlerResult`. Importer/exporter invocation helpers accept the whole
activation plus a registration name, constructing the command path themselves.
Override invocation helpers first require a matching registration, then return
the real runner result. Hook expectations use lifecycle `kind`; a clean hook run
returns no warnings, while a thrown hook contributes `extension_hook_failed:*`
and other hooks continue. Preflight overrides are global. Renderer expectations
use format and service expectations use a supported service name.
`assertRegisteredMigration` matches migration id and can require `mandatory`;
an unset flag is non-mandatory. Schema and vector-adapter assertions prove
registrations without private imports, generated schema reads or live services.

### Project profiles (`registerProfile`)

Tracked: [pm-08sv](../.agents/pm/features/pm-08sv.toon).

A **project profile** is the broadest customization primitive a package can ship:
one declarative `ProjectProfileDefinition` that bundles item types, custom
statuses, fields, per-type workflows, config knobs, create templates, and package
recommendations into a single archetype `pm profile apply` stages idempotently.
The three core archetypes (`agile`/`ops`/`research`) are baked in; a package adds
its own with `api.registerProfile(profile)` under the `schema` capability:

```ts
import { defineProjectProfile, type ExtensionApi } from "@unbrained/pm-cli/sdk";

export const kanbanProfile = defineProjectProfile({
  name: "kanban",
  title: "Kanban continuous flow",
  summary: "WIP-limited flow with a verifying stage.",
  types: [{ name: "Card", folder: "cards" }],
  statuses: [{ id: "doing", roles: ["active"] }],
  fields: [
    { key: "wip_limit", type: "number", commands: ["create", "update"] },
  ],
  workflows: [{ type: "Card", allowed_transitions: [["open", "doing"]] }],
  config: [
    {
      key: "search_provider",
      value: "bm25",
      summary: "Offline lexical search.",
    },
  ],
  templates: [{ name: "card", options: { type: "Card" } }],
  packages: [{ spec: "templates", reason: "Reusable card shapes." }],
});

export function activate(api: ExtensionApi): void {
  api.registerProfile(kanbanProfile);
}
```

Once the package is active, the profile resolves by name through `pm profile list`
(labelled with its source package), `pm profile show <name>`, and
`pm profile apply <name>` — exactly like a core archetype, with no consumer code.
Built-in names are reserved: a registered profile that collides with a core name
(or another package's profile) is ignored with a warning rather than shadowing it.
Profiles flow through the declarative loop too — `composeExtension({ profiles: [...] })`
auto-wires `registerProfile`, and `deriveExtensionCapabilities` maps a `profiles`
surface to `schema`. Prove a profile registered with `assertRegisteredProfile`:

```ts
import { assertRegisteredProfile } from "@unbrained/pm-cli/sdk/testing";

const { profile } = assertRegisteredProfile(activation.registrations, {
  name: "kanban",
});
// profile is the normalized ProjectProfileDefinition
```

Together these complete the SDK assertion surface: every extension `register*`
method (including `registerProfile`) now has a matching `assertRegistered*`
helper, so packages can prove any registration without importing private registry
internals.

The three executable registration surfaces add `runRegistered*ForTest` invoke
helpers on top of those assertions, so a package can exercise the real behavior of
a custom provider, adapter, or migration:

```ts
import {
  runRegisteredSearchProviderForTest,
  runRegisteredVectorStoreAdapterForTest,
  runRegisteredMigrationForTest,
} from "@unbrained/pm-cli/sdk/testing";

// Invoke a registered provider's semantic query (or embed / embedBatch /
// queryExpansion / rerank); the result type follows `operation`.
const hits = await runRegisteredSearchProviderForTest(
  activation.registrations,
  {
    provider: "semantic-local",
    operation: "query",
    context: {
      query: "calendar",
      mode: "semantic",
      tokens: ["calendar"],
      options: {},
      settings,
      documents,
    },
  },
);

// Invoke a registered adapter's upsert / query / delete.
await runRegisteredVectorStoreAdapterForTest(activation.registrations, {
  adapter: "pinecone",
  operation: "upsert",
  context: { points: [{ id: "pm-1", vector }], settings },
});

// Invoke a registered migration's run with a host-shaped context.
await runRegisteredMigrationForTest(activation.registrations, {
  migration: "backfill-severity",
  pmRoot,
});
```

The bundled `pm-lifecycle-hooks` package is the first-party hooks exemplar. It
declares only the `hooks` capability and registers a default-inert `afterCommand`
hook, so package authors can copy a lifecycle pattern that does not write files,
produce output, or alter command behavior.

The bundled `pm-governance-audit` package is the governance hook exemplar. It
combines package-owned commands with `onRead` and `onWrite` hooks, declares the
`hooks` capability, and only writes a compact JSONL sidecar when
`PM_GOVERNANCE_AUDIT_HOOK_LOG` is set. Use that pattern for audit/cache/telemetry
packages that need file-level context without storing item bodies by default.

`afterCommand` receives the command outcome plus an optional `affected` array for
item mutations. Each affected entry is a compact command context:
`id`, `op`, `item_type`, `previous_status`, `status`, `changed_fields`, and
partial `previous`/`current` item metadata snapshots. Use this for
transition-aware packages such as notifications; do not parse the untyped
`result` payload when the transition fields are available.

`onWrite` receives `{ path, scope, op }` for every observed write. When the write
is tied to an item mutation, the context also includes `item_id`, `item_type`,
`before`, `after`, and `changed_fields`, so sync packages can mirror the exact
item change without reparsing files. Non-item writes omit those item fields.
`changed_fields` lists mutated fields for updates and uses lifecycle sentinels
for item lifecycle writes: `["imported"]` for package imports, `["restored"]`
for restores, and `["deleted"]` for deletes.

## Custom Item Type

```ts
import { defineExtension } from "@unbrained/pm-cli/sdk";

export default defineExtension({
  activate(api) {
    api.registerItemTypes([
      {
        name: "Incident",
        folder: "incidents",
        aliases: ["incident"],
        required_create_fields: ["title", "description", "severity"],
        options: [
          {
            key: "severity",
            values: ["critical", "major", "minor"],
            required: true,
          },
          { key: "service", values: ["api", "web", "worker"] },
        ],
      },
    ]);

    api.registerItemFields([
      { name: "severity", type: "string" },
      { name: "service", type: "string", optional: true },
    ]);
  },
});
```

Manifest capability: `schema`.

Declared item fields are first-class create/update inputs. Agents and importers can persist extension provenance without description markers:

```bash
pm create "Import issue" --type Incident --field service=api --field severity=critical
pm update pm-1234 --field service=worker
```

`--field` accepts only fields declared by active `registerItemFields` registrations and coerces values using the declared field type.

## Importer / Exporter

`registerImporter(name, importer)` and `registerExporter(name, exporter)` register
a data adapter and automatically create a `<name> import` / `<name> export` command
path that invokes it. The handler receives an `ImportExportContext`
(`registration`, `action`, `command`, `args`, `options`, `global`, `pm_root`,
portable `source_workspace_root` / `repo_root` / `pm_root_rel` coordinates, and
the host-bound `sdk` service bundle). Importers can therefore compose native PM
actions and relationship stores without spawning the CLI or recursively
activating packages.

Strict trackers need no invented values from an importer
([pm-gh1713](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1713.toon)). When the source system
does not know a strict-required scalar, the create step can defer it with a
reason: `create({ ..., defer: ["deadline", "assignee"], deferReason:
"Imported from GitHub issue 42" })`. The same options work in a
`commitItemMutations` create step and through MCP `pm_create`. Deferrable
fields are `deadline`, `assignee`, `acceptance_criteria` and
`estimated_minutes`. The item stores `deferred_fields` (format 4), and any
later write that supplies a value resolves that entry. Validate lists open
deferrals as curation work, and strict close refuses the item with
`close_validation_deferred_fields` until every deferred field has a value.
Package import adapters (`commitImportedItem`) now run the tracker's
`beforeMutation` guards as operation `import`, with the importer's actor. A
guard denial propagates as a refusal. Only a held item lock, or an id that a
concurrent importer committed under the lock after the caller's own existence
check, returns the skippable `conflictWarning`. The adapter holds its lock as a
lease and fences the item write and history append with it (pm-0m64xk). With
pm's native file locks, if policies or guards outlast `locks.ttl_seconds` and
another writer takes the lock over, the import refuses with `lock_lost` and
writes nothing, so the other writer's item is never overwritten. `create` and
`pm copy` fence their writes the same way. An extension that handles
`lock_acquire` owns its lock lifecycle: its leases commit unfenced, so it must
supply its own stale-writer protection.

By default the auto-created command only has a handler. Pass an optional third
`ImportExportRegistrationOptions` argument to make it a first-class command with a
description, flags, intent, examples, failure hints, and positional arguments —
surfaced in `--help` and runtime contracts exactly like `registerCommand`:

When a package also registers a rich canonical nested command such as
`csv export`, the compatible flattened adapter path (`csv-export export`)
inherits that canonical description, arguments, and flags. Both help surfaces
and option parsing therefore stay identical without duplicating metadata.

```ts
import { defineExtension } from "@unbrained/pm-cli/sdk";

export default defineExtension({
  activate(api) {
    api.registerImporter(
      "jsonl",
      async (context) => {
        // context.options.file, context.global, context.pm_root, ...
        return { ok: true, imported: 0 };
      },
      {
        action: "jsonl-import",
        description: "Import JSONL records into pm items.",
        intent: "ingest external task records",
        examples: ["pm jsonl import --file source.jsonl"],
        failure_hints: ["Verify the JSONL source path exists."],
        flags: [
          {
            long: "--file",
            value_name: "path",
            value_type: "string",
            description: "Path to the JSONL source file.",
          },
        ],
      },
    );

    api.registerExporter("jsonl", async () => ({ ok: true }), {
      description: "Export pm items to JSONL.",
    });
  },
});
```

Manifest capability: `importers` (and `schema` when supplying `flags`). The two-argument
form remains supported; supplying the options object never produces a command-handler
collision because the definition and handler share the same command path and extension.

Importers and exporters take one optional positional `file` unless they declare their
own `arguments`; one that reads its source or destination only through flags (e.g.
`--folder`) declares `arguments: []`. A positional beyond the declaration is rejected
with `too_many_arguments` before the handler runs rather than being silently ignored,
and any `failure_hints` you register are appended to that error so an agent is steered
to the correct flag. Flags declared via `flags` render once, as
first-class options in the standard `Options:` section of `--help`.

The bundled `pm-beads` and `pm-todos` packages are first-party importer/exporter
exemplars that use this registration path and expose runtime contracts for their
generated commands.

## Search Provider

```ts
import { defineExtension } from "@unbrained/pm-cli/sdk";

export default defineExtension({
  activate(api) {
    api.registerSearchProvider({
      name: "example-search",
      async query(context) {
        return context.documents
          .filter((doc) =>
            doc.metadata.title
              ?.toLowerCase()
              .includes(context.query.toLowerCase()),
          )
          .map((doc) => ({
            id: doc.metadata.id,
            score: 0.5,
            matched_fields: ["title"],
          }));
      },
    });
  },
});
```

Manifest capability: `search`.

Core search invokes the registered `query` when `settings.search.provider` matches
the provider `name`. The bundled `pm-search-advanced` package ships a working
first-party exemplar: `searchAdvancedLocalProvider()` registers a deterministic,
dependency-free local lexical ranker named `search-advanced-local` (enable with
`pm config set search.provider search-advanced-local`). Authors building
embedding-backed providers (for example Ollama or a hosted model) implement
`embed`/`embedBatch` on the same `SearchProviderDefinition` shape, and may also
`registerVectorStoreAdapter` for a custom vector store.

Optional advanced relevance hooks:

- `queryExpansion` (or `query_expansion`) for `search.query_expansion.provider`
- `rerank` for hybrid rerank candidates when `search.rerank.enabled=true`

Both hooks are best-effort. If a hook throws or returns an invalid shape, core
search degrades gracefully and emits warning codes instead of hard-failing.

## Completion-aware reporting and migration

Close provenance is tracked by [pm-gh1579](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1579.toon)
(a repository-only tracker record excluded from npm).
`closeItem`, `PmClient.close`, CLI/MCP close receipts and successful `closeMany`
rows return `completion` with the persisted `timestamp` and `source`:
`asserted` means this close supplied `completedAt`, `existing` preserves an
earlier metadata value, and `close_time` means completion was inferred from the
tracker close time. Timestamp and source are sealed in the close event's
`context.completion`; the local correction hint remains in the response.
Existing records without it have unknown provenance;
`existing` does not assert how an earlier value was obtained. No prior events are
rewritten. Inferred receipts include a tracker-bound `update --completed-at`
correction hint. Pass `completedAt` (CLI `--completed-at`) when closing delivered
work retroactively; core never extracts a delivery date from reason prose.

`resolveCompletionTimestamp(item)` gives reports one canonical timestamp plus a
`source` and `fallback` disclosure. It prefers `completed_at` (when the work
actually finished), then legacy `closed_at`, then `updated_at`.

Only a status that says the work was done has a completion time: the close
status and every custom status with the role `terminal_done`.
`isDoneStatus(status, registry)` answers that question. Create, update, close
and the bulk paths share the rule
([pm-gh1931](../.agents/pm/issues/pm-gh1931.toon)): an item that is created in
or moves to such a status stores the given `completedAt`, or the time of the
write. A move between two done statuses keeps the time, and a move to canceled
or back to active work clears it. Repeating a status dates nothing, so an older
item in a custom done status without a time stays without one until a caller
states it.

Migration note: up to 2026.12.28 `update` accepted `completedAt` for a canceled
item, and `create` refused it for a custom done status. `update` now refuses the
canceled item with exit code 2 and names the statuses that take a time. A time
that is already stored on a canceled item stays readable, and the item stays
editable.

`planCompletedAtBackfill(items, historyById, statuses)` returns only
legacy items whose latest transition into one of the given statuses is proven
by a valid history event. Pass the done statuses of the workspace, since only
those take the correction: `new Set([registry.close_status,
...registry.terminal_done_statuses])`. It never
guesses from `updated_at`; items without
history evidence stay explicitly absent. Apply returned candidates through the
normal typed `update` action with `completedAt` so every correction writes item
history and retains mutation governance.

## Robust Automation Pattern

Native `PmClient.create`, `update`, and their generic `run` routes reject unknown
option names at runtime, including JavaScript callers and injected extension
clients ([pm-fl3phm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-fl3phm.toon),
a repository-only tracker record excluded from npm). A typo such as
`priorty` refuses the whole request with `PmCliError.code =
"invalid_argument_value"`, `context.reason = "unknown_mutation_option"`, a
nearest-name hint when available, and `context.changed = false`. Put mutation
fields under `options` when using `run`; existing declared top-level aliases
remain accepted. Workspace schema option identities remain available through
`run`, while typed convenience methods support extension item fields through `field`.
`runAction("update-many")` applies the same admission before any row changes
(pm-xp7ldt): an undeclared key in the flat payload or in a nested `update`
record is refused by name with the same hint, instead of being dropped while
the remaining fields are applied to every matched row. Beside a nested
`update` record an outer key must select rows or control the run; an update
field there is refused with its `update.<key>` placement, while outer `author`,
`message` and a literal `force: true` are carried into every row unless the
record states its own. Selection is stated in one place: the single-update
operand `id` is refused with an `ids` hint (flat or inside `list`), a nested
`list` record replaces every flat selector, so a flat `ids`, `limit`, `offset`
or `filter*` key beside it is refused, and the status selection is always
`filterStatus` (`list.status` is refused). Every other key of a `list` record
must be one the bulk selection applies: a declared list option (`assigneeFilter`,
`sort`, `notes: false`, with the aliases the list reader accepts, such as
`assignee_filter`), an SDK-only selector (`excludeTerminal`, `lifecycleBucket`,
`dependencyBlocked`) or a list filter of a runtime schema field. A misspelled
selector such as `assigneee` is refused by name with the nearest declared key,
and the options only a list command applies are refused with the bulk
spelling that does what they name: `for` and `tokenBudget` with a `list.limit`
hint, `all` with `filterStatus: "all"` (unless the tracker registers a list
field of that name); all of these were previously carried unread while the update reached every
row the remaining selectors matched. A `list` or `update` value that is
no object, a snake_case selector such as `filter_status`, a CLI input-source
option such as `bodyFile`, and a top-level argument that is neither a runtime
argument nor an output control (including a top-level `force`, which names its
`options.force` placement) are refused too: each of these was previously read
as no selection or no field at all. A runtime schema field is admitted only when it is declared
for `update_many`, because the bulk path applies no other.
MCP retains its existing transport-specific admission contract. The no-change
receipt applies to these preflight refusals; an executed operation's outcome
and evidence must be assessed separately.

MCP create/update normalize their advertised mutation fields through the SDK and
refuse malformed values atomically; see [MCP option conformance](MCP_OPTION_CONFORMANCE.md).
Embedded hosts can use `readRuntimeFieldOptionValue(options, definition)` with
definitions from `resolveRuntimeFieldRegistry(settings.schema)` to recognize the
same project-field aliases as persistence. These helpers are exported from the
aggregate SDK, so hosts can preserve customization without copying key mappings.

1. Read `PM_TOOL_ACTIONS` or `PM_TOOL_PARAMETERS_SCHEMA` for baseline static validation.
2. Load runtime contracts with `getContracts(pmRoot, { runtimeOnly: true })` or run `pm contracts --runtime-only --json` inside the target project.
3. Verify the action appears in `actions` and has `action_availability[].invocable: true`.
4. Validate required fields with `PM_TOOL_ACTION_PARAMETER_CONTRACTS` for static actions or the runtime schema for package actions.
5. Execute only after preflight passes.

Runnable examples:

- [SDK-only custom project tool](examples/sdk-custom-tool/README.md)
- [SDK contract consumer](examples/sdk-contract-consumer/README.md)
- [SDK app embedding](examples/sdk-app-embedding/README.md)
- [CI examples](examples/ci/)

## CLI Simplification Migration

The conservative full-surface simplification pass updated invocation parsing and error envelopes. Integration details are documented in [CLI Simplification Migration](MIGRATION_CLI_SIMPLIFICATION.md).

For SDK and automation consumers, the key runtime change is the optional `recovery` object in CLI usage/error JSON payloads:

- `attempted_command`
- `normalized_args`
- `provided_fields`
- `missing`
- `allowed_values`
- `candidate_commands`
- `candidate_commands_total`
- `candidate_commands_truncated`
- `suggested_retry`
- `suggested_retry_args` (pass these argument tokens to the `pm` executable instead of reparsing display text)

Treat `recovery.suggested_retry` as the first-choice deterministic replay
command when present. Generic missing-option retries preserve every original
argv token, insert only absent real flags before the first `--` argument
terminator while leaving that terminator in place, and derive placeholders from
the declared flag domain (`<off|warn|strict>` for enum values and no placeholder
for booleans). It is emitted only from structured recovery metadata or flags
declared on the invoked command; prose that merely mentions another flag is not
interpreted as a missing input. Strict close validation reports missing
resolution fields first and, when replay is possible, displays the same close
with evidence placeholders. Replace those placeholders with actual evidence so
one write records both the evidence and closure.

`recovery.allowed_values` declares a complete string domain, including empty or
whitespace-bearing choices. The text renderer quotes empty, whitespace-bearing or separator-containing choices and escapes embedded control characters.
If an untyped producer supplies malformed entries or a non-array domain, the host reports usable
strings in `next_steps` with an explicit incomplete-domain notice; it does not
advertise that malformed domain as complete. Package authors must fix
the producer metadata. Inferred choices and retries from message prose are
withheld whenever the producer already declares its domain. Text compaction retains the original domain
count when rendering fewer choices. A close retry too large for text keeps the
producer's bounded fallback or identifies the complete original SDK retry;
the host does not invent an equivalent command. Budgeted CLI JSON can compact duplicate recovery values
while retaining `refusal.legal_domain` when the complete domain fits once. Larger
domains remain available in the original SDK error context; the CLI diagnostic
ceiling is independent of the ordinary command output budget.

Recovery help examples resolve their command through
`resolveRecoveryCommandName`, which uses the same bootstrap grammar as the CLI.
Global value flags such as `--pm-path <path>` may appear before or after the
subcommand; their values are never exposed as inferred command names or help
targets.

Unknown-option envelopes rank command paths that accept the rejected flag by
shared vocabulary and include explicit total/truncation metadata. They are
contract-discovery hints, not permission to change the requested operation.
Unknown positional subcommands expose the complete `allowed_values` vocabulary
and use `suggested_retry` only when a deterministic nearby value exists.

Tracked by [pm-f05lsg](../.agents/pm/features/pm-f05lsg.toon) and
[pm-test-measure-prerequisite](../.agents/pm/issues/pm-test-measure-prerequisite.toon):
`resolveMisnestedCommandPath` derives a canonical path from the installed command
registry only when an exact suffix under a known namespace has one owner. For
example, `pm item update` remains refused and suggests `pm update --help`.
Nested refusals retain every registered namespace segment and prefer the longest
matching suffix. A shorter suffix is considered only across registered prefixes;
an ambiguous longer match never falls back to a guessed shorter command.
Inspection does not execute the guessed mutation, and ambiguous or unavailable
extension routes receive the usual bounded discovery guidance.
Canonical help retry arguments and the first displayed example retain an
explicitly selected `--pm-path` and `--no-extensions`, so inspection uses the same
tracker and extension policy from any working directory.
In-process callers of `runPmCli(args)` do not need to replace `process.argv`:
usage and help recovery use the supplied invocation for command selection,
tracker scope, extension policy and both text and JSON formatting.
Eval hosts with no `process.argv[1]` also work: the CLI supplies an internal
script label and preserves the host's argument array and exit status
([pm-mor9pl](../.agents/pm/issues/pm-mor9pl.toon)).

`runTest(id, { measure: [...] }, global)` requires `run: true`. A missing run
returns `test_measure_requires_run` before linked-test mutation, with an executable
retry retaining the tracker, measurements, selectors, runtime directives, and
explicit actor. It adds no ownership or trust override. When the request also
acknowledges trust, recovery opens help and supplies `next_steps`: review the linked
commands, acknowledge them in a separate non-executing operation, then run the
measurement without the acknowledgement flag. Foreground and background requests
use the same prerequisite guard; background recovery retains `--background`.
Package authors can call the exported `assertTestMeasurementRun(id, options,
global, resolvedPmRoot, background?)` before dispatching their own linked-test
runner. It validates only this prerequisite and performs no I/O; `runTest` applies
the guard automatically before other execution and trust validation.

`runTest` also verifies execution before recording measurements. Empty or entirely
skipped results, pre-execution refusals, failed process creation and recognised
empty test-runner output return `test_measure_requires_execution` with a scoped
read-only list retry. Empty summaries in either output stream refuse even when
the command exits unsuccessfully, preserving stored measurements and history.
A mixed run with an executed command can retain measurements;
an executed failing command records a failed run alongside its measurements.
Requested link edits remain separate from the resulting measurement evidence.

## Authoring Pattern

- Keep handlers deterministic and JSON-like.
- Return data, not pre-rendered terminal text, unless implementing a renderer or output service.
- After directly writing streaming, binary, or pre-rendered output, return
  `suppressHostOutput()` to make output ownership explicit and prevent duplicate
  CLI rendering.
- Keep service, renderer, and preflight overrides narrow. For `output_format`,
  return `{ handled: false }` or `declineServiceOverride()` for unrelated
  commands; for renderers, return `null` when the payload should fall back to
  native rendering.
- Declare only capabilities in use.
- Set `pm_min_version` when the package requires SDK or runtime behavior added after older pm releases.
- Declare `@unbrained/pm-cli` as an ordinary stable peer range (the scaffold uses
  `>=<pm_min_version>`). Do not pin or target historical `YYYY.M.D-N` ordinals:
  SemVer treats those as prereleases, so normal first-party stable ranges
  deliberately exclude them while accepting later daily `YYYY.M.D` releases.
- Include examples and failure hints in dynamic commands.
- Add `pm package doctor` diagnostics to testing instructions.

## Related Docs

- [Extensions And Packages](EXTENSIONS.md)
- [CLI Simplification Migration](MIGRATION_CLI_SIMPLIFICATION.md)
- [Architecture](ARCHITECTURE.md)
- [Starter Extension](examples/starter-extension/README.md)
