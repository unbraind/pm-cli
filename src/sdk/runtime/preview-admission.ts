/**
 * @module sdk/runtime/preview-admission
 *
 * Refuses a preview that the handler of an action would answer with a write.
 */
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { resolveCommandWriteTargets } from "../cli-contracts/command-write-contracts.js";
import { snakeCaseOptionKey } from "../cli-contracts/lifecycle-alias-contracts.js";
import { resolveDispatchedLifecycleAction } from "../extension/lifecycle-action.js";
import { readRuntimeString } from "../runtime-input.js";

type ActionInput = Readonly<Record<string, unknown>>;

/** The words of the command an action runs; its verb decides what is written. */
function commandWords(action: string, input: ActionInput): string[] {
  const read = (...keys: string[]) => keys.map((key) => readRuntimeString(input, key)).find((value) => value !== undefined) ?? "";
  if (action === "assurance") return [action, read("subcommand", "assuranceAction", "operation")];
  if (action === "workspace") return [`workspace ${read("subcommand")}`, read("snapshotAction", "snapshot_action")];
  // An action flag decides before the target, which can be the name of a package.
  if (action === "extension" || action === "package") return ["package", resolveDispatchedLifecycleAction(readRuntimeString(input, "target"), input) ?? ""];
  return [action, read("subcommand")];
}

/** Spell the input of an action as the options of its command: a switch that is on has no value. */
function commandOptions(input: ActionInput): Map<string, readonly string[]> {
  return new Map(Object.entries(input)
    .filter(([, value]) => value === true || typeof value === "string" || typeof value === "number")
    .map(([key, value]) => [`--${snakeCaseOptionKey(key).replaceAll("_", "-")}`, value === true ? [] : [String(value)]]));
}

/**
 * Refuse a preview of a command that writes all the same, such as `assurance
 * remove`: its action publishes `dryRun` for another verb, and the handler reads it
 * only there. The declarations the guard for older versions uses decide it. `schema`
 * refuses its own verbs without a preview, and says which have one.
 */
export function assertPreviewIsHonoured(action: string, input: ActionInput): void {
  if (action === "schema") return;
  const [operation, ...operands] = commandWords(action, input) as [string, ...string[]];
  const writes = resolveCommandWriteTargets({ operation, operands: operands.filter((word) => word !== ""), options: commandOptions(input) });
  if (writes === undefined || writes.length === 0) return;
  const command = [operation, ...operands].join(" ").trim();
  throw new PmCliError(`pm ${command} has no preview. No changes were made.`, EXIT_CODE.USAGE, {
    code: "invalid_argument_value",
    reason: "preview_not_available",
    field: "dryRun",
    required: `Leave dryRun out only when ${command} is meant to write.`,
  });
}
