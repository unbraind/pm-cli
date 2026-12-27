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
import { normalizeItemId } from "../../core/item/id.js";
import { compareTimestampStrings } from "../../core/shared/time.js";
import { isCloseStatus, normalizeStatusForRegistry, normalizeStatusInput } from "../../core/item/status.js";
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
  /** The fields that unblocking changes. */
  blocked: Pick<ItemMetadata, (typeof FIELDS)[number]>;
}

/** The closure that a step unblocked its dependents for, and how the workspace reads the fields of an item now. */
export interface Closure {
  /** The item it closed. */
  id: string;
  /** How the note of the unblocking begins. */
  note: string;
  /** The statuses, which can have other names than when the step ran. */
  statuses: RuntimeStatusRegistry;
  /** The prefix that an id can be written without. */
  idPrefix: string;
}

/** Describe a dependent for the receipt of the step that is about to unblock it. */
export function describeDependent(id: string, document: ItemDocument, history: readonly HistoryEntry[], { openStatus, isLinked }: { openStatus: string; isLinked: boolean }): RecordedDependent {
  const { metadata } = document;
  // As the journal stores it: a link of an earlier version has an author that is undefined.
  const blocked = JSON.parse(JSON.stringify(Object.fromEntries(FIELDS.map((field) => [field, metadata[field]])))) as RecordedDependent["blocked"];
  const last = history.at(-1);
  return { target_id: id, item_id: metadata.id, created_at: metadata.created_at, updated_at: metadata.updated_at, item_hash: hashDocument(document), history_length: history.length, ...(last === undefined ? {} : { history_end: last.ts }), is_linked: isLinked, open_status: openStatus, blocked };
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** Whether a value of a journal is a record as {@link describeDependent} makes it. */
export function isRecordedDependent(value: unknown): value is RecordedDependent {
  if (!isRecord(value) || !isRecord(value.blocked)) return false;
  const { target_id: id, item_id: itemId, created_at: created, updated_at: updated, item_hash: hash, history_length: length, history_end: end = "", is_linked: isLinked, open_status: open, blocked: { status, dependencies, ...scalars } } = value;
  return typeof id === "string" && isSingleFileItemId(id) && typeof length === "number" && Number.isSafeInteger(length) && length >= 0 && typeof isLinked === "boolean" &&
    [itemId, created, updated, hash, end, open, status].every((text) => typeof text === "string") &&
    Object.values(scalars).every((text) => typeof text === "string") &&
    (dependencies === undefined || (Array.isArray(dependencies) && dependencies.every((link) => isRecord(link) && typeof link.id === "string" && typeof link.kind === "string")));
}

/** Whether an item still waits exactly as recorded, so nobody has blocked it for another reason since. */
export function isBlockedAsRecorded(metadata: ItemMetadata, { created_at: created, blocked }: RecordedDependent): boolean {
  return metadata.created_at === created && metadata.status === blocked.status && metadata.blocked_by === blocked.blocked_by && metadata.blocked_reason === blocked.blocked_reason;
}

/** Whether a status makes an item wait. */
function isBlockedStatus(status: ItemStatus, statuses: RuntimeStatusRegistry): boolean {
  return statuses.blocked_statuses.has(normalizeStatusForRegistry(status, statuses));
}

/** Whether a status is the one that the unblocking gave, also under a name it has since. */
function isOpenedStatus(status: ItemStatus, { open_status: open }: RecordedDependent, { statuses }: Closure): boolean {
  return normalizeStatusForRegistry(status, statuses) === normalizeStatusForRegistry(open, statuses);
}

/** The items that these fields make an item wait for, by the scalar and by links. */
function blockersOf({ blocked_by: scalar, dependencies = [] }: Partial<ItemMetadata>, { idPrefix }: Closure): string[] {
  const linked = dependencies.filter((link) => link.kind === "blocked_by").map((link) => link.id);
  return [...linked, ...(scalar === undefined ? [] : [scalar])].map((id) => normalizeItemId(id, idPrefix));
}

/** Where the entry is that was the last one when the receipt named the item, or -1 where none was or it is gone. */
function lastRecordedIndex(history: readonly HistoryEntry[], { history_length: length, history_end: end }: RecordedDependent): number {
  return history[length - 1]?.ts === end ? length - 1 : history.map(({ ts }) => ts).lastIndexOf(end!);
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
 * blockers, and the one that an item waits for which is blocked and names none,
 * unless only the item itself held the link: nobody then blocked it for the closed
 * one. That wait goes on when the item names another blocker next.
 */
function endedWait(entries: readonly HistoryEntry[], { blocked, is_linked: isLinked }: RecordedDependent, closure: Closure, markOf: (entry: HistoryEntry) => DependentMark): boolean {
  const closed = normalizeItemId(closure.id, closure.idPrefix);
  const recorded = [...blockersOf(blocked, closure), closed];
  const unnamed = isLinked ? [closed] : [];
  const waitOf = (metadata: Partial<ItemMetadata>) => {
    const isBlocked = metadata.status !== undefined && isBlockedStatus(metadata.status, closure.statuses);
    const blockers = blockersOf(metadata, closure);
    const named = blockers.filter((id) => recorded.includes(id));
    return { isBlocked, named, all: isBlocked && blockers.length === 0 ? unnamed : named };
  };
  // The step left the item waiting for nothing.
  let current: ReplayDocument = { metadata: { dependencies: (blocked.dependencies ?? []).filter((link) => link.kind !== "blocked_by") }, body: "" };
  let wait = waitOf(current.metadata);
  return entries.some((entry) => {
    const patch = entry.patch.filter(({ path }) => WAIT_PATH.test(path));
    const isUnexplained = current.metadata.blocked_by === undefined && patch.some(({ op, path }) => path === "/metadata/blocked_by" && op !== "add");
    const earlier = wait;
    current = lenientApplyReplayPatch(current, patch, entry.op).document;
    wait = waitOf(current.metadata);
    if (markOf(entry) !== undefined || patch.length === 0) return false;
    const isLinkedOnly = !wait.isBlocked && recorded.every((id) => wait.named.includes(id));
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

/** Whether an entry gave the item the status of a closed one. An entry holds what the write itself changed, also in a file edited by hand before. */
export function closesItem({ patch }: HistoryEntry, statuses: RuntimeStatusRegistry): boolean {
  return patch.some(({ path, value }) => path === "/metadata/status" && isCloseStatus(value, statuses));
}

/** Operations that record what an item's file held already. */
const MAINTENANCE = /^(?:history_|merge_reconcile$)/u;

const STATUS_PATH = /^(?:\/metadata(?:\/status)?)?$/u;

/** An entry that gave an item a status, with the one it had before where the entries tell. */
interface GivenStatus { ts: string; op: string; status: unknown; earlier: unknown; isNew: boolean }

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
  return history.flatMap((entry) => {
    const { ts, op } = entry;
    const patch = entry.patch.filter(({ path }) => STATUS_PATH.test(path));
    if (patch.length === 0) return [];
    const isNew = isMissing && (op === "create" || op === "import");
    current = lenientApplyReplayPatch(current, patch, op).document;
    const { status } = current.metadata;
    isMissing = status === undefined;
    if (isMissing) return [];
    const change = { ts, op, status, earlier, isNew };
    earlier = status;
    return [change];
  });
}

/**
 * Whether the history of an item shows that somebody blocked it since a closure,
 * or since a receipt named it: an entry gave it a status that blocks where the
 * last one it had does not, or began another item at its id with such a status.
 * The status alone decides, so an item that was blocked before stays one the
 * closure unblocks, whatever it names since. A status that is missing or unknown,
 * as after the loss of a history or a change of the workspace, shows nothing, and
 * neither does the maintenance of a history, which records what the file held.
 *
 * @param since - The time of the closure, or what the receipt recorded, which needs no clock. It names only items that were blocked then, whatever the entries before say.
 */
export function isBlockedSince(history: readonly HistoryEntry[], since: string | RecordedDependent, statuses: RuntimeStatusRegistry): boolean {
  const blocks = (value: unknown): boolean | undefined => {
    const status = normalizeStatusInput(value, statuses);
    return status === undefined ? undefined : statuses.blocked_statuses.has(status);
  };
  const last = typeof since === "string" ? -1 : lastRecordedIndex(history, since);
  const given = givenStatuses(history.slice(last + 1), typeof since === "string" || history[last]?.op === "delete");
  const later = typeof since === "string" ? given.filter(({ ts }) => compareTimestampStrings(ts, since) > 0) : given;
  return later.some(({ op, status, earlier, isNew }) => !MAINTENANCE.test(op) && blocks(status) === true && (isNew || blocks(earlier) === false));
}

const isLinked = (links: readonly Dependency[], { id, kind }: Dependency): boolean => links.some((link) => link.id === id && link.kind === kind);

/**
 * Give each field that unblocking changed its recorded value, unless someone
 * changed it since. An item that then equals the recorded one keeps the time of
 * its last activity too, so an earlier row of the batch can be undone on it.
 */
export function returnBlockedFields({ metadata, body }: ItemDocument, record: RecordedDependent, closure: Closure): ItemMutationOutcome {
  const { blocked, updated_at: updatedAt, item_hash: hash } = record;
  const isAsUnblocked = {
    status: isOpenedStatus(metadata.status, record, closure),
    blocked_by: metadata.blocked_by === undefined,
    blocked_reason: metadata.blocked_reason === undefined,
    unblock_note: metadata.unblock_note?.startsWith(closure.note) === true,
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
