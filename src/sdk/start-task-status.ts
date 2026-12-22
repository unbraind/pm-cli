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
  // Nor into a terminal one, which the role or the `in_progress` alias may reach: work started is not work finished.
  const startable = (status: string): boolean => statusRegistry.by_id.has(status) && !statusRegistry.terminal_statuses.has(status);
  if (
    statusRegistry.in_progress_status !== statusRegistry.open_status &&
    startable(statusRegistry.in_progress_status)
  ) {
    return statusRegistry.in_progress_status;
  }
  // Eligible as the registry fills an unnamed role: the `in_progress` id itself, or an active status the spelling resolves to.
  const literal = normalizeStatusInputWithRegistry("in_progress", statusRegistry);
  if (literal !== undefined && !statusRegistry.terminal_statuses.has(literal) && (literal === "in_progress" || statusRegistry.active_statuses.has(literal))) return literal;
  // A start stays in the open status: it is work in progress only when the workflow names that status as such.
  return statusRegistry.in_progress_status === statusRegistry.open_status && !inProgressRoleFallsBackToOpen(statusRegistry)
    ? statusRegistry.open_status
    : null;
}

/**
 * Whether the in-progress role only falls back to the open status: the workflow names no in-progress status and the
 * registry filled the role with the open one. An item in that status is not in-progress work, for `next` (see
 * resolveStartedItemStatus) and for the unclaimed-work warning alike (pm-bivcrl).
 */
export function inProgressRoleFallsBackToOpen(statusRegistry: RuntimeStatusRegistry): boolean {
  return statusRegistry.in_progress_status === statusRegistry.open_status && !workflowNamesInProgressStatus(statusRegistry);
}

/**
 * The statuses whose items are in-progress work: the one a start writes, and the in-progress role unless it only falls back
 * to the open status, which holds no started work. They differ when the role names a status no definition registers. The
 * list buckets select and exclude them (pm-bivcrl).
 */
export function inProgressWorkStatuses(statusRegistry: RuntimeStatusRegistry): string[] {
  const started = resolveStartedItemStatus(statusRegistry);
  const role = inProgressRoleFallsBackToOpen(statusRegistry) ? [] : [statusRegistry.in_progress_status];
  return [...new Set([...(started === null ? [] : [started]), ...role])];
}

/**
 * Whether a status is in-progress work: the status a start writes (resolveStartedItemStatus, as `next` counts it), or the
 * in-progress role unless it only falls back to the open status. A terminal status is never in-progress work, even one
 * carrying the `in_progress` alias. The unclaimed-work warning reads it (pm-bivcrl).
 */
export function isInProgressWorkStatus(statusRegistry: RuntimeStatusRegistry, status: string | undefined): boolean {
  if (status === undefined || statusRegistry.terminal_statuses.has(status)) return false;
  return inProgressWorkStatuses(statusRegistry).includes(status);
}
