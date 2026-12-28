/**
 * @module cli/runtime/command-target-compatibility
 *
 * Judges `pm init` by the pins of the project it creates or updates. The check
 * before dispatch judges the current folder, and `init` can be given another.
 */
import { resolveInitInvocation } from "../../sdk/environment/init-target.js";
import { assertProjectRuntimeCompatibility, discoverTrackerProjectRuntime } from "../../sdk/environment/project-runtime-compatibility.js";

/** What `pm init` is about to run with, after every extension override. */
export interface InitTargetSelection {
  /** Its operand: an id prefix, or a folder. */
  operand: string | undefined;
  /** Tracker selected with a global option. */
  path?: string;
  /** Folder given with `--workspace`. */
  workspace?: string;
}

/**
 * Refuse `pm init` when the project of its target pins a pm version the
 * executing one does not fit (pm-rjcxnk).
 */
export function assertInitTargetCompatibility(executingVersion: string, selection: InitTargetSelection): void {
  const { pmRoot } = resolveInitInvocation(process.cwd(), { path: selection.path }, selection.operand, selection.workspace);
  assertProjectRuntimeCompatibility({
    executingVersion,
    ...discoverTrackerProjectRuntime({ pmRoot }),
    argv: ["init"],
    allowStale: process.env.PM_ALLOW_STALE_CLI === "1",
  });
}
