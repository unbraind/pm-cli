/**
 * @module sdk/runtime/tracker-admission
 *
 * Refuses a call whose options name another tracker than the one it works on. A call
 * selects its tracker beside its action; below `options`, the same names had no effect,
 * and the call read or changed the wrong tracker without a word (pm-nested-tracker-path).
 */
import { realpath } from "node:fs/promises";
import path from "node:path";
import { pathExists } from "../../core/fs/fs-utils.js";
import { readRuntimeFieldOptionValue } from "../../core/schema/runtime-field-values.js";
import { resolveRuntimeFieldRegistry } from "../../core/schema/runtime-schema.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { getSettingsPath, resolvePmRoot } from "../../core/store/paths.js";
import { readSettings } from "../../core/store/settings.js";
import { isRuntimeRecord, readRuntimeString } from "../runtime-input.js";

/** The names that select a tracker. */
type Selector = "cwd" | "path";

/** Whether the handler of a call reads this place from its options itself. */
function readsPlace(action: string, args: Readonly<Record<string, unknown>>, options: Readonly<Record<string, unknown>>, selector: Selector): boolean {
  // `init` finds its folder in several options, and `events` reads the tracker they name.
  if (action === "init" || action === "events") return true;
  const verb = readRuntimeString(options, "subcommand") ?? readRuntimeString(args, "subcommand");
  return action === "merge" && verb === "report" && selector === "cwd" && readRuntimeString(args, "path") === undefined;
}

/** The root of another tracker than `selected` that a place leads to, or undefined for the same one and for a place without a tracker. */
async function otherTracker(place: { cwd: string; path?: string }, selected: string): Promise<string | undefined> {
  const root = resolvePmRoot(place.cwd, place.path);
  if (root === selected || !(await pathExists(getSettingsPath(root)))) return undefined;
  const [named, own] = await Promise.all([realpath(root), realpath(selected).catch(() => selected)]);
  return named === own ? undefined : root;
}

/** Whether the project has a field of this name, whose value or filter the option can be. */
async function isProjectField(pmRoot: string, selector: Selector): Promise<boolean> {
  const { schema } = await readSettings(pmRoot);
  return resolveRuntimeFieldRegistry(schema).definitions.some((field) => readRuntimeFieldOptionValue({ [selector]: true }, field) === true);
}

/** Refuse a native action whose options name the tracker of another project than the one `selected` leads to. */
export async function assertTrackerIsSelected(action: string, args: Readonly<Record<string, unknown>>, selected: { cwd: string; path?: string }): Promise<void> {
  const options = args.options;
  if (!isRuntimeRecord(options)) return;
  const pmRoot = resolvePmRoot(selected.cwd, selected.path);
  for (const selector of ["path", "cwd"] as const) {
    const value = readRuntimeString(options, selector);
    if (value === undefined || readsPlace(action, args, options, selector)) continue;
    const place = selector === "path" ? { cwd: selected.cwd, path: value } : { cwd: path.resolve(selected.cwd, value) };
    // A folder says nothing where the call names its tracker.
    if (selector === "cwd" && readRuntimeString(args, "path") !== undefined) continue;
    if ((await otherTracker(place, pmRoot)) === undefined || (await isProjectField(pmRoot, selector))) continue;
    throw new PmCliError(`options.${selector} names another tracker than the one this call works on. No changes were made.`, EXIT_CODE.USAGE, {
      code: "invalid_argument_value",
      reason: "tracker_selection_misplaced",
      field: `options.${selector}`,
      required: `Pass ${selector} at the top of the call, beside its action and not below options.`,
    });
  }
}
