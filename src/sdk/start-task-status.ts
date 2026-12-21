/**
 * @module sdk/start-task-status
 *
 * Resolves lifecycle alias status transitions shared by CLI registration and the SDK runtime.
 */
import {
  normalizeStatusInputWithRegistry,
  type RuntimeStatusRegistry,
} from "../core/schema/runtime-schema.js";
import { workflowNamesInProgressStatus } from "../core/schema/status-registry-provenance.js";

/** Resolve the status a start moves an item to. A configured in-progress status distinct from the open status wins (for example `workflow.in_progress_status: "working"`); otherwise `in_progress` resolves through the registry's ids and aliases, and a workflow without one falls back to its open status instead of inventing a status it does not define. */
export function resolveStartTaskInProgressStatus(
  statusRegistry: RuntimeStatusRegistry,
): string {
  return resolveStartedItemStatus(statusRegistry) ?? statusRegistry.open_status;
}

/**
 * The status work in progress has: the one a start writes (`pm claim --start`, `pm start-task`), or null when a start
 * stays in the open status that the workflow does not name as its in-progress status. A workflow that names its open
 * status as its in-progress status still has one. Every `next` reader (summary, reasons, ranking policy) judges
 * in-progress items by it, so one result never counts an item as started while ranking it as ready, however the role
 * is spelled (pm-bivcrl).
 */
export function resolveStartedItemStatus(statusRegistry: RuntimeStatusRegistry): string | null {
  // A workflow may still name a status that `pm schema remove-status` deleted; never start into an unregistered status.
  if (
    statusRegistry.in_progress_status !== statusRegistry.open_status &&
    statusRegistry.by_id.has(statusRegistry.in_progress_status)
  ) {
    return statusRegistry.in_progress_status;
  }
  const literal = normalizeStatusInputWithRegistry("in_progress", statusRegistry);
  if (literal !== undefined) return literal;
  // A start stays in the open status: it is work in progress only when the workflow names that status as such.
  return workflowNamesInProgressStatus(statusRegistry) && statusRegistry.in_progress_status === statusRegistry.open_status
    ? statusRegistry.open_status
    : null;
}
