/**
 * @module sdk/transactions/dependent-record
 *
 * What a receipt keeps of a dependent that a closing row unblocks, and how it
 * returns to the item (pm-22pvb2). The record holds the blocked fields, so an
 * undo never rebuilds them from a history that another writer, a compaction or
 * a kill between the two files of a write may have changed.
 */
import { hashDocument } from "../../core/history/history.js";
import { lenientApplyReplayPatch, type ReplayDocument } from "../../core/history/replay.js";
import { isSingleFileItemId } from "../../core/store/paths.js";
import type { ItemMutationOutcome } from "../../core/store/item-store.js";
import type { Dependency, HistoryEntry, ItemDocument, ItemMetadata } from "../../types/index.js";

const SCALARS = ["status", "blocked_by", "blocked_reason", "unblock_note"] as const;
const FIELDS = [...SCALARS, "dependencies"] as const;

/** A dependent as it was right before a step unblocked it. */
export interface RecordedDependent {
  /** The id its file and its history are stored under. */
  target_id: string;
  /** The id the item itself has, which a file from outside can spell differently. */
  item_id: string;
  /** Tells the item from another one that a peer created at its id later. */
  created_at: string;
  /** Its last activity, which it has again once it equals the recorded item. */
  updated_at: string;
  /** Hash of the whole item, to tell whether it equals the recorded one. */
  item_hash: string;
  /** Entries its history had. A marker before them belongs to an earlier attempt of the transaction. */
  history_length: number;
  /** The open status that the unblocking gives it, which the workspace can rename before an undo. */
  open_status: string;
  /** The fields that unblocking changes. */
  blocked: Pick<ItemMetadata, (typeof FIELDS)[number]>;
}

/** The closure that a step unblocked its dependents for. */
export interface Closure {
  /** The item it closed. */
  id: string;
  /** How the note of the unblocking begins. */
  note: string;
}

/** Describe a dependent for the receipt of the step that is about to unblock it. */
export function describeDependent(id: string, document: ItemDocument, historyLength: number, openStatus: string): RecordedDependent {
  const { metadata } = document;
  // As the journal stores it: a link of an earlier version has an author that is undefined.
  const blocked = JSON.parse(JSON.stringify(Object.fromEntries(FIELDS.map((field) => [field, metadata[field]])))) as RecordedDependent["blocked"];
  return { target_id: id, item_id: metadata.id, created_at: metadata.created_at, updated_at: metadata.updated_at, item_hash: hashDocument(document), history_length: historyLength, open_status: openStatus, blocked };
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether a value of a journal is a record as {@link describeDependent} makes it. */
export function isRecordedDependent(value: unknown): value is RecordedDependent {
  if (!isRecord(value) || !isRecord(value.blocked)) return false;
  const { target_id: id, item_id: itemId, created_at: created, updated_at: updated, item_hash: hash, history_length: length, open_status: open, blocked: { status, dependencies, ...scalars } } = value;
  return typeof id === "string" && isSingleFileItemId(id) && typeof length === "number" && Number.isSafeInteger(length) && length >= 0 &&
    [itemId, created, updated, hash, open, status].every((text) => typeof text === "string") &&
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

const WAIT_PATH = /^(?:\/metadata(?:\/(?:status|blocked_by|dependencies)(?:\/.*)?)?)?$/u;

/**
 * Whether another writer ended a wait that a dependent had again, in the entries
 * since the step unblocked it. It follows the item through the entries. They
 * took a blocker off, or gave the item another status and left the blocker
 * linked. An item they linked to all of its blockers again without blocking it
 * keeps their status as well, because no wait is missing. A blocker that is
 * taken off although no entry had put it on follows a write that a kill kept out
 * of the history, which was the return. The closed item is always one of its
 * blockers, and the one that an item waits for which is blocked and names none:
 * the link can be on that side alone.
 */
function endedWait(entries: readonly HistoryEntry[], { blocked }: RecordedDependent, closedId: string, markOf: (entry: HistoryEntry) => DependentMark): boolean {
  const closed = normalizeId(closedId);
  const recorded = [...blockersOf(blocked), closed];
  const waitsOf = (metadata: Partial<ItemMetadata>): string[] => {
    const named = blockersOf(metadata);
    return named.length === 0 && metadata.status === blocked.status ? [closed] : named.filter((id) => recorded.includes(id));
  };
  // The step left the item waiting for nothing.
  let current: ReplayDocument = { metadata: { dependencies: (blocked.dependencies ?? []).filter((link) => link.kind !== "blocked_by") }, body: "" };
  let waits: string[] = [];
  return entries.some((entry) => {
    const patch = entry.patch.filter(({ path }) => WAIT_PATH.test(path));
    const isUnexplained = current.metadata.blocked_by === undefined && patch.some(({ op, path }) => path === "/metadata/blocked_by" && op !== "add");
    const [earlier, wasBlocked] = [waits, current.metadata.status === blocked.status];
    current = lenientApplyReplayPatch(current, patch, entry.op).document;
    const isBlocked = current.metadata.status === blocked.status;
    waits = waitsOf(current.metadata);
    if (markOf(entry) !== undefined || patch.length === 0) return false;
    const isLinkedOnly = !isBlocked && recorded.every((id) => waits.includes(id));
    return isUnexplained || isLinkedOnly || earlier.some((id) => (wasBlocked && !isBlocked) || !waits.includes(id));
  });
}

/**
 * How far a step got on a dependent. A returned one has nothing left to undo:
 * the step returned it, or it waited again since and another writer ended that
 * wait, which is their decision.
 */
export type DependentProgress = "unwritten" | "written" | "returned";

/**
 * Judge how far a step got on a dependent, from its history and from the item.
 * The last entry of the step itself decides, unless another writer ended a wait
 * since, or started from the recorded item, which had returned then.
 *
 * Without an entry of the step, because of a kill between the item and its
 * history or a forced rewrite, the note of the unblocking on the item decides.
 */
export function judgeDependentProgress(record: RecordedDependent, { status, unblock_note: note }: ItemMetadata, closure: Closure, history: readonly HistoryEntry[], markOf: (entry: HistoryEntry) => DependentMark): DependentProgress {
  const { blocked, item_hash: recorded, history_length: length, open_status: open } = record;
  const since = history.slice(length);
  const marks = since.map(markOf);
  const at = Math.max(marks.lastIndexOf("written"), marks.lastIndexOf("returned"));
  if (marks[at] === "returned") return "returned";
  if (at >= 0) {
    const isReturned = since.some((entry, index) => index > at && marks[index] === undefined && entry.before_hash === recorded);
    return isReturned || endedWait(since.slice(at + 1), record, closure.id, markOf) ? "returned" : "written";
  }
  // An item that came back to the recorded state starts over from there.
  const later = since.slice(since.map((entry) => entry.after_hash).lastIndexOf(recorded) + 1);
  if (note?.startsWith(closure.note) !== true || later.some((entry) => entry.before_hash === recorded)) return "unwritten";
  if (note !== blocked.unblock_note) return endedWait(later, record, closure.id, markOf) ? "returned" : "written";
  const isOpenedSince = later.some(({ patch }) => patch.some(({ path, value }) => path === "/metadata/status" && value === open));
  return status !== blocked.status && !isOpenedSince ? "written" : "unwritten";
}

const setsStatus = ({ patch }: HistoryEntry): boolean => patch.some(({ path }) => path === "/metadata/status");

/**
 * Whether a dependent that is blocked as recorded waits because the step
 * returned it: its entry blocked the item, or the unblocking is the last that
 * set the status, so that a kill lost the entry of the return. A wait that
 * somebody else began is no return.
 */
export function waitsByReturn({ history_length: length }: RecordedDependent, history: readonly HistoryEntry[], markOf: (entry: HistoryEntry) => DependentMark): boolean {
  const since = history.slice(length);
  const marks = since.map(markOf);
  const at = Math.max(marks.lastIndexOf("written"), marks.lastIndexOf("returned"));
  return at >= 0 && setsStatus(since[at]!) && !since.slice(at + 1).some(setsStatus);
}

const isLinked = (links: readonly Dependency[], { id, kind }: Dependency): boolean => links.some((link) => link.id === id && link.kind === kind);

/**
 * Give each field that unblocking changed its recorded value, unless someone
 * changed it since. An item that then equals the recorded one keeps the time of
 * its last activity too, so an earlier row of the batch can be undone on it.
 */
export function returnBlockedFields({ metadata, body }: ItemDocument, { blocked, open_status: open, updated_at: updatedAt, item_hash: hash }: RecordedDependent, unblockedNote: string): ItemMutationOutcome {
  const isAsUnblocked = {
    status: metadata.status === open,
    blocked_by: metadata.blocked_by === undefined,
    blocked_reason: metadata.blocked_reason === undefined,
    unblock_note: metadata.unblock_note?.startsWith(unblockedNote) === true,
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
