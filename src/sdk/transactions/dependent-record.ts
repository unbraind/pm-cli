/**
 * @module sdk/transactions/dependent-record
 *
 * What a receipt keeps of a dependent that a closing row unblocks, and how it
 * returns to the item (pm-22pvb2). The record holds the blocked fields, so an
 * undo never rebuilds them from a history that another writer, a compaction or
 * a kill between the two files of a write may have changed.
 */
import { hashDocument } from "../../core/history/history.js";
import { isSingleFileItemId } from "../../core/store/paths.js";
import type { ItemMutationOutcome } from "../../core/store/item-store.js";
import type { Dependency, ItemDocument, ItemMetadata } from "../../types/index.js";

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

/** Whether an item shows the note of the unblocking without having had it before. It tells a write that a kill kept out of the history. */
export function showsUnblocking({ status, unblock_note: note }: ItemMetadata, { blocked }: RecordedDependent, unblocked: UnblockedState): boolean {
  return note?.startsWith(unblocked.note) === true && (note !== blocked.unblock_note || status !== blocked.status);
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
