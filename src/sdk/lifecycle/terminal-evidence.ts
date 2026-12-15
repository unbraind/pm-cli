/**
 * @module sdk/lifecycle/terminal-evidence
 *
 * The closure evidence a terminal item holds (closed_at, completed_at,
 * close_reason, resolution, expected_result, actual_result, fixed_version):
 * an ordinary update that moves the item back to active work clears it, and
 * names what it cleared so the caller can use `pm item reopen`, which keeps the
 * closure as recurrence evidence instead (GH-1853).
 */
import { isTerminalStatus } from "../../core/item/status.js";
import type { RuntimeStatusRegistry } from "../../core/schema/runtime-schema.js";
import type { ItemMetadata } from "../../types/index.js";

/** The closure evidence a terminal item holds and a return to active work clears. */
const TERMINAL_EVIDENCE_METADATA_KEYS = [
  "closed_at",
  "completed_at",
  "close_reason",
  "resolution",
  "expected_result",
  "actual_result",
  "fixed_version",
] as const;

/**
 * Name the closure evidence an ordinary update cleared when it moved a
 * terminal item back to an active status, and point to `pm item reopen`,
 * which keeps that closure as recurrence evidence (GH-1853).
 */
export function clearedTerminalEvidenceWarnings(
  metadata: ItemMetadata,
  before: Readonly<Record<string, unknown>>,
  fromStatus: string,
  statusRegistry: RuntimeStatusRegistry,
): string[] {
  if (!isTerminalStatus(fromStatus, statusRegistry) || isTerminalStatus(metadata.status, statusRegistry)) return [];
  // Only evidence the item held before the update and no longer holds was cleared: a field the same update
  // sets while reopening is an addition, not a loss (Codex review on PR #1862).
  const after = metadata as unknown as Readonly<Record<string, unknown>>;
  const cleared = TERMINAL_EVIDENCE_METADATA_KEYS.filter((key) => holdsTerminalEvidence(key, before[key]) && !holdsTerminalEvidence(key, after[key]));
  return cleared.length === 0
    ? []
    : [`terminal_evidence_cleared:${metadata.id}:${cleared.join(",")}:pm item reopen ${metadata.id} "<reason>" keeps the closure as recurrence evidence`];
}

/** Closure evidence the item store trims on write, so whitespace alone is no value. */
const TRIMMED_TERMINAL_EVIDENCE_KEYS: ReadonlySet<string> = new Set(["resolution", "expected_result", "actual_result", "fixed_version"]);

/**
 * Whether a closure evidence value survives the item store's write: an empty
 * string is dropped, and so is a blank one for the fields it trims, so a reopen
 * that writes `--resolution=` has cleared it.
 */
function holdsTerminalEvidence(key: string, value: unknown): boolean {
  if (typeof value !== "string") return value !== undefined && value !== null;
  return (TRIMMED_TERMINAL_EVIDENCE_KEYS.has(key) ? value.trim() : value).length > 0;
}

/** The closure evidence an item holds, read before an update can change it. */
export function terminalEvidenceSnapshot(metadata: ItemMetadata): Record<string, unknown> {
  const fields = metadata as unknown as Readonly<Record<string, unknown>>;
  return Object.fromEntries(TERMINAL_EVIDENCE_METADATA_KEYS.map((key) => [key, fields[key]]));
}

/** Remove stale terminal evidence when work returns to an active lifecycle. */
export function clearTerminalEvidence(
  metadata: ItemMetadata,
  changedFields: string[],
): void {
  for (const key of TERMINAL_EVIDENCE_METADATA_KEYS) {
    if (metadata[key] === undefined) {
      continue;
    }
    delete metadata[key];
    changedFields.push(key);
  }
}
