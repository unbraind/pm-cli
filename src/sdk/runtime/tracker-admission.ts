/**
 * @module sdk/runtime/tracker-admission
 *
 * Refuses a call whose options name another tracker than the one it works on. A call
 * selects its tracker beside its action; below `options`, the same names had no effect,
 * and the call read or changed the wrong tracker without a word (pm-nested-tracker-path).
 */
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { readRuntimeFieldOptionValue } from "../../core/schema/runtime-field-values.js";
import { resolveRuntimeFieldRegistry } from "../../core/schema/runtime-schema.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { getSettingsPath, resolvePmRoot } from "../../core/store/paths.js";
import { readSettings } from "../../core/store/settings.js";
import type { RuntimeFieldCommand } from "../../types.js";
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

/** Whether two paths are one folder on disk, compared in full precision; false when one is missing. */
function isSameFolder(left: string, right: string): boolean {
  const [first, second] = [left, right].map((folder) => statSync(folder, { bigint: true, throwIfNoEntry: false }));
  return first !== undefined && second !== undefined && first.dev === second.dev && first.ino === second.ino;
}

/** Whether a place leads to an existing tracker that is not the selected one. The value can be any text, and one that is no path leads nowhere. */
function leadsToAnotherTracker(place: { cwd: string; path?: string }, selected: string): boolean {
  try {
    const root = resolvePmRoot(place.cwd, place.path);
    return existsSync(getSettingsPath(root)) && !isSameFolder(root, selected);
  } catch {
    return false;
  }
}

/** The commands whose fields an action takes among its options, as a value or as a filter. No other action takes one. */
const FIELD_COMMANDS: Readonly<Record<string, readonly RuntimeFieldCommand[]>> = {
  aggregate: ["list"],
  "close-many": ["list"],
  context: ["context", "list", "calendar"],
  create: ["create"],
  list: ["list"],
  search: ["search"],
  update: ["update"],
  "update-many": ["update_many", "update", "list"],
};

/** Whether the project has a field of this name that the action takes. */
async function isProjectField(action: string, pmRoot: string, selector: Selector): Promise<boolean> {
  const commands = FIELD_COMMANDS[action] ?? [];
  if (commands.length === 0) return false;
  const { command_to_fields: fields } = resolveRuntimeFieldRegistry((await readSettings(pmRoot)).schema);
  return commands.flatMap((command) => fields.get(command) ?? []).some((field) => readRuntimeFieldOptionValue({ [selector]: true }, field) === true);
}

/**
 * The names below the options of a native action that lead to the tracker of another project than the one `selected`
 * leads to. Nothing waits here, because the options of a call are the caller's own until dispatch has copied them.
 */
export function findMisplacedTrackers(action: string, args: Readonly<Record<string, unknown>>, selected: { cwd: string; path?: string }): Selector[] {
  const options = args.options;
  if (!isRuntimeRecord(options)) return [];
  return (["path", "cwd"] as const).filter((selector) => {
    const value = readRuntimeString(options, selector);
    if (value === undefined || readsPlace(action, args, options, selector)) return false;
    // A folder says nothing where the call names its tracker.
    if (selector === "cwd" && readRuntimeString(args, "path") !== undefined) return false;
    // Both are read together, as they are at the top: a relative path starts in the folder beside it.
    const cwd = path.resolve(selected.cwd, readRuntimeString(options, "cwd") ?? ".");
    const place = selector === "path" ? { cwd, path: value } : { cwd };
    return leadsToAnotherTracker(place, resolvePmRoot(selected.cwd, selected.path));
  });
}

/** Refuse a call with such names, unless the project has a field of that name which the action takes. */
export async function refuseMisplacedTrackers(action: string, misplaced: readonly Selector[], pmRoot: string): Promise<void> {
  for (const selector of misplaced) {
    if (await isProjectField(action, pmRoot, selector)) continue;
    throw new PmCliError(`options.${selector} names another tracker than the one this call works on. No changes were made.`, EXIT_CODE.USAGE, {
      code: "invalid_argument_value",
      reason: "tracker_selection_misplaced",
      field: `options.${selector}`,
      required: `Pass ${selector} at the top of the call, beside its action and not below options.`,
    });
  }
}
