/**
 * @module sdk/runtime/preview-admission
 *
 * Refuses a preview that the handler of an action would answer with a change.
 */
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { readHandlerOptions } from "../cli-contracts/command-invocation.js";
import { resolveCommandWriteTargets } from "../cli-contracts/command-write-contracts.js";
import { optionsOverArguments, readRuntimeString } from "../runtime-input.js";
import { describeActionCommand, readBesideFirst, type ActionCall } from "./action-command.js";

/**
 * What a call changes that is no file of a project. The declarations leave it out on purpose, because an older pm may
 * change it in a pinned project: settings of the user, the queue of telemetry, and the index of the graph.
 */
const CHANGES_BESIDE_A_PROJECT: Readonly<Record<string, (call: ActionCall, verb: string | undefined) => boolean>> = {
  config: (_call, verb) => verb === "set",
  graph: ({ args, options }, verb) => {
    const input = optionsOverArguments(args, options);
    return verb === "index" && (input.clear === true || input.rebuild === true);
  },
  telemetry: (_call, verb) => verb === "clear" || verb === "flush",
};

/** Whether a call of config is a preview by itself: the vocabulary of agent identities has policies for one, which its handler also takes as the value. */
function previewsVocabulary(action: string, call: ActionCall): boolean {
  if (action !== "config" || readBesideFirst(call, "key")?.trim().toLowerCase().replaceAll("-", "_") !== "agent_identity_vocabulary") return false;
  const policy = readRuntimeString(call.options, "policy") ?? readBesideFirst(call, "value");
  return policy?.trim().toLowerCase().replaceAll("_", "-").startsWith("preview-") === true;
}

/**
 * Refuse a preview of a command that changes something all the same, such as `assurance
 * remove`: its action publishes `dryRun` for another verb, and the handler reads it
 * only there. The declarations the guard for older versions uses decide it, with the
 * global folder of packages counted like a project. `schema` refuses its own verbs
 * without a preview, and says which have one.
 */
export function assertPreviewIsHonoured(action: string, call: ActionCall): void {
  if (action === "schema" || previewsVocabulary(action, call)) return;
  const { command, name, operands, options, verb } = describeActionCommand(action, call);
  const writes = resolveCommandWriteTargets({ operation: command, operands, options: readHandlerOptions(command, { ...options, global: undefined }) });
  const changesMore = Object.hasOwn(CHANGES_BESIDE_A_PROJECT, action) && CHANGES_BESIDE_A_PROJECT[action]!(call, verb?.trim().toLowerCase());
  if (!changesMore && (writes === undefined || writes.length === 0)) return;
  throw new PmCliError(`pm ${name} has no preview. No changes were made.`, EXIT_CODE.USAGE, {
    code: "invalid_argument_value",
    reason: "preview_not_available",
    field: "dryRun",
    required: `Leave dryRun out only when ${name} is meant to write.`,
  });
}
