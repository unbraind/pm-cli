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
  // The report covers the repository of a folder, and reads no path beside it.
  return action === "merge" && verb === "report" && selector === "cwd" && [args, options].every((place) => readRuntimeString(place, "path") === undefined);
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

/** The commands whose fields an action takes among its options, as a value or as a filter. */
const FIELD_COMMANDS: Readonly<Record<string, readonly RuntimeFieldCommand[]>> = {
  aggregate: ["list"],
  "close-many": ["list"],
  context: ["context", "list", "calendar"],
  create: ["create"],
  list: ["list"],
  "pause-task": ["update"],
  plan: ["create", "update"],
  search: ["search"],
  "start-task": ["update"],
  update: ["update"],
  "update-many": ["update_many", "update", "list"],
};
/** The option that lets an action update the item it names as well, which takes fields then. */
const UPDATING_OPTION: Readonly<Record<string, string>> = { claim: "start", release: "pause" };

/** The commands whose fields a call takes, none for a call that takes no field. */
function fieldCommandsOf(action: string, args: Readonly<Record<string, unknown>>, options: Readonly<Record<string, unknown>>): readonly RuntimeFieldCommand[] {
  const updating = UPDATING_OPTION[action];
  // A claim of the next item starts it without an update.
  if (updating !== undefined) return (options[updating] ?? args[updating]) === true && (options.next ?? args.next) !== true ? ["update"] : [];
  return FIELD_COMMANDS[action] ?? [];
}

/** Whether a call takes fields of the project among its options, so that one of them can have any name. */
export function takesProjectFields(action: string, args: Readonly<Record<string, unknown>>, options: Readonly<Record<string, unknown>>): boolean {
  return fieldCommandsOf(action, args, options).length > 0;
}

/** Which of some names are fields of the project that the call takes. */
async function projectFieldsAmong(names: readonly Selector[], commands: readonly RuntimeFieldCommand[], pmRoot: string): Promise<readonly Selector[]> {
  if (commands.length === 0 || !existsSync(getSettingsPath(pmRoot))) return [];
  const { command_to_fields: fields } = resolveRuntimeFieldRegistry((await readSettings(pmRoot)).schema);
  const taken = commands.flatMap((command) => fields.get(command) ?? []);
  return names.filter((name) => taken.some((field) => readRuntimeFieldOptionValue({ [name]: true }, field) === true));
}

/**
 * Refuse a native action whose options name the tracker of another project than the one `selected` leads to. A field of
 * the project that the call takes is no such name. What is left is read as at the top: a relative path starts in the
 * folder beside it, and a folder alone says nothing beside a path at the top.
 */
export async function assertTrackerIsSelected(action: string, args: Readonly<Record<string, unknown>>, selected: { cwd: string; path?: string }): Promise<void> {
  const options = isRuntimeRecord(args.options) ? args.options : {};
  const given = (["cwd", "path"] as const).filter((name) => readRuntimeString(options, name) !== undefined && !readsPlace(action, args, options, name));
  if (given.length === 0) return;
  const pmRoot = resolvePmRoot(selected.cwd, selected.path);
  const fields = await projectFieldsAmong(given, fieldCommandsOf(action, args, options), pmRoot);
  const names = given.filter((name) => !fields.includes(name) && (name === "path" || given.length - fields.length > 1 || readRuntimeString(args, "path") === undefined));
  if (names.length === 0) return;
  const value = (name: Selector): string | undefined => (names.includes(name) ? readRuntimeString(options, name) : undefined);
  if (!leadsToAnotherTracker({ cwd: path.resolve(selected.cwd, value("cwd") ?? "."), path: value("path") }, pmRoot)) return;
  const field = names.at(-1)!;
  throw new PmCliError(`options.${field} names another tracker than the one this call works on. No changes were made.`, EXIT_CODE.USAGE, {
    code: "invalid_argument_value",
    reason: "tracker_selection_misplaced",
    field: `options.${field}`,
    required: `Pass ${names.join(" and ")}${names.length > 1 ? " together" : ""} at the top of the call, beside its action and not below options.`,
  });
}
