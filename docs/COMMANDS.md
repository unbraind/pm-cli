# Command Reference

This is a task-oriented command guide. For exact flags, use runtime help because extensions and settings can change the active surface:

Tracked implementation updates: [pm-52eh](../.agents/pm/features/pm-52eh.toon), [pm-mcxr](../.agents/pm/issues/pm-mcxr.toon), [pm-qd3woa](../.agents/pm/issues/pm-qd3woa.toon), [pm-ypuc39](../.agents/pm/issues/pm-ypuc39.toon), [pm-tz2ikr](../.agents/pm/issues/pm-tz2ikr.toon), the schema-migration recovery contract [pm-s79kel](../.agents/pm/issues/pm-s79kel.toon), the lossless mutation contracts [pm-x3dq0l](../.agents/pm/issues/pm-x3dq0l.toon), [pm-lppm6y](../.agents/pm/issues/pm-lppm6y.toon), and [pm-embm6t](../.agents/pm/issues/pm-embm6t.toon), positional action discovery [pm-2tan](../.agents/pm/issues/pm-2tan.toon), and the SDK-first agent grammar tranche [pm-p316vn](../.agents/pm/issues/pm-p316vn.toon), [pm-st7wgu](../.agents/pm/issues/pm-st7wgu.toon), [pm-mkinft](../.agents/pm/issues/pm-mkinft.toon), [pm-ulqu](../.agents/pm/issues/pm-ulqu.toon), [pm-qmjx](../.agents/pm/issues/pm-qmjx.toon), [pm-4bzq](../.agents/pm/features/pm-4bzq.toon), [pm-x2vx](../.agents/pm/issues/pm-x2vx.toon), and [pm-g543](../.agents/pm/issues/pm-g543.toon).

Workspace-integrity contracts are tracked by [pm-22rzjp](../.agents/pm/issues/pm-22rzjp.toon), [pm-76fkpp](../.agents/pm/issues/pm-76fkpp.toon), [pm-igdvfq](../.agents/pm/issues/pm-igdvfq.toon), [pm-643e0k](../.agents/pm/issues/pm-643e0k.toon), and [pm-larv4r](../.agents/pm/issues/pm-larv4r.toon).

Create-safe init prefix normalization is tracked by [pm-gh1073](../.agents/pm/issues/pm-gh1073.toon).

```bash
pm <command> --help
pm <command> --help --json
pm contracts --summary --json
pm contracts --command <command> --flags-only --json
```

## Agent Quick Context

- Prefer `pm context`, `pm search`, and narrow list commands before mutation.
- Prefer TOON for reading and `--json` for strict parsing.
- Use the [guide topic map](README.md#guide-topic-map) when optional `pm guide` local docs routing is needed.
- Use `pm contracts --summary --json` for the cheapest command map, then narrow with command-scoped contracts.
- Every mutation writes history.

Tracked documentation work: [pm-u9d0](../.agents/pm/epics/pm-u9d0.toon),
[pm-7nqo6b](../.agents/pm/issues/pm-7nqo6b.toon), and
[pm-j1r8gl](../.agents/pm/issues/pm-j1r8gl.toon). Universal command intent and
default output-budget enforcement are tracked by
[pm-5t33or](../.agents/pm/features/pm-5t33or.toon),
[pm-s2h0mq](../.agents/pm/issues/pm-s2h0mq.toon),
[pm-pmrae8](../.agents/pm/issues/pm-pmrae8.toon), and
[pm-7i97c3](../.agents/pm/issues/pm-7i97c3.toon).

### An option without its value

An option that needs a value does not take the next option as one:
`pm update <id> --title --priority 1` is refused with exit code `2` and changes
nothing. Write `--title=--priority` when the value really is the name of an option.
Other words that start with a hyphen stay values. `comments`, `notes` and `learnings`
take no text that looks like an option at all; write `--add text=--literal` for it.

### Universal read-output ceiling

Every SDK-backed read has a format-aware default token ceiling discovered from
`pm contracts`. Results already within that ceiling are returned unchanged, so
the default adds no receipt overhead to ordinary reads. An oversized result is
degraded deterministically through string compaction, row compaction, and a
truthful omission envelope; automatic degradation adds `read_output` with
`budget_source: default`, `budget_tokens`, the final estimate, and the applied
compaction flags. A compacted string ends with the marker `…[+N chars]`, and
an annotation `--edit` refuses text that ends with it; cursors (`next_cursor`,
`output_cursor` and every other `*_cursor` key) are never compacted.

Use `--output-budget <tokens>` to request a tighter per-call ceiling. Use
`--output-budget unbounded` only when the caller deliberately accepts the full
cost. This cost opt-out is distinct from command-local row controls such as
`activity --unbounded`, which disable a row limit but do not disable the shared
token ceiling. `--output-format json` and global `--json` select the declared
JSON ceiling; TOON uses the smaller default agent ceiling.

## Command Families

| Family       | Commands                                                                                                                                      | Purpose                                                                                                                                                                                                                                                |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Bootstrap    | `init`, `config`, `health`, `telemetry`                                                                                                       | create and inspect tracker setup                                                                                                                                                                                                                       |
| Lifecycle    | `create`, `copy`, `focus`, `claim`, `update`, `item reopen`, `append`, `close`, `release`, `close delete` | mutate item state, including terminal-work recurrence without duplicate creation                                                                                                                                                                       |
| Bulk         | `item mutate`, `item complete`, `update many`, `close many`                                                                                   | atomically commit heterogeneous SDK mutation batches or evidence-backed completion, or apply one change across a matched, dry-run-previewed set with a rollback checkpoint                                                                             |
| Scheduling   | `meet`, `event`, `remind`                                                                                                                     | low-friction Meeting/Event/Reminder creation                                                                                                                                                                                                           |
| Planning     | `plan create`, `plan add-step`, `plan update-step`, `plan complete-step`, `plan link`, `plan approve`, `plan materialize`                     | agent-optimized living plans with ordered steps, evidence, decisions, validation, and materialization                                                                                                                                                  |
| Links        | `files`, `docs`, `test`, `deps`                                                                                                               | connect items to artifacts, tests, and relationships                                                                                                                                                                                                   |
| Verification | `test`, `test-all`, `test-runs`†, `validate`, `gc`                                                                                            | run linked tests and repository checks                                                                                                                                                                                                                 |
| History      | `history`, `history-compact`, `history-redact`, `history-repair`, `activity`, `restore`, `stats`                                              | inspect, compact, redact, re-anchor, and recover item state                                                                                                                                                                                            |
| Schema       | `schema add/remove-*` / `rename-type` / `rename-field` / `remap-status` / `apply-preset`                                                      | manage config-driven types, statuses, and fields; losslessly migrate existing items when definitions evolve; adopt presets or infer types                                                                                                              |
| Profiles     | `profile list` / `show` / `apply` / `lint`                                                                                                    | compose item types, statuses, fields, workflows, config, templates, and recommended packages into archetype bundles (agile/ops/research); `apply` stages every dimension idempotently; `lint` reports author-time consistency findings without writing |
| Calendar     | `calendar`, `cal`                                                                                                                             | project deadlines, reminders, and events                                                                                                                                                                                                               |
| Packages     | `install`, `upgrade`, `package`, `packages`, `extension`, package/extension command groups                                                    | install, upgrade, manage, and run package-backed extension commands                                                                                                                                                                                    |
| Machines     | `contracts`, `help`, optional `guide`/`completion`                                                                                            | command contracts plus optional guide-shell docs routing and shell helpers                                                                                                                                                                             |

`†` `test-runs` subcommands are provided by the optional `linked-test-adapters` package (`pm package install linked-test-adapters --project`).

## Bootstrap

```bash
pm init
pm init --defaults --with-packages
pm init --id-prefix ops --defaults
pm init --workspace ./new-project --defaults
pm init ./sandbox-tracker --defaults
pm init --agent-guidance status
pm init --agent-guidance add
pm init --no-merge-fence
pm config project list
pm health --check-only --summary --json
pm telemetry status
```

`pm init` creates `.agents/pm`. `pm health --check-only --summary --json` gives the smallest machine-readable health gate without refreshing optional search artifacts.
Use `--id-prefix <value>` (alias `--prefix`) when automation should set the item
ID prefix without relying on the legacy positional form. `pm init ops` remains
compatible, and supplying both forms is accepted only when they normalize to the
same prefix; conflicting values fail with `init_id_prefix_conflict` instead of
silently choosing one.
Prefixes normalize through the same primitive used by item creation: letters
become lowercase, each run of whitespace or punctuation becomes one `-`, edge
separators are removed, and exactly one trailing `-` is stored. For example,
`"Release Candidate"` persists as `release-candidate-`; an input with no ASCII
letters or digits falls back to `pm-`. Path-like values remain invalid tracker
prefixes when passed through `--id-prefix`; a path-like positional value remains
the advanced tracker-root target described below. To repair an older unsafe
value, rerun init with a safe prefix and explicit replacement intent, for example
`pm init --id-prefix "release candidate" --force --defaults`.
Use `pm init --workspace <dir>` when `<dir>` is a project root; it creates `<dir>/.agents/pm`. A path-like positional remains the advanced tracker-root form and writes tracker files directly at that path. Both explicit target forms return `target.mode`, `target.tracker_root`, and tracker-scoped executable `next_steps` so agents can run the suggestions from any working directory.
Implicit init discovery also reports whether the selected tracker is local or was found in an ancestor. If `pm init <name>` would change an ancestor tracker, the refusal names both directories and gives the safe current-directory retry: `pm init <name> --pm-path "$PWD/.agents/pm" --defaults`.
`pm init --agent-guidance ask` is the default behavior: prompt in TTY only when AGENTS/CLAUDE guidance is missing and no decline is recorded.
Fresh Git-backed trackers also install the semantic merge fence and clone-local
drivers automatically. `--no-merge-fence` opts out; non-Git targets remain
valid and return an actionable skip warning.
Use `--agent-guidance add` to write guidance, `--agent-guidance skip` to persist a decline without writing, and `--agent-guidance status` to inspect guidance state.
Use `--with-packages` for one-step agent setup when bundled package commands should be active immediately.

## Packages

```bash
pm package                     # bare command defaults to --explore (list installed)
pm package list                # installed packages in the selected scope, offline
pm package list --global --fields name,version,update
pm package install '*' --project
pm package catalog --project   # bundled first-party catalog
pm package manage --project --output-format json
pm package install npm:@scope/pm-package --project
pm package describe --project   # by-name surface map of every loaded package
pm package describe my-package --markdown --output docs/my-package-reference.md
pm package doctor --project --detail summary
pm package migrate --project --dry-run --json
pm package migrate --project --json
pm package upgrade --dry-run
pm package upgrade --packages-only
pm package upgrade --cli-only --repair
```

`pm package` is the canonical package-first workflow. `pm package` and the hidden `pm extension` alias default to `--explore` on a bare invocation so agents can list installed packages without remembering an action flag. `pm package install '*'`, shell-expanded `pm package install *`, and `pm package install all` install bundled first-party packages. `pm install`, `pm upgrade`, and `pm extension` remain executable as deprecated compatibility spellings declared in `PM_COMMAND_ALIAS_CONTRACTS`; they emit a migration hint and must not appear in documentation or skills as instructions.
`pm package list` (an alias of `pm package inventory`) lists the packages
installed in the selected scope without activating their code, with an `update`
column holding the newer version the last `pm package manage` check observed for
that installed version (`null` when none is known), and an `updates_available`
count. `pm package catalog` lists what pm bundles. `list`, `explore`, `manage`
and `catalog` take the same `--fields` contract: a comma-separated subset of the
row keys. An unknown key is refused with the listing's legal domain: human text
bounds a long domain, and `--json` carries it in `recovery.allowed_values` and
`refusal.legal_domain` within the default diagnostic budget (a refusal that
would exceed it is trimmed as
[Diagnostic Output Contracts](DIAGNOSTIC_OUTPUT_CONTRACTS.md) describe; the SDK
error context always holds the complete domain).
`explore` and `manage` rows leave the embedded `contributions` map out unless
`--fields` asks for it; `pm package describe` maps every registered surface
([pm-gh1777](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1777.toon),
tracker record excluded from npm).
`pm package catalog` emits one row per package, with every resolvable bundled
alias preserved in `aliases`; totals therefore measure packages rather than
alias-index entries. `pm package manage` participates in the universal read
output contract, so `--output-include`, `--output-limit`, `--output-budget`, and
`--output-format` behave like the same controls on other SDK-backed reads. Its
row collection is `details.extensions`: `--output-limit 1` returns one installed
extension, with `has_more: true` only when more remain; a page the limit cut
nothing from omits `has_more`, so its absence is not a continuation signal,
while `details.total` still counts every one,
and `--output-row-contract` declares that path. Every spelling of the read is
the same surface: `pm package manage`, `pm extension manage` (including the
`--fields` form, which keeps that path), the `--manage` flag on `pm package`,
`pm packages` and `pm extension`, the SDK `package-manage` and
`extension-manage` aliases in their nested and flat forms, and
`PmClient.run("package", { target: "manage" })`. A call is classified by the
lifecycle verb its handler runs: every dashed lifecycle alias applies its
default verb beneath the caller's options, as SDK dispatch does, so
`package-manage` options that select the catalog read the catalog and
`extension-doctor` with `{ doctor: false, manage: true }` reads installed
package state, an action flag beats a positional `catalog` token
(`{ target: "catalog", manage: true }` reads the manager), and a verb that
only writes or diagnoses (`--install`, `--doctor`) still refuses the controls.
`--fix-managed-state` adopts unmanaged packages, a write, so every manage
spelling refuses the controls beside it with `read_output_mutation_conflict`
before anything is written. The root flag form registers no `--fields`, so its
row contract reports field projection as `unsupported`
([pm-bmov36](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bmov36.toon),
tracker record excluded from npm).
Install output includes a light `verification` summary with target tracker root, activation state, registered commands/actions/item types, and an `ok|degraded` health verdict. Runtime activation failure sets the command result and process exit status to failure; inspect `activation_diagnostics` and `command_discovery.next_steps` for the exact recovery path.
Bare install names use bundled aliases before installed npm packages. Every
install result reports `source_resolution`; when both candidates exist it marks
the choice ambiguous and provides explicit bare and `npm:` retry commands.
`package migrate` plans or applies active migration registrations and writes
durable workspace-history receipts; a successful migration is skipped on later
processes, while a failed migration remains retryable. `extension migrate` is
the compatibility spelling.
When package-owned commands are unavailable, usage guidance includes an install-ready retry (for example `pm package install calendar`, `pm package install search-advanced`, `pm package install governance-audit`, or `pm package install guide-shell`).

## Triage

```bash
pm next                                 # the single highest-priority READY item + why, then the ready/blocked queues
pm context --limit 10
pm search "calendar reminder validation" --limit 10
pm get pm-a1b2                          # read one item; add --fields/--depth for lower-token projections
pm get pm-a1b2 --tree --tree-depth 2    # item plus its descendant subtree
pm get pm-a1b2 --at 7                   # verified, mutation-free historical version
pm list --status open --type Task --priority 1 --limit 20
pm list --status in_progress --limit 20
pm aggregate --group-by parent,type --status open
pm aggregate --group-by parent,type --completion --include-unparented
pm duplicates --status all --threshold 0.8
```

Use `pm next` when the only question is "what should I work on now?" It computes dependency-aware readiness, keeps dangling dependency ids blocked until repaired, and combines lifecycle-blocked plus graph-blocked work in the companion queue. The `recommended` projection is excluded from the `ready` tail; every actionable row carries its one-based `rank`, and the tail preserves the exact recommendation order. Foreign-owned in-progress work is summarized under `held_by_others`. Human-gated `Decision` records remain visible under `decision_needed` but are excluded from agent recommendations by default.

Use `pm claim --next` to atomically select and claim caller-available work with bounded conflict retry. It accepts the same `--type`, `--tag`, `--priority`, `--assignee-filter`, `--parent`, `--sprint`, and `--release` candidate filters as `pm next`; `--max-attempts` bounds the ranked race-loss walk (default 10, maximum 100). With `--if-available`, exhaustion is a successful empty result (`available: false`, `item: null`, `skipped: true`) instead of an exception, which supports contention-tolerant worker loops. Pass `--include-decisions` only for a coordinated maintainer lane authorized to claim human-gated decisions. Scope snapshots with `--parent`, cap rows with `--limit`/`--blocked-limit`, or use `--ready-only` for the tightest projection.

```bash
pm next                                 # recommend the next action + ready/blocked queues
pm next --parent pm-epic01              # scope readiness to one epic's subtree
pm next --ready-only --limit 3 --json   # tightest agent-loop projection
```

Each `held_by_others` row reports the holder's `claimed_at`, `idle_hours` and
`stale` (idle at least `mutation_guard.stale_in_progress_hours`), reading one
history stream per returned row only; the exact `last_activity_at` is in a
refused claim's `claim_activity`. A stale row can be taken with
`pm claim <id> --takeover-stale`; an active one is refused with
`stale_claim_takeover_refused` and nothing is written. Unattended in-progress
work is swept with the existing list grammar:

```bash
pm list --status in_progress --assignee-filter unassigned                    # unowned
pm list --status in_progress --updated-before -72h                           # idle, owned or not
pm list --status in_progress --assignee-filter unassigned --updated-before -72h  # stale
```

`pm health` prints these sweeps (with the configured status id and threshold)
as the remedies of its `in_progress_unowned`, `in_progress_idle` and
`stale_in_progress_items` advisories, and `pm context` counts
`in_progress_unowned` and `in_progress_idle` next to `in_progress`. All three
count items in the configured progress status, whatever role that status
carries, so neither advisory can exceed `in_progress` (GH-1756). The sweeps
select by `updated_at`, so they are candidate lists: an item restored within
the window keeps an older `updated_at` but recent history, and only
`--takeover-stale` applies the full activity clock.

`pm next` has two budgets with different scopes. `--token-budget <n>` bounds
only the selection (`recommended` plus `ready`) and reports it under
`truncation.ready_budget`; `filters.token_budget` echoes that request and is
`null` when none was made. The complete response, including `decision_needed`,
`containers`, `blocked` and `held_by_others`, is bounded by the universal
output budget (`--output-budget`, default ceiling of the read class) and
disclosed by the `read_output` receipt, which a selection budget now always
triggers so the total cost and the ceiling that bound it are visible. Use
`--token-accounting` for per-section bytes. Companion sections are not
visibility toggles: `--include-decisions`, `--include-gates` and
`--include-containers` move those rows into the claimable `ready` queue.

The ready queue is ordered by a declared policy, disclosed as
`filters.ranking_policy`. The default, `priority_floor`, resumes in-progress
work first (items in the status a start writes, as the summary counts them;
a workflow whose in-progress role only falls back to the open status has none),
then orders ready items by priority tier and lets the relevance
score (recency, activity, deadlines, graph proximity) order items only within
a tier, so an automated log that gains a comment every hour cannot outrank a
ready P0 incident (GH-1618). `weighted` keeps the blended relevance order. Set
it per tracker with `pm config project set context_next_ranking_policy
weighted` (SDK callers pass `rankingPolicy`); a project's own
`context_relevance` scorer keeps its order under either policy. When the
policy and the score disagree, the recommendation's `reasons` say so
(`priority floor (relevance rank N)` or `relevance over pN ready work`), and
`--explain-ranking` still shows every item's score beside its final rank.

Use `context` first for a compact active-work snapshot. Use `search` when the request names a concept, component, or prior issue.
Use `duplicates --status all` for a true whole-history duplicate check. The
result echoes `filters.statuses: null` for the unrestricted corpus; named or
custom statuses are normalized through the runtime status registry and an
unknown status fails instead of returning a false-clean result. The default
lossless prefix filter preserves every pair that meets the canonical similarity
threshold. `--exhaustive` compares all pairs for small-corpus verification. Both
modes disclose the algorithm, possible and scored pair counts, exact recall
guarantee, and safety ceiling; exceeding that ceiling refuses without returning
a partial result. Review clusters before closing anything: title similarity is
evidence for investigation, not proof that work is interchangeable.
As a read-only structured surface, `duplicates` accepts the universal output
controls, including `--output-format json`, `--lean`, projection/amount
controls, and token accounting, while its default TOON output remains bounded.
Tracked by [pm-gh1076](../.agents/pm/issues/pm-gh1076.toon).
Use `pm get <id>` to read a single item by ID — the single-item read primitive used throughout the agent loop. It accepts `--fields <list>` and `--depth brief|standard|deep|full` for token-minimal projections, and `--tree`/`--tree-depth <n>` to include descendants. The universal `--output-include` selector can request stored collections directly, for example `pm get <id> --output-include comments,learnings,tests`; the same bare and `item.<field>` grammar works through CLI, SDK, and MCP transports. Standard/deep reads expose a normalized `schedule` facet (`deadline`, `start_at`, `end_at`, `location`, reminders, and events) when scheduling metadata exists. Standard reads of every item type avoid a workspace child scan. For container-oriented built-ins (Epic, Feature, Milestone, and Plan) and custom types, `--depth deep` adds type-agnostic child counts, a bounded sample, and continuation metadata. Explicit `--full` and `--depth full` reads compute that rollup for every type, including Task parents. An explicit `--fields id,children` requests that rollup without the other deep fields. A read without a child rollup retains a `children` omission hint until a rollup proves the item has no children. See [bounded context reads](BOUNDED_CONTEXT_READS.md) for the cost contract. `pm get <id> --json` returns the `body` inside the `item` object (`.item.body`); see [Full results, totals, and bodies](#full-results-totals-and-bodies). To duplicate an existing item as a starting point, `pm copy <id> --title "New title"` clones it into a fresh id with lifecycle fields reset. For a closed item, the read adds the `expected_result` and `actual_result` of its last active state as `results_before_close` where they differ from the current ones, as they do after a closure that stored evidence; see [Recurrence and Executable Recovery Contracts](RECURRENCE_RECOVERY_CONTRACTS.md#reopen-terminal-work).

When the strongest duplicate match is terminal because the same work recurred,
reuse its lineage instead of creating or copying another item:

```bash
pm item reopen pm-a1b2 "The production failure recurred" --status in_progress
```

The command appends a structured `reopen` history event, preserves the earlier
closure in immutable history, clears stale terminal metadata through the normal
update path, brings back the expected and actual result the item held before it
ended, and refuses an already-active item. See
[Recurrence and Executable Recovery Contracts](RECURRENCE_RECOVERY_CONTRACTS.md).
A plain `pm update <id> --status open` (or any other active status) on a terminal
item does the same with these fields under an ordinary `update` event, with no
recurrence reason. Its receipt names what it cleared in a
`terminal_evidence_cleared:<id>:<fields>:pm item reopen <id> "<reason>" keeps the closure as recurrence evidence`
warning, so an agent that took the generic path learns about the reopen route
([pm-gh1853](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1853.toon); tracker record excluded from npm).

Add `--at <version|ISO-timestamp>` for a verified point-in-time read. It replays the same hash-checked history kernel used by restore but never acquires a lock, writes the item, or appends history. The result always includes `reconstructed: true`, `as_of_version`, and `as_of_timestamp`. Future/out-of-range targets fail with structured `valid_range` metadata. `--at` cannot be combined with `--tree`; workspace-wide historical graph projections require a future indexed primitive.
`context` standard/deep views include high-level child completion counters plus `recently_created` and `unparented` sections, so agents can spot new orphan work before creating duplicates.
Use `pm aggregate --completion` when you need per-group `open`, `in_progress`, `closed`, `other`, and `completion_pct` progress context.
Each aggregate row carries an explicit `group_label`: a blank/null group value (e.g. unassigned items under `--group-by assignee`) renders as `(unassigned)`/`(untagged)`/`(unparented)` rather than an ambiguous empty key, while the structured `group` value keeps the raw `null` for machine consumers. Multi-field grouping joins each `field=value` pair into the label.

`--sort` accepts `priority|deadline|updated_at|created_at|title|parent`, plus the convenience aliases `updated` (→ `updated_at`) and `created` (→ `created_at`):

```bash
pm list --all --sort updated --order desc
```

Brief list rows include an explicitly selected sort field (including normalized
aliases such as `updated_at`) and declare it in `projection.fields`. Explicit
`--fields`, compact and full projections retain their requested fields.
This rule is shared by SDK list queries.

With the default sort, brief rows include `priority`. For flat lists, the compatible
`sorting.sort: "default"` and `order: "asc"` fields are accompanied by ordered
`sorting.effective_keys` tuples `[field, direction]`: nonterminal items before terminal items (using the
active status registry), priority ascending, `updated_at` descending, then ID
ascending. The synthetic key `status_registry:nonterminal_before_terminal`
names both the registry source and the grouping semantics; it is not a stored
item field. This policy remains visible in JSON and TOON,
including status-filtered reads. Tree mode places descendants beneath parents
and omits these flat-order keys because hierarchy traversal can override priority.
Tracker (repository only; excluded from npm):
[pm-zd46m7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-zd46m7.toon).
Brief JSON lists use compact whitespace while retaining the complete envelope
and receipts, so visible ranking facts fit the existing output ceilings.

Lifecycle filters such as `--all` and `--status all` retain the canonical `list`
command's brief default; they select rows without expanding item fields. Use
`--full`, `--compact`, `--brief`, `--fields` or `--include-body` to choose more
evidence explicitly. Raw SDK list calls keep their full default, and explicit
`--all --full --strict-read` remains a complete corpus read.
The implementation records
[pm-gh1481](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1481.toon)
and [pm-gh1489](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1489.toon)
are repository-only tracker files, excluded from the npm package.

New dependency writes record `created_at`. Supplied values must be calendar-valid
RFC 3339 date-times. SDK dependency reads expose this field as optional because
legacy rows without a timestamp remain readable: they sort before timestamped
rows, with deterministic id/kind/source
tie-breakers and no invented provenance. An invalid supplied timestamp produces
`item_document_invalid` with the item path and dependency field.
`pm validate --check-storage-integrity` and `pm health --check-only --full` expose
that malformed item. The implementation record
[pm-gh1482](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1482.toon)
is a repository-only tracker file, excluded from the npm package.

### Incremental "what changed since" filters

Every `list*` command accepts `--updated-after`/`--updated-before`/`--created-after`/`--created-before`. `pm search` now supports the SAME filter surface as `pm list` (full parity): `--status`, `--type`, `--tag`, `--priority`, `--deadline-before`/`--deadline-after`, `--updated-after`/`--updated-before`, `--created-after`/`--created-before`, `--assignee`, `--sprint`, `--release`, and `--parent`, all with identical semantics. These keep a long-running agent's context focused on the slice it cares about instead of re-scanning the whole tracker:

```bash
# Items touched since my last context window (feed back the previous run's `now`)
pm list --all --updated-after 2026-06-04T15:18:32Z --brief

# Relative offsets are SIGNED: -2h/-7d reach into the past, +1d into the future.
# Units are h/d/w/m (m = months — there is no minutes unit).
pm list --status open --updated-after=-2h --brief
pm list --status open --created-after=-7d

# Common list windows avoid date math (`pm list --status open` keeps the view open-only).
pm list --status open --today --brief
pm list --all --recent --brief

# Search scoped to open work only (drops closed-history noise); statuses accept
# all (no lifecycle restriction), open/closed/canceled aliases, or configured
# ids, comma-separated, with a did-you-mean hint on typos.
pm search "reminder validation" --status open --limit 10

# Duplicate checks can deliberately scan every lifecycle bucket with one flag.
pm search "reminder validation" --status all --limit 10

# Full filter parity with list — scope retrieval before ranking.
pm search "calendar" --type Task --assignee alice --updated-after=-7d --parent pm-abcd
```

Use only one updated-at window per list call: `--today`, `--recent`, and `--updated-after` are mutually exclusive. `--today` starts at local midnight; `--recent` is the same as `--updated-after=-7d`.

`pm get` and `pm history` accept command-local `--format json|toon`. `pm search` also accepts `ndjson`, which emits each projected hit as one JSON object per line with no envelope or trailing summary. `--format json` is equivalent to the global `--json` flag for that command, while `--format toon` keeps the default agent-readable output. Do not combine global `--json` with `--format toon`.

`list`/`search` full and fields projections echo full filter metadata. Compact mode emits only active filters (plus runtime schema filters when present) and omits the default projection/sorting/now trailer keys for lower token cost.

### Keyword relevance control (GH-181)

`pm search` ranks keyword hits by a weighted score and returns them sorted (highest first). Three controls tune matching and result volume:

- `--match-mode <and|or|exact>` — `or` (default) matches an item if ANY query token appears, but multi-token queries get an additive ALL-TERMS ranking bonus so items covering every token outrank partial matches. `and` HARD-FILTERS to items where every distinct token matched some field. `exact` requires the full normalized query to appear as a contiguous phrase (same as `--phrase-exact`).
- `--min-score <float>` — per-query minimum score threshold (finite, `>= 0`). Overrides the persistent `search.score_threshold` setting for this query only; the effective value is echoed in `filters.score_threshold`.
- `--count` — return ONLY the match count (post-filter, post-threshold, pre-limit) with no hit rows. Token-efficient for "how many" questions; the response sets `count_only: true` and `count`/`total` to the matched total.

Keyword mode now applies the configured `search.max_results` default (50) when `--limit` is omitted, so a broad query no longer returns every hit. When the limit drops rows the result adds a top-level `total` (pre-limit match count).

### Default search mode (pm-n8a6e7)

A bare `pm search` runs in the mode the SDK resolves from `search.default_mode`, never from a literal in the CLI. `auto` (the default) picks `hybrid` exactly when the stored settings name the active embedding provider (`search.provider`, the same `configured` verdict `pm health` reports) and a vector store or extension adapter resolves, or when an extension search provider is active; every other workspace runs `keyword`. Auto-detected Ollama/LanceDB runtime defaults do not count as configured, so an unconfigured host never pays an embedding round-trip it did not ask for. A concrete `search.default_mode` (`keyword`, `semantic`, `hybrid`) pins the answer, and `--mode` always wins. The result reports `mode` (what ran, after any runtime fallback) beside `mode_source` (`explicit`, `settings`, or `auto`), so a caller can tell a chosen mode from a derived one (compact responses carry `mode_source` only for `settings`, since `explicit` is the caller's own choice and `auto` is the documented default); when the provider is unreachable a hybrid default still degrades to keyword hits with the usual `search_semantic_fallback` warning.

```bash
pm search "context budget"                       # auto: hybrid here because search.provider is configured and the index resolves
pm config project set search_default_mode keyword   # pin keyword for a workspace that prefers exact-token results
pm search "context budget" --mode semantic       # explicit request, mode_source: explicit
```

```bash
pm search "reminder validation queue" --match-mode and          # require all three tokens
pm search "exact title phrase" --match-mode exact               # contiguous-phrase match
pm search "calendar" --min-score 5                              # this-query threshold override
pm search "reminder" --count                                    # just the number
```

### Inline filter syntax and matched-text highlighting (GH-157, pm-ldr1)

Inline `field:value` tokens can be embedded directly in the query string and are parsed out as the equivalent filter. Recognized fields are `tag:`, `status:`, `type:`, and `priority:`; the value runs to the end of the token, so colon-bearing values like `tag:area:search` parse correctly. The remaining words drive keyword/semantic matching as usual:

```bash
pm search "auth tag:area:auth status:open"        # query "auth" + --tag area:auth --status open
pm search "ranking type:Task priority:1"          # query "ranking" + --type Task --priority 1
```

Precedence: an **explicit `--flag` always wins** over a conflicting inline token. When both are supplied, the flag value is used and the result carries a `search_inline_filter_ignored:<field>:flag_takes_precedence` warning so the override is observable. On the CLI, both unquoted inline tokens (`status:all scene`) and quoted multi-word queries (`"status:all scene"`) stay query input so the search parser can remove inline filters and preserve the remaining keywords. The same parser covers the `pm_search` MCP tool, where the whole query arrives as a single string. A query consisting solely of inline tokens (no keyword terms) is rejected — use `pm list` with the equivalent `--tag`/`--status`/`--type`/`--priority` flags for pure filtering.

Pass `--highlight` to emit per-field matched-text snippets on each hit (off by default for token efficiency). Each matched field gets a `{ field, snippet }` entry under `highlights`, with the matching token runs wrapped in `«…»` and a `…` ellipsis where the field text was windowed:

```bash
pm search "auth" --highlight                       # adds highlights:[{field,snippet}] to each hit
pm search "auth" --full --highlight                # full hit payloads + highlight snippets
```

### Offline BM25 provider (pm-75k9)

`semantic`/`hybrid` search normally needs an embedding service (Ollama/OpenAI) plus a vector store. For air-gapped, CI, or zero-setup environments there is a built-in **BM25** lexical ranker that runs entirely in-process over the item corpus — no network, no service. BM25 improves on naive keyword counting with inverse-document-frequency weighting, term-frequency saturation, and document-length normalization.

Activate it by setting the search provider:

```bash
pm config project set search_provider bm25      # always use offline BM25 for semantic/hybrid
pm config project set search_provider auto       # use BM25 only when no embedding provider is configured
pm search "connection pool leak" --semantic       # BM25-ranked; hits carry matched_fields:["bm25"]
pm search "retry backoff" --hybrid                 # blends BM25 with the keyword scorer
```

- `bm25` — always use BM25 for `--semantic`/`--hybrid`, even if an embedding provider is configured.
- `auto` — use BM25 as the **offline fallback** only when no embedding provider (and no extension search provider) is available; the result carries a `search_<mode>_offline_bm25:no_embedding_provider:using_lexical_bm25` warning so the offline path is observable.
- Plain `keyword` mode is unchanged. BM25 quality is lexical — strong, but below true dense retrieval; configure an embedding provider when you need semantic similarity.

Tune ranking via `search.bm25.k1` (term-frequency saturation, default `1.2`) and `search.bm25.b` (length normalization in `[0,1]`, default `0.75`): `pm config project set search_bm25_k1 1.5`.

### Search relevance evaluation — `pm eval` (pm-u8n5)

`pm eval` measures retrieval quality against a curated golden-query set so relevance regressions (from corpus, weight, or provider changes) are caught instead of guessed. Ground truth lives in a git-tracked `<pmRoot>/search/eval-queries.json` — an array of `{ query, relevant_ids, mode? }` objects:

```json
[
  {
    "query": "offline search ranking",
    "relevant_ids": ["pm-75k9"],
    "mode": "keyword"
  },
  { "query": "relevance regression gate", "relevant_ids": ["pm-u8n5"] }
]
```

It runs each query through the live search path and reports nDCG@k, MRR@k, precision@k, and recall@k per query plus the macro average:

```bash
pm eval --json                       # full per-query + aggregate metrics
pm eval --mode hybrid --k 10         # default mode for queries without their own; cutoff @k
pm eval --queries ./my-eval.json     # evaluate an alternate golden set
pm eval --fail-under 0.6 --json      # CI gate: exit non-zero when aggregate nDCG@k < 0.6
```

`--fail-under <0..1>` turns `pm eval` into a CI gate: it still prints the report (stdout) but exits non-zero when the aggregate nDCG@k falls below the threshold, so a relevance drop fails the build.

### Full results, totals, and bodies

`pm list` selects every matched row when neither `--limit` nor `--offset` is set; the default output budget can still bound delivery. Every JSON/TOON result has the same pagination envelope: `total` is the pre-pagination match count, `has_more` and `truncated` are booleans, and `next_cursor` is either the continuation token or `null`. `completeness` reports whether the corpus was `complete`, `partial`, or `unchecked` (derived-index page), with unreadable item/directory counts, and with `unregistered_type_item_count` when items lie in a folder that belongs to no type of its schema or of a loaded package (each folder has an `item_list_type_unregistered:<folder>:<count>` warning). Use `--strict-read` when omissions must fail the command; the refusal names what is missing and how to get it. The `filters` object omits unset values instead of emitting null placeholders, keeping long-running agent context stable and lean. Pass `--no-truncate` to disable the default output budget; an explicit `--limit` still caps rows, and an explicit `--output-budget` still applies. `--all` selects every lifecycle status; combine the flags for an unbounded all-status audit:

```bash
pm list --all --no-truncate --brief        # every matched row without the default token ceiling
pm list --status open --limit 20 --json    # stable total/has_more/truncated/next_cursor envelope
pm list --all --strict-read --json         # fail if any source item cannot be read
```

Continuation recovery is tracked by [pm-gh1457](../.agents/pm/issues/pm-gh1457.toon).
For list, search and context, pass a producer `next_cursor` to `--after`.
When `continuation_kind=output_cursor` is present, consume `next_cursor` through
`--output-cursor` instead. An output continuation resumes within the same
producer page, so retain its original query and any producer `--after` value.
Passing an output cursor to `--after` returns `invalid_query_cursor` with the
executable flag substitution in `next_steps`. Changed filters or snapshots
still refuse rather than silently restarting.

Compatibility note: older responses emitted `total` only when pagination
omitted rows, omitted `next_cursor` on a completed page, and emitted unset
verbose filter keys as `null`. Integrations should now read `total` as the
unconditional pre-pagination match count, branch on `has_more` or
`next_cursor != null`, and test filter-key presence rather than using
`"total" in result`, `next_cursor !== undefined`, or
`filters.<key> === null` guards.

JSON output uses brief rows by default (id/status/type/title/priority) for token efficiency. To pull item bodies in bulk in a single call — instead of one `pm get` per item — add `--include-body`, which expands each row to the full field set plus `body`:

```bash
pm list --status open --json --include-body # full fields + body for every returned row
```

`pm get <id> --json` returns the item's `body` **inside** the `item` object (i.e. `.item.body`), matching where `list --include-body` places it and the long-form `description`/`acceptance_criteria` fields — so a single read exposes every field at a consistent path. Body is included at the default `standard` depth and above; `--depth brief` omits it.

### Output render formats (`--format`)

`pm list*` accepts `--format <csv|table|json|ndjson|toon>` to choose how rows render. `csv` and `table` are **human export** modes — pipe them into a spreadsheet or read them directly in a terminal — while `json`/`toon` override the machine output format the same way the global `--json` flag does. `ndjson` writes each projected item as one self-contained JSON object per line, with no wrapper or trailing summary. The rendered fields follow the active projection, so combine `--format` with `--fields`/`--brief`/`--compact` to control exactly what appears:

```bash
pm list --status open --format table                 # aligned, monospace-friendly columns
pm list --all --fields id,title,priority --format csv # spreadsheet export with chosen columns
pm list --status open --format csv > backlog.csv     # capture for reporting
pm list --all --brief --format ndjson | jq -c 'select(.status == "open")'
```

CSV output is RFC 4180 compliant (values with commas, quotes, or newlines are quoted; array fields such as `tags` join with `;`). `--format csv|table|ndjson` cannot be combined with the legacy envelope-oriented `--stream` mode.

### Missing-metadata filters

Every `list*` command also accepts metadata-presence filters for governance backfill: `--filter-ac-missing` (no `acceptance_criteria`), `--filter-estimates-missing` (no `estimated_minutes`; singular `--filter-estimate-missing` is an alias), `--filter-resolution-missing` (terminal items with no `resolution`), and `--filter-metadata-missing` (the union — missing _any_ of those). Specific flags AND together; combine them with any other filter. They surface in the result's `filters` echo (`filter_ac_missing` etc.).

The same `list*` commands and `pm search` extend this with governance-field presence selectors — `--filter-reviewer-missing`, `--filter-risk-missing`, `--filter-confidence-missing`, `--filter-sprint-missing`, and `--filter-release-missing` — each selecting items where that single field is unset.

```bash
# Find open Tasks that still need acceptance criteria
pm list --status open --type Task --filter-ac-missing --brief

# Closed items that were never given a resolution
pm list --status closed --filter-resolution-missing --json

# Open items that still need a reviewer assigned
pm list --status open --filter-reviewer-missing --brief
```

### Content-field presence filters

`list*` and `pm search` also accept paired presence/absence selectors for each content field, so you can scope to items that _have_ a given field populated or that are _missing_ it: `--has-notes`/`--no-notes`, `--has-learnings`/`--no-learnings`, `--has-files`/`--no-files`, `--has-docs`/`--no-docs`, `--has-tests`/`--no-tests`, `--has-comments`/`--no-comments`, `--has-deps`/`--no-deps`, `--has-body`/`--empty-body`, and `--has-linked-command`/`--no-linked-command`. Requesting both the present and absent variant for the same field is a usage error. Multiple content filters AND together and compose with any other filter.

```bash
# Closed items that shipped no documented learnings
pm list --status closed --no-learnings --brief

# Open work that has linked tests but no linked files yet
pm list --status open --has-tests --no-files --json
```

## Bulk Operations

`update many` and `close many` apply one change across a matched set with a dry-run preview and a rollback checkpoint. Both share the `--filter-*` scoping family (`--filter-status/-type/-tag/-priority/-sprint/-release/-parent/-assignee/-deadline-before|after/-updated-after|before/-created-after|before`) plus `--ids` for an explicit comma-separated allowlist intersected with the other filters. `update many` additionally accepts the missing-metadata selectors `--filter-ac-missing`/`--filter-estimates-missing`/`--filter-resolution-missing`/`--filter-metadata-missing` for bulk metadata backfill.

Both `update many` and `close many` also accept the governance-field selectors `--filter-reviewer-missing`/`--filter-risk-missing`/`--filter-confidence-missing`/`--filter-sprint-missing`/`--filter-release-missing` and the content-field presence selectors under the `--filter-` prefix: `--filter-has-notes`/`--filter-no-notes`, `--filter-has-learnings`/`--filter-no-learnings`, `--filter-has-files`/`--filter-no-files`, `--filter-has-docs`/`--filter-no-docs`, `--filter-has-tests`/`--filter-no-tests`, `--filter-has-comments`/`--filter-no-comments`, `--filter-has-deps`/`--filter-no-deps`, `--filter-has-body`/`--filter-empty-body`, and `--filter-has-linked-command`/`--filter-no-linked-command`. These mirror the list/search presence filters and intersect with the rest of the scoping family, so you can bulk-select (for example) closed Tasks with no documented learnings before applying a change.

```bash
# Bulk metadata update by explicit id allowlist (compose with search --json | jq)
pm update many --ids pm-a,pm-b,pm-c --priority 1 --dry-run
pm update many --filter-tag wave:7 --reviewer maintainer-review

# Bulk-backfill a placeholder estimate onto open Tasks that have none
pm update many --filter-status open --filter-type Task --filter-estimates-missing --estimate 60 --dry-run

# Audited bulk close: routes EACH match through full `pm close` semantics
# (close validation, active-child orphan checks, blocked-edge cleanup).
# A shared --reason is required
# and at least one filter is required so it never matches every item.
pm close many --filter-sprint S-12 --reason "Sprint S-12 acceptance criteria met" --dry-run
pm close many --filter-sprint S-12 --reason "Sprint S-12 acceptance criteria met"
pm close many --rollback close-many-20260604-abc123   # restore the batch
```

`close many` skips already-terminal matches by default (pass `--force` to re-close), accepts `--completed-at <timestamp>` to preserve one shared actual-completion time across the batch, reports a per-item plan (`close`/`skip`, plus `active_child_ids` for parents that would be orphaned) under `--dry-run`, and writes a checkpoint by default (`--no-checkpoint` to disable). Checkpoints for both commands live under `.agents/pm/checkpoints/<command>/` and are restored with `--rollback <checkpoint-id>`.

Rollback safety is tracked by [pm-gh1563](../.agents/pm/issues/pm-gh1563.toon)
and the public checkpoint option by [pm-gh1564](../.agents/pm/issues/pm-gh1564.toon).
Rollback reverses only committed effects attributed to that batch. It preserves
later edits to unrelated fields, including peer comments, notes and links. If a
batch-modified field has since changed, that row fails without changing any of
its fields; inspect `get` and `history` and reconcile the conflict explicitly.
Collections are guarded as complete fields, so a later edit to a collection the
batch changed also conflicts. Other rows can recover independently.

Rows with no committed effect, and rows already rolled back, report `skipped`
and do not append history. The result includes `restored_count`, `skipped_count`
and `failed_count`; a repeated completed rollback returns the normal no-effect
exit. Checkpoints from older versions without attributed effects refuse rather
than overwrite later context. Inspect their history before choosing an explicit
point-in-time `restore`. Rollback respects current ownership and mutation policy;
it does not implicitly force an ownership or lock override.
New checkpoints use schema version 2 so older CLI versions also refuse them
instead of applying their former whole-item restoration behavior.

When a flag is rejected with `Unknown option`, the error guidance now suggests the nearest supported flag (including abbreviations like `--desc` → `--description`) and notes when the flag is valid on a different command (for example `--type` on `test-all` points to `create`/`list`). A quoted value that starts with `--` and contains spaces, such as a close reason `"--unset is now a list"`, is parsed as an unknown option. Its refusal says so, and its replay never drops the value. When only options follow the value, the replay passes it after a `--` separator, for example `pm close <id> -- "--unset is now a list"`. Otherwise the refusal explains how to pass it ([pm-stq61b](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-stq61b.toon); repository-only tracker record excluded from npm). Unknown-command guidance ranks agent verb synonyms first, bounded edit distance second, and substring matches last; `pm log` therefore points to `history`, `comments`, and `notes`, never a `catalog` command.

Commands addressed to one item retain their canonical positional form and also accept `--id <item-id>` consistently. For example, `pm get --id pm-a1`, `pm comments --id pm-a1 --add "..."`, and `pm test --id pm-a1 --run` are equivalent to their positional forms. Supplying both forms is a usage error. Command-scoped `pm contracts --flags-only`, completion, and help expose the same alias.

## Create and Update

Tracked structured-input and compact-output work:
[pm-xm7c](../.agents/pm/features/pm-xm7c.toon),
[pm-kipd](../.agents/pm/features/pm-kipd.toon),
[pm-nilh](../.agents/pm/features/pm-nilh.toon),
[pm-cfed](../.agents/pm/features/pm-cfed.toon), and
[pm-g9xk](../.agents/pm/features/pm-g9xk.toon).

Shortest agent-friendly create (positional title + defaults to `Task` type):

```bash
pm create "Document command contracts"
pm create "Fix login bug" --type Issue --priority high
```

`pm create` defaults `--type` to `settings.governance.create_default_type` (falling back to `Task`).
Set it with `pm config project set governance-create-default-type <Type>` (must resolve to a known item type).
Pass `--create-mode strict` to require an explicit `--type` flag for governance-controlled flows.
Type-aware help reports requirements for the selected mode and lists stricter requirements separately. A strict required repeatable collection can be deliberately empty: for example, `--clear-deps` satisfies a required dependency consideration while writing no relationship edge and recording `explicit_unset=dependencies` in history. Required runtime-schema fields are named with their metadata key and expected input format in structured recovery.
`pm update --status` can be constrained per item type via `schema.type_workflows` plus
`pm config project set governance-workflow-enforcement <off|warn|strict>` (see CONFIGURATION.md → Per-Type Workflows).
Priority accepts either `0..4` or the equivalent names `critical`, `high`, `medium`, `low`, and `minimal`.

Minimal progressive create with explicit fields:

```bash
pm create \
  --title "Document command contracts" \
  --description "Add command contract examples for agents." \
  --type Task \
  --status open \
  --priority 1 \
  --create-mode progressive
```

Strict create is best when metadata is ready:

```bash
pm create \
  --title "Fix restore replay" \
  --description "Restore should replay patches through the target version." \
  --type Issue \
  --status open \
  --priority 1 \
  --tags "restore,history" \
  --ac "Restore reproduces the target state and has regression coverage." \
  --message "Create restore replay issue"
```

When a strict-required value is genuinely not known yet, as with a record mirrored from another tracker, defer it instead of inventing one ([pm-gh1713](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1713.toon)). `--defer <field>` (repeatable, comma lists accepted) names `deadline`, `assignee`, `acceptance-criteria`/`ac` or `estimate`, and `--defer-reason` is required with it:

```bash
pm create "Imported issue" --type Issue --description "Mirrored from GitHub" --create-mode strict \
  --defer deadline --defer assignee,ac --defer estimate --defer-reason "Imported from GitHub issue 42" ...
```

The deferral satisfies strict create and is stored as typed `deferred_fields` metadata (item format 4), so the create history entry records it. A later write that supplies a deferred value (`pm update <id> --deadline 2026-12-31`, or a claim for `assignee`) resolves that entry in the same history entry. `pm validate --check-metadata` lists the remaining deferrals as curation work (`validate_metadata_deferred_fields:<items>`), and `pm health` reports them informationally under the integrity check's `curation` details. Close validation never lets a deferral finish work: `--validate-close strict` (the strict preset default) refuses with `close_validation_deferred_fields` and a runnable `pm update` recovery, and `warn` closes with a `close_validation_deferred_fields:<id>:<fields>` warning. Deferring a field you also set or unset in the same create is refused as `create_deferral_conflict`, and a deferral overrides a template's default for that field. A strict create that omits a deferrable required option is refused with `missing_required_option`, and its next steps offer the same route, worded like the cleared-value refusal's: `If a value is not known yet, defer it instead of inventing one: --defer deadline --defer-reason "<why>".` When a deferral list is already in effect (the selected template's, or a `--stdin-json` document's), both refusals repeat its fields in that step, because a new deferral list replaces it, and name the template when it supplies the list. The step is withheld when a field it would repeat can no longer stay deferred under a workflow policy or schema field, and so is progressive mode, whose retry keeps that list too ([pm-24v8le](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-24v8le.toon)). That refusal offers `--create-mode progressive`, and `--schedule-preset lightweight` for scheduling types, only when progressive mode would accept every missing input: a required `--type-option`, a schema-field flag required on create, or an explicit `command_option_policies` requirement stays required in both modes. SDK and MCP callers pass `defer: ["deadline", ...]` and `deferReason`.

Clearing a strict-required scalar (`--deadline none`, `--unset deadline`) is refused with `invalid_argument_value`; `refusal.surface` names the cleared option ([pm-gh1838](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1838.toon)). The recovery names the option itself as `missing`. `suggested_flags` adds `--create-mode progressive` only when progressive mode would accept every cleared option missing; an explicit `command_option_policies` requirement, or a schema field that is required on create and stores the value or reads the option itself, holds in both modes. For a deferrable field, the next steps also offer `--defer <field> --defer-reason "<why>"` in place of the clear, unless a schema field the deferral cannot exempt holds it: a `required` field that stores it (a deferral cannot satisfy storage validation), or a field that reads the option but stores another key. Defer is also left out when another create input already supplies that field, or your own `--unset` of a schema field that stores it (`--unset due-on` for `deadline`) stays in the retry, because setting or clearing and deferring one field conflict. It is left out as well when a create schema field that stores the field reads a key the selected type declares as a custom option, because the deferral would prune that option's value. A template's `unset` gives way to the deferral, so it does not hold the field. Neither strict refusal offers progressive mode or a deferral for a field that an enforced `require_fields` [workflow policy](WORKFLOW_POLICIES.md) still demands, because the policy would refuse the record that route creates ([pm-pmozlf](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pmozlf.toon)). The refusal reads `schema/policies.json` only when it is built. A declaration counts unless its `types`, its `operations`, or a `statuses` selector the request's destination status fails rules the create out; `tags`, `parents` and `dependency` selectors count as matching, and an unreadable registry withholds both routes. The destination status is the explicit `--status`, else the type's default, compared by its canonical id even when `workflow.open_status` names an alias; it is left undecided, so every `statuses` selector counts, when `--blocked-by` may still move a default status to a blocked one, or the refusal itself asks for `--status`, or for `--blocked-by` without a status, or a create schema field stores `status`. A create schema field that stores `type` is applied after the selected type, so the stored type and its requirements are unknown, and both strict refusals withhold progressive mode and every deferral. A policy names the stored field, so `--test` is judged as `tests`, `--dep` as `dependencies`, and each other repeatable as its plural collection; a policy on a key that a create schema field stores from the refused option (a field flagged `--deadline` that stores `external_due`) holds that option too. No deferral is offered when the create could not write one at all: a create schema field stores `deferred_fields` or reads `--defer`/`--defer-reason` (it would replace the deferral or turn its reason into a value), the selected type declares a custom option named `defer` or `deferReason` (it takes that input first), an enforced `field_writers` declaration that may apply to the create reserves `deferred_fields` or `pm_format_version` (both written by every deferral) to other authors, or the project pins a pm runtime that cannot refuse the item format a deferral needs (`project_runtime_item_format_incompatible`). A request that already carries a deferral list then gets no progressive retry either, because every retry keeps that list. When the clear comes from the selected template's `unset` list rather than your command, the message ends `template "<name>" clears --deadline`, and the first next step says that a value or deferral given on the command overrides the template's clear ([pm-t4m959](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-t4m959.toon)). A template that also sets a field it clears through a schema field that stores it, such as `dueOn` for `deadline`, or through a companion option (`addTags` beside `unset tags`, `rank` beside `unset order`), conflicts with itself in every mode. Create refuses that conflict before any strict refusal, as it refuses every contradiction in its options (a deferral of a field the options also set included), and names the template, so no strict refusal offers a retry that meets it. A deferral that covers the field is still offered, because it overrides the template's value as well. A template's own value under the field's name, such as `deadline: "none"`, does not count, because your value replaces it. Its `suggested_retry` is your own command with each clear replaced where you typed it: a `none`/`null` value becomes `"<value>"`, and `--unset deadline` becomes the attached `--deadline=<value>`. Nothing else moves, and an attached value never takes the next token, so every other token, including a positional title after a variadic option such as `--tags`, keeps its meaning. No retry is offered when the replay could not reproduce your command or its edit would be ambiguous: a `--template` (its unset is not visible), input read from stdin (`--stdin-json`, or `-` for any option, such as `--body`, `--body-file`, `--description` or `--file`), a separate option value that itself looks like an option (the parser may give it to a global option first), an `--unset` of a global option such as `--author` (its replacement would leave the create options and reparse its neighbours), a clear that is missing or repeated, an `--unset` whose value is not exactly one core field (a comma list, or a schema field that may store the cleared value under another name or hold a comma in its own name), or an argument (an environment-selected tracker path included) that already holds the `<value>` placeholder (it could not be told apart from the operand to fill in). When the copyable line could not replay every byte you typed (a control character such as a tab anywhere in the retry, an environment-selected `--pm-path` included, or on Windows an argument that needs cmd.exe quoting, which npm's `pm.cmd` parses again), the recovery keeps the exact `suggested_retry_args` and omits `suggested_retry`, as the linked-resource value-list retry does. SDK and MCP callers get the same refusal in their own vocabulary: option keys such as `estimatedMinutes` in `missing`, and `defer`/`deferReason`/`createMode` in the next steps; the SDK error context also carries `reason: "strict_required_scalar_cleared"`.

For long markdown bodies (multi-paragraph specs with code blocks or tables), load the body from a file with `--body-file <path>` on both `pm create` and `pm update` instead of escaping a huge inline `--body` string or issuing a second `pm append`:

```bash
pm create Feature "Search relevance overhaul" --body-file ./specs/search-relevance.md
pm update pm-a1b2 --body-file ./specs/updated-spec.md
```

`--body-file` is mutually exclusive with `--body` (passing both errors). Use `--body -` to read the body from piped stdin.

For whole-item automation, `--stdin-json` on create/update accepts either a
direct item object or the envelope emitted by `pm get <id> --json`. Read-only
fields are ignored, linked facets are normalized through their audited mutation
inputs, and explicit CLI flags override document values:

```bash
# Create from a complete document.
printf '%s' '{"title":"Imported incident","type":"Issue","tags":["imported"]}' \
  | pm create --stdin-json --json

# Lossless get -> edit -> update round trip.
pm get pm-a1b2 --json > item.json
# edit item.json with an ordinary JSON-aware tool
pm update pm-a1b2 --stdin-json < item.json
```

Input is strict: a near-miss such as `acceptance_criterai` fails with a
did-you-mean diagnostic instead of becoming an accidental custom field.

Repeated singular/plural list flags now accumulate, so `--tag a --tag b` is equivalent to `--tags a,b` (the same holds for `--status`, `--ids`, and `--fields` on read commands). Earlier versions silently kept only the last value. `list`/`search` also accept `--tags` as a never-block alias for the canonical read filter `--tag`.

`--tags` REPLACES the whole tag list. To edit tags without restating the full set, use the additive/subtractive flags on `create`/`update`/`update many`:

- `--add-tags <value>` adds tags to the existing list without replacing it (repeatable; CSV or JSON-array values accepted).
- `--remove-tags <value>` prunes the given tags from the existing list (repeatable; CSV or JSON-array). Available on `update`/`update many` only — `create` has no prior tags to remove.

```bash
pm update pm-abc1 --add-tags urgent,backend     # keeps existing tags, adds two
pm update pm-abc1 --remove-tags stale            # drops "stale", keeps the rest
pm create "New backend task" --add-tags backend,p1
```

Acceptance criteria get the same additive treatment on `update`/`update many`: `--acceptance-criteria`/`--ac` explicitly REPLACES the whole value and returns an `acceptance_criteria_replaced:<before-count>:<after-count>` warning when it changes existing criteria. `--add-ac <text>` appends one criterion (repeatable; deduped on exact text), while `--remove-ac <text>` removes one criterion by exact text match. Every requested removal must match: otherwise the mutation fails atomically with `acceptance_criteria_remove_unmatched` and reports the unmatched selectors, without applying valid removals or additions. Whole-value replacement cannot be combined with additive flags in one mutation. Criteria are stored with semicolon-space separators, so one criterion cannot contain a semicolon. Disjoint `--add-ac` edits from concurrent agents/branches merge cleanly instead of clobbering each other.

```bash
pm update pm-abc1 --add-ac "error path covered by a regression test"
pm update pm-abc1 --remove-ac "superseded manual QA step"
```

Update existing work:

```bash
pm update <id> --status in_progress --message "Start implementation"
pm update <id> --priority medium --deadline +1d --estimate 120
pm update <id> --parent <parent-id>
pm append <id> --body "Detailed implementation notes."
pm notes <id> --add-json '{"type":"step.completed","step":7,"ok":true}'
pm notes <id> --event-type step.completed --since 2026-07-31T00:00:00Z --include-meta
```

`append` mutates the scalar Markdown body and is not a concurrency-safe event log. `notes --add` stores union-merged text entries; `notes --add-json` stores a validated JSON payload plus timestamp and author in that same merge-safe collection. Structured events retain canonical JSON text for older readers and expose `format: json`, `data`, and optional `event_type` to SDK/CLI/MCP consumers. `--since`, `--event-type`, `--limit`, and `--include-meta` provide bounded reads without client-side free-text parsing.

`pm update` can make non-lifecycle metadata updates and append comments, linked files, and linked
docs in one audited history entry. It is intentionally append-only for evidence:
lifecycle/ownership fields, dependencies, tests, notes, learnings, reminders, events,
and all clear/replace operations stay restricted or use their dedicated commands.

```bash
pm update <id> \
  --comment "Audit evidence: reproduced in staging" \
  --file "path=src/cli/commands/lifecycle/update.ts,scope=project,note=audit evidence" \
  --doc "path=docs/COMMANDS.md,scope=project,note=user-facing behavior" \
  --message "Append audit evidence"
```

`--expected` and `--actual` are short aliases for `--expected-result` and `--actual-result` on `create`/`update`/`update many`, matching the aliases `pm close` already accepts:

```bash
pm update <id> --expected "Retry succeeds after backoff" --actual "Retry threw on first attempt"
```

Repeat `--ac`/`--acceptance-criteria` to build multi-part criteria; values are stored in order joined by `; `. Dependency inputs accept either a bare existing item id or the explicit `id=<id>,kind=<kind>` form, and malformed shorthand such as `related:pm-abcd` fails before it can create a dangling graph edge. New local dependency targets must already exist. Cross-workspace targets must declare `source_kind=external` (canonicalized to `global`); deliberately staged local edges require `--allow-unresolved-deps` and return one structured `dependency_target_unresolved:<id>` warning per missing target. The same validation runs during `update-many --dry-run`, so preview and apply cannot disagree.

Mutation commands (`create`/`update`/`close`/`append`/...) default to an
agent-efficient `id`/`status`/`changed_field_count` envelope. Use
`--no-changed-fields` for the full item echo without the redundant delta array,
or `--full-changed-fields` to restore the legacy complete envelope:

```bash
pm create "Probe item"                       # id + status + changed_field_count
pm --no-changed-fields create "Probe item"   # item echo + changed_field_count
pm --full-changed-fields create "Probe item" # item echo + changed_fields array
pm --id-only create "Probe item"             # output is only id + status
pm create Task "Probe item" --output-format plain   # only the id, for a shell variable
```

For strict JSON consumers, the global `--lean` flag recursively omits null,
undefined, empty-array, and empty-object noise while preserving meaningful
false/zero/empty-string values. On refusals it keeps only the fields that
change the next action: `type`, `code`, `detail`, `exit_code`, `next_steps`,
code-specific `required`/`examples`/`why`, specific recovery
(`suggested_retry`, `missing`, `allowed_values`, `next_best_command`) and
typed evidence such as the holder fields below. The generic requirement, the
`pm --help` examples and the invocation echo (`attempted_command`,
`normalized_args`, `provided_fields`) are dropped, in text as well as JSON,
so a lean refusal is never larger than its default rendering (GH-1610). Text
refusals print a single-line message once, as the headline, and repeat it
under `What happened` only when the headline is a classification.
An `already_claimed_by` refusal carries the holder as typed fields in every
mode: `claimed_by`, `claim_source` (`claim`, `assignment`, or `unknown`
when history is unreadable, silent, or names a different holder) and
`claimed_at` (the latest assignee change, or `null` when the origin is
unknown); text output renders them as `Held by: <holder> (<source> since
<time>)` and caps a very long holder name, which JSON keeps whole.

```bash
pm --json --lean get pm-a1b2
pm --json --lean create --unknown-option
```

Use `pm create --allow-missing-parent --parent <id>` only for deliberate imports or staged backlog reconstruction. Normal `pm create --parent <id>` fails fast when the parent id cannot be resolved.

Use `pm close <duplicate-id> --duplicate-of <canonical-id>` to close duplicates. The command validates the canonical target exists, records `duplicate_of`, auto-fills the close reason as `Duplicate of <canonical-id>` when no reason text was supplied, and fills the resolution/expected/actual closure fields when they were not provided explicitly. The mark belongs to that closure and adds no relationship: reopening the item, or closing it for another reason, removes `duplicate_of`, and `pm update <id> --unset duplicate-of` removes a wrong mark while the item stays closed. The reason and evidence that pm wrote for the mark go with it, so give the real ones in the same command (`--close-reason`, `--resolution`). A schema field of `update` that goes by the name `duplicate-of`, or any that stores `duplicate_of` with `allow_unset: false`, takes precedence over this.

`pm close` accepts short aliases for the common flags: `-m` (`--message`), `-r` (`--reason`), and `-d` (`--duplicate-of`). When `governance.require_close_reason` is enabled and no positional/`--reason` text is given, the close reason is derived from the next-best signal in priority order — explicit reason text, then `--duplicate-of` (`Duplicate of <id>`), then `--resolution` — so a single `pm close <id> --resolution "<summary>"` no longer hard-blocks. The resolution is still written to the item's `resolution` field. `pm update-many --status closed` follows the same rule: with the policy on, a reason or message has to come with the command, or both the preview and the apply are refused with `close_reason_required`. The text pm records for a bulk change without a message (`update-many apply <checkpoint>` or `close-many apply <checkpoint>`) goes to the history only and is never stored as a reason ([pm-zm2q04](../.agents/pm/issues/pm-zm2q04.toon)).

A close clears the item's claim (`assignee` and `claim_principal`). When another principal held that claim, judged by the same holder rule as `pm claim` (`claim_principal`, else the assignee), the close receipt reports it as `released_claim: { previous_assignee, previous_principal }` and adds a `claim_released:<id>:<previous assignee>` warning, which text output prints too. `pm close many` and `pm update many` rows, the SDK's `closeItem`, an update routed to close (`pm update <id> --status closed`), an update to the canceled status and the update and close rows of an item transaction report the same, so the previous holder can learn of the handoff without reading history. A close whose auto-unblock of a dependent is refused after it committed reports it in the refusal's `details.released_claim`; a claim too large to fit beside the dependents to unblock is left out and named by `details.released_claim_omitted: "byte_limit"`. An update to canceled now clears `claim_principal` along with the assignee, as a close does. The claim judged is the one the transition found under its lock, so an assignee the same update sets or unsets, in any spelling, changes nothing about what is reported. A transition by the holder itself reports nothing new ([pm-gh1851](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1851.toon); tracker record excluded from npm).

Closing an item stamps two distinct ISO timestamps: `closed_at` records when the tracker mutation happened, while `completed_at` records when the work actually finished. They initially match, but a delayed close can supply `pm close <id> --completed-at <timestamp>`, and the time can be corrected with `pm update <id> --completed-at <timestamp>`. A custom status with the role `terminal_done` also means that the work was done, so an item that is created in it or moves to it gets `completed_at`, or the time given with `--completed-at`. No other status has one: `--completed-at` is refused for an open or canceled item, and a move from done work to canceled clears it. A schema field that stores `completed_at` follows the same rule, and the refusal names the flag of that field. Reopening clears both fields, and `pm copy` strips both, together with the other evidence of the closure (`close_reason`, `resolution`, `fixed_version`, and `duplicate_of` unless a schema field of the workspace stores something else there). Time-window context, release notes, and changelog bucketing prefer `completed_at`; legacy items disclose their compatibility path by falling back to `closed_at`, then `updated_at` only when neither lifecycle timestamp exists.

`--unset` on `pm create`, `pm update` and `pm update many` clears scalar metadata fields by name. It is repeatable and also accepts a comma-separated list, so `--unset deadline,assignee --unset release` is the same as three separate flags. Each name is validated on its own: an unknown or empty part is refused by name before anything is written, including in `update many` dry runs. Field keys cannot contain commas, so the split is never ambiguous, and `pm schema add-field` refuses comma keys and flags ([pm-gh1633](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1633.toon); repository-only tracker record excluded from npm).

`pm create --blocked-by <id>` and `pm update --blocked-by <id>` keep the scalar `blocked_by` field as the latest/primary blocker for compatibility. When the value resolves to a real item, the command also appends a `blocked_by` dependency edge so `pm deps` and reverse dependency scans see the full blocker graph. Repeating `pm update --blocked-by` with a different blocker preserves the prior blocker edge and appends the new one; repeating the same blocker is deduplicated. `pm update <id> --unset blocked-by` (or `--blocked-by none`) clears the scalar and only the `blocked_by` rows that name its target: a row whose id is the scalar's own text, or the canonical row a `--blocked-by` write derived for a short scalar. An independent prerequisite keeps its own edge and keeps blocking ([pm-4yxzvd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-4yxzvd.toon); tracker record excluded from npm). To retire every `blocked_by` edge, use the explicit kind-wide selector `pm update <id> --dep-remove kind=blocked_by`. An update that removes dependency rows, by any of these flags or by `--clear-deps`/`--replace-deps`, names each removed row in a `dependencies_removed:<item>:<id>/<kind>,...` warning. The scalar keeps a blocker named without the id prefix as written (`--blocked-by 1234`). When one of the dependent's own links names that item in full, both ids have the same prefix and the text could mean no other item in the tracker, it counts as that item, so closing it unblocks the dependent; otherwise the text keeps blocking ([pm-ahymte](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ahymte.toon); repository tracker record, excluded from npm).

Unsupported `pm block` and `pm unblock` invocations return usage errors with
`pm update --help` and these explicit mutation templates
([pm-gh1607](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1607.toon); tracker record excluded from npm):

```bash
pm update <item-id> --blocked-by <blocker-id> --blocked-reason "waiting"
pm update <item-id> --unset blocked-by --unset blocked-reason --unblock-note "ready"
```

Inspect the actual blockers before applying either template. The unblock recipe
clears the scalar blocker, the rows naming it, and stale blocker metadata while
preserving other relationship kinds; independent `blocked_by` edges stay and
are removed with `--dep-remove "id=<id>,kind=blocked_by"` or `--dep-remove kind=blocked_by`. A kind also finds rows that are stored under an older spelling of it, such as `depends_on`. `--unblock-note` alone only records a note.
The help retry and mutation examples preserve an explicit `--pm-path` and
`--no-extensions` from the failed invocation
([pm-lifecycle-example-scope](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-lifecycle-example-scope.toon); tracker record excluded from npm).

When closing a blocker, `pm close` scans reverse `blocked_by` edges and auto-unblocks dependent items only when every resolvable blocker is now terminal. Each unblocked item is updated through the normal audited mutation path, gets an `unblock_note`, and the close result reports compact `auto_unblocked:<id>:resolved_blockers=<ids>` warnings. Items with another active blocker remain blocked. Each dependent is judged again once it is locked: one that another writer gave an open blocker, or moved out of the blocked status, stays as it is and is reported as `auto_unblock_skipped:<id>:unresolved_blockers=<ids>` or `auto_unblock_skipped:<id>:status=<status>`; within an item transaction, another item that took the id of a dependent meanwhile stays as well, as `auto_unblock_skipped:<id>:another_item`, and so does a dependent that another writer opened and blocked again after the row had named it, as `auto_unblock_skipped:<id>:blocked_later` ([pm-knqs5f](../.agents/pm/issues/pm-knqs5f.toon)).

Over MCP, single-item mutations (`pm_create`, `pm_update`, `pm_close`, and
`pm_run` append) default to the same lean result as the CLI: `id`, `status`,
and `changed_field_count`. The MCP transport still wraps that result in
`structuredContent.result`, as required by the protocol. Pass
`fullChangedFields=true` to restore the full item echo and `changed_fields`
delta, or `idOnly=true` for id/status output. Bulk mutations remain compact
row summaries. See tracker item [pm-awe3t6](../.agents/pm/issues/pm-awe3t6.toon).

### Atomic heterogeneous mutation batches

Tracked by [pm-o8z748](../.agents/pm/issues/pm-o8z748.toon) and
[pm-cyn0y6](../.agents/pm/issues/pm-cyn0y6.toon).

`pm item mutate` is the noun-first CLI adapter over the public SDK planner
(`planItemMutationDocument`) and `commitItemMutations` primitive. Pipe either
the legacy non-empty JSON array, a versioned
`{ "schema_version": 1, "mutations": [...] }` document, or JSON Lines (one
record per line), or read any of them from a file with `--from <path>`. Mix
create/update/close/release operations in order. Create rows may declare a
unique `ref` and omit `id`; exact `@ref` values work in target ids, `parent`,
`blockedBy`, and dependency `id` fields. The resolver derives replay-stable ids
before the writer lock and returns a `references` receipt plus an input-ordered
`rows` receipt (`index`, `ref`, `id`, `op`, `upserted`). When `--transaction-id`
is omitted the id is derived from the exact document bytes
(`transaction_id_source: "derived"`), so identical bytes select the same
journal. Replaying a committed import also requires an unchanged resolved plan:

```bash
pm item mutate \
  --transaction-id sync-2026-07-20-001 \
  --stdin-json <<'JSON'
{
  "schema_version": 1,
  "mutations": [
    {"op":"create","ref":"initiative","options":{"title":"Imported initiative","type":"Epic"}},
    {"op":"create","ref":"delivery","options":{"title":"Deliver it","type":"Feature","parent":"@initiative","dep":["id=@initiative,kind=implements"]}},
    {"op":"update","id":"@initiative","options":{"addTags":["synced"]}}
  ]
}
JSON
```

`--from <path>` selects a file and rejects an explicitly supplied `--stdin-json`.
Default stdin input, explicit `--stdin-json` without a file, and `--from -`
remain supported.

Use `--dry-run` to validate and preview without acquiring a writer lock. Reuse
the exact transaction id and deterministic batch after interruption: the SDK
journal resumes pending steps and never duplicates a successfully applied
step. A different plan under a committed or resumable journal refuses with
`transaction_plan_mismatch`; pass a new `--transaction-id` to commit that changed
plan as its own transaction. A fully compensated attempt has nothing left to
resume and may accept a new plan under the same transaction id. Formatting-only
edits change a derived id; pass the original id explicitly to replay them when
the resolved plan is unchanged. `--create-compensation close|delete`,
`--create-conflict adopt|refuse`, `--lock-ttl-seconds`, and `--lock-wait-ms`
expose the transaction safety controls. Each create row's result in the
committed output's `results` map, keyed by outcome key (`<position>-<op>-<target>`,
such as `1-create-alpha`, without the step id's payload fingerprint; the
target is the row id as the document resolves it, with every character outside
`[a-zA-Z0-9._-]` replaced by `_`, so row `#pm-alpha` is keyed
`1-create-_pm-alpha`, while a create row that also declares a `ref` resolves to
its normalized id and row `#pm-alpha` with `ref: "a"` is keyed
`1-create-pm-alpha`), reports a `disposition`
(`applied`, `reapplied`, `recovered` or `adopted`), except in a replay of a
batch committed before dispositions existed, which returns its stored results
unchanged (a resume re-inspects every row, so its create results report what
that call found). The input-ordered `rows` receipt carries no disposition, and
a `--dry-run` preview returns neither `results` nor a disposition;
`--create-conflict` defaults to `adopt`: a create row whose id another item
already holds accepts that item as it is, without applying the row's create
fields to it, and reports `adopted`. `--create-conflict refuse` stops the batch with `transaction_create_conflict`
instead of adopting an existing item this batch did not create (judged by a
marker match on the item's history, which a foreign create copying the step's
marker can imitate until coordinator-only apply attribution lands), and `--dry-run`
previews the same refusal and simulates recovering an interrupted journal under
the recorded `--create-compensation` on its disposable staged copy (the
workspace journal stays interrupted until a commit resumes it or it is
abandoned). A journal records both controls: resuming or
replaying it with other values refuses with `transaction_plan_mismatch`, so
repeat `--create-conflict` and `--create-compensation` with the recorded values.
A journal written before item recovery data was recorded has no controls to
compare and resumes by its step ids, so it gives no such refusal.
The equivalent MCP surface is `pm_mutate`.

Raw mutation `options` use command option types: write `estimatedMinutes: "45"`.
Item documents may instead use numeric `estimated_minutes: 45`. A non-string
raw estimate refuses before journal or item writes with
`mutation_option_value_invalid` (exit 2), identifying the row and option.
Corrupt durable journals, including a wrong stored schema version or transaction
identity, refuse with `transaction_journal_invalid`; preserve
the journal and inspect or restore verified state before retrying. Changing the
transaction id does not safely recover unknown previously applied work.

#### Bulk creation (`pm create many` route)

Tracked by [pm-gh1456](../.agents/pm/features/pm-gh1456.toon). `pm create many`
is not a command; it refuses with `bulk_create_route` and points here. A record
without `op` is a create document that uses the same field names as
`pm create` flags or their JSON equivalents (`title`, `type`, `description`,
`body`, `tags`, `parent`, `priority`, declared custom fields, ...); a create
row may also carry that document under `item` instead of `options`. Records
without `ref` or `id` receive `row-<n>` aliases so the receipt and `@row-<n>`
references stay addressable. One process, one workspace transaction: every
record is created or none.

```bash
cat > items.jsonl <<'JSONL'
{"title":"Imported A","type":"Task","external_id":"ext-1","tags":["import"]}
{"ref":"b","title":"Imported B","type":"Feature","external_id":"ext-2","parent":"@row-1"}
JSONL
pm item mutate --from items.jsonl --dry-run --json   # validate, derived transaction id
pm item mutate --from items.jsonl --json             # commit; re-running replays (recovered: true)
```

`--upsert-key <field>` makes a re-run safe for changed data: a create record
whose field value matches exactly one existing item (core field such as
`title`, or a declared custom field such as `external_id`) becomes an update
of that item and is reported with `upserted: true`. Matching and lock-held
guards use the field's stored metadata key; core option names such as
`acceptanceCriteria`, declared field keys and their SDK option targets
(for example `externalId`) resolve to that
same stored key. The record keeps its
`ref` in the receipt, and later records may still address it as `@ref`, which
then resolves to the matched item. A record missing the key, two records
sharing a key value, or a key value matching several existing items refuses
before any write (`upsert_key_missing`, `upsert_key_duplicate`,
`upsert_key_ambiguous`). Matching happens before the writer lock, so every
record that matched nothing carries its key into the commit, which re-checks
it under the lock: when another writer created an item with that key value
after planning, the transaction refuses with `upsert_key_conflict` before any
write, and a re-run plans the record as an update of that item. A record that
did match is committed as an update that re-reads the key under the lock and
refuses with `upsert_match_changed` when the key was changed or removed after
planning. Either refusal rolls the attempt back completely, and a rolled-back
attempt leaves its derived transaction id reusable, so re-running the same
document simply starts a fresh attempt from the current key values.

```bash
printf '%s\n' '{"title":"Imported A (renamed)","type":"Task","external_id":"ext-1"}' \
  | pm item mutate --upsert-key external_id --json
```

Over MCP, `pm_mutate` accepts the same document rows as `{ref?, item: {...}}`
entries, `upsertKey`, and an optional `transactionId`.

`pm item complete` composes evidence, governed closure, and claim release into
one compensating SDK transaction. It accepts the normal repeatable evidence
flags and can preview the exact ordered mutations before writing:

```bash
pm item complete pm-a1b2 "Implemented and verified" \
  --transaction-id complete-pm-a1b2-v1 \
  --file path=src/index.ts,scope=project,note=implementation \
  --doc path=docs/SDK.md,scope=project,note=contract \
  --test command="pnpm test",scope=project,timeout_seconds=240 \
  --comment "Evidence: full verification passed" \
  --validate-close warn
```

If any phase fails, the SDK restores the evidence, lifecycle, and prior claim.
Reusing the exact transaction id and payload returns the committed result;
changing a replayed payload fails against the journal plan fingerprint.
`--lock-ttl-seconds` and `--lock-wait-ms` tune the same workspace transaction
controls exposed by `pm item mutate` for slow or contended trackers.

## Focus (session default parent)

`pm focus` sets a session "focused" item so subsequent `pm create` calls default their `--parent` to it — project management is context management, and focus keeps new work attached to the active parent without restating `--parent` every time.

```bash
pm focus pm-epic1     # focus an item (validates it exists)
pm focus              # show the current focus (or a no-focus hint)
pm focus --clear      # clear focus; new items stop inheriting a parent
```

Behavior and guarantees:

- Focus is **session-local**: it is stored in `.agents/pm/runtime/session.json`, which is gitignored, so it never affects teammates or the tracker's git history.
- When a focus is set and `pm create` or `pm plan create` is run **without** `--parent`, the new item inherits the focused item as its parent. With `--full-changed-fields`, `pm create` reports `"parent_source": "focus"`; `pm plan create` exposes the effective parent as `plan.parent`.
- `--no-inherit-focus` or `--parent none` suppresses inheritance (`pm create` also accepts `--unset parent`). SDK and MCP creates, including plans, default to ignoring saved focus and opt in with `inheritFocus: true` ([pm-gh1577](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1577.toon); this tracker record is repository-only and excluded from npm).
- An explicit `--parent` always overrides focus, including `--parent none` (create with no parent). An explicit but unresolvable focused parent produces the same missing-parent error/warning as an explicit stale `--parent` (it flows through the same `validation.parent_reference` policy).
- `pm focus <id>` validates the item exists and fails fast with a not-found error otherwise. `pm focus --clear <id>` is a usage error (choose either set or clear).

Over MCP the equivalent tool is `pm_focus` (`id` to set, `clear=true` to clear, neither to show current focus).

Tracker references: [pm-72xf](../.agents/pm/features/pm-72xf.toon).

## Templates

After `pm package install templates --project`, `pm templates` lists both saved templates and built-in starters:

```bash
pm templates
pm templates show bug
pm create --template bug --title "Fix search regression"
```

Built-ins are `bug`, `feature`, `spike`, and `chore`. A saved template with the same name overrides the built-in.
Template-defined custom type options accept string, number, and boolean defaults and pass through the same schema validation as explicit `--type-option` values. Explicit `--type-option` values take precedence over defaults for the same key.

Explicit create options take precedence over template defaults field by field, in both directions: an explicit `--unset` or `--defer` drops the template's value for that field, and an explicit value or `--defer` drops that field from the template's own `unset` list (a `--defer` only the clear of the stored field it defers, so a schema field that reads `--deadline` but stores `parent` keeps the template's `unset: ["parent"]`; a value the selected type takes as a custom type option writes no field either, so a clear only such a value overrode stays), so `--deadline 2026-12-31` works with a template that clears the deadline ([pm-t4m959](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-t4m959.toon)). One gap remains for schema fields with several option names: a template value stored under one name (`acmeRef`) is still read before your value under another (`--source-id`), and an `--unset` of the field leaves a template value under its flag's name, so create refuses that conflict ([pm-me59e6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-me59e6.toon)). A schema field counts under every name its value arrives under (its key, flag and aliases), so `--source-id S-1` overrides a template's clear of the field whose flag it is, and a value through a schema field that stores a built-in field, such as `--due-on` for `deadline`, overrides the template's clear of that field. A value for a stored field settles every template clear of it together, so a template that clears both `deadline` and a `due_on` field storing it keeps neither clear once you pass `--deadline`. An `--unset` entry that names a built-in field, such as `severity`, reaches only that field, never a schema field that shares its key. A template that also holds its own value for the cleared field, under another of its names or through a schema field that stores it, keeps its clear, so create refuses the conflict instead of storing the template's value over yours. An explicit `--unset` or `--defer` list replaces the template's list as a whole. The author is an exception: it identifies who runs the command, so a stated author (`--author`, or an SDK or MCP request's own `author`) never overrides a template's clear of `author`, and create refuses that combination as before. An SDK client's default author is not stated by the request: it attributes the write in history, and a template's clear of the author stands, so the item is created without one ([pm-u3f7di](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-u3f7di.toon)). A strict refusal while the selected template clears an author the type requires, or one an enforced workflow policy may require, therefore offers no retry (no value, deferral or progressive mode, for any field it names), because the author stays cleared in every retry. The policy check reads every enforced policy the retry could match, for the status the options the refusal names could give it, so it errs toward withholding: a narrower policy's subject (tags, say, or a status the caller has yet to choose) may admit a retry the refusal withholds. It says to correct the template or create without it. A progressive create with that template creates the item without an author only when the requirement is strict mode's alone: an enforced policy, or a schema field every stored item must hold, still refuses it in progressive mode. The same holds for a strict refusal of any other missing option. A template that conflicts with itself (its `unset` clears an option it also sets) is refused for that conflict first, naming the template. When nothing requires the author, the refusal offers its usual routes, because they complete without one.

Tracker reference: [pm-l6rz](../.agents/pm/issues/pm-l6rz.toon).

Use `pm close <id> "<reason>"` instead of `pm update --status closed`.
An update that still names the close status routes through `pm close` and
reports `auto_routed_from_update_to_close`. Its other fields and the closure
are one write with one `close` history entry, so whatever refuses the closure
(ownership, missing evidence, a workflow policy, an extension guard) leaves the
item and its history as they were. Policies and guards judge the other fields as
an update of the item in the status it had, and then the closure
([pm-9u18ud](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9u18ud.toon)).

An item that ended another way, such as a canceled one, is closed like an open
one: no `--force`, and the ownership, reason and evidence rules apply. The
reason and completion time of the cancellation are dropped, so they never stand
as evidence of the closure; pass the closure's own. An item in a custom done
status keeps its completion time, because the work was done then. Resolution and
result texts stay. `pm close many` still skips every item that already ended, unless forced
([pm-gh1904](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1904.toon)).

When the item is already closed
with the same reason (and the same `--completed-at`, if given), the update is
not a transition: it keeps `closed_at`, writes no closure history, and reports
`terminal_state_unchanged` instead, even with `--force` (GH-1628). Any other
requested fields take the ordinary update path: `updated_at` moves and a
history entry is written only when one of them changes a stored value, so a
request whose every field already matches leaves the item untouched. A
different reason is a repeat closure, which is refused with
`terminal_state_conflict` unless `--force` is given. To correct the reason or
the completion time of a closed item, repeat the update without `--status`. A
blank reason while `governance.require_close_reason` is enabled goes to the close
route, which refuses it exactly as it would on an open item. If another writer
reopens the item before the other fields are written, the update closes it with
those fields as usual.

## Lifecycle Aliases

Lifecycle composition flags combine claim, status, and close operations:

```bash
pm claim <id> --start                       # claim + move to the configured in-progress status
pm claim --next --start                     # select the next available item, then claim and start it in one locked write
pm release <id> --pause                     # move to the configured open status + release claim
pm close <id> "<reason>" --release-assignment # close with evidence + release assignment
```

For lifecycle ownership commands, `--assignee <agent>` is accepted as an alias
for `--author <agent>` on `claim`, `release`, `start-task`, `pause-task`, and
`close-task`. Use `pm update --assignee <person>` when changing item metadata
rather than active work ownership.

The old task spellings remain hidden compatibility aliases. See [Lifecycle Commands and Ownership](LIFECYCLE_COMMANDS.md) for migration, typed SDK receipts, MCP controls, and partial-failure semantics.

Tracker references: [pm-eq4x](../.agents/pm/tasks/pm-eq4x.toon), [pm-ik19](../.agents/pm/tasks/pm-ik19.toon), [pm-qfte](../.agents/pm/tasks/pm-qfte.toon), [pm-98cz](../.agents/pm/features/pm-98cz.toon).

After `pm create` of a workable item type, the result includes a non-binding `next_transition` hint (`pm claim <id> --start` → `in_progress`) when the workflow defines a distinct in-progress status. This nudges agents to move work through `in_progress` instead of jumping straight from `open` to `closed`. Scheduling/reference types (Event, Meeting, Reminder, Milestone, Decision) never receive the hint. (GH-216)

## Scheduling Shortcuts

Low-friction creation for the scheduling item types so time-based tracking feels native. Each command translates friendly time flags into the canonical `--event`/`--reminder` fields and delegates to `pm create` (parent/focus inheritance, governance, and validation all still apply). The `lightweight` schedule preset is applied so progressive scheduling fields are not demanded up front. (GH-217)

```bash
pm meet "Sprint Planning" --start +1h --duration 1h          # Meeting (start defaults to now, duration to 1h)
pm event "Release v2" --start 2026-07-01T10:00:00Z --duration 2h --location "Room A"
pm remind "Review PR" --at +2d                               # Reminder (--at defaults to +1d, text defaults to the title)
```

- `--start`/`--at`/`--end` accept ISO timestamps, `now`, or relative tokens (`+1h`, `+2d`, `+2w`, `+6m`).
- `pm meet`/`pm event` take `--start`, `--duration` (or `--end`), `--location`, `--timezone`, and `--all-day`; passing `--end` overrides `--duration`.
- `--duration` accepts relative units (`h` hours, `d` days, `w` weeks, `m` months) plus sub-hour forms (`30min`, `PT30M`). Bare `m` remains months for backward compatibility (`45m` = 45 months).
- `pm remind` takes `--at` and `--text` (text defaults to the title).
- Common create flags also apply: `--parent`, `--allow-missing-parent`, `--tags`, `--priority`, `--body`, `--description`, `--author`, `--message`.

## Ownership

```bash
pm claim <id>
pm claim --next
pm release <id>
```

`claim` is the normal start signal. `--assignee` is an ownership alias for
`--author` on claim/release flows, not a metadata update. Use `--force` only when
explicitly overriding terminal-state or lock conflicts.

After the ownership write commits, `claim` and `release` update the local
session attribution that names the agent's active work. That update never turns
a committed write into a failure ([GH-1706](https://github.com/unbraind/pm-cli/issues/1706)):
when it cannot run, the command still exits 0 and reports
`claim_semantic_attribution_unrecorded` or
`release_semantic_attribution_unrecorded` with a suggestion naming the refusal
code. The `session-state` lease is reclaimed once it is past its TTL. A stale
item lock under `governance.force_required_for_stale_lock` is refused before
any write with `stale_lock_requires_override`, whose `details.lock_path` names
the tracker-relative lock file and whose next step is `pm gc --scope locks`, scoped with `--pm-path` when the lock
belongs to a tracker other than the one the working directory resolves to.

Starting work respects declared blockers
([pm-urzubi](../.agents/pm/issues/pm-urzubi.toon)). `pm update <id> --status
in_progress`, `pm claim <id> --start`, `pm claim --next --start` and the
`start-task` action refuse with `start_blocked_by_open_dependency` (exit 4)
when the item moves into the start status while a `blocked_by` target is still
open. `pm claim --next --start` skips a ranked candidate refused this way (its
blocker opened after ranking, and nothing is written to it), claims the next
eligible candidate, and lists the skipped ids in `start_refused`. When the walk
is exhausted, the `no_available_next_item` refusal (or the `--if-available`
empty result) carries them too. An item already in that status is not
rechecked for its holder, so `claim --start` on it succeeds; for anyone else who
takes it, it is. The check runs before any write: the
explicit `claim <id> --start` judges it under the claim's item lock, and its
status update judges again under its own lock. When the first check refuses,
nothing is written. When a blocker opens between the two writes, the start
refuses and, if it took the item from no owner, releases that claim. The release
is fenced by assignee and claim principal, so another principal's takeover is
never cleared; principal is pm's unit of ownership, so a concurrent reclaim by
the same principal is indistinguishable from the original claim. If the item already had an owner, or that
release cannot run, the claim stays and the refusal's `why` reports the partial
completion. The
refusal lists the open blockers in `details.open_blockers` and suggests the
exact `pm update` that drops the edge. When no single command can do that
safely (a row naming the blocker that clearing the scalar keeps, such as a
hand-added prefixed row beside a short scalar, or a legacy row's short id, alias
kind or external locator that would not match a removal selector; see
[pm-4yxzvd](../.agents/pm/issues/pm-4yxzvd.toon)), it suggests inspecting the
item instead. The check uses the effective start status, including the
registered `in_progress` fallback when the workflow names `open`. Where a
workflow starts work without a change of the status, `pm claim --start` checks
when it gives the item to someone who did not hold it; a plain edit to the same
status starts nothing ([pm-vb3w27](../.agents/pm/issues/pm-vb3w27.toon)).
A terminal blocker never blocks, and an update that removes the blocker in the
same call is admitted. `--force` starts anyway and records
`start_blocker_override:<id>:<blockers>`. `governance.start_blocker_enforcement`
selects `strict` (default), `warn` (start and record
`start_with_open_blockers:<id>:<blockers>`), or `off`. A blocker whose record
cannot be judged (an invalid or non-UTF-8 document, an unsupported item format,
or an ambiguous or conflicting identity) refuses under `strict` with that typed
error. `warn` and `--force` still admit the start and record
`start_blocker_unverifiable:<id>:<code>`. Filesystem failures and merge-conflict
markers always propagate.

### Expected revisions (`--expect-hash`)

Read-decide-write agents guard a write with the revision they decided on
([pm-gh1576](../.agents/pm/features/pm-gh1576.toon)). `pm get <id> --json`
reports `item_hash`. The global `--expect-hash <item_hash>` flag makes every
locked write the command makes to that item refuse with `item_revision_conflict`
(exit 4) if the item changed since:

```bash
H=$(pm get pm-a1b2 --json | jq -r .item_hash)
pm close pm-a1b2 "Delivered by PR 1" --expect-hash "$H"
H1=$(pm get pm-a1b2 --json | jq -r .item_hash)
H2=$(pm get pm-c3d4 --json | jq -r .item_hash)
pm update-many --ids pm-a1b2,pm-c3d4 --priority 1 \
  --expect-hash "pm-a1b2=$H1" --expect-hash "pm-c3d4=$H2"
```

A bare hash binds to the command's `<id>` argument (for `plan`, the id after
the subcommand; `plan create` has none). `<id>=<item_hash>`
(repeatable or comma-separated) names targets explicitly and is required for
commands without one item argument. The refusal reports `expected_revision`,
`current_revision`, and `details.changes_since` (the newest 10 history entries
since the declared revision, with their top-level `fields`). Its `required`,
`examples` and `nextSteps` are read-only re-reads (`get` and `history`) rendered
for the refused invocation
([pm-gh1677](../.agents/pm/issues/pm-gh1677.toon)): they keep its tracker
selection (`--pm-path`/`--path`, or `PM_PATH` when that tracker is not the cwd
default), `--no-extensions` and output encoding, so replaying them reads the
refused item and its history from the same tracker. Those reads are live, not
pinned to `current_revision`: a write after the refusal shows up in them, so
decide against the `item_hash` they report. The guard never retries the write
or replaces the expected hash itself. The refused write
is suppressed; writes the same command already committed (for example the
claim of a composed `claim --start`) stay durable, and the message then says
so ("Earlier writes by this same invocation already committed"). Read commands
refuse the flag with `expect_hash_requires_mutation`, and so do native commands
that write no existing item: `create` and `copy` (new items only), `config`,
`gc`, `profile` and the other settings, cache and workspace writers. The
package roots (`package`, `extension`) and every install or upgrade spelling
(`install`, `upgrade`, `package install`, `extension install`, `package
upgrade`) keep it, because the package code they run may write existing items
and only the handler knows. `package migrate`, which runs package migrations,
keeps it too. The read-only package subcommands (`package catalog`, `package
explore`, ...) refuse it, and an SDK alias such as `package-catalog` is judged
by its own name. `schema`
admits it only for `rename-field`, `rename-type`, `remap-status` and
`policy-approve`, which write existing items; its other subcommands refuse it.
A schema verb names its item as `name`, not `id`, so pass the guard as
`<id>=<item_hash>` there; a bare hash is refused with
`expect_hash_target_required`. Extension and
package-owned commands keep it, because only their handlers know whether they
write. An empty value (such as an unset `$H`)
refuses with `expect_hash_invalid` instead of running unguarded. Bulk
`update-many`/`close-many` fail only stale rows, forward and `--rollback` alike, each
carrying `error_code`, `expected_revision`, `current_revision` and
`details.changes_since`. When `close` auto-unblocks a guarded dependent whose revision
moved, the close stays committed and the command refuses with that dependent's
`item_revision_conflict` once the fan-out finishes. `side_effects` names every
write that committed first: the close and each dependent already unblocked. Do
not retry the close; it is already terminal. `required` and `nextSteps` name
only the remaining step for each refused guarded dependent
(`details.pending_unblock`): re-read it, confirm every blocker it declares is
resolved, then run the scoped unblock `nextSteps` lists (`pm update <dependent>
--status <open-status> --unset blocked_by --unset blocked_reason --expect-hash
<dependent>=<item_hash>`, carrying the configured open status and tracker
scope). `--unset blocked_by` removes only the scalar and the rows naming its
target, so edges to the other resolved blockers stay as resolved history and a
blocker a concurrent change added keeps its edge; skipping the check can still
reopen a still-blocked item, which validate then reports.
Dependents whose unblock failed for another reason are in
`details.auto_unblock_failed` with that reason; fix the cause first. Each list
names at most 10 ids and counts the rest in `*_omitted`, keeping the details
within the error-details size limit. When ids were omitted, or the steps exceed
the 20-step cap (ten conflicts plus one other failure make 21), the last step
lists every item in a blocked-role status (`pm list --status <blocked-statuses>
--fields id,title,blocked_by,dependencies`, over the statuses the fan-out drew
from), so a dependent whose step was cut is still found; it returns 200 rows per
page, so follow `--after <next_cursor>` while `has_more: true`. `close-many` reports such a row as `closed` (`update-many` closing
through `--status`, as `updated`), with the dependent's conflict under
`dependent_revision_conflict`. A guarded `restore` refuses to recover
over a live file that cannot be read as a document; an unguarded restore still
recovers it. `deps` only reads, so it refuses the flag. History maintenance
(`history-redact`, `history-repair` including `--salvage-tail`, `history-compact`)
is checked under the stream lock. Its bulk forms (`history-compact --ids`,
`history-repair --all`) carry the same typed conflict fields on refused rows. An
item file whose embedded id differs from its physical file name (even by case on a
case-sensitive filesystem) binds no revision: reading or declaring one refuses with
`item_identity_conflict` until the identity is repaired. `validate --auto-fix`/`--prune-missing` refuses typed once every fix
was attempted. When an extension parser or preflight override rewrites the
invocation's tracker or arguments, a guarded invocation refuses with
`expect_hash_invocation_rewritten`, since which item it writes cannot be proved.
The same refusal covers a parser pass during final dispatch, which must also keep
the guard admissible (adding `--background` late refuses with
`expect_hash_background_unsupported`). Inventory commands
(`package inventory`, `extension inventory`) never write items, so they validate
the flag and then refuse with `expect_hash_requires_mutation`. An item the command never wrote produces the
warning `expect_hash_unchecked:<id>:no_locked_write_reached_this_item`. MCP
tools accept the same tokens as `expectHash`; the SDK exposes
`withExpectedItemRevisions` (see [SDK](SDK.md#expected-item-revisions)).

## Logs

```bash
pm comments <id> "Implemented command parsing fix."
pm comments <id> "Implemented command parsing fix." --author agent-a --if-absent
printf '%s\n' '## Verification summary' '- Linux pass' '- macOS pass' | pm comments <id> --stdin
pm comments <id> --file docs/release-evidence.md
pm comments <id> --edit 2 "Corrected: the regression was in the parser, not the renderer."
pm comments <id> --delete 3
pm comments <id> --edit 263 --expect-at 2026-11-06T06:02:01.768Z "Corrected the newest comment."
pm notes <id> --add "Keep renderer changes isolated to TOON output." --if-absent
pm learnings <id> --add "Use runtime contracts instead of duplicating flag lists." --if-absent
```

Use comments for progress and evidence, notes for implementation context, and learnings for durable future guidance. All three accept `--text` as a hidden compatibility alias for canonical `--add`; comments also retain `--body`/`--comment`, and notes retain `--note`. Choose exactly one input source (`[text]`, an add alias, `--stdin`, or `--file`) per invocation. Conflicting alias values fail before mutation. An add alias that took an option as its value (`pm comments <id> --add --file note.md`) refuses with `annotation_flag_like_value` before any source conflict is reported: the refusal names the option's own form (`--file <path>` or `--stdin` works without `--add`) and, when dropping `--add` leaves exactly one source, `recovery.suggested_retry_args` holds your command without it. Use `--add text=--file` for literal dash-leading text. For retrying agents, `--if-absent` makes any annotation append idempotent by the resolved author plus exact normalized stored text: the first call returns `changed: true` and `mutation_receipt.changed_count: 1`; an exact retry returns `changed: false`, the existing entry position, and `changed_count: 0` without writing item or history state. Different authors remain distinct, and omitting `--if-absent` deliberately preserves duplicate-appending compatibility. The flag is append-only and is rejected for list, edit, and delete operations. To clean up obsolete orchestration notes, `--edit <index>` rewrites the comment at a 1-based index and `--delete <index>` removes it; both record history and honor ownership rules.

Reading annotations (tracked by [pm-8s53lj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8s53lj.toon) and [pm-hka7ep](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-hka7ep.toon); tracker records excluded from npm): rows stay in stored order, oldest first. Every row leads with `index`, its absolute 1-based position in the stored collection, so the index a row reports is the one `--edit` and `--delete` accept on any page, limit or `pm notes` event filter. When a bare `pm comments`, `pm notes` or `pm learnings` read must be bounded by its output budget, it keeps the newest entries, the same tail `--limit <n>` and `--output-limit <n>` select, so `.comments[-1]` is always the newest comment. The page then carries `count` (rows delivered) beside `total_count` (entries stored), and `next_cursor` continues backwards: `--output-cursor <cursor>` returns the next older page until no older rows remain. A page's `count` is not an entry address. To check that an index still holds an entry with the timestamp you read, pass that row's `created_at` as `--expect-at <ts>` with `--edit` or `--delete` (MCP and SDK: `expectAt`). An entry at that index with a different `created_at` is refused with exit 4 and `annotation_entry_mismatch` before anything is written. On that refusal, `details.matching_indexes` lists every index whose entry has the expected `created_at`. The flag is refused without `--edit` or `--delete` (`annotation_expectation_without_target`). Without `--expect-at`, `--edit <index>` and `--delete <index>` behave as before and address the absolute index unguarded. `created_at` is a timestamp, not a unique identity: entries imported or written in the same millisecond can share one, and when such entries shift, the guard accepts any entry with that timestamp at the index without a refusal. A stable per-entry identity is owned by [pm-gh1381](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-gh1381.toon) (tracker record excluded from npm).

## Linked Artifacts

```bash
pm files <id> --add path=src/cli/main.ts,note="command wiring"
pm files <id> --add src/cli/main.ts --note "command wiring"
pm files <id> --add-glob "src/cli/**/*.ts"
pm docs <id> --add path=docs/COMMANDS.md,note="public command docs"
pm docs <id> --add docs/COMMANDS.md --note "public command docs"
pm deps <id> --format tree
pm deps <id> --format context --direction both --kind blocked_by,parent --token-budget 800
```

Linked files and docs keep reviews reproducible. `deps` is read-only and projects item relationships. Tree and graph formats are bounded by depth, node, edge, and estimated-token budgets (safe defaults: depth 32, 200 nodes, 400 edges, 16,000 tokens); pass `--max-depth`, `--node-limit`, `--edge-limit`, or `--token-budget` to tighten them. A bounded result carries deterministic `truncation.reasons`, effective limits, full unique-node/edge totals, and omitted counts. The estimate is calculated from the emitted JSON or TOON representation, including its accounting envelope. `--format context` returns one bounded, explainable relationship packet: a counts-first summary, per-node `role`/`via`/`reasons`, root evidence pointers, enumerated `missing_references` with active-versus-legacy classification, `meta.completeness`, exact rendered `meta.usedTokens`, and cursor continuation; `--direction`, repeatable or comma-separated `--kind`, and `--cursor` further control that traversal (see [Relationship Graph](RELATIONSHIP_GRAPH.md)). `--edge-limit` caps both returned graph edges and enumerated `missing_references`; `missing_reference_count` retains the total when rows are omitted. The standalone `--note <text>` flag annotates every link added by `--add`/`--add-glob` in the same invocation (a per-entry embedded `note=` wins); `--note` without an add is a usage error. An add on a link already stored with a different note is refused with `linked_artifact_note_conflict` (exit 4, nothing written), so another agent's rationale is never overwritten silently ([GH-1716](https://github.com/unbraind/pm-cli/issues/1716)); `details.conflicts` lists each stored and requested note, and the next steps replay the write with `--note-conflict append` (joins the notes with `; `) or `--note-conflict replace` (the earlier overwrite). An identical or note-less repeat stays a no-op. Entries of one write apply in order under the same rule, so two different notes for one link in a single write are refused (`source: "this_write"`) unless `--note-conflict` says how they combine, and replaying a write that succeeded saves nothing new. Link identity uses the stored path form, in which backslashes become slashes.

`--add-glob` expands a file glob from the invocation directory with a built-in, bounded matcher ([pm-gh1748](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1748.toon); tracker record excluded from npm). The package has no runtime glob dependency, so its production dependency graph carries no glob compiler. The matcher compiles the pattern to an automaton and prunes each directory as soon as its path can no longer match, so expansion time is linear in the walked path text and no pattern can backtrack.

- Syntax:
  - `*`, `?`, and `**` as a whole segment (zero or more directories).
  - Bracket expressions with ranges, `!` or `^` negation and POSIX classes such as `[[:digit:]]`. A bracket expression also matches its own literal text, so `app/[slug]/*.tsx` reaches a `[slug]` directory.
  - `{a,b}` alternation and `{1..3}` or `{a..c}` ranges.
  - The `@(…)`, `?(…)`, `*(…)` and `+(…)` extglobs.
  - Backslash escapes.
- Matching:
  - Matching is case-sensitive.
  - Every pattern matches dot files.
  - Only files are linked. A literal directory never expands.
  - Symbolic links are followed. A link to a directory already on the current walk path is not re-entered, so link cycles terminate. A dangling link matches nothing.
  - A leading `./` and trailing `/` are ignored. A leading `../` is kept in the linked path.
  - An absolute pattern links absolute paths.
- Limits and refusals:
  - Negation (a leading `!` or `!(…)`) is refused with a usage error, because a link list cannot express "everything except". List the patterns to link instead.
  - A pattern longer than 4,096 characters, nested more than 32 levels deep, with a range of more than 1,000 values, or compiling to more than 50,000 automaton states matches nothing.
- Compatibility:
  - Results are identical to the previous tinyglobby expansion on the parity fixture in `tests/unit/core/fs/file-glob.spec.ts`.
  - The pattern is first normalized lexically, as before: `a/./b`, `a/*/../b` and `a//b` become `a/b`.
  - A `**/` inside an extglob alternative at a segment start is still a globstar.
  - The known differences are:
    - A symbolic-link cycle was followed once before; it is not re-entered now.
    - Stepped ranges such as `{1..9..2}` are now literal text.
    - An escaped leading `\!` now matches a literal `!`.
    - A `**` that ends a brace alternative (`{src,**}`) now spans every directory level.
    - `x/**` matches only paths under `x`. The previous expansion sometimes also returned a file named `x` itself (for `a.ts/**`, though not for `*/**`).
    - Parentheses that do not form an extglob are literal characters, so a Next.js route group such as `app/(marketing)/**/*.tsx` matches that directory. Inside an extglob, parentheses must balance, and a `|` inside such a literal group never splits the extglob (`@((a|b)|c).ts` matches `(a|b).ts` and `c.ts`). The previous expansion compiled bare parentheses to a regex group, which matched `app/marketing/` instead.
    - A brace or extglob now matches exactly the union of its expansions, except that stars on either side of a construct boundary never join into a globstar: `{*,x}*` is a star followed by a star, as before. A `**/` after an alternative that ends in `/` therefore spans zero or more directories: `@(core/|sdk/)**/*.ts` equals `core/**/*.ts` plus `sdk/**/*.ts`. A `**` that ends an alternative after `/` spans directories too: `@(core/**|sdk/**)` equals `core/**` plus `sdk/**`. Text after a construct belongs to every alternative. `{a,**}/x` is `a/x` plus `**/x`, so `x` at the top level matches. `{**,x}.ts` is `**.ts` plus `x.ts`, so that `**` is a single star. A `**` is decided by everything that can follow it, including a construct that can be empty: `{src/**,docs/**}{,.bak}` keeps both globstars recursive and adds `src/*.bak` and `docs/*.bak`.
    - The previous expansion was inconsistent here. It required at least one directory after an extglob and lost matches after a brace. It also treated a trailing `**` as a single star in an extglob with several alternatives, yet not in one with a single alternative. Results are now always a superset of the previous ones. A deterministic property test over 400 random patterns checks that nothing the previous expansion matched is lost.
    - A `**` written next to anything other than `/` or the pattern edge (`**c`, `a**`, `**?(x)`) is a single star. picomatch 4.0.7 sometimes spanned directories there; upstream picomatch has since made it a single star too.

A `files`, `docs` or `test` write (`--add`, `--add-json`, `--add-glob`, `--remove`, `--remove-index`, `--migrate`, or a linked-test `--update`/`--update-index` edit) returns only the entries it added or rewrote, so its reply no longer grows with the stored list ([pm-gh1700](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1700.toon); tracker record excluded from npm). `count` is the number of entries returned and `total_count` the number stored. `mutation_receipt` reports `changed_count`, `removed_count` and `full_history_included`, and `omission_receipt` names the `full_history` selector when stored entries were withheld, exactly as for comments. For `files` and `docs` adds, `mutation_receipt.link_outcomes` reports each requested link as `added`, `note_added`, `note_replaced`, `note_appended` or `unchanged`. A retried identical add, or an `--add-glob` that matches nothing, returns no entries and `changed_count: 0`; the receipt reports entries as storage saved them (normalized paths included). Pass `--full-history` (SDK `fullHistory`, MCP `full`) to receive the whole collection after a write. The implicit post-write path check validates the returned links; `--validate-paths` validates every stored path. `failure_categories` appears only when `pm test` ran linked tests.

Each `--add`, `--add-glob`, `--remove` and `--migrate` occurrence takes exactly one value, so an item id written after the flag (`pm files --add a.ts <id>`) stays unambiguous. Several values after one occurrence (`pm files <id> --add a.ts b.ts c.ts`, or an unquoted shell glob) are refused with `linked_resource_value_list` (exit 2, nothing written) ([pm-gh1791](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1791.toon); tracker record excluded from npm). The first line names the repeat-flag fix, and `recovery.suggested_retry_args` gives the exact command with one flag per value. An invocation that reads stdin (a `-` value, an inline `--flag=-`, or a `--stdin` flag) or carries URL credentials gets no executable retry, because a copied command would read the terminal instead of the piped input, or run with redacted credentials; the guidance asks for one flag per value with the same input piped again, or with the credentials restored. Tokens are read with the command's own Commander options, including the global options the program declares, so `pm files --json <id> --add a b` and `pm item files --add a.ts <id> --remove b.ts c.ts` (the first operand is the id, as Commander assigns it) get the same retry while `pm files <id> --output-limit --add a b`, where Commander takes `--add` as the limit, does not; a required option followed by an option-like token, or a subcommand operand (`pm files --note N discover …`), gets no value-list recovery, because Commander's own parse order decides those. The copyable command is offered only when it is the exact argv: a value holding a control character (text output replaces it), or one that needs cmd.exe quoting under `PM_COMMAND_SHELL=cmd` or anywhere on Windows (cmd.exe drops line breaks, and npm's `pm.cmd` hands any shell's arguments to cmd.exe, which re-parses quoted metacharacters), leaves only `suggested_retry_args`. `--measure` gets no value-list retry, because its attribute grammar is coalesced by the bootstrap. An executable retry is offered only for plain values (no whitespace, comma, `=`, `:` or backtick, and for `pm docs` no Markdown link punctuation `[]()`) that the flag's own parser accepts. A structured value (`path=…`, `path:…`, `pattern:…`, a doc label before a URL) may be one argument the shell split (`--add path:a.ts,note:fix the bug`), so the refusal asks for quoting and gives no executable retry. `pm test` gives the same retry only when the linked-test parser admits every value as a complete entry (a structured `--add` entry with a command, a `command=` or `path=` selector for `--remove`, a JSON entry for `--add-json`, a positive position for `--remove-index`); an unquoted command split by the shell keeps `linked_test_value_not_quoted`.

When note prose in an `--add` entry is misread as a new key (`note=see, host:port` opens a key `host` after the comma), the refusal is `linked_artifact_note_key_misread`. It names the segment and key in the message and in `details` (`misread_segment`, `misread_key`, `note`, the underlying `cause`), and `recovery.suggested_retry_args` replays the whole invocation (every entry, `--add-glob`, `--remove`, `--migrate` and control) with that entry's note quoted as `note="…"`, so its commas stay prose; passing the prose through the standalone `--note` flag in a single-entry call works too ([pm-pwqiao](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pwqiao.toon); tracker record excluded from npm). Every other refusal, including a typo key with no note, keeps its own message.

Structured key/value forms reject unrecognized keys with an `Allowed keys: …` error (matching `test --add`), so a typoed key (`lable=` instead of `label=`) fails fast instead of being silently dropped: `--add`/`--file`/`--doc` accept `path,scope,note`; `--add-glob` accepts `pattern,glob,path,scope,note`; `--remove` accepts `path`; `--migrate` accepts `from,to`; create/update `--dep` accepts `id,kind,type,author,created_at,source_kind`; `--reminder` accepts `at,date,text,title`; `--event` accepts `start,date,end,duration,title,description,location,timezone,all_day` and the `recur_*` recurrence keys. A key set twice in one entry (`path=a.txt,path=b.txt`, or note prose such as `note=moved here, path: b.txt`) is refused with `structured_entry_key_repeated` instead of silently keeping the last value ([pm-oglm0t](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oglm0t.toon); tracker record excluded from npm); the comment, note and learning seed fallbacks store such prose verbatim. Set `source_kind=global` for a dependency owned by another workspace: pm preserves its id verbatim, materializes it as an external graph endpoint, and excludes it from dangling-local-reference findings. Explicit remote locators also retain their spelling; other dependency and parent references share local `id_prefix` normalization, including uppercase and `#` shorthand. Bare values (`--add src/cli/main.ts`) skip key validation.

Context `meta.usedTokens` measures the selected built-in JSON or TOON emission,
including its newline, alias counts, omission receipt and optional discovery or
token-accounting metadata. If the required rendered packet cannot fit in the requested
token budget, `pm item deps` returns usage exit code 2 with
`invalid_argument_value`. Structured `recovery.token_budget` reports the requested
budget and a verified feasible budget. Its `minimum_status` is `exact` only after
every smaller positive budget is checked; bounded searches can instead report
`feasible_only` or `unavailable` with no invented minimum. When a feasible budget
is known, `suggested_retry_args` preserves the tracker, query and output options
in an executable context retry with that `--token-budget`. A separate
`next_best_command` provides a compact tree-summary inspection.
(Repository tracker: [pm-odw3j8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-odw3j8.toon);
tracker records are excluded from npm.)

## Graph Queries

```bash
pm graph ancestors <id> --max-depth 3
pm graph successors <id> --kind blocked_by --limit 20
pm graph paths <id> <target> --direction outgoing --max-paths 5
pm graph impact <id> --direction incoming --summary
pm graph analyze --limit 10
pm graph audit --sample 5 --exempt-isolate pm-root
pm graph communities --kind blocked_by --limit 5
pm graph redundancy --max-depth 6 --limit 20
pm graph dominators <id> --direction outgoing --limit 10
pm graph slack --limit 20
pm graph centrality --kind blocked_by --limit 10
pm graph articulation --limit 20
pm graph plan --sample 5 --limit 20
pm graph audit --save-baseline
pm graph audit --exempt-isolate-type Reminder,Event
pm graph index
pm graph index --rebuild
pm graph index --clear
```

`graph` is read-only and answers workspace-wide relationship questions through the public SDK graph toolkit. `ancestors`/`descendants` walk registered hierarchy kinds, `predecessors`/`successors` walk order-bearing kinds, `paths` enumerates bounded simple paths between two items with per-edge kinds, and `impact` reports the bounded blast radius with an explaining path per affected item. `analyze` returns workspace execution analytics (topological layers, prerequisite frontier, critical path, genuine ordering cycles) plus knowledge-graph structure (components, orphans, hubs), and `audit` runs the policy-aware governance audit with counts-first findings, severities, and bounded evidence samples. Audit severity gates on lifecycle: ordering cycles and duplicated edge spellings confined to closed/canceled items downgrade to informational `legacy_ordering_cycle`/`legacy_duplicate_edge` findings (history debt, never repaired ad hoc), while `ordering_cycle` errors and `duplicate_edge` findings are reserved for subjects touching at least one active item; `duplicate_edge` reports parallel same-family spellings — including reciprocal inverse pairs such as `A blocked_by B` plus `B blocks A` — that transitive-reduction redundancy deliberately cannot see. `communities` clusters the undirected structure with deterministic label propagation (reporting `iterations` and `converged`), `redundancy` finds stored edges implied by a longer path of the same semantic family (`blocked_by`/`blocks` and hierarchy spellings witness each other, each row carrying its witness path), and `dominators` reports the structural bottlenecks of one item's reachable subgraph — nodes every path from the root must pass through, ranked by how much work they gate (`dominated_count`). Three planning and structural analytics complete the surface: `slack` runs the Critical Path Method over the order-bearing DAG and reports each task's earliest start, latest start, total float (`slack`), and whether it is `critical` (zero slack), plus the overall `makespan` and critical path — unit task durations keep it deterministic and metadata-independent, and genuine cycles are reported apart from the schedule; `centrality` ranks nodes by exact shortest-path `betweenness` (Brandes) with Wasserman–Faust `closeness`, undirected `degree`, and dependency fan-in/fan-out (`in_degree`/`out_degree`, ordering predecessors/successors oriented by precedence) over the simple undirected graph; and `articulation` reports the graph's articulation points and bridges — the cut vertices and cut edges whose removal fragments the knowledge graph into more components (single points of failure). `plan` derives a dry-run remediation plan from the audit plus the redundancy scan: exact `remove`/`retype`/`supersede`/`waive`/`investigate` proposals with per-step policy code, evidence, rationale, and confidence — nothing is ever applied automatically and no proposal invents an edge. Every envelope is counts-first with explicit `truncated`, `cost` (visited nodes, inspected edges), and `cache` (workspace fingerprint plus assembly/result hit-or-miss) metadata; repeated identical queries in long-lived hosts such as the MCP server are answered from a fingerprint-keyed snapshot cache that invalidates on any relationship-relevant item change. `--summary` suppresses row collections entirely. `--kind` accepts registered relationship kinds (repeatable or comma-separated) and fails fast on unknown values (`redundancy` additionally requires directed ordering or hierarchy kinds); `--after` resumes hierarchy/ordering walks after a previously returned node id (see [Relationship Graph](RELATIONSHIP_GRAPH.md)).

The audit also reports storage-layer integrity and per-type coverage. `duplicate_dependency_row` (warning on active holders, informational `legacy_duplicate_dependency_row` on terminal ones) catches raw dependency rows whose identity — holder, kind, and case-insensitive target — is stored more than once on one item. Rows that differ only in the source pm names itself (`cli:create:dep`, `cli:update:dep`) are one relation, and rows with a `source_kind` that a caller stated are repeats only when source, author and creation instant match too. `pm update <holder> --dep "id=<target>,kind=<kind>"` keeps the first and removes the repeats. Add the `source_kind` that a finding names, so that a row of the `blocked_by` scalar still goes when the scalar is cleared, and `--allow-unresolved-deps` when the target no longer exists. Do not use this command for a target of this tracker that an older release stored without the id prefix (`a`): it writes the full id (`pm-a`), which is another node. Inspect such rows, and when the full id is meant, state every relation of the holder with `--replace-deps`; graph edge-identity dedup hides these from every assembled-graph projection, so the pre-assembly scan is the only surface that can see them. The audit `profile` gains `coverage_by_type`, a per-item-type breakdown of active, isolated, and degree-at-most-one nodes (untyped items bucket under `(untyped)`), and `--exempt-isolate-type <type>` (repeatable or comma-separated, case-insensitive) suppresses isolate/sparse coverage findings for types whose disconnection is policy-valid (reminders, calendar events) while keeping them counted in the profile. `--save-baseline` persists the audit census (`affected_subjects_by_code` plus the profile) as the machine-local comparison point under `.agents/pm/runtime/graph-audit-baseline.json`; every later audit automatically attaches a `baseline` block with the signed drift since that census (`same_snapshot`, per-code deltas, profile deltas including per-kind edge counts) — the temporal primitive for tracking relationship-graph health across sessions without storing full finding collections.

`index` maintains the durable cross-process graph index at `.agents/pm/runtime/graph-cache.json` (gitignored, machine-local): a fingerprint-keyed, atomically written, crash-safe envelope of deterministic query results that lets one-shot CLI invocations reuse analysis computed by earlier processes. Every non-index graph envelope reports `cache.durable` (`hit`, `miss`, or `off`). Persistence is automatic at ≥500 items and otherwise opt-in: `pm graph index` reports status (`fresh`/`stale`/`absent`, entry count, size, thresholds), `pm graph index --rebuild` clears, re-creates, and warms the envelope with the counts-first `analyze`/`audit` census queries (and enables persistence on small workspaces), and `pm graph index --clear` deletes it. The index is never authoritative — any relationship-relevant item change invalidates the fingerprint and queries transparently recompute from item storage.

## Linked Tests

```bash
pm test <id> --add command="npm test -- output",timeout_seconds=240
pm test <id> --add command "npm test -- output"
pm test <id> --add-json '{"command":"npm test -- output","timeout_seconds":240}'
pm test <id> --run --progress
pm test <id> --run --match output
pm test <id> --run --only-index 2
pm test <id> --run --only-last
pm test <id> --add "command=npm run build,phase=setup"
pm test <id> --run --full-output
pm test-all --status in_progress --progress
```

`--add` and `--add-json` record a command without running it; only `--run` executes. A `phase=setup` entry runs before the item's regular linked commands, in the same sandbox, and a failing setup entry is reported as `setup_failed` while every later entry is skipped ([Testing: setup entries](TESTING.md#setup-entries)).

Linked-test execution injects temporary `PM_PATH` and `PM_GLOBAL_PATH` for every command and checks stored-command provenance before process creation. Direct runner binaries such as `vitest` or `node --test`, shell-wrapped equivalents, package-manager scripts, and non-Node runners are accepted consistently; prefer the project's own wrapper script when there is one that also builds and cleans up. The two-token form `--add command "npm test -- parser"` (and `--add path "..."` / `--remove command "..."`) is accepted when the value is quoted into a single shell argument; it is normalized to `--add command=...` before parsing. Use `--add-json` when command strings contain commas, nested quotes, shell variables, or `--` separators that are awkward to preserve through CSV-style `--add` parsing. Linked tests retain append order; consequently `--only-last` always selects the most recently added stored test. `--match`, `--only-index`, and `--only-last` select which linked tests execute without mutating the stored linked-test list. When a selector skips any test, the run receipt lists only the selected entries in `tests[]`. `count` still reports the full stored collection, `selection` records the selected 1-based indexes and the skipped count, and `tests_omitted: { count, restore_with: "pm test <id> --list" }` names the read that returns every stored test. The receipt no longer repeats the selection as a warning string. On a 58-test item, an `--only-last` receipt went from 8,662 to 2,212 bytes in TOON and from 18,826 to 2,695 bytes in JSON ([pm-gh1630](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1630.toon); repository-only tracker record excluded from npm). A run that passed with no context mismatch and no failure category replaces the sandbox `execution_context` with its modes, `mismatch_detected: false`, the `trusted` boolean (a passing run can be untrusted under an explicit override), the trust reason and `restore_with: "not retained; a run with --check-context reports the full context"`, in TOON and JSON alike, so a passing receipt carries no sandbox, source or working-directory path. `--check-context` is the explicit request for the full context: it keeps every path, count, seeding flag and the trust fingerprint. Each row's context is reduced before the shared context is hoisted, because every linked command has its own trust fingerprint and sandbox. A one-test passing run went from 2,033 to 965 bytes in TOON and from 2,525 to 1,360 in JSON, and a two-test run from 2,733 to 1,078 bytes in TOON ([pm-gh1702](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1702.toon); repository-only tracker record excluded from npm). With `--lean`, such a run also omits the all-zero `failure_categories` and the passing streams. The hint deliberately does not say to rerun: a rerun repeats any mutating flags of the original invocation, such as `--remove-index`. A failure, refusal, skip or context mismatch keeps the full provenance and categories ([pm-covpax](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-covpax.toon); repository-only tracker record excluded from npm). The same quiet run also keeps only an escape-free tail of each row's `stdout` and `stderr`: ANSI escape sequences removed, each carriage-return overwrite reduced to its final segment, blank lines dropped, at most 6 lines and 480 characters. A shortened row gains `stdout_omitted_bytes` or `stderr_omitted_bytes`, and `omission_receipt` names `run_results.stdout` / `run_results.stderr` with `restore_with: "--full-output"`. A row that passed only under an untrusted-command override keeps its complete output. `--full-output` keeps every row's complete streams, independently of `--check-context`, and also overrides `--lean`, which otherwise drops a passing row's streams (except an untrusted or context-mismatched row's) and now names them in `omission_receipt`; whitespace-only output longer than a bare line ending is reduced to an empty string ([pm-v1mp64](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-v1mp64.toon); repository-only tracker record excluded from npm). `pm test-all` judges each item's run the same way: a quiet item is reduced, a non-quiet item keeps every row's full context and streams, one context shared by every item that ran is hoisted to the top-level `execution_context`, and stream omissions are declared as `results.run_results.stdout` / `.stderr` ([pm-tcvccz](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-tcvccz.toon); repository-only tracker record excluded from npm).

Strict linked-test guards:

```bash
pm test <id> --run \
  --check-context \
  --fail-on-context-mismatch \
  --fail-on-skipped \
  --require-assertions-for-pm
```

## Search Reindex and Eval

`reindex` is provided by the `search-advanced` package (`pm package install search-advanced --project`).

```bash
pm reindex --mode keyword
pm reindex --mode semantic
pm reindex --mode semantic --full
pm reindex --mode hybrid --progress
pm reindex --mode keyword --eval --eval-fixtures tests/search-eval/golden-queries.json
```

- `--mode semantic` and `--mode hybrid` are stale-first by default: only items whose `updated_at` no longer matches `search/vectorization-status.json` are re-embedded.
- `--full` forces a complete semantic/hybrid re-embed and vector upsert, even when ledger entries are unchanged.
- Progress now includes a stale-vs-total line so agents can estimate semantic reindex cost before embedding starts.
- When `pm reindex --mode keyword` detects an embedding provider/model mismatch against the last semantic ledger, it emits a migration warning so agents can run `pm reindex --mode semantic` to rebuild vectors.
- `--eval` runs the golden-query nDCG@5 harness and appends an `eval` summary to JSON output; `--eval-fixtures` overrides the fixture file path.

## Calendar and Context

```bash
pm calendar --view week --date today --full-period
pm calendar --from today --to +7d --include deadlines,reminders,events
pm context --from today --to +7d --limit 10
pm context --section recently_created --section unparented --limit 10
pm context --depth full                  # every section, no per-section row cap
pm context --parent pm-epic1 --depth deep # scope the snapshot to one item's subtree
pm context --fields id,title,priority    # project focus rows to a field subset
pm context --no-tags                    # omit tag arrays from every focus row
pm context --format ndjson              # one focus-row object per line
```

An agenda without `--from` or `--date`, that of `pm context` included, and the day, week or month that holds today start at the beginning of the current UTC day, not at the moment of the call ([pm-gh1953](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1953.toon), repository-only, excluded from npm). A deadline without a time means the whole day, so work that is due today stays listed until the day is over, and so do the reminders and events of the morning; `now` in the answer tells which of them have passed. `--past` adds the days before today (an agenda of recurring events alone, with `--include events`, takes their number from `--recurrence-lookback-days`), and `--full-period` shows the whole week or month.

`pm context --depth full` returns the comprehensive snapshot: every known section
with no per-section row cap (overridable with an explicit `--limit`). `pm context
--parent <id>` scopes the focus items, hierarchy, agenda, and all derived sections
to that item plus its transitive descendants — the "what is the status of this
epic?" view for large trackers.

`pm context --fields <a,b,c>` projects the focus rows (high-level, low-level,
blocked-fallback, recently-created, unparented) to a chosen subset of fields for
low-token reads — the same shaping `pm list --fields` and `pm get --fields`
provide. Selectable fields: `id`, `title`, `type`, `status`, `priority`, `order`,
`deadline`, `assignee`, `tags`, `updated_at`, `parent`, `children_total`,
`children_closed`, `completion_pct`, `created_at`, `tags_inherited`. Repeated child tags are folded when the matching parent row is present: the child omits `tags` and reports `tags_inherited: <parent-id>`. `--no-tags` removes both tag values and inheritance markers. The projection applies across
the markdown, TOON, and JSON renderings and is also available on the `pm_context`
MCP tool via `options.fields`.

`pm context --format ndjson` concatenates the bounded high-level, low-level, and blocked-fallback focus rows in deterministic ranking order. Like list/search NDJSON, it emits no wrapper and no trailing count object. SDK and MCP callers retain the structured arrays; package authors can use the exported `serializeNdjsonRows` primitive when their transport needs line framing.

`calendar` defaults to markdown for human and agent readability. Other commands default to TOON unless configured otherwise.
Calendar results publish matching `total_count`, returned `count`, zero-based
`page_start`, remaining `omitted_count`, and `has_more`. `summary_scope` is
`returned_rows`: summaries and day buckets cover this page. Repeat the original
query with `--after <next_cursor>` to recover subsequent bounded pages; changing
`--limit` is allowed. Relative bounds keep the first page's clock. Changed
matching content refuses the cursor; restart without `--after`. With `--limit 0`,
counts remain available; use `--limit 1` or larger to retrieve rows.

For `--include events` without explicit `--to`, `--recurrence-lookahead-days`, or `--occurrence-limit`, recurring expansion is intentionally capped to a bounded default window and emits a warning with retry hints for broader windows. `--occurrence-limit` counts the occurrences of each event inside the window.

## Validation and Maintenance

```bash
pm validate
pm validate --check-resolution --check-history-drift
pm validate --check-metadata --counts --json
pm validate --check-files --scan-mode tracked-all
pm validate --check-resolution --fix-hints --json
pm validate --auto-fix --dry-run --json
pm validate --auto-fix --fix-scope lifecycle
pm validate --auto-fix --fix-scope estimates --dry-run --json
pm validate --prune-missing --dry-run --json
pm normalize --dry-run --json
pm gc --dry-run
pm gc --scope locks --dry-run
```

A plain `pm validate` runs every check and answers with one verdict for each
([pm-gh1836](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1836.toon),
repository-only, excluded from npm): its name, status and `ok`, the
counted warning codes, and in `details_with` the option that shows what a check found,
such as `--check-files`. That runs the one check with its rows instead of all of them
again. `--full` gives the rows of every check, `--counts` their counts, and
`--output-include` the parts it names. A check that is
named, a fix, `--fix-hints` and the verbose options keep their rows as they are. The
MCP tool answers alike, while `PmClient.validate()` gives a program the rows in any case.

Use dry-run modes before broad lifecycle or cleanup changes.

`pm gc --scope` accepts `index`, `embeddings`, `runtime`, `locks`, and `checkpoints`, comma-separated or repeated. Omitting the flag selects all scopes:

- `runtime` clears `runtime/test-runs/`, `runtime/history-drift-cache.json`, `runtime/history-verification-receipts.json`, `runtime/history-stream-summary.json` and `runtime/history-stream-digests.json`. It never follows a link: a cache target that is one is retained with a `not_a_file` or `not_a_directory` warning, and when `runtime/` itself is a link, junction or file nothing under it is removed (`redirected_runtime_directory:runtime`). It also removes the temporary databases of index builds whose process was stopped, and retains those of a build that still runs; where the process cannot be looked up, a file counts as left over after a day. The next build of an index does the same ([pm-query-index-build-leftovers](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-query-index-build-leftovers.toon), repository tracker record excluded from npm). The next health check rescans history drift, the next `validate --check-history-drift` replays every history stream in full, the next activity or context read parses every history stream once to rebuild the stream summary, and the next process that reads `pm events` hashes every stream once.
- `embeddings` removes keyword/semantic artifacts (`search/embeddings.jsonl`, `search/vectorization-status.json`, `search/lancedb/`) plus `search/pending-refresh.json` and its gate, preventing a background worker from rebuilding a partial index against an empty ledger. Rebuild with keyword reindex and semantic reindex when enabled.
- `locks` removes locks with an expired embedded `created_at + ttl_seconds` lease or positive same-host original-owner death evidence. It rechecks the observed receipt under the writer cleanup gate before deletion; replaced or initializing locks remain. Active, unreadable, or unparseable locks remain. The result reports `scanned`, `removed`, and `retained` counts.

The `checkpoints` scope prunes bulk-mutation rollback checkpoints under `checkpoints/` (written by `pm update many`/`pm close many`) that are older than `checkpoints.retention_days` (default 14; set via `pm config <scope> set checkpoints_retention_days <n>`). Checkpoints whose `created_at` cannot be parsed are retained (safety-first, like the locks sweep), and the result includes a `checkpoints` summary (`scanned`/`removed`/`retained`/`retention_days`). Removing aged checkpoints permanently closes their `--rollback` window.

`--fix-hints` is a read-only flag: each failing check gains `details.fix_hints`, an array of `pm` command templates derived from the warning codes it raised (for example `pm history-repair <id>` for history drift, or `pm update <id> --reviewer "<name>"` for a missing reviewer). Generic hints may contain `<id>`/`<field>`/`<path>` placeholders the agent substitutes from the check's detail rows; the resolution check aliases concrete per-row commands and marks `fix_hints_truncated` when the list is summarized. It never mutates items. The mapping comes from the shared remediation registry that also backs `pm health --json` (see Self-Repair Remediation below), so agents gating on `pm validate` can auto-repair findings without hardcoding warning-code-to-command lookups.

`pm validate --check-metadata` also groups missing-required-field counts per item type in `details.missing_by_type` (for example `{ "Task": { "close_reason": 3 } }`) — counts only, zero-suppressed, and limited to the active metadata profile's required fields, so remediation can be targeted by type without verbose row dumps.

`--counts` keeps the validation envelope, check statuses, warning codes, scalar counts/totals, nested count maps, and fix summary totals while recursively omitting diagnostic and fix row arrays. False `*_truncated` markers are omitted; true markers, other false values, and zero counts remain. It is the preferred agent projection when deciding whether drift exists; remove it only when the affected ids or remediation rows are needed. The public SDK `projectValidateCounts` helper applies the identical projection to an already-computed `ValidateResult`.

By default the human view caps each diagnostic `*_item_ids` list at 5 entries and sets the matching `*_truncated` flag. `--json` **never** truncates those lists (machine consumers always receive the complete arrays), and `--all-affected-ids` (equivalent to `--verbose-diagnostics`) emits the full lists in human mode too — so bulk remediation can pipe every affected id straight into `pm update many`:

```bash
pm validate --check-metadata --all-affected-ids
pm validate --check-metadata --json | jq -r '.checks[] | select(.name=="metadata") | .details.missing_acceptance_criteria_item_ids[]'
```

`--auto-fix` reports `planned_fixes`, `applied_fixes`, `gated_fixes`, and `failed_fixes` under `fixes`. Each row identifies the item, check, field, and equivalent standalone command:

- Safe field backfills derive a missing terminal `resolution` from `close_reason` (falling back to `"completed"`) or a missing `close_reason` from existing `resolution`. Every applied change uses the audited update path; auto-fix never closes, cancels, or deletes items.
- `--fix-scope lifecycle` explicitly permits reparenting an active item from its terminal parent to an active grandparent, or clearing that parent link. These structural fixes are otherwise planned only.
- `--fix-scope estimates` explicitly permits heuristic per-type estimates. Defaults in minutes are Epic/Milestone 2880, Feature/Story 480, Task/Plan 120, Issue/Bug 60, Chore 30, Decision 15, and fallback 120. Override `validation.estimate_defaults_by_type` with a type-to-minutes map.
- `--fix-scope` is an exact, repeatable or comma-separated allowlist: `metadata`, `resolution`, `estimates`, `lifecycle`. Omitting it grants only the safe metadata/resolution scopes; specifying only estimates grants only estimates.
- `--dry-run` previews without mutation. With no explicit check flags, auto-fix runs only metadata, resolution, and lifecycle checks. Output checks describe the pre-fix state; rerun validation to confirm convergence.

> Note: acceptance-criteria gaps are intentionally **not** auto-fixed. Unlike resolution/close_reason (derivable from the item's own fields) or estimates (a config-driven type default), acceptance criteria have no deterministic source — synthesizing them from the description would fabricate content rather than derive it, violating the auto-fix safety invariant. They remain `--fix-hints`-only.

`pm validate --check-lifecycle` detects dependency cycles from explicit dependency edges, scalar `blocked_by` item ids, and exact pm-id references in `definition_of_ready`. That catches logical deadlocks such as A blocked by B while B's readiness text names A; `--dependency-cycle-severity off|warn|error` still controls whether those cycles warn, error, or remain informational in details.

`pm validate --check-files` joins stale paths, owning items, and relocation candidates in structured `details.missing_linked_path_rows` in both compact and full output:

- `moved` means same-basename candidates exist; these are suggestions requiring verification. `deleted` means none exists. `malformed` marks ambiguous missing CSV or path:note literals and never infers a relocation or prune.
- Counters distinguish unique paths from linked holder/field pairs, active holders from the closed subset, and all terminal holders. Only active missing paths cause the files warning; historical debt remains visible. Custom lifecycle roles determine the partition.
- Active paths and owners appear first. Compact output bounds both dimensions and includes total counts and truncation flags; `--verbose-file-lists` restores every row. See [Linked-file repair rows](OUTPUT_PROJECTION_CONTRACTS.md#linked-file-repair-rows) for the SDK contract.
- Existing unlinked paths retain `orphaned_path_classifications` and `orphaned_path_rows`, with `docs_unowned`, `tests_unowned`, `source_unowned`, or `unlinked_existing` classifications and concrete ownership hints where available.
- `--prune-missing` removes only links classified `deleted`, retaining moved and malformed references for review. It never removes real files, honors `--dry-run`, implies `--check-files`, and records equivalent files/docs removal commands in `fixes.applied_fixes`.

The default `pm validate` run also includes a `format_version` check that compares every item's stored item metadata format version (`pm_format_version`, absent meaning the implicit baseline version `1`) against the version this pm runtime writes. `details.outdated_items` lists items that predate the current version (a future storage migration would rewrite them — advisory `warn`); `details.ahead_items` lists items written by a _newer_ pm than the one running, which is an `error` because validation cannot vouch for fields it does not understand (upgrade pm to read them safely). At the current baseline version both lists are empty and the check is `ok`. The same `pm_format_version` integrity is surfaced by `pm health` under the `integrity` check (`details.counts.item_outdated_format_version` / `item_ahead_format_version`).

### Telemetry Local Analytics

`pm telemetry` surfaces local queue/runtime telemetry state without running full health checks:

```bash
pm telemetry status
pm telemetry stats --limit 10
pm telemetry flush
pm telemetry clear
# Legacy-compatible alias for older agent scripts:
pm telemetry local-analytics status
```

- `status` reports queue depth, endpoint, and latest flush metadata.
- `stats` groups queued local telemetry events by command name. Each bucket also reports an always-available, zero-network performance and outcome signal derived from the bucket's `command_finish` payloads: latency percentiles (`duration_p50_ms`, `duration_p95_ms`, `duration_max_ms`, nearest-rank, present only when a finish event carries a finite `duration_ms`), success/failure tally (`ok_count`, `error_count`, `error_rate`; a finish event whose `ok` is missing or not strictly `true` is counted conservatively as an error), and `command_resolution_counts` (resolution → count, present only when non-empty). `command_start`/`command_error` events are excluded from these aggregates.
- `flush` runs an immediate local queue flush attempt.
- `clear` disables telemetry and deletes local queue/runtime telemetry artifacts.
- `local-analytics <status|stats|flush|clear>` is accepted as a backward-compatible namespace alias for older scripts; new scripts should use `pm telemetry <subcommand>`.

### Self-Repair Remediation

`pm health --json` annotates every non-extension check whose warnings have a known code with `details.remediation_map`, an object mapping each warning-code prefix to the executable `pm` command that fixes it:

```jsonc
// history_drift check
"remediation_map": { "history_drift_missing_stream": "pm history-repair <id>" }
// vectorization check
"remediation_map": { "vectorization_stale_items_remaining": "pm health --refresh-vectors" }
// locks check
"remediation_map": { "locks_stale_count": "pm gc --scope locks" }
```

Each advised history remedy repairs the streams it names ([pm-3os5p6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-3os5p6.toon); tracker record excluded from npm). `pm health` previews the append-only repair for every chain mismatch. A break a bridge can repair keeps `history_drift_chain_mismatch` (`pm history-repair <id> --append-only`). A break only the rewriting repair can fix, such as a recorded patch that applies only on top of the unrecorded change, becomes `history_drift_chain_unbridgeable` (`pm history-repair <id>`). When the rewriting preview refuses too, for example because a sealed record no longer matches its seal, it becomes `history_drift_unrepairable_stream`, as does a missing stream whose history path is a symbolic link (`pm history <id> --verify --full`; restore the item's own stream from version control). `details.repair_refusals` lists each stream with the refusal `reason` and, for an unrepairable one, the `rewrite_refusal`. A stream whose rewriting repair only waits for an unfinished item transaction stays repairable and lists it in `unfinished_transactions`. A missing stream is rebuilt by `pm history-repair <id>`, and an unreadable one is salvaged with `pm history-repair <id> --salvage-tail --dry-run` followed by the same command without `--dry-run`.

When more than one history stream is drifted, the repair remedies are rewritten to one bulk command. `pm history-repair --all --append-only` applies when every drifted stream is a bridgeable chain mismatch or a missing stream, so the bulk remedy never rewrites recorded entries. Otherwise the remaining repair remedies become `pm history-repair --all` and a bridgeable chain mismatch keeps its per-item `--append-only` remedy. Both bulk forms run on every drifted stream, so while a stream is unreadable, unrepairable, written by a newer pm, or attributed to a pending merge receipt, every remedy stays per item: the bulk run would fail that row or reconcile it without the merge audit. An unrepairable or version-skewed stream keeps only that verdict, without the hash- or chain-mismatch advice whose repair would refuse.

`remediation_map` appears in default and `--full` output and is omitted in `--brief`/`--summary` to stay token-efficient. Extension checks keep their existing richer `details.triage.remediation` instead.

`pm health` also runs a read-only `locks` check alongside the storage check: it classifies every file in `locks/` with the exact policy `pm gc --scope locks` acts on and reports `active_lock_count`, `stale_lock_count`, `unreadable_lock_count`, and `unparseable_lock_count` (counts appear in all projection modes; nothing is ever removed). Full details include at most twenty verified dead-owner samples (owner, PID, age and reason) and the cleanup command. Linux early-recovery identity and local audit receipts are explained in [Configuration](CONFIGURATION.md). It warns with `locks_stale_count:<n>` when stale locks exist (fix: `pm gc --scope locks`) and `locks_unreadable:<n>` when lock files cannot be read (inspect first: `pm gc --scope locks --dry-run`).

## Single-commit merge settlement

Tracked by [pm-gh1475](../.agents/pm/issues/pm-gh1475.toon).
Use `git merge --no-commit --no-ff <branch>`, then
`pm merge reconcile --stage` and `git commit` to include authenticated lossless
audit history in the original merge commit. `--stage --dry-run` previews without
writing. Automatic staging refuses competing values, forced acceptance,
non-history validation failures, unstaged edits to reconciliation artifacts,
and unresolved index entries. `pm merge install --pre-commit-hook` explicitly
installs a merge-aware hook for that paused-merge workflow and preserves existing
unowned hooks. Default installation remains hook-free. See
[Merge safety](MERGE_SAFETY.md#settle-a-lossless-merge-in-one-commit).

## History and Recovery

Compact and provenance history default to newest-first, including reads with
`--limit`. Full entries default to oldest-first. Use `--order oldest_first` or
`--order newest_first` to choose the same direction for any projection and its
value diffs. `--limit N` selects the latest N matching entries before ordering.
The `order` receipt declares direction and `total` counts matches before limits.
Physical indices and durable versions retain their original meaning. Use
`--output-cursor` with the returned continuation to traverse the selected order.
Verification always checks the full authoritative chain.

Compatibility: a compact/provenance latest-N read used to flip to chronological
order. Chronological consumers should explicitly use, for example,
`pm history pm-a1b2 --diff --limit 20 --order oldest_first`.
Full reads keep their chronological default.
Tracked by [pm-gh1617](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1617.toon)
(tracker record excluded from npm).

After a branch merge that touched tracker history, preview and apply the
one-command reconciliation gate:

```bash
pm merge reconcile --dry-run --json
pm merge reconcile --message "Reconcile branch histories" --json
# Only after reviewing every discarded-value receipt:
pm merge reconcile --force --message "Accept reviewed merge decisions" --json
```

The command scans every history stream, delegates repairs to the audited
`history-repair --all` engine, then runs the history-drift and storage-integrity
validation checks. Dry-run leaves drift intact and reports it in `validation`;
apply exits nonzero if any stream fails or either invariant stays red. Lossless
receipts remain visible in `pm merge report` but do not count as discarded-value
decisions. When a receipt contains a discarded scalar value, apply refuses with
`merge_reconcile_discards_require_acceptance` until the coordinator reviews or
re-applies the value and passes `--force`. `pm history-repair` is the narrower
drift-only tool and never substitutes for receipt reconciliation. No Git
hook is installed automatically—teams may call this command from an explicit
post-merge hook after opting into that policy.

```bash
pm history <id> --limit 20
pm history <id> --diff
pm history <id> --diff --field status
pm history <id> --full --diff --verify
pm history _workspace --verify
pm get <id> --at 12
pm get <id> --at 2026-07-01T12:00:00.000Z --fields id,title,status,body
pm history-compact <id> --dry-run
pm history-compact <id> --before 25 --message "compact early entries"
pm history-compact <id> --before 2026-06-01T00:00:00.000Z
pm history-compact --all-over 500 --dry-run
pm history-compact --closed --message "compact closed-item streams"
pm history-compact --ids pm-a1b2,pm-c3d4 --dry-run
pm history-redact <id> --literal "[redacted_path_prefix]/private" --replacement "[redacted_path]"
pm history-redact <id> --regex "/192\\.168\\.[0-9.]+/g" --dry-run
pm history-repair <id> --dry-run
pm history-repair <id> --append-only --dry-run
pm history-repair <id> --message "re-anchor legacy drift"
pm history-repair --all --dry-run
pm history-repair --all --message "bulk re-anchor drifted streams"
pm history-repair --all --normalize-provenance --dry-run
pm history-repair --all --normalize-provenance --message "normalize invalid legacy provenance"
pm activity                         # item digest for the last 24 hours
pm activity --raw --id <id> --limit 50
pm activity --full --id <id> --limit 50
pm activity --full --unbounded
pm restore <id> <timestamp-or-version>
```

History is append-only. Restore appends a new restore event instead of rewriting old history.
Bare `pm activity` is an item-centric digest for the last 24 hours, bounded to
15 most-recently-touched items. Each row joins current `id`, `type`, `status`,
and title with the matching event count, first/last timestamps, and a bounded
operation histogram. `activity_summary` states the effective window plus event,
item, author, and operation counts, so an empty digest is distinguishable from
a bounded one. Use `--raw` for the legacy compact per-event stream, `--compact`
as its compatibility spelling, `--full` for events with patch payloads, or
`--provenance` for patch-free provenance rows. Every mode reports total and
omitted row counts plus the applied bound. Use `--limit` for a deliberate cap,
or `--unbounded` for an explicitly unlimited read; the two flags are mutually
exclusive. Continue a limited result by repeating the same query with
`--after <next_cursor>`; `page_start` gives the page offset and `omitted_count`
counts rows remaining after that page. `window` publishes the original anchor,
inclusive lower bound, and exclusive upper bound. Bounded reads pin an omitted
upper bound to the first page's clock. Later writes outside that window are
excluded. Changed filters, projection, workspace, or matching content refuse
continuation; restart without `--after`. Digest rows join current metadata, so
metadata changes may also require a restart. Continuation does not retain a
persisted or atomic cross-file snapshot. Use `--from` for a starting timestamp;
`--since` refusals suggest that correction. Use an envelope (for example `--json`
without `--stream`) when paging: stream mode emits rows without cursor metadata.

On a tracker with 500 or more history streams, activity reads and the
`pm context` activity section are bounded by their window instead of the
history archive (GH-1664). A derived, gitignored
`runtime/history-stream-summary.json` records each stream's entry count and
oldest/newest timestamps under the stat signature (device, inode, size, mtime,
ctime and the reader's credentials: effective user, group and supplementary
groups on POSIX, the account name on Windows) of the open file that supplied
the bytes, with a checksum over the file. A read skips a stream only while that
signature is unchanged and the stream had not changed within two seconds of the
read that recorded it, so appends, redaction, compaction, repair and restore
all invalidate it without cooperation, and other POSIX credentials never reuse
bounds for a stream they may not be allowed to read. Like the metadata cache,
the summary trusts the filesystem's stat results: on Windows, processes of one
account share it whatever their token, and a network mount that caches
attributes can delay invalidation until its cache expires. Rows, totals, cursors and errors equal those of a complete read.
A stream the window reaches is still parsed in full, so a read costs the size
of the streams with entries in its window, not the size of the archive. Before
it finishes, a bounded read re-stats the streams it skipped on their bounds and
reads any that changed, a best-effort per-stream recheck. Like a complete read,
it is not an atomic snapshot: a write that lands in a stream after that stream
was read or rechecked is not reflected. The
context activity section takes the newest rows directly and returns no
cursor. When a read could not be bounded it adds `history_read` (context:
`activity_history_read`) with `reason` (`summary_missing`, `summary_invalid`,
`summary_stale` or `irregular_timestamps`, named by the larger cause, when
streams lack usable regular bounds because they changed or hold timestamps that
are not canonical millisecond UTC: more than half of all streams as the read
opens, or, when the read parsed most streams, more than half of those it
parsed; `read_hooks_active` when read hooks were active as the read opened or
became active while it ran, which ends pruning (a hook active at open keeps the
complete read in file order; one registered mid-read observes every stream the
read has not yet read, exactly once, but a side effect it has on a stream the
reordered read already parsed is not reflected); `unwindowed_query` when a
read with no `--from` bound parsed most streams, or `window_reaches_most_streams`
when current bounds still left most streams inside the window), `streams_read`
(streams parsed; one removed after the listing is not counted) and
`streams_total`; `--stream` carries it on the `meta` record, markdown context
adds a `history read:` line, and NDJSON context, whose stdout carries focus rows
only, writes `[pm] warning: activity_history_read reason=<reason>
streams_read=<read>/<total>` to stderr. Bounded reads add nothing. On POSIX the summary file is written owner-only (mode 0600) and is
trusted only when the reading user owns it and no one else can write it; on
Windows it inherits the runtime directory's ACL. A summary in a redirected
`runtime/` (symbolic link or junction), or any entry at the summary path that
is not a regular file (a link, directory, FIFO or socket), is never read,
written or replaced, and the read then computes no bounds at all; an oversized
summary is never read. Like the context-usage ledger, the
checks reject existing redirections and require trusted, stable workspace
directories: portable Node APIs cannot pin `runtime/` against an actor that
replaces it concurrently.
Extensions with read hooks keep the complete read, so every stream read is
still observed.
Workspace-scoped mutations to settings, schema, profiles, init state, and
extension/package activation are recorded in
`.agents/pm/history/_workspace.jsonl` using the same patch/hash format.
`pm activity --id _workspace` lists those events; `pm history _workspace
--verify` verifies the chain and compares its latest state with the documents on
disk. When somebody changed a document outside pm, for example `settings.json`
in an editor, pm refuses the next audited change of it
(`workspace_history_state_conflict`) until one of these settles it:

```bash
pm history repair _workspace --dry-run          # name what differs, without the values
pm history repair _workspace --message "<why>"  # keep it: the documents on disk become the latest state
pm restore _workspace <timestamp-or-version>    # undo it: write the recorded documents back
```

Both append one audited event and never rewrite the stream. A repair leaves out
a document pm cannot use, such as settings that do not match their schema, and
names it in `warnings`. `pm history repair --all` repairs streams only and never
takes a changed document over ([pm-gh1944](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1944.toon)).
The stream is optional for trackers created before
workspace auditing and is created on the first audited singleton mutation.
`pm get --at` is the read-only counterpart: it reconstructs a recorded version through the shared restore replay kernel and labels the result so consumers cannot confuse historical state with current state. Checkpoint baselines produced by `history-compact` remain valid reconstruction roots.

`--diff` replays the history chain and emits, per entry, a `changes` array of `{ field, before, after }` field-level value transitions (alongside the `changed_fields` name list) — so you can see exactly what each field changed from and to without comparing snapshots. It is independent of the compact/full projection. Provenance filters and limits select the same physical entries for the diff; excluded intermediate events still contribute to accurate before/after values. `--field <name>` narrows the diff to a single field's transitions (implying `--diff`), answering "when did `<field>` change?" — e.g. `pm history <id> --diff --field status`.

`pm stats` reports item and history totals plus a screen-sized lifecycle table.
Every non-empty item type is one row with `total`, `open`, `in_progress`,
`blocked`, `draft`, `closed`, `canceled`, and `other` counts. Empty registered
types and statuses are suppressed and their combined count is retained in the
`omitted_zero_buckets` scalar. The default TOON projection is gated at no more
than 22 lines on the representative release fixture. Add `--include-empty` to
restore every zero-filled type and status for schema-governance dashboards.
Add `--storage` for aggregate history-stream metrics — `total_streams`,
`total_lines`, `total_bytes`, the top streams by size (`largest_by_bytes`) and
by depth (`deepest_by_lines`), and the global `oldest_entry`/`newest_entry` — to
decide when to compact or redact streams and to plan storage:

```bash
pm stats
pm stats --include-empty
pm stats --storage --json
pm stats --metadata-coverage --json
pm stats --field-utilization --json
pm stats --by-assignee --by-priority
pm stats --by-tag --tag-prefix domain: --json
```

For governance dashboards, `--metadata-coverage` adds a `metadata_coverage` block reporting per-field `present`/`applicable`/`percent` for `acceptance_criteria`, `estimated_minutes`, `resolution`, `tags`, and `parent` — overall and `by_type` (resolution coverage is scoped to terminal items, its only applicable population). `--field-utilization` adds a `field_utilization` block reporting `present`/`total`/`percent` for each content field (`notes`, `learnings`, `files`, `docs`, `tests`, `comments`, `deps`, `body`, `linked_command`) across all items, so under-documented content dimensions are visible at a glance and pair naturally with the `--has-*`/`--no-*` list filters for drill-down. `--by-assignee`, `--by-tag`, and `--by-priority` add a `breakdowns` block with lifecycle-bucketed rows (`open`/`in_progress`/`blocked`/`draft`/`closed`/`canceled`/`other` + `total`) per group; blank keys render an explicit `(unassigned)`/`(untagged)` label. `--by-tag` accepts `--tag-prefix` to restrict counting to a tag namespace (for example `domain:`). All of these sections are gated behind their flags so the default `pm stats` remains readable at first glance.
`history-redact` rewrites matching history payloads deterministically, recomputes hash chains, and appends an auditable `history_redact` marker entry when changes are applied. Its result reports only `literal_count`, `regex_count`, `total_count`, and whether the default replacement was selected; literal values, regex source text, and replacement text are never echoed in CLI, SDK, MCP, recovery, profile, or telemetry output. Treat regex text as sensitive input because it can contain the exact material being removed.
`--regex '/var/[a-z]+'` accepts a leading-slash raw source. A slash-delimited value
with a valid JavaScript flag suffix retains literal semantics, so use
`--regex '/\/var\//g'` to match the path `/var/` including its final slash.
Invalid patterns identify the original one-based `--regex` index without echoing
the value. Expressions receive the global (`g`) flag; sticky (`y`) expressions
still match only at the current position. Omit `y` to search later positions. Tracked by
[pm-gh1689](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1689.toon)
(repository-only tracker record, excluded from npm).
`history-compact` rewrites long streams into a synthetic checkpoint baseline plus a retained tail (`--before` accepts a 1-based version or ISO timestamp), re-anchors hashes, verifies integrity, and appends an auditable `history_compact` marker when applied.
`history-compact` bulk mode (mutually exclusive with a positional `<id>`) compacts many streams in one audited pass. Select with `--ids <a,b,c>` (an explicit list — used on its own, not combined with the scan selectors below), or a scan: `--all-over <N>` (every stream with more than N entries) and/or a lifecycle filter `--closed` (terminal items only) or `--all-streams` (every stream). `--closed` and `--all-streams` are mutually exclusive. `--min-entries <N>` (default 3) skips already-compact streams; when `history.compact_policy` is enabled and `--all-over` is omitted, the policy's `max_entries` becomes the default threshold. `--before` is single-id only and is rejected in bulk mode. Each selected stream runs the same single-item compaction; one failing stream never aborts the rest — the result reports `totals` (`streams_considered`/`selected`/`items_compacted`/`items_skipped`/`items_errored`) plus one row per stream (`compacted`/`skipped` with a `skip_reason`/`errored`), and the command exits non-zero only if any stream errored.

`history-compact`, `history-redact` and `history-repair` refuse with `history_transaction_unfinished` while an unfinished item transaction names the item, because its rows prove and undo their writes by that history ([pm-1o19vg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-1o19vg.toon), a repository-only tracker record). Commit the same document again under its transaction id (`pm item mutate --transaction-id <id> --from <document>`), or abandon it with the SDK call `client.itemTransactions.abandon(<id>, { reason })`. A previewed rewrite refuses alike, and a repair that only appends (`--append-only`) runs. Where a transaction can no longer be settled, `--force` rewrites the history and reports `history_transaction_unfinished:<item>:<transaction>`; that can remove what the transaction needs to be finished or undone on the item, so use it only where neither succeeds. Bulk compaction never forces such a stream: it is skipped with `skip_reason: "unfinished_transaction"` and its `transaction_ids`.
`history-repair` re-anchors a drifted history chain when `pm health`/`pm validate --check-history-drift` report stale hashes: it replays the stream, recomputes every before/after hash using the stream's detected hash epoch, repairs legacy patch ops that no longer strictly apply, reconciles the latest hash with the on-disk item, and appends an auditable `history_repair` marker. It never modifies item content and is a safe no-op on a clean stream. A live item whose stream is absent or holds no record, which `pm health` reports as `history_drift_missing_stream`, gets one sealed `history_repair` baseline from the empty document to the on-disk item, in both repair modes, after any whitespace the stream held. Its `context.history_reseed` and the result's `reseed` receipt record `reason` (`missing_stream` or `empty_stream`) and `prior_versions: "unrecorded"`: version 1 is the item as of the repair. A deleted item's empty stream and the audited merge-reconciliation modes keep refusing. A record whose seal no longer matches its content refuses with `history_record_integrity_invalid`, exit 4, because no repair can tell which part to keep. The result reports the before/after hash versions and whether the epoch was preserved or selected for an ambiguous broken stream, preventing old/new runtimes from alternately rewriting an otherwise consistent legacy chain.
`history-repair --append-only` never rewrites a recorded entry, so the stream before the repair stays a byte prefix of the repaired stream. When the chain breaks, it appends one sealed `history_repair` record whose `bridge` names every break (by `gap_from`, `gap_to` and the break entry's `record_hash`) and whose patch reconciles replay with the on-disk item. When the chain verifies and only the item drifted, it appends a reconciliation record without a bridge. Verification accepts a break only when the next bridge names it, and `pm health` names this form as the remedy for `history_drift_chain_mismatch`. It refuses with `history_append_only_repair_unavailable` (and a `reason`) when a break cannot be bridged, for example when a recorded patch only applies on top of the unrecorded change, and it cannot be combined with `--salvage-tail` or `--normalize-provenance`. See [History durability and recovery](HISTORY_RECOVERY.md#bridge-a-broken-chain-without-rewriting-it).
`history-repair --all` (mutually exclusive with `<id>`) runs the same drift scan `pm health` uses and applies the audited single-stream repair (ownership check, lock, post-repair no-drift verification, `--message` audit marker, per-stream `--force`) to every drifted stream in one pass. One failing stream never aborts the rest: the result lists one compact row per targeted stream (`repaired` / `skipped_clean` / `failed`) plus `totals`, and the command exits non-zero only if any stream failed. Add `--normalize-provenance` to include streams containing invalid boolean or single-digit provenance observations. The normalizer removes only those invalid observations and writes aggregate harness/dimension/kind counts in the audit receipt; it never echoes or retains the removed value.

Every `pm health` projection exposes `findings` and `failed_because`. A finding binds one warning token to its owning check, stable code, `advisory|gate_failing` severity, and either an executable remediation or `no_safe_automatic_remediation`. Extension health also publishes `host_version_census`, which enumerates the host and every pm-cli copy resolved by loaded extensions across npm/pnpm layouts. A version mismatch makes the extension check non-clean; matching workspace-linked or deduplicated copies remain healthy.

`pm health` judges agent provenance from a bounded history prefix (10,000 events and 8 MiB by default; the storage check's `provenance_sample` receipt names both). When a ceiling stops the scan, the advisory `provenance_scan_truncated:byte_limit:<bytes_read>/<byte_limit>` (or `event_limit:<events_read>/<event_limit>`) says so, zero-success verdicts are withheld, and invalid values the prefix did observe stay reported with `:lower_bound` after their count. `pm health --full` judges provenance over the complete history instead, as its drift check already reads every stream, so a CI gate can request a complete scan. The truncation finding's remediation names that command only where every live item's history stream exists. The complete run enforces the history stream policy, which then does nothing. Where a stream is missing, or an id names no single stream file, that policy creates or refuses the stream (`settings.history.missing_stream`), and the remedy is `null`. It and the provenance repair remedy carry `--pm-path <resolved root>` when the diagnosis read an explicitly selected tracker, so no working directory re-resolves a relative spelling. A root whose directory name ends in whitespace is spelled with a trailing `/.`, since tracker resolution trims the argument. The provenance repair remedy is offered for a complete sample only: a lower-bound finding keeps no repair, since health has not read the streams the repair would select, and its sibling finding names the next step (`pm health --full` past a ceiling, the integrity repair for unreadable input); the SDK's `scanProvenanceResolverHealth(pmRoot, eventLimit, { byteLimit })` takes any ceiling, or `"unbounded"` ([pm-gh1868](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1868.toon); tracker record excluded from npm).

`pm health --verbose-author-events --json` includes the complete actionable unknown-author coordinate list and an explicit `samples_truncated` marker. After evidence review, `pm history-author-acknowledge --all-actionable --attributed-author <principal> --reviewer <reviewer> --reason <evidence>` records one append-only disposition for the current complete set. `--all-actionable` and repeatable `--event <item-id:line>` are mutually exclusive; reviewer, attributed author, and reason remain mandatory.

The maintenance engines are public SDK primitives rather than CLI-only implementations. `PmClient.historyRedact`, `historyRepair`, `historyRepairAll`, `historyCompact`, and `historyCompactBulk` return the same structured results shown here; the CLI commands are presentation shims over those SDK-owned engines.

## Custom Item Types

Tracker references: [pm-qq69](../.agents/pm/features/pm-qq69.toon),
[pm-1lkm](../.agents/pm/features/pm-1lkm.toon), and schema evolution
[pm-dijg](../.agents/pm/features/pm-dijg.toon).

`pm schema` inspects and manages the runtime item-type registry. `list` and `show` include built-in, custom, and extension-provided types so agents can confirm project context before creating work. `add-type` registers a config-driven custom item type so agents can use `pm create <Type> "..."` for project-specific work categories without editing settings by hand. Custom definitions are merged from `.agents/pm/schema/types.json` (shape: `{ "definitions": [ItemTypeDefinition...] }`). Custom statuses are managed with `show-status`/`add-status`/`remove-status` and persist in `.agents/pm/schema/statuses.json` (shape: `{ "statuses": [RuntimeStatusDefinition...] }`).

```bash
pm schema list
pm schema show Task
pm schema show-status open
pm schema add-type Spike --description "Time-boxed investigation" --default-status open
pm schema add-type Spike --alias spike --alias research --folder spikes
pm schema remove-type Spike
pm schema add-status review --role active --alias in_review --description "Awaiting review" --order 25
pm schema remove-status review
pm schema add-field severity_level --type string --commands create,update --description "Bug severity" --required-on-create
pm schema add-fields --definition '[{"key":"team"},{"key":"points","type":"number","commands":["create","update","list"]}]'
pm schema list-fields
pm schema show-field severity_level
pm schema remove-field severity_level
pm schema apply-preset agile
pm schema add-type --infer --min-count 10
pm schema add-type --infer --apply
pm schema rename-type Spike --to Experiment --dry-run
pm schema rename-type Spike --to Experiment
pm schema rename-field severity --to impact --type Issue --dry-run
pm schema remap-status review --to verifying
pm create Spike "Investigate retry backoff"
```

- `pm schema list --json` returns `{ builtin, custom, extension, counts, statuses: { builtin, custom, counts }, fields: { custom, counts } }` for compact machine parsing. Each status entry includes `id`, `source` (`builtin`/`custom`), `roles`, and `aliases`; each field entry includes `key`, `type`, `commands`, `cli_flag`, `cli_aliases`, and the required/allow_unset flags.
- `pm schema show <Type> --json` returns the resolved definition, including folder, aliases, default status, required create options, type options, command-option policies, and extension provenance when applicable.
- `pm schema show-status <id> --json` returns one resolved status definition (builtin or custom) including `id`, `source`, `roles`, `aliases`, optional `description`, and optional `order`. Status aliases resolve automatically.
- `add-type` is an idempotent UPSERT keyed on the type name (case-insensitive); re-running it merges aliases and overrides supplied fields while preserving everything else.
- `remove-type <Name>` removes a custom type definition (case-insensitive). Built-in types are refused. It WARNS (non-blocking) with `items_using_type:<N>` when items of that type still exist, then removes the definition.
- `add-status <id>` writes a custom lifecycle status (idempotent UPSERT keyed on the normalized id; re-adding sets `replaced: true`). Roles are validated against the runtime status roles: `draft`, `active`, `blocked`, `terminal`, `terminal_done`, `terminal_canceled`, `default_open`, `default_close`, `default_cancel`.
- `remove-status <id>` removes a custom status. The six built-in statuses (`open`, `in_progress`, `blocked`, `closed`, `canceled`, `draft`) are refused. It WARNS (non-blocking) with `items_using_status:<N>` when items currently use that status.
- Built-in types (Chore, Decision, Epic, Event, Feature, Issue, Meeting, Milestone, Plan, Reminder, Task) are reserved and cannot be redefined or removed.
- `add-field <key>` registers a custom metadata field in `.agents/pm/schema/fields.json` (shape: `{ "fields": [RuntimeFieldDefinition...] }`). Each custom field dynamically registers a CLI flag on create/update (and any other commands you list) so projects can capture typed project-specific metadata without hand-editing JSON. It is an idempotent UPSERT keyed on the normalized key, and refuses keys that shadow a built-in field. It also refuses a field whose key, flag or alias equals a built-in option of a command it is registered for (`schema_field_option_collision`, exit 2): the parser keeps one option per name, so `pm schema add-field full --commands create,list` would make `pm list --full` read as a field filter. Names are compared as the option keys a value is read under, so punctuation counts as a word break (`token.budget` equals `--token-budget`). A field that would share an option with another custom field on a common command is refused as well (`schema_field_shared_option`, exit 2): `cost_2` and `cost2` both take what `--cost2` gives. Such a pair stored by an earlier pm stays as it is. `pm profile apply`, `pm schema rename-field` and an extension that writes the settings refuse a new pair the same way, and `pm validate --check-metadata` reports stored pairs as `validate_schema_field_shared_option:<n>` with rows under `schema_field_shared_options` ([pm-custom-fields-one-option](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-custom-fields-one-option.toon), repository tracker record excluded from npm). The collision refusal names each shadowed option per command and, when some requested commands are free, the narrower `--commands` list. `severity` is the one built-in a field may redefine. `pm profile apply` and `pm schema rename-field` (for the target name, dry run included) refuse the same way, `pm profile lint` reports `field_option_collision`, and `pm validate --check-metadata` reports fields already stored as `validate_schema_field_option_collision:<n>` with rows under `schema_field_option_collisions` ([pm-pta8um](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-pta8um.toon); repository-only tracker record excluded from npm). Each flag and alias must also be one option spelling: a long name without spaces, pipes, commas, `=` or brackets, or a short flag of one dash and one character. A spelling the parser would split (`--alias 'full|deep'` registers a second `--full`) or a malformed short flag (`-xy`) is refused with `schema_field_flag_invalid` (exit 2) by `add-field`, `profile apply` and `rename-field`; `pm profile lint` reports `field_flag_invalid`. A supplied `--cli-flag` or `--alias` that normalizes to nothing (`--cli-flag ' '`) is refused the same way instead of being read as omitted, through the CLI, `PmClient.schemaAddField` (`cliFlag: " "`, `alias: [""]`) and MCP alike ([pm-f0s4g8](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-f0s4g8.toon); repository tracker record, excluded from npm). A short spelling is compared with the command's own short flags (`-p` is `--priority` on create and update), and `-h`/`--help` are reserved on every command as flags and aliases; a key `help` behind another flag (`--cli-flag help-topic`) is free, because the help option never delivers a parsed value ([pm-2nwcgg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2nwcgg.toon); repository tracker record, excluded from npm). `pm validate --check-metadata` reports stored spellings as `validate_schema_field_flag_invalid:<n>` with rows under `schema_field_flag_invalid`, and a stored definition the registry drops or reads only in part, such as an empty flag or a blank alias, as `validate_schema_field_definition_dropped:<n>` or `validate_schema_field_definition_partial:<n>` with rows under `schema_field_definition_losses` ([pm-x9r2h3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-x9r2h3.toon), repository tracker record excluded from npm), and the CLI skips such a spelling when it registers field options, so a stored definition can no longer stop a command from starting or take over help; an SDK caller checks one spelling with `describeFieldFlagSpellingDefect` from `@unbrained/pm-cli/sdk`, which returns the reason or `undefined` ([pm-8patuh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8patuh.toon); repository tracker record, excluded from npm). `list-fields` / `show-field <key>` inspect registered fields; `remove-field <key>` drops one and WARNS (non-blocking) with `items_using_field:<N>` when items still carry a value. See [CONFIGURATION.md](CONFIGURATION.md) for the full `schema/fields.json` format.
- `apply-preset <agile|ops|research>` batch-registers a domain type preset into an already-initialized project (the same vocabulary `pm init --type-preset` seeds); it is idempotent (re-running reports `replaced` entries) and shares its definitions with init.
- `add-type --infer` scans existing item titles for stable `PREFIX-`/`PREFIX:` conventions and proposes them as custom types. It previews candidates by default (dry-run); pass `--apply` to register the non-shadowing candidates and `--min-count <n>` to tune the per-prefix threshold (default 10). Candidates whose name resolves to a built-in type are reported and skipped.
- `rename-type`, `rename-field`, and `remap-status` are lossless migration verbs. The runtime derives a deterministic workspace-and-request-bound migration id for resumable retries; `--migration-id` remains an optional authoritative override for external orchestration. Start with `--dry-run --json` to inspect the derived id, fingerprint, affected count, and ordered per-item changes without persisting a plan. Execution stages the target definition, writes immutable history on every affected item and the workspace stream, then retires the source. A field rename refuses any item that already has the target key; `--type <Type>` optionally restricts a field rename.
- `add-fields --definition <json>` registers several fields at once, or none when one cannot be registered ([pm-gh1969](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1969.toon)). The JSON is an array with one object for each field: `key` and the options of `add-field` as `type`, `commands`, `description`, `cliFlag`, `alias`, `required`, `requiredOnCreate`, `allowUnset`, `requiredTypes` and `definition`. Each item file is read once, whatever the number of fields, and the change is one history record. While the index is current, only files that name one of the fields are decoded; a required field concerns every item. Where there is an index, the registration hands it over to the new schema for every file both schemas read alike, so the next listing decodes only the others; when that is not possible, the registration stands all the same and the next listing builds the index again ([pm-schema-change-keeps-index](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-schema-change-keeps-index.toon), repository tracker record excluded from npm).
- Field flags (`add-field`): `--type <string|number|boolean|string_array|array|object>`, `--commands <list>` (repeatable/comma; defaults to create,update), `--cli-flag <flag>`, `--alias <flag>` (extra CLI flag aliases), `--required`, `--required-on-create`, `--no-allow-unset`, `--required-types <list>`, `--definition <json>`. `array` and `object` accept validated JSON; `string_array` remains the repeatable comma/newline/list-oriented string collection. `--definition` gives the field's value schema, which every create and update value must satisfy. A schema the registry would not read in full (a member outside `type`, `const`, `enum`, `min_length`, `min_items`, `format`, `required`, `additional_properties`, `properties`, `items`, `one_of`, or a root `type` the field cannot store) is refused and nothing is written. A re-run without `--definition` keeps the stored schema, and `show-field` reports it as `value_schema`. Two more refusals protect what is already stored. A field under which an item that is read today would no longer be read is refused with exit 4 and the first five item ids, because such an item could not be repaired through `pm update` either: change or set those values first. The refusal's code is `schema_field_unreadable_items`, and its `details` hold `field`, `total`, a `sample` of at most five `{ id, reason }` entries (as many as fit in 2048 bytes of JSON) and `truncated`, so a caller lists the items without parsing the message ([pm-gh1846](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1846.toon); repository tracker record, excluded from npm). The item reader itself is the judge: every item file it can concern is parsed under the registry as it would be, so the refusal covers a stored value the type or the value schema refuses and a `--required` field that an item lacks. To require a field over existing items, register it without `--required` and with `update` among its `--commands`, set the values through `pm update`, then run `add-field` again with the intended options and `--required`: a re-run replaces the entry, so an option left out returns to its default. Fields that share a stored key are applied in key order, so a later one judges the value as an earlier one already coerced it. A file is read as the read of one item reads it: its bytes must be UTF-8 and its format version one this runtime supports. This is judged whenever the field becomes active or the way the registry reads it changes (type, value schema, requirement), with or without `--definition`. A value is judged as the item file holds it, not as the current definition reads it, so a text that an earlier retype reads as a number is still judged as that text. The files are read from disk. Every one of them is decoded where the registration requires a value; otherwise one that names none of the keys is not, as long as the listing index read the same bytes. This check writes no index. An item file the reader refuses today and would still refuse under the registration, or a type folder that cannot be listed, was not judged, so the registration is refused with exit 4 (`schema_field_unchecked_items`, with `{ path, kind }` sample entries) until it is repaired or removed; `pm validate` gives the reason for each file and names each folder. A registration under which every file reads is not refused, so a retype that makes a stranded item readable again goes through. The items are read once, before the registration is written; an item write that lands between the two is not fenced. A re-run that changes `--type` while the stored schema names another root type is refused with exit 2. The root type is the one the field stores: `array` and `object` store themselves, a repeatable scalar or a `string_array` stores a list.
- Flags: `--description <text>`, `--default-status <status>`, `--folder <dir>`, `--alias <name>` (repeatable), `--role <value>` (repeatable; add-status), `--order <n>` (add-status), migration `--to` / `--migration-id` / `--dry-run`, plus `--author`/`--force` governance flags. Add `--json` for the machine envelope.
- When `pm create`/`pm update` reject an unknown type, the error now points back here: `To register a custom type, run: pm schema add-type "X" (writes .agents/pm/schema/types.json).`

`pm init --type-preset agile|ops|research` registers common domain types during initialization:

- `agile`: Story, Spike
- `ops`: Incident, Runbook
- `research`: Experiment, Hypothesis

The option composes with `--defaults`, `--preset`, `--author`, `--agent-guidance`, and `--with-packages`; re-running it is idempotent and reports `registered_type_preset` in JSON output. Already-initialized projects can adopt the same presets without re-running init via `pm schema apply-preset agile|ops|research`.

## Project Profiles

Tracker references: [pm-v37g](../.agents/pm/features/pm-v37g.toon), [pm-bhmk](../.agents/pm/tasks/pm-bhmk.toon), [pm-j1fj](../.agents/pm/features/pm-j1fj.toon).

`pm profile` composes the schema, config, template, and package primitives into complete project-management archetypes. Where a type preset only registers item types, a profile bundles item types, custom statuses, custom fields, per-type workflows, config knobs, create templates, and recommended packages so a fresh tracker can be tailored to an archetype in one idempotent command.

```bash
pm profile list                  # show built-in archetypes and their composition counts
pm profile show agile            # full composition of one profile
pm profile lint agile            # author-time consistency check (graded error/warning; never writes)
pm profile apply agile --dry-run # preview the diff without writing
pm profile apply agile           # stage every dimension (idempotent; re-runs are no-ops)
```

Built-in profiles:

- `agile`: Story/Spike types, a `review` status, `story_points`/`acceptance_owner` fields, a Story workflow, a `story` template, and offline BM25 search config. Recommends `templates`, `calendar`, `search-advanced`.
- `ops`: Incident/Runbook types, `mitigating`/`monitoring` statuses, `severity`/`service` fields, an Incident workflow, an `incident` template. Recommends `lifecycle-hooks`, `governance-audit`, `calendar`.
- `research`: Experiment/Hypothesis types, an `analyzing` status, `hypothesis`/`method` fields, an Experiment workflow, an `experiment` template. Recommends `search-advanced`, `templates`, `beads`.

Apply reports a per-dimension diff (`added` / `updated` / `unchanged`). Re-applying an already-applied profile performs zero writes. Package recommendations are advisory — apply never installs packages; `pm profile show <name>` lists the suggested `pm package install <spec>` candidates. The same surface is available to agents through the `pm_profile` MCP tool.

`pm profile lint <name>` runs an author-time consistency check on a built-in or extension-contributed profile without touching the tracker, surfacing graded findings: `error` for problems that would make `apply` throw or silently lose data (invalid/duplicate types, statuses, or fields; unknown/invalid config knobs; malformed workflow transitions) and `warning` for structurally-valid but suspicious content (workflows governing or referencing types/statuses the profile never declares, templates creating an undeclared type, a non-canonical profile name, empty title/summary/package spec). It exits non-zero when the profile has any `error`-severity finding (warnings keep it green), so it gates cleanly in CI as `pm profile lint <name>`. The same check is exposed to package authors as the SDK `lintProjectProfile` / `assertProjectProfile` primitives — see [SDK.md](./SDK.md).

Profiles are extensible: a package can ship its own archetype with `api.registerProfile(profile)` (built on the public SDK `defineProjectProfile` primitive — see [SDK.md](./SDK.md)). When the package is active, its profile appears in `pm profile list` (labelled with its source package) and resolves through `pm profile show`/`apply` exactly like a built-in. Built-in names are reserved, so a package profile can never silently shadow `agile`/`ops`/`research`. The bundled [pm-kanban](../packages/pm-kanban/README.md) package registers a `kanban` continuous-flow archetype this way.

## Plan Workflow

`pm plan` is the agent-optimized planning loop built on the first-class `Plan` item type. Plans persist ordered steps, evidence, decisions, discoveries, validation, and resume context. Each mutation appends a history entry; full hash-chain replay is preserved.

Plan creation shares the normal create contract. Governance fields such as `--status`, `--deadline`, `--estimate`, `--acceptance-criteria`, `--assignee`, review/risk fields, comments, notes, learnings, reminders, events, and linked resources are accepted directly and pass through the same strict/progressive schema validation as `pm create`.

Every positional plan action is also a discoverable virtual command path. Use
`pm plan create --help --json` or `pm help plan create --json` for its exact
arguments and effective flags, and use `pm contracts --command "plan create"
--flags-only --json` for the matching machine contract. Root `pm plan --help
--json` publishes the same action inventory under `subcommands`; omitting the
required action fails as `missing_required_argument` before mutation dispatch.

```bash
pm plan create --title "Refactor lock retry" --scope "Improve retry semantics" --harness claude-code --parent pm-epic1 --related pm-rel1,pm-rel2 --claim
pm plan create --title "Fix flaky retry test" --step "Read lock.ts" --step "Write the fix" --step "Run the tests"
pm plan create --title "Investigate release failure" --template bug-investigation
pm plan add-step <plan-id> --step-title "Read lock.ts" --step-body "Inspect retry path" --depends-on pm-task1
pm plan update-step <plan-id> plan-step-001 --step-status in_progress --step-evidence "started reading lock.ts"
pm plan complete-step <plan-id> plan-step-001 --step-evidence "lock.ts read; retry path captured"
pm plan block-step <plan-id> plan-step-003 --step-blocked-reason "waiting on pm-task9 approval"
pm plan link <plan-id> plan-step-002 --link pm-rel3 --link-kind discovered_from --link-note "found related util"
pm plan decision <plan-id> --decision-text "Use exponential backoff" --decision-rationale "Avoid thundering herd"
pm plan discovery <plan-id> --discovery-text "Found existing util in src/util/retry.ts"
pm plan validation <plan-id> --validation-text "Coverage stays at 100%" --validation-command "npm run coverage"
pm plan resume <plan-id> --resume-context "step 2 pending; tests still failing on retry path"
pm plan approve <plan-id> --message "ready to execute"
pm plan materialize <plan-id> --steps plan-step-002,plan-step-003 --materialize-type Task --materialize-parent pm-epic1
pm plan show <plan-id> --depth brief
pm plan show <plan-id> --depth standard
pm plan show <plan-id> --depth deep
pm plan show <plan-id> --fields id,title,steps_summary
```

Subcommand cheatsheet:

| Subcommand        | Purpose                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------- |
| `create`          | Create a Plan item with scope, harness, parent, related, blocked-by, and optional auto-claim |
| `show`            | Progressive-disclosure read (brief / standard / deep) with current step + next-action hints  |
| `add-step`        | Append a step with title/body/owner/status/dependencies/files/tests/docs                     |
| `update-step`     | Patch one step (title, body, status, evidence, owner, blocked reason)                        |
| `complete-step`   | Shortcut for setting a step to `completed` with evidence                                     |
| `block-step`      | Shortcut for setting a step to `blocked` with required `--step-blocked-reason`               |
| `reorder-step`    | Move a step to a new 1-based order                                                           |
| `remove-step`     | Drop a step and renumber remaining steps                                                     |
| `link` / `unlink` | Add or remove `linked_items` on a step (with optional `--promote-to-item-dep`)               |
| `decision`        | Append a decision log entry (decision/rationale/evidence)                                    |
| `discovery`       | Append a discovery log entry                                                                 |
| `validation`      | Append a validation check (text/command/expected)                                            |
| `resume`          | Replace the resume-context summary for stateless agents                                      |
| `approve`         | Move `plan_mode` to `approved` (default) or any other mode via `--mode`                      |
| `materialize`     | Create real pm items (default `Task`) from selected steps with bidirectional links           |

Invariants:

- Exactly one step is `in_progress` per Plan; pass `--allow-multiple-active` for explicit parallel branches.
- `create --template <name>` seeds ordered pending steps from a built-in template. Available templates are `bug-investigation`, `feature-implementation`, and `refactoring-sprint`; templates cannot be combined with explicit `--step` or `--step-title` values.
- Blocking a step requires `--step-blocked-reason` (or an already-recorded reason).
- `create` accepts repeated `--step <title>` flags to seed ordered steps in argv order (values are never comma-split). When `--step-title` is also given it becomes the first step. Per-step detail flags (`--step-body`, `--step-status`, `--file`, ...) apply to a single initial step only; combining them with multiple `--step` values is a usage error — create the plan first, then refine steps with `add-step`/`update-step`. On step subcommands a single `--step` value still aliases `--step-title`.
- `materialize` adds `discovered_from` + `parent` to each new item and an `implements` link back on the source step plus a `child` dependency on the Plan.
- Promoting a step link preserves its semantic kind. `depends_on` normalizes to the canonical top-level `blocked_by`; `implements` and `verifies` remain first-class directed dependency kinds available to SDK relationship registries and graph consumers.
- Search keyword corpus includes plan_scope, step titles/bodies, decisions, discoveries, validation, and step linked items.

`pm close delete <id> --json` reports an explicit `outcome` (`deleted` or `would_delete`), `deleted` boolean, and `previous_status`. Compact and `--id-only` output use the mutation outcome as `status`, so agents never mistake the deleted item's former lifecycle state for the delete result.

## Machine Contracts

```bash
pm contracts --json
pm contracts --summary --json
pm contracts --command create --flags-only --json
pm contracts --action create --schema-only --json
pm help create --json
```

Agents should use runtime contracts instead of hard-coding flag lists. Contract output includes extension-provided command surfaces when active.
Extension policy tokens are explicitly scoped by
`extension_contracts.policy_mode_scope` and `trust_mode_scope`.
Project-governance setters use the separate `governance_contracts` value
domains; in particular, workflow enforcement is `off|warn|strict`, not the
extension policy token `enforce`.
Use `pm contracts --summary --json` first when bootstrapping in a tight context
window. `command_summaries` contains one row per registered command path,
including aliases and namespace children, with a meaningful intent plus
`default_max_estimated_tokens`. The low-token summary intentionally does not
repeat the 32 virtual positional Plan, Assurance, and workspace-snapshot action rows;
`grammar_contracts.positional_action_count` and `positional_action_parents`
retain their complete discoverability and route callers to root help. A
command-scoped contract for an exact action restores its typed positional
signature, exact flags, provenance, and format-specific TOON/JSON ceilings.
Package commands contribute their intent through command registration (falling
back to the registered description), so agents never need a generic
`Inspect flags.` placeholder. Request heavier command-specific flags or schemas
only after selecting the exact path.

A command-scoped contract lists two row sets: `flags`, the options the command
declares, and `inherited_flags`, the host flags it accepts from the root program,
each marked `owner: "host"`
([pm-6vk110](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-6vk110.toon),
tracker record excluded from npm). A core command inherits `--json`, `--quiet`,
`--pm-path`, `--no-extensions` and the other reserved host flags; the read-output
controls (`--output-include`, `--output-limit`, `--output-budget`,
`--output-session`, `--output-cursor`, `--output-row-contract`) appear only on
read surfaces, because every other core command refuses them with
`read_output_surface_unsupported`. `--expect-hash` follows the runtime's
admission rule: it is omitted and refused with `expect_hash_requires_mutation`
on reads, the static package inventory and read-only subcommands such as
`files lookup`, and on native writers that write no existing item (`create`,
`copy`, `config`, `gc`, `profile`); on `schema` it is listed with the
condition that only `rename-field`, `rename-type`, `remap-status` and
`policy-approve` admit it (see
[pm-oehf5s](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oehf5s.toon),
tracker record excluded from npm). A host
flag the command publishes itself, such as `close --author` or an
`--output-format` encoding row, stays in `flags` and is not repeated. Under the
default output budget a command-scoped contract keeps every declared flag and
sheds inherited rows and per-flag invocation detail first. `pm help <command> --json` lists the same
rows as `inherited_options`. An unscoped catalog omits the core rows instead of
repeating them on every command and says so in
`core_inherited_flags_omitted_reason`.

Executable subcommands have their own entries, so `pm contracts --command "files
discover"` and `pm contracts --command "files lookup"` publish exactly the flags
those parsers accept, and the `files` entry lists only what `pm files <id>`
accepts. A census over the command tree fails when an executable command has no
entry, or when a contract row and the parser disagree
([pm-9ke7h9](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-9ke7h9.toon),
tracker record excluded from npm). An invalid-value refusal offers an executable
retry only when it can bind the refused flag, from the producer's field or the one
supplied flag its message names, and rewrites only that flag's value; a missing or
ambiguous binding withholds the retry and keeps the help and contract guidance
([pm-s1fw0x](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-s1fw0x.toon),
tracker record excluded from npm).

## Completion

`pm completion` is provided by the optional `guide-shell` package (`pm package install guide-shell --project`).

```bash
pm completion bash
pm completion zsh
pm completion fish
```

Generated completions resolve tags lazily by default. Use `--eager-tags` only when embedding static tags is required.
