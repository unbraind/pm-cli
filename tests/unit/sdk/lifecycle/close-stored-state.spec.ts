/**
 * What a close and the writes around it may store: an item every read accepts (pm-6gb5ea), closure evidence only the
 * caller supplied (pm-zm2q04), and an unblocked dependent only when the item as locked has no open blocker (pm-knqs5f).
 */
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearActiveExtensionHooks, setActiveExtensionHooks, setActiveExtensionServices } from "../../../../src/core/extensions/index.js";
import { serializeItemDocument } from "../../../../src/core/item/item-format.js";
import { DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS } from "../../../../src/core/store/item-metadata-cache.js";
import { listAllItemMetadataLight, mutateItem } from "../../../../src/core/store/item-store.js";
import { acquireLock } from "../../../../src/core/lock/lock.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { planClose, runClose, writeClose } from "../../../../src/sdk/lifecycle/close.js";
import { runCloseMany } from "../../../../src/sdk/lifecycle/close-many.js";
import { runDelete } from "../../../../src/sdk/lifecycle/delete.js";
import { runRestore } from "../../../../src/sdk/lifecycle/restore.js";
import { runUpdate } from "../../../../src/sdk/lifecycle/update.js";
import { runUpdateMany } from "../../../../src/sdk/lifecycle/update-many.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import type { ItemDocument } from "../../../../src/types/index.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

afterEach(() => clearActiveExtensionHooks());

const itemFile = (context: TempPmContext, id: string) => path.join(context.pmPath, "tasks", `${id}.toon`);
const historyFile = (context: TempPmContext, id: string) => path.join(context.pmPath, "history", `${id}.jsonl`);
const create = async (client: PmClient, options: Record<string, unknown> = {}): Promise<string> =>
  (await client.create({ title: "Work", type: "Task", createMode: "progressive", ...options } as never)).item.id;

/** A client in a tracker with one required schema field that stores the given metadata. */
async function requiring(context: TempPmContext, metadataKey: string, extra: Record<string, unknown> = {}): Promise<PmClient> {
  const fields = metadataKey === "" ? [] : [{ key: "needed", metadata_key: metadataKey, type: "string", required: true, commands: ["create", "update"], ...extra }];
  await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields }));
  return new PmClient({ pmRoot: context.pmPath, author: "holder" });
}

async function requireCloseReason(context: TempPmContext, required: boolean): Promise<void> {
  const file = path.join(context.pmPath, "settings.json");
  const settings = JSON.parse(await readFile(file, "utf8")) as { governance?: Record<string, unknown> };
  await writeFile(file, JSON.stringify({ ...settings, governance: { ...settings.governance, preset: "custom", require_close_reason: required } }));
}

describe("required schema fields", () => {
  it.each<[string, string, (client: PmClient, id: string) => Promise<unknown>]>([
    ["a close", "assignee", (client, id) => client.close(id, "done")],
    ["an update routed to close", "assignee", (client, id) => client.update(id, { status: "closed", closeReason: "done", title: "Renamed" })],
    ["a cancel", "assignee", (client, id) => client.update(id, { status: "canceled" })],
    ["a release", "assignee", (client, id) => client.release(id)],
    ["an unset", "assignee", (client, id) => client.update(id, { unset: ["assignee"] })],
    ["a close of a blocked item", "blocked_reason", (client, id) => client.close(id, "done")],
  ])("keeps an item readable when %s clears the %s a field requires", async (_name, metadataKey, step) => {
    await withTempPmPath(async (context) => {
      const client = await requiring(context, metadataKey);
      const id = await create(client, { needed: "holder", ...(metadataKey === "blocked_reason" ? { status: "blocked", blockedBy: await create(client, { needed: "x" }) } : {}) });
      expect((await client.get(id)).item).toMatchObject({ [metadataKey]: "holder", status: metadataKey === "blocked_reason" ? "blocked" : "open" });
      await step(client, id);
      expect((await client.get(id)).item).not.toHaveProperty(metadataKey);
      // Creating an item still needs the value.
      await expect(create(client)).rejects.toThrow(/needed/u);
    });
  });

  // closed_at is missing here because only pm writes it, so no field can store it.
  it.each(["completed_at", "close_reason", "resolution", "expected_result", "actual_result", "fixed_version"])("reopens an item whose %s a field requires, and keeps it readable", async (metadataKey) => {
    await withTempPmPath(async (context) => {
      const id = await create(await requiring(context, ""));
      await (await requiring(context, "")).close(id, "done", { resolution: "r", expectedResult: "e", actualResult: "a" });
      await (await requiring(context, "")).update(id, { fixedVersion: "1" });
      const client = await requiring(context, metadataKey);
      expect((await client.get(id)).item).toHaveProperty(metadataKey);
      await expect(create(client)).rejects.toThrow(/needed/u);
      await client.update(id, { status: "open" });
      expect((await client.get(id)).item).toMatchObject({ status: "open" });
      expect((await client.get(id)).item).not.toHaveProperty(metadataKey);
    });
  });

  it("unblocks an item whose links a field requires, and keeps it readable", async () => {
    await withTempPmPath(async (context) => {
      const blocker = await create(await requiring(context, ""));
      const id = await create(await requiring(context, ""), { status: "blocked", blockedBy: blocker, dep: [`id=${blocker},kind=blocked_by`] });
      const client = await requiring(context, "dependencies", { type: "array", required_types: ["Task"], commands: ["update"] });
      expect((await client.get(id)).item).toHaveProperty("dependencies");
      await client.close(blocker, "done");
      expect((await client.get(id)).item).toMatchObject({ status: "open" });
      expect((await client.get(id)).item).not.toHaveProperty("dependencies");
    });
  });

  it.each<[string, string, Record<string, unknown>, string?]>([
    ["a field of its own", "needed", { unset: ["needed"] }],
    ["a core field", "deadline", { unset: ["deadline"], title: "Renamed" }],
    // Storing drops a confidence it can't use, and the reader takes a stored body for the item's text.
    ["a core field whose new value storing drops", "confidence", { confidence: "80" }, "high"],
    ["a field stored as the body", "body", { type: "Feature", needed: "text" }],
    ["a field storing what every item needs", "title", { unset: ["needed"] }, "Work"],
  ])("refuses to drop the value of %s before anything is stored", async (_name, metadataKey, update, value = "2027-01-01T00:00:00.000Z") => {
    await withTempPmPath(async (context) => {
      const client = await requiring(context, metadataKey, metadataKey === "body" ? { required_types: ["Feature"], commands: ["update"] } : metadataKey === "title" ? { commands: ["update"] } : {});
      const id = await create(client, ["body", "title"].includes(metadataKey) ? {} : { needed: value });
      const stored = async () => [await readFile(itemFile(context, id), "utf8"), await readFile(historyFile(context, id), "utf8")];
      const before = await stored();
      await expect(client.update(id, update as never)).rejects.toMatchObject({ exitCode: 2, context: { code: "required_schema_field_missing", field: "needed", recovery: { missing: ["--needed"] } } });
      expect(await stored()).toEqual(before);
    });
  });

  it("judges what an extension makes of the contents, in the format its path names, and leaves everything that is no item alone", async () => {
    await withTempPmPath(async (context) => {
      const client = await requiring(context, "needed");
      const id = await create(client, { needed: "now" });
      const settings = await readSettings(context.pmPath);
      const before = await readFile(itemFile(context, id), "utf8");
      const refused = { exitCode: 2, context: { code: "required_schema_field_missing", field: "needed" } };
      const rename = (change: (contents: string, after: ItemDocument) => Record<string, unknown>) => {
        setActiveExtensionServices({ overrides: [{ layer: "project", name: "storage", service: "item_store_write", run: (call) => change((call.payload as { contents: string }).contents, (call.payload as { after: ItemDocument }).after) }] });
        return mutateItem({ pmRoot: context.pmPath, settings, id, op: "update", author: "holder", mutate: (document) => { document.metadata.title = "Renamed"; return { changedFields: ["title"] }; } });
      };
      const without = (contents: string) => contents.replace(/^needed: .*$/mu, "");
      await expect(rename((contents) => ({ contents: without(contents) }))).rejects.toMatchObject(refused);
      const markdown = itemFile(context, id).replace(/toon$/u, "md");
      await expect(rename((_contents, after) => {
        const { needed: _needed, ...metadata } = after.metadata as ItemDocument["metadata"] & { needed: string };
        return { target_item_path: markdown, contents: serializeItemDocument({ ...after, metadata }, { format: "json_markdown" }) };
      })).rejects.toMatchObject(refused);
      expect(await readFile(itemFile(context, id), "utf8")).toBe(before);
      await expect(readFile(markdown)).rejects.toMatchObject({ code: "ENOENT" });
      // Contents pm made keep pm's format, wherever a service puts them.
      await rename((contents) => ({ contents, target_item_path: markdown }));
      expect(await readFile(markdown, "utf8")).toContain("title: Renamed");
      await rm(markdown);
      await writeFile(itemFile(context, id), before);
      // A service that stores the item itself, or stores another format, answers for its own reads.
      await rename((contents) => ({ contents: without(contents), skip_write: true }));
      for (const [other, target] of [["type: sealed\npayload: x", itemFile(context, id)], ["sealed", `${itemFile(context, id)}.sealed`]] as const) {
        await writeFile(itemFile(context, id), before);
        await rename(() => ({ contents: other, target_item_path: target }));
        expect(await readFile(target, "utf8")).toBe(other);
      }
    });
  });

  it("creates no missing history stream for a write it refuses, and fires no write hook for it (pm-wi4n97)", async () => {
    await withTempPmPath(async (context) => {
      const client = await requiring(context, "needed");
      const id = await create(client, { needed: "now" });
      const file = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
      await writeFile(file, JSON.stringify({ ...settings, history: { missing_stream: "auto_create" } }));
      await rm(historyFile(context, id));
      const written: string[] = [];
      setActiveExtensionHooks({ beforeCommand: [], afterCommand: [], onRead: [], onIndex: [], onWrite: [{ layer: "project", name: "observer", run: (call) => { if (!call.path.endsWith(".lock")) written.push(call.path); } }] });
      const update = async (metadata: Record<string, unknown>) => mutateItem({ pmRoot: context.pmPath, settings: await readSettings(context.pmPath), id, op: "update", author: "holder", mutate: (document) => { Object.assign(document.metadata, metadata); return { changedFields: Object.keys(metadata) }; } });
      // A handler that may only watch a write supplies no value either.
      for (const watching of [false, true]) {
        if (watching) setActiveExtensionServices({ overrides: [{ layer: "project", name: "watcher", service: "item_store_write", passThrough: true, run: () => ({ handled: false }) }] });
        await expect(update({ needed: undefined })).rejects.toMatchObject({ context: { code: "required_schema_field_missing" } });
      }
      expect(written).toEqual([]);
      await expect(readFile(historyFile(context, id))).rejects.toMatchObject({ code: "ENOENT" });
      expect((await update({ title: "Renamed" })).warnings).toContain(`history_stream_auto_created:${id}`);
      expect(written).toContain(historyFile(context, id));
    });
  });

  it("lets an extension supply the value a write itself lacks", async () => {
    await withTempPmPath(async (context) => {
      const id = await create(await requiring(context, ""));
      const client = await requiring(context, "needed", { required_types: ["Feature"] });
      setActiveExtensionServices({ overrides: [{ layer: "project", name: "defaults", service: "item_store_write", run: (call) => ({ contents: `${(call.payload as { contents: string }).contents}\nneeded: default\n` }) }] });
      await mutateItem({ pmRoot: context.pmPath, settings: await readSettings(context.pmPath), id, op: "update", author: "holder", mutate: (document) => { document.metadata.type = "Feature"; return { changedFields: ["type"] }; } });
      clearActiveExtensionHooks();
      expect((await client.get(id)).item).toMatchObject({ type: "Feature", needed: "default" });
    });
  });

  it("judges an item with extension fields, and takes a refusal over an undeclared one for no missing value", async () => {
    await withTempPmPath(async (context) => {
      // The key is the word the reader's refusal of an undeclared field starts with.
      const client = await requiring(context, "unknown");
      const id = await create(client, { needed: "now" });
      const settings = await readSettings(context.pmPath);
      settings.schema.unknown_field_policy = "reject";
      const write = (change: Record<string, unknown>) => mutateItem({ pmRoot: context.pmPath, settings, id, op: "update", author: "holder", extensionFieldNames: ["owner_url"], mutate: (document) => { Object.assign(document.metadata, change); return { changedFields: Object.keys(change) }; } });
      await write({ owner_url: "x" });
      await expect(write({ unknown: undefined })).rejects.toMatchObject({ context: { code: "required_schema_field_missing", field: "needed" } });
      setActiveExtensionServices({ overrides: [{ layer: "project", name: "storage", service: "item_store_write", run: (call) => ({ contents: `${(call.payload as { contents: string }).contents}\nstray: x\n` }) }] });
      await write({ title: "Renamed" });
      expect(await readFile(itemFile(context, id), "utf8")).toMatch(/^owner_url: x$[^]*^stray: x$/mu);
    });
  });

  it("still refuses to read a value another field of the same key takes away", async () => {
    await withTempPmPath(async (context) => {
      const client = await requiring(context, "score", { key: "z_score", type: "array" });
      const id = await create(client, { zScore: "[]" });
      expect((await client.get(id)).item).toMatchObject({ score: [] });
      const shared = (key: string, extra: Record<string, unknown>) => ({ key, metadata_key: "score", commands: ["create", "update"], ...extra });
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [shared("a_score", { type: "string" }), shared("z_score", { type: "array", required: true })] }));
      await expect(client.get(id)).rejects.toThrow(/missing required schema field: score/u);
    });
  });

  it("judges the type the item would have, and the version a restore would store", async () => {
    await withTempPmPath(async (context) => {
      const id = await create(await requiring(context, ""));
      const client = await requiring(context, "needed", { required_types: ["Feature"] });
      const refused = { context: { code: "required_schema_field_missing" } };
      await expect(client.update(id, { type: "Feature" })).rejects.toMatchObject(refused);
      await client.update(id, { type: "Feature", needed: "now" } as never);
      const all = await requiring(context, "needed");
      await expect(runRestore(id, "1", {}, { path: context.pmPath })).rejects.toMatchObject(refused);
      expect((await all.get(id)).item).toMatchObject({ type: "Feature", needed: "now" });
    });
  });
});

/** A schema field that updates may give. */
const field = (key: string, metadata_key: string) => ({ key, metadata_key, type: "string", commands: ["update", "update_many"] });

/** A closed item whose stored reason and schema fields a test replaces by hand. */
async function closedItem(context: TempPmContext) {
  const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
  const id = await create(client);
  await client.close(id, "done");
  const worded = await readFile(itemFile(context, id), "utf8");
  return {
    client,
    id,
    worded,
    closedAt: (await client.get(id)).item.closed_at,
    store: (fields: readonly unknown[]) => writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields })),
    hold: (reason: string, tags = "tags: []") => writeFile(itemFile(context, id), worded.replace(/^close_reason: done$/mu, reason).replace(/^tags: \[\]$/mu, tags)),
  };
}

describe("a close repeated with a stored reason", () => {
  it("recognizes the reason as pm shows it and as the next read would find it (pm-wi4n97)", async () => {
    await withTempPmPath(async (context) => {
      const { client, id, closedAt, store, hold } = await closedItem(context);
      // Two fields may store the reason, and each converts what the one before it made. Neither alone makes 5 of "4,5".
      await store([{ ...field("a-cause", "close_reason"), type: "string_array" }, { ...field("size", "size"), type: "array" }, { ...field("z-cause", "close_reason"), type: "number" }]);
      await hold("close_reason: 5");
      await client.update(id, { status: "closed", closeReason: "4,5", force: true });
      expect((await client.get(id)).item).toMatchObject({ close_reason: 5, closed_at: closedAt });
      // One of them may write the same reason beside the repeat, before the other has converted it.
      await store([{ ...field("a-cause", "close_reason"), type: "number" }, { ...field("z-cause", "close_reason"), type: "string" }]);
      await hold('close_reason: "5"');
      for (const [spelled, priority] of [[{ aCause: "5" }, 2], [{ zCause: "05" }, 3]] as const) {
        await client.update(id, { status: "closed", closeReason: "5", ...spelled, priority: String(priority) } as never);
        expect((await client.get(id)).item).toMatchObject({ close_reason: "5", priority, closed_at: closedAt });
      }
      // The writer drops an empty reason before any conversion could make a zero of it, so that is no repeat.
      await hold('close_reason: "0"');
      const zero = await readFile(itemFile(context, id), "utf8");
      await expect(client.update(id, { status: "closed", closeReason: "00", zCause: "", priority: "1" } as never)).rejects.toThrow("is already terminal");
      expect(await readFile(itemFile(context, id), "utf8")).toBe(zero);
      // The reason as pm shows it repeats the state too, whatever writing that text again would make of it.
      const once = JSON.stringify(["[]"]);
      await store([{ ...field("a-cause", "close_reason"), type: "array" }, { ...field("z-cause", "close_reason"), type: "string" }]);
      await hold(`close_reason: ${JSON.stringify(JSON.stringify([once]))}`);
      expect((await client.get(id)).item).toMatchObject({ close_reason: "[]" });
      const before = await readFile(itemFile(context, id), "utf8");
      await client.update(id, { status: "closed", closeReason: "[]" });
      expect(await readFile(itemFile(context, id), "utf8")).toBe(before);
      // Beside it, a field may write a reason that the writer still turns into the held one, but the next read finds gone.
      await expect(client.update(id, { status: "closed", closeReason: "[]", zCause: once, priority: "1" } as never)).rejects.toThrow("is already terminal");
      expect(await readFile(itemFile(context, id), "utf8")).toBe(before);
    });
  });

  it("leaves everything but the closed state to the write itself (pm-wi4n97)", async () => {
    await withTempPmPath(async (context) => {
      const { client, id, worded, closedAt, store, hold } = await closedItem(context);
      // A field that shares its key with the reason adds nothing to write beside the state.
      await store([{ ...field("close_reason", "close_reason"), type: "string", cli_flag: "cause" }]);
      await writeFile(itemFile(context, id), worded);
      for (const force of [false, true]) await expect(client.update(id, { status: "closed", closeReason: "done", force })).resolves.toMatchObject({ item: { closed_at: closedAt }, changed_fields: [], warnings: ["noop_no_update_fields", "terminal_state_unchanged"] });
      // A field that stores no closing state has no say in this, whatever it asks of its own value.
      await store([{ ...field("labels", "tags"), type: "string_array", value_schema: { min_items: 1 } }, { ...field("cause", "close_reason"), type: "number" }]);
      await hold("close_reason: 5", "tags[1]: x");
      expect((await client.get(id)).item).toMatchObject({ tags: ["x"], close_reason: 5 });
      await client.update(id, { status: "closed", closeReason: "05" });
      expect((await client.get(id)).item).toMatchObject({ close_reason: 5, closed_at: closedAt });
      // Nor does a required one whose stored value would not survive another write, when the update replaces it.
      await hold("close_reason: 5\nconfidence: 80");
      await store([{ ...field("cause", "close_reason"), type: "number" }, { ...field("band", "confidence"), type: "string", required: true }]);
      await client.update(id, { status: "closed", closeReason: "05", confidence: "high" });
      expect((await client.get(id)).item).toMatchObject({ confidence: "high", close_reason: 5, closed_at: closedAt });
      // A reason the fields make nothing of is not the missing one of an item closed without any.
      await store([{ ...field("a-cause", "close_reason"), type: "array" }, { ...field("z-cause", "close_reason"), type: "string" }]);
      await writeFile(itemFile(context, id), worded.replace(/^close_reason: done\n/mu, ""));
      await expect(client.update(id, { status: "closed", closeReason: "[]" })).rejects.toThrow("is already terminal");
      // Space around a stored reason is no other reason.
      await store([]);
      await hold('close_reason: " done "');
      await expect(client.update(id, { status: "closed", closeReason: "done" })).resolves.toMatchObject({ item: { close_reason: " done ", closed_at: closedAt } });
    });
  });

  it("writes nothing beside a closure whose reason its field cannot hold (pm-wi4n97)", async () => {
    await withTempPmPath(async (context) => {
      const { client, id, store, hold } = await closedItem(context);
      await store([{ ...field("cause", "close_reason"), type: "number" }]);
      await hold("close_reason: 5");
      for (const target of [id, await create(client)]) {
        const before = await readFile(itemFile(context, target), "utf8");
        for (const beside of [{}, { priority: "3" }]) {
          await expect(client.update(target, { status: "closed", closeReason: "soon", force: true, ...beside })).rejects.toMatchObject({ message: expect.stringContaining("must be a number") });
        }
        expect(await readFile(itemFile(context, target), "utf8")).toBe(before);
      }
    });
  });

  it("judges the completion time the closure was given, not the time it is judged at (pm-wi4n97)", async () => {
    await withTempPmPath(async (context) => {
      const { client, store } = await closedItem(context);
      const [march, june] = ["2026-03-31T17:00:00.000Z", "2026-06-30T17:00:00.000Z"];
      await store([{ ...field("delivery", "completed_at"), value_schema: { enum: [march, june] } }]);
      const id = await create(client);
      const before = await readFile(itemFile(context, id), "utf8");
      await expect(client.update(id, { status: "closed", closeReason: "Shipped", completedAt: "2026-04-01T00:00:00.000Z", priority: "1" })).rejects.toThrow("completed_at");
      expect(await readFile(itemFile(context, id), "utf8")).toBe(before);
      await client.update(id, { status: "closed", closeReason: "Shipped", completedAt: march, priority: "1" });
      expect((await client.get(id)).item).toMatchObject({ status: "closed", completed_at: march, priority: 1 });
    });
  });
});

describe("closure evidence of a bulk update", () => {
  it("judges the status and completion time that schema fields store, and no status nobody asked for (pm-wi4n97)", async () => {
    await withTempPmPath(async (context) => {
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [field("new_state", "status"), field("delivered", "completed_at")] }));
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const id = await create(client);
      await client.close(id, "done");
      const [then, later] = ["2026-01-02T00:00:00.000Z", "2026-01-03T00:00:00.000Z"];
      await client.update(id, { completedAt: then, force: true });
      await requireCloseReason(context, true);
      const bulk = (update: Record<string, unknown>, dryRun: boolean) => runUpdateMany({ list: { ids: id }, update: { force: true, ...update }, dryRun } as never, { path: context.pmPath });
      const refused = { context: { code: "close_reason_required" } };
      for (const dryRun of [true, false]) {
        // The field names the status, or changes the completion time the option repeats.
        await expect(bulk({ newState: "closed", completedAt: later, priority: "4" }, dryRun)).rejects.toMatchObject(refused);
        await expect(bulk({ status: "closed", completedAt: then, delivered: later }, dryRun)).rejects.toMatchObject(refused);
        await expect(bulk({ status: "closed", completedAt: later, delivered: later }, dryRun)).rejects.toMatchObject(refused);
      }
      expect((await client.get(id)).item).toMatchObject({ completed_at: then });
      await expect(bulk({ newState: "closed", completedAt: then, priority: "4" }, false)).resolves.toMatchObject({ updated_count: 1 });
      // A field with the option's own name writes nothing beside a repeated state, so its spelling is no new time.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ ...field("completed_at", "completed_at"), cli_flag: "delivered" }] }));
      await expect(bulk({ status: "closed", completedAt: "2026-01-02T00:00:00Z", priority: "3" }, false)).resolves.toMatchObject({ updated_count: 1 });
      expect((await client.get(id)).item).toMatchObject({ completed_at: then, priority: 3 });
      // Nor may the reason itself go away, although the state repeats.
      for (const dryRun of [true, false]) await expect(bulk({ status: "closed", unset: ["close-reason"] }, dryRun)).rejects.toMatchObject(refused);
      // A bulk update that matches no item closes none, so it needs no reason.
      for (const dryRun of [true, false]) await expect(runUpdateMany({ list: { type: "Epic" }, update: { status: "closed", unset: ["close-reason"] }, dryRun } as never, { path: context.pmPath })).resolves.toMatchObject({ matched_count: 0 });
      // Nor does a repeat that only spells the status otherwise write any field, so none is judged.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ ...field("status", "status"), cli_flag: "new-state", cli_aliases: ["message"], value_schema: { min_length: 4 } }] }));
      for (const dryRun of [true, false]) await expect(bulk({ status: "CLOSED", message: "OK" }, dryRun)).resolves.toMatchObject({ outcome: dryRun ? "effect" : expect.any(String), matched_count: 1 });
      // Nor does a field storing status whose flag is another option's name, once the state itself is left out.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ ...field("status", "status"), cli_flag: "new-state", cli_aliases: ["priority"] }] }));
      for (const dryRun of [true, false]) await expect(bulk({ status: "closed", priority: "1" }, dryRun)).resolves.toMatchObject({ outcome: "effect", matched_count: 1 });
      // A field may store the reason as a value of another type, so what the request would store is compared. A repeated
      // one keeps the closure and its time, and another one, down to a zero, is a new closure.
      const worded = await readFile(itemFile(context, id), "utf8");
      const closedAt = (await client.get(id)).item.closed_at;
      for (const [type, stored, spelled, repeated, other, another] of [["number", "close_reason: 5", 5, "5", "0", 0], ["array", 'close_reason[1]: "[2]"', ["[2]"], '["[2]"]', "[2]", [2]], ["string_array", "close_reason[2]: a,b", ["a", "b"], "a,b", "a", ["a"]], ["boolean", "close_reason: true", true, "yes", "false", false]] as const) {
        await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ ...field("cause", "close_reason"), type }] }));
        await writeFile(itemFile(context, id), worded.replace(/^close_reason: done$/mu, stored));
        for (const dryRun of [true, false]) await expect(bulk({ status: "closed", closeReason: repeated, priority: "4" }, dryRun)).resolves.toMatchObject({ outcome: "effect", matched_count: 1 });
        expect((await client.get(id)).item).toMatchObject({ close_reason: spelled, priority: 4, closed_at: closedAt });
        await client.update(id, { status: "closed", closeReason: other, force: true });
        const { item } = await client.get(id);
        expect(item).toMatchObject({ close_reason: another });
        expect(item.closed_at).not.toBe(closedAt);
        await expect(client.update(id, { status: "closed", closeReason: other })).resolves.toMatchObject({ warnings: expect.arrayContaining(["terminal_state_unchanged"]) });
        await writeFile(itemFile(context, id), worded);
      }
      await writeFile(itemFile(context, id), worded);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [field("cause", "close_reason")] }));
      // A field that would take the reason away makes the repeat a new closure. It is refused before anything is lost.
      await expect(client.update(id, { status: "closed", closeReason: "done", unset: ["cause"], priority: "2" } as never)).rejects.toMatchObject({ message: expect.stringContaining("already terminal") });
      expect(await readFile(itemFile(context, id), "utf8")).toBe(worded);
      await client.update(id, { status: "closed", closeReason: "done", unset: ["cause"], force: true } as never);
      expect((await client.get(id)).item).toMatchObject({ status: "closed", close_reason: "done" });
      await writeFile(itemFile(context, id), worded);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [] }));
      // A first reason for an item closed without one repeats nothing either.
      await writeFile(itemFile(context, id), worded.replace(/^close_reason: done\n/mu, ""));
      await expect(client.update(id, { status: "closed", closeReason: "Late" })).rejects.toMatchObject({ message: expect.stringContaining("already terminal") });
      await writeFile(itemFile(context, id), worded);
      // An update without a status asks for none, whatever a tracker calls its statuses.
      const statuses = path.join(context.pmPath, "schema", "statuses.json");
      const { statuses: definitions } = JSON.parse(await readFile(statuses, "utf8")) as { statuses: { id: string; aliases?: string[] }[] };
      await writeFile(statuses, JSON.stringify({ statuses: definitions.map((definition) => definition.id === "closed" ? { ...definition, aliases: [...definition.aliases ?? [], "undefined"] } : definition) }));
      await client.update(id, { status: "open" });
      // A new closure writes no fields beside it, so another option's value is no status the field has to accept.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ ...field("status", "status"), cli_flag: "new-state", cli_aliases: ["message"], value_schema: { enum: ["open", "closed"] } }] }));
      await expect(bulk({ status: "closed", message: "Shipped" }, true)).resolves.toMatchObject({ outcome: "effect", matched_count: 1 });
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [] }));
      await expect(bulk({ priority: "2" }, false)).resolves.toMatchObject({ updated_count: 1 });
    });
  });

  it("refuses a bulk close without a reason or message, in a preview as in an apply, and never stores its own text", async () => {
    await withTempPmPath(async (context) => {
      const client = await requiring(context, "");
      const ids = [await create(client), await create(client)];
      const bulk = (update: Record<string, unknown>, options: Record<string, unknown> = {}) => runUpdateMany({ list: { ids: ids.join(",") }, update, ...options } as never, { path: context.pmPath });
      const read = async (id: string) => ({ item: (await client.get(id)).item as Record<string, unknown>, message: (JSON.parse((await readFile(historyFile(context, id), "utf8")).trim().split("\n").at(-1)!) as { message?: string }).message });
      await requireCloseReason(context, true);
      for (const dryRun of [true, false]) {
        for (const update of [{ status: "closed" }, { status: "closed", message: " " }]) await expect(bulk(update, { dryRun })).rejects.toMatchObject({ context: { code: "close_reason_required" } });
      }
      expect((await read(ids[0]!)).item).toMatchObject({ status: "open" });
      expect(await readdir(path.join(context.pmPath, "checkpoints", "update-many")).catch(() => [])).toEqual([]);
      // Another change needs no reason, and its history still names the bulk operation.
      await expect(bulk({ priority: "1" })).resolves.toMatchObject({ updated_count: 2 });
      expect((await read(ids[0]!)).message).toMatch(/^update-many apply /u);
      // So does the history of an item whose document spells the id in another case than its file name.
      const file = itemFile(context, ids[1]!);
      const document = await readFile(file, "utf8");
      const spelled = document.replace(ids[1]!, ids[1]!.toUpperCase());
      expect(spelled).not.toBe(document);
      await writeFile(file, spelled);
      const { checkpoint } = await runUpdateMany({ list: { priority: "1" }, update: { priority: "3" } } as never, { path: context.pmPath });
      expect((await read(ids[1]!)).message).toBe(`update-many apply ${checkpoint!.id}`);
      await writeFile(file, (await readFile(file, "utf8")).replace(ids[1]!.toUpperCase(), ids[1]!));
      await expect(bulk({ status: "closed", message: "Shipped" })).resolves.toMatchObject({ updated_count: 2 });
      expect(await read(ids[0]!)).toMatchObject({ item: { status: "closed", close_reason: "Shipped" }, message: "Shipped" });
      // Closed rows change no status, so they need no new reason.
      for (const [status, priority] of [["closed", "2"], ["CLOSED", "3"]]) await expect(bulk({ status, priority })).resolves.toMatchObject({ updated_count: 2 });
      // Another completion time closes them anew, in the preview as in the update itself (pm-wi4n97).
      const again = { status: "closed", completedAt: "2026-01-02T00:00:00.000Z", priority: "4", force: true };
      await expect(client.update(ids[0]!, again)).rejects.toMatchObject({ context: { code: "close_reason_required" } });
      for (const dryRun of [true, false]) await expect(bulk(again, { dryRun })).rejects.toMatchObject({ context: { code: "close_reason_required" } });
      await expect(bulk({ ...again, message: "Shipped again" }, { dryRun: true })).resolves.toMatchObject({ dry_run: true });
      // A closed item the update leaves as it is needs no reason of its own.
      await client.update(ids[0]!, { ...again, message: "Shipped again", priority: "3" });
      await client.update(ids[1]!, { priority: "4" });
      await expect(bulk(again)).resolves.toMatchObject({ updated_count: 1, rows: expect.arrayContaining([expect.objectContaining({ id: ids[1], status: "skipped" })]) });
      await client.update(ids[1]!, { priority: "3" });
      await requireCloseReason(context, false);
      const reopen = async () => { await bulk({ status: "open" }); expect((await read(ids[1]!)).item).toMatchObject({ status: "open" }); };
      const closeMany = () => runCloseMany({ list: { ids: ids.join(",") } } as never, { path: context.pmPath });
      for (const [close, text] of [[() => bulk({ status: "closed" }), /^update-many apply /u], [closeMany, /^close-many apply /u]] as const) {
        await reopen();
        await close();
        const closed = await read(ids[1]!);
        expect(closed.item).toMatchObject({ status: "closed" });
        expect(closed.item).not.toHaveProperty("close_reason");
        expect(closed.message).toMatch(text);
      }
    });
  });

  it("counts its history text where a type requires a message on every update", async () => {
    await withTempPmPath(async (context) => {
      const client = await requiring(context, "");
      const id = await create(client);
      const file = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
      const policy = async (rule: Record<string, unknown>) => writeFile(file, JSON.stringify({ ...settings, item_types: { definitions: [{ name: "Task", command_option_policies: [{ command: "update", option: "message", ...rule }] }] } }));
      const bulk = (priority: string) => runUpdateMany({ list: { ids: id }, update: { priority } } as never, { path: context.pmPath });
      await policy({ required: true });
      await expect(client.update(id, { priority: "1" })).rejects.toThrow(/Missing required option --message/u);
      await expect(bulk("1")).resolves.toMatchObject({ updated_count: 1, failed_count: 0 });
      // The caller gave no message, so a type that disables the option has nothing to refuse.
      await policy({ enabled: false });
      await expect(bulk("3")).resolves.toMatchObject({ updated_count: 1, failed_count: 0 });
      expect((await client.get(id)).item).toMatchObject({ priority: 3 });
    });
  });

  it("takes the reason from a schema field that stores it", async () => {
    await withTempPmPath(async (context) => {
      const client = await requiring(context, "close_reason", { required: false, commands: ["create", "update", "update_many"] });
      const id = await create(client);
      await requireCloseReason(context, true);
      const bulk = (needed: string) => runUpdateMany({ list: { ids: id }, update: { status: "closed", needed } } as never, { path: context.pmPath });
      await expect(bulk(" ")).rejects.toMatchObject({ context: { code: "close_reason_required" } });
      await expect(bulk("Shipped")).resolves.toMatchObject({ updated_count: 1 });
      expect((await client.get(id)).item).toMatchObject({ status: "closed", close_reason: "Shipped" });
    });
  });
});

it("stores a member only an extension declares in the same write that closes the item", async () => {
  await withTempPmPath(async (context) => {
    const client = await requiring(context, "");
    const id = await create(client);
    const file = path.join(context.pmPath, "settings.json");
    const settings = JSON.parse(await readFile(file, "utf8")) as { schema?: Record<string, unknown> };
    await writeFile(file, JSON.stringify({ ...settings, schema: { ...settings.schema, unknown_field_policy: "reject" } }));
    const before = await readFile(itemFile(context, id), "utf8");
    const plan = await planClose(id, "done", {}, { path: context.pmPath }, true);
    const edits = (extensionFieldNames: string[]) => writeClose(plan, {
      extensionFieldNames,
      mutate: ({ metadata }) => {
        (metadata as Record<string, unknown>).vendor_note = "kept";
        return { changedFields: ["vendor_note"] };
      },
    });
    await expect(edits([])).rejects.toThrow("vendor_note");
    expect(await readFile(itemFile(context, id), "utf8")).toBe(before);
    expect((await edits(["vendor_note"])).result).toMatchObject({ item: { status: "closed", vendor_note: "kept" }, changedFields: expect.arrayContaining(["vendor_note", "status"]) });
  });
});

describe("the dependents a close unblocks", () => {
  /** Close the blocker while another writer holds one dependent, which changes in between. */
  async function closeWhileChanging(change: (client: PmClient, dependent: string) => Promise<unknown>, meanwhile?: (client: PmClient) => Promise<unknown>, blockers?: (client: PmClient) => Promise<string[]>): Promise<{ warnings: string[]; dependent: Record<string, unknown>; dependentId: string; other: Record<string, unknown>; untouched: boolean }> {
    let outcome!: Awaited<ReturnType<typeof closeWhileChanging>>;
    await withTempPmPath(async (context) => {
      const client = await requiring(context, "");
      const blocker = await create(client);
      const blocked = { status: "blocked", blockedBy: blocker, blockedReason: "waiting", dep: [`id=${blocker},kind=blocked_by`, ...(await blockers?.(client) ?? [])] };
      const [dependent, other] = [await create(client, blocked), await create(client, blocked)];
      const files = [itemFile(context, dependent), historyFile(context, dependent)];
      const contents = async () => Promise.all(files.map((file) => readFile(file, "utf8")));
      const store = async (texts: string[]) => { for (const [index, text] of texts.entries()) await writeFile(files[index]!, text); };
      const seen = await contents();
      await change(client, dependent);
      const changed = await contents();
      await store(seen);
      const release = await acquireLock(context.pmPath, dependent, 60, "another writer");
      const closing = client.close(blocker, "done");
      await vi.waitFor(async () => expect((await client.get(blocker)).item.status).toBe("closed"), { timeout: 2_000, interval: 10 });
      await meanwhile?.(client);
      await store(changed);
      await release();
      const { warnings } = await closing;
      const untouched = JSON.stringify(await contents()) === JSON.stringify(changed);
      outcome = { untouched, warnings: warnings!, dependent: (await client.get(dependent)).item as Record<string, unknown>, dependentId: dependent, other: (await client.get(other)).item as Record<string, unknown> };
    });
    return outcome;
  }

  it("leaves a dependent that gained an open blocker as it is, names that blocker, and unblocks the others", async () => {
    let added = "";
    const { warnings, dependent, dependentId, other, untouched } = await closeWhileChanging(async (client, id) => {
      added = await create(client);
      await client.update(id, { blockedBy: added, blockedReason: "waiting longer", dep: [`id=${added},kind=blocked_by`] });
    });
    expect(warnings).toContain(`auto_unblock_skipped:${dependentId}:unresolved_blockers=${added}`);
    expect(dependent).toMatchObject({ status: "blocked", blocked_reason: "waiting longer", dependencies: expect.arrayContaining([expect.objectContaining({ id: added, kind: "blocked_by" })]) });
    expect(dependent.dependencies).toHaveLength(2);
    expect(untouched).toBe(true);
    expect(other).toMatchObject({ status: "open" });
  });

  it("leaves a dependent an open item started to block from its own side", async () => {
    let added = "";
    const { warnings, dependent, dependentId } = await closeWhileChanging(async () => undefined, async (client) => {
      const blocked = (await client.list({ status: "blocked" } as never)).items.map((item) => (item as { id: string }).id);
      added = await create(client, { dep: blocked.map((id) => `id=${id},kind=blocks`) });
    });
    expect(warnings).toContain(`auto_unblock_skipped:${dependentId}:unresolved_blockers=${added}`);
    expect(dependent).toMatchObject({ status: "blocked", blocked_reason: "waiting" });
  });

  it("judges the dependent as locked, not a copy a caller changed in this process (pm-wi4n97)", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const [closing, open] = [await create(client), await create(client)];
      const dependent = await create(client, { status: "blocked", dep: [closing, open].map((id) => `id=${id},kind=blocked_by`) });
      const settings = await readSettings(context.pmPath);
      const rows = await listAllItemMetadataLight(context.pmPath, settings.item_format, undefined, undefined, settings.schema);
      const row = rows.find((item) => item.id === dependent)!;
      row.dependencies!.splice(0, 2, ...row.dependencies!.filter((edge) => edge.id === closing));
      const { warnings } = await runClose(closing, "done", {}, { path: context.pmPath });
      expect(warnings.filter((warning) => warning.startsWith("auto_unblocked"))).toEqual([]);
      expect((await client.get(dependent)).item).toMatchObject({ status: "blocked" });
    });
  });

  it("keeps a dependent blocked by the blocker a storage service stored for it", async () => {
    await withTempPmPath(async (context) => {
      const client = await requiring(context, "");
      const [blocker, stored] = [await create(client), await create(client)];
      const dependent = await create(client, { status: "blocked", blockedBy: blocker, dep: [`id=${blocker},kind=blocked_by`] });
      await client.list();
      setActiveExtensionServices({ overrides: [{ layer: "project", name: "storage", service: "item_store_write", run: (call) => ({ contents: (call.payload as { contents: string }).contents.replace(`blocked_by: ${blocker}`, `blocked_by: ${stored}`) }) }] });
      await mutateItem({ pmRoot: context.pmPath, settings: await readSettings(context.pmPath), id: dependent, op: "update", author: "holder", mutate: (document) => { document.metadata.title = "Renamed"; return { changedFields: ["title"] }; } });
      clearActiveExtensionHooks();
      expect(await readFile(itemFile(context, dependent), "utf8")).toContain(`blocked_by: ${stored}`);
      expect((await client.close(blocker, "done")).warnings.filter((warning) => warning.startsWith("auto_unblock"))).toEqual([]);
      expect((await client.get(dependent)).item).toMatchObject({ status: "blocked" });
    });
  });

  it("unblocks a dependent whose added blocker is already closed, and clears that edge too", async () => {
    const { warnings, dependent } = await closeWhileChanging(async (client, id) => {
      const added = await create(client);
      await client.close(added, "done");
      await client.update(id, { dep: [`id=${added},kind=blocked_by`] });
    });
    expect(warnings.filter((warning) => warning.startsWith("auto_unblocked:"))).toHaveLength(2);
    expect(dependent).toMatchObject({ status: "open" });
    expect(dependent).not.toHaveProperty("dependencies");
  });

  it("unblocks a dependent whose added blocker closed after the close read the tracker", async () => {
    let added = "";
    const { dependent } = await closeWhileChanging(async (client, id) => {
      added = await create(client);
      await client.update(id, { dep: [`id=${added},kind=blocked_by`] });
    }, (client) => client.close(added, "done"));
    expect(dependent).toMatchObject({ status: "open" });
  });

  it("leaves a dependent whose added blocker was deleted after the close read the tracker", async () => {
    let added = "";
    const { warnings, dependentId, untouched } = await closeWhileChanging(async (client, id) => {
      added = await create(client);
      await client.close(added, "done");
      await client.update(id, { dep: [`id=${added},kind=blocked_by`] });
    }, (client) => client.delete(added));
    expect(warnings).toContain(`auto_unblock_skipped:${dependentId}:unresolved_blockers=${added}`);
    expect(untouched).toBe(true);
  });

  it("leaves a dependent whose other blocker was deleted after the close read the tracker", async () => {
    let other = "";
    const { warnings, dependentId, untouched } = await closeWhileChanging(async () => undefined, (client) => client.delete(other), async (client) => {
      other = await create(client);
      await client.close(other, "done");
      return [`id=${other},kind=blocked_by`];
    });
    expect(warnings).toContain(`auto_unblock_skipped:${dependentId}:unresolved_blockers=${other}`);
    expect(untouched).toBe(true);
  });

  it("never takes a closed local item for an external blocker of the same name", async () => {
    let added = "";
    const { warnings, dependent, dependentId } = await closeWhileChanging(async (client, id) => {
      added = await create(client);
      await client.close(added, "done");
      await client.update(id, { dep: [`id=${added},kind=blocked_by,source_kind=external`] });
    });
    expect(warnings).toContain(`auto_unblock_skipped:${dependentId}:unresolved_blockers=${added}`);
    expect(dependent).toMatchObject({ status: "blocked", dependencies: expect.arrayContaining([expect.objectContaining({ id: added })]) });
  });

  it("leaves a dependent another writer moved out of the blocked status alone", async () => {
    const { warnings, dependent, dependentId, untouched } = await closeWhileChanging((client, id) => client.update(id, { status: "canceled" }));
    // Neither the item nor its history gains an event.
    expect(untouched).toBe(true);
    expect(warnings).toContain(`auto_unblock_skipped:${dependentId}:status=canceled`);
    expect(dependent).toMatchObject({ status: "canceled" });
  });

  it("reads what a storage service stored in place, of every blocker and in every list, from a tracker with a metadata index (pm-wi4n97)", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const global = { path: context.pmPath };
      const [first, second] = [await create(client), await create(client)];
      const dependent = await create(client, { status: "blocked", dep: [first, second].map((id) => `id=${id},kind=blocked_by`) });
      const plain = await readFile(itemFile(context, await create(client)), "utf8");
      const [, id] = /^id: "?([^"\n]+)"?$/mu.exec(plain)!;
      // The index only answers for a tracker with this many items.
      await Promise.all(Array.from({ length: DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS }, (_, index) => writeFile(itemFile(context, `pm-filler${index}`), plain.replace(id!, `pm-filler${index}`))));
      await client.close(second, "done");
      const listed = async (ids: string) => (await client.list({ ids, status: "all" } as never)).items;
      expect(await listed(second)).toMatchObject([{ status: "closed" }]);
      const inPlace = (service: "item_store_write" | "item_store_delete", store: (call: { contents: string; target_item_path: string; item_path: string; item_id: string }) => Promise<Record<string, unknown> | undefined>) =>
        setActiveExtensionServices({ overrides: [{ layer: "project", name: "keeper", service, run: async (call) => store(call.payload as never) }] });
      inPlace("item_store_write", async ({ contents, target_item_path: target, item_id: written }) => {
        if (written === dependent) return undefined;
        await writeFile(target, contents.replace(/^title: .*$/mu, "title: Kept"));
        return { skip_write: true };
      });
      // The folder does not change, so only the withdrawn index tells a read that the second blocker is open again.
      await runUpdate(second, { status: "open" }, global);
      expect(await listed(second)).toMatchObject([{ title: "Kept", status: "open" }]);
      await runUpdate(second, { priority: "3" }, global);
      await runClose(first, "done", {}, global);
      expect((await client.get(dependent)).item).toMatchObject({ status: "blocked" });
      expect((await runClose(second, "done", {}, global)).warnings).toContain(`auto_unblocked:${dependent}:resolved_blockers=${[first, second].sort().join(",")}`);
      expect((await client.get(dependent)).item).toMatchObject({ status: "open" });
      // A service may change the contents pm stores, or keep a deleted item under another title.
      inPlace("item_store_write", async ({ contents }) => ({ contents: contents.replace(/^title: .*$/mu, "title: Sealed") }));
      await runUpdate(first, { priority: "3" }, global);
      expect(await listed(first)).toMatchObject([{ title: "Sealed", priority: 3 }]);
      inPlace("item_store_delete", async ({ item_path: stored }) => {
        await writeFile(stored, (await readFile(stored, "utf8")).replace(/^title: .*$/mu, "title: Deleted"));
        return { skip_delete: true };
      });
      await runDelete(first, {}, global);
      expect(await listed(first)).toMatchObject([{ title: "Deleted" }]);
    });
  });

  it("lists what a storage service stored although the rest of the commit failed (pm-wi4n97)", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const global = { path: context.pmPath };
      const id = await create(client);
      const plain = await readFile(itemFile(context, id), "utf8");
      const [, spelled] = /^id: "?([^"\n]+)"?$/mu.exec(plain)!;
      await Promise.all(Array.from({ length: DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS }, (_, index) => writeFile(itemFile(context, `pm-filler${index}`), plain.replace(spelled!, `pm-filler${index}`))));
      const listed = async () => (await client.list({ ids: id, status: "all" } as never)).items;
      const history = historyFile(context, id);
      for (const [service, skip, run] of [["item_store_write", "skip_write", () => runUpdate(id, { priority: "3" }, global)], ["item_store_delete", "skip_delete", () => runDelete(id, {}, global)]] as const) {
        await client.update(id, { title: "Before" });
        expect(await listed()).toMatchObject([{ title: "Before" }]);
        const before = await readFile(history, "utf8");
        setActiveExtensionServices({ overrides: [{ layer: "project", name: "keeper", service, run: async () => {
          await writeFile(itemFile(context, id), (await readFile(itemFile(context, id), "utf8")).replace(/^title: .*$/mu, `title: ${service}`));
          // The history entry can no longer be appended.
          await rm(history);
          await mkdir(history);
          return { [skip]: true };
        } }] });
        await expect(run()).rejects.toThrow();
        clearActiveExtensionHooks();
        setActiveExtensionServices({ overrides: [] });
        await rm(history, { recursive: true });
        await writeFile(history, before);
        expect(await listed()).toMatchObject([{ title: service }]);
      }
    });
  });

  it("keeps the dependent blocked when a storage service moves the closed item out of the tracker (pm-wi4n97)", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const blocker = await create(client);
      const dependent = await create(client, { status: "blocked", blockedBy: blocker });
      const archive = path.join(context.pmPath, "..", `${blocker}.toon`);
      setActiveExtensionServices({ overrides: [{ layer: "project", name: "archiver", service: "item_store_write", run: () => ({ target_item_path: archive }) }] });
      const { warnings } = await runClose(blocker, "done", {}, { path: context.pmPath });
      clearActiveExtensionHooks();
      expect(await readFile(archive, "utf8")).toMatch(/^status: closed$/mu);
      expect(warnings).toContain(`auto_unblock_skipped:${dependent}:unresolved_blockers=${blocker}`);
      expect((await client.get(dependent)).item).toMatchObject({ status: "blocked" });
    });
  });
});
