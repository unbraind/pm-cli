/** A read that names only the tracker reaches the items of every type it declares (GH-1905). */
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PmClient, listAllDocumentCandidatesCached, listAllItemMetadata, listAllItemMetadataLight, locateItem, migrateItemFilesToFormat } from "../../../../src/sdk/index.js";
import { parseItemDocument, serializeItemDocument } from "../../../../src/core/item/item-format.js";
import { listAllItemMetadataWithBody } from "../../../../src/core/store/item-store.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { resolveTrackerReadScope } from "../../../../src/core/store/tracker-read-scope.js";
import { runSchemaAddType } from "../../../../src/sdk/schema.js";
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
});
