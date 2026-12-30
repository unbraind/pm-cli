/**
 * @module cli/runtime/command-target-compatibility
 *
 * Judges a command by the pins of the projects it really changes, with the
 * operands and options its handler receives, after every extension override. The
 * check before the CLI loads knows only what was typed.
 */
import { protectTracker } from "../../sdk/runtime-primitives.js";
import { isDeclaredPackageCommand, resolveCommandWriteTargets, resolvePreviewFlag, type CommandWriteTarget } from "../../sdk/cli-contracts/command-write-contracts.js";
import { readHandlerOptions, type CommandInvocation } from "../../sdk/cli-contracts/command-invocation.js";
import { assertProjectRuntimeJudgement, judgeProjectRuntime } from "../../sdk/environment/project-runtime-judgement.js";
import { discoverTrackerProjectRuntime } from "../../sdk/environment/project-runtime-pins.js";
import { discoverWrittenProjects } from "../../sdk/environment/written-projects.js";

/** What the handler of a command receives after the last extension override. */
export interface DispatchedCommand {
  /** Stable operation name of the command. */
  command: string;
  /** Operands behind the command, as the override left them. */
  args: readonly string[];
  /** Values by handler key, as this kind of handler reads them. */
  options: Readonly<Record<string, unknown>>;
  /** Root of the tracker it acts on. */
  pmRoot: string;
  /** Tracker selected with the global option, as the override left it. */
  path?: string;
  /** What the package that owns the handler declares about it; undefined for a handler of pm. */
  packageHandler?: {
    /** Whether the handler only reads. */
    readOnly: boolean;
  };
}

/** A command that nobody declares can write anything to the tracker it is given (pm-1o4d8t). */
const UNDECLARED: readonly CommandWriteTarget[] = [{ kind: "tracker" }];

/**
 * The places a dispatched command writes to. The rule of a command describes the
 * handler of pm, or of a package pm knows. Another package that runs under the same
 * name says itself that it reads; else it can write to the tracker as well.
 */
function resolveDispatchedWrites({ command, packageHandler }: DispatchedCommand, invocation: CommandInvocation): { targets: readonly CommandWriteTarget[]; preview?: string } {
  if (packageHandler?.readOnly === true) return { targets: [] };
  const declared = resolveCommandWriteTargets(invocation) ?? UNDECLARED;
  if (packageHandler !== undefined && !isDeclaredPackageCommand(command)) return { targets: [...UNDECLARED, ...declared] };
  return { targets: declared, preview: resolvePreviewFlag(invocation) };
}

/** Whether the project of a tracker allows the running pm to change it. */
function mayChangeTracker(executingVersion: string, pmRoot: string): boolean {
  return judgeProjectRuntime({ executingVersion, ...discoverTrackerProjectRuntime({ pmRoot }), mutating: true, allowStale: allowsStale() }).compatible;
}

/** The override of one invocation. */
function allowsStale(): boolean {
  return process.env.PM_ALLOW_STALE_CLI === "1";
}

/**
 * Keep a tracker unchanged whose project pins another pm, whatever command runs:
 * what pm itself would do beside the command, such as migrations, is left out.
 * Returns whether the tracker is protected.
 */
export function protectIncompatibleTracker(executingVersion: string, pmRoot: string): boolean {
  const isProtected = !mayChangeTracker(executingVersion, pmRoot);
  if (isProtected) protectTracker(pmRoot);
  return isProtected;
}

/** Refuse a command that changes a project whose pins the running pm does not fit, and protect the tracker it reads. */
export function admitDispatchedCommand(executingVersion: string, dispatched: DispatchedCommand): void {
  const { args, command, options, path, pmRoot } = dispatched;
  const invocation: CommandInvocation = { operation: command, operands: args, options: readHandlerOptions(command, options) };
  const { preview, targets } = resolveDispatchedWrites(dispatched, invocation);
  for (const project of discoverWrittenProjects(targets, { cwd: process.cwd(), path, pmRoot })) {
    assertProjectRuntimeJudgement({ executingVersion, ...project, mutating: true, invocation, preview, allowStale: allowsStale() });
  }
  protectIncompatibleTracker(executingVersion, pmRoot);
}
