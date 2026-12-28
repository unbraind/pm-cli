/**
 * @module cli/runtime/command-target-compatibility
 *
 * Judges `pm init` by the pins of the project it creates or updates. The check
 * before dispatch knows only the tracker that the global options, the
 * environment and the current folder select, and `init` can be given another.
 */
import { resolveInitInvocation } from "../../sdk/environment/init-target.js";
import { assertProjectRuntimeCompatibility, discoverTrackerProjectRuntime } from "../../sdk/environment/project-runtime-compatibility.js";

/** A parsed command line, before anything it asks for has run. */
export interface ParsedCommandTarget {
  /** Short name of the command. */
  commandPath: string;
  /** Its operands. */
  args: readonly string[];
  /** Its options by handler key. */
  options: Readonly<Record<string, unknown>>;
  /** Tracker selected with a global option. */
  path?: string;
}

/**
 * Refuse `pm init` when the project of its target pins a pm version the
 * executing one does not fit (pm-rjcxnk). Runs before every preparation that
 * writes, such as a migration of an extension.
 */
export function assertCommandTargetCompatibility(executingVersion: string, target: ParsedCommandTarget): void {
  if (target.commandPath !== "init") return;
  const workspace = typeof target.options.workspace === "string" ? target.options.workspace : undefined;
  const { pmRoot } = resolveInitInvocation(process.cwd(), { path: target.path }, target.args[0], workspace);
  assertProjectRuntimeCompatibility({
    executingVersion,
    ...discoverTrackerProjectRuntime({ pmRoot }),
    argv: ["init"],
    allowStale: process.env.PM_ALLOW_STALE_CLI === "1",
  });
}
