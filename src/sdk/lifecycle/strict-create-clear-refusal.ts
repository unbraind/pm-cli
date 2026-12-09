/**
 * @module sdk/lifecycle/strict-create-clear-refusal
 *
 * The strict-create refusal for a required scalar option the invocation
 * cleared (`--deadline none`, `--unset deadline`). It names each cleared option
 * as the missing input in the caller's vocabulary, and offers a deferral for a
 * value that is genuinely not known yet and progressive onboarding when that
 * mode would accept the option missing. A caller that follows the structured
 * recovery supplies a value instead of another clear (GH-1838). The CLI turns
 * this recovery into the caller's own command with the clear replaced (see
 * cli/runtime/strict-create-clear-retry).
 */
import { DEFERRABLE_ITEM_FIELDS } from "../../core/item/deferred-fields.js";
import { mutationOptionLabel, type MutationInputAudience } from "../../core/item/literal-mutation-input.js";
import { commandOptionFlagLabel } from "../../core/item/type-registry.js";
// Core error primitives, not the runtime-primitives seam, which re-exports this module.
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";

/** Typed reason the CLI retry owner dispatches on; the code stays `invalid_argument_value` for existing consumers. */
export const STRICT_REQUIRED_SCALAR_CLEARED_REASON = "strict_required_scalar_cleared";

/** What the refusal needs to know about the rejected create. */
export interface StrictRequiredScalarClearInput {
  /** Create option keys whose required values were cleared. */
  optionKeys: readonly string[];
  /** Whose vocabulary the refusal speaks: CLI flags, or SDK and MCP option keys (GH-1655). */
  audience: MutationInputAudience;
  /** Whether progressive create mode would accept every cleared option missing; an explicit type policy or a required schema field can require it in both modes. */
  progressiveRelaxes: boolean;
  /** Cleared options a storage-required schema field holds: a deferral cannot satisfy them, so none is offered. */
  undeferrableOptionKeys?: readonly string[];
}

/** One cleared option as the caller names it, with the deferral field when it can be deferred. */
interface ClearedOption {
  label: string;
  name: string;
  deferField: string | undefined;
}

/** Name each cleared option for the caller (the create flag label and its first spelling on the CLI, the option key for SDK and MCP callers), with its deferral field when a deferral can satisfy it. */
function describeClearedOptions(input: StrictRequiredScalarClearInput): ClearedOption[] {
  const undeferrable = new Set(input.undeferrableOptionKeys);
  return [...new Set(input.optionKeys)]
    .map((optionKey) => {
      const label = input.audience === "cli" ? commandOptionFlagLabel("create", optionKey) : optionKey;
      const deferField = undeferrable.has(optionKey) ? undefined : DEFERRABLE_ITEM_FIELDS.find((entry) => entry.option === optionKey)?.field;
      return { label, name: label.split("/", 1)[0]!, deferField };
    })
    .sort((left, right) => left.label.localeCompare(right.label));
}

/** The next steps: a concrete value, a deferral for deferrable fields, and the progressive route when it relaxes the requirement. */
function clearRefusalNextSteps(cleared: readonly ClearedOption[], input: StrictRequiredScalarClearInput): string[] {
  const cli = input.audience === "cli";
  const deferFields = cleared.flatMap((option) => (option.deferField === undefined ? [] : [option.deferField]));
  const values = cleared.map((option) => (cli ? `${option.name} "<value>"` : `${option.name}: "<value>"`)).join(cli ? " " : ", ");
  const deferral = cli
    ? `${deferFields.map((field) => `--defer ${field}`).join(" ")} --defer-reason "<why>"`
    : `defer: [${deferFields.map((field) => `"${field}"`).join(", ")}], deferReason: "<why>"`;
  return [
    `Replace the cleared value with a concrete one: ${values}.`,
    ...(deferFields.length > 0 ? [`If a value is not known yet, defer it instead of clearing it: ${deferral}.`] : []),
    ...(input.progressiveRelaxes ? [cli ? 'For staged onboarding, retry with "--create-mode progressive".' : 'For staged onboarding, retry with createMode: "progressive".'] : []),
  ];
}

/** Build the refusal for strict create options that were cleared although the type requires a value. */
export function strictRequiredScalarClearRefusal(input: StrictRequiredScalarClearInput): PmCliError {
  const cleared = describeClearedOptions(input);
  const names = cleared.map((option) => option.name);
  const unsetLabel = mutationOptionLabel(input.audience, "unset");
  const emptySet = input.audience === "cli" ? "an explicit --clear-* empty set" : "an explicit empty collection";
  return new PmCliError(
    `Strict create mode requires concrete values for ${cleared.map((option) => option.label).join(", ")}; ${unsetLabel} cannot satisfy a required scalar option (only repeatable options accept ${emptySet})`,
    EXIT_CODE.USAGE,
    {
      code: "invalid_argument_value",
      reason: STRICT_REQUIRED_SCALAR_CLEARED_REASON,
      // The cleared option owns the refusal surface, even when --explain adds argv that also holds --unset.
      ...(input.audience === "cli" ? { flag: names[0] } : {}),
      required: `Provide a concrete value for ${names.join(", ")}; strict create mode does not accept a cleared required option.`,
      nextSteps: clearRefusalNextSteps(cleared, input),
      // One key for the missing options (pm-3rjo): the generic `missing` every refusal reader takes the surface from.
      recovery: {
        recovery_mode: "compact",
        missing: names,
        ...(input.audience === "cli" ? { suggested_flags: [...names, ...(input.progressiveRelaxes ? ["--create-mode progressive"] : [])] } : {}),
      },
    },
  );
}
