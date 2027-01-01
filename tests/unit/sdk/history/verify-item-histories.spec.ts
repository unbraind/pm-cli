/** GH-1970: many histories are verified with the receipts of the strict check, and the verdict stays that of verifyHistoryEntries. */
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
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
        expect(report, attempt).toMatchObject({ ok: false, checked: 8 });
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
      const requested = await verifyItemHistories(context.pmPath, { ids: [broken, "absent", moved] });
      expect(codesOf(requested).sort()).toEqual([`${broken}:item_unreadable`, "pm-absent:item_missing", `${moved}:history_item_mismatch`].sort());
      expect(requested).toMatchObject({ ok: false, checked: 1 });
      // Nobody can say whether a folder that cannot be listed holds a damaged item.
      await rename(path.join(context.pmPath, "issues"), path.join(context.pmPath, "issues-away")).catch(() => undefined);
      await writeFile(path.join(context.pmPath, "issues"), "no folder");
      expect(codesOf(await verifyItemHistories(context.pmPath, { ids: [] }))).toEqual([]);
      expect(codesOf(await verifyItemHistories(context.pmPath))).toContain("null:item_folder_unreadable");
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

      const held = await acquireLock(context.pmPath, id, 60, "writer", false, false, 0);
      await expect(readBetweenWrites(context.pmPath, id, 30, async () => "read")).rejects.toMatchObject({ code: "lock_conflict" });
      await held();
      // A history that changes while it is read is read again.
      let reads = 0;
      const settled = await readBetweenWrites(context.pmPath, id, 5_000, async () => {
        reads += 1;
        if (reads === 1) await appendFile(streamOf(context, id), "\n");
        return reads;
      });
      expect(settled).toBe(2);
    });
  }, 60_000);
});
