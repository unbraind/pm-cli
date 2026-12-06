# Defect Recurrence and Boundary Evidence

Tracked by [pm-1qkivy](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-1qkivy.toon), [pm-rtn5h6](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-rtn5h6.toon), [pm-0pzgit](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-0pzgit.toon), [pm-7c27ep](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7c27ep.toon), [pm-h8tpeh](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/features/pm-h8tpeh.toon), [pm-003j](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-003j.toon), and [pm-xcndcu](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xcndcu.toon). These tracker records are repository-only and excluded from npm.

## Agent Quick Context

`pm` treats project management as context management. A resolved defect is therefore not only a closed item: it is durable context that should select the checks most likely to prevent the same failure from recurring.

The public SDK provides four composable contracts:

- a captured-boundary registry that rejects self-generated fixtures, unsafe samples, missing samples, and expired waivers;
- a defect-evidence ratchet that requires a typed escape class plus a gate improvement or reviewed, expiring waiver on new terminal defects;
- a versioned recurrence index that maps proposed files, packages, PM items, tags, and error codes to shared local and hosted checks;
- a complete-population recurrence coverage report with bounded, resumable evidence rows.

The CLI and MCP use the same SDK action path. Repository policy can be replaced by a package or workspace policy without changing the analyzer.

## Public SDK

Import the governance surface from the package root or the narrow governance entrypoint:

```ts
import {
  analyzeDefectChangeRisk,
  buildDefectRecurrenceIndex,
  evaluateBoundaryFixtures,
  evaluateDefectGateEvidence,
  parseDefectRecurrencePolicy,
  type DefectChangeRiskInput,
  type DefectRecurrencePolicy,
} from "@unbrained/pm-cli/sdk/governance";

const policy: DefectRecurrencePolicy =
  parseDefectRecurrencePolicy(serializedPolicy);
const index = buildDefectRecurrenceIndex(policy, pmItems, {
  previous_index: previousIndex,
  changed_item_ids: changedItemIds,
});
const change: DefectChangeRiskInput = {
  files: ["src/sdk/governance/assurance-action.ts"],
  item_ids: ["pm-1qkivy"],
};
const report = analyzeDefectChangeRisk(index, change, { limit: 25 });
```

The index and report are deterministic. `policy_fingerprint` identifies the versioned policy; `index_fingerprint` also covers the sparse PM item-to-family contributions. Continuation cursors bind to the latter, so a cursor cannot silently continue against changed context.

Each report explains its exact matching signals, returns deduplicated local and hosted checks, and includes a small cost receipt. Package authors may keep their own recurrence policy and feed the same SDK from a custom command, extension, CI adapter, or application.

File-pattern evaluation is tracked by [pm-0vqbl5](../.agents/pm/tasks/pm-0vqbl5.toon).
Patterns treat punctuation and literal NUL characters literally, `*` matches any characters except `/`, and
`**` also crosses separators while excluding line terminators. Matching covers
the complete trimmed path; `**/` still requires its slash. A finite-state matcher
uses at most pattern length times path length work and memory proportional to
pattern length. The existing 256-character policy limit and bounded compiled
pattern cache remain in force, including for custom SDK policy consumers.

## CLI and MCP Action

`assurance risk` accepts one JSON request through the same `definition` transport already used by SDK and MCP hosts:

Discovery recovery is tracked by [pm-assurance-risk-help-policy](../.agents/pm/issues/pm-assurance-risk-help-policy.toon).
Both `policy` and `change` are required. Help includes an executable minimal
example with an explicitly empty family list; it demonstrates the request
shape and makes no project coverage claim. Use the project's declared policy
for real decisions, as below. A missing or invalid policy object returns
structured help recovery without choosing a policy on the caller's behalf.
SDK policy parsing throws `DefectRecurrencePolicyParseError`, a `TypeError`
subclass exported by the root and governance entrypoints. This identifies
policy validation without depending on message text; its stable `code` is
`defect_recurrence_policy_invalid`. Change and lineage
validation retain their separate error contracts.

```bash
risk_request=$(jq -cn \
  --slurpfile policy config/defect-recurrence-policy.json \
  '{policy:$policy[0],change:{files:["src/sdk/governance/assurance-action.ts"],item_ids:["pm-1qkivy"]},limit:25}')
pm assurance risk --definition "$risk_request" --json
```

The result uses `items` as its bounded row collection and publishes `.items[]` as the stable selector. When `next_cursor` is present, submit it in the next request. A stale or malformed cursor fails rather than restarting from an ambiguous offset.

Use `pm assurance risk` for an operator or agent decision. Use the pure SDK functions when a package already owns the item projection, wants to preserve an incremental index, or needs to combine risk with another domain model.

### TypeScript compatibility

The exported `ASSURANCE_ACTIONS` tuple and `AssuranceActionResult` union include `risk`, `lineages`,
`DefectChangeRiskReport`, and `DefectRecurrenceCoverageReport`. This is additive at runtime, but TypeScript consumers with an exhaustive action or result switch must add the new branch. The SDK surface snapshot records that source-compatibility change explicitly.

## Policy Model

The repository example is [config/defect-recurrence-policy.json](../config/defect-recurrence-policy.json). Every family declares:

- a stable id, monotonic version, title, and accountable PM item;
- one of `production_defect`, `nightly_regression`, `scanner_finding`, or `review_caught_late`;
- file, package, item, tag, or error-code triggers;
- local and hosted checks selected from the same policy;
- a negative-control change that must select the family;
- historical PM items that justify the family;
- maximum escape-rate and false-positive-rate budgets.

Repository policy validation rejects duplicate ids, absent historical examples, missing family negative controls, invalid taxonomy values, and budgets outside zero through one. Deterministic sorting makes the serialized policy merge-friendly.

Register a semantic family seed using its owner, trigger item ids, or historical
item ids. The SDK follows every recorded local `recurs_from` edge in either
direction to derive family membership for the complete connected lineage.
Cycles and deep chains do not impose a traversal cutoff. Related, parent, and
external edges never establish recurrence coverage; tags and matching file
globs select change risk but cannot certify lineage registration.

Derived members inherit the family's checks. Changes naming a member or one of
its exact project-scoped linked files select those checks even when the policy
never named that member. Incremental indexes retain sparse direct evidence so
removing or changing an edge also removes obsolete inherited matches.

### Complete-population coverage

Tracked by [pm-7c27ep](../.agents/pm/issues/pm-7c27ep.toon).

```ts
import { analyzeDefectRecurrenceCoverage } from "@unbrained/pm-cli/sdk/governance";

const coverage = analyzeDefectRecurrenceCoverage(policy, allStatusItems, {
  limit: 25,
  uncoveredOnly: true,
});
```

Supply an authoritative complete item corpus. The workspace action loads it
with strict read semantics. Unreadable item documents or directories refuse
both workspace analyses and the repository gate with `list_source_incomplete`.
Embedding hosts can request the same policy with
`createAssuranceWorkspaceContext(pmRoot, { strict_read: true })`.
Duplicate ids are rejected. Missing local targets
remain in the population and produce `missing_recurrence_item`; an unregistered
component produces `unregistered_recurrence_item`. The complete verdict is
computed before filtering or pagination, so a covered first page cannot hide
an uncovered member later in the graph.

```bash
lineage_request=$(jq -cn --slurpfile policy config/defect-recurrence-policy.json \
  '{policy:$policy[0],limit:25,uncoveredOnly:true}')
pm assurance lineages --definition "$lineage_request" --json
```

SDK, CLI, and MCP accept the same `definition`. Use `limit` from 1 through 100,
`cursor`, and `uncoveredOnly` inside that object. Continuations bind the policy,
complete recurrence evidence, item presence, and filter; changing page size is
allowed. `total`, `has_more`, and `next_cursor` describe the selected rows;
`population` always describes every recorded recurrence member. The CLI analysis
returns a report; the repository gate makes its `ok` predicate blocking.

The denominator includes covered, uncovered, and missing recurrence ids across
all lifecycle states. Recorded recognized `escape_class` values produce class
counts; unclassified members are never silently counted as non-escapes.
`escape_rate` is null for an empty or incompletely classified population.
`escape_rate_lower_bound` separately reports known production defects divided by
the entire population. Family labels never backfill item classifications, and
`budget_scope: "registered_families_only"` prevents policy budgets from being
mistaken for proof about an unknown population.

Registration means checks are selected, not that the defect is fixed or a
hosted check has passed. The policy includes domain seeds for all current
recorded components, while future disconnected recurrences fail the gate until
a justified family is registered. Future edges within a registered lineage
inherit protection automatically.

## Defect Evidence on PM Items

Projects can register the structured fields without changing the SDK:

```bash
pm schema add-field escape_class \
  --type string \
  --commands create,update,list,search,context \
  --description "Defect escape taxonomy"
pm schema add-field gate_evidence \
  --type object \
  --commands create,update,list,search,context \
  --description "Gate improvement or explicit waiver evidence"
```

`gate_evidence` accepts one of these dispositions:

- `gate_added` and `gate_strengthened` require `gate_id`, a runnable `negative_control`, non-empty `local_checks` and `hosted_checks`, and an accountable `owner`;
- `explicit_waiver` requires an accountable `owner`, a concrete `waiver_reason`, and a future `waiver_expires_at` timestamp.

The evidence epoch lets an adopting project ratchet new closures immediately while backfilling historical items deliberately. A valid `completed_at` is authoritative, `closed_at` is the compatibility fallback, and timestamp-less items created after the epoch fail closed; timestamp-less items created before the epoch remain explicitly grandfathered. Reports keep historical escape-class and disposition counts visible even before those older items become closure blockers.

## Observability Issue Joins

A release gate that reads unresolved issues from an observability system keeps
blocking until someone resolves the issue there, whatever the tracker says. The
join makes the two records answer for each other ([pm-23lmm5](../.agents/pm/issues/pm-23lmm5.toon)).

An item names the issues it owns in the `observability_issues` field. Each entry
carries a `system` and an `id`, and a `disposition` once the issue was handled:

```bash
pm schema add-field observability_issues \
  --type array \
  --commands create,update \
  --description "Observability issues this item owns" \
  --definition '{"type":"array","min_items":1,"items":{"type":"object","required":["system","id"],"additional_properties":false,"properties":{"system":{"type":"string","min_length":1},"id":{"type":"string","min_length":1},"disposition":{"type":"object","required":["status","resolution","recorded_at"],"additional_properties":false,"properties":{"status":{"type":"string","enum":["resolved"]},"resolution":{"type":"string","enum":["in_next_release","already_resolved"]},"recorded_at":{"type":"string","format":"date-time"}}}}}}'
pm update <id> --observability-issues '[{"system":"sentry","id":"PM-CLI-42"}]'
```

[config/observability-join-policy.json](../config/observability-join-policy.json)
declares the systems (an id and the prefix its issue ids start with) and the
epoch of the title rule. The SDK judges a complete item population with
`evaluateObservabilityJoinEvidence`, and the defect evidence gate runs it with
the evidence scope as the `observability_joins` check:

| Finding | Meaning |
| --- | --- |
| `missing_disposition` | A completed item joins an issue and records no disposition for it. |
| `canceled_join` | A canceled item still joins an issue without a disposition. Dropped work answers for no issue: remove the join or move it to the item that owns the issue. |
| `missing_join` | An item created or completed from the epoch names an issue id in its title and does not join it. A canceled item is exempt. An item in a terminal status that records no completion time is placed by its creation alone. |
| `invalid_join` | A stored entry is not the declared shape, or lists one issue twice. |
| `unknown_system` | An entry names a system the policy does not declare. |
| `invalid_issue_id` | An id is not the system prefix followed by upper-case letters and digits. |

Record the disposition after closing the item:

```bash
node scripts/release/observability-disposition.mjs                        # list what is pending
node scripts/release/observability-disposition.mjs --apply --item <id>    # resolve and record the joins of one item
```

`--apply` needs `SENTRY_PERSONAL_ADMIN_TOKEN` or `SENTRY_AUTH_TOKEN` with
`event:write`, and `SENTRY_URL` when the organization is not on `sentry.io`. For
each pending join it works in this order:

1. It reads the tracker again and refuses an issue that an item still being
   worked joins too. A damaged join field counts when its text names the
   complete issue id anywhere, so repair that field first. Resolving it
   would clear a blocker the tracker says is not fixed. Reconcile the joins
   first: reopen the completed item when its fix did not hold, or complete the
   other item. When the completed item was joined to the wrong issue, correct
   the join, and its title if the title names the id, because a title that
   names an id the item does not join is the finding `missing_join`.
2. It reads the item as it is now through `pm get`, with its status and its
   revision. An item that cannot be read, that was reopened or canceled since
   the listing, or whose join is gone or already handled, never reaches Sentry.
3. It looks the short id up. An issue of another project is refused. So is an
   answer that carries a different short id: Sentry answers a merged issue with
   the surviving one, and that issue must not be resolved for the id the item
   joins.
4. It resolves the issue for the next release and reads it back. A resolution
   Sentry did not bind to a release is a failure, because an event from a newer
   release would then not reopen the issue. Bind the resolution to a release
   in Sentry before running again: a run as it stands finds the issue resolved
   and records it as `already_resolved`. The same holds when the read-back
   itself fails: the failure says that Sentry accepted the resolution and that
   it was not verified. An issue that failed here is left alone for the rest of
   the run, so another item that joins it does not find it resolved and record
   that.
5. It writes the disposition with `pm update --expect-hash`, to the tracker the
   plan was read from. A concurrent edit of the item refuses the write instead
   of being overwritten. It then reads the item once more: a successful exit
   is not the record, so the item must hold the disposition as it was sent.

Run `--apply --item <id>` as the last step before the merge. `--item` limits
the run to the joins of the item being merged; without it every pending join in
the tracker is handled, including one whose fix is still on another branch. The evidence check needs the
recorded disposition on the pull request, so the issue is resolved while the fix
is still on a branch, and a cut that runs before the merge is no longer held by
that issue. The resolution is bound to the next release: when a release without
the fix reports the issue again, it reopens and the next cut is blocked and
names the claiming item. Binding the resolution to the release candidate that
contains the fix is tracked as pm-q5p6mp.

An issue Sentry already holds as resolved is recorded as `already_resolved` and
left untouched. Each join is handled on its own, one failure does not stop the
others, and any failure exits 1. When Sentry changed and the item write failed,
the failure says so, and a second run records the issue as `already_resolved`.

The command does not disposition a canceled item: nothing was fixed, so its
issue stays open. The status is the one read in step 2. An item that is
canceled or reopened while the request to Sentry is under way is not seen: the
issue is then resolved, the guarded write refuses, and the run fails and says
that Sentry changed. Nothing is reverted. The evidence check then reports the
join of a canceled item as `canceled_join`, and a resolved issue that fires in
a newer release reopens by itself. The same window holds for the other
checks: an item that joins the issue during the request is not seen as an
owner, and an issue merged into another one during the request is resolved as
the surviving issue, which the read-back reports as a different short id.

It passes `--force` to `pm update` only when it is given `--force`
itself, so item ownership is not overridden by default. A completed item whose
join field cannot be read is listed as unreadable and fails the run, in the
listing as well. A tracker or policy that cannot be read at all is reported as
`read_error` and exits 1; a stored join that no longer satisfies the field's
schema makes its item unreadable, so it is reported this way and not in the
unreadable list. The token is never printed: a token that a request header
cannot carry is refused before any request, and a failed request or an answer
that is not JSON is reported by its kind and route only.

Resolving for the next release matters for a tool people keep installed: an
event from an older release does not reopen the issue, and an event from a newer
one does. The release gate then blocks again and names the item that claimed
the fix.

The join never waives anything. The Sentry gate reports `blocking_claims` beside
its blocking issues (`unjoined`, `owned_open` or `claimed_fixed`, with the item
ids) and its verdict does not read them. A canceled item claims nothing, so an
issue that only canceled items join reads as `unjoined`. An item whose field
reports any read error claims nothing either. Claims are read from this
tracker for the system and id prefix its join policy declares; they say nothing
about an issue of the same short id in another organization. A disposition recorded before an
item was canceled stays on the item: it is the record of what was done in the
observability system, and `canceled_join` reports only a join without one. Other SDK entry points
for a project that wires its own system: `readObservabilityIssueJoins`,
`classifyObservabilityIssueClaims`, `planObservabilityDispositions`,
`recordObservabilityDisposition` and `parseObservabilityJoinPolicy`. The three
that judge items take the terminal statuses and, as an optional last argument,
the terminal statuses that mean dropped work. The assurance workspace context
reports them as `terminal_canceled_statuses`.

## Captured Boundary Fixtures

The repository inventory is [config/boundary-fixtures.json](../config/boundary-fixtures.json). Each externally produced or consumed value must carry either:

- a committed JSON sample with `capture_source` set to `captured_redacted` or `captured_verbatim`, capture provenance, explicit redactions, input, and observed output; or
- an explicit reason, owner, and future expiry for a boundary that cannot yet be captured safely.

The evaluator rejects a `self_generated` source because a fixture created by the same implementation cannot reveal disagreement with an external format. It also scans committed JSON for common home-directory, package-token, GitHub-token, and private-key patterns.

The Claude Code directory-slug fixture is consumed directly by the author-provenance test. The npm, GitHub Actions, Git commit, and Sentry samples preserve real field shapes while replacing identifiers, paths, URLs, and user data.

## Waiver Notice Window

An expiring waiver is a forcing function: once `waiver_expires_at` passes, the gate fails closed until someone renews or retires it. Without notice, that failure lands on whatever runs first after midnight UTC, which is usually the daily release. Both registries therefore declare a notice window as data:

- `waiver_notice_days` in the recurrence policy (`config/defect-recurrence-policy.json`) covers `explicit_waiver` gate evidence on governed terminal defects;
- `waiver_notice_days` in the boundary registry (`config/boundary-fixtures.json`) covers boundary waivers;
- `waiver_notice_days` in the dependency advisory waiver registry (`config/dependency-advisory-waivers.json`, 0 to 30 days) covers recorded advisory waivers. See [Time-bounded advisory waivers](https://github.com/unbraind/pm-cli/blob/main/docs/DEVELOPMENT_DEPENDENCY_SECURITY.md#time-bounded-advisory-waivers) (repository documentation, not shipped in the npm package).

The value is a whole number of days from `0` to `366`; absent means `0`. `evaluateDefectGateEvidence` and `evaluateBoundaryFixtures` return each valid live waiver whose expiry falls inside the window under `waiver_notices` (`subject_id`, `owner`, `expires_at`, `days_remaining`). Notices never change `ok`: the evidence gate, pull-request CI and the release keep passing, and the text output lists every notice under the findings. `isWaiverNoticeDays`, `waiverNoticeFor` and `sortWaiverNotices` are exported so a package can apply the same window to its own waiver registry.

The early warning is a separate scheduled assurance gate:

```bash
node scripts/release/defect-evidence-gate.mjs --waiver-notice
node scripts/release/defect-evidence-gate.mjs --waiver-notice --negative-control
node scripts/release/repository-assurance.mjs repository-waiver-notice --trigger scheduled
```

`--waiver-notice` fails while any waiver is inside its window and on every boundary, defect-evidence or advisory-waiver finding, because a malformed or duplicate record can hide an expiry; recurrence-policy findings do not affect it. Its third check, `dependency_advisory`, also fails when an advisory waiver's owner is not an open tracker item. The negative control seeds one boundary waiver, one defect waiver and one advisory waiver an hour from expiry and must exit `1`. The `repository-waiver-notice` gate (assertion `repository-waiver-notice-clear`, trigger `scheduled`) runs this provider in the nightly quality job, so a scheduled run opens the nightly alert issue, listing every waiver it names, before an expiry could block a release. How much earlier depends on each registry's `waiver_notice_days`: 14 days for boundary and defect waivers, 3 days for the dependency advisory waivers. Renew a waiver only after re-verifying its reason, and record that verification on the owning item.

## Repository Gate

Run the complete local gate after building:

```bash
pnpm quality:defect-evidence
node scripts/release/defect-evidence-gate.mjs --negative-control --json
```

The first command must pass. The negative control must exit `1` after replacing a captured sample with a forbidden source and adding a terminal defect without evidence. The policy-only negative control
adds a disconnected, unregistered recurrence pair and must also exit `1`. Focused provider modes are available as `--boundary-only`, `--evidence-only`, and `--policy-only`.

`repository-defect-evidence-required` is part of the blocking `repository-static-quality` assurance composition. That makes local and CI behavior share the same provider result, assertion negative control, enforcement, and immutable verdict semantics.

The static quality pipeline also runs `node scripts/check-workflow-permissions.mjs`.
It parses every GitHub workflow and requires an explicit read-only default token;
write scopes belong on jobs that use them. Run its `--negative-control` mode to
confirm a workflow-scope `contents: write` grant exits with status 1. This
protects the least-privilege workflow policy that [pm-003j](../.agents/pm/tasks/pm-003j.toon)
tracks, even between Scorecard scans.

The mandatory `gate-registry` check also compares each recurrence family's `checks.hosted` values with concrete names derived from the repository workflows. It expands static matrix axes and applies exclusions before inclusions according to [GitHub's matrix rules](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idstrategymatrixinclude). Renamed or removed checks produce named findings. Runtime expressions, unnamed matrix jobs, and static expansions beyond 256 combinations cannot certify a required check name. The public SDK policy parser remains provider-neutral; this workflow binding belongs to the repository gate.

Assurance request schemas declare each family's required identity, triggers,
checks, historical IDs, budgets, and negative-control input. Runtime policy
validation additionally verifies unique family IDs and that each negative control
actually selects its family; structural JSON Schema validation alone cannot prove
those relationships. Risk reasons are sorted after direct and inherited matches
are combined, using signal, value, then matched evidence as stable ordering keys.

## Recovery Producer Census

`censusPmRecoveryReferenceProducers` scans complete source files for static object-literal recovery fields. It ignores type literals, destructuring patterns, labels, comments, strings, templates, and regular expressions. Aliases such as `candidate_commands`, nested `fallback_candidates[].command`, `next_best_command`, `retry_command`, and `suggested_next_steps` normalize to the same six public recovery kinds used by executable reachability verification.

The census fails when a kind has no producer or when a recovery-like envelope field lacks a typed contract. The integration gate scans every `src/**/*.ts` producer; the existing real-entrypoint corpus then executes or resolves every normalized kind and proves recovery, replacement, or behavior-preserving semantics.

This separation is intentional: the producer census prevents silent omissions as source grows, while entrypoint execution proves that a reference is not merely syntactically present.
