/**
 * pm-1o4d8t: what an invocation writes is declared per command, and the declared
 * class follows the handler. The forms below were compared with the files that the
 * built CLI changes; "previews that write" pins the flags a handler ignores.
 */
import type { Command } from "commander";
import { describe, expect, it } from "vitest";
import { installCommandNamespaces } from "../../../../src/cli/command-namespaces.js";
import { registerListQueryCommands } from "../../../../src/cli/register-list-query.js";
import { registerMutationCommands } from "../../../../src/cli/register-mutation.js";
import { registerOperationCommands } from "../../../../src/cli/register-operations.js";
import { registerSetupCommands } from "../../../../src/cli/register-setup.js";
import { PM_NAMESPACED_COMMAND_ALIASES, resolvePmCommandOperation } from "../../../../src/sdk/cli-contracts/command-aliases.js";
import { readCommandInvocation, type CommandInvocation } from "../../../../src/sdk/cli-contracts/command-invocation.js";
import { resolveCommandWriteTargets, resolvePreviewFlag, type CommandWriteTarget } from "../../../../src/sdk/cli-contracts/command-write-contracts.js";
import { PACKAGE_OWNED_COMMANDS } from "../../../../src/sdk/cli-contracts/flag-contracts.js";
import { createPmCliProgram } from "../../../../src/sdk/cli-program.js";

/** Split a command line; single quotes keep a value together. */
function tokens(line: string): string[] {
  return line.match(/'[^']*'|\S+/gu)!.map((token) => token.replaceAll("'", ""));
}

function targetsOf(line: string): readonly CommandWriteTarget[] | undefined {
  return resolveCommandWriteTargets(readCommandInvocation(tokens(line))!);
}

/** Every executable path of the core command tree. */
function executablePaths(): string[] {
  const program = createPmCliProgram("write-contracts");
  registerSetupCommands(program);
  registerListQueryCommands(program);
  registerMutationCommands(program, {});
  registerOperationCommands(program);
  installCommandNamespaces(program);
  const visit = (command: Command, path: readonly string[]): string[] => [
    ...(typeof (command as unknown as { _actionHandler?: unknown })._actionHandler === "function" ? [path.join(" ")] : []),
    ...command.commands.flatMap((child) => visit(child, [...path, child.name()])),
  ];
  return visit(program, []);
}

describe("declared writes of a command (pm-1o4d8t)", () => {
  it("declares every command of the CLI and of the packages it publishes flags for", () => {
    const declared = (operation: string) => resolveCommandWriteTargets({ operation: resolvePmCommandOperation(operation), operands: [], options: new Map() }) !== undefined;
    const paths = [...executablePaths(), ...PACKAGE_OWNED_COMMANDS];
    expect(paths.length).toBeGreaterThan(120);
    expect(paths.filter((path) => !declared(path))).toEqual([]);
    expect(declared("no-such-command")).toBe(false);
    // A package can add a command below one of pm; the rule of that one says nothing about it.
    for (const added of ["item stamp", "list stamp", "history stamp", "workspace stamp", "changelog generate stamp", "package list stamp"]) expect(declared(added), added).toBe(false);
    for (const line of ["item stamp x", "package unknown-action"]) expect(targetsOf(line), line).toBeUndefined();
  });

  it("gives a noun-first name and its short name the same class", () => {
    for (const { alias, canonical } of PM_NAMESPACED_COMMAND_ALIASES) {
      for (const rest of ["", "one", "one text", "set id-prefix q", "apply x", "one --dry-run", "one --add x", "--apply"]) {
        expect(targetsOf(`${canonical} ${rest}`), `${canonical} ${rest}`).toEqual(targetsOf(`${alias} ${rest}`));
      }
    }
  });

  it.each([
    "create Task x", "update t-1 --title x", "claim t-1", "claim --next", "release t-1", "close t-1 done", "copy t-1", "append t-1 more", "restore t-1 1",
    "item reopen t-1 because", "meet Talk", "calendar event Talk", "beads import",
    "comments t-1 text", "comments t-1 -", "item notes t-1 text", "learnings t-1 --learning x", "comments --id t-1 text", "comments t-1 --text=x", "notes t-1 --delete 1",
    "files t-1 --add a.md", "files t-1 --list --add a.md", "docs t-1 --migrate from=a,to=b", "files discover t-1 --apply",
    "test t-1 --run --add command=true", "test t-1 --acknowledge-linked-tests", "test t-1 --update-index 1 --set-json {}",
    "focus t-1", "context focus --clear", "plan create x", "plan approve t-1", "graph audit --save-baseline", "gc", "ops gc --scope index",
    "validate --auto-fix", "normalize --apply", "dedupe-merge --keep a --close b --apply",
    "config set id-prefix q", "workspace config --policy strict set governance-preset", "config project set telemetry-tracking off", "config set",
    "schema add-field size --type string", "schema policy-mode advise", "schema apply-preset agile", "schema add-type --infer --apply",
    "profile apply agile", "templates save x", "workspace snapshot create x", "workspace snapshot restore x --force",
    "assurance put assertion x", "assurance derive --apply", "assurance run gate --trigger ci",
    "package install calendar", "install calendar", "upgrade", "package upgrade --packages-only", "extension --install calendar", "package doctor --fix-managed-state",
    "package manage --fix-managed-state", "package activate x", "package migrate", "package migrate --global",
    "changelog corrections append x", "changelog milestone create x --export-change-receipts=r.json",
    `stats --analytics '{"observe":["a=1"]}'`, "stats --analytics '{broken'",
    // Previews that write: the handler accepts the flag, or an override sets it, and ignores it.
    "workspace snapshot create x --dry-run", "workspace snapshot delete x --dry-run", "assurance put assertion x --dry-run", "assurance derive --apply --dry-run",
    "create Task x --dry-run", "todos import", "item mutate --from --dry-run", "package Doctor --fix-managed-state",
  ])("takes %s for a write to the tracker", (line) => {
    expect(targetsOf(line)).toEqual([{ kind: "tracker" }]);
  });

  it.each(["reindex", "test-runs list", "test-runs status r", "test-runs stop r", "test-runs-worker r", "health --refresh-vectors", "health --refresh-vectors --skip-vectors --full"])("takes %s for a write of files no one has to answer for", (line) => {
    expect(targetsOf(line)).toEqual([{ kind: "tracker", only: "derived-files" }]);
  });

  it.each(["test t-1 --run", "test t-1 --run --measure a=1", "test t-1 --run --background", "test-all", "ops test-all --status open", "test-runs resume r"])("takes %s for a write of test results", (line) => {
    expect(targetsOf(line)).toEqual([{ kind: "tracker", only: "test-results" }]);
  });

  it.each(["package Whatever", "plan stamp x", "assurance stamp", "profile stamp", "merge stamp", "templates stamp", "test-runs stamp", "workspace snapshot stamp", "config project stamp", "graph audti --save-baseline"])("tells %s from an action of its command", (line) => {
    expect(targetsOf(line)).toEqual([{ kind: "tracker", only: "unknown-action" }]);
  });

  it.each([
    "list", "list-open", "get t-1", "context", "ctx", "next", "search add", "deps t-1", "events --follow", "history t-1", "activity", "graph audit", "stats --storage",
    `stats --analytics '{"measurements":true}'`, `stats --analytics '{"observe":[]}'`, "health", "health --refresh-vectors --skip-vectors", "health --full", "ops health --check-only", "validate --fix-hints", "validate --auto-fix --dry-run", "duplicates", "eval", "graph index --clear", "graph index --rebuild",
    "comments t-1", "item comments t-1 --limit 5", "files t-1", "item files t-1 --list", "files lookup a.md", "files discover t-1", "docs t-1 --note x", "test t-1", "test t-1 --metric-below d=1",
    "focus", "plan show t-1", "test-runs logs r", "calendar", "cal", "templates", "templates show x", "completion bash", "guide", "contracts",
    "update-many --dry-run", "update many --dry-run=true", "close-many --dry-run", "delete t-1 --dry-run", "gc --dry-run", "item mutate --dry-run", "history-redact t-1 --dry-run",
    "normalize", "dedupe-merge --keep a --close b", "dedupe-merge --keep a --close b --apply --dry-run",
    "config", "config list", "config get id-prefix", "config project get id-prefix", "config project", "config global set id-prefix q", "config set telemetry-tracking off", "config set telemetry.enabled false",
    "schema", "schema list", "schema show Task", "schema policies", "schema add-type --infer", "schema add-type Bug --infer=true", "schema Zebra --infer", "schema rename-type a --to b --dry-run", "schema policy-mode advise --dry-run",
    "profile lint agile", "profile apply agile --dry-run", "workspace", "workspace position", "workspace snapshot", "workspace snapshot inspect x", "workspace snapshot restore x --dry-run",
    "assurance list", "assurance derive", "assurance run gate --trigger ci --dry-run", "merge report", "merge install --dry-run", "merge reconcile --dry-run --stage",
    "package", "package list", "package explore", "package reload", "extension --reload", "package doctor", "package manage --offline", "package describe x",
    "package install x --dry-run", "package migrate --dry-run", "package install x --global", "install x --global", "package upgrade --cli-only", "upgrade --dry-run",
    "telemetry stats", "telemetry clear", "telemetry flush", "changelog", "changelog audit", "changelog export", "changelog corrections view", "changelog generate --check", "changelog generate --stdout", "changelog generate --format=JSON", "changelog generate --audit-evidence", "package Doctor",
    "history-attest", "help create", "create --help", "create -h", "create --title --help", "files t-1 --add x --help", "gc --version",
  ])("takes %s for a read of every project", (line) => {
    expect(targetsOf(line)).toEqual([]);
  });

  it.each<[string, CommandWriteTarget[]]>([
    ["init", [{ kind: "init", operand: undefined, workspace: undefined, mergeFence: true, workspaceFiles: true }]],
    ["workspace init ./sub --no-merge-fence", [{ kind: "init", operand: "./sub", workspace: undefined, mergeFence: false, workspaceFiles: true }]],
    ["init t- --workspace sub --defaults", [{ kind: "init", operand: "t-", workspace: "sub", mergeFence: true, workspaceFiles: true }]],
    ["init --agent-guidance STATUS", [{ kind: "init", operand: undefined, workspace: undefined, mergeFence: false, workspaceFiles: false }]],
    ["merge reconcile --stage", [{ kind: "tracker" }, { kind: "repository" }]],
    ["schema add-type Hello", [{ kind: "tracker" }, { kind: "merge-fence" }]],
    ["schema remove-type Hello", [{ kind: "tracker" }, { kind: "merge-fence" }]],
    ["schema Hello --dry-run", [{ kind: "tracker" }, { kind: "merge-fence" }]],
    ["schema --description list add-type Hello", [{ kind: "tracker" }, { kind: "merge-fence" }]],
    ["merge install", [{ kind: "checkout" }]],
    ["workspace merge install --pre-commit-hook", [{ kind: "checkout" }]],
    ["merge driver json base ours theirs --item-path x", [{ kind: "path", path: "ours" }]],
    ["merge driver item base ours theirs --output out --item-path tasks\\t-1.toon --dry-run", [{ kind: "path", path: "out" }, { kind: "merge-receipt", itemPath: "tasks\\t-1.toon" }]],
    ["merge driver", [{ kind: "path", path: "." }]],
    ["package init ./demo", [{ kind: "path", path: "./demo" }]],
    // The flag of the older form wins over a target that has the name of an action.
    ["package --init Doctor", [{ kind: "path", path: "Doctor" }]],
    ["todos export", [{ kind: "path", path: ".pm/todos" }]],
    ["todos export --folder=out", [{ kind: "path", path: "out" }]],
    ["extension --init demo", [{ kind: "path", path: "demo" }]],
    ["packages scaffold", [{ kind: "path", path: "." }]],
    ["package describe x --markdown --output docs/x.md", [{ kind: "path", path: "docs/x.md" }]],
    ["history attest --output bundle.json", [{ kind: "path", path: "bundle.json" }]],
    ["changelog generate", [{ kind: "path", path: "CHANGELOG.md" }]],
    ["changelog generate --output=docs/NEWS.md", [{ kind: "path", path: "docs/NEWS.md" }]],
    // A run that exports receipts writes nothing else.
    ["changelog generate --output=docs/NEWS.md --export-change-receipts=r.json", [{ kind: "path", path: "r.json" }]],
    ["changelog generate --stdout --export-change-receipts=r.json", [{ kind: "path", path: "r.json" }]],
    ["changelog export notes.md", [{ kind: "path", path: "notes.md" }]],
    ["changelog export --output=notes.md", [{ kind: "path", path: "notes.md" }]],
  ])("names the place %s writes to", (line, targets) => {
    expect(targetsOf(line)).toEqual(targets);
  });

  it("offers a preview only where the handler writes nothing with it and the command accepts it", () => {
    const preview = (line: string) => resolvePreviewFlag(readCommandInvocation(tokens(line))!);
    for (const line of ["gc", "update-many --status open", "package install x", "schema rename-type a --to b", "merge install", "validate --auto-fix", "workspace snapshot restore x", "item mutate --from x"]) expect(preview(line), line).toBe("--dry-run");
    for (const line of ["create Task x", "workspace snapshot delete x", "assurance put assertion x", "schema add-type Hello", "health --refresh-vectors", "dedupe-merge --apply", "no-such-command"]) expect(preview(line), line).toBeUndefined();
  });

  it("does not take an inherited property for a command", () => {
    const invocation: CommandInvocation = { operation: "constructor", operands: [], options: new Map() };
    expect(resolveCommandWriteTargets(invocation)).toBeUndefined();
    expect(resolveCommandWriteTargets({ ...invocation, operation: "" })).toBeUndefined();
  });
});
