/**
 * @module sdk/lifecycle/reopen
 *
 * Reopens terminal work as a recurrence while preserving immutable closure
 * evidence and delegating every state change to the canonical update pipeline.
 */
import type { GlobalOptions } from "../../core/shared/command-types.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import type { PmCliErrorRecoveryPayload } from "../../core/shared/errors.js";
import { renderPmCommand } from "../command-line.js";
import { normalizeStatusInput } from "../../core/item/status.js";
import { resolveRuntimeStatusRegistry } from "../../core/schema/runtime-schema.js";
import { resolvePmRoot } from "../../core/store/paths.js";
import { readSettings } from "../../core/store/settings.js";
import { resolveStartTaskInProgressStatus } from "../start-task-status.js";
import { assertMutationStringOperand, assertReopenMutationValues } from "../runtime/mutation-value-validation.js";
import {
  runReopenUpdate,
  type PreviousTerminalEvidence,
} from "./update.js";

export type { PreviousTerminalEvidence } from "./update.js";

/** Options accepted by the SDK and `pm item reopen` recurrence primitive. */
export interface ReopenCommandOptions {
  /** Active target status; only the workspace open or in-progress status is allowed. */
  status?: string;
  /** Current active planning expectation. Without it the item gets back the one it held before it ended. */
  expectedResult?: string;
  /** Explicit mutation author override. */
  author?: string;
  /** Optional human-readable history message in addition to structured recurrence context. */
  message?: string;
  /** Override an ownership or stale-lock conflict. */
  force?: boolean;
}

/** Structured recurrence receipt returned by every presentation surface. */
export interface RecurrenceReceipt {
  /** Required reason that the terminal work became active again. */
  reason: string;
  /** Terminal status observed while holding the item lock. */
  from_status: string;
  /** Active status written through the update pipeline. */
  to_status: string;
  /** Prior terminal evidence retained in immutable history. */
  previous_terminal: PreviousTerminalEvidence;
}

/** Result returned after a terminal item is reopened. */
export interface ReopenResult {
  /** Reopened item metadata. */
  item: Record<string, unknown>;
  /** Fields changed by the canonical update pipeline. */
  changed_fields: string[];
  /** Non-fatal mutation and extension warnings. */
  warnings: string[];
  /** Immutable recurrence transition receipt. */
  recurrence: RecurrenceReceipt;
  /** Executable planning recovery when the reopened item has no expectation: the caller gave none, and none returned from before the end. */
  recovery?: PmCliErrorRecoveryPayload;
}

/** Reopen terminal work through the canonical update mutation and history path. */
export async function runReopen(
  id: string,
  reason: string,
  options: ReopenCommandOptions,
  global: GlobalOptions,
): Promise<ReopenResult> {
  assertMutationStringOperand(id, "reopen", "id");
  assertMutationStringOperand(reason, "reopen", "reason");
  assertReopenMutationValues(options);
  const normalizedReason = reason.trim();
  if (normalizedReason.length === 0) {
    throw new PmCliError(
      "pm item reopen requires a non-empty recurrence reason.",
      EXIT_CODE.USAGE,
      {
        code: "reopen_reason_required",
        required: "Describe why the terminal work became active again.",
        recovery: {
          suggested_retry: `pm item reopen ${id} "<recurrence reason>"`,
          suggested_retry_args: ["item", "reopen", id, "<recurrence reason>"],
        },
      },
    );
  }
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  const expectedResult = options.expectedResult?.trim();
  if (expectedResult !== undefined && expectedResult.length === 0) {
    throw new PmCliError("Reopen expected result must describe the current active outcome.", EXIT_CODE.USAGE);
  }
  const statusRegistry = resolveRuntimeStatusRegistry(
    (await readSettings(pmRoot)).schema,
  );
  const openStatus = statusRegistry.open_status;
  const inProgressStatus = resolveStartTaskInProgressStatus(statusRegistry);
  const requestedStatus = options.status ?? openStatus;
  const targetStatus =
    normalizeStatusInput(requestedStatus, statusRegistry) ?? requestedStatus;
  if (targetStatus !== openStatus && targetStatus !== inProgressStatus) {
    throw new PmCliError(
      `Reopen target status must be ${openStatus} or ${inProgressStatus}; received ${requestedStatus}.`,
      EXIT_CODE.USAGE,
      {
        code: "reopen_target_status_invalid",
        required: "Choose the workspace open or in-progress lifecycle status.",
        recovery: {
          allowed_values: [...new Set([openStatus, inProgressStatus])],
          suggested_retry: `pm item reopen ${id} "${normalizedReason}" --status ${openStatus}`,
          suggested_retry_args: [
            "item",
            "reopen",
            id,
            normalizedReason,
            "--status",
            openStatus,
          ],
        },
      },
    );
  }
  const update = await runReopenUpdate(
    id,
    {
      status: targetStatus,
      expectedResult,
      author: options.author,
      message: options.message,
      force: options.force,
    },
    global,
    normalizedReason,
  );
  return {
    item: update.item,
    changed_fields: update.changed_fields,
    warnings: update.warnings,
    recurrence: update.lifecycle_transition,
    // An item that expected something before it ended expects it again; any other needs an expectation from the caller.
    ...(update.item.expected_result === undefined ? {
      recovery: {
        missing: ["expected_result"],
        suggested_retry_args: ["--pm-path", pmRoot, "update", id, "--expected-result", "<current expected outcome>"],
        suggested_retry: renderPmCommand(["--pm-path", pmRoot, "update", id, "--expected-result", "<current expected outcome>"]),
      },
    } : {}),
  };
}
