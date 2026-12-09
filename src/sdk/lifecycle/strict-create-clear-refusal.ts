/**
 * @module sdk/lifecycle/strict-create-clear-refusal
 *
 * The strict-create refusal for a required scalar option the invocation
 * cleared (`--deadline none`, `--unset deadline`). It names each cleared option
 * as the missing input and offers progressive onboarding, and a deferral for a
 * value that is genuinely not known yet, so a caller that follows the
 * structured recovery supplies a value instead of another clear (GH-1838). The
 * CLI turns this recovery into the caller's own command with the clear
 * replaced (see cli/runtime/strict-create-clear-retry).
 */
import { DEFERRABLE_ITEM_FIELDS } from "../../core/item/deferred-fields.js";
import { commandOptionFlagLabel } from "../../core/item/type-registry.js";
import { EXIT_CODE, PmCliError } from "../runtime-primitives.js";

/** Typed reason the CLI retry owner dispatches on; the code stays `invalid_argument_value` for existing consumers. */
export const STRICT_REQUIRED_SCALAR_CLEARED_REASON = "strict_required_scalar_cleared";

/** The staged-onboarding route the plain missing-option refusal also offers. */
const PROGRESSIVE_CREATE_MODE_FLAG = "--create-mode progressive";

/**
 * Build the refusal for strict create options that were cleared although the
 * type requires a value. Each option key is named by its create flag label
 * (`--estimate/--estimated-minutes`) in the message and by the label's first
 * spelling in the recovery.
 */
export function strictRequiredScalarClearRefusal(optionKeys: readonly string[]): PmCliError {
  const options = [...new Set(optionKeys)]
    .map((optionKey) => ({ optionKey, label: commandOptionFlagLabel("create", optionKey) }))
    .sort((left, right) => left.label.localeCompare(right.label));
  const flags = options.map(({ label }) => label.split("/", 1)[0]!);
  const deferrable = options.flatMap(({ optionKey }) => DEFERRABLE_ITEM_FIELDS.filter((entry) => entry.option === optionKey).map((entry) => entry.field));
  return new PmCliError(
    `Strict create mode requires concrete values for ${options.map(({ label }) => label).join(", ")}; --unset cannot satisfy a required scalar option (only repeatable options accept an explicit --clear-* empty set)`,
    EXIT_CODE.USAGE,
    {
      code: "invalid_argument_value",
      reason: STRICT_REQUIRED_SCALAR_CLEARED_REASON,
      required: `Provide a concrete value for ${flags.join(", ")}; strict create mode does not accept a cleared required option.`,
      nextSteps: [
        `Replace the cleared value with a concrete one: ${flags.map((flag) => `${flag} "<value>"`).join(" ")}.`,
        ...(deferrable.length > 0
          ? [`If a value is not known yet, defer it instead of clearing it: ${deferrable.map((field) => `--defer ${field}`).join(" ")} --defer-reason "<why>".`]
          : []),
        'For staged onboarding, retry with "--create-mode progressive".',
      ],
      // One key for the missing options (pm-3rjo): the generic `missing` every refusal reader takes the surface from.
      recovery: {
        recovery_mode: "compact",
        missing: flags,
        suggested_flags: [...flags, PROGRESSIVE_CREATE_MODE_FLAG],
      },
    },
  );
}
