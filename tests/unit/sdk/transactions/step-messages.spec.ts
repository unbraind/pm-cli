import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdtempSync, rmdirSync } from "node:fs";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PmClient, WorkspaceTransactionInterruptedError, commitItemMutations, readItemTransaction, type BulkItemMutation } from "../../../../src/sdk/index.js";
import { withCheckpointMutation, withTransactionStepMutation } from "../../../../src/core/checkpoint/mutation-context.js";
import { mutateItemWithHistoryContext } from "../../../../src/core/store/item-store.js";
import { runAsExtensionCallback } from "../../../../src/core/extensions/callback-scope.js";
import { SETTINGS_DEFAULTS } from "../../../../src/core/shared/constants.js";
import { readSettings, writeSettings } from "../../../../src/core/store/settings.js";
import { runWorkflowPolicyAction } from "../../../../src/sdk/governance/workflow-policy.js";
import { runSchemaAddField, runSchemaRemoveField } from "../../../../src/sdk/schema.js";
import { readItemRevision } from "../../../../src/sdk/lifecycle/item-revision.js";
import { assertPlannedCloseReasons } from "../../../../src/sdk/transactions/planned-close-reasons.js";
import type { HistoryEntry } from "../../../../src/types/index.js";
import { readJournalFile } from "../../../helpers/transactionJournal.js";
import { commitItemCompletion, previewItemMutations } from "../../../../src/sdk/item-transaction.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

/** What a peer does right after a journal was read, before a read of an item's history or a release, right after a step's start was journaled, and right before the step writes. */
const peer = vi.hoisted(() => ({ judged: undefined as (() => Promise<void>) | undefined, reading: undefined as (() => Promise<void>) | undefined, releasing: undefined as (() => Promise<void>) | undefined, started: undefined as (() => Promise<void>) | undefined, writing: undefined as (() => Promise<void>) | undefined }));
/** What an extension hook of the row does before its release and right before its step writes, in the process and the guards of the row. */
const nested = vi.hoisted(() => ({ releasing: undefined as (() => Promise<void>) | undefined, writing: undefined as (() => Promise<void>) | undefined }));
/** Run what a peer does outside the scopes of the transaction, as another process would. */
const asPeer = AsyncLocalStorage.snapshot();
vi.mock("../../../../src/sdk/lifecycle/claim.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/sdk/lifecycle/claim.js")>();
  return { ...original, runRelease: async (...args: Parameters<typeof original.runRelease>) => {
    await asPeer(async () => peer.releasing?.());
    await runAsExtensionCallback(async () => nested.releasing?.());
    return await original.runRelease(...args);
  } };
});
vi.mock("../../../../src/sdk/transactions/journal-store.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/sdk/transactions/journal-store.js")>();
  return { ...original, recordJournalStep: async (...args: Parameters<typeof original.recordJournalStep>) => {
    await original.recordJournalStep(...args);
    if (args[1].state === "started") await asPeer(async () => peer.started?.());
  }, readStoredJournal: async (...args: Parameters<typeof original.readStoredJournal>) => {
    const stored = await original.readStoredJournal(...args);
    await asPeer(async () => peer.judged?.());
    return stored;
  } };
});
vi.mock("../../../../src/core/checkpoint/mutation-context.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/core/checkpoint/mutation-context.js")>();
  return { ...original, withTransactionStepMutation: async (...args: Parameters<typeof original.withTransactionStepMutation>) => {
    await asPeer(async () => peer.writing?.());
    await runAsExtensionCallback(async () => nested.writing?.());
    return await original.withTransactionStepMutation(...args);
  } };
});

vi.mock("../../../../src/core/history/read.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/core/history/read.js")>();
  return { ...original, readHistoryEntries: async (...args: Parameters<typeof original.readHistoryEntries>) => {
    await asPeer(async () => peer.reading?.());
    return await original.readHistoryEntries(...args);
  } };
});

// A test that fails must not leave its peer to the next one.
afterEach(() => { nested.releasing = nested.writing = peer.judged = peer.reading = peer.releasing = peer.started = peer.writing = undefined; });

const author = "transaction-test";
const refusal = { context: { code: "close_reason_required" } };

/** Read the recorded history of one item. */
async function historyOf(pmPath: string, id: string): Promise<HistoryEntry[]> {
  return (await readFile(path.join(pmPath, "history", `${id}.jsonl`), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as HistoryEntry);
}

/**
 * Create a task and change the prefix of the workspace afterwards. Its id in
 * capitals still reaches it, but reaches an item with the new prefix first.
 */
async function seedRenamedPrefix(pmPath: string): Promise<{ client: PmClient; id: string; operand: string; occupant: string }> {
  const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
  await client.create({ id: "pm-alpha", title: "Imported", type: "Task" } as never);
  const settings = await readSettings(pmPath);
  settings.governance.require_close_reason = false;
  await writeSettings(pmPath, { ...settings, id_prefix: "lab-" });
  return { client, id: "pm-alpha", operand: "PM-ALPHA", occupant: "lab-pm-alpha" };
}

/** Whether file names ignore case, as on Windows and macOS. There an id in capitals names its item directly, so no other one can come first. */
const ignoresCase = ((): boolean => {
  const folder = mkdtempSync(path.join(tmpdir(), "pm-case-"));
  try { return existsSync(path.join(path.dirname(folder), path.basename(folder).toUpperCase())); } finally { rmdirSync(folder); }
})();

/** Create open tasks in a workspace with the given close-reason policy. */
async function seed(pmPath: string, requireReason: boolean, ...titles: string[]) {
  const settings = await readSettings(pmPath);
  settings.governance.require_close_reason = requireReason;
  await writeSettings(pmPath, settings);
  const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
  const ids: string[] = [];
  for (const title of titles) ids.push((await client.create({ title, type: "Task" })).item.id);
  return { client, ids };
}

describe("messages and close reasons of transaction rows (pm-nvzuj9)", () => {
  it("keeps the message a row gives and names the step beside it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [changed, closed, handed] } = await seed(pmPath, true, "Changed", "Closed", "Handed over");
      await client.claim(handed!);
      const rows = (message: (row: string) => { message?: string }): BulkItemMutation[] => [
        { op: "create", id: "pm-made", options: { title: "Made", type: "Task", ...message("create") } },
        { op: "update", id: changed!, options: { description: `By ${JSON.stringify(message("update"))}`, ...message("update") } },
        { op: "close", id: closed!, reason: "Delivered", options: message("close") },
        { op: "release", id: handed!, options: message("release") },
      ];
      const result = await commitItemMutations({ pmRoot: pmPath, author, transactionId: "own-words", mutations: rows((row) => ({ message: `Words of the ${row}` })) });
      const steps = Object.keys(result.results);
      for (const [index, id] of ["pm-made", changed!, closed!, handed!].entries()) {
        const entry = (await historyOf(pmPath, id)).at(-1)!;
        expect(entry.message).toBe(`Words of the ${["create", "update", "close", "release"][index]}`);
        expect(entry.context?.item_transaction_step).toMatch(new RegExp(`^bulk-item-transaction own-words ${steps[index]}-[a-f0-9]{12} apply$`, "u"));
      }
      // Without words of its own, a row is named by its step in both places.
      const silent = await commitItemMutations({ pmRoot: pmPath, author, transactionId: "no-words", mutations: [{ op: "update", id: changed!, options: { description: "Again" } }] });
      const entry = (await historyOf(pmPath, changed!)).at(-1)!;
      expect(entry.message).toMatch(new RegExp(`^bulk-item-transaction no-words ${Object.keys(silent.results)[0]}-[a-f0-9]{12} apply$`, "u"));
      expect(entry.context?.item_transaction_step).toBe(entry.message);
    });
  });

  it("stores no reason for a closure without one where the policy asks for none", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Closed by an update");
      await commitItemMutations({ pmRoot: pmPath, author, transactionId: "unreasoned", mutations: [
        { op: "update", id: id!, options: { status: "closed" } },
        { op: "create", id: "pm-born-closed", options: { title: "Born closed", type: "Task", status: "closed" } },
      ] });
      for (const target of [id!, "pm-born-closed"]) {
        const { item } = await client.get(target);
        expect(item.status).toBe("closed");
        expect(item).not.toHaveProperty("close_reason");
      }
    });
  });

  it("refuses a closure without the required reason before the first write", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [first, second] } = await seed(pmPath, true, "First", "Second");
      const before = await Promise.all([first!, second!].map((id) => historyOf(pmPath, id)));
      const commit = async (transactionId: string, mutations: BulkItemMutation[]) => await commitItemMutations({ pmRoot: pmPath, author, transactionId, mutations });
      const touch: BulkItemMutation = { op: "update", id: first!, options: { description: "Written first" } };
      const refused: Array<[string, BulkItemMutation[]]> = [
        ["plain", [{ op: "update", id: second!, options: { status: "closed" } }]],
        ["other spelling", [{ op: "update", id: second!.replace(/^pm-/u, ""), options: { status: "CLOSED" } }]],
        ["blank words", [{ op: "update", id: second!, options: { status: "closed", closeReason: " ", message: " " } }]],
        ["after a create of another item", [{ op: "create", id: "pm-new", options: { title: "New", type: "Task" } }, { op: "update", id: second!.replace(/^pm-/u, ""), options: { status: "closed" } }]],
        ["after a released claim", [{ op: "release", id: second! }, { op: "update", id: second!, options: { status: "closed" } }]],
        ["after a pause", [{ op: "release", id: second!, options: { pause: true } }, { op: "update", id: second!, options: { status: "closed" } }]],
        ["reason null beside a message", [{ op: "update", id: second!, options: { status: "closed", message: "Shipped", closeReason: null } as never }]],
        ["reason unset beside a message", [{ op: "update", id: second!, options: { status: "closed", message: "Shipped", unset: ["close-reason"] } }]],
      ];
      for (const [name, rows] of refused) {
        await expect(commit(name.replaceAll(" ", "-"), [touch, ...rows]), name).rejects.toMatchObject(refusal);
        expect(await readItemTransaction(pmPath, name.replaceAll(" ", "-")), name).toBeUndefined();
      }
      expect(await Promise.all([first!, second!].map((id) => historyOf(pmPath, id)))).toEqual(before);
      // A later row of an item finds what the rows before it leave, so its own write judges it, and a refusal undoes them.
      const undone = async (transactionId: string, mutations: BulkItemMutation[]) => {
        await expect(commit(transactionId, [touch, ...mutations])).rejects.toMatchObject(refusal);
        expect((await readItemTransaction(pmPath, transactionId))?.journal.status).toBe("compensated");
        expect((await client.get(first!)).item.description).not.toBe("Written first");
      };
      await undone("created", [{ op: "create", id: "pm-later", options: { title: "New", type: "Task" } }, { op: "update", id: "pm-later", options: { status: "closed" } }]);
      await undone("moved", [{ op: "update", id: second!, options: { status: "in_progress" } }, { op: "update", id: second!, options: { status: "closed" } }]);
      // A closed item that an earlier row opens again needs a reason like any open one.
      await client.close(second!, "Delivered");
      await undone("reopened", [{ op: "update", id: second!, options: { status: "open" } }, { op: "update", id: second!, options: { status: "closed" } }]);
      expect((await client.get(second!)).item).toMatchObject({ status: "closed", close_reason: "Delivered" });
    });
  });

  it("judges each row by the item the store finds and by what earlier rows leave of it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [open, corrected] } = await seed(pmPath, true, "Open", "Corrected");
      const commit = async (transactionId: string, mutations: BulkItemMutation[]) => await commitItemMutations({ pmRoot: pmPath, author, transactionId, mutations });
      // A completion time an earlier row corrects makes the later closure a repetition.
      await client.update(corrected!, { status: "closed", closeReason: "Delivered", completedAt: "2026-01-01T00:00:00.000Z" });
      const completedAt = "2026-01-02T00:00:00.000Z";
      await expect(commit("corrected", [{ op: "update", id: corrected!, options: { completedAt } }, { op: "update", id: corrected!, options: { status: "closed", completedAt } }])).resolves.toMatchObject({ status: "committed" });
      // Another completion time is a new closure, which needs its reason.
      await expect(commit("another-time", [{ op: "update", id: corrected!, options: { status: "closed", completedAt: "2026-01-03T00:00:00.000Z" } }])).rejects.toMatchObject(refusal);
      expect(await readItemTransaction(pmPath, "another-time")).toBeUndefined();
      // After a prefix change one spelling can name an item of its own, whose state is no other's.
      const settings = await readSettings(pmPath);
      settings.id_prefix = "task-";
      settings.schema.statuses = [...(settings.schema.statuses ?? []), { id: "review", roles: ["active"] }];
      await writeSettings(pmPath, settings);
      const twin = (await client.create({ id: `task-${open!}`, title: "Twin", type: "Task" } as never)).item.id;
      expect(twin).toBe(`task-${open!}`);
      await client.close(twin, "Delivered");
      await expect(commit("twins", [{ op: "update", id: open!, options: { status: "review" } }, { op: "update", id: twin, options: { status: "closed" } }])).resolves.toMatchObject({ status: "committed" });
      // A status of the workspace is read as such, and a single value stands for a list.
      await expect(commit("own-status", [{ op: "update", id: open!, options: { status: "closed", closeReason: "Delivered", unset: "goal" } as never }])).resolves.toMatchObject({ status: "committed" });
    });
  });

  it("judges the first row of each item, where spellings that reach one file are one item", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const mutations: BulkItemMutation[] = [{ op: "update", id: "PM-Alpha", options: { status: "in_progress" } }, { op: "update", id: "pm-alpha", options: { status: "closed" } }];
      const settings = await readSettings(pmPath);
      const judge = (fileOf: (id: string) => string) => assertPlannedCloseReasons(mutations, { settings, author }, { locate: (id) => Promise.resolve({ storageId: id, file: fileOf(id), readState: () => Promise.resolve({ status: "open" }) }) }, (_mutation, _index, run) => run());
      await expect(judge((id) => `file of ${id}`)).rejects.toThrow("Close reason text is required");
      await expect(judge(() => "one file")).resolves.toBeUndefined();
    });
  });

  it("pauses an item in a row, and reports the warnings of both of its writes (pm-hwqp51)", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [held, free, open, other] } = await seed(pmPath, false, "Held", "Free", "Open", "Other");
      await client.claim(held!, { author } as never);
      for (const id of [held!, free!]) await client.update(id, { status: "in_progress", author } as never);
      const pause = { pause: true, expectHash: `${other}=${(await readItemRevision(other!, { pmRoot: pmPath })).item_hash}` } as never;
      const { results } = await commitItemMutations({ pmRoot: pmPath, author, transactionId: "pause", mutations: [{ op: "release", id: held!, options: pause }, { op: "release", id: free!, options: { pause: true } }, { op: "release", id: open!, options: { pause: true } }] });
      expect(Object.values(results)).toEqual([
        { id: held, op: "release", warnings: expect.arrayContaining([expect.stringMatching(/^expect_hash_unchecked/u)]) }, { id: free, op: "release" }, { id: open, op: "release" },
      ]);
      for (const id of [held!, free!, open!]) {
        const { item } = await client.get(id);
        expect(item.status).toBe("open");
        expect(item).not.toHaveProperty("assignee");
      }
      // Nothing was left to do for the item that was open and unclaimed.
      expect((await historyOf(pmPath, open!)).map(({ op }) => op)).toEqual(["create"]);
    });
  });

  it("tells the warnings of the two writes of a pause apart, and undoes the first when the second is refused", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [noted, refused] } = await seed(pmPath, false, "Noted", "Refused");
      for (const id of [noted!, refused!]) {
        await client.claim(id, { author } as never);
        await client.update(id, { status: "in_progress", author } as never);
      }
      const policy = (id: string, operation: string, effect: string) => runWorkflowPolicyAction("policy-put", id, { definition: { id, description: `Reviewed ${operation}s.`, effect, subject: { operations: [operation] }, rule: { kind: "authors", authors: ["reviewer"] } } } as never, { path: pmPath });
      const pause = (id: string) => ({ pmRoot: pmPath, author, transactionId: id, mutations: [{ op: "release", id, options: { pause: true } }] satisfies BulkItemMutation[] });
      await policy("status-note", "update", "warn");
      await policy("release-note", "release", "warn");
      const [{ warnings }] = Object.values((await commitItemMutations(pause(noted!))).results) as [{ warnings: string[] }];
      for (const name of ["status-note", "release-note"]) expect(warnings.filter((warning) => warning.includes(name))).toHaveLength(1);
      await policy("release-stop", "release", "refuse");
      await runWorkflowPolicyAction("policy-mode", "refuse", {}, { path: pmPath });
      const finish = { pmRoot: pmPath, author, transactionId: "finish", mutations: [{ op: "close", id: refused!, reason: "Done", options: { releaseAssignment: true } }] satisfies BulkItemMutation[] };
      for (const batch of [pause(refused!), finish]) {
        await expect(commitItemMutations(batch)).rejects.toThrow(/release-stop/u);
        expect((await client.get(refused!)).item).toMatchObject({ status: "in_progress", assignee: author });
        expect((await readItemTransaction(pmPath, batch.transactionId))?.journal.status).toBe("compensated");
      }
    });
  });

  it.each([[{ handoff: "blocked", message: "Built and tested" }, "Handoff requires a claimed"], [{ handoff: "blocked", message: "Built and tested", pause: true }, "--handoff cannot be combined with --pause"]])("leaves it to the command to refuse a handoff of an item nobody holds: %j", async (options, refused) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { ids: [id] } = await seed(pmPath, false, "Unclaimed");
      await expect(commitItemMutations({ pmRoot: pmPath, author, transactionId: "handoff", mutations: [{ op: "release", id: id!, options }] })).rejects.toThrow(refused);
      expect((await historyOf(pmPath, id!)).map(({ op }) => op)).toEqual(["create"]);
    });
  });

  it.each([{ message: "Built and tested" }, {}])("hands an item over in a row, and takes the row for done afterwards: %j", async (message) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Handed over");
      await client.claim(id!, { author } as never);
      const batch = { pmRoot: pmPath, author, transactionId: "handoff", mutations: [{ op: "release", id: id!, options: { handoff: "blocked", ...message } }] satisfies BulkItemMutation[] };
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash"); } })).rejects.toThrow("Crash");
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed", recovered: true });
      const { item } = await client.get(id!);
      expect(item).toMatchObject({ status: "blocked" });
      expect(item).not.toHaveProperty("assignee");
      expect((await historyOf(pmPath, id!)).filter(({ op }) => op === "release")).toHaveLength(1);
    });
  });

  /** Rows that write twice: what the first write stores, and what the finished row leaves. */
  const twice = [
    { name: "pause", row: (id: string): BulkItemMutation => ({ op: "release", id, options: { pause: true } }), first: (client: PmClient, id: string, message: string) => client.update(id, { status: "open", message, author } as never), status: "open" },
    { name: "close that releases", row: (id: string): BulkItemMutation => ({ op: "close", id, reason: "Done", options: { releaseAssignment: true } }), first: (client: PmClient, id: string, message: string) => client.close(id, "Done", { message, author } as never), status: "closed" },
  ];
  it.each(twice.flatMap((kind) => [true, false].flatMap((claimed) => ["resume", "roll back"].map((outcome) => ({ ...kind, claimed, outcome })))))("finishes a $name that stopped after its first write, or undoes both writes: $outcome, claimed: $claimed", async ({ row, first, status, claimed, outcome }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Stopped");
      if (claimed) await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      const batch = { pmRoot: pmPath, author, transactionId: "half", mutations: [row(id!)] };
      peer.started = async () => { throw new WorkspaceTransactionInterruptedError("Crash"); };
      await expect(commitItemMutations(batch)).rejects.toThrow("Crash");
      peer.started = undefined;
      // The first write of the row, as a process that stopped right after it leaves it.
      const [stepId] = (await readJournalFile(path.join(pmPath, "transactions", "sdk", "half.json"))).startedStepIds as string[];
      const marker = `bulk-item-transaction half ${stepId} apply`;
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: id!, marker }, () => first(client, id!, marker));
      expect((await client.get(id!)).item).toMatchObject({ status });
      // What another writer adds meanwhile does not stand in the way of the release.
      if (outcome === "resume") await client.update(id!, { comment: ["Seen"], author: "peer", force: true } as never);
      const seen: Array<[string, unknown]> = [];
      const onTransition = async ({ transition }: { transition: string }) => {
        seen.push([transition, (await client.get(id!)).item.status]);
        if (outcome === "roll back" && transition === "committing") throw new Error("Abort");
      };
      if (outcome === "resume") await expect(commitItemMutations({ ...batch, onTransition })).resolves.toMatchObject({ status: "committed", recovered: true });
      else await expect(commitItemMutations({ ...batch, onTransition })).rejects.toThrow("Abort");
      expect(seen[0]).toEqual(["step_applied", status]);
      const { item } = await client.get(id!);
      const steps = (await historyOf(pmPath, id!)).filter(({ context }) => context?.item_transaction_step !== undefined).map(({ op }) => op);
      expect(steps.slice(0, 2)).toEqual([status === "closed" ? "close" : "update", "release"]);
      expect(item.status).toBe(outcome === "resume" ? status : "in_progress");
      expect(item.assignee).toBe(claimed && outcome === "roll back" ? author : undefined);
      expect((await historyOf(pmPath, id!)).filter(({ op }) => op === "release")).toHaveLength(1);
      if (outcome === "resume") await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed" });
    });
  });

  /** Start a row, and stop before it writes; returns the marker of its step. */
  const start = async (pmPath: string, batch: Parameters<typeof commitItemMutations>[0]): Promise<string> => {
    peer.started = async () => { throw new WorkspaceTransactionInterruptedError("Crash"); };
    await expect(commitItemMutations(batch)).rejects.toThrow("Crash");
    peer.started = undefined;
    const [stepId] = (await readJournalFile(path.join(pmPath, "transactions", "sdk", `${batch.transactionId}.json`))).startedStepIds as string[];
    return `bulk-item-transaction ${batch.transactionId} ${stepId} apply`;
  };

  it.each(twice.flatMap((kind) => ([["started", true], ["writing", true], ["writing", false]] as const).map(([moment, force]) => ({ ...kind, moment, force }))))("leaves the claim of a holder who takes the item while a $name is finished: $moment, forced: $force", async ({ row, first, status, moment, force }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Taken late");
      // Under strict ownership a release without force is refused before the row can judge the new holder.
      await writeSettings(pmPath, { ...await readSettings(pmPath), governance: { ...SETTINGS_DEFAULTS.governance, preset: "custom", ownership_enforcement: "strict" } });
      await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      const taken = row(id!);
      const batch = { pmRoot: pmPath, author, transactionId: "late", mutations: [{ ...taken, options: { ...taken.options, force } } as BulkItemMutation] };
      const marker = await start(pmPath, batch);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: id!, marker }, () => first(client, id!, marker));
      // After the start was journaled again, or after the row was judged and before its release takes the lock.
      peer[moment] = async () => {
        peer[moment] = undefined;
        await client.claim(id!, { author: "next-holder", force: true } as never);
      };
      const { results } = await commitItemMutations(batch);
      expect(Object.values(results)).toEqual([{ id, op: taken.op }]);
      expect((await client.get(id!)).item).toMatchObject({ status, assignee: "next-holder" });
      expect((await historyOf(pmPath, id!)).map(({ op }) => op)).toEqual(["create", "claim", "update", status === "closed" ? "close" : "update", "claim"]);
    });
  });

  it.each(twice)("never calls a $name undone when another holder takes the item at any moment of its recovery", async ({ row, first, status }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client } = await seed(pmPath, false);
      let hasTaken = true;
      for (let moment = 1; hasTaken; moment += 1) {
        const { id } = (await client.create({ title: `Taken at read ${moment}`, type: "Task" })).item;
        await client.claim(id, { author } as never);
        await client.update(id, { status: "in_progress", author } as never);
        const batch = { pmRoot: pmPath, author, transactionId: `moment-${moment}`, mutations: [row(id)] };
        const marker = await start(pmPath, batch);
        await withTransactionStepMutation({ pmRoot: pmPath, itemId: id, marker }, () => first(client, id, marker));
        hasTaken = false;
        let reads = 0;
        peer.reading = async () => {
          reads += 1;
          if (reads < moment) return;
          peer.reading = undefined;
          await client.claim(id, { author: "next-holder", force: true } as never);
          hasTaken = true;
        };
        await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => {
          if (transition !== "committing") return;
          peer.reading = undefined;
          throw new Error("Abort");
        } })).rejects.toThrow();
        const { item } = await client.get(id);
        const { journal } = (await readItemTransaction(pmPath, batch.transactionId))!;
        if (hasTaken) expect([item.status, item.assignee, journal.status], `read ${moment}`).toEqual([status, "next-holder", "compensating"]);
        else expect([item.status, item.assignee, journal.status]).toEqual(["in_progress", author, "compensated"]);
        if (!hasTaken) expect(moment).toBeGreaterThan(5);
      }
    });
  });

  it.each(twice.flatMap((kind) => [true, false].map((claimed) => ({ ...kind, claimed }))))("leaves the claim of a holder who takes the item between the two writes of a $name, claimed before: $claimed", async ({ row, status, claimed }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Taken between");
      if (claimed) await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      peer.releasing = async () => {
        peer.releasing = undefined;
        await client.claim(id!, { author: "next-holder", force: true } as never);
      };
      const { results } = await commitItemMutations({ pmRoot: pmPath, author, transactionId: "between", mutations: [row(id!)] });
      expect(Object.values(results)).toEqual([{ id, op: row(id!).op }]);
      expect((await client.get(id!)).item).toMatchObject({ status, assignee: "next-holder" });
    });
  });

  it.each(twice)("does not take a claim for that of a $name while the history of the item lacks it", async ({ row, first, status }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Published first");
      await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      const planned = row(id!);
      const batch = { pmRoot: pmPath, author, transactionId: "published", mutations: [{ ...planned, options: { ...planned.options, force: true } } as BulkItemMutation] };
      const marker = await start(pmPath, batch);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: id!, marker }, () => first(client, id!, marker));
      // A writer stores the item before the entry of its history, and the row resumes in between.
      const history = path.join(pmPath, "history", `${id}.jsonl`);
      const before = await readFile(history, "utf8");
      await client.claim(id!, { author: "next-holder", force: true } as never);
      const after = await readFile(history, "utf8");
      await writeFile(history, before);
      peer.releasing = async () => {
        peer.releasing = undefined;
        await writeFile(history, after);
      };
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed" });
      expect((await client.get(id!)).item).toMatchObject({ status, assignee: "next-holder" });
    });
  });

  it("never runs a completion that pauses as a new batch when its journal is cleaned up after the check", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Completed");
      const completion = { pmRoot: pmPath, transactionId: "cleaned", author, id: id!, reason: "Done", releaseOptions: { pause: true } };
      await commitItemCompletion({ ...completion, releaseOptions: {} });
      peer.judged = async () => {
        peer.judged = undefined;
        await rm(path.join(pmPath, "transactions", "sdk", "cleaned.json"));
      };
      const before = await historyOf(pmPath, id!);
      await expect(commitItemCompletion(completion)).rejects.toMatchObject({ exitCode: 2, context: { field: "releaseOptions.pause" } });
      expect((await client.get(id!)).item).toMatchObject({ status: "closed", close_reason: "Done" });
      expect(await historyOf(pmPath, id!)).toHaveLength(before.length);
      expect((await readItemTransaction(pmPath, "cleaned"))?.journal.status).toBe("compensated");
    });
  });

  it.each(twice)("finishes a $name whose claim lost its recorded principal, which the assignee stands for", async ({ row, first, status }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Principal removed");
      await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      expect((await client.get(id!)).item).toMatchObject({ assignee: author, claim_principal: author });
      const batch = { pmRoot: pmPath, author, transactionId: "principal", mutations: [row(id!)] };
      const marker = await start(pmPath, batch);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: id!, marker }, () => first(client, id!, marker));
      await commitItemMutations({ pmRoot: pmPath, author, transactionId: "removal", mutations: [{ op: "finalize", id: id!, unset: ["claim_principal"] }] });
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed" });
      const { item } = await client.get(id!);
      expect(item).toMatchObject({ status });
      expect(item).not.toHaveProperty("assignee");
    });
  });

  // A closure clears the claim itself, so only a pause has one left to release.
  it.each((["before the batch resumes", "while it releases"] as const).flatMap((moment) => [{ moment, from: undefined, to: `${author}#2` }, { moment, from: `${author}#1`, to: undefined }]))("keeps the claim of another principal under the same assignee, taken $moment: $from to $to", async ({ moment, from, to }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Another principal");
      const [{ row, first, status }] = twice as [typeof twice[number]];
      const hold = async (principal: string | undefined) => void await mutateItemWithHistoryContext({
        pmRoot: pmPath, settings: await readSettings(pmPath), id: id!, op: "update", author, force: true,
        mutate: ({ metadata }) => {
          if (principal === undefined) delete metadata.claim_principal;
          else metadata.claim_principal = principal;
          return { changedFields: ["claim_principal"] };
        },
      });
      await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      if (from !== undefined) await hold(from);
      const planned = row(id!);
      const batch = { pmRoot: pmPath, author, transactionId: "another", mutations: [{ ...planned, options: { ...planned.options, force: true } } as BulkItemMutation] };
      const marker = await start(pmPath, batch);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: id!, marker }, () => first(client, id!, marker));
      if (moment === "before the batch resumes") await hold(to);
      else peer.releasing = async () => {
        peer.releasing = undefined;
        await hold(to);
      };
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed" });
      const { item } = await client.get(id!);
      expect(item).toMatchObject({ status, assignee: author });
      expect(item.claim_principal).toBe(to);
    });
  });

  it("keeps a holder whose claim the principal alone had covered, where a release needs the ownership of the item", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Handed on");
      const [{ row, first, status }] = twice as [typeof twice[number]];
      const hold = async (principal: string | undefined) => void await mutateItemWithHistoryContext({
        pmRoot: pmPath, settings: await readSettings(pmPath), id: id!, op: "update", author, force: true,
        mutate: ({ metadata }) => {
          metadata.assignee = "bob";
          if (principal === undefined) delete metadata.claim_principal;
          else metadata.claim_principal = principal;
          return { changedFields: ["assignee", "claim_principal"] };
        },
      });
      await client.update(id!, { status: "in_progress", author } as never);
      await hold(author);
      await writeSettings(pmPath, { ...await readSettings(pmPath), governance: { ...SETTINGS_DEFAULTS.governance, preset: "custom", ownership_enforcement: "strict" } });
      const batch = { pmRoot: pmPath, author, transactionId: "covered", mutations: [row(id!)] };
      const marker = await start(pmPath, batch);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: id!, marker }, () => first(client, id!, marker));
      await hold(undefined);
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed" });
      expect((await client.get(id!)).item).toMatchObject({ status, assignee: "bob" });
    });
  });

  it("does not judge a write that a hook of the row started and that comes after the row", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Written later");
      await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      let open = (): void => undefined;
      const gate = new Promise<void>((resolve) => { open = resolve; });
      let late: Promise<unknown> | undefined;
      nested.releasing = async () => {
        nested.releasing = undefined;
        late = gate.then(async () => await client.update(id!, { title: "After", author: "bob" } as never));
      };
      await expect(commitItemMutations({ pmRoot: pmPath, author, transactionId: "later", mutations: [twice[0]!.row(id!)] })).resolves.toMatchObject({ status: "committed" });
      await client.claim(id!, { author: "bob" } as never);
      open();
      await expect(late).resolves.toBeDefined();
      expect((await client.get(id!)).item).toMatchObject({ title: "After", assignee: "bob" });
    });
  });

  it.each(["on its own", "in a bulk operation"])("closes an item that a hook of the row changed %s and another author claimed before the row wrote", async (manner) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Claimed first");
      await client.update(id!, { status: "in_progress", author } as never);
      nested.writing = async () => {
        nested.writing = undefined;
        const change = async () => await client.update(id!, { title: "By a hook", author } as never);
        await (manner === "on its own" ? change() : withCheckpointMutation({ pmRoot: pmPath, itemId: id!, checkpointId: "nested" }, change));
        await client.claim(id!, { author: "alice", force: true } as never);
      };
      await expect(commitItemMutations({ pmRoot: pmPath, author, transactionId: "claimed-first", mutations: [twice[1]!.row(id!)] })).resolves.toMatchObject({ status: "committed" });
      expect(nested.writing).toBeUndefined();
      const { item } = await client.get(id!);
      expect(item).toMatchObject({ title: "By a hook", status: "closed" });
      expect(item).not.toHaveProperty("assignee");
    });
  });

  it("does not call a handoff undone whose history was compacted since (pm-hwqp51)", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Handed over");
      await client.claim(id!, { author } as never);
      const batch = { pmRoot: pmPath, author, transactionId: "compacted", mutations: [{ op: "release", id: id!, options: { handoff: "blocked", message: "Review" } }] satisfies BulkItemMutation[] };
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === "step_recorded") throw new WorkspaceTransactionInterruptedError("Crash"); } })).rejects.toThrow("Crash");
      await client.historyCompact(id!, { force: true });
      await expect(client.itemTransactions.abandon(batch.transactionId, { reason: "Cancel" })).rejects.toMatchObject({ context: { code: "transaction_partial_mutation" } });
      expect((await client.get(id!)).item).toMatchObject({ status: "blocked" });
    });
  });

  it("abandons a handoff that never ran, and keeps what a peer changed since (pm-hwqp51)", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Never handed over");
      await client.claim(id!, { author } as never);
      const batch = { pmRoot: pmPath, author, transactionId: "never-ran", mutations: [{ op: "release", id: id!, options: { handoff: "blocked", message: "Review" } }] satisfies BulkItemMutation[] };
      await start(pmPath, batch);
      await client.update(id!, { title: "Renamed", force: true } as never);
      await expect(client.itemTransactions.abandon(batch.transactionId, { reason: "Cancel" })).resolves.toBeDefined();
      expect((await client.get(id!)).item).toMatchObject({ title: "Renamed", status: "open", assignee: author });
    });
  });

  it("refuses a handoff of a close that releases, whether the batch ran through or stopped after the closure", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids } = await seed(pmPath, false, "Ran through", "Stopped");
      for (const [index, id] of ids.entries()) {
        await client.claim(id, { author } as never);
        const batch = { pmRoot: pmPath, author, transactionId: `handoff-${index}`, mutations: [{ op: "close" as const, id, reason: "Done", options: { releaseAssignment: true, handoff: "blocked", message: "Over to you" } }] };
        if (index === 1) {
          const marker = await start(pmPath, batch);
          await withTransactionStepMutation({ pmRoot: pmPath, itemId: id, marker }, () => client.close(id, "Done", { message: marker, author } as never));
        }
        await expect(commitItemMutations(batch)).rejects.toThrow();
        expect((await client.get(id)).item).toMatchObject({ status: "open", assignee: author });
      }
    });
  });

  it.each(twice)("resumes a $name whose item had a field that the schema no longer declares", async ({ row, first, status }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Field removed");
      const settings = await readSettings(pmPath);
      await writeSettings(pmPath, { ...settings, schema: { ...settings.schema, unknown_field_policy: "reject" } });
      await runSchemaAddField("custom_team", { type: "string", commands: ["update"] } as never, { path: pmPath });
      await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", customTeam: "Red", author } as never);
      expect((await client.get(id!)).item).toMatchObject({ custom_team: "Red" });
      const batch = { pmRoot: pmPath, author, transactionId: "field-removed", mutations: [row(id!)] };
      const marker = await start(pmPath, batch);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: id!, marker }, () => first(client, id!, marker));
      await client.update(id!, { unset: ["custom_team"], author } as never);
      await runSchemaRemoveField("custom_team", {} as never, { path: pmPath });
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed" });
      const { item } = await client.get(id!);
      expect(item).toMatchObject({ status });
      expect(item).not.toHaveProperty("assignee");
    });
  });

  it("keeps the claim a nested write of the row makes after its first write", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Nested");
      await client.update(id!, { status: "in_progress", author } as never);
      nested.releasing = async () => {
        nested.releasing = undefined;
        await client.claim(id!, { author: "next-holder", force: true } as never);
      };
      await commitItemMutations({ pmRoot: pmPath, author, transactionId: "nested", mutations: [{ op: "release", id: id!, options: { pause: true, force: true } }] });
      expect((await client.get(id!)).item).toMatchObject({ status: "open", assignee: "next-holder" });
    });
  });

  it("sees the closure of a row whose item was taken when a later row compares keys", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Taken");
      await client.update(id!, { status: "in_progress", author } as never);
      peer.releasing = async () => {
        peer.releasing = undefined;
        await client.claim(id!, { author: "next-holder", force: true } as never);
      };
      const created = (title: string, status: string) => ({ op: "create", id: `pm-${title}`, options: { title, type: "Task", status, ...(status === "closed" ? { closeReason: "Done" } : {}) }, unique: { key: "status", value: status } }) as unknown as BulkItemMutation;
      const batch = { pmRoot: pmPath, author, transactionId: "keys", mutations: [created("first", "blocked"), { ...twice[1]!.row(id!), options: { releaseAssignment: true, force: true } } as BulkItemMutation, created("second", "closed")] };
      const outcome = await commitItemMutations(batch).then(({ results }) => Object.values(results).map((row) => (row as { id: string }).id), (error: Error) => error.message);
      expect(outcome).not.toContain("pm-second");
      await expect(client.get("pm-second")).rejects.toMatchObject({ exitCode: 3 });
    });
  });

  it.each(twice)("finishes a $name whose claim another writer releases before the row does", async ({ row, first, status }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Released first");
      await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      const batch = { pmRoot: pmPath, author, transactionId: "released", mutations: [row(id!)] };
      const marker = await start(pmPath, batch);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: id!, marker }, () => first(client, id!, marker));
      peer.releasing = async () => {
        peer.releasing = undefined;
        await client.release(id!, { author: "peer", force: true } as never);
      };
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed" });
      const { item } = await client.get(id!);
      expect(item).toMatchObject({ status });
      expect(item).not.toHaveProperty("assignee");
    });
  });

  it("reports a refused release of a half written row and undoes the row", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Refused");
      await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      const batch = { pmRoot: pmPath, author, transactionId: "refused", mutations: [twice[0]!.row(id!)] };
      const marker = await start(pmPath, batch);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: id!, marker }, () => twice[0]!.first(client, id!, marker));
      await runWorkflowPolicyAction("policy-put", "release-stop", { definition: { id: "release-stop", description: "Reviewed releases.", effect: "refuse", subject: { operations: ["release"] }, rule: { kind: "authors", authors: ["reviewer"] } } } as never, { path: pmPath });
      await runWorkflowPolicyAction("policy-mode", "refuse", {}, { path: pmPath });
      await expect(commitItemMutations(batch)).rejects.toThrow(/release-stop/u);
      expect((await client.get(id!)).item).toMatchObject({ status: "in_progress", assignee: author });
    });
  });

  it("keeps the status another writer gave a paused item before the missing release ran", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Moved on");
      await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      const batch = { pmRoot: pmPath, author, transactionId: "moved-on", mutations: [twice[0]!.row(id!)] };
      const marker = await start(pmPath, batch);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: id!, marker }, () => twice[0]!.first(client, id!, marker));
      await client.update(id!, { status: "blocked", author: "peer", force: true } as never);
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed", recovered: true });
      const { item } = await client.get(id!);
      expect(item).toMatchObject({ status: "blocked" });
      expect(item).not.toHaveProperty("assignee");
    });
  });

  /** Ways another writer becomes the holder of an item. */
  const takeover: Array<[string, (client: PmClient, id: string) => Promise<unknown>]> = [
    ["claim", (client, id) => client.claim(id, { author: "next-holder", force: true } as never)],
    ["update", (client, id) => client.update(id, { assignee: "next-holder", author: "next-holder", force: true } as never)],
  ];
  it.each(twice.flatMap((kind) => takeover.map(([by, take]) => ({ ...kind, by, take }))))("takes a $name for done once another holder took its item by $by after the first write", async ({ row, first, status, take }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Taken over");
      await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      const batch = { pmRoot: pmPath, author, transactionId: "taken", mutations: [row(id!)] };
      const marker = await start(pmPath, batch);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: id!, marker }, () => first(client, id!, marker));
      await take(client, id!);
      const written = await historyOf(pmPath, id!);
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed", recovered: true });
      expect((await client.get(id!)).item).toMatchObject({ status, assignee: "next-holder" });
      expect(await historyOf(pmPath, id!)).toEqual(written);
    });
  });

  it.each(twice.flatMap((kind) => ["before the batch", "right before the row writes"].map((moment) => ({ ...kind, moment }))))("refuses a $name before its first write when the file of its item records another id: $moment", async ({ row, moment }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id, other] } = await seed(pmPath, false, "Misnamed", "Bystander");
      for (const claimed of [id!, other!]) await client.claim(claimed, { author } as never);
      const file = path.join(pmPath, "tasks", `${id}.toon`);
      const misname = async (): Promise<void> => {
        peer.writing = undefined;
        await writeFile(file, (await readFile(file, "utf8")).replace(`id: ${id}`, `id: ${other}`));
      };
      if (moment === "before the batch") await misname();
      else peer.writing = misname;
      const before = [await historyOf(pmPath, id!), await historyOf(pmPath, other!)];
      await expect(commitItemMutations({ pmRoot: pmPath, author, transactionId: "misnamed", mutations: [row(id!)] })).rejects.toThrow(`stored as ${id} records the id ${other}`);
      expect([await historyOf(pmPath, id!), await historyOf(pmPath, other!)]).toEqual(before);
      expect((await client.get(other!)).item).toMatchObject({ assignee: author });
    });
  });

  it("refuses a pause that has nothing to write before its release when the file of its item records another id", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id, other] } = await seed(pmPath, false, "Ended", "Bystander");
      const workflows = path.join(pmPath, "schema", "workflows.json");
      const stored = JSON.parse(await readFile(workflows, "utf8")) as { workflow: object };
      await writeFile(workflows, JSON.stringify({ ...stored, workflow: { ...stored.workflow, open_status: "closed" } }));
      await client.close(id!, "Done", { author } as never);
      for (const claimed of [id!, other!]) await client.claim(claimed, { author, force: true } as never);
      const file = path.join(pmPath, "tasks", `${id}.toon`);
      await writeFile(file, (await readFile(file, "utf8")).replace(`id: ${id}`, `id: ${other}`));
      await expect(commitItemMutations({ pmRoot: pmPath, author, transactionId: "ended", mutations: [twice[0]!.row(id!)] })).rejects.toThrow(`stored as ${id} records the id ${other}`);
      expect((await client.get(other!)).item).toMatchObject({ assignee: author });
    });
  });

  it("releases the claim whose principal another writer only named after the first write of a pause", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Principal named");
      const [{ row, first, status }] = twice as [typeof twice[number]];
      await client.update(id!, { assignee: author, status: "in_progress", author } as never);
      expect((await client.get(id!)).item).not.toHaveProperty("claim_principal");
      const batch = { pmRoot: pmPath, author, transactionId: "named", mutations: [row(id!)] };
      const marker = await start(pmPath, batch);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: id!, marker }, () => first(client, id!, marker));
      await mutateItemWithHistoryContext({
        pmRoot: pmPath, settings: await readSettings(pmPath), id: id!, op: "update", author,
        mutate: ({ metadata }) => {
          metadata.claim_principal = author;
          return { changedFields: ["claim_principal"] };
        },
      });
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed" });
      const { item } = await client.get(id!);
      expect(item).toMatchObject({ status });
      expect(item).not.toHaveProperty("assignee");
    });
  });

  it.each(twice)("finishes a $name whose release another holder prevented, also when that one gives the item back at once", async ({ row, status }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Given back");
      await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      peer.releasing = async () => {
        peer.releasing = undefined;
        await client.claim(id!, { author: "bob", force: true } as never);
        // The next read of the history without the item lock comes after the refusal.
        peer.reading = async () => {
          if ((await readdir(path.join(pmPath, "locks"))).some((name) => name.startsWith(id!))) return;
          peer.reading = undefined;
          await client.release(id!, { author: "bob" } as never);
        };
      };
      await expect(commitItemMutations({ pmRoot: pmPath, author, transactionId: "given-back", mutations: [row(id!)] })).resolves.toMatchObject({ status: "committed" });
      expect(peer.reading).toBeUndefined();
      const { item } = await client.get(id!);
      expect(item).toMatchObject({ status });
      expect(item).not.toHaveProperty("assignee");
    });
  });

  it.each(twice)("commits a $name that names its item in capitals, also where file names ignore case", async ({ row, status }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "In capitals");
      await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      const { results } = await commitItemMutations({ pmRoot: pmPath, author, transactionId: "in-capitals", mutations: [row(id!.toUpperCase())] });
      expect(Object.values(results)).toEqual([expect.objectContaining({ id })]);
      const { item } = await client.get(id!);
      expect(item).toMatchObject({ id, status });
      expect(item).not.toHaveProperty("assignee");
    });
  });

  it.each(twice)("leaves a $name done that ended for another holder, also when the first one claims the item again", async ({ row, status }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id, next] } = await seed(pmPath, false, "Ended for another", "Next row");
      await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      const batch = { pmRoot: pmPath, author, transactionId: "ended-for-another", mutations: [row(id!), { op: "update", id: next!, options: { title: "Written" } }] satisfies BulkItemMutation[] };
      peer.releasing = async () => {
        peer.releasing = undefined;
        await client.claim(id!, { author: "bob", force: true } as never);
      };
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === "step_recorded") throw new WorkspaceTransactionInterruptedError("Crash"); } })).rejects.toThrow("Crash");
      expect((await client.get(id!)).item).toMatchObject({ status, assignee: "bob" });
      await client.release(id!, { author: "bob" } as never);
      await client.claim(id!, { author, force: true } as never);
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed", recovered: true });
      expect((await client.get(id!)).item).toMatchObject({ status, assignee: author });
      expect((await client.get(next!)).item).toMatchObject({ title: "Written" });
    });
  });

  it("releases the claim of the holder a pause left, also when that holder claimed the item again since", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Claimed again");
      const [{ row, first, status }] = twice as [typeof twice[number]];
      await client.claim(id!, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      const batch = { pmRoot: pmPath, author, transactionId: "again", mutations: [row(id!)] };
      const marker = await start(pmPath, batch);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: id!, marker }, () => first(client, id!, marker));
      await client.release(id!, { author } as never);
      await client.claim(id!, { author } as never);
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed" });
      const { item } = await client.get(id!);
      expect(item).toMatchObject({ status });
      expect(item).not.toHaveProperty("assignee");
    });
  });

  it("finishes a pause on its item when the file of the item records another id by then", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id, other] } = await seed(pmPath, false, "Renamed", "Bystander");
      for (const claimed of [id!, other!]) await client.claim(claimed, { author } as never);
      await client.update(id!, { status: "in_progress", author } as never);
      const batch = { pmRoot: pmPath, author, transactionId: "renamed", mutations: [twice[0]!.row(id!)] };
      const marker = await start(pmPath, batch);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: id!, marker }, () => twice[0]!.first(client, id!, marker));
      const file = path.join(pmPath, "tasks", `${id}.toon`);
      await writeFile(file, (await readFile(file, "utf8")).replace(`id: ${id}`, `id: ${other}`));
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed" });
      expect(await readFile(file, "utf8")).not.toContain("assignee:");
      expect(await readFile(path.join(pmPath, "tasks", `${other}.toon`), "utf8")).toContain(`assignee: ${author}`);
    });
  });

  it("does not store the marker of its step as the reason where a pause closes the item", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, true, "Ends paused");
      await client.update(id!, { status: "in_progress", author } as never);
      const workflows = path.join(pmPath, "schema", "workflows.json");
      const stored = JSON.parse(await readFile(workflows, "utf8")) as { workflow: object };
      await writeFile(workflows, JSON.stringify({ ...stored, workflow: { ...stored.workflow, open_status: "closed" } }));
      const pause = (transactionId: string, options: object) => commitItemMutations({ pmRoot: pmPath, author, transactionId, mutations: [{ op: "release", id: id!, options: { pause: true, ...options } }] });
      await expect(pause("no-reason", {})).rejects.toMatchObject(refusal);
      expect((await client.get(id!)).item).toMatchObject({ status: "in_progress" });
      const parked = { op: "release", id: id!, options: { pause: true, message: "Parked" } } as const;
      // A row that repeats the closure of the pause gives no reason, as outside a batch.
      await commitItemMutations({ pmRoot: pmPath, author, transactionId: "reason", mutations: [parked, { op: "update", id: id!, options: { status: "closed" } }] });
      expect((await client.get(id!)).item).toMatchObject({ status: "closed", close_reason: "Parked" });
    });
  });

  it("names the step of a row whose item was gone for a moment", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, false, "Moved");
      const file = path.join(pmPath, "tasks", `${id}.toon`);
      const stored = await readFile(file);
      peer.started = async () => { await rm(file); };
      peer.writing = async () => { await writeFile(file, stored); };
      const batch = { pmRoot: pmPath, author, transactionId: "moved", mutations: [{ op: "update", id: id!.replace("pm-", ""), options: { comment: ["Once"] } }] satisfies BulkItemMutation[] };
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash"); } })).rejects.toThrow("Crash");
      peer.started = peer.writing = undefined;
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed", recovered: true });
      expect((await client.get(id!, { full: true })).item).toMatchObject({ comments: [expect.objectContaining({ text: "Once" })] });
      expect((await historyOf(pmPath, id!)).map(({ op }) => op)).toEqual(["create", "update"]);
    });
  });

  it("resumes a closing row whose item a peer deleted and restored after the row started (pm-dnmyau)", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, id } = await seedRenamedPrefix(pmPath);
      const file = path.join(pmPath, "tasks", `${id}.toon`);
      const stored = await readFile(file);
      peer.started = async () => { peer.started = undefined; await rm(file); };
      peer.writing = async () => { await writeFile(file, stored); };
      const batch = { pmRoot: pmPath, author, transactionId: "restored", mutations: [{ op: "update", id, options: { status: "closed", comment: ["Once"] } }] satisfies BulkItemMutation[] };
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash"); } })).rejects.toThrow("Crash");
      peer.started = peer.writing = undefined;
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed", recovered: true });
      expect((await client.get(id, { full: true })).item).toMatchObject({ id, status: "closed", comments: [expect.objectContaining({ text: "Once" })] });
    });
  });

  /** Rows that change a claimed item, with the state each leaves. */
  const reached: Array<[string, (id: string) => BulkItemMutation, object]> = [
    ["close", (id) => ({ op: "close", id, reason: "Done" }), { status: "closed" }],
    ["update", (id) => ({ op: "update", id, options: { title: "Renamed" } }), { title: "Renamed" }],
    ["release", (id) => ({ op: "release", id }), { status: "open" }],
    ["finalize", (id) => ({ op: "finalize", id, set: { title: "Renamed" } }), { title: "Renamed" }],
  ];
  it.skipIf(ignoresCase).each(reached)("keeps the %s row on its item when a peer creates one that its id reaches first (pm-dnmyau)", async (op, row, after) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, id, operand, occupant } = await seedRenamedPrefix(pmPath);
      await client.claim(id, { author } as never);
      const { item: before } = await client.get(id);
      const occupy = async () => {
        await client.create({ id: occupant, title: "Occupant", type: "Task" } as never);
        await client.update(occupant, { status: "canceled" } as never);
        expect((await client.get(operand)).item.id).toBe(occupant);
      };
      const batch = { pmRoot: pmPath, author, transactionId: "occupied", mutations: [row(operand)] };
      peer.started = async () => { peer.started = undefined; await occupy(); };
      let applied: Record<string, unknown> = {};
      await expect(commitItemMutations({ ...batch, onTransition: async ({ transition }) => {
        if (transition !== "committing") return;
        applied = (await client.get(id)).item;
        throw new Error("Abort");
      } })).rejects.toThrow("Abort");
      expect(applied).toMatchObject({ id, ...after });
      if (op === "release") expect(applied).not.toHaveProperty("assignee");
      const { item } = await client.get(id);
      expect(item).toMatchObject({ title: before.title, status: before.status, assignee: author });
      expect((await client.get(occupant)).item).toMatchObject({ title: "Occupant", status: "canceled" });
      expect((await historyOf(pmPath, occupant)).map(({ op }) => op)).toEqual(["create", "update"]);
    });
  });

  it.each(reached)("recovers the %s row that stopped after its write, whatever its id reaches by then (pm-dnmyau)", async (_op, row) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, id, operand, occupant } = await seedRenamedPrefix(pmPath);
      await client.claim(id, { author } as never);
      const batch = { pmRoot: pmPath, author, transactionId: "stopped", mutations: [row(operand)] };
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash"); } })).rejects.toThrow("Crash");
      await client.create({ id: occupant, title: "Occupant", type: "Task" } as never);
      const written = await historyOf(pmPath, id);
      const { results } = await commitItemMutations(batch);
      expect(Object.values(results)).toEqual([expect.objectContaining({ id })]);
      expect(await historyOf(pmPath, id)).toEqual(written);
      expect((await historyOf(pmPath, occupant)).map(({ op }) => op)).toEqual(["create"]);
    });
  });

  it.skipIf(ignoresCase).each(reached)("does not repeat the %s row an earlier version wrote on the item its id reaches by then", async (_op, row) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, id, operand, occupant } = await seedRenamedPrefix(pmPath);
      const batch = { pmRoot: pmPath, author, transactionId: "earlier", mutations: [row(operand)] };
      await client.claim(id, { author } as never);
      const marker = await start(pmPath, batch);
      await client.create({ id: occupant, title: "Occupant", type: "Task" } as never);
      // Versions up to 2026.12.26 looked the id up again for the write, and named the step in its message.
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: occupant, marker }, () => client.update(occupant, { title: "Written", message: marker, author } as never));
      const written = [await historyOf(pmPath, id), await historyOf(pmPath, occupant)];
      const { results } = await commitItemMutations(batch);
      expect(Object.values(results)).toEqual([expect.objectContaining({ id: occupant })]);
      expect([await historyOf(pmPath, id), await historyOf(pmPath, occupant)]).toEqual(written);
    });
  });

  it.skipIf(ignoresCase)("refuses to call a row undone that an earlier version wrote on the item its id reaches by then", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, operand, occupant } = await seedRenamedPrefix(pmPath);
      const batch = { pmRoot: pmPath, author, transactionId: "earlier-undone", mutations: [{ op: "update", id: operand, options: { title: "Renamed" } }] satisfies BulkItemMutation[] };
      const marker = await start(pmPath, batch);
      await client.create({ id: occupant, title: "Occupant", type: "Task" } as never);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: occupant, marker }, () => client.update(occupant, { title: "Written", message: marker, author } as never));
      // Nothing recorded the state of that item before the write.
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === "committing") throw new Error("Abort"); } })).rejects.toThrow(`cannot safely compensate incomplete step`);
      expect((await readItemTransaction(pmPath, batch.transactionId))?.journal.status).toBe("compensating");
      expect((await client.get(occupant)).item).toMatchObject({ title: "Written" });
    });
  });

  it.skipIf(ignoresCase)("previews the item an earlier version wrote for a row that finished", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, operand, occupant } = await seedRenamedPrefix(pmPath);
      const batch = { pmRoot: pmPath, author, transactionId: "finished", mutations: [{ op: "update", id: operand, options: { title: "Written" } }] satisfies BulkItemMutation[] };
      const marker = await start(pmPath, batch);
      await client.create({ id: occupant, title: "Occupant", type: "Task" } as never);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: occupant, marker }, () => client.update(occupant, { title: "Written", message: marker, author } as never));
      // Stop once the journal holds the result of the row, which names the item, beside the receipt that names the other.
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === "committing") throw new WorkspaceTransactionInterruptedError("Crash"); } })).rejects.toThrow("Crash");
      expect((await previewItemMutations(batch)).records).toEqual([expect.objectContaining({ id: occupant, execution: "adopted", item: expect.objectContaining({ title: "Written" }) })]);
    });
  });

  it.skipIf(ignoresCase)("takes a closure an earlier version stored on the item its id reaches by then for done, without the release", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, id, operand, occupant } = await seedRenamedPrefix(pmPath);
      const batch = { pmRoot: pmPath, author, transactionId: "half-closed", mutations: [{ op: "close", id: operand, reason: "Done", options: { releaseAssignment: true } }] satisfies BulkItemMutation[] };
      const marker = await start(pmPath, batch);
      await client.create({ id: occupant, title: "Occupant", type: "Task" } as never);
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: occupant, marker }, () => client.close(occupant, "Done", { message: marker, author } as never));
      const written = [await historyOf(pmPath, id), await historyOf(pmPath, occupant)];
      const { results } = await commitItemMutations(batch);
      expect(Object.values(results)).toEqual([expect.objectContaining({ id: occupant, op: "close" })]);
      expect([await historyOf(pmPath, id), await historyOf(pmPath, occupant)]).toEqual(written);
    });
  });

  it("refuses a row that also releases when its item is gone before the write", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { ids: [id] } = await seed(pmPath, false, "Gone");
      peer.started = async () => { await rm(path.join(pmPath, "tasks", `${id}.toon`)); };
      await expect(commitItemMutations({ pmRoot: pmPath, author, transactionId: "gone", mutations: [{ op: "close", id: id!, reason: "Done", options: { releaseAssignment: true } }] })).rejects.toMatchObject({ exitCode: 3 });
      expect((await historyOf(pmPath, id!)).map(({ op }) => op)).toEqual(["create"]);
    });
  });

  it.each(["step_applied", "started"])("previews the item an interrupted row acts on, not one its id reaches by then: %s", async (stop) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, id, operand, occupant } = await seedRenamedPrefix(pmPath);
      const batch = { pmRoot: pmPath, author, transactionId: "previewed", mutations: [{ op: "update", id: operand, options: { title: "Renamed" } }] satisfies BulkItemMutation[] };
      if (stop === "started") await start(pmPath, batch);
      else await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === stop) throw new WorkspaceTransactionInterruptedError("Crash"); } })).rejects.toThrow("Crash");
      await client.create({ id: occupant, title: "Occupant", type: "Task" } as never);
      const { records } = await previewItemMutations(batch);
      expect(records).toEqual([expect.objectContaining({ id, execution: stop === "started" ? "applied" : "adopted", item: expect.objectContaining({ id, title: "Renamed" }) })]);
      expect(Object.values((await commitItemMutations(batch)).results)).toEqual([expect.objectContaining({ id })]);
    });
  });

  it.each([undefined, "started", "step_applied", "committing"])("previews the stored item of a row whose file records another id: %s", async (stop) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { ids: [id, other] } = await seed(pmPath, false, "Misnamed", "Bystander");
      const file = path.join(pmPath, "tasks", `${id}.toon`);
      await writeFile(file, (await readFile(file, "utf8")).replace(`id: ${id}`, `id: ${other}`));
      const batch = { pmRoot: pmPath, author, transactionId: "misnamed", mutations: [{ op: "update", id: id!, options: { title: "Renamed" } }] satisfies BulkItemMutation[] };
      if (stop === "started") await start(pmPath, batch);
      else if (stop !== undefined) await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === stop) throw new WorkspaceTransactionInterruptedError("Crash"); } })).rejects.toThrow("Crash");
      expect((await previewItemMutations(batch)).records).toEqual([expect.objectContaining({ item: expect.objectContaining({ title: "Renamed" }) })]);
    });
  });

  it("starts a row again on the item it recorded, and refuses it when that item is gone", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, id, operand, occupant } = await seedRenamedPrefix(pmPath);
      const batch = { pmRoot: pmPath, author, transactionId: "again", mutations: [{ op: "update", id: operand, options: { title: "Renamed" } }] satisfies BulkItemMutation[] };
      peer.started = async () => { throw new WorkspaceTransactionInterruptedError("Crash"); };
      await expect(commitItemMutations(batch)).rejects.toThrow("Crash");
      peer.started = undefined;
      await client.create({ id: occupant, title: "Occupant", type: "Task" } as never);
      await client.delete(id, { force: true } as never);
      await expect(commitItemMutations(batch)).rejects.toMatchObject({ exitCode: 3 });
      expect((await client.get(occupant)).item).toMatchObject({ title: "Occupant" });
    });
  });

  it("does not take a row's own closure for a rollback because of its message", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const batch = { pmRoot: pmPath, author, transactionId: "some", mutations: [
        { op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } },
        { op: "update", id: "alpha", options: { status: "closed", message: "Compensated: interrupted bulk transaction some" } },
      ] satisfies BulkItemMutation[] };
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === "committing") throw new WorkspaceTransactionInterruptedError("Crash"); } })).rejects.toThrow("Crash");
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed", recovered: true });
    });
  });

  it("reads the options of a row by the author of the batch", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, true, "First");
      await writeFile(path.join(pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "moved_by", metadata_key: "status", type: "string", cli_flag: "moved-by", cli_aliases: ["author"], commands: ["update"] }] }));
      const row: BulkItemMutation = { op: "update", id: id!, options: { title: "Renamed", author: "closed" } as never };
      await expect(commitItemMutations({ pmRoot: pmPath, author: "open", transactionId: "by-open", mutations: [row] })).resolves.toMatchObject({ status: "committed" });
      expect((await client.get(id!)).item).toMatchObject({ title: "Renamed", status: "open" });
      // The revision guard of a row is no option of its update, also where a field answers to its name.
      await writeFile(path.join(pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "moved_by", metadata_key: "status", type: "string", cli_flag: "moved-by", cli_aliases: ["expect-hash"], commands: ["update"] }] }));
      const guarded: BulkItemMutation = { op: "update", id: id!, options: { status: "closed", closeReason: "Delivered", expectHash: (await readItemRevision(id!, { pmRoot: pmPath })).item_hash } as never };
      await expect(commitItemMutations({ pmRoot: pmPath, author, transactionId: "guarded", mutations: [guarded] })).resolves.toMatchObject({ status: "committed" });
      // A flag the row does not give has no value that a field could take for its own.
      await writeFile(path.join(pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "moved_by", metadata_key: "status", type: "string", cli_flag: "moved-by", cli_aliases: ["force"], commands: ["update"] }] }));
      const flagged = (await client.create({ title: "Flagged", type: "Task" } as never)).item.id;
      await expect(commitItemMutations({ pmRoot: pmPath, author, transactionId: "flagged", mutations: [{ op: "update", id: flagged, options: { status: "closed", closeReason: "Delivered" } }] })).resolves.toMatchObject({ status: "committed" });
    });
  });

  it("leaves a row to its own write when an earlier row creates an item its id can reach first", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      // The workspace got another prefix after the item was stored.
      const settings = { ...await readSettings(pmPath), id_prefix: "task-" };
      const created: BulkItemMutation = { op: "create", id: "task-pm-alpha", options: { title: "Shadow", type: "Task" } };
      const judge = (id: string, ...before: BulkItemMutation[]) => assertPlannedCloseReasons([...before, { op: "update", id, options: { status: "closed" } }], { settings, author }, {
        locate: (raw) => Promise.resolve(raw.trim().replace("#", "").toLowerCase() !== "pm-alpha" ? undefined : { storageId: "pm-alpha", file: "stored", readState: () => Promise.resolve({ status: "open" }) }),
      }, (_mutation, _index, run) => run());
      await expect(judge("PM-ALPHA", created)).resolves.toBeUndefined();
      const refused = { context: { code: "close_reason_required", examples: expect.arrayContaining([expect.stringContaining("pm update")]) } };
      // The stored id reaches its item before any other, and only an item that the id also names can take its place.
      await expect(judge("pm-alpha", created)).rejects.toMatchObject(refused);
      await expect(judge(" #pm-alpha", created)).rejects.toMatchObject(refused);
      await expect(judge("PM-ALPHA")).rejects.toMatchObject(refused);
      await expect(judge("PM-ALPHA", { ...created, id: "beta" })).rejects.toMatchObject(refused);
      // A create named like the stored item creates another one, with the prefix.
      await expect(judge("pm-alpha", { ...created, id: "pm-alpha" })).rejects.toMatchObject(refused);
    });
  });

  it("reports a missing target as missing, not as closed without a reason", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await seed(pmPath, true);
      await expect(commitItemMutations({ pmRoot: pmPath, author, transactionId: "missing", mutations: [{ op: "update", id: "pm-missing", options: { status: "closed" } }] })).rejects.toMatchObject({ exitCode: 3 });
    });
  });

  it("lets the steps of a batch that has begun judge its rows, so that a refusal undoes it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [first, second] } = await seed(pmPath, true, "First", "Second");
      await client.close(second!, "Delivered");
      const batch = { pmRoot: pmPath, author, transactionId: "begun", mutations: [
        { op: "update", id: first!, options: { description: "Written first" } },
        { op: "update", id: second!, options: { status: "closed" } },
      ] as BulkItemMutation[] };
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition, stepId }) => {
        if (transition === "step_recorded" && stepId?.startsWith("1-") === true) throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      await client.update(second!, { status: "open" });
      await expect(commitItemMutations(batch)).rejects.toMatchObject(refusal);
      expect((await readItemTransaction(pmPath, "begun"))?.journal.status).toBe("compensated");
      expect((await client.get(first!)).item.description).not.toBe("Written first");
    });
  });

  it("accepts a reason, a message, or an item that is closed already", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [reasoned, told] } = await seed(pmPath, true, "Reasoned", "Told");
      const close = async (transactionId: string, id: string, options: Record<string, unknown>) => {
        await commitItemMutations({ pmRoot: pmPath, author, transactionId, mutations: [{ op: "update", id, options: { status: "closed", ...options } }] });
        return (await client.get(id)).item.close_reason;
      };
      expect(await close("reasoned", reasoned!, { closeReason: "Delivered" })).toBe("Delivered");
      expect(await close("told", told!, { message: "Shipped with the release" })).toBe("Shipped with the release");
      expect(await close("repeated", reasoned!, {})).toBe("Delivered");
    });
  });

  it("never takes the row of another transaction for its own when that row repeats its marker", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, true, "Shared");
      const crash = ({ transition }: { transition: string }) => { if (transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash"); };
      const first = { pmRoot: pmPath, author, transactionId: "first", mutations: [{ op: "update", id: id!, options: { title: "By first" } }] as BulkItemMutation[] };
      await expect(commitItemMutations({ ...first, onTransition: crash })).rejects.toThrow("Crash");
      const marker = (await historyOf(pmPath, id!)).at(-1)!.message!;
      await commitItemMutations({ ...first, transactionId: "second", mutations: [{ op: "update", id: id!, options: { title: "By second", message: marker } }] });
      expect((await historyOf(pmPath, id!)).at(-1)).toMatchObject({ message: marker, context: { item_transaction_step: expect.stringContaining("second") } });
      const abort = commitItemMutations({ ...first, onTransition: ({ transition }) => { if (transition === "committing") throw new Error("Abort"); } });
      await expect(abort).rejects.toBeInstanceOf(AggregateError);
      expect((await client.get(id!)).item.title).toBe("By second");
    });
  });

  it("takes a completed row for done although a later entry names its step, and runs a rolled back one again", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, true, "Seeded");
      const batch = { pmRoot: pmPath, author, transactionId: "again", mutations: [{ op: "update", id: id!, options: { title: "By the batch" } }] as BulkItemMutation[] };
      const title = async () => (await client.get(id!)).item.title;
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === "committing") throw new Error("Abort"); } })).rejects.toThrow("Abort");
      expect(await title()).toBe("Seeded");
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash"); } })).rejects.toThrow("Crash");
      expect(await title()).toBe("By the batch");
      // An earlier release let what a hook wrote afterwards inherit the context of the step, without a message.
      const { item_transaction_step } = (await historyOf(pmPath, id!)).at(-1)!.context!;
      await mutateItemWithHistoryContext({ pmRoot: pmPath, settings: await readSettings(pmPath), id: id!, op: "update", author: "hook", historyContext: { item_transaction_step }, mutate: ({ metadata }) => { metadata.title = "By a hook"; return { changedFields: ["title"] }; } });
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed" });
      expect(await title()).toBe("By a hook");
    });
  });

  it("takes no message that only begins like the marker of a rollback for one", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, true, "Interrupted");
      const batch = { pmRoot: pmPath, author, transactionId: "quoted", mutations: [{ op: "update", id: id!, options: { title: "By the batch" } }] as BulkItemMutation[] };
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash"); } })).rejects.toThrow("Crash");
      const marker = (await historyOf(pmPath, id!)).at(-1)!.message!;
      expect(marker).toMatch(/ apply$/u);
      await client.update(id!, { title: "By a peer", message: `${marker.replace(/apply$/u, "compensate")} | note` });
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed" });
      expect((await client.get(id!)).item.title).toBe("By a peer");
    });
  });

  it.each(["resume", "roll back"])("recognizes a step by its context when an interrupted batch has to %s", async (outcome) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, ids: [id] } = await seed(pmPath, true, "Interrupted");
      const batch = { pmRoot: pmPath, author, transactionId: "interrupted", mutations: [
        { op: "update", id: id!, options: { status: "closed", message: "Shipped" } },
        { op: "create", id: "pm-later", options: { title: "Later", type: "Task", message: "Follow-up" } },
      ] as BulkItemMutation[] };
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition, stepId }) => {
        if (transition === "step_applied" && stepId?.startsWith("2-") === true) throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      const written = [(await historyOf(pmPath, id!)).length, (await historyOf(pmPath, "pm-later")).length];
      if (outcome === "resume") {
        await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed" });
        expect([(await historyOf(pmPath, id!)).length, (await historyOf(pmPath, "pm-later")).length]).toEqual(written);
        return;
      }
      await expect(commitItemMutations({ ...batch, onTransition: ({ transition }) => { if (transition === "committing") throw new Error("Abort"); } })).rejects.toThrow("Abort");
      const { item } = await client.get(id!);
      expect(item.status).toBe("open");
      expect(item).not.toHaveProperty("close_reason");
      expect((await readItemTransaction(pmPath, "interrupted"))?.journal.status).toBe("compensated");
    });
  });
});
