# Noun–Verb CLI Grammar and Compatibility Policy

Tracked by [pm-pbyu](../.agents/pm/decisions/pm-pbyu.toon), implemented through [pm-0z7n](../.agents/pm/features/pm-0z7n.toon), [pm-0mox](../.agents/pm/tasks/pm-0mox.toon), [pm-pfqi](../.agents/pm/tasks/pm-pfqi.toon), [pm-yy8rmx](../.agents/pm/tasks/pm-yy8rmx.toon), [pm-wt43zj](../.agents/pm/tasks/pm-wt43zj.toon), [pm-e2bq](../.agents/pm/features/pm-e2bq.toon), and [pm-yql1](../.agents/pm/tasks/pm-yql1.toon).

## Agent Quick Context

Use the canonical noun-first form when generating commands. Existing spellings remain executable, but deprecated compatibility aliases are absent from default help and completion discovery and emit one migration hint on stderr. Machine clients can read alias lifecycle and replacement tokens from `pm contracts --full --json`.

Default `pm --help` stays within the core one-screen budget. Use
`pm help --all` for every public command or `pm help --all --json` for the same
surface with per-command visibility/family metadata and the complete alias
lifecycle table. `--explain` also expands command discovery while adding the
detailed narrative.

The first completed consolidation is the list family:

```bash
pm list                         # active lifecycle rows
pm list --status open          # one lifecycle class
pm list --status open,blocked  # several classes
pm list --status blocked       # status- or dependency-blocked semantics
pm list --all                  # every lifecycle status
```

`list-all`, `list-draft`, `list-open`, `list-in-progress`, `list-blocked`, `list-closed`, and `list-canceled` preserve command results and stdout behavior. Their documented migration hint may add one stderr line.

## Status

Accepted. The grammar contract, destination census, and compatibility policy are executable SDK data and mandatory static gates.

## Context

pm grew by adding one top-level spelling per feature. That made help, completions, contracts, documentation, and agent routing grow linearly even when several commands represented the same concept. The list family alone repeated almost the same help surface eight times. A universal project-management tool needs extensible behavior without requiring every agent to memorize an ever-growing flat vocabulary.

The governing product principle is `project management = context management`: command discovery must route an agent to the smallest authoritative context, while compatibility must preserve scripts and historical instructions.

## Decision Drivers

- Preserve every published invocation and its stdout behavior.
- Keep frequent operations concise without making aliases the discovery model.
- Make domain ownership explicit enough to generate routing, help, completions, SDK contracts, MCP projections, and documentation.
- Prevent surface regrowth with a fail-closed, bidirectional contract gate.
- Let packages add domain behavior without consuming the core noun budget.
- Make migration guidance suppressible for automation while keeping canonical replacements machine-readable.

## Alternatives Considered

### Flat surface status quo

Rejected. Each feature adds another root spelling and duplicates contract/help context. A byte-count snapshot records growth but does not decide whether the new command belongs in the architecture.

### Pure git-style subcommands

Rejected as an exclusive rule. Noun-first paths are canonical, but forcing high-frequency operations such as `create`, `get`, `update`, `claim`, and `close` to pay an extra token on every invocation would regress the agent hot path. Named permanent aliases may remain visible and are distinguished from deprecated compatibility shims in contract data.

### BusyBox-style multi-binary surface

Rejected. Separate binaries multiply distribution, signing, package resolution, documentation, and shell-discovery surfaces without improving domain routing.

## Decision

1. The core routing vocabulary has twelve nouns: `item`, `list`, `context`, `search`, `graph`, `history`, `workspace`, `package`, `ops`, `plan`, `contracts`, and `help`.
2. Canonical forms are noun-first. Verbs and facets are subcommands; projections and predicates are flags.
3. Shared semantics use a shared verb vocabulary. Noun-specific verbs require an explicit checked-in disposition.
4. Scope precedes its operation: for example, `workspace snapshot create`, not `workspace create snapshot`.
5. Package-owned commands are declared as such and do not silently expand the core noun set.
6. Published spellings are not removed. Deprecated spellings are hidden aliases with a canonical token sequence, PM owner, lifecycle, and one stderr migration hint.
7. Permanent hot-path aliases and deprecated aliases are different contract states. Permanent aliases are ergonomic API; deprecated aliases are compatibility state.
8. Every live command has exactly one destination row. A row may name its target noun, a tracked consolidation owner, a package owner, or a reasoned keep-as-is exception.
9. The census is bidirectional: missing live rows and stale checked-in rows both fail CI.
10. Default-visible top-level growth is ceilinged. Lowering the ceiling is always valid; raising it requires a tracked noun-placement decision rather than regenerating a baseline.

## SDK Contract

Package authors and embedded clients use the public exports:

```ts
import {
  PM_CLI_GRAMMAR_CONTRACT,
  PM_COMMAND_ALIAS_CONTRACTS,
  PM_COMMAND_DESTINATION_CONTRACTS,
  resolvePmCommandAlias,
  verifyPmCliGrammar,
} from "@unbrained/pm-cli/sdk";
```

`PM_COMMAND_ALIAS_CONTRACTS` carries `alias`, `canonical`, `canonical_argv`, `lifecycle`, `hidden`, `registration`, and `owner`. `verifyPmCliGrammar` returns deterministic findings with an offending spelling and nearest conforming target.

Runtime contracts expose the compact noun/verb policy in summary output and include the exhaustive destination census in full output. Deprecated aliases remain queryable but are excluded from the default command-summary denominator.

## Compatibility and Migration Hints

Hints go to stderr exactly once per deprecated-alias invocation and never alter stdout. Disable them for a project when an automation intentionally retains old spellings:

```bash
pm config project set ux_deprecation_hints false
```

This setting changes presentation only. It does not disable aliases or change command results. The uniform machine result-envelope receipt is intentionally deferred to its separately tracked cross-command contract so this implementation does not create a list-only shape.

### Removal evidence

`pm telemetry stats --json` reports `alias_usage` (declared deprecated spelling,
canonical target, retained hit count, and last seen time), `zero_use_aliases`,
and `alias_usage_retention_days`. These counts are held only in the local
telemetry runtime state when telemetry consent is enabled. The same process
opt-outs used by telemetry suppress recording. Diagnostics reads and new alias
hits prune expired observations from disk; `pm telemetry clear` removes them
immediately. Canonical spellings do
not write an alias counter.

An empty local counter is not evidence that an alias is unused across all
workspaces. The open GA stability decision [pm-agou](../.agents/pm/decisions/pm-agou.toon)
must set the number of releases with zero observed use across reporting
workspaces before any removal at a major version boundary. Until that decision
and cross-workspace evidence exist, published aliases remain executable.

## Enforcement

`pnpm quality:command-grammar` builds the SDK, reads the live runtime command contracts, and compares them with the checked-in destination and alias tables. Package-owned destination rows are conditional because installed packages vary by workspace; every activated package command still requires a destination row, while an inactive package does not make its row stale. A subcommand that a managed package adds under a root it already owns gets its row from the package's own registration instead of a hand-listed one ([pm-j5za12](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-j5za12.toon); tracker record excluded from npm). `derivePackageOwnedCommandDestinations` takes every registered path and derives a row only when the path has at least two tokens, every group between its root and itself already has a destination (declared, or derived as a registered path), the census lacks it, its exact path was registered once and has no override, no other package registers a path below it, the registrant's own contribution inventory declares it (`extension_commands[].inventory_declared` is not `false`), its root is neither a grammar noun nor shared with a core row, and a `package_owned` row with that root names the registrant as owner (`package:<name>`) and is registered live exactly once, by that package, with no override and an inventory declaration; the anchor's noun and target carry over. `pm contracts` lists every displaced registrant of a colliding command under `extension_commands[].displaced_sources`, so the winner of a collision never counts as the sole registrant. Paths compare case-insensitively, as the loader compares them. The gate observes every command a package registers, so a colliding parent cannot hide behind a derived child; a flag-only alias that has no source is not a registration. It judges only derived rows for live paths whose structured help resolves exactly (a registration the CLI refused, for example beneath a reserved alias leaf, resolves to a parent and derives nothing), leaves their positional signatures to the package's contract, and reports them under `derived_package_destinations` and `positionals.derived_package_commands`. A new top-level package command, a package command under a core noun, a new implicit group (`a b` above a new `a b c`, which has no definition to carry an override) together with the commands under it, a collision, and a package whose rows use a legacy owner identifier (a pm item id) still fail with `missing_destination`, so they need a deliberate placement. The gate also proves parity between discoverable SDK actions, the MCP `pm_run` action enum, and narrow MCP tools. The same gate runs inside `quality:static`, alongside contract drift checks. Its negative controls prove that unknown commands, stale core rows, broken alias targets, MCP drift, and surface-ceiling growth fail upward.

## Consequences

- Agents discover one list command instead of eight repeated help pages.
- Existing scripts keep working and receive an actionable replacement.
- CLI, SDK, completion, and contract consumers share one alias table.
- New commands require an explicit architectural home and PM owner.
- The compatibility table is long-lived public API and must be reviewed like any other SDK contract.
- Consolidation proceeds incrementally: current legacy commands may remain only with a named disposition until their owning PM item lands.

## Item operations and package facets

Tracked by [pm-m6g87m](../.agents/pm/tasks/pm-m6g87m.toon), [pm-fmy9ih](../.agents/pm/tasks/pm-fmy9ih.toon), and [pm-wfskfn](../.agents/pm/tasks/pm-wfskfn.toon).

| Canonical command | Compatibility alias | Responsibility |
| --- | --- | --- |
| `item copy` | `copy` | Copy one item to a new ID |
| `workspace merge` | `merge` | Install, inspect, or run Git tracker merge drivers |
| `item duplicates` | `duplicates` | Discover bounded duplicate clusters in core |
| `item duplicates audit` | `dedupe-audit` | Package-provided duplicate analysis |
| `item duplicates merge` | `dedupe-merge` | Package-provided explicit item reconciliation |
| `item audit-comments` | `comments-audit` | Package-provided comment coverage audit |
| `search advanced` | `search-advanced` | Package-provided keyword, semantic, or hybrid retrieval |

These placements distinguish copying, reconciling duplicate items, and merging
Git tracker changes without adding a root noun. Comment coverage keeps its own
facet because it measures annotation quality independently of duplicate work.
Packages register canonical command paths with their existing SDK action names;
shared compatibility contracts carry the parser and discovery mapping.
Existing aliases retain their flags, arguments, and results and are hidden from
default discovery. `search -- advanced` preserves the literal query that would
otherwise collide with the package facet; options belong before the separator.

## Item evidence facets and internal routing

Tracked by [pm-yql1](../.agents/pm/tasks/pm-yql1.toon),
[pm-lp4j](../.agents/pm/tasks/pm-lp4j.toon), and
[pm-szdc](../.agents/pm/tasks/pm-szdc.toon).

`item comments`, `item notes`, `item learnings`, `item files`, `item docs`,
`item deps`, `item append`, and `item test` share the item noun. Each retains
its existing arguments, flags, output, and SDK operation identity. For example:

```bash
pm item comments pm-a1b2 --add "Verified the acceptance criteria."
pm item files pm-a1b2 --add path=src/example.ts,scope=project
pm item test pm-a1b2 --add 'command=node --test,scope=project'
pm item test pm-a1b2 --run --progress
```

The old root spellings remain executable compatibility aliases. Singular
`comment`, `note`, `learning`, and plural `tests` resolve directly to the same
canonical leaves. SDK and MCP clients continue using their published operation
names; command relocation does not rename those APIs.

`item test worker` is internal orchestration plumbing. With `guide-shell`
installed, `completion statuses`, `completion tags`, and `completion types`
provide runtime shell values. These internal leaves remain directly invocable
but are excluded from public help and completion suggestions, including beneath
public parents. Existing worker and completion-helper spellings remain valid.
Default contract discovery also omits internal paths; use `contracts --full` or
an exact `contracts --command "item test worker" --flags-only` selection to
inspect their contracts without expanding ordinary agent context.

## Declared visibility and completed destinations

Tracked by [pm-34xisz](../.agents/pm/issues/pm-34xisz.toon),
[pm-3ig9b6](../.agents/pm/issues/pm-3ig9b6.toon), and
[pm-djyvbk](../.agents/pm/tasks/pm-djyvbk.toon).

A package command's declared `tier` controls SDK runtime discovery. Internal
commands and actions are omitted from default contracts, summaries, and schemas;
full or explicitly scoped inspection retains them and their declared tier.
Packages need no entry in a core-only visibility list.

`history acknowledge` is the canonical author-disposition command. The permanent
`history-author-acknowledge` alias keeps the same preview/apply handshake, flags,
results, and SDK/MCP action identity. `assurance` retains its established surface
as a reasoned exception: measurements, assertions, gates, and verdicts are
persistent project data, with operations beyond diagnostics.

Consolidation rows are checked against a complete all-status tracker snapshot.
A missing, closed, or canceled owner fails the grammar gate unless a declared
alias already resolves the spelling to a live canonical command. Delivered
leaves are classified as target paths; deliberate concise item operations carry
explicit keep-as-is reasons. Closing an owner cannot silently certify unfinished
command migration.

Full discovery uses a uniform destination table. Its `reason` column contains
the rationale for exceptions and an empty string where no exception applies,
so adding a rationale does not expand every row into repeated field names.

## Workspace customization and optional authoring

Tracked by [pm-npr3](../.agents/pm/tasks/pm-npr3.toon) and
[pm-uk9dwh](../.agents/pm/tasks/pm-uk9dwh.toon).

| Canonical command | Compatibility spelling | Responsibility |
| --- | --- | --- |
| `workspace init` | `init` | Bootstrap storage, settings, and optional guidance |
| `workspace config` | `config` | Read or change individual project/global settings |
| `workspace schema` | `schema` | Define types, statuses, fields, and validation contracts |
| `workspace profile` | `profile` | Apply reusable bundles of schema, settings, and templates |

These facets share workspace ownership. Schema defines what records mean;
configuration sets operating policy; profiles compose those primitives for a
domain; initialization creates their storage. The original SDK methods and MCP
actions keep their names and semantics. Root spellings remain permanent silent
aliases, including their arguments and flags.

`templates` remains owned by the optional templates package, within the workspace
authoring family. Its list/save/show operations provide reusable creation defaults;
they do not define schema or replace profiles. The destination census declares
these optional paths even when the package is inactive. `guide` remains owned by
`guide-shell` within the help family, so reading documentation is not a prerequisite
for core operation. `workspace position` and `workspace snapshot` retain their
existing state and recovery roles.

The bounded orientation sequence remains `pm context --for orient`, followed by
`pm contracts --command "workspace schema" --flags-only` (or the relevant command).
Use `pm workspace --help` to discover customization facets. No additional core noun
or mandatory package is introduced.
