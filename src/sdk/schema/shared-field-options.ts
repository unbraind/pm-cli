/**
 * @module sdk/schema/shared-field-options
 *
 * Refuses a custom field that answers to an option of another one. Values are
 * read by option key, so `cost_2` and `cost2` both take what `--cost2` gives,
 * and one flag would change two fields (pm-custom-fields-one-option).
 */
import { commanderOptionAttribute, resolveCandidateOptionKeys } from "../../core/schema/runtime-field-values.js";
import type { RuntimeFieldDefinitionResolved } from "../../core/schema/runtime-schema.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";

/** Two custom fields that one option reaches on a command both are registered for. */
export interface SharedFieldOption {
  /** Keys of both fields, in registry order. */
  fields: readonly [string, string];
  /** Command as typed, for example `update-many`. */
  command: string;
  /** The option key both answer to. */
  option: string;
}

/** Every option that reaches a field: the ones its reader takes, and the ones the parser delivers for its flags, `x` for `--no-x` among them. */
function optionKeysOf(field: RuntimeFieldDefinitionResolved): Set<string> {
  return new Set([...resolveCandidateOptionKeys(field), ...[field.cli_flag, ...field.cli_aliases].map(commanderOptionAttribute)]);
}

/** Name every option two fields share, on every command. */
function findSharedFieldOptions(fields: readonly RuntimeFieldDefinitionResolved[]): SharedFieldOption[] {
  const keysOf = new Map(fields.map((field) => [field, optionKeysOf(field)]));
  return fields.flatMap((left, index) => fields.slice(index + 1).flatMap((right) => {
    const commands = left.commands.filter((candidate) => right.commands.includes(candidate));
    const options = [...keysOf.get(left)!].filter((key) => keysOf.get(right)!.has(key));
    return commands.flatMap((command) => options.map((option) => ({ fields: [left.key, right.key] as const, command: command.replaceAll("_", "-"), option })));
  }));
}

/** Refuse a registry in which two fields share an option on a command where they did not before; a stored pair stays as it is. */
export function assertNoNewlySharedOptions(before: readonly RuntimeFieldDefinitionResolved[], after: readonly RuntimeFieldDefinitionResolved[]): void {
  const nameOf = ({ command, fields, option }: SharedFieldOption): string => [...[...fields].sort(), command, option].join("\n");
  const known = new Set(findSharedFieldOptions(before).map(nameOf));
  const shared = findSharedFieldOptions(after).find((pair) => !known.has(nameOf(pair)));
  if (shared === undefined) return;
  const [left, right] = shared.fields;
  throw new PmCliError(
    `Fields "${left}" and "${right}" were not registered together: both take the option ${shared.option} on pm ${shared.command}, so one value would be stored in both.`,
    EXIT_CODE.USAGE,
    {
      code: "schema_field_shared_option",
      field: right,
      required: "Every custom field needs options of its own on each command. Punctuation does not tell two options apart.",
      nextSteps: [`Give ${left} or ${right} another key, --cli-flag or --alias, or register them for different commands.`],
    },
  );
}
