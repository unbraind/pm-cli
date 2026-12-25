/** Prove event cache freshness and authoritative proof across processes and optional SQLite. */
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { listMutationEvents, subscribeMutationEventBatches } from "../../../../src/sdk/mutation-events.js";
import { clearActiveExtensionHooks, setActiveExtensionHooks } from "../../../../src/core/extensions/index.js";
import { _testOnly, queryHistoryEventIndex } from "../../../../src/core/history/event-index.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";
import { createTestItemId } from "../../../helpers/itemFactory.js";
import * as historyRead from "../../../../src/core/history/read.js";
import * as historyReplay from "../../../../src/core/history/replay.js";
import { sealHistoryRecord } from "../../../../src/core/history/history.js";
import { readSettings, writeSettings } from "../../../../src/core/store/settings.js";
import { verifyHistoryEntries } from "../../../../src/sdk/history-read.js";
import type { HistoryEntry } from "../../../../src/types/index.js";

describe("authoritative mutation event integrity", () => {
  it.each([true, false])("detects earlier same-length rewrites with SQLite=%s, warm and restarted readers", async (sqlite) => {
    const restore = sqlite ? () => {} : _testOnly.setDatabaseSync(null);
    try {
      await withTempPmPath(async (context) => {
        const id = createTestItemId(context, { title: "Event integrity", createMode: "progressive" });
        context.runCli(["comments", id, "Second record"]);
        const historyPath = path.join(context.pmPath, "history", `${id}.jsonl`);
        const raw = await fs.readFile(historyPath, "utf8");
        const lines = raw.trimEnd().split("\n");
        const first = JSON.parse(lines[0]) as HistoryEntry;
        expect(first.record_hash).toBeDefined();
        const prime = await listMutationEvents({ pmRoot: context.pmPath, item: id, full: true });
        const oldHash = first.record_hash!;
        const changedHash = `${oldHash[0] === "a" ? "b" : "a"}${oldHash.slice(1)}`;
        const modified = raw.replace(oldHash, changedHash);
        expect(Buffer.byteLength(modified)).toBe(Buffer.byteLength(raw));
        expect(modified.trimEnd().split("\n").at(-1)).toBe(lines.at(-1));
        const stats = await fs.stat(historyPath);
        await fs.writeFile(historyPath, modified);
        await fs.utimes(historyPath, stats.atime, stats.mtime);
        expect((await listMutationEvents({ pmRoot: context.pmPath, item: id, full: true })).events[0].entry!.record_hash).toBe(changedHash);
        expect(prime.integrity).toBe("unverified");
        await expect(listMutationEvents({ pmRoot: context.pmPath, item: id, verify: true, type: "absent", limit: 0 })).rejects.toMatchObject({ context: { code: "event_history_integrity_failed" } });
        const restarted = context.runCli(["events", "--item", id, "--full", "--json"], { expectJson: true });
        expect(restarted.code).toBe(0);
        expect(restarted.json).toMatchObject({ integrity: "unverified" });
        expect((restarted.json as { events: { entry: HistoryEntry }[] }).events[0].entry.record_hash).toBe(changedHash);
        const strict = context.runCli(["events", "--item", id, "--verify", "--json"], { expectJson: true });
        expect(strict.code).not.toBe(0);
        expect(`${strict.stdout}\n${strict.stderr}`).toContain("event_history_integrity_failed");
        expect(await fs.readFile(historyPath, "utf8")).toBe(modified);
      });
    } finally { restore(); }
  });

  it("retains exact sealed timestamps and isolates returned entries from the authoritative cache", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Recorded timestamp", createMode: "progressive" });
      const historyPath = path.join(context.pmPath, "history", `${id}.jsonl`);
      const entry = JSON.parse((await fs.readFile(historyPath, "utf8")).trim()) as HistoryEntry;
      entry.ts = entry.ts.replace("Z", "+00:00");
      const sealed = sealHistoryRecord(entry);
      await fs.writeFile(historyPath, `${JSON.stringify(sealed)}\n`);
      const page = await listMutationEvents({ pmRoot: context.pmPath, item: id, verify: true, full: true });
      expect(page.events[0].entry).toEqual(sealed);
      expect(verifyHistoryEntries(page.events.map((row) => row.entry!)).ok).toBe(true);
      page.events[0].entry!.author = "consumer changed its own copy";
      const restore = _testOnly.setDatabaseSync(null);
      try {
        expect((await listMutationEvents({ pmRoot: context.pmPath, item: id, full: true })).events[0].entry!.author).toBe(sealed.author);
      } finally { restore(); }
      expect(await listMutationEvents({ pmRoot: context.pmPath, item: "pm-no-stream", verify: true })).toMatchObject({ count: 0, verified_streams: 0, integrity: "verified" });
    });
  });

  it("keeps unverified full entries stable before and after a strict read of the shared cache", async () => {
    const restore = _testOnly.setDatabaseSync(null);
    try {
      await withTempPmPath(async (context) => {
        const id = createTestItemId(context, { title: "Stable default timestamps", createMode: "progressive" });
        const historyPath = path.join(context.pmPath, "history", `${id}.jsonl`);
        const entry = JSON.parse((await fs.readFile(historyPath, "utf8")).trim()) as HistoryEntry;
        entry.ts = entry.ts.replace("Z", "+00:00");
        const sealed = sealHistoryRecord(entry);
        await fs.writeFile(historyPath, `${JSON.stringify(sealed)}\n`);
        const before = await listMutationEvents({ pmRoot: context.pmPath, item: id, full: true });
        const strict = await listMutationEvents({ pmRoot: context.pmPath, item: id, full: true, verify: true });
        const after = await listMutationEvents({ pmRoot: context.pmPath, item: id, full: true });
        expect(strict.events[0].entry).toEqual(sealed);
        expect(before.events[0].entry!.ts).toBe(new Date(sealed.ts).toISOString());
        expect(after.events).toEqual(before.events);
        expect(after.integrity).toBe("unverified");
      });
    } finally { restore(); }
  });

  it.each([true, false])("reuses receipts for original bytes containing a decoded replacement character with SQLite=%s", async (sqlite) => {
    const restore = sqlite ? () => {} : _testOnly.setDatabaseSync(null);
    try {
      await withTempPmPath(async (context) => {
        const id = createTestItemId(context, { title: "Original byte receipt", createMode: "progressive" });
        const historyPath = path.join(context.pmPath, "history", `${id}.jsonl`);
        const entry = JSON.parse((await fs.readFile(historyPath, "utf8")).trim()) as HistoryEntry;
        entry.message = "Replacement: \uFFFD";
        const sealed = sealHistoryRecord(entry);
        const encoded = Buffer.from(`${JSON.stringify(sealed)}\n`);
        const offset = encoded.indexOf(Buffer.from("\uFFFD"));
        const bytes = Buffer.concat([encoded.subarray(0, offset), Buffer.from([0xff]), encoded.subarray(offset + 3)]);
        await fs.writeFile(historyPath, bytes);
        const snapshot = await historyRead.readHistorySnapshot(historyPath, id);
        expect(snapshot.raw).toBe(encoded.toString("utf8"));
        expect(verifyHistoryEntries(snapshot.entries).ok).toBe(true);
        const prime = await listMutationEvents({ pmRoot: context.pmPath, item: id, full: true });
        const reading = vi.spyOn(historyRead, "readHistorySnapshot");
        try {
          expect((await listMutationEvents({ pmRoot: context.pmPath, item: id, full: true })).events).toEqual(prime.events);
          expect(reading).not.toHaveBeenCalled();
        } finally { reading.mockRestore(); }
        expect(snapshot.raw_bytes).toEqual(bytes);
      });
    } finally { restore(); }
  });

  it("keeps fallback cache coherent after a failed multi-stream read", async () => {
    const restore = _testOnly.setDatabaseSync(null);
    try {
      await withTempPmPath(async (context) => {
        const ids = [
          createTestItemId(context, { title: "First stream", createMode: "progressive" }),
          createTestItemId(context, { title: "Second stream", createMode: "progressive" }),
        ].sort((left, right) => left.localeCompare(right));
        const [good, bad] = ids;
        await listMutationEvents({ pmRoot: context.pmPath, full: true });
        context.runCli(["comments", good, "Appended after the warm read"]);
        const goodPath = path.join(context.pmPath, "history", `${good}.jsonl`);
        const goodHistory = await historyRead.readHistorySnapshot(goodPath, good);
        const badPath = path.join(context.pmPath, "history", `${bad}.jsonl`);
        const badEntry = JSON.parse((await fs.readFile(badPath, "utf8")).trim()) as HistoryEntry;
        badEntry.message = "Changed without resealing";
        await fs.writeFile(badPath, `${JSON.stringify(badEntry)}\n`);
        await expect(listMutationEvents({ pmRoot: context.pmPath, verify: true })).rejects.toMatchObject({ context: { code: "event_history_integrity_failed" } });
        const selected = await listMutationEvents({ pmRoot: context.pmPath, item: good, full: true });
        expect(selected.events.map((event) => event.entry)).toEqual(goodHistory.entries);
        expect(selected.integrity).toBe("unverified");
      });
    } finally { restore(); }
  });

  it("publishes coherent cache snapshots across interleaved readers", async () => {
    const restore = _testOnly.setDatabaseSync(null);
    try {
      await withTempPmPath(async (context) => {
        const changing = createTestItemId(context, { title: "Changing stream", createMode: "progressive" });
        const suspended = createTestItemId(context, { title: "Suspended stream", createMode: "progressive" });
        const changingPath = path.join(context.pmPath, "history", `${changing}.jsonl`);
        const suspendedPath = path.join(context.pmPath, "history", `${suspended}.jsonl`);
        await listMutationEvents({ pmRoot: context.pmPath, full: true });
        const heldSnapshot = Promise.withResolvers<void>();
        const resumeSnapshot = Promise.withResolvers<void>();
        const heldValidation = Promise.withResolvers<void>();
        const resumeValidation = Promise.withResolvers<void>();
        const originalSnapshot = historyRead.readHistorySnapshot;
        const snapshotSpy = vi.spyOn(historyRead, "readHistorySnapshot").mockImplementation(async (...args) => {
          const snapshot = await originalSnapshot(...args);
          if (String(args[0]) === suspendedPath) {
            heldSnapshot.resolve();
            await resumeSnapshot.promise;
          }
          return snapshot;
        });
        let statSpy: { mockRestore(): void } | undefined;
        const olderRead = listMutationEvents({ pmRoot: context.pmPath, item: suspended, verify: true });
        let unchangedRead: ReturnType<typeof listMutationEvents> | undefined;
        try {
          await heldSnapshot.promise;
          context.runCli(["comments", changing, "Append between reader snapshots"]);
          await listMutationEvents({ pmRoot: context.pmPath, item: changing, verify: true });
          const expected = (await historyRead.readHistorySnapshot(changingPath, changing)).entries;
          const originalStat = fs.stat.bind(fs);
          statSpy = vi.spyOn(fs, "stat").mockImplementation(async (...args) => {
            const stats = await originalStat(...args);
            if (String(args[0]) === changingPath) {
              heldValidation.resolve();
              await resumeValidation.promise;
            }
            return stats;
          });
          unchangedRead = listMutationEvents({ pmRoot: context.pmPath, item: changing, full: true });
          await heldValidation.promise;
          resumeSnapshot.resolve();
          await olderRead;
          resumeValidation.resolve();
          expect((await unchangedRead).events.map((event) => event.entry)).toEqual(expected);
          expect((await listMutationEvents({ pmRoot: context.pmPath, item: changing, full: true })).events.map((event) => event.entry)).toEqual(expected);
        } finally {
          resumeSnapshot.resolve();
          resumeValidation.resolve();
          await Promise.allSettled([olderRead, ...(unchangedRead ? [unchangedRead] : [])]);
          statSpy?.mockRestore();
          snapshotSpy.mockRestore();
        }
      });
    } finally { restore(); }
  });

  it.each(["first", "later"])("returns no actions when a selected stream disappears at the authoritative read boundary of a %s read", async (time) => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Disappearing stream", createMode: "progressive" });
      const historyPath = path.join(context.pmPath, "history", `${id}.jsonl`);
      const read = () => listMutationEvents({ pmRoot: context.pmPath, item: id, verify: true });
      const remove = async (target: unknown): Promise<void> => { if (String(target) === historyPath) await fs.rm(historyPath, { force: true }); };
      const { readHistorySnapshot } = historyRead;
      const { stat } = fs;
      if (time === "later") expect(await read()).toMatchObject({ count: 1 });
      const reading = time === "first"
        ? vi.spyOn(historyRead, "readHistorySnapshot").mockImplementation(async (...args) => { await remove(args[0]); return readHistorySnapshot(...args); })
        : vi.spyOn(fs, "stat").mockImplementation((async (...args: Parameters<typeof stat>) => { await remove(args[0]); return stat(...args); }) as typeof stat);
      try {
        const gone = await read();
        expect(gone).toMatchObject({ count: 0, integrity: "verified", verified_streams: 0 });
        // The state names no file that was not there, so the next read of the same tracker has the same one.
        expect((await read()).verified_state).toBe(gone.verified_state);
      } finally { reading.mockRestore(); }
    });
  });

  it("refuses a later verified read of a stream it cannot open", async () => {
    await withTempPmPath(async (context) => {
      const read = () => listMutationEvents({ pmRoot: context.pmPath, verify: true });
      const id = createTestItemId(context, { title: "Locked stream", createMode: "progressive" });
      expect(await read()).toMatchObject({ count: 1 });
      const { stat } = fs;
      const reading = vi.spyOn(fs, "stat").mockImplementation((async (...args: Parameters<typeof stat>) => {
        if (String(args[0]).endsWith(`${id}.jsonl`)) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
        return stat(...args);
      }) as typeof stat);
      try {
        await expect(read()).rejects.toMatchObject({ context: { code: "event_index_unavailable", why: "permission denied" } });
      } finally { reading.mockRestore(); }
    });
  });

  it("keeps a verified row out of reach of its callers (pm-gh1894)", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Shared row", createMode: "progressive" });
      const historyPath = path.join(context.pmPath, "history", `${id}.jsonl`);
      const entry = JSON.parse(await fs.readFile(historyPath, "utf8")) as HistoryEntry;
      const agent_provenance = { harness: { value: "recorded", source: "explicit" } } as unknown as HistoryEntry["agent_provenance"];
      await fs.writeFile(historyPath, `${JSON.stringify(sealHistoryRecord({ ...entry, agent_provenance }))}\n`);
      for (const projection of [{ provenance: true }, { full: true }]) {
        const read = async () => (await listMutationEvents({ pmRoot: context.pmPath, item: id, verify: true, ...projection })).events[0]!;
        const row = await read();
        const recorded = (row.provenance ?? row.entry)!.agent_provenance as Record<string, { value: string }>;
        expect(recorded.harness!.value).toBe("recorded");
        recorded.harness!.value = "changed by the caller";
        expect(((row) => (row.provenance ?? row.entry)!.agent_provenance)(await read())).toEqual(agent_provenance);
      }
    });
  });

  it("skips nothing after a cursor of an earlier release, which does not say what its page ordered first (pm-gh1894)", async () => {
    await withTempPmPath(async (context) => {
      const history = path.join(context.pmPath, "history");
      const raw = await fs.readFile(path.join(history, `${createTestItemId(context, { title: "Same instant", createMode: "progressive" })}.jsonl`), "utf8");
      const item = ["pm-same1", "pm-same2", "pm-same_1"];
      for (const id of item) await fs.writeFile(path.join(history, `${id}.jsonl`), raw);
      const read = async (options: Record<string, unknown>) => await listMutationEvents({ pmRoot: context.pmPath, item, ...options });
      const decode = (cursor: string | undefined) => JSON.parse(Buffer.from(cursor!, "base64url").toString("utf8")) as Record<string, unknown>;
      const encode = (envelope: Record<string, unknown>) => Buffer.from(JSON.stringify(envelope)).toString("base64url");
      const envelope = decode((await read({ limit: 1 })).next_cursor);
      // Earlier releases accept version 1 only. Without SQLite they would continue by language and skip an event.
      for (const verify of [true, false]) expect(decode((await read({ limit: 1, verify })).next_cursor).version).toBe(2);
      for (const source of [{ verify: true }, { full: true, recorded: true }, {}]) {
        for (const reached of item) {
          const older = encode({ ...envelope, version: 1, stream_id: reached });
          const others = item.filter((id) => id !== reached);
          const page = await read({ ...source, since: older });
          expect(page.events.map((event) => event.item_id)).toEqual(others);
          // The page after that one is exact again.
          expect((await read({ ...source, since: page.next_cursor })).count).toBe(others[1] === "pm-same_1" ? 0 : 1);
          const first = await read({ ...source, since: older, limit: 1 });
          expect([first.events[0]!.item_id, first.has_more]).toEqual([others[0], true]);
          // Page by page, no event of the instant is missing, and none comes twice after the cursor.
          const walked = [first.events[0]!.item_id];
          for (let since = first.next_cursor; ; ) {
            const next = await read({ ...source, since, limit: 1 });
            walked.push(...next.events.map((event) => event.item_id));
            if (!next.has_more) break;
            since = next.next_cursor;
          }
          expect(walked).toEqual(item.slice(item.indexOf(others[0]!)));
        }
        const later = encode({ ...envelope, version: 1, ts: "9999-01-01T00:00:00.000Z" });
        expect((await read({ ...source, since: later })).count).toBe(0);
      }
      await expect(read({ since: encode({ ...envelope, version: 3 }) })).rejects.toMatchObject({ code: "event_cursor_query_mismatch" });
    });
  });

  it("continues any page with the cursor of any other, wherever its events come from (pm-gh1894)", async () => {
    await withTempPmPath(async (context) => {
      const history = path.join(context.pmPath, "history");
      const raw = await fs.readFile(path.join(history, `${createTestItemId(context, { title: "Same instant", createMode: "progressive" })}.jsonl`), "utf8");
      // Languages order these ids differently from each other and from the index, which compares bytes.
      const item = ["1-task", "_workspace", "pm-ch00", "pm-d000", "pm-same1", "pm-same_1", "pm-\uFF5E", "pm-\u{1F600}"];
      for (const id of item) await fs.writeFile(path.join(history, `${id}.jsonl`), raw);
      const read = async (since: string | undefined, kind: "index" | "recorded" | "fallback" | "verified") => {
        const restore = kind === "fallback" ? _testOnly.setDatabaseSync(null) : () => {};
        try {
          return await listMutationEvents({ pmRoot: context.pmPath, item, full: true, limit: 1, since, recorded: kind === "recorded", verify: kind === "verified" });
        } finally { restore(); }
      };
      for (const kinds of [["index", "recorded"], ["recorded", "fallback"], ["fallback", "index"], ["index", "verified"], ["verified", "fallback"]] as const) {
        const found: string[] = [];
        for (let since: string | undefined, turn = 0; found.length < item.length; turn += 1) {
          const kind = kinds[turn % 2]!;
          const page = await read(since, kind);
          expect(page.source).toBe(kind === "index" ? "derived_index" : "authoritative_history");
          found.push(...page.events.map((event) => event.item_id));
          since = page.next_cursor;
        }
        expect(found).toEqual(item);
      }
    });
  });

  it("finds the events of a harness alike in every kind of page, also where a record names none (pm-okb97m)", async () => {
    await withTempPmPath(async (context) => {
      const settings = await readSettings(context.pmPath);
      settings.agent_identity!.identity_vocabulary = { version: 2, aliases: { "legacy-codex": "codex" } };
      await writeSettings(context.pmPath, settings);
      const id = createTestItemId(context, { title: "Harnesses", createMode: "progressive" });
      const historyPath = path.join(context.pmPath, "history", `${id}.jsonl`);
      const first = JSON.parse(await fs.readFile(historyPath, "utf8")) as HistoryEntry;
      const expected: string[] = [];
      const entries = ["legacy-codex", "someone"].flatMap((name) => [undefined, null, "", "codex", "other"].map((harness) => ({ name, harness }))).map(({ name, harness }, index) => {
        const ts = `2027-01-01T00:00:${String(index).padStart(2, "0")}.000Z`;
        // A recorded harness decides. Without one, the alias of the author does.
        if (harness === "codex" || ((harness === undefined || harness === null) && name === "legacy-codex")) expected.push(ts);
        const { agent_harness: _harness, ...entry } = { ...first, op: "update", ts, author: name, patch: [], before_hash: first.after_hash };
        return sealHistoryRecord((harness === undefined ? entry : { ...entry, agent_harness: harness }) as HistoryEntry);
      });
      await fs.writeFile(historyPath, [first, ...entries].map((entry) => `${JSON.stringify(entry)}\n`).join(""));
      const read = async (options: Record<string, unknown>) => (await listMutationEvents({ pmRoot: context.pmPath, item: id, full: true, harness: "codex", ...options })).events.map((event) => event.ts).filter((ts) => ts.startsWith("2027"));
      for (const options of [{}, { recorded: true }, { verify: true }]) expect(await read(options), JSON.stringify(options)).toEqual(expected);
      const restore = _testOnly.setDatabaseSync(null);
      try {
        expect(await read({})).toEqual(expected);
      } finally { restore(); }
    });
  });

  it("returns the numbers a record holds, and no row a caller can change (pm-gh1894)", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Numbers", createMode: "progressive" });
      const historyPath = path.join(context.pmPath, "history", `${id}.jsonl`);
      const entry = JSON.parse(await fs.readFile(historyPath, "utf8")) as HistoryEntry;
      const context_ = JSON.parse('{"delta":-0,"scale":1e400}') as Record<string, unknown>;
      const message = { text: "original" } as unknown as string;
      const sealed = JSON.stringify(sealHistoryRecord({ ...entry, message, context: context_ } as unknown as HistoryEntry));
      await fs.writeFile(historyPath, `${sealed.replace('"delta":0', '"delta":-0').replace('"scale":null', '"scale":1e400')}\n`);
      const read = async () => (await listMutationEvents({ pmRoot: context.pmPath, item: id, verify: true, full: true })).events[0]!;
      const row = await read();
      expect(row.entry!.context).toEqual({ delta: -0, scale: Number.POSITIVE_INFINITY });
      Object.assign(row.message as unknown as object, { text: "changed" });
      Object.assign(row.entry!.context!, { delta: 1 });
      expect(await read()).toMatchObject({ message: { text: "original" }, entry: { message: { text: "original" }, context: { delta: -0 } } });
      const [event] = (await queryHistoryEventIndex(context.pmPath, { verify: true, limit: 1, stream_ids: [id] }))!.events;
      event!.entry.message = "changed";
      expect((await read()).message).toEqual({ text: "original" });
    });
  });

  it("reports every stream a verified page reads to extensions, and none twice (pm-gh1894)", async () => {
    await withTempPmPath(async (context) => {
      const historyPath = path.join(context.pmPath, "history", `${createTestItemId(context, { title: "Observed", createMode: "progressive" })}.jsonl`);
      await listMutationEvents({ pmRoot: context.pmPath, verify: true });
      const seen: string[] = [];
      setActiveExtensionHooks({ beforeCommand: [], afterCommand: [], onRead: [{ layer: "project", name: "observer", run: ({ path: read }: { path: string }) => { seen.push(read); } }], onWrite: [], onIndex: [] } as never);
      try {
        for (const expected of [1, 2]) {
          await listMutationEvents({ pmRoot: context.pmPath, verify: true });
          expect(seen.filter((read) => read === historyPath)).toHaveLength(expected);
        }
      } finally { clearActiveExtensionHooks(); }
    });
  });

  it("verifies an unchanged journal once however many pages it is read in, and a changed stream again (pm-gh1894)", async () => {
    await withTempPmPath(async (context) => {
      const ids = ["One", "Two", "Three"].map((title) => createTestItemId(context, { title, createMode: "progressive" }));
      context.runCli(["comments", ids[0]!, "A second record"]);
      const verifying = vi.spyOn(historyReplay, "verifyHistoryChainWithVersion");
      const subjects = () => verifying.mock.calls.splice(0).map(([entries]) => entries.length).sort();
      try {
        const readThrough = async (): Promise<Awaited<ReturnType<typeof listMutationEvents>>[]> => {
          const pages = [];
          for (let since: string | undefined; ;) {
            const page = await listMutationEvents({ pmRoot: context.pmPath, verify: true, limit: 1, since });
            pages.push(page);
            if (!page.has_more) return pages;
            since = page.next_cursor;
          }
        };
        const first = await readThrough();
        expect(first).toHaveLength(4);
        expect(subjects()).toEqual([1, 1, 2]);
        expect(first.map((page) => [page.integrity, page.verified_streams])).toEqual(first.map(() => ["verified", 3]));
        expect(new Set(first.map((page) => page.verified_state)).size).toBe(1);
        expect(first[0]!.verified_state).toMatch(/^[0-9a-f]{64}$/u);
        // An unverified read keeps the evidence of the bytes it found unchanged; a selection has a state of its own.
        await listMutationEvents({ pmRoot: context.pmPath, full: true, recorded: true });
        const selected = await listMutationEvents({ pmRoot: context.pmPath, verify: true, item: ids[1] });
        expect(selected).toMatchObject({ integrity: "verified", verified_streams: 1 });
        expect(selected.verified_state).not.toBe(first[0]!.verified_state);
        expect(subjects()).toEqual([]);
        // Only the appended stream is verified again, and the state is another one until the bytes are the old ones.
        const historyPath = path.join(context.pmPath, "history", `${ids[1]}.jsonl`);
        const raw = await fs.readFile(historyPath, "utf8");
        context.runCli(["comments", ids[1]!, "Appended between two pages"]);
        const appended = await listMutationEvents({ pmRoot: context.pmPath, verify: true, limit: 1 });
        expect(subjects()).toEqual([2]);
        expect(appended.verified_state).not.toBe(first[0]!.verified_state);
        await fs.writeFile(historyPath, raw);
        expect((await listMutationEvents({ pmRoot: context.pmPath, verify: true, limit: 1 })).verified_state).toBe(first[0]!.verified_state);
        expect(subjects()).toEqual([1]);
        // A valid history of the same length is another state: it is verified again and named so.
        const entry = JSON.parse(raw) as HistoryEntry;
        const other = JSON.stringify(sealHistoryRecord({ ...entry, ts: `${entry.ts.slice(0, -2)}${entry.ts.at(-2) === "0" ? "1" : "0"}Z` }));
        expect(other).toHaveLength(raw.trim().length);
        await fs.writeFile(historyPath, `${other}\n`);
        const replaced = await listMutationEvents({ pmRoot: context.pmPath, verify: true, limit: 1 });
        expect(replaced).toMatchObject({ integrity: "verified", verified_streams: 3 });
        expect(replaced.verified_state).not.toBe(first[0]!.verified_state);
        expect(subjects()).toEqual([1]);
        // A rewrite of the same length that breaks the chain is refused, also when an unverified read has seen and cached it before.
        await fs.writeFile(historyPath, raw.replace(entry.record_hash!, `${entry.record_hash![0] === "a" ? "b" : "a"}${entry.record_hash!.slice(1)}`));
        for (const warm of [false, true]) {
          if (warm) await listMutationEvents({ pmRoot: context.pmPath, full: true, recorded: true });
          await expect(listMutationEvents({ pmRoot: context.pmPath, verify: true, limit: 1 })).rejects.toMatchObject({ context: { code: "event_history_integrity_failed" } });
        }
        // A removed stream is no longer part of the state.
        await fs.rm(historyPath);
        const removed = await listMutationEvents({ pmRoot: context.pmPath, verify: true });
        expect(removed).toMatchObject({ verified_streams: 2, count: 3 });
        expect([first[0]!.verified_state, appended.verified_state]).not.toContain(removed.verified_state);
      } finally { verifying.mockRestore(); }
    });
  });

  it.each([true, false])("returns the recorded entries of a full read without verifying them, with SQLite=%s (pm-gh1894)", async (sqlite) => {
    const restore = sqlite ? () => {} : _testOnly.setDatabaseSync(null);
    const verifying = vi.spyOn(historyReplay, "verifyHistoryChainWithVersion");
    try {
      await withTempPmPath(async (context) => {
        const id = createTestItemId(context, { title: "Recorded offset", createMode: "progressive" });
        const historyPath = path.join(context.pmPath, "history", `${id}.jsonl`);
        const entry = JSON.parse((await fs.readFile(historyPath, "utf8")).trim()) as HistoryEntry;
        const sealed = sealHistoryRecord({ ...entry, ts: entry.ts.replace("Z", "+00:00") });
        await fs.writeFile(historyPath, `${JSON.stringify(sealed)}\n`);
        const read = (options: Record<string, unknown>) => listMutationEvents({ pmRoot: context.pmPath, item: id, full: true, ...options });
        for (let time = 0; time < 2; time += 1) {
          verifying.mockClear();
          const recorded = await read({ recorded: true });
          expect(recorded).toMatchObject({ integrity: "unverified", source: "authoritative_history" });
          expect(recorded).not.toHaveProperty("verified_state");
          expect(recorded.events[0]!.entry).toEqual(sealed);
          expect((await read({})).events[0]!.entry!.ts).toBe(new Date(sealed.ts).toISOString());
          expect(verifying).not.toHaveBeenCalled();
          expect(verifyHistoryEntries(recorded.events.map((row) => row.entry!)).ok).toBe(true);
        }
        expect((await queryHistoryEventIndex(context.pmPath, { recorded: true, stream_ids: [id], limit: 1 }))!.events[0]!.recorded_entry).toEqual(sealed);
        await expect(read({ recorded: true, full: false })).rejects.toMatchObject({ exitCode: 2, context: { code: "invalid_argument_value", field: "recorded" } });
      });
    } finally {
      verifying.mockRestore();
      restore();
    }
  });

  it("verifies selected complete streams and carries proof on subscription batches and MCP", async () => {
    await withTempPmPath(async (context) => {
      const good = createTestItemId(context, { title: "Valid selected stream", createMode: "progressive" });
      await fs.writeFile(path.join(context.pmPath, "history", "pm-unrelated.jsonl"), "invalid unrelated JSON\n");
      const page = await listMutationEvents({ pmRoot: context.pmPath, item: good, verify: true });
      expect(page).toMatchObject({ integrity: "verified", verified_streams: 1, count: 1 });
      expect(await queryHistoryEventIndex(context.pmPath, { verify: true, stream_ids: [good], limit: 1 })).toMatchObject({ verified_streams: 1 });
      const signal = new AbortController();
      for await (const batch of subscribeMutationEventBatches({ pmRoot: context.pmPath, item: good, verify: true, signal: signal.signal })) {
        expect(batch.integrity).toBe("verified");
        signal.abort();
      }
      const cli = context.runCli(["events", "--item", good, "--verify"], { expectJson: false });
      expect(cli.code).toBe(0);
      expect(cli.stdout).toContain('"integrity":"verified"');
      expect(cli.stdout).toContain(`"verified_state":"${page.verified_state}"`);
      const { handleRequest } = await import("../../../../src/mcp/server.js");
      expect(await handleRequest({ id: 1, method: "tools/call", params: { name: "pm_events", arguments: { path: context.pmPath, item: good, verify: true } } })).toMatchObject({ structuredContent: { result: { integrity: "verified", verified_streams: 1 } } });
      const { runRuntimeEventsAction } = await import("../../../../src/sdk/runtime-extended-actions.js");
      expect(await runRuntimeEventsAction({ action: "events", args: { path: context.pmPath, item: good, verify: true }, options: {}, global: { path: context.pmPath } })).toMatchObject({ integrity: "verified", verified_streams: 1 });
    });
  });
});
