import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withTransactionStepMutation } from "../../../../src/core/checkpoint/mutation-context.js";
import {
  PmClient,
  WorkspaceTransactionInterruptedError,
  commitImportedItem,
  type BulkItemMutation,
  type WorkspaceTransactionTransitionContext,
} from "../../../../src/sdk/index.js";
import { acquireLock } from "../../../../src/core/lock/lock.js";
import { getItemPath } from "../../../../src/core/store/paths.js";
import { readSettings, writeSettings } from "../../../../src/core/store/settings.js";
import { readHistoryEntries } from "../../../../src/sdk/history-read.js";
import { readJournalFile, writeJournalFile } from "../../../helpers/transactionJournal.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

/** What happens right after an item's history was read, or a step's start was recorded. */
const peer: { read?: (id: string) => Promise<void>; entriesRead?: (id: string) => Promise<void>; started?: () => Promise<void> } = vi.hoisted(() => ({}));
/** Run what a peer does outside the scopes of the transaction, as another process would. */
const asPeer = AsyncLocalStorage.snapshot();
vi.mock("../../../../src/core/history/read.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/core/history/read.js")>();
  return { ...original, readHistorySnapshot: async (...args: Parameters<typeof original.readHistorySnapshot>) => {
    const snapshot = await original.readHistorySnapshot(...args);
    await asPeer(async () => peer.read?.(args[1]));
    return snapshot;
  }, readHistoryEntries: async (...args: Parameters<typeof original.readHistoryEntries>) => {
    const entries = await original.readHistoryEntries(...args);
    await asPeer(async () => peer.entriesRead?.(args[1]));
    return entries;
  } };
});
vi.mock("../../../../src/sdk/transactions/journal-store.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/sdk/transactions/journal-store.js")>();
  return { ...original, recordJournalStep: async (...args: Parameters<typeof original.recordJournalStep>) => {
    await original.recordJournalStep(...args);
    if (args[1].state === "started") await peer.started?.();
  } };
});
afterEach(() => { delete peer.read; delete peer.entriesRead; delete peer.started; });

type Listener = (event: WorkspaceTransactionTransitionContext) => void | Promise<void>;
type Context = { client: PmClient; pmPath: string };

const evidence = { resolution: "Done", expectedResult: "Works", actualResult: "Works" };
const refused: BulkItemMutation = { op: "update", id: "missing", options: { title: "Never" } };

/** The rows that close an item, by every way a batch has. */
const closings: ReadonlyArray<[string, BulkItemMutation]> = [
  ["a close row", { op: "close", id: "alpha", reason: "Done", options: evidence }],
  ["a close row that releases the claim", { op: "close", id: "alpha", reason: "Done", options: { ...evidence, releaseAssignment: true } }],
  ["an update row that closes", { op: "update", id: "alpha", options: { status: "closed", closeReason: "Done", ...evidence } }],
];

/** A tracker where Alpha blocks Beta by a link and by the scalar. */
async function withBlocked(run: (context: Context) => Promise<void>): Promise<void> {
  await withTempPmPath(async ({ pmPath }) => {
    const client = new PmClient({ pmRoot: pmPath, author: "agent" });
    // A locked item is refused at once, so no case waits for a lock that its peer keeps.
    const settings = await readSettings(pmPath);
    await writeSettings(pmPath, { ...settings, locks: { ...settings.locks, wait_ms: 0 } });
    await client.create({ id: "alpha", title: "Alpha", type: "Task" });
    await client.create({ id: "beta", title: "Beta", type: "Task", status: "blocked", blockedBy: "pm-alpha", blockedReason: "Waits for Alpha" });
    await run({ client, pmPath });
  });
}

const readItem = async ({ client }: Context, id: string): Promise<Record<string, unknown>> => (await client.get(id, { depth: "full" })).item as Record<string, unknown>;
const commit = ({ client }: Context, mutations: BulkItemMutation[], onTransition?: Listener) => client.commitItemMutations({ transactionId: "batch", mutations, onTransition });
const history = ({ pmPath }: Context, id: string) => readHistoryEntries(path.join(pmPath, "history", `${id}.jsonl`), id);
const journalPath = ({ pmPath }: Context): string => path.join(pmPath, "transactions", "sdk", "batch.json");
const once = (transition: string, stepId: string | undefined, act: () => Promise<void>): Listener => {
  let isDone = false;
  return async (event) => {
    if (isDone || event.transition !== transition || (stepId !== undefined && event.stepId !== stepId)) return;
    isDone = true;
    await act();
  };
};
const crash = () => Promise.reject(new WorkspaceTransactionInterruptedError("Crash"));

describe("the dependents that a closing row unblocks (pm-22pvb2)", () => {
  it.each(closings)("%s that is undone returns them to what they were", async (_name, closing) => {
    await withBlocked(async (context) => {
      const before = [await readItem(context, "alpha"), await readItem(context, "beta")];
      await expect(commit(context, [closing, refused])).rejects.toThrow("missing");
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
      expect((await history(context, "pm-beta")).slice(1).map(({ op, message, context: where }) => [op, message, where])).toEqual([
        ["update", "Auto-unblocked after blocker pm-alpha closed", expect.objectContaining({ item_transaction_step: expect.stringMatching(/^bulk-item-transaction batch .* apply$/u) })],
        ["restore", expect.stringMatching(/^bulk-item-transaction batch .* compensate$/u), expect.objectContaining({ transaction_compensation: expect.objectContaining({ transaction_id: "batch" }) })],
      ]);
    });
  });

  it.each(closings)("%s is undone together with the rows that changed a dependent", async (_name, closing) => {
    await withBlocked(async (context) => {
      const before = [await readItem(context, "alpha"), await readItem(context, "beta")];
      const around = (title: string): BulkItemMutation => ({ op: "update", id: "beta", options: { title } });
      await expect(commit(context, [around("First"), closing, around("Second"), refused])).rejects.toThrow("missing");
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
    });
  });

  it("unblocks for good when the batch commits", async () => {
    await withBlocked(async (context) => {
      const result = await commit(context, [closings[0]![1]]);
      expect(Object.values(result.results)).toMatchObject([{ id: "pm-alpha", op: "close", warnings: ["auto_unblocked:pm-beta:resolved_blockers=pm-alpha"] }]);
      expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
    });
  });

  it.each<[string, (context: Context) => Promise<unknown>, Record<string, unknown>]>([
    ["a new title", ({ client }) => client.update("beta", { title: "Peer title", author: "peer", force: true }), { title: "Peer title", status: "blocked", blocked_reason: "Waits for Alpha" }],
    ["a status", ({ client }) => client.update("beta", { status: "in_progress", author: "peer", force: true }), { status: "in_progress", blocked_reason: "Waits for Alpha" }],
    ["a note", ({ client }) => client.update("beta", { unblockNote: "Peer note", author: "peer", force: true }), { status: "blocked", unblock_note: "Peer note" }],
  ])("keeps what another writer changed on a dependent meanwhile: %s", async (_name, change, expected) => {
    await withBlocked(async (context) => {
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, async () => { await change(context); }))).rejects.toThrow("missing");
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
      const beta = await readItem(context, "beta");
      expect(beta).toMatchObject({ blocked_by: "pm-alpha", ...expected });
      expect(beta.dependencies).toMatchObject([{ id: "pm-alpha", kind: "blocked_by" }]);
      expect((await history(context, "pm-beta")).at(-1)).toMatchObject({ op: "update", message: expect.stringMatching(/^bulk-item-transaction batch .* compensate$/u), context: { transaction_compensation: { transaction_id: "batch" } } });
    });
  });

  it("blocks a dependent again that only a link of the closed item names, beside another writer's change", async () => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "delta", title: "Delta", type: "Task", status: "blocked", blockedReason: "Waits for Alpha" });
      await context.client.update("alpha", { dep: ["id=pm-delta,kind=blocks"] });
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, async () => {
        expect(await readItem(context, "delta")).toMatchObject({ status: "open" });
        await context.client.update("delta", { title: "Peer title", author: "peer", force: true });
      }))).rejects.toThrow("missing");
      const delta = await readItem(context, "delta");
      expect(delta).toMatchObject({ title: "Peer title", status: "blocked", blocked_reason: "Waits for Alpha" });
      expect(delta.dependencies ?? []).toEqual([]);
    });
  });

  it("returns a removed link beside one that another writer added, and not twice", async () => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "gamma", title: "Gamma", type: "Task" });
      const link = (id: string, kind: string) => context.client.update("beta", { dep: [`id=${id},kind=${kind}`], author: "peer", force: true });
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, async () => { await link("pm-gamma", "related"); }))).rejects.toThrow("missing");
      expect((await readItem(context, "beta")).dependencies).toMatchObject([{ id: "pm-alpha", kind: "blocked_by" }, { id: "pm-gamma", kind: "related" }]);
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, async () => { await link("pm-alpha", "blocked_by"); }))).rejects.toThrow("missing");
      expect(((await readItem(context, "beta")).dependencies as { id: string }[]).map(({ id }) => id).sort()).toEqual(["pm-alpha", "pm-gamma"]);
    });
  });

  it.each([["deleted", false], ["replaced by another item", true]])("leaves a dependent alone that a peer has %s", async (_name, isReplaced) => {
    await withBlocked(async (context) => {
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, async () => {
        await context.client.delete("beta", { author: "peer", force: true });
        if (isReplaced) await commitImportedItem({
          pmRoot: context.pmPath, id: "pm-beta", itemPath: getItemPath(context.pmPath, "Task", "pm-beta", "toon"), author: "peer", message: "Import", settings: await readSettings(context.pmPath), conflictWarningPrefix: "spec_import_lock_conflict",
          document: { metadata: { id: "pm-beta", title: "Other", description: "", type: "Task", status: "open", priority: 2, tags: [], created_at: "2026-11-16T00:00:00.000Z", updated_at: "2026-11-16T00:00:00.000Z" }, body: "" } as never,
        });
      }))).rejects.toThrow("missing");
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
      if (isReplaced) expect(await readItem(context, "beta")).toMatchObject({ title: "Other", status: "open" });
      else await expect(readItem(context, "beta")).rejects.toThrow("was deleted");
    });
  });

  it("keeps a change that lands while the undo is on its way to the lock", async () => {
    await withBlocked(async (context) => {
      const commentOnce = async (id: string): Promise<void> => {
        if (id !== "pm-beta") return;
        delete peer.read;
        await context.client.comments("beta", { add: "Peer comment", author: "peer", force: true });
      };
      await expect(commit(context, [closings[0]![1], refused], once("compensating", undefined, async () => { peer.read = commentOnce; }))).rejects.toThrow("missing");
      expect(peer.read).toBeUndefined();
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_by: "pm-alpha", comments: [{ text: "Peer comment" }] });
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
    });
  });

  it("finishes an undo that stopped between the dependent and the closed item", async () => {
    await withBlocked(async (context) => {
      const before = [await readItem(context, "alpha"), await readItem(context, "beta")];
      const releaseAlpha: (() => Promise<void>)[] = [];
      // Alpha is locked by a peer while the undo runs, so the undo stops after Beta.
      await expect(commit(context, [closings[0]![1], refused], once("step_compensating", undefined, async () => {
        releaseAlpha.push(await acquireLock(context.pmPath, "pm-alpha", 1800, "peer", false, false, 0));
      }))).rejects.toThrow();
      expect(await readItem(context, "beta")).toEqual(before[1]);
      expect(await readItem(context, "alpha")).toMatchObject({ status: "closed" });
      for (const release of releaseAlpha) await release();
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
      expect((await history(context, "pm-beta")).map(({ op }) => op)).toEqual(["create", "update", "restore"]);
    });
  });

  it("stops the undo while a peer holds the dependent, and finishes it afterwards", async () => {
    await withBlocked(async (context) => {
      const before = [await readItem(context, "alpha"), await readItem(context, "beta")];
      const releaseBeta: (() => Promise<void>)[] = [];
      await expect(commit(context, [closings[0]![1], refused], once("step_compensating", undefined, async () => {
        releaseBeta.push(await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0));
      }))).rejects.toMatchObject({ errors: [expect.anything(), { code: "lock_conflict" }] });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toMatchObject([{ status: "closed" }, { status: "open" }]);
      for (const release of releaseBeta) await release();
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
    });
  });

  it.each([["no list", "pm-beta"], ["an unsafe id", ["../beta"]], ["no text", [1]]])("refuses a damaged receipt with %s and changes nothing", async (_name, dependents) => {
    await withBlocked(async (context) => {
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, crash))).rejects.toThrow("Crash");
      const journal = await readJournalFile<{ compensationData: Record<string, Record<string, unknown>> }>(journalPath(context));
      for (const receipt of Object.values(journal.compensationData)) receipt.dependent_ids = dependents;
      await writeJournalFile(journalPath(context), journal);
      await expect(context.client.itemTransactions.abandon("batch", { reason: "Re-plan" })).rejects.toMatchObject({ code: "transaction_journal_invalid" });
      expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
      expect(await readItem(context, "alpha")).toMatchObject({ status: "closed" });
    });
  });

  describe("after a stop between the closure and the unblocking", () => {
    /** Commit rows, and stop as if killed after the closure is stored while a peer keeps Beta locked. */
    async function stopBeforeUnblocking(context: Context, mutations: BulkItemMutation[]): Promise<void> {
      const release = await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0);
      await expect(commit(context, mutations, once("step_applied", undefined, crash))).rejects.toThrow("Crash");
      await release();
      expect(await readItem(context, "alpha")).toMatchObject({ status: "closed" });
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked" });
    }

    it.each([closings[0]!, closings[2]!])("%s unblocks them when the batch resumes", async (_name, closing) => {
      await withBlocked(async (context) => {
        await stopBeforeUnblocking(context, [closing]);
        const { recovered, results } = await commit(context, [closing]);
        expect([recovered, ...Object.values(results)]).toEqual([true, { id: "pm-alpha", op: closing.op, warnings: ["auto_unblocked:pm-beta:resolved_blockers=pm-alpha"] }]);
        expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
        // The item was not closed a second time.
        expect((await history(context, "pm-alpha")).filter(({ op }) => op === "close" || op === "update")).toHaveLength(1);
      });
    });

    it.each([closings[0]!, closings[2]!])("%s is undone by an abandonment", async (_name, closing) => {
      await withBlocked(async (context) => {
        const before = [await readItem(context, "alpha"), await readItem(context, "beta")];
        await stopBeforeUnblocking(context, [closing]);
        await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
        expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
      });
    });

    it.each(["resume", "abandon"])("a row that also releases the claim finishes both, or undoes both: %s", async (outcome) => {
      await withBlocked(async (context) => {
        const { client, pmPath } = context;
        await client.claim("alpha", { author: "agent" });
        const before = [await readItem(context, "alpha"), await readItem(context, "beta")];
        const [, closing] = closings[1]!;
        peer.started = crash;
        await expect(commit(context, [closing])).rejects.toThrow("Crash");
        delete peer.started;
        // The closure of the row, as a process that was killed right after it leaves it.
        const [stepId] = (await readJournalFile<{ startedStepIds: string[] }>(journalPath(context))).startedStepIds;
        const release = await acquireLock(pmPath, "pm-beta", 1800, "peer", false, false, 0);
        await withTransactionStepMutation({ pmRoot: pmPath, itemId: "pm-alpha", marker: `bulk-item-transaction batch ${stepId} apply` }, () => client.close("alpha", "Done", evidence));
        await release();
        expect(await readItem(context, "beta")).toMatchObject({ status: "blocked" });
        if (outcome === "resume") {
          const { results } = await commit(context, [closing]);
          expect(Object.values(results)).toMatchObject([{ id: "pm-alpha", op: "close", warnings: expect.arrayContaining(["auto_unblocked:pm-beta:resolved_blockers=pm-alpha"]) }]);
          expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
          expect(await readItem(context, "alpha")).not.toHaveProperty("assignee");
        } else {
          await client.itemTransactions.abandon("batch", { reason: "Re-plan" });
          expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
        }
      });
    });

    it("undoes them as well when a later row fails after the resume", async () => {
      await withBlocked(async (context) => {
        const before = [await readItem(context, "alpha"), await readItem(context, "beta")];
        await stopBeforeUnblocking(context, [closings[0]![1], refused]);
        await expect(commit(context, [closings[0]![1], refused])).rejects.toThrow("missing");
        expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
      });
    });

    it.each([1, 2, 3, 4])("writes nothing for an item that a peer deletes while the batch resumes: at read %i", async (at) => {
      await withBlocked(async (context) => {
        await stopBeforeUnblocking(context, [closings[0]![1]]);
        let reads = 0;
        peer.entriesRead = async (id) => {
          if (id !== "pm-alpha" || (reads += 1) !== at) return;
          delete peer.entriesRead;
          await context.client.delete("alpha", { author: "peer", force: true });
        };
        await commit(context, [closings[0]![1]]).catch(() => undefined);
        expect(peer.entriesRead).toBeUndefined();
        await expect(readItem(context, "alpha")).rejects.toThrow("was deleted");
        expect((await history(context, "pm-alpha")).at(-1)).toMatchObject({ op: "delete" });
      });
    });

    it("leaves them blocked when a peer has reopened the item since", async () => {
      await withBlocked(async (context) => {
        await stopBeforeUnblocking(context, [closings[0]![1]]);
        await context.client.update("alpha", { status: "open", author: "peer", force: true });
        await commit(context, [closings[0]![1]]);
        expect(await readItem(context, "beta")).toMatchObject({ status: "blocked" });
      });
    });
  });

  it("names them in the receipt of the row", async () => {
    await withBlocked(async (context) => {
      await commit(context, [closings[0]![1]]);
      const { compensationData } = await readJournalFile<{ compensationData: Record<string, unknown> }>(journalPath(context));
      expect(Object.values(compensationData)).toMatchObject([{ target_id: "pm-alpha", dependent_ids: ["pm-beta"] }]);
    });
  });
});
