/**
 * @module sdk/transactions/dependent-record
 *
 * What a receipt keeps of a dependent that a closing row unblocks, and how it
 * returns to the item (pm-22pvb2). The record holds the blocked fields, so an
 * undo never rebuilds them from a history that another writer, a compaction or
 * a kill between the two files of a write may have changed.
 */
import { hashDocument } from "../../core/history/history.js";
import { EMPTY_REPLAY_DOCUMENT, lenientApplyReplayPatch, type ReplayDocument } from "../../core/history/replay.js";
import { isSingleFileItemId } from "../../core/store/paths.js";
import type { ItemMutationOutcome } from "../../core/store/item-store.js";
import type { Dependency, HistoryEntry, ItemDocument, ItemMetadata } from "../../types/index.js";

const SCALARS = ["status", "blocked_by", "blocked_reason", "unblock_note"] as const;
const FIELDS = [...SCALARS, "dependencies"] as const;

/** A dependent as it was right before a step unblocked it. */
export interface RecordedDependent {
  /** The id its file and its history are stored under. */
  target_id: string;
  /** Tells the item from another one that a peer created at its id later. */
  created_at: string;
  /** Its last activity, which it has again once it equals the recorded item. */
  updated_at: string;
  /** Hash of the whole item, to tell whether it equals the recorded one. */
  item_hash: string;
  /** Entries its history had. A marker before them belongs to an earlier attempt of the transaction. */
  history_length: number;
  /** The fields that unblocking changes. */
  blocked: Pick<ItemMetadata, (typeof FIELDS)[number]>;
}

/** What unblocking writes: the open status, and a note that begins with the closure. */
export interface UnblockedState {
  /** The open status of the workspace. */
  status: string;
  /** How the note of the unblocking begins. */
  note: string;
}

/** Describe a dependent for the receipt of the step that is about to unblock it. */
export function describeDependent(id: string, document: ItemDocument, historyLength: number): RecordedDependent {
  const { metadata } = document;
  const blocked = Object.fromEntries(FIELDS.filter((field) => metadata[field] !== undefined).map((field) => [field, structuredClone(metadata[field])])) as RecordedDependent["blocked"];
  return { target_id: id, created_at: metadata.created_at, updated_at: metadata.updated_at, item_hash: hashDocument(document), history_length: historyLength, blocked };
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether a value of a journal is a record as {@link describeDependent} makes it. */
export function isRecordedDependent(value: unknown): value is RecordedDependent {
  if (!isRecord(value) || !isRecord(value.blocked)) return false;
  const { target_id: id, created_at: created, updated_at: updated, item_hash: hash, history_length: length, blocked: { status, dependencies, ...scalars } } = value;
  return typeof id === "string" && isSingleFileItemId(id) && typeof length === "number" &&
    [created, updated, hash, status].every((text) => typeof text === "string") &&
    Object.values(scalars).every((text) => typeof text === "string") &&
    (dependencies === undefined || (Array.isArray(dependencies) && dependencies.every((link) => isRecord(link) && typeof link.id === "string" && typeof link.kind === "string")));
}

/** Whether an item still waits exactly as recorded, so nobody has blocked it for another reason since. */
export function isBlockedAsRecorded(metadata: ItemMetadata, { created_at: created, blocked }: RecordedDependent): boolean {
  return metadata.created_at === created && metadata.status === blocked.status && metadata.blocked_by === blocked.blocked_by && metadata.blocked_reason === blocked.blocked_reason;
}

const normalizeId = (id: string): string => id.trim().toLowerCase();

/** The items that these fields make an item wait for, by the scalar and by links. */
function blockersOf({ blocked_by: scalar, dependencies = [] }: Partial<ItemMetadata>): string[] {
  const linked = dependencies.filter((link) => link.kind === "blocked_by").map((link) => link.id);
  return [...linked, ...(scalar === undefined ? [] : [scalar])].map(normalizeId);
}

/** What an entry of a dependent's history is to a step: its unblocking, the return of that, or another write of its transaction. */
export type DependentMark = "written" | "returned" | "own" | undefined;

/**
 * Whether another writer made a dependent wait again for something it had
 * waited for, in the entries from this index on. It follows what the item was
 * after each entry. A blocker that is taken off although no entry had put it on
 * follows a write that a kill kept out of the history, which was the return.
 */
function waitedAgain(history: readonly HistoryEntry[], from: number, record: RecordedDependent, markOf: (entry: HistoryEntry) => DependentMark): boolean {
  const recorded = blockersOf(record.blocked);
  const read = (document: ReplayDocument, { patch, op }: HistoryEntry): ReplayDocument => lenientApplyReplayPatch(document, patch, op).document;
  let current = history.slice(0, from).reduce(read, EMPTY_REPLAY_DOCUMENT);
  // The step left it waiting for nothing, also where its entry is missing.
  const { blocked_by: _scalar, dependencies = [], ...others } = current.metadata as Partial<ItemMetadata>;
  current = { ...current, metadata: { ...others, dependencies: dependencies.filter((link) => link.kind !== "blocked_by") } };
  let isWaiting = false;
  return history.slice(from).some((entry) => {
    const isUnexplained = current.metadata.blocked_by === undefined && entry.patch.some(({ op, path }) => path === "/metadata/blocked_by" && op !== "add");
    current = read(current, entry);
    const wasWaiting = isWaiting;
    isWaiting = blockersOf(current.metadata).some((id) => recorded.includes(id));
    return markOf(entry) === undefined && (isUnexplained || (isWaiting && !wasWaiting));
  });
}

/**
 * How far a step got on a dependent. A returned one has nothing left to undo:
 * the step returned it, or another writer made it wait again since, so that the
 * end of this wait is up to them.
 */
export type DependentProgress = "unwritten" | "written" | "returned";

/**
 * Judge how far a step got on a dependent, from its history and from the item.
 * The last entry of the step itself decides, unless another writer took the
 * wait over since, or started from the recorded item, which had returned then.
 *
 * Without an entry of the step, because of a kill between the item and its
 * history or a forced rewrite, the note of the unblocking on the item decides.
 */
export function judgeDependentProgress(record: RecordedDependent, { status, unblock_note: note }: ItemMetadata, unblocked: UnblockedState, history: readonly HistoryEntry[], markOf: (entry: HistoryEntry) => DependentMark): DependentProgress {
  const { blocked, item_hash: recorded, history_length: length } = record;
  const since = history.slice(length);
  const marks = since.map(markOf);
  const at = Math.max(marks.lastIndexOf("written"), marks.lastIndexOf("returned"));
  if (marks[at] === "returned") return "returned";
  if (at >= 0) {
    const isReturned = since.some((entry, index) => index > at && marks[index] === undefined && entry.before_hash === recorded);
    return isReturned || waitedAgain(history, length + at + 1, record, markOf) ? "returned" : "written";
  }
  // An item that came back to the recorded state starts over from there.
  const later = since.slice(since.map((entry) => entry.after_hash).lastIndexOf(recorded) + 1);
  if (note?.startsWith(unblocked.note) !== true || later.some((entry) => entry.before_hash === recorded)) return "unwritten";
  if (note !== blocked.unblock_note) return waitedAgain(history, history.length - later.length, record, markOf) ? "returned" : "written";
  const isOpenedSince = later.some(({ patch }) => patch.some(({ path, value }) => path === "/metadata/status" && value === unblocked.status));
  return status !== blocked.status && !isOpenedSince ? "written" : "unwritten";
}

const isLinked = (links: readonly Dependency[], { id, kind }: Dependency): boolean => links.some((link) => link.id === id && link.kind === kind);

/**
 * Give each field that unblocking changed its recorded value, unless someone
 * changed it since. An item that then equals the recorded one keeps the time of
 * its last activity too, so an earlier row of the batch can be undone on it.
 */
export function returnBlockedFields({ metadata, body }: ItemDocument, { blocked, updated_at: updatedAt, item_hash: hash }: RecordedDependent, unblocked: UnblockedState): ItemMutationOutcome {
  const isAsUnblocked = {
    status: metadata.status === unblocked.status,
    blocked_by: metadata.blocked_by === undefined,
    blocked_reason: metadata.blocked_reason === undefined,
    unblock_note: metadata.unblock_note?.startsWith(unblocked.note) === true,
  };
  const changedFields: string[] = SCALARS.filter((field) => isAsUnblocked[field] && metadata[field] !== blocked[field]);
  for (const field of changedFields) Reflect.set(metadata, field, Reflect.get(blocked, field));
  // Unblocking removes every blocked_by link. Another writer can have added links meanwhile, which stay.
  const links = metadata.dependencies ?? [];
  const removed = (blocked.dependencies ?? []).filter((link) => link.kind === "blocked_by" && !isLinked(links, link));
  if (removed.length > 0) {
    metadata.dependencies = [...links, ...removed];
    changedFields.push("dependencies");
  }
  const isRestored = hashDocument({ metadata: { ...metadata, updated_at: updatedAt }, body }) === hash;
  return { changedFields, ...(isRestored ? { updatedAt } : {}) };
}
