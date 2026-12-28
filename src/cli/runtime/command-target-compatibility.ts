/**
 * @module cli/runtime/command-target-compatibility
 *
 * Judges the commands that choose the project they change by themselves by the
 * pins of that project. The check before dispatch knows only the tracker that
 * the global options, the environment and the current folder select.
 */
import { resolveInitInvocation } from "../../sdk/environment/init-target.js";
import { assertProjectRuntimeCompatibility, discoverTrackerProjectRuntime } from "../../sdk/environment/project-runtime-compatibility.js";

/** A parsed command line, before anything it asks for has run. */
export interface ParsedCommandTarget {
  /** Short name of the command (`init`, `merge`). */
  commandPath: string;
  /** Its operands. */
  args: readonly string[];
  /** Its options by handler key. */
  options: Readonly<Record<string, unknown>>;
  /** Tracker selected with a global option. */
  path?: string;
}

/** Find the tracker of a command with a target of its own; undefined for every other command. */
async function resolveOwnTarget(cwd: string, target: ParsedCommandTarget): Promise<string | undefined> {
  if (target.commandPath === "init") {
    const workspace = typeof target.options.workspace === "string" ? target.options.workspace : undefined;
    return resolveInitInvocation(cwd, { path: target.path }, target.args[0], workspace).pmRoot;
  }
  if (target.commandPath !== "merge" || target.args[0] !== "install") return undefined;
  const { resolveMergeInstallContext } = await import("../../sdk/merge/install.js");
  return resolveMergeInstallContext({ cwd, explicitPath: target.path, dryRun: target.options.dryRun === true, environment: process.env }).pm_root;
}

/**
 * Refuse a command whose own target belongs to a project that pins a pm version
 * the executing one does not fit (pm-rjcxnk). Runs before every preparation that
 * writes, such as a migration of an extension.
 */
export async function assertCommandTargetCompatibility(executingVersion: string, target: ParsedCommandTarget): Promise<void> {
  const pmRoot = await resolveOwnTarget(process.cwd(), target);
  if (pmRoot === undefined) return;
  assertProjectRuntimeCompatibility({
    executingVersion,
    ...discoverTrackerProjectRuntime({ pmRoot }),
    argv: [target.commandPath, ...target.args, ...(target.options.dryRun === true ? ["--dry-run"] : [])],
    allowStale: process.env.PM_ALLOW_STALE_CLI === "1",
  });
}
