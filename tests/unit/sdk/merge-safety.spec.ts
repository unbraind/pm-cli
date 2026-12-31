import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setActiveExtensionServices } from "../../../src/core/extensions/index.js";
import {
  createHistoryEntry,
  hashDocumentVerificationCandidates,
  sealHistoryRecord,
} from "../../../src/core/history/history.js";
import {
  historyEntriesToRaw,
  reanchorHistoryEntries,
  verifyHistoryChain,
} from "../../../src/core/history/replay.js";
import {
  parseItemDocument,
  serializeItemDocument,
} from "../../../src/core/item/item-format.js";
import {
  auditMergeAttributeFence,
  auditMergeDriverConfiguration,
  installMergeFence,
  listMergeReceipts,
  mergeHistoryStreams,
  mergeItemDocuments,
  mergeJsonDocuments,
  mergeRelationshipEventStreams,
  refreshMergeAttributeFenceIfInstalled,
  readSettings,
  resolveProjectMergeTypeFolders,
  resolveMergeInstallContext,
  runMergeDriver,
  runMergeInstall,
  PM_GITATTRIBUTES_V2_END,
  PM_GITATTRIBUTES_V2_START,
} from "../../../src/sdk/index.js";
import { hashItemScalarDecisionValue } from "../../../src/sdk/merge/three-way.js";
import type { ItemDocument } from "../../../src/types/index.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

const workspaces: string[] = [];

function item(title: string, updatedAt: string): ItemDocument {
  return {
    metadata: {
      id: "pm-merge",
      title,
      description: "merge safety",
      type: "Task",
      status: "open",
      priority: 2,
      tags: [],
      created_at: "2026-07-19T00:00:00.000Z",
      updated_at: updatedAt,
    },
    body: "",
  };
}

describe("public merge-safety SDK primitives", () => {
  afterEach(async () => {
    setActiveExtensionServices(null);
    await Promise.all(
      workspaces.splice(0).map((workspace) =>
        rm(workspace, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        }),
      ),
    );
  });

  it("retains cumulative branch collections when a writer's later event has an earlier clock", () => {
    const base = item("base", "2026-07-19T00:00:00.000Z");
    base.metadata.acceptance_criteria = "Base criterion";
    const first = structuredClone(base);
    first.metadata.comments = [{ created_at: "2026-07-19T00:01:00.000Z", author: "ours", text: "First" }];
    first.metadata.acceptance_criteria += "; First criterion";
    const second = structuredClone(first);
    second.metadata.comments!.push({ created_at: "2026-07-19T00:02:00.000Z", author: "ours", text: "Second" });
    const other = structuredClone(base);
    other.metadata.comments = [{ created_at: "2026-07-19T00:03:00.000Z", author: "theirs", text: "Other" }];
    other.metadata.acceptance_criteria += "; Other criterion";
    const entry = (before: ItemDocument, after: ItemDocument, ts: string, author: string, op = "update") => createHistoryEntry({ before, after, nowIso: ts, author, op });
    const seed = entry({ metadata: {} as ItemDocument["metadata"], body: "" }, base, "2026-07-19T00:00:00.000Z", "seed", "create");
    const merged = mergeHistoryStreams(historyEntriesToRaw([seed]),
      historyEntriesToRaw([seed, entry(base, first, "2026-07-19T00:04:00.000Z", "ours"), entry(first, second, "2026-07-19T00:01:00.000Z", "ours")]),
      historyEntriesToRaw([seed, entry(base, other, "2026-07-19T00:03:00.000Z", "theirs")]));
    const entries = merged.merged.trim().split("\n").map((line) => JSON.parse(line));
    expect(verifyHistoryChain(entries)).toEqual({ ok: true, errors: [] });
    expect(entries.map((event) => event.author)).toEqual(["seed", "theirs", "ours", "ours"]);
    const commentsAt = (count: number) => (reanchorHistoryEntries(entries.slice(0, count)).finalDocument.metadata.comments as Array<{ text: string }>).map((comment) => comment.text);
    expect(commentsAt(2)).toEqual(["Other"]);
    expect(commentsAt(3)).toEqual(["First", "Other"]);
    expect(commentsAt(4)).toEqual(["First", "Second", "Other"]);
    const replay = reanchorHistoryEntries(entries).finalDocument;
    expect((replay.metadata.comments as Array<{ text: string }>).map((comment) => comment.text)).toEqual(["First", "Second", "Other"]);
    expect(replay.metadata.acceptance_criteria).toBe("Base criterion; First criterion; Other criterion");
  });

  it("refuses contradictory branch ordering and ambiguous repeated event coordinates", () => {
    const base = item("base", "2026-07-19T00:00:00.000Z");
    const first = { ...base, metadata: { ...base.metadata, title: "first" } };
    const second = { ...base, metadata: { ...base.metadata, title: "second" } };
    const event = (before: ItemDocument, after: ItemDocument, author: string) => createHistoryEntry({ before, after, author, nowIso: "2026-07-19T00:01:00.000Z", op: "update" });
    const seed = createHistoryEntry({ before: { metadata: {} as ItemDocument["metadata"], body: "" }, after: base, author: "seed", nowIso: "2026-07-19T00:00:00.000Z", op: "create" });
    const raw = (events: ReturnType<typeof createHistoryEntry>[]) => historyEntriesToRaw([seed, ...events]);
    expect(() => mergeHistoryStreams(raw([]), raw([event(base, first, "first"), event(first, second, "second")]),
      raw([event(base, second, "second"), event(second, first, "first")]))).toThrow("contradictory original branch event orders");
    const ours = item("ours", base.metadata.updated_at);
    const theirs = item("theirs", base.metadata.updated_at);
    const common = event(theirs, first, "common");
    const duplicate = sealHistoryRecord({ ...common, before_hash: common.after_hash });
    expect(() => mergeHistoryStreams(raw([]), raw([event(base, ours, "ours"), event(ours, first, "common")]),
      raw([event(base, theirs, "theirs"), common, duplicate]))).toThrow("multiple original branch events to one semantic identity");
  });

  it("refuses invalid original branch coordinates and preserves prefixless legacy merge behavior", () => {
    const empty = { metadata: {} as ItemDocument["metadata"], body: "" };
    const base = item("base", "2026-07-19T00:00:00.000Z");
    const ours = item("ours", "2026-07-19T00:01:00.000Z");
    const theirs = item("theirs", "2026-07-19T00:02:00.000Z");
    const seed = createHistoryEntry({ before: empty, after: base, nowIso: base.metadata.updated_at, author: "seed", op: "create" });
    const left = createHistoryEntry({ before: base, after: ours, nowIso: ours.metadata.updated_at, author: "ours", op: "update" });
    const invalid = sealHistoryRecord({ ...left, author: "theirs", patch: [{ op: "replace", path: "/metadata/missing/detail", value: "invalid" }] });
    expect(() => mergeHistoryStreams(historyEntriesToRaw([seed]), historyEntriesToRaw([seed, left]), historyEntriesToRaw([seed, invalid]))).toThrow("does not apply in its original branch");
    const imported = [ours, theirs].map((after) => createHistoryEntry({ before: empty, after, nowIso: after.metadata.updated_at, author: after.metadata.title, op: "import" }));
    const legacy = mergeHistoryStreams("", historyEntriesToRaw([imported[0]]), historyEntriesToRaw([imported[1]]));
    expect(legacy.entries_total).toBe(2);
    expect(verifyHistoryChain(legacy.merged.trim().split("\n").map((line) => JSON.parse(line)))).toEqual({ ok: true, errors: [] });
  });

  it("merges concurrent item collection appends and recomputes TOON headers", () => {
    const base = item("base", "2026-07-19T00:00:00.000Z");
    const ours = structuredClone(base);
    ours.metadata.tags = ["ours"];
    ours.metadata.updated_at = "2026-07-19T00:01:00.000Z";
    const theirs = structuredClone(base);
    theirs.metadata.notes = [
      {
        text: "theirs note",
        author: "agent-b",
        created_at: "2026-07-19T00:02:00.000Z",
      },
    ];
    theirs.metadata.updated_at = "2026-07-19T00:02:00.000Z";

    const merged = mergeItemDocuments(
      serializeItemDocument(base, { format: "toon" }),
      serializeItemDocument(ours, { format: "toon" }),
      serializeItemDocument(theirs, { format: "toon" }),
      { format: "toon" },
    );
    const parsed = parseItemDocument(merged.merged, { format: "toon" });

    expect(merged.conflict_fields).toEqual([]);
    expect(parsed.metadata.tags).toEqual(["ours"]);
    expect(parsed.metadata.notes?.map((note) => note.text)).toEqual([
      "theirs note",
    ]);
    expect(parsed.metadata.updated_at).toBe("2026-07-19T00:02:00.000Z");
    expect(merged.merged).toContain("notes[1]");
  });

  it("preserves both divergent history suffixes and emits a valid chain", () => {
    const empty: ItemDocument = {
      metadata: {} as ItemDocument["metadata"],
      body: "",
    };
    const baseDocument = item("base", "2026-07-19T00:00:00.000Z");
    const create = createHistoryEntry({
      nowIso: "2026-07-19T00:00:00.000Z",
      author: "seed",
      op: "create",
      before: empty,
      after: baseDocument,
    });
    const oursDocument = item("ours", "2026-07-19T00:01:00.000Z");
    const theirsDocument = item("theirs", "2026-07-19T00:02:00.000Z");
    const ours = createHistoryEntry({
      nowIso: "2026-07-19T00:01:00.000Z",
      author: "agent-a",
      op: "update",
      before: baseDocument,
      after: oursDocument,
    });
    const theirs = createHistoryEntry({
      nowIso: "2026-07-19T00:02:00.000Z",
      author: "agent-b",
      op: "update",
      before: baseDocument,
      after: theirsDocument,
    });

    const result = mergeHistoryStreams(
      historyEntriesToRaw([create]),
      historyEntriesToRaw([create, ours]),
      historyEntriesToRaw([create, theirs]),
    );
    const entries = result.merged
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as typeof create);

    expect(result.strategy).toBe("union_reanchor");
    expect(entries.map((entry) => entry.author)).toEqual([
      "seed",
      "agent-a",
      "agent-b",
    ]);
    expect(verifyHistoryChain(entries)).toEqual({ ok: true, errors: [] });
  });

  it("uses one epoch-2 hash surface when merged suffixes came from different writers", () => {
    const empty = {
      metadata: {} as ItemDocument["metadata"],
      body: "",
    };
    const baseDocument = item("base", "2026-08-30T00:00:00.000Z");
    const oursDocument = item("ours", "2026-08-30T00:01:00.000Z");
    const theirsDocument = item("theirs", "2026-08-30T00:02:00.000Z");
    theirsDocument.metadata.dependencies = [
      {
        id: "PM-LEGACY-SURFACE",
        kind: "related",
        created_at: "2026-08-30T00:02:00.000Z",
      },
    ];
    const create = sealHistoryRecord({
      ...createHistoryEntry({
        nowIso: "2026-08-30T00:00:00.000Z",
        author: "seed",
        op: "create",
        before: empty,
        after: baseDocument,
      }),
      before_hash: hashDocumentVerificationCandidates(empty, 2)[0],
      after_hash: hashDocumentVerificationCandidates(baseDocument, 2)[0],
      item_hash_version: 2 as const,
    });
    const ours = sealHistoryRecord({
      ...createHistoryEntry({
        nowIso: "2026-08-30T00:01:00.000Z",
        author: "expanded-writer",
        op: "update",
        before: baseDocument,
        after: oursDocument,
      }),
      before_hash: hashDocumentVerificationCandidates(baseDocument, 2)[0],
      after_hash: hashDocumentVerificationCandidates(oursDocument, 2)[0],
      item_hash_version: 2 as const,
    });
    const theirs = sealHistoryRecord({
      ...createHistoryEntry({
        nowIso: "2026-08-30T00:02:00.000Z",
        author: "legacy-writer",
        op: "update",
        before: baseDocument,
        after: theirsDocument,
      }),
      before_hash: hashDocumentVerificationCandidates(baseDocument, 2)[1],
      after_hash: hashDocumentVerificationCandidates(theirsDocument, 2)[1],
      item_hash_version: 2 as const,
    });

    const merged = mergeHistoryStreams(
      historyEntriesToRaw([create]),
      historyEntriesToRaw([create, ours]),
      historyEntriesToRaw([create, theirs]),
    );
    const entries = merged.merged
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as typeof create);

    expect(merged.strategy).toBe("union_reanchor");
    expect(entries).toHaveLength(3);
    expect(entries[0].after_hash).toBe(entries[1].before_hash);
    expect(entries[1].after_hash).toBe(entries[2].before_hash);
    expect(verifyHistoryChain(entries)).toEqual({ ok: true, errors: [] });
  });

  it.each(["nested", "root"])("rebases whole-field intent while refusing unsafe nested patches (%s)", (mode) => {
    const empty: ItemDocument = {
      metadata: {} as ItemDocument["metadata"],
      body: "",
    };
    const baseDocument = item("base", "2026-08-30T00:00:00.000Z");
    const baseMetadata = baseDocument.metadata as unknown as Record<
      string,
      unknown
    >;
    baseMetadata.review = { stable: "base" };
    baseDocument.metadata.comments = [{ created_at: "2026-08-30T00:00:00.000Z", author: "base", text: "Base" }];
    const oursDocument = structuredClone(baseDocument);
    delete (oursDocument.metadata as unknown as Record<string, unknown>).review;
    oursDocument.metadata.updated_at = "2026-08-30T00:01:00.000Z";
    oursDocument.metadata.comments!.unshift({ created_at: "2026-08-29T00:00:00.000Z", author: "ours", text: "Earlier" });
    const theirsDocument = structuredClone(baseDocument);
    (theirsDocument.metadata as unknown as Record<string, unknown>).review = mode === "root" ? "later root replacement" : { stable: "base", detail: "theirs" };
    theirsDocument.metadata.updated_at = "2026-08-30T00:02:00.000Z";
    theirsDocument.metadata.comments!.push({ created_at: "2026-08-31T00:00:00.000Z", author: "theirs", text: "Later" });
    const create = createHistoryEntry({
      nowIso: "2026-08-30T00:00:00.000Z",
      author: "seed",
      op: "create",
      before: empty,
      after: baseDocument,
    });
    const ours = createHistoryEntry({
      nowIso: "2026-08-30T00:01:00.000Z",
      author: "ours",
      op: "update",
      before: baseDocument,
      after: oursDocument,
    });
    const theirs = createHistoryEntry({
      nowIso: "2026-08-30T00:02:00.000Z",
      author: "theirs",
      op: "update",
      before: baseDocument,
      after: theirsDocument,
    });

    const merge = () => mergeHistoryStreams(
        historyEntriesToRaw([create]),
        historyEntriesToRaw([create, ours]),
        historyEntriesToRaw([create, theirs]),
      );
    if (mode === "root") {
      const entries = merge().merged.trim().split("\n").map((line) => JSON.parse(line));
      expect(verifyHistoryChain(entries).ok).toBe(true);
      expect(reanchorHistoryEntries(entries).finalDocument.metadata.review).toBe("later root replacement");
    } else {
      expect(merge).toThrow(/cannot rebase a scalar patch/i);
      expect(merge).toThrow(expect.objectContaining({ context: expect.objectContaining({
        code: "history_union_rebase_conflict", field: "/metadata/review/detail",
        history_merge: { branch: "theirs", line: 2, op: "update", patch_index: 0, patch_path: "/metadata/review/detail" },
      }) }));
    }

    if (mode === "nested") {
      const oursImport = sealHistoryRecord({ ...create, op: "import", author: "ours-import" });
      const theirsImport = sealHistoryRecord({ ...create, op: "import", author: "theirs-import" });
      expect(() => mergeHistoryStreams("", historyEntriesToRaw([oursImport, ours]), historyEntriesToRaw([theirsImport, theirs]))).toThrow(/cannot preserve 1 patch operation/i);
    }
  });

  it("covers identical and one-sided history merges plus malformed inputs", () => {
    const empty: ItemDocument = {
      metadata: {} as ItemDocument["metadata"],
      body: "",
    };
    const created = item("base", "2026-07-19T00:00:00.000Z");
    const entry = createHistoryEntry({
      nowIso: "2026-07-19T00:00:00.000Z",
      author: "seed",
      op: "create",
      before: empty,
      after: created,
    });
    const updated = item("updated", "2026-07-19T00:01:00.000Z");
    const update = createHistoryEntry({
      nowIso: "2026-07-19T00:01:00.000Z",
      author: "agent-a",
      op: "update",
      before: created,
      after: updated,
    });
    const baseRaw = historyEntriesToRaw([entry]);
    const advancedRaw = historyEntriesToRaw([entry, update]);

    expect(mergeHistoryStreams(baseRaw, baseRaw, baseRaw).strategy).toBe(
      "identical",
    );
    expect(mergeHistoryStreams(baseRaw, advancedRaw, baseRaw).strategy).toBe(
      "fast_forward_ours",
    );
    expect(mergeHistoryStreams(baseRaw, baseRaw, advancedRaw).strategy).toBe(
      "fast_forward_theirs",
    );
    expect(() => mergeHistoryStreams("", "<<<<<<< ours\n", baseRaw)).toThrow(
      /conflict markers/,
    );
    expect(() => mergeHistoryStreams("", "not-json\n", baseRaw)).toThrow(
      /invalid JSON/,
    );
  });

  it("merges disjoint nested JSON keys and reports real leaf conflicts", () => {
    const result = mergeJsonDocuments(
      '{"governance":{"strict":false},"search":{"limit":10}}\n',
      '{"governance":{"strict":true},"search":{"limit":10}}\n',
      '{"governance":{"strict":false},"search":{"limit":20}}\n',
    );
    expect(JSON.parse(result.merged)).toEqual({
      governance: { strict: true },
      search: { limit: 20 },
    });
    expect(result.conflict_paths).toEqual([]);

    const conflict = mergeJsonDocuments(
      '{"value":1}\n',
      '{"value":2}\n',
      '{"value":3}\n',
    );
    expect(conflict.conflict_paths).toEqual(["value"]);
    expect(JSON.parse(conflict.merged)).toEqual({ value: 2 });
  });

  it("covers item conflicts, malformed documents, and JSON add/delete semantics", () => {
    const base = item("base", "2026-07-19T00:00:00.000Z");
    const ours = item("ours", "2026-07-19T00:01:00.000Z");
    ours.body = "ours body";
    const theirs = item("theirs", "2026-07-19T00:02:00.000Z");
    theirs.body = "theirs body";
    const merged = mergeItemDocuments(
      serializeItemDocument(base, { format: "toon" }),
      serializeItemDocument(ours, { format: "toon" }),
      serializeItemDocument(theirs, { format: "toon" }),
      { format: "toon", preferred: "theirs" },
    );
    expect(merged.conflict_fields).toEqual(["title", "body"]);
    expect(
      parseItemDocument(merged.merged, { format: "toon" }).metadata.title,
    ).toBe("theirs");

    expect(() =>
      mergeItemDocuments(
        "",
        "invalid",
        serializeItemDocument(theirs, { format: "toon" }),
      ),
    ).toThrow(/ours.*readable item document/);

    expect(
      JSON.parse(mergeJsonDocuments("", "", '{"added":1}\n').merged),
    ).toEqual({ added: 1 });
    expect(
      JSON.parse(
        mergeJsonDocuments('{"remove":1}\n', '{"remove":1}\n', "{}\n").merged,
      ),
    ).toEqual({});
    expect(() => mergeJsonDocuments("{}", "<<<<<<< ours", "{}")).toThrow(
      /conflict markers/,
    );
    expect(() => mergeJsonDocuments("{}", "invalid", "{}")).toThrow(
      /not valid JSON/,
    );
  });

  it("covers deterministic tie ordering, collection deletions, and JSON delete conflicts", () => {
    const empty: ItemDocument = {
      metadata: {} as ItemDocument["metadata"],
      body: "",
    };
    const base = item("base", "2026-07-19T00:00:00.000Z");
    const create = createHistoryEntry({
      nowIso: "2026-07-19T00:00:00.000Z",
      author: "seed",
      op: "create",
      before: empty,
      after: base,
    });
    const oursUpdate = createHistoryEntry({
      nowIso: "2026-07-19T00:01:00.000Z",
      author: "a",
      op: "update",
      before: base,
      after: item("a", "2026-07-19T00:01:00.000Z"),
    });
    const oursSecond = createHistoryEntry({
      nowIso: "2026-07-19T00:01:00.000Z",
      author: "z",
      op: "update",
      before: base,
      after: item("z", "2026-07-19T00:01:00.000Z"),
    });
    const theirsUpdate = createHistoryEntry({
      nowIso: "2026-07-19T00:01:00.000Z",
      author: "b",
      op: "update",
      before: base,
      after: item("b", "2026-07-19T00:01:00.000Z"),
    });
    const tied = mergeHistoryStreams(
      historyEntriesToRaw([create]),
      historyEntriesToRaw([create, oursUpdate, oursSecond]),
      historyEntriesToRaw([create, theirsUpdate]),
    );
    expect(tied.entries_from_ours).toBe(2);
    expect(tied.entries_from_theirs).toBe(1);

    const collectionBase = item("base", "2026-07-19T00:00:00.000Z");
    collectionBase.metadata.tags = ["remove", "keep"];
    collectionBase.metadata.assignee = "agent-a";
    const collectionOurs = structuredClone(collectionBase);
    collectionOurs.metadata.tags = ["remove", "keep", "ours"];
    collectionOurs.metadata.description = "ours description";
    const collectionTheirs = structuredClone(collectionBase);
    collectionTheirs.metadata.tags = ["keep", "theirs"];
    collectionTheirs.metadata.description = "base";
    collectionTheirs.metadata.priority = 1;
    delete collectionTheirs.metadata.assignee;
    const collectionMerged = mergeItemDocuments(
      serializeItemDocument(collectionBase, { format: "toon" }),
      serializeItemDocument(collectionOurs, { format: "toon" }),
      serializeItemDocument(collectionTheirs, { format: "toon" }),
      { format: "toon" },
    );
    expect(
      parseItemDocument(collectionMerged.merged, { format: "toon" }).metadata
        .tags,
    ).toEqual(["keep", "ours", "theirs"]);
    expect(collectionMerged.fields_from_theirs).toContain("priority");
    expect(collectionMerged.fields_from_theirs).toContain("assignee");

    expect(
      mergeJsonDocuments('{"value":1}', '{"value":2}', "{}").conflict_paths,
    ).toEqual(["value"]);
    expect(
      mergeJsonDocuments('{"value":1}', '{"value":2}', "{}", {
        preferred: "theirs",
      }).merged,
    ).toBe("{}\n");
    expect(
      mergeJsonDocuments('{"value":1}', "{}", '{"value":2}').conflict_paths,
    ).toEqual(["value"]);
    expect(
      JSON.parse(
        mergeJsonDocuments('{"value":1}', "{}", '{"value":2}', {
          preferred: "theirs",
        }).merged,
      ),
    ).toEqual({ value: 2 });
    expect(mergeJsonDocuments('{"value":1}', "{}", '{"value":1}').merged).toBe(
      "{}\n",
    );
    expect(
      mergeJsonDocuments("{}", "{}", '{"value":2}').paths_from_theirs,
    ).toEqual(["value"]);
    expect(
      JSON.parse(mergeJsonDocuments("", '{"onlyOurs":1}', "").merged),
    ).toEqual({ onlyOurs: 1 });
    expect(mergeJsonDocuments("", "", "").merged).toBe("null\n");
    expect(
      JSON.parse(mergeJsonDocuments("[]", '{"left":1}', '{"right":2}').merged),
    ).toEqual({ left: 1, right: 2 });
    expect(mergeJsonDocuments("null", "null", "null").merged).toBe("null\n");
    expect(mergeJsonDocuments('{"schema":1}', "", '{"schema":1}').merged).toBe(
      "null\n",
    );
    expect(
      mergeJsonDocuments('{"schema":1}', "", '{"schema":2}').conflict_paths,
    ).toEqual([""]);
  });

  it("executes the file-level driver protocol and leaves parseable output", async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), "pm-merge-driver-"));
    workspaces.push(workspace);
    const base = path.join(workspace, "base.json");
    const ours = path.join(workspace, "ours.json");
    const theirs = path.join(workspace, "theirs.json");
    await Promise.all([
      writeFile(base, '{"value":1}\n', "utf8"),
      writeFile(ours, '{"value":2}\n', "utf8"),
      writeFile(theirs, '{"value":3}\n', "utf8"),
    ]);

    const result = await runMergeDriver(
      { artifact: "json", basePath: base, oursPath: ours, theirsPath: theirs },
      {},
    );

    expect(result.ok).toBe(false);
    expect(result.conflicts).toEqual(["value"]);
    expect(result.guidance).toEqual([
      expect.stringContaining('Run "pm merge report"'),
    ]);
    expect(result.guidance[0]).not.toContain('"value":');
    expect(JSON.parse(await readFile(ours, "utf8"))).toEqual({ value: 2 });

    const priorCwd = process.cwd();
    try {
      process.chdir(workspace);
      expect(
        (
          await runMergeDriver(
            {
              artifact: "json",
              basePath: base,
              oursPath: ours,
              theirsPath: theirs,
            },
            { path: path.join(workspace, "missing-pm") },
          )
        ).ok,
      ).toBe(false);
    } finally {
      process.chdir(priorCwd);
    }

    const itemBase = item("base", "2026-07-19T00:00:00.000Z");
    await Promise.all([
      writeFile(
        base,
        serializeItemDocument(itemBase, { format: "toon" }),
        "utf8",
      ),
      writeFile(
        ours,
        serializeItemDocument(item("ours", "2026-07-19T00:01:00.000Z"), {
          format: "toon",
        }),
        "utf8",
      ),
      writeFile(
        theirs,
        serializeItemDocument(itemBase, { format: "toon" }),
        "utf8",
      ),
    ]);
    const priorItemCwd = process.cwd();
    try {
      process.chdir(workspace);
      expect(
        (
          await runMergeDriver(
            {
              artifact: "item",
              basePath: base,
              oursPath: ours,
              theirsPath: theirs,
            },
            { path: path.join(workspace, "missing-pm") },
          )
        ).ok,
      ).toBe(true);

      await Promise.all([
        writeFile(
          base,
          serializeItemDocument(itemBase, { format: "json_markdown" }),
          "utf8",
        ),
        writeFile(
          ours,
          serializeItemDocument(item("ours", "2026-07-19T00:01:00.000Z"), {
            format: "json_markdown",
          }),
          "utf8",
        ),
        writeFile(
          theirs,
          serializeItemDocument(
            { ...itemBase, body: "theirs body" },
            { format: "json_markdown" },
          ),
          "utf8",
        ),
      ]);
      const outsideGitResult = await runMergeDriver(
        {
          artifact: "item",
          basePath: base,
          oursPath: ours,
          theirsPath: theirs,
          itemPath: ".agents/pm/tasks/pm-merge.md",
        },
        { path: path.join(workspace, "missing-pm") },
      );
      expect(outsideGitResult.receipt).toBeUndefined();
      execFileSync("git", ["init", "-q"], { cwd: workspace });
      const itemResult = await runMergeDriver(
        {
          artifact: "item",
          basePath: base,
          oursPath: ours,
          theirsPath: theirs,
          itemPath: ".agents/pm/tasks/pm-merge.md",
        },
        { path: path.join(workspace, "missing-pm") },
      );
      expect(itemResult.ok).toBe(true);
      expect(itemResult.receipt?.item_id).toBe("pm-merge");
      expect(await listMergeReceipts(workspace)).toHaveLength(1);
      await writeFile(
        theirs,
        serializeItemDocument(item("theirs", "2026-07-19T00:02:00.000Z"), {
          format: "json_markdown",
        }),
        "utf8",
      );
      const conflictedItemResult = await runMergeDriver(
        {
          artifact: "item",
          basePath: base,
          oursPath: ours,
          theirsPath: theirs,
          itemPath: ".agents/pm/tasks/pm-conflict.md",
        },
        { path: path.join(workspace, "missing-pm") },
      );
      expect(conflictedItemResult.ok).toBe(false);
      const conflictedMergedTitle = parseItemDocument(
        await readFile(ours, "utf8"),
        { format: "json_markdown" },
      ).metadata.title;
      expect(
        (await listMergeReceipts(workspace)).find(
          (receipt) => receipt.item_id === "pm-conflict",
        )?.merged_field_hashes,
      ).toMatchObject({
        title: hashItemScalarDecisionValue(conflictedMergedTitle),
      });
      expect(conflictedItemResult.guidance[0]).toContain(
        `receipt ${conflictedItemResult.receipt?.receipt_id} with item pm-conflict`,
      );
      await expect(
        runMergeDriver(
          {
            artifact: "item",
            basePath: base,
            oursPath: ours,
            theirsPath: theirs,
            itemPath: ".agents/pm/tasks/pm-phantom.md",
            outputPath: workspace,
          },
          { path: path.join(workspace, "missing-pm") },
        ),
      ).rejects.toThrow();
      expect(await listMergeReceipts(workspace)).toHaveLength(2);
    } finally {
      process.chdir(priorItemCwd);
    }
  });

  it("runs item/history drivers and validates driver options", async () => {
    const workspace = await mkdtemp(
      path.join(os.tmpdir(), "pm-merge-driver-kinds-"),
    );
    workspaces.push(workspace);
    const basePath = path.join(workspace, "base.toon");
    const oursPath = path.join(workspace, "ours.toon");
    const theirsPath = path.join(workspace, "theirs.toon");
    const base = item("base", "2026-07-19T00:00:00.000Z");
    const ours = structuredClone(base);
    ours.metadata.tags = ["ours"];
    const theirs = structuredClone(base);
    theirs.metadata.notes = [
      { text: "theirs", created_at: "2026-07-19T00:01:00.000Z" },
    ];
    await Promise.all([
      writeFile(
        basePath,
        serializeItemDocument(base, { format: "toon" }),
        "utf8",
      ),
      writeFile(
        oursPath,
        serializeItemDocument(ours, { format: "toon" }),
        "utf8",
      ),
      writeFile(
        theirsPath,
        serializeItemDocument(theirs, { format: "toon" }),
        "utf8",
      ),
    ]);
    expect(
      (
        await runMergeDriver(
          {
            artifact: "item",
            basePath,
            oursPath,
            theirsPath,
            prefer: "theirs",
          },
          {},
        )
      ).ok,
    ).toBe(true);

    const empty: ItemDocument = {
      metadata: {} as ItemDocument["metadata"],
      body: "",
    };
    const create = createHistoryEntry({
      nowIso: "2026-07-19T00:00:00.000Z",
      author: "seed",
      op: "create",
      before: empty,
      after: base,
    });
    const oursUpdate = createHistoryEntry({
      nowIso: "2026-07-19T00:01:00.000Z",
      author: "a",
      op: "update",
      before: base,
      after: item("a", "2026-07-19T00:01:00.000Z"),
    });
    const theirsUpdate = createHistoryEntry({
      nowIso: "2026-07-19T00:02:00.000Z",
      author: "b",
      op: "update",
      before: base,
      after: item("b", "2026-07-19T00:02:00.000Z"),
    });
    await Promise.all([
      writeFile(basePath, historyEntriesToRaw([create]), "utf8"),
      writeFile(oursPath, historyEntriesToRaw([create, oursUpdate]), "utf8"),
      writeFile(
        theirsPath,
        historyEntriesToRaw([create, theirsUpdate]),
        "utf8",
      ),
    ]);
    const history = await runMergeDriver(
      { artifact: "history", basePath, oursPath, theirsPath },
      {},
    );
    expect(history.history?.reanchored).toBe(true);
    expect(history.guidance).toHaveLength(1);
    await expect(
      runMergeDriver(
        { artifact: "unknown", basePath, oursPath, theirsPath },
        {},
      ),
    ).rejects.toThrow(/Unknown merge artifact/);
    await expect(
      runMergeDriver(
        { artifact: "json", basePath, oursPath, theirsPath, prefer: "middle" },
        {},
      ),
    ).rejects.toThrow(/Unknown --prefer/);
    await expect(
      runMergeDriver(
        {
          artifact: "json",
          basePath: path.join(workspace, "missing"),
          oursPath,
          theirsPath,
        },
        {},
      ),
    ).rejects.toThrow(/Cannot read merge base/);
    await Promise.all([
      writeFile(basePath, "null\n", "utf8"),
      writeFile(oursPath, "null\n", "utf8"),
      writeFile(theirsPath, "null\n", "utf8"),
    ]);
    expect(() => mergeHistoryStreams("null\n", "null\n", "null\n")).toThrow(
      /invalid JSON at line 1/,
    );
  });

  it("installs idempotent git attributes/config and exercises the CLI adapter", async () => {
    await withTempPmPath(async (context) => {
      execFileSync("git", ["init", "-q"], { cwd: context.tempRoot });
      const priorCwd = process.cwd();
      process.chdir(context.tempRoot);
      try {
        const preview = await runMergeInstall(
          { dryRun: true },
          { path: context.pmPath },
        );
        expect(preview.dry_run).toBe(true);
        expect(preview.gitattributes.changed).toBe(true);
        expect(preview.gitattributes.patterns).toContain(
          '".agents/pm/tasks/*.toon" merge=pm-item-toon',
        );
        expect(preview.gitattributes.patterns).toContain(
          '".agents/pm/**/*.toon" merge=pm-item-toon',
        );

        const gitConfigLock = path.join(
          context.tempRoot,
          ".git",
          "config.lock",
        );
        await writeFile(gitConfigLock, "held by merge-safety test\n", "utf8");
        await expect(
          runMergeInstall({}, { path: context.pmPath }),
        ).rejects.toMatchObject({
          name: "PmCliError",
          exitCode: 5,
          context: {
            code: "merge_git_config_unwritable",
            nextSteps: expect.arrayContaining([
              expect.stringMatching(/dry-run/),
            ]),
          },
        });
        await expect(
          readFile(path.join(context.tempRoot, ".gitattributes"), "utf8"),
        ).rejects.toMatchObject({ code: "ENOENT" });
        await rm(gitConfigLock);

        const installed = await runMergeInstall({}, { path: context.pmPath });
        expect(installed.git_config).toHaveLength(10);
        expect(
          installed.git_config.find(
            (entry) => entry.key === "merge.pm-relationship.driver",
          )?.value,
        ).toMatch(
          /^'.+' '.+[\\/]dist[\\/]cli\.js' merge driver relationship "%O" "%A" "%B"$/,
        );
        expect(installed.gitattributes.patterns).toContain(
          '".agents/pm/**/*.jsonl" merge=pm-relationship',
        );
        expect(
          installed.git_config.find(
            (entry) => entry.key === "merge.pm-item-toon.driver",
          )?.value,
        ).toMatch(
          /^'.+' '.+[\\/]dist[\\/]cli\.js' merge driver item "%O" "%A" "%B" --item-path %P$/,
        );
        expect(
          installed.git_config.find(
            (entry) => entry.key === "merge.pm-item-markdown.driver",
          )?.value,
        ).toMatch(
          /^'.+' '.+[\\/]dist[\\/]cli\.js' merge driver item "%O" "%A" "%B" --item-path %P$/,
        );
        expect(
          installed.git_config
            .filter((entry) => entry.key.endsWith(".driver"))
            .filter((entry) => !entry.key.includes("pm-item"))
            .every((entry) => !entry.value.includes("%P")),
        ).toBe(true);
        expect(
          (await auditMergeDriverConfiguration(context.tempRoot)).status,
        ).toBe("ok");
        execFileSync(
          "git",
          ["config", "--local", "--unset", "merge.pm-history.driver"],
          { cwd: context.tempRoot },
        );
        expect(
          await auditMergeDriverConfiguration(context.tempRoot),
        ).toMatchObject({
          status: "missing",
          missing_keys: ["merge.pm-history.driver"],
        });
        await runMergeInstall({}, { path: context.pmPath });
        execFileSync(
          "git",
          [
            "config",
            "--local",
            "merge.pm-history.driver",
            "node stale-driver.js",
          ],
          { cwd: context.tempRoot },
        );
        expect(
          await auditMergeDriverConfiguration(context.tempRoot),
        ).toMatchObject({
          status: "drift",
          drifted_keys: ["merge.pm-history.driver"],
        });
        await runMergeInstall({}, { path: context.pmPath });
        expect(
          await readFile(path.join(context.tempRoot, ".gitattributes"), "utf8"),
        ).toContain(PM_GITATTRIBUTES_V2_START);
        expect(
          (await runMergeInstall({}, { path: context.pmPath })).gitattributes
            .changed,
        ).toBe(false);
        await writeFile(
          path.join(context.tempRoot, ".gitattributes"),
          "*.bin binary\n# pm-cli:merge-drivers:start\n.agents/pm/tasks/*.toon merge=pm-item-toon\n",
          "utf8",
        );
        await runMergeInstall({}, { path: context.pmPath });
        const repairedAttributes = await readFile(
          path.join(context.tempRoot, ".gitattributes"),
          "utf8",
        );
        expect(
          repairedAttributes.match(/# pm-cli:merge-drivers:v2:start/g),
        ).toHaveLength(1);
        expect(repairedAttributes).toContain("*.bin binary");

        await writeFile(
          path.join(context.tempRoot, "settings.json"),
          await readFile(path.join(context.pmPath, "settings.json"), "utf8"),
          "utf8",
        );
        await writeFile(
          path.join(context.tempRoot, ".gitattributes"),
          "*.bin binary\n",
          "utf8",
        );
        expect(
          (await runMergeInstall({ dryRun: true }, { path: context.tempRoot }))
            .gitattributes.patterns,
        ).toContain('"tasks/*.toon" merge=pm-item-toon');
        const spacedRoot = path.join(context.tempRoot, "Project Docs", "pm");
        await mkdir(spacedRoot, { recursive: true });
        await writeFile(
          path.join(spacedRoot, "settings.json"),
          await readFile(path.join(context.pmPath, "settings.json"), "utf8"),
          "utf8",
        );
        expect(
          (await runMergeInstall({ dryRun: true }, { path: spacedRoot }))
            .gitattributes.patterns,
        ).toContain('"Project Docs/pm/tasks/*.toon" merge=pm-item-toon');
        await runMergeInstall({}, { path: spacedRoot });
        expect(
          execFileSync(
            "git",
            [
              "check-attr",
              "merge",
              "--",
              "Project Docs/pm/tasks/pm-space.toon",
            ],
            { cwd: context.tempRoot, encoding: "utf8" },
          ),
        ).toContain("merge: pm-item-toon");
        expect(
          execFileSync(
            "git",
            [
              "check-attr",
              "merge",
              "--",
              "Project Docs/pm/package-defined/pm-custom.toon",
            ],
            { cwd: context.tempRoot, encoding: "utf8" },
          ),
        ).toContain("merge: pm-item-toon");

        const dotDotNamedRoot = path.join(context.tempRoot, "..pm");
        await mkdir(dotDotNamedRoot, { recursive: true });
        await writeFile(
          path.join(dotDotNamedRoot, "settings.json"),
          await readFile(path.join(context.pmPath, "settings.json"), "utf8"),
          "utf8",
        );
        expect(
          (await runMergeInstall({ dryRun: true }, { path: dotDotNamedRoot }))
            .gitattributes.patterns,
        ).toContain('"..pm/tasks/*.toon" merge=pm-item-toon');
      } finally {
        process.chdir(priorCwd);
      }

      const cliPreview = await context.runCliInProcess(
        ["--profile", "merge", "install", "--dry-run", "--json"],
        { cwd: context.tempRoot, expectJson: true },
      );
      expect(cliPreview.code).toBe(0);
      expect(cliPreview.stderr).toContain("profile:command=merge");
      const wrongInstall = await context.runCliInProcess(
        ["merge", "install", "extra", "--json"],
        {
          cwd: context.tempRoot,
          expectJson: true,
        },
      );
      expect(wrongInstall.code).toBe(2);
      const missingDriver = await context.runCliInProcess(
        ["merge", "driver", "json", "--json"],
        {
          cwd: context.tempRoot,
          expectJson: true,
        },
      );
      expect(missingDriver.code).toBe(2);
      const unknown = await context.runCliInProcess(
        ["merge", "unknown", "--json"],
        {
          cwd: context.tempRoot,
          expectJson: true,
        },
      );
      expect(unknown.code).toBe(2);
    });

    const notGit = await mkdtemp(path.join(os.tmpdir(), "pm-merge-not-git-"));
    workspaces.push(notGit);
    await expect(
      runMergeInstall({}, { path: path.join(notGit, ".agents", "pm") }),
    ).rejects.toThrow(/not initialized/);
  });

  it("compares canonical filesystem identities when workspace paths have equivalent spellings", async () => {
    await withTempPmPath(async (context) => {
      execFileSync("git", ["init", "-q"], { cwd: context.tempRoot });
      const workspaceAlias = path.join(
        path.dirname(context.tempRoot),
        `${path.basename(context.tempRoot)}-alias`,
      );
      workspaces.push(workspaceAlias);
      await symlink(
        context.tempRoot,
        workspaceAlias,
        process.platform === "win32" ? "junction" : "dir",
      );

      const result = await installMergeFence({
        pmRoot: context.pmPath,
        workspaceRoot: workspaceAlias,
        dryRun: true,
      });

      expect(result).toMatchObject({
        workspace_root: context.tempRoot,
        pm_root: context.pmPath,
      });
      expect(result.gitattributes.patterns).toContain(
        '".agents/pm/tasks/*.toon" merge=pm-item-toon',
      );
    });
  });

  it("selects item formats from paths/settings and rejects an external tracker root", async () => {
    await withTempPmPath(async (context) => {
      execFileSync("git", ["init", "-q"], { cwd: context.tempRoot });
      const base = item("base", "2026-07-19T00:00:00.000Z");
      const ours = item("ours", "2026-07-19T00:01:00.000Z");
      const theirs = item("base", "2026-07-19T00:00:00.000Z");
      for (const extension of [".md", ""] as const) {
        const format = extension === ".md" ? "json_markdown" : "toon";
        const basePath = path.join(context.tempRoot, `base${extension}`);
        const oursPath = path.join(context.tempRoot, `ours${extension}`);
        const theirsPath = path.join(context.tempRoot, `theirs${extension}`);
        await Promise.all([
          writeFile(basePath, serializeItemDocument(base, { format }), "utf8"),
          writeFile(oursPath, serializeItemDocument(ours, { format }), "utf8"),
          writeFile(
            theirsPath,
            serializeItemDocument(theirs, { format }),
            "utf8",
          ),
        ]);
        const priorCwd = process.cwd();
        try {
          process.chdir(context.tempRoot);
          expect(
            (
              await runMergeDriver(
                { artifact: "item", basePath, oursPath, theirsPath },
                { path: context.pmPath },
              )
            ).ok,
          ).toBe(true);
        } finally {
          process.chdir(priorCwd);
        }
      }

      const unrelatedRepo = await mkdtemp(
        path.join(os.tmpdir(), "pm-merge-unrelated-git-"),
      );
      workspaces.push(unrelatedRepo);
      execFileSync("git", ["init", "-q"], { cwd: unrelatedRepo });
      await expect(
        installMergeFence({
          pmRoot: context.pmPath,
          workspaceRoot: unrelatedRepo,
          dryRun: true,
        }),
      ).rejects.toThrow(/outside the git repository/);
      const priorCwd = process.cwd();
      try {
        process.chdir(unrelatedRepo);
        await expect(
          runMergeInstall({ dryRun: true }, { path: context.pmPath }),
        ).resolves.toMatchObject({ workspace_root: context.tempRoot });
      } finally {
        process.chdir(priorCwd);
      }
    });
  });

  it("returns a typed SDK error when merge roots cannot be resolved", async () => {
    const missingRoot = path.join(
      os.tmpdir(),
      `pm-missing-merge-root-${process.pid}`,
    );
    await expect(
      installMergeFence({
        pmRoot: path.join(missingRoot, ".agents", "pm"),
        workspaceRoot: missingRoot,
      }),
    ).rejects.toMatchObject({
      name: "PmCliError",
      context: {
        code: "merge_root_not_found",
        nextSteps: expect.arrayContaining([
          expect.stringMatching(/Initialize the tracker/),
        ]),
      },
    });
  });

  it("merges relationship event streams with sequence renumbering (pm-i4fx)", () => {
    const event = (
      eventId: string,
      sequence: number,
      timestamp: string,
    ): string =>
      JSON.stringify({
        eventId,
        relationshipId: "rel-1",
        action: "append",
        author: "spec",
        timestamp,
        sequence,
      });
    const base = `${event("e1", 1, "2026-07-19T00:00:00.000Z")}\n`;
    const ours = `${base}${event("e2", 2, "2026-07-19T00:01:00.000Z")}\n`;
    const theirs = `${base}${event("e3", 2, "2026-07-19T00:00:30.000Z")}\n${event("e4", 3, "2026-07-19T00:02:00.000Z")}\n`;

    const union = mergeRelationshipEventStreams(base, ours, theirs);
    expect(union.strategy).toBe("union_reanchor");
    expect(union.reanchored).toBe(true);
    expect(union.common_entries).toBe(1);
    expect(union.entries_from_ours).toBe(1);
    expect(union.entries_from_theirs).toBe(2);
    const mergedEvents = union.merged
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { eventId: string; sequence: number });
    // Suffixes order by timestamp (e3 before e2), and every sequence is
    // renumbered consecutively so the strict store loader accepts the stream.
    expect(mergedEvents.map((entry) => entry.eventId)).toEqual([
      "e1",
      "e3",
      "e2",
      "e4",
    ]);
    expect(mergedEvents.map((entry) => entry.sequence)).toEqual([1, 2, 3, 4]);

    expect(mergeRelationshipEventStreams(base, ours, ours).strategy).toBe(
      "identical",
    );
    expect(mergeRelationshipEventStreams(base, ours, base).strategy).toBe(
      "fast_forward_ours",
    );
    const ffTheirs = mergeRelationshipEventStreams(base, base, theirs);
    expect(ffTheirs.strategy).toBe("fast_forward_theirs");
    expect(ffTheirs.entries_from_theirs).toBe(2);
    expect(mergeRelationshipEventStreams("", "", "").merged).toBe("");

    // Duplicate eventId on both suffixes deduplicates instead of double-appending.
    const duplicated = mergeRelationshipEventStreams(
      base,
      `${base}${event("dup", 2, "2026-07-19T00:03:00.000Z")}\n`,
      `${base}${event("dup", 2, "2026-07-19T00:03:00.000Z")}\n${event("e9", 3, "2026-07-19T00:04:00.000Z")}\n`,
    );
    expect(duplicated.entries_total).toBe(3);

    // Timestamp ties keep the ours side first while preserving each side's
    // original append order.
    const tieOurs = `${base}${event("tie-c", 2, "2026-07-19T00:05:00.000Z")}\n${event("tie-b", 3, "2026-07-19T00:05:00.000Z")}\n`;
    const tieTheirs = `${base}${event("tie-a", 2, "2026-07-19T00:05:00.000Z")}\n`;
    const tied = mergeRelationshipEventStreams(base, tieOurs, tieTheirs);
    expect(
      tied.merged
        .trim()
        .split("\n")
        .map((line) => (JSON.parse(line) as { eventId: string }).eventId),
    ).toEqual(["e1", "tie-c", "tie-b", "tie-a"]);

    // Legacy/custom relationship events may omit the optional timestamp. They
    // still merge deterministically through the eventId fallback.
    const withoutTimestamp = mergeRelationshipEventStreams(
      base,
      `${base}${JSON.stringify({ eventId: "no-ts-b", sequence: 2 })}\n`,
      `${base}${JSON.stringify({ eventId: "no-ts-a", sequence: 2 })}\n`,
    );
    expect(
      withoutTimestamp.merged
        .trim()
        .split("\n")
        .map((line) => (JSON.parse(line) as { eventId: string }).eventId),
    ).toEqual(["e1", "no-ts-b", "no-ts-a"]);

    const mixedTimestampPresence = mergeRelationshipEventStreams(
      base,
      `${base}${JSON.stringify({ eventId: "no-ts", sequence: 2 })}\n`,
      `${base}${event("has-ts", 2, "2026-07-19T00:06:00.000Z")}\n`,
    );
    expect(
      mixedTimestampPresence.merged
        .trim()
        .split("\n")
        .map((line) => (JSON.parse(line) as { eventId: string }).eventId),
    ).toEqual(["e1", "has-ts", "no-ts"]);

    const inverseTimestampPresence = mergeRelationshipEventStreams(
      base,
      `${base}${event("has-ts", 2, "2026-07-19T00:06:00.000Z")}\n`,
      `${base}${JSON.stringify({ eventId: "no-ts", sequence: 2 })}\n`,
    );
    expect(
      inverseTimestampPresence.merged
        .trim()
        .split("\n")
        .map((line) => (JSON.parse(line) as { eventId: string }).eventId),
    ).toEqual(["e1", "has-ts", "no-ts"]);

    expect(() =>
      mergeRelationshipEventStreams(base, "<<<<<<< ours\n", ""),
    ).toThrow(/unresolved conflict markers/);
    expect(() => mergeRelationshipEventStreams(base, "not json\n", "")).toThrow(
      /invalid JSON/,
    );
    expect(() =>
      mergeRelationshipEventStreams(base, '{"sequence":2}\n', ""),
    ).toThrow(/not a relationship event/);
  });

  it("runs the relationship merge driver artifact end to end", async () => {
    await withTempPmPath(async (context) => {
      const event = (eventId: string, sequence: number, ts: string): string =>
        JSON.stringify({
          eventId,
          relationshipId: "rel-1",
          action: "append",
          author: "spec",
          timestamp: ts,
          sequence,
        });
      const basePath = path.join(context.tempRoot, "rel-base.jsonl");
      const oursPath = path.join(context.tempRoot, "rel-ours.jsonl");
      const theirsPath = path.join(context.tempRoot, "rel-theirs.jsonl");
      const base = `${event("e1", 1, "2026-07-19T00:00:00.000Z")}\n`;
      await Promise.all([
        writeFile(basePath, base, "utf8"),
        writeFile(
          oursPath,
          `${base}${event("e2", 2, "2026-07-19T00:01:00.000Z")}\n`,
          "utf8",
        ),
        writeFile(
          theirsPath,
          `${base}${event("e3", 2, "2026-07-19T00:02:00.000Z")}\n`,
          "utf8",
        ),
      ]);
      const result = await runMergeDriver(
        { artifact: "relationship", basePath, oursPath, theirsPath },
        { path: context.pmPath },
      );
      expect(result.ok).toBe(true);
      expect(result.relationship?.strategy).toBe("union_reanchor");
      expect(result.relationship?.entries_total).toBe(3);
      const merged = (await readFile(oursPath, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { sequence: number });
      expect(merged.map((entry) => entry.sequence)).toEqual([1, 2, 3]);
    });
  });

  it("refreshes and audits the merge fence after schema/type changes (pm-i4fx)", async () => {
    await withTempPmPath(async (context) => {
      const priorCwd = process.cwd();
      try {
        process.chdir(context.tempRoot);
        // No git repository yet: refresh is a no-op, audit sees no fence.
        expect(
          (await refreshMergeAttributeFenceIfInstalled(context.pmPath)).status,
        ).toBe("no_git");
        execFileSync("git", ["init", "-q"], { cwd: context.tempRoot });
        expect(
          (await refreshMergeAttributeFenceIfInstalled(context.pmPath)).status,
        ).toBe("not_installed");
        expect(
          (await auditMergeAttributeFence(context.pmPath, ["tasks"])).status,
        ).toBe("not_installed");

        // A .gitattributes without the fence marker still counts as not installed.
        await writeFile(
          path.join(context.tempRoot, ".gitattributes"),
          "*.bin binary\n",
          "utf8",
        );
        expect(
          (await auditMergeAttributeFence(context.pmPath, ["tasks"])).status,
        ).toBe("not_installed");
        expect(
          (await refreshMergeAttributeFenceIfInstalled(context.pmPath)).status,
        ).toBe("not_installed");

        await runMergeInstall({}, { path: context.pmPath });
        expect(
          (await refreshMergeAttributeFenceIfInstalled(context.pmPath)).status,
        ).toBe("unchanged");

        const lockOwners: string[] = [];
        setActiveExtensionServices({
          overrides: [
            {
              layer: "project",
              name: "merge-fence-lock-capture",
              service: "lock_acquire",
              run: (serviceContext) => {
                const payload = serviceContext.payload as {
                  id?: unknown;
                  owner?: unknown;
                };
                if (payload.id === "merge-fence") {
                  lockOwners.push(String(payload.owner));
                  return async () => undefined;
                }
                return undefined;
              },
            },
          ],
        });
        const priorAuthor = process.env.PM_AUTHOR;
        try {
          delete process.env.PM_AUTHOR;
          expect(
            (await refreshMergeAttributeFenceIfInstalled(context.pmPath))
              .status,
          ).toBe("unchanged");
          process.env.PM_AUTHOR = "other-author";
          expect(
            (await refreshMergeAttributeFenceIfInstalled(context.pmPath))
              .status,
          ).toBe("unchanged");
          expect(lockOwners).toEqual(["test-author", "other-author"]);
        } finally {
          if (priorAuthor === undefined) {
            delete process.env.PM_AUTHOR;
          } else {
            process.env.PM_AUTHOR = priorAuthor;
          }
          setActiveExtensionServices(null);
        }

        // Absolute tracker roots refresh their owning repository even when an
        // embedded caller happens to run from a different git checkout.
        const unrelatedRepository = await mkdtemp(
          path.join(os.tmpdir(), "pm-merge-unrelated-git-"),
        );
        workspaces.push(unrelatedRepository);
        execFileSync("git", ["init", "-q"], { cwd: unrelatedRepository });
        process.chdir(unrelatedRepository);
        expect(
          (await refreshMergeAttributeFenceIfInstalled(context.pmPath)).status,
        ).toBe("unchanged");
        process.chdir(context.tempRoot);
        expect(
          (
            await auditMergeAttributeFence(
              context.pmPath,
              resolveProjectMergeTypeFolders(await readSettings(context.pmPath)),
            )
          ).status,
        ).toBe("ok");

        // A truncated managed block is drift, not a silently accepted fence.
        const installedAttributesPath = path.join(
          context.tempRoot,
          ".gitattributes",
        );
        const installedAttributes = await readFile(
          installedAttributesPath,
          "utf8",
        );
        await writeFile(
          installedAttributesPath,
          installedAttributes.replace(PM_GITATTRIBUTES_V2_END, ""),
          "utf8",
        );
        const truncatedAudit = await auditMergeAttributeFence(context.pmPath, [
          "tasks",
        ]);
        expect(truncatedAudit.status).toBe("drift");
        expect(truncatedAudit.missing_patterns.length).toBeGreaterThan(0);
        await runMergeInstall({}, { path: context.pmPath });

        // Simulate a schema-added type folder: the committed fence is now stale.
        const staleAudit = await auditMergeAttributeFence(context.pmPath, [
          "tasks",
          "spikes",
        ]);
        expect(staleAudit.status).toBe("drift");
        expect(staleAudit.missing_patterns.join("\n")).toContain("spikes");
        expect(staleAudit.path).toBe(
          path.join(context.tempRoot, ".gitattributes"),
        );

        // Hand-editing the fence produces stale lines the audit reports too.
        const attributesPath = path.join(context.tempRoot, ".gitattributes");
        const current = await readFile(attributesPath, "utf8");
        await writeFile(
          attributesPath,
          current.replace(
            PM_GITATTRIBUTES_V2_START,
            `${PM_GITATTRIBUTES_V2_START}\n".agents/pm/ghosts/*.toon" merge=pm-item-toon`,
          ),
          "utf8",
        );
        const ghostAudit = await auditMergeAttributeFence(context.pmPath, [
          "tasks",
        ]);
        expect(ghostAudit.status).toBe("drift");
        expect(ghostAudit.stale_patterns.join("\n")).toContain("ghosts");

        // Concurrent refreshes serialize: exactly one rewrites the stale fence
        // and the follower observes the reconciled contract.
        expect(
          (
            await Promise.all([
              refreshMergeAttributeFenceIfInstalled(context.pmPath),
              refreshMergeAttributeFenceIfInstalled(context.pmPath),
            ])
          )
            .map((outcome) => outcome.status)
            .sort(),
        ).toEqual(["refreshed", "unchanged"]);
      } finally {
        process.chdir(priorCwd);
      }
    });
  });

  it("rejects an initialized tracker outside a git repository", async () => {
    await withTempPmPath(async (context) => {
      const priorCwd = process.cwd();
      try {
        process.chdir(context.tempRoot);
        await expect(
          runMergeInstall({}, { path: context.pmPath }),
        ).rejects.toThrow(/requires a git repository/);
      } finally {
        process.chdir(priorCwd);
      }
    });
  });

  it("uses protected source coordinates as a fallback while explicit tracker paths win", async () => {
    await withTempPmPath(async (context) => {
      execFileSync("git", ["init", "-q"], { cwd: context.tempRoot });
      const sandboxRoot = await mkdtemp(
        path.join(os.tmpdir(), "pm-merge-linked-sandbox-"),
      );
      workspaces.push(sandboxRoot);
      const canonicalSandboxRoot = await realpath(sandboxRoot);
      execFileSync("git", ["init", "-q"], { cwd: sandboxRoot });
      const sandboxPmRoot = path.join(sandboxRoot, ".agents", "pm");
      await mkdir(sandboxPmRoot, { recursive: true });
      await writeFile(
        path.join(sandboxPmRoot, "settings.json"),
        await readFile(path.join(context.pmPath, "settings.json"), "utf8"),
        "utf8",
      );
      const previousSourcePmPath = process.env.PM_SOURCE_PM_PATH;
      const previousSourceWorkspaceRoot = process.env.PM_SOURCE_WORKSPACE_ROOT;
      const previousSourceContextAccess = process.env.PM_SOURCE_CONTEXT_ACCESS;
      const previousSourceWriteOverride =
        process.env.PM_ALLOW_SOURCE_CONTEXT_WRITES;
      process.env.PM_SOURCE_PM_PATH = context.pmPath;
      process.env.PM_SOURCE_WORKSPACE_ROOT = context.tempRoot;
      try {
        const sourceInstalled = await runMergeInstall({ dryRun: true }, {});
        expect(sourceInstalled.workspace_root).toBe(context.tempRoot);
        expect(sourceInstalled.gitattributes.schema_scope).toBe("project");
        expect(sourceInstalled.gitattributes.patterns).toContain(
          '".agents/pm/tasks/*.toon" merge=pm-item-toon',
        );
        process.env.PM_SOURCE_CONTEXT_ACCESS = "read_only";
        const previousCwd = process.cwd();
        try {
          process.chdir(sandboxRoot);
          const sandboxInstalled = await runMergeInstall({}, {});
          expect(sandboxInstalled.workspace_root).toBe(canonicalSandboxRoot);
          expect(
            resolveMergeInstallContext({
              cwd: sandboxRoot,
              dryRun: false,
              environment: process.env,
            }),
          ).toMatchObject({
            source_context_selected: false,
            source_policy: { write_override_applied: false },
          });
          await expect(
            readFile(path.join(context.tempRoot, ".gitattributes"), "utf8"),
          ).rejects.toMatchObject({ code: "ENOENT" });
          process.env.PM_ALLOW_SOURCE_CONTEXT_WRITES = "1";
          const overridden = await runMergeInstall({ dryRun: true }, {});
          expect(overridden.workspace_root).toBe(context.tempRoot);
          expect(
            resolveMergeInstallContext({
              cwd: sandboxRoot,
              dryRun: false,
              environment: process.env,
            }),
          ).toMatchObject({
            source_context_selected: true,
            source_policy: { write_override_applied: true },
          });
          // Whitespace around the inherited tracker path selects the same tracker.
          const padded = { ...process.env, PM_SOURCE_PM_PATH: `${process.env.PM_SOURCE_PM_PATH} ` };
          expect(resolveMergeInstallContext({ cwd: sandboxRoot, dryRun: false, environment: padded }).pm_root).toBe(process.env.PM_SOURCE_PM_PATH);
          const relative = { ...process.env, PM_SOURCE_PM_PATH: "source", PM_SOURCE_WORKSPACE_ROOT: "." };
          expect(resolveMergeInstallContext({ cwd: sandboxRoot, dryRun: false, environment: relative })).toMatchObject({ pm_root: path.resolve("source"), workspace_start: process.cwd() });
          // A folder of exactly that name wins, and a tracker below the source never takes its place. Windows has no such names.
          if (process.platform !== "win32") {
            const spaced = path.join(sandboxRoot, "source ");
            await mkdir(path.join(spaced, ".agents", "pm"), { recursive: true });
            await writeFile(path.join(spaced, ".agents", "pm", "settings.json"), '{"id_prefix": "pm-"}');
            expect(resolveMergeInstallContext({ cwd: sandboxRoot, dryRun: false, environment: { ...process.env, PM_SOURCE_PM_PATH: spaced } }).pm_root).toBe(spaced);
          }
        } finally {
          process.chdir(previousCwd);
        }
        delete process.env.PM_SOURCE_PM_PATH;
        delete process.env.PM_SOURCE_WORKSPACE_ROOT;
        delete process.env.PM_SOURCE_CONTEXT_ACCESS;
        delete process.env.PM_ALLOW_SOURCE_CONTEXT_WRITES;
        const sourceFallbackCwd = process.cwd();
        try {
          process.chdir(context.tempRoot);
          const cwdInstalled = await runMergeInstall({ dryRun: true }, {});
          expect(cwdInstalled.workspace_root).toBe(context.tempRoot);
        } finally {
          process.chdir(sourceFallbackCwd);
        }
        process.env.PM_SOURCE_PM_PATH = context.pmPath;
        process.env.PM_SOURCE_WORKSPACE_ROOT = context.tempRoot;
        const explicitInstalled = await runMergeInstall(
          { dryRun: true },
          { path: sandboxPmRoot },
        );
        expect(explicitInstalled.workspace_root).toBe(canonicalSandboxRoot);
        expect(explicitInstalled.pm_root).toBe(
          path.join(canonicalSandboxRoot, ".agents", "pm"),
        );
        expect(explicitInstalled.gitattributes.patterns).toContain(
          '".agents/pm/tasks/*.toon" merge=pm-item-toon',
        );
      } finally {
        if (previousSourcePmPath === undefined) {
          delete process.env.PM_SOURCE_PM_PATH;
        } else {
          process.env.PM_SOURCE_PM_PATH = previousSourcePmPath;
        }
        if (previousSourceWorkspaceRoot === undefined) {
          delete process.env.PM_SOURCE_WORKSPACE_ROOT;
        } else {
          process.env.PM_SOURCE_WORKSPACE_ROOT = previousSourceWorkspaceRoot;
        }
        if (previousSourceContextAccess === undefined) {
          delete process.env.PM_SOURCE_CONTEXT_ACCESS;
        } else {
          process.env.PM_SOURCE_CONTEXT_ACCESS = previousSourceContextAccess;
        }
        if (previousSourceWriteOverride === undefined) {
          delete process.env.PM_ALLOW_SOURCE_CONTEXT_WRITES;
        } else {
          process.env.PM_ALLOW_SOURCE_CONTEXT_WRITES =
            previousSourceWriteOverride;
        }
      }
    });
  });

  it("propagates non-missing gitattributes read failures", async () => {
    await withTempPmPath(async (context) => {
      execFileSync("git", ["init", "-q"], { cwd: context.tempRoot });
      await mkdir(path.join(context.tempRoot, ".gitattributes"));
      const priorCwd = process.cwd();
      try {
        process.chdir(context.tempRoot);
        await expect(
          runMergeInstall({}, { path: context.pmPath }),
        ).rejects.toMatchObject({
          code: expect.stringMatching(/^(EISDIR|EACCES)$/),
        });
      } finally {
        process.chdir(priorCwd);
      }
    });
  });
});
