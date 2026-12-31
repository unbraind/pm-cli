/**
 * @module sdk/runtime/tracker-admission
 *
 * Refuses a call whose options name another tracker than the one it works on. A call
 * selects its tracker beside its action; below `options`, the same names had no effect,
 * and the call read or changed the wrong tracker without a word (pm-nested-tracker-path).
 */
import { realpathSync } from "node:fs";
import path from "node:path";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { resolvePmRoot } from "../../core/store/paths.js";
import { isRuntimeRecord, readRuntimeString } from "../runtime-input.js";

/** Actions that judge every one of their options themselves, because a project can have a field called path, and one that reads the events of the tracker its options name. */
const READ_THEIR_OPTIONS: ReadonlySet<string> = new Set(["create", "update", "events"]);

/** The folder a tracker root leads to, or the root as it is where there is none yet. */
function placeOf(root: string): string {
  try {
    return realpathSync.native(root);
  } catch {
    return root;
  }
}

/** Refuse a native action whose options name a tracker or a folder that selects another tracker than `selected`. */
export function assertTrackerIsSelected(action: string, args: Readonly<Record<string, unknown>>, selected: { cwd: string; path?: string }): void {
  if (READ_THEIR_OPTIONS.has(action)) return;
  if (!isRuntimeRecord(args.options)) return;
  const options = args.options;
  // The report of a merge covers the repository of a folder its options name.
  const named = { cwd: action === "merge" ? undefined : readRuntimeString(options, "cwd"), path: readRuntimeString(options, "path") };
  if (named.cwd === undefined && named.path === undefined) return;
  const cwd = named.cwd === undefined ? selected.cwd : path.resolve(selected.cwd, named.cwd);
  if (placeOf(resolvePmRoot(cwd, named.path ?? selected.path)) === placeOf(resolvePmRoot(selected.cwd, selected.path))) return;
  const field = named.path === undefined ? "cwd" : "path";
  throw new PmCliError(`options.${field} names another tracker than the one this call works on. No changes were made.`, EXIT_CODE.USAGE, {
    code: "invalid_argument_value",
    reason: "tracker_selection_misplaced",
    field: `options.${field}`,
    required: `Pass ${field} at the top of the call, beside its action and not below options.`,
  });
}
