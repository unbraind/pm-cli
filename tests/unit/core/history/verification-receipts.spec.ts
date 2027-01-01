/**
 * pm-29ymfn: a strict scan replays only what no receipt covers, and its verdict is the
 * one of a full replay for every damaged, reordered, shortened or foreign stream.
 */
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scanHistoryDrift, scanItemHistoryDrift } from "../../../../src/core/history/drift-scan.js";
import { continueHistoryChain, verifyHistoryChainWithVersion } from "../../../../src/core/history/replay.js";
import { digestStreamBytes, HISTORY_VERIFICATION_RECEIPTS_PATH, matchHistoryVerificationReceipt, sealHistoryVerificationReceipt, type HistoryVerificationReceipt } from "../../../../src/core/history/verification-receipts.js";
import { listAllItemMetadataWithBody } from "../../../../src/core/store/item-store.js";
import { getHistoryPath } from "../../../../src/core/store/paths.js";
import type { HistoryEntry } from "../../../../src/types/index.js";
import { createTestItemId } from "../../../helpers/itemFactory.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

interface Stored { format: number; release: string; runtime: string; streams: Record<string, HistoryVerificationReceipt> }
const receiptsFile = (context: TempPmContext): string => path.join(context.pmPath, HISTORY_VERIFICATION_RECEIPTS_PATH);
const readReceipts = async (context: TempPmContext): Promise<Stored> => JSON.parse(await readFile(receiptsFile(context), "utf8")) as Stored;
const linesOf = (text: string): string[] => text.split("\n").filter(Boolean);
const entriesOf = (text: string): HistoryEntry[] => linesOf(text).map((line) => JSON.parse(line) as HistoryEntry);
const scan = async (context: TempPmContext) => scanHistoryDrift(context.pmPath, await listAllItemMetadataWithBody(context.pmPath));

/** An item with a history of several entries, and a second one. */
async function seed(context: TempPmContext): Promise<{ id: string; other: string; stream: string }> {
  const id = createTestItemId(context, { title: "Long-lived" });
  const other = createTestItemId(context, { title: "Another" });
  for (const title of ["Second", "Third", "Fourth"]) expect((await context.runCliInProcess(["update", id, "--title", title, "--json"])).code).toBe(0);
  return { id, other, stream: getHistoryPath(context.pmPath, id) };
}

describe("receipts of history verification", () => {
  it("gives the verdict of a full replay for whatever happened to a verified stream", async () => {
    await withTempPmPath(async (context) => {
      const { id, other, stream } = await seed(context);
      const clean = await readFile(stream, "utf8");
      const foreign = await readFile(getHistoryPath(context.pmPath, other), "utf8");
      const lines = linesOf(clean);
      const last = entriesOf(clean).at(-1)!;
      const damages: Record<string, string> = {
        "a changed byte in the verified part": clean.replace("Second", "Sekond"),
        "two lines in another order": `${[lines[0], lines[2], lines[1], lines[3]].join("\n")}\n`,
        "a stream cut behind a line": `${lines.slice(0, -1).join("\n")}\n`,
        "a stream cut inside a line": clean.slice(0, -40),
        "the stream of another item": foreign,
        "an empty stream": "\n",
        "an appended entry that does not follow": `${clean}${JSON.stringify({ ...last, before_hash: "0".repeat(64) })}\n`,
        "an appended entry with a wrong result": `${clean}${JSON.stringify({ ...last, before_hash: last.after_hash, patch: [] , after_hash: "0".repeat(64) })}\n`,
        "an appended second creation": `${clean}${lines[0]}\n`,
        "an appended line that is no record": `${clean}{"op":"update"}\n`,
        "an appended entry behind a byte order mark": `${clean}\uFEFF${lines[0]}\n`,
        "a changed byte before an appended entry": `${clean.replace("Second", "Sekond")}${lines.at(-1)}\n`,
      };
      for (const [damage, content] of Object.entries(damages)) {
        await writeFile(stream, clean);
        await rm(receiptsFile(context), { force: true });
        expect((await scan(context)).driftedItems, damage).toEqual([]);
        expect((await readReceipts(context)).streams[id], damage).toMatchObject({ bytes: Buffer.byteLength(clean), sha256: digestStreamBytes(Buffer.from(clean)) });
        await writeFile(stream, content);
        const withReceipts = await scan(context);
        await rm(receiptsFile(context), { force: true });
        const inFull = await scan(context);
        expect(withReceipts, damage).toEqual(inFull);
        expect(inFull.driftedItems, damage).toEqual([id]);
      }
    });
  }, 60_000);

  it("replays only what was appended, and moves the receipt along", async () => {
    await withTempPmPath(async (context) => {
      const { id, stream } = await seed(context);
      await scan(context);
      const first = (await readReceipts(context)).streams[id]!;
      expect((await context.runCliInProcess(["comments", id, "--add", "one more", "--json"])).code).toBe(0);
      expect(await readReceipts(context)).toMatchObject({ streams: { [id]: first } });
      expect((await scan(context)).driftedItems).toEqual([]);
      const moved = (await readReceipts(context)).streams[id]!;
      const raw = await readFile(stream);
      expect(moved).toEqual({ ...first, bytes: raw.length, sha256: digestStreamBytes(raw), after_hash: entriesOf(raw.toString("utf8")).at(-1)!.after_hash, seal: expect.any(String) });

      // Hashes inside the prefix are not computed again: bytes vouch for them, which these entries no longer have.
      const entries = entriesOf(raw.toString("utf8"));
      const unproven = entries.map((entry, index) => (index === 1 ? { ...entry, before_hash: "0".repeat(64) } : entry));
      expect(verifyHistoryChainWithVersion(unproven).ok).toBe(false);
      expect(continueHistoryChain(unproven, { entries: 4, item_hash_version: first.item_hash_version })).toEqual({ ok: true, errors: [], item_hash_version: first.item_hash_version });
      // A prefix that does not lead to its recorded hash, or cannot be applied, is walked in full.
      for (const patch of [[{ op: "add", path: "/metadata/tags", value: ["stays"] }], [{ op: "replace", path: "/metadata/absent/deep", value: 1 }], [{ op: "remove", path: "/body" }]] as HistoryEntry["patch"][]) {
        const broken = entries.map((entry, index) => (index === 1 ? { ...entry, patch } : entry));
        expect(continueHistoryChain(broken, { entries: 4, item_hash_version: first.item_hash_version })).toEqual(verifyHistoryChainWithVersion(broken));
      }
    });
  }, 60_000);

  it("agrees with a full walk behind every prefix, also for entries of an older pm that name no epoch", async () => {
    await withTempPmPath(async (context) => {
      const { stream } = await seed(context);
      const current = entriesOf(await readFile(stream, "utf8"));
      const plain = current.map(({ ts, author, op, patch, before_hash, after_hash }) => ({ ts, author, op, patch, before_hash, after_hash }) as HistoryEntry);
      const turned = plain.map((entry, index) => (index === 3 ? { ...entry, after_hash: "0".repeat(64) } : entry));
      for (const entries of [current, plain, [...current.slice(0, 2), ...plain.slice(2)], [...plain.slice(0, 2), ...current.slice(2)], turned]) {
        const inFull = verifyHistoryChainWithVersion(entries);
        for (let known = 1; known < entries.length; known += 1) {
          const accepted = verifyHistoryChainWithVersion(entries.slice(0, known));
          expect(accepted.ok).toBe(true);
          expect(continueHistoryChain(entries, { entries: known, item_hash_version: accepted.item_hash_version! })).toEqual(inFull);
        }
      }
      expect(verifyHistoryChainWithVersion(turned).ok).toBe(false);
    });
  }, 60_000);

  it("drops what a patch sets beside the item and its body, as a full walk does", async () => {
    await withTempPmPath(async (context) => {
      const { stream } = await seed(context);
      const [created, ...rest] = entriesOf(await readFile(stream, "utf8")).map(({ ts, author, op, patch, before_hash, after_hash }) => ({ ts, author, op, patch, before_hash, after_hash }) as HistoryEntry);
      const extended = { ...created!, patch: [...created!.patch, { op: "add", path: "/extra", value: 1 }] } as HistoryEntry;
      const removes = { ...rest[0]!, patch: [{ op: "remove", path: "/extra" }], before_hash: created!.after_hash, after_hash: created!.after_hash } as HistoryEntry;
      const accepted = verifyHistoryChainWithVersion([extended]);
      expect(accepted.ok).toBe(true);
      const inFull = verifyHistoryChainWithVersion([extended, removes]);
      expect(inFull.errors).toEqual(["verify_failed:patch_apply_failed:entry_2"]);
      expect(continueHistoryChain([extended, removes], { entries: 1, item_hash_version: accepted.item_hash_version! })).toEqual(inFull);
    });
  });

  it("reads the receipts only for a stream that has to be verified", async () => {
    await withTempPmPath(async (context) => {
      const { id } = await seed(context);
      const items = await listAllItemMetadataWithBody(context.pmPath);
      const quick = () => scanHistoryDrift(context.pmPath, items, { cacheHitVerification: "metadata" });
      await quick();
      await writeFile(receiptsFile(context), "left alone");
      expect((await quick()).driftedItems).toEqual([]);
      expect(await readFile(receiptsFile(context), "utf8")).toBe("left alone");
      await writeFile(getHistoryPath(context.pmPath, id), "{}\n");
      expect((await quick()).driftedItems).toEqual([id]);
    });
  });

  it.skipIf(process.platform === "win32")("neither waits for a pipe in place of the file nor replaces it", async () => {
    await withTempPmPath(async (context) => {
      await seed(context);
      await mkdir(path.dirname(receiptsFile(context)), { recursive: true });
      execFileSync("mkfifo", [receiptsFile(context)]);
      expect((await scan(context)).driftedItems).toEqual([]);
      expect((await stat(receiptsFile(context))).isFIFO()).toBe(true);
    });
  });

  it("covers only complete lines, so that a line the next write continues is replayed", () => {
    const stream = Buffer.from("one\ntwo\n");
    const of = (bytes: number): HistoryVerificationReceipt => ({ bytes, sha256: digestStreamBytes(stream.subarray(0, bytes)), after_hash: "x", item_hash_version: 3, hash_algorithm: "sha256" });
    const match = (receipt?: HistoryVerificationReceipt) => matchHistoryVerificationReceipt(receipt, stream, digestStreamBytes(stream));
    expect([match(), match(of(8)), match(of(4)), match(of(3)), match({ ...of(8), bytes: 9 }), match({ ...of(4), sha256: "x" }), match({ ...of(8), sha256: "x" })]).toEqual(["none", "all", "prefix", "none", "none", "none", "none"]);
  });

  it("takes no receipt of another release or format, of another stream, or from a damaged file", async () => {
    await withTempPmPath(async (context) => {
      const { id, other, stream } = await seed(context);
      await scan(context);
      const stored = await readReceipts(context);
      expect(Object.keys(stored.streams).sort()).toEqual([id, other].sort());
      // A forged verdict is told by the finding a full replay makes: the receipt covers a damaged stream.
      const damaged = Buffer.from((await readFile(stream, "utf8")).replace("Second", "Sekond"));
      await writeFile(stream, damaged);
      const sealed = (receipt: object): object => ({ ...receipt, seal: sealHistoryVerificationReceipt(receipt as HistoryVerificationReceipt) });
      const own = { ...stored.streams[id]!, bytes: damaged.length, sha256: digestStreamBytes(damaged) };
      const forged = { ...stored, streams: { ...stored.streams, [id]: sealed(own) } };
      const verdictWith = async (content: string): Promise<string[]> => {
        await writeFile(receiptsFile(context), content);
        return (await scan(context)).driftedItems;
      };
      expect(await verdictWith(JSON.stringify(forged))).toEqual([]);
      for (const content of [
        JSON.stringify({ ...forged, release: "2020.1.1" }), JSON.stringify({ ...forged, runtime: "v1.0.0" }), JSON.stringify({ ...forged, format: 0 }), JSON.stringify({ ...forged, streams: null }), "{", "null",
        JSON.stringify({ ...stored, streams: { [id]: stored.streams[other], [other]: stored.streams[id] } }),
        ...[sealed({ ...own, hash_algorithm: "md5" }), sealed({ ...own, item_hash_version: 99 }), sealed({ ...own, bytes: 0 }), { ...sealed(own), after_hash: "0".repeat(64) }, own, null, "x"].map((receipt) => JSON.stringify({ ...forged, streams: { [id]: receipt } })),
      ]) expect(await verdictWith(content), content.slice(0, 80)).toEqual([id]);
      // The recheck of one item under its lock takes none at all.
      await writeFile(receiptsFile(context), JSON.stringify(forged));
      const item = (await listAllItemMetadataWithBody(context.pmPath)).find((entry) => entry.id === id)!;
      expect((await scanItemHistoryDrift(context.pmPath, item)).chainMismatches).toEqual([id]);
    });
  }, 60_000);

  it("takes no receipt that was written in another time zone", async () => {
    await withTempPmPath(async (context) => {
      await seed(context);
      const written = async (zone: string): Promise<string> => {
        vi.stubEnv("TZ", zone);
        await scan(context);
        return (await readReceipts(context)).runtime;
      };
      try {
        const [utc, york] = [await written("UTC"), await written("America/New_York")];
        expect([utc.endsWith(" UTC"), york.endsWith(" America/New_York")]).toEqual([true, true]);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  it("does not take a healthy stream for damaged because of a field of its receipt that was", async () => {
    await withTempPmPath(async (context) => {
      const { id, stream } = await seed(context);
      // A blank line at the end is no record, and the stream keeps its receipt.
      await appendFile(stream, "\n");
      await scan(context);
      const stored = await readReceipts(context);
      for (const damage of [{ after_hash: "0".repeat(64) }, { after_hash: "" }, { item_hash_version: 2 }, { hash_algorithm: "sha512" }]) {
        await writeFile(receiptsFile(context), JSON.stringify({ ...stored, streams: { ...stored.streams, [id]: { ...stored.streams[id]!, ...damage } } }));
        expect((await scan(context)).driftedItems, JSON.stringify(damage)).toEqual([]);
        expect((await readReceipts(context)).streams[id]).toEqual(stored.streams[id]);
      }
    });
  }, 60_000);

  it("drops the receipt of a deleted item, and never fails because the file cannot be written", async () => {
    await withTempPmPath(async (context) => {
      const { id, other, stream } = await seed(context);
      await scan(context);
      expect((await context.runCliInProcess(["delete", other, "--json"])).code).toBe(0);
      await scan(context);
      expect(Object.keys((await readReceipts(context)).streams)).toEqual([id]);
      await rm(receiptsFile(context));
      await mkdir(path.join(receiptsFile(context), "in the way"), { recursive: true });
      expect((await scan(context)).driftedItems).toEqual([]);
      await appendFile(stream, "{}\n");
      expect((await scan(context)).driftedItems).toEqual([id]);
    });
  }, 60_000);
});
