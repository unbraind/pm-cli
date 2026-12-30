import { link, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PmClient,
  WorkspaceTransactionInterruptedError,
  type BulkItemMutation,
  type WorkspaceTransactionTransitionContext,
} from "../../../../src/sdk/index.js";
import { acquireLock } from "../../../../src/core/lock/lock.js";
import { isSameFile } from "../../../../src/core/fs/fs-utils.js";
import { getHistoryPath } from "../../../../src/core/store/paths.js";
import { readSettings, writeSettings } from "../../../../src/core/store/settings.js";
import { runHistoryCompactBulk } from "../../../../src/sdk/history-compact.js";
import { unfinishedTransactionsOf } from "../../../../src/sdk/transactions/unfinished.js";
import { readJournalFile, writeJournalFile } from "../../../helpers/transactionJournal.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

type Context = { client: PmClient; pmPath: string };
const author = "agent";
/** What happens right after the start of a step was recorded, and around each read of a journal. */
const journal: { started?: () => Promise<void>; reading?: <T>(read: () => Promise<T>) => Promise<T> } = vi.hoisted(() => ({}));
vi.mock("../../../../src/sdk/transactions/journal-store.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/sdk/transactions/journal-store.js")>();
  return { ...original, recordJournalStep: async (...args: Parameters<typeof original.recordJournalStep>) => {
    await original.recordJournalStep(...args);
    if (args[1].state === "started") await journal.started?.();
  }, readStoredJournal: (file: string) => {
    const read = () => original.readStoredJournal(file);
    return journal.reading === undefined ? read() : journal.reading(read);
  } };
});
afterEach(() => { delete journal.started; delete journal.reading; });

const evidence = { resolution: "Done", expectedResult: "Works", actualResult: "Works" };

/** One row of every kind, each on an item of its own. */
const rows: Record<string, BulkItemMutation> = {
  create: { op: "create", id: "pm-create", options: { title: "Secret", type: "Task" } },
  update: { op: "update", id: "update", options: { title: "Written" } },
  "update that closes": { op: "update", id: "closing", options: { status: "closed", closeReason: "Done", ...evidence } },
  finalize: { op: "finalize", id: "finalize", set: { title: "Written" } } as BulkItemMutation,
  close: { op: "close", id: "close", reason: "Done", options: evidence },
  "close that releases": { op: "close", id: "close-release", reason: "Done", options: { ...evidence, releaseAssignment: true } },
  release: { op: "release", id: "release" },
  pause: { op: "release", id: "pause", options: { pause: true } },
  handoff: { op: "release", id: "handoff", options: { handoff: "blocked", message: "Review" } },
};
const kinds = Object.keys(rows);
const storageId = (row: BulkItemMutation): string => (row.id.startsWith("pm-") ? row.id : `pm-${row.id}`);

/** Change a record of a history as an earlier version, which sealed no records, could have stored it. */
function unsealed(line: string, change: object): string {
  const { record_hash: _hash, record_hash_version: _version, ...entry } = JSON.parse(line) as Record<string, unknown>;
  return JSON.stringify({ ...entry, ...change });
}

/** The three rewrites, each with something to change on every item here. */
const rewrites: ReadonlyArray<[string, (context: Context, id: string, options?: { force?: boolean; dryRun?: boolean }) => Promise<{ changed?: boolean; warnings?: string[] }>]> = [
  ["history-compact", ({ client }, id, options) => client.historyCompact(id, options)],
  ["history-redact", ({ client }, id, options) => client.historyRedact(id, { literal: ["Secret"], ...options })],
  ["history-repair", async ({ client, pmPath }, id, options) => {
    // A first record whose hash no longer matches is what a repair anchors again.
    const file = getHistoryPath(pmPath, id);
    const stored = await readFile(file, "utf8");
    const [first, ...rest] = stored.split("\n");
    const damaged = [unsealed(first!, { after_hash: "0".repeat(64) }), ...rest].join("\n");
    await writeFile(file, damaged);
    try {
      return await client.historyRepair(id, options);
    } catch (error: unknown) {
      const left = await readFile(file, "utf8");
      await writeFile(file, stored);
      // A refusal must not have written anything.
      expect(left).toBe(damaged);
      throw error;
    }
  }],
];

async function withTracker(run: (context: Context) => Promise<void>): Promise<void> {
  await withTempPmPath(async ({ pmPath }) => run({ client: new PmClient({ pmRoot: pmPath, author }), pmPath }));
}
async function seed({ client }: Context, names: readonly string[]): Promise<void> {
  for (const name of names) {
    const row = rows[name]!;
    if (row.op === "create") continue;
    await client.create({ id: row.id, title: "Secret", type: "Task" });
    if (row.op === "release" || name === "close that releases") await client.claim(row.id);
  }
}
const once = (transition: string, act: () => Promise<void>) => {
  let isDone = false;
  return async (event: WorkspaceTransactionTransitionContext): Promise<void> => {
    if (isDone || event.transition !== transition) return;
    isDone = true;
    await act();
  };
};
const crash = () => Promise.reject(new WorkspaceTransactionInterruptedError("Crash"));
/** Commit rows and stop as if killed once the last one is stored. */
async function stopAfter({ client }: Context, transactionId: string, mutations: BulkItemMutation[]): Promise<void> {
  let left = mutations.length;
  await expect(client.commitItemMutations({ transactionId, mutations, onTransition: async ({ transition }) => {
    if (transition === "step_applied") left -= 1;
    if (left === 0) await crash();
  } })).rejects.toThrow("Crash");
}
const refusal = (transaction: string) => ({ code: "history_transaction_unfinished", message: expect.stringContaining(`unfinished transaction ${transaction} `), context: { transaction_ids: [transaction], required: expect.stringContaining(transaction), nextSteps: expect.arrayContaining([expect.stringContaining(`--transaction-id ${transaction}`), expect.stringContaining(`itemTransactions.abandon("${transaction}"`)]) } });

describe("histories that an unfinished transaction needs (pm-1o19vg)", () => {
  it.each(rewrites)("%s leaves the item of every row kind alone until the batch is settled", async (operation, rewrite) => {
    await withTracker(async (context) => {
      const { client, pmPath } = context;
      await seed(context, kinds);
      await client.create({ id: "bystander", title: "Secret", type: "Task" });
      const batch = kinds.map((kind) => rows[kind]!);
      await stopAfter(context, "batch", batch);
      for (const [index, row] of batch.entries()) {
        const id = storageId(row);
        const before = await readFile(getHistoryPath(pmPath, id), "utf8");
        for (const dryRun of [true, false]) await expect(rewrite(context, id, { dryRun }), `${kinds[index]} ${dryRun}`).rejects.toMatchObject(refusal("batch"));
        expect(await readFile(getHistoryPath(pmPath, id), "utf8")).toBe(before);
        // What another writer changes meanwhile stays, because the retry knows that the row ran.
        await client.update(id, { title: "Peer", author: "peer", force: true });
      }
      await expect(rewrite(context, "pm-bystander")).resolves.toMatchObject({ changed: true });
      await expect(client.commitItemMutations({ transactionId: "batch", mutations: batch })).resolves.toMatchObject({ status: "committed", recovered: true });
      for (const row of batch) {
        expect((await client.get(row.id)).item).toMatchObject({ title: "Peer" });
        await expect(rewrite(context, storageId(row)), operation).resolves.toMatchObject({ changed: true });
      }
    });
  });

  it.each(rewrites)("%s that is forced names the transaction, and no retry writes the row again", async (_operation, rewrite) => {
    await withTracker(async (context) => {
      const { client } = context;
      await seed(context, ["update"]);
      await stopAfter(context, "batch", [rows.update!]);
      await expect(rewrite(context, "pm-update", { force: true })).resolves.toMatchObject({ warnings: expect.arrayContaining(["history_transaction_unfinished:pm-update:batch"]) });
      await client.update("update", { title: "Peer", author: "peer", force: true });
      await client.commitItemMutations({ transactionId: "batch", mutations: [rows.update!] }).catch((error: unknown) => {
        expect(JSON.stringify([error, ...((error as AggregateError).errors ?? [])])).toContain("transaction_partial_mutation");
      });
      expect((await client.get("update")).item).toMatchObject({ title: "Peer" });
    });
  });

  it("leaves a dependent alone that a closing row unblocked, and one named under the prefix of the batch", async () => {
    await withTracker(async (context) => {
      const { client, pmPath } = context;
      await seed(context, ["close", "update"]);
      await client.create({ id: "waiting", title: "Waiting", type: "Task", status: "blocked", blockedBy: "pm-close" });
      await stopAfter(context, "batch", [rows.close!, rows.update!]);
      await expect(client.historyCompact("waiting")).rejects.toMatchObject(refusal("batch"));
      const settings = await readSettings(pmPath);
      await writeSettings(pmPath, { ...settings, id_prefix: "next-" });
      await expect(client.historyCompact("pm-update")).rejects.toMatchObject(refusal("batch"));
    });
  });

  it("skips such a stream in a sweep, forced or not, and compacts the others", async () => {
    await withTracker(async (context) => {
      const { client, pmPath } = context;
      await seed(context, ["update"]);
      await client.create({ id: "bystander", title: "Other", type: "Task" });
      await stopAfter(context, "batch", [rows.update!]);
      for (const options of [{ dryRun: true }, { force: true }]) {
        const swept = await runHistoryCompactBulk({ scope: "all-streams", minEntries: 0, author, ...options }, { path: pmPath });
        expect(swept.totals).toMatchObject({ selected: 1, items_compacted: 1, items_skipped: 1, items_errored: 0 });
        expect(swept.results).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: "pm-update", outcome: "skipped", skip_reason: "unfinished_transaction", transaction_ids: ["batch"], changed: false, error: null }),
          expect.not.objectContaining({ transaction_ids: expect.anything() }),
        ]));
      }
    });
  });

  it.each<[string, (raw: string) => string]>([
    ["as pm writes it", (raw) => raw],
    ["with the line ends of Windows", (raw) => raw.replaceAll("\n", "\r\n")],
    ["with other spaces and empty lines", (raw) => raw.replaceAll('{"', '{ "').replaceAll("\n", "\n\n")],
  ])("still appends a repair to such a history %s, which keeps every record", async (_name, write) => {
    await withTracker(async (context) => {
      await seed(context, ["update"]);
      await stopAfter(context, "batch", [rows.update!]);
      const file = getHistoryPath(context.pmPath, "pm-update");
      const before = write(await readFile(file, "utf8"));
      await writeFile(file, before);
      const itemPath = path.join(context.pmPath, "tasks", "pm-update.toon");
      await writeFile(itemPath, (await readFile(itemPath, "utf8")).replace("Written", "Edited"));
      await expect(context.client.historyRepair("update", { appendOnly: true })).resolves.toMatchObject({ changed: true });
      const after = await readFile(file, "utf8");
      expect(after.length).toBeGreaterThan(before.length);
      expect(after.startsWith(before)).toBe(true);
    });
  });

  // A redaction refuses every spelling but the item's own by itself.
  it.each(rewrites.filter(([operation]) => operation !== "history-redact"))("%s finds the item of an unfinished batch under a spelling that only its filesystem takes for the same", async (_operation, rewrite) => {
    await withTracker(async (context) => {
      await seed(context, ["update"]);
      await stopAfter(context, "batch", [rows.update!]);
      const files = (id: string) => [getHistoryPath(context.pmPath, id), path.join(context.pmPath, "tasks", `${id}.toon`)];
      const [own, alias] = [files("pm-update"), files("PM-UPDATE")];
      // Second names stand in for a filesystem that ignores case, where they exist already.
      for (const [index, file] of own.entries()) await link(file, alias[index]!).catch((error: NodeJS.ErrnoException) => { expect(error.code).toBe("EEXIST"); });
      await expect(rewrite(context, "PM-UPDATE")).rejects.toMatchObject({ context: { code: "history_transaction_unfinished", transaction_ids: ["batch"] } });
      expect(await unfinishedTransactionsOf(context.pmPath, "PM-UPDATE", "pm-")).toEqual(["batch"]);
      // An item of its own, where the filesystem tells the two apart.
      await rm(alias[0]!);
      await writeFile(alias[0]!, "");
      expect(await unfinishedTransactionsOf(context.pmPath, "PM-UPDATE", "pm-")).toEqual(await isSameFile(own[0]!, alias[0]!) ? ["batch"] : []);
    });
  });

  it("frees the items of a batch that was abandoned, and ignores a journal that no recovery reads", async () => {
    await withTracker(async (context) => {
      const { client, pmPath } = context;
      await seed(context, ["update"]);
      await stopAfter(context, "batch", [rows.update!]);
      const file = path.join(pmPath, "transactions", "sdk", "batch.json");
      const stored = await readFile(file, "utf8");
      expect(await unfinishedTransactionsOf(pmPath, "pm-update", "pm-")).toEqual(["batch"]);
      expect(await unfinishedTransactionsOf(pmPath, "pm-other", "pm-")).toEqual([]);
      await writeFile(file, "{");
      expect(await unfinishedTransactionsOf(pmPath, "pm-update", "pm-")).toEqual([]);
      await writeFile(file, stored);
      await client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      await expect(client.historyCompact("update")).resolves.toMatchObject({ changed: true, warnings: [] });
    });
  });

  it("finds the ids that a journal without a plan names, whatever else it holds", async () => {
    await withTracker(async (context) => {
      await seed(context, ["update"]);
      await stopAfter(context, "batch", [rows.update!]);
      const file = path.join(context.pmPath, "transactions", "sdk", "batch.json");
      const journal = await readJournalFile<Record<string, unknown>>(file);
      await writeJournalFile(file, { ...journal, recoveryData: { kind: "custom" }, results: { a: { id: "pm-result" }, d: { id: " #PM-Upper" }, b: "text", c: null }, compensationData: { a: { target_id: "pm-target", dependents: [{ target_id: "pm-one" }, { target_id: 2 }, "text", null] }, b: 1 } });
      for (const id of ["pm-result", "PM-Upper", "pm-target", "pm-one"]) expect(await unfinishedTransactionsOf(context.pmPath, id, "pm-"), id).toEqual(["batch"]);
      expect(await unfinishedTransactionsOf(context.pmPath, "pm-update", "pm-")).toEqual([]);
    });
  });

  it("skips a journal that a sweep removes meanwhile, and reports a folder or a journal it cannot read", async () => {
    await withTracker(async (context) => {
      await seed(context, ["update"]);
      await stopAfter(context, "batch", [rows.update!]);
      const folder = path.join(context.pmPath, "transactions", "sdk");
      // The folder names the link, but nothing is behind it, as when a sweep removes a journal between the two reads.
      await symlink("gone", path.join(folder, "swept.json"));
      expect(await unfinishedTransactionsOf(context.pmPath, "pm-update", "pm-")).toEqual(["batch"]);
      await symlink("loop.json", path.join(folder, "loop.json"));
      await expect(unfinishedTransactionsOf(context.pmPath, "pm-update", "pm-")).rejects.toThrow("loop.json");
      await rm(folder, { recursive: true });
      await writeFile(folder, "no folder");
      await expect(unfinishedTransactionsOf(context.pmPath, "pm-update", "pm-")).rejects.toThrow("sdk");
    });
  });

  // Versions up to 2026.12.26 compact such a history without a question.
  describe.each(["close", "release"])("a %s row whose history was compacted", (kind) => {
    const row = rows[kind]!;
    const first = rows.update!;
    const settle = async (context: Context, isWritten: boolean): Promise<void> => {
      await seed(context, ["update", kind]);
      if (isWritten) await stopAfter(context, "batch", [first, row]);
      else {
        let starts = 0;
        journal.started = async () => { if ((starts += 1) === 2) await crash(); };
        await expect(context.client.commitItemMutations({ transactionId: "batch", mutations: [first, row] })).rejects.toThrow("Crash");
        delete journal.started;
      }
      await context.client.historyCompact(row.id, { force: true });
    };
    const title = async ({ client }: Context) => ((await client.get("update")).item as { title: string }).title;

    it("is done when the item is as the row leaves it, and is not written again", async () => {
      await withTracker(async (context) => {
        await settle(context, true);
        const before = await readFile(getHistoryPath(context.pmPath, storageId(row)), "utf8");
        await expect(context.client.commitItemMutations({ transactionId: "batch", mutations: [first, row] })).resolves.toMatchObject({ status: "committed" });
        expect(await readFile(getHistoryPath(context.pmPath, storageId(row)), "utf8")).toBe(before);
        expect(await title(context)).toBe("Written");
      });
    });

    it("can be abandoned when it never wrote", async () => {
      await withTracker(async (context) => {
        await settle(context, false);
        await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
        expect(await title(context)).toBe("Secret");
      });
    });

    it("is refused when it would run again, and the batch is undone", async () => {
      await withTracker(async (context) => {
        await settle(context, false);
        await expect(context.client.commitItemMutations({ transactionId: "batch", mutations: [first, row] })).rejects.toMatchObject({ code: "transaction_partial_mutation" });
        expect((await context.client.itemTransactions.status("batch"))?.journal.status).toBe("compensated");
        expect(await title(context)).toBe("Secret");
      });
    });
  });

  it("names a transaction in the warnings of a forced rewrite also when it starts while the rewrite waits for the item", async () => {
    await withTracker(async (context) => {
      const { client, pmPath } = context;
      await seed(context, ["update"]);
      await stopAfter(context, "batch", [rows.update!]);
      const settings = await readSettings(pmPath);
      await writeSettings(pmPath, { ...settings, locks: { ...settings.locks, wait_ms: 5_000 } });
      const journals = path.join(pmPath, "transactions");
      await rename(journals, `${journals}-later`);
      const release = await acquireLock(pmPath, "pm-update", 1800, author, false, false, 0);
      const compacted = client.historyCompact("update", { force: true });
      await new Promise((resolve) => { setTimeout(resolve, 400); });
      await rename(`${journals}-later`, journals);
      await release();
      await expect(compacted).resolves.toMatchObject({ changed: true, warnings: ["history_transaction_unfinished:pm-update:batch"] });
    });
  });

  it("reads many journals a few at a time", async () => {
    await withTracker(async (context) => {
      await seed(context, ["update"]);
      await stopAfter(context, "batch", [rows.update!]);
      const folder = path.join(context.pmPath, "transactions", "sdk");
      const stored = await readFile(path.join(folder, "batch.json"), "utf8");
      const copies = Array.from({ length: 60 }, (_value, index) => `copy-${String(index).padStart(2, "0")}`);
      for (const name of copies) await writeFile(path.join(folder, `${name}.json`), stored);
      const reads = { now: 0, most: 0, all: 0 };
      journal.reading = async (read) => {
        reads.now += 1;
        reads.all += 1;
        reads.most = Math.max(reads.most, reads.now);
        try { return await read(); } finally { reads.now -= 1; }
      };
      expect(await unfinishedTransactionsOf(context.pmPath, "pm-update", "pm-")).toEqual(["batch", ...copies]);
      expect(reads).toMatchObject({ now: 0, all: 61 });
      // How many overlap at once is up to the machine; the limit is not.
      expect(reads.most).toBeGreaterThan(1);
      expect(reads.most).toBeLessThanOrEqual(16);
    });
  });

  it("spares a stream of a forced sweep that a transaction names only while the sweep waits for the item", async () => {
    await withTracker(async (context) => {
      const { client, pmPath } = context;
      await seed(context, ["update"]);
      await stopAfter(context, "batch", [rows.update!]);
      const settings = await readSettings(pmPath);
      await writeSettings(pmPath, { ...settings, locks: { ...settings.locks, wait_ms: 5_000 } });
      const journals = path.join(pmPath, "transactions");
      await rename(journals, `${journals}-later`);
      const before = await readFile(getHistoryPath(pmPath, "pm-update"), "utf8");
      const release = await acquireLock(pmPath, "pm-update", 1800, author, false, false, 0);
      const sweep = runHistoryCompactBulk({ scope: "all-streams", minEntries: 0, author, force: true }, { path: pmPath });
      await new Promise((resolve) => { setTimeout(resolve, 400); });
      await rename(`${journals}-later`, journals);
      await release();
      expect((await sweep).results).toEqual(expect.arrayContaining([expect.objectContaining({ id: "pm-update", outcome: "skipped", skip_reason: "unfinished_transaction", transaction_ids: ["batch"] })]));
      expect(await readFile(getHistoryPath(pmPath, "pm-update"), "utf8")).toBe(before);
      expect((await client.itemTransactions.status("batch"))?.journal.status).toBe("applying");
    });
  });

  it.each<[string, BulkItemMutation]>([
    ["an update row", { ...rows.update!, options: { title: "Written", force: true } } as BulkItemMutation],
    ["a finalize row", { ...rows.finalize!, force: true } as BulkItemMutation],
  ])("%s with force passes an expired lock that only force may replace", async (_name, row) => {
    await withTracker(async (context) => {
      const { client, pmPath } = context;
      await seed(context, [row.op]);
      const settings = await readSettings(pmPath);
      await writeSettings(pmPath, { ...settings, governance: { ...settings.governance, preset: "custom", force_required_for_stale_lock: true } });
      const lock = path.join(pmPath, "locks", `${storageId(row)}.lock`);
      await writeFile(lock, JSON.stringify({ id: storageId(row), pid: 4_194_305, owner: "other", token: "other", host_identity: "0".repeat(64), process_start_identity: "1", created_at: "2026-12-01T00:00:00.000Z", ttl_seconds: 60 }));
      await expect(client.commitItemMutations({ transactionId: "batch", mutations: [row] })).resolves.toMatchObject({ status: "committed" });
    });
  });

  it("waits for an item that others write in turns, as its own write does", async () => {
    await withTracker(async (context) => {
      const { client, pmPath } = context;
      await seed(context, ["update"]);
      const settings = await readSettings(pmPath);
      await writeSettings(pmPath, { ...settings, locks: { ...settings.locks, wait_ms: 400 } });
      const hold = () => acquireLock(pmPath, "pm-update", 1800, "peer", false, false, 5_000);
      let release = await hold();
      const turns = (async () => {
        for (let turn = 0; turn < 4; turn += 1) {
          await new Promise((resolve) => { setTimeout(resolve, 250); });
          // The lock changes hands within one rename, so nobody reads it half written and takes it for abandoned.
          const next = path.join(pmPath, "next-turn.lock");
          await writeFile(next, (await readFile(path.join(pmPath, "locks", "pm-update.lock"), "utf8")).replace(/"token":\s*"[^"]*"/u, `"token": "turn-${turn}"`));
          await rename(next, path.join(pmPath, "locks", "pm-update.lock"));
        }
        await rm(path.join(pmPath, "locks", "pm-update.lock"));
        release = async () => {};
      })();
      const [committed] = await Promise.all([client.commitItemMutations({ transactionId: "batch", mutations: [rows.update!] }), turns]);
      expect(committed).toMatchObject({ status: "committed" });
      await release();
    });
  });

  it("reads the history a row starts from only once a rewrite of it is done", async () => {
    await withTracker(async (context) => {
      const { client, pmPath } = context;
      await seed(context, ["update"]);
      const settings = await readSettings(pmPath);
      await writeSettings(pmPath, { ...settings, locks: { ...settings.locks, wait_ms: 5_000 } });
      // The rewrite looked for transactions before this one was prepared, and holds the lock of the item until it is done.
      const release = await acquireLock(pmPath, "pm-update", 1800, author, false, false, 0);
      let isRewritten = false;
      await expect(client.commitItemMutations({ transactionId: "batch", mutations: [rows.update!, { op: "update", id: "missing", options: { title: "Never" } }], onTransition: once("prepared", async () => {
        setTimeout(() => {
          void (async () => {
            const file = getHistoryPath(pmPath, "pm-update");
            await writeFile(file, `${unsealed((await readFile(file, "utf8")).trim(), { message: "Rewritten" })}\n`);
            isRewritten = true;
            await release();
          })();
        }, 200);
      }) })).rejects.toThrow("missing");
      expect(isRewritten).toBe(true);
      // The row was undone over the rewritten history, which it can only be when it started from it.
      expect((await client.itemTransactions.status("batch"))?.journal.status).toBe("compensated");
      expect((await client.get("update")).item).toMatchObject({ title: "Secret" });
      await rm(path.join(pmPath, "transactions"), { recursive: true });
      expect(await unfinishedTransactionsOf(pmPath, "pm-update", "pm-")).toEqual([]);
    });
  });
});
