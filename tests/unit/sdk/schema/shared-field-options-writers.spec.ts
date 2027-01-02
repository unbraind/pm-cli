/**
 * pm-custom-fields-one-option: two custom fields that take the same option of a command both store one value. Every
 * writer of the registry refuses a new pair, and validate names one that is stored.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { inlineFieldDefinitions, readSettings } from "../../../../src/core/store/settings.js";
import { createExtensionCommandSdk } from "../../../../src/sdk/extension-command-context.js";
import { PmClient } from "../../../../src/sdk/index.js";
import { scanSharedFieldOptions } from "../../../../src/sdk/schema/shared-field-options.js";
import type { PmSettings } from "../../../../src/types/index.js";
import { writeTestExtension } from "../../../helpers/extensions.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

type InlineField = PmSettings["schema"]["fields"][number];

const refusal = { context: { code: "schema_field_shared_option" } };
const fieldsFile = (pmPath: string): string => path.join(pmPath, "schema", "fields.json");
const clientOf = (pmPath: string): PmClient => new PmClient({ pmRoot: pmPath, noExtensions: true });

async function store(pmPath: string, ...fields: object[]): Promise<void> {
  await mkdir(path.dirname(fieldsFile(pmPath)), { recursive: true });
  await writeFile(fieldsFile(pmPath), JSON.stringify({ fields: fields.map((field) => ({ type: "string", commands: ["create", "update"], ...field })) }));
}

async function storedKeys(pmPath: string): Promise<string[]> {
  return (JSON.parse(await readFile(fieldsFile(pmPath), "utf8")) as { fields: Array<{ key: string }> }).fields.map(({ key }) => key).sort();
}

describe("writers of custom fields that one option would reach", () => {
  it("refuse a profile with such a pair, also beside a stored field, in the preview and in the run", async () => {
    const withProfiles = (stored: object[], body: (client: PmClient, pmPath: string) => Promise<void>): Promise<void> => withTempPmPath(async ({ pmPath }) => {
      await writeTestExtension({
        root: path.join(pmPath, "extensions", "pairs"),
        name: "pairs",
        manifestOverrides: { capabilities: ["schema"] },
        entrySource: `export default { activate(api) {
          api.registerProfile({ name: "pair", title: "Pair", summary: "Holds a pair.", fields: [{ key: "cost_2" }, { key: "cost2" }] });
          api.registerProfile({ name: "single", title: "Single", summary: "Holds one field.", fields: [{ key: "cost2" }, { key: "apart" }] });
        } };`,
      });
      await store(pmPath, ...stored);
      await body(new PmClient({ pmRoot: pmPath }), pmPath);
    });
    await withProfiles([{ key: "cost_2" }], async (client, pmPath) => {
      for (const name of ["pair", "single"]) {
        for (const dryRun of [true, false]) await expect(client.profileApply(name, { dryRun }), `${name} ${String(dryRun)}`).rejects.toMatchObject(refusal);
      }
      expect(await storedKeys(pmPath)).toEqual(["cost_2"]);
    });
    // On commands of its own the stored field meets neither of them.
    await withProfiles([{ key: "cost_2", commands: ["list"] }], async (client) => {
      await expect(client.profileApply("single", {})).resolves.toMatchObject({ changed: true });
    });
    // An entry of the file that the registry drops leaves the one of the settings in force, whose alias the profile takes too.
    await withProfiles([{ key: "apart", value_schema: null }], async (_client, pmPath) => {
      const settingsPath = path.join(pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsPath, "utf8")) as { schema?: object };
      await writeFile(settingsPath, JSON.stringify({ ...settings, schema: { ...settings.schema, fields: [{ key: "apart", type: "string", commands: ["create"], cli_aliases: ["cost2"] }] } }));
      await expect(new PmClient({ pmRoot: pmPath }).profileApply("single", { dryRun: true })).rejects.toMatchObject(refusal);
    });
    // A stored pair does not stop a profile that changes nothing about it.
    await withProfiles([{ key: "left", cli_aliases: ["both"] }, { key: "right", cli_aliases: ["both"] }], async (client, pmPath) => {
      await expect(client.profileApply("single", {})).resolves.toMatchObject({ changed: true });
      expect(await storedKeys(pmPath)).toEqual(["apart", "cost2", "left", "right"]);
    });
  }, 60_000);

  it("refuse a rename onto the option of another field, and let a stored pair be renamed apart", async () => {
    const rename = (stored: object[], from: string, to: string, body: (run: (options: { dryRun?: boolean }) => Promise<unknown>, pmPath: string) => Promise<void>): Promise<void> => withTempPmPath(async ({ pmPath }) => {
      await store(pmPath, ...stored);
      await body((options) => clientOf(pmPath).schemaRenameField(from, to, options), pmPath);
    });
    for (const [stored, from, to] of [
      [[{ key: "cost_2" }, { key: "price" }], "price", "cost2"],
      [[{ key: "left" }, { key: "right", cli_aliases: ["spare"] }], "left", "spare"],
      // The file names the field twice, and only the entry that is moved goes.
      [[{ key: "cost_2" }, { key: "cost-2" }], "cost_2", "cost2"],
    ] as Array<[object[], string, string]>) {
      await rename(stored, from, to, async (run, pmPath) => {
        for (const options of [{ dryRun: true }, {}]) await expect(run(options), `${to} ${JSON.stringify(options)}`).rejects.toMatchObject(refusal);
        expect(await storedKeys(pmPath)).toContain(from);
      });
    }
    // A field of the settings is none a migration moves, which it says itself once it runs.
    await rename([{ key: "cost_2" }], "declared", "cost2", async (run, pmPath) => {
      const settingsPath = path.join(pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsPath, "utf8")) as { schema?: object };
      await writeFile(settingsPath, JSON.stringify({ ...settings, schema: { ...settings.schema, fields: [{ key: "declared", type: "string", commands: ["create"] }] } }));
      await expect(run({})).rejects.toThrow('Schema migration source "declared"');
    });
    // One of the settings that the file hides counts again once the one of the file has gone.
    await rename([{ key: "cost_2" }, { key: "price" }], "cost_2", "cost2", async (run, pmPath) => {
      const settingsPath = path.join(pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsPath, "utf8")) as { schema?: object };
      await writeFile(settingsPath, JSON.stringify({ ...settings, schema: { ...settings.schema, fields: [{ key: "cost_2", type: "string", commands: ["create"] }] } }));
      for (const options of [{ dryRun: true }, {}]) await expect(run(options)).rejects.toMatchObject(refusal);
      expect(await storedKeys(pmPath)).toEqual(["cost_2", "price"]);
      // Settings a program made itself have no file behind them, so they hide nothing.
      const read = await readSettings(pmPath);
      expect(inlineFieldDefinitions(read).map(({ key }) => key)).toEqual(["cost_2"]);
      expect(inlineFieldDefinitions(structuredClone(read)).map(({ key }) => key).sort()).toEqual(["cost_2", "price"]);
    });
    // The same pair that was there before, which now has the hidden definition in it, is no new one.
    await rename([{ key: "cost_2" }, { key: "cost2" }], "cost_2", "price", async (run, pmPath) => {
      const settingsPath = path.join(pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsPath, "utf8")) as { schema?: object };
      await writeFile(settingsPath, JSON.stringify({ ...settings, schema: { ...settings.schema, fields: [{ key: "cost_2", type: "string", commands: ["create", "update"] }] } }));
      await expect(run({ dryRun: true })).resolves.toMatchObject({ action: "rename-field", applied: false });
    });
    await rename([{ key: "cost_2" }, { key: "cost2" }], "cost2", "price", async (run, pmPath) => {
      await run({});
      expect(await storedKeys(pmPath)).toEqual(["cost_2", "price"]);
    });
    // An alias both had before is no new one, whatever one of them is called.
    await rename([{ key: "left", cli_aliases: ["both"] }, { key: "right", cli_aliases: ["both"] }], "right", "other", async (run, pmPath) => {
      await run({});
      expect(await storedKeys(pmPath)).toEqual(["left", "other"]);
    });
  }, 60_000);

  it("refuse settings that bring such a pair, and leave a stored one alone", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const sdk = createExtensionCommandSdk(pmPath, clientOf(pmPath));
      let attempt = 0;
      const write = (change: (fields: InlineField[]) => InlineField[], dryRun = false) => sdk.mutateWorkspaceSettings({
        operationId: `write-${String(attempt += 1)}`,
        dryRun,
        mutate: (current) => ({ ...current, schema: { ...current.schema, fields: change(current.schema.fields) } }),
      });
      const field = (key: string, extra: object = {}): InlineField => ({ key, type: "string", commands: ["create"], ...extra }) as InlineField;
      await store(pmPath, { key: "cost_2" });
      for (const dryRun of [true, false]) await expect(write((fields) => [...fields, field("cost2")], dryRun)).rejects.toMatchObject(refusal);
      await expect(write((fields) => [...fields, field("left", { cli_aliases: ["both"] }), field("right", { cli_aliases: ["both"] })])).rejects.toMatchObject(refusal);
      await expect(write((fields) => [...fields, field("left", { cli_aliases: ["both"] })])).resolves.toMatchObject({ changed: true });
      // The pair is in the file now, so another change of the settings passes.
      await store(pmPath, { key: "cost_2" }, { key: "cost2" });
      await expect(write((fields) => [...fields, field("apart")])).resolves.toMatchObject({ changed: true });
      // A definition the registry drops hides the one before it, so the pair is there only once another fields file is named.
      await store(pmPath, { key: "cost_3", metadata_key: "tags", type: "number" });
      await expect(write((fields) => [...fields, field("cost_3"), field("cost3")])).resolves.toMatchObject({ changed: true });
      await writeFile(path.join(pmPath, "schema", "other-fields.json"), JSON.stringify({ fields: [] }));
      await expect(sdk.mutateWorkspaceSettings({
        operationId: "another-file",
        mutate: (current) => ({ ...current, schema: { ...current.schema, files: { ...current.schema.files, fields: "schema/other-fields.json" } } }),
      })).rejects.toMatchObject(refusal);
      // A file with a syntax error reads as one without fields, so a new pair is still known as one.
      await writeFile(fieldsFile(pmPath), "{ broken");
      await expect(write((fields) => [...fields, field("more")])).resolves.toMatchObject({ changed: true });
      await expect(write((fields) => [...fields, field("more_1"), field("more1")])).rejects.toMatchObject(refusal);
      // Where the schema could not be read at all, nothing says which pair is new. The repair passes, and validate names the pair.
      await rm(fieldsFile(pmPath));
      await mkdir(fieldsFile(pmPath));
      await expect(sdk.mutateWorkspaceSettings({
        operationId: "repair",
        mutate: (current) => ({ ...current, schema: { ...current.schema, fields: [...current.schema.fields, field("more_1"), field("more1")], files: { ...current.schema.files, fields: "schema/other-fields.json" } } }),
      })).resolves.toMatchObject({ changed: true });
      const { checks } = await clientOf(pmPath).validate({ checkMetadata: true });
      expect(checks.find(({ name }) => name === "metadata")!.details).toMatchObject({ schema_field_shared_options: expect.arrayContaining([{ fields: ["more_1", "more1"], command: "create", option: "more1" }]) });
    });
  }, 60_000);
});

describe("validate", () => {
  it("names each stored pair with the command and the option", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = clientOf(pmPath);
      const metadata = async (): Promise<{ details: Record<string, unknown>; warnings: string[] }> => {
        const result = await client.validate({ checkMetadata: true });
        return { details: result.checks.find((check) => check.name === "metadata")!.details as Record<string, unknown>, warnings: result.warnings };
      };
      await store(pmPath, { key: "cost_2" }, { key: "apart" });
      const clean = await metadata();
      expect(clean.details).not.toHaveProperty("schema_field_shared_option_count");
      expect(clean.warnings.join()).not.toContain("shared_option");
      await store(pmPath, { key: "cost_2" }, { key: "cost2" }, { key: "list_only", cli_flag: "cost2", commands: ["list"] });
      const found = await metadata();
      expect(found.warnings).toContain("validate_schema_field_shared_option:2");
      expect(found.details).toMatchObject({
        schema_field_shared_option_count: 2,
        schema_field_shared_options: [{ fields: ["cost_2", "cost2"], command: "create", option: "cost2" }, { fields: ["cost_2", "cost2"], command: "update", option: "cost2" }],
        schema_field_shared_options_truncated: false,
        schema_field_shared_option_fix_hint: expect.stringContaining("pm schema rename-field"),
      });
    });
    const pair = { fields: [{ key: "cost_2", commands: ["create", "update"] }, { key: "cost2", commands: ["create", "update"] }] } as never;
    expect(scanSharedFieldOptions(pair, 1).details).toMatchObject({ schema_field_shared_option_count: 2, schema_field_shared_options: [{ command: "create" }], schema_field_shared_options_truncated: true });
  }, 60_000);
});
