import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PmClient, WorkspaceTransactionInterruptedError, type BulkItemMutation } from "../../../../src/sdk/index.js";
import { withTransactionStepMutation } from "../../../../src/core/checkpoint/mutation-context.js";
import { readSettings, writeSettings } from "../../../../src/core/store/settings.js";
import { runWorkflowPolicyAction } from "../../../../src/sdk/governance/workflow-policy.js";
import { readJournalFile } from "../../../helpers/transactionJournal.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

/** Runs before a history is read, before all items are read for a unique key, and after the start of a row was recorded. */
const disk: { reading?: (id: string) => void; scanning?: () => void; started?: (stepId: string) => void } = vi.hoisted(() => ({}));
vi.mock("../../../../src/core/store/item-store.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/core/store/item-store.js")>();
  return { ...original, listAllItemStorageLight: async (...args: Parameters<typeof original.listAllItemStorageLight>) => {
    disk.scanning?.();
    return original.listAllItemStorageLight(...args);
  } };
});
vi.mock("../../../../src/sdk/transactions/journal-store.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/sdk/transactions/journal-store.js")>();
  return { ...original, recordJournalStep: async (...args: Parameters<typeof original.recordJournalStep>) => {
    await original.recordJournalStep(...args);
    if (args[1].state === "started") disk.started?.(args[1].step);
  } };
});
vi.mock("../../../../src/core/history/read.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../src/core/history/read.js")>();
  return { ...original, readHistorySnapshot: async (...args: Parameters<typeof original.readHistorySnapshot>) => {
    disk.reading?.(args[1]);
    return original.readHistorySnapshot(...args);
  }, readHistoryEntries: async (...args: Parameters<typeof original.readHistoryEntries>) => {
    disk.reading?.(args[1]);
    return original.readHistoryEntries(...args);
  } };
});
afterEach(() => { delete disk.reading; delete disk.scanning; delete disk.started; });

const failedRead = (): Error => Object.assign(new Error("EIO: i/o error, read"), { code: "EIO", errno: -5, syscall: "read" });
const evidence = { resolution: "Done", expectedResult: "Works", actualResult: "Works" };
const edited: BulkItemMutation = { op: "update", id: "omega", options: { title: "Omega, edited" } };
/** A row of each kind, for Alpha or for a new item. */
const rows: ReadonlyArray<[string, string, BulkItemMutation]> = [
  ["create", "gamma", { op: "create", id: "gamma", options: { title: "Gamma", type: "Task" } }],
  ["update", "alpha", { op: "update", id: "alpha", options: { title: "Alpha, edited" } }],
  ["close", "alpha", { op: "close", id: "alpha", reason: "Done", options: evidence }],
  ["close and release", "alpha", { op: "close", id: "alpha", reason: "Done", options: { ...evidence, releaseAssignment: true } }],
  ["release", "alpha", { op: "release", id: "alpha", options: {} }],
];

/**
 * Repeat a batch until it commits, while each time the next read of an item's history fails, and count those.
 *
 * @param limit - How many reads the row does before the command that writes, which reads again itself.
 */
async function commitThroughFailures(id: string, commit: () => Promise<unknown>, journal: () => Promise<unknown>, limit = Number.POSITIVE_INFINITY): Promise<number> {
  for (let failures = 0; ; failures += 1) {
    let reads = 0;
    disk.reading = (read) => { if (read === `pm-${id}` && (reads += 1) > failures && failures < limit) throw failedRead(); };
    const outcome = await commit().catch((error: unknown) => error);
    delete disk.reading;
    if ((outcome as { status?: string }).status === "committed") return failures;
    expect(outcome, `read ${failures + 1}`).toMatchObject({ name: "WorkspaceTransactionInterruptedError", message: expect.stringContaining(`${id} needs could not be read (EIO`), cause: { code: "EIO" } });
    expect(await journal()).toMatchObject({ status: "applying" });
  }
}

describe("a batch that resumes while the history of an item cannot be read (pm-6qfx5v)", () => {
  /** A batch that stopped at a transition of its second row, after which another writer changed what the first one wrote. */
  async function withStopped(row: BulkItemMutation, transition: string, run: (context: { commit: () => Promise<unknown>; journal: () => Promise<unknown>; client: PmClient; pmPath: string }) => Promise<void>): Promise<void> {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "agent" });
      for (const id of ["alpha", "omega"]) await client.create({ id, title: id, type: "Task" });
      await client.claim("alpha");
      const batch = { transactionId: "batch", mutations: [edited, row] };
      await expect(client.commitItemMutations({ ...batch, onTransition: (event) => {
        if (event.transition === transition && event.stepId!.startsWith(transition === "step_recorded" ? "1-" : "2-")) throw new WorkspaceTransactionInterruptedError("Stopped");
      } })).rejects.toThrow("Stopped");
      await client.comments("omega", { add: "From a peer", author: "peer" });
      await run({ client, pmPath, commit: () => client.commitItemMutations(batch), journal: () => readJournalFile(path.join(pmPath, "transactions", "sdk", "batch.json")) });
    });
  }

  it.each(rows.flatMap(([name, id, row]) => [["step_recorded", "before", name, id, row], ["step_applied", "after", name, id, row]] as const))("at %s, %s a row of the kind %s, keeps its journal whichever read fails, and finishes later", async (transition, _when, _name, id, row) => {
    await withStopped(row, transition, async ({ commit, journal }) => {
      expect(await commitThroughFailures(id, commit, journal)).toBeGreaterThan(1);
    });
  });

  it.each(["open", "stat", "close"])("keeps the journal where the system call %s of a read fails", async (syscall) => {
    await withStopped(rows[1]![2], "step_recorded", async ({ commit, journal }) => {
      disk.reading = (read) => { if (read === "pm-alpha") throw Object.assign(new Error("EIO"), { code: "EIO", syscall }); };
      await expect(commit()).rejects.toMatchObject({ name: "WorkspaceTransactionInterruptedError", cause: { syscall } });
      expect(await journal()).toMatchObject({ status: "applying" });
    });
  });

  it("does not take the prefix of the defaults for a changed one, where the settings cannot be read", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      const client = new PmClient({ pmRoot: pmPath, author: "agent" });
      const commit = () => client.commitItemMutations({ transactionId: "batch", mutations: [rows[0]![2]] });
      const settingsPath = path.join(pmPath, "settings.json");
      const stored = readFileSync(settingsPath, "utf8");
      disk.started = () => { writeFileSync(settingsPath, "{"); };
      await expect(commit()).rejects.toMatchObject({ name: "WorkspaceTransactionInterruptedError", message: expect.stringContaining("the settings could not be read") });
      delete disk.started;
      writeFileSync(settingsPath, stored);
      await expect(commit()).resolves.toMatchObject({ status: "committed", recovered: true });
      expect((await client.get("task-gamma")).item).toMatchObject({ title: "Gamma" });
    });
  });

  it("keeps the journal where the items cannot be read that could hold the unique key of a row", async () => {
    await withStopped({ ...rows[0]![2], unique: { key: "title", value: "Gamma" } } as BulkItemMutation, "step_recorded", async ({ commit, journal }) => {
      disk.scanning = () => { throw failedRead(); };
      await expect(commit()).rejects.toMatchObject({ name: "WorkspaceTransactionInterruptedError", cause: { code: "EIO" } });
      expect(await journal()).toMatchObject({ status: "applying" });
      delete disk.scanning;
      await expect(commit()).resolves.toMatchObject({ status: "committed", recovered: true });
    });
  });

  it("releases an item later that a row had closed, whichever read before the release fails", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "agent" });
      await client.create({ id: "alpha", title: "Alpha", type: "Task" });
      await client.claim("alpha");
      const commit = () => client.commitItemMutations({ transactionId: "batch", mutations: [rows[3]![2]] });
      let marker = "";
      disk.started = (stepId) => {
        marker = `bulk-item-transaction batch ${stepId} apply`;
        throw new WorkspaceTransactionInterruptedError("Stopped");
      };
      await expect(commit()).rejects.toThrow("Stopped");
      delete disk.started;
      // The first of the two writes, as a process that was killed right after it leaves it.
      await withTransactionStepMutation({ pmRoot: pmPath, itemId: "pm-alpha", marker }, () => client.close("alpha", "Done", evidence));
      expect(await commitThroughFailures("alpha", commit, () => readJournalFile(path.join(pmPath, "transactions", "sdk", "batch.json")))).toBeGreaterThan(1);
      expect((await client.get("alpha")).item).toMatchObject({ status: "closed" });
      expect((await client.get("alpha")).item).not.toHaveProperty("assignee");
      const entries = readFileSync(path.join(pmPath, "history", "pm-alpha.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { op: string; context?: { item_transaction_step?: string } });
      expect(entries.filter(({ context }) => context?.item_transaction_step === marker).map(({ op }) => op)).toEqual(["close", "release"]);
    });
  });

  it.each([["before the command", false], ["in the command", true]])("creates an item again that an undo had deleted, where a read %s fails", async (_name, isInCommand) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "agent" });
      const commit = () => client.commitItemMutations({ transactionId: "batch", createCompensation: "delete", mutations: [rows[0]![2], edited] });
      await expect(commit()).rejects.toThrow("omega");
      await expect(client.get("gamma")).rejects.toThrow();
      await client.create({ id: "omega", title: "Omega", type: "Task" });
      // The command that writes reads again. A failure there can have left something behind, so it starts the undo.
      if (isInCommand) {
        let reads = 0;
        disk.reading = (read) => { if (read === "pm-gamma" && (reads += 1) === 6) throw failedRead(); };
        await expect(commit()).rejects.toMatchObject({ code: "EIO" });
        expect(await readJournalFile(path.join(pmPath, "transactions", "sdk", "batch.json"))).toMatchObject({ status: "compensated" });
        return;
      }
      expect(await commitThroughFailures("gamma", commit, () => readJournalFile(path.join(pmPath, "transactions", "sdk", "batch.json")), 5)).toBe(5);
      expect((await client.get("gamma")).item).toMatchObject({ title: "Gamma", status: "open" });
    });
  });

  it("names the row of a preview that met a host fault, and keeps the raw error as the cause", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath });
      await client.create({ id: "alpha", title: "Alpha", type: "Task" });
      const fault = Object.assign(new Error("EACCES"), { code: "EACCES", syscall: "unlink" });
      disk.reading = (read) => { if (read === "pm-alpha") throw fault; };
      await expect(client.previewItemMutations({ transactionId: "denied-preview", mutations: [rows[1]![2]] })).rejects.toMatchObject({
        code: "host_environment_permission_fault", cause: fault, context: { transaction_operation: { index: 0, op: "update" } },
      });
    });
  });

  it.each([["ENAMETOOLONG", "open"], ["EINVAL", "read"], ["ENOTDIR", "open"], ["EISDIR", "read"], ["ELOOP", "open"], ["EACCES", "unlink"]])("still fails with %s of %s, which is no read that can succeed later", async (code, syscall) => {
    await withStopped(rows[1]![2], "step_recorded", async ({ commit, journal }) => {
      disk.reading = (read) => { if (read === "pm-alpha") throw Object.assign(new Error(code), { code, syscall }); };
      // A missing permission leaves the SDK as a refusal, which names the raw error as its cause (pm-host-faults-at-the-boundary).
      const reported = code === "EACCES" ? { code: "host_environment_permission_fault", cause: { code, syscall } } : { code };
      await expect(commit()).rejects.toMatchObject({ errors: [reported, expect.anything()] });
      expect(await journal()).toMatchObject({ status: "compensating" });
    });
  });

  it("does not need the history of a dependent that stays open, where no earlier row can have written it (pm-1z9zue)", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "agent" });
      for (const id of ["alpha", "omega"]) await client.create({ id, title: id, type: "Task" });
      await client.create({ id: "beta", title: "Beta", type: "Task", status: "blocked", blockedBy: "pm-alpha", blockedReason: "Waits for Alpha" });
      await expect(client.commitItemMutations({ transactionId: "batch", mutations: [rows[2]![2], { ...edited, id: "missing" }], onTransition: (event) => {
        if (event.transition === "step_compensating") throw new WorkspaceTransactionInterruptedError("Stopped");
      } })).rejects.toThrow("Stopped");
      await client.delete("alpha", { author: "peer", force: true });
      disk.reading = (read) => { if (read === "pm-beta") throw failedRead(); };
      await client.itemTransactions.abandon("batch", { reason: "Re-plan" });
      delete disk.reading;
      expect((await client.get("beta")).item).toMatchObject({ status: "open" });
    });
  });

  it("undoes the closure of a row whose release is refused, whichever read fails after the closure", async () => {
    const outcomes = new Set<string>();
    for (let at = 1, isReached = true; isReached; at += 1) {
      await withTempPmPath(async ({ pmPath }) => {
        const client = new PmClient({ pmRoot: pmPath, author: "agent" });
        await client.create({ id: "alpha", title: "Alpha", type: "Task" });
        await client.claim("alpha");
        await runWorkflowPolicyAction("policy-put", "stop", { definition: { id: "stop", description: "Reviewed releases.", effect: "refuse", subject: { operations: ["release"] }, rule: { kind: "authors", authors: ["reviewer"] } } } as never, { path: pmPath });
        await runWorkflowPolicyAction("policy-mode", "refuse", {}, { path: pmPath });
        let reads = 0;
        disk.reading = (read) => { if (read === "pm-alpha" && (reads += 1) === at) throw failedRead(); };
        const outcome: unknown = await client.commitItemMutations({ transactionId: "batch", mutations: [rows[3]![2]] }).catch((error: unknown) => error);
        delete disk.reading;
        isReached = reads >= at;
        outcomes.add((outcome as Error).name);
        // An interruption keeps what the row did, so it is right only before the row writes.
        if (outcome instanceof WorkspaceTransactionInterruptedError) expect((await client.get("alpha")).item, `read ${at}`).toMatchObject({ status: "open", assignee: "agent" });
      });
    }
    expect(outcomes).toContain("WorkspaceTransactionInterruptedError");
    expect(outcomes.size).toBeGreaterThan(1);
  });

  it("still fails where an inspection breaks for another reason than a read", async () => {
    await withStopped(rows[1]![2], "step_applied", async ({ commit, journal }) => {
      disk.reading = () => { throw new TypeError("Broken"); };
      await expect(commit()).rejects.toMatchObject({ errors: [{ name: "TypeError", message: "Broken" }, expect.anything()] });
      delete disk.reading;
      expect(await journal()).toMatchObject({ status: "compensating" });
    });
  });

  it("still fails where the history is damaged, which no later read repairs", async () => {
    await withStopped(rows[1]![2], "step_applied", async ({ commit, journal, pmPath }) => {
      const file = path.join(pmPath, "history", "pm-alpha.jsonl");
      await writeFile(file, `<<<<<<< ours\n${await readFile(file, "utf8")}`);
      await expect(commit()).rejects.not.toBeInstanceOf(WorkspaceTransactionInterruptedError);
      expect(await journal()).toMatchObject({ status: "compensating" });
    });
  });
});
