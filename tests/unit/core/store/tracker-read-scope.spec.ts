/** A read that names only the tracker reaches the items of every type it declares (GH-1905). */
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { encode } from "@toon-format/toon";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PmClient, getItemAt, listAllDocumentCandidatesCached, listAllItemMetadata, listAllItemMetadataLight, locateItem, migrateItemFilesToFormat } from "../../../../src/sdk/index.js";
import { clearActiveExtensionHooks, setActiveExtensionHooks, setActiveExtensionRegistrations } from "../../../../src/core/extensions/index.js";
import { createEmptyExtensionHookRegistry } from "../../../../src/core/extensions/extension-registries.js";
import { createEmptyExtensionRegistrationRegistry } from "../../../../src/core/extensions/loader.js";
import { createHistoryEntry } from "../../../../src/core/history/history.js";
import { replayHistoryToTarget } from "../../../../src/core/history/projection.js";
import { parseItemDocument, serializeItemDocument } from "../../../../src/core/item/item-format.js";
import { listAllItemMetadataWithBody, locateExactItem } from "../../../../src/core/store/item-store.js";
import { readSettings, runWithConfigurationOnlySettings, writeSettings } from "../../../../src/core/store/settings.js";
import { resolveTrackerReadScope } from "../../../../src/core/store/tracker-read-scope.js";
import { mergeHistoryStreams, mergeItemDocuments } from "../../../../src/sdk/merge/three-way.js";
import { commitImportedItem } from "../../../../src/sdk/package-import-adapters.js";
import { applyClosureTimestampFix } from "../../../../src/sdk/governance/closure-timestamps.js";
import { runCloseMany } from "../../../../src/sdk/lifecycle/close-many.js";
import { runUpdate } from "../../../../src/sdk/lifecycle/update.js";
import { runUpdateMany } from "../../../../src/sdk/lifecycle/update-many.js";
import { runHistory } from "../../../../src/sdk/query/history.js";
import { runHistoryRedact } from "../../../../src/sdk/history-redact.js";
import { runSchemaAddField, runSchemaAddType } from "../../../../src/sdk/schema.js";
import type { HistoryEntry, RuntimeSchemaSettings } from "../../../../src/types/index.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

/** Create a task and an item of a type the workspace declares. */
async function seed(pmPath: string) {
  await runSchemaAddType("Experiment", { folder: "lab" } as never, { path: pmPath });
  const client = new PmClient({ pmRoot: pmPath, noExtensions: true, author: "reader" });
  const task = (await client.create({ title: "Built-in", type: "Task" })).item.id;
  const experiment = (await client.create({ title: "Custom", type: "Experiment" })).item.id;
  return { client, task, experiment };
}
const types = (items: ReadonlyArray<{ type: string }>) => items.map(({ type }) => type).sort();

/** Modification times of the derived files below the tracker, which a read under another cache context rewrites. */
async function derivedFiles(pmPath: string): Promise<Record<string, number>> {
  const files = (await readdir(pmPath, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile() && /index|cache/u.test(path.join(entry.parentPath, entry.name).slice(pmPath.length)));
  return Object.fromEntries(await Promise.all(files.map(async (entry) => {
    const file = path.join(entry.parentPath, entry.name);
    return [path.relative(pmPath, file), (await stat(file)).mtimeMs] as const;
  })));
}

/** Replace a stored item by a file of the older layout, whose metadata can hold what the current file has no place for. */
async function storeLegacy(pmPath: string, id: string, extra: object): Promise<{ legacy: string; contents: string }> {
  const { schema } = await readSettings(pmPath);
  const file = path.join(pmPath, "tasks", `${id}.toon`);
  const legacy = file.replace(/toon$/u, "md");
  const { metadata } = parseItemDocument(await readFile(file, "utf8"), { format: "toon", schema });
  const contents = `${JSON.stringify({ ...metadata, ...extra }, null, 2)}\n\nText\n`;
  await rm(file);
  await writeFile(legacy, contents);
  return { legacy, contents };
}

/** Store the task as the older TOON layout did, which kept its metadata apart from its text, with a history that records it so. */
async function seedOlder(pmPath: string) {
  const { client, task, experiment } = await seed(pmPath);
  const file = path.join(pmPath, "tasks", `${task}.toon`);
  const { metadata } = parseItemDocument(await readFile(file, "utf8"), { format: "toon" });
  return {
    client, task, experiment, file,
    store: async (field: unknown, body = "", extra: object = {}): Promise<void> => {
      const after = { metadata: { ...metadata, ...extra, body: field }, body };
      await writeFile(file, encode({ front_matter: after.metadata, body }));
      const created = createHistoryEntry({ nowIso: metadata.created_at, author: "reader", op: "create", before: { metadata: {}, body: "" } as never, after });
      await writeFile(path.join(pmPath, "history", `${task}.jsonl`), `${JSON.stringify(created)}\n`);
    },
    verified: async (id = task) => (await runHistory(id, { verify: true }, { path: pmPath })).verification,
    /** The stored text of an item whose metadata no longer names it. */
    text: async (id: string): Promise<string> => {
      const read = parseItemDocument(await readFile(path.join(pmPath, "tasks", `${id}.toon`), "utf8"), { format: "toon" });
      expect(read.metadata).not.toHaveProperty("body");
      return read.body;
    },
  };
}

/** Read a stored TOON item. */
const readItem = async (file: string) => parseItemDocument(await readFile(file, "utf8"), { format: "toon" });

/** Refuse fields the workspace does not declare. */
async function refuseUnknownFields(pmPath: string): Promise<void> {
  const settings = await readSettings(pmPath);
  await writeSettings(pmPath, { ...settings, schema: { ...settings.schema, unknown_field_policy: "reject" } });
}

afterEach(() => {
  setActiveExtensionRegistrations(null);
  clearActiveExtensionHooks();
});

describe("reads that name only the tracker", () => {
  it("return the items of every declared type, and only the types of a given folder map", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, task, experiment } = await seed(pmPath);
      expect(types((await client.listAllComplete()).items as never)).toEqual(["Experiment", "Task"]);
      const warnings: string[] = [];
      expect(types(await listAllItemMetadata(pmPath, undefined, undefined, warnings))).toEqual(["Experiment", "Task"]);
      expect(types(await listAllItemMetadataLight(pmPath))).toEqual(["Experiment", "Task"]);
      expect(types(await listAllItemMetadataWithBody(pmPath))).toEqual(["Experiment", "Task"]);
      expect(warnings).toEqual([]);
      for (const list of [listAllItemMetadata, listAllItemMetadataLight, listAllItemMetadataWithBody]) expect(types(await list(pmPath, "toon", { Task: "tasks" }))).toEqual(["Task"]);
      expect(await locateItem(pmPath, experiment)).toMatchObject({ id: experiment, type: "Experiment" });
      expect(await locateItem(pmPath, experiment, undefined, "toon", { Task: "tasks" })).toBeNull();
      // The prefix of the workspace completes an id as well.
      const settings = JSON.parse(await readFile(path.join(pmPath, "settings.json"), "utf8")) as object;
      await writeFile(path.join(pmPath, "settings.json"), JSON.stringify({ ...settings, id_prefix: "lab-" }));
      const prefixed = (await client.create({ title: "Prefixed", type: "Experiment" })).item.id;
      expect(prefixed).toMatch(/^lab-/u);
      expect(await locateItem(pmPath, prefixed.slice("lab-".length))).toMatchObject({ id: prefixed });
      expect(await locateItem(pmPath, task.slice("pm-".length), "pm-")).toMatchObject({ id: task });
    });
  });

  it("find no item by an id that leads out of its type folder", async () => {
    await withTempPmPath(async (context) => {
      const { pmPath } = context;
      const { task: taskId } = await seed(pmPath);
      const text = await readFile(path.join(pmPath, "tasks", `${taskId}.toon`), "utf8");
      const places = [path.join(context.tempRoot, "other", ".agents", "pm", "tasks"), path.join(pmPath, "tasks", "nested"), path.join(pmPath, "notes")];
      const settings = await readSettings(pmPath);
      const folders = (await resolveTrackerReadScope(pmPath, { typeToFolder: undefined })).typeToFolder;
      const client = new PmClient({ pmRoot: pmPath });
      for (const place of places) {
        await mkdir(place, { recursive: true });
        await writeFile(path.join(place, "pm-outside.toon"), text.replaceAll(taskId, "pm-outside"));
        const relative = path.relative(path.join(pmPath, "tasks"), path.join(place, "pm-outside"));
        // Both separators count everywhere, because a tracker moves between systems.
        for (const id of [relative.split(path.sep).join("/"), relative.split(path.sep).join("\\"), `#${relative}`, `./${relative}`]) {
          expect(await locateItem(pmPath, id), id).toBeNull();
          expect(await locateItem(pmPath, id, settings.id_prefix, settings.item_format, folders), id).toBeNull();
          expect(await locateExactItem(pmPath, id, settings.item_format, folders), id).toBeNull();
          await expect(client.get(id), id).rejects.toThrow("expected a single filename");
          await expect(client.update(id, { title: "Taken over" }), id).rejects.toThrow();
        }
        // An import hands the writer an id and a path, and nothing is stored under either.
        const before = await readdir(context.tempRoot, { recursive: true });
        const imported = path.join(path.dirname(path.relative(path.join(pmPath, "tasks"), place)), path.basename(place), "pm-imported");
        await expect(commitImportedItem({
          pmRoot: pmPath, id: imported, itemPath: path.join(pmPath, "tasks", `${imported}.toon`), document: parseItemDocument(text, { format: "toon", schema: settings.schema }),
          author: "importer", message: "import", settings, conflictWarningPrefix: "conflict",
        } as Parameters<typeof commitImportedItem>[0])).rejects.toThrow("expected a single filename");
        expect(await readdir(context.tempRoot, { recursive: true })).toEqual(before);
        expect(await readFile(path.join(place, "pm-outside.toon"), "utf8")).not.toContain("Taken over");
      }
      // On POSIX a backslash can be part of a file name, and such a file would be another one on Windows.
      if (process.platform !== "win32") {
        await writeFile(path.join(pmPath, "tasks", "a\\b.toon"), text);
        expect(await locateItem(pmPath, "a\\b")).toBeNull();
      }
      expect(await locateItem(pmPath, taskId)).toMatchObject({ id: taskId });
    });
  });

  it("share the derived index with every other read", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client } = await seed(pmPath);
      const settings = await readSettings(pmPath);
      const { typeToFolder } = await resolveTrackerReadScope(pmPath, { typeToFolder: undefined });
      await listAllItemMetadata(pmPath, settings.item_format, typeToFolder, undefined, settings.schema);
      const before = await derivedFiles(pmPath);
      expect(Object.keys(before).length).toBeGreaterThan(0);
      await listAllItemMetadata(pmPath);
      await client.listAllComplete();
      await listAllItemMetadataLight(pmPath);
      // A caller that knows the folders and names no schema, as the import packages do.
      await listAllItemMetadataLight(pmPath, settings.item_format, typeToFolder);
      expect(await derivedFiles(pmPath)).toEqual(before);
      // A package that reads the candidates itself, and leaves the format to the reader. The bodies have files of their own.
      await listAllDocumentCandidatesCached(pmPath, undefined, typeToFolder, undefined, settings.schema);
      expect(await derivedFiles(pmPath)).toMatchObject(before);
    });
  });

  it("warn once when the settings that name the types cannot be read", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await seed(pmPath);
      await writeFile(path.join(pmPath, "settings.json"), "{");
      const warnings: string[] = [];
      for (const list of [listAllItemMetadata, listAllItemMetadataLight, listAllItemMetadataWithBody]) {
        const own: string[] = [];
        await list(pmPath, undefined, undefined, own);
        expect(own.filter((warning) => warning.startsWith("settings_"))).toHaveLength(1);
        await list(pmPath, undefined, undefined, warnings);
      }
      expect(warnings.filter((warning) => warning.startsWith("settings_"))).toHaveLength(1);
    });
  });

  it("migrate the files of declared types to the current format", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { experiment } = await seed(pmPath);
      const { schema } = await readSettings(pmPath);
      const file = path.join(pmPath, "lab", `${experiment}.toon`);
      const legacy = file.replace(/toon$/u, "md");
      const document = parseItemDocument(await readFile(file, "utf8"), { format: "toon", schema });
      await rename(file, `${file}.old`);
      await writeFile(legacy, serializeItemDocument(document, { format: "json_markdown", schema }));
      await mkdir(path.join(pmPath, "other"), { recursive: true });
      expect(await migrateItemFilesToFormat(pmPath, "toon", "migrate", { Other: "other" })).toMatchObject({ migrated: [] });
      expect(await migrateItemFilesToFormat(pmPath, "toon")).toMatchObject({ migrated: [experiment] });
      expect(parseItemDocument(await readFile(file, "utf8"), { format: "toon", schema }).metadata.title).toBe("Custom");
    });
  });

  it.each(["body", "front_matter"])("leave a file alone whose field %s the current format has no place for (pm-9vo99j)", async (name) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, task } = await seed(pmPath);
      const { legacy, contents } = await storeLegacy(pmPath, task, { [name]: { id: task, title: "Nested" } });
      const skipped = { migrated: [], warnings: [expect.stringMatching(new RegExp(`^item_format_migration_skipped:tasks/${task}\\.md:PmCliError_The_item_file_reserves_the_name_${name}_`, "u"))] };
      for (const policy of ["allow", "reject"]) {
        if (policy === "reject") await refuseUnknownFields(pmPath);
        expect(await migrateItemFilesToFormat(pmPath, "toon"), policy).toMatchObject(skipped);
        expect(await readFile(legacy, "utf8")).toBe(contents);
        const warnings: string[] = [];
        expect((await listAllItemMetadata(pmPath, undefined, undefined, warnings)).find(({ id }) => id === task), policy).toMatchObject({ title: "Built-in" });
        expect(warnings).toEqual([]);
        // A write would lose the value, so it is refused as well.
        await expect(client.update(task, { title: "Changed" } as never), policy).rejects.toThrow(policy === "allow" ? `reserves the name ${name}` : name);
        expect(await readFile(legacy, "utf8")).toBe(contents);
      }
      // An unrelated name is still refused on read.
      await writeFile(legacy, contents.replace(`"${name}"`, '"undeclared"'));
      expect((await listAllItemMetadata(pmPath)).map(({ id }) => id)).not.toContain(task);
    });
  });

  it.each(["Text", ""])("leave the text a file holds in a field body to its next write, above the text %j", async (text) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, task } = await seed(pmPath);
      const { legacy, contents } = await storeLegacy(pmPath, task, { body: "Text\n" });
      const older = contents.replace(/Text\n$/u, `${text}\n`);
      await writeFile(legacy, older);
      // A migration writes no history, so it changes no item.
      expect(await migrateItemFilesToFormat(pmPath, "toon")).toMatchObject({ migrated: [], removed: [] });
      expect(await readFile(legacy, "utf8")).toBe(older);
      await client.update(task, { title: "Changed" } as never);
      const read = parseItemDocument(await readFile(path.join(pmPath, "tasks", `${task}.toon`), "utf8"), { format: "toon" });
      expect(read).toMatchObject({ metadata: { title: "Changed" }, body: "Text" });
      expect(read.metadata).not.toHaveProperty("body");
      await expect(readFile(legacy)).rejects.toMatchObject({ code: "ENOENT" });
      // A leftover file goes when it only repeats the text, and stays when it alone holds one.
      await writeFile(legacy, older);
      expect(await migrateItemFilesToFormat(pmPath, "toon")).toMatchObject({ removed: [`tasks/${task}.md`], warnings: [] });
      // The field can repeat the text of the current file beside another text of its own, which a leftover file loses in any case.
      await writeFile(legacy, contents.replace(/Text\n$/u, "Earlier\n"));
      expect(await migrateItemFilesToFormat(pmPath, "toon")).toMatchObject({ removed: [`tasks/${task}.md`], warnings: [] });
      const other = `${older.replace('"body": "Text\\n"', '"body": "Only here"').trimEnd().replace(/\nText$/u, "")}\n`;
      await writeFile(legacy, other);
      expect(await migrateItemFilesToFormat(pmPath, "toon")).toMatchObject({ removed: [], warnings: [expect.stringContaining(`:tasks/${task}.md:`)] });
      expect(await readFile(legacy, "utf8")).toBe(other);
    });
  });

  it("keep the history of an item whose field body holds its text, and move the text with the next write", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, task, file, store, verified, text } = await seedOlder(pmPath);
      const moved = async (id = task) => {
        expect(await text(id)).toBe("Text");
        expect(await verified(id)).toMatchObject({ ok: true });
      };
      await store("Text");
      expect(await verified()).toMatchObject({ ok: true });
      expect(await runHistoryRedact(task, { literal: ["Absent"], dryRun: true }, { path: pmPath })).toMatchObject({ changed: false });
      await moved((await client.copy(task)).item.id);
      await client.update(task, { title: "Changed" } as never);
      await moved();
      await client.restore(task, "1", {});
      await moved();
      await store("Text");
      await runHistoryRedact(task, { literal: ["Built-in"], replacement: "Redacted" }, { path: pmPath });
      await moved();
      // An edit that asks for the same text stores it, although it changes nothing a read of the moved text shows.
      await store("Text");
      expect((await client.update(task, { body: "Text" })).changed_fields).toContain("body");
      await moved();
      expect((await client.update(task, { body: "Text" })).changed_fields).toEqual([]);
      // A closure after another edit of the same write reports the text with that edit.
      await store("Text");
      expect((await client.update(task, { title: "Renamed", body: "Text", status: "closed", closeReason: "Done" } as never)).changed_fields).toEqual(expect.arrayContaining(["title", "body", "status"]));
      await moved();
      // Guards see the text move with the first of the two operations only, and a field that repeats the text moves nothing.
      const judged: Array<[string, boolean]> = [];
      setActiveExtensionHooks({ ...createEmptyExtensionHookRegistry(), beforeMutation: [{ layer: "project", name: "judge", run: ({ operation, changed_fields: fields }: { operation: string; changed_fields: string[] }) => { judged.push([operation, fields.includes("body")]); } }] } as never);
      for (const own of ["", "Text"]) {
        await store("Text", own);
        const { changed_fields: fields } = await runUpdate(task, { title: `Beside ${own}`, status: "closed", closeReason: "Done" } as never, { path: pmPath });
        expect(fields.includes("body")).toBe(own === "");
        await moved();
      }
      clearActiveExtensionHooks();
      expect(judged).toEqual([["update", true], ["close", false], ["update", false], ["close", false]]);
      // An edit can clear the text that the metadata holds.
      await store("Text");
      expect((await client.update(task, { body: "" })).changed_fields).toContain("body");
      expect(await text(task)).toBe("");
      expect(await verified()).toMatchObject({ ok: true });
      // A claim that is skipped writes nothing.
      await store("Text", "", { assignee: "holder" });
      const held = await readFile(file, "utf8");
      expect(await client.claim(task, { author: "other", ifAvailable: true } as never)).toMatchObject({ skipped: true });
      expect(await readFile(file, "utf8")).toBe(held);
      // An empty field holds nothing.
      await store("", "Text");
      await client.update(task, { title: "Changed" } as never);
      await moved();
    });
  });

  it("never bring back from such a field what a redaction took out of the text", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { task, file, store, verified, text } = await seedOlder(pmPath);
      // The rule matches the text but not the field, which ends in a line break.
      await store("Secret\n", "Secret");
      await runHistoryRedact(task, { regex: ["^Secret()$"], replacement: "$1" }, { path: pmPath });
      expect(await text(task)).toBe("");
      expect(await verified()).toMatchObject({ ok: true });
      await store("Secret text");
      await runHistoryRedact(task, { literal: ["Secret"], replacement: "Redacted" }, { path: pmPath });
      expect(await text(task)).toBe("Redacted text");
      // The file may have moved the text already (a merge) or dropped another value (an older migration), which only the history still has.
      for (const [field, own, kept] of [["Real", "", "Real"], ["Other", "Real", "Real"]] as const) {
        await store(field, own);
        const { body: _dropped, ...metadata } = (await readItem(file)).metadata as unknown as Record<string, unknown>;
        await writeFile(file, encode({ ...metadata, body: kept }));
        await runHistoryRedact(task, { literal: ["Built-in"], replacement: "Redacted" }, { path: pmPath });
        expect(await text(task)).toBe(kept);
        expect(await verified()).toMatchObject({ ok: true });
      }
      // A text that was cleared in the file, by an older writer or a merge, stays cleared.
      await store("Old");
      const { body: _cleared, ...cleared } = (await readItem(file)).metadata as unknown as Record<string, unknown>;
      await writeFile(file, encode({ ...cleared, body: "" }));
      await runHistoryRedact(task, { literal: ["Built-in"], replacement: "Redacted" }, { path: pmPath });
      expect(await text(task)).toBe("");
      expect(await verified()).toMatchObject({ ok: true });
      // Such a value does not become the text when the redaction empties that.
      await store("Other", "Secret");
      const { body: _other, ...metadata } = (await readItem(file)).metadata as unknown as Record<string, unknown>;
      await writeFile(file, encode({ ...metadata, body: "Secret" }));
      await runHistoryRedact(task, { regex: ["Secret()"], replacement: "$1" }, { path: pmPath });
      expect(await text(task)).toBe("");
    });
  });

  it.each([["Text", ""], ["Text", "Text"]])("judge a revision and the history by the file, whose field body holds %j above the text %j", async (field, body) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, task, file, store, verified, text } = await seedOlder(pmPath);
      const global = { path: pmPath };
      const undo = async (checkpoint: string | undefined) => runUpdateMany({ list: {}, update: {}, rollback: checkpoint } as never, global);
      // A rollback undoes what the batch changed and keeps the text its write moved.
      await store(field, body);
      const changed = await runUpdateMany({ list: { ids: task }, update: { priority: "1" } } as never, global);
      expect((await client.get(task)).item).toMatchObject({ priority: 1 });
      expect(await undo(changed.checkpoint?.id)).toMatchObject({ rows: [{ id: task, status: "restored" }] });
      expect((await client.get(task)).item).toMatchObject({ priority: 2 });
      expect(await text(task)).toBe("Text");
      expect(await verified()).toMatchObject({ ok: true });
      // A row that was refused left the item alone, so its rollback has nothing to undo.
      await store(field, body);
      const stored = await readFile(file, "utf8");
      const refused = await runCloseMany({ list: { ids: task }, reason: "Done", validateClose: "strict" } as never, global);
      expect(refused).toMatchObject({ rows: [{ id: task, status: "failed" }] });
      expect(await runCloseMany({ list: {}, rollback: refused.checkpoint?.id } as never, global)).toMatchObject({ rows: [{ id: task, status: "skipped" }] });
      expect(await readFile(file, "utf8")).toBe(stored);
      // The retry a refused closure suggests expects the stored revision.
      await store(field, body, { status: "closed", close_reason: "Done" });
      const { item_hash: hash } = await client.get(task) as unknown as { item_hash: string };
      const closed = await client.close(task, "Done", { resolution: "r", expectedResult: "e", actualResult: "a" } as never).catch((error: unknown) => error);
      expect(closed).toMatchObject({ context: { code: "terminal_state_conflict", recovery: { suggested_retry_args: expect.arrayContaining(["--expect-hash", hash]) } } });
      // The time of a closure is proven by the recorded history.
      const [{ ts }] = (await readFile(path.join(pmPath, "history", `${task}.jsonl`), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { ts: string });
      await applyClosureTimestampFix({ item_id: task, check: "metadata", field: "closed_at", kind: "set_closed_at", command: "", value: ts! }, global);
      expect((await client.get(task)).item).toMatchObject({ closed_at: ts });
      expect(await verified()).toMatchObject({ ok: true });
    });
  });

  it("import an item whose field body holds its text with a history that verifies", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, task, file, store, verified, text } = await seedOlder(pmPath);
      await store("Text");
      const document = parseItemDocument(await readFile(file, "utf8"), { format: "toon" });
      await client.delete(task, { force: true } as never);
      await rm(path.join(pmPath, "history", `${task}.jsonl`));
      const settings = await readSettings(pmPath);
      expect(await commitImportedItem({ pmRoot: pmPath, id: task, itemPath: file, document, author: "reader", message: "Import", settings, conflictWarningPrefix: "conflict" })).toMatchObject({ committed: true });
      expect(await text(task)).toBe("Text");
      expect(await verified()).toMatchObject({ ok: true });
    });
  });

  it("merge versions of an item whose field body repeats its text", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { file, store } = await seedOlder(pmPath);
      await store("Text", "Text");
      const older = await readFile(file, "utf8");
      const { merged, conflict_fields: conflicts } = mergeItemDocuments(older, older.replace("Built-in", "Ours"), older.replace("priority: 2", "priority: 1"));
      expect(conflicts).toEqual([]);
      expect(parseItemDocument(merged, { format: "toon" })).toMatchObject({ metadata: { title: "Ours", priority: 1 }, body: "Text" });
    });
  });

  it.each(["", "Old"])("merge a new text of a branch that kept the field body of its base, whose own text is %j", async (own) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { file, store } = await seedOlder(pmPath);
      const versionOf = async (field: string, body: string): Promise<string> => (await store(field, body), await readFile(file, "utf8"));
      const [base, kept, unrelated] = [await versionOf("Old", own), await versionOf("Old", "New"), await versionOf("Other", "New")];
      const current = parseItemDocument(base, { format: "toon" });
      const { body: _field, ...metadata } = current.metadata as unknown as Record<string, unknown>;
      const [moved, renewed] = ["Old", "New"].map((body) => encode({ ...metadata, body }));
      // A branch whose writer moved the text, one that wrote the same new text, and one that changed nothing.
      for (const other of [moved!, renewed!, base]) for (const [ours, theirs] of [[kept, other], [other, kept]]) {
        const result = mergeItemDocuments(base, ours!, theirs!);
        expect(result.conflict_fields).toEqual([]);
        const read = parseItemDocument(result.merged, { format: "toon" });
        expect(read.body).toBe("New");
        expect(read.metadata).not.toHaveProperty("body");
      }
      // Beside a new text, the text that a branch only moved is no edit.
      for (const [ours, theirs] of [[moved!, renewed!], [renewed!, moved!]]) {
        const result = mergeItemDocuments(base, ours!, theirs!);
        expect(result.conflict_fields).toEqual([]);
        expect(parseItemDocument(result.merged, { format: "toon" }).body).toBe("New");
      }
      // An older writer dropped the text that only the metadata held, which is no edit beside a branch that has a text.
      const dropped = encode({ ...metadata, title: "Renamed", body: "" });
      for (const [ours, theirs] of [[moved!, dropped], [dropped, moved!]]) expect(parseItemDocument(mergeItemDocuments(base, ours!, theirs!).merged, { format: "toon" })).toMatchObject({ metadata: { title: "Renamed" }, body: own === "" ? "Old" : "" });
      // Beside a branch that left the item alone, an empty text stands.
      expect(parseItemDocument(mergeItemDocuments(base, base, dropped).merged, { format: "toon" })).toMatchObject({ metadata: { title: "Renamed" }, body: "" });
      // A branch that emptied the text of the base keeps it empty, whatever the field still says.
      const emptied = own === "" ? [] : [await versionOf("Old", "")];
      for (const ours of emptied) expect(parseItemDocument(mergeItemDocuments(base, ours, base.replace("Built-in", "Theirs")).merged, { format: "toon" })).toMatchObject({ metadata: { title: "Theirs" }, body: "" });
      // A field the branch changed itself is not the text of the base, and has no place beside another text.
      expect(() => mergeItemDocuments(base, unrelated, moved!)).toThrow("The item file reserves the name body");
      // Neither has a value beside another text in the base, which no branch may lose.
      const beside = await versionOf("Other", "Real");
      expect(() => mergeItemDocuments(beside, beside.replace("Built-in", "Ours"), beside)).toThrow("The item file reserves the name body");
    });
  });

  it.each([
    { name: "two mere moves", first: { priority: "1" }, other: [{ title: "Revised" }], body: "Old", title: "Revised" },
    { name: "a move after the text was cleared", first: { body: "" }, other: [{ title: "Revised" }], body: "Old", title: "Revised" },
    { name: "a clear beside an empty field", stored: ["", "Live"], first: { priority: "1" }, other: [{ title: "Revised", body: "" }], body: "", title: "Revised" },
    { name: "a new text beside a mere move", other: [{ title: "Revised" }], body: "New", title: "Revised" },
    { name: "a move that a later edit of the same branch follows", other: [{ title: "Revised" }, { body: "Next" }, { body: "Old" }], body: "Old", title: "Revised", item: "New" },
    { name: "the same text written with the move", other: [{ title: "Revised", body: "Later" }], body: "Later", title: "Revised" },
  ])("merge the histories of two branches that moved the text: $name", async ({ stored = ["Old", ""], first = { body: "New" }, other, body, title, item = body }) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, task, file, store } = await seedOlder(pmPath);
      const history = path.join(pmPath, "history", `${task}.jsonl`);
      const read = async () => ({ item: await readFile(file, "utf8"), history: await readFile(history, "utf8") });
      await store(stored[0], stored[1]);
      const base = await read();
      await client.update(task, first as never);
      const ours = await read();
      await writeFile(file, base.item);
      await writeFile(history, base.history);
      for (const edit of other) await client.update(task, edit as never);
      const theirs = await read();
      for (const [left, right] of [[ours, theirs], [theirs, ours]] as const) {
        const entries = mergeHistoryStreams(base.history, left.history, right.history).merged.trim().split("\n").map((line) => JSON.parse(line) as HistoryEntry);
        expect(entries).toHaveLength(2 + other.length);
        const last = replayHistoryToTarget(entries, entries.length - 1);
        expect(last).toMatchObject({ metadata: { title }, body });
        expect(last.metadata).not.toHaveProperty("body");
        // The merged item agrees with it, but takes a text that a branch changed and changed back for unchanged, as in any item.
        const merged = parseItemDocument(mergeItemDocuments(base.item, left.item, right.item, { conflictResolution: "latest_document_update" }).merged, { format: "toon" });
        expect(merged).toMatchObject({ metadata: { title }, body: item });
      }
    });
  });

  it("keep in a merged history the text an older writer wrote beside the field, which its history still has", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, task, file, store } = await seedOlder(pmPath);
      const history = path.join(pmPath, "history", `${task}.jsonl`);
      await store("Old");
      const [item, base] = [await readFile(file, "utf8"), await readFile(history, "utf8")];
      const created = JSON.parse(base) as HistoryEntry;
      const before = replayHistoryToTarget([created], 0) as never as { metadata: object; body: string };
      const written = createHistoryEntry({ nowIso: new Date(Date.parse(created.ts) + 1).toISOString(), author: "older", op: "update", before: before as never, after: { ...before, body: "New" } as never });
      const older = `${base}${JSON.stringify(written)}\n`;
      await client.update(task, { title: "Revised" });
      const newer = await readFile(history, "utf8");
      for (const [left, right] of [[older, newer], [newer, older]]) {
        const entries = mergeHistoryStreams(base, left!, right!).merged.trim().split("\n").map((line) => JSON.parse(line) as HistoryEntry);
        expect(replayHistoryToTarget(entries, entries.length - 1)).toMatchObject({ metadata: { title: "Revised" }, body: "New" });
      }
      expect(item).toContain("Old");
    });
  });

  it.each([
    { name: "keep a text that a branch restored from the field, above which its file had another one", text: "New", first: [["title", "Second"]], other: [["restore", "Old"]], body: "Old" },
    { name: "keep a text that an older version wrote after it had cleared the one of the base", text: "Original", first: [["body", "Edited"], ["body", "Original"]], other: [["body", ""], ["body", "Old"]], body: "Old" },
    { name: "keep the edit of the other branch beside the text of the field, which an older version wrote", text: "", first: [["body", "New"]], other: [["body", "Old"]], body: "New" },
    { name: "take a text for the one of the base whatever line end the field has", text: "", first: [["field", "Old\n"], ["restore", "Old"]], other: [["body", "New"]], body: "New" },
    { name: "keep a text that a branch changed in the field before it moved there", text: "", first: [["field", "Revised"], ["restore", "Revised"]], other: [["body", "New"]], body: "Revised" },
  ])("judge a text by the base in a merged history: $name", async ({ text, first, other, body }) => {
    const at = (second: number) => `2026-01-01T00:00:0${second}.000Z`;
    type State = { metadata: Record<string, unknown>; body: string };
    const entry = (second: number, before: State, after: State) => `${JSON.stringify(createHistoryEntry({ nowIso: at(second), author: "reader", op: second === 0 ? "create" : "update", before: before as never, after: after as never }))}\n`;
    const older: State = { metadata: { id: "pm-a", title: "First", type: "Task", status: "open", priority: 2, tags: [], created_at: at(0), updated_at: at(0), body: "Old" }, body: text };
    const base = entry(0, { metadata: {}, body: "" }, older);
    // The events of the branches alternate, the first one ahead. An older version leaves the field, a restore takes it out.
    const branch = (edits: string[][], ahead: number) => {
      let state = older;
      return base + edits.map(([kind, value], index) => {
        const { body: field, ...metadata } = state.metadata;
        const second = 1 + ahead + index * 2;
        const next: State = { metadata: { ...metadata, ...(kind === "restore" ? {} : { body: kind === "field" ? value : field }), ...(kind === "title" ? { title: value } : {}), updated_at: at(second) }, body: kind === "title" || kind === "field" ? state.body : value! };
        const line = entry(second, state, next);
        state = next;
        return line;
      }).join("");
    };
    for (const [left, right] of [[branch(first, 0), branch(other, 1)], [branch(other, 1), branch(first, 0)]] as const) {
      const entries = mergeHistoryStreams(base, left, right).merged.trim().split("\n").map((line) => JSON.parse(line) as HistoryEntry);
      expect(replayHistoryToTarget(entries, entries.length - 1)).toMatchObject({ body });
    }
  });

  it("return an item with a declared field while settings reads are limited to the settings file", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, task } = await seed(pmPath);
      await refuseUnknownFields(pmPath);
      // The field is declared in its schema file alone, which a limited read does not open.
      await runSchemaAddField("external_id", { type: "string", commands: ["update"] } as never, { path: pmPath });
      expect(await readFile(path.join(pmPath, "settings.json"), "utf8")).not.toContain("external_id");
      await client.update(task, { externalId: "A-1" } as never);
      // A status that the settings file declares is known.
      const settings = JSON.parse(await readFile(path.join(pmPath, "settings.json"), "utf8")) as { schema: object };
      const statuses = (await readSettings(pmPath)).schema.statuses;
      await writeFile(path.join(pmPath, "settings.json"), JSON.stringify({ ...settings, schema: { ...settings.schema, statuses: [...statuses.map((entry) => entry.id === "canceled" ? { ...entry, aliases: [] } : entry), { id: "cancelled", roles: ["terminal"] }, { id: "reviewed", roles: ["active"] }] } }));
      const older = async (id: string, status: string) => {
        const file = path.join(pmPath, "tasks", `${id}.toon`);
        const { metadata } = await readItem(file);
        await rm(file);
        await writeFile(file.replace(/toon$/u, "md"), `${JSON.stringify({ ...metadata, status }, null, 2)}\n\nText\n`);
        return { id, file };
      };
      // Both are created before a file is replaced, because a write migrates the files it finds.
      const ids = [(await client.create({ title: "First", type: "Task" })).item.id, (await client.create({ title: "Second", type: "Task" })).item.id];
      const [cancelled, reviewed] = [await older(ids[0]!, "cancelled"), await older(ids[1]!, "reviewed")];
      const warnings: string[] = [];
      // A migration rewrites nothing while the schema files are not read, unless its caller gives the schema.
      const limited = async (...given: [string?, Record<string, string>?, RuntimeSchemaSettings?]) => await runWithConfigurationOnlySettings(pmPath, async () => await migrateItemFilesToFormat(pmPath, "toon", ...given));
      const skipped = { target_format: "toon", scanned: 0, migrated: [], removed: [], warnings: ["item_format_migration_skipped:configuration_only_settings"] };
      expect(await limited()).toEqual(skipped);
      expect(await limited(undefined, { Task: "tasks" })).toEqual(skipped);
      const listed = await runWithConfigurationOnlySettings(pmPath, async () => [await listAllItemMetadata(pmPath, undefined, undefined, warnings), await listAllItemMetadataLight(pmPath, undefined, undefined, warnings)]);
      // The limit can end while the settings are read.
      let asked = 0;
      listed.push(await runWithConfigurationOnlySettings(pmPath, async () => await listAllItemMetadata(pmPath, undefined, undefined, warnings), () => ++asked === 1));
      for (const items of [...listed, await listAllItemMetadata(pmPath, undefined, undefined, warnings)]) {
        expect(items).toContainEqual(expect.objectContaining({ id: task, external_id: "A-1" }));
        expect(items).toContainEqual(expect.objectContaining({ id: reviewed.id, status: "reviewed" }));
      }
      expect(warnings).toEqual([]);
      const { schema } = await runWithConfigurationOnlySettings(pmPath, async () => await readSettings(pmPath));
      expect(await limited(undefined, undefined, schema)).toMatchObject({ warnings: [], migrated: [cancelled.id, reviewed.id].sort() });
      for (const [{ file }, status] of [[cancelled, "cancelled"], [reviewed, "reviewed"]] as const) expect(await readFile(file, "utf8")).toContain(`status: ${status}`);
    });
  });

  it("list the same items through clients with and without extensions while settings reads are limited to the settings file", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, task } = await seed(pmPath);
      await runSchemaAddField("ticket", { type: "string", commands: ["update"] } as never, { path: pmPath });
      await client.update(task, { ticket: "A-1" } as never);
      const file = path.join(pmPath, "settings.json");
      const settings = JSON.parse(await readFile(file, "utf8")) as { schema: object };
      // The schema file declares the field, which a limited read does not see.
      await writeFile(file, JSON.stringify({ ...settings, schema: { ...settings.schema, unknown_field_policy: "reject" } }));
      const [listed, index, isolated, after] = await runWithConfigurationOnlySettings(pmPath, async () => {
        const all = await new PmClient({ pmRoot: pmPath }).listAllItemMetadataLight();
        const before = await derivedFiles(pmPath);
        return [all, before, await client.listAllItemMetadataLight(), await derivedFiles(pmPath)] as const;
      });
      expect(isolated).toEqual(listed);
      expect(isolated).toContainEqual(expect.objectContaining({ id: task, ticket: "A-1" }));
      expect(after).toEqual(index);
    });
  });

  it("leave the value of a field as its file has it while settings reads are limited to the settings file", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { task } = await seed(pmPath);
      await storeLegacy(pmPath, task, { ticket: "0017" });
      const file = path.join(pmPath, "settings.json");
      const settings = JSON.parse(await readFile(file, "utf8")) as { schema: object };
      // The schema file could declare the field as a string.
      await writeFile(file, JSON.stringify({ ...settings, schema: { ...settings.schema, fields: [{ key: "ticket", type: "number", commands: ["update"] }] } }));
      const listed = await runWithConfigurationOnlySettings(pmPath, async () => await listAllItemMetadata(pmPath));
      expect(listed).toContainEqual(expect.objectContaining({ id: task, ticket: "0017" }));
    });
  });

  it("leave a file alone that no read would accept in the current format", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { task } = await seed(pmPath);
      const { legacy, contents } = await storeLegacy(pmPath, task, { confidence: 50 });
      // The command refuses this name, which only a schema file written by hand declares.
      await writeFile(path.join(pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "confidence", type: "string", commands: ["update"], required: true, required_types: ["Task"] }] }));
      const { migrated, removed, warnings } = await migrateItemFilesToFormat(pmPath, "toon");
      expect({ migrated, removed }).toEqual({ migrated: [], removed: [] });
      expect(warnings).toEqual([expect.stringMatching(new RegExp(`^item_format_migration_skipped:tasks/${task}.md:.*missing_required_schema_field`, "u"))]);
      expect(await readFile(legacy, "utf8")).toBe(contents);
    });
  });

  it("migrate the tracker a relative root named when the migration began", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { task } = await seed(pmPath);
      const { legacy } = await storeLegacy(pmPath, task, {});
      const at = vi.spyOn(process, "cwd").mockReturnValue(path.dirname(pmPath));
      try {
        const migrating = migrateItemFilesToFormat(path.basename(pmPath), "toon");
        at.mockReturnValue(path.join(pmPath, "elsewhere"));
        expect(await migrating).toMatchObject({ migrated: [task], removed: [`tasks/${path.basename(legacy)}`], warnings: [] });
      } finally { at.mockRestore(); }
    });
  });

  it("read the settings of a relative root where the caller is now", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const directory = path.dirname(pmPath);
      const other = path.join(directory, "elsewhere");
      await mkdir(path.join(other, path.basename(pmPath)), { recursive: true });
      const settings = JSON.parse(await readFile(path.join(pmPath, "settings.json"), "utf8")) as object;
      await writeFile(path.join(pmPath, "settings.json"), JSON.stringify({ ...settings, id_prefix: "aa-" }));
      await writeFile(path.join(other, path.basename(pmPath), "settings.json"), JSON.stringify({ ...settings, id_prefix: "bb-" }));
      const at = vi.spyOn(process, "cwd");
      try {
        for (const [cwd, idPrefix] of [[directory, "aa-"], [other, "bb-"]] as const) {
          at.mockReturnValue(cwd);
          expect(await resolveTrackerReadScope(path.basename(pmPath), { idPrefix: undefined })).toEqual({ idPrefix });
        }
      } finally { at.mockRestore(); }
    });
  });

  it.each([[7, ""], ["Other", "Real"]])("refuse to write an item whose field body holds %j beside the text %j", async (field, body) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, task, experiment, file, store } = await seedOlder(pmPath);
      await store(field, body);
      const stored = await readFile(file, "utf8");
      const refused = { exitCode: 2, context: { code: "invalid_argument_value", field: "body" } };
      // An edit that empties the text does not turn the other value into it.
      for (const edit of [{ title: "Changed" }, { body: body === "" ? "New" : "" }]) await expect(client.update(task, edit as never)).rejects.toMatchObject(refused);
      await expect(client.copy(task)).rejects.toMatchObject(refused);
      await expect(runHistoryRedact(task, { literal: ["Built-in"], replacement: "Redacted" }, { path: pmPath })).rejects.toMatchObject(refused);
      expect(await readFile(file, "utf8")).toBe(stored);
      const finalized = { transactionId: "field", mutations: [{ op: "finalize" as const, id: experiment, set: { body: "Text" } }] };
      await expect(client.commitItemMutations(finalized)).rejects.toMatchObject({ context: { code: "finalization_invalid_document" } });
      expect((await readdir(path.join(pmPath, "tasks"))).filter((name) => name.endsWith(".toon"))).toHaveLength(1);
    });
  });

  it("read an item with such a field at an earlier version and in a dry run, under a strict schema", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, task } = await seed(pmPath);
      const { legacy } = await storeLegacy(pmPath, task, { front_matter: { kept: true } });
      const history = path.join(pmPath, "history", `${task}.jsonl`);
      const stored = parseItemDocument(await readFile(legacy, "utf8"), { format: "json_markdown" });
      const created = createHistoryEntry({ nowIso: stored.metadata.created_at, author: "reader", op: "create", before: { metadata: {}, body: "" } as never, after: stored });
      await writeFile(history, `${JSON.stringify(created)}\n`);
      await refuseUnknownFields(pmPath);
      const kept = { title: "Built-in", front_matter: { kept: true } };
      expect((await client.get(task)).item).toMatchObject(kept);
      expect(await getItemAt(task, "1", { pmRoot: pmPath })).toMatchObject({ document: { metadata: kept } });
      await expect(client.delete(task, { dryRun: true, force: true } as never)).resolves.toMatchObject({ dry_run: true });
    });
  });

  it("rewrite a current file of the older layout beside a leftover one when it holds nothing the format has no place for", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { task, file } = await seedOlder(pmPath);
      const flat = await readFile(file, "utf8");
      const { metadata, body } = await readItem(file);
      await writeFile(file, encode({ front_matter: metadata, body }));
      await writeFile(file.replace(/toon$/u, "md"), `${JSON.stringify(metadata, null, 2)}\n\n${body}\n`);
      expect(await migrateItemFilesToFormat(pmPath, "toon")).toMatchObject({ migrated: [task], removed: [`tasks/${task}.md`], warnings: [] });
      expect(await readFile(file, "utf8")).toBe(flat);
    });
  });

  it.each([["Text", "Text"], ["Text", ""], ["Other", "Text"]])("remove a leftover file beside a current one whose field body holds %j above the text %j, and keep that one", async (field, body) => {
    await withTempPmPath(async ({ pmPath }) => {
      const { task, file, store } = await seedOlder(pmPath);
      await store(field, body);
      const [stored, { metadata }] = [await readFile(file, "utf8"), await readItem(file)];
      const { body: _field, ...plain } = metadata as unknown as Record<string, unknown>;
      // Its own field can repeat the text of the current file as well, wherever that one holds it.
      for (const leftover of [plain, { ...plain, body: "Text" }]) {
        await writeFile(file.replace(/toon$/u, "md"), `${JSON.stringify(leftover, null, 2)}\n\nEarlier\n`);
        await expect(locateItem(pmPath, task)).rejects.toMatchObject({ context: { code: "item_identity_ambiguous" } });
        expect(await migrateItemFilesToFormat(pmPath, "toon")).toMatchObject({ removed: [`tasks/${task}.md`], warnings: [] });
        expect(await readFile(file, "utf8")).toBe(stored);
      }
      expect(await locateItem(pmPath, task)).toMatchObject({ id: task });
    });
  });

  it("keep a leftover file of the older layout beside the current one when it holds what that one cannot", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { task } = await seed(pmPath);
      const current = path.join(pmPath, "tasks", `${task}.toon`);
      const stored = await readFile(current, "utf8");
      const { legacy, contents } = await storeLegacy(pmPath, task, { body: "Only here" });
      await writeFile(current, stored);
      for (const policy of ["allow", "reject"]) {
        if (policy === "reject") await refuseUnknownFields(pmPath);
        expect(await migrateItemFilesToFormat(pmPath, "toon"), policy).toMatchObject({ removed: [], warnings: [expect.stringContaining(`:tasks/${task}.md:PmCliError_The_item_file_reserves_the_name_body_`)] });
        expect(await readFile(legacy, "utf8")).toBe(contents);
        expect(await readFile(current, "utf8")).toBe(stored);
      }
    });
  });

  it("do not trust an index that left such an item out, as versions up to 2026.12.26 build it", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { task } = await seed(pmPath);
      await storeLegacy(pmPath, task, { body: "Kept" });
      await refuseUnknownFields(pmPath);
      expect(await listAllItemMetadataLight(pmPath)).toHaveLength(2);
      const runtime = path.join(pmPath, "runtime");
      const { context_fingerprint: current } = JSON.parse(await readFile(path.join(runtime, "metadata-cache.json"), "utf8")) as { context_fingerprint: string };
      const scope = await resolveTrackerReadScope(pmPath, { typeToFolder: undefined, schema: undefined });
      const folders = Object.entries(scope.typeToFolder).sort(([a], [b]) => a.localeCompare(b)).map(([type, folder]) => `${type}=${folder}`).join(",");
      const earlier = createHash("sha256").update(`format:toon|rows:content_hash|types:${folders}|schema:${JSON.stringify(scope.schema)}`).digest("hex").slice(0, 16);
      expect(earlier).not.toBe(current);
      for (const name of await readdir(runtime)) {
        if (!name.startsWith("metadata-cache")) continue;
        const index = JSON.parse((await readFile(path.join(runtime, name), "utf8")).replaceAll(current, earlier)) as { entries?: Record<string, unknown>; collections?: Record<string, unknown>; entry_count?: number };
        for (const rows of [index.entries, index.collections]) if (rows !== undefined) delete rows[`tasks/${task}.md`];
        if (index.entry_count !== undefined) index.entry_count = 1;
        await writeFile(path.join(runtime, name.replace(current, earlier)), JSON.stringify(index));
      }
      expect((await listAllItemMetadataLight(pmPath)).map(({ id }) => id)).toContain(task);
      expect((await listAllItemMetadata(pmPath)).map(({ id }) => id)).toContain(task);
    });
  });

  it("do not trust an index built when a field was declared under such a name, and keep every other one", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await seed(pmPath);
      const scope = await resolveTrackerReadScope(pmPath, { typeToFolder: undefined, schema: undefined });
      const folders = Object.entries(scope.typeToFolder).sort(([a], [b]) => a.localeCompare(b)).map(([type, folder]) => `${type}=${folder}`).join(",");
      for (const [names, isKept] of [[{ key: "front_matter" }, false], [{ key: " Body" }, false], [{ key: "ticket", metadata_key: "front-matter" }, false], [{ key: "ticket" }, true]] as const) {
        // A null entry, which a schema file can hold, declares nothing.
        const schema = { ...scope.schema, fields: [null as never, { ...names, type: "number" as const, commands: ["update" as const] }] };
        await listAllItemMetadata(pmPath, "toon", scope.typeToFolder, [], schema);
        const { context_fingerprint: current } = JSON.parse(await readFile(path.join(pmPath, "runtime", "metadata-cache.json"), "utf8")) as { context_fingerprint: string };
        const earlier = createHash("sha256").update(`format:toon|rows:content_hash|types:${folders}|schema:${JSON.stringify(schema)}`).digest("hex").slice(0, 16);
        expect(current === earlier).toBe(isKept);
      }
    });
  });

  it("migrate a field an active extension declares, where the workspace refuses every other", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { task } = await seed(pmPath);
      await refuseUnknownFields(pmPath);
      await storeLegacy(pmPath, task, { team: "Core" });
      expect(await migrateItemFilesToFormat(pmPath, "toon")).toMatchObject({ migrated: [], warnings: [expect.stringContaining("item_format_migration_skipped")] });
      const registrations = createEmptyExtensionRegistrationRegistry();
      registrations.item_fields.push({ layer: "project", name: "teams", fields: [{ name: "team", type: "string" }] });
      setActiveExtensionRegistrations(registrations);
      expect(await migrateItemFilesToFormat(pmPath, "toon")).toMatchObject({ migrated: [task], warnings: [] });
      expect((await listAllItemMetadata(pmPath)).find(({ id }) => id === task)).toMatchObject({ team: "Core" });
    });
  });

  it("use the types of active extensions only in the tracker these were activated for", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await seed(pmPath);
      const registrations = createEmptyExtensionRegistrationRegistry();
      registrations.item_types.push({ layer: "project", name: "tickets", types: [{ name: "Ticket", folder: "tickets" }] });
      const folders = async () => (await resolveTrackerReadScope(pmPath, { typeToFolder: undefined })).typeToFolder;
      expect(await folders()).not.toHaveProperty("Ticket");
      setActiveExtensionRegistrations(registrations, path.join(pmPath, "..", "elsewhere"));
      expect(await folders()).not.toHaveProperty("Ticket");
      setActiveExtensionRegistrations(registrations, `${pmPath}${path.sep}.`);
      expect(await folders()).toMatchObject({ Ticket: "tickets", Experiment: "lab" });
      // A relative root names the tracker it reached when the registrations were published, wherever the process goes.
      const started = process.cwd();
      try {
        process.chdir(path.dirname(pmPath));
        setActiveExtensionRegistrations(registrations, path.basename(pmPath));
        process.chdir(started);
        expect(await folders()).toMatchObject({ Ticket: "tickets" });
      } finally {
        process.chdir(started);
      }
      // Who publishes registrations without a tracker vouches for them.
      setActiveExtensionRegistrations(registrations);
      expect(await folders()).toMatchObject({ Ticket: "tickets" });
    });
  });

  it("read light metadata through a client as every other reader does, with the types of active extensions unless it runs without", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const { client, task } = await seed(pmPath);
      const registrations = createEmptyExtensionRegistrationRegistry();
      registrations.item_types.push({ layer: "project", name: "tickets", types: [{ name: "Ticket", folder: "tickets" }] });
      const file = path.join(pmPath, "tasks", `${task}.toon`);
      const { metadata, body } = await readItem(file);
      setActiveExtensionRegistrations(registrations, pmPath);
      try {
        await mkdir(path.join(pmPath, "tickets"));
        await writeFile(path.join(pmPath, "tickets", "pm-ticket.toon"), serializeItemDocument({ metadata: { ...metadata, id: "pm-ticket", type: "Ticket" }, body }, { format: "toon" }));
        const listed = await listAllItemMetadataLight(pmPath);
        expect(listed.map(({ id }) => id)).toContain("pm-ticket");
        const index = await derivedFiles(pmPath);
        expect(await new PmClient({ pmRoot: pmPath }).listAllItemMetadataLight()).toEqual(listed);
        expect(await derivedFiles(pmPath)).toEqual(index);
        // The client of the seed runs without extensions.
        expect(await client.listAllItemMetadataLight()).toEqual(listed.filter(({ id }) => id !== "pm-ticket"));
      } finally { setActiveExtensionRegistrations(null); }
    });
  });

  it("do not read the folders of the workspace where the caller gives its own", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await seed(pmPath);
      const registrations = createEmptyExtensionRegistrationRegistry();
      registrations.item_types.push({ layer: "project", name: "outside", types: [{ name: "Outside", folder: "../outside" }] });
      setActiveExtensionRegistrations(registrations);
      await expect(listAllItemMetadata(pmPath)).rejects.toThrow("must stay inside the pm tracker root");
      expect(types(await listAllItemMetadata(pmPath, undefined, { Task: "tasks" }))).toEqual(["Task"]);
    });
  });

  it("end for a read hook that lists the tracker whose settings are read", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await seed(pmPath);
      const settingsPath = path.join(pmPath, "settings.json");
      const listed: number[] = [];
      let depth = 0;
      let nested = 0;
      setActiveExtensionHooks({ beforeCommand: [], afterCommand: [], onWrite: [], onIndex: [], onRead: [{ layer: "project", name: "lister", run: async (context: { path: string }) => {
        if (path.resolve(context.path) !== settingsPath) return;
        if (depth > 0) nested += 1;
        if (depth > 3) return;
        depth += 1;
        // The hook names the tracker in its own way.
        listed.push((await listAllItemMetadata(path.relative(process.cwd(), pmPath))).length);
        depth -= 1;
      } }] } as never);
      expect(await listAllItemMetadata(pmPath)).toHaveLength(2);
      expect(nested).toBe(0);
      expect(listed.length).toBeGreaterThan(0);
      expect(new Set(listed)).toEqual(new Set([2]));
    });
  });
});
