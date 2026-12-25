import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { attributedHistoryContext, withCheckpointMutation, withTransactionStepMutation } from "../../../../src/core/checkpoint/mutation-context.js";
import { acquireLockLease } from "../../../../src/core/lock/lock.js";
import { clearActiveExtensionHooks, createEmptyExtensionHookRegistry, createEmptyExtensionRegistrationRegistry, runActiveBeforeMutationHooks, runActiveCommandHandler, runActiveOnWriteHooks, runActiveServiceOverride, setActiveExtensionCommands, setActiveExtensionHooks, setActiveExtensionRegistrations, setActiveExtensionServices } from "../../../../src/core/extensions/index.js";
import { pinnedStorageId } from "../../../../src/core/store/exact-item-lookup-scope.js";
import { mutateItem, runWithExactItemLookup } from "../../../../src/core/store/item-store.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { runCreate } from "../../../../src/sdk/lifecycle/create.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

describe("bulk checkpoint attribution isolation", () => {
  it("scopes nested and concurrent contexts to their own tracker and item", async () => {
    const root = "/tracker";
    const context = { pmRoot: root, itemId: "pm-a", checkpointId: "batch-a" };
    expect(attributedHistoryContext(root, "pm-a")).toBeUndefined();
    await Promise.all([withCheckpointMutation(context, async () => {
      expect(attributedHistoryContext(root, "pm-a")).toEqual({ bulk_checkpoint: "batch-a" });
      expect(attributedHistoryContext("/other", "pm-a")).toBeUndefined();
      expect(attributedHistoryContext(root, "pm-peer")).toBeUndefined();
      await withCheckpointMutation({ ...context, checkpointId: "nested" }, async () => {
        expect(attributedHistoryContext(root, "pm-a")).toEqual({ bulk_checkpoint: "nested" });
      });
      expect(attributedHistoryContext(root, "pm-a")).toEqual({ bulk_checkpoint: "batch-a" });
    }), withCheckpointMutation({ ...context, checkpointId: "batch-b" }, async () => {
      await Promise.resolve();
      expect(attributedHistoryContext(root, "pm-a")).toEqual({ bulk_checkpoint: "batch-b" });
    })]);
    expect(attributedHistoryContext(root, "pm-a")).toBeUndefined();
  });

  it("leaves extension code out, also what it goes on to do after the attributed write returned", async () => {
    const seen: unknown[] = [];
    const later: Array<Promise<void>> = [];
    let proceed = (): void => undefined;
    const returned = new Promise<void>((resolve) => { proceed = resolve; });
    const note = () => {
      seen.push(attributedHistoryContext("/tracker", "pm-a") ?? "own");
      later.push(returned.then(() => { seen.push(attributedHistoryContext("/tracker", "pm-a") ?? "own"); }));
    };
    const hooks = createEmptyExtensionHookRegistry();
    hooks.onWrite = [{ layer: "project", name: "observer", run: note }];
    hooks.beforeMutation = [{ layer: "project", name: "guard", run: () => { note(); return { allow: true }; } }];
    setActiveExtensionHooks(hooks);
    setActiveExtensionCommands({ overrides: [], handlers: [{ layer: "project", name: "templates", command: "templates show", run: note }] } as never);
    setActiveExtensionServices({ overrides: [{ layer: "project", name: "storage", service: "item_store_write", run: () => { note(); return undefined; } }, { layer: "project", name: "locks", service: "lock_acquire", run: () => { note(); return { release: note }; } }] } as never);
    try {
      await withTransactionStepMutation({ pmRoot: "/tracker", itemId: "pm-a", marker: "step" }, async () => {
        await runActiveBeforeMutationHooks({ operation: "update", pm_root: "/tracker", before: null, after: null, changed_fields: [], author: "me", sdk: {} as never });
        await runActiveServiceOverride("item_store_write", {});
        await runActiveCommandHandler({ command: "templates show", args: [], options: {}, global: {}, pm_root: "/tracker" } as never);
        await (await acquireLockLease("/tracker", "pm-a", 60, "me")).release();
        await runActiveOnWriteHooks({ path: "/tracker/tasks/pm-a.toon", scope: "project", op: "update" } as never);
        expect(attributedHistoryContext("/tracker", "pm-a")).toEqual({ item_transaction_step: "step" });
      });
      proceed();
      await Promise.all(later);
      expect(seen).toEqual(Array.from({ length: 12 }, () => "own"));
    } finally {
      clearActiveExtensionHooks();
    }
  });

  it("attributes a locked write and nothing that the write calls, a result an extension returned included", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "me", noExtensions: true });
      const { item: { id } } = await client.create({ title: "Work", type: "Task" } as never);
      const settings = await readSettings(pmPath);
      const seen: Array<Record<string, unknown> | "own"> = [];
      let target = id;
      const note = () => { seen.push(attributedHistoryContext(pmPath, target) ?? pinnedStorageId(pmPath, target) ?? "own"); };
      setActiveExtensionRegistrations({ ...createEmptyExtensionRegistrationRegistry(), commands: [{ layer: "project", name: "templates", command: "templates show", action: "templates-show" }] } as never);
      setActiveExtensionCommands({ overrides: [], handlers: [{ layer: "project", name: "templates", command: "templates show", run: () => ({ get options() { note(); return { tags: "templated" }; } }) }] } as never);
      setActiveExtensionServices({ overrides: [
        { layer: "project", name: "locks", service: "lock_acquire", run: () => ({ get release() { note(); return note; } }) },
        { layer: "project", name: "storage", service: "item_store_write", run: () => ({ get skip_write() { note(); return false; } }) },
      ] } as never);
      try {
        await withTransactionStepMutation({ pmRoot: pmPath, itemId: id, marker: "step" }, () => runWithExactItemLookup(pmPath, id, () => mutateItem({ pmRoot: pmPath, settings, id, op: "update", author: "me", mutate: ({ metadata }) => { seen.push(attributedHistoryContext(pmPath, id) ?? "own"); metadata.title = "Renamed"; return { changedFields: ["title"] }; } }), id));
        expect(seen.length).toBeGreaterThan(3);
        target = "pm-second";
        const updates = seen.length;
        await withTransactionStepMutation({ pmRoot: pmPath, itemId: target, marker: "step" }, () => runCreate({ id: target, title: "Second", type: "Task", createMode: "progressive", template: "demo" } as never, { path: pmPath }));
        expect(seen.length).toBeGreaterThan(updates);
      } finally {
        clearActiveExtensionHooks();
      }
      expect(new Set(seen)).toEqual(new Set(["own"]));
      for (const written of [id, target]) {
        const [last] = (await readFile(path.join(pmPath, "history", `${written}.jsonl`), "utf8")).trim().split("\n").slice(-1);
        expect(JSON.parse(last!)).toMatchObject({ message: "step", context: { item_transaction_step: "step" } });
      }
    });
  });
});
