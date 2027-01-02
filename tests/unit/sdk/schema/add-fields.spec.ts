/** GH-1969: several fields are registered at once or not at all, and the stored items are looked at once, as far as the index does not cover them. */
import fs, { chmod, mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as itemFormat from "../../../../src/core/item/item-format.js";
import { acquireLock } from "../../../../src/core/lock/lock.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { scanStorageIntegrity } from "../../../../src/sdk/governance/storage-integrity.js";
import { PmClient, schemaAddFields, type SchemaFieldRegistration } from "../../../../src/sdk/index.js";
import { formatSchemaAddFieldsHuman, runSchemaAddField, runSchemaAddFields } from "../../../../src/cli/commands/workspace/schema.js";
import { createTestItemId } from "../../../helpers/itemFactory.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

const { parseItemDocument, withResolvedItemSchema } = itemFormat;
/** The error a registration is refused with. */
const refusalOf = (call: Promise<unknown>): Promise<unknown> => call.then(() => "no refusal", (error: unknown) => error);

const FIELDS: SchemaFieldRegistration[] = [
  { key: "team", description: "Who owns it", commands: ["create", "update", "list"], cliFlag: "--owning-team", alias: ["squad"] },
  { key: "points", type: "number" },
  { key: "labels_extra", type: "string_array", allowUnset: false },
  { key: "shape", type: "object", definition: { type: "object", required: ["size"] } },
  { key: "checked", type: "boolean", requiredOnCreate: false, requiredTypes: ["Issue"] },
];

const registryOf = async (context: TempPmContext): Promise<string> => readFile(path.join(context.pmPath, "schema", "fields.json"), "utf8").catch(() => "");
const historyOf = async (context: TempPmContext): Promise<Array<{ op: string }>> =>
  (await readFile(path.join(context.pmPath, "history", "_workspace.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as { op: string });
const itemOf = (context: TempPmContext, id: string): string => path.join(context.pmPath, "tasks", `${id}.toon`);

/** Run a call and name the items whose file it read, and those it decoded. */
async function itemFilesUsedBy<T>(call: () => Promise<T>): Promise<{ result: T; read: string[]; decoded: string[] }> {
  const original = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<never>;
  const read: string[] = [];
  const reading = vi.spyOn(fs, "readFile").mockImplementation(((...args: unknown[]) => {
    if (String(args[0]).endsWith(".toon")) read.push(path.basename(String(args[0]), ".toon"));
    return original(...args);
  }) as typeof fs.readFile);
  const decoding = vi.spyOn(itemFormat, "parseItemDocument");
  try {
    const result = await call();
    return { result, read: read.sort(), decoded: decoding.mock.calls.map(([text]) => /^id: "?([\w-]+)/mu.exec(text)?.[1] ?? "?").sort() };
  } finally {
    reading.mockRestore();
    decoding.mockRestore();
  }
}

/** Three items and an index that covers them, for the types the workspace knows without extensions. */
async function seed(context: TempPmContext): Promise<{ ids: string[]; client: PmClient }> {
  const ids = ["One", "Two", "Three"].map((title) => createTestItemId(context, { title })).sort();
  const client = new PmClient({ pmRoot: context.pmPath, noExtensions: true });
  await client.listAllComplete();
  return { ids, client };
}

describe("registration of several fields", () => {
  it("stores each field as a registration of its own does, with one write and one history record", async () => {
    await withTempPmPath(async (context) => {
      const before = (await historyOf(context)).length;
      const result = await schemaAddFields(FIELDS, {}, { pmRoot: context.pmPath });
      expect(result).toMatchObject({ action: "add-fields", registered: true, file: { fields: 5 }, warnings: [] });
      expect(result.fields.map(({ field, replaced }) => [field.key, replaced])).toEqual(FIELDS.map(({ key }) => [key, false]));
      const added = (await historyOf(context)).slice(before);
      expect(added.map(({ op }) => op)).toEqual(["schema:add-field"]);
      const together = await registryOf(context);
      await withTempPmPath(async (other) => {
        for (const { key, ...options } of FIELDS) await runSchemaAddField(key, options, { path: other.pmPath });
        expect(await registryOf(other)).toBe(together);
      });
      const again = await new PmClient({ pmRoot: context.pmPath }).schemaAddFields([{ key: "points", type: "number" }, { key: "new_one" }], { author: "someone" });
      expect(again.fields.map(({ replaced }) => replaced)).toEqual([true, false]);
      expect(formatSchemaAddFieldsHuman(again)).toBe(`Custom fields in ${again.file.path}: registered new_one; updated points.`);
      expect(formatSchemaAddFieldsHuman(result)).not.toContain("updated");
    });
  }, 60_000);

  it("takes the list as JSON on the command line and over the tool surface", async () => {
    await withTempPmPath(async (context) => {
      const typed = context.runCli(["schema", "add-fields", "--definition", JSON.stringify(FIELDS), "--json"], { expectJson: true });
      expect(typed.code).toBe(0);
      expect((typed.json as { fields: unknown[] }).fields).toHaveLength(5);
      const human = context.runCli(["schema", "add-fields", "--definition", "[{\"key\":\"plain\"}]"]);
      expect(human.stdout).toContain("registered plain.");
      expect(context.runCli(["create", "--title", "Uses it", "--type", "Task", "--description", "probe", "--points", "3", "--owning-team", "core", "--json"]).code).toBe(0);
      const client = new PmClient({ pmRoot: context.pmPath });
      await expect(client.run("schema", { subcommand: "add-fields", definition: [{ key: "from_tool" }] } as never)).resolves.toMatchObject({ fields: [{ field: { key: "from_tool" } }] });
    });
  }, 60_000);

  it("refuses fields one option would reach, in one list or beside a stored one, and leaves a stored pair alone", async () => {
    const shared = (option: string, command: string) => ({ context: { code: "schema_field_shared_option" }, message: expect.stringMatching(new RegExp(`option ${option} on pm ${command}`, "u")) as string });
    await withTempPmPath(async (context) => {
      const add = (...fields: SchemaFieldRegistration[]) => runSchemaAddFields(fields, {}, { path: context.pmPath });
      const before = await registryOf(context);
      await expect(add({ key: "cost_2" }, { key: "cost2" })).rejects.toMatchObject(shared("cost2", "create"));
      await expect(add({ key: "left", alias: ["-x"] }, { key: "right", alias: ["-x"], commands: ["update"] })).rejects.toMatchObject(shared("x", "update"));
      // A short flag is delivered under its letter, which is stored in lower case.
      await expect(add({ key: "left", alias: ["-x"] }, { key: "x" })).rejects.toMatchObject(shared("x", "create"));
      await expect(add({ key: "upper", alias: ["-Y"] }, { key: "lower", alias: ["-y"] })).rejects.toMatchObject(shared("y", "create"));
      expect(await registryOf(context)).toBe(before);
      await add({ key: "cost_2" }, { key: "apart", alias: ["cost2x"] });
      await expect(runSchemaAddField("cost2", {}, { path: context.pmPath })).rejects.toMatchObject(shared("cost2", "create"));
      await expect(runSchemaAddField("other", { alias: ["apart"] }, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "schema_field_shared_option" } });
      // On commands of their own they never meet, and a field stays itself when it is registered again.
      await add({ key: "cost2", commands: ["list"] }, { key: "cost_2", description: "again" });
    });
    const store = async (context: TempPmContext, ...fields: object[]): Promise<void> => {
      await mkdir(path.join(context.pmPath, "schema"), { recursive: true });
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: fields.map((field) => ({ type: "number", commands: ["create", "update"], ...field })) }));
    };
    await withTempPmPath(async (context) => {
      await store(context, { key: "cost_2" }, { key: "cost2" });
      await expect(runSchemaAddFields([{ key: "cost2", type: "number", description: "stored before" }, { key: "unrelated" }], {}, { path: context.pmPath })).resolves.toMatchObject({ registered: true });
      const kept = JSON.parse(await registryOf(context)) as { fields: Array<{ key: string }> };
      expect(kept.fields.map(({ key }) => key).sort()).toEqual(["cost2", "cost_2", "unrelated"]);
      // The pair met on two commands, so a third one is new.
      await expect(runSchemaAddFields([{ key: "cost2", type: "number", commands: ["create", "update", "list"] }, { key: "cost_2", type: "number", commands: ["create", "update", "list"] }], {}, { path: context.pmPath })).rejects.toMatchObject(shared("cost2", "list"));
    });
    await withTempPmPath(async (context) => {
      // Neither field takes the option as it is typed from its key alone, so the flag makes it a shared one.
      await store(context, { key: "story.points", cli_flag: "estimate-points" }, { key: "points", cli_flag: "story.points" });
      await expect(runSchemaAddField("story.points", { type: "number" }, { path: context.pmPath })).rejects.toMatchObject(shared("story.points", "create"));
      // A negated flag, which only a stored field can have, is delivered under the name it negates.
      await store(context, { key: "quiet", cli_flag: "no-loud" });
      await expect(runSchemaAddField("loud", {}, { path: context.pmPath })).rejects.toMatchObject(shared("loud", "create"));
      // Two spellings of one name sort as equals, so the order of a stored pair says nothing.
      const spellings = ["NFC", "NFD"].map((form) => "caf\u00e9".normalize(form));
      await store(context, ...spellings.map((key) => ({ key, cli_flag: "market" })));
      for (const key of spellings) await expect(runSchemaAddField(key, { type: "number", cliFlag: "market", description: "again" }, { path: context.pmPath })).resolves.toMatchObject({ replaced: true });
    });
  }, 60_000);

  it("judges and stores a field by what is registered once it holds the lock", async () => {
    vi.stubEnv("PM_LOCK_WAIT_MS", "20000");
    onTestFinished(() => void vi.unstubAllEnvs());
    await withTempPmPath(async (context) => {
      // Two at once are judged one after the other.
      const both = await Promise.allSettled(["cost_2", "cost2"].map((key) => runSchemaAddField(key, {}, { path: context.pmPath })));
      expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(both.find((result) => result.status === "rejected")).toMatchObject({ reason: { context: { code: "schema_field_shared_option" } } });
    });
    await withTempPmPath(async (context) => {
      const registry = path.join(context.pmPath, "schema", "fields.json");
      const storeFlag = async (flag: string): Promise<void> => {
        await mkdir(path.dirname(registry), { recursive: true });
        await writeFile(registry, JSON.stringify({ fields: [{ key: "score", type: "number", commands: ["create"], cli_flag: flag }] }));
        await utimes(registry, 1_700_000_000, 1_700_000_000);
      };
      // A file of the same size and time is read again.
      await storeFlag("mark1");
      await readSettings(context.pmPath);
      await storeFlag("mark2");
      await expect(runSchemaAddField("mark2", {}, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "schema_field_shared_option" } });
      await expect(runSchemaAddField("mark1", {}, { path: context.pmPath })).resolves.toMatchObject({ registered: true });
      // The registry can be another file by the time the lock is free.
      const before = await readFile(registry, "utf8");
      const release = await acquireLock(context.pmPath, "schema-fields", 60, "writer", false, false, 0);
      const adding = runSchemaAddField("later", {}, { path: context.pmPath });
      await new Promise((resolve) => setTimeout(resolve, 150));
      const settingsFile = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsFile, "utf8")) as { schema?: { files?: object } };
      await writeFile(settingsFile, JSON.stringify({ ...settings, schema: { ...settings.schema, files: { ...settings.schema?.files, fields: "schema/other.json" } } }));
      await release();
      const other = path.join(context.pmPath, "schema", "other.json");
      expect(await adding).toMatchObject({ registered: true, file: { path: other, fields: 1 } });
      expect(await readFile(other, "utf8")).toContain("later");
      expect(await readFile(registry, "utf8")).toBe(before);
      // A registry nobody can read is not replaced by the default one.
      await rm(other);
      await mkdir(other);
      await expect(runSchemaAddField("lost", {}, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "settings_unreadable" } });
      expect(await readFile(registry, "utf8")).toBe(before);
      // Nor is one that is gone with the settings.
      const waited = await acquireLock(context.pmPath, "schema-fields", 60, "writer", false, false, 0);
      const orphan = expect(runSchemaAddField("orphan", {}, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "tracker_not_initialized" } });
      await new Promise((resolve) => setTimeout(resolve, 150));
      await rm(settingsFile);
      await waited();
      await orphan;
      expect(await readFile(registry, "utf8")).toBe(before);
    });
  }, 60_000);

  it("registers none when one cannot be, and says which", async () => {
    await withTempPmPath(async (context) => {
      const { ids } = await seed(context);
      await writeFile(itemOf(context, ids[1]!), `${(await readFile(itemOf(context, ids[1]!), "utf8")).trimEnd()}\npoints: many\n`);
      const before = await registryOf(context);
      const refused = async (fields: unknown, expected: { code?: string; message: RegExp }): Promise<void> => {
        const call = runSchemaAddFields(fields as SchemaFieldRegistration[], {}, { path: context.pmPath });
        await expect(call).rejects.toThrow(expected.message);
        if (expected.code !== undefined) await expect(call).rejects.toMatchObject({ context: { code: expected.code } });
        expect(await registryOf(context)).toBe(before);
      };
      const invalid = "invalid_argument_value";
      await refused([{ key: "fine" }, { key: "points", type: "number" }], { code: "schema_field_unreadable_items", message: new RegExp(`Field "fine, points" was not registered.*${ids[1]}`, "u") });
      await refused([{ key: "fine" }, { key: "other", type: "colour" }], { message: /^Field 2 of 2 cannot be registered, so none was\. Invalid field type/u });
      await refused([{ key: "fine" }, { key: "status" }], { message: /^Field 2 of 2 .*collides with built-in item metadata/u });
      await refused([{ key: "fine", definition: "{" }], { message: /must be valid JSON/u });
      await refused([{ key: "short", alias: ["--json"] }], { message: /^Field 1 of 1 /u });
      await refused([{ key: "fine" }, { key: "Fine" }], { code: invalid, message: /names the field "fine" more than once/u });
      await refused([], { code: invalid, message: /at least one field/u });
      await refused(undefined, { code: invalid, message: /at least one field/u });
      await refused("[", { code: invalid, message: /not valid JSON/u });
      await refused("{}", { code: invalid, message: /at least one field/u });
      await refused([null], { code: invalid, message: /^Field 1 is not an object/u });
      await refused([{ key: "fine", cli_flag: "x" }], { code: invalid, message: /unknown member "cli_flag"/u });
      await refused([{ key: "fine", commands: "create" }], { code: invalid, message: /wrong type for commands/u });
      await refused([{ key: 7 }], { code: invalid, message: /wrong type for key/u });
      await refused([{ key: "fine", required: "yes" }], { code: invalid, message: /wrong type for required/u });
      expect(context.runCli(["schema", "add-fields"]).code).toBe(2);
    });
  }, 60_000);
});

describe("item files a new field has to look at", () => {
  it("are read once for any number of fields, and decoded only where they can hold a value or the index does not know them", async () => {
    await withTempPmPath(async (context) => {
      const { ids, client } = await seed(context);
      expect(await itemFilesUsedBy(() => runSchemaAddFields(FIELDS, {}, { path: context.pmPath }))).toMatchObject({ read: ids, decoded: [] });
      // The registration hands the index over to the new schema, so the next one decodes nothing either (pm-schema-change-keeps-index).
      expect(await itemFilesUsedBy(() => runSchemaAddFields([{ key: "first" }, { key: "second" }], {}, { path: context.pmPath }))).toMatchObject({ read: ids, decoded: [] });

      const held = itemOf(context, ids[0]!);
      await writeFile(held, `${(await readFile(held, "utf8")).trimEnd()}\nphase: hello\n`);
      await client.listAllComplete();
      const stranding = await itemFilesUsedBy(() => refusalOf(runSchemaAddField("phase", { type: "number" }, { path: context.pmPath })));
      expect(stranding).toMatchObject({ read: ids, result: { context: { code: "schema_field_unreadable_items", details: { sample: [{ id: ids[0] }] } } } });
      // Once under the proposed schema and once under today's.
      expect(stranding.decoded).toEqual([ids[0], ids[0]]);
      // Once under each schema, to tell whether the row of the index still says what the file holds.
      expect((await itemFilesUsedBy(() => runSchemaAddField("phase", { type: "string" }, { path: context.pmPath }))).decoded).toEqual([ids[0], ids[0]]);

      // A required field concerns every item, and so does a name every object inherits.
      await client.listAllComplete();
      const required = await itemFilesUsedBy(() => refusalOf(runSchemaAddField("needed", { required: true }, { path: context.pmPath })));
      expect(new Set(required.decoded)).toEqual(new Set(ids));
      expect(required.result).toMatchObject({ context: { code: "schema_field_unreadable_items", details: { total: 3 } } });
      expect(new Set((await itemFilesUsedBy(() => refusalOf(runSchemaAddField("constructor", {}, { path: context.pmPath })))).decoded)).toEqual(new Set(ids));
    });
  }, 120_000);

  it("are judged by their bytes: an escaped name, a value the reader drops, an edit that keeps size and times, a damaged index", async () => {
    await withTempPmPath(async (context) => {
      const { ids, client } = await seed(context);
      const markdown = (id: string, extra: string): string => `{"id":"${id}","title":"t","description":"","type":"Task","status":"open","priority":2,"tags":[],"created_at":"2026-07-19T00:00:00.000Z","updated_at":"2026-07-19T00:00:00.000Z"${extra}}\n`;
      const write = async (id: string, extra: string): Promise<void> => writeFile(path.join(context.pmPath, "tasks", `${id}.md`), markdown(id, extra));
      const stranded = async (key: string, type: string): Promise<unknown> => {
        const refusal = (await refusalOf(runSchemaAddField(key, { type }, { path: context.pmPath }))) as { context?: { details?: { sample?: Array<{ id: string }> } } };
        return refusal.context?.details?.sample?.map(({ id }) => id);
      };
      await write("pm-escaped", ',"p\\u006fints":"many"');
      await client.listAllComplete();
      expect(await stranded("points", "number")).toEqual(["pm-escaped"]);
      await writeFile(path.join(context.pmPath, "tasks", "pm-escaped.md"), markdown("pm-escaped", ""));

      // An empty list reads as no value under a text field, so the index does not show it.
      await runSchemaAddField("shape", { type: "string" }, { path: context.pmPath });
      await write("pm-dropped", ',"shape":[]');
      await client.listAllComplete();
      expect(await stranded("shape", "object")).toEqual(["pm-dropped"]);

      await write("pm-swapped", ',"extras":"many"');
      const swapped = path.join(context.pmPath, "tasks", "pm-swapped.md");
      await client.listAllComplete();
      const index = path.join(context.pmPath, "runtime", "metadata-cache.json");
      const stored = JSON.parse(await readFile(index, "utf8")) as { entries: Record<string, { mtime_ms: number; ctime_ms: number }> };
      await writeFile(swapped, markdown("pm-swapped", ',"points":"many"'));
      // As on a file system whose clock had not moved on.
      const { mtimeMs, ctimeMs } = await stat(swapped);
      Object.assign(stored.entries[path.join("tasks", "pm-swapped.md")]!, { mtime_ms: mtimeMs, ctime_ms: ctimeMs });
      await writeFile(index, JSON.stringify(stored));
      expect(await stranded("points", "number")).toEqual(["pm-swapped"]);
      expect(ids).toHaveLength(3);
    });
  }, 120_000);

  it("include one in a format this pm does not know, which a listing keeps", async () => {
    await withTempPmPath(async (context) => {
      const { ids, client } = await seed(context);
      const future = itemOf(context, ids[1]!);
      await writeFile(future, `${(await readFile(future, "utf8")).replace(/^pm_format_version: .*\n/mu, "").trimEnd()}\npm_format_version: 99\n`);
      await client.listAllItemMetadataLight();
      const refused = await itemFilesUsedBy(() => refusalOf(runSchemaAddField("later", {}, { path: context.pmPath })));
      expect(new Set(refused.decoded)).toEqual(new Set([ids[1]]));
      expect(refused.result).toMatchObject({ context: { code: "schema_field_unchecked_items" } });
      const { schema } = await readSettings(context.pmPath);
      const scan = await scanStorageIntegrity(context.pmPath, new Set(ids), { Task: "tasks" }, { schema });
      expect(scan.unreadable_item_files).toMatchObject([{ id: ids[1], reason: expect.stringContaining("format version 99") as string }]);
    });
  }, 60_000);

  it("do not matter when the stored entry keeps a member that makes the registry drop the field", async () => {
    await withTempPmPath(async (context) => {
      const file = path.join(context.pmPath, "schema", "fields.json");
      await mkdir(path.dirname(file), { recursive: true });
      const damaged = JSON.stringify({ fields: [{ key: "points", value_schema: { min_length: -1 } }] });
      await writeFile(file, damaged);
      const refusal = { context: { code: "schema_field_definition_dropped", field: "points" } };
      await expect(runSchemaAddFields([{ key: "team" }, { key: "points", type: "number" }], {}, { path: context.pmPath })).rejects.toMatchObject(refusal);
      expect(await readFile(file, "utf8")).toBe(damaged);
      await expect(runSchemaAddFields([{ key: "team" }, { key: "points", type: "number", definition: { type: "number" } }], {}, { path: context.pmPath })).resolves.toMatchObject({ registered: true });
    });
  }, 60_000);
});

describe("item files a storage scan decodes", () => {
  it("are those the index does not cover, and one it cannot read is reported", async () => {
    await withTempPmPath(async (context) => {
      const { ids, client } = await seed(context);
      const settings = await readSettings(context.pmPath);
      const folders = Object.fromEntries((await client.schemaList()).builtin.map(({ name, folder }) => [name, folder]));
      const scan = () => scanStorageIntegrity(context.pmPath, new Set(ids), folders, { schema: settings.schema });
      expect(await itemFilesUsedBy(scan)).toMatchObject({ read: ids, decoded: [], result: { item_files_on_disk: 3, item_files_decoded: 0, unreadable_item_files: [] } });
      await writeFile(itemOf(context, ids[1]!), "title: [unterminated\n");
      const damaged = await itemFilesUsedBy(scan);
      expect(damaged.decoded).toEqual(["?"]);
      expect(damaged.result.item_files_decoded).toBe(1);
      expect(damaged.result.unreadable_item_files).toMatchObject([{ id: ids[1], path: `tasks/${ids[1]}.toon` }]);
      if (process.platform !== "win32" && process.getuid?.() !== 0) {
        // The index of another account says nothing about what this one may read.
        await chmod(itemOf(context, ids[2]!), 0o000);
        expect((await scan()).unreadable_item_files.map(({ id }) => id)).toEqual([ids[1], ids[2]].sort());
        await chmod(itemOf(context, ids[2]!), 0o644);
      }
      // A type the listing did not know makes it another reading too, and the result says what that costs (pm-gh1975).
      const others = await itemFilesUsedBy(() => scanStorageIntegrity(context.pmPath, new Set(ids), { ...folders, Visit: "visits" }, { schema: settings.schema }));
      expect(others.decoded).toHaveLength(3);
      expect(others.result).toMatchObject({ item_files_on_disk: 3, item_files_decoded: 3, unreadable_item_files: [{ id: ids[1] }] });
      // Without the schema the index belongs to another reading of the files, and an item no listing has is decoded.
      expect((await itemFilesUsedBy(() => scanStorageIntegrity(context.pmPath, new Set(ids), folders))).decoded).toHaveLength(3);
      expect((await itemFilesUsedBy(() => scanStorageIntegrity(context.pmPath, new Set(), folders, { schema: settings.schema }))).decoded).toHaveLength(3);
    });
  }, 60_000);

  it("are read under a schema that is resolved once", async () => {
    await withTempPmPath(async (context) => {
      const { ids } = await seed(context);
      await runSchemaAddField("points", { type: "number" }, { path: context.pmPath });
      const { schema } = await readSettings(context.pmPath);
      const text = `${(await readFile(itemOf(context, ids[0]!), "utf8")).trimEnd()}\npoints: 4\n`;
      const shared = withResolvedItemSchema({ schema });
      const warnings: string[] = [];
      expect(parseItemDocument(text, { ...shared, onWarning: (warning) => warnings.push(warning) })).toEqual(parseItemDocument(text, { schema }));
      expect(() => parseItemDocument(text.replace("points: 4", "points: many"), shared)).toThrow(/points/u);
      const strict = withResolvedItemSchema({ schema: { ...schema, unknown_field_policy: "warn" } });
      parseItemDocument(`${text}other: 1\n`, { ...strict, onWarning: (warning) => warnings.push(warning) });
      expect(warnings).toEqual(["item_unknown_schema_fields:other"]);
      const plain = {};
      expect(withResolvedItemSchema(plain)).toBe(plain);
      // A spread that replaces an input does not keep what the other one was resolved to.
      const rejecting = withResolvedItemSchema({ schema: { ...schema, unknown_field_policy: "reject" }, extensionFieldNames: ["other"] });
      expect(parseItemDocument(`${text}other: 1\n`, rejecting).metadata).toMatchObject({ other: 1 });
      expect(() => parseItemDocument(`${text}other: 1\n`, { ...rejecting, extensionFieldNames: [] })).toThrow(/unknown schema fields/u);
      expect(parseItemDocument(`${text}other: 1\n`, { ...rejecting, extensionFieldNames: [], schema }).metadata).toMatchObject({ other: 1 });
    });
  }, 60_000);
});
