# Recovering missing close evidence

Tracked by [pm-ub1ott](../.agents/pm/issues/pm-ub1ott.toon),
[pm-gh1464](../.agents/pm/issues/pm-gh1464.toon),
[pm-gh1676](../.agents/pm/issues/pm-gh1676.toon) and
[pm-gh1915](../.agents/pm/issues/pm-gh1915.toon).

`pm close --validate-close warn` can close an item while reporting missing
resolution, expected outcome, or actual outcome. Its SDK result and compact CLI
output include an optional `follow_up` with `kind: complete_close_evidence`,
`missing`, `suggested_command`, and `suggested_command_args` when evidence is
incomplete. The close succeeded; do not retry it. The argument vector selects
the same tracker and uses `pm update` to add only the missing evidence fields.
Use `follow_up.suggested_command_args` as the authoritative argument vector. Replace
each `<value>` with the observed outcome before executing it; retain its tracker
selection and only the flags it supplies for missing fields. Do not add flags
for evidence already present, because `pm update` would overwrite that evidence.

For example, when only the actual outcome is missing, the recovery arguments
contain `--actual-result` alone (plus the item and tracker selection):

```bash
pm --pm-path <tracker-root> update <item-id> \
  --actual-result "Evidence update appended; original close event unchanged"
```

An attempt to close an item that is already closed is refused with
`terminal_state_conflict` and also returns evidence-update recovery when
applicable. A request that lacks a required reason is refused for that first.
An item with another terminal status, such as canceled, can be closed without
`--force`. `--force` is reserved for an intentional repeated lifecycle
transition. Adding evidence with `pm update` preserves the original close
timestamp, close reason, and immutable history event, then appends a normal
update event. It does not retroactively claim that evidence existed at the
original close. Failed terminal retries retain `recovery.suggested_retry_args`;
successful closes never emit failure recovery. Complete closes have no
follow-up. That refusal's update ends with `--expect-hash <item_hash>`, the
revision the refusal observed. When another writer changes the item before the
retry runs, for example by filling the same evidence, the retry is refused with
`item_revision_conflict` naming the current revision, instead of replacing that
writer's evidence. Read the item again and decide what is still missing
([pm-gh1850](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-gh1850.toon);
tracker record excluded from npm).

The update flags for the other missing fields are `--resolution` and
`--expected-result`; include them only when the generated recovery requests them.

For new work, include all three fields in the original close command so its
immutable event contains the full evidence:

```bash
pm close <item-id> "Delivered and verified" --resolution "What changed" \
  --expected "Required outcome" --actual "Observed outcome" --validate-close warn
```

Warning-mode follow-up exists for incomplete historical or interrupted workflows.

## Strict closes refused for missing evidence

`pm close --validate-close strict` refuses with
`close_validation_missing_fields` (exit 2) and writes nothing. Because
`pm close` accepts `--resolution`, `--expected-result` and `--actual-result`
itself, `recovery.suggested_retry_args` is the caller's own close invocation
with each missing flag appended. Every typed token is kept as it was: the item
id, reason, tracker selection, `--json`, `--expect-hash` and the rest. The
appended flag also overrides a blank value supplied for that field, because the
parser keeps the last value of a repeated option. When a `--` follows the
command, the flags go directly after the command token instead. When the
invocation named no tracker, the tracker an environment selection (`PM_PATH`)
resolved is prepended. Replace each `<value>` and run it: one write records the
evidence and the closure in the same history entry.

When the refused command cannot accept the missing fields itself (for example
`pm close-task`), or the flags cannot be placed safely, the refusal proposes no
retry rather than one that drops the caller's tokens. `recovery.missing` still
names the fields: record them with `recovery.next_best_command`, then repeat the
original command. An SDK close whose `lifecyclePolicy` override has no CLI
spelling likewise gets no CLI retry and is told to retry the SDK call with the
evidence supplied. An SDK or MCP retry carries the revision guards
(`--expect-hash=<id>=<hash>`) that the refused operation ran under.

```bash
pm --pm-path <tracker-root> close <item-id> "Delivered" --validate-close strict \
  --resolution "<value>" --expected-result "<value>" --actual-result "<value>"
```

`recovery.next_best_command` keeps the two-step route (`pm update` with the
missing fields, then the close) for callers that must record evidence before
deciding to close. It costs a second write and history entry.

## Closes over a failed linked test

With `pm config set test-result-tracking enabled`, an item stores the runs of
its linked tests. A close reads them and starts no test itself. When a linked
test failed in the newest recorded run that included it:

- `--validate-close warn` closes the item and reports
  `close_linked_test_failed:<id>:<failed> of <total> tests in <run>:pm test <id> --run`.
- `--validate-close strict` refuses with `close_linked_test_failed` (exit 2) and
  writes nothing. Either record a passing run with
  `recovery.next_best_command` and repeat the close, or close with
  `--validate-close warn` and say in the reason why the failure does not count.

A strict close refuses missing evidence, deferred fields and open children
first and judges the runs after them. Open children are refused with
`close_validation_active_children`
([pm-strict-children-refusal](../.agents/pm/issues/pm-strict-children-refusal.toon)):
the steps name the command that lists the children with their holders, and, for
children that may stay open, the same close with `--validate-close warn`, unless a
linked test failed, which that close would pass over as well. Each
child has its own holder and evidence, and an update that closes the item can hold
other edits, so no command is offered for those. The recorded run changes the item: a close
with `--expect-hash` needs the `item_hash` that `pm get` reports after it.

A run stores one outcome for all of its tests and up to 32 of their commands. A
later run of only some tests (`--match`, `--only-index`) therefore does not
clear the others, and neither does a run of one of two tests with the same
command: run them all before the close. `pm test <id> --run` without a selection
says in `linked_tests` that it had every linked test, so it settles an item with
more than 32 commands as well. A run that skipped a command clears nothing where
it does not list all of them, for example when `pm test-all` ran the same
command for another item. Tests that were never recorded or are no longer linked
count for nothing.

The check leaves out duplicates, whose work another item tracks, a test that the
closing update itself links, and workspaces that do not record runs. An update,
a bulk close, an item transaction, the SDK and MCP close through the same check.
