# SDK Action and Boundary Conformance

Tracked by [pm-0834kq](../.agents/pm/issues/pm-0834kq.toon),
[pm-xpumg4](../.agents/pm/issues/pm-xpumg4.toon),
[pm-prsvjh](../.agents/pm/issues/pm-prsvjh.toon), and
[pm-rnl3sa](../.agents/pm/issues/pm-rnl3sa.toon).

## Agent Quick Context

- CLI command names are the source for the built-in SDK and MCP action vocabulary.
- `help`, `item`, and `packages` are explicit CLI-only presentation waivers.
- Extension and package lifecycle actions are generated from one nested verb list.
- A public action must have an in-process SDK handler and a strict parameter schema.
- CLI and MCP code may import an SDK module only when a published SDK entrypoint exports that module, unless it is in the shrinking private-module ratchet.
- Explicit intent token budgets derive row limits beyond default page caps and report the binding constraint.

## One Action Vocabulary

`PM_CORE_COMMAND_NAMES` declares built-in CLI commands.
`PM_TOOL_ACTIONS` is derived from that declaration, the three documented
CLI-only waivers, and `PM_EXTENSION_PACKAGE_ACTION_SUBCOMMANDS`. The same
array drives:

- `PmToolAction` and `runAction` dispatch coverage;
- the `pm_run` MCP action enum;
- strict action parameter schemas;
- flattened extension and package lifecycle aliases;
- CLI-to-SDK completeness analysis.

Use the public parity receipt when extending the command surface:

```ts
import {
  analyzePmToolActionParity,
  analyzeSdkActionCoverage,
} from "@unbrained/pm-cli/sdk";

const vocabulary = analyzePmToolActionParity();
const dispatch = analyzeSdkActionCoverage();

if (
  vocabulary.missing_cli_actions.length > 0 ||
  vocabulary.stale_waivers.length > 0 ||
  dispatch.some((row) => !row.covered)
) {
  throw new Error("pm action conformance failed");
}
```

Dedicated MCP tools reuse `NARROW_TOOL_ACTIONS` from their schema definitions.
They do not maintain a second server-side action map. `pm_events` therefore
reaches the same `events` SDK action as `pm_run`.

## SDK-First Operations

The generic action dispatcher covers the CLI vocabulary, including:

- relevance evaluation with `action: "eval"`;
- bounded mutation events with `action: "events"`;
- merge install, reconcile, report, and driver operations with `action: "merge"`;
- workspace snapshot create, list, inspect, restore, and delete with `action: "workspace"`;
- meeting, event, and reminder creation with `action: "meet"`, `"event"`, or `"remind"`.

Scheduling implementations live in `src/sdk/scheduling-shortcuts.ts`; the CLI
module is a compatibility export. Package authors can import `runMeet`,
`runEvent`, and `runRemind` from `@unbrained/pm-cli/sdk` without importing CLI
implementation modules.

## Public SDK Import Boundary

The static quality gate builds a closure from published SDK entrypoints and
their static export declarations. It then compares every CLI/MCP-to-SDK import
with that closure. Its report includes:

- `private_sdk_allowlist_count`;
- `new_private_sdk_imports`;
- `stale_private_sdk_allowlist`.

New private imports fail. An allowlisted module that is no longer imported also
fails so the ratchet must shrink. Export the required primitive from the
narrowest supported SDK entrypoint, update the public-surface snapshot, and
remove its allowlist entry.

## Intent Budget Diagnostics

An explicit token budget is an optimization control, not merely a truncation
ceiling. For row-oriented `list` and `search` intents, pm reports:

- `budget_derived_limit` at the result root and in `context_intent`;
- `binding_constraint` as `token_budget` or `explicit_limit`;
- `limit_reason` with the selection rationale.

When the intent budget reduces an explicit `--limit`, as with
`pm context --for orient --limit 10` (the 3000-token orient budget carries 3
rows), the reduction is never silent. `context_intent.limit_override` records the
reduced `flag` (`"--limit"`), `requested`, `effective`, the
`token_budget_for_requested` that would carry the
request, and `restore_with`: the flag to add to (or replace in) the original
command, so every original positional, inline filter, and option is kept. Both
fields are omitted when no safe-integer budget can carry the request. `filters.requested_limit` sits beside the
effective `filters.limit`, and `warnings` carries
`limit_overridden_by_intent:--limit <requested>-><effective>`. The same applies
to `context`, `list`, and `search` intents.

MCP read tools (`pm_context`, `pm_get`, `pm_list`, `pm_next`, `pm_search`, `pm_contracts`,
`pm_deps`, `pm_health`, `pm_validate`) and the `pm_run` actions `activity`, `aggregate`, `duplicates`, `history` and `stats`
accept every optional parameter their action contract declares either flat or
under `options`. The runtime derives the flat-to-options mapping from
`PM_TOOL_ACTION_PARAMETER_CONTRACTS`, so a declared argument such as `for`,
`depth`, `limit`, or `tokenBudget` is never silently ignored; nested `options`
win when both are present. Up to 2026.12.31 these five actions and the last four tools read nearly all of their parameters only under
`options`, so the action `history` ignored a flat `limit`
([pm-flat-read-parameters](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-flat-read-parameters.toon));
with an older pm, pass them under `options`.

A call selects its tracker with `path`, or `cwd`, beside its `action`. When `options` name the tracker of another
project, a native action is refused before it reads or writes items (`tracker_selection_misplaced`), unless the project has
a field of that name which the action takes. Beside a `path` at the top, `cwd` below `options` says nothing. Up to 2026.12.31 such a value was
ignored, so `delete` with `options: { path }` deleted in the tracker the call would have used without it
([pm-nested-tracker-path](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-nested-tracker-path.toon)).
`events` reads the tracker its options name, from both places joined, the report of `merge` the repository of their `cwd`, and `init` finds its
folder itself. The options of a package command belong to its package.

A preview counts wherever the call asks for it: `dryRun` beside `action`, under
`options`, or spelled `dry_run`, for every native action that changes the tracker. Of two
contradicting answers the one that writes nothing counts, and a call that has no
preview, such as `assurance remove` or `graph` with `saveBaseline`, refuses one instead of writing
(`preview_not_available`; `create` and `update` called from the SDK name `dryRun` as an unknown option, unless the project has such a field). So do
calls that change something beside the project: `config set`, `clear` and `flush` of `telemetry`, `graph index` with `clear` or `rebuild`, and
each action on a package of the global scope that writes with `dryRun` as well, such as `activate`; `install`, `upgrade` and `migrate` have a preview. The `preview-*` policies of the agent identity vocabulary stay previews of their own
([pm-preview-outside-tracker](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-preview-outside-tracker.toon)). `close-many` and `update-many` read their selection
only under `options`; they refuse a filter that would narrow nothing, because it
is unknown, stands beside `options` or beside a `list`, or holds a value they
cannot read. Up to 2026.12.30 such a `dryRun` or
filter was dropped, so `delete` deleted and `close-many` closed every other match
([pm-flat-preview-writes](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-flat-preview-writes.toon));
with an older pm, pass `options: { dryRun: true }`.

Positional operands stay top-level like `pm_get`'s
`id`: `pm_search` reads `query` (or its declared alias `keywords`) only from the
top-level arguments.

The lifecycle aliases (`extension-manage`, `package-doctor`, `package-describe`
and the rest of the `extension-*` and `package-*` families) follow the same
rule: their handler reads only its options and the `target` operand (an
operand like `pm_get`'s `id`: a top-level `target` wins and `options.target`
is the fallback), so every
parameter an alias's strict contract publishes, such as `fixManagedState`,
`runtimeProbe` or `github`, is hoisted from its flat form, and a
nested option in either spelling, or under a synonym the handler reads as the
same operand (a nested non-blank `gh` supplies `github`; the handler discards
a blank one, so it never displaces a flat `github`), wins: a nested snake_case key such as
`fix_managed_state` is renamed to the camelCase key the handler reads. The
MCP unknown-option warning also accepts the shared lifecycle selector flags
(`manage`, `doctor`, `migrate`, …), but no other key of the family root's
contract (a `package-catalog` call is still warned about `github`), and the
keys of the verb a call dispatches after overrides, for a dashed alias and for
the root `extension` or `package` action alike (`package` with `manage: true`
accepts `outputLimit`; a call that dispatches `explore` is still warned). A
verb with no alias of its own (`migrate`) accepts only the keys its handler
reads, declared in `LIFECYCLE_UNALIASED_VERB_KEYS` (`dryRun` and the scope
selectors), so `package-explore` overridden to migrate accepts `dryRun` and is
still warned about `ref`, although the family root publishes it. Only
the invoked alias's snake_case spellings are renamed, so `package-explore`
overridden to manage still warns about `fix_managed_state`. The verb is read
with dispatch's `target` operand rule: a non-blank top-level `target`, else a
non-blank nested one, so a nested `target` is never called ineffective. The public read-output helpers and `resolveReadRowContract` fold a whitespace-free
lifecycle spelling as SDK dispatch folds action names (`package_manage` is
`package-manage`), while a space-delimited CLI path keeps its forced verb, and
a registered extension command is finalized by the surface admission resolves
for it, never as the native command it shadows. The warning and the public read-output helpers
(`validateReadOutputOptions`, `attachReadOutputContracts`) apply the same
mapping. The CLI-only describe flags (`markdown`, `output`) and the doctor exit
flags (`strictExit`, `failOnWarn`, which only set the CLI's exit code) are
published but not yet read by the SDK handler, so an SDK `package-doctor` call
that sets either gets the same result as one that omits it; pm-yjjo4l tracks that. A call that
dispatches one of those verbs through another alias (`package-explore` with
`explore: false, describe: true`) does not inherit them as honoured keys
(`LIFECYCLE_CLI_ONLY_KEYS`), so the MCP warning still says they have no effect. Read-output admission therefore sees a
flat `fixManagedState` beside `outputLimit` and refuses it with
`read_output_mutation_conflict`
([pm-yjjo4l](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-yjjo4l.toon);
tracker record excluded from npm).

Default intent budgets retain the ordinary page cap. Explicit budgets may
derive larger pages; recursive compaction and resumable cursor safeguards still
enforce the final serialized token ceiling.

## Package-Runner Invocation

The bootstrap normalizer accepts one leading published CLI bin token (`pm` or
`pm-cli`) in command position. This supports package-default invocations such
as:

```bash
npx --yes @unbrained/pm-cli@<version> pm --json --no-extensions contracts --summary
bunx --silent --bun @unbrained/pm-cli@<version> pm --json --no-extensions contracts --summary
```

Other leading tokens remain commands and fail normally. The published-release
verifier runs both package-default forms, their disambiguated-bin equivalents,
MCP initialization, and missing-command negative controls from isolated caches.

## Required Change Loop

When adding or renaming a built-in command:

1. update the CLI command contract and handler;
2. add the SDK action handler and strict parameter contract;
3. declare a reasoned CLI-only waiver only for a presentation namespace;
4. run action schema parity and the static boundary gate;
5. update SDK public-surface and generated contract snapshots;
6. verify a packed or published package through npm, npx, and bunx.
