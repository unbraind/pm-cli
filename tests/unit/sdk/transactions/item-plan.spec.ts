import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  PmClient,
  WorkspaceTransactionInterruptedError,
  matchItemTransactionPlan,
  readItemTransaction,
  type BulkItemMutation,
  type WorkspaceTransactionTransitionContext,
} from "../../../../src/sdk/index.js";
import { readJournalFile, writeJournalFile } from "../../../helpers/transactionJournal.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const journalPath = (pmPath: string, id: string) => path.join(pmPath, "transactions", "sdk", `${id}.json`);
const interruptAt = (transition: string, stepPrefix?: string) => (event: WorkspaceTransactionTransitionContext) => {
  if (event.transition === transition && (stepPrefix === undefined || event.stepId?.startsWith(stepPrefix) === true)) throw new WorkspaceTransactionInterruptedError("Crash");
};

const fetched: BulkItemMutation[] = [
  { op: "create", id: "issue-1", options: { title: "First issue", type: "Task" } },
  { op: "create", id: "issue-2", options: { title: "Second issue", type: "Task" } },
  { op: "update", id: "issue-1", options: { description: "Linked to issue-2" } },
];

async function rewriteJournal(pmPath: string, id: string, edit: (journal: Record<string, unknown> & { recoveryData: Record<string, unknown> }) => void): Promise<void> {
  const journal = await readJournalFile<Parameters<typeof edit>[0]>(journalPath(pmPath, id));
  edit(journal);
  await writeJournalFile(journalPath(pmPath, id), journal);
}

describe("typed item-batch replay plan (GH-1828)", () => {
  it("exposes the recorded rows of a prepared journal and recovers their order for a reordered retry", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ transactionId: "fetch", createCompensation: "delete", createConflict: "refuse", mutations: fetched, onTransition: interruptAt("prepared") })).rejects.toThrow("Crash");
      const status = await client.itemTransactions.status("fetch");
      expect(status?.plan).toEqual({
        kind: "item-mutations",
        version: 1,
        createCompensation: "delete",
        createConflict: "refuse",
        idPrefix: "pm-",
        rows: fetched.map((mutation, index) => ({ index, stepId: status!.journal.stepIds[index], outcomeKey: `${index + 1}-${mutation.op}-${mutation.id}`, mutation, state: "pending" })),
      });
      const refetched = [fetched[1]!, fetched[2]!, fetched[0]!];
      // The recorded controls, so the refusal can only come from the row order.
      await expect(client.commitItemMutations({ transactionId: "fetch", createCompensation: "delete", createConflict: "refuse", mutations: refetched })).rejects.toMatchObject({ context: { code: "transaction_plan_mismatch" } });
      const match = await client.itemTransactions.match("fetch", refetched);
      expect(match).toEqual({ kind: "reordered", order: [2, 0, 1], mutations: [refetched[2], refetched[0], refetched[1]] });
      expect(match.kind !== "mismatch" && match.mutations[0]).toBe(refetched[2]);
      if (match.kind === "mismatch") throw new Error("expected a match");
      const committed = await client.commitItemMutations({ transactionId: "fetch", createCompensation: "delete", createConflict: "refuse", mutations: match.mutations });
      expect(committed).toMatchObject({ recovered: true, status: "committed" });
      expect((await client.get("issue-1")).item.description).toBe("Linked to issue-2");
      expect(matchItemTransactionPlan(await readItemTransaction(pmPath, "fetch"), fetched)).toMatchObject({ kind: "exact", order: [0, 1, 2] });
      expect((await client.itemTransactions.status("fetch"))?.plan?.rows.map((row) => row.state)).toEqual(["completed", "completed", "completed"]);
    });
  });

  it("keeps a journal readable without a plan when a retained row is nested too deeply to copy", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ transactionId: "deep", mutations: fetched, onTransition: interruptAt("prepared") })).rejects.toThrow("Crash");
      // Valid JSON that a structured clone refuses (RangeError) and that JSON.stringify cannot write on every Node
      // version: the nested text replaces a placeholder in the shallow journal, and the coordinator still parses it.
      await rewriteJournal(pmPath, "deep", (journal) => { (journal.recoveryData.mutations as Array<{ options: Record<string, unknown> }>)[0]!.options.title = "DEEP_TITLE"; });
      const nested = `${"[".repeat(6000)}"title"${"]".repeat(6000)}`;
      await writeFile(journalPath(pmPath, "deep"), (await readFile(journalPath(pmPath, "deep"), "utf8")).replace('"DEEP_TITLE"', nested));
      const status = await client.itemTransactions.status("deep");
      expect(status?.journal.status).toBe("applying");
      expect(status?.plan).toBeUndefined();
    });
  });

  it("matches in recorded order although a caller reordered the plan rows it received", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ transactionId: "sorted", mutations: fetched, onTransition: interruptAt("prepared") })).rejects.toThrow("Crash");
      const status = await readItemTransaction(pmPath, "sorted");
      // The caller reverses the returned rows, for example to display the newest first.
      status!.plan!.rows.reverse();
      expect(matchItemTransactionPlan(status, fetched)).toMatchObject({ kind: "exact", order: [0, 1, 2] });
      expect(matchItemTransactionPlan(status, [...fetched].reverse())).toMatchObject({ kind: "reordered", order: [2, 1, 0] });
    });
  });

  it("matches against the journal's step ids, not the plan rows a caller edited", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ transactionId: "edited-view", mutations: fetched, onTransition: interruptAt("prepared") })).rejects.toThrow("Crash");
      const status = await readItemTransaction(pmPath, "edited-view");
      // The caller edits the title of the first row in the plan it received.
      (status!.plan!.rows[0]!.mutation as { options: { title: string } }).options.title = "Edited title";
      const edited = fetched.map((mutation, index) => index === 0 ? { ...mutation, options: { ...mutation.options, title: "Edited title" } } as BulkItemMutation : mutation);
      expect(matchItemTransactionPlan(status, fetched)).toMatchObject({ kind: "exact", order: [0, 1, 2] });
      expect(matchItemTransactionPlan(status, edited)).toEqual({ kind: "mismatch", reason: "different_rows" });
    });
  });

  it("matches by the step ids a status was read with, whatever order a caller left them in", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ transactionId: "reordered-ids", mutations: fetched, onTransition: interruptAt("prepared") })).rejects.toThrow("Crash");
      const status = (await readItemTransaction(pmPath, "reordered-ids"))!;
      const recorded = [...status.journal.stepIds];
      // The caller sorts the returned step ids for display.
      (status.journal.stepIds as string[]).reverse();
      expect(matchItemTransactionPlan(status, fetched)).toMatchObject({ kind: "exact", order: [0, 1, 2] });
      expect(matchItemTransactionPlan(status, [...fetched].reverse())).toMatchObject({ kind: "reordered", order: [2, 1, 0] });
      // A status this SDK did not read is judged by the step ids it carries.
      expect(matchItemTransactionPlan({ ...status, journal: { ...status.journal, stepIds: recorded } }, fetched)).toMatchObject({ kind: "exact", order: [0, 1, 2] });
    });
  });

  it("names the journal, not the absent plan, when its recorded controls are unreadable", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.commitItemMutations({ transactionId: "unreadable-controls", mutations: fetched });
      await rewriteJournal(pmPath, "unreadable-controls", (journal) => { journal.recoveryData.createConflict = null; });
      expect((await readItemTransaction(pmPath, "unreadable-controls"))?.plan).toBeUndefined();
      await expect(client.commitItemMutations({ transactionId: "unreadable-controls", mutations: fetched })).rejects.toMatchObject({ context: {
        code: "transaction_plan_mismatch",
        details: { recorded: null },
        nextSteps: [expect.stringContaining(".journal.recoveryData (it has no typed plan) and restore a verified copy"), "Or commit the plan under a new transaction id."],
      } });
    });
  });

  it("offers no replacement transaction while a journal with unreadable controls is unfinished", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ transactionId: "unfinished-unreadable", createCompensation: "delete", mutations: fetched, onTransition: interruptAt("step_recorded") })).rejects.toThrow("Crash");
      await rewriteJournal(pmPath, "unfinished-unreadable", (journal) => { journal.recoveryData.createConflict = null; });
      // A replacement that adopted the rows' items could see them deleted when the repaired journal is abandoned.
      await expect(client.commitItemMutations({ transactionId: "unfinished-unreadable", mutations: fetched })).rejects.toMatchObject({ context: {
        code: "transaction_plan_mismatch",
        details: { recorded: null },
        nextSteps: [expect.stringContaining("restore a verified copy of the journal, and resume it or finish abandoning it before committing the plan under a new transaction id")],
      } });
    });
  });

  it("matches identical duplicate rows in either order", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "dup", title: "Duplicate target", type: "Task" });
      const rows: BulkItemMutation[] = [
        { op: "update", id: "dup", options: { description: "Same" } },
        { op: "update", id: "dup", options: { tags: "x" } },
        { op: "update", id: "dup", options: { description: "Same" } },
      ];
      await expect(client.commitItemMutations({ transactionId: "dup", mutations: rows, onTransition: interruptAt("prepared") })).rejects.toThrow("Crash");
      expect(await client.itemTransactions.match("dup", [rows[2]!, rows[0]!, rows[1]!])).toMatchObject({ kind: "reordered", order: [0, 2, 1] });
      expect(await client.itemTransactions.match("dup", [rows[1]!, rows[0]!, rows[0]!])).toMatchObject({ kind: "reordered", order: [1, 0, 2] });
    });
  });

  it("reports each row's journaled progress and every row pending after a rollback", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ transactionId: "progress", mutations: fetched, onTransition: interruptAt("step_applied", "2-") })).rejects.toThrow("Crash");
      expect((await client.itemTransactions.status("progress"))?.plan?.rows.map((row) => row.state)).toEqual(["completed", "started", "pending"]);
      const retired = await client.itemTransactions.abandon("progress", { reason: "Re-plan" });
      expect(retired.journal.status).toBe("abandoned");
      expect(retired.plan?.rows.map((row) => row.state)).toEqual(["pending", "pending", "pending"]);
      expect(retired.plan?.createConflict).toBe("adopt");
    });
  });

  it("names a mismatch for changed rows, a different row count, an unknown transaction and a journal without a typed plan", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ transactionId: "plan", mutations: fetched, onTransition: interruptAt("prepared") })).rejects.toThrow("Crash");
      const changed: BulkItemMutation[] = [fetched[0]!, fetched[1]!, { op: "update", id: "issue-1", options: { description: "Edited upstream" } }];
      expect(await client.itemTransactions.match("plan", changed)).toEqual({ kind: "mismatch", reason: "different_rows" });
      expect(await client.itemTransactions.match("plan", fetched.slice(0, 2))).toEqual({ kind: "mismatch", reason: "different_rows" });
      expect(await client.itemTransactions.match("unknown", fetched)).toEqual({ kind: "mismatch", reason: "no_plan" });
      // A refetch that returns no rows is a mismatch, not a usage error.
      expect(matchItemTransactionPlan(undefined, [])).toEqual({ kind: "mismatch", reason: "no_plan" });
      expect(await client.itemTransactions.match("plan", [])).toEqual({ kind: "mismatch", reason: "different_rows" });
      await rewriteJournal(pmPath, "plan", (journal) => { delete journal.recoveryData; });
      const legacy = await client.itemTransactions.status("plan");
      expect(legacy?.journal.status).toBe("applying");
      expect(legacy?.plan).toBeUndefined();
      expect(await client.itemTransactions.match("plan", fetched)).toEqual({ kind: "mismatch", reason: "no_plan" });
    });
  });

  it("withholds the plan for a retained create row without an options object", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const untyped = [{ op: "create", id: "bare" }] as unknown as BulkItemMutation[];
      await expect(client.commitItemMutations({ transactionId: "bare", mutations: untyped, onTransition: interruptAt("prepared") })).rejects.toThrow("Crash");
      const status = await client.itemTransactions.status("bare");
      expect(status?.journal.status).toBe("applying");
      expect(status?.plan).toBeUndefined();
    });
  });

  it("withholds the plan for a retained close row whose options are not an object", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      // A JavaScript caller can journal null options on a row whose options are optional.
      const rows = [fetched[0]!, { op: "close", id: "issue-1", reason: "Done", options: null }] as unknown as BulkItemMutation[];
      await expect(client.commitItemMutations({ transactionId: "null-options", mutations: rows, onTransition: interruptAt("prepared") })).rejects.toThrow("Crash");
      const status = await client.itemTransactions.status("null-options");
      expect(status?.journal.status).toBe("applying");
      expect(status?.plan).toBeUndefined();
    });
  });

  it.each<[string, (data: Record<string, unknown>) => void, "adopt" | undefined]>([
    ["a journal recorded before createConflict existed", (data) => { delete data.createConflict; }, "adopt"],
    ["a foreign plan kind", (data) => { data.kind = "vcs-merge-v1"; }, undefined],
    ["rows that are not an array", (data) => { data.mutations = {}; }, undefined],
    ["an unknown compensation policy", (data) => { data.createCompensation = "archive"; }, undefined],
    ["an unknown conflict policy", (data) => { data.createConflict = "merge"; }, undefined],
    ["an explicit null conflict policy", (data) => { data.createConflict = null; }, undefined],
    ["a journal recorded before idPrefix existed", (data) => { delete data.idPrefix; }, "adopt"],
    ["an id prefix that is not a string", (data) => { data.idPrefix = null; }, undefined],
    ["a row the batch validator refuses", (data) => { (data.mutations as Array<Record<string, unknown>>)[0]!.op = "erase"; }, undefined],
    ["rows that no longer reproduce the journaled step ids", (data) => { (data.mutations as Array<{ options: Record<string, unknown> }>)[1]!.options.title = "Tampered"; }, undefined],
    ["fewer rows than journaled steps", (data) => { (data.mutations as unknown[]).pop(); }, undefined],
  ])("reads %s", async (_name, edit, createConflict) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ transactionId: "edited", mutations: fetched, onTransition: interruptAt("prepared") })).rejects.toThrow("Crash");
      await rewriteJournal(pmPath, "edited", (journal) => edit(journal.recoveryData));
      const status = await client.itemTransactions.status("edited");
      // A plan that cannot be typed is withheld, never the journal that retains it.
      expect(status?.journal.status).toBe("applying");
      if (createConflict === undefined) expect(status?.plan).toBeUndefined();
      else expect(status?.plan?.createConflict).toBe(createConflict);
    });
  });
});

describe("compensation recovery reads the same recorded controls (GH-1828)", () => {
  it("abandons a journal recorded before createConflict existed under adopt and refuses an unknown or null recorded policy", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      for (const id of ["legacy", "unknown-policy", "null-policy"]) {
        await expect(client.commitItemMutations({ transactionId: id, createCompensation: "delete", mutations: [{ op: "create", id: `made-${id}`, options: { title: "Made", type: "Task" } }], onTransition: interruptAt("step_applied") })).rejects.toThrow("Crash");
      }
      await rewriteJournal(pmPath, "legacy", (journal) => { delete journal.recoveryData.createConflict; delete journal.recoveryData.idPrefix; });
      await rewriteJournal(pmPath, "unknown-policy", (journal) => { journal.recoveryData.createConflict = "merge"; });
      await rewriteJournal(pmPath, "null-policy", (journal) => { journal.recoveryData.createConflict = null; });
      expect((await client.itemTransactions.abandon("legacy", { reason: "Re-plan" })).journal.status).toBe("abandoned");
      await expect(client.get("made-legacy")).rejects.toMatchObject({ exitCode: 3 });
      await expect(client.itemTransactions.abandon("unknown-policy", { reason: "Re-plan" })).rejects.toMatchObject({ context: { code: "transaction_recovery_plan_missing" } });
      expect((await client.get("made-unknown-policy")).item.title).toBe("Made");
      await expect(client.itemTransactions.abandon("null-policy", { reason: "Re-plan" })).rejects.toMatchObject({ context: { code: "transaction_recovery_plan_missing" } });
    });
  });
});

describe("structured compensation attribution (GH-1828)", () => {
  it("attributes owned compensations without overrides and never an ordinary write under the same id", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "target", title: "Target", type: "Task" });
      await expect(client.commitItemMutations({ transactionId: "attributed", mutations: [
        { op: "update", id: "target", options: { title: "Forward" } },
        { op: "create", id: "made", options: { title: "Made", type: "Task" } },
      ], onTransition: (event) => { if (event.transition === "step_recorded" && event.stepId?.startsWith("2-") === true) throw new Error("Fault"); } })).rejects.toThrow("Fault");
      const read = async (id: string) => (await readFile(path.join(pmPath, "history", `${id}.jsonl`), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { op: string; context?: Record<string, unknown> });
      const restored = (await read("pm-target")).at(-1)!;
      expect(restored.op).toBe("restore");
      expect(restored.context?.transaction_compensation).toEqual({ transaction_id: "attributed", step_id: expect.stringMatching(/^1-update-target-/u), overridden: [] });
      expect((await read("pm-made")).at(-1)).toMatchObject({ op: "close", context: { transaction_compensation: { transaction_id: "attributed", step_id: expect.stringMatching(/^2-create-made-/u), overridden: [] } } });
      await client.reopen("made", "Reviewed", {});
      await client.delete("made", { force: true });
      expect((await read("pm-made")).at(-1)?.context?.transaction_compensation).toBeUndefined();
    });
  });
});
