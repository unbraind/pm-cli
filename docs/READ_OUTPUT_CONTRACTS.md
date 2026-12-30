# Universal Read Output Contracts

Tracker references: [pm-15yuly](../.agents/pm/issues/pm-15yuly.toon), [pm-g8oh0f](../.agents/pm/issues/pm-g8oh0f.toon), [pm-hb7ug8](../.agents/pm/features/pm-hb7ug8.toon), [pm-cxr0jb](../.agents/pm/features/pm-cxr0jb.toon), [pm-hid9g1](../.agents/pm/features/pm-hid9g1.toon), [pm-h8tpeh](../.agents/pm/features/pm-h8tpeh.toon), [pm-5t33or](../.agents/pm/features/pm-5t33or.toon), [pm-wv47pf](../.agents/pm/issues/pm-wv47pf.toon), [pm-srns](../.agents/pm/issues/pm-srns.toon), [pm-sb0tns](../.agents/pm/issues/pm-sb0tns.toon), [pm-gjjurs](../.agents/pm/issues/pm-gjjurs.toon), [pm-eugaqy](../.agents/pm/issues/pm-eugaqy.toon), [pm-jt8aa2](../.agents/pm/issues/pm-jt8aa2.toon), [pm-kyjdne](../.agents/pm/issues/pm-kyjdne.toon), [pm-8nev0o](../.agents/pm/issues/pm-8nev0o.toon), [pm-oahhyc](../.agents/pm/issues/pm-oahhyc.toon), [pm-q4isdq](../.agents/pm/issues/pm-q4isdq.toon), [pm-e5gl05](../.agents/pm/issues/pm-e5gl05.toon), [pm-cha95z](../.agents/pm/tasks/pm-cha95z.toon), [pm-2qvq7a](../.agents/pm/issues/pm-2qvq7a.toon), and [pm-xam9bt](../.agents/pm/issues/pm-xam9bt.toon).

## Agent Quick Context

Complete package-envelope fitting and session-reference recovery are tracked by
[pm-gh1567](../.agents/pm/issues/pm-gh1567.toon) and
[pm-session-reference-recovery](../.agents/pm/issues/pm-session-reference-recovery.toon).

Every built-in read surface uses four output dimensions: what to include, how much to return, how much the result may cost, and how to encode it. The same canonical controls work through the CLI, SDK, MCP, generated schemas, runtime contracts, and shell completions.

| Dimension | CLI                              | SDK and MCP     | Meaning                                                                |
| --------- | -------------------------------- | --------------- | ---------------------------------------------------------------------- |
| Include   | `--output-include <csv>`         | `outputInclude` | Retain named fields or sections, or select a declared projection mode. |
| Amount    | `--output-limit <n\|unbounded>`  | `outputLimit`   | Bound shared row collections.                                          |
| Cost      | `--output-budget <n\|unbounded>` | `outputBudget`  | Fail closed when even the compact result cannot fit.                   |
| Encoding  | `--output-format <toon\|json>`   | `outputFormat`  | Select the CLI renderer and record the requested encoding.             |

The contract covers `list`, `context`, `search`, `get`, `next`, `health`, `deps`, `graph`, `history`, `activity`, `validate`, `events`, `contracts`, `comments`, `notes`, `files`, `docs`, `stats`, and `aggregate`, including list aliases and `ctx`.

Primary row shaping follows each envelope's `row_contract.row_keys`, including
dot-delimited arrays and object maps such as `graph.nodes`. Include, amount, and
repeat suppression therefore remain bound to the rows the command says it
returns. A result may additionally declare `continuation_row_keys` when a
nested evidence collection must resume independently without redefining the
primary rows that `--output-limit` bounds. Cost compaction may inspect both
primary and nested collections; it does not rely on command-specific keys.
A declared collection is plain data: an own, enumerable property that reads
the same each time. A page that a limit or budget cuts may read it more than
once, and a cut writes the rows it keeps as plain data. A getter that answers
differently between reads, or a non-enumerable collection that JSON leaves
out, can therefore render differently on a cut page and on the page its
recovery reissues.
The runtime uses that declaration internally on every read but omits the
repeated metadata from results by default. Request
`--output-row-contract` / `outputRowContract: true` when a consumer needs the
row paths, jq selector, and active TOON encoding contract.

### Package-defined complete envelopes

`fitOutputEnvelope` is available from `@unbrained/pm-cli/sdk/query`, the
aggregate SDK, and an extension command's `sdk.fitOutputEnvelope`. It fits
ordered whole rows into a caller-defined envelope without changing domain
ranking, metadata or transport policy:

```ts
import { fitOutputEnvelope } from "@unbrained/pm-cli/sdk/query";

const fitted = fitOutputEnvelope([{ id: "one", title: "Context" }], {
  tokenBudget: 800,
  buildEnvelope: (items) => ({ source: "my-package", items }),
  renderers: { json: (value) => JSON.stringify(value) + "\n" },
});
process.stdout.write(fitted.renderings[0]!.text);
```

The SDK reserves `output_fit`, attaches the omission/accounting receipt, and
stabilizes its `estimated_tokens` and `output_bytes` against complete output,
including the receipt itself and caller-supplied framing. Multiple required
renderers may be supplied, such as JSON and TOON; each must fit, and the receipt
records the greatest token estimate and byte count independently. Emit a cached
rendering directly: another serializer or extra newline changes its cost.
`buildEnvelope` can read the receipt for a package-owned self-accounting field.

The default estimator is `ceil(UTF-8 bytes / 4)`. Supply `estimateTokens` for
another contract, including a stronger one-token-per-byte bound. Estimates are
not a tokenizer guarantee. Callbacks must be pure, deterministic, promptly
returning, and include mandatory metadata in every rendering. The SDK does not
interpret package fields or provider authentication.

The default `prefix` policy stops at the first row that does not fit. `skip`
tries later rows without changing their order. The receipt retains original
`included_indices`, `total_candidates` and `omitted_count`; `complete` on the
result means all candidate rows fit. Neither policy splits rows or assumes
serialized size is monotone. A smaller budget does not promise nested selected
sets under `skip`; use `prefix` when prefix continuity matters.

The empty mandatory envelope must fit before any row is attempted.
`OutputEnvelopeFitError.code` distinguishes `output_envelope_infeasible`
(with `minimum_tokens`), `output_envelope_work_limit`, and
`output_envelope_unstable`. No unverified or oversized packet is returned.
`maxRenderCalls` defaults to 10,000 across every trial and renderer;
`maxStabilizationPasses` defaults to 16 per trial. Actual renderer calls and
evaluated candidates are reported in `work`, outside the measured packet.
These ceilings bound fitting work; they cannot interrupt arbitrary callback
execution. Existing candidate-projection packing and pre-receipt token
attribution retain their distinct contracts.

### Include Modes

`--output-include` accepts two kinds of token. A **field selector** names a row
field or section and narrows the computed result. A **projection mode** names a
whole declared projection and is the canonical spelling of a command-local mode
flag: `brief`, `compact`, `full`, `summary`, and `counts`, depending on the
surface. Controls that change execution rather than projection remain separate:
for example, `deps --collapse <none|repeated>` retains dependency-grouping
semantics, and `health --check-only` retains refresh-suppression semantics.

Mode tokens are resolved before the command computes its rows, because a mode
selects which fields exist rather than which of the computed fields survive.
`pm list --output-include brief` is therefore exactly `pm list --brief`, and the
two are byte-identical apart from the `read_output` receipt that records which
spelling was used. Modes and field selectors compose: the mode selects the
projection, the remaining selectors narrow it.

Row fields and result fields can stand in one selection: `id,total` delivers the
total and the rows narrowed to `id`. Result fields alone, such as `total`, leave
the rows out, and a selection that names the collection itself, such as `items`,
delivers its rows whole.

```bash
pm list --status open --output-include brief          # same result as --brief
pm contracts --output-include full                    # same result as --full
pm list --status open --output-include brief,id       # brief projection, id only
```

Read `readOutputIncludeModeOptions(command)` from the SDK for the exact
replacement modes a surface declares. Every compatibility alias also declares
`semantics: "replacement" | "behavior_preserving"`; generators therefore do
not have to infer obligation strength from prose. The executable migration test
derives all 22 projection-mode replacements from this table, invokes both
spellings in a temporary tracker, and compares their useful result after
removing spelling receipts and volatile run metadata. A selector that matches
neither a declared mode nor any field on any returned row is refused with the
legal domain, rather than returning rows with every field removed.

Runtime discovery publishes the same exact vocabulary before invocation.
`pm contracts --command <command> --summary` returns
`output_projection_contracts.commands`, while
`output_projection_contracts.global_ladder_scope: "union_not_per_command"`
explicitly marks `output_policy.degradation_ladder` as a cross-command union,
not a promise that every member is accepted by the selected command. For
example, `list` declares `brief`, `compact`, and `full`; `health` declares
`brief`, `full`, and `summary`. The full `read_output_dimensions` matrix also
includes `projection_modes` for every canonical read surface, including an
explicit empty array when a surface has no whole-result modes.

## Single-item detail fallback

Tracked by [pm-8eclqf](../.agents/pm/issues/pm-8eclqf.toon).
When a standard `get` exceeds its budget, the SDK first tries the declared
brief projection. It retains complete item metadata and dependencies while
omitting body, linked artifacts, claim history, and schedule details. The
receipt records `applied_depth: brief` and
`degradation_reason: output_budget_reached`; the omission receipt names the
removed sections and how to restore them. Explicit field selections, full/deep
reads, trees, and continuation requests keep their selected semantics.
If brief still exceeds the ceiling, normal compaction and eventual refusal
apply. `estimated_tokens` measures the emitted envelope;
`omitted_result_estimated_tokens` measures the useful result that could not fit.

## Typed producer pages

Receipt typing is tracked by [pm-gh1551](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1551.toon)
(repository-only tracker record excluded from npm).
Finalized `list`, `context`, `search`, and `get` first pages expose the shared
`PmReadOutputMetadata` contract. Their `omission_receipt` is present; accounting
receipts `read_output`, `read_session`, and `output_budget_truncation` remain
optional. The raw query result types expose these receipts optionally because
`runList`, `runContext`, `runSearch`, and `runGet` return before final projection.
The metadata type is available from the root, core, query, contracts, and runtime
entrypoints. Producer continuation pages may reference the initial omission
receipt, and whole-result budget omissions retain their separate discriminant.

Tracked by [pm-oybmsd](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-oybmsd.toon),
[pm-jqgkis](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-jqgkis.toon), and
[pm-qal1uw](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/tasks/pm-qal1uw.toon)
(repository-only tracker records excluded from npm).
Native `PmClient.list`, `search`, and `context` reads and their standalone
convenience functions return sparse metadata when `after` resumes a producer
page. Retain the first page's filters, projection, sorting, totals and completeness
certificate. Subsequent pages carry `continuation_contract` with
`metadata: "reference"` and `restore_with: "omit --after"`; repeated metadata
is optional in `PmReadOutputProducerContinuation<Result>`. Whether more rows
follow describes the page itself, so every resumed page carries `has_more`,
true when `next_cursor` is present and false on the last page. An
`--output-limit` that cuts a page's rows also sets `has_more`, with `truncated`
and `applied_bound` naming that limit. A cut page can carry two kinds of
cursor, and two receipts can name a reissue:

- A **producer cursor** (`continuation_kind: "producer_cursor"`, or a page
  with no `continuation_kind`) goes to `--after` (`after`). After an output
  limit cut, the page keeps one only where the limit step rebased it onto the
  first row the limit withheld, under the rules below. Otherwise it carries
  none: `search` and `context` omit `next_cursor`, while `list --json` reports
  it as null.
- A **budget output cursor** (`continuation_kind: "output_cursor"`) goes to
  `--output-cursor` (`outputCursor`) with the same request and budget, never
  to `--after`. It resumes at the first row of the one collection it covers
  that this page did not deliver, and continues no other collection.
- `applied_bound.recovery` (`restore_with: "recovery"`) names the output
  limit's reissue: the same request, `after` and any `--output-cursor`
  included, with the `--output-limit <n>` (`outputLimit`) it gives, which no
  collection of the page exceeds. On a page an output cursor served, the
  reissue keeps that cursor and replaces only that slice. Where the new limit
  no longer matches the cursor's binding, the reissue is refused as
  `read_output_cursor_stale`; restart the bounded read without
  `--output-cursor`, as the refusal says. The restart reruns the producer
  page, so the restarted pages replace that page and every page served by its
  cursors, as step 2 describes; only a reissue that keeps the cursor replaces
  its slice alone. A reissue is named only where the rerun is known to
  return the same rows: the native handler produced the page unchanged, and
  the surface only reads (`list`, `search`, `get`, `history`, `events`,
  `contracts`, `aggregate`, `duplicates`, and the hybrid surfaces, whose
  writes admission refuses beside output controls; `list`, `search` and
  `events` write only caches that never change a result). A reissue is as exact as the producer's own
  continuation, not a snapshot: like a cursor page, it reads the tracker and
  the clock as they are when it runs, so a write between the two calls, or a
  relative time filter (`--updated-after=-1h`) resolved again, can change its
  rows. Every other cut page discloses the cut in `applied_bound` alone, where
  a reissue would be less exact than that continuation:
  - `deps`, and a context-intent read (`--for`) under a bounded budget, each of
    which selects its rows against a token budget measured on the bounded
    delivery (an intent read with `--output-budget unbounded` compacts
    nothing and names the reissue);
  - a first `activity` page, whose relative window (`--from 1h`) a reissue
    would evaluate on a fresh clock (a page read with `--after` replays the
    cursor's clock and names it);
  - `context` and `next`, which record what they serve as usage feedback that
    ranks their next run;
  - `health`, `graph`, `validate`, `assurance` and `stats`, which can write as
    they read (refreshed vectors and created history streams, a saved audit
    baseline, auto-fixes, applied presets and recorded verdicts, recorded
    observations), so a rerun reports the state the first run left;
  - `comments-audit`, which a package's handler serves;
  - a page an extension command produced, or a handler that replaced a native
    command, or an extension hook that replaced its rows: the host cannot vouch
    that extension code reads alone. An extension command says so with
    `read_only: true` beside `read_output`; its cut page then names the reissue,
    as long as no hook can replace results. See
    [Extension commands](#extension-commands-that-continue-a-cut-page).
- `output_budget_truncation.recovery` names the budget's own next step: a
  cursor, or a retry. Apply every control a retry carries. Where it carries
  `outputLimit` with `outputBudget` (the combined retry, offered where the
  budget left no cursor while this read's own output limit named the
  reissue), use it in place of the amount-only `applied_bound.recovery`.
  A retry that keeps an output cursor bound to the old budget (an intent
  read's) is refused as `read_output_cursor_stale`: restart without
  `--output-cursor`, as for a refused reissue above.

A loop therefore, on each page, where every reissue and retry reruns the
producer read the page came from (through the SDK, the producer's own result,
never a page an earlier projection already cut, which holds none of the rows
it withheld):

1. reissues first whenever `applied_bound.recovery` is named, even when the
   page also carries either kind of cursor. A cursor continues only its own
   collection, and replaying it keeps the same output limit, so another cut
   collection would stay cut: a budget cursor never makes that reissue
   optional. Use the combined retry instead where the budget receipt carries
   one, as described above;
2. replaces the cut page with the reissued one rather than appending it, and
   continues from the replacement's own cursor and receipts, never from the
   cut page's cursor: the replacement returns the cut page's rows again, so
   rows a cursor from the cut page delivered would arrive twice. Rows already
   collected through such a cursor are discarded with the cut page. A retry
   that leaves an output cursor out restarts the producer page instead, and
   so replaces that page and every page served by its cursors. Under an
   output session, a reissue that keeps `outputCursor` replays the input state
   of the slice it replaces, and a restart without `outputCursor` replays the
   input state of the producer page it restarts. The loop carries the
   replacement's `read_session.next_state` forward: the state a discarded page returned already counts its rows as
   seen and its tokens as spent, so the replacement would return those rows
   as `context_ref` rows and charge them twice. Where `budget_source` is
   `"session"`, a larger `outputBudget` cannot lift the session's ceiling:
   start a new output session with a larger `token_budget`, as described
   below ([pm-rgb8zc](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rgb8zc.toon); tracker record excluded from npm);
3. otherwise follows `next_cursor` while `has_more` is true: to
   `--output-cursor` where `continuation_kind` is `"output_cursor"`, else to
   `--after`, dropping any `--output-cursor` (`outputCursor`) the request
   carried. `aggregate` spells its producer cursor `next_after`, the key of
   the last group it delivered, and sets neither `next_cursor` nor
   `has_more` for it: a non-null `next_after` goes to `--after` the same way,
   also after a reissue. A producer cursor the page kept unchanged continues
   after the full producer page, and one an output limit rebased continues
   after the last row the page delivered; both go to `--after`, while
   an output cursor kept beside it is checked against the slice it served
   and refused as `read_output_cursor_stale` once the rows differ. Only a
   reissue or retry of the same slice keeps the output cursor. A page whose budget shortened only values inside its rows (an
   undeclared nested list) keeps the producer's own cursor with
   `continuation_kind: "none"` beside a budget retry: every row is present, so
   the cursor still goes to `--after`, and a caller that needs the shortened
   values takes the retry, replacing the page as in step 2, before advancing.
   Where the budget also cut `items` rows, the page names no retry for those
   values, so such a caller reruns the producer page with a larger
   `--output-budget` before following the cursor ([pm-ek50sp](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-ek50sp.toon); tracker record excluded from npm);
4. where a page names neither a cursor nor the reissue but
   `output_budget_truncation.recovery` names a retry, takes that retry before
   it ends, replacing the page as in step 2. The retry restores what the
   budget withheld. Where the page's own output limit cut rows and named no
   reissue (its `applied_bound` carries no `recovery`), the retry keeps that
   limit, so those rows stay withheld; the cut is disclosed in
   `applied_bound` alone.

`next_cursor` carries one continuation. A page whose budget compacted several
collections lists a continuation for each one a cursor can replay in
`output_budget_truncation.continuations`, so a consumer of more than one
collection follows each collection's chain from the page that first named
it. Where `next_cursor` is a producer cursor, it is the page's `items` route,
and an `items` entry in `continuations` is an alternative to it, never an
addition: follow one of the two for `items`, and the entries for the other
collections. A page an output cursor served cuts its other collections again from
their first rows, so a continuation it offers for one of them restarts that
collection ([pm-292pu3](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-292pu3.toon); tracker record excluded from npm). Take only the sliced
collection's rows from such a page, and from a retry that replaces it: its
other collections there repeat rows their own chains deliver. On a page the
read itself started, where a budget cut a collection that nothing on the page
resumes, the page names the budget retry of step 4 and no cursor at all, since
any cursor continues one collection and would leave those rows behind; a page
an output cursor served follows the replay rule below instead, where only its
sliced collection counts. That is a collection beside `items` that no
continuation replays, a collection under a plain object such as
`details.extras` included, or `items` itself where a row it keeps lost nested
rows: neither an `items` continuation nor a rebased producer cursor resumes
it then, and a replay of the nested rows cuts `items` again from their first
row. A nested collection that left the page with its row is delivered again
when the declared owner that withheld that row delivers it through its chain,
subject to that page's own limits and budget, whose receipt names their
recovery if they cut it again; but
one the page still holds, shortened, is resumed only by its own continuation,
which a cut below one of its kept rows withholds. One that left because a cut
shortened an undeclared collection under a kept row has no chain at all, and
the page names its retry. On a page an output cursor served, only the sliced collection counts,
nested or not, with the collections its kept rows hold, declared or not:
where no continuation resumes one of them, the page names its retry and no
cursor, never a sibling's cursor, which would restart the sliced rows. A
collection the budget shortened under a row it then dropped left with that
row, which the sliced collection's continuation delivers.
Where its continuation stands, it is the only continuation the page offers,
so `next_cursor` and the recovery continue the sliced collection. A page whose
sliced collection is complete offers no output cursor: a sibling's output
cursor would restart the sliced rows, and the sibling's rows arrive through
its own chain. A producer cursor the page keeps under the rules below still
continues the producer query.

`continuation_kind` names the cursor a page carries even where a lean
rendering drops an empty `continuations` array. Apart from the pages of an extension
command that declares its `continuation`, a cursor is rebased only on a page the native handler produced,
only when `items` is the one collection the limit cut, and only through the
own `id` of the last row it keeps, the row the rebased cursor names; the
producer cursor's last row must also carry the `id` that cursor names. Every
other cut page withholds its producer cursor: rows without their own `id` (a
full `search` hit, a `--fields` projection that leaves it out, `--fields
item.id`), a cut to another collection beside `items`, a page from an
extension, from a handler that replaced a native command or from an extension
hook (a command-result override or an `output_format` service) that changed
its rows' identities or order (a hook that returns the producer's rows in
order, such as a structured copy that adds fields, keeps the cursor exact),
and `context`, whose two focus collections share one producer order. Such a
page names the reissue where its rerun is known to return the same rows (see
`applied_bound.recovery` above), which a page extension code produced or
reshaped never is. The limit step keeps no producer cursor on a cut page,
whatever the cursor's type (an extension's own offset token included); a
budget pass on the same read may still add its own output cursor beside the
reissue. The same
holds for the producer's last page, which has no cursor of its own: a position taken from the incoming
`after` would be a guess once that row is deleted, while the reissue repeats it
and the producer places it exactly. An output budget on the same read that
withholds no rows of its own (it only shortens strings) leaves the cursor as
the limit settled it; one that withholds rows continues them as described
under budget compaction. No cursor, producer or output, advances past a
row the page keeps whose nested rows either cut withheld, since it would skip
them; an output cursor over those nested rows themselves (`items.0.rows`)
still continues them. A list the contract does not declare holds no nested
rows in this sense: where a budget only shortened such a list and cut no
`items` rows, the producer cursor still goes to `--after` with
`continuation_kind: "none"` beside the budget retry, which a caller that needs
those values takes first (step 3). A page an output cursor served offers no
continuation for a collection that contains or lies inside the one that cursor
sliced, since its rows there are not the rows a replay holds. Unless that
cursor sliced `items` itself, such a page that withholds rows keeps no
producer cursor either: its `items` restart at the producer page's first row,
so a cursor after them would repeat rows an earlier page delivered, and its
`next_cursor` carries the sliced collection's continuation, if any. One that
withholds no rows keeps the producer's own cursor, which continues after the
full producer page. Wherever a budget
receipt offers no continuation while this read's own output limit named the
reissue, its retry carries both: `recovery.sdk` is `{ outputLimit, outputBudget }`
(`--output-limit N --output-budget M`), with a budget estimated for the rows
the reissue restores, because the budget alone would cut the same rows again.
The estimate leaves out what it cannot see before the replay (a session
ledger's growth, a different rendering), so a replay it does not fit carries
its own receipt: that costs another step, never a row. Where the withheld rows
cannot be rendered at all (a structure nested past the engine's stack), the
estimate counts only the delivered page so the page itself is still returned;
no read can deliver such a row, so a retry that restores it fails as any read
of it does. The receipt's
`recovery_budget_multiplier` is the one that budget came from. An
`applied_bound` the producer supplied never adds a limit to that retry. A later output limit applied to a result that
already carries a budget continuation retires that continuation, whose offsets
count the rows the earlier pass delivered; the page continues with the cursor
this cut rebased (`continuation_kind: "producer_cursor"`) or with the reissue,
and a further cut rewrites that guidance again. On a read that names no
reissue (its `applied_bound` carries no `recovery`) the page continues with neither:
`continuation_kind` is `"none"` and the retry only repeats the read. A reissue or retry restores
withheld rows only when it reruns the producer read: applied to a page an
earlier pass already shortened, it can deliver only the rows that page holds. Where the earlier receipt
names a collection beside `items` that its budget shortened and the page still
delivers, a read that cuts rows keeps no producer cursor and offers no budget
continuation, in the limit and the budget pass alike: that cursor continues
`items` alone, and a replay of this page never holds the rows its input
withheld, so only the reissue or the retry still restores them. The receipt
is read before an include selection applies, so a selection that drops the
receipt but keeps the collection still withholds the cursor. Only the
collection's top-level field is judged: a nested path names its row by
position, which the earlier cut may have moved, so a selection that keeps
that field withholds the cursor even where it dropped the nested collection. A read that cuts
nothing leaves the input's cursor as it was, and a selection there drops the
receipt with its disclosure ([pm-mvdxul](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-mvdxul.toon); tracker record excluded from npm).
Two checks decide this
separately. A page whose `continuation_kind` names a cursor has one to retire
even when a lean rendering dropped the `continuations` array, and its
`continuation_kind` is always rewritten. The receipt's own recovery is rewritten
only where it carries a positive whole `budget_tokens`; otherwise the receipt is
left as it was
([pm-xrd38g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xrd38g.toon); tracker record excluded from npm). A typed
SDK read that passes `outputLimit` (or `output_limit` to the projection helper)
declares this receipt as `applied_bound` (`PmReadOutputAppliedBound`); a
producer's own applied bound widens to include it, because a cut replaces it,
and a declared `output_budget_truncation` widens to the disclosure the cut may
rewrite.
The projection helper's result admits an absent cursor, or a string output
cursor in place of a producer's own literal, whenever an output limit may
apply or a budget other than `"unbounded"` may bind; with no budget given the
default budget binds, so only an `"unbounded"` budget the type keeps as a
literal leaves the producer's cursor type as it was. A first
`search` or `context` page that holds every row omits `has_more`, so its
absence ends the loop. `list` reports it in JSON and in `--full` TOON; its
other TOON projections (the default brief one, `--compact` and `--fields`) may
leave it out of a page that holds every row, where its absence also ends the
loop. The query page's `truncated` stays
first-page metadata, so a loop follows `has_more`
([pm-gh1854](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1854.toon);
tracker record excluded from npm).
### Extension commands that continue a cut page

pm does not know what the cursor of an extension means, so it takes the cursor
of a page that `--output-limit` cut away. A command that can continue after any of its rows
declares it ([pm-gh1913](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1913.toon);
tracker record excluded from npm):

```ts
api.registerCommand({
  name: "demo rows",
  flags: [{ long: "--after", value_name: "id", description: "Continue after this row" }],
  read_output: { row_keys: ["rows"], continuation: { option: "after", row_field: "id" } },
  run,
});
```

| Declaration | A page cut by `--output-limit` |
| --- | --- |
| `continuation` | `next_cursor` is `row_field` of the last row it kept; pass it to `option`. No reissue is needed. |
| `read_only: true` | No cursor; `applied_bound.recovery` names the limit to repeat the read with. |
| neither | Only the amount. Repeat the command without `--output-limit`, or use `--output-budget`, whose output cursor walks any read. |

`continuation` needs exactly one `row_keys` collection. `row_field` is one own
field of a row that holds a text or a whole number, and the command has to return
the rows behind that row, in the same order, when it gets the value. A field that
an `--output-include` leaves out still counts. Where the last row has no such value,
the rows are an object map, the limit cut another list as well, an earlier output
budget cut the page, or a hook changed anything in a row but added fields, the page is
treated as one without the declaration. With such a hook installed, a row also has to be
plain data: no dates or other objects of a class, no functions, no getters. `pm contracts --command "<path>" --full` publishes it.

A package path such as the `files export` of an exporter called `files` never has the
read surface of the native command its first word names; other spellings of a command of
pm, such as `item notes` or `packages manage`, keep the one of that command
([pm-db6kl1](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-db6kl1.toon);
tracker record excluded from npm).

An extension command's `--after` continues a page only when its value carries
the SDK query-cursor envelope. A package operand that happens to be named
`--after` keeps its first-page metadata
([pm-gh1798](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1798.toon);
tracker record excluded from npm).

Calls whose options contain no producer cursor retain their first-page types.
Omitting the options argument has the same precise type as passing `{}` for
client and standalone `list`, `context`, and `search` calls; it does not imply
that an explicit budget, session, or output cursor was supplied.
Options with an optional cursor can return either page shape. When a budget,
session, or output cursor is possible, first use `isReadOutputBudgetExceeded`
to narrow the omission branch before accessing rows. This remains required for
unions of option shapes: a budgeted variant cannot be erased by an unbudgeted
variant. The low-level query producers retain their original result contracts;
metadata suppression belongs to the shared native SDK transport.

```ts
const first = await client.list({ brief: true, limit: "10" });
consume(first.items);
let cursor = first.next_cursor;
while (cursor) {
  const page = await client.list({ brief: true, limit: "10", after: cursor });
  consume(page.items);
  cursor = page.next_cursor;
}
```

## Cross-Call Context Sessions

Typed session results are tracked by
[pm-t1p1jv](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-t1p1jv.toon)
(repository-only tracker record excluded from npm). After narrowing budget
omission with `isReadOutputBudgetExceeded`, use `isReadOutputSessionReference`
from the SDK or `sdk/core` before accessing row prose or a search hit's nested
`item`. A reference contains only `id` and `context_ref`. Calls with no session,
including calls that specify only an output budget, retain their ordinary row
types. The direct `applyReadOutputDimensions` helper also infers session
capability from its options, including the accepted `output_session` spelling.
Unspecified or explicitly undefined session options retain ordinary rows;
optional, union, or dynamically typed session options admit references.
`PmReadOutputSessionResult<Result>` models literal `row_contract.row_keys`
paths (including nested arrays and keyed maps). Dynamic path declarations
conservatively admit references in nested collections, and envelopes without a
row declaration use the top-level array fallback. Keep package row paths literal
with `as const` to preserve precision in package result declarations.

```ts
const page = await client.context({ outputSession: sessionState });
if (!isReadOutputBudgetExceeded(page)) {
  for (const row of page.high_level) {
    if (isReadOutputSessionReference(row)) consumeReference(row.context_ref);
    else consumeTitle(row.title);
  }
}
```

Read-option recovery is tracked by
[pm-7gpx34](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-7gpx34.toon)
(repository-only tracker record excluded from npm). For explicit static encoding,
use `--output-format toon|json` across read commands. Completeness uses
`--output-include full` on list, search and get; context detail depth uses
`--depth full`. These controls retain the normal row and token ceilings.
When a completeness spelling is refused on a read command that has an
equivalent spelling of its own, the error provides
`recovery.suggested_retry_args` for that same command. Examples are
`get/context --brief`, which becomes `--depth brief`, and
`list/search/history --depth full`, which becomes `--full`. The same applies to
`--toon` on list, search, context or get, which becomes `--output-format toon`.
The correction is derived from runtime contracts, not from a hand-maintained
list. A boolean `--<level>` maps to `--depth <level>` only when that command's
`--depth` flag contract declares the level in its `values` domain. A
`--depth <level>` maps to `--<level>` only when the level is one of the
command's declared read-output projection modes. `--depth standard` on a
command without `--depth` replays without the flag, because standard is every
command's default level. Aliased paths such as `deps` and `health` replay on
their canonical noun-first path (`pm item deps`, `pm ops health`). When a
command has no equivalent, for example `search --depth brief`, no retry is
guessed. The refusal instead lists the controls that command accepts: for
search, `Completeness controls accepted by pm search: --compact, --full.`
([pm-gh1626](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1626.toon);
repository-only tracker record excluded from npm). The SDK's
`resolveReadOptionRetryArgs` exposes the same token-preserving correction, and
`resolveReadCompletenessControls` returns each command's declared vocabulary.
Conflicting controls such as `--fields`, `--output-include`, `--section`, `--for`
or another completeness flag, and ambiguous operands, do not receive a guessed
retry.
An explicit `--json` conflicts with `--toon`, so that invocation receives no
encoding-changing retry. Non-conflicting TOON refusals include the corrected
command in human output without requiring JSON diagnostics.

`--output-session <json>` / `outputSession` composes the four per-call
dimensions across a request group. The caller supplies versioned state and
passes the returned `read_session.next_state` to the next read:

```json
{
  "version": 1,
  "id": "orientation",
  "token_budget": 4000,
  "spent_tokens": 0,
  "seen_item_ids": []
}
```

The session ceiling and an explicit `--output-budget` both bind; the smaller
remaining allowance wins. Rows for item facts already present in the caller's
context become `{ "id": "pm-a1b2", "context_ref":
"session:orientation:pm-a1b2" }` instead of repeating prose. References retain
stable item identity and can be restored with `pm get <item-id> --depth brief` when
the prior context is unavailable. The receipt reports estimated and charged
tokens separately when the remaining group allowance is smaller than the
minimum control envelope, plus the accumulated spend, remaining capacity,
newly served items, and suppressed repeats.

The carried served-item set accepts at most 10,000 identities. A receipt always
preserves identities already present in the supplied state and retains newly
served identities in deterministic order until that capacity is full. When a
single read crosses the boundary, `seen_item_overflow_count` reports how many
new identities were not carried forward; those facts remain in the current
envelope and may be served in full again on a later read. The emitted
`next_state` therefore always remains valid input to the next call without
silently widening the safety bound.

Session state is deliberately caller-carried: CLI processes, SDK clients, MCP
hosts, and packages share the same deterministic primitive without a hidden
daemon or mutable cache. Validation rejects unknown fields, invalid identifiers,
unsupported schema versions, unsafe integers, and spend beyond the declared
ceiling before a read executes.

The mandatory orientation calibration runs `context`, `list`, `search`, `get`,
and `next` against both a two-item tracker and a 2,243-item tracker. Its
cross-call ceilings are strict: complete serialized bytes and cumulative spend
may only shrink, while repeat suppression may only hold or improve. The gate
also fixes the expected unique-fact shape:

| Tracker tier | Group spend / budget | Seen items | Suppressed repeats | Delivered bytes |
| ------------ | -------------------- | ---------- | ------------------ | --------------- |
| 2 items      | 3,820 / 20,000       | 2          | 3                  | 15,274          |
| 2,243 items  | 10,156 / 20,000      | 106        | 7                  | 40,614          |

These are deterministic synthetic-corpus measurements from
`scripts/release/context-intent-calibration.json`; they contain no hosted
tracker content.

## Precedence and Compatibility

Resolution is deterministic: canonical controls win over command-local compatibility options, which win over intent defaults, which win over command defaults. Existing options such as `--fields`, `--limit`, `--token-budget`, `--format`, `--brief`, and `--full` remain accepted. Contract output marks them as hidden compatibility aliases and supplies a migration hint; traversal, cursor, side-effect, and streaming controls instead receive an explicit behavior-preservation hint because a static output control cannot replace their semantics. Callers that omit the four shaping dimensions retain the established data projection; the one intentional envelope correction is that repeated `row_contract` metadata is now opt-in.

The command default budget applies to what an agent reads: command output and MCP
answers. A read that a program makes through `PmClient` or `runAction` has none
unless the call names one, so it is complete up to its own limit
([pm-gh1916](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1916.toon);
tracker record excluded from npm). This includes a client inside a package
command. The host bounds what that command returns when it declares
`read_output`. See
[complete and budgeted reads](SDK.md#complete-and-budgeted-reads).

Completeness spellings preserve their established promise. `pm list-all` and
list-family `--no-truncate` imply an unbounded cost dimension when the caller
does not supply `--output-budget`; they cannot silently return a budget-trimmed
subset while claiming to return every matched row. An explicit canonical
budget still has precedence and may request a bounded result deliberately.
The same SDK-native rule applies to every declared complete-result spelling,
including `contracts --full`: explicit completeness defeats only the implicit
default ceiling. If an explicit caller budget cannot retain any useful domain
result, the CLI still prints the parseable omission receipt but exits 2; a
consumer therefore cannot interpret the missing command or action arrays as a
successful empty contract.

```bash
pm list --status open --output-include id,title,status --output-limit 10
pm context --for orient --output-budget 900 --output-format toon
pm search "runtime contracts" --output-limit 5 --output-format json
pm stats --output-row-contract
pm contracts --full --json
```

Canonical amount, encoding, and cost controls that leave an already-fitting result unchanged do not add a `read_output` receipt. Explicit include projections, sessions, continuations, and `--output-row-contract` retain the detailed receipt. Every shaped or budget-compacted result carries a `read_output` receipt with the requested dimensions, precedence, observed option provenance, deterministic estimated token count, string/row compaction signals, and budget outcome. When canonical controls are present, `canonical_options_used` records spellings such as `--output-include`; the optional field is omitted when no canonical control was supplied so minimum-budget session receipts remain compact. `legacy_aliases_used` and `migration_hints` record only compatibility flags the caller actually supplied. A command-local flag synthesized internally to execute a canonical projection mode is therefore never misreported as deprecated syntax. When both spellings are supplied, both provenance arrays report that mixed invocation. Budget degradation discovers nested arrays as well as declared result rows, so validation diagnostics and other governance payloads compact their inner findings before the useful result is omitted. `compacted_row_paths` names every reduced collection without redefining those nested arrays as ordinary pagination rows.

The estimate is `ceil(utf8_bytes / 4)` for the complete envelope. The CLI uses
its selected built-in JSON or TOON representation, including indentation and
the final newline. SDK calls that select `outputFormat` use that representation;
structured SDK calls without a renderer retain compact JSON measurement.
The native SDK dispatcher preserves that distinction for packing decisions,
infeasible-budget receipts, and session debits, including the returned next state
([pm-gh1552](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1552.toon),
repository-only tracker record excluded from npm).
MCP answers without a format keep the conservative workload-class ceiling
(`default_max_estimated_tokens`, also used as the generated TOON ceiling).
Selecting JSON explicitly opts into its larger declared rendering allowance;
serializing a result for measurement does not implicitly select that policy.
Per-call and session receipts include their own cost and continuation disclosure.
Compaction reserves room for that disclosure before returning a useful page, so
an envelope cannot claim to fit merely because its rows fit before receipts were
added. Each selected collection uses a measured prefix search instead of irreversible
halving, retaining the largest prefix that fits with the other collections held
fixed. `applied_limit` and both continuation forms follow the retained item count.
A complete page and a truncated page have different mandatory metadata costs;
row counts across that boundary are not an unconditional monotonicity guarantee. An infeasible ceiling returns the explicit omission result.

For `context` and `next`, that final projection is also the usage-feedback
delivery boundary. The SDK carries a JSON-invisible serve receipt through
intent and universal output projection, then appends the final omitted decision
and exact emitted item ids. An infeasible output budget records zero delivered
rows; it can never leave the packer's earlier inclusions marked as served.
`PmClient` finalizes the receipt before resolving, while the CLI finalizes it
from the exact active result passed to telemetry and after-command hooks.

String compaction shortens an explanatory string longer than 240 UTF-16 code units to a Unicode-safe prefix followed by the compaction marker `…[+N chars]`, where `N` is the number of code units left out. The marker is the write-side signal: `pm comments`, `pm notes` and `pm learnings` refuse an `--edit` whose replacement text ends with it (`annotation_text_compacted`, exit 2, nothing written), because that text came from a compacted read and would replace the stored entry with the prefix. Re-read the entry with `--output-budget unbounded`, apply the change to the full text, and retry; a bare trailing ellipsis is ordinary text and is accepted. A continuation token is never compacted: any string under a `cursor` key or a key ending in `_cursor` (`next_cursor`, `output_cursor`, `source_cursor`, ...) is emitted whole in JSON and TOON, with or without `--for`. The exemption covers the envelope and its sections, not tracker item documents: on the native item reads `get`, `list` and `search`, the fields of `item` and of every `items` row are item content, so a custom field named like a continuation key (`sync_cursor`, `next_cursor`) compacts like any other string and a budgeted page still returns its rows. Every other surface keeps the exemption at any depth, including an extension that declares `items` rows, because its rows may carry genuine tokens. A cursor argument that still carries an ellipsis is refused with `invalid_query_cursor` (or `read_output_cursor_invalid` for `--output-cursor`) and the reason `cursor_compacted`, naming the larger-budget read that returns it whole.

When rows are dropped to satisfy a ceiling, the result also carries `output_budget_truncation`, naming the binding budget and its source, any explicitly requested dimension the budget overrode, every compacted collection path, and executable CLI/SDK/MCP recovery options — a default ceiling can override an explicit `--output-limit unbounded`, and that override is reported rather than silent. If a producer supplied an opaque item-page cursor, compaction may rebase it to the last row actually returned, reporting `continuation_cursor_rebased: true` and `continuation_kind: "producer_cursor"`, whether or not the row contract declares `items`; following a rebased cursor therefore cannot skip rows removed from the middle of a producer page. A budget-compacted last page, which carries only the incoming cursor, still takes its position from that cursor, which lands one row late once that row is deleted between reads ([pm-2lx2fs](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-2lx2fs.toon); tracker record excluded from npm). It rebases only a page the native handler produced, never one an output cursor served for another collection, and never where the budget cut a collection beside `items` that no continuation replays (that page names its retry and no cursor), and whose `items` no extension hook (a command-result override or an `output_format` service) reordered, removed or replaced, and only where each kept row's own `id` names its position; rows without one (title-only `search` rows, for example) leave the cursor withheld, and the page's `continuation_kind` (beside `next_cursor`) and the receipt's `recovery` (in `output_budget_truncation`) say how the page continues. A context-intent budget (`--for`) compacts `list` and `search` rows only on such a page. Under an intent budget, a replacing handler's or a hook's `list` or `search` page is delivered whole when it fits and otherwise omitted with its recovery (the `output_budget_exceeded` branch, `PmReadOutputBudgetExceeded`, under `--output-budget`; the legacy `--token-budget` spelling returns `budget_exceeded` instead, which `isReadOutputBudgetExceeded` does not match, so detect either with `isReadResultOmittedForBudget`), since the intent pass cannot rebuild a cursor from rows it did not order ([pm-w00mm7](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-w00mm7.toon); tracker record excluded from npm). Without an intent, the shared budget pass continues an extension's, a replacing handler's or a hook's page with its output cursor; keeps its retained rows with `continuation_kind: "none"` and a budget retry when its row contract declares no collection a cursor can replay; or is omitted with its recovery (`PmReadOutputBudgetExceeded`) only when no useful result fits at all. If no useful content can fit, `PmReadOutputBudgetExceeded` provides a discriminated omission result, a compact `{ outputBudget: "unbounded" }` recovery object, and `omitted_result_estimated_tokens`, the last useful-result estimate before omission; use `isReadOutputBudgetExceeded` before accessing result-specific fields. The encoding control `--output-format <toon|json>` also applies to mutation envelopes, including the mutation modes of `comments`, `notes`, `files`, and `docs`. Other universal read controls remain rejected before mutation execution. `--json` remains supported.

A command that is not a read surface refuses every universal output control that shapes a read (`--output-include`, `--output-limit`, `--output-budget`, `--output-session`, `--output-cursor`, `--output-row-contract`) with `read_output_surface_unsupported` (exit 2) before it runs; a renderer-only `--output-format toon|json` stays accepted: "Universal output controls apply only to read commands; <command> is not a read surface." `details.output_option_keys` names the control keys the caller supplied. An extension command is a read surface only when it declares `read_output`; its refusal says so ("extension command <command> (<package>) declares no read_output.") and adds `details.extension`, `details.extension_package`, `details.declared_read_output: false` and an author-facing `details.author_recovery` naming the declaration, and the test harness's `findUndeclaredReadSurfaces` reports a read command that lacks it. An importer's or exporter's command (`<name> import`, `<name> export`) cannot declare one, since `registerImporter` and `registerExporter` accept no `read_output`; it is judged by the handler dispatch runs, so a `registerCommand` that later replaces the path is judged as itself. Its refusal keeps naming the owner, adds `details.import_export_command: true`, and advises dropping the controls or exposing the rows through a separate `registerCommand` read command, and the harness never reports it. A custom path bound to a native action (`{ action: "list" }`) can never declare `read_output` either; its refusal still names the extension that owns the path, and a `registerCommand` so bound adds `details.native_action`, and both its `required` text and its `author_recovery` advise binding it to an action of its own before declaring `read_output` ([pm-gh1814](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1814.toon); tracker record excluded from npm). The CLI, `PmClient.run` and the extension test harness apply the same check, and `READ_OUTPUT_SURFACE_UNSUPPORTED_CODE` is exported ([pm-gh1769](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1769.toon); tracker record excluded from npm).

That rejection is typed ([pm-rrwh2o](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-rrwh2o.toon); tracker record excluded from npm). A `comments`, `notes`, `learnings`, `files`, `docs` or package-catalog mutation, or a package-manage call with `--fix-managed-state` (adoption writes managed state; [pm-bmov36](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bmov36.toon)), given `--output-include`, `--output-limit`, `--output-budget`, `--output-session`, `--output-cursor` or `--output-row-contract` exits 2 with `read_output_mutation_conflict` before anything is written. `details.output_controls` names the offending flags, `details.output_option_keys` names the option keys the SDK or MCP caller supplied, and `details.mutation_options` names the mutation that made the call a write. The CLI recovery's `suggested_retry_args` is the caller's own invocation without those controls and their values; tracker scope, operands and every other option stay where they were. The CLI withholds `suggested_retry_args` when it cannot rebuild the invocation safely: an option whose value arity is undeclared, a control that took a flag-like token as its value, a control right after a value-taking option, a tracker selection that cannot be bound, an enclosing SDK revision scope whose guards never reached argv, or a token that may carry URL credentials, meaning any token with both an `@` and a `:` (a package source such as `https://user:token@host/pkg.tgz`), so the recovery never repeats a secret in another field. That check is deliberately conservative: a scoped package name beside a colon also gets no retry. The refusal then still names the controls, and the caller rebuilds the retry from its own arguments. SDK and MCP callers drop the named keys. To bound or page the collection, read it with the controls in a separate call after the write. A mutation call without output controls returns its receipt whole: the same predicate that refuses the controls keeps the default ceiling from paging it, since a cursor from a write could only be replayed with the mutation option. Positional annotation text (`pm comments pm-a "text"`) counts as `--add` for both, an annotation text source counts as the handlers select one (`stdin` only when literally `true`, `file` only as a path string, so a forwarded `stdin: "false"` stays a listing; a list value, which only an extension-declared list flag produces, is never read by a native handler, so it counts only for an extension handler that takes the path, by presence), an empty list value is a read only for the native linked-artifact handlers (`files` or `docs` with `add: []`), which write only a non-empty list, while a native annotation handler reads a defined `add` as its text and an extension handler is judged by presence, so `comments` with `add: []` is refused, a lifecycle flag (`fixManagedState`, `install`) writes only when it is literally `true`, and a nested snake_case lifecycle key (`fix_managed_state`) is judged under the camelCase name SDK dispatch renames it to, as the handlers treat them. An SDK `files` call is judged by the branch its handler runs: a non-empty `lookupPath` is a lookup that ignores every write option, and `discover: true` writes only with `apply: true`; only discovery consumes `apply`, so the linked-file listing ignores it. The CLI `files discover` subcommand runs that discovery branch, so a preview with `--note` and no `--apply` is a read. The CLI judges a call again after each extension override rewrites it: the preparation parser pass, the preflight override (before the mutation-only write gates, such as the `item_format` pin on a legacy tracker), and the final dispatch parser pass. It reads the options and positionals the override hands the handler, as that handler reads them (`cliReadOutputOptions`, which CLI output finalization also reads, so both judge one invocation alike): a lifecycle write flag in any spelling the `package`/`extension` handlers accept (`fix_managed_state`, listed in `CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS`), a selector alias those handlers fold before choosing the action (`--list` selects explore and `adopt_all` selects adopt-all, listed in `CLI_LIFECYCLE_SELECTOR_SPELLINGS` and read through `readCliLifecycleSelector`, so `pm package --list manage` is refused like `--explore`), positional annotation text, bare `files` by its linked-file branch (its handler never reads `discover` or `lookupPath`), for `files discover` always the discovery branch with `apply` read as `Boolean(apply)`, and for `files lookup` always the lookup branch, which writes nothing. After the preflight override and on the final dispatch pass it reads them as the handler reads them after Commander synchronization, so a key an override omitted that Commander still hands the handler (a write flag a preflight override added) counts too. A native handler declares that view where it is registered and reads its options through the same function (`readCliHandlerOptions`): a `package`/`extension` lifecycle handler reads Commander's `optsWithGlobals()`, where the parent command's value of a flag both declare (`--fix-managed-state`, which the parent consumes) wins over an override's leaf value, and an extension handler that takes the path reads a copy of the command options the last override returned, without a key the override removed that Commander still keeps. It pairs them with the output controls the user typed, `--output-row-contract` included, taken from the parsed root options before any override ran (`cliReadOutputAdmissionOptions`): a control an override places in the command options, in either spelling, is the override's own default and never turns the caller's write into a refusal. The native branch rules (bare `files` by its linked-file branch, `files lookup` and `files discover` by theirs) apply only when the native handler runs; an extension handler that takes the path is judged by the options it receives, so `discover: true` with `apply: true` it translates from its own flag is a write. The native handlers' branch and type rules (a lookup writes nothing, only discovery consumes `apply`, `stdin` counts only when literally `true`, a lifecycle flag only when one of its spellings is literally `true`) describe only those handlers: an extension handler that inherits a native read surface (registered at its path or bound to its action) reads its options its own way, so every mutation option it receives that asks for a write counts, for admission and finalization alike (`readOutputMutationOptions`). A provenance `lookupPath` beside an `add`, or `stdin: "markdown"`, is a write there. SDK dispatch records the handler it runs (its own handler for a native action), so a CLI extension command registered at a native path never changes how an SDK call is judged. A CLI annotation source is judged as the native CLI handler reads it, through the readers its source resolver calls (text sources only as strings, entry indexes only as numbers), so a parser preset that fills an unset `edit` with `null` leaves a listing a listing; an SDK caller's options keep the SDK's own rules, where a defined `edit` selects the edit mode. A CLI `files` or `docs` source is likewise judged as the native handler reads it (`readCliLinkedArtifactList`: a path list as given, one string as a one-entry list, anything else as nothing; `--note` only as a string), so a link preset's `add: null` lists too. Output finalization merges the raw option sources before it derives that view, so a raw value never overrides what it derives (an extension handler's positional comment stays a write although its options carry `add: undefined`); a standalone SDK `printResult`, outside any CLI invocation, is judged by the dispatch options it passes, as given, and so is a result an extension prints for another command from inside a CLI invocation (a catalog page printed by `ledger export`): neither the invocation's operands nor its own options reach it. A native annotation handler counts only the text sources it reads after its own source resolution. The CLI handler resolves the aliases it reads (`CLI_ANNOTATION_TEXT_ALIASES`: `learnings` reads `add` and `text`, never `learning`) into one `add`, and the CLI view does the same, so a form preset's `learning: null` lists and `details.mutation_options` names `add`. The SDK handler reads `add` (input normalization folds `text` into it), `stdin`, `file`, `edit` and `delete`, and notes also `addJson`, so a `PmClient.run("learnings", { options: { learning: null } })` call is a paged listing as well. An extension handler on an annotation surface is still judged by every alias it receives. A bare CLI lifecycle root is classified by the positional operand the native handler takes its verb from (case-folded as dispatch folds it, with an action flag beside it keeping precedence, so `pm package MANAGE --offline` reads as package-manage), never by an `options.target` an override supplies without rewriting argv; an extension handler on the root keeps that `target`. An extension handler that fails with an ordinary error declines the call and the native action runs, although the handler stays registered: the CLI records that the native handler runs and judges the call again before the native action writes, and output finalization reads the same identity, so an override's `apply` under `files discover` is a discovery write there. So a write an override adds is refused as a typed one is. Pending extension migrations are host preparation that every invocation runs, reads included, so they are not the refused command's write: the preparation-pass check refuses before they run, and a parser whose final pass adds a write its preparation pass did not is refused at the final pass, after that preparation. `READ_OUTPUT_MUTATION_CONFLICT_CODE` and `READ_OUTPUT_SHAPING_CONTROL_FLAGS` are exported for package authors.

Cursor recovery carries the opaque value once in `recovery.cursor` and declares
the accepting `cli`, `sdk`, and `mcp` binding beside it. This avoids
serializing the same cursor once per transport while retaining an executable,
machine-readable binding for each surface.
When `restore_with` is `"recovery"`, consumers must resolve the adjacent
`recovery` object: pass its `cursor` value through `cli` (`--output-cursor`)
or the `sdk`/`mcp` field (`outputCursor`) while repeating the original query.
The string is a reference, not a shell command. Other `restore_with` values
provide retry guidance when no declared row collection can continue.

Budget-compacted declared row paths are independently resumable. The
disclosure's `continuations` entries name the row path, retained/remaining/total
counts, and an opaque cursor. `continuation_kind` distinguishes a rebased
producer cursor, a universal output cursor, and a page the budget gave no
cursor of its own; `next_cursor` mirrors the first universal entry for
ordinary one-path consumers. A budget page therefore continues one of four
ways: with a producer cursor rebased onto its last delivered row
(`continuation_kind: "producer_cursor"`, passed to `--after`), with an output
cursor where a declared path can be replayed (`"output_cursor"`), with the
producer's own unchanged cursor where the budget shortened only values inside
its rows (an undeclared nested list; `continuation_kind: "none"` beside a
budget retry): every row is present, so pass that cursor to `--after`, and
take the retry first only to read the shortened values; or, where no declared
path can be replayed and the producer cursor would skip the withheld rows,
with no cursor at all (`continuation_kind: "none"`): the receipt's `recovery`
then names the retry. Reissue the same request with every control
it carries: a larger `--output-budget`, and `--output-limit` too where it
names one (a budget-only retry keeps the request's own output limit). A retry
on a page an output cursor served keeps that cursor, and a cursor bound to the
old budget (an intent read's) is refused as `read_output_cursor_stale` before
any slice is delivered: restart the bounded read without `--output-cursor`, as
the refusal says, and let the restarted pages replace the producer page and
every page its cursors served (step 2 above). Where
`budget_source` is `"session"`, the binding ceiling is the output session's
remaining tokens, which a larger `--output-budget` cannot lift: start a new
output session with a larger `token_budget`, as the receipt's migration hint
says. A row the renderer cannot serialize at all (a structure nested past the
engine's stack) fails any read that delivers it; no retry can restore it
([pm-xrd38g](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-xrd38g.toon); tracker record excluded from npm).
If the receipt carries an output cursor, replay the same query and budget
with `--output-cursor <cursor>` / `outputCursor`. The cursor validates the
command, declared continuation path, total, and canonical content fingerprint
before slicing, so same-cardinality content changes and other stale replays
fail closed instead of skipping evidence. A
bounded recovery therefore does not require replacing a 600-token request with
an unbounded multi-megabyte response;
`recovery_budget_multiplier: 1` declares that each next page retains the same
useful-result ceiling.

An intent read (`--for`) binds its output cursors to the producer's
uncompacted rows, cut to the prefix its intent projection keeps before any
envelope overhead is charged. That is the collection an unchanged replay
rebuilds, and because the fingerprint covers the uncompacted text, string
compaction cannot hide an edit in an omitted suffix. Row compaction measures the intent
receipt with the estimate it will finally report, so the settled envelope fits
the budget it was compacted to. When a settled envelope still exceeds the intent
budget and is projected again with that overhead charged, the second pass
delivers a shorter prefix, but its cursors keep the first pass's row count and
fingerprint. A replay therefore resumes right after the last delivered row, and
`read_output_cursor_stale` stays reserved for a changed source. An output
cursor issued by 2026.11.19 or earlier over a string-compacted intent page
fingerprinted the compacted rows, so after upgrading it fails closed with
`read_output_cursor_stale`; restart the bounded read without the cursor.

Chronological annotation collections keep their newest rows instead
([pm-8s53lj](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-8s53lj.toon);
tracker record excluded from npm). `PM_READ_OUTPUT_TAIL_RETENTION_POLICIES`
declares the `comments`, `notes` and `learnings` row paths, and
`readOutputRetainsTail(command, path)` answers for one path. Budget compaction
and `--output-limit` retain the tail of those paths, matching the producer's own
latest-N `--limit`. Their continuation cursor carries `direction: "backward"`:
`offset` counts the older rows still withheld, `remaining_rows` equals it, and
replaying the cursor delivers the newest rows before that offset. A cursor whose
direction disagrees with the path's declared retention is refused as
`read_output_cursor_stale`. A withheld tail also sets the policy's `total_key`
(`total_count`) beside `count`, and a producer `returned_count` is refreshed to
the delivered page. Keeping the tail moves every kept row to a new position, so
a collection nested under one of those paths, whose declaration names its row
by position, no longer names the same row. Such a page offers no continuation
for the tail path or for any collection below it, and names its recovery
instead: the budget retry `output_budget_truncation.recovery` carries for a
budget cut (the combined retry where it carries both controls), and the reissue
`applied_bound.recovery` names for a cut `--output-limit` alone made. The slice an output cursor served moves its rows the same way: a page
it served offers no continuation for that collection, nor rebases a producer
cursor over it, where the contract declares a collection nested under it. A
`history` replay delivers one root collection (`history`, `compact_history`,
`provenance_history` or `diff`), so a collection declared under a history row
offers no continuation either, and the page names its budget retry.

The MCP `pm_comments` listing applies no producer page of its own
([pm-sbqn4h](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sbqn4h.toon);
tracker record excluded from npm). It used to return only the newest 20
comments, so a backward cursor stopped at that page's edge while `has_more`
stayed true. A listing now reports `total_count` and `has_more` and leaves the
bound to the output budget, exactly like `pm_notes`, `pm_learnings` and the
CLI. Following `next_cursor` alone therefore reaches the oldest comment, and
`has_more` is true only while a cursor continues. `options.limit=N` still
selects the newest N comments; there the caller chose the window, so
`has_more` can report older comments without a `next_cursor`, and the caller
raises or removes the limit to read them. The same holds for `outputLimit`:
a universal row limit truncates without a cursor, so `has_more` reports the
older comments and the caller raises or removes it. Inside such a window, a
`next_cursor` still pages through the rows the budget trimmed. Without either
limit, `outputBudget: "unbounded"` returns the complete listing in one
response. A budget too small for even one comment omits the listing
(`output_budget_exceeded`, no `next_cursor`); retry with `outputBudget:
"unbounded"`, keeping any `outputCursor` already being followed.

Health continuation fingerprints use a versioned nonvolatile-snapshot policy
for the `checks` row. Command-lifecycle telemetry may refresh timestamps, queue
counters, and pending spans between pages, so the policy excludes only those
explicit direct fields from the `telemetry` row's `details`. The row identity,
verdict, enabled state, capture level, endpoint, environment overrides, probe
result, and failure errors remain fingerprinted. Every other health check also
remains fully fingerprinted; changing storage, integrity, history, or another
stable check fails closed. `PM_READ_OUTPUT_CONTINUATION_FINGERPRINT_POLICIES`
publishes the exact ignored detail fields per dynamic row. The package manager
(`package-manage`, path `details.extensions`) ignores only each row's
`last_update_check_at`, which an online read refreshes even when nothing
changed (a keyed collection, such as an `output_format` service's map by
package name, is normalized entry by entry under its key, like an array); installed and remote versions, commits and update verdicts stay
fingerprinted when the projected rows carry them, so a real change in a
delivered field still fails closed. A keyed collection's fingerprint binds its
entry order, which is the order pagination slices it in, so a producer that
reorders the keys invalidates the cursor instead of resuming at the wrong
entry; the keyed form is tagged, so a producer that switches to an array of the
same `[key, row]` pairs invalidates it too. The fingerprint covers the rows as
projected: a field the projection omits is never fingerprinted, so a change to
it alone leaves the cursor valid. A policy never empties a
row: a projection that delivers only the ignored field is fingerprinted whole,
so a cursor issued under it fails closed once an online read refreshes the
timestamps (project a stable field such as `name` beside it to keep paging)
([pm-bmov36](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-bmov36.toon);
tracker record excluded from npm). Other commands still
fingerprint every field, including fields with the same spelling, and any
policy-version change fails closed against an older cursor.

When compaction affects a nested collection that is not declared resumable,
the recovery budget is derived from the larger of the binding ceiling plus one
and the measured pre-compaction result. The SDK adds a 25% envelope margin and
rounds up to 100 tokens. The CLI, SDK, and MCP bindings therefore receive the
same finite value, which is strictly larger than the request that already
truncated. If safe-integer arithmetic cannot represent that value, recovery
uses `unbounded` explicitly. `resolveReadOutputRecoveryBudget()` exposes the
versioned pure calculation to package authors; there is no hard-coded smaller
retry and no recovery cycle.

Comments, notes and learnings declare `budget_retention_policy: ordered_suffix`:
budget compaction keeps their newest rows and their continuation pages
backwards (see the tail retention policy above). Every other surface except
assurance declares `ordered_prefix`.
Assurance declares `budget_retention_policy: verdict_priority`: failing block,
warn, and observe rows precede retired and passing rows while preserving order
within each class. `assertions_total` remains the pre-projection denominator,
and the `assertions` row path uses the same continuation primitive. A blocking
verdict consequently keeps its causal evidence on the first bounded page even
when the failing assertion was declared last.

Diagnostic gates retain bounded, actionable predicates. Every metadata field
required by the active validation profile emits a numeric count, including
zero, so assurance expressions can distinguish a clean check from a missing
key. Health retains at most 100 warning rows and reports `warning_count`,
`warning_limit`, and `warnings_truncated`; `--strict-exit` defaults to summary
projection unless `--full` is explicit, keeping the failing check identities
and warning codes inside the ordinary budget.

Failure transports use the companion
[Diagnostic Output Contracts](DIAGNOSTIC_OUTPUT_CONTRACTS.md). Those contracts
bind errors, warnings, validation summaries, and recovery bundles independently
from successful command results. Corrective actions precede explanation and
survive every degradation stage, while untruncated JSON avoids a per-call
receipt tax.

### Delivered bytes, intent budgets and complete receipts

Tracked by [pm-gh1678](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1678.toon),
[pm-gh1662](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1662.toon) and
[pm-sj66lm](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-sj66lm.toon)
(repository-only tracker records excluded from npm).

The CLI measures what it writes. When a scoped `registerRenderer` replacement,
an `output_format` service override, or a markdown default renders a declared
read, every estimate, compaction step and omission decision uses that
delivered string, so `read_output.estimated_tokens` describes the bytes the
caller receives. A string that cannot fit returns the bounded native
`output_budget_exceeded` refusal with exit 2; a refusal is always rendered
natively and never passed back through an expanding renderer. Commands that
declare no read output keep their renderer untouched, and
`--output-budget unbounded` keeps unbounded custom rendering.

A renderer whose output depends on its own receipts need not converge, so the
receipt estimates stop after a bounded number of passes. That bound is never
taken as proof of fit. The CLI checks the final custom rendering against its
receipts. If any receipt reports fewer tokens than the rendering costs, or the
intent receipt claims a fit that the rendering exceeds, the read is measured
and rendered natively instead. No byte that a receipt did not measure is
delivered. A renderer's own nested SDK contract calls measure their own
representation, never the outer delivery.

Read intents (`--for <intent>`) accept one budget under both spellings: a
numeric `--output-budget` binds the intent's token budget exactly as the legacy
`--token-budget` does, including its budget-derived row limit. Both spellings
apply one rule to the bytes they deliver. The legacy spelling's receipt also
carries its migration hint, so at the exact boundary it can omit where the
canonical spelling still fits. The intent estimate covers the delivered
encoding (pretty JSON or TOON, without a `row_contract` the caller did not
request). It is settled over the complete envelope, including the
`read_output` receipt and any requested row contract. A delivery whose settled
envelope exceeds the intent budget is decided again, with the measured overhead
charged against the budget, so row compaction leaves room for the receipts. A
re-settled envelope that still exceeds the budget is omitted, so a read never
delivers more than its budget allows. `--output-include` never shapes an
omission: a refused read keeps its refusal under every include selection. A
successful include projection that drops the intent receipt still answers to
the intent budget over the bytes it delivers. A refused continuation page keeps
its receipts whole, and every receipt agrees that it omitted. The retry that a
legacy refusal names keeps the caller's `--fields` projection, because its
budget was sized against that projection. An omitted intent result is
unsuccessful everywhere: the CLI exits 2, and `context_intent`, `read_output`
and the omission branch all report `result_omitted: true` and
`within_budget: false`. The canonical spelling keeps the shared
`output_budget_exceeded` branch; the legacy spelling keeps `budget_exceeded`,
whose `restore_with` carries the universal 25% recovery margin so the retry it
names returns the result. SDK consumers detect either branch with
`isReadResultOmittedForBudget`. `--output-budget unbounded` on an intent read
never omits the result; its receipt reports `within_budget: false` when the
result exceeds the declared intent ceiling.

In TOON, an omission receipt that reports nothing omitted costs one line,
`omission_receipt: complete`, and an explicit `get --fields` selection renders
each requested empty collection as `key: []`. When every omitted group's
`restore_with` is one shared prefix followed by the group's own name, as with
the `--section <name>` hints of the default `pm context` receipt, TOON lists
the names inline and states the hint once as a template:

```toon
omission_receipt:
  has_omissions: true
  omitted_field_group_count: 7
  omitted_field_groups[7]: progress,recently_created,unparented,files,workload,staleness,tests
  restore_with: "--section <name>"
```

Substitute each name for `<name>` to restore the rows. A receipt with any hint
that is not derivable from its name, such as `pm get`'s
`dependency_provenance` restored by `--fields dependencies`, or with any extra
row field keeps the per-row form, and the named form is used only when it is
smaller. The default context receipt on a fresh tracker went from 505 to
265 bytes ([pm-gh1703](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1703.toon);
repository-only tracker record excluded from npm). JSON, SDK and MCP keep the
typed per-row receipt.

## SDK and Package Usage

Typed `PmClient` read methods accept `PmReadOutputOptions` directly:

```ts
import { PmClient } from "@unbrained/pm-cli/sdk";

const pm = new PmClient({ pmRoot: ".agents/pm" });
const result = await pm.list({
  status: "open,in_progress",
  outputInclude: "id,title,status",
  outputLimit: 10,
  outputBudget: 800,
  outputRowContract: true,
  outputSession: {
    version: 1,
    id: "orientation",
    token_budget: 4000,
    spent_tokens: 0,
    seen_item_ids: [],
  },
  // Supply outputCursor from output_budget_truncation to fetch the next row page.
});
```

Package authors should use the exported read-output contracts instead of inventing package-local limit or projection vocabularies. `PM_READ_OUTPUT_SURFACE_CONTRACTS` is the machine-readable matrix, `PM_READ_OUTPUT_CONTINUATION_FINGERPRINT_POLICIES` declares stable-snapshot exceptions, and `resolveReadOutputDimensions` plus `applyReadOutputDimensions` are the shared execution primitives.

## Drift Gates

The full runtime contract reports every surface and all four dimensions. Strict SDK/MCP schemas expose the canonical camelCase keys, and the generated contract fixture catches surface or schema drift:

```bash
pnpm contracts:check
node scripts/run-tests.mjs test -- tests/unit/sdk/read-output-contracts.spec.ts
node scripts/run-tests.mjs test -- tests/unit/sdk/read-output-migration-hints.spec.ts
node scripts/run-tests.mjs test -- tests/unit/commands/workspace/completion-command.spec.ts
```
