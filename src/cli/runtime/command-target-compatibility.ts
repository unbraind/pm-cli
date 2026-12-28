/**
 * @module cli/runtime/command-target-compatibility
 *
 * Judges `pm init` by the pins of the projects it writes to. The check before
 * dispatch knows only the tracker that the global options, the environment and
 * the current folder select, and `init` can be given another.
 */
import { existsSync } from "node:fs";
import path from "node:path";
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
  /** Whether a new tracker also sets up the merge drivers of its Git checkout. */
  mergeFence: boolean;
}

/** The root of the Git checkout that holds a folder, which need not exist yet. */
function findCheckoutRoot(folder: string): string | undefined {
  if (existsSync(path.join(folder, ".git"))) return folder;
  const parent = path.dirname(folder);
  return parent === folder ? undefined : findCheckoutRoot(parent);
}

/**
 * Refuse `pm init` when a project it writes to pins a pm version the executing
 * one does not fit (pm-rjcxnk): the project that owns the tracker, and for a new
 * tracker the checkout around it, whose Git configuration gets the merge drivers.
 */
export function assertInitTargetCompatibility(executingVersion: string, selection: InitTargetSelection): void {
  const { pmRoot } = resolveInitInvocation(process.cwd(), { path: selection.path }, selection.operand, selection.workspace);
  const isNewTracker = !existsSync(path.join(pmRoot, "settings.json"));
  const checkout = selection.mergeFence && isNewTracker ? findCheckoutRoot(path.resolve(pmRoot)) : undefined;
  for (const root of [pmRoot, ...(checkout === undefined ? [] : [checkout])]) {
    assertProjectRuntimeCompatibility({
      executingVersion,
      ...discoverTrackerProjectRuntime({ pmRoot: root }),
      argv: ["init"],
      allowStale: process.env.PM_ALLOW_STALE_CLI === "1",
    });
  }
}
