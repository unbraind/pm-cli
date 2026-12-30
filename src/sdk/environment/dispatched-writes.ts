/**
 * @module sdk/environment/dispatched-writes
 *
 * Judges a command by the pins of the projects it really changes, with the
 * operands and options its handler receives, after every extension override. The
 * CLI, the MCP server and the SDK clients share it. The check before the CLI loads
 * knows only what was typed.
 */
import { protectTracker } from "../../core/store/tracker-protection.js";
import { isDeclaredPackageCommand, resolveCommandWriteTargets, resolvePreviewFlag, type CommandWriteTarget } from "../cli-contracts/command-write-contracts.js";
import { readHandlerOptions, type CommandInvocation } from "../cli-contracts/command-invocation.js";
import { assertProjectRuntimeJudgement, judgeProjectRuntime, type ProjectRuntimeCompatibilityWarning } from "./project-runtime-judgement.js";
import { discoverTrackerProjectRuntime, type TrackerProjectRuntime } from "./project-runtime-pins.js";
import { discoverWrittenProjects } from "./written-projects.js";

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
  /** Folder it runs in; the one of the process when omitted. */
  cwd?: string;
  /** What the package that owns the handler declares about it; undefined for a handler of pm. */
  packageHandler?: {
    /** Whether the handler only reads. */
    readOnly: boolean;
  };
  /** How the caller asks for a preview; `--dry-run` when omitted. */
  previewOption?: string;
}

/** What direct work does to a tracker. */
export interface TrackerAccess {
  /** Whether it changes the tracker. */
  writes: boolean;
  /** How the caller asks for a preview of it, when there is one. */
  previewOption?: string;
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
  return protectTrackerOf(executingVersion, pmRoot, discoverTrackerProjectRuntime({ pmRoot }));
}

/** The same for a tracker whose project is known. */
function protectTrackerOf(executingVersion: string, pmRoot: string, project: TrackerProjectRuntime): boolean {
  const isProtected = !judgeProjectRuntime({ executingVersion, ...project, mutating: true, allowStale: allowsStale() }).compatible;
  if (isProtected) protectTracker(pmRoot);
  return isProtected;
}

/**
 * Refuse a command that changes a project whose pins the running pm does not fit, and
 * protect the tracker it reads. Returns the warning for a command that changes nothing
 * and runs with a pm older than the project of its tracker.
 */
export function admitDispatchedCommand(executingVersion: string, dispatched: DispatchedCommand): ProjectRuntimeCompatibilityWarning | undefined {
  const { args, command, cwd = process.cwd(), options, path, pmRoot, previewOption } = dispatched;
  const invocation: CommandInvocation = { operation: command, operands: args, options: readHandlerOptions(command, options) };
  const { preview: flag, targets } = resolveDispatchedWrites(dispatched, invocation);
  const preview = flag === undefined ? undefined : previewOption ?? flag;
  // Nearly every write is one to the tracker, whose project is looked up only once.
  const tracker = discoverTrackerProjectRuntime({ pmRoot });
  const elsewhere = targets.filter((target) => target.kind !== "tracker");
  const projects = [...(elsewhere.length < targets.length ? [tracker] : []), ...discoverWrittenProjects(elsewhere, { cwd, path, pmRoot })];
  for (const project of projects) {
    assertProjectRuntimeJudgement({ executingVersion, ...project, mutating: true, invocation, preview, allowStale: allowsStale() });
  }
  protectTrackerOf(executingVersion, pmRoot, tracker);
  return judgeProjectRuntime({ executingVersion, ...tracker, mutating: targets.length > 0 }).warning;
}

/** The same judgement for work on a tracker that runs no command, such as a transaction of the SDK client. */
export function admitTrackerAccess(executingVersion: string, pmRoot: string, { previewOption, writes }: TrackerAccess): ProjectRuntimeCompatibilityWarning | undefined {
  const tracker = discoverTrackerProjectRuntime({ pmRoot });
  const { warning } = assertProjectRuntimeJudgement({ executingVersion, ...tracker, mutating: writes, preview: previewOption, allowStale: allowsStale() });
  protectTrackerOf(executingVersion, pmRoot, tracker);
  return warning;
}
