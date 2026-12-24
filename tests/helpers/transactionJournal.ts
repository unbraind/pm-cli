/** Read and edit stored workspace-transaction journals in tests without knowing how their steps are recorded. */
import { writeFile } from "node:fs/promises";
import { readStoredJournal } from "../../src/sdk/transactions/journal-store.js";

/** The progress fields a stored journal keeps per step. */
interface StoredProgress {
  /** Steps recorded as started. */
  startedStepIds: string[];
  /** Recorded rollback receipts, open to damage by a test. */
  compensationData: Record<string, Record<string, unknown>>;
}

/** The unvalidated journal a stored snapshot and its step records describe. */
export async function readJournalFile<Journal = StoredProgress>(file: string): Promise<Journal> {
  return (await readStoredJournal(file) as { journal: Journal }).journal;
}

/** Store a journal as plain JSON, as versions before the step records wrote it. */
export async function writeJournalFile(file: string, journal: unknown): Promise<void> {
  await writeFile(file, JSON.stringify(journal));
}
