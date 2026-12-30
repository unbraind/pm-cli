/**
 * Shared projection helper for mutation command results.
 *
 * Mutation commands (create/update/close/append/update-many) return a result
 * envelope that carries a `changed_fields` string array. On create this array simply
 * re-lists every field the command just set, which the item echo above it already
 * shows, so for high-volume agent loops it is ~50% redundant payload. This helper
 * lets the CLI (`--no-changed-fields`) and the MCP agent path trim that array down
 * to a deterministic `changed_field_count` without losing mutation evidence.
 *
 * Compaction is deliberately scoped to the mutation envelope only:
 *   - the envelope's own top-level `changed_fields` (create/update/close/append), and
 *   - `rows[*].changed_fields` (update-many reports its delta per row).
 *   - recognized start/pause/close composition steps sharing the root item id.
 * It does NOT recurse into arbitrary nested objects, so unrelated payloads that
 * legitimately carry `changed_fields` (for example `pm history --diff` entries, or a
 * custom runtime metadata field) are left untouched.
 *
 * The helper is pure and side-effect free, reused by both the output layer and the
 * MCP server, and returns the original reference unchanged when nothing is compacted.
 */
import { unicodeSafePrefix } from "../shared/text-normalization.js";

/** Controls whether mutation output keeps full changed fields or compact counts. */
export type ChangedFieldsMode = "full" | "compact";

/** Documents the mutation projection options payload exchanged by command, SDK, and package integrations. */
export interface MutationProjectionOptions {
  /** Defaults to "full" (unchanged output). "compact" drops the array, keeping a count. */
  changedFields?: ChangedFieldsMode;
  /** Return the default agent envelope: id, status, changed-field count, and close reason. */
  compactEnvelope?: boolean;
  /** Return only id/status for single-item mutation envelopes. */
  idOnly?: boolean;
}

const CHANGED_FIELDS_KEY = "changed_fields";
const CHANGED_FIELD_COUNT_KEY = "changed_field_count";
const ROWS_KEY = "rows";
const UPDATE_MANY_MUTATION_MODES = new Set(["apply", "rollback"]);
const DELETE_OUTCOMES = new Set(["deleted", "would_delete"]);
const COMPACT_RECURRENCE_TEXT_LIMIT = 256;
const COMPOUND_MUTATION_STEPS: Readonly<Record<string, readonly string[]>> = {
  start_task: ["claim", "update"],
  pause_task: ["update", "release"],
  close_task: ["close", "release"],
};

/** Project only recognized lifecycle steps, retaining their order and final persisted status. */
function projectCompoundMutation(result: unknown, options: MutationProjectionOptions): unknown | null {
  if (!isPlainObject(result) || typeof result.action !== "string" || typeof result.id !== "string" || result.id.length === 0) return null;
  const steps = Object.hasOwn(COMPOUND_MUTATION_STEPS, result.action) ? COMPOUND_MUTATION_STEPS[result.action] : undefined;
  if (!steps || !steps.every((step) => {
    const value = result[step];
    return isPlainObject(value) && isPlainObject(value.item) && value.item.id === result.id && Array.isArray(value.changed_fields) && value.changed_fields.every((field) => typeof field === "string");
  })) return null;
  const final = result[steps.at(-1)!];
  const identity = projectIdOnlyResult(final);
  if (options.idOnly) return identity;
  if (!options.compactEnvelope && options.changedFields !== "compact") return null;
  return {
    ...result,
    ...(options.compactEnvelope ? {
      ...identity as Record<string, unknown>,
      changed_field_count: new Set(steps.flatMap((step) => (result[step] as Record<string, unknown>).changed_fields as string[])).size,
    } : {}),
    ...Object.fromEntries(steps.map((step) => [step, projectMutationResult(result[step], options)])),
  };
}

function truncateCompactRecurrenceText(value: unknown): unknown {
  if (
    typeof value !== "string" ||
    value.length <= COMPACT_RECURRENCE_TEXT_LIMIT
  ) {
    return value;
  }
  return `${unicodeSafePrefix(value, COMPACT_RECURRENCE_TEXT_LIMIT - 1)}…`;
}

function projectCompactRecurrence(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) return null;
  const recurrence = { ...value };
  recurrence.reason = truncateCompactRecurrenceText(recurrence.reason);
  if (isPlainObject(recurrence.previous_terminal)) {
    recurrence.previous_terminal = Object.fromEntries(
      Object.entries(recurrence.previous_terminal).map(([key, entry]) => [
        key,
        truncateCompactRecurrenceText(entry),
      ]),
    );
  }
  return recurrence;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

/** Replace a single envelope's own top-level `changed_fields` array with a count. */
function compactOwnChangedFields(
  envelope: Record<string, unknown>,
): Record<string, unknown> | null {
  const changedFields = envelope[CHANGED_FIELDS_KEY];
  if (!Array.isArray(changedFields)) {
    return null;
  }
  const projected: Record<string, unknown> =
    Object.getPrototypeOf(envelope) === null ? Object.create(null) : {};
  for (const [key, value] of Object.entries(envelope)) {
    if (key !== CHANGED_FIELDS_KEY) {
      projected[key] = value;
    }
  }
  projected[CHANGED_FIELD_COUNT_KEY] = changedFields.length;
  return projected;
}

function isMutationEnvelope(value: Record<string, unknown>): boolean {
  return "item" in value && Array.isArray(value[CHANGED_FIELDS_KEY]);
}

function isUpdateManyMutationEnvelope(value: Record<string, unknown>): boolean {
  return (
    typeof value.mode === "string" &&
    UPDATE_MANY_MUTATION_MODES.has(value.mode) &&
    Array.isArray(value[ROWS_KEY])
  );
}

function replaceRows(
  envelope: Record<string, unknown>,
  rows: unknown[],
): Record<string, unknown> {
  const projected: Record<string, unknown> =
    Object.getPrototypeOf(envelope) === null ? Object.create(null) : {};
  Object.assign(projected, envelope);
  projected[ROWS_KEY] = rows;
  return projected;
}

function projectIdOnlyResult(result: unknown): unknown | null {
  if (!isPlainObject(result)) {
    return null;
  }
  // Plan mutations wrap the mutated subject under "plan" instead of "item";
  // both shapes honor the root --id-only contract (id + status).
  const subject = isPlainObject(result.item)
    ? result.item
    : isPlainObject(result.plan)
      ? result.plan
      : null;
  if (subject === null) {
    return null;
  }
  const id = typeof subject.id === "string" ? subject.id : undefined;
  const status =
    typeof result.outcome === "string" && DELETE_OUTCOMES.has(result.outcome)
      ? result.outcome
      : typeof subject.status === "string"
        ? subject.status
        : undefined;
  if (!id) {
    return null;
  }
  return status
    ? {
        id,
        status,
        ...(typeof result.deleted === "boolean"
          ? { deleted: result.deleted }
          : {}),
      }
    : { id };
}

/** Project a recognized item mutation to identity and change counts while preserving warnings and executable recovery. */
function projectCompactMutationEnvelope(result: unknown, includeItem: boolean): unknown | null {
  if (!isPlainObject(result)) return null;
  if (
    isPlainObject(result.plan) &&
    isPlainObject(result.mutation_receipt) &&
    result.mutation_receipt.kind === "plan_mutation" &&
    result.mutation_receipt.id === result.plan.id &&
    result.mutation_receipt.action === result.action
  ) return result.mutation_receipt;
  if (!includeItem || !isPlainObject(result.item)) return null;
  if (typeof result.item.id !== "string") return null;
  const changedFields = result[CHANGED_FIELDS_KEY];
  if (!Array.isArray(changedFields)) return null;
  const compact: Record<string, unknown> = {
    id: result.item.id,
    ...(typeof result.outcome === "string" &&
    DELETE_OUTCOMES.has(result.outcome)
      ? { status: result.outcome }
      : typeof result.item.status === "string"
        ? { status: result.item.status }
        : {}),
    ...(typeof result.deleted === "boolean" ? { deleted: result.deleted } : {}),
    ...(typeof result.previous_status === "string"
      ? { previous_status: result.previous_status }
      : {}),
    changed_field_count: changedFields.length,
  };
  appendCompactMutationEvidence(result, result.item, compact);
  return compact;
}

/** Keep lifecycle context, warnings, recovery, and successful follow-up alongside the compact identity. */
function appendCompactMutationEvidence(result: Record<string, unknown>, item: Record<string, unknown>, compact: Record<string, unknown>): void {
  const closeReason = [result.close_reason, item.close_reason].find((reason) => typeof reason === "string");
  if (closeReason !== undefined) compact.close_reason = closeReason;
  const recurrence = projectCompactRecurrence(result.recurrence);
  if (recurrence !== null) compact.recurrence = recurrence;

  // A restore of the workspace history changes documents, no item: the count alone would not say which (GH-1944).
  for (const key of ["warnings", "workspace_documents"]) {
    const rows = result[key];
    if (Array.isArray(rows) && rows.length > 0) compact[key] = rows;
  }
  // A released claim is the receipt's account of whose ownership the transition removed (GH-1851).
  for (const key of ["recovery", "follow_up", "handoff", "completion", "start", "takeover", "released_claim"]) {
    if (isPlainObject(result[key])) compact[key] = result[key];
  }
  if (typeof result.claimed_by === "string" || typeof result.released_by === "string") {
    for (const key of ["claimed_by", "released_by", "previous_assignee", "forced", "skipped", "available", "attempts", "start_refused", "suggestions"]) {
      if (Object.hasOwn(result, key)) compact[key] = result[key];
    }
  }
}

function compactUpdateManyRows(envelope: Record<string, unknown>): {
  projected: Record<string, unknown>;
  changed: boolean;
} {
  const rows = isUpdateManyMutationEnvelope(envelope)
    ? envelope[ROWS_KEY]
    : undefined;
  if (!Array.isArray(rows)) {
    return { projected: envelope, changed: false };
  }
  let rowsChanged = false;
  const nextRows = rows.map((row) => {
    if (!isPlainObject(row)) {
      return row;
    }
    const compactedRow = compactOwnChangedFields(row);
    if (compactedRow) {
      rowsChanged = true;
      return compactedRow;
    }
    return row;
  });
  return rowsChanged
    ? { projected: replaceRows(envelope, nextRows), changed: true }
    : { projected: envelope, changed: false };
}

/** Returns a copy of a mutation result with the envelope `changed_fields` arrays replaced by `changed_field_count` when compact mode is requested. Inputs that are not a mutation envelope (or full mode) are returned unchanged (same reference). */
export function projectMutationResult(
  result: unknown,
  options: MutationProjectionOptions = {},
): unknown {
  const compound = projectCompoundMutation(result, options);
  if (compound !== null) return compound;
  if (options.idOnly === true) {
    const idOnly = projectIdOnlyResult(result);
    if (idOnly !== null) {
      return idOnly;
    }
  }

  if (options.compactEnvelope === true || options.changedFields === "compact") {
    const compact = projectCompactMutationEnvelope(result, options.compactEnvelope === true);
    if (compact !== null) return compact;
  }

  const mode = options.changedFields ?? "full";
  if (mode === "full" || !isPlainObject(result)) {
    return result;
  }

  let changed = false;
  let projected: Record<string, unknown> = result;

  const compactedTop = isMutationEnvelope(result)
    ? compactOwnChangedFields(result)
    : null;
  if (compactedTop !== null) {
    projected = compactedTop;
    changed = true;
  }

  const rowProjection = compactUpdateManyRows(projected);
  if (rowProjection.changed) {
    projected = rowProjection.projected;
    changed = true;
  }

  return changed ? projected : result;
}
