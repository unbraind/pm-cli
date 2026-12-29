import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serializeItemDocument } from "../../../../src/core/item/item-format.js";
import {
  DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS,
  listAllDocumentCandidatesCached,
  publishItemMetadataDerivedIndex,
  readItemMetadataDerivedIndexState,
} from "../../../../src/core/store/item-metadata-cache.js";
import type { ItemDocument } from "../../../../src/types/index.js";
import { runReindex } from "../../../../src/sdk/governance/reindex.js";
import { runList } from "../../../../src/sdk/query/list.js";
import { withTempDir } from "../../../helpers/temp.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const TYPES = { Task: "tasks", Chore: "chores" };
const NOW = "2026-12-29T00:00:00.000Z";
const OMITTED = "item_list_item_read_failed:tasks/pm-c.toon";

function document(id: string, title = id): ItemDocument {
  return { metadata: { id, title, description: "", type: "Task", status: "open", priority: 2, tags: [], created_at: NOW, updated_at: NOW }, body: "" };
}

/** Store an item, and return its path. */
async function store(root: string, item: ItemDocument): Promise<string> {
  const file = path.join(root, "tasks", `${item.metadata.id}.toon`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, serializeItemDocument(item, { format: "toon" }));
  return file;
}

/** List a tracker as a large one, which an index serves, with what the list warned about. */
async function list(root: string): Promise<{ titles: string[]; warnings: string[] }> {
  const warnings: string[] = [];
  const rows = await listAllDocumentCandidatesCached(root, "toon", TYPES, warnings, undefined, { derivedIndexMinimumItems: 1 });
  return { titles: rows.map(({ metadata }) => metadata.title).sort(), warnings };
}

afterEach(() => vi.restoreAllMocks());

describe("the metadata cache of a tracker with an item no one can read (pm-hz2o6h)", () => {
  it("says so in every list, also after another item changed, until the item can be read", async () => {
    await withTempDir("pm-cache-omissions-", async (root) => {
      for (const id of ["pm-a", "pm-b", "pm-c"]) await store(root, document(id));
      expect(await list(root)).toEqual({ titles: ["pm-a", "pm-b", "pm-c"], warnings: [] });
      expect((await readItemMetadataDerivedIndexState(root))?.entry_count).toBe(3);

      await fs.rm(path.join(root, "tasks", "pm-c.toon"));
      await fs.writeFile(path.join(root, "tasks", "pm-c.toon"), Buffer.from([0xff]));
      const partial = { titles: ["pm-a", "pm-b"], warnings: [OMITTED] };
      for (let read = 0; read < 3; read += 1) expect(await list(root), `read ${read}`).toEqual(partial);
      // No index vouches for the rest, so a write to another item cannot publish onto one either.
      expect(await readItemMetadataDerivedIndexState(root)).toBeNull();
      const changed = document("pm-a", "A changed");
      const itemPath = await store(root, changed);
      await publishItemMetadataDerivedIndex({ pmRoot: root, preferredFormat: "toon", typeToFolder: TYPES, schema: undefined, itemPath, document: changed });
      expect(await list(root)).toEqual({ titles: ["A changed", "pm-b"], warnings: [OMITTED] });

      await store(root, document("pm-c"));
      expect(await list(root)).toEqual({ titles: ["A changed", "pm-b", "pm-c"], warnings: [] });
      expect((await readItemMetadataDerivedIndexState(root))?.entry_count).toBe(3);
    });
  });

  it("says so beside an index another read published meanwhile", async () => {
    await withTempDir("pm-cache-omissions-", async (root) => {
      for (const id of ["pm-a", "pm-c"]) await store(root, document(id));
      // The read of one item fails once. When this read stores what it parsed, another one publishes the whole tracker.
      const readFile = fs.readFile.bind(fs);
      const reads = vi.spyOn(fs, "readFile").mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
        if (path.basename(String(args[0])) !== "pm-c.toon") return readFile(...args);
        reads.mockRestore();
        throw Object.assign(new Error("busy"), { code: "EIO" });
      }) as typeof fs.readFile);
      const mkdir = fs.mkdir.bind(fs);
      let whole: Awaited<ReturnType<typeof list>> | undefined;
      const stores = vi.spyOn(fs, "mkdir").mockImplementation((async (...args: Parameters<typeof fs.mkdir>) => {
        stores.mockRestore();
        whole = await list(root);
        return mkdir(...args);
      }) as typeof fs.mkdir);
      expect(await list(root)).toEqual({ titles: ["pm-a"], warnings: [OMITTED] });
      expect(whole).toEqual({ titles: ["pm-a", "pm-c"], warnings: [] });
      expect(await list(root)).toEqual({ titles: ["pm-a", "pm-c"], warnings: [] });
    });
  });

  it("sees a file edited in place after a reindex, as the documentation says", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const ids = Array.from({ length: DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS }, (_, index) => `pm-t${index}`);
      await Promise.all(ids.map((id) => store(pmPath, document(id))));
      const read = async () => runList(undefined, { status: "all", ids: "pm-t7", strictRead: true }, { path: pmPath });
      expect((await read()).items[0]).toMatchObject({ title: "pm-t7" });
      // The file is the same one, so its folder does not change.
      await fs.writeFile(path.join(pmPath, "tasks", "pm-t7.toon"), serializeItemDocument(document("pm-t7", "Edited"), { format: "toon" }));
      expect((await read()).items[0]).toMatchObject({ title: "pm-t7" });
      await runReindex({}, { path: pmPath });
      expect((await read()).items[0]).toMatchObject({ title: "Edited" });
      await fs.writeFile(path.join(pmPath, "tasks", "pm-t7.toon"), Buffer.from([0xff]));
      await runReindex({}, { path: pmPath });
      await expect(read()).rejects.toMatchObject({ context: { code: "list_source_incomplete" } });
    });
  });

  it("says so for a folder it cannot list", async () => {
    await withTempDir("pm-cache-omissions-", async (root) => {
      await store(root, document("pm-a"));
      await fs.mkdir(path.join(root, "chores"));
      const readdir = fs.readdir.bind(fs);
      const spy = vi.spyOn(fs, "readdir").mockImplementation((async (...args: Parameters<typeof fs.readdir>) => {
        if (path.basename(String(args[0])) === "chores") throw Object.assign(new Error("denied"), { code: "EACCES" });
        return readdir(...args);
      }) as unknown as typeof fs.readdir);
      const partial = { titles: ["pm-a"], warnings: ["item_list_directory_read_failed:chores"] };
      expect([await list(root), await list(root)]).toEqual([partial, partial]);
      spy.mockRestore();
      expect((await list(root)).warnings).toEqual([]);
    });
  });

  it("reads the item files when a change file is no use and cannot be removed", async () => {
    await withTempDir("pm-cache-omissions-", async (root) => {
      await store(root, document("pm-a"));
      const changed = document("pm-b");
      await store(root, changed);
      await list(root);
      const itemPath = await store(root, document("pm-b", "B changed"));
      await publishItemMetadataDerivedIndex({ pmRoot: root, preferredFormat: "toon", typeToFolder: TYPES, schema: undefined, itemPath, document: document("pm-b", "B changed") });
      const delta = path.join(root, "runtime", "metadata-cache-delta.json");
      const published = JSON.parse(await fs.readFile(delta, "utf8")) as { version: number };
      // Another release wrote it.
      await fs.writeFile(delta, JSON.stringify({ ...published, version: published.version - 1 }));
      vi.spyOn(fs, "rm").mockRejectedValue(Object.assign(new Error("read-only"), { code: "EROFS" }));
      expect(await list(root)).toEqual({ titles: ["B changed", "pm-a"], warnings: [] });
      expect(await readItemMetadataDerivedIndexState(root)).toBeNull();
    });
  });
});
