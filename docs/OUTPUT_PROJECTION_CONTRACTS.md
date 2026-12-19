# Output Projection and Omission Contracts

Passing extension health defaults are tracked by
[pm-gh1486](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1486.toon),
a repository-only tracker file excluded from the npm package. Standard `pm health` output
reports healthy extension counts and `restore_with: "pm health --full"` rather
than the command registry. Its `standard` projection declares the omitted full
check details. Warning and failure details remain available by default.
`--full` restores structured evidence; `--brief` never expands an individual
check's serialized detail beyond the standard projection. Summary and check-only
verdict semantics remain unchanged. SDK `runHealth` and MCP use the same engine.
For `pm health`, `--full` widens the check scope. An explicit `--summary` or
`--brief` still selects the projection, so `pm health --full --summary` runs
every check and returns the summary instead of silently dropping the flag.
`--strict-exit` only implies the summary and leaves `--full` details in place
([pm-gh1670](../.agents/pm/issues/pm-gh1670.toon)). This differs from `list`,
`graph` and `deps`, where `--full` is purely a projection and refuses
`--summary` or `--brief` as a conflict.

Tracker references: [pm-p258tx](../.agents/pm/features/pm-p258tx.toon),
[pm-cyrfjq](../.agents/pm/issues/pm-cyrfjq.toon), and
[pm-qhnq6t](../.agents/pm/issues/pm-qhnq6t.toon). The universal row and
intent-budget contracts are tracked by
[pm-sb0tns](../.agents/pm/issues/pm-sb0tns.toon),
[pm-cxr0jb](../.agents/pm/features/pm-cxr0jb.toon), and
[pm-5t33or](../.agents/pm/features/pm-5t33or.toon). Reachable budgets and
cursor-chain amortization are tracked by
[pm-7hbfch](../.agents/pm/issues/pm-7hbfch.toon),
[pm-yekkvt](../.agents/pm/issues/pm-yekkvt.toon), and
[pm-sf31yl](../.agents/pm/issues/pm-sf31yl.toon). Trustworthy collection
selectors are tracked by
[pm-x710qm](../.agents/pm/issues/pm-x710qm.toon). Default contract suppression
and canonical TOON tables are tracked by
[pm-gjjurs](../.agents/pm/issues/pm-gjjurs.toon) and
[pm-5y05kq](../.agents/pm/issues/pm-5y05kq.toon). Nested evidence continuation
is tracked by [pm-8nev0o](../.agents/pm/issues/pm-8nev0o.toon) and
[pm-oahhyc](../.agents/pm/issues/pm-oahhyc.toon). Exact command-local
projection discovery is tracked by
[pm-q4isdq](../.agents/pm/issues/pm-q4isdq.toon). Shared graph defaults and
scale enforcement are tracked by [pm-mfy1ux](../.agents/pm/issues/pm-mfy1ux.toon).
Combined ceiling coordinates, explicit-selector receipt cost, and executable
global projection retries are tracked by
[pm-gh1411](../.agents/pm/issues/pm-gh1411.toon),
[pm-gh1408](../.agents/pm/issues/pm-gh1408.toon), and
[pm-gh1386](../.agents/pm/issues/pm-gh1386.toon).

For enforcement of declared MCP input options in repository tests, see
[MCP Option Conformance](MCP_OPTION_CONFORMANCE.md).

## Agent Quick Context

Bounded reads must say what they withheld. Machine consumers should inspect
`omission_receipt` before treating an absent field as absent project context:

```json
{
  "omission_receipt": {
    "has_omissions": true,
    "omitted_field_group_count": 1,
    "omitted_field_groups": [{ "name": "provenance", "restore_with": "--full" }]
  }
}
```

The receipt is constant-sized per command. It does not grow with item count,
history length, or workspace size. A complete projection still emits an
explicit receipt with `has_omissions: false`,
`omitted_field_group_count: 0`, and an empty `omitted_field_groups` list.

## Mode-Paired Collections

Mutually exclusive output modes emit only their active row collection:

| Command mode                | Active row key        | Withheld group | Restore          |
| --------------------------- | --------------------- | -------------- | ---------------- |
| `activity` (digest default) | `activity_digest`     | `event_rows`   | `--raw`          |
| `activity --raw/--compact`  | `compact_activity`    | `provenance`   | `--full`         |
| `activity --full`           | `activity`            | none           | already complete |
| `history` (compact default) | `compact_history`     | `raw_history`  | `--full`         |
| `history --full`            | `history`             | none           | already complete |

Inactive row keys are omitted, not zero-filled. This makes a wrong parser loud:
reading `.activity` from compact activity now yields a missing key instead of a
plausible empty result that contradicts `count`.

SDK authors can reuse `createOutputOmissionReceipt`,
`resolveModePairedOutputOmissionReceipt`, and
`PM_MODE_PAIRED_OUTPUT_PROJECTION_CONTRACTS` from
`@unbrained/pm-cli/sdk`. The CLI uses the same declarations, so package
integrations and built-in output cannot drift independently.

## Universal Read Rows

Core read results expose `row_contract` only when callers request
`--output-row-contract` / `outputRowContract: true`. Keeping discovery metadata
off by default makes ordinary reads pay for project data rather than repeating
the same selector declaration. The explicit contract remains available whether
or not the current page has rows:

```json
{
  "row_contract": {
    "command": "list",
    "row_kind": "collection",
    "row_keys": ["items"],
    "continuation_row_keys": ["items"],
    "fields": "supported",
    "jq_selector": ".row_contract.row_keys[] as $key | getpath($key | split(\".\")) | if type == \"array\" then .[] else if type == \"object\" then to_entries[] else empty end end",
    "toon_encoding": "tabular_when_uniform"
  }
}
```

The selector is identical for list aliases, context, next, search,
activity, history, graph, health, aggregate, duplicates, stats, annotations
(`comments`, `notes`, `learnings`), linked resources (`files`, `docs`),
validation diagnostics, and command contracts. Commands with several
collections declare every active dot-delimited path. This keeps
nested dependency graph and relationship-context rows addressable as
`graph.nodes`, `graph.edges`, `context.nodes`, and `context.edges` without
duplicating them at the envelope root. Array collections produce their
elements; object maps produce jq `to_entries` rows.
`continuation_row_keys` is optional and defaults to `row_keys`. A command uses
it only when independently resumable nested evidence differs from its primary
amount-bounded rows. Validate, for example, keeps `checks` and `warnings` as
primary rows while a rich result can name
`checks.0.details.missing_resolution_rows` as a continuation row. This prevents
an inner diagnostic array from disabling `--output-limit` on the outer checks.
`toon_encoding: "tabular_when_uniform"` declares that an array of flat objects
with one shared key set can render as a length-marked TOON table. Nested or
heterogeneous object rows can also use a smaller table with explicit sibling
encoding metadata; otherwise they retain the expanded representation. Quoted,
separator-bearing, and multiline values use the canonical TOON encoder and
round-trip through the strict decoder.
Commands without a row collection, including a dependency tree or leaf `get`,
declare `row_kind: "none"`, an empty `row_keys` array, and omit `jq_selector`.
The absence is therefore distinguishable from a legitimate empty collection.
The contract describes the delivered envelope, so an `--output-include`
selection that drops collections drops them from the contract too:
`pm list --output-include count --output-row-contract` declares
`row_kind: "none"` and no selector, `pm context --output-include
summary,low_level` keeps only `low_level`, and a nested path such as
`details.packages` leaves with its parent. A row-field selection such as
`pm validate --output-include checks.name` keeps the rows but drops nested
continuation paths whose owners it removed, and so does an `--output-limit`
that cuts the rows owning a continuation path (`checks.1.details.*` when one
check stays), while a declared path the envelope never carried stays declared. A declared continuation set stays
declared when nothing survives (`continuation_row_keys: []`), because an absent
set falls back to `row_keys`. When the primary paths change, `jq_selector`
becomes the canonical selector, so a custom selector never reads a removed
collection; when a kept path has a numeric segment (an array index such as
`checks.0.details.rows`), it becomes a selector that walks each path as
pagination does instead, indexing arrays by number and objects by key. Lean JSON and TOON keep `row_keys: []` and an empty continuation
set instead of dropping them as sparse values. Budget receipts measure the
reconciled contract
([pm-obaoqg](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-obaoqg.toon),
tracker record excluded from npm).
Package reads declare their own collections: the catalog `details.packages`,
the package manager `details.extensions`; each binds only to a result its own
lifecycle action produced.
Validation declares both `checks` and `warnings`; contracts declares both
`command_summaries` and `commands`, allowing either projection to stay
machine-iterable without a command-specific selector. `fields` is always explicit, so an agent can distinguish a supported
`--fields` projection from a command that intentionally owns a fixed row
shape. NDJSON event streams do not carry an envelope and therefore do not
publish a row contract.

Projection mode discovery is command-local even though the compatibility
degradation ladder is global. Read
`output_projection_contracts.commands` from a command-scoped contracts call or
the full contracts matrix before selecting a whole-result mode. The
contract labels the global ladder `union_not_per_command`, so clients cannot
infer that `list` accepts `summary` or that `health` accepts `compact`.
`PM_READ_OUTPUT_SURFACE_CONTRACTS[].projection_modes` provides the identical
canonical matrix to SDK and package consumers.

SDK and package authors can import `PM_READ_ROW_CONTRACTS`,
`PM_READ_ROW_JQ_SELECTOR`, and `resolveReadRowContract` from
`@unbrained/pm-cli/sdk`. `reconcileReadRowContract(envelope)` applies the
delivered-envelope rule above to a result a package projected itself: declared
paths that no longer hold a collection leave the contract, which then declares
`row_kind: "none"` without a selector when nothing remains. Existing package declarations are preserved only
when `command`, `row_kind`, `row_keys`, an optional `continuation_row_keys`
list of unique non-empty paths (the list itself may be empty, which disables
the fallback to `row_keys`), `fields`, the conditional
`jq_selector`, and any supplied `toon_encoding` form a structurally valid row contract; malformed declarations
are replaced by the canonical built-in contract when one applies.

## Self-Describing SDK Projections

Built-ins and extensions can declare bounded shapes directly on their result:

```ts
const result = {
  projection: {
    mode: "summary",
    declared_field_groups: [
      { name: "evidence_rows", restore_with: "--full" },
      { name: "risk_rows", restore_with: "--include risk" },
    ],
    included_field_groups: ["risk_rows"],
  },
};
```

`attachOutputOmissionReceipt` validates this declaration and derives the same
constant-sized receipt used by built-in commands. Invalid or incomplete
declarations are ignored rather than producing an untruthful restore
instruction. Package authors therefore own the names and restoration controls
for their domain without adding package-specific logic to the CLI renderer.

The following bounded built-ins now use this shared declaration:

| Command mode        | Withheld group                                           | Restore  |
| ------------------- | -------------------------------------------------------- | -------- |
| `deps --summary`    | selected dependency tree, graph, or relationship context | `--full` |
| `graph --summary`   | `result_rows`                                            | `--full` |
| `validate --counts` | `diagnostic_rows`                                        | `--full` |

Passing `--full` with the corresponding compact flag is a usage error. An
explicit full request and the default full request produce the same payload
shape; the flag exists as a machine-actionable restore instruction.

Graph row collections default to ten rows, including hierarchy and ordering
traversals, audit findings, and slack's critical path. The public
`GRAPH_QUERY_DEFAULTS` contract is available from `@unbrained/pm-cli/sdk/graph`
and `@unbrained/pm-cli/sdk/contracts`; `pm contracts --command graph --flags-only`
declares the same defaults before invoking a graph query. Analytics still compute over the complete graph. `--full`
restores row collections, while `--limit` chooses a finite cap; combining those
two controls is rejected. Path enumeration retains its separate five-path,
eight-edge-depth and 10,000-expansion safety defaults. Audit evidence uses
`--sample` independently of the finding-row limit. The thousand-item graph
regression enumerates every registered subcommand, bounds serialized output,
and proves full traversal and cursor continuation.

`graph impact` returns `next_cursor` when
more affected nodes exist, and accepts `--after <cursor>` to resume in stable
breadth-first order. `graph impact --full` is the explicit unbounded override;
combining `--full` with `--limit` is rejected. A zero-row page remains
resumable: when `--limit 0` truncates reachable work, its cursor represents the
root boundary so a later positive-limit request can retrieve the first row.
Impact cursors bind the root and traversal semantics, not the page size, so a
caller may deliberately raise or lower `--limit` when resuming.

For `get`, each independently selectable group uses its composable field
selector as the restore instruction: `--fields children`,
`--fields claim_state`, or `--fields linked`. Combine them in one selector
when several groups are needed. This remains truthful for leaf items because
an explicit children projection returns an empty rollup instead of silently
conflating “no children” with “children were not requested.”

Explicit `get --fields` selection defines the requested answer. Its receipt
describes that selection, so intentionally unselected groups do not generate
restoration rows. The existing complete-receipt shape remains available, and
requested empty collections and canonical identity remain explicit. Default
and depth reads retain material-group restoration instructions. A token budget
that shortens requested strings or collections still emits the shared
`read_output` and budget-truncation evidence; a complete field-selection
receipt does not certify that later budget shaping preserved every value.

## Intent Budgets

Built-in read intents apply valid command-specific defaults and disclose the
resolved contract in `context_intent`:

```json
{
  "context_intent": {
    "command": "list",
    "intent": "triage",
    "token_budget": 3200,
    "estimated_tokens": 1416,
    "within_budget": true,
    "degradation": "bounded_fields_and_rows",
    "declaration_feasible": true,
    "result_omitted": false
  }
}
```

Use `context --for orient|handoff`, `get --for inspect`,
`list --for triage`, `next --for execute`, or
`search --for discover`. Explicit caller projection options win over intent
defaults, while the intent ceiling still applies. Selecting an intent is an
explicit request for its bounded shape: `get --for inspect` defaults to
standard depth. List and search derive their default page size from the
effective token ceiling and a conservative per-row cost, so raising
`--token-budget` increases useful rows instead of paying the same fixed envelope
cost for every page. Context applies the same principle to its focus and
activity limits so the built-in orientation declaration remains feasible on a
large tracker. All five intent commands accept the same
`--token-budget` override. Explicit `--depth` and `--limit` controls still win.

Context omission instructions request the named section, for example
`--section files`, so they can be appended while retaining `--for handoff` or
`--for orient`. An explicit depth suppresses the intent's default section subset;
an explicit section remains authoritative at any depth. Workspace memory that
is already present is never reported as omitted. The original filters and token
budget remain binding; an oversized restoration reports its remaining budget
constraint. Tracked by [pm-gh1367](../.agents/pm/issues/pm-gh1367.toon).

For namespaced commands, options supplied on an ancestor apply only when the
selected leaf declares them. `context --tag urgent next` forwards the tag;
a leaf-supplied limit takes precedence. `context next --depth deep` and
`context --depth deep next` fail with `unknown_option`, because `next` does not
declare a depth projection. Inspect the leaf's help before applying context
controls to it. Tracked by [pm-gh1368](../.agents/pm/issues/pm-gh1368.toon).

Ownership compositions use the resolved canonical item ID in every stage and
the root receipt, including short-ID invocations. Default CLI/MCP start, pause,
and close receipts expose the final status and aggregate changed-field count
without repeating item bodies. `--full-changed-fields` and typed SDK methods
retain complete constituent results. A failed later step reports the canonical
item and prior durable mutation without implying rollback.
Tracked by [pm-gh1369](../.agents/pm/issues/pm-gh1369.toon).

If a selected result exceeds its budget, long explanatory strings compact
first, followed by deterministic root-row reduction that retains at least one
useful row and reports `budget_row_compaction`. Only a result whose minimum
useful projection cannot fit becomes `budget_receipt_only`. That receipt sets
`declaration_feasible: false`, `result_omitted: true`, and
`within_budget: false`; fitting the refusal envelope does not make the omitted
result truthful. Recovery recommends increasing the ceiling or narrowing the
request and never sends an agent to a potentially larger unprojected retry.
Explicit overrides below 256 tokens are rejected because the minimum
machine-readable receipt cannot fit; malformed or absent overrides retain the
declared intent budget.

Projection refusals repair the original CLI invocation: tracker selection,
operands, output encoding, filters and unrelated controls survive the retry.
Unknown field selectors are removed while valid requested selectors remain.
Full/projection conflicts retain the selected full or brief mode and remove the
conflicting projection and intent controls. If that correction cannot be
constructed safely, the error does not advertise an automatic retry.
Tracked by [pm-gh1364](../.agents/pm/issues/pm-gh1364.toon).
Global `--output-include` conflicts are removed with their consumed values,
including attached values and options before the subcommand. The surviving
command-local mode keeps its original option position. An ambiguous mode
location does not produce an automatic retry.

For a budget-compacted producer page, follow
`output_budget_truncation.recovery.cursor` with `--output-cursor`, keeping the
original arguments and any `--after` value. Once that cursor is absent, use the
producer `next_cursor` with `--after` and remove `--output-cursor`. Universal
output shaping and continuation controls do not change producer query identity;
actual filter and scope changes still invalidate its cursor. Emitted `count`
and `summary.returned_focus` describe delivered rows; matching-population totals
remain separate, including explicit count-only aggregates. Context hierarchy companions may repeat while continuing a
focus collection. Tracked by [pm-gh1371](../.agents/pm/issues/pm-gh1371.toon).
When `--output-limit` and `--output-budget` both reduce a page, snapshot counts
and fingerprints are captured before either row ceiling. Producer cursors
rebase from the original page coordinate, so an unchanged output continuation
is accepted and deletion of its last delivered identity cannot skip withheld
rows through positional fallback. Filter and tracker-scope checks still apply.

The first cursor page carries the complete projection, filtering, sorting,
completeness, row, and omission contracts. Continuation pages replace those
chain-invariant blocks with `continuation_contract`, which carries the cursor's
query fingerprint and a compact restore instruction. Continuations retain only
the rows, next cursor and page state needed to advance the chain: `has_more`
on every resumed page, true when `next_cursor` is present and false on the
last page. An `--output-limit` that cuts a page's rows also sets `has_more`,
with `truncated` and `applied_bound` naming that limit. On every page a loop
continues with `next_cursor` while `has_more` is true: a producer cursor goes
to `--after`, dropping any `--output-cursor` the request carried (a kept one is
checked against its own slice and refused as `read_output_cursor_stale` once
the rows differ; only a reissue or retry of the same slice keeps it), as does
a non-null `next_after`, `aggregate`'s producer cursor, which it delivers
without `next_cursor` or `has_more`; and an
output cursor a budget left
(`continuation_kind: "output_cursor"`) to `--output-cursor` with the same
request and budget. A page whose budget shortened only values inside its rows
(an undeclared nested list) keeps the producer's own cursor with
`continuation_kind: "none"` beside a budget retry: every row is present, so the
cursor still goes to `--after`, but a caller that needs the shortened values
takes `output_budget_truncation.recovery` first, replacing the page, and
continues from the replacement's cursor. The two cursors resume at different
rows. A producer cursor kept
after an output limit cut was rebased onto the first row the limit withheld;
a budget output cursor resumes at the first row of its own collection the
page did not deliver. On a page the read itself started, where a budget cut a
collection that nothing on the page resumes, the page keeps no cursor of
either kind and names its budget retry: a collection beside `items` that no
continuation replays (one under a plain object such as `details.extras`
included), or `items` itself where a row it keeps lost nested rows. A list
inside a row that the contract does not declare is not such a collection:
where the budget cut `items` rows and also shortened such a list inside a row
the page keeps, the page keeps its `items` cursor and names no retry for those
values, so a caller that needs them reruns the producer page with a larger
`--output-budget` before following the cursor ([pm-ek50sp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ek50sp.toon); tracker record excluded from npm). A page an
output cursor served is read for its sliced collection alone: a cut beside
that collection withholds nothing, the sliced collection's own continuation
stays, and the cut siblings' rows arrive through their own chains. A producer `next_cursor` and an `items` entry in
`continuations` are alternative routes for `items`: follow one. Neither recovers a row withheld from another collection:
that collection's own entry in `continuations` does, where the page offers
one, and otherwise the reissue `applied_bound.recovery` names or the budget
retry. Where the output limit
step cannot keep a producer cursor (rows without their own `id`, such as full `search` hits, a
cut to a collection beside `items`, a page from an extension, a replacing
handler or an extension hook (a command-result override or an `output_format`
service) that changed its rows' identities or order, `context`'s two
focus collections, or
the producer's last page, whose position the incoming `after` could only
guess), the page carries no producer cursor (`search` and
`context` omit `next_cursor`, while `list --json` reports it as null, unless
a budget left its own output cursor) and
`applied_bound.recovery` names the reissue: the same request, `after` and any
`--output-cursor` included, with the `--output-limit` (`outputLimit`) it gives,
which no collection of the page exceeds. Where that limit no longer matches the
output cursor's binding, the reissue is refused as `read_output_cursor_stale`:
restart the bounded read without `--output-cursor`, as the refusal says, and
let the restarted pages replace the producer page and every page its cursors
served. A reissue is named only where its rerun is known to return the same
rows: the native handler produced the page unchanged, on a surface that only
reads. `deps` and a context-intent read (`--for`) under a bounded budget select
against a token budget measured on the bounded delivery, a first `activity`
page's relative window would move on a fresh clock, `context` and `next`
record what they serve as usage feedback that ranks their next run, `health`,
`graph`, `validate`, `assurance` and `stats` can write as they read, and the
host cannot vouch
that extension code (an extension command, a replacing handler, a hook that
replaced the rows) reads alone. Such a cut page discloses the cut in
`applied_bound` alone. A budget continuation the page inherited is
retired there too (`continuation_kind: "none"`). Where the budget on the same read cut rows
and left no cursor, `output_budget_truncation.recovery` carries the combined
retry (`outputLimit` with `outputBudget`, `--output-limit <n> --output-budget
<m>`): use it only where it carries both controls. A budget that shortened only
strings writes no `output_budget_truncation`, so `applied_bound.recovery` is
the retry there, and stays the amount-only fallback everywhere. A page whose
`applied_bound` names the reissue takes it first, even beside a cursor of
either kind: a budget cursor never makes it optional. The reissued page
replaces the cut one, whose rows it returns again, rather than being appended
to it, and the loop continues from the replacement's own cursor and receipts,
never from the cut page's cursor, whose rows the replacement would repeat. A
retry without the output cursor restarts the producer page and so replaces
that page and every page its cursors served. A page that names neither a
cursor nor the reissue takes the retry `output_budget_truncation.recovery`
names, where it names one, which replaces it the same way; a page that names
none of them ends the loop. A retry that keeps an output cursor
replaces only the slice that cursor served. Where the larger budget no longer
matches the cursor's binding (an intent read's cursor is bound to its token
budget), the retry is refused as `read_output_cursor_stale`: restart without
`--output-cursor`, and let the restarted pages replace the producer page and
every page its cursors served. Under an output session, a reissue or retry
that keeps the output cursor replays the input state of the slice it
replaces, and a restart without it replays the input state of the producer
page it restarts, so the discarded slices' rows are neither returned as
`context_ref` rows nor charged again; the loop carries the replacement's
`read_session.next_state` forward. Where `budget_source` is
`"session"`, a larger `outputBudget` cannot lift the session ceiling, so start
a new output session with a larger `token_budget` ([pm-rgb8zc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rgb8zc.toon); tracker record excluded from npm) ([pm-xrd38g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xrd38g.toon); tracker record excluded from npm). A first
`search` or `context` page
carries `has_more` only when more rows follow, so its absence ends the loop.
`list` reports it in JSON and in `--full` TOON; its other TOON projections (the
default brief one, `--compact` and `--fields`) may leave it out of a page that
holds every row, where its absence also ends the loop. The query
page's `truncated`, page counts, total,
timestamps, and the full
intent receipt are referenced from the first page instead of being re-emitted. Calls
without `--for` remain byte-compatible with the ordinary projection path apart
from the universal row contract.

The mandatory calibration gate generates both a two-item workspace and a
2,243-item current-scale workspace. It validates all five intents, removes one
receipt as an enforcement negative control, traverses every list and search
cursor without duplicates or omissions, and reconstructs repeated first-page
metadata as a continuation negative control. The checked-in report is
[`scripts/release/context-intent-calibration.json`](../scripts/release/context-intent-calibration.json).

| Intent | 2-item tokens / budget | 2,243-item tokens / budget | Current-scale rows | Degradation |
| ------ | ---------------------- | -------------------------- | ------------------ | ----------- |
| `context:orient` | 735 / 2,400 | 1,028 / 2,400 | 3 | bounded sections |
| `get:inspect` | 401 / 3,200 | 415 / 3,200 | item envelope | standard item |
| `list:triage` | 443 / 3,200 | 3,189 / 3,200 | 69 | budget-derived rows |
| `next:execute` | 395 / 1,200 | 1,171 / 1,200 | 14 | budget-derived rows |
| `search:discover` | 350 / 1,800 | 1,761 / 1,800 | 27 | budget-derived rows |

Whole-answer cursor cost is measured against the unprojected single call for
the identical ordered row set:

| Family | Rows | Pages | Optimized bytes/row | Optimized walk | Repeated-metadata control | Unbounded call | Walk / unbounded |
| ------ | ---- | ----- | ------------------- | -------------- | ------------------------- | -------------- | ---------------- |
| `list:triage` | 1,998 | 31 | 172.93 | 345,519 B | 387,489 B | 1,558,741 B | 0.2217 |
| `search:discover` | 1,998 | 66 | 202.50 | 404,591 B | 470,046 B | 1,681,847 B | 0.2406 |

These are corpus-generated figures, not live tracker payloads. The generated
corpus contains 2,243 items; the `status:all` query intentionally excludes 245
canceled fixtures under the command's current status-selection contract.

## Health Verdicts

Tracked by [pm-fkohe8](../.agents/pm/issues/pm-fkohe8.toon) and
[pm-du93sr](../.agents/pm/issues/pm-du93sr.toon).

`health --check-only` defaults to a summary verdict: all checks still run, but
passing check evidence bodies are empty. Use `health --check-only --full` when
diagnostic evidence is required. Explicit `--brief` or `--summary` retains the
existing fast check-only mode that skips expensive optional scans.

Use top-level `ok` to decide health. Each `checks[].ok` uses the same rule:
true means no gate-failing findings belong to that check. A check can therefore
have `status: "warn"` and `ok: true` when all its findings are advisory.
`failed_because` names every deciding warning, including findings beyond the
bounded warning sample. `findings[].severity` distinguishes advisory from
`gate_failing` evidence without parsing prose.

The `verdict` receipt names `authority: "ok"` and the invocation's `exit_code`.
`strict_exit: true` and `require_merge_drivers: true` appear only when enabled;
omission means false. The default invocation reports blocking findings without
changing the process exit code. `--strict-exit` (alias `--fail-on-warn`) requires
clone-local merge drivers and exits `1` when `ok` is false. Other advisory
warnings retain their policy. Compare invocations with the same scan and policy
options: enabling strict mode can legitimately change a missing-driver finding
from advisory to blocking. The SDK accepts `strictExit` and `failOnWarn` with
the same semantics, including MCP dispatch. Required merge-driver enforcement
always runs the integrity check, even when `skipIntegrity` or an explicit compact
check-only projection would otherwise skip optional integrity work.

The required token corpus measures `health --check-only` on its medium workspace
under the `health-default` ceiling. Its positive and negative controls run in
the same repository quality composition as the other answer budgets. Full
evidence remains an explicit restore path; the verdict receipt does not raise
the existing default token ceiling.

## Linked-File Repair Rows

Tracked by [pm-zw9188](../.agents/pm/issues/pm-zw9188.toon).

`validate --check-files` joins each missing path with its holders, lifecycle
states, link fields, and candidate destinations before applying output limits.
`missing_linked_path_rows` contains structured objects in both default and
`--verbose-file-lists` output. The default caps paths and holders per path at
40; verbose output restores both collections. `items_truncated` and
`missing_linked_path_rows_truncated` identify the two independent omissions.

`validate --counts` omits false `*_truncated` markers to keep its summary compact.
True truncation markers, ordinary false values, and every zero count remain;
its projection receipt declares that diagnostic rows were omitted.

Counts describe the complete scanned population:

- `missing_linked_links_count` counts distinct path, holder, and field triples.
- `missing_linked_path_rows_count` counts distinct paths.
- `active_missing_linked_links_count` and `active_missing_linked_paths_count`
  identify actionable work under the configured workflow registry.
- `legacy_closed_missing_linked_links_count` is the close-status subset of
  `legacy_terminal_missing_linked_links_count`.

Only active missing paths cause the missing-link warning. Historical terminal
links remain visible for context reconstruction. Unknown statuses and absent
holder metadata remain actionable. Rows and holders prioritize active work.
Package authors can build the same pure report with
`buildLinkedFileRepairReport` from `@unbrained/pm-cli/sdk/governance` and choose
an explicit finite ceiling or `Infinity` for full output.

Same-basename destinations are possibilities requiring review. Missing CSV or
`path:note` literals receive `malformed` classification and no inferred move;
explicit pruning never removes that category. Existing literal filenames are
checked before classification, including names containing commas or colons.

## Completion Resolver Contract

`resolveCompletionTimestamp` accepts legacy metadata where all timestamp fields
are optional. Its return is discriminated:

```ts
const completion = resolveCompletionTimestamp(item);
if (completion.resolved) {
  console.log(completion.timestamp, completion.source);
} else {
  console.log("No evidence-backed completion timestamp");
}
```

The resolved branch always carries `timestamp`, `source`, and `fallback`. The
unresolved branch carries none of them, so TypeScript callers cannot
accidentally attribute missing evidence to `updated_at`.

## Compatibility

This is an intentional machine-output correction. Consumers that probed an
inactive collection and received `[]` must branch on `projection.mode` or read
the active `row_contract.row_keys`. Consumers that already used the populated
key continue to receive the same rows.

Dependency token accounting includes the projection declaration and derived
receipt. Reported `usedTokens` and truncation estimates therefore describe the
final serialized result, not a pre-receipt intermediate.

When context field selection hides focus roles or blocker flags, optional
`summary.focus_row_states` strings retain those classifications across JSON
transport. Each character corresponds to a delivered record in its named focus
section: `i`/`I` means in progress, `o`/`O` means open; uppercase means blocked.
Continuation and compaction slice these receipts with the rows. Self-describing
focus rows need no extra receipt. Semantic receipts are preserved during
explanatory-string compaction, and corrupt alphabet or row-count mismatches are
rejected.


### Compact nested table metadata

Tracked by [pm-gh1603](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1603.toon)
(tracker record excluded from npm). The SDK `encodePmTableRows(rows, { compact: true })`
can declare `list_columns` (column to delimiter) and `null_columns` alongside
`json_columns` and `absent`. Omitted null columns also carry `null_column_index`
(earlier releases wrote `column_order`) to restore their original
first-occurrence positions. `decodePmTableRows` restores these facts exactly.
TOON output leaves out empty `json_columns` and `absent` arrays and groups
missing fields by column in `absent_rows`; a decoder recognizes the block by
its `<collection>_encoding` key ([Fact-preserving agent output](AGENT_OUTPUT_ENCODINGS.md)).
A safe string-array column uses `;` between nonempty members; an empty cell means
an empty array. Any empty member, delimiter collision, mixed type or nested value
uses the existing JSON-column encoding instead. Null columns are omitted only
when every row explicitly contains null; missing fields remain distinct.

The TOON host selects compact tables only when they reduce rendered bytes.
Agenda rows therefore share null-field declarations and tag arrays avoid repeated
JSON escaping. JSON output and SDK query results retain their original values.
Consumers of TOON tables must honor all declared encoding metadata or use the
current SDK decoder. Whole-envelope budgets measure the actual serialized form,
including decoding metadata.
