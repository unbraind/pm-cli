/** Settling a workspace document that was changed outside pm (GH-1944). */
import { appendFile, chmod, copyFile, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import fsPromises from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as fsUtils from "../../../src/core/fs/fs-utils.js";
import * as historyModule from "../../../src/core/history/history.js";
import { appendWorkspaceAuditEvent, getWorkspaceHistoryPath, inspectWorkspaceHistoryState, writeWorkspaceJsonWithHistory } from "../../../src/core/history/workspace-history.js";
import { clearSettingsReadCache } from "../../../src/core/store/settings-read-cache.js";
import * as lockModule from "../../../src/core/lock/lock.js";
import * as settingsModule from "../../../src/core/store/settings.js";
import { readSettings, writeSettings } from "../../../src/core/store/settings.js";
import { runHistoryRepair, runHistoryRepairAll } from "../../../src/sdk/history-repair.js";
import { runRestore } from "../../../src/sdk/lifecycle/restore.js";
import { runWithExactItemLookup } from "../../../src/core/store/exact-item-lookup-scope.js";
import { runHistoryCompact } from "../../../src/sdk/history-compact.js";
import { resolveHistorySubject, resolveHistoryWorkspace } from "../../../src/sdk/history/subject.js";
import { PmClient, runAction } from "../../../src/sdk/runtime.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

type Tracker = Awaited<ReturnType<typeof tracker>>;

/** A tracker with two recorded settings states and an editor for the file. */
async function tracker(pmPath: string) {
  const file = path.join(pmPath, "settings.json");
  const global = { path: pmPath };
  const setPrefix = async (prefix: string) => {
    const settings = await readSettings(pmPath);
    settings.author_default = prefix;
    await writeSettings(pmPath, settings);
  };
  const stored = async () => JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  const edit = async (change: Record<string, unknown>) => {
    await writeFile(file, JSON.stringify({ ...(await stored()), ...change }));
    clearSettingsReadCache(pmPath);
  };
  await setPrefix("first");
  await setPrefix("second");
  return { pmPath, file, global, setPrefix, stored, edit, events: async () => (await readFile(getWorkspaceHistoryPath(pmPath), "utf8")).trim().split("\n") };
}

const withTracker = (run: (state: Tracker) => Promise<void>) => withTempPmPath(async ({ pmPath }) => run(await tracker(pmPath)));
const common = (pmRoot: string) => ({ pmRoot, op: "test", author: "tester", lockTtlSeconds: 30, lockWaitMs: 1000 });

afterEach(() => vi.restoreAllMocks());

describe("a workspace document changed outside pm", () => {
  it("is refused with two commands, and the first one keeps the change", async () => {
    await withTracker(async ({ pmPath, global, setPrefix, stored, edit, events }) => {
      await edit({ author_default: "by hand" });
      const refusal = await setPrefix("third").catch((error: unknown) => error as { code: string; context: { examples: string[] } });
      expect(refusal).toMatchObject({ code: "workspace_history_state_conflict", context: { examples: [expect.stringMatching(/ --pm-path .* history repair _workspace --dry-run$/u), expect.stringMatching(/ history repair _workspace$/u), expect.stringMatching(/ restore _workspace \d{4}-/u)] } });
      const before = await events();
      const preview = await runHistoryRepair("_workspace", { dryRun: true }, global);
      expect(preview).toMatchObject({ changed: true, workspace_documents: { documents: [{ document_path: "settings.json", changed_paths: ["/author_default"] }], missing: [], unusable: [] }, warnings: [] });
      expect(JSON.stringify(preview)).not.toContain("by hand");
      expect(await events()).toEqual(before);

      const repaired = await runHistoryRepair("_workspace", { message: "wanted", author: "tester" }, global);
      expect(repaired).toMatchObject({ changed: true, history: { audit_entry_added: true }, warnings: [] });
      const after = await events();
      expect(after.slice(0, -1)).toEqual(before);
      expect(JSON.parse(after.at(-1)!)).toMatchObject({ op: "history_repair", author: "tester", message: "wanted", context: { document_paths: ["settings.json"] } });
      expect((await inspectWorkspaceHistoryState(pmPath)).ok).toBe(true);
      await setPrefix("third");
      expect(await stored()).toMatchObject({ author_default: "third" });
      expect(await runHistoryRepair("_workspace", {}, global)).toMatchObject({ changed: false, warnings: ["history_repair_no_changes"] });
    });
  });

  it("is undone by the command the refusal names, without an item of that name", async () => {
    await withTracker(async ({ pmPath, global, setPrefix, stored, edit }) => {
      await edit({ author_default: "by hand" });
      const refusal = await setPrefix("third").catch((error: unknown) => error as { context: { examples: string[] } });
      const target = (refusal as { context: { examples: string[] } }).context.examples[2]!.split(" ").at(-1)!;
      const restored = await runRestore("_workspace", target, { message: "unwanted" }, global);
      expect(restored).toMatchObject({ item: { id: "_workspace" }, changed_fields: ["settings.json"], workspace_documents: [{ document_path: "settings.json", changed_paths: ["/author_default"] }], restored_from: { kind: "timestamp", version: 2, history_index: 2 }, warnings: [] });
      expect(restored.item).not.toHaveProperty("documents");
      expect(await stored()).toMatchObject({ author_default: "second" });
      expect(await runRestore("_workspace", "1", {}, global)).toMatchObject({ restored_from: { kind: "version", version: 1 } });
      expect((await readSettings(pmPath)).author_default).toBe("first");
      expect(await runRestore("_workspace", "1", {}, global)).toMatchObject({ changed_fields: [] });
      expect((await inspectWorkspaceHistoryState(pmPath)).ok).toBe(true);
      expect((await new PmClient({ pmRoot: pmPath, noExtensions: true }).list({})).items).toEqual([]);
    });
  });

  it("is not taken over when pm cannot use it, and a lost one is named", async () => {
    await withTracker(async ({ pmPath, file, global, stored, edit }) => {
      const other = path.join(pmPath, "governance.json");
      await writeWorkspaceJsonWithHistory({ ...common(pmPath), filePath: other, raw: '{"floor":1}\n' });
      await rm(other);
      await edit({ locks: "none" });
      expect(await runHistoryRepair("_workspace", {}, global)).toMatchObject({ changed: false, warnings: ["history_repair_no_changes", "history_workspace_document_missing:governance.json", "history_workspace_document_unusable:settings.json"] });
      await writeFile(file, Buffer.from('{"author_default":"caf\u00e9"}', "latin1"));
      expect((await runHistoryRepair("_workspace", {}, global)).workspace_documents!.unusable).toEqual(["settings.json"]);
      await writeFile(file, "{");
      clearSettingsReadCache(pmPath);
      expect((await runHistoryRepair("_workspace", {}, global)).workspace_documents).toEqual({ documents: [], missing: ["governance.json"], unusable: ["settings.json"] });
      expect((await runRestore("_workspace", "3", {}, global)).changed_fields).toEqual(["governance.json", "settings.json"]);
      expect(await stored()).toMatchObject({ author_default: "second" });
      expect(JSON.parse(await readFile(other, "utf8"))).toEqual({ floor: 1 });
      // A document the version does not know yet stays.
      await runRestore("_workspace", "1", {}, global);
      expect(JSON.parse(await readFile(other, "utf8"))).toEqual({ floor: 1 });
    });
  });

  it("settles a document an edit has already put back to an older version", async () => {
    await withTracker(async ({ pmPath, global, edit }) => {
      await edit({ author_default: "first" });
      expect(await runRestore("_workspace", "1", {}, global)).toMatchObject({ workspace_documents: [{ document_path: "settings.json", changed_paths: ["/author_default"] }] });
      expect((await inspectWorkspaceHistoryState(pmPath)).ok).toBe(true);
    });
  });

  it.each([
    ["schema/policies.json", { version: 1, enforcement: "advise", policies: [] }, { version: 1, enforcement: "advise", policies: "none" }, { version: 1, enforcement: "refuse", policies: [] }],
    ["improvement-ledger.json", { format_version: 1, observations: [] }, { format_version: 1, observations: {} }, undefined],
    ["templates/example.json", { name: "example", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", options: { title: "x" } }, { name: "example", options: [] }, undefined],
    ["schema/fields.json", { fields: [] }, { fields: "none" }, undefined],
    ["schema/workflows.json", { workflow: {} }, [], undefined],
    ["extension-migrations.json", { version: 1, updated_at: "", entries: [] }, null, undefined],
    ["assurance.json", { version: 1, measurements: [], assertions: [], gates: [], bundles: [] }, { version: 9 }, undefined],
  ])("is judged by the reader of %s", async (documentPath, valid, invalid, edited) => {
    await withTracker(async ({ pmPath, global }) => {
      const file = path.join(pmPath, documentPath);
      await mkdir(path.dirname(file), { recursive: true });
      await writeWorkspaceJsonWithHistory({ ...common(pmPath), filePath: file, raw: JSON.stringify(valid) });
      await writeFile(file, JSON.stringify(invalid));
      expect((await runHistoryRepair("_workspace", {}, global)).workspace_documents).toEqual({ documents: [], missing: [], unusable: [documentPath] });
      if (edited === undefined) return;
      await writeFile(file, JSON.stringify(edited));
      expect((await runHistoryRepair("_workspace", {}, global)).workspace_documents!.documents).toEqual([{ document_path: documentPath, changed_paths: ["/enforcement"] }]);
    });
  });

  it("is restored from a stream that starts with an audit event", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      await appendWorkspaceAuditEvent({ ...common(pmPath), op: "policy_refused", context: {}, message: "nothing was written" });
      const { stored, edit, setPrefix, global } = await tracker(pmPath);
      await edit({ author_default: "by hand" });
      const refusal = await setPrefix("third").catch((error: unknown) => error as { context: { examples: string[] } });
      await runRestore("_workspace", (refusal as { context: { examples: string[] } }).context.examples[2]!.split(" ").at(-1)!, {}, global);
      expect(await stored()).toMatchObject({ author_default: "second" });
    });
  });

  it("names a change of the whole document by the empty pointer", async () => {
    await withTracker(async ({ pmPath, global }) => {
      const file = path.join(pmPath, "schema", "types.json");
      await writeWorkspaceJsonWithHistory({ ...common(pmPath), filePath: file, raw: "[]" });
      await writeFile(file, '{"definitions":[]}');
      expect((await runHistoryRepair("_workspace", { dryRun: true }, global)).workspace_documents!.documents).toEqual([{ document_path: "schema/types.json", changed_paths: [""] }]);
    });
  });

  it("is written neither for a revision guard nor for a version that cannot be reconstructed", async () => {
    await withTracker(async ({ pmPath, file, global, edit, events }) => {
      await edit({ author_default: "by hand" });
      const before = await readFile(file, "utf8");
      const history = await events();
      for (const [action, id] of [["restore", "_workspace"], ["history-repair", "_workspace"], ["history-repair", "#_workspace"]] as const) {
        await expect(runAction({ action, id, target: "1", path: pmPath, noExtensions: true, expectHash: "a".repeat(64) })).rejects.toMatchObject({ context: { code: "expect_hash_requires_mutation" } });
      }
      const first = JSON.parse(history[0]!) as Parameters<typeof historyModule.sealHistoryRecord>[0];
      await writeFile(getWorkspaceHistoryPath(pmPath), `${[JSON.stringify(historyModule.sealHistoryRecord({ ...first, replay_inexact: true })), ...history.slice(1)].join("\n")}\n`);
      await expect(runRestore("_workspace", "1", {}, global)).rejects.toMatchObject({ context: { code: "history_version_unreconstructable" } });
      expect(await readFile(file, "utf8")).toBe(before);
    });
  });

  it("keeps its stream apart from items that bear a similar name", async () => {
    await withTracker(async ({ pmPath, global, stored }) => {
      const { settings, typeRegistry } = await resolveHistoryWorkspace(pmPath);
      await mkdir(path.join(pmPath, "chores"), { recursive: true });
      await writeFile(path.join(pmPath, "chores", "_workspace.toon"), 'id: _workspace\ntitle: left by an old restore\ntype: Chore\nstatus: open\npriority: 2\ntags[0]:\ncreated_at: "2026-01-01T00:00:00.000Z"\nupdated_at: "2026-01-01T00:00:00.000Z"\n');
      expect(await resolveHistorySubject(pmPath, "_workspace", settings, typeRegistry.type_to_folder)).toMatchObject({ id: "_workspace", located: null });
      await runWithExactItemLookup(pmPath, "_WORKSPACE", async () => {
        await expect(resolveHistorySubject(pmPath, "_WORKSPACE", settings, typeRegistry.type_to_folder)).rejects.toThrow("not found");
        // A file system that ignores case finds the files under every spelling, the one of the item as well.
        await copyFile(path.join(pmPath, "chores", "_workspace.toon"), path.join(pmPath, "chores", "_WORKSPACE.copy"));
        await rename(path.join(pmPath, "chores", "_WORKSPACE.copy"), path.join(pmPath, "chores", "_WORKSPACE.toon"));
        const exists = vi.spyOn(fsUtils, "pathExists").mockImplementation(async (target) => path.basename(target) === "_WORKSPACE.jsonl");
        const real = vi.spyOn(fsPromises, "realpath").mockResolvedValue(getWorkspaceHistoryPath(pmPath));
        await expect(resolveHistorySubject(pmPath, "_WORKSPACE", settings, typeRegistry.type_to_folder)).rejects.toThrow("not found");
        expect(real).toHaveBeenCalledWith(expect.stringContaining("_WORKSPACE.jsonl"));
        exists.mockRestore();
        real.mockRestore();
        // Where case counts, an item under that spelling with a stream of its own is one as every other.
        if (await fsUtils.pathExists(path.join(pmPath, "chores", "_Workspace.toon"))) return;
        await writeFile(path.join(pmPath, "history", "_WORKSPACE.jsonl"), "");
        expect(await resolveHistorySubject(pmPath, "_WORKSPACE", settings, typeRegistry.type_to_folder)).toMatchObject({ id: "_WORKSPACE", located: { type: "Chore" } });
        await rm(path.join(pmPath, "history", "_WORKSPACE.jsonl"));
        await rm(path.join(pmPath, "chores", "_WORKSPACE.toon"));
      });
      expect(await runHistoryCompact("_workspace", { before: "2", message: "short" }, global)).toMatchObject({ id: "_workspace" });
      await appendFile(getWorkspaceHistoryPath(pmPath), '{"ts":"2026-');
      expect(await runHistoryRepair("_workspace", { salvageTail: true }, global)).toMatchObject({ id: "_workspace", changed: true });
      expect(await stored()).toMatchObject({ author_default: "second" });
      expect((await inspectWorkspaceHistoryState(pmPath)).ok).toBe(true);
    });
  });

  it.runIf(process.platform !== "win32" && process.getuid?.() !== 0)("reads a retained stream in a folder that may be entered but not listed", async () => {
    await withTracker(async ({ pmPath }) => {
      const { settings, typeRegistry } = await resolveHistoryWorkspace(pmPath);
      const folder = path.join(pmPath, "history");
      await writeFile(path.join(folder, "pm-gone.jsonl"), "");
      await chmod(folder, 0o311);
      try {
        expect(await resolveHistorySubject(pmPath, "pm-gone", settings, typeRegistry.type_to_folder)).toMatchObject({ id: "pm-gone", located: null });
      } finally {
        await chmod(folder, 0o755);
      }
    });
  });

  it("takes a retained stream whose real name differs in more than its case, or only in the form of an accent", async () => {
    await withTracker(async ({ pmPath }) => {
      const { settings, typeRegistry } = await resolveHistoryWorkspace(pmPath);
      const folder = path.join(pmPath, "history");
      await writeFile(path.join(folder, "pm-gone.jsonl"), "");
      const find = () => resolveHistorySubject(pmPath, "pm-gone", settings, typeRegistry.type_to_folder);
      const real = vi.spyOn(fsPromises, "realpath");
      for (const [name, found] of [["elsewhere.jsonl", true], ["PM-gone.jsonl", false]] as const) {
        real.mockResolvedValue(path.join(folder, name));
        if (found) await expect(find(), name).resolves.toMatchObject({ id: "pm-gone" });
        else await expect(find(), name).rejects.toThrow("not found");
      }
      // The file is gone by the time its name is asked for; reading it tells that better than a spelling does.
      real.mockRejectedValue(new Error("ENOENT"));
      await expect(find()).resolves.toMatchObject({ id: "pm-gone" });
      const accented = "pm-caf\u00e9";
      await writeFile(path.join(folder, `${accented}.jsonl`), "");
      real.mockResolvedValue(path.join(folder, `${accented.normalize("NFD")}.jsonl`));
      await runWithExactItemLookup(pmPath, accented, async () => {
        await expect(resolveHistorySubject(pmPath, accented, settings, typeRegistry.type_to_folder)).resolves.toMatchObject({ id: accented });
      });
      real.mockRestore();
    });
  });

  it("stays as it was when the event of a restore cannot be written", async () => {
    await withTracker(async ({ pmPath, file, global }) => {
      const other = path.join(pmPath, "governance.json");
      await writeWorkspaceJsonWithHistory({ ...common(pmPath), filePath: other, raw: '{"floor":1}\n' });
      await rm(other);
      // Bytes that are no UTF-8 have to survive the way back as well.
      await writeFile(file, Buffer.from('{"author_default":"caf\u00e9"}', "latin1"));
      const before = await readFile(file);
      vi.spyOn(historyModule, "appendHistoryEntry").mockRejectedValueOnce(new Error("disk full"));
      await expect(runRestore("_workspace", "3", {}, global)).rejects.toThrow("disk full");
      expect(await readFile(file)).toEqual(before);
      await expect(readFile(other, "utf8")).rejects.toThrow("ENOENT");
    });
  });

  it("is restored only when no schema command is in the middle of its own change", async () => {
    await withTracker(async ({ pmPath, file, global, edit }) => {
      await edit({ author_default: "by hand" });
      const settings = await readSettings(pmPath);
      settings.locks.wait_ms = 0;
      const release = await lockModule.acquireLock(pmPath, "schema-fields", 60, "schema add-field", false, false, 0);
      vi.spyOn(settingsModule, "readSettings").mockResolvedValue(settings);
      const before = await readFile(file, "utf8");
      await expect(runRestore("_workspace", "1", {}, global)).rejects.toMatchObject({ exitCode: 4 });
      expect(await readFile(file, "utf8")).toBe(before);
      await release();
      const taken = vi.spyOn(lockModule, "acquireLock");
      expect((await runRestore("_workspace", "1", { force: true }, global)).changed_fields).toEqual(["settings.json"]);
      expect(taken.mock.calls.slice(0, 4).map(([, lock, , , force]) => [lock, force])).toEqual(["schema-types", "schema-statuses", "schema-fields", "workspace-history"].map((lock) => [lock, true]));
    });
  });

  it("is left out with a byte order mark, and a policy file above the limit of its reader", async () => {
    await withTracker(async ({ pmPath, file, global }) => {
      await writeFile(file, `\ufeff${JSON.stringify({ author_default: "x" })}`);
      const policies = path.join(pmPath, "schema", "policies.json");
      await mkdir(path.dirname(policies), { recursive: true });
      await writeWorkspaceJsonWithHistory({ ...common(pmPath), filePath: policies, raw: '{"version":1,"enforcement":"advise","policies":[]}' });
      await writeFile(policies, `{"version":1,"enforcement":"refuse","policies":[]}${" ".repeat(1_048_576)}`);
      expect((await runHistoryRepair("_workspace", {}, global)).workspace_documents).toEqual({ documents: [], missing: [], unusable: ["schema/policies.json", "settings.json"] });
    });
  });

  it("comes back in a size its reader takes", async () => {
    await withTracker(async ({ pmPath, global }) => {
      const file = path.join(pmPath, "schema", "policies.json");
      await mkdir(path.dirname(file), { recursive: true });
      const raw = JSON.stringify({ version: 1, enforcement: "advise", policies: Array.from({ length: 120 }, (_, index) => ({ id: `p${index}`, authors: Array.from({ length: 64 }, (_name, author) => `${author}`.padEnd(120, "a")) })) });
      await writeWorkspaceJsonWithHistory({ ...common(pmPath), filePath: file, raw });
      await rm(file);
      await runRestore("_workspace", "3", {}, global);
      expect((await readFile(file, "utf8")).trim()).toBe(raw);
      expect(Buffer.byteLength(JSON.stringify(JSON.parse(raw), null, 2))).toBeGreaterThan(1_000_000);
    });
  });

  it("is not restored over a folder that stands in its place", async () => {
    await withTracker(async ({ pmPath, global, stored }) => {
      const other = path.join(pmPath, "governance.json");
      await writeWorkspaceJsonWithHistory({ ...common(pmPath), filePath: other, raw: '{"floor":1}' });
      await rm(other);
      await mkdir(other);
      await expect(runRestore("_workspace", "3", {}, global)).rejects.toMatchObject({ code: "EISDIR" });
      expect(await stored()).toMatchObject({ author_default: "second" });
    });
  });

  it("is restored by its time from a stream whose compaction kept no version numbers", async () => {
    await withTracker(async ({ pmPath, global, events }) => {
      await runHistoryCompact("_workspace", { before: "2", message: "short" }, global);
      const [baseline, ...later] = (await events()).map((line) => JSON.parse(line) as Parameters<typeof historyModule.sealHistoryRecord>[0]);
      const legacy = historyModule.sealHistoryRecord({ ...baseline!, context: {} });
      await writeFile(getWorkspaceHistoryPath(pmPath), `${[legacy, ...later].map((entry) => JSON.stringify(entry)).join("\n")}\n`);
      expect((await runRestore("_workspace", new Date().toISOString(), {}, global)).restored_from).toMatchObject({ kind: "timestamp", version: null });
    });
  });

  it("comes back as settings.json when that file is gone", async () => {
    await withTracker(async ({ file, global, stored }) => {
      await rm(file);
      expect((await runRestore("_workspace", "2", {}, global)).changed_fields).toEqual(["settings.json"]);
      expect(await stored()).toMatchObject({ author_default: "second" });
      await expect(runRestore("pm-none", "1", {}, { path: path.join(path.dirname(file), "elsewhere") })).rejects.toThrow("Tracker is not initialized");
    });
  });

  it("keeps a readable history when only a part of the event could be written", async () => {
    await withTracker(async ({ pmPath, global, edit, events }) => {
      await edit({ author_default: "by hand" });
      const before = await events();
      const probe = await open(getWorkspaceHistoryPath(pmPath), "r");
      const handles = Object.getPrototypeOf(probe) as typeof probe;
      await probe.close();
      const { writeFile: writeWhole } = handles;
      vi.spyOn(handles, "writeFile").mockImplementation(async function (this: typeof probe, data, ...rest) {
        if (!String(data).includes('"op":"history_repair"')) return writeWhole.call(this, data, ...rest);
        await this.write(String(data).slice(0, 20));
        throw new Error("ENOSPC");
      });
      await expect(runHistoryRepair("_workspace", {}, global)).rejects.toThrow("ENOSPC");
      vi.restoreAllMocks();
      expect(await events()).toEqual(before);
      expect((await runHistoryRepair("_workspace", {}, global)).changed).toBe(true);
      expect((await inspectWorkspaceHistoryState(pmPath)).ok).toBe(true);
    });
  });

  it("names the documents a failed restore could not put back", async () => {
    await withTracker(async ({ file, global, edit }) => {
      await edit({ author_default: "by hand" });
      const write = fsUtils.writeFileAtomic;
      let writes = 0;
      vi.spyOn(fsUtils, "writeFileAtomic").mockImplementation(async (...args) => {
        if (args[0] === file && (writes += 1) > 1) throw new Error("disk full");
        return write(...args);
      });
      vi.spyOn(historyModule, "appendHistoryEntry").mockRejectedValueOnce(new Error("no space for the event"));
      await expect(runRestore("_workspace", "1", {}, global)).rejects.toThrow("no space for the event. These documents could not be put back: settings.json.");
    });
  });

  it("is left alone by the bulk repair and waits for a chain that verifies", async () => {
    await withTracker(async ({ pmPath, global, edit, events }) => {
      await edit({ author_default: "by hand" });
      const before = await events();
      expect((await runHistoryRepairAll({}, global)).warnings).toContain("history_workspace_documents_need_explicit_repair");
      expect(await events()).toEqual(before);

      const [first, second] = before as [string, string];
      await writeFile(getWorkspaceHistoryPath(pmPath), `${second}\n`);
      await appendFile(getWorkspaceHistoryPath(pmPath), `${first}\n`);
      const preview = await runHistoryRepair("_workspace", { dryRun: true }, global).catch((error: unknown) => error);
      expect(preview).toMatchObject({ warnings: expect.arrayContaining(["history_workspace_documents_unchecked_until_chain_repair"]) });
      // One run repairs the chain and then takes the document over.
      expect(await runHistoryRepair("_workspace", {}, global)).toMatchObject({ changed: true, workspace_documents: { documents: [{ document_path: "settings.json" }] } });
      expect((await inspectWorkspaceHistoryState(pmPath)).ok).toBe(true);
    });
  });
});
