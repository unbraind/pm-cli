import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { appendFile, link, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PmClient,
  WorkspaceTransactionInterruptedError,
  commitImportedItem,
  commitItemMutations,
  previewItemMutations,
  readItemTransaction,
  type BulkItemMutation,
  type WorkspaceTransactionTransitionContext,
} from "../../../../src/sdk/index.js";
import { createHistoryEntry } from "../../../../src/core/history/history.js";
import { getItemPath } from "../../../../src/core/store/paths.js";
import { createMutationGuardSdk, locateExactItem, locateItem, readLocatedItem, runWithExactItemLookup } from "../../../../src/core/store/item-store.js";
import { resolveItemTypeRegistry } from "../../../../src/core/item/type-registry.js";
import { _testOnlyItemTransaction } from "../../../../src/sdk/item-transaction.js";
import { readSettings, writeSettings } from "../../../../src/core/store/settings.js";
import { readHistoryEntries, verifyHistoryEntries } from "../../../../src/sdk/history-read.js";
import { readJournalFile, writeJournalFile } from "../../../helpers/transactionJournal.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";
import { writeTestExtension } from "../../../helpers/extensions.js";
import { runInNewContext } from "node:vm";
import { renderPmCommand } from "../../../../src/sdk/command-line.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { EXIT_CODE } from "../../../../src/core/shared/constants.js";

afterEach(() => { vi.restoreAllMocks(); });

const historyPath = (pmPath: string, id: string) => path.join(pmPath, "history", `${id}.jsonl`);
const journalPath = (pmPath: string, id: string) => path.join(pmPath, "transactions", "sdk", `${id}.json`);
const failAt = (transition: string, error: Error = new Error("Downstream fault")) => (event: WorkspaceTransactionTransitionContext) => {
  if (event.transition === transition) throw error;
};

/** Make a journal one of a version that did not record which item a row reached, so that a resume looks the row's id up. */
async function forgetRecordedTargets(pmPath: string, transactionId: string): Promise<void> {
  const journal = await readJournalFile<{ compensationData: Record<string, Record<string, unknown>> }>(journalPath(pmPath, transactionId));
  for (const receipt of Object.values(journal.compensationData)) {
    expect(receipt.target_id).toBeTypeOf("string");
    delete receipt.target_id;
  }
  await writeJournalFile(journalPath(pmPath, transactionId), journal);
}

const importedDocument = (id: string, title: string) => ({
  metadata: { id, title, description: "", type: "Task", status: "open", priority: 2, tags: [], created_at: "2026-11-16T00:00:00.000Z", updated_at: "2026-11-16T00:00:00.000Z" },
  body: "",
});

/** Commit an item the way a tracker import does: its id kept as imported, its history opened by an `import` entry. */
async function importItem(pmPath: string, id: string, title: string): Promise<void> {
  await expect(commitImportedItem({
    pmRoot: pmPath, id, itemPath: getItemPath(pmPath, "Task", id, "toon"), document: importedDocument(id, title) as never,
    author: "peer", message: "Import", settings: await readSettings(pmPath), conflictWarningPrefix: "spec_import_lock_conflict",
  })).resolves.toMatchObject({ committed: true });
}

/** A damaged store: pm-other exists, and an import stored at pm-alpha records a document naming pm-other. */
async function importMisnamedItem(pmPath: string, client: PmClient): Promise<void> {
  await client.create({ id: "other", title: "Other", type: "Task", author: "peer" });
  await expect(commitImportedItem({
    pmRoot: pmPath, id: "pm-alpha", itemPath: getItemPath(pmPath, "Task", "pm-alpha", "toon"), document: importedDocument("pm-other", "Alpha") as never,
    author: "peer", message: "Import", settings: await readSettings(pmPath), conflictWarningPrefix: "spec_import_lock_conflict",
  })).resolves.toMatchObject({ committed: true });
}

/** Whether the temporary trackers live on a filesystem that keeps names differing only in case apart. */
const caseSensitiveFs = (() => {
  const probe = mkdtempSync(path.join(tmpdir(), "pm-case-probe-"));
  try {
    writeFileSync(path.join(probe, "a"), "");
    return !existsSync(path.join(probe, "A"));
  } finally { rmSync(probe, { recursive: true, force: true }); }
})();

/** Make `alias` name `target`'s file as a case-insensitive filesystem does, unless this filesystem already does. */
async function aliasCaseInsensitively(target: string, alias: string): Promise<void> {
  if (await stat(alias).then(() => true, () => false)) return;
  await link(target, alias);
}

/** Run `inject` once, after inspection and before the apply of the row whose step id starts with `prefix`. */
async function injectBeforeApply(pmPath: string, transactionId: string, prefix: string, inject: () => Promise<void>): Promise<void> {
  const store = await import("../../../../src/sdk/transactions/journal-store.js");
  const record = store.recordJournalStep;
  let injected = false;
  vi.spyOn(store, "recordJournalStep").mockImplementation(async (...args) => {
    const [journal, { step, state }] = args;
    if (!injected && journal.transactionId === transactionId && state === "started" && step.startsWith(prefix)) {
      injected = true;
      await inject();
    }
    return record(...args);
  });
}

describe("transaction create ownership (GH-1827)", () => {
  it("adopts a foreign occupant by default and reports it as adopted, without touching it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
      await client.create({ id: "occupied", title: "Unrelated local item", type: "Task", author: "local" });
      const before = await readFile(historyPath(pmPath, "pm-occupied"), "utf8");
      const result = await commitItemMutations({ pmRoot: pmPath, transactionId: "adopt", author: "importer", mutations: [
        { op: "create", id: "occupied", options: { title: "Imported issue", type: "Task" } },
        { op: "create", id: "fresh", options: { title: "Fresh", type: "Task" } },
      ] });
      expect(Object.values(result.results)).toEqual([
        { id: "pm-occupied", op: "create", disposition: "adopted" },
        { id: "pm-fresh", op: "create", disposition: "applied" },
      ]);
      expect((await client.get("occupied")).item.title).toBe("Unrelated local item");
      expect(await readFile(historyPath(pmPath, "pm-occupied"), "utf8")).toBe(before);
    });
  });

  it("refuses a foreign occupant under createConflict refuse before any row writes", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "occupied", title: "Unrelated local item", type: "Task", author: "local" });
      const before = await readFile(historyPath(pmPath, "pm-occupied"), "utf8");
      const mutations: BulkItemMutation[] = [
        { op: "create", id: "earlier", options: { title: "Earlier row", type: "Task" } },
        { op: "create", id: "occupied", options: { title: "Imported issue", type: "Task" } },
      ];
      const preview = client.previewItemMutations({ transactionId: "strict", mutations, createConflict: "refuse" });
      await expect(preview).rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "pm-occupied" } });
      await expect(client.commitItemMutations({ transactionId: "strict", mutations, createConflict: "refuse" })).rejects.toMatchObject({
        context: { code: "transaction_create_conflict", item_id: "pm-occupied", details: { transaction_id: "strict", step_id: expect.stringMatching(/^2-create-occupied-/u) } },
      });
      expect((await client.get("occupied")).item.title).toBe("Unrelated local item");
      expect(await readFile(historyPath(pmPath, "pm-occupied"), "utf8")).toBe(before);
      await expect(client.get("earlier")).rejects.toThrow();
      await expect(readFile(historyPath(pmPath, "pm-earlier"), "utf8")).rejects.toThrow();
      expect((await readItemTransaction(pmPath, "strict"))?.journal.status).toBe("compensated");
    });
  });

  it.each(["adopt", "refuse"] as const)("recovers its own interrupted create under %s and reports it as recovered", async (createConflict) => {
    await withTempPmPath(async ({ pmPath }) => {
      const options = { pmRoot: pmPath, transactionId: `own-${createConflict}`, author: "importer", createConflict, mutations: [
        { op: "create", id: "owned", options: { title: "Owned", type: "Task" } },
      ] satisfies BulkItemMutation[] };
      await expect(commitItemMutations({ ...options, onTransition: failAt("step_applied", new WorkspaceTransactionInterruptedError("Crash")) })).rejects.toThrow("Crash");
      const retried = await commitItemMutations(options);
      expect(retried).toMatchObject({ recovered: true, results: { "1-create-owned": { id: "pm-owned", op: "create", disposition: "recovered" } } });
      expect((await commitItemMutations(options)).results["1-create-owned"]).toEqual({ id: "pm-owned", op: "create", disposition: "recovered" });
    });
  });

  it.each(["adopt", "refuse"] as const)("compensates cleanly when another writer takes the id between inspection and apply under %s", async (createConflict) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
      await injectBeforeApply(pmPath, "race", "2-create-raced", async () => {
        await client.create({ id: "raced", title: "Concurrent writer", type: "Task", author: "peer" });
      });
      const attempt = commitItemMutations({ pmRoot: pmPath, transactionId: "race", author: "importer", createConflict, createCompensation: "delete", mutations: [
        { op: "create", id: "first", options: { title: "First", type: "Task" } },
        { op: "create", id: "raced", options: { title: "Imported", type: "Task" } },
      ] });
      await expect(attempt).rejects.toMatchObject({ context: { code: createConflict === "refuse" ? "transaction_create_conflict" : "item_already_exists" } });
      expect((await client.get("raced")).item.title).toBe("Concurrent writer");
      await expect(client.get("first")).rejects.toThrow();
      expect((await readItemTransaction(pmPath, "race"))?.journal.status).toBe("compensated");
    });
  });

  it.each(["adopt", "refuse"] as const)("reports a tombstone another writer leaves between inspection and apply as reserved under %s", async (createConflict) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
      await injectBeforeApply(pmPath, "tombstone", "1-create-gone", async () => {
        await client.create({ id: "gone", title: "Short-lived peer item", type: "Task", author: "peer" });
        await client.delete("gone", { force: true, author: "peer" });
      });
      await expect(commitItemMutations({ pmRoot: pmPath, transactionId: "tombstone", author: "importer", createConflict, mutations: [
        { op: "create", id: "gone", options: { title: "Imported", type: "Task" } },
      ] })).rejects.toMatchObject({ context: { code: "transaction_create_reserved", item_id: "pm-gone", details: { created_by_step: false, disposition: "successor_id_required" } } });
      expect((await readItemTransaction(pmPath, "tombstone"))?.journal.status).toBe("compensated");
    });
  });

  it("propagates a create failure that is not a typed refusal unchanged under either policy", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const fsUtils = await import("../../../../src/core/fs/fs-utils.js");
      const write = fsUtils.writeFileAtomic;
      const diskError = new Error("Disk full");
      vi.spyOn(fsUtils, "writeFileAtomic").mockImplementation(async (...args) => {
        if (String(args[0]).endsWith(path.join("tasks", "pm-disk.toon"))) throw diskError;
        return write(...args);
      });
      for (const createConflict of ["adopt", "refuse"] as const) {
        // The very error the write raised, never a wrapper that only repeats its message.
        await expect(commitItemMutations({ pmRoot: pmPath, transactionId: `disk-${createConflict}`, author: "importer", createConflict, mutations: [
          { op: "create", id: "disk", options: { title: "Disk", type: "Task" } },
        ] })).rejects.toBe(diskError);
        expect((await readItemTransaction(pmPath, `disk-${createConflict}`))?.journal.status).toBe("compensated");
      }
    });
  });

  it("creates and rolls back the identity create writes when a raw id names another item under a changed prefix", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
      for (const id of ["alpha", "beta"]) await client.create({ id, title: `Old prefix ${id}`, type: "Task", author: "peer" });
      const peerHistory = await readFile(historyPath(pmPath, "pm-beta"), "utf8");
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      const created = await commitItemMutations({ pmRoot: pmPath, transactionId: "prefixed", author: "importer", createConflict: "refuse", mutations: [
        { op: "create", id: "pm-alpha", options: { title: "New alpha", type: "Task" } },
      ] });
      expect(Object.values(created.results)).toEqual([{ id: "task-pm-alpha", op: "create", disposition: "applied" }]);
      await expect(commitItemMutations({ pmRoot: pmPath, transactionId: "prefixed-fault", author: "importer", mutations: [
        { op: "create", id: "pm-beta", options: { title: "New beta", type: "Task" } },
      ], onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      expect((await client.get("task-pm-beta")).item.status).toBe("closed");
      expect((await client.get("pm-beta")).item).toMatchObject({ title: "Old prefix beta", status: "open" });
      expect(await readFile(historyPath(pmPath, "pm-beta"), "utf8")).toBe(peerHistory);
    });
  });

  it("previews the staged record of the identity a create row writes, not the item its raw id names", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
      await client.create({ id: "alpha", title: "Old prefix alpha", type: "Task", author: "peer" });
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      const staged = await previewItemMutations({ pmRoot: pmPath, author: "importer", transactionId: "preview-prefix", mutations: [
        { op: "create", id: "pm-alpha", options: { title: "New alpha", type: "Task" } },
      ] });
      expect(staged.records.map((record) => [record.id, record.item.title])).toEqual([["task-pm-alpha", "New alpha"]]);
    });
  });

  it("refuses a create write after the workspace prefix changes mid-batch and rolls back under the recorded prefix", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
      await injectBeforeApply(pmPath, "mid-prefix", "2-create-alpha", async () => {
        await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      });
      await expect(commitItemMutations({ pmRoot: pmPath, transactionId: "mid-prefix", author: "importer", mutations: [
        { op: "create", id: "earlier", options: { title: "Earlier", type: "Task" } },
        { op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } },
      ] })).rejects.toMatchObject({ context: { code: "transaction_plan_mismatch", details: { transaction_id: "mid-prefix", recorded: { idPrefix: "pm-" }, current: { idPrefix: "task-" } } } });
      expect((await client.get("pm-earlier")).item.status).toBe("closed");
      await expect(client.get("task-alpha")).rejects.toThrow();
      await expect(client.get("task-earlier")).rejects.toThrow();
      expect((await readItemTransaction(pmPath, "mid-prefix"))?.journal.status).toBe("compensated");
    });
  });

  it("recovers an interrupted batch under the prefix it recorded and refuses to resume it under another", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = { transactionId: "recorded-prefix", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: (event) => {
        if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      expect((await client.itemTransactions.status("recorded-prefix"))?.plan?.idPrefix).toBe("pm-");
      // The recovery command selects the caller's tracker, never a preview's staged copy, whatever directory it runs in.
      const restore = `Run ${renderPmCommand(["--pm-path", pmPath, "config", "project", "set", "id_prefix", "pm-"])} and retry the same transaction.`;
      const changed = { context: { code: "transaction_plan_mismatch", details: { recorded: { idPrefix: "pm-" }, current: { idPrefix: "task-" } }, nextSteps: [restore, expect.any(String)] } };
      await expect(client.commitItemMutations(batch)).rejects.toMatchObject(changed);
      await expect(client.previewItemMutations(batch)).rejects.toMatchObject(changed);
      await expect(client.get("task-alpha")).rejects.toThrow();
      expect((await client.itemTransactions.abandon("recorded-prefix", { reason: "Re-plan" })).journal.status).toBe("abandoned");
      expect((await client.get("pm-alpha")).item.status).toBe("closed");
      await expect(client.get("task-alpha")).rejects.toThrow();
    });
  });

  it("reads an item that reappears between a resume's target lookup and its read, so an applied update is not re-applied", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      await client.commitItemMutations({ transactionId: "seed-alpha", mutations: [{ op: "create", id: "alpha", options: { title: "Original", type: "Task" } }] });
      const batch = { transactionId: "reappearing-target", mutations: [{ op: "update", id: "alpha", options: { title: "Batch" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: failAt("step_applied", new WorkspaceTransactionInterruptedError("Crash")) })).rejects.toThrow("Crash");
      await forgetRecordedTargets(pmPath, "reappearing-target");
      await peer.delete("alpha", { force: true });
      const runtime = await import("../../../../src/sdk/runtime.js");
      const read = runtime.get;
      let raced = false;
      let reads = 0;
      // The coordinator inspects the row twice: in its discovery pass and just before applying it. After the second
      // lookup misses alpha and before its read, the peer restores the updated alpha and edits it.
      vi.spyOn(runtime, "get").mockImplementation(async (...args: Parameters<typeof read>) => {
        if (!raced && args[0] === "alpha" && (new Error().stack ?? "").includes("readItemSnapshot") && ++reads === 2) {
          raced = true;
          await peer.restore("alpha", "2");
          await peer.update("alpha", { title: "Peer" });
        }
        return read(...args);
      });
      // The resume finishes, recovering the update its marker records instead of applying it again.
      await expect(client.commitItemMutations(batch)).resolves.toMatchObject({ status: "committed", recovered: true });
      vi.restoreAllMocks();
      expect(raced).toBe(true);
      expect((await client.get("alpha")).item.title).toBe("Peer");
    });
  });

  it("looks a resume's target up afresh when the exact item it located vanishes, so an applied fallback is not re-applied", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      await client.commitItemMutations({ transactionId: "seed-alpha", mutations: [{ op: "create", id: "alpha", options: { title: "Original", type: "Task" } }] });
      const batch = { transactionId: "vanishing-exact", mutations: [{ op: "update", id: "alpha", options: { title: "Batch" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: failAt("step_applied", new WorkspaceTransactionInterruptedError("Crash")) })).rejects.toThrow("Crash");
      await forgetRecordedTargets(pmPath, "vanishing-exact");
      // The peer edits pm-alpha, and a separate item lands stored exactly as alpha, which the row id now reaches first.
      await peer.update("pm-alpha", { title: "Peer" });
      const stored = await readFile(path.join(pmPath, "tasks", "pm-alpha.toon"), "utf8");
      await writeFile(path.join(pmPath, "tasks", "alpha.toon"), stored.replace("id: pm-alpha", "id: alpha").replace("title: Peer", "title: Separate"));
      const runtime = await import("../../../../src/sdk/runtime.js");
      const read = runtime.get;
      let raced = false;
      let reads = 0;
      // On the inspection just before apply, after the lookup located alpha and before its exact read, the peer deletes it.
      vi.spyOn(runtime, "get").mockImplementation(async (...args: Parameters<typeof read>) => {
        if (!raced && args[0] === "alpha" && (new Error().stack ?? "").includes("readItemSnapshot") && ++reads === 2) {
          raced = true;
          await rm(path.join(pmPath, "tasks", "alpha.toon"));
        }
        return read(...args);
      });
      // The resume finishes, recovering the update its marker records instead of applying it again.
      await expect(client.commitItemMutations(batch)).resolves.toMatchObject({ status: "committed", recovered: true });
      vi.restoreAllMocks();
      expect(raced).toBe(true);
      expect((await client.get("pm-alpha")).item.title).toBe("Peer");
    });
  });

  it("looks a resume's target up afresh when the located file vanishes between the store's probe and its open", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      await client.commitItemMutations({ transactionId: "seed-alpha", mutations: [{ op: "create", id: "alpha", options: { title: "Original", type: "Task" } }] });
      const batch = { transactionId: "vanishing-open", mutations: [{ op: "update", id: "alpha", options: { title: "Batch" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: failAt("step_applied", new WorkspaceTransactionInterruptedError("Crash")) })).rejects.toThrow("Crash");
      await forgetRecordedTargets(pmPath, "vanishing-open");
      await peer.update("pm-alpha", { title: "Peer" });
      const alphaPath = path.join(pmPath, "tasks", "alpha.toon");
      const stored = await readFile(path.join(pmPath, "tasks", "pm-alpha.toon"), "utf8");
      await writeFile(alphaPath, stored.replace("id: pm-alpha", "id: alpha").replace("title: Peer", "title: Separate"));
      const fsPromises = (await import("node:fs/promises")).default;
      const open = fsPromises.readFile.bind(fsPromises);
      let raced = false;
      let reads = 0;
      // On the inspection just before apply, after the store's probe found alpha and before it opens the file, the peer
      // deletes it: the open fails with a raw ENOENT for that exact path.
      vi.spyOn(fsPromises, "readFile").mockImplementation((async (...args: Parameters<typeof open>) => {
        if (!raced && args[0] === alphaPath && (new Error().stack ?? "").includes("readItemSnapshot") && ++reads === 2) {
          raced = true;
          await rm(alphaPath);
        }
        return open(...args);
      }) as typeof fsPromises.readFile);
      await expect(client.commitItemMutations(batch)).resolves.toMatchObject({ status: "committed", recovered: true });
      vi.restoreAllMocks();
      expect(raced).toBe(true);
      expect((await client.get("pm-alpha")).item.title).toBe("Peer");
    });
  });

  it("judges a resumed create's own item where a peer's type change moved it between the store's probe and its open", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      const batch = { transactionId: "moved-create", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: failAt("step_applied", new WorkspaceTransactionInterruptedError("Crash")) })).rejects.toThrow("Crash");
      const taskPath = path.join(pmPath, "tasks", "pm-alpha.toon");
      const fsPromises = (await import("node:fs/promises")).default;
      const open = fsPromises.readFile.bind(fsPromises);
      let raced = false;
      // After the exact lookup found the Task file and before its open, the peer makes the item a Feature, which moves it.
      vi.spyOn(fsPromises, "readFile").mockImplementation((async (...args: Parameters<typeof open>) => {
        if (!raced && args[0] === taskPath && (new Error().stack ?? "").includes("readRecordedCreateTarget")) {
          raced = true;
          await peer.update("pm-alpha", { type: "Feature" });
        }
        return open(...args);
      }) as typeof fsPromises.readFile);
      const committed = await client.commitItemMutations(batch);
      vi.restoreAllMocks();
      expect(raced).toBe(true);
      // The journal resumed, and the row judged the moved item its own creation rather than adopting a foreign one.
      expect(committed).toMatchObject({ status: "committed", recovered: true });
      expect(Object.values(committed.results)).toEqual([{ id: "pm-alpha", op: "create", disposition: "recovered" }]);
      expect((await client.get("pm-alpha")).item.type).toBe("Feature");
    });
  });

  it("refuses a damaged receipt that names its target without a restore point instead of rolling back nothing", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Alpha", type: "Task" });
      const config = { pmRoot: pmPath, author: "importer", transactionId: "damaged-receipt" };
      const invalid = { context: { code: "transaction_journal_invalid" } };
      // pm writes target_id beside target_updated_at, so either receipt is damaged, whether or not its id is well formed.
      await expect(_testOnlyItemTransaction.compensateByRestore(config, "pm-alpha", "1-update-alpha", { target_id: "pm-alpha" })).rejects.toMatchObject(invalid);
      await expect(_testOnlyItemTransaction.compensateByRestore(config, "pm-alpha", "1-update-alpha", { target_id: "../escape" })).rejects.toMatchObject(invalid);
      // A receipt that keeps its target and timestamp but lost its history fingerprint is damaged too: the timestamp
      // check kept for older receipts would accept the item's current state without proving who wrote it.
      const updatedAt = String((await client.get("pm-alpha")).item.updated_at);
      await expect(_testOnlyItemTransaction.compensateByRestore(config, "pm-alpha", "1-update-alpha", { target_id: "pm-alpha", target_updated_at: updatedAt })).rejects.toMatchObject(invalid);
      // A legacy receipt without a recorded target and without a restore point captured nothing to undo.
      await expect(_testOnlyItemTransaction.compensateByRestore(config, "pm-alpha", "1-update-alpha", {})).resolves.toBeUndefined();
    });
  });

  it("keeps a guard's refusal that reuses a store refusal code when no occupant or history backs it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const runtime = await import("../../../../src/sdk/runtime.js");
      // An extension guard refuses the create for its own reason, under a code the store also uses; pm-alpha stays unused.
      const duplicateReference = new PmCliError("External reference EXT-1 already belongs to pm-other.", EXIT_CODE.CONFLICT, { code: "item_already_exists", required: "Use another external reference." });
      const reservedReference = new PmCliError("External reference EXT-2 is reserved.", EXIT_CODE.CONFLICT, { code: "item_identity_reserved", required: "Release the external reference first." });
      for (const [createConflict, refusal] of [["refuse", duplicateReference], ["adopt", reservedReference]] as const) {
        vi.spyOn(runtime, "create").mockRejectedValueOnce(refusal);
        await expect(client.commitItemMutations({ transactionId: `guard-${createConflict}`, createConflict, mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] })).rejects.toBe(refusal);
        vi.restoreAllMocks();
      }
      expect(existsSync(path.join(pmPath, "tasks", "pm-alpha.toon"))).toBe(false);
    });
  });

  it.each([
    ["refuse", "item_already_exists", "tasks/pm-alpha.toon"],
    ["adopt", "item_identity_reserved", "history/pm-alpha.jsonl"],
  ] as const)("keeps create's own refusal when the read that would reclassify it fails (%s)", async (createConflict, code, unreadable) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const runtime = await import("../../../../src/sdk/runtime.js");
      const refusal = new PmCliError("Create refused.", EXIT_CODE.CONFLICT, { code });
      // Create refuses, and the file the translation would read is undecodable by then.
      vi.spyOn(runtime, "create").mockImplementationOnce(async () => {
        await writeFile(path.join(pmPath, unreadable), Buffer.from([0xff, 0xfe, 0x00]));
        throw refusal;
      });
      const failure = await client.commitItemMutations({ transactionId: `unreadable-${createConflict}`, createConflict, mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] })
        .then(() => undefined, (error: unknown) => error);
      vi.restoreAllMocks();
      // The refusal is the primary failure: raised alone, or first beside a rollback that met the same unreadable file.
      expect(failure instanceof AggregateError ? failure.errors[0] : failure).toBe(refusal);
    });
  });

  it("propagates a create target's read failure that is not a lost file unchanged", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      // A file at the create's id that the store locates but cannot decode: only a vanished file is looked up afresh.
      await writeFile(path.join(pmPath, "tasks", "pm-alpha.toon"), Buffer.from([0xff, 0xfe, 0x00]));
      await expect(client.commitItemMutations({ transactionId: "undecodable-target", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] })).rejects.toMatchObject({ context: { code: "item_document_encoding_invalid" } });
    });
  });

  it("keeps a guard's reservation-coded refusal of a re-apply beside this step's own tombstone", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = { transactionId: "reapply-guard", createCompensation: "delete" as const, mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      const runtime = await import("../../../../src/sdk/runtime.js");
      // The re-apply's restore is refused by a guard for an unrelated reference, under the store's reservation code.
      const refusal = new PmCliError("External reference EXT-3 is reserved.", EXIT_CODE.CONFLICT, { code: "item_identity_reserved", required: "Release the external reference first." });
      vi.spyOn(runtime, "restore").mockRejectedValueOnce(refusal);
      await expect(client.commitItemMutations(batch)).rejects.toBe(refusal);
      vi.restoreAllMocks();
      const entries = await readHistoryEntries(historyPath(pmPath, "pm-alpha"), "pm-alpha");
      expect(entries.map((entry) => entry.op)).toEqual(["create", "delete"]);
    });
  });

  it.each([
    ["history", "history/pm-alpha.jsonl"],
    ["item", "tasks/pm-alpha.toon"],
  ] as const)("keeps a re-apply's own refusal when the %s read that would classify it fails", async (label, unreadable) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = { transactionId: `reapply-unreadable-${label}`, createCompensation: "delete" as const, mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      const runtime = await import("../../../../src/sdk/runtime.js");
      // A policy refuses the restore before it writes, and the file the classification reads is undecodable by then.
      const refusal = new PmCliError("Workflow policy refused the restore.", EXIT_CODE.CONFLICT, { code: "workflow_policy_refused" });
      vi.spyOn(runtime, "restore").mockImplementationOnce(async () => {
        await writeFile(path.join(pmPath, unreadable), Buffer.from([0xff, 0xfe, 0x00]));
        throw refusal;
      });
      const failure = await client.commitItemMutations(batch).then(() => undefined, (error: unknown) => error);
      vi.restoreAllMocks();
      expect(failure instanceof AggregateError ? failure.errors[0] : failure).toBe(refusal);
    });
  });

  it("propagates a failure after a re-apply's own restore landed instead of reporting it as a peer's restore", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = { transactionId: "reapply-release", createCompensation: "delete" as const, mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      const runtime = await import("../../../../src/sdk/runtime.js");
      const restoreItem = runtime.restore;
      const releaseError = new Error("Lock release failed");
      // The restore writes the item and its apply-marked history entry, then its lock release rejects.
      vi.spyOn(runtime, "restore").mockImplementation(async (...args: Parameters<typeof restoreItem>) => {
        await restoreItem(...args);
        throw releaseError;
      });
      await expect(client.commitItemMutations(batch)).rejects.toBe(releaseError);
      vi.restoreAllMocks();
      expect((await client.itemTransactions.status("reapply-release"))?.journal.status).toBe("compensated");
      // The rollback removed the item the restore wrote, with an attributed compensation delete.
      expect(existsSync(path.join(pmPath, "tasks", "pm-alpha.toon"))).toBe(false);
      const entries = await readHistoryEntries(historyPath(pmPath, "pm-alpha"), "pm-alpha");
      expect(entries.map((entry) => entry.op)).toEqual(["create", "delete", "restore", "delete"]);
      expect(entries.at(-1)).toMatchObject({ op: "delete", context: { transaction_compensation: { transaction_id: "reapply-release" } } });
    });
  });

  it("treats prefix spellings that normalize alike as the recorded prefix", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = { transactionId: "same-prefix", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: (event) => {
        if (event.transition === "prepared") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "PM" });
      expect((await client.previewItemMutations(batch)).validated).toBe(true);
      expect(Object.values((await client.commitItemMutations(batch)).results)).toEqual([{ id: "pm-alpha", op: "create", disposition: "applied" }]);
    });
  });

  it("recovers a legacy journal's create under its exact row spelling after the prefix changes", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = (id: string) => ({ transactionId: `legacy-${id}`, mutations: [{ op: "create", id, options: { title: "Explicit", type: "Task" } }] satisfies BulkItemMutation[] });
      // Journals written before the batch retained its prefix (or createConflict and dispositions).
      for (const id of ["pm-alpha", "pm-beta"]) await legacyJournal(pmPath, client, `legacy-${id}`, batch(id).mutations, "step_applied");
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      expect(Object.values((await client.commitItemMutations(batch("pm-alpha"))).results)).toEqual([{ id: "pm-alpha", op: "create", disposition: "recovered" }]);
      expect((await client.itemTransactions.abandon("legacy-pm-beta", { reason: "Re-plan" })).journal.status).toBe("abandoned");
      expect((await client.get("pm-beta")).item.status).toBe("closed");
      for (const id of ["task-pm-alpha", "task-pm-beta"]) await expect(client.get(id)).rejects.toThrow();
    });
  });

  it("refuses a rollback write that would fall back to another item after its proven target vanished", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = { transactionId: "vanished", createCompensation: "delete" as const, mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: (event) => {
        if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      await client.create({ id: "pm-alpha", title: "Unrelated item", type: "Task", author: "peer" });
      const unrelated = await readFile(historyPath(pmPath, "task-pm-alpha"), "utf8");
      const reads = await import("../../../../src/core/history/read.js");
      const read = reads.readHistorySnapshot;
      let raced = false;
      vi.spyOn(reads, "readHistorySnapshot").mockImplementation(async (...args) => {
        const snapshot = await read(...args);
        if (!raced && args[1] === "pm-alpha") {
          // A peer deletes the proven item after the rollback read its ownership proof.
          raced = true;
          await client.delete("pm-alpha", { force: true, author: "peer" });
        }
        return snapshot;
      });
      await expect(client.itemTransactions.abandon("vanished", { reason: "Re-plan" })).rejects.toMatchObject({ context: { code: "transaction_partial_mutation", item_id: "pm-alpha" } });
      expect(raced).toBe(true);
      expect((await client.get("task-pm-alpha")).item.title).toBe("Unrelated item");
      expect(await readFile(historyPath(pmPath, "task-pm-alpha"), "utf8")).toBe(unrelated);
    });
  });

  it("starts a compensated batch's retry afresh under a changed prefix and refuses the canonical id another writer's tombstone reserves", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = { transactionId: "peer-tombstone", createCompensation: "delete" as const, mutations: [{ op: "create", id: "pm-alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      await client.create({ id: "pm-alpha", title: "Peer item", type: "Task", author: "peer" });
      await client.delete("task-pm-alpha", { force: true, author: "peer" });
      const peerHistory = await readFile(historyPath(pmPath, "task-pm-alpha"), "utf8");
      await expect(client.commitItemMutations(batch)).rejects.toMatchObject({ context: { code: "transaction_create_reserved", item_id: "task-pm-alpha" } });
      expect(await readFile(historyPath(pmPath, "task-pm-alpha"), "utf8")).toBe(peerHistory);
      for (const id of ["task-pm-alpha", "pm-alpha"]) await expect(client.get(id)).rejects.toThrow();
    });
  });

  it("recovers an owned create when an ordinary write lands between inspection's history and item reads", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = { transactionId: "read-race", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: (event) => {
        if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      const historyRead = await import("../../../../src/sdk/history-read.js");
      const read = historyRead.readHistoryEntries;
      let raced = false;
      vi.spyOn(historyRead, "readHistoryEntries").mockImplementation(async (...args) => {
        const entries = await read(...args);
        if (!raced && args[1] === "pm-alpha") {
          raced = true;
          await client.update("alpha", { title: "Peer edit", author: "peer" });
        }
        return entries;
      });
      expect(Object.values((await client.commitItemMutations(batch)).results)).toEqual([{ id: "pm-alpha", op: "create", disposition: "recovered" }]);
      expect(raced).toBe(true);
      expect((await client.get("alpha")).item.title).toBe("Peer edit");
    });
  });

  it("abandons a create whose item was deleted while another item answers to its fallback spelling", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ transactionId: "exact-read", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }], onTransition: (event) => {
        if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      await client.delete("pm-alpha", { force: true, author: "peer" });
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      await client.create({ id: "pm-alpha", title: "Unrelated item", type: "Task", author: "peer" });
      const itemFile = path.join(pmPath, "tasks", "task-pm-alpha.toon");
      // The unrelated item holds a state its own history does not record, which a rollback must never judge as this create's.
      await writeFile(itemFile, (await readFile(itemFile, "utf8")).replace("Unrelated item", "Unrecorded write"));
      expect((await client.itemTransactions.abandon("exact-read", { reason: "Re-plan" })).journal.status).toBe("abandoned");
      expect((await client.get("task-pm-alpha")).item.title).toBe("Unrecorded write");
    });
  });

  it("rolls back a started create whose peer item another ordinary write changed between rollback's item and history reads", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
      const core = await import("../../../../src/core/history/read.js");
      const proofs = await import("../../../../src/sdk/history-read.js");
      const snapshot = core.readHistorySnapshot;
      // Ownership proofs read through the original reader, so only the rollback's own history read is intercepted.
      vi.spyOn(proofs, "readHistoryEntries").mockImplementation(async (historyFile, id) => (await snapshot(historyFile, id)).entries);
      let armed = false;
      let raced = false;
      vi.spyOn(core, "readHistorySnapshot").mockImplementation(async (...args) => {
        if (armed && !raced && args[1] === "pm-taken") {
          raced = true;
          await client.update("taken", { title: "Peer edit", author: "peer" });
        }
        return snapshot(...args);
      });
      await injectBeforeApply(pmPath, "rollback-race", "1-create-taken", async () => {
        await client.create({ id: "taken", title: "Peer item", type: "Task", author: "peer" });
        armed = true;
      });
      await expect(commitItemMutations({ pmRoot: pmPath, transactionId: "rollback-race", author: "importer", mutations: [
        { op: "create", id: "taken", options: { title: "Imported", type: "Task" } },
      ] })).rejects.toMatchObject({ context: { code: "item_already_exists" } });
      expect(raced).toBe(true);
      expect((await readItemTransaction(pmPath, "rollback-race"))?.journal.status).toBe("compensated");
      expect((await client.get("taken")).item.title).toBe("Peer edit");
    });
  });

  it("recovers an owned create whose later recorded write used another history hash algorithm", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = { transactionId: "mixed-hash", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: (event) => {
        if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      const store = await import("../../../../src/core/store/item-store.js");
      const hashing = await import("../../../../src/core/history/history.js");
      const { verifyHistoryEntries } = await import("../../../../src/sdk/history-read.js");
      const readDocument = async () => (await store.readLocatedItem((await store.locateItem(pmPath, "pm-alpha"))!)).document;
      const before = await readDocument();
      await client.update("alpha", { title: "Peer edit", author: "peer" });
      const after = await readDocument();
      const entries = (await readFile(historyPath(pmPath, "pm-alpha"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
      // The peer's write as a writer recording SHA-512 digests stores it.
      const version = (entries.at(-1)!.item_hash_version ?? 3) as 3;
      const { record_hash: _recordHash, ...peer } = entries.at(-1)!;
      const rewritten: Record<string, unknown> = { ...peer, hash_algorithm: "sha512", before_hash: hashing.hashDocumentForVersion(before, version, "sha512"), after_hash: hashing.hashDocumentForVersion(after, version, "sha512") };
      if (_recordHash !== undefined) rewritten.record_hash = hashing.hashHistoryRecord(rewritten as never);
      entries[entries.length - 1] = rewritten;
      await writeFile(historyPath(pmPath, "pm-alpha"), `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
      expect(verifyHistoryEntries(entries as never, after).ok).toBe(true);
      expect(Object.values((await client.commitItemMutations(batch)).results)).toEqual([{ id: "pm-alpha", op: "create", disposition: "recovered" }]);
    });
  });

  it("abandons a create whose deleted item's fallback spelling is stored ambiguously", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ transactionId: "ambiguous-fallback", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }], onTransition: (event) => {
        if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      await client.delete("pm-alpha", { force: true, author: "peer" });
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      await client.create({ id: "pm-alpha", title: "Unrelated item", type: "Task", author: "peer" });
      // The unrelated identity is stored twice, which a fallback lookup refuses as ambiguous.
      await writeFile(path.join(pmPath, "tasks", "task-pm-alpha.md"), "duplicate");
      expect((await client.itemTransactions.abandon("ambiguous-fallback", { reason: "Re-plan" })).journal.status).toBe("abandoned");
    });
  });

  it("re-applies a create whose own compensation delete was recorded under another hash algorithm", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const store = await import("../../../../src/core/store/item-store.js");
      const hashing = await import("../../../../src/core/history/history.js");
      const { verifyHistoryEntries } = await import("../../../../src/sdk/history-read.js");
      const batch = { transactionId: "sha512-delete", createCompensation: "delete" as const, mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      let created: Awaited<ReturnType<typeof store.readLocatedItem>>["document"] | undefined;
      await expect(client.commitItemMutations({ ...batch, onTransition: async (event) => {
        if (event.transition === "step_applied") created = (await store.readLocatedItem((await store.locateItem(pmPath, "pm-alpha"))!)).document;
        if (event.transition === "step_recorded") throw new Error("Downstream fault");
      } })).rejects.toThrow("Downstream fault");
      const entries = (await readFile(historyPath(pmPath, "pm-alpha"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(entries.map((entry) => entry.op)).toEqual(["create", "delete"]);
      // The compensation delete as a writer recording SHA-512 digests stores it.
      const version = (entries[1]!.item_hash_version ?? 3) as 3;
      const { record_hash: _recordHash, record_hash_version: _recordVersion, ...deletion } = entries[1]!;
      entries[1] = hashing.sealHistoryRecord({ ...deletion, hash_algorithm: "sha512", before_hash: hashing.hashDocumentForVersion(created!, version, "sha512"), after_hash: hashing.hashDocumentForVersion({ metadata: {}, body: "" } as never, version, "sha512") } as never) as unknown as Record<string, unknown>;
      await writeFile(historyPath(pmPath, "pm-alpha"), `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
      expect(verifyHistoryEntries(entries as never).ok).toBe(true);
      expect(Object.values((await client.commitItemMutations(batch)).results)).toEqual([{ id: "pm-alpha", op: "create", disposition: "reapplied" }]);
      expect((await client.get("alpha")).item.title).toBe("Alpha");
    });
  });

  it("refuses another step's compensation-closed item with the strict conflict, not the reopen advice", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ transactionId: "replanned", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }], onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      expect((await client.get("alpha")).item.status).toBe("closed");
      await expect(client.commitItemMutations({ transactionId: "replanned", createConflict: "refuse", mutations: [{ op: "create", id: "alpha", options: { title: "Changed title", type: "Task" } }] }))
        .rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "pm-alpha" } });
      // Default adoption does not accept an item this transaction's rollback closed, as earlier versions did not.
      await expect(client.commitItemMutations({ transactionId: "replanned", mutations: [{ op: "create", id: "alpha", options: { title: "Changed title", type: "Task" } }] }))
        .rejects.toMatchObject({ context: { code: "transaction_create_compensated", item_id: "pm-alpha" } });
      // Earlier releases recorded no attribution for the closure, so its reason tells whose it is.
      const hashing = await import("../../../../src/core/history/history.js");
      const entries = (await readFile(historyPath(pmPath, "pm-alpha"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
      const { record_hash: _recordHash, record_hash_version: _recordVersion, context: attribution, ...closure } = entries.at(-1)!;
      expect(attribution).toMatchObject({ transaction_compensation: { transaction_id: "replanned" } });
      entries[entries.length - 1] = hashing.sealHistoryRecord(closure as never) as unknown as Record<string, unknown>;
      await writeFile(historyPath(pmPath, "pm-alpha"), `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
      await expect(client.commitItemMutations({ transactionId: "replanned", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] }))
        .rejects.toMatchObject({ context: { code: "transaction_create_compensated", item_id: "pm-alpha" } });
    });
  });

  it("replays committed batches with and without create rows after the workspace prefix changes", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Alpha", type: "Task" });
      const closeRows: BulkItemMutation[] = [{ op: "close", id: "pm-alpha", reason: "Done" }];
      const createRows: BulkItemMutation[] = [{ op: "create", id: "beta", options: { title: "Beta", type: "Task" } }];
      await client.commitItemMutations({ transactionId: "close-only", mutations: closeRows });
      await client.commitItemMutations({ transactionId: "create-batch", mutations: createRows });
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      expect(await client.commitItemMutations({ transactionId: "close-only", mutations: closeRows })).toMatchObject({ status: "committed", recovered: true });
      // A replay resolves no id: it returns the receipt the batch committed under its recorded prefix.
      const replayed = await client.commitItemMutations({ transactionId: "create-batch", mutations: createRows });
      expect(replayed).toMatchObject({ status: "committed", recovered: true });
      expect(Object.values(replayed.results)).toEqual([{ id: "pm-beta", op: "create", disposition: "applied" }]);
      await expect(client.get("task-beta")).rejects.toThrow();
    });
  });

  it("refuses to resume an unfinished update batch after a prefix change would point its row at another item", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Alpha", type: "Task" });
      const rows: BulkItemMutation[] = [{ op: "update", id: "alpha", options: { title: "Imported title" } }];
      await expect(client.commitItemMutations({ transactionId: "update-resume", mutations: rows, onTransition: (event) => {
        if (event.transition === "prepared") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      await client.create({ id: "alpha", title: "Another item", type: "Task", author: "peer" });
      const before = await readFile(historyPath(pmPath, "task-alpha"), "utf8");
      await expect(client.commitItemMutations({ transactionId: "update-resume", mutations: rows })).rejects.toMatchObject({ context: { code: "transaction_plan_mismatch" } });
      expect(await readFile(historyPath(pmPath, "task-alpha"), "utf8")).toBe(before);
      expect((await client.get("pm-alpha")).item.title).toBe("Alpha");
    });
  });

  it("refuses a resume after a prefix change even when the journal's retained rows were emptied", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const rows: BulkItemMutation[] = [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }];
      await expect(client.commitItemMutations({ transactionId: "emptied", mutations: rows, onTransition: (event) => {
        if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      const journal = await readJournalFile<{ recoveryData: { mutations: unknown[] } }>(journalPath(pmPath, "emptied"));
      journal.recoveryData.mutations = [];
      await writeJournalFile(journalPath(pmPath, "emptied"), journal);
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      // The supplied create row, which the coordinator matches to the journal's step id, decides that the prefix matters.
      await expect(client.commitItemMutations({ transactionId: "emptied", mutations: rows })).rejects.toMatchObject({ context: { code: "transaction_plan_mismatch" } });
      await expect(client.get("task-alpha")).rejects.toThrow();
    });
  });

  it("leaves a dependent stored under the fallback spelling of a rollback target blocked and unwritten", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ transactionId: "unblock", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }], onTransition: (event) => {
        if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      // A dependent whose id is the spelling pm-alpha resolves to under the prefix the workspace changes to.
      await client.create({ id: "next-pm-alpha", title: "Dependent", type: "Task", author: "peer" });
      await client.update("pm-next-pm-alpha", { status: "blocked", blockedBy: "pm-alpha", blockedReason: "waiting", author: "peer" });
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "pm-next-" });
      const dependent = await readFile(historyPath(pmPath, "pm-next-pm-alpha"), "utf8");
      expect((await client.itemTransactions.abandon("unblock", { reason: "Re-plan" })).journal.status).toBe("abandoned");
      expect((await client.get("pm-alpha")).item.status).toBe("closed");
      // A rollback close completes no work, so it writes nothing to another writer's dependent of the retired item.
      expect((await client.get("pm-next-pm-alpha")).item.status).toBe("blocked");
      expect(await readFile(historyPath(pmPath, "pm-next-pm-alpha"), "utf8")).toBe(dependent);
    });
  });

  it("adopts a fresh batch's canonical item without reading another item's history at the row's exact spelling", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Unrelated", type: "Task", author: "peer" });
      await client.delete("pm-alpha", { force: true, author: "peer" });
      // The unrelated deleted item's retained history is unreadable (a merge left conflict markers in it).
      await appendFile(historyPath(pmPath, "pm-alpha"), "<<<<<<< HEAD\n");
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      await client.create({ id: "pm-alpha", title: "Live item", type: "Task", author: "peer" });
      expect(Object.values((await client.commitItemMutations({ transactionId: "fresh", mutations: [{ op: "create", id: "pm-alpha", options: { title: "Imported", type: "Task" } }] })).results))
        .toEqual([{ id: "task-pm-alpha", op: "create", disposition: "adopted" }]);
    });
  });

  it("restores an update's own item when a prefix change mid-batch stops a later create", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "target", title: "Original", type: "Task" });
      await expect(client.commitItemMutations({ transactionId: "mid-prefix", mutations: [
        { op: "update", id: "target", options: { title: "Imported" } },
        { op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } },
      ], onTransition: async (event) => {
        if (event.transition === "step_recorded" && event.stepId?.startsWith("1-update")) await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      } })).rejects.toMatchObject({ context: { code: "transaction_plan_mismatch" } });
      expect((await readItemTransaction(pmPath, "mid-prefix"))?.journal.status).toBe("compensated");
      expect((await client.get("pm-target")).item.title).toBe("Original");
    });
  });

  /** Interrupt a create batch, then rewrite its journal as the previous pm version wrote it: createCompensation without createConflict or idPrefix. */
  async function legacyJournal(pmPath: string, client: PmClient, transactionId: string, mutations: BulkItemMutation[], at: string, extra: Partial<Parameters<PmClient["commitItemMutations"]>[0]> = {}): Promise<void> {
    await expect(client.commitItemMutations({ transactionId, mutations, ...extra, onTransition: (event) => {
      if (event.transition === at) throw new WorkspaceTransactionInterruptedError("Crash");
    } })).rejects.toThrow("Crash");
    const journal = await readJournalFile<{ recoveryData: Record<string, unknown>; results: Record<string, Record<string, unknown>> }>(journalPath(pmPath, transactionId));
    delete journal.recoveryData.idPrefix;
    delete journal.recoveryData.createConflict;
    for (const result of Object.values(journal.results)) delete result.disposition;
    await writeJournalFile(journalPath(pmPath, transactionId), journal);
  }

  it("adopts the live item a legacy resume chose although a peer deletes it right after the resolver reads it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      const mutations: BulkItemMutation[] = [{ op: "create", id: "Legacy.1", options: { title: "Alpha", type: "Task" } }];
      await legacyJournal(pmPath, client, "legacy-case", mutations, "prepared");
      // Two live items another writer holds, at names that stay apart on any filesystem: the row's exact spelling, then its canonical id.
      await importItem(pmPath, "Legacy.1", "Exact");
      await importItem(pmPath, "pm-legacy.1", "Canonical");
      const proofs = await import("../../../../src/sdk/history-read.js");
      const read = proofs.readHistoryEntries;
      let raced = false;
      // The legacy resolver reads Legacy.1 and then its ownership history; the peer deletes it right after that read.
      vi.spyOn(proofs, "readHistoryEntries").mockImplementation(async (...args) => {
        const entries = await read(...args);
        if (!raced && args[1] === "Legacy.1") { raced = true; await peer.delete("Legacy.1", { force: true }); }
        return entries;
      });
      const outcome = await client.commitItemMutations({ transactionId: "legacy-case", mutations }).then((committed) => Object.values(committed.results), (error: unknown) => (error as { context?: { code?: string } }).context?.code);
      expect(raced).toBe(true);
      expect(outcome).toEqual([{ id: "Legacy.1", op: "create", disposition: "adopted" }]);
    });
  });

  it("starts the fresh attempt after finishing a legacy journal's rollback under the current prefix", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = { transactionId: "legacy-rollback", createCompensation: "delete" as const, mutations: [
        { op: "create", id: "pm-alpha", options: { title: "Alpha", type: "Task" } },
        { op: "update", id: "pm-missing", options: { title: "Fails" } },
      ] satisfies BulkItemMutation[] };
      await legacyJournal(pmPath, client, batch.transactionId, batch.mutations, "step_compensating", { createCompensation: "delete" });
      expect((await readItemTransaction(pmPath, "legacy-rollback"))?.journal.status).toBe("compensating");
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      // The resume finishes the legacy rollback (deleting pm-alpha), then starts a fresh attempt, interrupted after its create.
      await expect(client.commitItemMutations({ ...batch, onTransition: (event) => {
        if (event.transition === "step_applied" && event.attempt === 2) throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      expect((await readItemTransaction(pmPath, "legacy-rollback"))?.journal).toMatchObject({ status: "applying", recoveryData: { idPrefix: "task-" } });
      expect((await client.get("task-pm-alpha")).item.title).toBe("Alpha");
      // Abandoning the fresh attempt finds what it created under the prefix its journal records.
      expect((await client.itemTransactions.abandon("legacy-rollback", { reason: "Re-plan" })).journal.status).toBe("abandoned");
      for (const id of ["pm-alpha", "task-pm-alpha"]) await expect(client.get(id)).rejects.toThrow();
    });
  });

  it("refuses to abandon a legacy started create whose row now names another writer's untouched item", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const rows = [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[];
      await legacyJournal(pmPath, client, "legacy-foreign", rows, "step_applied", { createCompensation: "delete" });
      expect((await client.get("pm-alpha")).item.title).toBe("Alpha");
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      await client.create({ id: "task-alpha", title: "Peer", type: "Task", author: "peer" });
      // The journal recorded no prefix, so its row resolves under task-: an untouched item there does not show that the
      // started row wrote nothing, and the step's own pm-alpha is still live.
      const refusal = await client.itemTransactions.abandon("legacy-foreign", { reason: "Re-plan" }).catch((error: unknown) => error);
      expect(JSON.stringify(refusal)).toContain("transaction_partial_mutation");
      expect((await readItemTransaction(pmPath, "legacy-foreign"))?.journal.status).not.toBe("abandoned");
      expect((await client.get("pm-alpha")).item.title).toBe("Alpha");
      expect((await client.get("task-alpha")).item.title).toBe("Peer");
    });
  });

  it("keeps a legacy journal's completed adoption of the item at the row's exact spelling", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Existing", type: "Task", author: "peer" });
      const rows: BulkItemMutation[] = [{ op: "create", id: "pm-alpha", options: { title: "Imported", type: "Task" } }];
      await legacyJournal(pmPath, client, "legacy-adopt", rows, "committing");
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      const committed = await client.commitItemMutations({ transactionId: "legacy-adopt", mutations: rows });
      expect(committed.status).toBe("committed");
      expect(Object.values(committed.results).map((result) => result.id)).toEqual(["pm-alpha"]);
      await expect(client.get("task-pm-alpha")).rejects.toThrow();
    });
  });

  it("rolls back a legacy journal's own create although the canonical id's unrelated history is unreadable", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await legacyJournal(pmPath, client, "legacy-unreadable", [{ op: "create", id: "pm-alpha", options: { title: "Alpha", type: "Task" } }], "step_applied");
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      await client.create({ id: "pm-alpha", title: "Unrelated", type: "Task", author: "peer" });
      await appendFile(historyPath(pmPath, "task-pm-alpha"), "<<<<<<< HEAD\n");
      expect((await client.itemTransactions.abandon("legacy-unreadable", { reason: "Re-plan" })).journal.status).toBe("abandoned");
      expect((await client.get("pm-alpha")).item.status).toBe("closed");
    });
  });

  it("resolves a legacy create to its canonical id when neither spelling holds an item, and refuses when the exact spelling's history is unreadable", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const rows = (id: string): BulkItemMutation[] => [{ op: "create", id, options: { title: "Fresh", type: "Task" } }];
      await legacyJournal(pmPath, client, "legacy-fresh", rows("pm-fresh"), "prepared");
      await client.create({ id: "gone", title: "Unrelated", type: "Task", author: "peer" });
      await client.delete("pm-gone", { force: true, author: "peer" });
      await appendFile(historyPath(pmPath, "pm-gone"), "<<<<<<< HEAD\n");
      await legacyJournal(pmPath, client, "legacy-blocked", rows("pm-gone"), "prepared");
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      expect(Object.values((await client.commitItemMutations({ transactionId: "legacy-fresh", mutations: rows("pm-fresh") })).results)).toEqual([{ id: "task-pm-fresh", op: "create", disposition: "applied" }]);
      // The unreadable stream at the exact spelling could be this step's own create, so the row is not resolved past it.
      await expect(client.commitItemMutations({ transactionId: "legacy-blocked", mutations: rows("pm-gone") })).rejects.toThrow();
      await expect(client.get("task-pm-gone")).rejects.toThrow();
    });
  });

  it("refuses a rollback receipt whose recorded storage id is not a well-formed item id", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "target", title: "Original", type: "Task" });
      for (const [transactionId, damaged] of [["path-id", "../escape"], ["number-id", 7]] as const) {
        await expect(client.commitItemMutations({ transactionId, mutations: [{ op: "update", id: "target", options: { title: `Imported ${transactionId}` } }], onTransition: (event) => {
          if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
        } })).rejects.toThrow("Crash");
        const journal = await readJournalFile<{ compensationData: Record<string, Record<string, unknown>> }>(journalPath(pmPath, transactionId));
        for (const receipt of Object.values(journal.compensationData)) receipt.target_id = damaged;
        await writeJournalFile(journalPath(pmPath, transactionId), journal);
        await expect(client.itemTransactions.abandon(transactionId, { reason: "Re-plan" })).rejects.toMatchObject({ context: { code: "transaction_journal_invalid" } });
        expect((await readItemTransaction(pmPath, transactionId))?.journal.status).toBe("compensating");
        await client.update("target", { title: "Original" });
      }
    });
  });

  it("resolves a legacy mixed-case create row in the store's lookup order", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Old prefix item", type: "Task", author: "peer" });
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      await client.create({ id: "pm-alpha", title: "Canonical item", type: "Task", author: "peer" });
      const rows: BulkItemMutation[] = [{ op: "create", id: "PM-ALPHA", options: { title: "Imported", type: "Task" } }];
      await legacyJournal(pmPath, client, "legacy-case", rows, "prepared");
      // On a case-sensitive filesystem the written spelling names no file, so the canonical id comes before the lowercase
      // spelling. On a case-insensitive one it names pm-alpha itself, which the version that wrote the journal found first.
      const aliased = await readFile(path.join(pmPath, "tasks", "PM-ALPHA.toon")).then(() => true, () => false);
      expect(Object.values((await client.commitItemMutations({ transactionId: "legacy-case", mutations: rows })).results)).toEqual([{ id: aliased ? "pm-alpha" : "task-pm-alpha", op: "create", disposition: "adopted" }]);
    });
  });

  it("rolls back a legacy journal's own create although the canonical id is stored ambiguously", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await legacyJournal(pmPath, client, "legacy-ambiguous", [{ op: "create", id: "pm-alpha", options: { title: "Alpha", type: "Task" } }], "step_applied");
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      await client.create({ id: "pm-alpha", title: "Unrelated", type: "Task", author: "peer" });
      await writeFile(path.join(pmPath, "tasks", "task-pm-alpha.md"), "duplicate");
      expect((await client.itemTransactions.abandon("legacy-ambiguous", { reason: "Re-plan" })).journal.status).toBe("abandoned");
      expect((await client.get("pm-alpha")).item.status).toBe("closed");
    });
  });

  it("rolls back an update of an imported item whose stored id create would not accept", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      for (const [index, id] of ["pm-legacy.1.2", "Tokenwerk-A1"].entries()) {
        await importItem(pmPath, id, "Original");
        await expect(client.commitItemMutations({ transactionId: `imported-update-${index}`, mutations: [{ op: "update", id, options: { title: "Changed" } }], onTransition: (event) => {
          if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
        } })).rejects.toThrow("Crash");
        expect((await client.itemTransactions.abandon(`imported-update-${index}`, { reason: "Re-plan" })).journal.status).toBe("abandoned");
        expect((await client.get(id)).item.title).toBe("Original");
      }
    });
  });

  it("adopts an imported item whose stored id create would not accept, in a fresh batch and as a legacy journal's version did", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importItem(pmPath, "pm-legacy.1.2", "Imported dotted");
      await importItem(pmPath, "Tokenwerk-A1", "Imported mixed case");
      const dotted = { op: "create", id: "legacy.1.2", options: { title: "Row", type: "Task" } } satisfies BulkItemMutation;
      expect(Object.values((await client.commitItemMutations({ transactionId: "fresh-dotted", mutations: [dotted] })).results)).toEqual([{ id: "pm-legacy.1.2", op: "create", disposition: "adopted" }]);
      const rows: BulkItemMutation[] = [dotted, { op: "create", id: "Tokenwerk-A1", options: { title: "Row", type: "Task" } }];
      await legacyJournal(pmPath, client, "legacy-dotted", rows, "prepared");
      // The version that wrote the journal found each item by the row id as written.
      expect(Object.values((await client.commitItemMutations({ transactionId: "legacy-dotted", mutations: rows })).results)).toEqual([
        { id: "pm-legacy.1.2", op: "create", disposition: "adopted" },
        { id: "Tokenwerk-A1", op: "create", disposition: "adopted" },
      ]);
      await expect(client.get("pm-tokenwerk-a1")).rejects.toThrow();
    });
  });

  it("rolls back an update to exactly the recorded storage id, never another item the store's lookup reaches from it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importItem(pmPath, "#Beta", "Original hash item");
      await importItem(pmPath, "beta", "Peer item");
      await client.update("beta", { title: "Peer edit", author: "peer" });
      const peerHistory = await readFile(historyPath(pmPath, "beta"), "utf8");
      // The row's lookup strips one leading # and finds the item stored as #Beta; a lookup of #Beta itself reaches beta.
      await expect(client.commitItemMutations({ transactionId: "hash-update", mutations: [{ op: "update", id: "##Beta", options: { title: "Changed" } }], onTransition: (event) => {
        if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      expect((await client.itemTransactions.abandon("hash-update", { reason: "Re-plan" })).journal.status).toBe("abandoned");
      expect((await client.get("##Beta")).item).toMatchObject({ id: "#Beta", title: "Original hash item" });
      expect(await readFile(historyPath(pmPath, "beta"), "utf8")).toBe(peerHistory);
    });
  });

  it("closes and releases exactly the item a hash-spelled row reaches, never another item the located id normalizes to", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      for (const [id, title] of [["#Beta", "Hash item"], ["beta", "Peer item"]]) {
        const document = importedDocument(id, title);
        await expect(commitImportedItem({
          pmRoot: pmPath, id, itemPath: getItemPath(pmPath, "Task", id, "toon"), document: { ...document, metadata: { ...document.metadata, assignee: "agent-x" } } as never,
          author: "peer", message: "Import", settings: await readSettings(pmPath), conflictWarningPrefix: "spec_import_lock_conflict",
        })).resolves.toMatchObject({ committed: true });
      }
      const peerHistory = await readFile(historyPath(pmPath, "beta"), "utf8");
      // The row's lookup strips one leading # and reaches #Beta; a second lookup of #Beta itself would reach beta.
      await client.commitItemMutations({ transactionId: "hash-release", mutations: [{ op: "release", id: "##Beta", options: { force: true } }] });
      await client.commitItemMutations({ transactionId: "hash-close", mutations: [{ op: "close", id: "##Beta", reason: "Done" }] });
      const hashItem = (await client.get("##Beta")).item;
      expect(hashItem).toMatchObject({ id: "#Beta", status: "closed" });
      expect(hashItem.assignee).toBeUndefined();
      expect((await client.get("beta")).item).toMatchObject({ id: "beta", status: "open", assignee: "agent-x" });
      expect(await readFile(historyPath(pmPath, "beta"), "utf8")).toBe(peerHistory);
    });
  });

  it("judges a hash-spelled update's parent against the row's own operand, so a distinct item may be its parent", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importItem(pmPath, "#Beta", "Hash item");
      await client.create({ id: "beta", title: "Parent", type: "Task", author: "peer" });
      // pm-beta is another item: the row's operand ##Beta reaches #Beta, while #Beta itself would normalize to pm-beta.
      const rows: BulkItemMutation[] = [{ op: "update", id: "##Beta", options: { parent: "pm-beta" } }];
      await expect(client.previewItemMutations({ transactionId: "hash-parent", mutations: rows })).resolves.toBeDefined();
      await client.commitItemMutations({ transactionId: "hash-parent", mutations: rows });
      expect((await client.get("##Beta")).item).toMatchObject({ id: "#Beta", parent: "pm-beta" });
      expect((await client.get("pm-beta")).item.parent).toBeUndefined();
    });
  });

  /**
   * What a lookup of #Beta reaches outside any exact scope: the peer item beta. A case-insensitive filesystem
   * (macOS, Windows) matches the stripped spelling Beta to beta's file and reports that spelling as the id, so the
   * scoped lookups are compared with this unscoped one rather than with a literal case.
   */
  async function unscopedHashBetaLookup(pmPath: string, settings: Awaited<ReturnType<typeof readSettings>>, typeToFolder: Record<string, string>): Promise<string | undefined> {
    const id = (await locateItem(pmPath, "#Beta", settings.id_prefix, settings.item_format, typeToFolder))?.id;
    expect(id?.toLowerCase()).toBe("beta");
    return id;
  }

  it("lets a mutation guard resolve its own operands normally inside an exact write scope", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await importItem(pmPath, "#Beta", "Hash item");
      await importItem(pmPath, "beta", "Peer item");
      const settings = await readSettings(pmPath);
      const typeToFolder = resolveItemTypeRegistry(settings, []).type_to_folder;
      const guardSdk = createMutationGuardSdk({ pmRoot: pmPath, settings, typeToFolder });
      const standalone = await guardSdk.get("#Beta");
      // The scope pins the write's lookup of #Beta to its file; a guard's read of the same spelling resolves as it would
      // for a standalone write, reaching beta.
      const scoped = await runWithExactItemLookup(pmPath, "#Beta", async () => ({
        write: (await locateItem(pmPath, "#Beta", settings.id_prefix, settings.item_format, typeToFolder))?.id,
        guard: (await guardSdk.get("#Beta"))?.item.id,
      }));
      const outside = await unscopedHashBetaLookup(pmPath, settings, typeToFolder);
      expect(standalone?.item.id).toBe("beta");
      expect(scoped).toEqual({ write: "#Beta", guard: "beta" });
      // An onRead hook that runs during the guard's read and makes its own lookup resolves it normally too.
      const extensions = await import("../../../../src/core/extensions/index.js");
      const nested: Array<string | undefined> = [];
      vi.spyOn(extensions, "runActiveOnReadHooks").mockImplementation(async () => {
        nested.push((await locateItem(pmPath, "#Beta", settings.id_prefix, settings.item_format, typeToFolder))?.id);
      });
      await runWithExactItemLookup(pmPath, "#Beta", () => guardSdk.get("#Beta"));
      expect(nested).toEqual([outside]);
      // So does one made while the guard lists items, which dispatches read hooks only when one is registered.
      nested.length = 0;
      vi.spyOn(extensions, "hasActiveOnReadHooks").mockReturnValue(true);
      await runWithExactItemLookup(pmPath, "#Beta", () => guardSdk.list());
      vi.restoreAllMocks();
      expect(nested.length).toBeGreaterThan(0);
      expect(new Set(nested)).toEqual(new Set([outside]));
    });
  });

  it("classifies a guard's rejection outside the row's exact lookup scope", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await importItem(pmPath, "#Beta", "Hash item");
      await importItem(pmPath, "beta", "Peer item");
      const settings = await readSettings(pmPath);
      const typeToFolder = resolveItemTypeRegistry(settings, []).type_to_folder;
      // The guard rejects with a proxied error whose prototype trap looks up #Beta: classifying the rejection runs it.
      await writeTestExtension({
        root: path.join(pmPath, "extensions", "scope-reject"),
        name: "scope-reject",
        manifestOverrides: { capabilities: ["hooks"] },
        entrySource: `export default {
  activate(api) {
    api.hooks.beforeMutation(() => {
      throw new Proxy(new Error("denied"), { getPrototypeOf(target) { globalThis.__pmExactScopeProbe?.(); return Reflect.getPrototypeOf(target); } });
    });
  }
};
`,
      });
      const resolved: Array<string | undefined> = [];
      const pending: Array<Promise<void>> = [];
      const store = globalThis as Record<string, unknown>;
      store.__pmExactScopeProbe = () => {
        pending.push(locateItem(pmPath, "#Beta", settings.id_prefix, settings.item_format, typeToFolder).then((located) => { resolved.push(located?.id); }));
      };
      try {
        await expect(new PmClient({ pmRoot: pmPath, author: "agent-batch" }).commitItemMutations({
          transactionId: "reject-scope", mutations: [{ op: "update", id: "##Beta", options: { title: "Renamed" } }],
        })).rejects.toMatchObject({ context: { code: "extension_mutation_guard_failed" } });
      } finally {
        delete store.__pmExactScopeProbe;
      }
      await Promise.all(pending);
      expect(resolved.length).toBeGreaterThan(0);
      expect(new Set(resolved)).toEqual(new Set([await unscopedHashBetaLookup(pmPath, settings, typeToFolder)]));
      expect((await new PmClient({ pmRoot: pmPath, author: "reader", noExtensions: true }).get("##Beta")).item.title).toBe("Hash item");
    });
  });

  it("runs the hooks and guards a batch's own reads and writes dispatch outside the row's exact lookup scope", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await importItem(pmPath, "#Beta", "Hash item");
      await importItem(pmPath, "beta", "Peer item");
      const settings = await readSettings(pmPath);
      const typeToFolder = resolveItemTypeRegistry(settings, []).type_to_folder;
      // A project extension whose hooks and guard each look up #Beta themselves, through a probe the spec arms.
      await writeTestExtension({
        root: path.join(pmPath, "extensions", "scope-probe"),
        name: "scope-probe",
        manifestOverrides: { capabilities: ["hooks"] },
        // The onRead hook also returns a thenable whose then() looks up #Beta, and the guard's decision reads allow
        // through a getter that does: extension code the runtime runs after the call returns.
        entrySource: `export default {
  activate(api) {
    const probe = (hook) => globalThis.__pmExactScopeProbe?.(hook);
    api.hooks.onRead(() => { probe("onRead"); return { then(resolve) { probe("onReadThen"); resolve(); } }; });
    api.hooks.onWrite(() => probe("onWrite"));
    api.hooks.beforeMutation(async () => { await probe("guard"); return { get allow() { probe("decision"); return true; } }; });
  }
};
`,
      });
      const resolved: Record<string, Array<string | undefined>> = { onRead: [], onReadThen: [], onWrite: [], guard: [], decision: [] };
      const pending: Array<Promise<void>> = [];
      const store = globalThis as Record<string, unknown>;
      // The lookup starts when the probe is called, so it reads the scope the calling extension code runs in.
      store.__pmExactScopeProbe = (hook: string) => {
        const lookup = locateItem(pmPath, "#Beta", settings.id_prefix, settings.item_format, typeToFolder).then((located) => {
          resolved[hook]?.push(located?.id);
        });
        pending.push(lookup);
        return lookup;
      };
      try {
        // The row ##Beta reaches #Beta under its exact scope; each hook's own lookup of #Beta reaches beta, as outside it.
        await new PmClient({ pmRoot: pmPath, author: "agent-batch" }).commitItemMutations({
          transactionId: "hook-scope", mutations: [{ op: "update", id: "##Beta", options: { title: "Renamed" } }],
        });
      } finally {
        delete store.__pmExactScopeProbe;
      }
      await Promise.all(pending);
      const outside = await unscopedHashBetaLookup(pmPath, settings, typeToFolder);
      for (const hook of ["onRead", "onReadThen", "onWrite", "guard", "decision"]) {
        expect(resolved[hook]?.length, hook).toBeGreaterThan(0);
        expect(new Set(resolved[hook]), hook).toEqual(new Set([outside]));
      }
      const client = new PmClient({ pmRoot: pmPath, author: "reader", noExtensions: true });
      expect((await client.get("##Beta")).item).toMatchObject({ id: "#Beta", title: "Renamed" });
      expect((await client.get("beta")).item).toMatchObject({ id: "beta", title: "Peer item" });
    });
  });

  it("keeps an update that routes to close on exactly the item a hash-spelled row reaches", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importItem(pmPath, "#Beta", "Hash item");
      await importItem(pmPath, "beta", "Peer item");
      const peerHistory = await readFile(historyPath(pmPath, "beta"), "utf8");
      // Setting the close status routes the update to close, which looks the located #Beta up again.
      await client.commitItemMutations({ transactionId: "hash-update-close", mutations: [{ op: "update", id: "##Beta", options: { status: "closed", closeReason: "Done" } }] });
      expect((await client.get("##Beta")).item).toMatchObject({ id: "#Beta", status: "closed" });
      expect((await client.get("beta")).item).toMatchObject({ id: "beta", status: "open" });
      expect(await readFile(historyPath(pmPath, "beta"), "utf8")).toBe(peerHistory);
    });
  });

  it("rolls back an update of an item whose stored id normalizes to no storage file", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importItem(pmPath, "#.", "Original");
      await expect(client.commitItemMutations({ transactionId: "dot-update", mutations: [{ op: "update", id: "##.", options: { title: "Changed" } }], onTransition: (event) => {
        if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      expect((await client.itemTransactions.abandon("dot-update", { reason: "Re-plan" })).journal.status).toBe("abandoned");
      expect((await client.get("##.")).item).toMatchObject({ id: "#.", title: "Original" });
    });
  });

  it("binds a legacy create's rollback to the spelling create wrote when the written spelling aliases it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await legacyJournal(pmPath, client, "legacy-alias", [{ op: "create", id: "PM-ALPHA", options: { title: "Alpha", type: "Task" } }], "step_applied", { createCompensation: "delete" });
      // The written spelling names the same item file and stream, as on a case-insensitive filesystem.
      await aliasCaseInsensitively(path.join(pmPath, "tasks", "pm-alpha.toon"), path.join(pmPath, "tasks", "PM-ALPHA.toon"));
      await aliasCaseInsensitively(historyPath(pmPath, "pm-alpha"), historyPath(pmPath, "PM-ALPHA"));
      expect((await client.itemTransactions.abandon("legacy-alias", { reason: "Re-plan" })).journal.status).toBe("abandoned");
      await expect(readFile(path.join(pmPath, "tasks", "pm-alpha.toon"))).rejects.toMatchObject({ code: "ENOENT" });
      // The compensation delete carries the attribution a later exact retry needs to re-apply it.
      expect((await readHistoryEntries(historyPath(pmPath, "pm-alpha"), "pm-alpha")).at(-1)).toMatchObject({ op: "delete", context: { transaction_compensation: { transaction_id: "legacy-alias" } } });
    });
  });

  it("reports the stored item's own id when a legacy row adopts it through a spelling that aliases it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Peer item", type: "Task", author: "peer" });
      await aliasCaseInsensitively(path.join(pmPath, "tasks", "pm-alpha.toon"), path.join(pmPath, "tasks", "PM-ALPHA.toon"));
      await aliasCaseInsensitively(historyPath(pmPath, "pm-alpha"), historyPath(pmPath, "PM-ALPHA"));
      const rows: BulkItemMutation[] = [{ op: "create", id: "PM-ALPHA", options: { title: "Row", type: "Task" } }];
      await legacyJournal(pmPath, client, "legacy-adopt-alias", rows, "prepared");
      const preview = await client.previewItemMutations({ transactionId: "legacy-adopt-alias", mutations: rows });
      expect(preview.records.map((record) => record.id)).toEqual(["pm-alpha"]);
      expect(Object.values((await client.commitItemMutations({ transactionId: "legacy-adopt-alias", mutations: rows })).results)).toEqual([{ id: "pm-alpha", op: "create", disposition: "adopted" }]);
    });
  });

  it("previews an adopted item by its storage id when its embedded id differs from it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Peer item", type: "Task", author: "peer" });
      const itemFile = path.join(pmPath, "tasks", "pm-alpha.toon");
      const stored = await readFile(itemFile, "utf8");
      const damaged = stored.replace(/^(\s*id:\s*)pm-alpha$/mu, "$1PM-ALPHA");
      expect(damaged).not.toBe(stored);
      await writeFile(itemFile, damaged);
      const rows = [{ op: "create", id: "alpha", options: { title: "Row", type: "Task" } }] satisfies BulkItemMutation[];
      // The outcome names the embedded id; the staged record is read from the file the row's identity names.
      const preview = await client.previewItemMutations({ transactionId: "embedded", mutations: rows });
      expect(preview.records.map((record) => [record.id, record.item.title])).toEqual([["PM-ALPHA", "Peer item"]]);
      expect(Object.values((await client.commitItemMutations({ transactionId: "embedded", mutations: rows })).results)).toEqual([{ id: "PM-ALPHA", op: "create", disposition: "adopted" }]);
    });
  });

  it("previews a non-create row by its own id when the item's embedded id differs from its storage id", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Peer item", type: "Task", author: "peer" });
      const itemFile = path.join(pmPath, "tasks", "pm-alpha.toon");
      await writeFile(itemFile, (await readFile(itemFile, "utf8")).replace(/^(\s*id:\s*)pm-alpha$/mu, "$1PM-ALPHA"));
      // Releasing an unclaimed item writes nothing; the record is the one the row's id resolves to, as its apply found.
      const preview = await client.previewItemMutations({ transactionId: "release", mutations: [{ op: "release", id: "alpha" }] });
      expect(preview.records.map((record) => [record.id, record.item.title])).toEqual([["PM-ALPHA", "Peer item"]]);
    });
  });

  it("previews an update by the item it changed though a later row creates the id's canonical spelling", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importItem(pmPath, "alpha", "Imported");
      // The update reaches the import through the normalized spelling; the create then writes pm-alpha, which a lookup
      // of the same row id would reach first on a case-sensitive filesystem.
      const preview = await client.previewItemMutations({ transactionId: "later-create", mutations: [
        { op: "update", id: "ALPHA", options: { title: "Updated" } },
        { op: "create", id: "ALPHA", options: { title: "Row", type: "Task" } },
      ] });
      expect(preview.records.map((record) => [record.id, record.execution, record.item.title])).toEqual([["alpha", "applied", "Updated"], ["pm-alpha", "applied", "Row"]]);
    });
  });

  it("previews a fresh attempt's create by the identity it wrote, not one the finished legacy rollback judged", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = { transactionId: "legacy-preview", createCompensation: "delete" as const, mutations: [
        { op: "create", id: "pm-alpha", options: { title: "Alpha", type: "Task" } },
        { op: "update", id: "pm-missing", options: { title: "Updated" } },
      ] satisfies BulkItemMutation[] };
      await legacyJournal(pmPath, client, batch.transactionId, batch.mutations, "step_compensating", { createCompensation: "delete" });
      await client.create({ id: "missing", title: "Missing", type: "Task", author: "peer" });
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "task-" });
      // The rollback inspects and deletes pm-alpha; the fresh attempt then writes task-pm-alpha, the record it reports.
      const preview = await client.previewItemMutations(batch);
      expect(preview.records.map((record) => [record.id, record.execution, record.item.title])).toEqual([["task-pm-alpha", "applied", "Alpha"], ["pm-missing", "applied", "Updated"]]);
    });
  });

  it("resolves a legacy create row by its written spelling first though it differs from the canonical id only in case", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importItem(pmPath, "PM-Alpha", "Imported mixed case");
      const rows: BulkItemMutation[] = [{ op: "create", id: "PM-Alpha", options: { title: "Row", type: "Task" } }];
      await legacyJournal(pmPath, client, "legacy-case-only", rows, "prepared");
      expect(Object.values((await client.commitItemMutations({ transactionId: "legacy-case-only", mutations: rows })).results)).toEqual([{ id: "PM-Alpha", op: "create", disposition: "adopted" }]);
      // Directory entries, not a read: on a case-insensitive filesystem pm-alpha.jsonl would name the imported stream.
      expect((await readdir(path.join(pmPath, "history"))).filter((name) => name.toLowerCase() === "pm-alpha.jsonl")).toEqual(["PM-Alpha.jsonl"]);
    });
  });

  it("reports the staged record at exactly the storage id a legacy create row adopted", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importItem(pmPath, "#Beta", "Imported hash item");
      await importItem(pmPath, "beta", "Peer item");
      const rows: BulkItemMutation[] = [{ op: "create", id: "##Beta", options: { title: "Row", type: "Task" } }];
      await legacyJournal(pmPath, client, "legacy-hash", rows, "prepared");
      const preview = await client.previewItemMutations({ transactionId: "legacy-hash", mutations: rows });
      expect(preview.records.map((record) => [record.id, record.item.title])).toEqual([["#Beta", "Imported hash item"]]);
      expect(Object.values((await client.commitItemMutations({ transactionId: "legacy-hash", mutations: rows })).results)).toEqual([{ id: "#Beta", op: "create", disposition: "adopted" }]);
    });
  });

  it.each(["adopt", "refuse"] as const)("refuses a placeholder create row as create does, though its normalized id is live, under %s", async (createConflict) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "pm-none", title: "Live item", type: "Task", author: "peer" });
      const before = await readFile(historyPath(pmPath, "pm-none"), "utf8");
      await expect(client.commitItemMutations({ transactionId: `placeholder-${createConflict}`, createConflict, mutations: [{ op: "create", id: "none", options: { title: "Row", type: "Task" } }] })).rejects.toThrow("--id must not be empty or use a placeholder token");
      expect(await readFile(historyPath(pmPath, "pm-none"), "utf8")).toBe(before);
    });
  });

  it("leaves an item another writer imported at a strict row's id alone while rolling back the rows the batch applied", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await injectBeforeApply(pmPath, "import-race", "2-create-beta", () => importItem(pmPath, "pm-beta", "Imported by peer"));
      await expect(client.commitItemMutations({ transactionId: "import-race", createConflict: "refuse", createCompensation: "delete", mutations: [
        { op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } },
        { op: "create", id: "beta", options: { title: "Beta", type: "Task" } },
      ] })).rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "pm-beta" } });
      expect((await readItemTransaction(pmPath, "import-race"))?.journal.status).toBe("compensated");
      await expect(client.get("alpha")).rejects.toThrow();
      expect((await client.get("beta")).item.title).toBe("Imported by peer");
      expect((await readHistoryEntries(historyPath(pmPath, "pm-beta"), "pm-beta")).map((entry) => entry.op)).toEqual(["import"]);
      // The proof rests on the verifier checking the first entry against the empty document: an import that rewrote a
      // live document is no origin.
      const imported = importedDocument("pm-gamma", "Imported") as never;
      const at = { nowIso: "2026-11-16T00:00:00.000Z", author: "peer", op: "import", after: imported };
      expect(verifyHistoryEntries([createHistoryEntry({ ...at, before: { metadata: {} as never, body: "" } })], imported).ok).toBe(true);
      expect(verifyHistoryEntries([createHistoryEntry({ ...at, before: importedDocument("pm-gamma", "Live") as never })], imported).ok).toBe(false);
    });
  });

  it.each(["adopt", "refuse"] as const)("judges an item another writer imported over the step's deleted creation as theirs under %s", async (createConflict) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = { transactionId: `replaced-${createConflict}`, createConflict, mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: (event) => {
        if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      await new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true }).delete("alpha", { force: true });
      await importItem(pmPath, "pm-alpha", "Foreign import");
      const replaced = await readFile(historyPath(pmPath, "pm-alpha"), "utf8");
      // The stream still opens with this transaction's own create marker, but the item the id holds now is the import.
      const retry = client.commitItemMutations(batch);
      if (createConflict === "refuse") {
        await expect(retry).rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "pm-alpha" } });
        expect((await readItemTransaction(pmPath, batch.transactionId))?.journal.status).toBe("compensated");
      } else {
        expect(Object.values((await retry).results)).toEqual([{ id: "pm-alpha", op: "create", disposition: "adopted" }]);
      }
      expect(await readFile(historyPath(pmPath, "pm-alpha"), "utf8")).toBe(replaced);
      expect((await client.get("alpha")).item.title).toBe("Foreign import");
    });
  });

  it("adopts an item imported at a spelling create cannot write when the canonical spelling holds none", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importItem(pmPath, "legacy.1.2", "Imported");
      const rows = [{ op: "create", id: "legacy.1.2", options: { title: "Row", type: "Task" } }] satisfies BulkItemMutation[];
      // Create refuses pm-legacy.1.2, so the row can only adopt or refuse the item stored at its written spelling.
      const preview = await client.previewItemMutations({ transactionId: "dotted", mutations: rows });
      expect(preview.records.map((record) => [record.id, record.execution, record.item.title])).toEqual([["legacy.1.2", "adopted", "Imported"]]);
      expect(Object.values((await client.commitItemMutations({ transactionId: "dotted", mutations: rows })).results)).toEqual([{ id: "legacy.1.2", op: "create", disposition: "adopted" }]);
      await expect(client.commitItemMutations({ transactionId: "dotted-strict", createConflict: "refuse", mutations: rows })).rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "legacy.1.2" } });
      // The normalized spelling is the store's next lookup spelling after the one as written.
      expect(Object.values((await client.commitItemMutations({ transactionId: "dotted-upper", mutations: [{ op: "create", id: "LEGACY.1.2", options: { title: "Row", type: "Task" } }] })).results)).toEqual([{ id: "legacy.1.2", op: "create", disposition: "adopted" }]);
      // A spelling whose history outlived its item, with no live item at any spelling, refuses as reserved.
      await client.delete("legacy.1.2", { force: true });
      await expect(client.commitItemMutations({ transactionId: "dotted-deleted", mutations: rows })).rejects.toMatchObject({ context: { code: "transaction_create_reserved" } });
      // With no spelling present, the row reaches create and gets its usage refusal.
      await expect(client.commitItemMutations({ transactionId: "dotted-absent", mutations: [{ op: "create", id: "other.1.2", options: { title: "Row", type: "Task" } }] })).rejects.toThrow("letters, numbers, and dashes");
      expect(await readFile(historyPath(pmPath, "legacy.1.2"), "utf8")).toContain("Imported");
    });
  });

  it("adopts the live item at the written spelling before the canonical one, as the store's lookup reaches it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importItem(pmPath, "legacy.1.2", "Written spelling");
      await importItem(pmPath, "pm-legacy.1.2", "Canonical spelling");
      const rows = [{ op: "create", id: "legacy.1.2", options: { title: "Row", type: "Task" } }] satisfies BulkItemMutation[];
      expect((await client.get("legacy.1.2")).item.title).toBe("Written spelling");
      expect(Object.values((await client.commitItemMutations({ transactionId: "written-first", mutations: rows })).results)).toEqual([{ id: "legacy.1.2", op: "create", disposition: "adopted" }]);
    });
  });

  it("holds an update's rollback at the storage id its receipt names, not another file its embedded id names", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      // History and store agree with each other; only the embedded id names another file.
      await importMisnamedItem(pmPath, client);
      const otherBefore = await readFile(historyPath(pmPath, "pm-other"), "utf8");
      // The update appends to pm-alpha's stream, so its receipt names pm-alpha. Restore refuses a document whose embedded
      // id names another file, so the rollback stays resumable instead of skipping the restore or touching pm-other.
      await expect(client.commitItemMutations({ transactionId: "damaged-update", mutations: [
        { op: "update", id: "alpha", options: { title: "Changed" } },
        { op: "update", id: "missing", options: { title: "Fails" } },
      ] })).rejects.toThrow("compensation failed");
      const journal = (await readItemTransaction(pmPath, "damaged-update"))?.journal;
      expect(journal?.status).toBe("compensating");
      expect(Object.values(journal?.compensationData ?? {})).toEqual([expect.objectContaining({ target_id: "pm-alpha" })]);
      expect(await readFile(historyPath(pmPath, "pm-other"), "utf8")).toBe(otherBefore);
    });
  });

  it("binds an update target to the item's own id when the row's spelling aliases its file", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Alpha", type: "Task", author: "peer" });
      // The row's spelling names the same file and stream, as on a case-insensitive filesystem. Restore judges a document
      // by its own id, so a receipt naming the probe spelling would hold the rollback compensating.
      await aliasCaseInsensitively(path.join(pmPath, "tasks", "pm-alpha.toon"), path.join(pmPath, "tasks", "PM-ALPHA.toon"));
      await aliasCaseInsensitively(historyPath(pmPath, "pm-alpha"), historyPath(pmPath, "PM-ALPHA"));
      await expect(_testOnlyItemTransaction.readItemSnapshot(pmPath, "PM-ALPHA")).resolves.toMatchObject({ id: "pm-alpha", storageId: "pm-alpha" });
    });
  });

  it("reads an update target's document and storage id from one lookup, and looks it up afresh when that file vanishes", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await importItem(pmPath, "alpha", "Written spelling");
      await importItem(pmPath, "pm-alpha", "Canonical spelling");
      const store = await import("../../../../src/core/store/item-store.js");
      const locate = store.locateItem;
      let lookups = 0;
      // A peer deletes the written spelling right before the second lookup: a reader that looked the operand up twice
      // would pair that item's document with the canonical file the second lookup reaches.
      vi.spyOn(store, "locateItem").mockImplementation(async (...args) => {
        lookups += 1;
        if (lookups === 2) await rm(getItemPath(pmPath, "Task", "alpha", "toon"));
        return locate(...args);
      });
      // The lookup chose the written spelling, whose exact read now finds no file. The snapshot never pairs that read with
      // pm-alpha's file: a fresh lookup reaches pm-alpha, and its document and storage id come from that one lookup.
      await expect(_testOnlyItemTransaction.readItemSnapshot(pmPath, "alpha")).resolves.toMatchObject({ id: "pm-alpha", storageId: "pm-alpha" });
      expect(lookups).toBeGreaterThanOrEqual(3);
    });
  });

  it("never probes an unresolved operand as a file name when reading a release target", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importItem(pmPath, "#Beta", "Hash import");
      // The store's lookup strips the shorthand, so `#Beta` names no item; the import answers to `##Beta`.
      expect((await client.get("##Beta")).item.title).toBe("Hash import");
      await expect(_testOnlyItemTransaction.readItemSnapshot(pmPath, "#Beta")).resolves.toBeUndefined();
      await expect(client.commitItemMutations({ transactionId: "hash-release", mutations: [{ op: "release", id: "#Beta" }] })).rejects.toMatchObject({ exitCode: 3 });
    });
  });

  it("reads an item a peer stores after the target lookup through a fresh lookup, never as absent", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const store = await import("../../../../src/core/store/item-store.js");
      const locate = store.locateItem;
      let lookups = 0;
      vi.spyOn(store, "locateItem").mockImplementation(async (...args) => {
        lookups += 1;
        if (lookups > 1) return locate(...args);
        // The target lookup misses; the peer's item is in place before `get` reads.
        await importItem(pmPath, "pm-alpha", "Stored by peer");
        return null;
      });
      // A row judged absent would skip its applied marker; the fresh lookup names the file the item is read from.
      await expect(_testOnlyItemTransaction.readItemSnapshot(pmPath, "alpha")).resolves.toMatchObject({ id: "pm-alpha", storageId: "pm-alpha" });
      expect(lookups).toBeGreaterThan(1);
    });
  });

  it("finalizes exactly the storage id the row reached, never an item a fallback spelling of it names", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importItem(pmPath, "#Beta", "Hash import");
      await client.create({ id: "beta", title: "Peer beta", type: "Task", author: "peer" });
      // `##Beta` reaches the import stored as `#Beta`; a lookup of that storage id that strips its `#` reaches pm-beta.
      expect(Object.values((await client.commitItemMutations({ transactionId: "hash-finalize", mutations: [{ op: "finalize", id: "##Beta", set: { assignee: "finisher" } }] })).results)).toEqual([{ id: "#Beta", op: "finalize" }]);
      expect((await client.get("##Beta")).item.assignee).toBe("finisher");
      expect((await client.get("beta")).item.assignee).toBeUndefined();
    });
  });

  it("refuses a finalize row whose target a peer deleted before apply, never writing a file named by its operand", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      await importItem(pmPath, "#Beta", "Hash import");
      await client.create({ id: "beta", title: "Peer beta", type: "Task", author: "peer" });
      // `#Beta` reaches pm-beta through the lookup; once pm-beta is gone the row names nothing, not the import.
      await injectBeforeApply(pmPath, "finalize-gone", "1-finalize", async () => { await peer.delete("beta", { force: true }); });
      await expect(client.commitItemMutations({ transactionId: "finalize-gone", mutations: [{ op: "finalize", id: "#Beta", set: { assignee: "finisher" } }] })).rejects.toMatchObject({ exitCode: 3 });
      expect((await client.get("##Beta")).item.assignee).toBeUndefined();
    });
  });

  it("refuses a close row whose target a peer deleted before apply, never closing an item its operand names only by normalization", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      await importItem(pmPath, "#Beta", "Hash import");
      await client.create({ id: "beta", title: "Peer beta", type: "Task", author: "peer" });
      // `#Beta` reaches pm-beta through the lookup; once pm-beta is gone the row's lookup finds nothing and close keeps its operand.
      await injectBeforeApply(pmPath, "close-gone", "1-close", async () => { await peer.delete("beta", { force: true }); });
      await expect(client.commitItemMutations({ transactionId: "close-gone", mutations: [{ op: "close", id: "#Beta", reason: "Done" }] })).rejects.toMatchObject({ exitCode: 3 });
      expect((await client.get("##Beta")).item.status).toBe("open");
    });
  });

  it("refuses a strict row's late occupant as a create conflict under strict duplicate detection, keeping the similarity refusal for another id", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const settings = await readSettings(pmPath);
      await writeSettings(pmPath, { ...settings, governance: { ...settings.governance, preset: "custom", duplicate_detection_mode: "strict" } });
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      const row = (transactionId: string, id: string) => ({ transactionId, createConflict: "refuse" as const, mutations: [
        { op: "create", id, options: { title: "Quarterly sync of the billing ledger", type: "Task" } },
      ] satisfies BulkItemMutation[] });
      await injectBeforeApply(pmPath, "similar-occupant", "1-create-alpha", async () => {
        await peer.create({ id: "alpha", title: "Quarterly sync of the billing ledger", type: "Task" });
      });
      await expect(client.commitItemMutations(row("similar-occupant", "alpha"))).rejects.toMatchObject({ context: { code: "transaction_create_conflict" } });
      vi.restoreAllMocks();
      await expect(client.commitItemMutations(row("similar-elsewhere", "gamma"))).rejects.toMatchObject({ context: { code: "likely_duplicate" } });
    });
  });

  it("refuses a bare shorthand create row instead of adopting an item stored at the bare prefix", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importItem(pmPath, "pm-", "Bare prefix");
      const rows = [{ op: "create", id: "#", options: { title: "Row", type: "Task" } }] satisfies BulkItemMutation[];
      // The store's lookup reads `#` as naming nothing, so the row reaches create's own refusal.
      await expect(client.get("#")).rejects.toThrow("expected a single filename");
      await expect(client.previewItemMutations({ transactionId: "bare-hash", mutations: rows })).rejects.toThrow("letters, numbers, and dashes");
      await expect(client.commitItemMutations({ transactionId: "bare-hash", mutations: rows })).rejects.toThrow("letters, numbers, and dashes");
      expect((await client.get("pm-")).item.title).toBe("Bare prefix");
    });
  });

  it("finalizes the file the row's lookup reaches, so its rollback and preview name that file", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importMisnamedItem(pmPath, client);
      const otherBefore = await readFile(historyPath(pmPath, "pm-other"), "utf8");
      const finalize = { op: "finalize", id: "alpha", set: { assignee: "finisher" } } satisfies BulkItemMutation;
      // The staged write and the record the preview reads are the same file.
      const preview = await client.previewItemMutations({ transactionId: "damaged-finalize", mutations: [finalize] });
      expect(preview.records.map((record) => [record.id, record.item.assignee])).toEqual([["pm-other", "finisher"]]);
      await expect(client.commitItemMutations({ transactionId: "damaged-finalize", mutations: [finalize, { op: "update", id: "missing", options: { title: "Fails" } }] })).rejects.toThrow("compensation failed");
      // The finalization changed pm-alpha, whose stream its receipt names; pm-other stays untouched.
      expect((await readItemTransaction(pmPath, "damaged-finalize"))?.journal.status).toBe("compensating");
      expect((await readHistoryEntries(historyPath(pmPath, "pm-alpha"), "pm-alpha")).at(-1)?.message).toMatch(/^bulk-item-transaction damaged-finalize 1-finalize-alpha-\w+ apply$/u);
      expect(await readFile(historyPath(pmPath, "pm-other"), "utf8")).toBe(otherBefore);
    });
  });

  it("finds an applied update's marker in the stream it wrote when its embedded id names another file", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importMisnamedItem(pmPath, client);
      const batch = { transactionId: "damaged-resume", mutations: [{ op: "update", id: "alpha", options: { title: "Changed" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: (event) => {
        if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      await client.update("alpha", { title: "Peer edit", author: "peer" });
      // The resume adopts the applied row instead of writing it a second time over the peer's later edit.
      expect(Object.values((await client.commitItemMutations(batch)).results)).toEqual([{ id: "pm-other", op: "update" }]);
      expect((await client.get("alpha")).item.title).toBe("Peer edit");
      const updates = (await readHistoryEntries(historyPath(pmPath, "pm-alpha"), "pm-alpha")).filter((entry) => entry.op === "update");
      expect(updates).toHaveLength(2);
    });
  });

  it("gives the store's own refusal when a peer deletes an update target between inspection and apply", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Alpha", type: "Task", author: "peer" });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      await injectBeforeApply(pmPath, "deleted-target", "1-update-alpha", async () => { await peer.delete("alpha", { force: true }); });
      await expect(client.commitItemMutations({ transactionId: "deleted-target", mutations: [{ op: "update", id: "alpha", options: { title: "Changed" } }] })).rejects.toMatchObject({ exitCode: 3 });
      await expect(client.get("alpha")).rejects.toThrow("was deleted");
    });
  });

  it.runIf(caseSensitiveFs)("adopts a live item at a later lookup spelling over an earlier spelling whose item was deleted", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await importItem(pmPath, "LEGACY.1.2", "Deleted import");
      await client.delete("LEGACY.1.2", { force: true });
      await importItem(pmPath, "legacy.1.2", "Live import");
      // The written spelling keeps only a tombstone; the normalized spelling, which `get` reaches, holds the live item.
      const rows = [{ op: "create", id: "LEGACY.1.2", options: { title: "Row", type: "Task" } }] satisfies BulkItemMutation[];
      expect((await client.get("LEGACY.1.2")).item.title).toBe("Live import");
      const preview = await client.previewItemMutations({ transactionId: "tombstoned", mutations: rows });
      expect(preview.records.map((record) => [record.id, record.execution, record.item.title])).toEqual([["legacy.1.2", "adopted", "Live import"]]);
      expect(Object.values((await client.commitItemMutations({ transactionId: "tombstoned", mutations: rows })).results)).toEqual([{ id: "legacy.1.2", op: "create", disposition: "adopted" }]);
      // The absent spelling's history is read only when no spelling holds a live item, so damage there blocks nothing.
      await appendFile(historyPath(pmPath, "LEGACY.1.2"), "{not json\n");
      expect(Object.values((await client.commitItemMutations({ transactionId: "tombstone-damaged", mutations: rows })).results)).toEqual([{ id: "legacy.1.2", op: "create", disposition: "adopted" }]);
    });
  });

  it("refuses to adopt a live item whose history records it as deleted, whoever created it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      await peer.create({ id: "beta", title: "Peer item", type: "Task" });
      const itemFile = path.join(pmPath, "tasks", "pm-beta.toon");
      const stored = await readFile(itemFile, "utf8");
      await peer.delete("beta", { force: true });
      // A peer's restore wrote the item and stopped before its history append.
      await writeFile(itemFile, stored);
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      for (const createConflict of ["adopt", "refuse"] as const) {
        await expect(client.commitItemMutations({ transactionId: `deleted-live-${createConflict}`, createConflict, mutations: [{ op: "create", id: "beta", options: { title: "Row", type: "Task" } }] })).rejects.toMatchObject({ context: { code: "transaction_partial_mutation" } });
      }
      expect(await readFile(itemFile, "utf8")).toBe(stored);
    });
  });

  it("refuses to recover an owned create whose item history does not record", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = { transactionId: "unrecorded-own", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: (event) => {
        if (event.transition === "step_applied") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      const itemFile = path.join(pmPath, "tasks", "pm-alpha.toon");
      // A later write landed in the store and stopped before its history append.
      await writeFile(itemFile, (await readFile(itemFile, "utf8")).replace("Alpha", "Unrecorded write"));
      const resumed = await client.commitItemMutations(batch).then(() => undefined, (error: unknown) => error as AggregateError);
      expect(resumed?.errors.map((error) => (error as { context?: { code?: string } }).context?.code)).toEqual(["transaction_partial_mutation", "transaction_partial_mutation"]);
      expect((await client.itemTransactions.status("unrecorded-own"))?.journal.status).toBe("compensating");
      expect((await client.get("alpha")).item.title).toBe("Unrecorded write");
    });
  });

  it("keeps refusing to compensate a started create whose foreign item a later write recorded over an unrecorded one", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
      await injectBeforeApply(pmPath, "broken-chain", "1-create-chained", async () => {
        await client.create({ id: "chained", title: "Concurrent writer", type: "Task", author: "peer" });
        const { writeFileAtomic } = await import("../../../../src/core/fs/fs-utils.js");
        const itemFile = path.join(pmPath, "tasks", "pm-chained.toon");
        // A store write without its history event, then an ordinary update that records the item it found.
        await writeFileAtomic(itemFile, (await readFile(itemFile, "utf8")).replace("Concurrent writer", "Unrecorded write"));
        await client.update("chained", { title: "Recorded peer edit", author: "peer" });
      });
      await expect(commitItemMutations({ pmRoot: pmPath, transactionId: "broken-chain", author: "importer", mutations: [
        { op: "create", id: "chained", options: { title: "Imported", type: "Task" } },
      ] })).rejects.toThrow(/compensation failed/u);
      expect((await readItemTransaction(pmPath, "broken-chain"))?.journal.status).toBe("compensating");
      const peerHistory = await readFile(historyPath(pmPath, "pm-chained"), "utf8");
      // Resuming the same plan reopens the compensating journal and still refuses the unresolved row.
      await expect(commitItemMutations({ pmRoot: pmPath, transactionId: "broken-chain", author: "importer", mutations: [
        { op: "create", id: "chained", options: { title: "Imported", type: "Task" } },
      ] })).rejects.toThrow();
      expect((await readItemTransaction(pmPath, "broken-chain"))?.journal.status).toBe("compensating");
      expect(await readFile(historyPath(pmPath, "pm-chained"), "utf8")).toBe(peerHistory);
      expect((await client.get("chained")).item.title).toBe("Recorded peer edit");
    });
  });

  it("keeps refusing to compensate a started create whose id holds a document its history did not produce", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
      await injectBeforeApply(pmPath, "partial", "1-create-partial", async () => {
        await client.create({ id: "partial", title: "Concurrent writer", type: "Task", author: "peer" });
        await client.update("partial", { title: "Second peer edit" });
        const { writeFileAtomic } = await import("../../../../src/core/fs/fs-utils.js");
        const itemFile = path.join(pmPath, "tasks", "pm-partial.toon");
        // A document no history entry produced: the store wrote it and stopped before its history append.
        await writeFileAtomic(itemFile, (await readFile(itemFile, "utf8")).replace("Second peer edit", "Unrecorded write"));
      });
      const attempt = commitItemMutations({ pmRoot: pmPath, transactionId: "partial", author: "importer", mutations: [
        { op: "create", id: "partial", options: { title: "Imported", type: "Task" } },
      ] });
      await expect(attempt).rejects.toThrow(/compensation failed/u);
      expect((await readItemTransaction(pmPath, "partial"))?.journal.status).toBe("compensating");
    });
  });

  it("keeps refusing to compensate a started create whose id holds an item with a stream that opens with an update", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
      await injectBeforeApply(pmPath, "no-origin", "1-create-orphan", async () => {
        await client.create({ id: "template", title: "Template", type: "Task", author: "peer" });
        // An item file without history, as a create leaves it when it stops before its history append; a later update opens the stream.
        const template = await readFile(path.join(pmPath, "tasks", "pm-template.toon"), "utf8");
        await writeFile(path.join(pmPath, "tasks", "pm-orphan.toon"), template.replaceAll("pm-template", "pm-orphan"));
        await client.update("orphan", { title: "Peer edit" });
      });
      const attempt = commitItemMutations({ pmRoot: pmPath, transactionId: "no-origin", author: "importer", mutations: [
        { op: "create", id: "orphan", options: { title: "Imported", type: "Task" } },
      ] });
      await expect(attempt).rejects.toThrow(/compensation failed/u);
      const entries = (await readFile(historyPath(pmPath, "pm-orphan"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { op: string });
      expect(entries.map((entry) => entry.op)).toEqual(["update"]);
      expect((await readItemTransaction(pmPath, "no-origin"))?.journal.status).toBe("compensating");
    });
  });

  // An id the store can hold is judged by its own stream, since an import may have stored an item there, and a canonical
  // id create refuses also by the stream at the row's written spelling; an id that names no single storage file reads
  // nothing.
  it.each([["bad_id", ["bad_id.jsonl", "pm-bad_id.jsonl"]], ["pm-a/../../escape", []]] as const)("leaves create id %s to create's own usage refusal, reading only a stream inside the history directory", async (id, streams) => {
    await withTempPmPath(async ({ pmPath }) => {
      const historyRead = await import("../../../../src/core/history/read.js");
      const reads = vi.spyOn(historyRead, "readHistoryEntries");
      await expect(commitItemMutations({ pmRoot: pmPath, transactionId: "malformed", author: "importer", createConflict: "refuse", mutations: [
        { op: "create", id, options: { title: "Malformed", type: "Task" } },
      ] })).rejects.toMatchObject({ exitCode: 2 });
      expect([...new Set(reads.mock.calls.map(([file]) => path.relative(path.join(pmPath, "history"), String(file))))]).toEqual(streams);
      expect((await readItemTransaction(pmPath, "malformed"))?.journal.status).toBe("compensated");
      // Control: a well-formed id is judged by its history through the same reader.
      await commitItemMutations({ pmRoot: pmPath, transactionId: "well-formed", author: "importer", mutations: [{ op: "create", id: "good-id", options: { title: "Good", type: "Task" } }] });
      expect(reads).toHaveBeenCalledWith(path.join(pmPath, "history", "pm-good-id.jsonl"), "pm-good-id");
    });
  });

  it("keeps calling the transition observer supplied at entry when the caller reuses its options object", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const options: Parameters<typeof commitItemMutations>[0] = { pmRoot: pmPath, transactionId: "observer", author: "importer", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }], onTransition: (event) => {
        if (event.transition === "committing") throw new WorkspaceTransactionInterruptedError("Crash");
      } };
      const pending = commitItemMutations(options);
      // Swapped while the batch waits for storage: the batch still interrupts as its entry observer asked.
      options.onTransition = () => undefined;
      await expect(pending).rejects.toThrow("Crash");
      expect((await readItemTransaction(pmPath, "observer"))?.journal.status).not.toBe("committed");
    });
  });

  it("keeps the create-conflict policy a client call was given when the caller reuses its options object", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Peer item", type: "Task", author: "peer" });
      const rows = [{ op: "create", id: "alpha", options: { title: "Row", type: "Task" } }] satisfies BulkItemMutation[];
      for (const call of ["preview", "commit"] as const) {
        const options: { transactionId: string; mutations: BulkItemMutation[]; createConflict: "adopt" | "refuse" } = { transactionId: `client-${call}`, mutations: rows, createConflict: "refuse" };
        const pending = call === "preview" ? client.previewItemMutations(options) : client.commitItemMutations(options);
        // Swapped while the client resolves its tracker: the call still refuses the peer's item as asked.
        options.createConflict = "adopt";
        await expect(pending).rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "pm-alpha" } });
      }
      expect((await client.itemTransactions.status("client-commit"))?.plan?.createConflict).toBe("refuse");
    });
  });

  it("keeps the lock controls supplied at entry when the caller reuses its options object", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const options: Parameters<typeof commitItemMutations>[0] = { pmRoot: pmPath, transactionId: "lock-controls", author: "importer", lockTtlSeconds: 60, lockWaitMs: 5_000, mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] };
      const pending = commitItemMutations(options);
      // Values the coordinator refuses, swapped in while the batch reads settings: the batch keeps its entry controls.
      Object.assign(options, { lockTtlSeconds: 0, lockWaitMs: 1.5 });
      expect(Object.values((await pending).results)).toEqual([{ id: "pm-alpha", op: "create", disposition: "applied" }]);
    });
  });

  it.each(["", "team"])("keeps a journal whose recorded prefix %j is no spelling a writer records from being abandoned", async (recordedPrefix) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await writeSettings(pmPath, { ...(await readSettings(pmPath)), id_prefix: "team-" });
      await expect(client.commitItemMutations({ transactionId: "damaged", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }], onTransition: failAt("step_applied", new WorkspaceTransactionInterruptedError("Crash")) })).rejects.toThrow("Crash");
      const journal = await readJournalFile<{ recoveryData: Record<string, unknown> }>(journalPath(pmPath, "damaged"));
      expect(journal.recoveryData.idPrefix).toBe("team-");
      journal.recoveryData.idPrefix = recordedPrefix;
      await writeJournalFile(journalPath(pmPath, "damaged"), journal);
      // An empty prefix would normalize to pm-, so abandoning would look for pm-alpha and retire the batch over team-alpha.
      expect((await readItemTransaction(pmPath, "damaged"))?.plan).toBeUndefined();
      await expect(client.itemTransactions.abandon("damaged", { reason: "Re-plan" })).rejects.toMatchObject({ context: { code: "transaction_recovery_plan_missing" } });
      expect((await readItemTransaction(pmPath, "damaged"))?.journal.status).toBe("applying");
      expect((await client.get("team-alpha")).item.title).toBe("Alpha");
    });
  });

  it("refuses to adopt a create target in a tracker that is not initialized", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Leftover", type: "Task", author: "peer" });
      await rm(path.join(pmPath, "settings.json"));
      await expect(commitItemMutations({ pmRoot: pmPath, transactionId: "uninitialized", author: "importer", mutations: [{ op: "create", id: "alpha", options: { title: "Row", type: "Task" } }] })).rejects.toMatchObject({ context: { code: "tracker_not_initialized" } });
      // No receipt records the leftover file as this batch's adoption.
      const journal = await readFile(journalPath(pmPath, "uninitialized"), "utf8").then((text) => JSON.parse(text) as { status: string }, () => undefined);
      expect(journal?.status).not.toBe("committed");
    });
  });

  it("rejects an unknown createConflict policy before any journal work", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await expect(commitItemMutations({ pmRoot: pmPath, transactionId: "bad", author: "a", createConflict: "merge" as never, mutations: [{ op: "create", id: "x", options: { title: "X", type: "Task" } }] })).rejects.toThrow("createConflict must be adopt or refuse");
      expect(await readItemTransaction(pmPath, "bad")).toBeUndefined();
    });
  });
});

describe("retrying a create compensated by delete (GH-1829)", () => {
  const plan = (createConflict: "adopt" | "refuse" = "adopt") => ({ transactionId: "delete-retry", createCompensation: "delete" as const, createConflict, mutations: [
    { op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } },
    { op: "create", id: "beta", options: { title: "Beta", type: "Task" } },
  ] satisfies BulkItemMutation[] });

  it.each(["adopt", "refuse"] as const)("re-applies an exclusively compensated create from its retained history under %s", async (createConflict) => {
    await withTempPmPath(async ({ pmPath, runCli }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ ...plan(createConflict), onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      expect((await client.itemTransactions.status("delete-retry"))?.journal.status).toBe("compensated");
      await expect(client.get("alpha")).rejects.toThrow();
      const compensated = await readFile(historyPath(pmPath, "pm-alpha"), "utf8");
      const retried = await client.commitItemMutations(plan(createConflict));
      expect(Object.values(retried.results)).toEqual([
        { id: "pm-alpha", op: "create", disposition: "reapplied" },
        { id: "pm-beta", op: "create", disposition: "applied" },
      ]);
      expect((await client.get("alpha")).item).toMatchObject({ title: "Alpha", status: "open" });
      const history = await readFile(historyPath(pmPath, "pm-alpha"), "utf8");
      expect(history.startsWith(compensated)).toBe(true);
      const entries = history.trim().split("\n").map((line) => JSON.parse(line) as { op: string; message?: string; context?: Record<string, unknown> });
      expect(entries.map((entry) => entry.op)).toEqual(["create", "delete", "restore"]);
      expect(entries[1]!.context).toMatchObject({ transaction_compensation: { transaction_id: "delete-retry", step_id: expect.stringMatching(/^1-create-alpha-/u), overridden: [] } });
      expect(entries[2]!.message).toMatch(/^bulk-item-transaction delete-retry 1-create-alpha-[a-f0-9]{12} apply$/u);
      expect(runCli(["history", "pm-alpha", "--verify", "--strict-exit", "--json"]).code).toBe(0);
    });
  });

  it.each(["resume", "abandon"] as const)("refuses to %s a re-apply that stopped between its item write and its history append", async (action) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ ...plan(), onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      const compensated = await readFile(historyPath(pmPath, "pm-alpha"), "utf8");
      // Let the re-apply finish, then drop its restore entry: the item is live while history ends in the compensation delete.
      await expect(client.commitItemMutations({ ...plan(), onTransition: async (event) => {
        if (event.transition === "step_applied" && event.stepId?.startsWith("1-create-alpha") === true) {
          await writeFile(historyPath(pmPath, "pm-alpha"), compensated);
          throw new WorkspaceTransactionInterruptedError("Crash");
        }
      } })).rejects.toThrow("Crash");
      expect((await client.get("alpha")).item.title).toBe("Alpha");
      // Inspection and the rollback both refuse to claim the live item: neither reports it recovered nor compensated.
      if (action === "resume") {
        const resumed = await client.commitItemMutations(plan()).then(() => undefined, (error: unknown) => error);
        expect(resumed).toBeInstanceOf(AggregateError);
        expect(String((resumed as AggregateError).message)).toMatch(/compensation failed: PmCliError: Transaction delete-retry cannot safely compensate incomplete step 1-create-alpha-/u);
        // The aggregate carries no code of its own; each refusal it holds does.
        expect((resumed as { context?: unknown }).context).toBeUndefined();
        expect((resumed as AggregateError).errors.map((error) => (error as { context?: { code?: string } }).context?.code)).toEqual(["transaction_partial_mutation", "transaction_partial_mutation"]);
      }
      else await expect(client.itemTransactions.abandon("delete-retry", { reason: "Re-plan" })).rejects.toMatchObject({ context: { code: "transaction_partial_mutation", item_id: "pm-alpha" } });
      expect((await client.get("alpha")).item.title).toBe("Alpha");
      expect(await readFile(historyPath(pmPath, "pm-alpha"), "utf8")).toBe(compensated);
      expect((await client.itemTransactions.status("delete-retry"))?.journal.status).toBe("compensating");
    });
  });

  /** Compensate a first attempt by delete, then re-apply under `retry` and stop after the item write, before its restore entry. */
  async function interruptReapply(pmPath: string, client: PmClient, retry: ReturnType<typeof plan>): Promise<string> {
    await expect(client.commitItemMutations({ ...plan(), onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
    const compensated = await readFile(historyPath(pmPath, "pm-alpha"), "utf8");
    await expect(client.commitItemMutations({ ...retry, onTransition: async (event) => {
      if (event.transition === "step_applied" && event.stepId?.startsWith("1-create-alpha") === true) {
        await writeFile(historyPath(pmPath, "pm-alpha"), compensated);
        throw new WorkspaceTransactionInterruptedError("Crash");
      }
    } })).rejects.toThrow("Crash");
    return compensated;
  }

  it.each(["resume", "abandon"] as const)("refuses to %s a re-apply interrupted before its history append and edited afterwards", async (action) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await interruptReapply(pmPath, client, plan());
      // The peer's update starts from the unrecorded live state, so the chain no longer ends in the tombstone.
      await client.update("alpha", { title: "Peer edit" }, );
      const edited = await readFile(historyPath(pmPath, "pm-alpha"), "utf8");
      if (action === "resume") await expect(client.commitItemMutations(plan())).rejects.toThrow(/cannot safely compensate incomplete step 1-create-alpha-/u);
      else await expect(client.itemTransactions.abandon("delete-retry", { reason: "Re-plan" })).rejects.toMatchObject({ context: { code: "transaction_partial_mutation", item_id: "pm-alpha" } });
      expect(await readFile(historyPath(pmPath, "pm-alpha"), "utf8")).toBe(edited);
      expect((await client.itemTransactions.status("delete-retry"))?.journal.status).toBe("compensating");
    });
  });

  it("refuses to treat a closed item as rolled back while history does not record its state", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const closedRows = plan().mutations.map((row, index) => index === 0 ? { ...row, options: { ...row.options, status: "closed", closeReason: "Imported as done" } } : row) as BulkItemMutation[];
      const first = { ...plan(), mutations: closedRows };
      // The retry runs under close compensation, which a fully compensated attempt may change.
      await expect(client.commitItemMutations({ ...first, onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      const compensated = await readFile(historyPath(pmPath, "pm-alpha"), "utf8");
      await expect(client.commitItemMutations({ ...first, createCompensation: "close", onTransition: async (event) => {
        if (event.transition === "step_applied" && event.stepId?.startsWith("1-create-alpha") === true) {
          await writeFile(historyPath(pmPath, "pm-alpha"), compensated);
          throw new WorkspaceTransactionInterruptedError("Crash");
        }
      } })).rejects.toThrow("Crash");
      expect((await client.get("alpha")).item.status).toBe("closed");
      await expect(client.itemTransactions.abandon("delete-retry", { reason: "Re-plan" })).rejects.toMatchObject({ context: { code: "transaction_partial_mutation", item_id: "pm-alpha" } });
      expect((await client.itemTransactions.status("delete-retry"))?.journal.status).toBe("compensating");
    });
  });

  it("previews recovery of an interrupted delete-compensated batch under its recorded policy, with the commit's attribution", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ ...plan(), onTransition: async (event) => {
        if (event.transition === "step_recorded" && event.stepId?.startsWith("2-") === true) throw new Error("Fault");
        if (event.transition === "compensating") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      expect((await client.itemTransactions.status("delete-retry"))?.journal.status).toBe("compensating");
      const source = async () => Promise.all([journalPath(pmPath, "delete-retry"), historyPath(pmPath, "pm-alpha"), historyPath(pmPath, "pm-beta")].map((file) => readFile(file, "utf8").catch(() => "absent")));
      const before = await source();
      const preview = { pmRoot: pmPath, author: "importer", transactionId: "delete-retry", mutations: plan().mutations };
      await expect(previewItemMutations(preview)).rejects.toMatchObject({ context: { code: "transaction_plan_mismatch", details: { recorded: { createCompensation: "delete" } } } });
      const staged = await previewItemMutations({ ...preview, createCompensation: "delete" });
      expect(staged.records.map((record) => record.execution)).toEqual(["applied", "applied"]);
      // Recovery ran only in the staged copy: the source journal and both streams are byte-identical before the retry.
      expect(await source()).toEqual(before);
      const committed = await client.commitItemMutations(plan());
      expect(Object.values(committed.results).map((result) => (result as { disposition?: string }).disposition)).toEqual(["reapplied", "reapplied"]);
    });
  });

  it("refuses to re-apply over an ordinary delete that repeats the step's compensation marker", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const closing = { ...plan(), createCompensation: "close" as const, transactionId: "forged" };
      await expect(client.commitItemMutations({ ...closing, onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      const stepId = (await client.itemTransactions.status("forged"))!.journal.stepIds[0]!;
      await client.delete("alpha", { force: true, author: "peer", message: `bulk-item-transaction forged ${stepId} compensate` });
      await expect(client.commitItemMutations(closing)).rejects.toMatchObject({ context: { code: "transaction_create_reserved", details: { created_by_step: true } } });
      await expect(client.get("alpha")).rejects.toThrow();
    });
  });

  it("re-applies again after a later failure compensates the re-applied create", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ ...plan(), onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      let recorded = 0;
      await expect(client.commitItemMutations({ ...plan(), onTransition: (event) => { if (event.transition === "step_recorded" && ++recorded === 2) throw new Error("Second fault"); } })).rejects.toThrow("Second fault");
      await expect(client.get("alpha")).rejects.toThrow();
      const retried = await client.commitItemMutations(plan());
      expect(retried.results["1-create-alpha"]).toEqual({ id: "pm-alpha", op: "create", disposition: "reapplied" });
      const ops = (await readFile(historyPath(pmPath, "pm-alpha"), "utf8")).trim().split("\n").map((line) => (JSON.parse(line) as { op: string }).op);
      expect(ops).toEqual(["create", "delete", "restore", "delete", "restore"]);
    });
  });

  it("resumes an interrupted delete compensation and then re-applies the create", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      let failed = false;
      await expect(client.commitItemMutations({ ...plan(), onTransition: (event) => {
        if (event.transition === "step_recorded" && event.stepId?.startsWith("2-") === true && !failed) { failed = true; throw new Error("Downstream fault"); }
        if (event.transition === "step_compensated" && event.stepId?.startsWith("2-") === true) throw new WorkspaceTransactionInterruptedError("Crash during compensation");
      } })).rejects.toThrow();
      expect((await client.itemTransactions.status("delete-retry"))?.journal.status).toBe("compensating");
      // The interruption came after row 2's compensation and before row 1's: beta is deleted by its marker, alpha is live.
      await expect(client.get("beta")).rejects.toThrow();
      const betaHistory = (await readFile(historyPath(pmPath, "pm-beta"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { op: string; message: string });
      expect(betaHistory.at(-1)).toMatchObject({ op: "delete", message: expect.stringMatching(/^bulk-item-transaction delete-retry 2-create-beta-\w+ compensate$/u) });
      expect((await client.get("alpha")).item.title).toBe("Alpha");
      const retried = await client.commitItemMutations(plan());
      expect(Object.values(retried.results).map((outcome) => outcome.disposition)).toEqual(["reapplied", "reapplied"]);
    });
  });

  it("re-applies a create whose later update row was compensated first", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const options = { transactionId: "create-update", createCompensation: "delete" as const, mutations: [
        { op: "create", id: "gamma", options: { title: "Gamma", type: "Task" } },
        { op: "update", id: "gamma", options: { title: "Gamma updated" } },
      ] satisfies BulkItemMutation[] };
      let recorded = 0;
      await expect(client.commitItemMutations({ ...options, onTransition: (event) => { if (event.transition === "step_recorded" && ++recorded === 2) throw new Error("Late fault"); } })).rejects.toThrow("Late fault");
      await expect(client.get("gamma")).rejects.toThrow();
      const retried = await client.commitItemMutations(options);
      expect(Object.values(retried.results)).toEqual([{ id: "pm-gamma", op: "create", disposition: "reapplied" }, { id: "pm-gamma", op: "update" }]);
      expect((await client.get("gamma")).item.title).toBe("Gamma updated");
    });
  });

  it.each(["adopt", "refuse"] as const)("refuses with a successor-id disposition when another writer touched the compensated id under %s", async (createConflict) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ ...plan(createConflict), onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      await peer.restore("alpha", "1");
      await peer.delete("alpha", { force: true });
      const before = await readFile(historyPath(pmPath, "pm-alpha"), "utf8");
      await expect(client.commitItemMutations(plan(createConflict))).rejects.toMatchObject({ context: {
        code: "transaction_create_reserved",
        item_id: "pm-alpha",
        details: { transaction_id: "delete-retry", disposition: "successor_id_required", created_by_step: true },
        nextSteps: expect.arrayContaining([expect.stringContaining("client.itemTransactions.supersede(\"delete-retry\"")]),
      } });
      expect(await readFile(historyPath(pmPath, "pm-alpha"), "utf8")).toBe(before);
      await expect(client.get("beta")).rejects.toThrow();
    });
  });

  it.each(["adopt", "refuse"] as const)("refuses another writer's tombstone before any row writes under %s", async (createConflict) => {
    await withTempPmPath(async ({ pmPath }) => {
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      await peer.create({ id: "beta", title: "Peer item", type: "Task" });
      await peer.delete("beta", { force: true });
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations(plan(createConflict))).rejects.toMatchObject({ context: { code: "transaction_create_reserved", item_id: "pm-beta", details: { created_by_step: false } } });
      await expect(client.get("alpha")).rejects.toThrow();
      // A delete compensation keeps history, so a missing stream proves the earlier row never wrote.
      await expect(readFile(historyPath(pmPath, "pm-alpha"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  it("recovers the step's own item that a peer restored between inspection and the re-apply", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ ...plan(), onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      // A restore continues the step's own item, so the live item is recovered rather than refused as reserved.
      await injectBeforeApply(pmPath, "delete-retry", "1-create-alpha", async () => { await peer.restore("alpha", "1"); });
      expect(Object.values((await client.commitItemMutations(plan())).results)).toEqual([
        { id: "pm-alpha", op: "create", disposition: "recovered" },
        { id: "pm-beta", op: "create", disposition: "applied" },
      ]);
      expect((await client.get("alpha")).item.title).toBe("Alpha");
    });
  });

  it("refuses a replacement a peer imports while the re-apply reads the step's own tombstone", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ ...plan(), onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      const historyRead = await import("../../../../src/sdk/history-read.js");
      const read = historyRead.readHistoryEntries;
      let armed = false;
      let raced = false;
      await injectBeforeApply(pmPath, "delete-retry", "1-create-alpha", async () => { armed = true; });
      // The import lands after apply's first history read proved the tombstone the step's own.
      vi.spyOn(historyRead, "readHistoryEntries").mockImplementation(async (...args) => {
        const entries = await read(...args);
        if (armed && !raced && args[1] === "pm-alpha") {
          raced = true;
          await importItem(pmPath, "pm-alpha", "Imported by peer");
        }
        return entries;
      });
      await expect(client.commitItemMutations(plan())).rejects.toMatchObject({ context: { code: "item_already_exists" } });
      expect(raced).toBe(true);
      expect((await client.get("alpha")).item.title).toBe("Imported by peer");
      expect((await client.itemTransactions.status("delete-retry"))?.journal.status).toBe("compensated");
    });
  });

  it.each([
    ["before the re-apply reads its history", "before"],
    ["after the re-apply reads its history", "after"],
    ["after restore reads history ahead of its item lock", "restore"],
  ] as const)("refuses a strict re-apply's late peer import as a create conflict when it lands %s", async (_when, moment) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ ...plan("refuse"), onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      const reads = await import("../../../../src/core/history/read.js");
      const read = reads.readHistorySnapshot;
      let raced = false;
      // The import lands inside the re-apply itself, after apply's reads proved the tombstone the step's own.
      vi.spyOn(reads, "readHistorySnapshot").mockImplementation(async (...args) => {
        const stack = new Error().stack ?? "";
        // Restore's own read, ahead of its item lock, is the restore moment; the re-apply's ownership read is the others'.
        const reapplying = !raced && args[1] === "pm-alpha" && stack.includes("reapplyCompensatedCreate") && stack.includes("runRestore") === (moment === "restore");
        if (reapplying && moment === "before") { raced = true; await importItem(pmPath, "pm-alpha", "Imported by peer"); }
        const snapshot = await read(...args);
        if (reapplying && moment !== "before") { raced = true; await importItem(pmPath, "pm-alpha", "Imported by peer"); }
        return snapshot;
      });
      const refusal = await client.commitItemMutations(plan("refuse")).then(() => undefined, (error: unknown) => error as { context?: unknown; cause?: Error });
      expect(refusal).toMatchObject({ context: { code: "transaction_create_conflict", item_id: "pm-alpha" } });
      // Restore met the import as history drift under its lock, a conflict without a code of its own.
      if (moment === "restore") expect(refusal?.cause?.message).toMatch(/changed while waiting for lock/u);
      expect(raced).toBe(true);
      expect((await client.get("alpha")).item.title).toBe("Imported by peer");
    });
  });

  it.each(["adopt", "refuse"] as const)("recovers the step's own item a peer restores while the re-apply reads its history, under %s", async (policy) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      await expect(client.commitItemMutations({ ...plan(policy), onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      const reads = await import("../../../../src/core/history/read.js");
      const read = reads.readHistorySnapshot;
      let raced = false;
      // Apply's reads proved the tombstone the step's own; the peer restores the item just before the re-apply's own read.
      vi.spyOn(reads, "readHistorySnapshot").mockImplementation(async (...args) => {
        const stack = new Error().stack ?? "";
        if (!raced && args[1] === "pm-alpha" && stack.includes("reapplyCompensatedCreate") && !stack.includes("runRestore")) { raced = true; await peer.restore("alpha", "1"); }
        return read(...args);
      });
      const committed = await client.commitItemMutations(plan(policy));
      expect(raced).toBe(true);
      expect(Object.values(committed.results)).toContainEqual({ id: "pm-alpha", op: "create", disposition: "recovered" });
      expect((await client.get("alpha")).item.title).toBe("Alpha");
    });
  });

  it.each(["adopt", "refuse"] as const)("recovers the step's own item a peer restores before the row's uniqueness scan finds it, under %s", async (policy) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      const keyed = () => ({ ...plan(policy), mutations: plan(policy).mutations.map((row, index) => index === 0 ? { ...row, unique: { key: "title", value: "Alpha" } } : row) });
      await expect(client.commitItemMutations({ ...keyed(), onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      const store = await import("../../../../src/core/store/item-store.js");
      const list = store.listAllItemStorageLight;
      let raced = false;
      // Apply's reads found the step's own tombstone; the peer restores the item just before the key scan lists items.
      vi.spyOn(store, "listAllItemStorageLight").mockImplementation(async (...args) => {
        if (!raced && (new Error().stack ?? "").includes("assertCreateKeyFree")) { raced = true; await peer.restore("alpha", "1"); }
        return list(...args);
      });
      const committed = await client.commitItemMutations(keyed());
      expect(raced).toBe(true);
      expect(Object.values(committed.results)).toContainEqual({ id: "pm-alpha", op: "create", disposition: "recovered" });
    });
  });

  it.each(["adopt", "refuse"] as const)("keeps the key conflict another item raised when a peer restores the step's own item after the scan, under %s", async (policy) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      const keyed = () => ({ ...plan(policy), mutations: plan(policy).mutations.map((row, index) => index === 0 ? { ...row, unique: { key: "title", value: "Alpha" } } : row) });
      await expect(client.commitItemMutations({ ...keyed(), onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      // Another item now holds the key; the scan finds only it, and the peer restores the step's own item afterwards.
      await peer.create({ id: "gamma", title: "Alpha", type: "Task" });
      const store = await import("../../../../src/core/store/item-store.js");
      const list = store.listAllItemStorageLight;
      let raced = false;
      vi.spyOn(store, "listAllItemStorageLight").mockImplementation(async (...args) => {
        // The stack is read before the listing awaits, while the key guard is still on it.
        const keyScan = !raced && (new Error().stack ?? "").includes("assertCreateKeyFree");
        const items = await list(...args);
        if (keyScan) { raced = true; await peer.restore("alpha", "1"); }
        return items;
      });
      await expect(client.commitItemMutations(keyed())).rejects.toMatchObject({ context: { code: "upsert_key_conflict" } });
      expect(raced).toBe(true);
    });
  });

  it.each(["adopt", "refuse"] as const)("keeps the key conflict a damaged item embedding the step's id raised when a peer restores the step's own item after the scan, under %s", async (policy) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      const keyed = () => ({ ...plan(policy), mutations: plan(policy).mutations.map((row, index) => index === 0 ? { ...row, unique: { key: "title", value: "Alpha" } } : row) });
      await expect(client.commitItemMutations({ ...keyed(), onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      // pm-other's file holds a document that embeds pm-alpha and the key value; the step's own pm-alpha is deleted.
      await expect(commitImportedItem({
        pmRoot: pmPath, id: "pm-other", itemPath: getItemPath(pmPath, "Task", "pm-other", "toon"), document: importedDocument("pm-alpha", "Alpha") as never,
        author: "peer", message: "Import", settings: await readSettings(pmPath), conflictWarningPrefix: "spec_import_lock_conflict",
      })).resolves.toMatchObject({ committed: true });
      const store = await import("../../../../src/core/store/item-store.js");
      const list = store.listAllItemStorageLight;
      let raced = false;
      vi.spyOn(store, "listAllItemStorageLight").mockImplementation(async (...args) => {
        // The stack is read before the listing awaits, while the key guard is still on it.
        const keyScan = !raced && (new Error().stack ?? "").includes("assertCreateKeyFree");
        const items = await list(...args);
        if (keyScan) { raced = true; await peer.restore("alpha", "1"); }
        return items;
      });
      await expect(client.commitItemMutations(keyed())).rejects.toMatchObject({ context: { code: "upsert_key_conflict" } });
      expect(raced).toBe(true);
    });
  });

  it("refuses a strict row as a create conflict when a peer brings an item back after create found its id reserved", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      // After inspection a peer creates and deletes alpha, so create finds a history without an item and refuses it as reserved.
      await injectBeforeApply(pmPath, "reserved-occupant", "1-create-alpha", async () => {
        await peer.create({ id: "alpha", title: "Peer", type: "Task" });
        await peer.delete("alpha", { force: true });
      });
      const proofs = await import("../../../../src/sdk/history-read.js");
      const read = proofs.readHistoryEntries;
      let raced = false;
      // Before the refusal is translated, the peer restores its item.
      vi.spyOn(proofs, "readHistoryEntries").mockImplementation(async (...args) => {
        if (!raced && args[1] === "pm-alpha" && (new Error().stack ?? "").includes("translateLateCreateRefusal")) { raced = true; await peer.restore("alpha", "1"); }
        return read(...args);
      });
      await expect(client.commitItemMutations({ transactionId: "reserved-occupant", createConflict: "refuse", mutations: [
        { op: "create", id: "alpha", options: { title: "Row", type: "Task" } },
      ] })).rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "pm-alpha" } });
      expect(raced).toBe(true);
      expect((await client.get("alpha")).item.title).toBe("Peer");
    });
  });

  it("judges another writer's item by its history read after the item, so a recorded delete whose file came back is not adopted", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      await peer.create({ id: "alpha", title: "Peer", type: "Task" });
      const itemFile = getItemPath(pmPath, "Task", "pm-alpha", "toon");
      const proofs = await import("../../../../src/sdk/history-read.js");
      const read = proofs.readHistoryEntries;
      let raced = false;
      // After the row's history is read and before its item is, the peer deletes the item and its file comes back unrecorded.
      vi.spyOn(proofs, "readHistoryEntries").mockImplementation(async (...args) => {
        const readTarget = !raced && args[1] === "pm-alpha" && (new Error().stack ?? "").includes("readCreateTarget");
        const entries = await read(...args);
        if (readTarget) {
          raced = true;
          const bytes = await readFile(itemFile);
          await peer.delete("alpha", { force: true });
          await writeFile(itemFile, bytes);
        }
        return entries;
      });
      await expect(client.commitItemMutations({ transactionId: "recorded-delete", mutations: [
        { op: "create", id: "alpha", options: { title: "Row", type: "Task" } },
      ] })).rejects.toMatchObject({ context: { code: "transaction_partial_mutation" } });
      expect(raced).toBe(true);
    });
  });

  it("refuses another writer's item whose recorded delete a later redaction audit follows while its file is back", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      await peer.create({ id: "alpha", title: "Peer secret", type: "Task" });
      const itemFile = getItemPath(pmPath, "Task", "pm-alpha", "toon");
      const bytes = await readFile(itemFile);
      // The peer deletes the item and redacts its history (an audit that changes no state); the file then comes back unrecorded.
      await peer.delete("alpha", { force: true });
      await expect(peer.historyRedact("pm-alpha", { literal: ["secret"] })).resolves.toMatchObject({ changed: true });
      await writeFile(itemFile, bytes);
      for (const policy of ["adopt", "refuse"] as const) {
        await expect(client.commitItemMutations({ transactionId: `audited-delete-${policy}`, createConflict: policy, mutations: [
          { op: "create", id: "alpha", options: { title: "Row", type: "Task" } },
        ] })).rejects.toMatchObject({ context: { code: "transaction_partial_mutation" } });
      }
    });
  });

  it("recovers a peer-restored own item before judging the row's uniqueness key", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const keyed = () => ({ ...plan(), mutations: plan().mutations.map((row, index) => index === 0 ? { ...row, unique: { key: "title", value: "Alpha" } } : row) });
      await expect(client.commitItemMutations({ ...keyed(), onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      // The restored item is the step's own: the key guard would otherwise find the item itself.
      await injectBeforeApply(pmPath, "delete-retry", "1-create-alpha", async () => { await peer.restore("alpha", "1"); });
      expect(Object.values((await client.commitItemMutations(keyed())).results)).toEqual([
        { id: "pm-alpha", op: "create", disposition: "recovered" },
        { id: "pm-beta", op: "create", disposition: "applied" },
      ]);
    });
  });

  it("refuses a keyed strict row's late occupant as a create conflict, and another key holder as a key conflict", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      const keyed = (transactionId: string, id: string) => ({ transactionId, createConflict: "refuse" as const, mutations: [
        { op: "create", id, options: { title: "Alpha", type: "Task" }, unique: { key: "title", value: "Alpha" } },
      ] satisfies BulkItemMutation[] });
      await injectBeforeApply(pmPath, "keyed-occupant", "1-create-alpha", async () => { await peer.create({ id: "alpha", title: "Alpha", type: "Task" }); });
      await expect(client.commitItemMutations(keyed("keyed-occupant", "alpha"))).rejects.toMatchObject({ context: { code: "transaction_create_conflict" } });
      vi.restoreAllMocks();
      // The peer's item holds the key for a row at a free id.
      await expect(client.commitItemMutations(keyed("keyed-holder", "gamma"))).rejects.toMatchObject({ context: { code: "upsert_key_conflict" } });
    });
  });

  it("names a keyed strict row's late occupant by the item the row's lookup found, at its own spelling", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      // Apply resolved the row to pm-legacy.1; the peer imports the row's exact spelling, which the lookup reads first,
      // after that resolution and before the key scan lists the items.
      const store = await import("../../../../src/core/store/item-store.js");
      const list = store.listAllItemStorageLight;
      let raced = false;
      vi.spyOn(store, "listAllItemStorageLight").mockImplementation(async (...args) => {
        if (!raced && (new Error().stack ?? "").includes("assertCreateKeyFree")) { raced = true; await importItem(pmPath, "Legacy.1", "Alpha"); }
        return list(...args);
      });
      await expect(client.commitItemMutations({ transactionId: "legacy-occupant", createConflict: "refuse", mutations: [
        { op: "create", id: "Legacy.1", options: { title: "Alpha", type: "Task" }, unique: { key: "title", value: "Alpha" } },
      ] })).rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "Legacy.1" } });
      expect(raced).toBe(true);
      await expect(client.get("pm-legacy.1")).rejects.toThrow();
    });
  });

  it("refuses a strict row's late dotted-id import as a create conflict, as inspection does", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      // create cannot write a dotted id, so only apply's own resolution of the row can find the import.
      await injectBeforeApply(pmPath, "dotted-occupant", "1-create-", async () => { await importItem(pmPath, "Legacy.1", "Imported"); });
      await expect(client.commitItemMutations({ transactionId: "dotted-occupant", createConflict: "refuse", mutations: [
        { op: "create", id: "Legacy.1", options: { title: "Row", type: "Task" } },
      ] })).rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "Legacy.1" } });
      expect((await client.get("Legacy.1")).item.title).toBe("Imported");
    });
  });

  it("refuses a strict row's late dotted-id import that does not hold the row's key as a create conflict", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const store = await import("../../../../src/core/store/item-store.js");
      const list = store.listAllItemStorageLight;
      let raced = false;
      // The import lands before the key scan lists items, under another title, so only create meets it.
      vi.spyOn(store, "listAllItemStorageLight").mockImplementation(async (...args) => {
        if (!raced && (new Error().stack ?? "").includes("assertCreateKeyFree")) { raced = true; await importItem(pmPath, "Legacy.1", "Other"); }
        return list(...args);
      });
      await expect(client.commitItemMutations({ transactionId: "dotted-unkeyed-occupant", createConflict: "refuse", mutations: [
        { op: "create", id: "Legacy.1", options: { title: "Alpha", type: "Task" }, unique: { key: "title", value: "Alpha" } },
      ] })).rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "Legacy.1" } });
      expect(raced).toBe(true);
    });
  });

  it("lets a later keyed row see the step's own item a peer restored before apply recovered it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      const batch = { transactionId: "stale-scan", createCompensation: "delete" as const, mutations: [
        { op: "create", id: "gamma", options: { title: "Gamma", type: "Task" }, unique: { key: "title", value: "Gamma" } },
        { op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } },
        { op: "create", id: "delta", options: { title: "Alpha", type: "Task" }, unique: { key: "title", value: "Alpha" } },
      ] satisfies BulkItemMutation[] };
      // The first attempt's delta row meets alpha's key, so the batch compensates gamma and alpha.
      await expect(client.commitItemMutations(batch)).rejects.toMatchObject({ context: { code: "upsert_key_conflict" } });
      // On the retry gamma's key guard caches the title scan while alpha is absent; the peer then restores alpha.
      let restored = false;
      await injectBeforeApply(pmPath, "stale-scan", "2-create-alpha", async () => { await peer.restore("alpha", "1"); restored = true; });
      await expect(client.commitItemMutations(batch)).rejects.toMatchObject({ context: { code: "upsert_key_conflict" } });
      expect(restored).toBe(true);
      await expect(client.get("delta")).rejects.toThrow();
    });
  });

  it("lets a later keyed row see the step's own item a peer restored before inspection recovered it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      const batch = { transactionId: "stale-inspection-scan", createCompensation: "delete" as const, mutations: [
        { op: "create", id: "gamma", options: { title: "Gamma", type: "Task" }, unique: { key: "title", value: "Gamma" } },
        { op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } },
        { op: "create", id: "delta", options: { title: "Alpha", type: "Task" }, unique: { key: "title", value: "Alpha" } },
      ] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations(batch)).rejects.toMatchObject({ context: { code: "upsert_key_conflict" } });
      // On the retry gamma's key guard caches the title scan while alpha is absent; the peer restores alpha once gamma is
      // recorded, so the coordinator's inspection recovers alpha and its apply never runs.
      let restored = false;
      await expect(client.commitItemMutations({ ...batch, onTransition: async ({ transition, stepId }) => {
        if (!restored && transition === "step_recorded" && stepId?.startsWith("1-create-gamma")) { restored = true; await peer.restore("alpha", "1"); }
      } })).rejects.toMatchObject({ context: { code: "upsert_key_conflict" } });
      expect(restored).toBe(true);
      await expect(client.get("delta")).rejects.toThrow();
    });
  });

  it("names a recovered key holder once when the scan already held it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      const batch = { transactionId: "scanned-holder", createCompensation: "delete" as const, mutations: [
        { op: "create", id: "gamma", options: { title: "Gamma", type: "Task" }, unique: { key: "title", value: "Gamma" } },
        { op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } },
        { op: "create", id: "delta", options: { title: "Alpha", type: "Task" }, unique: { key: "title", value: "Alpha" } },
      ] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations(batch)).rejects.toMatchObject({ context: { code: "upsert_key_conflict" } });
      // The peer restores alpha before gamma's key guard scans, so the scan holds alpha when inspection recovers it.
      let restored = false;
      await injectBeforeApply(pmPath, "scanned-holder", "1-create-gamma", async () => { await peer.restore("alpha", "1"); restored = true; });
      await expect(client.commitItemMutations(batch)).rejects.toMatchObject({ context: { code: "upsert_key_conflict" }, message: expect.stringContaining("matches existing item pm-alpha; the plan") });
      expect(restored).toBe(true);
    });
  });

  it("leaves a row nested too deeply to walk to the batch validator", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      let deep: Record<string, unknown> = {};
      for (let level = 0; level < 20000; level += 1) deep = { next: deep };
      // The direct SDK refuses the unsupported key without walking its value; the client must not overflow first.
      await expect(client.commitItemMutations({ transactionId: "deep-row", mutations: [{ op: "finalize", id: "alpha", bogus: deep } as never] })).rejects.toThrow("has unsupported keys: bogus");
    });
  });

  it("leaves a row whose clone would keep a platform slot instead of its own options to the batch validator", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Alpha", type: "Task" });
      // A Date given a plain prototype passes the prototype and descriptor checks, but its structured clone is a bare Date
      // that drops every own option: validating the clone would adopt the occupied id instead of refusing the estimate.
      const options = Object.assign(Object.setPrototypeOf(new Date(0), Object.prototype) as object, { title: "Alpha", type: "Task", estimatedMinutes: 7 });
      const mutations = [{ op: "create", id: "alpha", options }] as unknown as BulkItemMutation[];
      const refusal = { context: { code: "mutation_option_value_invalid" } };
      await expect(commitItemMutations({ pmRoot: pmPath, author: "importer", transactionId: "slot-direct", mutations })).rejects.toMatchObject(refusal);
      await expect(client.commitItemMutations({ transactionId: "slot-client", mutations })).rejects.toMatchObject(refusal);
      expect(await client.itemTransactions.status("slot-client")).toBeUndefined();
    });
  });

  it("refuses an uninitialized tracker before reading a create's leftover history", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await rm(path.join(pmPath, "settings.json"));
      await writeFile(path.join(pmPath, "history", "pm-alpha.jsonl"), "<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> other\n");
      await expect(client.commitItemMutations({ transactionId: "uninitialized", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] }))
        .rejects.toMatchObject({ context: { code: "tracker_not_initialized" } });
    });
  });

  it("refuses an uninitialized tracker before an update row's lookup meets leftover files", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.commitItemMutations({ transactionId: "seed", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] });
      // The same id stored in two formats is ambiguous in an initialized tracker, and no item at all in an uninitialized one.
      await writeFile(path.join(pmPath, "tasks", "pm-alpha.json"), await readFile(path.join(pmPath, "tasks", "pm-alpha.toon"), "utf8"));
      await rm(path.join(pmPath, "settings.json"));
      await expect(client.commitItemMutations({ transactionId: "uninitialized-update", mutations: [{ op: "update", id: "alpha", options: { title: "Changed" } }] }))
        .rejects.toMatchObject({ context: { code: "tracker_not_initialized" } });
    });
  });

  it("reports a re-applied create's restore warnings on its preview row", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const batch = { transactionId: "reapply-warnings", createCompensation: "delete" as const, mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      await client.workflowPolicy("policy-put", "restore-evidence", { definition: {
        id: "restore-evidence", effect: "refuse", subject: { operations: ["restore"] }, rule: { kind: "require_fields", fields: ["body"] },
      } });
      await client.workflowPolicy("policy-mode", "advise");
      await expect(client.previewItemMutations(batch)).resolves.toMatchObject({ warnings: [{ index: 0, id: "pm-alpha", op: "create", warnings: expect.arrayContaining(["workflow_policy:warn:restore-evidence:require_fields"]) }] });
    });
  });

  it("checks an object that rows share along many paths once", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const leaf = { note: "shared" };
      let shared: Record<string, unknown> = leaf;
      // Sixteen levels that each point twice at the level below: 2^16 paths reach the leaf.
      for (let level = 0; level < 16; level += 1) shared = { left: shared, right: shared };
      const ownKeys = vi.spyOn(Reflect, "ownKeys");
      try {
        await client.previewItemMutations({ transactionId: "shared-graph", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task", graph: shared } as never }] }).catch(() => undefined);
        const leafVisits = ownKeys.mock.calls.filter(([target]) => target === leaf).length;
        expect(leafVisits).toBeGreaterThan(0);
        expect(leafVisits).toBeLessThan(10);
      } finally { ownKeys.mockRestore(); }
    });
  });

  it.each(["adopt", "refuse"] as const)("never reports a replacement imported with identical content between the ownership and item reads as recovered, under %s", async (policy) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      const batch = { transactionId: "identical-replacement", createConflict: policy, mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: failAt("step_applied", new WorkspaceTransactionInterruptedError("Crash")) })).rejects.toThrow("Crash");
      const settings = await readSettings(pmPath);
      const located = await locateExactItem(pmPath, "pm-alpha", settings.item_format, { Task: "tasks" });
      const captured = (await readLocatedItem(located!, { schema: settings.schema })).document;
      const store = await import("../../../../src/core/store/item-store.js");
      const locate = store.locateExactItem;
      let raced = false;
      // After the resume reads the step's history and before it reads the item, a peer deletes the item and imports an identical one.
      vi.spyOn(store, "locateExactItem").mockImplementation(async (...args) => {
        if (!raced && args[1] === "pm-alpha" && (new Error().stack ?? "").includes("readCreateTarget")) {
          raced = true;
          await peer.delete("alpha", { force: true });
          await expect(commitImportedItem({ pmRoot: pmPath, id: "pm-alpha", itemPath: getItemPath(pmPath, "Task", "pm-alpha", "toon"), document: captured as never,
            author: "peer", message: "Import", settings: await readSettings(pmPath), conflictWarningPrefix: "spec_import_lock_conflict" })).resolves.toMatchObject({ committed: true });
        }
        return locate(...args);
      });
      const outcome = await client.commitItemMutations(batch).then((committed) => Object.values(committed.results), (error: unknown) => (error as { context?: { code?: string } }).context?.code);
      expect(raced).toBe(true);
      expect(outcome).toEqual(policy === "adopt" ? [{ id: "pm-alpha", op: "create", disposition: "adopted" }] : "transaction_create_conflict");
    });
  });

  it.each(["retry", "abandon"] as const)("never treats a replacement imported after a redaction audit of the step's deleted item as its own, on %s", async (path) => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      const batch = { transactionId: "redacted-replacement", createConflict: "refuse" as const, mutations: [
        { op: "create", id: "alpha", options: { title: "Alpha secret", type: "Task" } },
        { op: "update", id: "alpha", options: { title: "Updated" } },
      ] satisfies BulkItemMutation[] };
      await expect(client.commitItemMutations({ ...batch, onTransition: failAt("step_applied", new WorkspaceTransactionInterruptedError("Crash")) })).rejects.toThrow("Crash");
      // The peer deletes the item, redacts text from its history (an audit entry that changes no state), then imports another item there.
      await peer.delete("alpha", { force: true });
      await expect(peer.historyRedact("pm-alpha", { literal: ["secret"], force: true })).resolves.toMatchObject({ changed: true });
      await importItem(pmPath, "pm-alpha", "Imported");
      if (path === "retry") await expect(client.commitItemMutations(batch)).rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "pm-alpha" } });
      else expect((await client.itemTransactions.abandon("redacted-replacement", { reason: "Re-plan" })).journal.status).toBe("abandoned");
      expect((await client.get("alpha")).item).toMatchObject({ title: "Imported", status: "open" });
    });
  });

  it("leaves another writer's item blocked by a compensated create untouched when the rollback closes it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      const betaFile = getItemPath(pmPath, "Task", "pm-beta", "toon");
      let before: { item: string; history: string } | undefined;
      // After row 2's inspection the peer creates beta, blocked only by the batch's alpha; beta is captured as the peer left it.
      await injectBeforeApply(pmPath, "blocked-occupant", "2-create-beta", async () => {
        await peer.create({ id: "beta", title: "Peer", type: "Task", status: "blocked", blockedBy: "pm-alpha", blockedReason: "waiting" });
        before = { item: await readFile(betaFile, "utf8"), history: await readFile(historyPath(pmPath, "pm-beta"), "utf8") };
      });
      await expect(client.commitItemMutations({ transactionId: "blocked-occupant", createConflict: "refuse", mutations: [
        { op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } },
        { op: "create", id: "beta", options: { title: "Beta", type: "Task" } },
      ] })).rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "pm-beta" } });
      expect((await client.get("alpha")).item.status).toBe("closed");
      expect(before).toBeDefined();
      expect({ item: await readFile(betaFile, "utf8"), history: await readFile(historyPath(pmPath, "pm-beta"), "utf8") }).toEqual(before);
      expect((await client.get("beta")).item.status).toBe("blocked");
    });
  });

  it("refuses the re-apply when another writer lands between inspection and apply", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ ...plan(), onTransition: failAt("step_recorded") })).rejects.toThrow("Downstream fault");
      const peer = new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true });
      await injectBeforeApply(pmPath, "delete-retry", "1-create-alpha", async () => {
        await peer.restore("alpha", "1");
        await peer.delete("alpha", { force: true });
      });
      await expect(client.commitItemMutations(plan())).rejects.toMatchObject({ context: { code: "transaction_create_reserved", details: { created_by_step: true } } });
      await expect(client.get("alpha")).rejects.toThrow();
      expect((await client.itemTransactions.status("delete-retry"))?.journal.status).toBe("compensated");
    });
  });
});

describe("batch target ids (GH-1827)", () => {
  it("keeps the name a target was read at when another name only hard-links its item file", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Alpha", type: "Task" });
      // A second directory entry for the same item file, with no history stream of its own: not a case alias.
      await link(path.join(pmPath, "tasks", "pm-alpha.toon"), path.join(pmPath, "tasks", "old-alpha.toon"));
      expect((await _testOnlyItemTransaction.readItemSnapshot(pmPath, "old-alpha"))?.storageId).toBe("old-alpha");
      // The name has no history of its own, so the row refuses before it writes anything.
      await expect(client.commitItemMutations({ transactionId: "hard-link", mutations: [{ op: "update", id: "old-alpha", options: { title: "Changed" } }], onTransition: failAt("step_recorded") })).rejects.toThrow("Bulk update target old-alpha has no restorable history");
      expect((await client.itemTransactions.status("hard-link"))?.journal.status).toBe("compensated");
      expect((await client.get("pm-alpha")).item.title).toBe("Alpha");
      expect((await client.get("old-alpha")).item.title).toBe("Alpha");
      expect(await readdir(path.join(pmPath, "history"))).toEqual(["pm-alpha.jsonl"]);
    });
  });

  it("refuses a target the store's lookup reaches through directory parts, before reading any history", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Alpha", type: "Task" });
      const historyRead = await import("../../../../src/sdk/history-read.js");
      const reads = vi.spyOn(historyRead, "readHistoryEntries");
      await expect(_testOnlyItemTransaction.readItemSnapshot(pmPath, "../tasks/pm-alpha")).rejects.toThrow("Invalid history item id: expected a single filename.");
      // Only the lookup knows an item that an import on POSIX stored under a name no history can have.
      if (process.platform !== "win32") {
        const tasks = path.join(pmPath, "tasks");
        await writeFile(path.join(tasks, "ref:v1.toon"), await readFile(path.join(tasks, "pm-alpha.toon"), "utf8"));
        await expect(_testOnlyItemTransaction.readItemSnapshot(pmPath, "ref:v1")).rejects.toThrow("Invalid item id: expected a single filename.");
        await rm(path.join(tasks, "ref:v1.toon"));
      }
      expect(reads).not.toHaveBeenCalled();
      await expect(client.commitItemMutations({ transactionId: "traversal", mutations: [{ op: "update", id: "../tasks/pm-alpha", options: { title: "Moved" } }] })).rejects.toMatchObject({ exitCode: 2 });
      expect((await client.get("alpha")).item.title).toBe("Alpha");
    });
  });
});

describe("caller options read at entry (GH-1827)", () => {
  it("rejects, never throws synchronously, when a caller supplies no options or rows", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      let outcomes: Promise<unknown>[] = [];
      expect(() => {
        outcomes = [
          client.previewItemMutations(undefined as never), client.commitItemMutations(undefined as never), client.itemTransactions.match("none", undefined as never),
          // A row decoded as null is the validator's to refuse, through the returned promise.
          client.itemTransactions.match("none", [null] as never), client.commitItemMutations({ transactionId: "null-row", mutations: [null] as never }),
        ]
          .map(call => call.then(() => "resolved", (error: unknown) => error));
      }).not.toThrow();
      for (const outcome of await Promise.all(outcomes)) expect(outcome).toBeInstanceOf(Error);
    });
  });

  it("rejects a strict policy its options class cannot read, never committing under the default adopt", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Peer item", type: "Task", author: "peer" });
      class UnreadablePolicy {
        readonly transactionId = "unreadable-policy";
        readonly mutations: BulkItemMutation[] = [{ op: "create", id: "alpha", options: { title: "Row", type: "Task" } }];
        get createConflict(): "refuse" { throw new Error("Policy unavailable"); }
      }
      await expect(client.previewItemMutations(new UnreadablePolicy())).rejects.toThrow("Policy unavailable");
      await expect(client.commitItemMutations(new UnreadablePolicy())).rejects.toThrow("Policy unavailable");
      expect(await client.itemTransactions.status("unreadable-policy")).toBeUndefined();
      // A read that throws a non-error value still rejects with an Error carrying it.
      class TextPolicy extends UnreadablePolicy {
        override get createConflict(): "refuse" { throw "Policy text"; }
      }
      await expect(client.commitItemMutations(new TextPolicy())).rejects.toThrow(new Error("Policy text"));
      // An error from another realm fails instanceof Error here, and still rejects as itself.
      const foreign = runInNewContext("new TypeError('Foreign policy')") as Error;
      class ForeignPolicy extends UnreadablePolicy {
        override get createConflict(): "refuse" { throw foreign; }
      }
      await expect(client.commitItemMutations(new ForeignPolicy())).rejects.toBe(foreign);
      // A thrown value without a string conversion still rejects, carrying the value as its cause.
      const opaque = Object.create(null) as object;
      class OpaquePolicy extends UnreadablePolicy {
        override get createConflict(): "refuse" { throw opaque; }
      }
      const rejection = await client.commitItemMutations(new OpaquePolicy()).then(() => undefined, (error: unknown) => error as Error);
      expect(rejection).toBeInstanceOf(Error);
      expect(rejection?.cause).toBe(opaque);
      // A thrown value that even an instanceof check cannot read (a revoked proxy) still rejects both calls.
      const revocable = Proxy.revocable({}, {});
      revocable.revoke();
      class RevokedPolicy extends UnreadablePolicy {
        override get createConflict(): "refuse" { throw revocable.proxy; }
      }
      let revoked: Promise<unknown>[] = [];
      expect(() => { revoked = [client.previewItemMutations(new RevokedPolicy()), client.commitItemMutations(new RevokedPolicy())].map((call) => call.then(() => undefined, (error: unknown) => error)); }).not.toThrow();
      // Compared by identity: a matcher would itself touch the revoked proxy.
      for (const outcome of await Promise.all(revoked)) expect(outcome instanceof Error && outcome.cause === revocable.proxy).toBe(true);
      expect(await client.itemTransactions.status("unreadable-policy")).toBeUndefined();
    });
  });

  it("rejects options it cannot read with the caller's own error, and leaves rows it cannot copy to the validator", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const unreadable = { get transactionId(): string { throw new Error("Unreadable options"); }, mutations: [] };
      await expect(client.commitItemMutations(unreadable as never)).rejects.toThrow("Unreadable options");
      await expect(client.previewItemMutations({ transactionId: "no-rows" } as never)).rejects.toBeInstanceOf(Error);
      // A row the entry clone cannot copy stays as supplied, and the batch's own validation refuses it.
      const uncloneable = { op: "create", id: "alpha", options: { title: "Alpha", type: "Task", note: () => "function" } } as unknown as BulkItemMutation;
      await expect(client.commitItemMutations({ transactionId: "uncloneable", mutations: [uncloneable] })).rejects.toBeInstanceOf(Error);
      await expect(client.get("alpha")).rejects.toThrow();
    });
  });

  it("leaves a row a copy would change to the batch validator, which refuses a finalize guard it cannot judge", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Alpha", type: "Task" });
      class Guard { readonly key = "title"; readonly value = "Other"; }
      const guarded = (): BulkItemMutation => {
        const row = { op: "finalize", id: "alpha", set: { title: "Finalized" } } as BulkItemMutation;
        // A clone drops a non-enumerable property, which would leave the finalization unguarded.
        Object.defineProperty(row, "match", { value: new Guard(), enumerable: false });
        return row;
      };
      await expect(client.previewItemMutations({ transactionId: "hidden-guard", mutations: [guarded()] })).rejects.toThrow("match must be a plain object");
      await expect(client.commitItemMutations({ transactionId: "hidden-guard", mutations: [guarded()] })).rejects.toThrow("match must be a plain object");
      expect((await client.get("alpha")).item.title).toBe("Alpha");
    });
  });

  it("judges every row it does not copy exactly as a direct SDK preview does", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Alpha", type: "Task" });
      const create = (options: Record<string, unknown>): BulkItemMutation => ({ op: "create", id: "beta", options: { title: "Beta", type: "Task", ...options } } as BulkItemMutation);
      const cyclic = create({});
      (cyclic as { options: Record<string, unknown> }).options.self = (cyclic as { options: Record<string, unknown> }).options;
      const subclassedUnset = Object.setPrototypeOf(["estimate"], class extends Array {}.prototype) as string[];
      const variants: Record<string, () => BulkItemMutation> = {
        cyclic: () => cyclic,
        "class instance value": () => create({ due: new Date("2026-12-31T00:00:00Z") }),
        "plain array": () => ({ op: "finalize", id: "alpha", unset: ["estimate"] }),
        "subclassed array": () => ({ op: "finalize", id: "alpha", unset: subclassedUnset }),
        "symbol key": () => Object.assign(create({}), { [Symbol("tag")]: true }),
        // The copy keeps the null prototype, so the validator judges the shape supplied.
        "null prototype": () => ({ op: "finalize", id: "alpha", set: Object.assign(Object.create(null) as Record<string, string>, { title: "Changed" }) }),
        // A proxy reads as plain data, but a clone of it throws: the row stays as supplied.
        proxy: () => new Proxy(create({}), {}),
      };
      const outcome = (call: Promise<{ records: unknown[] }>) => call.then((preview) => ({ records: preview.records.length }), (error: unknown) => ({ refused: (error as Error).message }));
      for (const [name, row] of Object.entries(variants)) {
        const viaClient = await outcome(client.previewItemMutations({ transactionId: "variants", mutations: [row()] }));
        const direct = await outcome(previewItemMutations({ pmRoot: pmPath, author: "importer", transactionId: "variants", mutations: [row()] }));
        expect({ name, outcome: viaClient }).toEqual({ name, outcome: direct });
      }
    });
  });

  it("copies a plain row whose fields share one array, so an edit while pending changes nothing it writes", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Alpha", type: "Task", assignee: "importer" });
      const shared = ["assignee"];
      const pending = client.commitItemMutations({ transactionId: "shared-array", mutations: [{ op: "finalize", id: "alpha", set: { tags: shared }, unset: shared }] });
      shared.splice(0, 1, "estimate");
      await pending;
      const item = (await client.get("alpha")).item as { assignee?: string; tags?: string[] };
      expect(item.assignee).toBeUndefined();
      expect(item.tags).toEqual(["assignee"]);
    });
  });

  it("copies null-prototype options at entry, so neither a commit nor a match judges an edit made while pending", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const options = (title: string) => Object.assign(Object.create(null) as Record<string, string>, { title, type: "Task" });
      const created = options("Original");
      const pending = client.commitItemMutations({ transactionId: "null-options", mutations: [{ op: "create", id: "alpha", options: created as never }] });
      created.title = "Edited";
      await pending;
      expect((await client.get("alpha")).item.title).toBe("Original");
      await expect(client.commitItemMutations({ transactionId: "null-match", mutations: [{ op: "create", id: "beta", options: options("Beta") as never }], onTransition: (event) => {
        if (event.transition === "prepared") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      // A row that does not match when match is called is not a match because an edit made it match during the read.
      const candidate = options("Other");
      const matching = client.itemTransactions.match("null-match", [{ op: "create", id: "beta", options: candidate as never }]);
      candidate.title = "Beta";
      expect(await matching).toEqual({ kind: "mismatch", reason: "different_rows" });
    });
  });

  it("commits the rows and payloads supplied at entry", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const rows: BulkItemMutation[] = [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }];
      const pending = client.commitItemMutations({ transactionId: "rows-entry", mutations: rows });
      (rows[0] as { options: { title: string } }).options.title = "Edited";
      rows.push({ op: "create", id: "beta", options: { title: "Beta", type: "Task" } });
      await pending;
      expect((await client.get("alpha")).item.title).toBe("Alpha");
      await expect(client.get("beta")).rejects.toThrow();
    });
  });

  it("judges the candidate payloads supplied at entry and returns the caller's own rows", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const recorded = (): BulkItemMutation[] => [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }];
      await expect(client.commitItemMutations({ transactionId: "match-payload", mutations: recorded(), onTransition: (event) => {
        if (event.transition === "prepared") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      const renamed: BulkItemMutation = { op: "create", id: "alpha", options: { title: "Renamed", type: "Task" } };
      const pending = client.itemTransactions.match("match-payload", [renamed]);
      (renamed as { options: { title: string } }).options.title = "Alpha";
      expect(await pending).toEqual({ kind: "mismatch", reason: "different_rows" });
      // A row edited while the read is pending is not returned as matching: a commit of it would refuse.
      const edited = recorded();
      const editedMatch = client.itemTransactions.match("match-payload", edited);
      (edited[0] as { options: { title: string } }).options.title = "Edited";
      expect(await editedMatch).toEqual({ kind: "mismatch", reason: "different_rows" });
      // A row edited into one the validator refuses is not a match either.
      const broken = recorded();
      const brokenMatch = client.itemTransactions.match("match-payload", broken);
      (broken[0] as { op: string }).op = "unknown";
      expect(await brokenMatch).toEqual({ kind: "mismatch", reason: "different_rows" });
      const rows = recorded();
      const exact = await client.itemTransactions.match("match-payload", rows);
      expect(exact.kind).toBe("exact");
      expect(exact.kind === "mismatch" ? undefined : exact.mutations[0]).toBe(rows[0]);
    });
  });

  it("returns match rows only if they still match once the call's extension teardown finishes", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer" });
      const recorded = (): BulkItemMutation[] => [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }];
      await expect(new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true }).commitItemMutations({ transactionId: "match-teardown", mutations: recorded(), onTransition: (event) => {
        if (event.transition === "prepared") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      const rows = recorded();
      const loader = await import("../../../../src/core/extensions/loader.js");
      const deactivate = loader.deactivateExtensions;
      let edited = false;
      // The caller edits its row while the call tears its extensions down, after the journal read.
      vi.spyOn(loader, "deactivateExtensions").mockImplementation(async (...args) => {
        if (!edited) { edited = true; (rows[0] as { options: { title: string } }).options.title = "Edited"; }
        return deactivate(...args);
      });
      expect(await client.itemTransactions.match("match-teardown", rows)).toEqual({ kind: "mismatch", reason: "different_rows" });
      expect(edited).toBe(true);
    });
  });

  it("captures the controls of a function passed as options when called", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true }).create({ id: "alpha", title: "Peer", type: "Task" });
      const callable = (): BulkItemMutation[] => [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }];
      for (const call of ["preview", "commit"] as const) {
        // A function carrying the declared fields, whose strict control the caller relaxes right after the call starts.
        const options = Object.assign(() => undefined, { transactionId: `callable-${call}`, mutations: callable(), createConflict: "refuse" as "refuse" | "adopt" });
        const pending = call === "preview" ? client.previewItemMutations(options) : client.commitItemMutations(options);
        options.createConflict = "adopt";
        await expect(pending).rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "pm-alpha" } });
      }
    });
  });

  it("binds a client batch's observer that carries its own bind property", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const seen: string[] = [];
      const receivers: unknown[] = [];
      // A non-arrow observer, so the test sees the receiver the client calls it with.
      const onTransition = Object.assign(function (this: unknown, { transition }: WorkspaceTransactionTransitionContext): void {
        seen.push(transition);
        receivers.push(this);
      }, { bind: "metadata" });
      Object.defineProperty(onTransition, "name", { get: () => { throw new Error("name read"); } });
      const options = { transactionId: "client-bind-property", mutations: [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }] satisfies BulkItemMutation[], onTransition };
      await expect(client.commitItemMutations(options)).resolves.toMatchObject({ status: "committed" });
      expect(seen).toContain("committed");
      expect(receivers.length).toBeGreaterThan(0);
      expect(receivers.every((receiver) => receiver === options)).toBe(true);
    });
  });

  it("captures every row of an array whose own map method skips rows", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await new PmClient({ pmRoot: pmPath, author: "peer", noExtensions: true }).create({ id: "beta", title: "Peer", type: "Task" });
      class FirstRowOnly<T> extends Array<T> {
        // A map that hands back only the first row; the array's iterator still yields every row.
        override map<U>(callback: (value: T, index: number, array: T[]) => U): U[] { return [callback(this[0]!, 0, this)]; }
      }
      const rows = FirstRowOnly.from<BulkItemMutation>([
        { op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } },
        { op: "create", id: "beta", options: { title: "Beta", type: "Task" } },
      ]);
      await expect(client.previewItemMutations({ transactionId: "first-row-only", createConflict: "refuse", mutations: rows }))
        .rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "pm-beta" } });
      await expect(client.commitItemMutations({ transactionId: "first-row-only", createConflict: "refuse", mutations: rows }))
        .rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "pm-beta" } });
      await expect(client.get("alpha")).rejects.toMatchObject({ context: { code: "item_not_found" } });
    });
  });

  it("keeps a createConflict a caller's options class declares as a getter", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.create({ id: "alpha", title: "Peer item", type: "Task", author: "peer" });
      class StrictBatch {
        readonly transactionId = "getter-strict";
        readonly mutations: BulkItemMutation[] = [{ op: "create", id: "alpha", options: { title: "Row", type: "Task" } }];
        get createConflict(): "refuse" { return "refuse"; }
      }
      await expect(client.previewItemMutations(new StrictBatch())).rejects.toMatchObject({ context: { code: "transaction_create_conflict" } });
      await expect(client.commitItemMutations(new StrictBatch())).rejects.toMatchObject({ context: { code: "transaction_create_conflict" } });
    });
  });

  it("matches the candidate rows supplied at entry, before the journal read", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const rows: BulkItemMutation[] = [{ op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } }];
      await expect(client.commitItemMutations({ transactionId: "match-entry", mutations: rows, onTransition: (event) => {
        if (event.transition === "prepared") throw new WorkspaceTransactionInterruptedError("Crash");
      } })).rejects.toThrow("Crash");
      const pending = client.itemTransactions.match("match-entry", rows);
      rows.push({ op: "create", id: "beta", options: { title: "Beta", type: "Task" } });
      expect((await pending).kind).toBe("exact");
    });
  });
});

describe("recorded batch controls (GH-1827)", () => {
  const strict = { transactionId: "strict-resume", createCompensation: "delete" as const, createConflict: "refuse" as const, mutations: [
    { op: "create", id: "alpha", options: { title: "Alpha", type: "Task" } },
  ] satisfies BulkItemMutation[] };
  const interrupt = (event: WorkspaceTransactionTransitionContext) => { if (event.transition === "prepared") throw new WorkspaceTransactionInterruptedError("Crash"); };

  it("offers only a replay under the recorded controls when a committed strict batch is replayed under others", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await client.commitItemMutations(strict);
      const refusal = await client.commitItemMutations({ transactionId: strict.transactionId, mutations: strict.mutations, createCompensation: "delete" }).then(() => undefined, (error: unknown) => error as { context?: { code?: string; required?: string; nextSteps?: string[] } });
      expect(refusal?.context?.code).toBe("transaction_plan_mismatch");
      // The coordinator refuses to abandon a committed journal, so the refusal never offers it.
      expect(refusal?.context?.required).toMatch(/^Replay the committed transaction/u);
      expect(refusal?.context?.nextSteps?.join(" ")).not.toContain("abandon");
    });
  });

  it("resumes a strict batch only under the controls its journal recorded", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ ...strict, onTransition: interrupt })).rejects.toThrow("Crash");
      await client.create({ id: "alpha", title: "Peer item", type: "Task", author: "peer" });
      await expect(client.commitItemMutations({ transactionId: strict.transactionId, mutations: strict.mutations })).rejects.toMatchObject({ context: {
        code: "transaction_plan_mismatch",
        details: { transaction_id: "strict-resume", recorded: { createCompensation: "delete", createConflict: "refuse" }, supplied: { createCompensation: "close", createConflict: "adopt" } },
      } });
      // Only the compensation policy differs: the guidance names the CLI flag for each recorded control.
      await expect(client.commitItemMutations({ ...strict, createCompensation: "close" })).rejects.toMatchObject({ context: { code: "transaction_plan_mismatch", nextSteps: [
        expect.stringContaining("repeat --create-compensation and --create-conflict with the recorded values"), expect.any(String),
      ] } });
      // Only the conflict policy differs: without its comparison this retry would adopt the peer's item.
      await expect(client.commitItemMutations({ ...strict, createConflict: "adopt" })).rejects.toMatchObject({ context: { code: "transaction_plan_mismatch", details: { recorded: { createConflict: "refuse" }, supplied: { createCompensation: "delete", createConflict: "adopt" } } } });
      await expect(previewItemMutations({ pmRoot: pmPath, author: "importer", transactionId: strict.transactionId, mutations: strict.mutations })).rejects.toMatchObject({ context: { code: "transaction_plan_mismatch" } });
      await expect(previewItemMutations({ pmRoot: pmPath, author: "importer", transactionId: strict.transactionId, mutations: strict.mutations, createCompensation: "delete", createConflict: "adopt" })).rejects.toMatchObject({ context: { code: "transaction_plan_mismatch" } });
      expect((await client.itemTransactions.status("strict-resume"))?.journal.status).toBe("applying");
      await expect(client.commitItemMutations(strict)).rejects.toMatchObject({ context: { code: "transaction_create_conflict", item_id: "pm-alpha" } });
      expect((await client.itemTransactions.status("strict-resume"))?.journal.status).toBe("compensated");
      expect((await client.get("alpha")).item.title).toBe("Peer item");
    });
  });

  it("replays a committed batch only under its recorded controls and previews a refusal the commit would make", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      const rows: BulkItemMutation[] = [{ op: "create", id: "done", options: { title: "Done", type: "Task" } }];
      await client.commitItemMutations({ transactionId: "done", mutations: rows });
      await expect(client.commitItemMutations({ transactionId: "done", createConflict: "refuse", mutations: rows })).rejects.toMatchObject({ context: { code: "transaction_plan_mismatch" } });
      expect(await client.commitItemMutations({ transactionId: "done", mutations: rows })).toMatchObject({ status: "committed", recovered: true });
      await expect(previewItemMutations({ pmRoot: pmPath, author: "importer", transactionId: "fresh", createConflict: "refuse", mutations: rows })).rejects.toMatchObject({ context: { code: "transaction_create_conflict" } });
      expect((await previewItemMutations({ pmRoot: pmPath, author: "importer", transactionId: "fresh", mutations: rows })).validated).toBe(true);
    });
  });

  it("refuses to resume a journal whose recorded item controls are malformed", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ ...strict, onTransition: interrupt })).rejects.toThrow("Crash");
      const journal = await readJournalFile<{ recoveryData: Record<string, unknown> }>(journalPath(pmPath, "strict-resume"));
      journal.recoveryData.createConflict = "merge";
      await writeJournalFile(journalPath(pmPath, "strict-resume"), journal);
      await expect(client.commitItemMutations(strict)).rejects.toMatchObject({ context: { code: "transaction_plan_mismatch", details: { recorded: null } } });
      await expect(client.get("alpha")).rejects.toThrow();
    });
  });

  it("resumes a journal recorded without item recovery data by its step ids alone", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "importer", noExtensions: true });
      await expect(client.commitItemMutations({ ...strict, onTransition: interrupt })).rejects.toThrow("Crash");
      const journal = await readJournalFile<Record<string, unknown>>(journalPath(pmPath, "strict-resume"));
      delete journal.recoveryData;
      await writeJournalFile(journalPath(pmPath, "strict-resume"), journal);
      expect(await client.commitItemMutations({ transactionId: strict.transactionId, mutations: strict.mutations })).toMatchObject({ status: "committed", recovered: true });
    });
  });
});
