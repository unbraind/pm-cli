import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { serializeItemDocument } from "../../../../src/core/item/item-format.js";
import {
  acquireItemMetadataDerivedIndexLock,
  clearItemMetadataEnvelopeMemo,
  DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS,
  listAllDocumentCandidatesCached,
  publishItemMetadataDerivedIndex,
  readItemMetadataDerivedIndexState,
  readVerifiedItemMetadataGeneration,
  refreshItemMetadataDerivedIndex,
} from "../../../../src/core/store/item-metadata-cache.js";
import { queryItemMetadataIndex } from "../../../../src/core/store/item-metadata-query-index.js";
import type { ItemMetadata } from "../../../../src/types.js";

const tempRoots: string[] = [];

async function withTempPmRoot(
  run: (pmRoot: string) => Promise<void>,
): Promise<void> {
  const pmRoot = await fs.mkdtemp(path.join(os.tmpdir(), "pm-derived-index-"));
  tempRoots.push(pmRoot);
  await run(pmRoot);
}

function makeTaskMetadata(
  overrides: Partial<ItemMetadata> & Pick<ItemMetadata, "id">,
): ItemMetadata {
  return {
    id: overrides.id,
    title: overrides.title ?? overrides.id,
    description: "",
    type: "Task",
    status: "open",
    priority: 1,
    tags: [],
    created_at: "2026-07-21T00:00:00.000Z",
    updated_at: "2026-07-21T00:00:00.000Z",
    ...overrides,
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  clearItemMetadataEnvelopeMemo();
  await Promise.all(
    tempRoots
      .splice(0)
      .map((tempRoot) => fs.rm(tempRoot, { recursive: true, force: true })),
  );
});

describe("item metadata derived-index transactions", () => {
  it("keeps every tier warm across serialized item writes and deletes", async () => {
    await withTempPmRoot(async (pmRoot) => {
      const tasksDir = path.join(pmRoot, "tasks");
      await fs.mkdir(tasksDir, { recursive: true });
      const itemPath = path.join(tasksDir, "pm-index-transaction.toon");
      const original: ItemMetadata = {
        ...makeTaskMetadata({
          id: "pm-index-transaction",
          title: "Original indexed title",
        }),
        comments: [
          {
            created_at: "2026-07-21T00:00:00.000Z",
            author: "cache-test",
            text: "original collection",
          },
        ],
      };
      await fs.writeFile(
        itemPath,
        serializeItemDocument(
          { metadata: original, body: "original indexed body" },
          { format: "toon" },
        ),
        "utf8",
      );
      const typeToFolder = { Task: "tasks" };
      await listAllDocumentCandidatesCached(
        pmRoot,
        "toon",
        typeToFolder,
        [],
        undefined,
        { derivedIndexMinimumItems: 1 },
      );
      const initialState = await readItemMetadataDerivedIndexState(pmRoot);
      expect(initialState).toMatchObject({ entry_count: 1 });
      expect(
        await queryItemMetadataIndex({
          pmRoot,
          expectedSourceCursor: initialState!.source_cursor,
          query: { limit: 1 },
        }),
      ).toMatchObject({
        total: 1,
        items: [{ id: "pm-index-transaction" }],
      });

      const updated: ItemMetadata = {
        ...original,
        title: "Updated indexed title",
        comments: [
          {
            created_at: "2026-07-21T00:01:00.000Z",
            author: "cache-test",
            text: "updated collection",
          },
        ],
      };
      const release = await acquireItemMetadataDerivedIndexLock(
        pmRoot,
        "cache-test",
      );
      try {
        await fs.writeFile(
          itemPath,
          serializeItemDocument(
            { metadata: updated, body: "updated indexed body" },
            { format: "toon" },
          ),
          "utf8",
        );
        expect(
          await refreshItemMetadataDerivedIndex({
            pmRoot,
            preferredFormat: "toon",
            typeToFolder,
            schema: undefined,
            itemPath,
            document: { metadata: updated, body: "updated indexed body" },
          }),
        ).toEqual([]);
      } finally {
        await release();
      }
      const updatedState = await readItemMetadataDerivedIndexState(pmRoot);
      expect(updatedState?.source_cursor).not.toBe(initialState?.source_cursor);
      expect(
        await queryItemMetadataIndex({
          pmRoot,
          expectedSourceCursor: updatedState!.source_cursor,
        }),
      ).toMatchObject({
        total: 1,
        items: [{ title: "Updated indexed title" }],
      });

      const readdirSpy = vi.spyOn(fs, "readdir");
      const indexed = await listAllDocumentCandidatesCached(
        pmRoot,
        "toon",
        typeToFolder,
        [],
        undefined,
        { derivedIndexMinimumItems: 1 },
      );
      expect(readdirSpy).not.toHaveBeenCalled();
      expect(indexed).toMatchObject([
        {
          body: "updated indexed body",
          metadata: {
            title: "Updated indexed title",
            comments: [{ text: "updated collection" }],
          },
        },
      ]);
      readdirSpy.mockRestore();

      await fs.writeFile(
        path.join(pmRoot, "runtime", "metadata-cache-delta.json"),
        "{}",
        "utf8",
      );
      clearItemMetadataEnvelopeMemo();
      expect(await readItemMetadataDerivedIndexState(pmRoot)).toBeNull();
      await fs.writeFile(
        path.join(pmRoot, "runtime", "metadata-cache-delta.json"),
        "{}",
        "utf8",
      );
      expect(
        await listAllDocumentCandidatesCached(
          pmRoot,
          "toon",
          typeToFolder,
          [],
          undefined,
          { derivedIndexMinimumItems: 1 },
        ),
      ).toMatchObject([{ metadata: { title: "Updated indexed title" } }]);

      await fs.rm(itemPath);
      expect(
        await refreshItemMetadataDerivedIndex({
          pmRoot,
          preferredFormat: "toon",
          typeToFolder,
          schema: undefined,
          itemPath,
          document: null,
        }),
      ).toEqual([]);
      const deletedState = await readItemMetadataDerivedIndexState(pmRoot);
      expect(
        await queryItemMetadataIndex({
          pmRoot,
          expectedSourceCursor: deletedState!.source_cursor,
        }),
      ).toMatchObject({ total: 0, items: [] });
      expect(
        await listAllDocumentCandidatesCached(
          pmRoot,
          "toon",
          typeToFolder,
          [],
          undefined,
          { derivedIndexMinimumItems: 1 },
        ),
      ).toEqual([]);
    });
  });

  it("serializes writers once the default scale threshold is active", async () => {
    await withTempPmRoot(async (pmRoot) => {
      const tasksDir = path.join(pmRoot, "tasks");
      await fs.mkdir(tasksDir, { recursive: true });
      await Promise.all(
        Array.from(
          { length: DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS + 1 },
          async (_, index) => {
            const id = `pm-lock-${String(index).padStart(3, "0")}`;
            await fs.writeFile(
              path.join(tasksDir, `${id}.toon`),
              serializeItemDocument(
                { metadata: makeTaskMetadata({ id }), body: "" },
                { format: "toon" },
              ),
              "utf8",
            );
          },
        ),
      );
      await listAllDocumentCandidatesCached(
        pmRoot,
        "toon",
        { Task: "tasks" },
        [],
        undefined,
        { includeBody: false, includeCollections: false },
      );

      const release = await acquireItemMetadataDerivedIndexLock(
        pmRoot,
        "cache-test",
      );
      await expect(
        fs.stat(path.join(pmRoot, "locks", "metadata-derived-index.lock")),
      ).resolves.toBeDefined();
      await release();

      await fs.writeFile(
        path.join(pmRoot, "runtime", "metadata-cache-manifest.json"),
        "{}",
        "utf8",
      );
      clearItemMetadataEnvelopeMemo();
      const releaseWithoutManifest = await acquireItemMetadataDerivedIndexLock(
        pmRoot,
        "cache-test",
      );
      await expect(
        fs.stat(path.join(pmRoot, "locks", "metadata-derived-index.lock")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await releaseWithoutManifest();

      const requiredRelease = await acquireItemMetadataDerivedIndexLock(
        pmRoot,
        "cache-test",
        { required: true },
      );
      await expect(
        fs.stat(path.join(pmRoot, "locks", "metadata-derived-index.lock")),
      ).resolves.toBeDefined();
      await requiredRelease();
    });
  });

  it("invalidates unsafe or failed projections for source-scan recovery", async () => {
    await withTempPmRoot(async (pmRoot) => {
      const tasksDir = path.join(pmRoot, "tasks");
      await fs.mkdir(tasksDir, { recursive: true });
      const itemPath = path.join(tasksDir, "pm-index-recovery.toon");
      const document = {
        metadata: makeTaskMetadata({ id: "pm-index-recovery" }),
        body: "recovery body",
      };
      await fs.writeFile(
        itemPath,
        serializeItemDocument(document, { format: "toon" }),
        "utf8",
      );
      const typeToFolder = { Task: "tasks" };
      const buildIndex = async (): Promise<void> => {
        await listAllDocumentCandidatesCached(
          pmRoot,
          "toon",
          typeToFolder,
          [],
          undefined,
          { derivedIndexMinimumItems: 1 },
        );
      };
      await buildIndex();

      await fs.writeFile(
        path.join(pmRoot, "runtime", "metadata-cache-delta.json"),
        "{}",
        "utf8",
      );
      clearItemMetadataEnvelopeMemo();
      expect(
        await refreshItemMetadataDerivedIndex({
          pmRoot,
          preferredFormat: "toon",
          typeToFolder,
          schema: undefined,
          itemPath,
          document,
        }),
      ).toEqual(["metadata_derived_index_refresh_failed"]);
      await buildIndex();

      expect(
        await refreshItemMetadataDerivedIndex({
          pmRoot,
          preferredFormat: "toon",
          typeToFolder,
          schema: undefined,
          itemPath: path.join(pmRoot, "..", "outside.toon"),
          document,
        }),
      ).toEqual(["metadata_derived_index_path_invalidated"]);

      await buildIndex();
      expect(
        await refreshItemMetadataDerivedIndex({
          pmRoot,
          preferredFormat: "toon",
          typeToFolder,
          schema: undefined,
          itemPath: path.join(tasksDir, "missing.toon"),
          document,
        }),
      ).toEqual(["metadata_derived_index_refresh_failed"]);
      await expect(
        fs.stat(path.join(pmRoot, ".cache", "item-metadata.json")),
      ).rejects.toMatchObject({ code: "ENOENT" });

      await buildIndex();
      const rmSpy = vi
        .spyOn(fs, "rm")
        .mockRejectedValueOnce(new Error("simulated cache removal failure"));
      expect(
        await refreshItemMetadataDerivedIndex({
          pmRoot,
          preferredFormat: "toon",
          typeToFolder,
          schema: undefined,
          itemPath: path.join(tasksDir, "still-missing.toon"),
          document,
        }),
      ).toEqual(["metadata_derived_index_refresh_failed"]);
      rmSpy.mockRestore();
    });
  });

  it("rejects cursor provenance after an external directory mutation", async () => {
    await withTempPmRoot(async (pmRoot) => {
      const tasksDir = path.join(pmRoot, "tasks");
      await fs.mkdir(tasksDir, { recursive: true });
      await fs.writeFile(
        path.join(tasksDir, "pm-directory-cursor.toon"),
        serializeItemDocument(
          {
            metadata: makeTaskMetadata({ id: "pm-directory-cursor" }),
            body: "",
          },
          { format: "toon" },
        ),
        "utf8",
      );
      await listAllDocumentCandidatesCached(
        pmRoot,
        "toon",
        { Task: "tasks" },
        [],
        undefined,
        { derivedIndexMinimumItems: 1 },
      );
      expect(
        await readItemMetadataDerivedIndexState(pmRoot, ["tasks"]),
      ).not.toBeNull();
      await fs.writeFile(path.join(tasksDir, "external-marker.txt"), "changed");
      expect(
        await readItemMetadataDerivedIndexState(pmRoot, ["tasks"]),
      ).toBeNull();
    });
  });

  /** A workspace whose items are replaced as pm and git replace them, and read as a new process reads them. */
  async function withIndexedTasks(run: (tasks: {
    pmRoot: string;
    write: (id: string, title?: string) => Promise<string>;
    titles: () => Promise<string[]>;
    startedFrom: () => Promise<string | null>;
    publish: (id: string, title: string, startedFrom: string | null) => Promise<string[]>;
    published: () => Promise<boolean>;
  }) => Promise<void>): Promise<void> {
    await withTempPmRoot(async (pmRoot) => {
      const tasksDir = path.join(pmRoot, "tasks");
      await fs.mkdir(tasksDir, { recursive: true });
      const documentOf = (id: string, title = id) => ({ metadata: makeTaskMetadata({ id, title }), body: "" });
      await run({
        pmRoot,
        write: async (id, title) => {
          const itemPath = path.join(tasksDir, `${id}.toon`);
          await fs.writeFile(`${itemPath}.tmp`, serializeItemDocument(documentOf(id, title), { format: "toon" }), "utf8");
          await fs.rename(`${itemPath}.tmp`, itemPath);
          return itemPath;
        },
        titles: async () => {
          clearItemMetadataEnvelopeMemo();
          return (await listAllDocumentCandidatesCached(pmRoot, "toon", { Task: "tasks" }, [], undefined, { derivedIndexMinimumItems: 1 })).map(({ metadata }) => metadata.title);
        },
        startedFrom: () => readVerifiedItemMetadataGeneration(pmRoot, async () => {}),
        publish: (id, title, startedFrom) => publishItemMetadataDerivedIndex({ pmRoot, preferredFormat: "toon", typeToFolder: { Task: "tasks" }, schema: undefined, itemPath: path.join(tasksDir, `${id}.toon`), document: documentOf(id, title) }, startedFrom),
        published: async () => (await readItemMetadataDerivedIndexState(pmRoot, ["tasks"])) !== null,
      });
    });
  }

  it("publishes a write onto the index its folders matched, and withdraws one that missed a pull (pm-dt6atk)", async () => {
    await withIndexedTasks(async ({ pmRoot, write, titles, startedFrom, publish, published }) => {
      await write("pm-a");
      expect(await startedFrom()).toBeNull();
      expect(await titles()).toEqual(["pm-a"]);
      // The second write is judged by what the first one published.
      for (const id of ["pm-b", "pm-c"]) {
        const start = await startedFrom();
        expect(start).toEqual(expect.any(String));
        await write(id);
        expect(await publish(id, id, start)).toEqual([]);
        expect(await published()).toBe(true);
      }
      expect(await titles()).toEqual(["pm-a", "pm-b", "pm-c"]);
      const { source_cursor: expectedSourceCursor } = (await readItemMetadataDerivedIndexState(pmRoot))!;
      await write("pm-pulled");
      await write("pm-a", "replaced");
      const start = await startedFrom();
      expect(start).toBeNull();
      await write("pm-b", "new b");
      expect(await publish("pm-b", "new b", start)).toEqual([]);
      expect(await readItemMetadataDerivedIndexState(pmRoot)).toBeNull();
      // Nor does the query index answer a caller that kept the cursor.
      expect(await queryItemMetadataIndex({ pmRoot, expectedSourceCursor, query: { limit: 10 } })).toBeNull();
      expect(await titles()).toEqual(["replaced", "new b", "pm-c", "pm-pulled"]);
      expect(await published()).toBe(true);
    });
  });

  it("publishes no write onto an index a reader published after the write began (pm-dt6atk)", async () => {
    await withIndexedTasks(async ({ pmRoot, write, titles, startedFrom, publish }) => {
      await write("pm-a");
      await write("pm-b");
      await titles();
      // Both writers start; the first one's item and a pulled one reach a reader, which publishes another index.
      const starts = [await startedFrom(), await startedFrom()];
      expect(starts).not.toContain(null);
      await write("pm-a", "new a");
      await write("pm-pulled");
      await titles();
      await write("pm-b", "new b");
      expect(await publish("pm-a", "new a", starts[0]!)).toEqual([]);
      // Withdrawn, not only outdated.
      expect(await readItemMetadataDerivedIndexState(pmRoot)).toBeNull();
      expect(await publish("pm-b", "new b", starts[1])).toEqual([]);
      expect(await titles()).toEqual(["new a", "new b", "pm-pulled"]);
    });
  });

  it("takes an index recorded while the folders changed for no starting point (pm-dt6atk)", async () => {
    await withIndexedTasks(async ({ write, titles, startedFrom, publish, published }) => {
      const itemPath = await write("pm-a");
      await write("pm-b");
      // Another process replaces an item this scan has already read.
      const read = fs.readFile;
      const reads = vi.spyOn(fs, "readFile").mockImplementation((async (...args: Parameters<typeof read>) => {
        const content = await read(...args);
        if (args[0] === itemPath) {
          reads.mockRestore();
          await write("pm-a", "new a");
        }
        return content;
      }) as typeof read);
      expect(await titles()).toEqual(["pm-a", "pm-b"]);
      const start = await startedFrom();
      expect(start).toBeNull();
      await write("pm-b", "new b");
      await publish("pm-b", "new b", start);
      expect(await titles()).toEqual(["new a", "new b"]);
      expect(await published()).toBe(true);
    });
  });

  it("reads a damaged change log as no starting point, and warns when an index cannot be withdrawn (pm-dt6atk)", async () => {
    await withIndexedTasks(async ({ pmRoot, write, titles, startedFrom, publish, published }) => {
      await write("pm-a");
      await write("pm-b");
      await titles();
      // The folders still match the manifest, so only the damage itself can be the reason.
      await publish("pm-b", "pm-b", await startedFrom());
      const delta = path.join(pmRoot, "runtime", "metadata-cache-delta.json");
      const { directory_signatures: _signatures, ...damaged } = JSON.parse(await fs.readFile(delta, "utf8")) as Record<string, unknown>;
      for (const signatures of [{}, { directory_signatures: null }]) {
        await fs.writeFile(delta, JSON.stringify({ ...damaged, ...signatures }));
        clearItemMetadataEnvelopeMemo();
        expect(await startedFrom()).toBeNull();
      }
      await fs.rm(delta);
      expect(await startedFrom()).toEqual(expect.any(String));
      const manifest = path.join(pmRoot, "runtime", "metadata-cache-manifest.json");
      const stored = await fs.readFile(manifest, "utf8");
      await fs.writeFile(manifest, JSON.stringify({ ...JSON.parse(stored) as object, directory_signatures: { tasks: null } }));
      clearItemMetadataEnvelopeMemo();
      expect(await startedFrom()).toBeNull();
      expect(await published()).toBe(false);
      expect(await titles()).toEqual(["pm-a", "pm-b"]);
      await write("pm-pulled");
      const start = await startedFrom();
      await write("pm-a", "new a");
      const removal = vi.spyOn(fs, "rm").mockRejectedValue(new Error("read-only runtime folder"));
      expect(await publish("pm-a", "new a", start)).toEqual(["metadata_derived_index_refresh_failed"]);
      removal.mockRestore();
      expect(await published()).toBe(false);
      expect(await titles()).toEqual(["new a", "pm-b", "pm-pulled"]);
    });
  });
});
