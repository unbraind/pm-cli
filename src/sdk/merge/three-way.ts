/**
 * @module sdk/merge/three-way
 *
 * Field-aware three-way merge primitives for every mergeable tracker artifact
 * class: append-only history JSONL streams, item documents (TOON or
 * JSON+Markdown), and key-level JSON configuration/schema files. These
 * primitives are pure (content in, content out) so the CLI merge driver, the
 * MCP surface, and package integrations all share one merge semantics
 * definition for multi-branch agent workflows.
 */
import {
  cloneEmptyReplayDocument,
  historyEntriesToRaw,
  normalizeReplayPatchOps,
  reanchorHistoryEntries,
  toReplayDocument,
  tryApplyReplayPatch,
  verifyHistoryChainWithVersion,
  collectBridgedInteriorIndexes,
  markHistoryEntryInexact,
  type ReplayDocument,
} from "../../core/history/replay.js";
import jsonPatch from "fast-json-patch";
import { locateBridgedSegments, readHistoryBridge } from "../../core/history/bridge.js";
import { resealHistoryRewrite } from "../../core/history/history.js";
import { rebaseHistoryScalarPatch } from "./history-scalar-rebase.js";
import {
  canonicalDocument,
  normalizeBody,
  parseItemDocument,
  serializeItemDocument,
  withItemText,
  type ItemDocumentFormatOptions,
} from "../../core/item/item-format.js";
import { splitAcceptanceCriteria } from "../../core/item/parse.js";
import { normalizeItemFormatVersion, requiredItemFormatVersion } from "../../core/item/item-format-version.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { findFirstMergeConflictMarker } from "../../core/shared/conflict-markers.js";
import { PmCliError } from "../../core/shared/errors.js";
import { sha256Hex, stableStringify } from "../../core/shared/serialization.js";
import { compareTimestampStrings } from "../../core/shared/time.js";
import { hasConcreteItemFieldValue } from "../../core/item/deferred-fields.js";
import type {
  HistoryEntry,
  HistoryPatchOp,
  ItemDocument,
  ItemMetadata,
  LinkedTest,
} from "../../types/index.js";

/** Restricts which side of a three-way merge wins an unresolvable conflict. */
export type MergePreferredSide = "ours" | "theirs";

/** Declares how competing item scalar writes select their retained value. */
export type ItemScalarConflictResolution =
  | "preferred_side"
  | "stable_value_order"
  | "latest_document_update";

/** Explains the exact evidence used to select one conflicting item scalar. */
export type ItemScalarResolutionBasis =
  | "requested_preference"
  | "document_updated_at"
  | "stable_value_tiebreak";

/** JSON-stable marker used when a conflict decision refers to an absent scalar. */
export const ITEM_SCALAR_MISSING_VALUE = Object.freeze({
  pm_item_scalar_missing: true,
} as const);

/** Return whether receipt evidence represents an absent item scalar. */
export function isItemScalarMissingValue(
  value: unknown,
): value is typeof ITEM_SCALAR_MISSING_VALUE {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    (value as Record<string, unknown>).pm_item_scalar_missing === true
  );
}

/** Encode an absent scalar so every decision property survives JSON serialization. */
export function encodeItemScalarDecisionValue(value: unknown): unknown {
  return value === undefined ? ITEM_SCALAR_MISSING_VALUE : value;
}

/** Hash scalars in disjoint present/missing domains for collision-free evidence. */
export function hashItemScalarDecisionValue(value: unknown): string {
  return sha256Hex(
    stableStringify(
      value === undefined
        ? { pm_item_scalar_presence: "missing" }
        : { pm_item_scalar_presence: "present", value },
    ),
  );
}

/** Restricts the strategy labels reported by the history stream merge. */
export type HistoryMergeStrategy =
  | "identical"
  | "fast_forward_ours"
  | "fast_forward_theirs"
  | "equivalent_bridges"
  | "union_reanchor";

/** Documents the history stream merge result payload exchanged by command, SDK, and package integrations. */
export interface HistoryMergeResult {
  /** Merged JSONL content ready to be written as the resolved history stream. */
  merged: string;
  /** Strategy the merge used: identical inputs, one-sided fast-forward, or a deterministic union with a re-anchored hash chain. */
  strategy: HistoryMergeStrategy;
  /** Number of entries shared by both sides before their streams diverged. */
  common_entries: number;
  /** Number of divergent entries contributed by the ours side. */
  entries_from_ours: number;
  /** Number of divergent entries contributed by the theirs side. */
  entries_from_theirs: number;
  /** Total entries in the merged stream. */
  entries_total: number;
  /** Whether the merged chain required hash re-anchoring (true for every union merge). */
  reanchored: boolean;
}

function parseHistoryJsonl(raw: string, label: string): HistoryEntry[] {
  const conflictMarker = findFirstMergeConflictMarker(raw);
  if (conflictMarker) {
    throw new PmCliError(
      `History merge input (${label}) contains unresolved conflict markers at line ${conflictMarker.line}. Merge drivers must receive clean per-side versions.`,
      EXIT_CODE.GENERIC_FAILURE,
    );
  }
  const entries: HistoryEntry[] = [];
  for (const [index, rawLine] of raw.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    try {
      const parsed = JSON.parse(line) as unknown;
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        throw new TypeError("history entry must be an object");
      }
      entries.push(parsed as HistoryEntry);
    } catch {
      throw new PmCliError(
        `History merge input (${label}) contains invalid JSON at line ${index + 1}.`,
        EXIT_CODE.GENERIC_FAILURE,
      );
    }
  }
  return entries;
}

/** The original bridge a neutral equivalent-bridge record was made from, if it is one. */
function neutralizedBridgeOriginal(entry: HistoryEntry): HistoryEntry | undefined {
  // Legacy records may lack a patch array; only an explicit empty patch can be a neutral copy.
  if (
    entry.op !== "history_repair" ||
    Object.hasOwn(entry, "bridge") ||
    !Array.isArray(entry.patch) ||
    entry.patch.length > 0
  ) {
    return undefined;
  }
  // A later marker reseal adds digest-only evidence, so search back for the
  // newest evidence that still holds the bridged original.
  const evidence: unknown = entry.reanchor_evidence;
  if (!Array.isArray(evidence)) return undefined;
  return evidence
    .map((item: unknown) => (item !== null && typeof item === "object" ? (item as { record?: unknown }).record : undefined))
    .reverse()
    .find((original): original is HistoryEntry => original !== null && typeof original === "object" && Object.hasOwn(original, "bridge"));
}

/** Identity used to match one event across branches; a neutralized bridge keeps its original's identity. */
function historyEntryIdentity(entry: HistoryEntry): string {
  const subject = neutralizedBridgeOriginal(entry) ?? entry;
  return historyRecordIdentity(subject);
}

function historyRecordIdentity(entry: HistoryEntry): string {
  return stableStringify({
    ts: entry.ts,
    author: entry.author,
    op: entry.op,
    patch: entry.patch,
    message: entry.message ?? null,
    // Bridges that differ are different repairs and never one shared record.
    ...(Object.hasOwn(entry, "bridge") ? { bridge: entry.bridge } : {}),
  });
}

function commonHistoryPrefixLength(
  ours: HistoryEntry[],
  theirs: HistoryEntry[],
): number {
  const limit = Math.min(ours.length, theirs.length);
  let shared = 0;
  while (
    shared < limit &&
    historyEntryIdentity(ours[shared]) === historyEntryIdentity(theirs[shared])
  ) {
    shared += 1;
  }
  return shared;
}

/** Interleave available events by time without violating either original branch's event order. */
function orderHistoryUnionSuffix(ours: HistoryEntry[], theirs: HistoryEntry[], incoming: HistoryEntry[], oursIdentities: ReadonlySet<string>): HistoryEntry[] {
  const entries = [...ours, ...incoming];
  const positions = new Map(entries.map((entry, index) => [entry, index]));
  const aliases = new Map(entries.map((entry, index) => [historyEntryIdentity(entry), index]));
  const successors = entries.map(() => new Set<number>());
  for (const branch of [ours, theirs]) {
    const coordinates = branch.map((entry) => positions.get(entry) ?? aliases.get(historyEntryIdentity(entry))!);
    for (let index = 1; index < coordinates.length; index += 1) {
      if (coordinates[index - 1] !== coordinates[index]) successors[coordinates[index - 1]].add(coordinates[index]);
    }
  }
  const predecessors = entries.map(() => 0);
  for (const targets of successors) {
    for (const target of targets) predecessors[target] += 1;
  }
  const ready = entries.map((_, index) => index).filter((index) => predecessors[index] === 0);
  const result: HistoryEntry[] = [];
  while (ready.length > 0) {
    ready.sort((leftIndex, rightIndex) => {
      const left = entries[leftIndex];
      const right = entries[rightIndex];
      const byTs = compareTimestampStrings(left.ts, right.ts);
      const leftIdentity = historyEntryIdentity(left);
      const rightIdentity = historyEntryIdentity(right);
      return byTs || Number(oursIdentities.has(rightIdentity)) - Number(oursIdentities.has(leftIdentity));
    });
    const index = ready.shift()!;
    result.push(entries[index]);
    for (const target of successors[index]) {
      predecessors[target] -= 1;
      if (predecessors[target] === 0) ready.push(target);
    }
  }
  if (result.length !== entries.length) {
    throw new PmCliError("History union cannot preserve contradictory original branch event orders; leave the file unresolved for manual recovery.", EXIT_CODE.GENERIC_FAILURE);
  }
  return result;
}

/** Retain one cumulative document per branch, avoiding a full snapshot for every event. */
interface HistoryBranchProjection {
  entries: HistoryEntry[];
  positions: Map<string, number>;
  index: number;
  document: ReplayDocument;
}

/** Index original event coordinates while retaining only the current branch document. */
function createHistoryBranchProjection(entries: HistoryEntry[]): HistoryBranchProjection {
  return { entries, positions: new Map(entries.map((entry, index) => [historyEntryIdentity(entry), index])),
    index: -1, document: cloneEmptyReplayDocument() };
}

/** Advance original branch causality monotonically even when host clocks order its events differently. */
function advanceHistoryBranch(state: HistoryBranchProjection, target: number | undefined): ReplayDocument {
  const end = target ?? state.index;
  while (state.index < end) {
    const applied = tryApplyReplayPatch(state.document, state.entries[state.index + 1].patch);
    if (!applied.ok) {
      throw new PmCliError("History union cannot preserve a patch that does not apply in its original branch.", EXIT_CODE.GENERIC_FAILURE);
    }
    state.document = applied.document;
    state.index += 1;
  }
  return state.document;
}

/** Refuse ambiguous duplicate coordinates instead of attributing future branch effects to an earlier event. */
function advanceOrderedHistoryBranch(state: HistoryBranchProjection, target: number | undefined): ReplayDocument {
  if (target !== undefined && target > state.index + 1) {
    throw new PmCliError("History union cannot attribute multiple original branch events to one semantic identity; preserve the source histories for manual recovery.", EXIT_CODE.GENERIC_FAILURE);
  }
  return advanceHistoryBranch(state, target);
}

/** The text that an older item holds in its metadata field `body` alone, as a read takes it up, or an empty one. */
function textInField({ metadata, body }: ReplayDocument): string {
  return body === "" && typeof metadata.body === "string" ? normalizeBody(metadata.body) : "";
}

/**
 * An event of an older item can carry the move of its text out of the metadata (withItemText), or an older writer can have
 * written that text beside the field. Either way the item has the text of the base, as the merged item takes it
 * (takeUpMergeBase). When the other branch gave the item a text before, that part of the event is no edit, and would undo
 * what the other branch wrote. Where the base, or the event's own branch before it (`own`), has a text, the event edits that,
 * and a field that the branch changed before holds an edit as well.
 */
function withoutRepeatedTextMove(patch: HistoryPatchOp[], base: ReplayDocument, own: ReplayDocument, current: ReplayDocument): HistoryPatchOp[] {
  // Without a text the other branch only cleared or dropped it, and the merged item keeps the one moved here.
  const text = textInField(own);
  if (text === "" || text !== textInField(base) || current.body === "") return patch;
  return patch.filter(({ path, value }) => path !== "/body" || value !== text);
}

/** Rebase collection effects from branch snapshots rather than replaying stale array positions. */
function historyUnionPatchProjection(ours: HistoryEntry[], theirs: HistoryEntry[], shared: number): NonNullable<Parameters<typeof reanchorHistoryEntries>[2]>["projectPatch"] {
  if (shared === 0) return undefined;
  const oursBranch = createHistoryBranchProjection(ours);
  const theirsBranch = createHistoryBranchProjection(theirs);
  const prefix = advanceHistoryBranch(oursBranch, shared - 1);
  advanceHistoryBranch(theirsBranch, shared - 1);
  let position = 0;
  const unionFields = new Set<string>([...ITEM_UNION_COLLECTION_FIELDS, ...ITEM_UNION_DELIMITED_FIELDS]);
  return (entry, current) => {
    if (position++ < shared) return entry.patch;
    const identity = historyEntryIdentity(entry);
    const oursPosition = oursBranch.positions.get(identity);
    const own = (oursPosition === undefined ? theirsBranch : oursBranch).document;
    const oursState = advanceOrderedHistoryBranch(oursBranch, oursBranch.positions.get(identity));
    const theirsState = advanceOrderedHistoryBranch(theirsBranch, theirsBranch.positions.get(identity));
    const scalarPatch = withoutRepeatedTextMove(normalizeReplayPatchOps(entry.patch), prefix, own, current).filter((operation) => {
      const [root, field] = operation.path.slice(1).split("/");
      return root !== "metadata" || !unionFields.has(field);
    });
    const next = rebaseHistoryScalarPatch(current, scalarPatch, {
      branch: oursPosition === undefined ? "theirs" : "ours",
      line: (oursPosition ?? theirsBranch.positions.get(identity)!) + 1,
      op: entry.op,
    });
    const merged = mergeItemMetadataRecords(prefix.metadata, oursState.metadata, theirsState.metadata, "ours", "latest_document_update",
      String(oursState.metadata.updated_at), String(theirsState.metadata.updated_at));
    for (const field of unionFields) {
      if (Object.hasOwn(merged.merged, field)) next.metadata[field] = merged.merged[field];
      else delete next.metadata[field];
    }
    rebaseReplayDeferrals(next.metadata, prefix.metadata, oursState.metadata, theirsState.metadata);
    const canonical = toReplayDocument({ metadata: next.metadata as ItemMetadata, body: next.body });
    return jsonPatch.compare(current, canonical) as HistoryPatchOp[];
  };
}

/** Bridge fields that must agree for two independent repairs to be the same repair. */
function historyBridgeRepairIdentity(entry: HistoryEntry): string | null {
  const bridge = readHistoryBridge(entry);
  return typeof bridge === "object"
    ? stableStringify({
        bridge,
        patch: entry.patch,
        before_hash: entry.before_hash,
        after_hash: entry.after_hash,
        item_hash_version: entry.item_hash_version,
        hash_algorithm: entry.hash_algorithm,
      })
    : null;
}

/**
 * Indexes of `merged` records that cannot be presented as historical states
 * (GH-1715): copies of records either branch already marked replay_inexact
 * and, when the merge dissolves bridges, every record a branch's bridge
 * covers plus every record the merged order places between that segment's
 * first covered record and its bridge. An event interleaved there replays
 * without the unrecorded change too. Records a retained live bridge covers
 * are never marked, since marking would void the digest that keeps them.
 */
function collectUnionInexactIndexes(
  merged: HistoryEntry[],
  sides: HistoryEntry[][],
  bridgesDissolve: boolean,
  markerOnlySides: HistoryEntry[][] = [],
): Set<number> {
  const position = occurrencePositions(merged).positions;
  const marked = new Set<number>();
  // Coverage comes from the streams being merged; markerOnlySides (inputs a
  // normalization rewrote) contribute only the markers they recorded.
  [...sides, ...markerOnlySides].forEach((side, sideIndex) => {
    const { occurrence } = occurrencePositions(side);
    const place = (index: number) => mergedPosition(position, side, occurrence, index);
    side.forEach((entry, index) => {
      if (entry.replay_inexact === true) addUnionPosition(marked, place(index));
    });
    if (bridgesDissolve && sideIndex < sides.length) markBranchBridgeCoverage(marked, side, place);
  });
  if (!bridgesDissolve) releaseRetainedBridgeSegments(marked, merged);
  return marked;
}

/** Positions of each identity in stream order, so repeated identical events stay distinct. */
function occurrencePositions(entries: HistoryEntry[]): {
  positions: Map<string, number[]>;
  occurrence: number[];
} {
  const positions = new Map<string, number[]>();
  const occurrence = entries.map((entry, index) => {
    const identity = historyEntryIdentity(entry);
    const seen = positions.get(identity);
    if (seen === undefined) {
      positions.set(identity, [index]);
      return 0;
    }
    seen.push(index);
    return seen.length - 1;
  });
  return { positions, occurrence };
}

/** The merged index of a branch record: the same occurrence of its identity in the merged stream. */
function mergedPosition(
  merged: ReadonlyMap<string, number[]>,
  side: HistoryEntry[],
  sideOccurrence: readonly number[],
  index: number,
): number | undefined {
  /* c8 ignore start -- every branch record keeps a copy in the merged stream, shared or from its own suffix. */
  return merged.get(historyEntryIdentity(side[index]!))?.[sideOccurrence[index]!];
  /* c8 ignore stop */
}

/** Record one merged position, when the merge kept a copy of the record. */
function addUnionPosition(marked: Set<number>, index: number | undefined): void {
  /* c8 ignore start -- every branch record keeps a copy in the merged stream, shared or from its own suffix. */
  if (index === undefined) return;
  /* c8 ignore stop */
  marked.add(index);
}

/** Mark what one branch's bridges cover, and every merged event placed inside such a segment. */
function markBranchBridgeCoverage(
  marked: Set<number>,
  side: HistoryEntry[],
  place: (index: number) => number | undefined,
): void {
  for (const segment of locateBridgedSegments(side).segments) {
    for (const index of collectBridgedInteriorIndexes([segment])) addUnionPosition(marked, place(index));
    const from = place(segment.start);
    const to = place(segment.end);
    /* c8 ignore start -- both ends of a branch segment keep a copy in the merged stream. */
    if (from === undefined || to === undefined) continue;
    /* c8 ignore stop */
    for (let index = from; index < to; index += 1) marked.add(index);
  }
}

/** Never mark records a retained live bridge proves, which would void its digest. */
function releaseRetainedBridgeSegments(marked: Set<number>, merged: HistoryEntry[]): void {
  // The digest covers [start, end); the closer itself may carry a marker.
  for (const segment of locateBridgedSegments(merged).segments) {
    if (!segment.exact) continue;
    for (let index = segment.start; index < segment.end; index += 1) marked.delete(index);
  }
}

/** Mark the retained copies at `indexes` replay_inexact; reports whether anything changed. */
function markInexactUnionEntries(
  entries: HistoryEntry[],
  indexes: ReadonlySet<number>,
): { entries: HistoryEntry[]; changed: boolean } {
  let changed = false;
  const marked = entries.map((entry, index) => {
    if (entry.replay_inexact === true || !indexes.has(index)) return entry;
    changed = true;
    return markHistoryEntryInexact(entry);
  });
  return { entries: marked, changed };
}

/**
 * The equivalent-bridge merge: ours' records, with ours' exact bytes when no
 * marker lands on them, plus neutral copies of theirs' repairs. Markers are
 * collected over the complete output, so a copy of a repair theirs marked
 * keeps the marker. A result that does not verify is never produced: the
 * union merge handles it.
 */
function mergeEquivalentBridgeResult(
  ours: HistoryEntry[],
  theirs: HistoryEntry[],
  shared: number,
  oursRaw: string,
  recordedSides: HistoryEntry[][],
): HistoryMergeResult | null {
  const neutralBridges = mergeEquivalentBridges(ours, theirs, shared);
  if (neutralBridges === null) return null;
  const output = [...ours, ...neutralBridges];
  const marked = markInexactUnionEntries(output, collectUnionInexactIndexes(output, [ours, theirs], false, recordedSides));
  const oursKept = ours.every((entry, index) => marked.entries[index] === entry);
  const appended = marked.entries.slice(ours.length);
  const separator = oursRaw.endsWith("\n") || appended.length === 0 ? "" : "\n";
  return {
    merged: oursKept
      ? `${oursRaw}${separator}${appended.map((entry) => `${JSON.stringify(entry)}\n`).join("")}`
      : historyEntriesToRaw(marked.entries),
    strategy: "equivalent_bridges",
    common_entries: shared,
    entries_from_ours: ours.length - shared,
    entries_from_theirs: neutralBridges.length,
    entries_total: output.length,
    reanchored: false,
  };
}

/**
 * Two clones that bridged the same break independently append the same repair
 * under different provenance (GH-1715). Keep ours byte-for-byte and append
 * theirs as a neutral record: its effect is already applied, and its original
 * sealed bridge stays as rewrite evidence instead of being dropped. Both input
 * chains and the result must verify, so an invalid side is never reported as
 * a resolved merge.
 */
function mergeEquivalentBridges(
  ours: HistoryEntry[],
  theirs: HistoryEntry[],
  shared: number,
): HistoryEntry[] | null {
  const oursSuffix = ours.slice(shared);
  const theirsSuffix = theirs.slice(shared);
  // Every diverging record, live or already neutral, must be the same repair.
  const classes = new Set(
    [...oursSuffix, ...theirsSuffix].map((entry) =>
      historyBridgeRepairIdentity(neutralizedBridgeOriginal(entry) ?? entry),
    ),
  );
  if (oursSuffix.length === 0 || theirsSuffix.length === 0 || classes.size !== 1 || classes.has(null)) {
    return null;
  }
  // The output must verify too: ours re-anchored to a newer epoch would leave
  // theirs' copies anchored on a hash their own epoch does not produce.
  const copies = neutralRepairCopies(oursSuffix, theirsSuffix, ours.at(-1)!.after_hash);
  if (![ours, theirs, [...ours, ...copies]].every((side) => verifyHistoryChainWithVersion(side).ok)) {
    return null;
  }
  return copies;
}

/** Repair class of a live bridge or neutral copy: what independent equivalent repairs share. */
function repairClassIdentity(entry: HistoryEntry | undefined): string | null {
  return entry === undefined ? null : historyBridgeRepairIdentity(neutralizedBridgeOriginal(entry) ?? entry);
}

/**
 * Neutral copies of theirs' repairs that ours does not represent yet, anchored
 * on the state ours' repair already established: their effect is applied, and
 * each original sealed bridge stays as rewrite evidence for its provenance.
 */
function neutralRepairCopies(ours: HistoryEntry[], theirs: HistoryEntry[], anchor: string): HistoryEntry[] {
  const present = new Set(ours.map(historyEntryIdentity));
  return theirs
    .filter((entry) => !present.has(historyEntryIdentity(entry)))
    .map((entry) => {
      const original = neutralizedBridgeOriginal(entry) ?? entry;
      const { bridge: _bridge, replay_inexact: _marker, ...neutral } = original;
      return resealHistoryRewrite(
        original,
        // A copy of a repair theirs already marked keeps the marker.
        { ...neutral, patch: [], before_hash: anchor, after_hash: anchor, ...(entry.replay_inexact === true ? { replay_inexact: true as const } : {}) },
        { retainOriginalPatch: true, retainPriorRecord: true },
      );
    });
}

/** Records an equivalent-repair normalization moved into the shared prefix, for receipt accounting. */
interface RepairRunNormalization {
  /** Common prefix length of the original streams. */
  shared: number;
  /** Neutral copies of theirs' repairs added to the shared run. */
  neutralCopies: number;
}

/**
 * Whether a repair of the runs recurs among the later records, live or as a
 * neutral copy. Moving it into the shared run would then record it twice.
 */
function repairRecursAfterRuns(runs: HistoryEntry[], rests: HistoryEntry[]): boolean {
  const runIdentities = new Set(runs.map(historyEntryIdentity));
  return rests.some((entry) => runIdentities.has(historyEntryIdentity(entry)));
}

/** Whether normalized runs may replace the recorded ones: no repair recurs later and every side verifies. */
function normalizationApplies(runs: HistoryEntry[], rests: HistoryEntry[], sides: HistoryEntry[][]): boolean {
  return !repairRecursAfterRuns(runs, rests) && sides.every((side) => verifyHistoryChainWithVersion(side).ok);
}

/** Length of the run of records of one repair class starting at `from`. */
function repairRunLength(side: HistoryEntry[], from: number, repairClass: string): number {
  let length = 0;
  while (repairClassIdentity(side[from + length]) === repairClass) length += 1;
  return length;
}

/**
 * Two clones that resolved one out-of-band change with equivalent repairs and
 * then kept working diverge in a run of the same repair (live or neutral, in
 * either order) followed by ordinary records. Ordering those runs record by
 * record would demand contradictory orders, so the runs become one shared run
 * first: ours' run plus neutral copies of theirs' repairs it lacks. Only the
 * later records are then ordered (GH-1715). It applies only when no repair of
 * the run recurs later and both rewritten sides still verify; otherwise the
 * streams merge as recorded.
 */
function normalizeEquivalentRepairRuns(
  ours: HistoryEntry[],
  theirs: HistoryEntry[],
): { ours: HistoryEntry[]; theirs: HistoryEntry[]; normalization: RepairRunNormalization | null } {
  const unchanged = { ours, theirs, normalization: null };
  const shared = commonHistoryPrefixLength(ours, theirs);
  const repairClass = repairClassIdentity(ours[shared]);
  if (repairClass === null || repairClassIdentity(theirs[shared]) !== repairClass) return unchanged;
  const oursRun = ours.slice(shared, shared + repairRunLength(ours, shared, repairClass));
  const theirsRun = theirs.slice(shared, shared + repairRunLength(theirs, shared, repairClass));
  const oursRest = ours.slice(shared + oursRun.length);
  const theirsRest = theirs.slice(shared + theirsRun.length);
  if (oursRest.length === 0 && theirsRest.length === 0) return unchanged;
  const neutral = neutralRepairCopies(oursRun, theirsRun, oursRun.at(-1)!.after_hash);
  const prefix = [...ours.slice(0, shared), ...oursRun, ...neutral];
  const normalized = { ours: [...prefix, ...oursRest], theirs: [...prefix, ...theirsRest] };
  const sides = [ours, theirs, normalized.ours, normalized.theirs];
  if (!normalizationApplies([...oursRun, ...theirsRun], [...oursRest, ...theirsRest], sides)) return unchanged;
  return { ...normalized, normalization: { shared, neutralCopies: neutral.length } };
}

/**
 * Report a normalized merge in the original streams' coordinates: neither
 * input was a prefix of the other, so a fast-forward of the rewritten sides
 * is an equivalent-bridge merge, and theirs' neutral copies count as theirs.
 */
function accountNormalizedMerge(result: HistoryMergeResult, normalization: RepairRunNormalization): HistoryMergeResult {
  const entriesFromTheirs = result.entries_from_theirs + normalization.neutralCopies;
  return {
    ...result,
    strategy: result.strategy === "union_reanchor" ? "union_reanchor" : "equivalent_bridges",
    common_entries: normalization.shared,
    entries_from_ours: result.entries_total - normalization.shared - entriesFromTheirs,
    entries_from_theirs: entriesFromTheirs,
  };
}

/**
 * Deterministically merge two diverged versions of one append-only history
 * JSONL stream. Identical streams and one-sided fast-forwards keep the winning
 * side byte-for-byte; genuinely diverged streams are merged as the shared
 * prefix plus both suffixes ordered by original branch dependencies, choosing
 * by timestamp among available events (ours-first on ties), then
 * hash re-anchored so the resulting chain verifies again. No side's events are
 * ever discarded: content divergence is preserved for the post-merge
 * reconciliation pass (`pm validate` + `pm history-repair`) instead of being
 * silently resolved by last-writer-wins. If either suffix cannot apply after
 * deterministic ordering, the merge fails closed instead of publishing a
 * hash-valid stream that omitted a branch effect.
 */
export function mergeHistoryStreams(
  baseRaw: string,
  oursRaw: string,
  theirsRaw: string,
): HistoryMergeResult {
  const base = parseHistoryJsonl(baseRaw, "base");
  const recorded = [parseHistoryJsonl(oursRaw, "ours"), parseHistoryJsonl(theirsRaw, "theirs")];
  const { ours, theirs, normalization } = normalizeEquivalentRepairRuns(recorded[0]!, recorded[1]!);
  // Normalization rebuilds the shared prefix from ours, so markers either
  // recorded input carries are still collected from the inputs themselves;
  // bridge coverage comes from the normalized streams.
  const result = mergeParsedHistoryStreams(
    base,
    ours,
    theirs,
    normalization === null || normalization.neutralCopies === 0 ? oursRaw : historyEntriesToRaw(ours),
    normalization === null ? [] : recorded,
  );
  return normalization === null ? result : keepRecordedPrefixBytes(accountNormalizedMerge(result, normalization), recorded[0]!, oursRaw);
}

/**
 * When a normalized merge begins with every record ours recorded, unchanged,
 * emit ours' original bytes (line endings included) for that prefix.
 */
function keepRecordedPrefixBytes(result: HistoryMergeResult, recordedOurs: HistoryEntry[], oursRaw: string): HistoryMergeResult {
  const lines = result.merged.split("\n");
  if (!recordedOurs.every((entry, index) => lines[index] === JSON.stringify(entry))) return result;
  return { ...result, merged: `${oursRaw.replace(/(?<!\n)$/u, "\n")}${lines.slice(recordedOurs.length).join("\n")}` };
}

/**
 * Merge parsed history streams. `oursRaw` holds ours' exact bytes, kept when
 * nothing else changes; `recordedSides` are inputs a normalization rewrote,
 * whose replay_inexact markers still mark the merged records.
 */
function mergeParsedHistoryStreams(
  base: HistoryEntry[],
  ours: HistoryEntry[],
  theirs: HistoryEntry[],
  oursRaw: string,
  recordedSides: HistoryEntry[][],
): HistoryMergeResult {
  const creates = [base, ours, theirs].map((entries) =>
    entries.filter((entry) => entry.op === "create"),
  );
  if (
    (creates[0].length === 0 && creates.slice(1).every((entries) => entries.length > 0)) ||
    creates.some((entries) => entries.length > 1) ||
    new Set(creates.flat().map(historyEntryIdentity)).size > 1
  ) {
    throw new PmCliError(
      "Duplicate item identity: history contains independent or unproven create events. Preserve both branches and assign distinct item ids before merging.",
      EXIT_CODE.CONFLICT,
      { code: "item_identity_conflict" },
    );
  }
  const shared = commonHistoryPrefixLength(ours, theirs);
  /** Keep a side's records unless either side proves one of them inexact. */
  const keepSide = (entries: HistoryEntry[]) =>
    historyEntriesToRaw(
      markInexactUnionEntries(entries, collectUnionInexactIndexes(entries, [ours, theirs], false, recordedSides)).entries,
    );

  if (shared === ours.length && shared === theirs.length) {
    return {
      merged: keepSide(ours),
      strategy: "identical",
      common_entries: shared,
      entries_from_ours: 0,
      entries_from_theirs: 0,
      entries_total: ours.length,
      reanchored: false,
    };
  }
  if (shared === theirs.length) {
    return {
      merged: keepSide(ours),
      strategy: "fast_forward_ours",
      common_entries: shared,
      entries_from_ours: ours.length - shared,
      entries_from_theirs: 0,
      entries_total: ours.length,
      reanchored: false,
    };
  }
  if (shared === ours.length) {
    return {
      merged: keepSide(theirs),
      strategy: "fast_forward_theirs",
      common_entries: shared,
      entries_from_ours: 0,
      entries_from_theirs: theirs.length - shared,
      entries_total: theirs.length,
      reanchored: false,
    };
  }

  const oursSuffix = ours.slice(shared);
  const equivalent = mergeEquivalentBridgeResult(ours, theirs, shared, oursRaw, recordedSides);
  if (equivalent !== null) return equivalent;
  const seenIdentities = new Set(oursSuffix.map(historyEntryIdentity));
  const theirsSuffix = theirs
    .slice(shared)
    .filter((entry) => !seenIdentities.has(historyEntryIdentity(entry)));
  const mergedSuffix = orderHistoryUnionSuffix(oursSuffix, theirs.slice(shared), theirsSuffix, seenIdentities);
  const unionInput = [...ours.slice(0, shared), ...mergedSuffix];
  const reanchored = reanchorHistoryEntries(
    markInexactUnionEntries(
      unionInput,
      collectUnionInexactIndexes(unionInput, [ours, theirs], true, recordedSides),
    ).entries,
    undefined,
    {
      continuousHashSurface: true,
      projectPatch: historyUnionPatchProjection(ours, theirs, shared),
      callerMarksBridgeCoverage: true,
    },
  );
  if (reanchored.skippedOps > 0) {
    throw new PmCliError(
      `History union cannot preserve ${reanchored.skippedOps} patch operation(s) after deterministic suffix ordering; leave the file unresolved for manual recovery.`,
      EXIT_CODE.GENERIC_FAILURE,
    );
  }
  return {
    merged: historyEntriesToRaw(reanchored.entries),
    strategy: "union_reanchor",
    common_entries: shared,
    entries_from_ours: oursSuffix.length,
    entries_from_theirs: theirsSuffix.length,
    entries_total: reanchored.entries.length,
    reanchored: true,
  };
}

/** Documents the relationship event stream merge result payload exchanged by command, SDK, and package integrations. */
export interface RelationshipStreamMergeResult {
  /** Merged JSONL content with consecutively renumbered `sequence` values, ready to be written as the resolved event store. */
  merged: string;
  /** Strategy the merge used: identical inputs, one-sided fast-forward, or a deterministic union with renumbered sequences. */
  strategy: HistoryMergeStrategy;
  /** Number of events shared by both sides before their streams diverged. */
  common_entries: number;
  /** Number of divergent events contributed by the ours side. */
  entries_from_ours: number;
  /** Number of divergent events contributed by the theirs side. */
  entries_from_theirs: number;
  /** Total events in the merged stream. */
  entries_total: number;
  /** Whether merged events required sequence renumbering (true for every union merge). */
  reanchored: boolean;
}

interface RelationshipStreamEvent {
  /** Globally unique event identity used for prefix detection and suffix deduplication. */
  eventId: string;
  /** One-based append sequence; rewritten consecutively in the merged stream. */
  sequence: number;
  /** ISO timestamp used to order divergent suffixes deterministically. */
  timestamp?: string;
  /** Remaining event payload fields, preserved verbatim. */
  [key: string]: unknown;
}

function parseRelationshipJsonl(
  raw: string,
  label: string,
): RelationshipStreamEvent[] {
  const conflictMarker = findFirstMergeConflictMarker(raw);
  if (conflictMarker) {
    throw new PmCliError(
      `Relationship merge input (${label}) contains unresolved conflict markers at line ${conflictMarker.line}. Merge drivers must receive clean per-side versions.`,
      EXIT_CODE.GENERIC_FAILURE,
    );
  }
  const events: RelationshipStreamEvent[] = [];
  for (const [index, rawLine] of raw.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      throw new PmCliError(
        `Relationship merge input (${label}) contains invalid JSON at line ${index + 1}.`,
        EXIT_CODE.GENERIC_FAILURE,
      );
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed) ||
      typeof (parsed as { eventId?: unknown }).eventId !== "string" ||
      typeof (parsed as { sequence?: unknown }).sequence !== "number"
    ) {
      throw new PmCliError(
        `Relationship merge input (${label}) line ${index + 1} is not a relationship event (eventId + sequence required).`,
        EXIT_CODE.GENERIC_FAILURE,
      );
    }
    events.push(parsed as RelationshipStreamEvent);
  }
  return events;
}

function relationshipEventsToRaw(events: RelationshipStreamEvent[]): string {
  return events.length === 0
    ? ""
    : `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
}

function renumberRelationshipEvents(
  events: RelationshipStreamEvent[],
): RelationshipStreamEvent[] {
  return events.map((event, index) => ({ ...event, sequence: index + 1 }));
}

/**
 * Deterministically merge two diverged versions of one append-only
 * relationship event JSONL store. The store's loader enforces strictly
 * consecutive one-based `sequence` values, so a plain text union of two
 * diverged streams is always unreadable; this merge keeps the shared prefix,
 * unions both divergent suffixes by `eventId` (ordered by event timestamp,
 * ours-first on ties), and renumbers every merged sequence consecutively so
 * the resulting stream loads again. No side's events are ever discarded.
 */
export function mergeRelationshipEventStreams(
  baseRaw: string,
  oursRaw: string,
  theirsRaw: string,
): RelationshipStreamMergeResult {
  parseRelationshipJsonl(baseRaw, "base");
  const ours = parseRelationshipJsonl(oursRaw, "ours");
  const theirs = parseRelationshipJsonl(theirsRaw, "theirs");
  const limit = Math.min(ours.length, theirs.length);
  let shared = 0;
  while (shared < limit && ours[shared].eventId === theirs[shared].eventId) {
    shared += 1;
  }

  if (shared === ours.length && shared === theirs.length) {
    return {
      merged: relationshipEventsToRaw(ours),
      strategy: "identical",
      common_entries: shared,
      entries_from_ours: 0,
      entries_from_theirs: 0,
      entries_total: ours.length,
      reanchored: false,
    };
  }
  if (shared === theirs.length) {
    return {
      merged: relationshipEventsToRaw(ours),
      strategy: "fast_forward_ours",
      common_entries: shared,
      entries_from_ours: ours.length - shared,
      entries_from_theirs: 0,
      entries_total: ours.length,
      reanchored: false,
    };
  }
  if (shared === ours.length) {
    return {
      merged: relationshipEventsToRaw(theirs),
      strategy: "fast_forward_theirs",
      common_entries: shared,
      entries_from_ours: 0,
      entries_from_theirs: theirs.length - shared,
      entries_total: theirs.length,
      reanchored: false,
    };
  }

  const oursSuffix = ours.slice(shared);
  const oursEventIds = new Set(oursSuffix.map((event) => event.eventId));
  const theirsSuffix = theirs
    .slice(shared)
    .filter((event) => !oursEventIds.has(event.eventId));
  const mergedSuffix = [...oursSuffix, ...theirsSuffix].sort((left, right) => {
    if (left.timestamp !== undefined && right.timestamp !== undefined) {
      const byTs = compareTimestampStrings(left.timestamp, right.timestamp);
      if (byTs !== 0) {
        return byTs;
      }
    } else if (left.timestamp === undefined && right.timestamp !== undefined) {
      return 1;
    } else if (left.timestamp !== undefined) {
      return -1;
    }
    const leftFromOurs = oursEventIds.has(left.eventId);
    const rightFromOurs = oursEventIds.has(right.eventId);
    if (leftFromOurs !== rightFromOurs) {
      return Number(rightFromOurs) - Number(leftFromOurs);
    }
    // Array.prototype.sort is stable: returning zero preserves each side's
    // original append order when its events share a timestamp.
    return 0;
  });
  const merged = renumberRelationshipEvents([
    ...ours.slice(0, shared),
    ...mergedSuffix,
  ]);
  return {
    merged: relationshipEventsToRaw(merged),
    strategy: "union_reanchor",
    common_entries: shared,
    entries_from_ours: oursSuffix.length,
    entries_from_theirs: theirsSuffix.length,
    entries_total: merged.length,
    reanchored: true,
  };
}

/**
 * Item metadata collections merged by element-identity set semantics instead
 * of whole-field three-way comparison: concurrent commutative appends from two
 * branches (notes on A, tags on B, a test run on each) must merge cleanly.
 * Element identity is the stable serialization of the normalized element, so
 * an element edited on one side counts as remove-old + add-new and both sides'
 * contributions survive. Plan collections are deliberately excluded: plan
 * steps carry cross-element ordering invariants that set-union would corrupt,
 * so they stay under scalar three-way semantics with explicit conflicts.
 */
export const ITEM_UNION_COLLECTION_FIELDS = [
  "tags",
  "dependencies",
  "comments",
  "notes",
  "learnings",
  "files",
  "tests",
  "test_runs",
  "docs",
  "reminders",
  "events",
  // GH-1713: branches that each resolve a different deferral keep both resolutions.
  "deferred_fields",
] as const;

/** Delimiter-backed list fields that use the same lossless element merge as native metadata collections while retaining their legacy scalar storage shape. */
const ITEM_UNION_DELIMITED_FIELDS = ["acceptance_criteria"] as const;

/** Item metadata fields resolved by deterministic latest-timestamp-wins instead of three-way conflict, so disjoint-field edits never conflict on the shared freshness scalar every mutation rewrites. */
export const ITEM_LATEST_TIMESTAMP_FIELDS = ["updated_at"] as const;

/** Documents one recoverable scalar decision made during an item merge. */
export interface ItemMergeConflictDecision {
  /** Metadata field name, or `body`. */
  field: string;
  /** Common-ancestor value. */
  base: unknown;
  /** Current-branch value. */
  ours: unknown;
  /** Other-branch value. */
  theirs: unknown;
  /** Value retained in the merged item. */
  retained: unknown;
  /** Value not retained in the merged item. */
  discarded: unknown;
  /** Branch coordinate whose value was retained. */
  retained_side?: MergePreferredSide;
  /** Evidence class that selected the retained value. */
  resolution_basis?: ItemScalarResolutionBasis;
}

/** Documents the item document merge result payload exchanged by command, SDK, and package integrations. */
export interface ItemDocumentMergeResult {
  /** Serialized merged item document (always parseable; count headers recomputed by canonical serialization). */
  merged: string;
  /** Metadata fields (plus `body`) where both sides changed to different values; resolved toward the preferred side. */
  conflict_fields: string[];
  /** Fields taken from the theirs side by clean three-way resolution. */
  fields_from_theirs: string[];
  /** Collection fields that merged by element-identity union. */
  union_fields: string[];
  /** Scalar conflict decisions; callers choose a privacy-appropriate persistence boundary. */
  conflict_decisions: ItemMergeConflictDecision[];
  /** Side requested by the caller; stable-value decisions can retain either side. */
  requested_preference: MergePreferredSide;
  /** Whether the requested side participates in item scalar selection under the declared policy. */
  requested_preference_applied: boolean;
  /** Scalar-conflict selection contract used for this merge. */
  conflict_resolution: ItemScalarConflictResolution;
}

function jsonEquals(left: unknown, right: unknown): boolean {
  if (left === undefined || right === undefined) {
    return left === undefined && right === undefined;
  }
  return stableStringify(left) === stableStringify(right);
}

function unionCollection(
  base: unknown,
  ours: unknown,
  theirs: unknown,
): unknown[] {
  const toEntries = (value: unknown): unknown[] =>
    Array.isArray(value) ? value : [];
  const baseIds = new Set(
    toEntries(base).map((entry) => stableStringify(entry)),
  );
  const oursEntries = toEntries(ours);
  const oursIds = new Set(oursEntries.map((entry) => stableStringify(entry)));
  const theirsEntries = toEntries(theirs);
  const theirsIds = new Set(
    theirsEntries.map((entry) => stableStringify(entry)),
  );
  const merged = oursEntries.filter((entry) => {
    const identity = stableStringify(entry);
    // An element kept by ours survives unless theirs deleted it (present in
    // base, absent from theirs).
    return !baseIds.has(identity) || theirsIds.has(identity);
  });
  for (const entry of theirsEntries) {
    const identity = stableStringify(entry);
    if (!oursIds.has(identity) && !baseIds.has(identity)) {
      merged.push(entry);
    }
  }
  return merged;
}

function linkedTestDefinitionIdentity(value: unknown): string {
  /* c8 ignore start -- canonical item parsing normalizes linked-test entries to object records */
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return stableStringify(value);
  }
  /* c8 ignore stop */
  const { provenance: _provenance, ...definition } = value as Record<
    string,
    unknown
  >;
  return stableStringify(definition);
}

function markMergedLinkedTest(value: unknown): unknown {
  /* c8 ignore start -- canonical item parsing normalizes linked-test entries to object records */
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return value;
  }
  /* c8 ignore stop */
  const test = value as LinkedTest;
  if (!test.provenance) {
    return {
      ...test,
      // Legacy entries contributed by another branch must not regain implicit
      // local trust. This incomplete merge marker is preserved by normalization
      // and refused until an operator acknowledges it in the receiving clone.
      provenance: { source_kind: "merge_union" } as LinkedTest["provenance"],
    };
  }
  return {
    ...test,
    provenance: {
      ...test.provenance,
      source_kind: "merge_union" as const,
    },
  };
}

function unionLinkedTests(
  base: unknown,
  ours: unknown,
  theirs: unknown,
): unknown[] {
  const toEntries = (value: unknown): unknown[] =>
    Array.isArray(value) ? value : [];
  const baseIds = new Set(toEntries(base).map(linkedTestDefinitionIdentity));
  const oursEntries = toEntries(ours);
  const oursIds = new Set(oursEntries.map(linkedTestDefinitionIdentity));
  const theirsEntries = toEntries(theirs);
  const theirsIds = new Set(theirsEntries.map(linkedTestDefinitionIdentity));
  const merged = oursEntries.filter((entry) => {
    const identity = linkedTestDefinitionIdentity(entry);
    return !baseIds.has(identity) || theirsIds.has(identity);
  });
  for (const entry of theirsEntries) {
    const identity = linkedTestDefinitionIdentity(entry);
    if (!oursIds.has(identity) && !baseIds.has(identity)) {
      merged.push(markMergedLinkedTest(entry));
    }
  }
  return merged;
}

function latestTimestamp(ours: unknown, theirs: unknown): unknown {
  return compareTimestampStrings(String(ours), String(theirs)) >= 0
    ? ours
    : theirs;
}

interface ScalarMergeOutcome {
  value: unknown;
  from_theirs: boolean;
  conflict: boolean;
}

type ItemScalarMergeOutcome =
  | (ScalarMergeOutcome & { conflict: false })
  | (ScalarMergeOutcome & {
      conflict: true;
      resolution_basis: ItemScalarResolutionBasis;
      retained_side: MergePreferredSide;
    });

function mergeScalarThreeWay(
  base: unknown,
  ours: unknown,
  theirs: unknown,
  preferred: MergePreferredSide,
): ScalarMergeOutcome {
  if (jsonEquals(ours, theirs)) {
    return { value: ours, from_theirs: false, conflict: false };
  }
  if (jsonEquals(base, ours)) {
    return { value: theirs, from_theirs: true, conflict: false };
  }
  if (jsonEquals(base, theirs)) {
    return { value: ours, from_theirs: false, conflict: false };
  }
  return {
    value: preferred === "theirs" ? theirs : ours,
    from_theirs: preferred === "theirs",
    conflict: true,
  };
}

/** Resolve one item scalar with explicit recency and deterministic tie evidence. */
function mergeItemScalarThreeWay(
  base: unknown,
  ours: unknown,
  theirs: unknown,
  preferred: MergePreferredSide,
  conflictResolution: ItemScalarConflictResolution,
  oursUpdatedAt: string,
  theirsUpdatedAt: string,
): ItemScalarMergeOutcome {
  const outcome = mergeScalarThreeWay(base, ours, theirs, preferred);
  if (!outcome.conflict) {
    return { ...outcome, conflict: false };
  }
  if (conflictResolution === "preferred_side") {
    return {
      ...outcome,
      resolution_basis: "requested_preference",
      retained_side: outcome.from_theirs ? "theirs" : "ours",
    };
  }
  const timestampOrder = compareTimestampStrings(
    oursUpdatedAt,
    theirsUpdatedAt,
  );
  if (conflictResolution === "latest_document_update" && timestampOrder !== 0) {
    const retainTheirs = timestampOrder < 0;
    return {
      value: retainTheirs ? theirs : ours,
      from_theirs: retainTheirs,
      conflict: true,
      resolution_basis: "document_updated_at",
      retained_side: retainTheirs ? "theirs" : "ours",
    };
  }
  const retainTheirs =
    stableStringify(encodeItemScalarDecisionValue(theirs)).localeCompare(
      stableStringify(encodeItemScalarDecisionValue(ours)),
    ) < 0;
  return {
    value: retainTheirs ? theirs : ours,
    from_theirs: retainTheirs,
    conflict: true,
    resolution_basis: "stable_value_tiebreak",
    retained_side: retainTheirs ? "theirs" : "ours",
  };
}

function toMetadataRecord(document: ItemDocument): Record<string, unknown> {
  return { ...(document.metadata as unknown as Record<string, unknown>) };
}

/** Parse one merge side and reject values reserved for internal absence evidence. */
function parseItemMergeSide(
  raw: string,
  label: string,
  options: ItemDocumentFormatOptions,
): ItemDocument {
  try {
    const document = canonicalDocument(
      parseItemDocument(raw, { ...options, requireSupportedFormat: true }),
      options,
    );
    const reservedField = Object.entries(
      document.metadata as unknown as Record<string, unknown>,
    ).find(([, value]) => isItemScalarMissingValue(value))?.[0];
    if (reservedField !== undefined) {
      throw new TypeError(
        `metadata field ${reservedField} uses the reserved missing-scalar evidence marker`,
      );
    }
    return document;
  } catch (error) {
    if (error instanceof PmCliError && error.context?.code === "item_format_version_unsupported") throw error;
    throw new PmCliError(
      `Item merge input (${label}) is not a readable item document: ${String(error)}`,
      EXIT_CODE.GENERIC_FAILURE,
    );
  }
}

/**
 * Take up a branch whose text an older layout holds in its metadata. A field the branch left as the base has it is not
 * its edit, so the text it has beside that field is the one it means, also when it emptied a text of the base.
 */
function takeUpMergeSide(side: ItemDocument, base: ItemDocument): ItemDocument {
  const { body: field, ...metadata } = side.metadata as ItemMetadata & { body?: unknown };
  const isStale = [side.body, base.body].some((text) => text !== "") && field === (base.metadata as { body?: unknown }).body && withItemText(base) !== base;
  return isStale ? { metadata: metadata as ItemMetadata, body: side.body } : withItemText(side);
}

/**
 * Take up the base of a merge. Up to 2026.12.26 a write dropped a text that only the metadata held, so an empty branch
 * does not say that it was cleared. When neither branch has the field any more, a text that one of them has is kept.
 */
function takeUpMergeBase(base: ItemDocument, branches: readonly ItemDocument[]): ItemDocument {
  const taken = withItemText(base);
  const isUnsure = branches.some(({ body }) => body === "") && !branches.some(({ metadata }) => Object.hasOwn(metadata, "body"));
  return isUnsure ? { ...taken, body: base.body } : taken;
}

interface ItemMetadataMergeAccumulator {
  /** Merged metadata values keyed by canonical field name. */
  merged: Record<string, unknown>;
  /** Scalar fields where both sides diverged from the base. */
  conflictFields: string[];
  /** Scalar fields cleanly selected from the other branch. */
  fieldsFromTheirs: string[];
  /** Collection fields whose final union differs from ours. */
  unionFields: string[];
  /** Scalar decisions whose losing values must remain recoverable. */
  conflictDecisions: ItemMergeConflictDecision[];
}

/** Union one collection field with the element identity that field declares. */
function mergeUnionFieldValue(field: string, base: unknown, ours: unknown, theirs: unknown): unknown {
  if (field === "tests") return unionLinkedTests(base, ours, theirs);
  if (field === "deferred_fields") return unionDeferredFields(base, ours, theirs);
  if (field === "acceptance_criteria") {
    return unionCollection(splitAcceptanceCriteria(base), splitAcceptanceCriteria(ours), splitAcceptanceCriteria(theirs)).join("; ");
  }
  return unionCollection(base, ours, theirs);
}

/**
 * Merge deferral entries by their field (GH-1713), so the result never lists a
 * field twice. A deferral exists exactly while its field has no value, so an
 * entry on either side is kept and the caller's reconciliation against the
 * merged values (reconcileMergedDeferrals) decides: a value resolves it, while
 * a branch that removed the value (a restore) keeps it. When both sides changed
 * one field's reason differently, the stable value order picks one, so every
 * merge order yields the same document.
 */
function unionDeferredFields(base: unknown, ours: unknown, theirs: unknown): unknown[] {
  const byField = (value: unknown): Map<string, unknown> =>
    new Map((Array.isArray(value) ? value : []).map((entry) => [String((entry as { field?: unknown }).field), entry]));
  const [baseEntries, oursEntries, theirsEntries] = [byField(base), byField(ours), byField(theirs)];
  const merged: unknown[] = [];
  for (const field of [...new Set([...oursEntries.keys(), ...theirsEntries.keys()])].sort()) {
    const [baseEntry, oursEntry, theirsEntry] = [baseEntries.get(field), oursEntries.get(field), theirsEntries.get(field)];
    if (oursEntry === undefined || theirsEntry === undefined) {
      // Present on one side only: kept until a merged value resolves it.
      merged.push(oursEntry ?? theirsEntry);
      continue;
    }
    const outcome = mergeScalarThreeWay(baseEntry, oursEntry, theirsEntry, "ours");
    merged.push(outcome.conflict && stableStringify(theirsEntry).localeCompare(stableStringify(oursEntry)) < 0 ? theirsEntry : outcome.value);
  }
  return merged;
}

/** Merge one collection field and report whether the field was handled. */
function mergeItemUnionField(params: {
  field: string;
  baseValue: unknown;
  oursValue: unknown;
  theirsValue: unknown;
  unionFieldSet: ReadonlySet<string>;
  accumulator: ItemMetadataMergeAccumulator;
}): boolean {
  if (!params.unionFieldSet.has(params.field)) return false;
  const union = mergeUnionFieldValue(params.field, params.baseValue, params.oursValue, params.theirsValue);
  params.accumulator.merged[params.field] = union;
  if (!jsonEquals(union, params.oursValue)) {
    params.accumulator.unionFields.push(params.field);
  }
  return true;
}

/** Merge one scalar field while preserving conflict evidence. */
function mergeItemScalarField(params: {
  field: string;
  baseValue: unknown;
  oursValue: unknown;
  theirsValue: unknown;
  preferred: MergePreferredSide;
  conflictResolution: ItemScalarConflictResolution;
  oursUpdatedAt: string;
  theirsUpdatedAt: string;
  accumulator: ItemMetadataMergeAccumulator;
}): void {
  const outcome = mergeItemScalarThreeWay(
    params.baseValue,
    params.oursValue,
    params.theirsValue,
    params.preferred,
    params.conflictResolution,
    params.oursUpdatedAt,
    params.theirsUpdatedAt,
  );
  if (outcome.value !== undefined) {
    params.accumulator.merged[params.field] = outcome.value;
  }
  if (outcome.conflict) {
    params.accumulator.conflictFields.push(params.field);
    params.accumulator.conflictDecisions.push({
      field: params.field,
      base: encodeItemScalarDecisionValue(params.baseValue),
      ours: encodeItemScalarDecisionValue(params.oursValue),
      theirs: encodeItemScalarDecisionValue(params.theirsValue),
      retained: encodeItemScalarDecisionValue(outcome.value),
      discarded: encodeItemScalarDecisionValue(
        outcome.from_theirs ? params.oursValue : params.theirsValue,
      ),
      retained_side: outcome.retained_side,
      resolution_basis: outcome.resolution_basis,
    });
  } else if (outcome.from_theirs) {
    params.accumulator.fieldsFromTheirs.push(params.field);
  }
}

function mergeItemMetadataRecords(
  baseRecord: Record<string, unknown>,
  oursRecord: Record<string, unknown>,
  theirsRecord: Record<string, unknown>,
  preferred: MergePreferredSide,
  conflictResolution: ItemScalarConflictResolution,
  oursUpdatedAt: string,
  theirsUpdatedAt: string,
): ItemMetadataMergeAccumulator {
  const unionFieldSet = new Set<string>([
    ...ITEM_UNION_COLLECTION_FIELDS,
    ...ITEM_UNION_DELIMITED_FIELDS,
  ]);
  const latestFieldSet = new Set<string>(ITEM_LATEST_TIMESTAMP_FIELDS);
  const fieldNames = [
    ...new Set([...Object.keys(oursRecord), ...Object.keys(theirsRecord)]),
  ].sort((left, right) => left.localeCompare(right));
  const accumulator: ItemMetadataMergeAccumulator = {
    merged: {},
    conflictFields: [],
    fieldsFromTheirs: [],
    unionFields: [],
    conflictDecisions: [],
  };

  for (const field of fieldNames) {
    const baseValue = baseRecord[field];
    const oursValue = oursRecord[field];
    const theirsValue = theirsRecord[field];
    if (
      mergeItemUnionField({
        field,
        baseValue,
        oursValue,
        theirsValue,
        unionFieldSet,
        accumulator,
      })
    ) {
      // `fieldNames` is derived from both records' own keys, so a collection
      // reached here is declared by at least one side. Preserve even an empty
      // result (`tags` is required) so serialization never drops it.
      continue;
    }
    if (latestFieldSet.has(field)) {
      accumulator.merged[field] = latestTimestamp(oursValue, theirsValue);
      continue;
    }
    mergeItemScalarField({
      field,
      baseValue,
      oursValue,
      theirsValue,
      preferred,
      conflictResolution,
      oursUpdatedAt,
      theirsUpdatedAt,
      accumulator,
    });
  }
  reconcileMergedDeferrals(accumulator.merged);
  return accumulator;
}

/**
 * Rebase deferrals for one replayed history event (GH-1713). The replay's own
 * scalars can differ from the whole-document scalar winners (a restore on one
 * branch removes a value the other branch set), so the field-keyed union is
 * reconciled against the rebased replay state, never the full-document merge.
 */
function rebaseReplayDeferrals(
  replay: Record<string, unknown>,
  base: Record<string, unknown>,
  ours: Record<string, unknown>,
  theirs: Record<string, unknown>,
): void {
  const union = unionDeferredFields(base.deferred_fields, ours.deferred_fields, theirs.deferred_fields);
  replay.deferred_fields = union;
  reconcileMergedDeferrals(replay);
  if ((replay.deferred_fields as unknown[]).length === 0) delete replay.deferred_fields;
}

/** Drop merged deferrals whose field holds a concrete merged value, exactly as a write resolves them (GH-1713). */
function reconcileMergedDeferrals(merged: Record<string, unknown>): void {
  if (!Array.isArray(merged.deferred_fields)) return;
  merged.deferred_fields = merged.deferred_fields.filter(
    (entry) => !hasConcreteItemFieldValue(merged, String((entry as { field?: unknown }).field)),
  );
}

/**
 * Field-aware three-way merge of one tracker item document. Commutative
 * collections (notes, tags, tests, ...) union by element identity so
 * concurrent appends never conflict; `updated_at` resolves to the latest
 * timestamp so disjoint-field edits never collide on the shared freshness
 * scalar; every other metadata field and the body use classic three-way
 * resolution. Unresolvable both-sides-changed conflicts use the configured
 * scalar policy but remain reported in `conflict_fields`, and the merged output
 * is always canonically serialized — count-prefixed TOON array headers are
 * recomputed, so the hand-resolution corruption class (stale `notes[N]`
 * headers) cannot be produced by this merge.
 */
export function mergeItemDocuments(
  baseRaw: string,
  oursRaw: string,
  theirsRaw: string,
  options: ItemDocumentFormatOptions & {
    /** Side that wins unresolvable conflicts (default "ours"). */
    preferred?: MergePreferredSide;
    /** Direction-independent scalar selection used by the Git driver. */
    conflictResolution?: ItemScalarConflictResolution;
  } = {},
): ItemDocumentMergeResult {
  const preferred: MergePreferredSide = options.preferred ?? "ours";
  const conflictResolution = options.conflictResolution ?? "preferred_side";
  const oursAsStored = parseItemMergeSide(oursRaw, "ours", options);
  const theirsAsStored = parseItemMergeSide(theirsRaw, "theirs", options);
  if (baseRaw.trim().length === 0) {
    throw new PmCliError(
      "Duplicate item identity: add/add item documents have no common ancestor. Preserve both branches and assign distinct item ids before merging.",
      EXIT_CODE.CONFLICT,
      { code: "item_identity_conflict", item_id: oursAsStored.metadata.id },
    );
  }
  const baseAsStored = parseItemMergeSide(baseRaw, "base", options);
  const [base, ours, theirs] = [takeUpMergeBase(baseAsStored, [oursAsStored, theirsAsStored]), takeUpMergeSide(oursAsStored, baseAsStored), takeUpMergeSide(theirsAsStored, baseAsStored)];
  if (base.metadata.id !== ours.metadata.id || base.metadata.id !== theirs.metadata.id) {
    throw new PmCliError(
      "Duplicate or mismatched item identity: all merge sides must address the common ancestor's item id.",
      EXIT_CODE.CONFLICT,
      { code: "item_identity_conflict", item_id: base.metadata.id },
    );
  }

  const baseRecord = toMetadataRecord(base);
  const oursRecord = toMetadataRecord(ours);
  const theirsRecord = toMetadataRecord(theirs);
  const {
    merged,
    conflictFields,
    fieldsFromTheirs,
    unionFields,
    conflictDecisions,
  } = mergeItemMetadataRecords(
    baseRecord,
    oursRecord,
    theirsRecord,
    preferred,
    conflictResolution,
    ours.metadata.updated_at,
    theirs.metadata.updated_at,
  );

  const bodyOutcome = mergeItemScalarThreeWay(
    base.body,
    ours.body,
    theirs.body,
    preferred,
    conflictResolution,
    ours.metadata.updated_at,
    theirs.metadata.updated_at,
  );
  if (bodyOutcome.conflict) {
    conflictFields.push("body");
    conflictDecisions.push({
      field: "body",
      base: encodeItemScalarDecisionValue(base.body),
      ours: encodeItemScalarDecisionValue(ours.body),
      theirs: encodeItemScalarDecisionValue(theirs.body),
      retained: encodeItemScalarDecisionValue(bodyOutcome.value),
      discarded: encodeItemScalarDecisionValue(
        bodyOutcome.from_theirs ? ours.body : theirs.body,
      ),
      retained_side: bodyOutcome.retained_side,
      resolution_basis: bodyOutcome.resolution_basis,
    });
  } else if (bodyOutcome.from_theirs) {
    fieldsFromTheirs.push("body");
  }

  const mergedMetadata = merged as unknown as ItemMetadata;
  mergedMetadata.pm_format_version = normalizeItemFormatVersion(Math.max(...[base.metadata, ours.metadata, theirs.metadata, mergedMetadata].map(requiredItemFormatVersion)));
  const mergedRaw = serializeItemDocument(
    {
      metadata: mergedMetadata,
      body: bodyOutcome.value as string,
    },
    options,
  );
  return {
    merged: mergedRaw,
    conflict_fields: conflictFields,
    fields_from_theirs: fieldsFromTheirs,
    union_fields: unionFields,
    conflict_decisions: conflictDecisions,
    requested_preference: preferred,
    requested_preference_applied: conflictResolution === "preferred_side",
    conflict_resolution: conflictResolution,
  };
}

/** Documents the JSON document merge result payload exchanged by command, SDK, and package integrations. */
export interface JsonDocumentMergeResult {
  /** Serialized merged JSON document (two-space indent, trailing newline — the tracker's canonical config style). */
  merged: string;
  /** Dotted key paths where both sides changed to different values; resolved toward the preferred side. */
  conflict_paths: string[];
  /** Dotted key paths taken from the theirs side by clean three-way resolution. */
  paths_from_theirs: string[];
  /** Which side unresolvable conflicts were resolved toward. */
  preferred: MergePreferredSide;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonSide(raw: string, label: string): unknown {
  const conflictMarker = findFirstMergeConflictMarker(raw);
  if (conflictMarker) {
    throw new PmCliError(
      `JSON merge input (${label}) contains unresolved conflict markers at line ${conflictMarker.line}.`,
      EXIT_CODE.GENERIC_FAILURE,
    );
  }
  if (raw.trim().length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new PmCliError(
      `JSON merge input (${label}) is not valid JSON.`,
      EXIT_CODE.GENERIC_FAILURE,
    );
  }
}

function mergeAdditiveJsonArrays(
  base: unknown,
  ours: unknown,
  theirs: unknown,
): { merged: unknown[]; acceptedTheirs: boolean } | null {
  if (!Array.isArray(base) || !Array.isArray(ours) || !Array.isArray(theirs)) {
    return null;
  }
  const countEntries = (entries: unknown[]): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
      const identity = stableStringify(entry);
      counts.set(identity, (counts.get(identity) ?? 0) + 1);
    }
    return counts;
  };
  const baseCounts = countEntries(base);
  const oursCounts = countEntries(ours);
  const theirsCounts = countEntries(theirs);
  for (const [identity, baseCount] of baseCounts) {
    if (
      (oursCounts.get(identity) ?? 0) < baseCount ||
      (theirsCounts.get(identity) ?? 0) < baseCount
    ) {
      return null;
    }
  }
  const unmatchedOursCounts = new Map(oursCounts);
  const additionsFromTheirs: unknown[] = [];
  for (const entry of theirs) {
    const identity = stableStringify(entry);
    const unmatchedOursCount = unmatchedOursCounts.get(identity) ?? 0;
    if (unmatchedOursCount > 0) {
      unmatchedOursCounts.set(identity, unmatchedOursCount - 1);
    } else {
      additionsFromTheirs.push(entry);
    }
  }
  return {
    merged: [...ours, ...additionsFromTheirs],
    acceptedTheirs: additionsFromTheirs.length > 0,
  };
}

function mergeJsonObjects(
  base: unknown,
  ours: unknown,
  theirs: unknown,
  preferred: MergePreferredSide,
  pathPrefix: string,
  conflictPaths: string[],
  pathsFromTheirs: string[],
): Record<string, unknown> | null {
  if (!isPlainObject(ours) || !isPlainObject(theirs)) {
    return null;
  }
  const baseObject = isPlainObject(base) ? base : {};
  const merged: Record<string, unknown> = {};
  const keys = [
    ...new Set([...Object.keys(ours), ...Object.keys(theirs)]),
  ].sort((left, right) => left.localeCompare(right));
  for (const key of keys) {
    const childPath = pathPrefix.length > 0 ? `${pathPrefix}.${key}` : key;
    const child = mergeJsonKey(
      baseObject,
      ours,
      theirs,
      key,
      preferred,
      childPath,
      conflictPaths,
      pathsFromTheirs,
    );
    if (child !== undefined) {
      merged[key] = child;
    }
  }
  return merged;
}

function mergeJsonValue(
  base: unknown,
  ours: unknown,
  theirs: unknown,
  preferred: MergePreferredSide,
  pathPrefix: string,
  conflictPaths: string[],
  pathsFromTheirs: string[],
): unknown {
  if (jsonEquals(ours, theirs)) {
    return ours;
  }
  const additiveArrayMerge = mergeAdditiveJsonArrays(base, ours, theirs);
  if (additiveArrayMerge !== null) {
    if (additiveArrayMerge.acceptedTheirs) {
      pathsFromTheirs.push(pathPrefix);
    }
    return additiveArrayMerge.merged;
  }
  const mergedObject = mergeJsonObjects(
    base,
    ours,
    theirs,
    preferred,
    pathPrefix,
    conflictPaths,
    pathsFromTheirs,
  );
  if (mergedObject !== null) {
    return mergedObject;
  }
  const outcome = mergeScalarThreeWay(base, ours, theirs, preferred);
  if (outcome.conflict) {
    conflictPaths.push(pathPrefix);
  } else if (outcome.from_theirs) {
    pathsFromTheirs.push(pathPrefix);
  }
  return outcome.value;
}

function mergeJsonKey(
  base: Record<string, unknown>,
  ours: Record<string, unknown>,
  theirs: Record<string, unknown>,
  key: string,
  preferred: MergePreferredSide,
  childPath: string,
  conflictPaths: string[],
  pathsFromTheirs: string[],
): unknown {
  const inOurs = Object.prototype.hasOwnProperty.call(ours, key);
  const inTheirs = Object.prototype.hasOwnProperty.call(theirs, key);
  const inBase = Object.prototype.hasOwnProperty.call(base, key);
  if (inOurs && inTheirs) {
    return mergeJsonValue(
      base[key],
      ours[key],
      theirs[key],
      preferred,
      childPath,
      conflictPaths,
      pathsFromTheirs,
    );
  }
  if (inOurs) {
    // Present only in ours: either ours added it (keep) or theirs deleted it
    // (honor the delete when ours left it untouched from base).
    if (inBase && jsonEquals(base[key], ours[key])) {
      pathsFromTheirs.push(childPath);
      return undefined;
    }
    if (inBase) {
      conflictPaths.push(childPath);
      return preferred === "theirs" ? undefined : ours[key];
    }
    return ours[key];
  }
  // Present only in theirs (mirror of the branch above).
  if (inBase && jsonEquals(base[key], theirs[key])) {
    return undefined;
  }
  if (inBase) {
    conflictPaths.push(childPath);
    return preferred === "theirs" ? theirs[key] : undefined;
  }
  pathsFromTheirs.push(childPath);
  return theirs[key];
}

/**
 * Key-level three-way merge for the tracker's JSON configuration artifacts.
 * Nested objects merge recursively per key, while arrays compose only when
 * both branches preserve every base element and contribute additive entries.
 * Removals or edits retain scalar three-way conflict semantics. The output is
 * always valid JSON, so merged configuration cannot regress into the
 * silent-defaults fallback that raw conflict markers cause.
 */
export function mergeJsonDocuments(
  baseRaw: string,
  oursRaw: string,
  theirsRaw: string,
  options: {
    /** Side that wins unresolvable conflicts (default "ours"). */
    preferred?: MergePreferredSide;
  } = {},
): JsonDocumentMergeResult {
  const preferred: MergePreferredSide = options.preferred ?? "ours";
  const base = parseJsonSide(baseRaw, "base");
  const ours = parseJsonSide(oursRaw, "ours");
  const theirs = parseJsonSide(theirsRaw, "theirs");
  const conflictPaths: string[] = [];
  const pathsFromTheirs: string[] = [];
  const merged = mergeJsonValue(
    base,
    ours,
    theirs,
    preferred,
    "",
    conflictPaths,
    pathsFromTheirs,
  );
  return {
    merged: `${JSON.stringify(merged ?? null, null, 2)}\n`,
    conflict_paths: conflictPaths,
    paths_from_theirs: pathsFromTheirs,
    preferred,
  };
}

/** Internal helpers exported only for focused tests. */
export const _testOnly = { collectUnionInexactIndexes, normalizationApplies, repairRecursAfterRuns };
