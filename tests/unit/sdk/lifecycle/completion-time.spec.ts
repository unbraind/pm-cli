/** Every status that means the work was done has a completion time, and no other status has one (GH-1931). */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isDoneStatus } from "../../../../src/core/item/status.js";
import { resolveRuntimeStatusRegistry } from "../../../../src/core/schema/runtime-schema.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { mutateItem } from "../../../../src/core/store/item-store.js";
import { settleCompletionTime } from "../../../../src/sdk/lifecycle/completion-time.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import type { ItemMetadata } from "../../../../src/types/index.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

const day = "2026-01-02T00:00:00.000Z";
const refusal = (status: string) => `--completed-at needs a status that means the work was done (closed, accepted); the status of this item is ${status}.`;

/** A workspace with the custom status `accepted` for done work, and a client for it. */
async function withAcceptedStatus(run: (client: PmClient, context: TempPmContext) => Promise<void>): Promise<void> {
  await withTempPmPath(async (context) => {
    const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
    await client.run("schema", { subcommand: "add-status", name: "accepted", options: { role: ["terminal_done"] } } as never);
    await run(client, context);
  });
}

const create = async (client: PmClient, options: Record<string, unknown> = {}) => (await client.create({ title: "Work", type: "Task", createMode: "progressive", ...options } as never)).item;
const read = async (client: PmClient, id: string) => (await client.get(id, { full: true })).item;

describe("a new item", () => {
  it("stores the given day or the time of the create in a done status, and is refused a day in any other", async () => {
    await withAcceptedStatus(async (client) => {
      for (const status of ["closed", "accepted"]) {
        expect(await create(client, { status, closeReason: "Done", completedAt: "2026-01-02" })).toMatchObject({ status, completed_at: day });
        const stamped = await create(client, { status, closeReason: "Done" });
        expect(stamped.completed_at).toBe(stamped.created_at);
      }
      for (const status of ["canceled", "open"]) {
        await expect(create(client, { status, closeReason: "No", completedAt: day })).rejects.toMatchObject({
          message: refusal(status), exitCode: 2, context: { code: "invalid_argument_value", field: "completed_at", nextSteps: [expect.stringContaining("Leave out --completed-at")] },
        });
      }
      expect(await create(client, { status: "canceled", closeReason: "No" })).not.toHaveProperty("completed_at");
    });
  });
});

describe("a move between statuses", () => {
  it("stamps a done status once, keeps the time between done statuses, and clears it for work that is not done", async () => {
    await withAcceptedStatus(async (client) => {
      const { id } = await create(client);
      const accepted = await client.update(id, { status: "accepted" });
      expect(accepted.changed_fields).toEqual(["status", "completed_at"]);
      expect(accepted.item.completed_at).toEqual(expect.any(String));
      expect(accepted.item).not.toHaveProperty("closed_at");
      expect((await client.update(id, { completedAt: day })).item.completed_at).toBe(day);
      const closed = await client.update(id, { status: "closed", closeReason: "Done" });
      expect(closed.item).toMatchObject({ status: "closed", completed_at: day });
      const canceled = await client.update(id, { status: "canceled", closeReason: "Not needed" });
      expect(canceled.changed_fields).toEqual(["status", "completed_at", "close_reason"]);
      expect(canceled.item).not.toHaveProperty("completed_at");
      await expect(client.update(id, { completedAt: day })).rejects.toThrow(refusal("canceled"));
      expect((await client.update(id, { status: "accepted", completedAt: day })).item).toMatchObject({ status: "accepted", completed_at: day });
      expect((await client.update(id, { status: "open" })).item).not.toHaveProperty("completed_at");
      await expect(client.update(id, { completedAt: day })).rejects.toThrow(refusal("open"));
    });
  });

  it("follows the same rule for a bulk update and an item batch", async () => {
    await withAcceptedStatus(async (client) => {
      const [first, second, third] = [await create(client), await create(client), await create(client)].map(({ id }) => id) as [string, string, string];
      await client.run("update-many", { options: { ids: [first, second].join(","), status: "accepted" } });
      for (const id of [first, second]) expect((await read(client, id)).completed_at).toEqual(expect.any(String));
      await client.run("update-many", { options: { ids: second, status: "canceled", closeReason: "No" } });
      expect(await read(client, second)).not.toHaveProperty("completed_at");
      await client.commitItemMutations({ transactionId: "done", mutations: [{ op: "update", id: third, options: { status: "accepted", completedAt: day } }] });
      expect((await read(client, third)).completed_at).toBe(day);
      await expect(client.commitItemMutations({ transactionId: "not-done", mutations: [{ op: "update", id: third, options: { status: "canceled", completedAt: day } }] })).rejects.toThrow();
      expect(await read(client, third)).toMatchObject({ status: "accepted", completed_at: day });
    });
  });

  it("leaves a time that an earlier release stored on a canceled item readable, and the item editable", async () => {
    await withAcceptedStatus(async (client, { pmPath }) => {
      const { id } = await create(client, { status: "canceled", closeReason: "No" });
      await mutateItem({ pmRoot: pmPath, settings: await readSettings(pmPath), id, op: "update", author: "holder", mutate: ({ metadata }) => { metadata.completed_at = day; return { changedFields: ["completed_at"] }; } });
      await client.update(id, { title: "Renamed" });
      await client.update(id, { status: "canceled", priority: "1" });
      expect(await read(client, id)).toMatchObject({ title: "Renamed", priority: 1, status: "canceled", completed_at: day });
    });
  });

  it("dates only a real move into a done status: not a repeated one, and anew when a canceled item held an older time", async () => {
    await withAcceptedStatus(async (client, { pmPath }) => {
      const change = async (id: string, edit: (metadata: ItemMetadata) => void) => mutateItem({ pmRoot: pmPath, settings: await readSettings(pmPath), id, op: "update", author: "holder", mutate: ({ metadata }) => { edit(metadata); return { changedFields: ["completed_at"] }; } });
      const { id: legacy } = await create(client, { status: "accepted", closeReason: "Done" });
      await change(legacy, (metadata) => { delete metadata.completed_at; });
      expect((await client.update(legacy, { status: "accepted" })).changed_fields).toEqual([]);
      expect(await read(client, legacy)).not.toHaveProperty("completed_at");

      const { id: canceled } = await create(client, { status: "canceled", closeReason: "No" });
      await change(canceled, (metadata) => { metadata.completed_at = day; });
      // A move to another status that is not done drops the older time as well.
      await client.run("schema", { subcommand: "add-status", name: "abandoned", options: { role: ["terminal_canceled"] } } as never);
      expect((await client.update(canceled, { status: "abandoned" })).changed_fields).toContain("completed_at");
      expect(await read(client, canceled)).not.toHaveProperty("completed_at");
      await change(canceled, (metadata) => { metadata.completed_at = day; });
      const accepted = (await client.update(canceled, { status: "accepted", closeReason: "Done" })).item.completed_at;
      expect(accepted).not.toBe(day);
      expect((await client.close(canceled, "Shipped")).item.completed_at).toBe(accepted);
    });
  });

  it("clears the time when closing a blocker moves an item back to active work", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "holder" });
      await client.run("schema", { subcommand: "add-status", name: "accepted", options: { role: ["terminal_done", "blocked"] } } as never);
      const { id: blocker } = await create(client);
      const { id: waiting } = await create(client, { status: "accepted", blockedBy: blocker, closeReason: "Done" });
      expect(await read(client, waiting)).toHaveProperty("completed_at");
      await client.close(blocker, "Done");
      expect(await read(client, waiting)).toMatchObject({ status: "open" });
      expect(await read(client, waiting)).not.toHaveProperty("completed_at");
    });
  });

  it("carries an item of a done status through export and import data without losing its day", async () => {
    await withAcceptedStatus(async (client) => {
      const source = await create(client, { status: "accepted", closeReason: "Done", completedAt: day });
      const { status, close_reason: closeReason, completed_at: completedAt } = await read(client, source.id);
      const copy = await create(client, { status, closeReason, completedAt });
      expect(copy).toMatchObject({ status: "accepted", close_reason: "Done", completed_at: day });
    });
  });
});

describe("the rule itself", () => {
  it("counts the close status and every status with the role terminal_done as done, in any spelling", () => {
    const registry = resolveRuntimeStatusRegistry({ statuses: [{ id: "open", roles: ["active", "default_open"] }, { id: "closed", roles: ["terminal", "default_close"] }, { id: "canceled", roles: ["terminal", "terminal_canceled", "default_cancel"] }, { id: "accepted", roles: ["terminal_done"], aliases: ["ok"] }, { id: "archived", roles: ["terminal"] }] } as never);
    expect(["closed", "accepted", "ok"].map((status) => isDoneStatus(status, registry))).toEqual([true, true, true]);
    expect(["open", "canceled", "archived", "unknown"].map((status) => isDoneStatus(status, registry))).toEqual([false, false, false, false]);
  });

  it("reads a stored null as no completion time", () => {
    const registry = resolveRuntimeStatusRegistry({} as never);
    const item = { status: "closed", completed_at: null } as unknown as ItemMetadata;
    expect(settleCompletionTime(item, "open", registry, day)).toBe(true);
    expect(item.completed_at).toBe(day);
    expect(settleCompletionTime(item, "closed", registry, "2026-03-03T00:00:00.000Z")).toBe(false);
    // A closed item without any time is dated together with its closing time.
    const undated = { status: "closed", closed_at: day } as ItemMetadata;
    expect(settleCompletionTime(undated, "closed", registry, "2026-03-03T00:00:00.000Z")).toBe(false);
    expect(settleCompletionTime(undated, "closed", registry, day)).toBe(true);
    expect(undated.completed_at).toBe(day);
  });
});

describe("a schema field that stores completed_at", () => {
  /** The refusal of a field value, which names the flag of the field instead of an option the caller did not use. */
  const refusedField = (status: string, flag = "--finished-on") => ({
    message: `${flag} needs a status that means the work was done (closed); the status of this item is ${status}.`,
    context: { code: "invalid_argument_value", field: "completed_at", nextSteps: [expect.stringContaining(`Leave out ${flag}, or`)] },
  });

  async function withField(run: (client: PmClient, context: TempPmContext) => Promise<void>): Promise<void> {
    await withTempPmPath(async (context) => {
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [
        { key: "authored", metadata_key: "completed_at", type: "string", commands: ["create"], cli_flag: "-z" },
        { key: "finished_on", metadata_key: "completed_at", type: "string", commands: ["create", "update"], cli_flag: "finished-on" },
        { key: "new_state", metadata_key: "status", type: "string", commands: ["create", "update"], cli_flag: "new-state" },
      ] }));
      await run(new PmClient({ pmRoot: context.pmPath, author: "holder" }), context);
    });
  }

  it("follows the rule of --completed-at on create and on update", async () => {
    await withField(async (client) => {
      // Two fields of create store the time, one of update does.
      await expect(create(client, { finishedOn: day })).rejects.toMatchObject(refusedField("open", "-z or --finished-on"));
      expect(await create(client, { status: "closed", closeReason: "Done", finishedOn: day })).toMatchObject({ completed_at: day });
      // An empty value clears the time on purpose, whatever the status.
      expect(await create(client, { newState: "closed", closeReason: "Done", finishedOn: "" })).not.toHaveProperty("completed_at");
      expect(await create(client, { finishedOn: "" })).not.toHaveProperty("completed_at");

      const { id } = await create(client);
      await expect(client.update(id, { finishedOn: day } as never)).rejects.toMatchObject(refusedField("open"));
      expect(await read(client, id)).not.toHaveProperty("completed_at");
      // A closing update stores the time with the closure, and a closed item takes a corrected one without another closure.
      const closed = await client.update(id, { newState: "closed", closeReason: "Done", finishedOn: day } as never);
      expect(closed.item).toMatchObject({ status: "closed", completed_at: day });
      // The text stays as given, since the field can limit its values to certain texts.
      const corrected = await client.update(id, { finishedOn: "2026-01-03T00:00:00Z" } as never);
      expect(corrected.item).toMatchObject({ completed_at: "2026-01-03T00:00:00Z", closed_at: closed.item.closed_at });
      expect(corrected.changed_fields).toEqual(["completed_at"]);
      // A reopen in the same request would leave a time on open work.
      await expect(client.update(id, { status: "open", finishedOn: day } as never)).rejects.toMatchObject(refusedField("open"));
      expect(await read(client, id)).toMatchObject({ status: "closed", completed_at: "2026-01-03T00:00:00Z" });
      await expect(client.update(id, { finishedOn: "someday" } as never)).rejects.toThrow(/completed_at must be a valid ISO timestamp/u);
    });
  });

  it("stores nothing when the closure it belongs to is refused", async () => {
    await withField(async (client, context) => {
      const { id } = await create(client);
      const before = await read(client, id);
      const file = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(file, "utf8")) as { governance?: Record<string, unknown> };
      await writeFile(file, JSON.stringify({ ...settings, governance: { ...settings.governance, preset: "custom", close_validation_default: "strict" } }));
      await expect(client.update(id, { newState: "closed", closeReason: "Done", finishedOn: day } as never)).rejects.toMatchObject({ context: { code: "close_validation_missing_fields" } });
      expect(await read(client, id)).toEqual(before);
    });
  });
});
