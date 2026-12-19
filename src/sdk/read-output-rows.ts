/**
 * @module sdk/read-output-rows
 *
 * Resolves and transforms the row collections declared by universal read
 * envelopes, including dot-delimited nested paths used by graph projections.
 */
import { PM_READ_ROW_JQ_SELECTOR } from "./output-projection.js";

/** One declared array or object-map row collection in a read envelope. */
export interface PmReadOutputRowCollection {
  /** Dot-delimited path published by the envelope row contract. */
  path: string;
  /** Array rows or a keyed row map stored at {@link path}. */
  value: unknown[] | Record<string, unknown>;
}

const BUDGET_METADATA_ROOT_KEYS = new Set([
  "applied_bound",
  "completeness",
  "budget_retention_policy",
  "continuation_contract",
  "continuation_kind",
  "continuation_path",
  "filters",
  "omission_receipt",
  "output_budget_truncation",
  "projection",
  "read_output",
  "read_session",
  "row_contract",
  "sorting",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Read one dot-delimited path without treating missing segments as rows. */
function valueAtPath(
  result: Record<string, unknown>,
  rowPath: string,
): unknown {
  let value: unknown = result;
  for (const segment of rowPath.split(".")) {
    if (Array.isArray(value)) {
      if (!/^\d+$/u.test(segment)) return undefined;
      value = value[Number(segment)];
    } else {
      if (!isRecord(value)) return undefined;
      value = value[segment];
    }
  }
  return value;
}

/**
 * Reconcile an envelope's row contract with the collections the envelope still
 * carries after a projection (pm-obaoqg). A declared path that no longer
 * resolves to an array or object map leaves `row_keys` and
 * `continuation_row_keys`; a contract left with no collection declares
 * `row_kind: "none"`, an empty `row_keys` and no `jq_selector`, as a read
 * without rows does. A declared continuation set stays declared even when
 * empty, because an absent one falls back to `row_keys`. When the primary
 * paths change, the selector becomes the canonical one that reads
 * `row_keys`, so a custom selector never dereferences a removed collection.
 * Key order is kept, and a contract whose every declared path still resolves
 * is returned untouched with its envelope. Given the envelope `before` a step
 * that only removes rows (an amount bound), only the paths that step removed
 * leave (a continuation path whose owning row was cut); a declared path the
 * envelope never carried stays declared as it was (CodeRabbit review of PR
 * #1815).
 */
export function reconcileReadRowContract(result: Record<string, unknown>, before?: Record<string, unknown>): Record<string, unknown> {
  const contract = result.row_contract;
  if (!isRecord(contract) || !Array.isArray(contract.row_keys)) return result;
  const present = (key: unknown): key is string =>
    isDeliveredRowCollection(result, key) || (before !== undefined && typeof key === "string" && !isDeliveredRowCollection(before, key));
  const rowKeys = contract.row_keys.filter(present);
  const declaredContinuation = Array.isArray(contract.continuation_row_keys) ? contract.continuation_row_keys : [];
  const continuation = declaredContinuation.filter(present);
  const rowsChanged = rowKeys.length !== contract.row_keys.length;
  if (!rowsChanged && continuation.length === declaredContinuation.length) return result;
  const reconciled: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(contract)) {
    const entry = reconciledRowContractEntry(key, value, rowKeys, continuation, rowsChanged);
    if (entry !== undefined) reconciled[key] = entry;
  }
  return { ...result, row_contract: reconciled };
}

/** Whether a declared row path still resolves to an array or object-map collection in the envelope. */
function isDeliveredRowCollection(result: Record<string, unknown>, key: unknown): key is string {
  if (typeof key !== "string") return false;
  const value = valueAtPath(result, key);
  return Array.isArray(value) || isRecord(value);
}

/**
 * The selector a reconciled contract gets in place of its own. The canonical
 * selector reads each path with `getpath` over string segments, which every
 * native declaration satisfies. A kept path with a numeric segment (an array
 * index a carried contract may declare, `checks.0.details.rows`) instead gets
 * a selector that walks it as {@link valueAtPath} does: a numeric segment
 * indexes an array, any segment keys an object (a numeric map key included),
 * and a path that reaches no collection selects nothing (CodeRabbit review of
 * PR #1815).
 */
const PATH_WALKING_ROW_JQ_SELECTOR =
  '.row_contract.row_keys[] as $key | reduce ($key | split("."))[] as $segment (.; if type == "array" and ($segment | test("^[0-9]+$")) then .[$segment | tonumber] elif type == "object" then .[$segment] else null end) | if type == "array" then .[] else if type == "object" then to_entries[] else empty end end';

/** The selector for the kept primary paths of a reconciled contract. */
function reconciledRowSelector(rowKeys: readonly string[]): string {
  return rowKeys.some((key) => key.split(".").some((segment) => /^\d+$/u.test(segment))) ? PATH_WALKING_ROW_JQ_SELECTOR : PM_READ_ROW_JQ_SELECTOR;
}

/** One row-contract entry after reconciliation; `undefined` drops it (a selector without rows). */
function reconciledRowContractEntry(
  key: string,
  value: unknown,
  rowKeys: readonly string[],
  continuation: readonly string[],
  rowsChanged: boolean,
): unknown {
  switch (key) {
    case "row_kind":
      return rowKeys.length > 0 ? "collection" : "none";
    case "row_keys":
      return rowKeys;
    case "continuation_row_keys":
      return continuation;
    case "jq_selector":
      return rowKeys.length === 0 ? undefined : rowsChanged ? reconciledRowSelector(rowKeys) : value;
    default:
      return value;
  }
}

/**
 * Each owner a batch of row-path replacements cloned, mapped to the payload
 * object it copied. A clone holds only the owner's own enumerable fields, so a
 * segment it lacks, an inherited one or a class accessor included, is read
 * from that object, on which its accessor runs (CodeRabbit review, Codex
 * review round 21 of PR #1869). The map lives only as long as its batch, so a
 * returned page never keeps the rows it dropped alive (CodeRabbit and Greptile
 * reviews of PR #1869), and holds its clones weakly, so the envelopes a batch
 * supersedes are released as it goes (Codex review round 26).
 */
type RowPathCloneSources = WeakMap<object, Record<string, unknown>>;

/** A record's field as the page held it before any cut: a host copy lacking it reads it from the object it copied. */
function readOwnerField(record: Record<string, unknown>, segment: string, rowPathCloneSources: RowPathCloneSources): unknown {
  const source = rowPathCloneSources.get(record) ?? record;
  return record !== source && !Object.hasOwn(record, segment) ? source[segment] : record[segment];
}

/**
 * Clone the owners along one row path and replace only its terminal value.
 * `copiedOwners` collects every owner object the walk replaced with a copy.
 */
function replaceValueAtPath(
  result: Record<string, unknown>,
  rowPath: string,
  replacement: unknown,
  rowPathCloneSources: RowPathCloneSources = new WeakMap(),
  copiedOwners?: WeakSet<object>,
): Record<string, unknown> {
  const segments = rowPath.split(".");
  const replace = (value: unknown, offset: number): unknown => {
    if (offset === segments.length) return replacement;
    const segment = segments[offset]!;
    // A collection declared under a row that is no longer there has nothing to
    // replace. A cut never removes one first, since cuts run deepest first, but
    // a row transform may shorten an owner's array (PR #1869 review round 8).
    if (Array.isArray(value)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= value.length) return value;
      const cloned = [...value];
      copiedOwners?.add(value);
      cloned[index] = replace(value[index], offset + 1);
      return cloned;
    }
    // A transform may have made an owner row a primitive: nothing is below it.
    if (typeof value !== "object" || value === null) return value;
    const record = value as Record<string, unknown>;
    let next = replacement;
    // The terminal is written unread, as main writes it, even where a parent
    // projection removed it (Codex review round 23 of PR #1869). An owner is
    // read as the collection lookup reads, so a proxy's own `get` answers
    // (round 22); one that reads as nothing, which a row transform may leave,
    // has nothing below it.
    if (offset + 1 < segments.length) {
      const owner = readOwnerField(record, segment, rowPathCloneSources);
      if (owner === undefined) return value;
      next = replace(owner, offset + 1);
    }
    const clone = { ...record, [segment]: next };
    copiedOwners?.add(record);
    rowPathCloneSources.set(clone, rowPathCloneSources.get(record) ?? record);
    return clone;
  };
  return replace(result, 0) as Record<string, unknown>;
}

/** Replace one declared row collection with a suffix beginning at an offset. */
export function sliceReadOutputRowCollection(
  result: Record<string, unknown>,
  rowPath: string,
  offset: number,
  end?: number,
): Record<string, unknown> {
  const collection = readOutputContinuationRowCollections(result).find(
    (entry) => entry.path === rowPath,
  );
  if (!collection) return result;
  const replacement = Array.isArray(collection.value)
    ? collection.value.slice(offset, end)
    : Object.fromEntries(Object.entries(collection.value).slice(offset, end));
  const sliced = replaceValueAtPath(result, rowPath, replacement);
  // A files lookup page counts the matches it delivers. The cursor names the sliced row path, so the recount
  // follows that identity and survives an include projection that dropped paths (Greptile, Codex round 5).
  if (rowPath === "matches" && typeof sliced.count === "number" && Array.isArray(replacement)) sliced.count = replacement.length;
  if (isRecord(sliced.summary) && isRecord(sliced.summary.focus_row_states) && typeof sliced.summary.focus_row_states[rowPath] === "string") {
    sliced.summary = { ...sliced.summary, focus_row_states: { ...sliced.summary.focus_row_states, [rowPath]: sliced.summary.focus_row_states[rowPath].slice(offset, end) } };
  }
  refreshReadOutputDeliveredCounts(sliced);
  return sliced;
}

/** Resolve declared row paths, falling back to top-level array properties. */
export function readOutputRowPaths(result: Record<string, unknown>): string[] {
  const contract = result.row_contract;
  if (isRecord(contract) && Array.isArray(contract.row_keys)) {
    return contract.row_keys.filter(
      (entry): entry is string =>
        typeof entry === "string" && entry.trim().length > 0,
    );
  }
  return Object.entries(result)
    .filter(([, value]) => Array.isArray(value))
    .map(([key]) => key);
}

/** Resolve collections that may be resumed independently from primary result rows. */
export function readOutputContinuationRowPaths(
  result: Record<string, unknown>,
): string[] {
  const contract = result.row_contract;
  if (isRecord(contract) && Array.isArray(contract.continuation_row_keys)) {
    return contract.continuation_row_keys.filter(
      (entry): entry is string =>
        typeof entry === "string" && entry.trim().length > 0,
    );
  }
  return readOutputRowPaths(result);
}

/** Resolve every declared row path that currently contains iterable rows. */
export function readOutputRowCollections(
  result: Record<string, unknown>,
): PmReadOutputRowCollection[] {
  return readOutputRowPaths(result).flatMap((rowPath) => {
    const value = valueAtPath(result, rowPath);
    return Array.isArray(value) || isRecord(value)
      ? [{ path: rowPath, value }]
      : [];
  });
}

/** Resolve every declared continuation path that currently contains iterable rows. */
export function readOutputContinuationRowCollections(
  result: Record<string, unknown>,
): PmReadOutputRowCollection[] {
  return readOutputContinuationRowPaths(result).flatMap((rowPath) => {
    const value = valueAtPath(result, rowPath);
    return Array.isArray(value) || isRecord(value)
      ? [{ path: rowPath, value }]
      : [];
  });
}

/**
 * Discover every collection the token-budget degradation ladder may reduce.
 *
 * Ordinary field and amount projections stay bound to declared row paths (or
 * top-level array fallbacks), because a nested tag list is not an independent
 * result row. Budget degradation has a different obligation: it must exhaust
 * nested content collections before omitting the whole useful result. This
 * census therefore adds nested arrays while excluding receipt/envelope metadata
 * whose mutation would make the disclosure itself incomplete.
 */
export function readOutputBudgetCollections(
  result: Record<string, unknown>,
): PmReadOutputRowCollection[] {
  const collections = readOutputRowCollections(result);
  const declaredPaths = new Set(
    collections.map((collection) => collection.path),
  );
  const visit = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      if (!declaredPaths.has(path)) {
        collections.push({ path, value });
      }
      value.forEach((entry, index) => visit(entry, `${path}.${index}`));
      return;
    }
    if (!isRecord(value)) return;
    for (const [key, entry] of Object.entries(value)) {
      if (path.length === 0 && BUDGET_METADATA_ROOT_KEYS.has(key)) continue;
      visit(entry, path.length === 0 ? key : `${path}.${key}`);
    }
  };
  visit(result, "");
  return collections;
}

/** Count array entries and object-map values across declared row collections. */
export function countReadOutputRows(result: Record<string, unknown>): number {
  return readOutputRowCollections(result).reduce(
    (total, collection) =>
      total +
      (Array.isArray(collection.value)
        ? collection.value.length
        : Object.keys(collection.value).length),
    0,
  );
}

/**
 * Transform every declared row while preserving collection keys and cloning
 * only the owner objects along paths that changed.
 */
export function mapReadOutputRows(
  result: Record<string, unknown>,
  transform: (row: unknown, path: string, index: number) => unknown,
): Record<string, unknown> {
  let projected = result;
  const sources: RowPathCloneSources = new WeakMap();
  for (const collection of readOutputRowCollections(projected)) {
    const replacement = Array.isArray(collection.value)
      ? collection.value.map((row, index) =>
          transform(row, collection.path, index),
        )
      : Object.fromEntries(
          Object.entries(collection.value).map(([key, row], index) => [
            key,
            transform(row, collection.path, index),
          ]),
        );
    projected = replaceValueAtPath(projected, collection.path, replacement, sources);
  }
  return projected;
}

/**
 * Bound every declared row collection independently and report truncation.
 * A path named by `retainsTail` keeps its newest (last) rows instead of its
 * first rows, matching the producer's own latest-N `--limit`.
 *
 * Collections are cut deepest first. A nested declaration names its owner by
 * position, so its cut writes through that owner before any cut of the owner's
 * collection moves or drops it, and the owner's cut then keeps the nested cut
 * rather than the declared rows (CodeRabbit review of PR #1869). Whether a
 * deeper cut touched a collection is decided by identity: the cut copied the
 * collection's declared object. Such a collection is read from the page as cut
 * so far, its owners resolved as the cut resolves them (an array owner by
 * numeric index), so a nested cut is kept whichever spelling (`0` or `00`) a
 * declaration gives its owner's index (Codex review round 44). Any other
 * collection is its declared value, read once (round 30).
 */
export function boundReadOutputRows(
  result: Record<string, unknown>,
  amount: number,
  retainsTail: (path: string) => boolean = () => false,
): { result: Record<string, unknown>; truncated: boolean } {
  let projected = result;
  let truncated = false;
  const sources: RowPathCloneSources = new WeakMap();
  const copiedOwners = new WeakSet<object>();
  const depth = (path: string): number => path.split(".").length;
  const collections = readOutputRowCollections(projected).sort((left, right) => depth(right.path) - depth(left.path));
  for (const collection of collections) {
    const value = copiedOwners.has(collection.value) ? readCutCollection(projected, collection.path, sources) : collection.value;
    const entries = Array.isArray(value) ? value : Object.entries(value);
    if (entries.length <= amount) continue;
    truncated = true;
    const start = retainsTail(collection.path) ? entries.length - amount : 0;
    const kept = entries.slice(start, start + amount);
    const replacement = Array.isArray(value) ? kept : Object.fromEntries(kept as [string, unknown][]);
    projected = replaceValueAtPath(projected, collection.path, replacement, sources, copiedOwners);
  }
  return { result: projected, truncated };
}

/** A collection a deeper cut copied, as the page cut so far holds it, read along its owners as `replaceValueAtPath` reads them. */
function readCutCollection(page: Record<string, unknown>, path: string, sources: RowPathCloneSources): unknown[] | Record<string, unknown> {
  let value: unknown = page;
  for (const segment of path.split(".")) {
    value = Array.isArray(value) ? value[Number(segment)] : readOwnerField(value as Record<string, unknown>, segment, sources);
  }
  return value as unknown[] | Record<string, unknown>;
}

const FOCUS_KEYS = ["high_level", "low_level", "blocked_fallback"];

/** Encode producer role and blocker state without expanding projected item rows. */
function focusRowState(row: Record<string, unknown>): string {
  const state = row.status === "in_progress" ? "i" : "o";
  return row.blocked === true ? state.toUpperCase() : state;
}

/** Retain compact producer classifications across serialized projection boundaries. */
export function rememberReadOutputFocusRows(result: Record<string, unknown>, rows: readonly Record<string, unknown>[]): void {
  if (!isRecord(result.summary) || !isRecord(result.summary.returned_focus)) return;
  const byId = new Map(rows.map((row) => [row.id, row]));
  result.summary = { ...result.summary, focus_row_states: Object.fromEntries(FOCUS_KEYS.map((key) => [key,
    Array.isArray(result[key]) ? result[key].filter(isRecord).map((row) => focusRowState(byId.get(row.id) ?? row)).join("") : "",
  ])) };
}

/** Reject corrupt semantic receipts rather than inferring lost classifications. */
function validatedFocusStates(value: unknown, rows: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length !== rows || !/^[iIoO]*$/u.test(value)) {
    throw new TypeError("Context focus classification receipt must contain one i/I/o/O code per delivered record");
  }
  return value;
}

/** Resolve a delivered focus section from its authoritative pre-shaping rows. */
function deliveredFocusSectionStates(
  result: Record<string, unknown>, source: Record<string, unknown>, key: string,
  sourceStates: Record<string, unknown>,
): { states: string; needsStates: boolean } {
  const original = Array.isArray(source[key]) ? source[key].filter(isRecord) : [];
  const originalStates = validatedFocusStates(sourceStates[key], original.length) ?? original.map(focusRowState).join("");
  const byId = new Map<unknown, string | undefined>(original.flatMap((row, index) => row.id === undefined ? [] : [[row.id, originalStates[index]] as const]));
  const delivered = Array.isArray(result[key]) ? result[key].filter(isRecord) : [];
  let needsStates = false;
  const states = delivered.map((row, index) => {
    const state = byId.get(row.id) ?? (row.id === undefined ? originalStates[index] : undefined) ?? focusRowState(row);
    if (state !== focusRowState(row)) needsStates = true;
    return state;
  }).join("");
  return { states, needsStates };
}

/** Restore producer aggregates or count delivered items independently of auxiliary rows. */
function refreshItemCount(result: Record<string, unknown>, source: Record<string, unknown>): void {
  if (typeof result.count !== "number") return;
  if (result.count_only === true || source.count_only === true) {
    if (typeof source.count === "number") result.count = source.count;
  } else if (Array.isArray(result.items)) {
    result.count = result.items.length;
  }
}

/** Refresh delivered counters, preserving full-match totals and hidden classifications. */
export function refreshReadOutputDeliveredCounts(
  result: Record<string, unknown>,
  source: Record<string, unknown> = result,
): void {
  refreshItemCount(result, source);
  if (!isRecord(result.summary) || !isRecord(result.summary.returned_focus)) return;
  const summary = { ...result.summary };
  const sourceStates = isRecord(source.summary) && isRecord(source.summary.focus_row_states) ? source.summary.focus_row_states : {};
  const sections = FOCUS_KEYS.map((key) => ({ key, ...deliveredFocusSectionStates(result, source, key, sourceStates) }));
  const states = Object.fromEntries(sections.map(({ key, states }) => [key, states]));
  const needsStates = sections.some((section) => section.needsStates);
  const deliveredStates = Object.values(states).join("");
  if (typeof summary.high_level === "number") summary.high_level = Array.isArray(result.high_level) ? result.high_level.length : 0;
  if (typeof summary.low_level === "number") summary.low_level = Array.isArray(result.low_level) ? result.low_level.length : 0;
  summary.returned_focus = {
    active_items: deliveredStates.length,
    in_progress: [...deliveredStates].filter((state) => state.toLowerCase() === "i").length,
    open: [...deliveredStates].filter((state) => state.toLowerCase() === "o").length,
    blocked: [...deliveredStates].filter((state) => state === state.toUpperCase()).length,
  };
  if (needsStates) summary.focus_row_states = states;
  else delete summary.focus_row_states;
  result.summary = summary;
}
