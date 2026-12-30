/**
 * @module sdk/lifecycle/terminal-evidence
 *
 * The closure evidence a terminal item holds (closed_at, completed_at,
 * close_reason, resolution, expected_result, actual_result, fixed_version,
 * duplicate_of): an ordinary update that moves the item back to active work
 * clears it, and names what it cleared so the caller can use `pm item reopen`,
 * which keeps the closure as recurrence evidence instead (GH-1853).
 *
 * The expected and the actual result have two meanings. On active work they
 * describe the defect or the plan, and a closure stores its evidence in the
 * same two fields. The history says what they held before the item ended, so a
 * read of the ended item shows it and a return to active work brings it back
 * (pm-tfqxgq). Closing a plan whose steps are done completes the plan as well;
 * its mode returns the same way (pm-reopened-plan-completed).
 */
import { readHistoryEntries } from "../../core/history/read.js";
import { followRecordedFields } from "../../core/history/replay.js";
import { TERMINAL_EVIDENCE_METADATA_KEYS } from "../../core/item/item-format.js";
import { isTerminalStatus, normalizeStatusInput } from "../../core/item/status.js";
import type { RuntimeStatusRegistry } from "../../core/schema/runtime-schema.js";
import { getHistoryPath } from "../../core/store/paths.js";
import { isPlanItem, isTerminalPlanMode } from "../../core/item/plan-lifecycle.js";
import { isMarkedDuplicate } from "./duplicate-mark.js";
import { PLAN_MODE_VALUES, type HistoryEntry, type ItemMetadata, type PlanMode } from "../../types/index.js";

const RESULT_KEYS = ["expected_result", "actual_result"] as const;

/** The expected and the actual result of an item, each only where the item holds one. */
export type ItemResults = Partial<Record<(typeof RESULT_KEYS)[number], string>>;

/** The results among an item's metadata, copied. */
function resultsOf(metadata: Readonly<Record<string, unknown>>): ItemResults {
  return Object.fromEntries(RESULT_KEYS.flatMap((key) => {
    const value = metadata[key];
    return typeof value === "string" && value.trim().length > 0 ? [[key, value]] : [];
  }));
}

/** What an item held in its last active state and its end replaced. */
export interface StateBeforeEnd {
  /** The expected and the actual result. */
  results: ItemResults;
  /** How far a plan was while its item was active; absent for any other item. */
  planMode?: PlanMode;
}

/** The recorded mode of a plan, when it is one this version knows. */
function planModeOf(value: unknown): PlanMode | undefined {
  return PLAN_MODE_VALUES.find((mode) => mode === value);
}

/**
 * What an ended item held in its last active state, by its history.
 * Undefined where the history records no active state: an item created or
 * imported as closed, or a compacted history. Another writer can have reopened
 * the item since it was read; the last active state is the answer then as well.
 */
export function stateBeforeEnd(history: readonly HistoryEntry[], statusRegistry: RuntimeStatusRegistry): StateBeforeEnd | undefined {
  let lastActive: StateBeforeEnd | undefined;
  let isDeleted = false;
  followRecordedFields(history, ["status", "plan_mode", ...RESULT_KEYS], ({ status, plan_mode: planMode, ...results }, op) => {
    if (status === undefined) isDeleted = true;
    else {
      // What a create or an import stores after a deletion is another item; a restored one goes on from its history.
      if (isDeleted && op !== "restore") lastActive = undefined;
      isDeleted = false;
    }
    // A deleted item has no status, and one the workspace no longer has does not say whether the item was active.
    const known = normalizeStatusInput(status, statusRegistry);
    if (known !== undefined && !isTerminalStatus(known, statusRegistry)) lastActive = { results: resultsOf(results), planMode: planModeOf(planMode) };
    // The mode changed in a status that is no longer known, so an approval from before it may be withdrawn.
    else if (known === undefined && status !== undefined && lastActive !== undefined && planModeOf(planMode) !== lastActive.planMode) lastActive = { results: lastActive.results };
  });
  return lastActive;
}

/** The results an ended item held in its last active state, by its history. */
export function resultsBeforeEnd(history: readonly HistoryEntry[], statusRegistry: RuntimeStatusRegistry): ItemResults | undefined {
  return stateBeforeEnd(history, statusRegistry)?.results;
}

/** The results of the last active state that differ from the ones the ended item holds now. */
export function resultsReplacedSinceEnd(metadata: ItemMetadata, history: readonly HistoryEntry[], statusRegistry: RuntimeStatusRegistry): ItemResults | undefined {
  if (!isTerminalStatus(metadata.status, statusRegistry)) return undefined;
  const before = resultsBeforeEnd(history, statusRegistry) ?? {};
  const replaced = RESULT_KEYS.filter((key) => before[key] !== undefined && before[key] !== metadata[key]);
  return replaced.length === 0 ? undefined : Object.fromEntries(replaced.map((key) => [key, before[key]]));
}

/** Read what a move from one status to the other brings back; undefined unless it returns an ended item to active work. */
export async function readReturningState(params: {
  /** Tracker root that owns the item. */
  pmRoot: string;
  /** Storage id of the item. */
  id: string;
  /** Status the item leaves. */
  from: string;
  /** Status the write asks for, when it asks for one. */
  to: string | undefined;
  /** Statuses of the workspace. */
  statusRegistry: RuntimeStatusRegistry;
}): Promise<StateBeforeEnd | undefined> {
  const { pmRoot, id, from, to, statusRegistry } = params;
  if (to === undefined || !isTerminalStatus(from, statusRegistry) || isTerminalStatus(to, statusRegistry)) return undefined;
  return stateBeforeEnd(await readHistoryEntries(getHistoryPath(pmRoot, id), id), statusRegistry);
}

/**
 * Say what a return to active work did to the closure evidence: which fields an
 * ordinary update cleared, with `pm item reopen` as the way that keeps the
 * closure as recurrence evidence (GH-1853), and which results the item holds
 * again from before its end.
 */
export function clearedTerminalEvidenceWarnings(
  metadata: ItemMetadata,
  before: Readonly<Record<string, unknown>>,
  fromStatus: string,
  statusRegistry: RuntimeStatusRegistry,
  returned: ItemResults | undefined = undefined,
  recorded = false,
): string[] {
  if (!isTerminalStatus(fromStatus, statusRegistry) || isTerminalStatus(metadata.status, statusRegistry)) return [];
  const after = metadata as unknown as Readonly<Record<string, unknown>>;
  const restored = RESULT_KEYS.filter((key) => returned?.[key] !== undefined && after[key] === returned[key] && before[key] !== after[key]);
  // Only evidence the item held before the update and no longer holds was cleared: a field the same update
  // sets while reopening is an addition, not a loss (Codex review on PR #1862).
  const cleared = TERMINAL_EVIDENCE_METADATA_KEYS.filter((key) =>
    holdsTerminalEvidence(key, before[key]) && (!holdsTerminalEvidence(key, after[key]) || restored.some((name) => name === key)));
  return [
    ...(cleared.length === 0 || recorded
      ? []
      : [`terminal_evidence_cleared:${metadata.id}:${cleared.join(",")}:pm item reopen ${metadata.id} "<reason>" keeps the closure as recurrence evidence`]),
    ...(restored.length === 0 ? [] : [`earlier_results_restored:${metadata.id}:${restored.join(",")}:the item holds again what its history records before it ended`]),
  ];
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

/**
 * Give an active plan a mode in which it can be changed: the one it had before it
 * ended, or a draft when that one was final too or nothing recorded it. The item
 * has its final type by then, since only a plan has a mode.
 */
export function returnPlanMode(metadata: ItemMetadata, changedFields: string[], earlier: PlanMode | undefined): void {
  if (!isPlanItem(metadata) || !isTerminalPlanMode(metadata.plan_mode)) return;
  metadata.plan_mode = earlier === undefined || isTerminalPlanMode(earlier) ? "draft" : earlier;
  changedFields.push("plan_mode");
}

/** Remove the closure evidence when work returns to an active lifecycle, and bring back what the item held before its end. */
export function clearTerminalEvidence(
  metadata: ItemMetadata,
  changedFields: string[],
  returned?: StateBeforeEnd,
): void {
  for (const key of TERMINAL_EVIDENCE_METADATA_KEYS) {
    if (metadata[key] === undefined || (key === "duplicate_of" && !isMarkedDuplicate(metadata))) {
      continue;
    }
    delete metadata[key];
    changedFields.push(key);
  }
  for (const key of RESULT_KEYS) {
    if (returned?.results[key] === undefined) continue;
    metadata[key] = returned.results[key];
    changedFields.push(key);
  }
}
