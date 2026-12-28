/**
 * @module cli/runtime/command-target-compatibility
 *
 * Judges a command by the pins of the project it really changes, where the check
 * before dispatch cannot know it: `pm init` can be given a folder, and an
 * extension can send a command to another tracker.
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

/** Which tracker a command was given and which one it runs with, after the last extension override. */
export interface TrackerRedirection {
  /** Tracker option as the user typed it. */
  typed: string | undefined;
  /** Tracker option the handler receives. */
  final: string | undefined;
  /** Arguments of the invocation, which tell whether it writes. */
  argv: readonly string[];
}

/**
 * Judge a command again when an extension override selected another tracker for
 * it, by the pins of the project that owns that one (pm-vo09ia).
 */
export function assertRedirectedTrackerCompatibility(executingVersion: string, { typed, final, argv }: TrackerRedirection): void {
  if (final === typed) return;
  assertProjectRuntimeCompatibility({
    executingVersion,
    ...discoverTrackerProjectRuntime({ cwd: process.cwd(), path: final }),
    argv,
    allowStale: process.env.PM_ALLOW_STALE_CLI === "1",
  });
}
