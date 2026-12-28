# Agent Guide

This guide is optimized for coding agents that need to understand and mutate repository work with minimal context.

## Agent Quick Context

Run this before heavy work. The first call is the canonical cold start. Then run the request-specific duplicate and ownership checks before item mutation:

```bash
pm context --for orient
pm search "<request keywords>" --limit 10
pm list --status open --limit 20
pm list --status in_progress --limit 20
```

Run the optional guidance setup commands only when needed:

```bash
pm init --agent-guidance status
pm package install guide-shell --project
pm guide workflows
```

The completed-task replay gate selects that one-call protocol from equivalent fixed-corpus candidates: 1,055 estimated tokens versus 2,293 for the historical four-read sequence and 4,798 for `contracts --summary` plus `next`. The reviewed numbers and per-step receipts live in [the published token baseline](agent-task-token-baseline.json).

If a relevant item exists, reuse it. If not, create a parent lineage, then create and claim the child implementation item.
When AGENTS/CLAUDE guidance is missing, use `pm init --agent-guidance add` to inject compact workflow guardrails, or `pm init --agent-guidance skip` to persist an explicit decline.

Tracked documentation work: [pm-u9d0](../.agents/pm/epics/pm-u9d0.toon).

## Canonical Loop

1. **Orient**

```bash
pm context --for orient
pm search "<keywords>" --limit 10
pm list --status open --limit 20
pm list --status in_progress --limit 20
```

2. **Create only when necessary**

```bash
pm create --create-mode progressive \
  --title "..." \
  --description "..." \
  --type Epic \
  --status open \
  --priority high \
  --comment "created_at=now,text=Duplicate check evidence: ..."
```

Priority accepts either numeric `0..4` or named aliases `critical`, `high`, `medium`, `low`, and `minimal`.

Repeated singular/plural list flags accumulate, so `--tag a --tag b` is equivalent to `--tags a,b` (same for `--status` and `--fields` on read commands). You no longer have to pre-join values into one comma list, and `list`/`search` accept `--tags` as a never-block alias for the canonical read filter `--tag`.

`--tags` REPLACES the whole tag list. To edit tags without restating the full set, prefer `--add-tags <value>` (adds without replacing) and `--remove-tags <value>` (prunes) on `create`/`update`/`update-many` (both repeatable). A comma or a semicolon separates tags, so a list copied from compact output, which joins tags with `;`, stores the same separate tags. An array states each tag exactly, whether it is an MCP, batch or SDK value or JSON text on the command line: `--remove-tags '["a;b"]'` removes one tag that holds a semicolon. `pm validate --check-metadata` lists items that store such a tag under `combined_tags`, each with the command that splits it when that command is certain to reach the item. `--remove-tags` is `update`/`update-many` only. Also note `--expected`/`--actual` are short aliases for `--expected-result`/`--actual-result` on these commands, matching `pm close`.

`--acceptance-criteria`/`--ac` likewise explicitly REPLACES the whole criteria value and cannot be combined with `--add-ac` or `--remove-ac`. Prefer `--add-ac <text>` (appends one criterion; deduped on exact text) and `--remove-ac <text>` (removes one criterion by exact text) on `update`/`update-many` so concurrent branch edits with disjoint additions merge instead of clobbering. Every removal must match or the complete mutation fails atomically with structured unmatched-selector recovery. Acceptance criteria use semicolons as storage boundaries, so one criterion cannot itself contain a semicolon.

Local dependency targets supplied to `create`, `update`, or `update-many` must already exist. Mark cross-workspace targets with `source_kind=external`; reserve `--allow-unresolved-deps` for deliberate staged imports and retain its structured warning as evidence.

```bash
pm update <item-id> --add-tags urgent,backend   # keep existing tags, add two
pm update <item-id> --remove-tags stale          # drop one, keep the rest
```

Create hierarchy from broad to narrow: `Epic` -> `Feature` -> `Task` or `Issue`. Use `--parent <id>` for child items.

3. **Claim**

```bash
pm claim <item-id>
pm update <item-id> --status in_progress --message "Start implementation"
```

4. **Clarify**

```bash
pm update <item-id> --description "..." --ac "..." --estimate 90
pm append <item-id> --body "Implementation notes..."
```

5. **Link execution context**

```bash
pm files <item-id> --add path=src/app.ts,note="entrypoint"
pm files <item-id> --add src/app.ts --note "entrypoint"
pm docs <item-id> --add path=docs/COMMANDS.md,note="public docs"
pm test <item-id> --add command="npm test -- app",timeout_seconds=240
```

Link the test command of your own project; `npm test -- app` is an example.

6. **Record progress**

```bash
pm comments <item-id> "Implemented the retry path."
pm notes <item-id> --add "Design rationale or tradeoff."
pm learnings <item-id> --add "Durable lesson for future work."
```

7. **Validate and close**

```bash
pm test <item-id> --run --progress
pm comments <item-id> "Evidence: linked test passed."
pm close <item-id> "Acceptance criteria met; verification passed." --resolution "Delivered behavior" --expected "Required outcome" --actual "Verified outcome" --validate-close warn
pm release <item-id>
```

If a successful warning close omitted evidence, use its `follow_up.suggested_command_args`
to append an evidence update while preserving the original close event. Failed closes
retain `recovery.suggested_retry_args`. See
[Close Evidence Recovery](CLOSE_EVIDENCE_RECOVERY.md).

For real subprocess tests, set `cwd`, `PM_PATH`, and `PM_GLOBAL_PATH` to the
fixture's temporary workspace and trackers. This also isolates bootstrap and
implicit discovery reads. Disable external probes with
`PM_AGENT_PROBES=0` when testing deterministic process output.
When testing conflicting ambient context, preserve that deliberate input in the
fixture. CLI and MCP dispatch scope SDK identity signals to the resolved tracker;
tests compare complete history bytes while the unrelated tracker's claims change.

## Token-Minimal Retrieval

| Need                                 | Command                                                                                                                                                    |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The single next action + why         | `pm next` (concrete ready leaves first; completed-container closeout rows surface only when no leaf work is ready; `--ready-only` for the tightest output) |
| Next ready work in one epic          | `pm next --parent <id>`                                                                                                                                    |
| Canonical cold-start orientation     | `pm context --for orient` (1,055 estimated tokens on the fixed 101-item replay corpus)                                                          |
| Next work and agenda                 | `pm context --limit 10`                                                                                                                                    |
| Comprehensive whole-tracker snapshot | `pm context --depth full` (every section, no per-section row cap)                                                                                          |
| Status of one epic/subtree           | `pm context --parent <id> --depth deep`                                                                                                                    |
| Relevant items                       | `pm search "<keywords>" --limit 10` (keyword hits are score-ranked; keyword mode defaults to 50 results, `result.total` reports the full pre-limit count)  |
| Require every query token            | `pm search "<keywords>" --match-mode and` (hard-filter; `exact` = contiguous phrase; default `or` adds an all-terms ranking bonus)                         |
| Just the match count                 | `pm search "<keywords>" --count` (no hit rows; `count`/`total` carry the matched total)                                                                    |
| Per-query score threshold            | `pm search "<keywords>" --min-score 5` (overrides settings `search.score_threshold` for this query)                                                        |
| Every matched row (no cap)           | `pm list --all --no-truncate --brief` (`result.total` reports the full count when a `--limit`/`--offset` truncates)                                        |
| Item bodies in bulk (one call)       | `pm list --status open --json --include-body` (avoids one `pm get` per item)                                                                               |
| Open work only                       | `pm search "<keywords>" --status open` (drops closed-history noise; did-you-mean on typos)                                                                 |
| Scope search like list               | `pm search "<keywords>" --type Task --assignee <name> --parent <id>` (full `pm list` filter parity)                                                        |
| Items changed since last window      | `pm list --all --updated-after <prev-run-ISO> --brief` (relative `-2h`/`-7d` also work)                                                                    |
| Open items changed today             | `pm list --status open --today --brief` (local-midnight shorthand; mutually exclusive with `--updated-after`)                                              |
| Items changed recently               | `pm list --all --recent --brief` (last seven days; mutually exclusive with `--updated-after`)                                                              |
| Single item                          | `pm get <id>`                                                                                                                                              |
| Full machine payload                 | `pm get <id> --full --json`                                                                                                                                |
| Command flags                        | `pm <command> --help --json`                                                                                                                               |
| Command intent map                   | `pm contracts --summary --json` (one command plus terse intent per row; use before command-scoped contracts)                                               |
| Low-noise machine contracts          | `pm contracts --command <command> --flags-only --json`                                                                                                     |
| Semantic index refresh               | `pm reindex --mode semantic --progress` (stale-first by default; add `--full` to force full rebuild; requires the `search-advanced` package)               |
| Timeline                             | `pm activity --id <id> --limit 20`                                                                                                                         |
| Audited history redaction            | `pm history-redact <id> --literal "<secret>" --replacement "[redacted]" --dry-run`                                                                         |
| Audited history re-anchor            | `pm history-repair <id> --dry-run` (clears drift flagged by `pm health`/`pm validate`)                                                                     |
| Register custom item type            | `pm schema add-type <Name> --description "<text>" --default-status open` (then `pm create <Name> "..."`)                                                   |
| Remove custom item type              | `pm schema remove-type <Name>` (warns if items still use it; built-ins refused)                                                                            |
| Register custom status               | `pm schema add-status <id> --role <active\|terminal\|...> --alias <name> --order <n>`                                                                      |
| Remove custom status                 | `pm schema remove-status <id>` (warns if items use it; built-in statuses refused)                                                                          |
| Agent plan create                    | `pm plan create --title "<scope>" --harness claude-code --scope "<short>" --claim`                                                                         |
| Agent plan create with steps         | `pm plan create --title "<scope>" --step "<step 1>" --step "<step 2>" --step "<step 3>"` (repeated `--step` seeds ordered steps)                           |
| Agent plan step update               | `pm plan update-step <plan-id> plan-step-001 --step-status in_progress --step-evidence "<short>"`                                                          |
| Agent plan read                      | `pm plan show <plan-id> --depth brief` (or `--fields id,title,steps_summary`)                                                                              |
| Materialize plan steps               | `pm plan materialize <plan-id> --steps plan-step-002 --materialize-type Task`                                                                              |
| Dependencies                         | `pm deps <id> --format tree`                                                                                                                               |
| Graph queries                        | `pm graph successors <id> --limit 20` (also `ancestors`, `paths`, `impact`, `analyze`, `audit`, `communities`, `redundancy`, `dominators`, `plan`)         |
| Bulk update by id allowlist          | `pm update-many --ids pm-a,pm-b --priority 1 --dry-run` (preview, then drop `--dry-run`)                                                                   |
| Audited bulk close (sprint closeout) | `pm close-many --filter-sprint <s> --reason "<text>" --dry-run` (full `pm close` semantics per item; `--rollback <id>` to undo)                            |
| Local docs routing                   | `pm install guide-shell --project`, then `pm guide <topic>`                                                                                                |
| Compact mutation echo                | `pm --no-changed-fields create "..."` (drops the redundant `changed_fields` array, keeps `changed_field_count`)                                            |
| Minimal mutation echo                | `pm --id-only create "..."` (prints only id and status for single-item mutations)                                                                          |
| Duplicate close                      | `pm close <duplicate> --duplicate-of <canonical>` (or `-d <canonical>`)                                                                                    |
| Long body from a file                | `pm create <Type> "<title>" --body-file ./spec.md` (also on `pm update`; mutually exclusive with `--body`)                                                 |
| Close with short flags               | `pm close <id> -r "<reason>"` / `-m "<history msg>"` / `-d <canonical>`                                                                                    |
| Close via resolution only            | `pm close <id> --resolution "<summary>"` (used as the close reason when one is required)                                                                   |

Default TOON output is preferred for model-readable loops. Use `--json` only when strict parsing is needed.

`list`/`search` compact mode is intentionally token-light: it returns compact items plus only active filters (and runtime schema filters when present), omitting default projection/sorting/now trailer metadata.

Over MCP the mutation tools (`pm_create`/`pm_update`/`pm_append`/`pm_close`, and `pm_run` for `update-many`) are already compact by default: they return `changed_field_count` instead of the full `changed_fields` array. Pass `fullChangedFields=true` only when you need the explicit field-level delta, or `idOnly=true` for single-item id/status output.

`pm create --parent <id>` fails fast when the parent cannot be found. Use `--allow-missing-parent` only for deliberate imports or staged backlog reconstruction.

To record many items at once (triage imports, review-thread capture, plan expansion), do not loop `pm create`: write one record per line and commit them in one workspace transaction with `pm item mutate --from items.jsonl --json` (`--dry-run` first). Records use `pm create` field names, `@row-<n>`/`@ref` references link records to each other, and `--upsert-key <field>` turns records that match an existing item into updates. `pm create many` refuses with this route.

The default transaction id derives from the exact document bytes, so even a formatting-only edit selects a new id. To replay a committed import, reuse its transaction id and keep the resolved mutation plan unchanged. For formatting-only edits, pass the original id explicitly with `--transaction-id <id>`; replay still requires the same resolved plan. See [Bulk creation](COMMANDS.md#bulk-creation-pm-create-many-route).

## Guide Routing for Agents

Use the canonical [guide topic map](README.md#guide-topic-map) when local in-CLI documentation routing is useful.

## Ownership Rules

- Claim before heavy edits.
- `pm claim <id>` is an atomic test-and-set. A non-terminal item already held by a different principal refuses with `already_claimed_by` and names the holder in typed fields (`claimed_by`, `claim_source`, `claimed_at`); the same principal re-claiming is a no-op.
- Pass `--if-available` to treat a held item as a skip (`skipped: true`, exit 0) instead of a failure, for example when several agents pull from one queue. The terminal check runs first, so a terminal item still refuses without `--force` even when `--if-available` is set.
- The refusal also carries `claim_activity`: the holder's `claim_age_hours`, `last_activity_at` (the newer of the item's `updated_at` and its latest substantive history entry: a restore writes an older `updated_at` and counts, a compaction baseline counts with the newest work it pruned, and maintenance such as the `history-compact` audit entry does not), `idle_hours`, the holder's activity `state`, and the `stale_policy` it was judged against (`mutation_guard.stale_in_progress_hours`, default 72, with `stale` and `eligible_at`). `state` is `stale` or `active` when the recorded activity can be judged, and `unknown` when the history is unreadable (`history_unreadable`), cannot prove idleness (`unproven_activity`), or records no valid activity time; text refusals then print `activity unknown` with the cause instead of calling the holder active ([GH-1774](https://github.com/unbraind/pm-cli/issues/1774)). `pm next` reports `claimed_at`, `idle_hours` and `stale` on each `held_by_others` row.
- Pass `--takeover-stale` to take over a claim whose holder has recorded nothing for at least that threshold. An active or too-recent claim refuses with `stale_claim_takeover_refused`, writes nothing, and names when it becomes eligible. The decision is made under the item lock, which serializes it with the holder's mutations: a renewal recorded before the takeover takes the lock is seen and refuses the takeover, and one that arrives after it lands on the new holder's claim. A history stream that exists but cannot be read is never judged stale: the refusal is still `stale_claim_takeover_refused`, with `claim_activity.history_unreadable: true` as its evidence. The takeover anchors on the holder's own claim record, so it also refuses when that record is missing or was folded into a compaction baseline, or when a salvage, repair, redaction, merge reconcile or workspace restore after the claim discarded or rewrote records (`claim_activity.unproven_activity`). The holder can release such an item, or a coordinated `--force` can take it. A permitted takeover records `previous_holder`, `new_holder`, `last_activity_at`, `idle_hours`, `threshold_hours` and the policy in the claim history entry's `context.stale_claim_takeover`, and returns the same receipt as `takeover`. Combined with `--if-available`, an active claim is skipped instead of refused. It cannot be combined with `--force` or `--next`.
- Use `--force` only for a coordinated takeover of another owner's claim; it is also required to claim terminal items, and to override stale locks when the `governance.force_required_for_stale_lock` policy is enabled (the `minimal` and custom governance presets can disable it). Never force a takeover without explicit approval.
- Release when pausing, handing off, or after close. A close already ends the holder's claim, so the release after it changes nothing. If another principal claims the item between your close and your release, your release leaves that claim in place under every ownership policy, `--force` included. It writes nothing and reports `release_claim_ended_by_close:<id>:<holder>` ([GH-1774](https://github.com/unbraind/pm-cli/issues/1774)). The protection relies on the item's history proving that a close ended your claim. If `pm history-compact` has folded your claim and the close into a baseline, or the stream cannot be replayed, the ownership policy applies as for any other non-holder release. The new holder releases its own claim. A `--handoff` or `--pause` release in that state is refused with `release_claim_ended_by_close` before any write, because it would move another holder's work. A pause's status write is bound to the item state the pause judged: if a claim, close or reopen lands in between, the write refuses with `pause_item_changed` and nothing changes.

### Implementation-to-verification handoff

Tracked by [pm-gh1465](../.agents/pm/features/pm-gh1465.toon).
Projects define their own queues using the existing schema primitives:

```bash
pm schema add-status review --role active --description "Implementation complete; awaiting verification"
pm release <item-id> --handoff review --message "Implemented X; verify with the linked regression"
pm list --status review
```

Handoff requires a claimed, non-terminal item and an evidence message. It changes
the status and releases ownership in one history event, preserving workflow
transition and approval policies. It cannot be combined with `--pause` or target
the configured in-progress or a terminal status. The result includes `handoff`
with the source status, destination status, and evidence message. No fixed review
state is added to projects. `pm context` retains the queue's status while counting
it separately from in-progress work; use `pm list --status review` to select the
verification queue. A verifier can claim it, close with normal evidence, or use
`pm claim <item-id> --start` when rework begins. `pm item reopen` remains for
terminal items. SDK `client.release(id, { handoff: "review", message: "..." })`
and MCP release options use the same atomic transition.

## Reviewed Delivery Closeout

Before closing repository defects, set `escape_class` and structured
`gate_evidence` through `pm update` as described in
[Defect Evidence](https://github.com/unbraind/pm-cli/blob/main/docs/DEFECT_RECURRENCE.md#defect-evidence-on-pm-items) (repository-only, excluded from npm).
Run `pnpm quality:defect-evidence` after the terminal transitions: a static
gate run before closure cannot validate evidence required only for closed items.
An item that fixes an issue the observability system reported joins it in
`observability_issues`, and the disposition is recorded after the close with
`node scripts/release/observability-disposition.mjs --apply --item <id>`, which
handles only that item's joins; without `--item` every pending join in the
tracker is handled. Run it as the last step before the merge, when the pull request is otherwise ready: from that
moment the release gate no longer reads the issue as unresolved, so a cut that
runs before the merge is not held by it. Run `pnpm quality:defect-evidence`
again afterwards: until the disposition is on the item, the check reports
`missing_disposition` for it. See
[Observability Issue Joins](https://github.com/unbraind/pm-cli/blob/main/docs/DEFECT_RECURRENCE.md#observability-issue-joins) (repository-only, excluded from npm).

Treat PM evidence, item closure, and the generated changelog as part of the
reviewed change. Add all evidence known before merge to the active branch,
close and release the item there, regenerate `CHANGELOG.md`, and include those
artifacts in the same pull request.

If evidence depends on the merge commit SHA or a post-merge hosted result, use
a normal `main`-based follow-up pull request for the repository mutation. Never
push tracker-only or changelog-only closeout directly to `main`: that direct
commit becomes the release candidate but has no reviewed analyzer provenance,
so `Release analyzer readiness (main)` must refuse it. Record external
post-merge observations on GitHub without changing repository state when no
tracked closeout update is required. See [Releasing](https://github.com/unbraind/pm-cli/blob/main/docs/RELEASING.md#reviewed-delivery-closeout) (repository-only, excluded from npm)
for the release contract.

## Review and Analyzer Proof

Use the [review helper](../scripts/reviews/pr-review-loop.mjs) to wait for
terminal checks, then inspect its paginated inventory of comments, reviews,
inline threads, edits, reactions, and resolution state. Inspect failed-check
details in the receipt even when the helper itself exits successfully.

```bash
node scripts/reviews/pr-review-loop.mjs watch --pr <number> --repo unbraind/pm-cli --interval 60
node scripts/release/hosted-analysis-gate.mjs --repo unbraind/pm-cli --sha <full-40-character-head-sha> --json
```

Both receipts must pass for the exact current head before merge. A successful
CodeFactor check can still contain a notice: the stricter analyzer gate requires
zero outstanding annotations and verifies branch protection. The required check
`Gates (static)` applies the same rule to the findings of the pull request head
through `--pull-request-head` ([pm-vketwv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-vketwv.toon)).
Do not substitute a green check conclusion for that proof. This escape and its
correction are recorded in [pm-08mt4k](../.agents/pm/issues/pm-08mt4k.toon).

Use the helper's `acknowledge-inline` operation for actionable inline findings
and `acknowledge` for top-level comments or review summaries. Rate valid feedback
positively and explain false or stale findings on their actual review surface.
After each push, request the reviewers again and wait for terminal results;
provider quota or skipped reviews are limitations, not approvals. Before merge,
run `inventory` once more to catch new or edited feedback, and require all
findings to have an explicit disposition. Compare each artifact's `revision`
and pass it as `--revision` when acknowledging feedback, so edited bodies get
fresh decisions and retrying a handled revision adds no duplicate reply.
See [Review Loop](https://github.com/unbraind/pm-cli/blob/main/docs/PR_REVIEW_LOOP.md) (repository-only, excluded from npm) for the revision and reply contracts.

## Documentation Rules for Agents

- Keep [README](../README.md) short.
- Put details in focused docs under `docs/`.
- Keep reusable workflow prompts in `.agents/skills/*` and route via `pm guide skills` after `guide-shell` is installed.
- Use relative links such as `[Command Reference](COMMANDS.md)`.
- Add tracker references near the top of new docs when a task created the change.
- Link docs back to the active item with `pm docs`.
- Do not link public docs to ignored local operations artifacts or private evidence logs.

## Scheduling and Handoff

Read [SDK execution contracts](SDK_EXECUTION_CONTRACTS.md) before building an
agent work allocator. Use `next` and `claim --next` for executable work; inspect
`decision_needed`, `gate_needed`, and `containers` when no recommendation is
available. Only opt into those buckets when the current task calls for them.
Use `pause-task` to stop work; `release` alone preserves in-progress status.
Context summary totals describe the matching population, while `returned_focus`
describes the bounded selection.

## Safe Defaults

Use these defaults unless the task requires otherwise:

- Automatic supported-harness attribution for mutations; use `--author` only
  when an explicit override is required.
- The test command that the project itself declares, linked with `pm test <id> --add` and run with `pm test <id> --run`.
- `pm validate --check-resolution --check-history-drift` before closing broad work.
- `pm history-redact <id> --dry-run` before rewriting sensitive history payloads, then rerun without `--dry-run` once scope is confirmed.
- `pm history-repair <id> --dry-run` when `pm health` or `pm validate --check-history-drift` report drifted streams; it re-anchors the hash chain and reconciles with the on-disk item without touching item content. Rerun without `--dry-run` to apply.
- `pm merge reconcile --dry-run --json` after a branch merge that touched tracker data. Review every discarded-value receipt before applying; a lossy reconciliation requires the explicit `--force` acceptance flag. `history-repair` alone does not settle merge receipts.
- `pm schema list` and `pm schema show <Type>` before creating custom-domain work; they show built-in, persisted custom, and extension-provided item types without reading schema files by hand.
- `pm schema add-type <Name>` when `pm create`/`pm update` reject a project-specific type as invalid; it registers the type in `.agents/pm/schema/types.json` so `pm create <Name> "..."` works. Built-in types are reserved; the upsert is idempotent. `pm schema remove-type <Name>` removes a custom type (warns, non-blocking, if items still use it).
- `pm schema add-status <id> --role <role>` / `pm schema remove-status <id>` manage custom lifecycle statuses in `.agents/pm/schema/statuses.json`; roles come from the runtime status-role vocabulary, the upsert is idempotent, and built-in default statuses cannot be removed. `pm schema list` now reports statuses (builtin vs custom) alongside types.
- `pm init --type-preset agile|ops|research` for new projects that should start with domain item types instead of generic tasks only.
- `pm init` maintains a fenced `.gitignore` block for `.agents/pm/runtime/`, `.agents/pm/search/`, and `.agents/pm/locks/`. If those caches were committed before initialization, remove them from the index once with `git rm -r --cached .agents/pm/runtime .agents/pm/search .agents/pm/locks`.
- After switching embedding provider/model, run `pm reindex --mode semantic --full` or `pm reindex --mode hybrid --full` to rebuild vectors completely; `pm reindex --mode keyword` ignores `--full` and now warns when ledger identity drift is detected.
- `pm normalize --dry-run --json` before lifecycle metadata cleanups (requires the `governance-audit` package).
- `pm health --check-only` when inspecting repository health without refresh side effects.
- Mistyped command names get a `Did you mean: <command>?` hint, including typos of the executable shortcut aliases — `pm shwo <id>` suggests `get` (the canonical of `show`/`view`), and `pm comemnt` suggests `comments`.

## Multi-Branch and Worktree Workflows

Concurrent agents work on ordinary Git branches/worktrees; tracker artifacts need the semantic merge contract from [Merge Safety](MERGE_SAFETY.md). The short loop:

- After a fresh clone or new worktree, run `pm merge install` once so the field-aware merge drivers back the committed `.gitattributes` fence.
- After every merge that touches `.agents/pm`, run `pm merge reconcile --dry-run --json`, review the receipt classification, then apply `pm merge reconcile`. Add `--force` only after explicitly accepting or re-applying every discarded scalar value. Finish with `pm validate --check-storage-integrity --check-history-drift`, then `pm history <id> --verify --strict-exit` for each affected stream (`_workspace` for workspace state).
- Repositories fanning out many branches between merges should raise id entropy: `pm config project set ids_token_length 6`.
- Use `--add-ac`/`--remove-ac` (not `--ac`) so concurrent acceptance-criteria edits merge instead of clobbering.

## Self-Repair Remediation

When gating on `pm health` / `pm validate`, read the executable fix command from the output instead of hardcoding a warning-code-to-command mapping:

- `pm health --json` per-check `details.remediation_map` maps each warning-code prefix to a `pm` fix command (for example `{ "history_drift_missing_stream": "pm history-repair <id>" }`). It is present in default/`--full` output and omitted in `--brief`/`--summary`. With more than one drifted stream the history_drift commands point at `pm history-repair --all` (one audited bulk pass) instead of the per-item template.
- `pm health` includes a read-only `locks` check (stale/unreadable/unparseable lock counts using the same classification `pm gc --scope locks` acts on); `locks_stale_count:<n>` remediates via `pm gc --scope locks`, `locks_unreadable:<n>` via `pm gc --scope locks --dry-run`.
- `pm validate --fix-hints` (read-only) adds `details.fix_hints[]` to each failing check — a uniform list of executable `pm` commands for that check's findings.
- `pm validate --auto-fix` applies the safe, deterministic subset of those fixes itself (resolution/close_reason backfills derived from the item's own fields) and reports every action in `fixes.planned_fixes[]` / `applied_fixes[]` (item id + field + equivalent `pm` command). Preview with `--dry-run`. Two scopes are gated (opt-in): structural lifecycle fixes (reparent an active child off a terminal parent, or clear the parent link) behind `--fix-scope lifecycle`, and per-type `estimated_minutes` backfills behind `--fix-scope estimates` (config-driven defaults via `validation.estimate_defaults_by_type`). Gated fixes appear in `planned_fixes[]`/`gated_fixes[]` until granted. `--fix-scope` is an exact allowlist (default: `metadata`, `resolution`), so `--fix-scope estimates` applies only estimate fixes. Acceptance criteria are deliberately hint-only (no deterministic source to derive from). Auto-fix never closes or deletes items.
- `pm validate --check-files` reports `details.missing_linked_path_rows` — owner attribution for every stale linked path (`<path>:<classification> owner=<id> status=… field=files|docs` one-liners by default; `--verbose-file-lists` for the full `{ path, classification, items: [...] }` objects) so an agent can fix the right item without a reverse lookup.
- `pm validate --prune-missing` removes stale linked-file/doc LINKS whose paths classify as `deleted` (no same-basename candidate left in the workspace scan); `moved` paths keep their relink candidate in `details.missing_linked_path_classifications` instead of being pruned. Honors `--dry-run`; never touches real files.

Both draw from the same remediation registry, so an agent can substitute the concrete `<id>` and run the command to auto-repair findings. Extension health checks expose their remediation under `details.triage.remediation` instead. See [Command Reference](COMMANDS.md#self-repair-remediation).
