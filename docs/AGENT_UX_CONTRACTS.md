# Agent UX Contracts

Tracker references: [pm-bwkmp4](../.agents/pm/issues/pm-bwkmp4.toon), [pm-zsic8h](../.agents/pm/issues/pm-zsic8h.toon), [pm-4f86c4](../.agents/pm/issues/pm-4f86c4.toon), [pm-v1yo](../.agents/pm/issues/pm-v1yo.toon), [pm-i6pi](../.agents/pm/issues/pm-i6pi.toon), [pm-um4g](../.agents/pm/issues/pm-um4g.toon), [pm-tmhs](../.agents/pm/issues/pm-tmhs.toon), [pm-6m1i](../.agents/pm/issues/pm-6m1i.toon), [pm-cj9v](../.agents/pm/issues/pm-cj9v.toon), [pm-yp56](../.agents/pm/issues/pm-yp56.toon), [pm-gos426](../.agents/pm/issues/pm-gos426.toon), [pm-flnefm](../.agents/pm/issues/pm-flnefm.toon), [pm-rggtvd](../.agents/pm/issues/pm-rggtvd.toon), and [pm-vk7zek](../.agents/pm/issues/pm-vk7zek.toon).

These contracts keep common agent loops deterministic, token-efficient, and recoverable. Runtime contracts and `--help --json` remain the exact source for available flags.

Closed-item triage and schema authoring are also tracked by
[pm-gdi7](../.agents/pm/tasks/pm-gdi7.toon). `pm list --status closed` and the
compatibility `pm list-closed` default to brief rows. Use `--full` for complete
metadata or `--fields` for a precise projection. `pm schema --help` groups
`add-field` options separately from type inference and migration controls.
Unknown-option recovery derives valid flags and accepting command paths from
the active contracts; it refuses an unrecognized flag before execution.

## Relationship mutations

`pm create`, `pm update`, and `pm update-many` preserve existing relationship data, including legacy cycles. When a mutation introduces a new cycle through an ordering relationship such as `blocked_by`, the result includes an `ordering_cycle_created:` warning with a concrete cycle path and a `pm graph audit` recovery pointer.

The public SDK exports `collectNewOrderingCycleWarnings(beforeItems, afterItems, changedItemId)` from `@unbrained/pm-cli/sdk`. Package authors can apply the same immutable-snapshot advisory to custom mutation workflows; activated custom relationship kinds participate through the shared registry.

Dependency removal is lossless. `--dep-remove` rejects the same malformed
shorthand as `--dep`, and a selector that matches nothing returns the typed
`dependency_remove_no_match` refusal instead of a successful no-op. Exact
rows can be retired by selecting `id`, `kind` (or its input-only `type` alias),
`source_kind`, `author`, and `created_at`; omitted coordinates intentionally broaden the match.
`kind=<kind>` with no other key is the explicit kind-wide selector: it removes
every row of exactly that kind. An empty `id=` (an unset shell variable) and
any other id-less selector are refused rather than widened. Every update that removes rows names them in a
`dependencies_removed:<item>:<id>/<kind>,...` warning, including the rows a
`--unset blocked_by` scalar clear removes (only those naming the scalar's own
target; pm-4yxzvd). Exact
duplicate rows can still be normalized without delete-then-add risk by
re-adding the same identity; the mutation keeps one canonical row and never
removes the logical edge. Identity comparison includes normalized `id`, `kind`,
`source_kind`, `author`, and creation instant, preserving provenance-distinct
siblings. Without a stated `source_kind`, `id` and `kind` alone identify the
relation, so the same `--dep` after a create changes nothing.

Hierarchy mutations are stricter than ordering advisories. `pm create` and
`pm update` refuse a new cycle, registry cardinality breach, or contradictory
scalar/dependency parent before writing. The structured refusal names the
changed holder plus the cycle members or competing parents. Existing legacy
debt remains mutable only toward a cleaner state, so repair does not require a
global bypass. Read paths canonicalize every registry-declared hierarchy kind;
an item cannot disappear from `pm list --parent` or `pm get --tree` merely
because an integration used a dependency row instead of the scalar field.
`pm update-many` applies the same hierarchy guard independently to each matched
item: one refused row is reported as failed while other rows may still commit,
so a bulk hierarchy mutation is not atomic across the complete match set.

`pm graph audit` uses two explicit units:

- `finding_count`, `findings_by_severity`, and `findings_by_code` count finding rows.
- `affected_subjects_by_severity` and `affected_subjects_by_code` count the items or edges represented by those findings.

Compatibility note: before the 2026.7.19 release, `findings_by_code` incorrectly accumulated affected-subject counts while `findings_by_severity` counted finding rows. SDK and JSON consumers that depended on that old unit must migrate to `affected_subjects_by_code`; consumers comparing code and severity finding counts should keep using `findings_by_code`.

## Extension command ownership

Extensions may add unique leaves beneath core groups: `ops metrics` can coexist with core `ops health`. Core leaf paths, including declared leaves awaiting lazy registration, remain reserved. A same-path handler collision emits `extension_command_collision:` with both owners and preserves core execution. Metadata-only registrations can augment an already registered core command; matching a core action name does not grant ownership of its path. Declared package-backed relocated facets retain their existing registration contract. Packages should rename a conflicting leaf instead of abandoning the shared namespace.

Existing `pm-ops` installations keep their `ops` namespace and command paths. Upgrading to the leaf-composition implementation restores commands such as `ops metrics` without reinstalling or renaming the package. For a true collision such as `ops health`, the warning identifies both owners; rename that extension leaf while keeping its non-conflicting siblings.

## Command recovery and compact reads

Unknown-command suggestions resolve deprecated spellings to their available canonical replacement, including required flags. For example, `pm start` suggests `pm claim --start`, and a misspelled `list-open` points to `pm list --status open`. The SDK exports `canonicalizeCommandSuggestions` alongside its ranking primitives so package hosts can apply the same alias policy. Its optional query token prefers available semantic matches, so `start` does not also suggest unrelated statistics commands. Unavailable replacements are omitted.

Default TOON lists with complete brief rows show the rows, count, and `details: "--full"` recovery pointer. Active filters, warnings, and additional diagnostics remain visible. A producer-owned `details` field preserves the detailed envelope instead of being replaced. Partial or truncated reads retain their detailed completeness and continuation receipts. `--full` restores item metadata; JSON retains the complete structured list envelope. Human recovery bundles echo an attempted command once; JSON retains the separate normalized argument vector for programmatic recovery.

## Context and work selection

When an agenda event belongs to an item already emitted in `high_level`, `low_level`, or `blocked_fallback`, `pm context` emits a compact event containing `reference_only: true`, the item ID, time, kind, and event-specific data. Unlisted agenda items retain the full calendar projection.

`pm next --assignee <identity>` ranks from that assignee's perspective unless `--caller-author` explicitly overrides it. This makes delegated work selection useful without temporarily changing `PM_AUTHOR`.

Claim conflicts distinguish stored assignment from an explicit claim:

- `assigned to <identity>` means assignment metadata owns the current value. The same phrase is used when history cannot establish the origin (unreadable history, no assignee change recorded, or a newest change that set a different holder); then `claim_source` is `unknown` and `claimed_at` is `null`, so read `claim_source` rather than the phrase when the origin matters.
- `claimed by <identity>` means the latest ownership mutation was `pm claim`.

The structured conflict code remains `already_claimed_by` for compatibility with atomic claim retry loops.
The refusal also carries the holder as typed fields (`claimed_by`, `claim_source`, `claimed_at`) in the error context, the JSON envelope and the public SDK `PmCliErrorContext`, so a retry loop can decide to wait, skip or coordinate without parsing the sentence; `resolveItemOwnershipConflict` exposes the same evidence to packages.

## Input and tracker recovery

`--message` labels mutation history; it is never comment content. A comment invocation that supplies `--message` without positional text, `--add`, `--stdin`, or `--file` exits with a usage error instead of silently listing comments.

Implicit tracker discovery covers the default `.agents/pm` layout and ancestor root-layout trackers. If the command misses those layouts but detects a directly nested custom tracker, recovery guidance names the existing root and shows both `--pm-path <root>` and `PM_PATH=<root>` forms. Initialize a new tracker only when no intended existing root is available.
