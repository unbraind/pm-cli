/**
 * @module cli/runtime/typed-invocation-projects
 *
 * Reads from the typed arguments which projects an invocation writes to, and judges
 * them by their pins. Loaded only when a project near the invocation pins a version
 * that the running pm does not fit.
 */
import { parseBootstrapGlobalOptions } from "../../sdk/cli-bootstrap.js";
import { readCommandInvocation, readCommandInvocationWith, type CommandInvocation } from "../../sdk/cli-contracts/command-invocation.js";
import { resolveCommandWriteTargets, resolvePreviewFlag } from "../../sdk/cli-contracts/command-write-contracts.js";
import { hasSubcommandFlagContractsForCommand } from "../../sdk/cli-contracts/flag-contracts.js";
import { assertProjectRuntimeJudgement, judgeProjectRuntime, type ProjectRuntimeCompatibilityWarning } from "../../sdk/environment/project-runtime-judgement.js";
import { discoverTrackerProjectRuntime, type TrackerProjectRuntime } from "../../sdk/environment/project-runtime-pins.js";
import { discoverWrittenProjects } from "../../sdk/environment/written-projects.js";

/** What the typed arguments say about the projects of an invocation. */
export interface TypedInvocationProjects {
  /** The invocation; undefined when it names no command. */
  invocation: CommandInvocation | undefined;
  /** Projects it certainly writes to. */
  written: TrackerProjectRuntime[];
  /** The project of the selected tracker, when nothing says yet that the invocation writes. */
  read?: TrackerProjectRuntime;
}

/**
 * Find the projects of an invocation from its arguments, with the selection the
 * command itself uses: the option in any accepted spelling, then PM_PATH, then
 * discovery from `cwd` (GH-1917). Arguments or a selection that cannot be read
 * are left to the command, which refuses them before it writes anything. So is a
 * command whose operands are not certain: one whose options pm does not declare, and
 * one that writes only if an option added by a package takes no value.
 */
export function resolveTypedInvocationProjects(cwd: string, argv: readonly string[]): TypedInvocationProjects | undefined {
  try {
    const invocation = readCommandInvocation(argv);
    const selection = { cwd, path: invocation ? invocation.options.get("--pm-path")?.at(-1) : parseBootstrapGlobalOptions([...argv]).path };
    const certain = invocation !== undefined && hasSubcommandFlagContractsForCommand(invocation.operation) && resolveCommandWriteTargets(readCommandInvocationWith(argv, "optional")!)?.length !== 0;
    const targets = (certain && resolveCommandWriteTargets(invocation)) || [];
    if (targets.length > 0) return { invocation, written: discoverWrittenProjects(targets, selection) };
    return { invocation, written: [], read: discoverTrackerProjectRuntime(selection) };
  } catch {
    return undefined;
  }
}

/** Refuse a typed write that a project does not allow, and return the warning for anything else an older pm runs. */
export function judgeTypedInvocation(executingVersion: string, { allowStale, argv, cwd }: { allowStale: boolean; argv: readonly string[]; cwd: string }): ProjectRuntimeCompatibilityWarning | undefined {
  const projects = resolveTypedInvocationProjects(cwd, argv);
  if (projects === undefined) return undefined;
  const { invocation, read, written } = projects;
  for (const project of written) assertProjectRuntimeJudgement({ executingVersion, ...project, mutating: true, invocation, preview: resolvePreviewFlag(invocation!), allowStale });
  return read && judgeProjectRuntime({ executingVersion, ...read, mutating: false, invocation, allowStale }).warning;
}
