/** GH-1969: several fields are registered at once or not at all, and the stored items are looked at once, as far as the index does not cover them. */
import fs, { readdir, readFile, utimes, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseItemDocument, withResolvedItemSchema } from "../../../../src/core/item/item-format.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { scanStorageIntegrity } from "../../../../src/sdk/governance/storage-integrity.js";
import { PmClient, schemaAddFields, type SchemaFieldRegistration } from "../../../../src/sdk/index.js";
import { formatSchemaAddFieldsHuman, runSchemaAddField, runSchemaAddFields } from "../../../../src/cli/commands/workspace/schema.js";
import { createTestItemId } from "../../../helpers/itemFactory.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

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

/** Run a call and name the item files whose bytes it took. */
async function itemFilesReadBy<T>(call: () => Promise<T>): Promise<{ result: T; files: string[] }> {
  const original = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<never>;
  const files: string[] = [];
  const spy = vi.spyOn(fs, "readFile").mockImplementation(((...args: unknown[]) => {
    if (String(args[0]).endsWith(".toon")) files.push(path.basename(String(args[0]), ".toon"));
    return original(...args);
  }) as typeof fs.readFile);
  try {
    return { result: await call(), files: files.sort() };
  } finally {
    spy.mockRestore();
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
  it("are none the index covers, whatever the number of fields, and every one that holds the name", async () => {
    await withTempPmPath(async (context) => {
      const { ids, client } = await seed(context);
      const quiet = await itemFilesReadBy(() => runSchemaAddFields(FIELDS, {}, { path: context.pmPath }));
      expect(quiet.files).toEqual([]);
      // The index belongs to the schema it was read under, so until the next listing each file is read, once for all fields.
      const cold = await itemFilesReadBy(() => runSchemaAddFields([{ key: "first" }, { key: "second" }], {}, { path: context.pmPath }));
      expect(cold.files).toEqual(ids);

      const held = itemOf(context, ids[0]!);
      await writeFile(held, `${(await readFile(held, "utf8")).trimEnd()}\nphase: hello\n`);
      await client.listAllComplete();
      const stranding = await itemFilesReadBy(() => runSchemaAddField("phase", { type: "number" }, { path: context.pmPath }).catch((error: unknown) => error));
      expect(stranding.files).toEqual([ids[0]]);
      expect(stranding.result).toMatchObject({ context: { code: "schema_field_unreadable_items", details: { sample: [{ id: ids[0] }] } } });
      expect((await itemFilesReadBy(() => runSchemaAddField("phase", { type: "string" }, { path: context.pmPath }))).files).toEqual([ids[0]]);

      // An edit by hand, also one that keeps size and time, takes the file out of the index.
      await client.listAllComplete();
      const edited = itemOf(context, ids[2]!);
      const { atime, mtime } = await stat(edited);
      await writeFile(edited, (await readFile(edited, "utf8")).replace("Three", "Threa"));
      await utimes(edited, atime, mtime);
      expect((await itemFilesReadBy(() => runSchemaAddField("later", {}, { path: context.pmPath }))).files).toEqual([ids[2]]);

      // A required field concerns every item, and a core name can be stored in a form the listing leaves out.
      await client.listAllComplete();
      expect((await itemFilesReadBy(() => runSchemaAddField("severity", { type: "string" }, { path: context.pmPath }))).files).toEqual(ids);
      await client.listAllComplete();
      const required = await itemFilesReadBy(() => runSchemaAddField("needed", { required: true }, { path: context.pmPath }).catch((error: unknown) => error));
      expect(required.files).toEqual(ids);
      expect(required.result).toMatchObject({ context: { code: "schema_field_unreadable_items", details: { total: 3 } } });
    });
  }, 120_000);

  it("include one in a format this pm does not know, which a listing keeps", async () => {
    await withTempPmPath(async (context) => {
      const { ids, client } = await seed(context);
      const future = itemOf(context, ids[1]!);
      await writeFile(future, `${(await readFile(future, "utf8")).replace(/^pm_format_version: .*\n/mu, "").trimEnd()}\npm_format_version: 99\n`);
      await client.listAllItemMetadataLight();
      const refused = await itemFilesReadBy(() => runSchemaAddField("later", {}, { path: context.pmPath }).catch((error: unknown) => error));
      expect(refused.files).toEqual([ids[1]]);
      expect(refused.result).toMatchObject({ context: { code: "schema_field_unchecked_items" } });
      const { schema } = await readSettings(context.pmPath);
      const scan = await itemFilesReadBy(() => scanStorageIntegrity(context.pmPath, new Set(ids), { Task: "tasks" }, { schema }));
      expect(scan.result.unreadable_item_files).toMatchObject([{ id: ids[1], reason: expect.stringContaining("format version 99") as string }]);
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
      const covered = await itemFilesReadBy(scan);
      expect(covered).toMatchObject({ files: [], result: { item_files_on_disk: 3, unreadable_item_files: [] } });
      await writeFile(itemOf(context, ids[1]!), "title: [unterminated\n");
      const damaged = await itemFilesReadBy(scan);
      expect(damaged.files).toEqual([ids[1]]);
      expect(damaged.result.unreadable_item_files).toMatchObject([{ id: ids[1], path: `tasks/${ids[1]}.toon` }]);
      // Without the schema the index belongs to another reading of the files.
      expect((await itemFilesReadBy(() => scanStorageIntegrity(context.pmPath, new Set(ids), folders))).files).toEqual(ids);
      expect((await readdir(path.join(context.pmPath, "tasks"))).length).toBe(3);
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
    });
  }, 60_000);
});
