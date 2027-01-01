/**
 * pm-gh1971: a client with `cacheWrites: false` leaves the tracker exactly as it is, whatever state its caches are in,
 * and returns what every other client returns.
 */
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listMutationEvents, PmClient, runWithoutCacheWrites, verifyItemHistories } from "../../../../src/sdk/index.js";
import { clearItemMetadataEnvelopeMemo } from "../../../../src/core/store/item-metadata-cache.js";
import { createTestItemId } from "../../../helpers/itemFactory.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

/** Every entry below a folder with its kind, mode, inode, times and bytes: also a file that was written and removed again changes the folder. */
async function snapshot(root: string, folder = ""): Promise<string[]> {
  const entries = (await readdir(path.join(root, folder))).sort();
  const rows = await Promise.all(entries.map(async (name) => {
    const place = path.posix.join(folder, name);
    const stats = await lstat(path.join(root, place), { bigint: true });
    const row = [place, stats.mode, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join(" ");
    if (stats.isDirectory()) return [row, ...(await snapshot(root, place))];
    return [`${row} ${createHash("sha256").update(await readFile(path.join(root, place))).digest("hex")}`];
  }));
  return rows.flat();
}

/** One of each read a package or an agent makes. */
function reads(client: PmClient, context: TempPmContext, id: string): Record<string, () => Promise<unknown>> {
  return {
    list: () => client.list(),
    listAllComplete: () => client.listAllComplete({ includeBody: true }),
    listAllItemMetadataLight: () => client.listAllItemMetadataLight(),
    search: () => client.search("fixture", { full: true }),
    get: () => client.get(id, { full: true }),
    next: () => client.next(),
    context: () => client.context(),
    aggregate: () => client.aggregate({ groupBy: "type", count: true }),
    stats: () => client.stats(),
    duplicates: () => client.duplicates(),
    comments: () => client.comments(id),
    files: () => client.files(id),
    filesLookup: () => client.filesLookup({ paths: ["src/a.ts"] }),
    deps: () => client.deps(id),
    graphAudit: () => client.graph("audit"),
    graphImpact: () => client.graph("impact", { id }),
    history: () => client.run("history", { id, options: { verify: true } }),
    activity: () => client.run("activity", { options: { limit: "5" } }),
    events: () => client.run("events", { options: { limit: "5" } }),
    validate: () => client.run("validate", { options: {} }),
    health: () => client.run("health", { options: {} }),
    schemaList: () => client.schemaList(),
    packageManage: () => client.run("package-manage", { options: { offline: true } }),
    readItemRevision: () => client.readItemRevision(id),
    verifyItemHistories: () => client.verifyItemHistories(),
    listMutationEvents: () => runWithoutCacheWrites(() => listMutationEvents({ pmRoot: context.pmPath, limit: 5 })),
    verifyItemHistoriesFunction: () => verifyItemHistories(context.pmPath, { cacheWrites: false }),
  };
}

const runtimeOf = (context: TempPmContext): string => path.join(context.pmPath, "runtime");

/** What the caches can look like when a read comes: each step prepares the tracker, with the writes of its caches. */
const CACHE_STATES: Record<string, (context: TempPmContext, id: string) => Promise<void>> = {
  valid: async () => undefined,
  "older than an item": async (context, id) => {
    const file = path.join(context.pmPath, "tasks", `${id}.toon`);
    await writeFile(file, (await readFile(file, "utf8")).replace("A fixture", "An edited fixture"));
  },
  damaged: async (context) => {
    const entries = await readdir(runtimeOf(context), { withFileTypes: true });
    await Promise.all(entries.filter((entry) => entry.isFile()).map((entry) => writeFile(path.join(runtimeOf(context), entry.name), "{\"damaged\":")));
  },
  missing: async (context) => rm(runtimeOf(context), { recursive: true, force: true }),
};

describe("reads that write no cache", () => {
  for (const [state, prepare] of Object.entries(CACHE_STATES)) {
    it(`change no byte, no time and no folder when the caches are ${state}`, async () => {
      await withTempPmPath(async (context) => {
        const id = createTestItemId(context, { title: "A fixture" });
        createTestItemId(context, { title: "Another fixture" });
        // A read reports a history that is gone, and any other client would create it.
        const orphan = createTestItemId(context, { title: "A fixture without history" });
        const warm = new PmClient({ pmRoot: context.pmPath });
        for (const read of Object.values(reads(warm, context, id))) await read();
        await listMutationEvents({ pmRoot: context.pmPath });
        await rm(path.join(context.pmPath, "history", `${orphan}.jsonl`));
        await prepare(context, id);
        clearItemMetadataEnvelopeMemo();
        const client = new PmClient({ pmRoot: context.pmPath, cacheWrites: false });
        const before = await snapshot(context.pmPath);
        for (const [name, read] of Object.entries(reads(client, context, id))) {
          await read().catch((error: unknown) => { throw new Error(`${name} refused the tracker`, { cause: error }); });
          expect(await snapshot(context.pmPath), name).toEqual(before);
        }
      });
    }, 120_000);
  }
});
