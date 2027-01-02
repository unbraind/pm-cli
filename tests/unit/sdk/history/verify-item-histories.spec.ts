/** GH-1970: many histories are verified with the receipts of the strict check, and the verdict stays that of verifyHistoryEntries. */
import fs, { appendFile, chmod, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { HISTORY_VERIFICATION_RECEIPTS_PATH } from "../../../../src/core/history/verification-receipts.js";
import { readBetweenWrites } from "../../../../src/core/history/read-between-writes.js";
import { acquireLock } from "../../../../src/core/lock/lock.js";
import { listAllItemMetadataWithBody } from "../../../../src/core/store/item-store.js";
import { PmClient, readHistoryEntries, verifyHistoryEntries, verifyItemHistories, type ItemHistoriesReport } from "../../../../src/sdk/index.js";
import type { ItemDocument } from "../../../../src/types/index.js";
import { createTestItemId } from "../../../helpers/itemFactory.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

const streamOf = (context: TempPmContext, id: string): string => path.join(context.pmPath, "history", `${id}.jsonl`);
const itemOf = (context: TempPmContext, id: string): string => path.join(context.pmPath, "tasks", `${id}.toon`);
const receiptsOf = (context: TempPmContext): string => path.join(context.pmPath, HISTORY_VERIFICATION_RECEIPTS_PATH);
const codesOf = (report: ItemHistoriesReport): string[] => report.findings.map(({ code, id }) => `${id}:${code}`);

async function run(context: TempPmContext, ...args: string[]): Promise<void> {
  const result = await context.runCliInProcess([...args, "--json"]);
  expect(result.code, result.stderr).toBe(0);
}

/** An item with some history. */
async function seed(context: TempPmContext, title: string): Promise<string> {
  const id = createTestItemId(context, { title });
  await run(context, "update", id, "--title", `${title} changed`);
  await run(context, "comments", id, "--add", "a comment");
  return id;
}

/** What a package has to do for each item without the call. */
async function oneByOne(context: TempPmContext): Promise<Record<string, { ok: boolean; errors: string[] }>> {
  const verdicts: Record<string, { ok: boolean; errors: string[] }> = {};
  for (const { body, ...metadata } of await listAllItemMetadataWithBody(context.pmPath)) {
    const { ok, errors } = verifyHistoryEntries(await readHistoryEntries(streamOf(context, metadata.id), metadata.id), { metadata, body } as ItemDocument);
    verdicts[metadata.id] = { ok, errors };
  }
  return verdicts;
}

describe("verification of many item histories", () => {
  it("gives the verdict of one look at each item, for whole and damaged histories", async () => {
    await withTempPmPath(async (context) => {
      const ids = { intact: "", compacted: "", restored: "", changedByte: "", droppedLine: "", editedItem: "", empty: "", missing: "" };
      for (const name of Object.keys(ids) as Array<keyof typeof ids>) ids[name] = await seed(context, name);
      await run(context, "history-compact", ids.compacted);
      await run(context, "restore", ids.restored, "1");
      expect(await verifyItemHistories(context.pmPath)).toEqual({ ok: true, checked: 8, replayed: 8, findings: [] });

      const text = async (id: string): Promise<string> => readFile(streamOf(context, id), "utf8");
      await writeFile(streamOf(context, ids.changedByte), (await text(ids.changedByte)).replace("a comment", "a  comment"));
      await writeFile(streamOf(context, ids.droppedLine), (await text(ids.droppedLine)).split("\n").filter((_, index) => index !== 1).join("\n"));
      await writeFile(itemOf(context, ids.editedItem), (await readFile(itemOf(context, ids.editedItem), "utf8")).replace("a comment", "another comment"));
      await writeFile(streamOf(context, ids.empty), "");
      await rm(streamOf(context, ids.missing));
      for (const attempt of ["with the receipts of the whole histories", "once more"]) {
        const report = await verifyItemHistories(context.pmPath);
        const verdicts = await oneByOne(context);
        const failing = Object.entries(verdicts).filter(([, { ok }]) => !ok);
        expect(Object.fromEntries(report.findings.map(({ id, errors }) => [id, errors])), attempt).toEqual(Object.fromEntries(failing.map(([id, { errors }]) => [id, errors])));
        // Both histories that can be replayed and do not match count as such, and the two that are not there do not.
        expect(report, attempt).toMatchObject({ ok: false, checked: 8, replayed: 3 });
        expect(codesOf(report).sort(), attempt).toEqual([
          `${ids.changedByte}:history_chain_invalid`,
          `${ids.droppedLine}:history_chain_invalid`,
          `${ids.editedItem}:history_item_mismatch`,
          `${ids.empty}:history_missing`,
          `${ids.missing}:history_missing`,
        ].sort());
      }
      // A missing history is reported and never created, which the default policy of the tracker does for other reads.
      await expect(stat(streamOf(context, ids.missing))).rejects.toMatchObject({ code: "ENOENT" });
    });
  }, 120_000);

  it("replays only what is new, for all items or some, and stores nothing when asked", async () => {
    await withTempPmPath(async (context) => {
      const [first, second] = [await seed(context, "First"), await seed(context, "Second")];
      const silent = await verifyItemHistories(context.pmPath, { cacheWrites: false });
      expect(silent).toEqual({ ok: true, checked: 2, replayed: 2, findings: [] });
      await expect(stat(receiptsOf(context))).rejects.toMatchObject({ code: "ENOENT" });

      const client = new PmClient({ pmRoot: context.pmPath });
      expect(await client.verifyItemHistories({ ids: [first] })).toMatchObject({ checked: 1, replayed: 1 });
      // The receipts of a part keep those of the other items.
      expect(await client.verifyItemHistories({ ids: [second, second.slice(3)] })).toMatchObject({ checked: 1, replayed: 1 });
      expect(await client.verifyItemHistories()).toEqual({ ok: true, checked: 2, replayed: 0, findings: [] });
      await run(context, "update", first, "--title", "First again");
      expect(await client.verifyItemHistories()).toEqual({ ok: true, checked: 2, replayed: 1, findings: [] });
      expect(await client.verifyItemHistories({ ids: [] })).toEqual({ ok: true, checked: 0, replayed: 0, findings: [] });
    });
  }, 60_000);

  it("says which items it could not look at", async () => {
    await withTempPmPath(async (context) => {
      const [broken, torn, moved] = [await seed(context, "Broken"), await seed(context, "Torn"), await seed(context, "Moved")];
      await writeFile(itemOf(context, broken), "id: [unterminated\n");
      await appendFile(streamOf(context, torn), "{\"op\":");
      await rename(itemOf(context, moved), itemOf(context, "pm-elsewhere"));
      const report = await verifyItemHistories(context.pmPath);
      expect(codesOf(report).sort()).toEqual([`${broken}:item_unreadable`, `${torn}:history_unreadable`].sort());
      expect(report.findings.find(({ id }) => id === broken)).toMatchObject({ path: `tasks/${broken}.toon` });
      // The item in the file of another name is the listed one, so its history is compared all the same.
      await writeFile(itemOf(context, "pm-elsewhere"), (await readFile(itemOf(context, "pm-elsewhere"), "utf8")).replace("a comment", "another comment"));
      expect(codesOf(await verifyItemHistories(context.pmPath))).toContain(`${moved}:history_item_mismatch`);
      // Asked for by id, an item is the one every lookup finds.
      const requested = await verifyItemHistories(context.pmPath, { ids: [broken, "absent", moved, "elsewhere"] });
      expect(codesOf(requested).sort()).toEqual([`${broken}:item_unreadable`, "pm-absent:item_missing", `${moved}:item_missing`, "pm-elsewhere:history_missing"].sort());
      expect(requested).toMatchObject({ ok: false, checked: 1 });
      // Nobody can say whether a folder that cannot be listed holds a damaged item.
      await rename(path.join(context.pmPath, "issues"), path.join(context.pmPath, "issues-away")).catch(() => undefined);
      await writeFile(path.join(context.pmPath, "issues"), "no folder");
      expect(codesOf(await verifyItemHistories(context.pmPath, { ids: [] }))).toEqual([]);
      expect(codesOf(await verifyItemHistories(context.pmPath))).toContain("null:item_folder_unreadable");
    });
  }, 60_000);

  it("compares the file as it is stored, not what an index says about it", async () => {
    await withTempPmPath(async (context) => {
      const [edited, older, deleted, odd] = [await seed(context, "Edited"), await seed(context, "Older"), await seed(context, "Deleted"), await seed(context, "Odd")];
      const verify = (ids?: string[]) => verifyItemHistories(context.pmPath, ids && { ids });
      expect(await verify()).toMatchObject({ ok: true, checked: 4 });
      // An index that still holds the item as it was: the edit keeps the folder, and here also the times the index knows.
      const index = path.join(context.pmPath, "runtime", "metadata-cache.json");
      await writeFile(itemOf(context, edited), (await readFile(itemOf(context, edited), "utf8")).replace("Edited changed", "Edited Changed"));
      const { mtimeMs, ctimeMs } = await stat(itemOf(context, edited));
      const files = ["metadata-cache.json", "metadata-cache-bodies.json", "metadata-cache-collections.json"];
      for (const name of files) {
        const file = path.join(path.dirname(index), name);
        const stored = JSON.parse(await readFile(file, "utf8")) as Record<string, Record<string, { mtime_ms: number; ctime_ms: number }>>;
        for (const tier of ["entries", "bodies", "collections"]) Object.assign(stored[tier]?.[path.join("tasks", `${edited}.toon`)] ?? {}, { mtime_ms: mtimeMs, ctime_ms: ctimeMs });
        await writeFile(file, JSON.stringify(stored));
      }
      expect(codesOf(await verify([edited]))).toEqual([`${edited}:history_item_mismatch`]);

      // An older layout can hold a metadata field under the name of the text.
      const { metadata, body } = (await new PmClient({ pmRoot: context.pmPath }).get(older, { full: true }).then(() => listAllItemMetadataWithBody(context.pmPath))).map(({ body: text, ...rest }) => ({ metadata: rest, body: text })).find((item) => item.metadata.id === older)!;
      const layout = (extra: object): string => `${JSON.stringify({ ...metadata, ...extra })}\n\n${body}`;
      await rm(itemOf(context, older));
      await writeFile(path.join(context.pmPath, "tasks", `${older}.md`), layout({}));
      expect(codesOf(await verify([older]))).toEqual([]);
      await writeFile(path.join(context.pmPath, "tasks", `${older}.md`), layout({ body: "extra" }));
      expect(codesOf(await verify([older]))).toEqual([`${older}:history_item_mismatch`]);

      // A copy of a deleted item under another name is a stored item whose history ends with a deletion.
      const copy = await readFile(itemOf(context, deleted), "utf8");
      await run(context, "delete", deleted);
      await writeFile(itemOf(context, "pm-copy"), copy);
      expect(codesOf(await verify()).filter((code) => code.startsWith(deleted))).toEqual([`${deleted}:history_item_mismatch`]);

      // One record nothing can replay does not hide the verdict about the others.
      const lines = (await readFile(streamOf(context, odd), "utf8")).split("\n");
      await writeFile(streamOf(context, odd), [JSON.stringify({ ...(JSON.parse(lines[0]!) as object), item_hash_version: { toString: "invalid" } }), ...lines.slice(1)].join("\n"));
      const report = await verify();
      expect(codesOf(report).sort()).toEqual([`${deleted}:history_item_mismatch`, `${edited}:history_item_mismatch`, `${odd}:history_unreadable`, `${older}:history_item_mismatch`].sort());
    });
  }, 120_000);

  it("takes no document whose parts an index read at different times, and no item nobody can hash for the end of all", async () => {
    await withTempPmPath(async (context) => {
      const [aged, deep] = [createTestItemId(context, { title: "Aged", body: "text A" }), await seed(context, "Deep")];
      expect(await verifyItemHistories(context.pmPath)).toMatchObject({ ok: true });
      await writeFile(itemOf(context, aged), (await readFile(itemOf(context, aged), "utf8")).replace("text A", "text B"));
      // A file system whose clock had not moved on: the tier of the texts still takes its old row for this file.
      const { mtimeMs, ctimeMs } = await stat(itemOf(context, aged));
      const runtime = path.join(context.pmPath, "runtime");
      for (const name of (await readdir(runtime)).filter((file) => file.startsWith("metadata-cache-bodies"))) {
        const tier = JSON.parse(await readFile(path.join(runtime, name), "utf8")) as { bodies: Record<string, object> };
        Object.assign(tier.bodies[path.join("tasks", `${aged}.toon`)]!, { mtime_ms: mtimeMs, ctime_ms: ctimeMs });
        await writeFile(path.join(runtime, name), JSON.stringify(tier));
      }
      await new PmClient({ pmRoot: context.pmPath, noExtensions: true }).listAllItemMetadataLight();
      expect(codesOf(await verifyItemHistories(context.pmPath))).toEqual([`${aged}:history_item_mismatch`]);

      const fields = (await listAllItemMetadataWithBody(context.pmPath)).map(({ body: _, ...metadata }) => metadata).find(({ id }) => id === deep)!;
      await rm(itemOf(context, deep));
      await writeFile(path.join(context.pmPath, "tasks", `${deep}.md`), JSON.stringify({ ...fields, nested: "DEEP" }).replace('"DEEP"', "[".repeat(8_000) + "]".repeat(8_000)));
      const report = await verifyItemHistories(context.pmPath);
      expect(report.checked).toBe(2);
      expect(codesOf(report)).toContain(`${aged}:history_item_mismatch`);
      expect(report.findings.some(({ id, code }) => id === deep && ["history_unreadable", "item_unreadable"].includes(code))).toBe(true);
    });
  }, 60_000);

  it("looks again at an item that was moved, removed or damaged after the listing", async () => {
    await withTempPmPath(async (context) => {
      const id = await seed(context, "Listed");
      const text = await readFile(itemOf(context, id), "utf8");
      const original = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<never>;
      /** Verify while something happens to the item file right before it is read for the first time. */
      const verifyAfter = async (change: () => Promise<unknown>, ids?: string[]): Promise<ItemHistoriesReport> => {
        // With an index of the file as it is, the first read is the one of the check.
        await verifyItemHistories(context.pmPath);
        let isChanged = false;
        const reading = vi.spyOn(fs, "readFile").mockImplementation((async (...args: unknown[]) => {
          if (args[0] === itemOf(context, id) && !isChanged) {
            isChanged = true;
            await change();
          }
          return original(...args);
        }) as typeof fs.readFile);
        try {
          return await verifyItemHistories(context.pmPath, { ids });
        } finally {
          reading.mockRestore();
          expect(isChanged).toBe(true);
        }
      };
      const moved = path.join(context.pmPath, "issues", `${id}.toon`);
      expect(await verifyAfter(() => rename(itemOf(context, id), moved))).toMatchObject({ ok: true, checked: 1 });
      await rename(moved, itemOf(context, id));
      // One that is gone was not compared with anything.
      expect(await verifyAfter(() => rm(itemOf(context, id)))).toEqual({ ok: true, checked: 0, replayed: 0, findings: [] });
      await writeFile(itemOf(context, id), text);
      expect(codesOf(await verifyAfter(() => rm(itemOf(context, id)), [id]))).toEqual([`${id}:item_missing`]);
      await writeFile(itemOf(context, id), text);
      const damaged = await verifyAfter(() => writeFile(itemOf(context, id), "title: [unterminated\n"));
      expect(damaged.findings).toMatchObject([{ id, path: `tasks/${id}.toon`, code: "item_unreadable" }]);
      // An id that is a path names no history, whatever file it would lead to.
      await writeFile(itemOf(context, id), text.replaceAll(id, `../history/${id}`));
      expect((await verifyItemHistories(context.pmPath)).findings).toMatchObject([{ id: `../history/${id}`, path: "history", code: "history_unreadable" }]);
    });
  }, 60_000);

  it("finds a requested item as every other lookup does", async () => {
    await withTempPmPath(async (context) => {
      const prefixed = await seed(context, "Prefixed");
      const short = prefixed.slice(3);
      const text = (await readFile(itemOf(context, prefixed), "utf8")).replaceAll(prefixed, short);
      await writeFile(itemOf(context, short), text);
      const verify = (id: string) => verifyItemHistories(context.pmPath, { ids: [id] }).then(codesOf);
      // The imported item has no history of its own, and the one with the prefix is intact.
      expect(await verify(prefixed)).toEqual([]);
      for (const spelling of [short, `#${short}`, ` ${short} `]) expect(await verify(spelling), spelling).toEqual([`${short}:history_missing`]);
      await writeFile(itemOf(context, short), "title: [unterminated\n");
      expect(await verify(short)).toEqual([`${short}:item_unreadable`]);
      await rm(itemOf(context, short));
      expect(await verify(short)).toEqual([]);
    });
  }, 60_000);

  it("looks a requested item up again while a writer gives it another type", async () => {
    await withTempPmPath(async (context) => {
      const [id, other] = [await seed(context, "Typed"), await seed(context, "Untouched")];
      const [item, moved] = [itemOf(context, id), path.join(context.pmPath, "issues", `${id}.toon`)];
      const text = await readFile(item, "utf8");
      const verify = () => verifyItemHistories(context.pmPath, { ids: [id, other] });
      await mkdir(path.join(context.pmPath, "locks"), { recursive: true });
      // The new file is there, the old one is not gone yet.
      const release = await acquireLock(context.pmPath, id, 60, "writer", false, false, 0);
      await writeFile(moved, text);
      const verifying = verify();
      setTimeout(() => void rm(moved).then(release), 120);
      expect(await verifying).toMatchObject({ ok: true, checked: 2 });
      // An imported item has no prefix, and its lock and history go without one as well.
      const [plain, plainMoved] = [itemOf(context, "legacy"), path.join(context.pmPath, "issues", "legacy.toon")];
      await writeFile(plain, text.replaceAll(id, "legacy"));
      await writeFile(plainMoved, text.replaceAll(id, "legacy"));
      const plainRelease = await acquireLock(context.pmPath, "legacy", 60, "writer", false, false, 0);
      const verifyingPlain = verifyItemHistories(context.pmPath, { ids: ["legacy"] });
      setTimeout(() => void rm(plainMoved).then(plainRelease), 120);
      expect(codesOf(await verifyingPlain)).toEqual(["legacy:history_missing"]);
      await rm(plain);
      // Nobody finds it at first, and then a move that is taken back shows it twice for a moment.
      const access = fs.access.bind(fs) as (...args: unknown[]) => Promise<never>;
      const probes = new Map<unknown, number>();
      const probing = vi.spyOn(fs, "access").mockImplementation((async (...args: unknown[]) => {
        if (args[0] !== plain && args[0] !== plainMoved) return access(...args);
        probes.set(args[0], (probes.get(args[0]) ?? 0) + 1);
        if (probes.get(args[0]) !== 2) return access(...args);
        const isFirst = probes.get(args[0] === plain ? plainMoved : plain) !== 2;
        if (isFirst) for (const file of [plain, plainMoved]) await writeFile(file, text.replaceAll(id, "legacy"));
        const answer = await access(...args);
        if (!isFirst) await rm(plainMoved);
        return answer;
      }) as never);
      try {
        expect(codesOf(await verifyItemHistories(context.pmPath, { ids: ["legacy"] }))).toEqual(["legacy:history_missing"]);
      } finally {
        probing.mockRestore();
      }
      await rm(plain);
      // While its writer is at work nobody knows by which id the item goes.
      const missing = await acquireLock(context.pmPath, "legacy", 60, "writer", false, false, 0);
      const verifyingMissing = verifyItemHistories(context.pmPath, { ids: ["legacy"] });
      setTimeout(() => void writeFile(plainMoved, text.replaceAll(id, "legacy")).then(() => rename(plainMoved, plain)).then(missing), 120);
      expect(codesOf(await verifyingMissing)).toEqual(["legacy:history_missing"]);
      await rm(plain);
      // Two files of one id are a finding whoever is at work on the item whose id only differs by the prefix.
      for (const file of [plain, plainMoved]) await writeFile(file, text.replaceAll(id, "legacy"));
      const namesake = await acquireLock(context.pmPath, "pm-legacy", 60, "writer", false, false, 0);
      expect(codesOf(await verifyItemHistories(context.pmPath, { ids: ["legacy"] }))).toEqual(["legacy:item_unreadable"]);
      await namesake();
      for (const file of [plain, plainMoved]) await rm(file);
      // Twice for good is an item nobody can tell apart, and the other one keeps its verdict.
      await writeFile(moved, text);
      expect(await verify()).toMatchObject({ ok: false, checked: 1, findings: [{ id, code: "item_unreadable" }] });
      expect(codesOf(await verifyItemHistories(context.pmPath, { ids: ["a/b"] }))).toEqual(["pm-a/b:item_missing"]);
      for (const folder of ["tasks", "issues"]) {
        await mkdir(path.join(context.pmPath, folder, "a"), { recursive: true });
        await writeFile(path.join(context.pmPath, folder, "a", "b.toon"), text);
      }
      expect(codesOf(await verifyItemHistories(context.pmPath, { ids: ["a/b"] }))).toEqual(["pm-a/b:item_missing"]);
      for (const folder of ["tasks", "issues"]) await rm(path.join(context.pmPath, folder, "a"), { recursive: true });
      // No lock and no history goes by such an id, which an import on POSIX can have left behind.
      if (process.platform !== "win32") {
        const copies = ["tasks", "issues"].map((folder) => path.join(context.pmPath, folder, "ref:v1.toon"));
        for (const copy of copies) await writeFile(copy, text);
        const { findings } = await verifyItemHistories(context.pmPath, { ids: ["ref:v1"] });
        expect(findings).toMatchObject([{ id: "ref:v1", code: "item_unreadable", errors: [expect.stringContaining("issues/ref:v1.toon, tasks/ref:v1.toon")] }]);
        for (const copy of copies) await rm(copy);
      }
      await rm(moved);
      // A writer that only holds the lock does not make an intact pair doubtful.
      const held = await acquireLock(context.pmPath, id, 60, "writer", false, false, 0);
      expect(await verify()).toMatchObject({ ok: true, checked: 2 });
      await held();
    });
  }, 60_000);

  it("does not take an item for damaged that a writer moved while it was listed, nor one behind a closed folder for missing", async () => {
    await withTempPmPath(async (context) => {
      const [id, other] = [await seed(context, "Moving"), await seed(context, "Staying")];
      const moved = path.join(context.pmPath, "issues", `${id}.toon`);
      // The folder was listed with the file, which is gone when the listing looks at it, and the other folder was listed before.
      const original = fs.stat.bind(fs) as (...args: unknown[]) => Promise<never>;
      const looking = vi.spyOn(fs, "stat").mockImplementation((async (...args: unknown[]) => {
        if (args[0] === itemOf(context, id)) await rename(itemOf(context, id), moved).catch(() => undefined);
        return original(...args);
      }) as typeof fs.stat);
      try {
        expect(await verifyItemHistories(context.pmPath)).toMatchObject({ ok: true, checked: 2, findings: [] });
      } finally {
        looking.mockRestore();
      }
      // The listing has the item from its new place already when the old file goes.
      await writeFile(itemOf(context, id), await readFile(moved, "utf8"));
      const leaving = vi.spyOn(fs, "stat").mockImplementation((async (...args: unknown[]) => {
        if (args[0] === itemOf(context, id)) await rm(itemOf(context, id), { force: true });
        return original(...args);
      }) as typeof fs.stat);
      try {
        expect(await verifyItemHistories(context.pmPath)).toMatchObject({ ok: true, checked: 2, findings: [] });
      } finally {
        leaving.mockRestore();
      }
      // A copy a merge left behind, which nobody can read, is no moved item, and once it is gone nothing is left to say.
      await writeFile(itemOf(context, id), "title: [unterminated\n");
      const readFileOf = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<never>;
      const verifyWhen = async (onSecondLook: () => Promise<void>): Promise<ItemHistoriesReport> => {
        let looks = 0;
        const reading = vi.spyOn(fs, "readFile").mockImplementation((async (...args: unknown[]) => {
          if (args[0] === itemOf(context, id) && (looks += 1) === 2) await onSecondLook();
          return readFileOf(...args);
        }) as typeof fs.readFile);
        try {
          return await verifyItemHistories(context.pmPath);
        } finally {
          reading.mockRestore();
        }
      };
      // Nothing has to be waited for to see that the file is gone.
      await mkdir(path.join(context.pmPath, "locks"), { recursive: true });
      const release = await acquireLock(context.pmPath, id, 60, "writer", false, false, 0);
      expect(await verifyWhen(() => rm(itemOf(context, id)))).toMatchObject({ ok: true, checked: 2, findings: [] });
      await release();
      // A move that is taken back leaves one item, which counts once.
      await writeFile(itemOf(context, id), "title: [unterminated\n");
      expect(await verifyWhen(() => rename(moved, itemOf(context, id)))).toMatchObject({ ok: true, checked: 2, findings: [] });
      await rename(itemOf(context, id), moved);
      // The same file with the same record in another format: nothing but the lock tells that the damaged one is about to go.
      await writeFile(itemOf(context, id), "title: [unterminated\n");
      const replacing = await acquireLock(context.pmPath, id, 60, "writer", false, false, 0);
      const verifyingReplaced = verifyItemHistories(context.pmPath);
      setTimeout(() => void rm(itemOf(context, id)).then(replacing), 400);
      expect(await verifyingReplaced).toMatchObject({ ok: true, checked: 2, findings: [] });
      // A restore stores the readable file, removes the damaged one, and records it at the end.
      await writeFile(itemOf(context, id), "title: [unterminated\n");
      const history = await readFile(streamOf(context, id), "utf8");
      await writeFile(streamOf(context, id), history.split("\n").slice(0, -2).concat("").join("\n"));
      const restoring = await acquireLock(context.pmPath, id, 60, "writer", false, false, 0);
      const verifying = verifyItemHistories(context.pmPath);
      setTimeout(() => void rm(itemOf(context, id)).then(() => writeFile(streamOf(context, id), history)).then(restoring), 200);
      expect(await verifying).toMatchObject({ ok: true, checked: 2, findings: [] });
      await writeFile(itemOf(context, id), "title: [unterminated\n");
      const copied = await verifyItemHistories(context.pmPath);
      expect(copied).toMatchObject({ ok: false, checked: 2 });
      expect(copied.findings).toMatchObject([{ id, path: `tasks/${id}.toon`, code: "item_unreadable" }]);
      await rm(itemOf(context, id));
      if (process.platform === "win32" || process.getuid?.() === 0) return;
      await chmod(path.join(context.pmPath, "tasks"), 0o000);
      try {
        expect(codesOf(await verifyItemHistories(context.pmPath, { ids: [other] }))).toEqual([`${other}:item_missing`, "null:item_folder_unreadable"]);
      } finally {
        await chmod(path.join(context.pmPath, "tasks"), 0o755);
      }
    });
  }, 60_000);

  it("waits for a writer of the item instead of reporting its half-written state", async () => {
    await withTempPmPath(async (context) => {
      const id = await seed(context, "Busy");
      const [item, history] = [await readFile(itemOf(context, id), "utf8"), await readFile(streamOf(context, id), "utf8")];
      await mkdir(path.join(context.pmPath, "locks"), { recursive: true });
      const release = await acquireLock(context.pmPath, id, 60, "writer", false, false, 0);
      // The item is stored, its record is not appended yet.
      await writeFile(itemOf(context, id), item.replace("a comment", "another comment"));
      const verifying = verifyItemHistories(context.pmPath);
      setTimeout(() => void writeFile(itemOf(context, id), item).then(() => writeFile(streamOf(context, id), history)).then(release), 120);
      expect(await verifying).toMatchObject({ ok: true, checked: 1, findings: [] });

      // The environment decides how long a lock is waited for, for who looks as for who takes it.
      const late = await acquireLock(context.pmPath, id, 60, "writer", false, false, 0);
      vi.stubEnv("PM_LOCK_WAIT_MS", "5000");
      onTestFinished(() => void vi.unstubAllEnvs());
      const patient = readBetweenWrites({ pmRoot: context.pmPath, lockId: id, files: [], waitMs: 10 }, async () => "read");
      setTimeout(() => void late(), 120);
      await expect(patient).resolves.toBe("read");
      vi.unstubAllEnvs();

      const state = { pmRoot: context.pmPath, lockId: id, files: [streamOf(context, id), itemOf(context, id)], waitMs: 5_000 };
      const held = await acquireLock(context.pmPath, id, 60, "writer", false, false, 0);
      const lockText = await readFile(path.join(context.pmPath, "locks", `${id}.lock`), "utf8");
      await expect(readBetweenWrites({ ...state, waitMs: 30 }, async () => "read")).rejects.toMatchObject({ code: "lock_conflict" });
      // An item that stays busy is a finding, and the others keep their verdict.
      const other = await seed(context, "Idle");
      await writeFile(itemOf(context, id), item.replace("a comment", "another comment"));
      const settingsFile = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsFile, "utf8")) as { locks?: object };
      await writeFile(settingsFile, JSON.stringify({ ...settings, locks: { ...settings.locks, wait_ms: 50 } }));
      expect(await verifyItemHistories(context.pmPath)).toMatchObject({ ok: false, checked: 1, findings: [{ id, code: "item_busy" }] });
      // What was replayed before the item turned out to be busy counts as replayed.
      await rm(receiptsOf(context), { force: true });
      expect(await verifyItemHistories(context.pmPath)).toMatchObject({ checked: 1, replayed: 2, findings: [{ id, code: "item_busy" }] });
      // The writer of an item nobody finds may be making it, under either of its ids.
      const making = await acquireLock(context.pmPath, "absent", 60, "writer", false, false, 0);
      const absent = await verifyItemHistories(context.pmPath, { ids: ["absent"] });
      expect(absent.findings).toMatchObject([{ id: "pm-absent", code: "item_busy", errors: [expect.stringContaining("absent or pm-absent was being written")] }]);
      for (const ids of [["absent", "pm-absent"], ["pm-absent", "absent"]]) expect(codesOf(await verifyItemHistories(context.pmPath, { ids })), ids.join()).toEqual(["pm-absent:item_busy"]);
      // A second file of an item is no finding of its own while a writer is at work on it.
      const copyOf = path.join(context.pmPath, "issues", `${id}.toon`);
      await writeFile(copyOf, "title: [unterminated\n");
      expect((await verifyItemHistories(context.pmPath)).findings).toContainEqual(expect.objectContaining({ id, path: `issues/${id}.toon`, code: "item_busy" }));
      await rm(copyOf);
      await making();
      await writeFile(itemOf(context, id), item);
      expect(await verifyItemHistories(context.pmPath, { ids: [other] })).toMatchObject({ ok: true });
      await held();
      // A lock nobody can read, or one that is being written, may belong to a writer as well.
      const lock = path.join(context.pmPath, "locks", `${id}.lock`);
      await writeFile(lock, "{");
      await expect(readBetweenWrites({ ...state, waitMs: 30 }, async () => "read")).rejects.toMatchObject({ code: "lock_conflict" });
      await rm(lock);
      // What fails only because a writer stood in between is tried again, and what fails for good is thrown.
      let attempts = 0;
      const recovered = readBetweenWrites(state, async () => {
        attempts += 1;
        if (attempts > 1) return "whole";
        await appendFile(streamOf(context, id), "\n");
        throw new Error("half of a record");
      });
      await expect(recovered).resolves.toBe("whole");
      await expect(readBetweenWrites(state, () => Promise.reject(new Error("for good")))).rejects.toThrow("for good");
      // A commit that outlives its lease holds the cleanup gate until it ends, and one that is taken back leaves no history.
      const owner = JSON.stringify({ ...(JSON.parse(lockText) as object), created_at: "2020-01-01T00:00:00.000Z" });
      await writeFile(lock, owner);
      await expect(readBetweenWrites({ ...state, waitMs: 30 }, async () => "read")).resolves.toBe("read");
      await mkdir(`${lock}.stale-cleanup`);
      await expect(readBetweenWrites({ ...state, waitMs: 30 }, async () => "read")).rejects.toMatchObject({ code: "lock_conflict" });
      await utimes(`${lock}.stale-cleanup`, 0, 0);
      await expect(readBetweenWrites({ ...state, waitMs: 30 }, async () => "read")).resolves.toBe("read");
      const { host_identity: host, process_start_identity: start } = JSON.parse(lockText) as { host_identity?: string; process_start_identity?: string };
      const gateOwner = (pid: number): Promise<void> => writeFile(path.join(`${lock}.stale-cleanup`, "owner.json"), JSON.stringify({ pid, token: "gate", host_identity: host, process_start_identity: start }));
      await gateOwner(process.pid);
      await expect(readBetweenWrites({ ...state, waitMs: 30 }, async () => "read")).rejects.toMatchObject({ code: "lock_conflict" });
      await gateOwner(2 ** 22 + 3);
      // Where nothing names the host and the start of a process, its age and its number decide, as for who takes the lock.
      const old = (): Promise<void> => utimes(`${lock}.stale-cleanup`, 0, 0);
      await old();
      await expect(readBetweenWrites({ ...state, waitMs: 30 }, async () => "read")).resolves.toBe("read");
      const plainOwner = (pid: number, extra: object = {}): Promise<void> => writeFile(path.join(`${lock}.stale-cleanup`, "owner.json"), JSON.stringify({ pid, token: "gate", ...extra }));
      for (const [pid, extra, isOver] of [[2 ** 22 + 3, {}, true], [process.pid, {}, false], [2 ** 22 + 3, { host_identity: "another" }, false]] as const) {
        await plainOwner(pid, extra);
        await old();
        const look = readBetweenWrites({ ...state, waitMs: 30 }, async () => "read");
        if (isOver) await expect(look).resolves.toBe("read");
        else await expect(look).rejects.toMatchObject({ code: "lock_conflict" });
      }
      // A gate that was left behind can be gone, and that of another commit be there, between two looks.
      await plainOwner(2 ** 22 + 3);
      await old();
      const observe = fs.lstat.bind(fs) as (...args: unknown[]) => Promise<{ ino: number }>;
      let generation = 0;
      const replacing = vi.spyOn(fs, "lstat").mockImplementation((async (...args: unknown[]) => {
        const stats = await observe(...args);
        return args[0] === `${lock}.stale-cleanup` ? Object.assign(stats, { ino: (generation += 1) }) : stats;
      }) as never);
      await expect(readBetweenWrites({ ...state, waitMs: 30 }, async () => "read")).rejects.toMatchObject({ code: "lock_conflict" });
      replacing.mockRestore();
      const lstat = fs.lstat.bind(fs) as (...args: unknown[]) => Promise<never>;
      const hiding = vi.spyOn(fs, "lstat").mockImplementation(((...args: unknown[]) => (args[0] === `${lock}.stale-cleanup` ? Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" })) : lstat(...args))) as typeof fs.lstat);
      await expect(readBetweenWrites({ ...state, waitMs: 30 }, async () => "read")).rejects.toMatchObject({ code: "lock_conflict" });
      hiding.mockRestore();
      await rm(`${lock}.stale-cleanup`, { recursive: true });
      await writeFile(`${lock}.stale-cleanup`, "no gate");
      await expect(readBetweenWrites({ ...state, waitMs: 30 }, async () => "read")).rejects.toMatchObject({ code: "lock_conflict" });
      await rm(`${lock}.stale-cleanup`);
      await rm(lock);
      let looks = 0;
      const takenBack = await readBetweenWrites(state, async () => {
        looks += 1;
        if (looks === 1) {
          await writeFile(itemOf(context, id), item.replace("a comment", "never kept"));
          await writeFile(itemOf(context, id), item);
        }
        return looks;
      });
      expect(takenBack).toBe(2);
      // A history that changes while it is read is read again.
      let reads = 0;
      const settled = await readBetweenWrites(state, async () => {
        reads += 1;
        if (reads === 1) await appendFile(streamOf(context, id), "\n");
        return reads;
      });
      expect(settled).toBe(2);
    });
  }, 60_000);
});
