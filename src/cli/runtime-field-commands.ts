/**
 * @module cli/runtime-field-commands
 *
 * The CLI command paths that carry runtime schema field flags, keyed to the
 * field-registry command each one reads. The parser registers field flags from
 * this table, and unknown-option recovery reads the same table, so a refusal
 * never says a field flag exists nowhere while another path accepts it
 * (pm-89egb3).
 */
import type { RuntimeFieldCommand, RuntimeFieldRegistry } from "../sdk/runtime-primitives.js";
import { normalizeLongFlag } from "./argv-utils.js";

/** CLI command paths that register runtime schema field flags, by the registry command they read. */
export const RUNTIME_FIELD_COMMAND_BY_COMMAND_PATH: Readonly<Record<string, RuntimeFieldCommand>> = {
  create: "create",
  update: "update",
  "update-many": "update_many",
  list: "list",
  "list-all": "list",
  "list-draft": "list",
  "list-open": "list",
  "list-in-progress": "list",
  "list-blocked": "list",
  "list-closed": "list",
  "list-canceled": "list",
  search: "search",
  calendar: "calendar",
  context: "context",
  "templates save": "create",
};

/**
 * Map each long flag that runtime schema fields add (their CLI flag and
 * aliases) to the command paths that accept it, in table order.
 */
export function collectRuntimeFieldFlagCommandPaths(
  registry: RuntimeFieldRegistry,
): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const [commandPath, runtimeCommand] of Object.entries(RUNTIME_FIELD_COMMAND_BY_COMMAND_PATH)) {
    for (const field of registry.command_to_fields.get(runtimeCommand) ?? []) {
      for (const token of [field.cli_flag, ...field.cli_aliases]) {
        const flag = normalizeLongFlag(token);
        index.set(flag, [...(index.get(flag) ?? []), commandPath]);
      }
    }
  }
  return index;
}
