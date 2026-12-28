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
import { isExternalDependencySourceKind } from "../../core/item/dependency-reference.js";
import { normalizeItemId } from "../../core/item/id.js";
import { isCloseStatus, normalizeStatusForRegistry, normalizeStatusInput } from "../../core/item/status.js";
import type { DependentChange } from "../../core/checkpoint/mutation-context.js";
import type { RuntimeStatusRegistry } from "../../core/schema/runtime-schema.js";
import { isSingleFileItemId } from "../../core/store/paths.js";
import type { ItemMutationOutcome } from "../../core/store/item-store.js";
import type { Dependency, HistoryEntry, ItemDocument, ItemMetadata, ItemStatus } from "../../types/index.js";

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
  /** Time of the last of them, which finds it again where a merge sorted others in before it or a compaction dropped some. */
  history_end?: string;
  /** Whether a link of the closed item made it wait, whatever its own fields name. */
  is_linked: boolean;
  /** The open status that the unblocking gives it, which the workspace can rename before an undo. */
  open_status: string;
  /** The note that the unblocking leaves on it. One that somebody changed is theirs. */
  open_note: string;
  /** Every item it waited for. A link that only the other side holds is in no field of its own. */
  blocker_ids: string[];
  /** The fields that unblocking changes. */
  blocked: Pick<ItemMetadata, (typeof FIELDS)[number]>;
}

/** The closure that a step unblocked its dependents for, and how the workspace reads the fields of an item now. */
export interface Closure {
  /** The item it closed. */
  id: string;
  /** How the note of the unblocking begins, also where somebody changed the rest of it. */
  note: string;
  /** The statuses, which can have other names than when the step ran. */
  statuses: RuntimeStatusRegistry;
  /** The prefix that an id can be written without. */
  idPrefix: string;
}

/**
 * Describe a dependent for the receipt of the step that is about to unblock it.
 *
 * @param id - The id its file is stored under, which the item itself can spell differently.
 */
export function describeDependent(id: string, document: ItemDocument, history: readonly HistoryEntry[], { status, note, blockers, isLinked }: Omit<DependentChange, "id"> & { isLinked: boolean }): RecordedDependent {
  const { metadata } = document;
  // As the journal stores it: a link of an earlier version has an author that is undefined.
  const blocked = JSON.parse(JSON.stringify(Object.fromEntries(FIELDS.map((field) => [field, metadata[field]])))) as RecordedDependent["blocked"];
  const last = history.at(-1);
  return { target_id: id, item_id: metadata.id, created_at: metadata.created_at, updated_at: metadata.updated_at, item_hash: hashDocument(document), history_length: history.length, ...(last === undefined ? {} : { history_end: last.ts }), is_linked: isLinked, open_status: status, open_note: note, blocker_ids: [...blockers], blocked };
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether a value of a journal is a record as {@link describeDependent} makes it. */
export function isRecordedDependent(value: unknown): value is RecordedDependent {
  if (!isRecord(value) || !isRecord(value.blocked)) return false;
  const { target_id: id, item_id: itemId, created_at: created, updated_at: updated, item_hash: hash, history_length: length, history_end: end = "", is_linked: isLinked, open_status: open, open_note: note, blocker_ids: blockers, blocked: { status, dependencies, ...scalars } } = value;
  return typeof id === "string" && isSingleFileItemId(id) && typeof length === "number" && Number.isSafeInteger(length) && length >= 0 && typeof isLinked === "boolean" &&
    Array.isArray(blockers) && [itemId, created, updated, hash, end, open, note, status, ...blockers, ...Object.values(scalars)].every((text) => typeof text === "string") &&
    (dependencies === undefined || (Array.isArray(dependencies) && dependencies.every((link) => isRecord(link) && typeof link.id === "string" && typeof link.kind === "string")));
}

/** Whether an item still waits exactly as recorded, so nobody has blocked it for another reason since. */
export function isBlockedAsRecorded(metadata: ItemMetadata, { created_at: created, blocked }: RecordedDependent): boolean {
  return metadata.created_at === created && metadata.status === blocked.status && metadata.blocked_by === blocked.blocked_by && metadata.blocked_reason === blocked.blocked_reason;
}

/** Whether a status makes an item wait. */
export function isBlockedStatus(status: ItemStatus, statuses: RuntimeStatusRegistry): boolean {
  return statuses.blocked_statuses.has(normalizeStatusForRegistry(status, statuses));
}

/** Whether a status is the one that the unblocking gave, also under a name it has since. */
function isOpenedStatus(status: ItemStatus, { open_status: open }: RecordedDependent, { statuses }: Closure): boolean {
  return normalizeStatusForRegistry(status, statuses) === normalizeStatusForRegistry(open, statuses);
}

const isExternal = ({ source_kind: sourceKind }: Dependency): boolean => isExternalDependencySourceKind(sourceKind);

/** The items of this workspace that these fields make an item wait for, by the scalar and by links. A link into another workspace can name one of the same id. */
function blockersOf({ blocked_by: scalar, dependencies = [] }: Partial<ItemMetadata>, { idPrefix }: Closure): string[] {
  const linked = dependencies.filter((link) => link.kind === "blocked_by" && !isExternal(link)).map((link) => link.id);
  return [...linked, ...(scalar === undefined ? [] : [scalar])].map((id) => normalizeItemId(id, idPrefix));
}

/** Whether these fields name anything that an item waits for, in this workspace or outside. */
function namesBlocker({ blocked_by: scalar, dependencies = [] }: Partial<ItemMetadata>): boolean {
  return scalar !== undefined || dependencies.some((link) => link.kind === "blocked_by");
}

/** Where the entry is that was the last one when the receipt named the item, or -1 where none was or it is gone. */
function lastRecordedIndex(history: readonly HistoryEntry[], { history_length: length, history_end: end }: RecordedDependent): number {
  return history[length - 1]?.ts === end ? length - 1 : history.map(({ ts }) => ts).lastIndexOf(end!);
}

/** The entries from the one on that was the last when the receipt named the item, or none where that one is gone. */
export function entriesFromRecorded(record: RecordedDependent, history: readonly HistoryEntry[]): readonly HistoryEntry[] {
  const last = lastRecordedIndex(history, record);
  return last < 0 ? [] : history.slice(last);
}

/**
 * The entries of the item an id holds now. A create or import that brings a
 * deleted item's tombstone back to life starts a new item at the same id
 * (another writer's replacement); a restore continues the item it restores,
 * and an import into a live item stays in its item. The tombstone is judged by
 * the latest entry that changed the item: one whose before and after hashes
 * are equal, such as a history_redact audit, changes nothing and cannot hide a
 * delete. Ownership, markers and closure are judged on this item, while the
 * canonical verifier still judges the whole stream.
 */
export function currentIncarnation(history: readonly HistoryEntry[]): readonly HistoryEntry[] {
  let start = 0;
  let latestChange: HistoryEntry | undefined;
  for (const [index, entry] of history.entries()) {
    if ((entry.op === "create" || entry.op === "import") && latestChange?.op === "delete") start = index;
    if (entry.before_hash !== entry.after_hash) latestChange = entry;
  }
  return history.slice(start);
}

/**
 * Whether an item with the recorded creation time is another one all the same,
 * as after an import that kept the time: it began after the last recorded entry.
 * Where the receipt could read no entry, a repair can bring earlier ones back,
 * so it is another one only where it began after the step had unblocked the
 * recorded one. Until then the creation time alone tells.
 */
export function isReplacedSince(record: RecordedDependent, history: readonly HistoryEntry[], markOf: (entry: HistoryEntry) => DependentMark): boolean {
  const start = history.length - currentIncarnation(history).length;
  const known = record.history_end === undefined ? history.map(markOf).lastIndexOf("written") : Math.max(lastRecordedIndex(history, record), 0);
  return known >= 0 && start > known;
}

/** What an entry of a dependent's history is to a step: its unblocking, the return of that, or another write of its transaction. */
export type DependentMark = "written" | "returned" | "own" | undefined;

const WAIT_PATH = /^(?:\/metadata(?:\/(?:status|blocked_by|dependencies)(?:\/.*)?)?)?$/u;

/** Whether an item is blocked, which of its recorded blockers it names, and what it waits for: those, or the closed item where it names none. */
interface Wait { isBlocked: boolean; named: string[]; all: string[] }

/**
 * Tell what makes an item wait, by the fields it has at one moment.
 *
 * @param own - The blockers that the recorded item named, and the closed item.
 */
function waitReader(own: readonly string[], { blocker_ids: blockerIds, is_linked: isLinked }: RecordedDependent, closure: Closure): (metadata: Partial<ItemMetadata>) => Wait {
  const recorded = [...own, ...blockerIds.map((id) => normalizeItemId(id, closure.idPrefix))];
  const unnamed = isLinked ? [normalizeItemId(closure.id, closure.idPrefix)] : [];
  return (metadata) => {
    const isBlocked = metadata.status !== undefined && isBlockedStatus(metadata.status, closure.statuses);
    // A blocker that only its own link had named is one again where the item is blocked, not by a link alone.
    const known = isBlocked ? recorded : own;
    const named = blockersOf(metadata, closure).filter((id) => known.includes(id));
    return { isBlocked, named, all: isBlocked && !namesBlocker(metadata) ? unnamed : named };
  };
}

/**
 * Whether another writer ended a wait that a dependent had again, in the entries
 * since the step unblocked it. It follows the item through the entries. They
 * took a blocker off, or gave the item another status and left the blocker
 * linked. An item they linked to all of its blockers again without blocking it
 * keeps their status as well, because no wait is missing. A blocker that is
 * taken off although no entry had put it on follows a write that a kill kept out
 * of the history, which was the return. The closed item is always one of its
 * blockers, and the one that an item waits for which is blocked and names none,
 * unless only the item itself held the link: nobody then blocked it for the closed
 * one. That wait goes on when the item names another blocker next.
 */
function endedWait(entries: readonly HistoryEntry[], record: RecordedDependent, closure: Closure, markOf: (entry: HistoryEntry) => DependentMark): boolean {
  const own = [...blockersOf(record.blocked, closure), normalizeItemId(closure.id, closure.idPrefix)];
  const waitOf = waitReader(own, record, closure);
  // The step left the item waiting for nothing.
  let current: ReplayDocument = { metadata: { dependencies: (record.blocked.dependencies ?? []).filter((link) => link.kind !== "blocked_by") }, body: "" };
  let wait = waitOf(current.metadata);
  return entries.some((entry) => {
    const patch = entry.patch.filter(({ path }) => WAIT_PATH.test(path));
    const isUnexplained = current.metadata.blocked_by === undefined && patch.some(({ op, path }) => path === "/metadata/blocked_by" && op !== "add");
    const earlier = wait;
    current = lenientApplyReplayPatch(current, patch, entry.op).document;
    wait = waitOf(current.metadata);
    if (markOf(entry) !== undefined || patch.length === 0) return false;
    const isLinkedOnly = !wait.isBlocked && own.every((id) => wait.named.includes(id));
    const isUnblocked = earlier.isBlocked && !wait.isBlocked && earlier.all.length > 0;
    return isUnexplained || isLinkedOnly || isUnblocked || earlier.named.some((id) => !wait.all.includes(id));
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
  const { blocked, item_hash: recorded } = record;
  const since = history.slice(lastRecordedIndex(history, record) + 1);
  const marks = since.map(markOf);
  const at = Math.max(marks.lastIndexOf("written"), marks.lastIndexOf("returned"));
  if (marks[at] === "returned") return "returned";
  if (at >= 0) {
    const isReturned = since.some((entry, index) => index > at && marks[index] === undefined && entry.before_hash === recorded);
    return isReturned || endedWait(since.slice(at + 1), record, closure, markOf) ? "returned" : "written";
  }
  // An item that came back to the recorded state starts over from there.
  const later = since.slice(since.map((entry) => entry.after_hash).lastIndexOf(recorded) + 1);
  if (note?.startsWith(closure.note) !== true || later.some((entry) => entry.before_hash === recorded)) return "unwritten";
  if (note !== blocked.unblock_note) return endedWait(later, record, closure, markOf) ? "returned" : "written";
  const isOpenedSince = later.some(({ patch }) => patch.some(({ path, value }) => path === "/metadata/status" && isOpenedStatus(value as ItemStatus, record, closure)));
  return !isBlockedStatus(status, closure.statuses) && !isOpenedSince ? "written" : "unwritten";
}

const setsStatus = ({ patch }: HistoryEntry): boolean => patch.some(({ path }) => path === "/metadata/status");

/**
 * Whether a dependent that is blocked as recorded waits because the step
 * returned it: its entry blocked the item, or the unblocking is the last that
 * set the status, so that a kill lost the entry of the return. A wait that
 * somebody else began is no return.
 */
export function waitsByReturn(record: RecordedDependent, history: readonly HistoryEntry[], markOf: (entry: HistoryEntry) => DependentMark): boolean {
  const since = history.slice(lastRecordedIndex(history, record) + 1);
  const marks = since.map(markOf);
  const at = Math.max(marks.lastIndexOf("written"), marks.lastIndexOf("returned"));
  return at >= 0 && setsStatus(since[at]!) && !since.slice(at + 1).some(setsStatus);
}

/**
 * Whether an entry closed the item, also one that was closed already. An entry
 * holds what the write itself changed, also in a file edited by hand before.
 */
export function closesItem({ op, patch }: HistoryEntry, statuses: RuntimeStatusRegistry): boolean {
  return op === "close" || patch.some(({ path, value }) => path === "/metadata/status" && isCloseStatus(value, statuses));
}

/** Operations that record what an item's file held already, which tells nothing about when it got that. */
const MAINTENANCE = /^(?:history_|merge_reconcile$)/u;

const STATUS_PATH = /^(?:\/metadata(?:\/status)?)?$/u;

/** An entry that gave an item a status, with the one it had before where the entries tell. */
interface GivenStatus { index: number; ts: string; op: string; status: unknown; earlier: unknown; isNew: boolean }

/**
 * The entries that gave an item a status. A deleted one keeps what it had, for
 * the case that it returns; an entry can also begin another item at its id.
 *
 * @param isGone - Whether no item was there before the first entry.
 */
function givenStatuses(history: readonly HistoryEntry[], isGone: boolean): GivenStatus[] {
  let isMissing = isGone;
  let earlier: unknown;
  let current: ReplayDocument = { metadata: {}, body: "" };
  return history.flatMap((entry, index) => {
    const { ts, op } = entry;
    const patch = entry.patch.filter(({ path }) => STATUS_PATH.test(path));
    if (patch.length === 0) return [];
    const isNew = isMissing && (op === "create" || op === "import");
    current = lenientApplyReplayPatch(current, patch, op).document;
    const { status } = current.metadata;
    isMissing = status === undefined;
    if (isMissing) return [];
    const change = { index, ts, op, status, earlier, isNew };
    earlier = status;
    return [change];
  });
}

/**
 * Whether somebody can have blocked an item since a closure, or since a receipt
 * named it: an entry gave it a status that blocks where the last one it had does
 * not, or began another item at its id with such a status. The status alone
 * decides, so an item that was blocked before stays one the closure unblocks,
 * whatever it names since.
 *
 * The receipt names only items that were blocked then. Where an entry after that
 * follows a status that is missing or unknown, or records what the file held, it
 * shows nothing new. The first one follows what the last recorded entry left, unless
 * its hash shows that it found the blocked item itself, or a file that had changed
 * without an entry. A closure alone proves nothing about an item. There an entry
 * since, or of the same moment, has to follow a status that blocks: otherwise the
 * wait can be younger, as after a compaction, and the item is left alone.
 *
 * @param since - The time of the closure, or what the receipt recorded, which needs no clock.
 */
export function isBlockedSince(history: readonly HistoryEntry[], since: string | RecordedDependent, statuses: RuntimeStatusRegistry): boolean {
  const blocks = (value: unknown): boolean | undefined => {
    const status = normalizeStatusInput(value, statuses);
    return status === undefined ? undefined : statuses.blocked_statuses.has(status);
  };
  if (typeof since === "string") {
    // The moment counts, however it is spelled, and an entry without a readable one can be younger.
    return givenStatuses(history, true).some(({ ts, status, earlier, isNew }) => !(Date.parse(ts) < Date.parse(since)) && blocks(status) === true && (isNew || blocks(earlier) !== true));
  }
  const last = lastRecordedIndex(history, since);
  const found = history[last + 1]?.before_hash;
  const isContinued = found === history[last]?.after_hash && found !== since.item_hash;
  const start = isContinued ? 0 : last + 1;
  return givenStatuses(history.slice(start), history[start - 1]?.op === "delete").some(({ index, op, status, earlier, isNew }) => start + index > last && !MAINTENANCE.test(op) && blocks(status) === true && (isNew || blocks(earlier) === false));
}

/** Whether an item was closed after these entries, as far as they tell. */
export function wasClosed(history: readonly HistoryEntry[], statuses: RuntimeStatusRegistry): boolean {
  const last = givenStatuses(history, false).at(-1);
  return last !== undefined && isCloseStatus(last.status, statuses);
}

const isLinked = (links: readonly Dependency[], wanted: Dependency): boolean => links.some((link) => link.id === wanted.id && link.kind === wanted.kind && isExternal(link) === isExternal(wanted));

/**
 * Give each field that unblocking changed its recorded value, unless someone
 * changed it since. An item that then equals the recorded one keeps the time of
 * its last activity too, so an earlier row of the batch can be undone on it.
 */
export function returnBlockedFields({ metadata, body }: ItemDocument, record: RecordedDependent, closure: Closure): ItemMutationOutcome {
  const { blocked, updated_at: updatedAt, item_hash: hash, open_note: openNote } = record;
  const isAsUnblocked = {
    status: isOpenedStatus(metadata.status, record, closure),
    blocked_by: metadata.blocked_by === undefined,
    blocked_reason: metadata.blocked_reason === undefined,
    unblock_note: metadata.unblock_note === openNote,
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
