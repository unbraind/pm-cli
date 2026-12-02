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
import { isRegistrableFieldFlagSpelling } from "../sdk/schema/field-flag-spelling.js";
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
 * How the parser registers one stored field flag token: a short option (`-z`),
 * a long option (`--name` for `name` or `--name`), or nothing for a spelling it
 * would split or the implicit help option (pm-8patuh).
 */
export function resolveRuntimeFieldOptionSpelling(
  token: string,
): { kind: "long" | "short"; flag: string } | undefined {
  const spelling = token.trim();
  if (!isRegistrableFieldFlagSpelling(spelling)) return undefined;
  if (spelling.startsWith("-") && !spelling.startsWith("--")) return { kind: "short", flag: spelling };
  return { kind: "long", flag: spelling.startsWith("--") ? spelling : `--${spelling}` };
}

/**
 * Map each long option that runtime schema fields register (their CLI flag
 * and aliases, spelled as the parser registers them) to the command paths that
 * accept it, in table order. Short aliases and unregistrable spellings are not
 * long options, so they are left out.
 */
export function collectRuntimeFieldFlagCommandPaths(
  registry: RuntimeFieldRegistry,
): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const [commandPath, runtimeCommand] of Object.entries(RUNTIME_FIELD_COMMAND_BY_COMMAND_PATH)) {
    for (const field of registry.command_to_fields.get(runtimeCommand) ?? []) {
      for (const token of [field.cli_flag, ...field.cli_aliases]) {
        const spelling = resolveRuntimeFieldOptionSpelling(token);
        if (spelling?.kind !== "long") continue;
        const flag = normalizeLongFlag(spelling.flag);
        index.set(flag, [...(index.get(flag) ?? []), commandPath]);
      }
    }
  }
  return index;
}
