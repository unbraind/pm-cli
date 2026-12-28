import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PmClient, WorkspaceTransactionInterruptedError, type BulkItemMutation } from "../../../../src/sdk/index.js";
import { readJournalFile } from "../../../helpers/transactionJournal.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

/** Runs before a history is read. */
const disk: { reading?: (id: string) => void } = vi.hoisted(() => ({}));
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
afterEach(() => { delete disk.reading; });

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

  it("creates an item again that an undo had deleted, whichever read before its write fails", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "agent" });
      const commit = () => client.commitItemMutations({ transactionId: "batch", createCompensation: "delete", mutations: [rows[0]![2], edited] });
      await expect(commit()).rejects.toThrow("omega");
      await expect(client.get("gamma")).rejects.toThrow();
      await client.create({ id: "omega", title: "Omega", type: "Task" });
      expect(await commitThroughFailures("gamma", commit, () => readJournalFile(path.join(pmPath, "transactions", "sdk", "batch.json")), 5)).toBe(5);
      expect((await client.get("gamma")).item).toMatchObject({ title: "Gamma", status: "open" });
    });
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
