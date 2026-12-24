/**
 * What a close and the writes around it may store: an item every read accepts (pm-6gb5ea), closure evidence only the
 * caller supplied (pm-zm2q04), and an unblocked dependent only when the item as locked has no open blocker (pm-knqs5f).
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearActiveExtensionHooks, setActiveExtensionServices } from "../../../../src/core/extensions/index.js";
import { serializeItemDocument } from "../../../../src/core/item/item-format.js";
import { mutateItem } from "../../../../src/core/store/item-store.js";
import { acquireLock } from "../../../../src/core/lock/lock.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { runCloseMany } from "../../../../src/sdk/lifecycle/close-many.js";
import { runRestore } from "../../../../src/sdk/lifecycle/restore.js";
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
      // A service that stores the item itself, or stores another format, answers for its own reads.
      await rename((contents) => ({ contents: without(contents), skip_write: true }));
      for (const [other, target] of [["type: sealed\npayload: x", itemFile(context, id)], ["sealed", `${itemFile(context, id)}.sealed`]] as const) {
        await writeFile(itemFile(context, id), before);
        await rename(() => ({ contents: other, target_item_path: target }));
        expect(await readFile(target, "utf8")).toBe(other);
      }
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

describe("closure evidence of a bulk update", () => {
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

  it("takes the locked dependent's own blocker over an older copy the tracker read holds", async () => {
    await withTempPmPath(async (context) => {
      const client = await requiring(context, "");
      const [blocker, stored] = [await create(client), await create(client)];
      const dependent = await create(client, { status: "blocked", blockedBy: blocker, dep: [`id=${blocker},kind=blocked_by`] });
      await client.list();
      setActiveExtensionServices({ overrides: [{ layer: "project", name: "storage", service: "item_store_write", run: (call) => ({ contents: (call.payload as { contents: string }).contents.replace(`blocked_by: ${blocker}`, `blocked_by: ${stored}`) }) }] });
      await mutateItem({ pmRoot: context.pmPath, settings: await readSettings(context.pmPath), id: dependent, op: "update", author: "holder", mutate: (document) => { document.metadata.title = "Renamed"; return { changedFields: ["title"] }; } });
      clearActiveExtensionHooks();
      expect(await readFile(itemFile(context, dependent), "utf8")).toContain(`blocked_by: ${stored}`);
      expect((await client.close(blocker, "done")).warnings).toContain(`auto_unblock_skipped:${dependent}:unresolved_blockers=${stored}`);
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
});
