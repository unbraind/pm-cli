/** GH-1967: a page of history events hashes the streams that changed since their digest was taken, and no other. */
import fs, { appendFile, chmod, mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendHistoryEntry } from "../../../../src/core/history/history.js";
import { readHistoryEventIndexPage, rebuildHistoryEventIndex } from "../../../../src/core/history/event-index.js";
import { HISTORY_STREAM_DIGESTS_RELATIVE_PATH, HistoryStreamDigests, _testOnly } from "../../../../src/core/history/stream-digests.js";
import { _testOnly as observation, serializeStreamRecords } from "../../../../src/core/history/stream-observation.js";
import { runWithoutCacheWrites } from "../../../../src/core/store/cache-write-scope.js";
import { listMutationEvents } from "../../../../src/sdk/mutation-events.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

const STREAMS = 70;
const nameOf = (index: number): string => `pm-s${String(index).padStart(3, "0")}`;
const streamOf = (context: TempPmContext, index: number): string => path.join(context.pmPath, "history", `${nameOf(index)}.jsonl`);
const digestsOf = (context: TempPmContext): string => path.join(context.pmPath, HISTORY_STREAM_DIGESTS_RELATIVE_PATH);
const entry = (index: number, op = "create") => ({ ts: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(), author: "reader", op, patch: [], before_hash: "before", after_hash: "after" });

/** Run a read and name the streams whose bytes it took. */
async function streamsReadBy<T>(read: () => Promise<T>): Promise<{ result: T; streams: string[] }> {
  const streams: string[] = [];
  const spies = (["open", "readFile"] as const).map((name) => {
    const original = fs[name].bind(fs) as (...args: unknown[]) => Promise<never>;
    return vi.spyOn(fs, name).mockImplementation(((...args: unknown[]) => {
      if (String(args[0]).endsWith(".jsonl") && String(args[0]).includes("history")) streams.push(path.basename(String(args[0]), ".jsonl"));
      return original(...args);
    }) as never);
  });
  try {
    return { result: await read(), streams: streams.sort() };
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
}

async function seed(context: TempPmContext): Promise<void> {
  await mkdir(path.join(context.pmPath, "history"), { recursive: true });
  for (let index = 0; index < STREAMS; index += 1) await appendHistoryEntry(streamOf(context, index), entry(index));
  expect(await rebuildHistoryEventIndex(context.pmPath)).toBe(true);
}

/** What a new process knows: nothing but the files. */
const startProcess = (): void => _testOnly.forgetTrackers();
const settle = (): (() => void) => observation.setWallClock(() => Date.now() + 10_000);

let undo: Array<() => void> = [];
beforeEach(() => {
  startProcess();
  undo = [_testOnly.setBytesWorthStoring(1), settle()];
});
afterEach(() => undo.reverse().forEach((restore) => restore()));

describe("digests of unchanged history streams", () => {
  it("reads every stream for the first page, none for the next, and only the changed one after a write", async () => {
    await withTempPmPath(async (context) => {
      await seed(context);
      const first = await streamsReadBy(() => listMutationEvents({ pmRoot: context.pmPath, limit: 2 }));
      expect(first.streams).toHaveLength(STREAMS);
      const second = await streamsReadBy(() => listMutationEvents({ pmRoot: context.pmPath, since: first.result.next_cursor, limit: 2 }));
      expect(second.streams).toEqual([]);
      expect(second.result.events.map(({ item_id: id }) => id)).toEqual([nameOf(2), nameOf(3)]);
      expect([first.result.source, second.result.source]).toEqual(["derived_index", "derived_index"]);

      startProcess();
      // A process that took one digest itself keeps it beside the stored ones.
      await (await HistoryStreamDigests.open(context.pmPath, 1, true)).read(nameOf(0));
      const fresh = await streamsReadBy(() => listMutationEvents({ pmRoot: context.pmPath, limit: 1 }));
      expect(fresh.streams).toEqual([]);
      expect(fresh.result.source).toBe("derived_index");

      await appendHistoryEntry(streamOf(context, 5), entry(200, "update"));
      const changed = await streamsReadBy(() => listMutationEvents({ pmRoot: context.pmPath, since: entry(200).ts }));
      expect(changed.streams).toEqual([nameOf(5)]);
      expect(changed.result.events).toMatchObject([{ item_id: nameOf(5), type: "update" }]);
      expect(changed.result.source).toBe("derived_index");
    });
  });

  it("notices a hand edit that keeps the size and the modification time", async () => {
    await withTempPmPath(async (context) => {
      await seed(context);
      // A whole second, which a time that is set again hits exactly.
      const time = 1_700_000_000;
      await utimes(streamOf(context, 7), time, time);
      await listMutationEvents({ pmRoot: context.pmPath });
      const { mtimeNs, size } = await stat(streamOf(context, 7), { bigint: true });
      await writeFile(streamOf(context, 7), (await readFile(streamOf(context, 7), "utf8")).replace("create", "crEate"));
      await utimes(streamOf(context, 7), time, time);
      expect(await stat(streamOf(context, 7), { bigint: true })).toMatchObject({ mtimeNs, size });
      for (const read of ["in the same process", "in a new one"]) {
        const page = await listMutationEvents({ pmRoot: context.pmPath, type: "crEate" });
        expect(page.events.map(({ item_id: id }) => id), read).toEqual([nameOf(7)]);
        startProcess();
      }
    });
  });

  it("keeps a digest for the file it was taken from, whatever the path leads to meanwhile", async () => {
    await withTempPmPath(async (context) => {
      await seed(context);
      const other = path.join(context.tempRoot, "other.jsonl");
      await writeFile(other, (await readFile(streamOf(context, 3), "utf8")).replace("create", "crEate"));
      const open = fs.open.bind(fs);
      const redirected = vi.spyOn(fs, "open").mockImplementationOnce(() => open(other, "r"));
      const digests = await HistoryStreamDigests.open(context.pmPath, 1, true);
      const misled = await digests.read(nameOf(3));
      redirected.mockRestore();
      expect(await digests.read(nameOf(3))).not.toMatchObject({ content_hash: misled!.content_hash });
    });
  });

  it("does not trust the digest of a stream that had just changed", async () => {
    await withTempPmPath(async (context) => {
      // The time stands still, however long the preparation takes.
      const now = Date.now();
      undo.push(observation.setWallClock(() => now));
      await seed(context);
      for (let page = 0; page < 2; page += 1) expect((await streamsReadBy(() => listMutationEvents({ pmRoot: context.pmPath, limit: 1 }))).streams).toHaveLength(STREAMS);
      await expect(stat(digestsOf(context))).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  it("reads the streams again when the stored digests are damaged, foreign or from someone else", async () => {
    await withTempPmPath(async (context) => {
      await seed(context);
      await listMutationEvents({ pmRoot: context.pmPath });
      const stored = await readFile(digestsOf(context), "utf8");
      const digest = { signature: "1:2:3", byte_size: 1, content_hash: "a".repeat(64) };
      const rows = (row: unknown): string => serializeStreamRecords({ ..._testOnly.DIGESTS_FORMAT, encode: () => row }, new Map([["pm-s000", digest]]));
      const damages = ["", "null", "{}", stored.replace(/"version":1/u, "\"version\":2"), stored.replace(/[0-9a-f]{64}"\]/u, `${"0".repeat(64)}"]`), rows("text"), rows(["1:2:3", 1]), rows([1, 1, "a".repeat(64)]), rows(["1:2:3", -1, "a".repeat(64)]), rows(["1:2:3", 1, "short"])];
      for (const damage of damages) {
        await writeFile(digestsOf(context), damage);
        startProcess();
        const { result, streams } = await streamsReadBy(() => runWithoutCacheWrites(() => listMutationEvents({ pmRoot: context.pmPath, limit: 1 })));
        expect(streams, damage.slice(0, 60)).toHaveLength(STREAMS);
        expect(result.events, damage.slice(0, 60)).toHaveLength(1);
      }
      if (process.platform === "win32") return;
      // Another account could write it, and hide what it must not change.
      await writeFile(digestsOf(context), stored);
      await chmod(digestsOf(context), 0o666);
      startProcess();
      expect((await streamsReadBy(() => listMutationEvents({ pmRoot: context.pmPath, limit: 1 }))).streams).toHaveLength(STREAMS);
    });
  });

  it("loads what is stored for all histories however few they are, and for a selection only when it is large", async () => {
    await withTempPmPath(async (context) => {
      await seed(context);
      await listMutationEvents({ pmRoot: context.pmPath });
      // The stored file describes every history of the tracker, so it is larger than the selection alone would allow.
      const stored = new Map(Object.entries((JSON.parse(await readFile(digestsOf(context), "utf8")) as { streams: Record<string, never> }).streams));
      for (let index = STREAMS; index < 600; index += 1) {
        await writeFile(streamOf(context, index), "");
        stored.set(nameOf(index), stored.get(nameOf(0))!);
      }
      await writeFile(digestsOf(context), serializeStreamRecords({ ..._testOnly.DIGESTS_FORMAT, encode: (row) => row }, stored));
      expect((await stat(digestsOf(context))).size).toBeGreaterThan(4096 + 64 * 1024);
      for (const [size, hashed] of [[64, 0], [63, 63]] as const) {
        startProcess();
        const selection = Array.from({ length: size }, (_, index) => nameOf(index));
        const { result, streams } = await streamsReadBy(() => readHistoryEventIndexPage(context.pmPath, { stream_ids: selection, limit: 1 }));
        expect(result.result, String(size)).not.toBeNull();
        expect(streams, String(size)).toHaveLength(hashed);
      }
    });
    await withTempPmPath(async (context) => {
      for (let index = 0; index < 3; index += 1) await appendHistoryEntry(streamOf(context, index), entry(index));
      await rebuildHistoryEventIndex(context.pmPath);
      await listMutationEvents({ pmRoot: context.pmPath });
      startProcess();
      expect((await streamsReadBy(() => listMutationEvents({ pmRoot: context.pmPath, item: nameOf(1) }))).streams).toEqual([nameOf(1)]);
      expect((await streamsReadBy(() => listMutationEvents({ pmRoot: context.pmPath }))).streams).toEqual([]);
    });
  });

  it("stores digests only when they save more than they cost, and only of streams that exist", async () => {
    await withTempPmPath(async (context) => {
      undo.push(_testOnly.setBytesWorthStoring(1_000_000));
      await seed(context);
      await listMutationEvents({ pmRoot: context.pmPath });
      await expect(stat(digestsOf(context))).rejects.toMatchObject({ code: "ENOENT" });
      undo.push(_testOnly.setBytesWorthStoring(1));
      // A read of some streams knows nothing about the others.
      await listMutationEvents({ pmRoot: context.pmPath, item: nameOf(1) });
      await expect(stat(digestsOf(context))).rejects.toMatchObject({ code: "ENOENT" });
      await rm(streamOf(context, 0));
      await rebuildHistoryEventIndex(context.pmPath);
      await listMutationEvents({ pmRoot: context.pmPath });
      expect(Object.keys((JSON.parse(await readFile(digestsOf(context), "utf8")) as { streams: object }).streams)).toHaveLength(STREAMS - 1);
    });
  });

  it("answers for absent streams and for names that are none, and keeps the digests of a few trackers", async () => {
    await withTempPmPath(async (context) => {
      await seed(context);
      const digests = await HistoryStreamDigests.open(context.pmPath, 1, true);
      expect(await digests.read("../settings")).toBeNull();
      // Such a name makes the whole projection doubtful, so the histories answer.
      expect(await readHistoryEventIndexPage(context.pmPath, { stream_ids: ["../settings"], limit: 1 })).toMatchObject({ result: null });
      expect(await digests.read("pm-absent")).toMatchObject({ byte_size: 0 });
      const known = await digests.read(nameOf(0));
      await appendFile(streamOf(context, 0), "\n");
      expect(await digests.read(nameOf(0))).not.toEqual(known);
      for (let tracker = 0; tracker < 9; tracker += 1) await HistoryStreamDigests.open(path.join(context.tempRoot, `other-${tracker}`), 64, true);
      const { streams } = await streamsReadBy(async () => (await HistoryStreamDigests.open(context.pmPath, 1, true)).read(nameOf(1)));
      expect(streams).toEqual([nameOf(1)]);
      // A stream that grows between the two looks has no digest.
      const handle = await fs.open(streamOf(context, 2), "r");
      const opening = vi.spyOn(fs, "open").mockResolvedValueOnce({ stat: () => handle.stat({ bigint: true }), readFile: async () => Buffer.from("other"), close: async () => undefined } as never);
      expect(await (await HistoryStreamDigests.open(context.pmPath, 1, true)).read(nameOf(2))).toBeNull();
      await handle.close();
      opening.mockRejectedValueOnce(Object.assign(new Error("denied"), { code: "EACCES" }));
      await expect((await HistoryStreamDigests.open(context.pmPath, 1, true)).read(nameOf(2))).rejects.toMatchObject({ code: "EACCES" });
      opening.mockRestore();
    });
  });
});
