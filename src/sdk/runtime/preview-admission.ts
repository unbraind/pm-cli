/**
 * @module sdk/runtime/preview-admission
 *
 * Refuses a preview that the handler of an action would answer with a write.
 */
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { readHandlerOptions } from "../cli-contracts/command-invocation.js";
import { resolveCommandWriteTargets } from "../cli-contracts/command-write-contracts.js";
import { readRuntimeString } from "../runtime-input.js";
import { describeActionCommand, type ActionCall } from "./action-command.js";

/**
 * Refuse a preview of a command that writes all the same, such as `assurance
 * remove`: its action publishes `dryRun` for another verb, and the handler reads it
 * only there. The declarations the guard for older versions uses decide it. `schema`
 * refuses its own verbs without a preview, and says which have one.
 */
export function assertPreviewIsHonoured(action: string, call: ActionCall): void {
  if (action === "schema") return;
  // The vocabulary of agent identities has policies that preview a change.
  if (action === "config" && readRuntimeString(call.options, "policy")?.startsWith("preview-")) return;
  const { command, name, operands, options } = describeActionCommand(action, call);
  const writes = resolveCommandWriteTargets({ operation: command, operands, options: readHandlerOptions(command, options) });
  if (writes === undefined || writes.length === 0) return;
  throw new PmCliError(`pm ${name} has no preview. No changes were made.`, EXIT_CODE.USAGE, {
    code: "invalid_argument_value",
    reason: "preview_not_available",
    field: "dryRun",
    required: `Leave dryRun out only when ${name} is meant to write.`,
  });
}
