/**
 * @module sdk/schema/shared-field-options
 *
 * Refuses a custom field that answers to an option of another one. Values are
 * read by option key, so `cost_2` and `cost2` both take what `--cost2` gives,
 * and one flag would change two fields (pm-custom-fields-one-option).
 */
import { commanderOptionAttribute, resolveCandidateOptionKeys } from "../../core/schema/runtime-field-values.js";
import { resolveRuntimeFieldRegistry, type RuntimeFieldDefinitionResolved } from "../../core/schema/runtime-schema.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import type { RuntimeFieldDefinition, RuntimeSchemaSettings } from "../../types/index.js";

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

/** A field that gets another key. */
interface FieldRename {
  /** Its key today. */
  from: string;
  /** Its key afterwards. */
  to: string;
}

/**
 * Refuse a registry in which two fields share an option on a command where they did not before; a stored pair stays as
 * it is, also under the new key of a field that is renamed.
 */
export function assertNoNewlySharedOptions(before: readonly RuntimeFieldDefinitionResolved[], after: readonly RuntimeFieldDefinitionResolved[], renamed?: FieldRename): void {
  const keyAfterwards = (key: string): string => (key === renamed?.from ? renamed.to : key);
  const nameOf = ({ command, fields, option }: SharedFieldOption, keyOf = (key: string): string => key): string => [...fields.map(keyOf).sort(), command, option].join("\n");
  // A definition of the same key elsewhere can keep the old key in use, and then the pair is the one it was.
  const known = new Set(findSharedFieldOptions(before).flatMap((pair) => [nameOf(pair), nameOf(pair, keyAfterwards)]));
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

/**
 * The same for two lists of stored definitions, in the order the registry reads them. It decides itself which
 * definition of a key counts, and which it drops.
 */
export function assertStoredFieldsKeepOptions(before: readonly RuntimeFieldDefinition[], after: readonly RuntimeFieldDefinition[], renamed?: FieldRename): void {
  const [today, proposed] = [before, after].map((fields) => resolveRuntimeFieldRegistry({ fields } as RuntimeSchemaSettings).definitions) as [RuntimeFieldDefinitionResolved[], RuntimeFieldDefinitionResolved[]];
  assertNoNewlySharedOptions(today, proposed, renamed);
}

/** Diagnostic rows for pairs already stored in a tracker: a refusal at registration cannot reach those. */
export function scanSharedFieldOptions(schema: RuntimeSchemaSettings, limit: number): { details: Record<string, unknown>; warnings: string[] } {
  const pairs = findSharedFieldOptions(resolveRuntimeFieldRegistry(schema).definitions);
  if (pairs.length === 0) return { details: {}, warnings: [] };
  return {
    details: {
      schema_field_shared_option_count: pairs.length,
      schema_field_shared_options: pairs.slice(0, limit),
      schema_field_shared_options_truncated: pairs.length > limit,
      schema_field_shared_option_fix_hint: "One value is stored in both fields of a pair. Rename one without losing item values: pm schema rename-field <key> --to <new-key>. For a shared alias or command list, register the same key again: pm schema add-field <key> --alias <alias> --commands <commands>. Edit a field defined inline in settings.json there.",
    },
    warnings: [`validate_schema_field_shared_option:${pairs.length}`],
  };
}
