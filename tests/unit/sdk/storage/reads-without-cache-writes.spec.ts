/**
 * pm-gh1971: a client with `cacheWrites: false` leaves the tracker exactly as it is, whatever state its caches are in,
 * and returns what every other client returns.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { getBackgroundTestRunStatus, listBackgroundTestRuns, stopBackgroundTestRun } from "../../../../src/core/test/background-runs.js";
import { normalizeRuntimeSchemaSettings, resolveRuntimeStatusRegistry } from "../../../../src/core/schema/runtime-schema.js";
import { _testOnly as summarySeams } from "../../../../src/core/history/stream-summary.js";
import { getTestRunRecordPath } from "../../../../src/core/store/paths.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { scanStorageIntegrity } from "../../../../src/sdk/governance/storage-integrity.js";
import { runReindex } from "../../../../src/sdk/governance/reindex.js";
import { listMutationEvents, PmClient, RelationshipEventStore, runWithoutCacheWrites, verifyItemHistories } from "../../../../src/sdk/index.js";
import { readWorkspaceContextSignals } from "../../../../src/sdk/context-signal-store.js";
import { readContextUsageAffinity, recordContextUsageDelivery, recordContextUsageServing, recordContextUsageTouch } from "../../../../src/sdk/context-usage.js";
import { readWorkspaceMemory } from "../../../../src/sdk/workspace-memory.js";
import { clearItemMetadataEnvelopeMemo, listAllDocumentCandidatesCached } from "../../../../src/core/store/item-metadata-cache.js";
import { createTestItemId } from "../../../helpers/itemFactory.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

/** A folder and every entry below it with its kind, mode, inode, times and bytes: also a file that was written and removed again changes the folder. */
async function snapshot(root: string, folder = ""): Promise<string[]> {
  if (folder === "") {
    const { mode, ino, mtimeNs, ctimeNs } = await lstat(root, { bigint: true });
    return [[".", mode, ino, mtimeNs, ctimeNs].join(" "), ...(await snapshot(root, "."))];
  }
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

  it("change nothing either where only some trackers have a cache to write: a large one, one with relationships, one with a test run that ended", async () => {
    await withTempPmPath(async (context) => {
      const [first, second] = [createTestItemId(context, { title: "First" }), createTestItemId(context, { title: "Second" })];
      const store = await RelationshipEventStore.open({ pmRoot: context.pmPath, nodes: [first, second] });
      await store.append({ eventId: "event-1", relationshipId: "relation-1", action: "add", edge: { source: first, target: second, kind: "related" }, author: "someone", timestamp: "2027-01-01T00:00:00.000Z" });
      const items = await new PmClient({ pmRoot: context.pmPath }).listAllItemMetadataLight();
      const run = { id: "run-ended", kind: "single", status: "running", worker_pid: 2 ** 22 + 1, child_pid: 2 ** 22 + 2, created_at: "2027-01-01T00:00:00.000Z", updated_at: "2027-01-01T00:00:00.000Z", started_at: "2027-01-01T00:00:00.000Z", command: [], command_args: [], stdout_path: "", stderr_path: "", result_path: "", request: {} };
      await mkdir(path.dirname(getTestRunRecordPath(context.pmPath, run.id)), { recursive: true });
      await writeFile(getTestRunRecordPath(context.pmPath, run.id), JSON.stringify(run));
      const client = new PmClient({ pmRoot: context.pmPath });
      await client.graph("index", {}, { rebuild: true });
      const others: Record<string, () => Promise<unknown>> = {
        graphWithIndex: () => client.graph("impact", { id: first }),
        boundedActivity: () => client.run("activity", { options: { limit: "1", from: "2000-01-01T00:00:00.000Z" } }),
        workspaceMemory: () => readWorkspaceMemory(items, { pmRoot: context.pmPath, minimumItems: 1, now: "2027-01-01T00:00:00.000Z", statusRegistry: resolveRuntimeStatusRegistry(normalizeRuntimeSchemaSettings(undefined)) }),
        relationshipVersion: () => store.currentVersion(),
        missingTracker: async () => (await RelationshipEventStore.open({ pmRoot: path.join(context.pmPath, "absent"), nodes: [] })).currentVersion(),
        relationshipStore: () => RelationshipEventStore.open({ pmRoot: context.pmPath, nodes: [first, second] }),
        testRuns: () => listBackgroundTestRuns(context.pmPath, {}),
        testRun: () => getBackgroundTestRunStatus(context.pmPath, run.id),
      };
      // A tracker large enough for a summary of its histories, which have not changed for a while.
      for (const restore of [summarySeams.setMinimumStreams(1), summarySeams.setWallClock(() => Date.now() + 10_000)]) onTestFinished(restore);
      const before = await snapshot(context.pmPath);
      await expect(runWithoutCacheWrites(() => RelationshipEventStore.open({ pmRoot: path.join(context.pmPath, "settings.json", "below"), nodes: [] }))).rejects.toMatchObject({ code: "ENOTDIR" });
      for (const [name, read] of Object.entries(others)) {
        const quiet = await runWithoutCacheWrites(read);
        expect(await snapshot(context.pmPath), name).toEqual(before);
        if (name === "relationshipVersion") expect(quiet).toBe(1);
        if (name === "testRun") expect(quiet).toMatchObject({ run: { status: "failed" } });
      }
      // Without the scope they write: all but those that find what an earlier look left in the process or in the file.
      for (const [name, read] of Object.entries(others).filter(([other]) => !["testRuns", "graphWithIndex"].includes(other))) {
        const earlier = await snapshot(context.pmPath);
        await read();
        expect(await snapshot(context.pmPath), name).not.toEqual(earlier);
      }
    });
  }, 60_000);

  it("rank by the items as they are, not by what an index still says, and read many histories without opening all at once", async () => {
    await withTempPmPath(async (context) => {
      const ids = Array.from({ length: 40 }, (_, index) => createTestItemId(context, { title: `Ranked ${index}`, priority: "2" }));
      const ordinary = new PmClient({ pmRoot: context.pmPath });
      const ranking = async (client: PmClient) => {
        const { recommended } = (await client.next({ explainRanking: true })) as unknown as { recommended: { id: string } };
        return recommended;
      };
      await ranking(ordinary);
      const item = path.join(context.pmPath, "tasks", `${ids[7]}.toon`);
      await writeFile(item, (await readFile(item, "utf8")).replace("priority: 2", "priority: 0"));
      await rm(path.join(runtimeOf(context), "history-event-index.sqlite"), { force: true });
      let [open, most] = [0, 0];
      const original = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<never>;
      const reading = vi.spyOn(fs, "readFile").mockImplementation((async (...args: unknown[]) => {
        most = Math.max(most, (open += 1));
        return original(...args).finally(() => { open -= 1; });
      }) as typeof fs.readFile);
      const quiet = await ranking(new PmClient({ pmRoot: context.pmPath, cacheWrites: false })).finally(() => reading.mockRestore());
      expect(most).toBeLessThanOrEqual(33);
      expect(quiet).toEqual(await ranking(ordinary));
      expect(quiet.id).toBe(ids[7]);
    });
  }, 120_000);

  it("use what is stored about items that did not change, and name another source for those that did", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Seen", priority: "2" });
      const ordinary = new PmClient({ pmRoot: context.pmPath });
      const statusRegistry = resolveRuntimeStatusRegistry(normalizeRuntimeSchemaSettings(undefined));
      const derived = async () => {
        const items = await ordinary.listAllItemMetadataLight();
        const { snapshot, cache_status: signals } = await readWorkspaceContextSignals(items, { pmRoot: context.pmPath, now: "2027-01-01T00:00:00.000Z", statusRegistry } as never);
        const memory = await readWorkspaceMemory(items, { pmRoot: context.pmPath, minimumItems: 1, now: "2027-01-01T00:00:00.000Z", statusRegistry });
        return { signals, source: snapshot.source, cursor: snapshot.source_cursor, memory: memory.cache_status, warnings: memory.warnings };
      };
      const warm = await derived();
      expect(warm).toMatchObject({ signals: "rebuilt", source: "derived_index", memory: "rebuilt" });
      expect(await runWithoutCacheWrites(derived)).toEqual({ ...warm, signals: "fresh", memory: "fresh" });
      const item = path.join(context.pmPath, "tasks", `${id}.toon`);
      await writeFile(item, (await readFile(item, "utf8")).replace("priority: 2", "priority: 0"));
      const quiet = await runWithoutCacheWrites(derived);
      expect(quiet).toMatchObject({ signals: "rebuilt", source: "scan_fallback", memory: "rebuilt", warnings: ["workspace_memory_stale"] });
      expect(quiet.cursor).not.toBe(warm.cursor);
      // A listing behind a read that found another item does not go back to the index, whatever the size that lets one skip the files.
      await ordinary.listAllItemMetadataLight();
      const { schema } = await readSettings(context.pmPath);
      const folders = { Task: "tasks" };
      const titles = async (options: object): Promise<string[]> => (await listAllDocumentCandidatesCached(context.pmPath, "toon", folders, undefined, schema, { derivedIndexMinimumItems: 1, ...options })).map(({ metadata }) => metadata.title);
      await titles({});
      await writeFile(item, (await readFile(item, "utf8")).replace("title: Seen", "title: Seen again"));
      expect(await runWithoutCacheWrites(() => titles({}))).toEqual(["Seen"]);
      expect(await runWithoutCacheWrites(async () => [await titles({ forceSourceScan: true }), await titles({})])).toEqual([["Seen again"], ["Seen again"]]);
      const serving = { pmRoot: context.pmPath, author: "someone", surface: "next" as const, profile: "balanced", rows: [{ id, rank: 1, included: true }] };
      expect(await runWithoutCacheWrites(() => recordContextUsageServing(serving))).toBeNull();
      const receipt = await recordContextUsageServing(serving);
      expect(receipt).toMatchObject({ recorded_item_ids: [id] });
      await recordContextUsageDelivery({ pmRoot: context.pmPath, receipt, deliveredItemIds: [id], resultOmitted: false });
      await recordContextUsageTouch({ pmRoot: context.pmPath, author: "someone", itemId: id, intent: "update" });
      // What was recorded before counts for a read that records nothing itself.
      const affinity = () => readContextUsageAffinity({ pmRoot: context.pmPath, author: "someone" });
      const recorded = await affinity();
      expect(recorded.serving_events).toBe(1);
      expect(await runWithoutCacheWrites(affinity)).toEqual(recorded);
    });
  }, 60_000);

  it("take an index with a damaged list of changes for none", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Changed later" });
      const client = new PmClient({ pmRoot: context.pmPath, noExtensions: true });
      await client.listAllComplete();
      const { context_fingerprint: fingerprint, source_cursor: cursor, directory_signatures: folders, version } = JSON.parse(await readFile(path.join(runtimeOf(context), "metadata-cache.json"), "utf8")) as Record<string, unknown>;
      await writeFile(path.join(runtimeOf(context), "metadata-cache-delta.json"), JSON.stringify({ version, context_fingerprint: fingerprint, base_source_cursor: cursor, source_cursor: "later", directory_signatures: folders, changes: { [path.join("tasks", `${id}.toon`)]: null } }));
      clearItemMetadataEnvelopeMemo();
      // A scan that only asks the index leaves it as it is, and a listing replaces it.
      const { schema } = await readSettings(context.pmPath);
      const damaged = await snapshot(context.pmPath);
      expect((await scanStorageIntegrity(context.pmPath, new Set([id]), { Task: "tasks" }, { schema })).unreadable_item_files).toEqual([]);
      expect(await snapshot(context.pmPath)).toEqual(damaged);
      await expect(client.schemaAddField("after_damage")).resolves.toMatchObject({ registered: true });
      expect((await client.listAllItemMetadataLight()).map((item) => item.id)).toEqual([id]);
    });
  }, 60_000);

  it("leave work that is asked to write as it is for any other client", async () => {
    await withTempPmPath(async (context) => {
      const [changed, removed, edited] = [createTestItemId(context, { title: "Changed" }), createTestItemId(context, { title: "Removed" }), createTestItemId(context, { title: "Edited" })];
      const [client, other] = [new PmClient({ pmRoot: context.pmPath, cacheWrites: false }), new PmClient({ pmRoot: context.pmPath })];
      await other.listAllComplete();
      const stream = (id: string): string => path.join(context.pmPath, "history", `${id}.jsonl`);
      await rm(stream(changed));
      const update = await client.update(changed, { title: "Changed here" });
      expect(update.warnings).toContain(`history_stream_auto_created:${changed}`);
      await client.delete(removed);
      expect((await other.listAllItemMetadataLight()).map(({ title }) => title).sort()).toEqual(["Changed here", "Edited"]);
      await client.restore(edited, "1");

      const run = { id: "run-stopped", kind: "single", status: "running", worker_pid: 2 ** 22 + 1, created_at: "2027-01-01T00:00:00.000Z", updated_at: "2027-01-01T00:00:00.000Z" };
      await mkdir(path.dirname(getTestRunRecordPath(context.pmPath, run.id)), { recursive: true });
      await writeFile(getTestRunRecordPath(context.pmPath, run.id), JSON.stringify(run));
      await runWithoutCacheWrites(() => stopBackgroundTestRun(context.pmPath, run.id));
      expect(JSON.parse(await readFile(getTestRunRecordPath(context.pmPath, run.id), "utf8"))).toMatchObject({ status: "failed" });
      // The wish to end it at once arrives as well.
      const worker = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      onTestFinished(() => void worker.kill("SIGKILL"));
      const ended = new Promise((resolve) => { worker.once("exit", (_code, signal) => resolve(signal)); });
      await writeFile(getTestRunRecordPath(context.pmPath, run.id), JSON.stringify({ ...run, worker_pid: worker.pid }));
      await expect(runWithoutCacheWrites(() => stopBackgroundTestRun(context.pmPath, run.id, true))).resolves.toMatchObject({ signal_sent: "SIGKILL" });
      const signal = await ended;
      if (process.platform !== "win32") expect(signal).toBe("SIGKILL");

      const item = path.join(context.pmPath, "tasks", `${edited}.toon`);
      await writeFile(item, (await readFile(item, "utf8")).replace("Edited", "Edited by hand"));
      await runWithoutCacheWrites(() => runReindex({ mode: "keyword" }, { path: context.pmPath }));
      const index = JSON.parse(await readFile(path.join(runtimeOf(context), "metadata-cache.json"), "utf8")) as { entries: Record<string, { metadata: { title: string } }> };
      expect(index.entries[path.join("tasks", `${edited}.toon`)]!.metadata.title).toBe("Edited by hand");
      expect(await client.graph("index", {}, { rebuild: true })).toMatchObject({ action: "rebuilt", state: "fresh" });
    });
  }, 60_000);
});
