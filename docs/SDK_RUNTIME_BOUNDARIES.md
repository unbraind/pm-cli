# SDK Runtime Boundaries

Tracker: [pm-1eted6](../.agents/pm/issues/pm-1eted6.toon),
[pm-3lhth4](../.agents/pm/issues/pm-3lhth4.toon), and
[pm-0xmajx](../.agents/pm/issues/pm-0xmajx.toon), with forward history-epoch
protection tracked by
[pm-aka8m7](../.agents/pm/issues/pm-aka8m7.toon). Refusal reachability and
recovery completeness are tracked by
[pm-elmpav](../.agents/pm/features/pm-elmpav.toon),
[pm-185870](../.agents/pm/issues/pm-185870.toon), and
[pm-yqe0mo](../.agents/pm/issues/pm-yqe0mo.toon). What counts as a write, and
which project a command writes to, is tracked by
[pm-1o4d8t](../.agents/pm/issues/pm-1o4d8t.toon),
[pm-4164wr](../.agents/pm/issues/pm-4164wr.toon),
[pm-cqbh53](../.agents/pm/issues/pm-cqbh53.toon),
[pm-gh1938](../.agents/pm/issues/pm-gh1938.toon), and
[pm-mcp-version-pin](../.agents/pm/issues/pm-mcp-version-pin.toon).

These SDK primitives keep host and project-runtime policy consistent across the
bundled CLI, packages, and automation without requiring consumers to reproduce
private CLI parsing rules.

## Project runtime compatibility

Packages and automation can call `inspectProjectRuntimeCompatibility` before a
mutation, or `assertProjectRuntimeCompatibility` when refusal semantics are
preferred. The SDK discovers the strongest project-local pm version pin from
the package manifest, installed package metadata, and supported lockfiles. A
CLI older than that pin refuses mutation with
`project_runtime_stale_mutation`; read commands stay available so an agent can
recover context before upgrading. Stale reads, including `context` and
`health`, emit the non-blocking
`project_runtime_stale_read` warning. JSON modes write it as one JSON object on a
line of its own to stderr, beside other warnings of the command, and leave the
normal stdout envelope valid;
human modes identify both versions, the redaction-safe pin source, and a
package-manager-neutral recovery action. SDK callers receive the same warning
inside `ProjectRuntimeCompatibilityResult`. `PM_ALLOW_STALE_CLI=1` is the
explicit, auditable emergency override.

Tools of the MCP server and methods of `PmClient` follow the same rules, because
such a host is often older than the project: it is updated on its own. A call that
changes a pinned project is refused with the same code before it writes anything,
also a transaction (`pm_mutate`, `commitItemMutations`, `itemTransactions`) and a
package command, which counts as a write unless its package declares
`read_only: true`. What a package command writes through the client it is given is
judged on its own. A read returns its result unchanged. The warning stands beside it
in `structuredContent.warnings` of the tool result, and reaches a client that asks
for it:

```ts
const pm = new PmClient({ pmRoot, onRuntimeWarning: (warning) => log.warn(warning.message) });
```

A program that loads the SDK the project pins never meets the refusal. The
functions behind the client, such as `runCreate`, judge nothing. A host that calls
them directly asks first with `admitTracker`, in the scope that keeps a read from
adding anything to the tracker:

```ts
const history = await runWithRuntimeWarnings(
  (warning) => log.warn(warning.message),
  () => runWithTrackerProtection(async () => {
    admitTracker(pmRoot, { writes: false }); // true throws where the project pins a newer pm
    return runHistory(id, {}, { path: pmRoot });
  }),
);
```

The pin that counts belongs to the tracker a command acts on, not to the folder
it runs in. The CLI finds that tracker as every command does (`--pm-path`, then
`PM_PATH`, then discovery) and takes the nearest folder with a pin, from the
tracker's workspace up to the root of its Git repository. Outside a repository
only the workspace and the nearest folder with a `package.json` count. When the
tracker is a link, the folder it leads to counts first, and then the one that
holds the link. A command that writes somewhere else is judged by that place,
by the same rule, from whatever folder it runs:

| Command | Judged by the project of |
| --- | --- |
| `config set`, `config project set`, `package install` and the other project-scoped package commands, `package migrate`, `upgrade`, `merge reconcile` | the selected tracker |
| `init` | the folder it is given |
| `merge install`, `merge reconcile`, `merge driver item --item-path`, and `init` when it installs the merge drivers for a new tracker | also the root of the Git repository, where they change `.gitattributes`, the index or the merge receipts of the clone |
| `changelog generate`, `changelog export --output`, `todos export`, `package init`, `package describe --output`, `history attest --output`, `merge driver` | the file or folder it writes, relative to the current folder; a link counts by the folder it is in and by the place it leads to |
| `config global set`, `config set telemetry-tracking`, `package install --global` and other changes of global packages, `upgrade --cli-only`, `telemetry` | none: the global folder belongs to no project |

Packages find the project of a tracker with
`discoverTrackerProjectRuntime({ cwd, path })`, whose result fits the options of
`inspectProjectRuntimeCompatibility` and `assertProjectRuntimeCompatibility`. A
refusal names the file with the pin and the project it protects in `required`,
and the file in `context.path`.

A range that names no full version (`2026.9.x`) is a pin with the lowest version
it allows. The guard for item formats uses the nearest folder that declares pm,
also with a range that allows any version (`*`), because that includes a pm that
cannot refuse the format.

The boundary is bidirectional for history storage. A current runtime also
refuses a mutation when any package declaration or lockfile pin cannot select a
runtime that reads the writer epoch. Every manifest section is evaluated, so a
newer permissive declaration cannot hide an older exact pin. Upper-bounded
ranges that exclude the first compatible reader also fail closed, including
inclusive hyphen ranges. Disjunctive ranges evaluate each alternative, so one
branch that can select a compatible reader keeps the declaration writable. The
original incompatible declaration is preserved in the diagnostic rather than
being reduced to its representative lower bound. The typed
`project_runtime_history_epoch_incompatible` error reports the writer epoch,
the incompatible declaration, its redaction-safe source, and the minimum
upgrade. Reads remain available, and the same emergency override is reserved
for an intentionally coordinated fleet migration.

### What counts as a write

Each command declares in one table what an invocation writes, by its operands
and options. The guard has no other list. `readCommandInvocation(argv)` reads a
command line with the option declarations of its command, so a value is never
taken for an operand, and `pm workspace config` is the same command as
`pm config`. `resolveCommandWriteTargets(invocation)` answers with the places it
writes to: none for a read, and `undefined` for a command nobody declares.

```ts
import { discoverWrittenProjects, readCommandInvocation, resolveCommandWriteTargets } from "@unbrained/pm-cli/sdk";

const invocation = readCommandInvocation(["workspace", "config", "--policy", "strict", "set", "governance-preset"]);
const targets = resolveCommandWriteTargets(invocation!); // [{ kind: "tracker" }]
discoverWrittenProjects(targets!, { cwd: process.cwd() }); // each project with its folder and pins
```

Core declares the options of its own commands. For a command of a package, such as
`todos export --folder out`, the reader cannot know that `--folder` takes a value;
the CLI judges those commands when they are dispatched.

`isProjectMutatingInvocation(argv)` is the short form for a yes or no. The
declaration follows the handler, not the name of a flag. `gc --dry-run` is a read,
but `workspace snapshot delete` and `assurance put` accept the flag and write all
the same, so they stay writes. A refusal names `--dry-run` where it helps.

A command nobody declares counts as a write, also one of a package. A package
says that a command only reads with `read_only: true` or with `read_output`:

```ts
api.registerCommand({ name: "fleet report", read_only: true, run: report });
api.registerExporter("fleet", exportFleet, { read_only: true });
```

A package that takes over the name of a command of pm, such as `list`, declares its
own handler the same way. `runRegisteredCommandForTest` fails when a command that
declares `read_only` changed a file of the tracker the test gives it with `pmRoot`. Migration: up to 2026.12.29 an older pm ran a package
command that core knew nothing about. Add the declaration to the commands that
only read; without it they need the project's own pm.

The CLI judges an invocation twice. Where the project of the selected tracker or
of the current folder pins another pm, it refuses before it loads what the typed
arguments say is a write, so that an option only a newer pm knows leads to a
useful answer. This also holds for a command that a package replaces with a
reader. When the command is dispatched, it judges the operands and options the
handler receives, after every extension override, and every project they name:
`pm package init <folder>` in another project is refused here. A package handler is judged
by the tracker its `context.sdk` is bound to.

### What an older pm leaves out beside a read

A read in such a project changes no item, history, setting or package state. pm
leaves out what it would do on its own beside the command: it runs no pending
package migration and names them in the warning
`extension_migrations_left_pending:<layer>:<package>:<id>`, it creates no missing
history stream, and it selects no item format. The project's own pm does this when a command there needs it. Caches
that every read refreshes are kept up to date.

## Host-environment fault boundary

Use `withHostEnvironmentBoundary` around filesystem and resource operations
that cross into the host. It translates recognized Node errno failures into
the stable, path-redacted `host_environment_capacity_fault`,
`host_environment_permission_fault`, or `host_environment_resource_fault`
contracts. `classifyHostEnvironmentFault` supports diagnostics that need a
non-throwing classification, while `translateHostEnvironmentFault` supports an
existing catch boundary. The classifier accepts both symbolic Node `code`
values and declared numeric `errno` values from `node:os.constants.errno`; this
also recognizes platform errors that Node renders only as a number, such as a
Linux `-122` quota failure. Non-errno failures are returned unchanged and must
not be relabeled as environment faults.

A filesystem fault that no boundary inside pm has judged becomes the same refusal
where the call leaves pm: on the command line, in `runAction` and `PmClient`, and
over MCP ([pm-host-faults-at-the-boundary](https://github.com/unbraind/pm-cli/blob/main/.agents/pm/issues/pm-host-faults-at-the-boundary.toon),
tracker record excluded from npm). It names the part of the tracker, such as the
history folder, holds no path, and keeps the raw Node error as its `cause`, so a
host that wants the path can read `error.cause.path`. A program that calls single
SDK functions instead gets the raw error and can apply
`translateUnhandledHostFault` in its own catch: it returns the refusal for a
filesystem fault of the host and every other value unchanged, including refused
processes and sockets.

An error that carries an exit code was judged by who threw it and stays as it is.
So does one that the handler of a package throws: it is reported as the failure of
that command, with the package and its own message, and is not captured as a defect
of pm. On the command line the `recovery` of a refusal repeats what was typed, a
tracker path included.

Linked-test tracker seeding uses this boundary. A required sandbox copy that
exceeds temporary-filesystem capacity fails with a stable recovery contract,
while linked tests whose effective context is schema avoid materializing
tracker data at all.

Package installation applies the same boundary to `extension_install_copy`,
`extension_install_backup`, `extension_install_rollback`, and
`extension_module_graph_snapshot`. These fixed operation labels identify the
failed stage without exposing source, destination, backup, or temporary paths.
Capacity and permission faults are not transient copy races and are not retried;
existing bounded retries for concurrent filesystem changes remain available.
The shared implementation lives under `core/fs`, while the public SDK exports
remain stable for package authors. This coverage does not imply that every
filesystem operation in the repository has adopted the boundary; the complete
migration and recurrence-gate obligation remains tracked in `pm-3lhth4`.

Existing SDK surfaces can supply category-specific `codes` to preserve their
published error vocabulary while still sharing classification, path redaction,
and recovery guidance. Workspace snapshots use this compatibility path for
their stable storage, resource, and permission fault codes.

Package archives use one bounded validation and extraction boundary whether
they come from a local path or `npm pack`. The SDK rejects links, escaping
paths, unsupported entry types, oversized archives, and decompression growth
before extraction. If npm reports an archive it did not create, callers receive
the path-redacted `npm_package_archive_missing` refusal instead of a raw system
`tar` exception; an archive reported outside the isolated pack destination is
rejected as `npm_package_archive_unsafe`. This keeps package install behavior
portable and prevents an untrusted registry artifact or package-manager result
from bypassing the local-archive policy.

## CLI refusal ownership

CLI adapters preserve SDK error codes, exit semantics, and actionable recovery
guidance when presenting refusals as human-readable or structured output.
Host-only validation remains at the transport boundary, while rules shared by
packages and commands live in public SDK primitives so callers receive the
same refusal contract regardless of entrypoint.

`createUnknownSubcommandError` is the shared constructor for positional command
families. It emits `unknown_subcommand` with the stable
`unknown_positional_token` reason, a complete sorted `allowed_values` set, the
attempted command, and a nearest copy-pasteable retry when edit distance gives
an unambiguous candidate. CLI, direct SDK dispatch, MCP, and package hosts use
the same primitive. The CLI also recognizes split schema actions such as
`schema add type Name` and recommends the declared `schema add-type Name`
form instead of collapsing the failure into a generic arity error.
Core graph, config, plan, schema, profile, merge, telemetry, workspace, and
package/extension lifecycle dispatchers use this contract. The bundled
templates package demonstrates the same primitive for package-registered
families; custom packages can import it from the public SDK instead of
inventing a private refusal envelope. The former `unknown_lifecycle_action`
catalog name remains a compatibility alias of `unknown_subcommand`.

`PmErrorCodeContract.owned_states` declares concrete refusal states, their
probe ids, reachable entrypoints, and expected exit classes. The generated
catalog joins those declarations to the discovered error-code inventory.
Package and test harnesses can pass real-entrypoint observations to
`verifyPmRefusalReachability`; missing probes, wrong codes, wrong exit classes,
and undeclared observations fail closed. This makes an error code's existence
and its runtime reachability independently testable.

Unknown-option recovery separates human and machine budgets. Human guidance
shows the first three ranked command paths plus an explicit remainder count.
The structured envelope returns up to twelve ranked paths alongside
`candidate_commands_total` and `candidate_commands_truncated`, ordered by
shared option vocabulary and then command path. Consumers must inspect another
command contract before changing operations; candidate discovery is not an
instruction to run a different command.
