/**
 * @module sdk/transactions/unfinished
 *
 * Keeps the history of an item as it is while a transaction still needs it.
 * Each row of an item batch proves by a marker in the history of its item that
 * it wrote, and undoes that write only over the exact history it started from.
 * A rewrite of the history would lose both, so a retry could write a finished
 * row again (pm-1o19vg). Maintenance therefore asks here first, once more under
 * the item lock: a row reads the history it starts from under the same lock,
 * after its journal named the item, so neither misses the other.
 */
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { isFileMissingError, isSameFile } from "../../core/fs/fs-utils.js";
import { normalizeItemId, normalizeRawItemId } from "../../core/item/id.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { getHistoryPath } from "../../core/store/paths.js";
import { renderPmCommand } from "../command-line.js";
import { mapWithFixedConcurrency } from "../extension/concurrency.js";
import { readItemRecoveryData } from "./item-plan.js";
import { journalPath, readStoredJournal } from "./journal-store.js";

/** What one journal file held when it was read. */
interface KnownJournal {
  /** Identity, size and time of the file, which every write changes. */
  signature: string;
  /** Ids an unfinished journal names; undefined for a finished one, or one that no recovery can read. */
  named: ReadonlySet<string> | undefined;
}

/** How many journals are read at once, so that a tracker with many of them never runs out of file descriptors. */
const JOURNAL_READS = 16;

/** The journals of the tracker asked for last, so that a sweep over many items reads each of them once. */
let known: { directory: string; journals: ReadonlyMap<string, KnownJournal> } = { directory: "", journals: new Map() };

const recordOf = (value: unknown): Record<string, unknown> => (value !== null && typeof value === "object" ? value as Record<string, unknown> : {});

/** Every id that a journal's plan, receipts and results name, in each spelling a row can reach an item by. */
function namedItems(journal: Record<string, unknown>, idPrefix: string): Set<string> {
  const plan = readItemRecoveryData(journal.recoveryData);
  const rows = (plan?.mutations ?? []).map((row) => recordOf(row).id);
  const results = Object.values(recordOf(journal.results)).map((result) => recordOf(result).id);
  const receipts = Object.values(recordOf(journal.compensationData)).flatMap((receipt) => {
    const { target_id: target, dependents } = recordOf(receipt);
    return [target, ...(Array.isArray(dependents) ? dependents : []).map((dependent) => recordOf(dependent).target_id)];
  });
  const spellings = (id: string): string[] => [id, id.trim().replace(/^#/u, ""), normalizeRawItemId(id), normalizeItemId(id, plan?.idPrefix ?? idPrefix), normalizeItemId(id, idPrefix)];
  return new Set([...rows, ...results, ...receipts].filter((id) => typeof id === "string").flatMap(spellings));
}

/** Read what a journal names now, unless its file is still the one read before. */
async function readKnownJournal(file: string, before: KnownJournal | undefined, idPrefix: string): Promise<KnownJournal | undefined> {
  let signature: string;
  try {
    const { ino, size, mtimeNs } = await stat(file, { bigint: true });
    signature = `${idPrefix}:${ino}:${size}:${mtimeNs}`;
  } catch (error: unknown) {
    // A sweep can remove a finished journal meanwhile.
    if (isFileMissingError(error)) return undefined;
    throw error;
  }
  if (before?.signature === signature) return before;
  const stored = await readStoredJournal(file);
  // A damaged journal is refused by every recovery, so no retry can write one of its rows again.
  const journal = stored?.damage === undefined ? stored?.journal : undefined;
  const isUnfinished = journal?.status === "applying" || journal?.status === "compensating";
  return { signature, named: isUnfinished ? namedItems(journal, idPrefix) : undefined };
}

/** The ids of the unfinished transactions that name an item, in order. */
export async function unfinishedTransactionsOf(pmRoot: string, itemId: string, idPrefix: string): Promise<string[]> {
  const directory = path.dirname(journalPath(path.resolve(pmRoot), "any"));
  const files = await readdir(directory).catch((error: unknown) => {
    if (isFileMissingError(error)) return [];
    throw error;
  });
  const before = known.directory === directory ? known.journals : new Map<string, KnownJournal>();
  const read = await mapWithFixedConcurrency(files.filter((name) => name.endsWith(".json")), JOURNAL_READS, async (name) => [name, await readKnownJournal(path.join(directory, name), before.get(name), idPrefix)] as const);
  const journals = new Map(read.filter((entry): entry is [string, KnownJournal] => entry[1] !== undefined));
  known = { directory, journals };
  // A filesystem that ignores case finds the item under any spelling, and a journal names it in lower case as well.
  const folded = itemId.toLowerCase();
  const spellings = folded !== itemId && await isSameFile(getHistoryPath(pmRoot, itemId), getHistoryPath(pmRoot, folded)) ? [itemId, folded] : [itemId];
  return [...journals].filter(([, { named }]) => spellings.some((id) => named?.has(id))).map(([name]) => name.slice(0, -".json".length)).sort();
}

/** Refuse to rewrite the history of an item that an unfinished transaction names. */
export async function assertNoUnfinishedTransaction(pmRoot: string, itemId: string, idPrefix: string, operation: string): Promise<void> {
  const transactions = await unfinishedTransactionsOf(pmRoot, itemId, idPrefix);
  const [first] = transactions;
  if (first === undefined) return;
  const listed = transactions.join(", ");
  throw new PmCliError(`${operation} leaves the history of ${itemId} as it is, because the unfinished transaction ${listed} names the item.`, EXIT_CODE.CONFLICT, {
    code: "history_transaction_unfinished",
    item_id: itemId,
    transaction_ids: transactions,
    required: `Settle the transaction first: commit the same batch again under the id ${first}, or abandon it.`,
    why: "The rows of a transaction prove by the history of their items that they wrote, and undo their writes over that history. Rewriting it would let a retry write a finished row over a later change, and would leave nothing to undo it by.",
    nextSteps: [
      `Commit the same document again to finish it: ${renderPmCommand(["--pm-path", pmRoot, "item", "mutate", "--transaction-id", first, "--from", "<document>"])}. For a batch of the SDK, call it again with the same transactionId.`,
      `Or undo it with the SDK: client.itemTransactions.abandon(${JSON.stringify(first)}, { reason }).`,
      "Where neither can succeed, repeat this command with --force. That can remove what the transaction needs to be finished or undone on this item.",
    ],
  });
}
