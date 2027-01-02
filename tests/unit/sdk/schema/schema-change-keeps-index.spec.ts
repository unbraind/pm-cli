/**
 * pm-schema-change-keeps-index: a registration of fields compares how the stored items read under both schemas, and
 * hands the index of the listings over for those that read alike. It never serves a row the new schema reads otherwise.
 */
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { clearActiveExtensionHooks, setActiveExtensionHooks } from "../../../../src/core/extensions/index.js";
import * as fsUtils from "../../../../src/core/fs/fs-utils.js";
import * as itemFormat from "../../../../src/core/item/item-format.js";
import { resolveItemTypeRegistry } from "../../../../src/core/item/type-registry.js";
import { acquireLock } from "../../../../src/core/lock/lock.js";
import { clearItemMetadataEnvelopeMemo, listAllDocumentCandidatesCached, publishItemMetadataDerivedIndex, readItemMetadataDerivedIndexStateUnder, refreshItemMetadataDerivedIndex } from "../../../../src/core/store/item-metadata-cache.js";
import * as queryIndexModule from "../../../../src/core/store/item-metadata-query-index.js";
import type { ItemDocument } from "../../../../src/types/index.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { clearSettingsReadCache } from "../../../../src/core/store/settings-read-cache.js";
import { PmClient } from "../../../../src/sdk/index.js";
import { runSchemaAddField, runSchemaAddFields, type SchemaAddFieldCommandOptions } from "../../../../src/sdk/schema.js";
import { createTestItemId } from "../../../helpers/itemFactory.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

/** The documents of a listing without their places, in the order of their ids. */
type Listing = Array<{ id: string; metadata: unknown; body: unknown }>;

/** The tracker as a listing sees it under the schema stored now. */
async function readContext(pmRoot: string) {
  clearSettingsReadCache(pmRoot);
  const settings = await readSettings(pmRoot);
  return { preferredFormat: settings.item_format, typeToFolder: resolveItemTypeRegistry(settings).type_to_folder, schema: settings.schema };
}

/** List everything, from an index of any size or straight from the item files. */
async function list(pmRoot: string, source: "index" | "files" = "index"): Promise<Listing> {
  const { preferredFormat, schema, typeToFolder } = await readContext(pmRoot);
  const options = source === "index" ? { derivedIndexMinimumItems: 1 } : { forceSourceScan: true, derivedIndexMinimumItems: 1 };
  const found = await listAllDocumentCandidatesCached(pmRoot, preferredFormat, typeToFolder, [], schema, options);
  return found.map(({ body, metadata }) => ({ id: metadata.id, metadata, body })).sort((left, right) => left.id.localeCompare(right.id));
}

/** Run a call and name the items it decoded, in order and each as often as it was. */
async function decodedBy<T>(call: () => Promise<T>): Promise<{ result: T; decoded: string[] }> {
  const decoding = vi.spyOn(itemFormat, "parseItemDocument");
  try {
    const result = await call();
    return { result, decoded: decoding.mock.calls.map(([text]) => /^id: "?([\w-]+)/mu.exec(text)?.[1] ?? "?").sort() };
  } finally {
    decoding.mockRestore();
  }
}

/** The cursor of the index a listing under the stored schema may use, and the rows its database has. */
async function publishedIndex(pmRoot: string): Promise<{ cursor: string; rows: string[] } | null> {
  const context = await readContext(pmRoot);
  const state = await readItemMetadataDerivedIndexStateUnder(pmRoot, [...new Set(Object.values(context.typeToFolder))], context);
  const found = state && (await queryItemMetadataIndex({ pmRoot, expectedSourceCursor: state.source_cursor }));
  return found && { cursor: state.source_cursor, rows: found.items.map(({ id }) => id).sort() };
}

const addField = (context: TempPmContext, key: string, options: SchemaAddFieldCommandOptions = {}) => runSchemaAddField(key, options, { path: context.pmPath });
const manifestOf = (context: TempPmContext): string => path.join(context.pmPath, "runtime", "metadata-cache-manifest.json");
/** Let the index count as one of 600 items. Writers take a lock for one of that size, and only under it a published index stays published. */
async function enlarge(context: TempPmContext): Promise<void> {
  await writeFile(manifestOf(context), JSON.stringify({ ...(JSON.parse(await readFile(manifestOf(context), "utf8")) as object), entry_count: 600 }));
}
/** Register a field in a tracker with an index of that size. */
async function addFieldToLarge(context: TempPmContext, key: string, options: SchemaAddFieldCommandOptions = {}) {
  await enlarge(context);
  return addField(context, key, options);
}
const fileOf = (context: TempPmContext, id: string): string => path.join(context.pmPath, "tasks", `${id}.toon`);
/** Change an item file as an editor or a checkout does, which puts another file in its place. The index tells that from the folder. */
async function edit(context: TempPmContext, id: string, change: (text: string) => string): Promise<void> {
  const text = change(await readFile(fileOf(context, id), "utf8"));
  await writeFile(`${fileOf(context, id)}.new`, text);
  await rename(`${fileOf(context, id)}.new`, fileOf(context, id));
}
const append = (context: TempPmContext, id: string, line: string): Promise<void> => edit(context, id, (text) => `${text.trimEnd()}\n${line}\n`);

/** Four items and an index of them. */
async function seed(context: TempPmContext): Promise<string[]> {
  const ids = ["One", "Two", "Three", "Four"].map((title) => createTestItemId(context, { title })).sort();
  await list(context.pmPath);
  return ids;
}

const { _testOnly: queryIndex, carryItemMetadataQueryIndex, queryItemMetadataIndex } = queryIndexModule;

describe("the index of the listings after a registration", () => {
  it("serves the next listing and the next registration when no item is concerned", async () => {
    await withTempPmPath(async (context) => {
      const ids = await seed(context);
      const before = (await publishedIndex(context.pmPath))!;
      expect(before.rows).toEqual(ids);
      expect((await decodedBy(() => addFieldToLarge(context, "team", { type: "string" }))).decoded).toEqual([]);
      expect(await publishedIndex(context.pmPath)).toEqual(before);
      // A change of the description alone reads no item at all, and a list of fields is one change.
      expect((await decodedBy(() => addFieldToLarge(context, "team", { type: "string", description: "Who owns it" }))).decoded).toEqual([]);
      await enlarge(context);
      expect((await decodedBy(() => runSchemaAddFields([{ key: "points", type: "number" }, { key: "phase" }], {}, { path: context.pmPath }))).decoded).toEqual([]);
      // Another process starts without what this one remembers.
      clearItemMetadataEnvelopeMemo();
      const listing = await decodedBy(() => list(context.pmPath));
      expect(listing.decoded).toEqual([]);
      expect(await publishedIndex(context.pmPath)).toEqual(before);
      expect(listing.result).toEqual(await list(context.pmPath, "files"));
    });
  }, 60_000);

  it("keeps its rows in a small tracker, where the next listing looks at each file and decodes none", async () => {
    await withTempPmPath(async (context) => {
      const ids = await seed(context);
      for (const options of [{ type: "string" }, { type: "string", description: "Who owns it" }]) {
        expect((await decodedBy(() => addField(context, "team", options))).decoded).toEqual([]);
        expect(await publishedIndex(context.pmPath)).toBeNull();
        const listing = await decodedBy(() => list(context.pmPath));
        expect(listing.decoded).toEqual([]);
        expect(listing.result).toEqual(await list(context.pmPath, "files"));
        expect(await publishedIndex(context.pmPath)).toMatchObject({ rows: ids });
      }
    });
  }, 60_000);

  it.each(["small", "large"])("serves no row that is older than a write which overlaps the registration, in a %s tracker", async (size) => {
    await withTempPmPath(async (context) => {
      const ids = await seed(context);
      await addField(context, "team");
      await list(context.pmPath);
      const before = await readContext(context.pmPath);
      const { cursor } = (await publishedIndex(context.pmPath))!;
      const documents = (await list(context.pmPath)) as ItemDocument[];
      const store = (at: number): Promise<void> => edit(context, ids[at]!, (text) => text.replace(/^title: .*$/mu, `title: Written ${String(at)}`));
      const publish = (at: number): Promise<string[]> => {
        const { body, metadata } = documents[at]!;
        return publishItemMetadataDerivedIndex({ pmRoot: context.pmPath, ...before, itemPath: fileOf(context, ids[at]!), document: { body, metadata: { ...metadata, title: `Written ${String(at)}` } } }, cursor);
      };
      // Two writers began with the same index. The one that publishes first saw the folder with the item of the other.
      await store(0);
      await store(1);
      await publish(1);
      await (size === "large" ? addFieldToLarge : addField)(context, "team", { description: "Who owns it" });
      expect((await publishedIndex(context.pmPath)) !== null).toBe(size === "large");
      await publish(0);
      expect(await publishedIndex(context.pmPath)).toBeNull();
      expect(await list(context.pmPath)).toEqual(await list(context.pmPath, "files"));
    });
  }, 60_000);

  it("is withdrawn by a program that changes a file in place and refreshes the index under the earlier schema", async () => {
    await withTempPmPath(async (context) => {
      const ids = await seed(context);
      await addField(context, "team");
      const [document] = (await list(context.pmPath)) as ItemDocument[];
      const before = await readContext(context.pmPath);
      await addFieldToLarge(context, "team", { description: "Who owns it" });
      expect(await publishedIndex(context.pmPath)).toMatchObject({ rows: ids });
      // No other file takes the place of this one, so the folder looks as it did.
      const text = (await readFile(fileOf(context, ids[0]!), "utf8")).replace(/^title: .*$/mu, "title: Written in place");
      await writeFile(fileOf(context, ids[0]!), text);
      expect(await refreshItemMetadataDerivedIndex({ pmRoot: context.pmPath, ...before, itemPath: fileOf(context, ids[0]!), document: { ...document!, metadata: { ...document!.metadata, title: "Written in place" } } })).toEqual([]);
      expect(await publishedIndex(context.pmPath)).toBeNull();
      expect(await list(context.pmPath)).toEqual(await list(context.pmPath, "files"));
    });
  }, 60_000);

  it("stays withdrawn when a write withdraws it during the registration", async () => {
    await withTempPmPath(async (context) => {
      await seed(context);
      const handing = vi.spyOn(queryIndexModule, "carryItemMetadataQueryIndex").mockImplementation(async () => rm(manifestOf(context)));
      try {
        await addFieldToLarge(context, "team");
        expect(handing).toHaveBeenCalledOnce();
      } finally {
        handing.mockRestore();
      }
      await expect(readFile(manifestOf(context))).rejects.toMatchObject({ code: "ENOENT" });
      expect((await decodedBy(() => list(context.pmPath))).decoded).toEqual([]);
      expect(await list(context.pmPath)).toEqual(await list(context.pmPath, "files"));
    });
  }, 60_000);

  it("takes the writes published onto it along, and later writes are published onto it", async () => {
    await withTempPmPath(async (context) => {
      const ids = await seed(context);
      const client = new PmClient({ pmRoot: context.pmPath, noExtensions: true });
      await client.update(ids[1]!, { title: "Written after the index" });
      // A row of a write names no bytes, so the registration looks at the file, and keeps it only with a listing in between.
      expect((await decodedBy(() => addField(context, "team"))).decoded).toEqual([ids[1]]);
      expect((await decodedBy(() => list(context.pmPath))).decoded).toEqual([ids[1]]);
      // A change that reads no item keeps every row, this one too.
      await client.update(ids[2]!, { title: "Written again" });
      await addFieldToLarge(context, "team", { description: "again" });
      const published = await publishedIndex(context.pmPath);
      expect(published?.rows).toEqual(ids);
      expect((await decodedBy(() => list(context.pmPath))).decoded).toEqual([]);
      await client.update(ids[3]!, { title: "Written under the new schema" });
      expect((await publishedIndex(context.pmPath))?.cursor).not.toBe(published?.cursor);
      expect(await list(context.pmPath)).toEqual(await list(context.pmPath, "files"));
    });
  }, 60_000);

  it("drops what the new schema reads otherwise, and the next listing decodes just that", async () => {
    await withTempPmPath(async (context) => {
      const ids = await seed(context);
      // The text of one item has the value the field will take, one names the field in its title, and one holds an escape.
      await append(context, ids[0]!, 'phase: "7"');
      await append(context, ids[1]!, 'remark: "phase"');
      await append(context, ids[2]!, 'note_text: "a\\u0001b"');
      await list(context.pmPath);
      const registration = await decodedBy(() => addField(context, "phase", { type: "string_array" }));
      // Each of them is read under both schemas; only the first reads otherwise.
      expect(new Set(registration.decoded)).toEqual(new Set(ids.slice(0, 3)));
      expect(await publishedIndex(context.pmPath)).toBeNull();
      const listing = await decodedBy(() => list(context.pmPath));
      expect(listing.decoded).toEqual([ids[0]]);
      expect(listing.result).toEqual(await list(context.pmPath, "files"));
      expect(await publishedIndex(context.pmPath)).toMatchObject({ rows: ids });
    });
  }, 60_000);

  it("is built again when every item is concerned, when something else changed meanwhile, or when it cannot be handed over", async () => {
    await withTempPmPath(async (context) => {
      const ids = await seed(context);
      for (const id of ids) await append(context, id, "needed: yes");
      await list(context.pmPath);
      await addField(context, "needed", { type: "string", required: true });
      expect((await decodedBy(() => list(context.pmPath))).decoded).toEqual(ids);

      // Another writer adds a status between the registration and the hand-over.
      const statuses = path.join(context.pmPath, "schema", "statuses.json");
      setActiveExtensionHooks({
        beforeCommand: [], afterCommand: [], onRead: [], onIndex: [],
        onWrite: [{ layer: "project", name: "meanwhile", run: async () => writeFile(statuses, JSON.stringify({ statuses: [{ id: "parked", roles: ["active"] }] })) }],
      } as never);
      try {
        await addField(context, "team");
      } finally {
        clearActiveExtensionHooks();
      }
      expect((await decodedBy(() => list(context.pmPath))).decoded).toEqual(ids);
      // The same when the schema cannot be read any more.
      const readable = await readFile(statuses, "utf8");
      setActiveExtensionHooks({ beforeCommand: [], afterCommand: [], onRead: [], onIndex: [], onWrite: [{ layer: "project", name: "damage", run: async () => writeFile(statuses, "{ broken") }] } as never);
      try {
        await expect(addField(context, "squad")).resolves.toMatchObject({ registered: true });
      } finally {
        clearActiveExtensionHooks();
      }
      await writeFile(statuses, readable);
      expect(await list(context.pmPath)).toEqual(await list(context.pmPath, "files"));

      // A hand-over that fails leaves the registration as it is.
      const original = fsUtils.writeFileAtomic;
      const refused: string[] = [];
      const writing = vi.spyOn(fsUtils, "writeFileAtomic").mockImplementation(async (target, ...rest) => {
        if (!path.basename(target).startsWith("metadata-cache")) return original(target, ...rest);
        refused.push(path.basename(target));
        throw new Error("no space left");
      });
      try {
        await expect(addField(context, "phase")).resolves.toMatchObject({ registered: true });
      } finally {
        writing.mockRestore();
      }
      expect(refused).toEqual(["metadata-cache.json"]);
      expect(await list(context.pmPath)).toEqual(await list(context.pmPath, "files"));
    });
  }, 60_000);

  it("is not made whole by a write that belongs to an earlier index of the same schema", async () => {
    await withTempPmPath(async (context) => {
      const ids = await seed(context);
      await addField(context, "phase", { type: "string" });
      await append(context, ids[0]!, 'phase: "7"');
      await list(context.pmPath);
      // The item with a value drops out of the index, and the schema is the one before again.
      await addField(context, "phase", { type: "string_array" });
      await addField(context, "phase", { type: "string" });
      await new PmClient({ pmRoot: context.pmPath, noExtensions: true }).update(ids[1]!, { title: "Written onto it" });
      const listing = await list(context.pmPath);
      expect(listing.map(({ id }) => id)).toEqual(ids);
      expect(listing).toEqual(await list(context.pmPath, "files"));
    });
  }, 60_000);

  it("gives way to one that a listing built for the new schema meanwhile", async () => {
    await withTempPmPath(async (context) => {
      const ids = await seed(context);
      let built: { cursor: string } | null = null;
      setActiveExtensionHooks({
        beforeCommand: [], afterCommand: [], onRead: [], onIndex: [],
        onWrite: [{ layer: "project", name: "reader", run: async () => {
          await list(context.pmPath);
          built = await publishedIndex(context.pmPath);
        } }],
      } as never);
      try {
        await addField(context, "team");
      } finally {
        clearActiveExtensionHooks();
      }
      expect(built).toMatchObject({ rows: ids });
      expect(await publishedIndex(context.pmPath)).toEqual(built);
      expect((await decodedBy(() => list(context.pmPath))).decoded).toEqual([]);
    });
  }, 60_000);

  it("takes along what there is of it", async () => {
    await withTempPmPath(async (context) => {
      const ids = ["One", "Two"].map((title) => createTestItemId(context, { title })).sort();
      const { preferredFormat, schema, typeToFolder } = await readContext(context.pmPath);
      const light = { includeBody: false, includeCollections: false, derivedIndexMinimumItems: 1 };
      // Nothing was listed yet, so there is no index, and a description changes nothing about a file.
      await rm(path.join(context.pmPath, "runtime"), { recursive: true, force: true });
      await addField(context, "team");
      await addField(context, "team", { description: "Who owns it" });
      expect((await decodedBy(() => list(context.pmPath))).decoded).toEqual(ids);
      // A listing without bodies and collections keeps only the rows, and the same field again changes no schema.
      await rm(path.join(context.pmPath, "runtime"), { recursive: true, force: true });
      clearItemMetadataEnvelopeMemo();
      const before = await readContext(context.pmPath);
      await listAllDocumentCandidatesCached(context.pmPath, preferredFormat, typeToFolder, [], before.schema, light);
      await addField(context, "team", { description: "Who owns it" });
      await addField(context, "points", { type: "number" });
      const after = await readContext(context.pmPath);
      expect(after.schema).not.toEqual(schema);
      expect((await decodedBy(() => listAllDocumentCandidatesCached(context.pmPath, preferredFormat, typeToFolder, [], after.schema, light))).decoded).toEqual([]);
      // Bodies that another listing kept go along as well, and count as of another generation still.
      await list(context.pmPath);
      const bodies = path.join(context.pmPath, "runtime", "metadata-cache-bodies.json");
      await writeFile(bodies, JSON.stringify({ ...(JSON.parse(await readFile(bodies, "utf8")) as object), source_cursor: "another" }));
      await addFieldToLarge(context, "remark");
      expect(JSON.parse(await readFile(bodies, "utf8"))).not.toMatchObject({ source_cursor: (await publishedIndex(context.pmPath))?.cursor });
      expect((await decodedBy(() => list(context.pmPath))).decoded).toEqual([]);
      // Without the manifest the index is not published, before and after.
      await rm(manifestOf(context));
      await addField(context, "phase");
      await expect(readFile(manifestOf(context))).rejects.toMatchObject({ code: "ENOENT" });
      expect((await decodedBy(() => list(context.pmPath))).decoded).toEqual([]);
      expect(await publishedIndex(context.pmPath)).toMatchObject({ rows: ids });
    });
  }, 60_000);

  it("renames only the database that belongs to it", async () => {
    await withTempPmPath(async (context) => {
      const ids = await seed(context);
      const { cursor } = (await publishedIndex(context.pmPath))!;
      const database = path.join(context.pmPath, "runtime", "metadata-query-index.sqlite");
      const stored = await readFile(database);
      await carryItemMetadataQueryIndex({ pmRoot: context.pmPath, from: "another schema", to: "new", sourceCursor: cursor });
      await carryItemMetadataQueryIndex({ pmRoot: context.pmPath, from: "another schema", to: "new", sourceCursor: "another cursor" });
      const restore = queryIndex.setDatabaseSync(null);
      try {
        await carryItemMetadataQueryIndex({ pmRoot: context.pmPath, from: "another schema", to: "new", sourceCursor: cursor });
      } finally {
        restore();
      }
      expect(await readFile(database)).toEqual(stored);
      expect(await publishedIndex(context.pmPath)).toMatchObject({ rows: ids });
    });
  });

  it("waits for a writer of the index, and a registration does not fail for it", async () => {
    await withTempPmPath(async (context) => {
      await seed(context);
      await enlarge(context);
      const release = await acquireLock(context.pmPath, "metadata-derived-index", 30, "another writer", false, false, 0);
      try {
        await expect(addField(context, "team")).resolves.toMatchObject({ registered: true });
      } finally {
        await release();
      }
      expect(await list(context.pmPath)).toEqual(await list(context.pmPath, "files"));
    });
  }, 60_000);

  it("agrees with the item files after any order of registrations, writes and edits by hand", async () => {
    // A fixed sequence of numbers, so that a failure can be repeated.
    let state = 20_270_102;
    const pick = (limit: number): number => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff;
      return Math.floor((state / 0x8000_0000) * limit);
    };
    const keys = ["alpha", "beta", "gamma", "delta"];
    const types = ["string", "number", "boolean", "string_array"];
    const values = ['"7"', "7", "true", "text"];
    for (let round = 0; round < 3; round += 1) {
      await withTempPmPath(async (context) => {
        const ids = await seed(context);
        const client = new PmClient({ pmRoot: context.pmPath, noExtensions: true });
        for (let step = 0; step < 14; step += 1) {
          const [id, key] = [ids[pick(ids.length)]!, keys[pick(keys.length)]!];
          const action = pick(4);
          if (action === 0) await client.update(id, { title: `Step ${String(step)}` }).catch(() => undefined);
          else if (action === 1) {
            const value = values[pick(values.length)]!;
            await edit(context, id, (text) => `${text.split("\n").filter((line) => !line.startsWith(`${key}:`)).join("\n").trimEnd()}\n${key}: ${value}\n`);
          } else {
            // A value the type cannot hold refuses the registration, which then changes nothing.
            if (pick(2) === 0) await enlarge(context).catch(() => undefined);
            await addField(context, key, { type: types[pick(types.length)]!, commands: ["create"] }).catch(() => undefined);
          }
          if (pick(2) === 0) clearItemMetadataEnvelopeMemo();
          if (pick(3) > 0) {
            const indexed = await list(context.pmPath);
            expect(indexed, `round ${String(round)} step ${String(step)}`).toEqual(await list(context.pmPath, "files"));
          }
        }
      });
    }
  }, 120_000);
});
