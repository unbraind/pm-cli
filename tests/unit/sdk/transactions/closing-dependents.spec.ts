import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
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
import type { PmCliError } from "../../../../src/core/shared/errors.js";
import { readLocatedItem } from "../../../../src/core/store/item-store.js";
import { getItemPath, getLockPath } from "../../../../src/core/store/paths.js";
import { readSettings, writeSettings } from "../../../../src/core/store/settings.js";
import { resolveRuntimeStatusRegistry } from "../../../../src/core/schema/runtime-schema.js";
import { readHistoryEntries } from "../../../../src/sdk/history-read.js";
import { isRecordedDependent } from "../../../../src/sdk/transactions/dependent-record.js";
import { readJournalFile, writeJournalFile } from "../../../helpers/transactionJournal.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";
import { deriveStepId } from "../../../../src/sdk/transactions/item-plan.js";

/** What happens right before or after an item's history was read, or after a step's start was recorded, or before its undo is recorded. */
const peer: { read?: (id: string) => Promise<void>; entriesReading?: (id: string) => Promise<void>; entriesRead?: (id: string) => Promise<void>; started?: () => Promise<void>; undone?: () => Promise<void> } = vi.hoisted(() => ({}));
/** Run what a peer does outside the scopes of the transaction, as another process would. */
const asPeer = AsyncLocalStorage.snapshot();
vi.mock("../../../../src/core/history/read.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/core/history/read.js")>();
  return { ...original, readHistorySnapshot: async (...args: Parameters<typeof original.readHistorySnapshot>) => {
    const snapshot = await original.readHistorySnapshot(...args);
    await asPeer(async () => peer.read?.(args[1]));
    return snapshot;
  }, readHistoryEntries: async (...args: Parameters<typeof original.readHistoryEntries>) => {
    await asPeer(async () => peer.entriesReading?.(args[1]));
    const entries = await original.readHistoryEntries(...args);
    await asPeer(async () => peer.entriesRead?.(args[1]));
    return entries;
  } };
});
vi.mock("../../../../src/sdk/transactions/journal-store.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/sdk/transactions/journal-store.js")>();
  return { ...original, recordJournalStep: async (...args: Parameters<typeof original.recordJournalStep>) => {
    if (args[1].state === "compensated") await peer.undone?.();
    await original.recordJournalStep(...args);
    if (args[1].state === "started") await peer.started?.();
  } };
});
afterEach(() => { delete peer.read; delete peer.entriesReading; delete peer.entriesRead; delete peer.started; delete peer.undone; });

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
const historyFile = ({ pmPath }: Context, id: string): string => path.join(pmPath, "history", `${id}.jsonl`);

/** A peer deletes an item and stores another one at its id. */
async function replaceItem(context: Context, id: string, status: string, fields: object = {}): Promise<void> {
  await context.client.delete(id, { author: "peer", force: true });
  await importOther(context, id, status, fields);
}

/** A peer stores another item at an id that a deleted one had. */
async function importOther({ pmPath }: Context, id: string, status: string, fields: object = {}): Promise<void> {
  await commitImportedItem({
    pmRoot: pmPath, id: `pm-${id}`, itemPath: getItemPath(pmPath, "Task", `pm-${id}`, "toon"), author: "peer", message: "Import", settings: await readSettings(pmPath), conflictWarningPrefix: "spec_import_lock_conflict",
    document: { metadata: { id: `pm-${id}`, title: "Other", description: "", type: "Task", status, priority: 2, tags: [], created_at: "2026-11-16T00:00:00.000Z", updated_at: "2026-11-16T00:00:00.000Z", ...fields }, body: "" } as never,
  });
}

/** How a peer blocks Beta. */
const byPeer = { blocked_by: "pm-alpha", blocked_reason: "Peer" };

/** What a disk that fails for a moment answers. */
const failedRead = (): Error => Object.assign(new Error("EIO: i/o error, read"), { code: "EIO", errno: -5, syscall: "read" });

/** A peer opens Beta and blocks it again. */
async function openAndBlock({ client }: Context): Promise<void> {
  await client.update("beta", { status: "open", unset: ["blocked_by", "blocked_reason"], depRemove: ["id=pm-alpha,kind=blocked_by"], author: "peer", force: true });
  await client.update("beta", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Peer", author: "peer", force: true });
}

/** A peer blocks Beta without naming an item, and opens it again. */
async function blockAndOpen({ client }: Context): Promise<void> {
  await client.update("beta", { status: "blocked", blockedReason: "Peer", author: "peer", force: true });
  await client.update("beta", { status: "open", unset: ["blocked_reason"], author: "peer", force: true });
}

/** Store a history as an earlier version did, which called the metadata front matter. */
async function useOlderLayout(context: Context, id: string): Promise<void> {
  const entries = (await history(context, id)).map(({ ts, author, op, patch, before_hash, after_hash }) => ({ ts, author, op, patch: patch.map((change) => ({ ...change, path: change.path.replace(/^\/metadata/u, "/front_matter") })), before_hash, after_hash }));
  expect(JSON.stringify(entries)).toContain("/front_matter/status");
  await writeFile(historyFile(context, id), `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
}

/** Let a peer act whose clock is an hour behind, or ahead by the given hours. */
async function withClockBehind(act: () => Promise<unknown>, ahead = -1): Promise<void> {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ahead * 3_600_000 });
  try {
    await act();
  } finally {
    vi.useRealTimers();
  }
}

/** Give the open status another name, and keep the old one as an alias. */
async function renameOpen({ pmPath }: Context): Promise<void> {
  const { statuses, workflow } = (await readSettings(pmPath)).schema;
  const renamed = statuses.map((status) => (status.id === "open" ? { ...status, id: "todo", aliases: ["open"] } : status));
  await writeFile(path.join(pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: renamed }));
  await writeFile(path.join(pmPath, "schema", "workflows.json"), JSON.stringify({ workflow: { ...workflow, open_status: "todo" } }));
  const registry = resolveRuntimeStatusRegistry((await readSettings(pmPath)).schema);
  expect([registry.open_status, registry.alias_to_id.get("open")]).toEqual(["todo", "todo"]);
}

/** Drop the names of the dependents from the receipts, as in the journal of a version that did not record them. */
async function forgetDependents(context: Context, named = ["pm-beta"]): Promise<void> {
  const journal = await readJournalFile<{ compensationData: Record<string, Record<string, unknown>> }>(journalPath(context));
  expect(Object.values(journal.compensationData)).toMatchObject([{ dependents: named.map((id) => ({ target_id: id })) }]);
  for (const receipt of Object.values(journal.compensationData)) delete receipt.dependents;
  await writeJournalFile(journalPath(context), journal);
}

/** Give another status the role of the open one, which unblocking gives. */
async function openAsInProgress({ pmPath }: Context): Promise<void> {
  const file = path.join(pmPath, "schema", "workflows.json");
  const { workflow } = (await readSettings(pmPath)).schema;
  await writeFile(file, JSON.stringify({ workflow: { ...workflow, open_status: "in_progress" } }));
  expect(resolveRuntimeStatusRegistry((await readSettings(pmPath)).schema).open_status).toBe("in_progress");
}

/** Run something as a peer when the undo has judged Beta and is on its way to its lock. */
function beforeLockOfBeta(act: () => Promise<unknown>): Listener {
  return once("step_compensating", undefined, async () => {
    peer.entriesRead = async (id) => {
      if (id !== "pm-beta") return;
      delete peer.entriesRead;
      await act();
    };
  });
}

/** The recorded entries of a history without the last one, as a kill between the item and its history leaves them. */
async function dropLastEntry(context: Context, id: string): Promise<void> {
  const recorded = (await readFile(historyFile(context, id), "utf8")).trimEnd().split("\n");
  await writeFile(historyFile(context, id), `${recorded.slice(0, -1).join("\n")}\n`);
}

describe("the dependents that a closing row unblocks (pm-22pvb2)", () => {
  it.each(closings)("%s that is undone returns them to what they were", async (_name, closing) => {
    await withBlocked(async (context) => {
      const before = [await readItem(context, "alpha"), await readItem(context, "beta")];
      await expect(commit(context, [closing, refused])).rejects.toThrow("missing");
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
      expect((await history(context, "pm-beta")).slice(1).map(({ op, message, context: where }) => [op, message, where])).toEqual([
        ["update", "Auto-unblocked after blocker pm-alpha closed", expect.objectContaining({ item_transaction_step: expect.stringMatching(/^bulk-item-transaction batch .* apply$/u) })],
        ["update", expect.stringMatching(/^bulk-item-transaction batch .* compensate$/u), expect.objectContaining({ transaction_compensation: expect.objectContaining({ transaction_id: "batch" }) })],
      ]);
      // The item has its earlier activity time again, and the entry says when it was written.
      const times = (await history(context, "pm-beta")).map(({ ts }) => ts);
      expect(times).toEqual([...times].sort());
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

  it.each<[string, object]>([
    ["title", { title: "Peer title" }], ["related link", { title: "Peer title", dep: ["id=pm-beta,kind=related"] }],
  ])("blocks a dependent again that only a link of the closed item names, beside another writer's %s", async (_name, change) => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "delta", title: "Delta", type: "Task", status: "blocked", blockedReason: "Waits for Alpha" });
      await context.client.update("alpha", { dep: ["id=pm-delta,kind=blocks"] });
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, async () => {
        expect(await readItem(context, "delta")).toMatchObject({ status: "open" });
        await context.client.update("delta", { ...change, author: "peer", force: true });
      }))).rejects.toThrow("missing");
      const delta = await readItem(context, "delta");
      expect(delta).toMatchObject({ title: "Peer title", status: "blocked", blocked_reason: "Waits for Alpha" });
      expect(((delta.dependencies ?? []) as { kind: string }[]).filter(({ kind }) => kind !== "related")).toEqual([]);
    });
  });

  it("returns a removed link beside one that a peer added to an item of the same id in another workspace (pm-f8r2kz)", async () => {
    await withBlocked(async (context) => {
      const linkOutside = async () => { await context.client.update("beta", { dep: ["id=pm-alpha,kind=blocked_by,source_kind=global"], author: "peer", force: true }); };
      await expect(commit(context, [closings[0]![1], refused], once("step_applied", undefined, linkOutside))).rejects.toThrow("missing");
      const { status, dependencies } = await readItem(context, "beta");
      expect(status).toBe("blocked");
      expect((dependencies as Array<{ id: string; kind: string; source_kind?: string }>).map(({ id, kind, source_kind: sourceKind }) => [id, kind, sourceKind === "global"]).sort()).toEqual([["pm-alpha", "blocked_by", false], ["pm-alpha", "blocked_by", true]]);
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
        await (isReplaced ? replaceItem(context, "beta", "open") : context.client.delete("beta", { author: "peer", force: true }));
      }))).rejects.toThrow("missing");
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
      if (isReplaced) expect(await readItem(context, "beta")).toMatchObject({ title: "Other", status: "open" });
      else await expect(readItem(context, "beta")).rejects.toThrow("was deleted");
    });
  });

  it.each([["that nobody else changed", false], ["that a peer had changed before", true]])("blocks no item that replaces a dependent %s while the undo is on its way to the lock", async (_name, isChanged) => {
    await withBlocked(async (context) => {
      const replace = beforeLockOfBeta(() => replaceItem(context, "beta", "open"));
      await expect(commit(context, [closings[0]![1], refused], async (event) => {
        if (isChanged && event.transition === "step_recorded") await context.client.update("beta", { title: "Peer title", author: "peer", force: true });
        await replace(event);
      })).rejects.toThrow("missing");
      expect(await readItem(context, "beta")).toMatchObject({ title: "Other", status: "open" });
      expect((await readItem(context, "beta")).dependencies).toBeUndefined();
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
    });
  });

  it("undoes the rest when a peer deletes a dependent while the undo is on its way to the lock", async () => {
    await withBlocked(async (context) => {
      await expect(commit(context, [closings[0]![1], refused], beforeLockOfBeta(() => context.client.delete("beta", { author: "peer", force: true })))).rejects.toThrow("missing");
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
      await expect(readItem(context, "beta")).rejects.toThrow("was deleted");
    });
  });

  it("keeps an edit of the file of a dependent that its history does not record", async () => {
    await withBlocked(async (context) => {
      const file = getItemPath(context.pmPath, "Task", "pm-beta", "toon");
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, async () => {
        await writeFile(file, (await readFile(file, "utf8")).replace("title: Beta", "title: Edited"));
      }))).rejects.toThrow("missing");
      expect(await readItem(context, "beta")).toMatchObject({ title: "Edited", status: "blocked", blocked_by: "pm-alpha" });
    });
  });

  it("returns a dependent whose history was rewritten by force and names the row no more", async () => {
    await withBlocked(async (context) => {
      const before = [await readItem(context, "alpha"), await readItem(context, "beta")];
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, crash))).rejects.toThrow("Crash");
      await context.client.historyCompact("beta", { force: true });
      expect(JSON.stringify(await history(context, "pm-beta"))).not.toContain("bulk-item-transaction");
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
    });
  });

  it("keeps a change that lands while the undo is on its way to the lock", async () => {
    await withBlocked(async (context) => {
      const comment = beforeLockOfBeta(() => context.client.comments("beta", { add: "Peer comment", author: "peer", force: true }));
      await expect(commit(context, [closings[0]![1], refused], comment)).rejects.toThrow("missing");
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_by: "pm-alpha", comments: [{ text: "Peer comment" }] });
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
    });
  });

  it.each<[string, (context: Context) => Promise<unknown>]>([
    ["a peer changed", ({ client }) => client.update("beta", { blockedReason: "Waits for a review of Alpha", author: "peer", force: true })],
    ["somebody changed in the file", async ({ pmPath }) => {
      const file = getItemPath(pmPath, "Task", "pm-beta", "toon");
      await writeFile(file, (await readFile(file, "utf8")).replace("Waits for Alpha", "Waits for a review of Alpha"));
    }],
  ])("returns what %s after the row had named the dependent and before it held its lock", async (_name, change) => {
    await withBlocked(async (context) => {
      let starts = 0;
      peer.started = async () => {
        if ((starts += 1) === 2) await asPeer(() => change(context));
      };
      await expect(commit(context, [closings[0]![1], refused])).rejects.toThrow("missing");
      expect(starts).toBe(3);
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_by: "pm-alpha", blocked_reason: "Waits for a review of Alpha" });
    });
  });

  it("commits without a dependent that a peer deletes before the row names it", async () => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "gamma", title: "Gamma", type: "Task", status: "blocked", blockedBy: "pm-alpha" });
      peer.entriesRead = async (id) => {
        if (id !== "pm-beta") return;
        delete peer.entriesRead;
        await context.client.delete("gamma", { author: "peer", force: true });
      };
      const { results } = await commit(context, [closings[0]![1]]);
      expect(Object.values(results)).toMatchObject([{ warnings: ["auto_unblocked:pm-beta:resolved_blockers=pm-alpha", expect.stringMatching(/^auto_unblock_failed:pm-gamma:.*was deleted/u)] }]);
      const { compensationData } = await readJournalFile<{ compensationData: Record<string, { dependents: object[] }> }>(journalPath(context));
      expect(Object.values(compensationData)[0]!.dependents).toMatchObject([{ target_id: "pm-beta" }]);
    });
  });

  it("returns no fields of an item to another one that took its id before the row held its lock", async () => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "gamma", title: "Gamma", type: "Task", status: "blocked", blockedBy: "pm-alpha" });
      let starts = 0;
      peer.started = async () => {
        if ((starts += 1) === 2) await asPeer(async () => { await context.client.delete("gamma", { author: "peer", force: true }); await replaceItem(context, "beta", "open"); });
      };
      await expect(commit(context, [closings[0]![1], refused])).rejects.toThrow("missing");
      expect(await readItem(context, "beta")).toMatchObject({ title: "Other", status: "open" });
      await expect(readItem(context, "gamma")).rejects.toThrow("was deleted");
    });
  });

  it.each([["one", 1], ["several", 3]])("unblocks a dependent again when a peer closes the item while the undo returns %s", async (_name, count) => {
    await withBlocked(async (context) => {
      const ids = ["beta", ...["gamma", "delta"].slice(0, Number(count) - 1)];
      for (const id of ids.slice(1)) await context.client.create({ id, title: id, type: "Task", status: "blocked", blockedBy: "pm-alpha" });
      const close = beforeLockOfBeta(() => asPeer(() => context.client.close("alpha", "Done by a peer", { ...evidence, author: "peer", force: true })));
      await expect(commit(context, [closings[0]![1], refused], close)).rejects.toThrow("missing");
      expect(await readItem(context, "alpha")).toMatchObject({ status: "closed", close_reason: "Done by a peer" });
      for (const id of ids) expect(await readItem(context, id), id).toMatchObject({ status: "open" });
    });
  });

  it("unblocks a dependent again when a kill kept the closure of a peer out of the history of the item (pm-f8r2kz)", async () => {
    await withBlocked(async (context) => {
      const close = beforeLockOfBeta(() => asPeer(async () => {
        await context.client.close("alpha", "Done by a peer", { ...evidence, author: "peer", force: true });
        await dropLastEntry(context, "pm-alpha");
      }));
      await expect(commit(context, [closings[0]![1], refused], close)).rejects.toThrow("missing");
      expect(await readItem(context, "alpha")).toMatchObject({ status: "closed", close_reason: "Done by a peer" });
      expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
    });
  });

  it("leaves a dependent blocked that a peer blocked for another reason before it closed the item again", async () => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "gamma", title: "Gamma", type: "Task", status: "blocked", blockedBy: "pm-alpha" });
      const act = beforeLockOfBeta(() => asPeer(async () => {
        await context.client.close("alpha", "Done by a peer", { ...evidence, author: "peer", force: true });
        await context.client.delete("gamma", { author: "peer", force: true });
        await context.client.update("beta", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Waits for a review of Alpha", author: "peer", force: true });
      }));
      await expect(commit(context, [closings[0]![1], refused], act)).rejects.toThrow("missing");
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_reason: "Waits for a review of Alpha" });
    });
  });

  it("blocks no dependent while the item stays closed, and finishes the undo later", async () => {
    await withBlocked(async (context) => {
      const before = [await readItem(context, "alpha"), await readItem(context, "beta")];
      const releaseAlpha: (() => Promise<void>)[] = [];
      await expect(commit(context, [closings[0]![1], refused], once("step_compensating", undefined, async () => {
        releaseAlpha.push(await acquireLock(context.pmPath, "pm-alpha", 1800, "peer", false, false, 0));
      }))).rejects.toMatchObject({ errors: [expect.anything(), { code: "lock_conflict" }] });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toMatchObject([{ status: "closed" }, { status: "open" }]);
      for (const release of releaseAlpha) await release();
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
      expect((await history(context, "pm-beta")).map(({ op }) => op)).toEqual(["create", "update", "update"]);
    });
  });

  it.each((["gamma", "delta"] as const).flatMap((stopsAt) => ([
    ["deletes the closed item", ({ client }) => client.delete("alpha", { author: "peer", force: true })],
    ["closes it again", ({ client }) => client.close("alpha", "Done by a peer", { ...evidence, author: "peer", force: true })],
    ["stores another item at its id", (context) => replaceItem(context, "alpha", "open")],
    ["closes it again, past a locked item,", async ({ client, pmPath }) => {
      const release = await acquireLock(pmPath, "pm-gamma", 1800, "peer", false, false, 0);
      await client.close("alpha", "Done by a peer", { ...evidence, author: "peer", force: true });
      await release();
    }],
  ] satisfies [string, (context: Context) => Promise<unknown>][])
    // A closure in between unblocks the item that was returned already, in the name of the peer, and the undo refuses to overwrite that.
    .filter(([name]) => stopsAt === "gamma" || name !== "closes it again")
    .map(([name, act]) => [name, stopsAt, act] as const)))("undoes the earlier rows of the dependents as well when a peer %s while the undo is stopped before the return of %s (pm-1z9zue)", async (_name, stopsAt, act) => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "gamma", title: "Gamma", type: "Task" });
      const before = await readItem(context, "gamma");
      const waits = { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Waits in the batch" };
      const rows: BulkItemMutation[] = [{ op: "update", id: "gamma", options: { title: "Gamma, edited", ...waits } }, { op: "create", id: "delta", options: { title: "Delta", type: "Task", ...waits } }, closings[0]![1], refused];
      const held: (() => Promise<void>)[] = [];
      // The undo returns the dependents in reverse order, so it stops before the first of them or after it.
      await expect(commit(context, rows, once("step_compensating", undefined, async () => {
        held.push(await acquireLock(context.pmPath, `pm-${stopsAt}`, 1800, "peer", false, false, 0));
      }))).rejects.toMatchObject({ errors: [expect.anything(), { code: "lock_conflict" }] });
      for (const id of ["alpha", "beta", "gamma", "delta"]) expect(await readItem(context, id), id).toMatchObject({ status: id === "gamma" && stopsAt === "delta" ? "blocked" : "open" });
      for (const release of held) await release();
      await act(context);
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect(await readJournalFile(journalPath(context))).toMatchObject({ status: "abandoned" });
      expect(await readItem(context, "gamma")).toEqual(before);
      expect(await readItem(context, "delta")).toMatchObject({ status: "closed" });
      // Only the closing row had written this one, and it has nothing to wait for now.
      expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
    });
  });

  it.each([["with a message of its own", undefined], ["with a message that names the batch", "bulk-item-transaction batch waiting for Alpha"]])("leaves a dependent open that a peer changed %s after the batch had, where the undo of its earlier row is refused anyway (pm-1z9zue)", async (_name, message) => {
    await withBlocked(async (context) => {
      const held: (() => Promise<void>)[] = [];
      await expect(commit(context, [{ op: "update", id: "beta", options: { title: "Beta, edited" } }, closings[0]![1], refused], once("step_compensating", undefined, async () => {
        held.push(await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0));
      }))).rejects.toMatchObject({ errors: [expect.anything(), { code: "lock_conflict" }] });
      for (const release of held) await release();
      await context.client.update("beta", { title: "Beta of a peer", author: "peer", force: true, message });
      await context.client.close("alpha", "Done by a peer", { ...evidence, author: "peer", force: true });
      await expect(context.client.itemTransactions.abandon("batch", { reason: "Re-plan" })).rejects.toThrow();
      expect(await readItem(context, "beta")).toMatchObject({ title: "Beta of a peer", status: "open" });
    });
  });

  it("takes no write of an earlier batch with the same id for one of an earlier row (pm-1z9zue)", async () => {
    await withBlocked(async (context) => {
      await context.client.update("beta", { blockedBy: "none", status: "open" });
      await commit(context, [{ op: "update", id: "beta", options: { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Waits for Alpha" } }]);
      await rm(journalPath(context));
      const held: (() => Promise<void>)[] = [];
      await expect(commit(context, [{ op: "create", id: "gamma", options: { title: "Gamma", type: "Task" } }, closings[0]![1], refused], once("step_compensating", undefined, async () => {
        held.push(await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0));
      }))).rejects.toMatchObject({ errors: [expect.anything(), { code: "lock_conflict" }] });
      for (const release of held) await release();
      await context.client.delete("alpha", { author: "peer", force: true });
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
    });
  });

  it("takes no message of a peer for a write of an earlier row (pm-1z9zue)", async () => {
    await withBlocked(async (context) => {
      await context.client.update("beta", { priority: "1", message: "bulk-item-transaction batch waiting for Alpha", author: "peer", force: true });
      const held: (() => Promise<void>)[] = [];
      await expect(commit(context, [{ op: "create", id: "gamma", options: { title: "Gamma", type: "Task" } }, closings[0]![1], refused], once("step_compensating", undefined, async () => {
        held.push(await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0));
      }))).rejects.toMatchObject({ errors: [expect.anything(), { code: "lock_conflict" }] });
      for (const release of held) await release();
      await context.client.delete("alpha", { author: "peer", force: true });
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect(await readItem(context, "beta")).toMatchObject({ priority: 1, status: "open" });
    });
  });

  it("leaves a dependent open without the closed item where only an undone attempt of the batch had written it before (pm-1z9zue)", async () => {
    await withBlocked(async (context) => {
      const rows: BulkItemMutation[] = [closings[0]![1], { op: "update", id: "beta", options: { title: "Beta, edited" } }, refused];
      await expect(commit(context, rows)).rejects.toThrow("missing");
      const held: (() => Promise<void>)[] = [];
      await expect(commit(context, rows, async ({ transition, stepId }) => {
        if (transition === "step_compensated" && stepId!.includes("beta")) held.push(await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0));
      })).rejects.toMatchObject({ errors: [expect.anything(), { code: "lock_conflict" }] });
      for (const release of held) await release();
      await context.client.delete("alpha", { author: "peer", force: true });
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect(await readItem(context, "beta")).toMatchObject({ title: "Beta", status: "open" });
    });
  });

  it("returns no dependent to another item that a peer created at the id of the closed one while the undo was interrupted", async () => {
    await withBlocked(async (context) => {
      const releaseBeta: (() => Promise<void>)[] = [];
      await expect(commit(context, [closings[0]![1], refused], once("step_compensating", undefined, async () => {
        releaseBeta.push(await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0));
      }))).rejects.toMatchObject({ errors: [expect.anything(), { code: "lock_conflict" }] });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toMatchObject([{ status: "open" }, { status: "open" }]);
      for (const release of releaseBeta) await release();
      await replaceItem(context, "alpha", "open");
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toMatchObject([{ title: "Other" }, { status: "open" }]);
    });
  });

  it("leaves the dependents open when a comment of a peer keeps the item closed", async () => {
    await withBlocked(async (context) => {
      const comment = once("step_compensating", undefined, async () => {
        peer.read = async (id) => {
          if (id !== "pm-alpha") return;
          delete peer.read;
          await context.client.comments("alpha", { add: "Peer comment", author: "peer", force: true });
        };
      });
      await expect(commit(context, [closings[0]![1], refused], comment)).rejects.toThrow("compensation failed");
      await expect(context.client.itemTransactions.abandon("batch", { reason: "Re-plan" })).rejects.toMatchObject({ code: "transaction_partial_mutation", context: { item_id: "pm-alpha" } });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toMatchObject([{ status: "closed" }, { status: "open" }]);
    });
  });

  it.each(closings)("%s: an undo that stopped at the dependent leaves it open when a peer has closed the item since", async (_name, closing) => {
    await withBlocked(async (context) => {
      const releaseBeta: (() => Promise<void>)[] = [];
      await expect(commit(context, [closing, refused], once("step_compensating", undefined, async () => {
        releaseBeta.push(await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0));
      }))).rejects.toMatchObject({ errors: [expect.anything(), { code: "lock_conflict" }] });
      for (const release of releaseBeta) await release();
      await context.client.close("alpha", "Done by a peer", { ...evidence, author: "peer", force: true });
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toMatchObject([{ status: "closed", close_reason: "Done by a peer" }, { status: "open" }]);
    });
  });

  it.each(["abandon", "resume"])("returns a dependent whose unblocking was stored but not recorded, as after a kill between both writes: %s", async (outcome) => {
    await withBlocked(async (context) => {
      const before = await readItem(context, "beta");
      await expect(commit(context, [closings[0]![1], refused], once("step_applied", undefined, crash))).rejects.toThrow("Crash");
      await dropLastEntry(context, "pm-beta");
      if (outcome === "abandon") await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      else await expect(commit(context, [closings[0]![1], refused])).rejects.toThrow("missing");
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
      expect(await readItem(context, "beta")).toEqual(before);
    });
  });

  it("returns a dependent that a peer changed after its unblocking was stored but not recorded", async () => {
    await withBlocked(async (context) => {
      await expect(commit(context, [closings[0]![1], refused], once("step_applied", undefined, crash))).rejects.toThrow("Crash");
      await dropLastEntry(context, "pm-beta");
      await context.client.update("beta", { title: "Peer title", author: "peer", force: true });
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toMatchObject([{ status: "open" }, { title: "Peer title", status: "blocked", blocked_by: "pm-alpha" }]);
    });
  });

  it("undoes a row on a dependent with an earlier change that its history lacks", async () => {
    await withBlocked(async (context) => {
      await context.client.update("beta", { blockedReason: "Waits longer" });
      await dropLastEntry(context, "pm-beta");
      const before = [await readItem(context, "alpha"), await readItem(context, "beta")];
      await expect(commit(context, [closings[0]![1], refused])).rejects.toThrow("missing");
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
    });
  });

  it("does not take the note of an earlier unblocking for the one of the row", async () => {
    await withBlocked(async (context) => {
      await context.client.update("beta", { unblockNote: "Auto-unblocked after blocker pm-alpha closed; all blockers resolved (pm-alpha)." });
      const before = await readItem(context, "beta");
      const release = await acquireLock(context.pmPath, "pm-beta", 1800, "other", false, false, 0);
      await expect(commit(context, [closings[0]![1], refused])).rejects.toThrow("missing");
      await release();
      expect(await readItem(context, "beta")).toEqual(before);
      expect((await history(context, "pm-beta")).map(({ op }) => op)).toEqual(["create", "update"]);
    });
  });

  /** Beta waits for Alpha a second time and still shows the note of the first unblocking. */
  async function blockAgain({ client }: Context): Promise<void> {
    await client.close("alpha", "Done", evidence);
    await client.update("alpha", { status: "open" });
    await client.update("beta", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Waits for Alpha" });
  }
  const openByHand = ({ client }: Context) => client.update("beta", { status: "open", unset: ["blocked_by", "blocked_reason"], title: "Peer title", author: "peer", force: true });

  it("leaves a dependent open that a peer opened while the row could not write it, whatever note it shows", async () => {
    await withBlocked(async (context) => {
      await blockAgain(context);
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", unblock_note: expect.stringContaining("pm-alpha closed") });
      const release = await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0);
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, async () => {
        await release();
        await openByHand(context);
      }))).rejects.toThrow("missing");
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
      expect(await readItem(context, "beta")).toMatchObject({ status: "open", title: "Peer title" });
      expect((await history(context, "pm-beta")).at(-1)).toMatchObject({ author: "peer" });
    });
  });

  it.each(["entriesReading", "entriesRead"] as const)("leaves a dependent open that a peer opened while the row was reading it, whatever note it shows (%s)", async (moment) => {
    await withBlocked(async (context) => {
      await blockAgain(context);
      peer.started = async () => {
        delete peer.started;
        peer[moment] = async (id) => {
          if (id !== "pm-beta") return;
          delete peer[moment];
          await openByHand(context);
        };
      };
      await expect(commit(context, [closings[0]![1], refused])).rejects.toThrow("missing");
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
      expect(await readItem(context, "beta")).toMatchObject({ status: "open", title: "Peer title" });
      expect((await history(context, "pm-beta")).at(-1)).toMatchObject({ author: "peer" });
    });
  });

  it("returns a dependent that a peer had deleted and restored before its unblocking was stored but not recorded", async () => {
    await withBlocked(async (context) => {
      const { client } = context;
      const before = await readItem(context, "beta");
      peer.started = async () => {
        delete peer.started;
        peer.entriesRead = async (id) => {
          if (id !== "pm-beta") return;
          delete peer.entriesRead;
          await client.delete("beta", { author: "peer", force: true });
          await client.restore("beta", "1", { author: "peer", force: true });
        };
      };
      await expect(commit(context, [closings[0]![1], refused], once("step_applied", undefined, crash))).rejects.toThrow("Crash");
      expect((await history(context, "pm-beta")).map(({ op }) => op)).toEqual(["create", "delete", "restore", "update"]);
      await dropLastEntry(context, "pm-beta");
      expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
      await client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
      expect(await readItem(context, "beta")).toEqual(before);
    });
  });

  it.each(["rolled back", "abandoned"])("leaves a dependent open that a peer blocked and opened again after the row unblocked it: %s", async (outcome) => {
    await withBlocked(async (context) => {
      const blockAndOpen = async () => {
        await context.client.update("beta", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Peer reason", author: "peer", force: true });
        await openByHand(context);
        if (outcome === "abandoned") await crash();
      };
      await expect(commit(context, [closings[0]![1], refused], once("step_applied", undefined, blockAndOpen))).rejects.toThrow(outcome === "abandoned" ? "Crash" : "missing");
      if (outcome === "abandoned") await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
      const beta = await readItem(context, "beta");
      expect(beta).toMatchObject({ status: "open", title: "Peer title" });
      expect(beta).not.toHaveProperty("blocked_by");
    });
  });

  it.each([["itself", false, "blocked"], ["and a link of the closed item", true, "open"]])("judges a dependent that a peer blocked for a review and opened by what had made it wait, %s", async (_name, isLinkedBack, status) => {
    await withBlocked(async (context) => {
      if (isLinkedBack) await context.client.update("alpha", { dep: ["id=pm-beta,kind=blocks"] });
      const before = await readItem(context, "beta");
      const review = async () => {
        await context.client.update("beta", { status: "blocked", blockedReason: "Review", author: "peer", force: true });
        await context.client.update("beta", { status: "open", unset: ["blocked_reason"], author: "peer", force: true });
      };
      await expect(commit(context, [closings[0]![1], refused], once("step_applied", undefined, review))).rejects.toThrow("missing");
      const beta = await readItem(context, "beta");
      expect(beta).toMatchObject({ status });
      expect([beta.blocked_by, beta.blocked_reason, beta.dependencies]).toEqual(isLinkedBack ? [undefined, undefined, undefined] : [before.blocked_by, before.blocked_reason, before.dependencies]);
    });
  });

  it.each<[string, BulkItemMutation, string[]?]>([
    ["blocked it on the closed item again", { op: "update", id: "beta", options: { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Row" } }],
    ["related it to the closed item", { op: "update", id: "beta", options: { dep: ["id=pm-alpha,kind=related"] } }],
    ["took off a link before the one to the closed item", { op: "update", id: "beta", options: { depRemove: ["id=pm-omega,kind=related"] } }, ["id=pm-omega,kind=related", "id=pm-alpha,kind=related"]],
  ])("returns a dependent when a later row of the batch %s and is undone as well", async (_name, row, dep) => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "omega", title: "Omega", type: "Task" });
      if (dep !== undefined) await context.client.update("beta", { dep });
      const before = await readItem(context, "beta");
      await expect(commit(context, [closings[0]![1], row, refused])).rejects.toThrow("missing");
      expect((await history(context, "pm-beta")).slice(-4).map(({ message }) => /(apply|compensate)$/u.exec(message ?? "")?.[1] ?? "unblock")).toEqual(["unblock", "apply", "compensate", "compensate"]);
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
      expect(await readItem(context, "beta")).toEqual(before);
    });
  });

  it("keeps what a peer added to the note of the unblocking, and returns the rest (pm-f8r2kz)", async () => {
    await withBlocked(async (context) => {
      const addToNote = async () => {
        const { unblock_note: note } = await readItem(context, "beta");
        await context.client.update("beta", { unblockNote: `${String(note)} Peer reviewed this.`, author: "peer", force: true });
      };
      await expect(commit(context, [closings[0]![1], refused], once("step_applied", undefined, addToNote))).rejects.toThrow("missing");
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_by: "pm-alpha", blocked_reason: "Waits for Alpha", unblock_note: "Auto-unblocked after blocker pm-alpha closed; all blockers resolved (pm-alpha). Peer reviewed this." });
    });
  });

  it.each([["and a history", true], ["and no history before the batch", false]])("leaves another item alone that a peer imported at the id of a dependent with the same creation time %s (pm-f8r2kz)", async (_name, hasHistory) => {
    await withBlocked(async (context) => {
      if (!hasHistory) await rm(historyFile(context, "pm-beta"));
      const { created_at: createdAt } = await readItem(context, "beta");
      await expect(commit(context, [closings[0]![1], refused], once("step_applied", undefined, () => replaceItem(context, "beta", "open", { created_at: createdAt })))).rejects.toThrow("missing");
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
      const beta = await readItem(context, "beta");
      expect(beta).toMatchObject({ title: "Other", status: "open", created_at: createdAt });
      expect(beta).not.toHaveProperty("blocked_by");
    });
  });

  it("leaves a dependent open that a peer blocked on another of its blockers, which only that one's link had named, and opened (pm-f8r2kz)", async () => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "omega", title: "Omega", type: "Task", dep: ["id=pm-beta,kind=blocks"] });
      await context.client.update("omega", { status: "canceled" });
      const blockOnOmega = async () => {
        await context.client.update("beta", { status: "blocked", blockedBy: "pm-omega", blockedReason: "Peer", author: "peer", force: true });
        await context.client.update("beta", { status: "open", unset: ["blocked_by", "blocked_reason"], depRemove: ["id=pm-omega,kind=blocked_by"], author: "peer", force: true });
      };
      await expect(commit(context, [closings[0]![1], refused], once("step_applied", undefined, blockOnOmega))).rejects.toThrow("missing");
      const beta = await readItem(context, "beta");
      expect(beta).toMatchObject({ status: "open", unblock_note: expect.stringMatching(/\(.*pm-omega.*\)/u) });
      expect(beta).not.toHaveProperty("blocked_by");
    });
  });

  it("returns a dependent whose link to another item a peer had taken off before the row held its lock, whatever happened to that link later (pm-f8r2kz)", async () => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "omega", title: "Omega", type: "Task" });
      await context.client.update("omega", { status: "canceled" });
      await context.client.update("beta", { dep: ["id=pm-omega,kind=blocked_by"] });
      const unlink = () => context.client.update("beta", { depRemove: ["id=pm-omega,kind=blocked_by"], author: "peer", force: true });
      peer.entriesReading = async (id) => {
        if (id !== "pm-beta") return;
        delete peer.entriesReading;
        await unlink();
      };
      await expect(commit(context, [closings[0]![1], refused], once("step_applied", undefined, async () => {
        const { dependents } = Object.values((await readJournalFile<{ compensationData: Record<string, { dependents: unknown }> }>(journalPath(context))).compensationData)[0]!;
        expect(dependents).toMatchObject([{ blocker_ids: ["pm-alpha"], open_note: expect.stringContaining("pm-omega") }]);
        await context.client.update("beta", { dep: ["id=pm-omega,kind=blocked_by"], author: "peer", force: true });
        await unlink();
      }))).rejects.toThrow("missing");
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_by: "pm-alpha", blocked_reason: "Waits for Alpha" });
    });
  });

  it.each<[string, BulkItemMutation[]]>([
    ["first", []],
    ["after another one", [{ op: "create", id: "gamma", options: { title: "Gamma", type: "Task" } }]],
  ])("undoes the rest where the closing row comes %s and a peer has replaced a dependent whose history cannot be read (pm-f8r2kz)", async (_name, earlier) => {
    await withBlocked(async (context) => {
      await expect(commit(context, [...earlier, closings[0]![1], refused], once("step_applied", deriveStepId(closings[0]![1], earlier.length), async () => {
        await replaceItem(context, "beta", "open");
        peer.entriesReading = async (id) => { if (id === "pm-beta") throw failedRead(); };
      }))).rejects.toThrow("missing");
      delete peer.entriesReading;
      expect(await readJournalFile(journalPath(context))).toMatchObject({ status: "compensated" });
      expect([(await readItem(context, "alpha")).status, (await readItem(context, "beta")).title]).toEqual(["open", "Other"]);
    });
  });

  it.each([["whose history cannot be read", false], ["of the same creation time", true]])("commits where a peer replaces a dependent before its lock with one %s (pm-f8r2kz)", async (_name, isSameTime) => {
    await withBlocked(async (context) => {
      const { created_at: createdAt } = await readItem(context, "beta");
      peer.entriesRead = async (id) => {
        if (id !== "pm-beta") return;
        delete peer.entriesRead;
        peer.started = async () => {
          delete peer.started;
          await replaceItem(context, "beta", "blocked", { ...byPeer, ...(isSameTime ? { created_at: createdAt } : {}) });
          if (!isSameTime) peer.entriesReading = async (read) => { if (read === "pm-beta") throw failedRead(); };
        };
      };
      const { results } = await commit(context, [closings[0]![1]]);
      delete peer.entriesReading;
      expect(Object.values(results)).toMatchObject([{ warnings: ["auto_unblock_skipped:pm-beta:another_item"] }]);
      expect(await readItem(context, "beta")).toMatchObject({ title: "Other", status: "blocked" });
    });
  });

  it("stops the undo where the history of a dependent cannot be read, and finishes it afterwards (pm-f8r2kz)", async () => {
    await withBlocked(async (context) => {
      await expect(commit(context, [closings[0]![1]], once("step_applied", undefined, async () => {
        await context.client.update("beta", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Peer", author: "peer", force: true });
        await context.client.update("beta", { status: "open", unset: ["blocked_by", "blocked_reason"], depRemove: ["id=pm-alpha,kind=blocked_by"], author: "peer", force: true });
        await crash();
      }))).rejects.toThrow("Crash");
      const before = await readItem(context, "beta");
      peer.entriesReading = async (id) => { if (id === "pm-beta") throw failedRead(); };
      await expect(context.client.itemTransactions.abandon("batch", { reason: "Re-plan" })).rejects.toMatchObject({ name: "WorkspaceTransactionInterruptedError", message: expect.stringContaining("history of pm-beta could not be read (EIO"), cause: { code: "EIO" } });
      expect(await readJournalFile(journalPath(context))).toMatchObject({ status: "compensating" });
      delete peer.entriesReading;
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect(await readJournalFile(journalPath(context))).toMatchObject({ status: "abandoned" });
      expect(await readItem(context, "alpha")).toMatchObject({ status: "open" });
      expect(await readItem(context, "beta")).toEqual(before);
    });
  });

  it("names the read failure among the errors where a failed row had started the undo, and finishes it afterwards (pm-f8r2kz)", async () => {
    await withBlocked(async (context) => {
      const before = await readItem(context, "beta");
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, async () => {
        peer.entriesReading = async (id) => { if (id === "pm-beta") throw failedRead(); };
      }))).rejects.toMatchObject({ name: "AggregateError", errors: [{ message: expect.stringContaining("missing") }, { name: "WorkspaceTransactionInterruptedError", cause: { code: "EIO" } }] });
      expect(await readJournalFile(journalPath(context))).toMatchObject({ status: "compensating" });
      delete peer.entriesReading;
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      const { updated_at: _updated, ...fields } = before;
      expect(await readItem(context, "beta")).toMatchObject(fields);
    });
  });

  /** Closes Alpha once more, which it was already. */
  const closesAgain: BulkItemMutation = { op: "update", id: "alpha", options: { status: "closed", closeReason: "Done again", force: true, ...evidence } };
  const waitsForAlpha = { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Waits for a review", force: true };

  it("finishes the dependents of an item that a row closed once more (pm-f8r2kz)", async () => {
    await withBlocked(async (context) => {
      await context.client.close("alpha", "Done", evidence);
      await context.client.update("beta", { status: "blocked", blockedBy: "pm-alpha", author: "peer", force: true });
      peer.entriesReading = async (id) => { if (id === "pm-beta") throw failedRead(); };
      await expect(commit(context, [closesAgain])).rejects.toMatchObject({ name: "WorkspaceTransactionInterruptedError" });
      delete peer.entriesReading;
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked" });
      await commit(context, [closesAgain]);
      expect(await readItem(context, "alpha")).toMatchObject({ status: "closed", close_reason: "Done again" });
      expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
    });
  });

  it.each([["at once", false, false], ["after a resume", true, false], ["with a history in the older layout", false, true]])("undoes a row that closed a closed item once more together with an earlier one that blocked a dependent: %s (pm-f8r2kz)", async (_name, isResumed, isOlder) => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "gamma", title: "Gamma", type: "Task" });
      await context.client.close("alpha", "Done", evidence);
      await context.client.update("beta", { ...waitsForAlpha, author: "peer" });
      if (isOlder) await useOlderLayout(context, "pm-alpha");
      const before = [await readItem(context, "alpha"), await readItem(context, "beta"), await readItem(context, "gamma")];
      const rows: BulkItemMutation[] = [{ op: "update", id: "gamma", options: waitsForAlpha }, closesAgain, refused];
      if (isResumed) {
        peer.entriesReading = async (id) => { if (id === "pm-gamma" && (await readItem(context, "alpha")).close_reason === "Done again") throw failedRead(); };
        await expect(commit(context, rows)).rejects.toMatchObject({ name: "WorkspaceTransactionInterruptedError" });
        delete peer.entriesReading;
      }
      await expect(commit(context, rows)).rejects.toThrow("missing");
      expect(await readJournalFile(journalPath(context))).toMatchObject({ status: "compensated" });
      expect([await readItem(context, "alpha"), await readItem(context, "beta"), await readItem(context, "gamma")]).toEqual(before);
    });
  });

  it("refuses the undo while the history of a closed item is damaged, and finishes it once that is repaired (pm-f8r2kz)", async () => {
    await withBlocked(async (context) => {
      await context.client.close("alpha", "Done", evidence);
      await context.client.update("beta", { ...waitsForAlpha, author: "peer" });
      const before = await readItem(context, "beta");
      const file = historyFile(context, "pm-alpha");
      let entries = "";
      const damage = beforeLockOfBeta(async () => { entries = await readFile(file, "utf8"); await writeFile(file, `<<<<<<< ours\n${entries}`); });
      await expect(commit(context, [closesAgain, refused], damage)).rejects.toMatchObject({ name: "AggregateError" });
      expect(await readJournalFile(journalPath(context))).toMatchObject({ status: "compensating" });
      expect(await readItem(context, "beta")).toEqual(before);
      await writeFile(file, entries);
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect(await readItem(context, "beta")).toEqual(before);
    });
  });

  it("unblocks a dependent again when a peer closes a closed item once more while the undo returns it (pm-f8r2kz)", async () => {
    await withBlocked(async (context) => {
      await context.client.close("alpha", "Done", evidence);
      await context.client.update("beta", { ...waitsForAlpha, author: "peer" });
      const close = beforeLockOfBeta(() => asPeer(() => context.client.update("alpha", { status: "closed", closeReason: "Done by a peer", ...evidence, author: "peer", force: true })));
      await expect(commit(context, [closesAgain, refused], close)).rejects.toThrow("missing");
      expect(await readItem(context, "alpha")).toMatchObject({ status: "closed", close_reason: "Done by a peer" });
      expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
    });
  });

  it("leaves a dependent alone that a peer opened and blocked again while the receipt was made (pm-f8r2kz)", async () => {
    await withBlocked(async (context) => {
      peer.entriesReading = async (id) => {
        if (id !== "pm-beta") return;
        delete peer.entriesReading;
        await context.client.update("beta", { status: "open", author: "peer", force: true });
      };
      peer.entriesRead = async (id) => {
        if (id !== "pm-beta") return;
        delete peer.entriesRead;
        await context.client.update("beta", { status: "blocked", blockedReason: "Peer", author: "peer", force: true });
      };
      const { results } = await commit(context, [closings[0]![1]]);
      expect(Object.values(results)).toMatchObject([{ warnings: ["auto_unblock_skipped:pm-beta:blocked_later"] }]);
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_reason: "Peer" });
    });
  });

  it.each([["before the row reaches it", false], ["after the batch stopped at another dependent", true]])("leaves a dependent alone that a peer opened before the receipt named it and blocked again %s (pm-f8r2kz)", async (_name, isResumed) => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "gamma", title: "Gamma", type: "Task", status: "blocked", blockedBy: "pm-alpha" });
      const open = () => asPeer(() => context.client.update("beta", { status: "open", unset: ["blocked_by", "blocked_reason"], author: "peer", force: true }));
      const block = () => asPeer(() => context.client.update("beta", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Peer", author: "peer", force: true }));
      let isOpened = false;
      peer.entriesReading = async (id) => {
        if (id === "pm-beta" && !isOpened) { isOpened = true; await open(); }
        if (isResumed && id === "pm-gamma" && existsSync(getLockPath(context.pmPath, "pm-gamma"))) throw failedRead();
      };
      if (isResumed) {
        await expect(commit(context, [closings[0]![1]])).rejects.toMatchObject({ name: "WorkspaceTransactionInterruptedError" });
        delete peer.entriesReading;
        await block();
      } else {
        peer.started = async () => { if (isOpened) { delete peer.started; await block(); } };
      }
      const { results } = await commit(context, [closings[0]![1]]);
      if (!isResumed) expect(Object.values(results)).toMatchObject([{ warnings: ["auto_unblock_skipped:pm-beta:blocked_later", "auto_unblocked:pm-gamma:resolved_blockers=pm-alpha"] }]);
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_reason: "Peer" });
      expect(await readItem(context, "gamma")).toMatchObject({ status: "open" });
    });
  });

  it("returns the wait for one item of the batch when a peer made the dependent wait for the other one again", async () => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "omega", title: "Omega", type: "Task" });
      await context.client.update("beta", { dep: ["id=pm-omega,kind=blocked_by"] });
      const second: BulkItemMutation = { op: "close", id: "omega", reason: "Done", options: evidence };
      await expect(commit(context, [closings[0]![1], second, refused], async ({ transition }) => {
        if (transition !== "step_applied" || (await readItem(context, "beta")).status !== "open") return;
        await context.client.update("beta", { status: "blocked", blockedBy: "pm-omega", blockedReason: "Peer reason", author: "peer", force: true });
      })).rejects.toThrow("missing");
      const beta = await readItem(context, "beta");
      expect(beta).toMatchObject({ status: "blocked", blocked_by: "pm-omega", blocked_reason: "Peer reason" });
      expect((beta.dependencies as Array<{ id: string }>).map(({ id }) => id).sort()).toEqual(["pm-alpha", "pm-omega"]);
    });
  });

  it.each([true, false])("closes the blocker of a dependent whose link has no author, as earlier versions wrote it, and returns it (undone: %s)", async (isUndone) => {
    await withBlocked(async (context) => {
      const itemPath = getItemPath(context.pmPath, "Task", "pm-beta", "toon");
      const settings = await readSettings(context.pmPath);
      const { document } = await readLocatedItem({ id: "pm-beta", type: "Task", itemPath, itemFormat: "toon" }, { schema: settings.schema });
      const dependencies = document.metadata.dependencies!.map(({ id, kind, created_at }) => ({ id, kind, created_at }));
      await rm(itemPath);
      await rm(historyFile(context, "pm-beta"));
      await commitImportedItem({ pmRoot: context.pmPath, id: "pm-beta", itemPath, author: "earlier", message: "Import", settings, conflictWarningPrefix: "spec_import_lock_conflict", document: { ...document, metadata: { ...document.metadata, dependencies } } });
      const before = await readItem(context, "beta");
      expect(before.dependencies).toEqual([expect.not.objectContaining({ author: expect.anything() })]);
      if (isUndone) await expect(commit(context, [closings[0]![1], refused])).rejects.toThrow("missing");
      else await commit(context, [closings[0]![1]]);
      expect(await readItem(context, "alpha")).toMatchObject({ status: isUndone ? "open" : "closed" });
      if (isUndone) expect(await readItem(context, "beta")).toEqual(before);
      else expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
    });
  });

  it("leaves a dependent open that waited for two items of the batch, when a peer blocked it on the first again and opened it", async () => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "omega", title: "Omega", type: "Task" });
      await context.client.update("beta", { dep: ["id=pm-omega,kind=blocked_by"] });
      const second: BulkItemMutation = { op: "close", id: "omega", reason: "Done", options: evidence };
      await expect(commit(context, [closings[0]![1], second, refused], async ({ transition }) => {
        if (transition !== "step_applied" || (await readItem(context, "beta")).status !== "open") return;
        await context.client.update("beta", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Peer reason", author: "peer", force: true });
        await openByHand(context);
      })).rejects.toThrow("missing");
      expect([await readItem(context, "alpha"), await readItem(context, "omega"), await readItem(context, "beta")]).toMatchObject([{ status: "open" }, { status: "open" }, { status: "open", title: "Peer title" }]);
    });
  });

  it("unblocks a dependent on resume that a peer had restored to a version with the note of an earlier unblocking", async () => {
    await withBlocked(async (context) => {
      await blockAgain(context);
      const version = (await history(context, "pm-beta")).length;
      await context.client.update("beta", { unset: ["unblock_note"] });
      peer.started = async () => {
        delete peer.started;
        peer.entriesRead = async (id) => {
          if (id !== "pm-beta") return;
          delete peer.entriesRead;
          await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0).then((release) => { releaseBeta = release; });
        };
      };
      let releaseBeta: (() => Promise<void>) | undefined;
      await expect(commit(context, [closings[0]![1]], once("step_applied", undefined, crash))).rejects.toThrow("Crash");
      await releaseBeta!();
      await context.client.restore("beta", String(version), { author: "peer", force: true });
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", unblock_note: expect.stringContaining("pm-alpha closed") });
      await commit(context, [closings[0]![1]]);
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toMatchObject([{ status: "closed" }, { status: "open" }]);
    });
  });

  it.each([false, true])("leaves a dependent open that a peer opened after its return was stored but not recorded (changed by the peer before: %s)", async (isChanged) => {
    await withBlocked(async (context) => {
      peer.undone = crash;
      const change = once("step_applied", undefined, async () => { await context.client.update("beta", { description: "Peer text", author: "peer", force: true }); });
      await expect(commit(context, [closings[0]![1], refused], isChanged ? change : undefined)).rejects.toThrow("Crash");
      delete peer.undone;
      await dropLastEntry(context, "pm-beta");
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked" });
      await openByHand(context);
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect(await readItem(context, "beta")).toMatchObject({ status: "open", title: "Peer title" });
    });
  });

  it("stays compensating while a missing history forbids the return, and finishes it afterwards", async () => {
    await withBlocked(async (context) => {
      const settings = await readSettings(context.pmPath);
      await writeSettings(context.pmPath, { ...settings, history: { ...settings.history, missing_stream: "strict_error" } });
      const before = [await readItem(context, "alpha"), await readItem(context, "beta")];
      let recorded = "";
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, async () => {
        recorded = await readFile(historyFile(context, "pm-beta"), "utf8");
        await rm(historyFile(context, "pm-beta"));
      }))).rejects.toMatchObject({ errors: [expect.anything(), { message: expect.stringContaining("Missing history stream for pm-beta") }] });
      expect((await context.client.itemTransactions.status("batch"))?.journal.status).toBe("compensating");
      await writeFile(historyFile(context, "pm-beta"), recorded);
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
    });
  });

  it("undoes nothing once another coordinator took the lock before the dependents are named", async () => {
    await withBlocked(async (context) => {
      const lock = path.join(context.pmPath, "locks", "sdk-workspace-transaction.lock");
      let starts = 0;
      peer.started = async () => {
        if ((starts += 1) === 1) await writeFile(lock, JSON.stringify({ ...JSON.parse(await readFile(lock, "utf8")) as object, token: "other", owner: "other-coordinator" }));
      };
      await expect(commit(context, [closings[0]![1]])).rejects.toMatchObject({ code: "lock_lost" });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toMatchObject([{ status: "closed" }, { status: "blocked" }]);
      expect((await readJournalFile<{ status: string }>(journalPath(context))).status).toBe("applying");
    });
  });

  it.each(closings)("%s closes the item again when its undo stopped before it was recorded and the batch resumes", async (_name, closing) => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "gamma", title: "Gamma", type: "Task" });
      const rows: BulkItemMutation[] = [closing, { op: "update", id: "gamma", options: { title: "Row title" } }];
      const release = await acquireLock(context.pmPath, "pm-gamma", 1800, "peer", false, false, 0);
      peer.undone = crash;
      await expect(commit(context, rows)).rejects.toThrow("Crash");
      delete peer.undone;
      await release();
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toMatchObject([{ status: "open" }, { status: "blocked" }]);
      await expect(commit(context, rows)).resolves.toMatchObject({ status: "committed" });
      expect([await readItem(context, "alpha"), await readItem(context, "beta"), await readItem(context, "gamma")]).toMatchObject([{ status: "closed" }, { status: "open" }, { title: "Row title" }]);
    });
  });

  it("finishes an undo that stopped before it was recorded", async () => {
    await withBlocked(async (context) => {
      const before = [await readItem(context, "alpha"), await readItem(context, "beta")];
      peer.undone = crash;
      await expect(commit(context, [closings[0]![1], refused])).rejects.toThrow("Crash");
      delete peer.undone;
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
      expect((await history(context, "pm-beta")).map(({ op }) => op)).toEqual(["create", "update", "update"]);
    });
  });

  it("refuses the undo of dependents when the item was reopened over a rewritten history", async () => {
    await withBlocked(async (context) => {
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, crash))).rejects.toThrow("Crash");
      await context.client.historyCompact("alpha", { force: true });
      await context.client.update("alpha", { status: "open", author: "peer", force: true });
      await expect(context.client.itemTransactions.abandon("batch", { reason: "Re-plan" })).rejects.toMatchObject({ code: "transaction_partial_mutation", context: { item_id: "pm-alpha" } });
    });
  });

  it("returns a dependent when a peer deletes the item meanwhile, as if that had come right after the undo", async () => {
    await withBlocked(async (context) => {
      const before = await readItem(context, "beta");
      await expect(commit(context, [closings[0]![1], refused], beforeLockOfBeta(() => context.client.delete("alpha", { author: "peer", force: true })))).rejects.toThrow("missing");
      await expect(readItem(context, "alpha")).rejects.toThrow("was deleted");
      expect(await readItem(context, "beta")).toEqual(before);
    });
  });

  it("leaves the dependents open when a peer has deleted the item", async () => {
    await withBlocked(async (context) => {
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, crash))).rejects.toThrow("Crash");
      await context.client.delete("alpha", { author: "peer", force: true });
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
    });
  });

  it("stops the undo while a peer holds the dependent, and finishes it afterwards", async () => {
    await withBlocked(async (context) => {
      const before = [await readItem(context, "alpha"), await readItem(context, "beta")];
      const releaseBeta: (() => Promise<void>)[] = [];
      await expect(commit(context, [closings[0]![1], refused], once("step_compensating", undefined, async () => {
        releaseBeta.push(await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0));
      }))).rejects.toMatchObject({ errors: [expect.anything(), { code: "lock_conflict" }] });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toMatchObject([{ status: "open" }, { status: "open" }]);
      for (const release of releaseBeta) await release();
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toEqual(before);
    });
  });

  const record = { target_id: "pm-beta", item_id: "pm-beta", created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z", item_hash: "a", history_length: 1, is_linked: false, open_status: "open", open_note: "Unblocked", blocker_ids: ["pm-alpha"], blocked: { status: "blocked" } };
  it("accepts the receipt that the damaged ones below start from", () => {
    expect(isRecordedDependent(record)).toBe(true);
  });

  it.each([
    ["no list", "pm-beta"], ["no records", ["pm-beta", null]], ["an unsafe id", [{ ...record, target_id: "../beta" }]], ["no id", [{ ...record, target_id: 1 }]], ["no length", [{ ...record, history_length: "1" }]], ["a length below zero", [{ ...record, history_length: -1 }]], ["a length that is no whole number", [{ ...record, history_length: 1.5 }]], ["no id of the item", [{ ...record, item_id: undefined }]], ["no open status", [{ ...record, open_status: 1 }]], ["no text for the time of the last entry", [{ ...record, history_end: 1 }]], ["no answer whether a link names it", [{ ...record, is_linked: undefined }]],
    ["no note", [{ ...record, open_note: undefined }]], ["no blockers", [{ ...record, blocker_ids: "pm-alpha" }]], ["a blocker without an id", [{ ...record, blocker_ids: [null] }]],
    ["no blocked fields", [{ ...record, blocked: null }]], ["no status", [{ ...record, blocked: {} }]], ["no text", [{ ...record, blocked: { status: "blocked", blocked_by: 1 } }]],
    ["no links", [{ ...record, blocked: { status: "blocked", dependencies: "pm-alpha" } }]], ["no link", [{ ...record, blocked: { status: "blocked", dependencies: ["pm-alpha"] } }]],
    ["a link without an id", [{ ...record, blocked: { status: "blocked", dependencies: [{ kind: "blocked_by" }] } }]], ["a link without a kind", [{ ...record, blocked: { status: "blocked", dependencies: [{ id: "pm-alpha" }] } }]],
  ])("refuses a damaged receipt with %s and changes nothing", async (_name, dependents) => {
    await withBlocked(async (context) => {
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, crash))).rejects.toThrow("Crash");
      const journal = await readJournalFile<{ compensationData: Record<string, Record<string, unknown>> }>(journalPath(context));
      for (const receipt of Object.values(journal.compensationData)) receipt.dependents = dependents;
      await writeJournalFile(journalPath(context), journal);
      await expect(context.client.itemTransactions.abandon("batch", { reason: "Re-plan" })).rejects.toMatchObject({ code: "transaction_journal_invalid" });
      expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
      expect(await readItem(context, "alpha")).toMatchObject({ status: "closed" });
    });
  });

  it.each([["had unblocked", true], ["could not unblock", false]])("leaves a dependent blocked that the row %s and a peer blocked as before after closing the item again", async (_name, isUnblocked) => {
    await withBlocked(async (context) => {
      const release = isUnblocked ? undefined : await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0);
      const act = beforeLockOfBeta(() => asPeer(async () => {
        await release?.();
        await context.client.close("alpha", "Done by a peer", { ...evidence, author: "peer", force: true });
        await context.client.update("beta", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Waits for Alpha", author: "peer", force: true });
      }));
      await expect(commit(context, [closings[0]![1], refused], act)).rejects.toThrow("missing");
      expect(await readItem(context, "alpha")).toMatchObject({ status: "closed" });
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_by: "pm-alpha" });
    });
  });

  it.each<[string, (context: Context) => Promise<void>, string]>([
    ["gave another status the role of the open one", openAsInProgress, "open"],
    ["renamed the open status", renameOpen, "todo"],
  ])("returns a dependent to its wait after the workspace %s", async (_name, change, status) => {
    await withBlocked(async (context) => {
      await expect(commit(context, [closings[0]![1]], once("step_recorded", undefined, crash))).rejects.toThrow("Crash");
      expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
      await change(context);
      expect(await readItem(context, "beta")).toMatchObject({ status });
      await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_by: "pm-alpha", blocked_reason: "Waits for Alpha" });
    });
  });

  it("returns a dependent to its wait that a resumed batch gave another open status than the first attempt had recorded", async () => {
    await withBlocked(async (context) => {
      const rows = [closings[0]![1], refused];
      const release = await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0);
      await expect(commit(context, rows, once("step_applied", undefined, crash))).rejects.toThrow("Crash");
      await release();
      await openAsInProgress(context);
      const statuses: unknown[] = [];
      await expect(commit(context, rows, once("step_compensating", undefined, async () => { statuses.push((await readItem(context, "beta")).status); }))).rejects.toThrow("missing");
      expect(statuses).toEqual(["in_progress"]);
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_by: "pm-alpha", blocked_reason: "Waits for Alpha" });
    });
  });

  it.each<[string, object, object]>([
    ["on that item", { blockedBy: "pm-alpha" }, { unset: ["blocked_by", "blocked_reason"], depRemove: ["id=pm-alpha,kind=blocked_by"] }],
    ["without a name", {}, { unset: ["blocked_reason"] }],
  ])("leaves a dependent open that only a link of the closed item named, once a peer blocked it %s and opened it", async (_name, blocks, opens) => {
    await withBlocked(async (context) => {
      await context.client.create({ id: "delta", title: "Delta", type: "Task", status: "blocked", blockedReason: "Waits for Alpha" });
      await context.client.update("alpha", { dep: ["id=pm-delta,kind=blocks"] });
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, async () => {
        await context.client.update("delta", { status: "blocked", blockedReason: "Peer", ...blocks, author: "peer", force: true });
        await context.client.update("delta", { status: "open", ...opens, author: "peer", force: true });
      }))).rejects.toThrow("missing");
      const delta = await readItem(context, "delta");
      expect(delta).toMatchObject({ status: "open" });
      expect(delta.blocked_reason).toBeUndefined();
    });
  });

  it("leaves a dependent open that a peer blocked without a name and opened, where the closing row had linked the item to it", async () => {
    await withBlocked(async (context) => {
      const closing: BulkItemMutation = { op: "update", id: "alpha", options: { status: "closed", closeReason: "Done", ...evidence, dep: ["id=pm-beta,kind=blocks"] } };
      await expect(commit(context, [closing, refused], once("step_recorded", undefined, () => blockAndOpen(context)))).rejects.toThrow("missing");
      expect((await readItem(context, "alpha")).dependencies).toBeUndefined();
      expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
    });
  });

  it("leaves a dependent open that a peer blocked without a name and opened, where the files spell its id without the prefix", async () => {
    await withBlocked(async (context) => {
      await replaceItem(context, "alpha", "open", { dependencies: [{ id: "beta", kind: "blocks", created_at: "2026-11-16T00:00:00.000Z" }] });
      await replaceItem(context, "beta", "blocked", { id: "Beta", blocked_by: "pm-alpha" });
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, () => blockAndOpen(context)))).rejects.toThrow("missing");
      expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
    });
  });

  it("names a dependent also when a peer deletes the closed item right after the closure", async () => {
    await withBlocked(async (context) => {
      peer.entriesRead = async (id) => {
        if (id !== "pm-beta") return;
        delete peer.entriesRead;
        await context.client.delete("alpha", { author: "peer", force: true });
      };
      await expect(commit(context, [closings[0]![1]])).resolves.toMatchObject({ status: "committed" });
      const { compensationData } = await readJournalFile<{ compensationData: Record<string, { dependents: object[] }> }>(journalPath(context));
      expect(Object.values(compensationData)[0]!.dependents).toMatchObject([{ target_id: "pm-beta", is_linked: false }]);
    });
  });

  it.each<[string, boolean]>([["before the row named it", true], ["between that and its lock", false]])("leaves another item blocked that a peer created at the id of a dependent %s", async (_name, isUnnamed) => {
    await withBlocked(async (context) => {
      if (isUnnamed) {
        peer.entriesRead = async (id) => {
          if (id !== "pm-beta") return;
          delete peer.entriesRead;
          await context.client.delete("beta", { author: "peer", force: true });
        };
      }
      let starts = 0;
      peer.started = async () => { if ((starts += 1) === 2) await asPeer(() => (isUnnamed ? importOther : replaceItem)(context, "beta", "blocked", { blocked_by: "pm-alpha" })); };
      const { results } = await commit(context, [closings[0]![1]]);
      expect(Object.values(results)).toMatchObject([{ warnings: ["auto_unblock_skipped:pm-beta:another_item"] }]);
      expect(await readItem(context, "beta")).toMatchObject({ title: "Other", status: "blocked", blocked_by: "pm-alpha" });
    });
  });

  it("leaves a dependent blocked that a peer opened and blocked again between its naming and its lock", async () => {
    await withBlocked(async (context) => {
      let starts = 0;
      peer.started = async () => { if ((starts += 1) === 2) await asPeer(() => openAndBlock(context)); };
      const { results } = await commit(context, [closings[0]![1]]);
      expect(Object.values(results)).toMatchObject([{ warnings: ["auto_unblock_skipped:pm-beta:blocked_later"] }]);
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_reason: "Peer" });
    });
  });

  it.each<[string, boolean, (context: Context) => Promise<unknown>, ((context: Context) => Promise<unknown>)?]>([
    ["opens and blocks a named dependent again", true, openAndBlock],
    ["opens and blocks a dependent again that no receipt names", false, openAndBlock],
    ["replaces a named dependent", true, (context) => replaceItem(context, "beta", "blocked", byPeer)],
    ["replaces a dependent that no receipt names", false, (context) => replaceItem(context, "beta", "blocked", byPeer)],
    ["deletes a dependent that no receipt names, and stores another item there", false, ({ client }) => client.delete("beta", { author: "peer", force: true }), (context) => importOther(context, "beta", "blocked", byPeer)],
  ])("keeps the block of a peer that %s at any moment before a resumed batch locks it", async (_name, isNamed, act, finish) => {
    const outcomes: string[] = [];
    // Each round lets the peer act one read of the dependent's history later, until the batch holds the lock.
    while (outcomes.at(-1) !== "locked") {
      await withBlocked(async (context) => {
        const release = await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0);
        await expect(commit(context, [closings[0]![1]], once("step_applied", undefined, crash))).rejects.toThrow("Crash");
        await release();
        if (!isNamed) await forgetDependents(context);
        let reads = 0;
        let outcome = "unreached";
        peer.entriesReading = async (id) => {
          if (id !== "pm-beta" || (reads += 1) !== outcomes.length + 1) return;
          delete peer.entriesReading;
          outcome = await act(context).then(() => "kept", (error: PmCliError) => { expect(error.context.code).toBe("lock_conflict"); return "locked"; });
          if (finish !== undefined && outcome === "kept") peer.entriesRead = async () => { delete peer.entriesRead; await finish(context); };
        };
        await commit(context, [closings[0]![1]]);
        expect(outcome).not.toBe("unreached");
        expect(await readItem(context, "beta"), `read ${reads}`).toMatchObject(outcome === "kept" ? { status: "blocked", ...byPeer } : { title: "Beta", status: "open" });
        outcomes.push(outcome);
      });
    }
    expect(outcomes.length).toBeGreaterThan(2);
  });

  it("counts the history of a dependent again that a compaction shortened before the row named it", async () => {
    await withBlocked(async (context) => {
      for (const title of ["One", "Two", "Three"]) await context.client.update("beta", { title });
      peer.entriesRead = async (id) => {
        if (id !== "pm-beta") return;
        delete peer.entriesRead;
        await context.client.historyCompact("beta", { author: "peer", force: true });
      };
      await expect(commit(context, [closings[0]![1]], once("step_applied", undefined, crash))).rejects.toThrow("Crash");
      expect(peer.entriesRead).toBeUndefined();
      await context.client.update("beta", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Waits for a review of Alpha", unblockNote: "Peer note", author: "peer", force: true });
      await commit(context, [closings[0]![1]]);
      expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_reason: "Waits for a review of Alpha" });
    });
  });

  describe("when a peer comes before it unblocks a dependent again for an item that a peer closed", () => {
    /** Undo the closing row while a peer closes the item again, and act once the dependent has returned. */
    async function undoWhile(context: Context, act: () => Promise<unknown>): Promise<void> {
      const listener = beforeLockOfBeta(async () => {
        await asPeer(() => context.client.close("alpha", "Done by a peer", { ...evidence, author: "peer", force: true }));
        peer.entriesRead = async (id) => {
          if (id !== "pm-beta" || !(await readFile(historyFile(context, id), "utf8")).includes(" compensate")) return;
          delete peer.entriesRead;
          await act();
        };
      });
      const reason = expect.stringContaining("made pm-beta wait again for pm-alpha, which another writer has closed since, and could not unblock it: ");
      await expect(commit(context, [closings[0]![1], refused], listener)).rejects.toMatchObject({ errors: [expect.anything(), { message: reason, context: { code: "transaction_partial_mutation", item_id: "pm-beta" } }] });
      expect(peer.entriesRead).toBeUndefined();
      expect((await readJournalFile<{ status: string }>(journalPath(context))).status).toBe("compensating");
    }

    it("stays compensating while a peer holds the dependent, and unblocks it afterwards", async () => {
      await withBlocked(async (context) => {
        const releases: (() => Promise<void>)[] = [];
        await undoWhile(context, async () => releases.push(await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0)));
        expect(await readItem(context, "beta")).toMatchObject({ status: "blocked" });
        for (const release of releases) await release();
        await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
        expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
      });
    });

    it.each([["edited", "open"], ["given another reason", "blocked"], ["opened and blocked again", "blocked"]])("judges one again that the peer has %s", async (name, status) => {
      await withBlocked(async (context) => {
        const update = (options: object) => context.client.update("beta", { ...options, author: "peer", force: true });
        await undoWhile(context, () => asPeer(async () => {
          if (name === "edited") return update({ title: "Peer" });
          if (name === "given another reason") return update({ title: "Peer", blockedReason: "Waits for a review of Alpha" });
          await update({ status: "open" });
          return update({ title: "Peer", status: "blocked", blockedBy: "pm-alpha", blockedReason: "Waits for Alpha" });
        }));
        await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
        expect(await readItem(context, "beta")).toMatchObject({ title: "Peer", status });
      });
    });
  });

  it("returns a dependent whose file spells its id differently", async () => {
    await withBlocked(async (context) => {
      const file = getItemPath(context.pmPath, "Task", "pm-beta", "toon");
      await writeFile(file, (await readFile(file, "utf8")).replace(/^id: pm-beta$/mu, "id: beta"));
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, async () => {
        expect(await readFile(file, "utf8")).toContain("status: open");
      }))).rejects.toThrow("missing");
      expect(await readFile(file, "utf8")).toContain("status: blocked");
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

    it("a row that also releases the claim is not done while the history of a dependent cannot be read, also when a peer has claimed the item (pm-f8r2kz)", async () => {
      await withBlocked(async (context) => {
        await context.client.claim("alpha", { author: "agent" });
        peer.entriesReading = async (id) => { if (id === "pm-beta") throw failedRead(); };
        const interrupted = { name: "WorkspaceTransactionInterruptedError" };
        await expect(commit(context, [closings[1]![1]])).rejects.toMatchObject(interrupted);
        await context.client.claim("alpha", { author: "peer", force: true });
        await expect(commit(context, [closings[1]![1]])).rejects.toMatchObject(interrupted);
        delete peer.entriesReading;
        expect(await readItem(context, "beta")).toMatchObject({ status: "blocked" });
        await expect(commit(context, [closings[1]![1]])).resolves.toMatchObject({ status: "committed" });
        expect(await readItem(context, "alpha")).toMatchObject({ status: "closed", assignee: "peer" });
        expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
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

    it.each([["before the row", true], ["since", false]])("leaves them blocked when a peer has closed the item that the row only changed %s", async (_name, isBefore) => {
      await withBlocked(async (context) => {
        const titled: BulkItemMutation = { op: "update", id: "alpha", options: { title: "New title" } };
        const stop = () => expect(commit(context, [titled], once("step_applied", undefined, crash))).rejects.toThrow("Crash");
        if (!isBefore) await stop();
        // Beta is locked while the peer closes Alpha, so its closure leaves Beta blocked.
        const release = await acquireLock(context.pmPath, "pm-beta", 1800, "other", false, false, 0);
        await context.client.close("alpha", "Done by a peer", { ...evidence, author: "peer", force: true });
        await release();
        if (isBefore) await stop();
        await expect(commit(context, [titled])).resolves.toMatchObject({ status: "committed" });
        expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toMatchObject([{ status: "closed" }, { status: "blocked" }]);
      });
    });

    it("leaves them blocked when a peer has replaced the item by a closed one", async () => {
      await withBlocked(async (context) => {
        await stopBeforeUnblocking(context, [closings[0]![1]]);
        await replaceItem(context, "alpha", "closed");
        await commit(context, [closings[0]![1]]).catch(() => undefined);
        expect(await readItem(context, "beta")).toMatchObject({ status: "blocked" });
      });
    });

    it("finishes the ones it has not written, and leaves one that somebody blocked again", async () => {
      await withBlocked(async (context) => {
        await context.client.create({ id: "gamma", title: "Gamma", type: "Task", status: "blocked", blockedBy: "pm-alpha" });
        const release = await acquireLock(context.pmPath, "pm-gamma", 1800, "peer", false, false, 0);
        await expect(commit(context, [closings[0]![1]], once("step_applied", undefined, crash))).rejects.toThrow("Crash");
        await release();
        const block = (id: string) => context.client.update(id, { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Waits for a review of Alpha", author: "peer", force: true });
        await block("beta");
        await context.client.create({ id: "delta", title: "Delta", type: "Task" });
        await block("delta");
        await expect(commit(context, [closings[0]![1]])).resolves.toMatchObject({ status: "committed" });
        expect(await readItem(context, "gamma")).toMatchObject({ status: "open" });
        for (const id of ["beta", "delta"]) expect(await readItem(context, id), id).toMatchObject({ status: "blocked", blocked_reason: "Waits for a review of Alpha" });
      });
    });

    it.each(closings)("%s that had none leaves an item blocked that a peer creates later", async (_name, closing) => {
      await withBlocked(async (context) => {
        await context.client.update("beta", { status: "open", blockedBy: "none", force: true });
        await expect(commit(context, [closing], once("step_applied", undefined, crash))).rejects.toThrow("Crash");
        // Only the receipt tells that the row had no dependents, because the item looks older than the closure.
        await withClockBehind(() => context.client.create({ id: "late", title: "Late", type: "Task", status: "blocked", blockedBy: "pm-alpha", author: "peer" }));
        await expect(commit(context, [closing])).resolves.toMatchObject({ status: "committed" });
        expect(await readItem(context, "late")).toMatchObject({ status: "blocked", blocked_by: "pm-alpha" });
      });
    });

    it.each(["blocked", "waiting"])("leaves one that somebody gave the status %s after the closure where the receipt names no dependents", async (status) => {
      await withBlocked(async (context) => {
        const { statuses } = (await readSettings(context.pmPath)).schema;
        await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [...statuses, { id: "waiting", roles: ["blocked"] }] }));
        await context.client.create({ id: "gamma", title: "Gamma", type: "Task" });
        await stopBeforeUnblocking(context, [closings[0]![1]]);
        await forgetDependents(context);
        await context.client.update("gamma", { status, blockedBy: "pm-alpha", blockedReason: "Verify Alpha first", author: "peer" });
        // The time counts, not its spelling: this one names the same moment at an offset of twelve hours, so its text sorts before.
        const entries = (await readFile(historyFile(context, "pm-gamma"), "utf8")).trimEnd().split("\n");
        const { ts } = JSON.parse(entries.at(-1)!) as { ts: string };
        await writeFile(historyFile(context, "pm-gamma"), `${[...entries.slice(0, -1), entries.at(-1)!.replace(ts, new Date(Date.parse(ts) - 12 * 3_600_000).toISOString().replace("Z", "-12:00"))].join("\n")}\n`);
        // Its history is found by the name of the file, however the file spells the id.
        const file = getItemPath(context.pmPath, "Task", "pm-gamma", "toon");
        await writeFile(file, (await readFile(file, "utf8")).replace(/^id: pm-gamma$/mu, "id: gamma"));
        expect(await readFile(file, "utf8")).toMatch(/^id: gamma$/mu);
        // An edit after the closure does not make the item wait since then, and neither does another status that blocks, whatever layout tells the earlier one.
        await useOlderLayout(context, "pm-beta");
        await context.client.update("beta", { title: "Beta, edited", status: "waiting", author: "peer", force: true });
        // The row passes over an item that somebody blocked since, so it has nothing to say about it.
        const { results } = await commit(context, [closings[0]![1]]);
        expect(Object.values(results)).toMatchObject([{ warnings: ["auto_unblocked:pm-beta:resolved_blockers=pm-alpha"] }]);
        expect(await readItem(context, "gamma")).toMatchObject({ status, blocked_by: "pm-alpha", blocked_reason: "Verify Alpha first" });
        expect(await readItem(context, "beta")).toMatchObject({ status: "open", title: "Beta, edited" });
      });
    });

    it("unblocks those that waited all along where the receipt names none, by either link and without a history", async () => {
      await withBlocked(async (context) => {
        await context.client.create({ id: "gamma", title: "Gamma", type: "Task", status: "blocked", blockedReason: "By hand" });
        await context.client.update("alpha", { dep: ["id=pm-gamma,kind=blocks"] });
        const release = await acquireLock(context.pmPath, "pm-gamma", 1800, "peer", false, false, 0);
        await stopBeforeUnblocking(context, [closings[0]![1]]);
        await release();
        expect(await readItem(context, "gamma")).toMatchObject({ status: "blocked" });
        await forgetDependents(context, ["pm-beta", "pm-gamma"]);
        await rm(historyFile(context, "pm-beta"));
        await expect(commit(context, [closings[0]![1]])).resolves.toMatchObject({ status: "committed" });
        for (const id of ["beta", "gamma"]) expect(await readItem(context, id)).toMatchObject({ status: "open" });
      });
    });

    it.each([["before its lock", false, true], ["under its lock", true, true], ["before its lock", false, false], ["under its lock", true, false]])("finishes them when the batch runs again after the history of a dependent could not be read %s (locked: %s, named: %s, pm-f8r2kz)", async (_name, isUnderLock, isNamed) => {
      await withBlocked(async (context) => {
        await stopBeforeUnblocking(context, [closings[0]![1]]);
        if (!isNamed) await forgetDependents(context);
        // An undo could not take the closure back over this.
        await context.client.comments("alpha", { add: "Peer comment", author: "peer" });
        peer.entriesReading = async (id) => {
          if (id !== "pm-beta" || existsSync(getLockPath(context.pmPath, "pm-beta")) !== isUnderLock) return;
          delete peer.entriesReading;
          throw failedRead();
        };
        await expect(commit(context, [closings[0]![1]])).rejects.toMatchObject({ name: "WorkspaceTransactionInterruptedError", cause: { code: "EIO" } });
        expect(await readJournalFile(journalPath(context))).toMatchObject({ status: "applying" });
        expect(await readItem(context, "beta")).toMatchObject({ status: "blocked" });
        const { results } = await commit(context, [closings[0]![1]]);
        expect(Object.values(results)).toMatchObject([{ warnings: ["auto_unblocked:pm-beta:resolved_blockers=pm-alpha"] }]);
        expect(await readItem(context, "alpha")).toMatchObject({ status: "closed", comments: [expect.objectContaining({ text: "Peer comment" })] });
        expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
      });
    });

    it.each([["compacts its history", true], ["has a clock that stands still", false]])("leaves one that a peer blocked after the closure who %s, where the receipt names none (pm-f8r2kz)", async (_name, isCompacted) => {
      await withBlocked(async (context) => {
        await context.client.create({ id: "gamma", title: "Gamma", type: "Task" });
        await stopBeforeUnblocking(context, [closings[0]![1]]);
        await forgetDependents(context);
        const block = () => context.client.update("gamma", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Review", author: "peer" });
        if (isCompacted) {
          await block();
          await context.client.historyCompact("gamma", { author: "peer" });
          expect((await history(context, "pm-gamma")).map(({ op }) => op)).toEqual(["history_compact_baseline", "history_compact"]);
        } else {
          const { ts } = (await history(context, "pm-alpha")).at(-1)!;
          vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(ts) });
          await block().finally(() => vi.useRealTimers());
          expect((await history(context, "pm-gamma")).at(-1)).toMatchObject({ ts });
        }
        await expect(commit(context, [closings[0]![1]])).resolves.toMatchObject({ status: "committed" });
        expect(await readItem(context, "gamma")).toMatchObject({ status: "blocked", blocked_by: "pm-alpha", blocked_reason: "Review" });
        expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
      });
    });

    it("unblocks one that it has named although somebody blocked it under a clock that was ahead of the closure", async () => {
      await withBlocked(async (context) => {
        await withClockBehind(async () => {
          await context.client.update("beta", { status: "open", unset: ["blocked_by"], author: "peer", force: true });
          await context.client.update("beta", { status: "blocked", blockedBy: "pm-alpha", author: "peer", force: true });
        }, 1);
        await stopBeforeUnblocking(context, [closings[0]![1]]);
        await expect(commit(context, [closings[0]![1]])).resolves.toMatchObject({ status: "committed" });
        expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
      });
    });

    it("leaves one that it has named but not written, and that somebody opened and blocked again, whatever the clock said", async () => {
      await withBlocked(async (context) => {
        await stopBeforeUnblocking(context, [closings[0]![1]]);
        await withClockBehind(async () => {
          await context.client.update("beta", { status: "open", unset: ["blocked_by"], author: "peer", force: true });
          await context.client.update("beta", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Verify Alpha first", author: "peer", force: true });
        });
        await expect(commit(context, [closings[0]![1]])).resolves.toMatchObject({ status: "committed" });
        expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_by: "pm-alpha", blocked_reason: "Verify Alpha first" });
      });
    });

    it.each<[string, (context: Context) => Promise<unknown>, RegExp, string]>([
      ["another title", () => Promise.resolve(), /^title: .*$/mu, "title: By hand"],
      ["the status of an open one", async ({ client, pmPath }) => {
        const release = await acquireLock(pmPath, "pm-beta", 1800, "peer", false, false, 0);
        await client.close("alpha", "Done before", evidence);
        await release();
      }, /^status: closed$/mu, "status: open"],
    ])("unblocks them although the file of the closed item was given %s by hand before", async (_name, prepare, line, text) => {
      await withBlocked(async (context) => {
        await prepare(context);
        const file = getItemPath(context.pmPath, "Task", "pm-alpha", "toon");
        const before = await readFile(file, "utf8");
        await writeFile(file, before.replace(line, text));
        expect(await readFile(file, "utf8")).not.toBe(before);
        await stopBeforeUnblocking(context, [closings[0]![1]]);
        await expect(commit(context, [closings[0]![1]])).resolves.toMatchObject({ status: "committed" });
        expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toMatchObject([{ status: "closed" }, { status: "open" }]);
      });
    });

    it("leaves one that it had unblocked and somebody blocked again whose clock is behind", async () => {
      await withBlocked(async (context) => {
        await expect(commit(context, [closings[0]![1]], once("step_applied", undefined, crash))).rejects.toThrow("Crash");
        await withClockBehind(() => context.client.update("beta", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Verify Alpha first", author: "peer", force: true }));
        const [closure, blocking] = [(await history(context, "pm-alpha")).at(-1)!, (await history(context, "pm-beta")).at(-1)!];
        expect(blocking.ts < closure.ts).toBe(true);
        await expect(commit(context, [closings[0]![1]])).resolves.toMatchObject({ status: "committed" });
        expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_reason: "Verify Alpha first" });
      });
    });

    it.each([["beta", true], ["gamma", false]])("leaves %s, which somebody blocked after the closure and whose history has the older layout, named by the receipt: %s", async (id, isNamed) => {
      await withBlocked(async (context) => {
        await context.client.create({ id: "gamma", title: "Gamma", type: "Task" });
        await useOlderLayout(context, `pm-${id}`);
        await stopBeforeUnblocking(context, [closings[0]![1]]);
        if (!isNamed) await forgetDependents(context);
        await (isNamed ? openAndBlock(context) : context.client.update("gamma", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Peer", author: "peer" }));
        await expect(commit(context, [closings[0]![1]])).resolves.toMatchObject({ status: "committed" });
        expect(await readItem(context, id)).toMatchObject({ status: "blocked", ...byPeer });
      });
    });

    it("leaves one that an earlier version had unblocked and somebody blocked again", async () => {
      await withBlocked(async (context) => {
        await expect(commit(context, [closings[0]![1]], once("step_applied", undefined, crash))).rejects.toThrow("Crash");
        await forgetDependents(context);
        await context.client.update("beta", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "Verify Alpha first", author: "peer", force: true });
        await expect(commit(context, [closings[0]![1]])).resolves.toMatchObject({ status: "committed" });
        expect(await readItem(context, "beta")).toMatchObject({ status: "blocked", blocked_reason: "Verify Alpha first" });
      });
    });

    it("leaves one that somebody blocked again, also after a forced rewrite dropped what the row wrote", async () => {
      await withBlocked(async (context) => {
        await expect(commit(context, [closings[0]![1]], once("step_applied", undefined, crash))).rejects.toThrow("Crash");
        await context.client.update("beta", { status: "blocked", blockedBy: "pm-alpha", author: "peer", force: true });
        await context.client.historyCompact("beta", { force: true });
        await expect(commit(context, [closings[0]![1]])).resolves.toMatchObject({ status: "committed" });
        expect(await readItem(context, "beta")).toMatchObject({ status: "blocked" });
      });
    });

    it("unblocks one that a peer deletes no more, and the others", async () => {
      await withBlocked(async (context) => {
        await context.client.create({ id: "gamma", title: "Gamma", type: "Task", status: "blocked", blockedBy: "pm-alpha" });
        const releases = [await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0), await acquireLock(context.pmPath, "pm-gamma", 1800, "peer", false, false, 0)];
        await expect(commit(context, [closings[0]![1]], once("step_applied", undefined, crash))).rejects.toThrow("Crash");
        for (const release of releases) await release();
        peer.entriesRead = async (id) => {
          if (id !== "pm-beta") return;
          delete peer.entriesRead;
          await context.client.delete("gamma", { author: "peer", force: true });
        };
        await expect(commit(context, [closings[0]![1]])).resolves.toMatchObject({ status: "committed" });
        expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
        await expect(readItem(context, "gamma")).rejects.toThrow("was deleted");
      });
    });

    describe("in a second attempt of the same batch", () => {
      /** The first attempt is undone completely, then the plan runs again until `act` ends it. */
      async function secondAttempt(context: Context, act: () => Promise<void>): Promise<void> {
        const [, closing] = closings[0]!;
        await expect(commit(context, [closing], once("step_recorded", undefined, () => Promise.reject(new Error("Observer failed"))))).rejects.toThrow("Observer failed");
        expect(await readItem(context, "beta")).toMatchObject({ status: "blocked" });
        await act();
      }

      it("finishes them when the batch resumes", async () => {
        await withBlocked(async (context) => {
          await secondAttempt(context, () => stopBeforeUnblocking(context, [closings[0]![1]]));
          await commit(context, [closings[0]![1]]);
          expect(await readItem(context, "beta")).toMatchObject({ status: "open" });
        });
      });

      it("returns one whose unblocking was stored but not recorded", async () => {
        await withBlocked(async (context) => {
          const before = await readItem(context, "beta");
          await secondAttempt(context, () => expect(commit(context, [closings[0]![1]], once("step_applied", undefined, crash))).rejects.toThrow("Crash"));
          await dropLastEntry(context, "pm-beta");
          await context.client.itemTransactions.abandon("batch", { reason: "Re-plan" });
          expect(await readItem(context, "beta")).toEqual(before);
        });
      });
    });

    it.each([["before the batch resumes", false], ["when the resume has selected the dependent", true]])("leaves an item blocked that a peer created at the id of a dependent %s", async (_name, isSelected) => {
      await withBlocked(async (context) => {
        await stopBeforeUnblocking(context, [closings[0]![1]]);
        const replace = () => replaceItem(context, "beta", "blocked", { blocked_by: "pm-alpha" });
        if (isSelected) {
          // The resume has read the item and now judges it by its history.
          peer.entriesRead = async (id) => {
            if (id !== "pm-beta") return;
            delete peer.entriesRead;
            await replace();
          };
        } else await replace();
        await expect(commit(context, [closings[0]![1]])).resolves.toMatchObject({ status: "committed" });
        expect(await readItem(context, "beta")).toMatchObject({ title: "Other", status: "blocked" });
      });
    });

    it("keeps the result of a row that had finished, with the dependent it could not unblock", async () => {
      await withBlocked(async (context) => {
        const release = await acquireLock(context.pmPath, "pm-beta", 1800, "peer", false, false, 0);
        const rows: BulkItemMutation[] = [closings[0]![1], { op: "create", id: "gamma", options: { title: "Gamma", type: "Task" } }];
        await expect(commit(context, rows, once("step_recorded", undefined, crash))).rejects.toThrow("Crash");
        await release();
        const { results } = await commit(context, rows);
        expect(Object.values(results)).toMatchObject([{ id: "pm-alpha", op: "close", warnings: [expect.stringMatching(/^auto_unblock_failed:pm-beta:/u)] }, { id: "pm-gamma" }]);
        expect(await readItem(context, "beta")).toMatchObject({ status: "blocked" });
      });
    });

    it("unblocks one whose file spells its id differently when the batch resumes", async () => {
      await withBlocked(async (context) => {
        const file = getItemPath(context.pmPath, "Task", "pm-beta", "toon");
        await writeFile(file, (await readFile(file, "utf8")).replace(/^id: pm-beta$/mu, "id: beta"));
        await stopBeforeUnblocking(context, [closings[0]![1]]);
        await commit(context, [closings[0]![1]]);
        expect(await readFile(file, "utf8")).toContain("status: open");
      });
    });

    it.each([closings[0]!, closings[2]!])("%s does not close the item again that a peer reopens while the batch resumes", async (_name, closing) => {
      await withBlocked(async (context) => {
        await stopBeforeUnblocking(context, [closing]);
        peer.started = async () => {
          delete peer.started;
          await asPeer(() => context.client.update("alpha", { status: "open", author: "peer", force: true }));
        };
        const { results } = await commit(context, [closing]);
        expect(peer.started).toBeUndefined();
        expect(Object.values(results)).toEqual([{ id: "pm-alpha", op: closing.op }]);
        expect([await readItem(context, "alpha"), await readItem(context, "beta")]).toMatchObject([{ status: "open" }, { status: "blocked" }]);
        expect((await history(context, "pm-alpha")).at(-1)).toMatchObject({ author: "peer" });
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
      expect(Object.values(compensationData)).toMatchObject([{ target_id: "pm-alpha", dependents: [{ target_id: "pm-beta", history_length: 1, item_hash: expect.stringMatching(/^[0-9a-f]{64}$/u), blocked: { status: "blocked", blocked_by: "pm-alpha", blocked_reason: "Waits for Alpha", dependencies: [{ id: "pm-alpha", kind: "blocked_by" }] } }] }]);
    });
  });

  it.each([
    ["no history", undefined],
    ["an empty history", ""],
    ["a history that cannot be read", "no record\n"],
  ])("returns a dependent with %s as well", async (_name, content) => {
    await withBlocked(async (context) => {
      const alpha = await readItem(context, "alpha");
      // Read as a file, because no command reads an item whose history it cannot read.
      const readBeta = () => readFile(getItemPath(context.pmPath, "Task", "pm-beta", "toon"), "utf8");
      const beta = await readBeta();
      await (content === undefined ? rm(historyFile(context, "pm-beta")) : writeFile(historyFile(context, "pm-beta"), content));
      await expect(commit(context, [closings[0]![1], refused], once("step_recorded", undefined, async () => {
        expect(await readBeta()).toContain("status: open");
      }))).rejects.toThrow("missing");
      expect(await readItem(context, "alpha")).toEqual(alpha);
      expect(await readBeta()).toBe(beta);
    });
  });
});
