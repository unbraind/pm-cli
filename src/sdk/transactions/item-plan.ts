/**
 * @module sdk/transactions/item-plan
 *
 * Step identity for item-batch transactions and the typed, versioned view of
 * the plan an item-batch journal retains (GH-1828). A consumer reads the
 * recorded rows, their order and their progress through this view instead of
 * interpreting adapter-owned recovery JSON or the syntax of step ids.
 */
import crypto from "node:crypto";
import { normalizePrefix } from "../../core/item/id.js";
import { stableStringify } from "../../core/shared/serialization.js";
import type { BulkItemMutation } from "../item-transaction.js";
import type { WorkspaceTransactionJournal } from "../workspace-transaction.js";

/** Characters a step id keeps from an item id; every other character becomes an underscore. */
function sanitizedTarget(mutation: BulkItemMutation): string {
  return mutation.id.replaceAll(/[^a-zA-Z0-9._-]/gu, "_");
}

/** The position-free part of a step id: operation, target and payload fingerprint. */
function stepIdentity(mutation: BulkItemMutation): string {
  const fingerprint = crypto
    .createHash("sha256")
    .update(stableStringify(mutation))
    .digest("hex")
    .slice(0, 12);
  return `${mutation.op}-${sanitizedTarget(mutation)}-${fingerprint}`;
}

/** Derive a journal-safe step id bound to position, target, and payload. */
export function deriveStepId(mutation: BulkItemMutation, index: number): string {
  return `${index + 1}-${stepIdentity(mutation)}`;
}

/** Derive the stable public outcome key without exposing journal internals. */
export function deriveOutcomeKey(mutation: BulkItemMutation, index: number): string {
  return `${index + 1}-${mutation.op}-${sanitizedTarget(mutation)}`;
}

/** Journaled progress of one recorded row in the journal's current attempt. */
export type ItemTransactionPlanRowState = "pending" | "started" | "completed";

/** One row of a retained item-batch plan, in recorded order. */
export interface ItemTransactionPlanRow {
  /** Zero-based position of the row in the recorded batch. */
  index: number;
  /** Coordinator step id the journal records for this row; compare it as an opaque string. */
  stepId: string;
  /** Key a committed result uses for this row's outcome. */
  outcomeKey: string;
  /** The row as the journal retains it. Recovery values are outside history redaction. */
  mutation: BulkItemMutation;
  /**
   * `completed` once the journal records the row's outcome, `started` once the
   * journal durably admitted the row for apply without recording an outcome
   * (the apply may not have run, so a caller cannot infer that it did),
   * otherwise `pending`. A compensated
   * or abandoned attempt reports every row pending, whether or not it ran: its
   * applied rows were rolled back, and a row that adopted an existing item left
   * that item as it was.
   */
  state: ItemTransactionPlanRowState;
}

/** Typed, versioned view of the plan an item-batch journal retains. */
export interface ItemTransactionPlan {
  /** Plan family; other journals carry their own adapter's recovery data. */
  kind: "item-mutations";
  /** Version of this view. A later version adds fields without changing these. */
  version: 1;
  /** Compensation policy the batch applies to created items. */
  createCompensation: "close" | "delete";
  /** What a create row does with an existing item that history does not tie to its step. */
  createConflict: "adopt" | "refuse";
  /**
   * The `id_prefix` the batch resolved its create ids under. Recovery locates
   * created items under it, and a resume under another prefix is refused.
   * Absent for journals recorded before the prefix was retained.
   */
  idPrefix?: string;
  /** Recorded rows in their journaled order. */
  rows: ItemTransactionPlanRow[];
}

/**
 * Comparison of a candidate batch with a retained plan's rows. `exact` and
 * `reordered` return the candidate's own rows in the recorded order;
 * `mismatch` names why they are not the recorded plan. A match compares rows
 * only: committing them still needs a journal that is not retired. An
 * unfinished journal resumes under its recorded controls and prefix; a
 * committed one replays under its recorded controls whatever the current
 * prefix, since it resolves no id; a compensated one starts a new attempt
 * under the controls and prefix the call supplies.
 */
export type ItemTransactionPlanMatch =
  | { kind: "exact"; mutations: BulkItemMutation[]; order: number[] }
  | { kind: "reordered"; mutations: BulkItemMutation[]; order: number[] }
  | { kind: "mismatch"; reason: "no_plan" | "different_rows" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Rows and controls an item-batch journal retains, before the rows are validated. */
export interface ItemRecoveryData extends Pick<ItemTransactionPlan, "createCompensation" | "createConflict" | "idPrefix"> {
  /** Recorded rows exactly as the journal holds them. */
  mutations: unknown[];
}

/**
 * Read an item-batch journal's retained rows and controls: the one reader for
 * both the typed plan and compensation recovery. A journal written before
 * createConflict existed ran under `adopt`; a legacy, foreign or malformed
 * record yields undefined.
 */
export function readItemRecoveryData(data: unknown): ItemRecoveryData | undefined {
  if (!isRecord(data) || data.kind !== "item-mutations-v1" || !Array.isArray(data.mutations)) return undefined;
  const { createCompensation } = data;
  // Only an absent field means a journal recorded before the control existed; an explicit null is malformed.
  const createConflict = Object.hasOwn(data, "createConflict") ? data.createConflict : "adopt";
  if ((createCompensation !== "close" && createCompensation !== "delete") || (createConflict !== "adopt" && createConflict !== "refuse")) return undefined;
  if (!Object.hasOwn(data, "idPrefix")) return { mutations: data.mutations, createCompensation, createConflict };
  const { idPrefix } = data;
  // The writer records the normalized prefix; any other spelling (an empty string normalizes to pm-) is damage.
  return typeof idPrefix === "string" && normalizePrefix(idPrefix) === idPrefix ? { mutations: data.mutations, createCompensation, createConflict, idPrefix } : undefined;
}

/**
 * Build the typed plan from a journal's retained recovery data. A legacy or
 * foreign journal, rows the batch validator refuses, or rows whose derived
 * step ids differ from the journaled ones yield no plan rather than a guess.
 */
export function parseItemTransactionPlan(
  journal: WorkspaceTransactionJournal,
  assertValidRows: (rows: readonly BulkItemMutation[]) => void,
): ItemTransactionPlan | undefined {
  const recorded = readItemRecoveryData(journal.recoveryData);
  if (recorded === undefined) return undefined;
  const { mutations: rows, ...controls } = recorded;
  let mutations: BulkItemMutation[];
  let stepIds: string[];
  // A damaged journal can retain rows its reader parses but a clone or the step id serializer cannot walk, such as
  // deeply nested arrays; the journal stays readable without a plan.
  try {
    mutations = structuredClone(rows) as unknown as BulkItemMutation[];
    assertValidRows(mutations);
    stepIds = mutations.map((mutation, index) => deriveStepId(mutation, index));
  } catch {
    return undefined;
  }
  // The typed rows promise an options object on every create and update row, and on any other row that carries one.
  if (mutations.some((mutation) => {
    const { options } = mutation as { options?: unknown };
    return mutation.op === "create" || mutation.op === "update" ? !isRecord(options) : options !== undefined && !isRecord(options);
  })) return undefined;
  if (stepIds.length !== journal.stepIds.length || stepIds.some((stepId, index) => stepId !== journal.stepIds[index])) return undefined;
  const rolledBack = journal.status === "compensated" || journal.status === "abandoned";
  const completed = new Set(rolledBack ? [] : journal.completedStepIds);
  const started = new Set(rolledBack ? [] : journal.startedStepIds);
  return {
    kind: "item-mutations",
    version: 1,
    ...controls,
    rows: mutations.map((mutation, index) => {
      const stepId = stepIds[index]!;
      const state: ItemTransactionPlanRowState = completed.has(stepId) ? "completed" : started.has(stepId) ? "started" : "pending";
      return { index, stepId, outcomeKey: deriveOutcomeKey(mutation, index), mutation, state };
    }),
  };
}

/**
 * Match validated candidate rows to a journal with a typed plan by operation,
 * target and payload, ignoring their order. They are judged against the
 * journal's recorded step ids, which the coordinator enforces, never against
 * the plan's rows, which are a view its reader can edit. `snapshots` are the
 * validated copies the coordinator would journal; `candidate` holds the
 * caller's own rows at the same indexes.
 */
export function matchPlanRows(
  status: { plan?: ItemTransactionPlan; journal: { stepIds: readonly string[] } } | undefined,
  snapshots: readonly BulkItemMutation[],
  candidate: readonly BulkItemMutation[],
): ItemTransactionPlanMatch {
  if (status?.plan === undefined) return { kind: "mismatch", reason: "no_plan" };
  const recorded = status.journal.stepIds;
  if (snapshots.length !== recorded.length) return { kind: "mismatch", reason: "different_rows" };
  // Each identity's candidate positions in occurrence order, consumed through a cursor: duplicate rows stay linear.
  const available = new Map<string, { indexes: number[]; next: number }>();
  for (const [index, snapshot] of snapshots.entries()) {
    const identity = stepIdentity(snapshot);
    const bucket = available.get(identity);
    if (bucket === undefined) available.set(identity, { indexes: [index], next: 0 });
    else bucket.indexes.push(index);
  }
  const order: number[] = [];
  // Each recorded step id is its position, then the position-free identity a candidate row derives.
  for (const stepId of recorded) {
    const bucket = available.get(stepId.slice(stepId.indexOf("-") + 1));
    const index = bucket?.indexes[bucket.next];
    if (bucket === undefined || index === undefined) return { kind: "mismatch", reason: "different_rows" };
    bucket.next += 1;
    order.push(index);
  }
  const mutations = order.map((index) => candidate[index]!);
  return { kind: order.every((index, position) => index === position) ? "exact" : "reordered", mutations, order };
}
