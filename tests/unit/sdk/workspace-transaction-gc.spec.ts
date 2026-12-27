import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceTransactionInterruptedError, commitWorkspaceTransaction, readWorkspaceTransaction, runWorkspaceTransactionGc } from "../../../src/sdk/index.js";
import { resetActiveExtensionRuntimeState, setActiveExtensionServices } from "../../../src/core/extensions/index.js";
import { acquireLock } from "../../../src/core/lock/lock.js";
import { captureProcessIdentity, inspectProcessOwner } from "../../../src/core/shared/process-identity.js";

const JOURNAL_LOCK = "sdk-workspace-transaction";

/** Runs once between the acquisition of a sweep's lease and its first use. */
const lease = vi.hoisted(() => ({ taken: undefined as (() => Promise<void>) | undefined }));
vi.mock("../../../src/core/lock/lock.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../src/core/lock/lock.js")>();
  return { ...original, acquireLockLease: async (...args: Parameters<typeof original.acquireLockLease>) => {
    const acquired = await original.acquireLockLease(...args);
    const { taken } = lease;
    lease.taken = undefined;
    await taken?.();
    return acquired;
  } };
});

/** Run a step just before the sweep takes the coordinator lock, which is after it judged the journal. */
function beforeJournalLock(step: () => Promise<unknown>): void {
  let pending = true;
  setActiveExtensionServices({ overrides: [{ layer: "project", name: "between-judgement-and-removal", service: "lock_acquire", run: async ({ payload }) => {
    if (pending && (payload as { id?: unknown }).id === JOURNAL_LOCK) {
      pending = false;
      await step();
    }
    return undefined;
  } }] });
}

describe("workspace transaction journal GC", () => {
  const roots: string[] = [];
  afterEach(async () => {
    resetActiveExtensionRuntimeState();
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  /** Create a tracker root with one old journal per name and status. */
  async function rootWithOldJournals(journals: Record<string, string>): Promise<string> {
    const pmRoot = await mkdtemp(path.join(os.tmpdir(), "pm-transaction-gc-race-"));
    roots.push(pmRoot);
    const directory = path.join(pmRoot, "transactions", "sdk");
    await mkdir(directory, { recursive: true });
    for (const [name, status] of Object.entries(journals)) await writeFile(path.join(directory, `${name}.json`), JSON.stringify({ status, updatedAt: "2026-01-01T00:00:00.000Z" }));
    return pmRoot;
  }

  it("keeps the journal of a transaction that is retried between the judgement and the removal (pm-j8fwia)", async () => {
    const pmRoot = await mkdtemp(path.join(os.tmpdir(), "pm-transaction-gc-race-"));
    roots.push(pmRoot);
    let failure: Error = new Error("Refused");
    const commit = async () => await commitWorkspaceTransaction({ pmRoot, transactionId: "retried", author: "retry", steps: [{
      id: "write",
      inspect: async () => ({ state: "pending" }),
      apply: async () => { throw failure; },
      compensate: async () => {},
    }] });
    await expect(commit()).rejects.toThrow("Refused");
    expect((await readWorkspaceTransaction(pmRoot, "retried"))?.status).toBe("compensated");
    failure = new WorkspaceTransactionInterruptedError("Crash");
    beforeJournalLock(async () => await expect(commit()).rejects.toThrow("Crash"));
    const written: string[] = [];
    const result = await runWorkspaceTransactionGc(pmRoot, { dryRun: false, retentionDays: 1, now: Date.now() + 9 * 86_400_000, hooks: { onWrite: async (file) => { written.push(file); return []; } } });
    expect(result).toMatchObject({ removed: [], retained: ["transactions/sdk/retried.json"], warnings: [], entries: [{ status: "applying", stale: false, reason: "active" }] });
    expect(written).toEqual([]);
    expect((await readWorkspaceTransaction(pmRoot, "retried"))?.status).toBe("applying");
  });

  it("keeps and reports every old journal while a transaction runs, and waits for it once", async () => {
    const pmRoot = await rootWithOldJournals({ first: "committed", second: "compensated", third: "applying" });
    const release = await acquireLock(pmRoot, JOURNAL_LOCK, 30, "coordinator", false, false, 0);
    const started = performance.now();
    const busy = await runWorkspaceTransactionGc(pmRoot, { dryRun: false, retentionDays: 1, lockWaitMs: 400 });
    const waited = performance.now() - started;
    expect(busy.removed).toEqual([]);
    expect(busy.warnings).toEqual(["transaction_journal_locked:first.json", "transaction_journal_locked:second.json"]);
    expect(busy.entries.map(({ status, stale, reason }) => [status, stale, reason])).toEqual([["committed", false, "locked"], ["compensated", false, "locked"], ["applying", false, "active"]]);
    expect(waited).toBeGreaterThanOrEqual(300);
    expect(waited).toBeLessThan(750);
    // A preview needs no lock.
    expect((await runWorkspaceTransactionGc(pmRoot, { dryRun: true, retentionDays: 1 })).removed).toHaveLength(2);
    await release();
    expect((await runWorkspaceTransactionGc(pmRoot, { dryRun: false, retentionDays: 1 })).removed).toEqual(["transactions/sdk/first.json", "transactions/sdk/second.json"]);
  });

  it("leaves a coordinator its lease for as long as that coordinator asked, and shares one wait between journals", async () => {
    const pmRoot = await rootWithOldJournals({ first: "committed", second: "committed" });
    const release = await acquireLock(pmRoot, JOURNAL_LOCK, 300, "migration", false, false, 0);
    const lockFile = path.join(pmRoot, "locks", `${JOURNAL_LOCK}.lock`);
    const age = async (seconds: number, owner: Record<string, unknown> = {}) => {
      const lock = JSON.parse(await readFile(lockFile, "utf8")) as Record<string, unknown>;
      await writeFile(lockFile, JSON.stringify({ ...lock, ...owner, created_at: new Date(Date.now() - seconds * 1000).toISOString() }));
    };
    const sweep = () => runWorkspaceTransactionGc(pmRoot, { dryRun: false, retentionDays: 1, lockWaitMs: 50 });
    // A process that is known to run on this host keeps its lease, however old that is. Only Linux tells.
    if (await inspectProcessOwner(await captureProcessIdentity()) === "alive") {
      await age(3_000);
      expect((await sweep()).entries.map(({ reason }) => reason)).toEqual(["locked", "locked"]);
    }
    // Whether one on another host still runs is unknown, so the time it asked for decides.
    await age(60, { host_identity: "0".repeat(64) });
    expect((await sweep()).entries.map(({ reason }) => reason)).toEqual(["locked", "locked"]);
    await age(301);
    expect((await sweep()).removed).toEqual(["transactions/sdk/first.json", "transactions/sdk/second.json"]);
    await release();
  });

  it("keeps a journal when the sweep loses its lease before it judges again", async () => {
    const pmRoot = await rootWithOldJournals({ old: "committed" });
    lease.taken = async () => await rm(path.join(pmRoot, "locks", `${JOURNAL_LOCK}.lock`));
    expect(await runWorkspaceTransactionGc(pmRoot, { dryRun: false, retentionDays: 1 })).toMatchObject({ removed: [], warnings: ["transaction_journal_locked:old.json"] });
    expect(await readFile(path.join(pmRoot, "transactions", "sdk", "old.json"), "utf8")).toContain("committed");
  });

  it("agrees with another sweep that removed the journal first, and raises a lock failure that is no contention", async () => {
    const pmRoot = await rootWithOldJournals({ gone: "committed" });
    beforeJournalLock(async () => await rm(path.join(pmRoot, "transactions", "sdk", "gone.json")));
    expect(await runWorkspaceTransactionGc(pmRoot, { dryRun: false, retentionDays: 1 })).toMatchObject({ removed: ["transactions/sdk/gone.json"], retained: [], warnings: [] });
    const broken = await rootWithOldJournals({ old: "committed" });
    await writeFile(path.join(broken, "locks"), "not a directory");
    await expect(runWorkspaceTransactionGc(broken, { dryRun: false, retentionDays: 1 })).rejects.not.toMatchObject({ code: "lock_conflict" });
    expect(await readFile(path.join(broken, "transactions", "sdk", "old.json"), "utf8")).toContain("committed");
  });

  it("propagates unexpected journal-directory filesystem failures", async () => {
    const pmRoot = await mkdtemp(path.join(os.tmpdir(), "pm-transaction-gc-fault-"));
    try {
      await mkdir(path.join(pmRoot, "transactions"), { recursive: true });
      await writeFile(path.join(pmRoot, "transactions", "sdk"), "not-a-directory", "utf8");
      await expect(runWorkspaceTransactionGc(pmRoot, {
        dryRun: false,
        retentionDays: 1,
      })).rejects.toMatchObject({ code: "ENOTDIR" });
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("prunes only aged terminal receipts and retains recovery state", async () => {
    const pmRoot = await mkdtemp(path.join(os.tmpdir(), "pm-transaction-gc-"));
    try {
      const journalDir = path.join(pmRoot, "transactions", "sdk");
      await mkdir(journalDir, { recursive: true });
      const old = "2026-07-01T00:00:00.000Z";
      const fresh = "2026-07-19T00:00:00.000Z";
      await Promise.all([
        writeFile(path.join(journalDir, "committed.json"), JSON.stringify({ status: "committed", updatedAt: old }), "utf8"),
        writeFile(path.join(journalDir, "compensated.json"), JSON.stringify({ status: "compensated", updatedAt: fresh }), "utf8"),
        writeFile(path.join(journalDir, "applying.json"), JSON.stringify({ status: "applying", updatedAt: old }), "utf8"),
        writeFile(path.join(journalDir, "broken.json"), "{", "utf8"),
      ]);

      const result = await runWorkspaceTransactionGc(pmRoot, {
        dryRun: true,
        retentionDays: 14,
        now: Date.parse("2026-07-20T00:00:00.000Z"),
      });

      expect(result.removed).toEqual(["transactions/sdk/committed.json"]);
      expect(result.retained).toEqual([
        "transactions/sdk/applying.json",
        "transactions/sdk/broken.json",
        "transactions/sdk/compensated.json",
      ]);
      expect(result.warnings).toEqual(["transaction_journal_unparseable:broken.json"]);
      expect(result.entries.map((entry) => entry.reason ?? "stale")).toEqual([
        "active",
        "unparseable",
        "stale",
        "fresh",
      ]);
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("deletes stale receipts, invokes hooks, and handles absent or malformed journals", async () => {
    const pmRoot = await mkdtemp(path.join(os.tmpdir(), "pm-transaction-gc-"));
    try {
      expect(
        await runWorkspaceTransactionGc(pmRoot, { dryRun: false, retentionDays: 1 }),
      ).toMatchObject({ scanned: 0, removed: [], retained: [] });
      const journalDir = path.join(pmRoot, "transactions", "sdk");
      await mkdir(journalDir, { recursive: true });
      await Promise.all([
        writeFile(path.join(journalDir, "old.json"), JSON.stringify({ status: "committed", updatedAt: "2026-07-01T00:00:00.000Z" }), "utf8"),
        writeFile(path.join(journalDir, "array.json"), "[]", "utf8"),
        writeFile(path.join(journalDir, "missing-fields.json"), "{}", "utf8"),
        writeFile(path.join(journalDir, "ignored.txt"), "ignored", "utf8"),
      ]);
      const reads: string[] = [];
      const writes: string[] = [];
      const result = await runWorkspaceTransactionGc(pmRoot, {
        dryRun: false,
        retentionDays: 1,
        now: Date.parse("2026-07-20T00:00:00.000Z"),
        hooks: {
          onRead: async (file) => {
            reads.push(file);
            return ["read-hook"];
          },
          onWrite: async (file) => {
            writes.push(file);
            return ["write-hook"];
          },
        },
      });
      expect(reads).toHaveLength(3);
      expect(writes).toEqual([path.join(journalDir, "old.json")]);
      expect(result.warnings).toEqual([
        "read-hook",
        "transaction_journal_unparseable:array.json",
        "read-hook",
        "transaction_journal_unparseable:missing-fields.json",
        "read-hook",
        "write-hook",
      ]);
      await expect(readFile(path.join(journalDir, "old.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      await writeFile(
        path.join(journalDir, "old-no-hooks.json"),
        JSON.stringify({ status: "compensated", updatedAt: "2026-07-01T00:00:00.000Z" }),
        "utf8",
      );
      expect((await runWorkspaceTransactionGc(pmRoot, {
        dryRun: false,
        retentionDays: 1,
        now: Date.parse("2026-07-20T00:00:00.000Z"),
      })).removed).toEqual(["transactions/sdk/old-no-hooks.json"]);
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });
});
