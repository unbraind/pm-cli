/**
 * @module sdk/workspace-transaction
 *
 * Coordinates crash-recoverable, compensating transactions across public SDK
 * mutation primitives without rewriting immutable item or relationship history.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendWorkspaceAuditEvent, getWorkspaceHistoryPath, WORKSPACE_HISTORY_ID } from "../core/history/workspace-history.js";
import { readHistoryEntries } from "./history-read.js";
import type { LockLease } from "../core/lock/lock.js";
import { resolvePmRoot } from "../core/store/paths.js";
import { nowIso } from "../core/shared/time.js";
import { EXIT_CODE } from "../core/shared/constants.js";
import { PmCliError } from "../core/shared/errors.js";
import { bindOptionalToReceiver } from "../core/shared/primitives.js";
import { acquireCoordinatorLease, DEFAULT_LOCK_TTL_SECONDS, DEFAULT_LOCK_WAIT_MS, journalPath, type JournalStepRecord, readStoredJournal, recordJournalStep, type StoredJournal, writeJournal } from "./transactions/journal-store.js";
import { runAsCoordinatorCompensation } from "../core/store/transaction-coordinator-scope.js";

/** Durable state reported by a transaction step inspection. */
export type WorkspaceTransactionStepState =
  | "pending"
  | "applied"
  | "compensated";

/** JSON-compatible values retained in the durable transaction journal. */
export type WorkspaceTransactionJsonValue =
  | null
  | boolean
  | number
  | string
  | WorkspaceTransactionJsonValue[]
  | { [key: string]: WorkspaceTransactionJsonValue };

/** Result returned by a step inspection during replay or recovery. */
export interface WorkspaceTransactionStepInspection {
  /** Current durable state of the step's domain mutation. */
  state: WorkspaceTransactionStepState;
  /** Reconstructed result when the mutation is already applied. */
  result?: WorkspaceTransactionJsonValue;
  /**
   * For a pending step, that an interrupted attempt left a part of its
   * mutation behind. The coordinator compensates that part before it applies
   * the step again, so nothing of it is applied twice.
   */
  partial?: boolean;
  /**
   * For a pending step, that its mutation is stored but not yet all that
   * follows from it. Applying the step again finishes it: the coordinator
   * undoes nothing first and keeps what the start captured. A rollback
   * compensates the step like an applied one.
   */
  unfinished?: boolean;
}

/** One idempotent forward mutation with an append-only compensation. */
export interface WorkspaceTransactionStep {
  /** Stable identifier unique within the transaction plan. */
  id: string;
  /**
   * Inspect durable domain state without mutating it. `recorded` is the result
   * the interrupted attempt journaled for this step, for facts that durable
   * state no longer shows. It is absent when that attempt recorded none, and
   * for every step after the first that is not applied yet. `captured` is what
   * `prepareCompensation()` returned when the step started, and absent before.
   */
  inspect(recorded?: WorkspaceTransactionJsonValue, captured?: WorkspaceTransactionJsonValue): Promise<WorkspaceTransactionStepInspection>;
  /** Capture journal-safe pre-mutation data required by compensation. A step that starts again gets what it captured the first time. */
  prepareCompensation?(captured?: WorkspaceTransactionJsonValue): Promise<WorkspaceTransactionJsonValue | undefined>;
  /** Opt in when compensation can reconcile partial apply effects still inspected as pending. */
  compensatePending?: boolean;
  /**
   * Apply the forward mutation, given what this start captured, and return a
   * journal-safe result, or store nothing. A mutation that finds out only on
   * its way what else it changes awaits `recapture(data)` before it does: the
   * data replaces durably what the start captured, so that a rollback knows it.
   */
  apply(captured?: WorkspaceTransactionJsonValue, recapture?: (data: WorkspaceTransactionJsonValue) => Promise<void>): Promise<WorkspaceTransactionJsonValue | undefined>;
  /** Idempotently reconcile this step's effects; opt-in adapters also handle pending partial apply failures. */
  compensate(data?: WorkspaceTransactionJsonValue): Promise<void>;
}

/** Observable transition points available to diagnostics and failure injection. */
export type WorkspaceTransactionTransition =
  | "prepared"
  | "step_applied"
  | "step_recorded"
  | "committing"
  | "committed"
  | "compensating"
  | "step_compensating"
  | "step_compensated"
  | "compensated";

/** Context emitted at each transaction transition. */
export interface WorkspaceTransactionTransitionContext {
  /** Stable transaction identifier. */
  transactionId: string;
  /** Current durable transaction attempt. */
  attempt: number;
  /** Transition reached; `step_applied` follows mutation and precedes journal recording. */
  transition: WorkspaceTransactionTransition;
  /** Step associated with a step-level transition. */
  stepId?: string;
}

/** Options accepted by the public workspace transaction coordinator. */
export interface CommitWorkspaceTransactionOptions {
  /** Tracker root that owns the journal and the lock that serializes transaction coordinators. */
  pmRoot: string;
  /** Stable idempotency key reused to recover an interrupted transaction. */
  transactionId: string;
  /** Attributable actor recorded in the durable journal. */
  author: string;
  /** Ordered idempotent mutations; compensations run in reverse order. */
  steps: readonly WorkspaceTransactionStep[];
  /** JSON plan retained for adapter-owned recovery; callers must not store secrets. */
  recoveryData?: WorkspaceTransactionJsonValue;
  /**
   * Adapter check of the recovery data an existing journal recorded. It runs
   * under the coordinator lock before this call resumes, compensates or
   * replays the journal; a compensated attempt starts afresh with this call's
   * recovery data and is not checked, and a retired journal (abandoned, or one
   * whose abandonment began, even while still compensating) refuses with
   * `transaction_abandoned` before the check runs. It receives a detached copy and the
   * journal's status (a `committed` journal only replays its stored results),
   * and may be async. Throw or reject to refuse controls that differ from the
   * recorded ones, which leaves the journal unchanged.
   */
  assertRecordedRecoveryData?(recorded: WorkspaceTransactionJsonValue | undefined, journal: { status: WorkspaceTransactionJournalStatus }): void | Promise<void>;
  /**
   * Lock lifetime in seconds; size this above the longest expected attempt. No
   * other coordinator takes the lock before it has passed, unless this process
   * is proven dead. An attempt that takes longer may lose the lock, and then
   * stops with `lock_lost` before its next journal write.
   */
  lockTtlSeconds?: number;
  /** Maximum time to wait for the transaction coordinator lock. */
  lockWaitMs?: number;
  /** Optional transition observer used by telemetry and deterministic crash tests. */
  onTransition?(
    context: WorkspaceTransactionTransitionContext,
  ): void | Promise<void>;
}

/** Successful durable transaction result. */
export interface WorkspaceTransactionCommitResult {
  /** Stable transaction identifier. */
  transactionId: string;
  /** Final durable state. */
  status: "committed";
  /** Whether an interrupted journal was resumed. */
  recovered: boolean;
  /** One result per ordered transaction step. */
  results: Record<string, WorkspaceTransactionJsonValue>;
}

/**
 * Interruption that leaves the journal resumable and skips the normal
 * in-process compensation path. Deterministic crash tests throw it from
 * `onTransition`, and a step throws it where a read fails that can succeed
 * when the same transaction runs again. Where a failed step had started the
 * compensation, it is one of the `errors` of the `AggregateError` instead.
 */
export class WorkspaceTransactionInterruptedError extends Error {
  /** Create one explicit crash-boundary interruption. */
  public constructor(message = "Workspace transaction interrupted") {
    super(message);
    this.name = "WorkspaceTransactionInterruptedError";
  }
}

/** Durable coordinator lifecycle, including explicitly retired identities. */
export type WorkspaceTransactionJournalStatus =
  | "applying"
  | "compensating"
  | "compensated"
  | "committed"
  | "abandoned";

/** Durable coordinator receipt; step lists describe journaled progress, not a fresh domain inspection. */
export interface WorkspaceTransactionJournal {
  /** Version 2 fences older coordinators once explicit retirement begins. */
  schemaVersion: 1 | 2;
  /** Stable transaction identity. */
  transactionId: string;
  /** Actor who prepared the attempt. */
  author: string;
  /** Last durable lifecycle state. */
  status: WorkspaceTransactionJournalStatus;
  /** One-based attempt number. */
  attempt: number;
  /** Initial preparation timestamp. */
  createdAt: string;
  /** Latest journal write timestamp. */
  updatedAt: string;
  /** Ordered payload-bound step identifiers. */
  stepIds: string[];
  /** Steps durably admitted before forward execution. */
  startedStepIds: string[];
  /** Steps recorded as applied. */
  completedStepIds: string[];
  /** Recorded results for completed steps. */
  results: Record<string, WorkspaceTransactionJsonValue>;
  /** Captured pre-write recovery receipts. */
  compensationData: Record<string, WorkspaceTransactionJsonValue>;
  /** Adapter-owned original plan, absent in legacy journals. */
  recoveryData?: WorkspaceTransactionJsonValue;
  /** Explicit retirement rationale and optional replacement identity. */
  abandonment?: { reason: string; author: string; supersededBy?: string };
}

const TRANSACTION_ID_PATTERN = /^[a-zA-Z0-9._-]+$/;

function requiredIdentifier(value: unknown, label: string): string {
  if (typeof value !== "string")
    throw new TypeError(`${label} must be a string`);
  const normalized = value.trim();
  if (!normalized || !TRANSACTION_ID_PATTERN.test(normalized))
    throw new TypeError(`${label} must match [a-zA-Z0-9._-]+`);
  return normalized;
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string")
    throw new TypeError(`${label} must be a string`);
  const normalized = value.trim();
  if (!normalized) throw new TypeError(`${label} must be non-empty`);
  return normalized;
}

/** Validate transaction identity before preview staging or acquiring any writer lock. */
export function validateWorkspaceTransactionIdentity(options: Pick<CommitWorkspaceTransactionOptions, "pmRoot" | "transactionId" | "author">): Pick<CommitWorkspaceTransactionOptions, "pmRoot" | "transactionId" | "author"> {
  const { pmRoot } = options;
  requiredText(pmRoot, "Transaction pmRoot");
  const transactionId = requiredIdentifier(options.transactionId, "Transaction id");
  return {
    // The journal and the lock belong to the tracker that the steps write to. A transaction that an earlier release began
    // beside that tracker, in the project folder the caller named, continues where its journal is.
    pmRoot: existsSync(journalPath(pmRoot, transactionId)) ? pmRoot : resolvePmRoot(process.cwd(), pmRoot),
    transactionId,
    author: requiredText(options.author, "Transaction author"),
  };
}

function positiveInteger(
  value: number | undefined,
  fallback: number,
  label: string,
) {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved <= 0)
    throw new TypeError(`${label} must be a positive integer`);
  return resolved;
}

/** Require attributable attempt metadata and a retirement receipt consistent with its schema version. */
function hasValidJournalMetadata(
  journal: Partial<WorkspaceTransactionJournal>,
): boolean {
  return (
    Number.isInteger(journal.attempt) &&
    typeof journal.author === "string" &&
    typeof journal.createdAt === "string" &&
    typeof journal.updatedAt === "string" &&
    hasValidAbandonment(journal)
  );
}

/** Retirement requests remain valid through interrupted compensation and fence forward replay. */
function hasValidAbandonment(journal: Partial<WorkspaceTransactionJournal>): boolean {
  const retirement = journal.abandonment;
  if (retirement === undefined) return journal.schemaVersion === 1 && journal.status !== "abandoned";
  if (journal.schemaVersion !== 2 || retirement === null || typeof retirement !== "object" || journal.status === "committed") return false;
  return typeof retirement.reason === "string" && retirement.reason.trim().length > 0 &&
    typeof retirement.author === "string" && retirement.author.trim().length > 0 &&
    (retirement.supersededBy === undefined || (typeof retirement.supersededBy === "string" && TRANSACTION_ID_PATTERN.test(retirement.supersededBy) && retirement.supersededBy !== journal.transactionId));
}

/**
 * A detached copy of parsed journal JSON, made without recursion: a damaged
 * journal can hold a value its reader parses but that structuredClone, which
 * recurses, cannot copy. Own `__proto__` keys stay data properties.
 */
function copyParsedJson<T>(value: T): T {
  const root: { value?: unknown } = {};
  const pending: Array<[Record<string, unknown>, Record<string, unknown>]> = [[{ value }, root]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [source, target] = next;
    for (const key of Object.keys(source)) {
      const child = source[key];
      const copy = typeof child === "object" && child !== null ? (Array.isArray(child) ? [] : {}) : child;
      Object.defineProperty(target, key, { value: copy, enumerable: true, writable: true, configurable: true });
      if (copy !== child) pending.push([child as Record<string, unknown>, copy as Record<string, unknown>]);
    }
  }
  return root.value as T;
}

function createResultMap(
  source?: Record<string, WorkspaceTransactionJsonValue>,
): Record<string, WorkspaceTransactionJsonValue> {
  return Object.assign(
    Object.create(null) as Record<string, WorkspaceTransactionJsonValue>,
    source,
  );
}

function cloneJournalValue(
  value: unknown,
  label: string,
): WorkspaceTransactionJsonValue {
  try {
    const serialized = JSON.stringify(value, (_key, nestedValue: unknown) => {
      if (typeof nestedValue === "number" && !Number.isFinite(nestedValue))
        throw new TypeError(`${label} contains a non-finite number`);
      if (
        nestedValue === undefined ||
        typeof nestedValue === "function" ||
        typeof nestedValue === "symbol"
      )
        throw new TypeError(`${label} contains a non-JSON value`);
      return nestedValue;
    }) as string;
    return JSON.parse(serialized) as WorkspaceTransactionJsonValue;
  } catch (error) {
    throw new TypeError(`${label} must be JSON serializable`, { cause: error });
  }
}

function cloneOptionalJournalValue(
  value: unknown,
  label: string,
): WorkspaceTransactionJsonValue | undefined {
  return value === undefined ? undefined : cloneJournalValue(value, label);
}

function setJournalEntry(
  target: Record<string, WorkspaceTransactionJsonValue>,
  stepId: string,
  value: unknown,
  label: string,
): void {
  const cloned = cloneOptionalJournalValue(value, label);
  if (cloned === undefined) delete target[stepId];
  else target[stepId] = cloned;
}

function isJournalMap(
  value: unknown,
): value is Record<string, WorkspaceTransactionJsonValue> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasUniqueKnownStepIds(
  value: unknown,
  stepIds: readonly string[],
): value is string[] {
  return (
    Array.isArray(value) &&
    new Set(value).size === value.length &&
    value.every(
      (stepId) => typeof stepId === "string" && stepIds.includes(stepId),
    )
  );
}

/** Reject progress receipts whose ownership sets disagree or whose terminal state retains active steps. */
function hasValidJournalLifecycle(
  journal: Partial<WorkspaceTransactionJournal>,
  stepIds: readonly string[],
): boolean {
  if (
    !hasUniqueKnownStepIds(journal.startedStepIds, stepIds) ||
    !hasUniqueKnownStepIds(journal.completedStepIds, stepIds) ||
    !isJournalMap(journal.results) ||
    !isJournalMap(journal.compensationData)
  )
    return false;
  const startedStepIds = journal.startedStepIds;
  const started = new Set(startedStepIds);
  const completedStepIds = journal.completedStepIds;
  const completed = new Set(completedStepIds);
  if (
    Object.keys(journal.compensationData).some(
      (stepId) => !started.has(stepId),
    ) ||
    Object.keys(journal.results).some((stepId) => !completed.has(stepId))
  )
    return false;
  if (journal.status === "committed")
    return stepIds.every((stepId) => completed.has(stepId));
  return (
    !["compensated", "abandoned"].includes(journal.status ?? "") ||
    (completed.size === 0 && started.size === 0)
  );
}

/** Refuse unreadable durable state without suggesting a new id that could duplicate work. */
function invalidJournal(transactionId: string, detail: string): PmCliError {
  return new PmCliError(
    `Workspace transaction ${transactionId} journal is invalid (${detail})`,
    EXIT_CODE.CONFLICT,
    {
      code: "transaction_journal_invalid",
      required: "A valid durable journal is required before transaction recovery can continue.",
      why: "Corrupt journal data cannot establish which steps applied or still require compensation.",
      nextSteps: [
        "Preserve the journal and inspect its integrity or restore a verified backup before retrying.",
        "Do not switch to a new transaction id to bypass an unreadable journal; previously applied work may remain.",
      ],
    },
  );
}

/** Refuse a different step plan while retaining the valid original journal. */
function journalPlanMismatch(transactionId: string): PmCliError {
  return new PmCliError(
    `Workspace transaction ${transactionId} journal does not match the supplied plan`,
    EXIT_CODE.CONFLICT,
    {
      code: "transaction_plan_mismatch",
      required: "Replay the original plan or safely abandon the interrupted transaction before replacing it.",
      why: "A journal records the plan it is resuming; applying a different plan under the same id could skip or duplicate steps.",
      nextSteps: [
        "Re-run with the original document to resume or replay it.",
        "For item batches use client.itemTransactions.status(transactionId), then client.itemTransactions.abandon(transactionId, { reason }) before committing a changed plan with a new transactionId.",
        "Run pm ops gc --scope transactions --dry-run to inspect retention; active and explicitly abandoned journals remain protected.",
      ],
    },
  );
}

/** One run of a coordinator: what its caller asked for, and the lease of the lock it runs under. */
interface CoordinatorRun extends CommitWorkspaceTransactionOptions {
  lease: LockLease;
}

/** Store the whole journal, only while this run still holds its lock. */
function storeJournal(run: Pick<CoordinatorRun, "pmRoot" | "lease">, journal: WorkspaceTransactionJournal): Promise<void> {
  return writeAsHolder(run.lease, journal, () => writeJournal(run.pmRoot, journal));
}

/** Record one step transition, only while this run still holds its lock. */
function storeStep(run: Pick<CoordinatorRun, "lease">, journal: WorkspaceTransactionJournal, record: JournalStepRecord): Promise<void> {
  return writeAsHolder(run.lease, journal, () => recordJournalStep(journal, record));
}

/**
 * Write to a journal only as the holder of the coordinator lock. A run whose
 * lease ended may find that another one continues the same journal, so it stops
 * here: it writes nothing more, and compensates nothing the other relies on
 * (pm-wisa26). The error is kept with its lease, because a step can run a
 * transaction of its own, whose lost lock is an ordinary failure of the step.
 */
async function writeAsHolder(lease: LockLease, { transactionId }: WorkspaceTransactionJournal, write: () => Promise<void>): Promise<void> {
  try {
    await lease.fence(write);
  } catch (error: unknown) {
    if (!(error instanceof PmCliError) || error.code !== "lock_lost") throw error;
    const reread = `Read the transaction with readWorkspaceTransaction(pmRoot, ${JSON.stringify(transactionId)}), or for an item batch client.itemTransactions.status(${JSON.stringify(transactionId)}).`;
    const stopped = new PmCliError(`Workspace transaction ${transactionId} stopped, because it no longer holds the coordinator lock. ${error.message}`, error.exitCode, {
      ...error.context,
      required: "Repeat the interrupted call under the same transaction id once the lock is free, a commit with the same plan and an abandonment with the same supersededBy: it continues where the journal stands. Pass a lockTtlSeconds above the longest expected attempt.",
      why: "The lease of this run ended before its work did, so another coordinator may have taken the journal over. Writing on would mix the progress of both.",
      nextSteps: [reread],
    });
    lostLeases.set(stopped, lease);
    throw stopped;
  }
}

/** The lease that ended, by the error that stopped its run. */
const lostLeases = new WeakMap<object, LockLease>();

/** Status reads omit a plan; retired ids reach their dedicated refusal and compensated attempts can be replanned. */
function matchesJournalSteps(journal: Partial<WorkspaceTransactionJournal>, recorded: readonly string[], requested: readonly string[] | undefined): boolean {
  return requested === undefined || journal.abandonment !== undefined || journal.status === "compensated" ||
    (recorded.length === requested.length && recorded.every((id, index) => id === requested[index]));
}

/** Validate stored integrity independently of the caller's requested replay plan. */
function parseJournal(
  stored: StoredJournal,
  transactionId: string,
  stepIds?: readonly string[],
): WorkspaceTransactionJournal {
  if (stored.damage !== undefined) throw invalidJournal(transactionId, stored.damage);
  const journal = stored.journal as Partial<WorkspaceTransactionJournal>;
  const identityMatches =
    (journal.schemaVersion === 1 || journal.schemaVersion === 2) && journal.transactionId === transactionId;
  if (!identityMatches) throw invalidJournal(transactionId, "schema version or transaction id does not match the journal file");
  const recordedStepIds = journal.stepIds;
  if (
    !Array.isArray(recordedStepIds) ||
    !hasUniqueKnownStepIds(recordedStepIds, recordedStepIds) ||
    !hasValidJournalLifecycle(journal, recordedStepIds) ||
    !hasValidJournalMetadata(journal) ||
    typeof journal.status !== "string" ||
    !["applying", "compensating", "compensated", "committed", "abandoned"].includes(journal.status)
  ) throw invalidJournal(transactionId, "invalid lifecycle, metadata, status or step ids");
  // A compensated attempt was rolled back step by step and holds nothing to
  // resume, so a re-planned document may start a fresh attempt under the same
  // id. Retired ids must instead reach the permanent retirement refusal,
  // regardless of the requested plan; all other attempts replay the exact plan.
  const stepsMatch = matchesJournalSteps(journal, recordedStepIds, stepIds);
  if (!stepsMatch) throw journalPlanMismatch(transactionId);
  return {
    ...(journal as WorkspaceTransactionJournal),
    results: createResultMap(journal.results),
    compensationData: createResultMap(journal.compensationData),
  };
}

/** Resume matching progress or start a fresh compensated attempt with a copied recovery plan. */
async function prepareJournalForApply(
  options: CoordinatorRun,
  transactionId: string,
  author: string,
  stepIds: string[],
  existing: WorkspaceTransactionJournal | undefined,
): Promise<{
  journal: WorkspaceTransactionJournal;
  recovered: boolean;
}> {
  let journal = existing;
  const recovered = journal !== undefined;
  if (journal?.status === "compensating")
    await compensateAppliedSteps(options, journal);
  if (journal === undefined || journal.status === "compensated") {
    const timestamp = nowIso();
    journal = {
      schemaVersion: 1,
      transactionId,
      author,
      status: "applying",
      attempt: (journal?.attempt ?? 0) + 1,
      createdAt: journal?.createdAt ?? timestamp,
      updatedAt: timestamp,
      stepIds,
      startedStepIds: [],
      completedStepIds: [],
      results: createResultMap(),
      compensationData: createResultMap(),
      ...(options.recoveryData === undefined ? {} : { recoveryData: cloneJournalValue(options.recoveryData, "Transaction recovery data") }),
    };
    await storeJournal(options, journal);
    await emitTransition(options, journal, "prepared");
  }
  return { journal, recovered };
}

async function applyPreparedTransaction(
  options: CoordinatorRun,
  journal: WorkspaceTransactionJournal,
  recovered: boolean,
): Promise<WorkspaceTransactionCommitResult> {
  try {
    await discoverAppliedSteps(journal, options.steps);
    await storeJournal(options, journal);
    const completed = new Set(journal.completedStepIds);
    const started = new Set(journal.startedStepIds);
    for (const step of options.steps) {
      if (completed.has(step.id)) continue;
      const inspection = await step.inspect(undefined, capturedData(journal, step));
      let result = cloneOptionalJournalValue(
        inspection.result,
        `Step ${step.id} result`,
      );
      if (inspection.state !== "applied") {
        if (inspection.partial === true) {
          await emitTransition(options, journal, "step_compensating", step.id);
          await compensateStep(options, journal, step);
        }
        // Until its start is stored the step owns nothing, so a failed record never leads to its compensation.
        // An unfinished step keeps what its start captured. That is stored again, because only a holder of the lock can.
        const captured = capturedData(journal, step);
        await captureForStep(options, journal, step, inspection.unfinished === true ? captured : await step.prepareCompensation?.(captured));
        started.add(step.id);
        journal.startedStepIds = options.steps
          .map((candidate) => candidate.id)
          .filter((stepId) => started.has(stepId));
        const appliedResult = await applyStep(options, journal, step);
        result = cloneOptionalJournalValue(
          appliedResult,
          `Step ${step.id} result`,
        );
      }
      await emitTransition(options, journal, "step_applied", step.id);
      completed.add(step.id);
      journal.completedStepIds = options.steps
        .map((candidate) => candidate.id)
        .filter((stepId) => completed.has(stepId));
      setJournalEntry(
        journal.results,
        step.id,
        result,
        `Step ${step.id} result`,
      );
      await storeStep(options, journal, { step: step.id, state: "completed", value: journal.results[step.id] });
      await emitTransition(options, journal, "step_recorded", step.id);
    }
    await emitTransition(options, journal, "committing");
    journal.status = "committed";
    await storeJournal(options, journal);
    await emitTransition(options, journal, "committed");
    return {
      transactionId: journal.transactionId,
      status: "committed",
      recovered,
      results: createResultMap(journal.results),
    };
  } catch (error) {
    if (
      error instanceof WorkspaceTransactionInterruptedError ||
      lostLeases.get(Object(error)) === options.lease ||
      journal.status === "committed"
    )
      throw error;
    try {
      await compensateAppliedSteps(options, journal);
    } catch (compensationError) {
      throw new AggregateError(
        [error, compensationError],
        `Workspace transaction failed and compensation failed: ${String(compensationError)}`,
        { cause: compensationError },
      );
    }
    throw error;
  }
}

/** Record that a step started, with what its compensation needs. Repeated while the step applies, it replaces that data. */
async function captureForStep(options: CoordinatorRun, journal: WorkspaceTransactionJournal, step: WorkspaceTransactionStep, data: unknown): Promise<void> {
  const label = `Step ${step.id} compensation data`;
  const value = cloneOptionalJournalValue(data, label);
  await storeStep(options, journal, { step: step.id, state: "started", value });
  setJournalEntry(journal.compensationData, step.id, value, label);
}

/** Apply a started step, which may capture more for its compensation until its mutation ends. */
async function applyStep(options: CoordinatorRun, journal: WorkspaceTransactionJournal, step: WorkspaceTransactionStep): Promise<WorkspaceTransactionJsonValue | undefined> {
  let isApplying = true;
  try {
    return await step.apply(capturedData(journal, step), async (data) => {
      if (!isApplying) throw new Error(`Step ${step.id} captured compensation data after its mutation ended`);
      await captureForStep(options, journal, step, data);
    });
  } finally {
    isApplying = false;
  }
}

async function loadJournal(
  pmRoot: string,
  transactionId: string,
  stepIds?: readonly string[],
): Promise<WorkspaceTransactionJournal | undefined> {
  const stored = await readStoredJournal(journalPath(pmRoot, transactionId));
  return stored === undefined ? undefined : parseJournal(stored, transactionId, stepIds);
}

async function emitTransition(
  options: CommitWorkspaceTransactionOptions,
  journal: WorkspaceTransactionJournal,
  transition: WorkspaceTransactionTransition,
  stepId?: string,
): Promise<void> {
  await options.onTransition?.({
    transactionId: journal.transactionId,
    attempt: journal.attempt,
    transition,
    ...(stepId === undefined ? {} : { stepId }),
  });
}

/** A copy of what a step captured when it started: a callback that changes it must not change what the rollback restores. */
function capturedData(journal: WorkspaceTransactionJournal, step: WorkspaceTransactionStep): WorkspaceTransactionJsonValue | undefined {
  return cloneOptionalJournalValue(journal.compensationData[step.id], `Step ${step.id} compensation data`);
}

/**
 * Undo one step with the data captured for it, unless this run has lost its
 * lock by now. Only the coordinator's own compensation may claim a rollback
 * exemption (pm-wb6ktl).
 */
async function compensateStep(options: CoordinatorRun, journal: WorkspaceTransactionJournal, step: WorkspaceTransactionStep): Promise<void> {
  await writeAsHolder(options.lease, journal, async () => {});
  return runAsCoordinatorCompensation(
    { pmRoot: options.pmRoot, transactionId: journal.transactionId, step },
    () => step.compensate(capturedData(journal, step)),
  );
}

/**
 * Take the leading steps that are applied already as done. Every step is
 * inspected, so one that cannot run refuses the plan before any step writes,
 * but a step after the first unfinished one is judged again when its turn
 * comes: the steps before it can still change what it finds.
 */
async function discoverAppliedSteps(
  journal: WorkspaceTransactionJournal,
  steps: readonly WorkspaceTransactionStep[],
): Promise<void> {
  const completed = new Set<string>();
  const results = createResultMap();
  let leading = true;
  for (const step of steps) {
    const inspection = await step.inspect(leading ? cloneOptionalJournalValue(journal.results[step.id], `Step ${step.id} result`) : undefined, capturedData(journal, step));
    leading &&= inspection.state === "applied";
    if (leading) {
      completed.add(step.id);
      setJournalEntry(
        results,
        step.id,
        inspection.result,
        `Step ${step.id} result`,
      );
    }
  }
  journal.results = results;
  journal.completedStepIds = steps
    .map((step) => step.id)
    .filter((stepId) => completed.has(stepId));
}

async function compensateAppliedSteps(
  options: CoordinatorRun,
  journal: WorkspaceTransactionJournal,
): Promise<void> {
  journal.status = "compensating";
  await storeJournal(options, journal);
  await emitTransition(options, journal, "compensating");
  const completed = new Set(journal.completedStepIds);
  const started = new Set(journal.startedStepIds);
  for (const step of [...options.steps].reverse()) {
    if (!started.has(step.id) && !completed.has(step.id)) continue;
    let shouldCompensate: boolean;
    try {
      const { state, unfinished } = await step.inspect(undefined, capturedData(journal, step));
      shouldCompensate = started.has(step.id) && (state === "applied" || (state === "pending" && (step.compensatePending === true || unfinished === true)));
    } catch {
      shouldCompensate = started.has(step.id);
    }
    if (shouldCompensate) {
      await emitTransition(options, journal, "step_compensating", step.id);
      await compensateStep(options, journal, step);
    }
    completed.delete(step.id);
    started.delete(step.id);
    journal.completedStepIds = options.steps
      .map((candidate) => candidate.id)
      .filter((stepId) => completed.has(stepId));
    journal.startedStepIds = options.steps
      .map((candidate) => candidate.id)
      .filter((stepId) => started.has(stepId));
    delete journal.results[step.id];
    delete journal.compensationData[step.id];
    await storeStep(options, journal, { step: step.id, state: "compensated" });
    await emitTransition(options, journal, "step_compensated", step.id);
  }
  journal.status = "compensated";
  await storeJournal(options, journal);
  await emitTransition(options, journal, "compensated");
}

/**
 * Commit an ordered set of idempotent SDK mutations under one workspace
 * transaction lock. The durable journal resumes interrupted forward work, while
 * ordinary failures append reverse-order compensations. This provides atomic
 * logical replay without deleting or rewriting immutable domain histories.
 *
 * Isolation (GH-1620): the lock serializes transaction coordinators only.
 * Ordinary SDK, CLI and MCP writers take per-item locks and do not wait for it,
 * so a peer can commit between a step's `inspect()` and `apply()`. A step that
 * decides from what it read must guard its write: take the decision data and
 * `item_hash` from one `get()` in `inspect()`, then run `apply()` inside
 * `withExpectedItemRevisions()`, which refuses with `item_revision_conflict`.
 * The coordinator invokes `compensate()` (including during recovery) without an
 * expected revision. Built-in item compensations detect intervening writes, but a
 * custom adapter must fence or reconcile its own compensation, or it can restore
 * a stale value over a peer's write.
 */
export async function commitWorkspaceTransaction(
  options: CommitWorkspaceTransactionOptions,
): Promise<WorkspaceTransactionCommitResult> {
  const { pmRoot, transactionId, author } = validateWorkspaceTransactionIdentity(options);
  const lockTtlSeconds = positiveInteger(
    options.lockTtlSeconds,
    DEFAULT_LOCK_TTL_SECONDS,
    "Transaction lock TTL",
  );
  const lockWaitMs = positiveInteger(
    options.lockWaitMs,
    DEFAULT_LOCK_WAIT_MS,
    "Transaction lock wait",
  );
  const steps = [...options.steps];
  if (steps.length === 0)
    throw new TypeError("Workspace transaction requires at least one step");
  const stepIds = steps.map((step) => {
    const stepId = requiredIdentifier(step.id, "Transaction step id");
    if (stepId !== step.id)
      throw new TypeError(
        "Transaction step id must not contain surrounding whitespace",
      );
    return stepId;
  });
  if (new Set(stepIds).size !== stepIds.length)
    throw new TypeError("Workspace transaction step ids must be unique");
  // Every declared option is read once, before the lock wait, and a callback stays bound to the caller's object, so a
  // getter is never read twice and a check or observer an adapter class declares as a method is kept.
  const { assertRecordedRecoveryData: recordedCheck, onTransition, recoveryData } = options;
  const assertRecordedRecoveryData = bindOptionalToReceiver(recordedCheck, options);
  const observer = bindOptionalToReceiver(onTransition, options);
  const stableOptions: Omit<CoordinatorRun, "lease"> = {
    pmRoot,
    transactionId,
    author,
    steps,
    lockTtlSeconds,
    lockWaitMs,
    ...(recoveryData === undefined ? {} : { recoveryData }),
    ...(observer === undefined ? {} : { onTransition: observer }),
  };

  const lease = await acquireCoordinatorLease(pmRoot, lockTtlSeconds, author, lockWaitMs);
  try {
    const run: CoordinatorRun = { ...stableOptions, lease };
    const existing = await loadJournal(pmRoot, transactionId, stepIds);
    if (existing?.status === "abandoned" || existing?.abandonment !== undefined) throw retiredTransaction(existing);
    // The adapter judges a detached copy, so a check cannot rewrite the plan the journal persists, and an async check is awaited.
    // The check captured for this call runs, even if the caller's options object changed while the call waited.
    if (existing !== undefined && existing.status !== "compensated") await assertRecordedRecoveryData?.(copyParsedJson(existing.recoveryData), { status: existing.status });
    const recovered = existing !== undefined;
    if (existing?.status === "committed")
      return {
        transactionId,
        status: "committed",
        recovered: true,
        results: createResultMap(existing.results),
      };
    const prepared = await prepareJournalForApply(
      run,
      transactionId,
      author,
      stepIds,
      existing,
    );
    return await applyPreparedTransaction(
      run,
      prepared.journal,
      recovered || prepared.recovered,
    );
  } finally {
    await lease.release();
  }
}

/** Explain a validated retirement fence, preserving the recorded replacement while retirement is incomplete. */
function retiredTransaction(journal: WorkspaceTransactionJournal): PmCliError {
  const pending = journal.status !== "abandoned";
  const supersededBy = journal.abandonment!.supersededBy;
  const retry = supersededBy === undefined
    ? `Retry abandonment without supersededBy to finish retirement of ${JSON.stringify(journal.transactionId)}.`
    : `Retry abandonment with supersededBy ${JSON.stringify(supersededBy)} to finish retirement of ${JSON.stringify(journal.transactionId)}.`;
  return new PmCliError(pending ? `Transaction ${journal.transactionId} retirement is incomplete` : `Transaction ${journal.transactionId} has been abandoned`, EXIT_CODE.CONFLICT, {
    code: "transaction_abandoned", required: pending ? retry : "Use a new transactionId for the replacement plan.",
    why: pending ? "Forward replay is fenced, but the recorded retirement has not finished. Preserve its replacement identity." : "An explicitly retired transaction identity cannot be resumed.",
    ...(pending ? { retirement: { state: "pending", superseded_by: supersededBy ?? null }, nextSteps: [retry] } : {}),
  });
}

/** Read an atomically published journal without changing tracker state; undefined means no retained receipt. */
export async function readWorkspaceTransaction(pmRoot: string, transactionId: string): Promise<WorkspaceTransactionJournal | undefined> {
  const identity = validateWorkspaceTransactionIdentity({ pmRoot, transactionId, author: "reader" });
  return loadJournal(identity.pmRoot, identity.transactionId);
}

/** SHA-256 identity of the ordered, payload-bound step identifiers. */
export function workspaceTransactionPlanDigest(journal: Pick<WorkspaceTransactionJournal, "stepIds">): string {
  return createHash("sha256").update(JSON.stringify(journal.stepIds)).digest("hex");
}

/** Explicit recovery request; the adapter reconstructs compensation from the retained original plan under the coordinator lock. */
export interface AbandonWorkspaceTransactionOptions extends Omit<CommitWorkspaceTransactionOptions, "steps" | "recoveryData" | "assertRecordedRecoveryData"> {
  /** Required human-readable recovery rationale. */
  reason: string;
  /** Optional fresh identity chosen by the caller for its replacement plan; this does not reserve it. */
  supersededBy?: string;
  /** Rebuild original steps without applying forward mutations. */
  resolveSteps(journal: WorkspaceTransactionJournal): readonly WorkspaceTransactionStep[];
}

/** Compensate interrupted owned effects and permanently retire the id; committed work is never undone. */
export async function abandonWorkspaceTransaction(options: AbandonWorkspaceTransactionOptions): Promise<WorkspaceTransactionJournal> {
  const identity = validateWorkspaceTransactionIdentity(options);
  const reason = requiredText(options.reason, "Abandonment reason");
  const supersededBy = options.supersededBy === undefined ? undefined : requiredIdentifier(options.supersededBy, "Replacement transaction id");
  if (supersededBy === identity.transactionId) throw new TypeError("Replacement transaction id must differ from the abandoned id");
  const lockTtlSeconds = positiveInteger(options.lockTtlSeconds, DEFAULT_LOCK_TTL_SECONDS, "Transaction lock TTL");
  const lockWaitMs = positiveInteger(options.lockWaitMs, DEFAULT_LOCK_WAIT_MS, "Transaction lock wait");
  const lease = await acquireCoordinatorLease(identity.pmRoot, lockTtlSeconds, identity.author, lockWaitMs);
  try {
    const journal = await loadJournal(identity.pmRoot, identity.transactionId);
    if (journal === undefined) throw new PmCliError(`Transaction ${identity.transactionId} was not found`, EXIT_CODE.NOT_FOUND);
    if (journal.status === "committed") throw new PmCliError(`Transaction ${identity.transactionId} is committed and cannot be abandoned`, EXIT_CODE.CONFLICT, { code: "transaction_committed", required: "Plan a separate explicit corrective mutation.", why: "Recovery cannot silently undo committed work." });
    if (journal.abandonment !== undefined && journal.abandonment.supersededBy !== supersededBy) throw retiredTransaction(journal);
    if (journal.status === "abandoned") return journal;
    const steps = options.resolveSteps(copyParsedJson(journal));
    if (JSON.stringify(steps.map(step => step.id)) !== JSON.stringify(journal.stepIds)) throw journalPlanMismatch(identity.transactionId);
    if (journal.abandonment === undefined) {
      if (supersededBy !== undefined && await loadJournal(identity.pmRoot, supersededBy) !== undefined) throw new PmCliError(`Replacement transaction ${supersededBy} already exists`, EXIT_CODE.CONFLICT);
      journal.schemaVersion = 2;
      journal.abandonment = { reason, author: identity.author, ...(supersededBy === undefined ? {} : { supersededBy }) };
      await storeJournal({ ...identity, lease }, journal);
    }
    if (journal.status !== "compensated") await compensateAppliedSteps({ ...options, ...identity, steps, lease }, journal);
    await auditTransactionAbandonment(journal, identity.pmRoot, lockTtlSeconds, lockWaitMs);
    journal.status = "abandoned";
    await storeJournal({ ...identity, lease }, journal);
    return journal;
  } finally {
    await lease.release();
  }
}

/** Record one retirement per attempt even if the final journal write was interrupted after the audit append. */
async function auditTransactionAbandonment(journal: WorkspaceTransactionJournal, pmRoot: string, lockTtlSeconds: number, lockWaitMs: number): Promise<void> {
  const planDigest = workspaceTransactionPlanDigest(journal);
  const history = await readHistoryEntries(getWorkspaceHistoryPath(pmRoot), WORKSPACE_HISTORY_ID);
  if (history.some(entry => entry.op === "transaction_abandon" && entry.context?.transaction_id === journal.transactionId && entry.context?.attempt === journal.attempt && entry.context?.plan_digest === planDigest)) return;
  const abandonment = journal.abandonment!;
  await appendWorkspaceAuditEvent({ pmRoot, author: abandonment.author, lockTtlSeconds, lockWaitMs, op: "transaction_abandon", message: abandonment.reason, context: { transaction_id: journal.transactionId, attempt: journal.attempt, plan_digest: planDigest, ...(abandonment.supersededBy === undefined ? {} : { superseded_by: abandonment.supersededBy }) } });
}
