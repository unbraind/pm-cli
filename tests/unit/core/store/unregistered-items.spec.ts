import fs, { open, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serializeItemDocument } from "../../../../src/core/item/item-format.js";
import { normalizeItemTypeFolder } from "../../../../src/core/item/type-registry.js";
import { renderPmCommand } from "../../../../src/core/shared/command-line.js";
import { findUnregisteredItems, unregisteredItemSteps, unregisteredItemWarnings } from "../../../../src/core/store/unregistered-items.js";
import { assertCompleteListResult, inspectCompleteListResult } from "../../../../src/sdk/query/complete-list.js";
import { runFilesLookup } from "../../../../src/sdk/files.js";
import { runList } from "../../../../src/sdk/query/list.js";
import { runValidate } from "../../../../src/sdk/governance/validate.js";
import { withTempDir } from "../../../helpers/temp.js";
import { createTaskFixture } from "../../../helpers/createTaskFixture.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return { ...original, open: vi.fn(original.open), readFile: vi.fn(original.readFile), readdir: vi.fn(original.readdir) };
});
const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

const TYPES = { Task: "tasks" };
const NOW = "2026-12-29T00:00:00.000Z";

/** The text of an item file. */
function item(id: string, type = "Plant"): string {
  return serializeItemDocument({
    metadata: { id, title: id, description: "", type, status: "open", priority: 2, tags: [], created_at: NOW, updated_at: NOW },
    body: "",
  }, { format: "toon" });
}

/** Write files below a root, with their folders. */
async function write(root: string, files: Record<string, string | Buffer>): Promise<void> {
  for (const [file, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), content);
  }
}

afterEach(() => vi.mocked(readdir).mockReset().mockImplementation(actual.readdir));

describe("items of a type that is not registered (GH-1933)", () => {
  it("counts the items of the histories that no known type holds, wherever they lie, and nothing else", async () => {
    await withTempDir("pm-unregistered-", async (root) => {
      const recorded = (op: string, id: string): string => `{"op":"create"}\n${JSON.stringify({ op, id })}\n`;
      await write(root, {
        "tasks/t-1.toon": item("t-1", "Task"),
        "tasks/t-2.md": "an item in the other format",
        "plants/t-3.toon": "torn",
        // A file system that ignores case can hold the file in another spelling than the history.
        "plants/T-4.toon": item("t-4"),
        // A type can keep its items below another folder, one of another type or one pm uses itself.
        "tasks/beds/t-5.toon": item("t-5", "Bed"),
        // A folder named like the file of an item is none.
        "t-5.md/note": "",
        "tasks/t-6.toon/note": "",
        "templates/plants/t-6.toon": item("t-6"),
        // The type is known, whatever the case of its letters, and only this folder is not its own.
        "former/t-7.toon": item("t-7", "task"),
        // The file of this item holds another one, so nothing says which type it has.
        "unnamed/t-8.toon": item("t-88"),
        // Copies: of an item that is known, further down than the item itself, and in a link.
        "backup/t-1.toon": item("t-1", "Task"),
        "runtime/copies/t-3.toon": item("t-3"),
        // A note with the name of a deleted item, an item without a history and one no folder of the search holds are none.
        "docs/t-9.md": "Notes",
        "plants/t-10.toon": item("t-10"),
        "history/_workspace.jsonl": recorded("schema:add-type", "x"),
        "history/t-9.jsonl": recorded("delete", "t-9"),
        "history/t-11.jsonl": recorded("update", "t-11"),
        "history/t-12.jsonl": recorded("update", "t-12"),
        "history/notes.txt": "",
        "t-11.toon": item("t-11"),
        "node_modules/x/t-12.toon": item("t-12"),
        ".git/t-12.toon": item("t-12"),
        ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`history/t-${n}.jsonl`, recorded("update", `t-${n}`)])),
      });
      // A link is looked at, and its folders are not, so a link to the tracker itself ends.
      await fs.symlink(root, path.join(root, "loop"), "dir");
      await fs.symlink("nowhere", path.join(root, "gone"));
      // A folder beside the tracker that a link leads to.
      const linked = path.join(root, "..", `${path.basename(root)}-unnamed`);
      await fs.rename(path.join(root, "unnamed"), linked);
      try {
        await fs.symlink(linked, path.join(root, "unnamed"), "dir");
        const scan = await findUnregisteredItems(root, TYPES);
        expect(scan).toEqual({
          folders: [
            { folder: ".", item_count: 1, item_type: "Plant" },
            { folder: "former", item_count: 1, item_type: "task", registered_folder: "tasks" },
            { folder: "plants", item_count: 2, item_type: "Plant" },
            { folder: "tasks/beds", item_count: 1, item_type: "Bed" },
            { folder: "templates/plants", item_count: 1, item_type: "Plant" },
            { folder: "unnamed", item_count: 1 },
          ],
          unreadable_folders: [],
          item_files: ["former/t-7.toon", "plants/t-3.toon", "plants/T-4.toon", "t-11.toon", "tasks/beds/t-5.toon", "templates/plants/t-6.toon", "unnamed/t-8.toon"],
        });
        expect(unregisteredItemWarnings(scan)).toContain("item_list_type_unregistered:plants:2");

        // The commands act on this tracker. A type has one folder, so it is declared once and never moved away from its items.
        const command = renderPmCommand(["--pm-path", path.relative(process.cwd(), root), "schema", "add-type"]);
        const steps = unregisteredItemSteps(root, scan.folders);
        expect(steps).toEqual([
          expect.stringContaining("pm package install"),
          expect.stringContaining(`${command} Plant --folder plants. Where the tracker refuses unknown fields`),
          "Move the item files in ., templates/plants to plants, the one folder of the type Plant, or out of the tracker when they are copies.",
          "Move the item files in former to tasks, the one folder of the type task, or out of the tracker when they are copies.",
          expect.stringContaining(`${command} Bed --folder tasks/beds.`),
          expect.stringMatching(/add-type (?:'<Type>'|"<Type>"|<Type>) --folder unnamed/u),
        ]);
        expect(unregisteredItemSteps(root, scan.folders.slice(1, 2))).toEqual([steps[3]]);
        expect(unregisteredItemSteps(root, scan.folders.slice(0, 1))[1]).toContain(`${command} Plant --folder ./.`);
        // The command drops a blank at the end, and with it the folder, unless a slash follows.
        expect(unregisteredItemSteps(root, [{ folder: "plants ", item_count: 1, item_type: "Plant" }])[1]).toContain(`${renderPmCommand(["--pm-path", path.relative(process.cwd(), root), "schema", "add-type", "Plant", "--folder", "plants /"])}.`);
        expect(path.join(root, normalizeItemTypeFolder("plants /"))).toBe(path.join(root, "plants ", path.sep));
        // A package can register a name the command does not take.
        expect(unregisteredItemSteps(root, [{ folder: "stories", item_count: 1, item_type: "User Story" }])[1]).toBe("Only a package can register the type User Story, because pm schema add-type does not take this name.");
        // With their types known, nothing is left out.
        const known = { ...TYPES, Plant: "plants", Bed: "tasks/beds", Template: "templates/plants", Other: "unnamed", A: "./", B: "former" };
        expect(await findUnregisteredItems(root, known)).toEqual({ folders: [], unreadable_folders: [], item_files: [] });
      } finally {
        await fs.rm(linked, { recursive: true });
      }
    });
  });

  it.skipIf(process.platform !== "linux")("keeps two items apart whose ids differ in case only", async () => {
    await withTempDir("pm-unregistered-", async (root) => {
      await write(root, {
        "tasks/T-1.toon": item("T-1", "Task"),
        "history/T-1.jsonl": "{}\n",
        "plants/t-1.toon": item("t-1"),
        "history/t-1.jsonl": "{}\n",
      });
      expect((await findUnregisteredItems(root, TYPES)).item_files).toEqual(["plants/t-1.toon"]);
      expect((await findUnregisteredItems(root, { Plant: "plants" })).item_files).toEqual(["tasks/T-1.toon"]);
    });
  });

  it("reads the last record of a history whatever its length, and takes one it cannot read for no deletion", async () => {
    await withTempDir("pm-unregistered-", async (root) => {
      const long = JSON.stringify({ op: "delete", note: "x".repeat(70_000) });
      await write(root, {
        "history/t-1.jsonl": `{}\n${long}\n`,
        "history/t-2.jsonl": `${long}\n{"op":"delete"}\n`,
        "history/t-3.jsonl": '{"op":"delete"}\n{"op":"up',
        "history/t-4.jsonl": "",
        "history/t-5.jsonl": "null\n",
        ...Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`plants/t-${n}.toon`, item(`t-${n}`)])),
      });
      expect((await findUnregisteredItems(root, TYPES)).item_files).toEqual(["plants/t-3.toon", "plants/t-4.toon", "plants/t-5.toon"]);
    });
  });

  it("names a folder it cannot look into only while an item is missing, and takes a missing tracker for an empty one", async () => {
    await withTempDir("pm-unregistered-", async (root) => {
      expect(await findUnregisteredItems(path.join(root, "absent"), TYPES)).toEqual({ folders: [], unreadable_folders: [], item_files: [] });
      await write(root, {
        "herbs/t-1.toon": item("t-1"),
        "history/t-1.jsonl": "{}\n",
        "closed/x": "",
        "tasks/t-2.toon": item("t-2", "Task"),
      });
      vi.mocked(readdir).mockImplementation((async (...args: Parameters<typeof readdir>) => {
        if (["closed", "tasks"].includes(path.basename(String(args[0])))) throw Object.assign(new Error("denied"), { code: "EACCES" });
        return actual.readdir(...args);
      }) as unknown as typeof readdir);
      const found = { folders: [{ folder: "herbs", item_count: 1, item_type: "Plant" }], item_files: ["herbs/t-1.toon"] };
      expect(await findUnregisteredItems(root, TYPES)).toEqual({ ...found, unreadable_folders: [] });
      // Whoever reads the items of a known folder reports that folder.
      await write(root, { "history/t-3.jsonl": "{}\n" });
      const scan = await findUnregisteredItems(root, TYPES);
      expect(scan).toEqual({ ...found, unreadable_folders: ["closed"] });
      expect(unregisteredItemWarnings(scan)).toEqual(["item_list_type_unregistered:herbs:1", "item_list_directory_read_failed:closed"]);
      vi.mocked(readdir).mockImplementation((async (...args: Parameters<typeof readdir>) => {
        if (String(args[0]) === root) throw Object.assign(new Error("denied"), { code: "EACCES" });
        return actual.readdir(...args);
      }) as unknown as typeof readdir);
      expect((await findUnregisteredItems(root, TYPES)).unreadable_folders).toEqual(["."]);
      // A file system that looks up each entry fails a listing when one is gone by then, and the folder is still there.
      vi.mocked(readdir).mockImplementation((async (...args: Parameters<typeof readdir>) => {
        if (args[1] !== undefined && ["history", "herbs"].includes(path.basename(String(args[0])))) throw Object.assign(new Error("gone"), { code: "ENOENT" });
        return actual.readdir(...args);
      }) as unknown as typeof readdir);
      expect((await findUnregisteredItems(root, TYPES)).unreadable_folders).toEqual(["herbs", "history"]);
      // Without the histories nobody knows whether an item is missing.
      vi.mocked(readdir).mockRejectedValue(Object.assign(new Error("denied"), { code: "EACCES" }));
      expect(await findUnregisteredItems(root, TYPES)).toEqual({ folders: [], unreadable_folders: ["history"], item_files: [] });
    });
  });

  it("opens the history of an item only when a file of it lies in an unknown folder (GH-1952)", async () => {
    await withTempDir("pm-unregistered-", async (root) => {
      const deleted = Array.from({ length: 200 }, (_, index) => `t-${index}`);
      await write(root, {
        "tasks/t-live.toon": item("t-live", "Task"),
        "history/t-live.jsonl": '{"op":"create"}\n',
        "closed/x": "",
        ...Object.fromEntries(deleted.map((id) => [`history/${id}.jsonl`, '{"op":"create"}\n{"op":"delete"}\n'])),
      });
      const opened = (): string[] => [...vi.mocked(open).mock.calls, ...vi.mocked(readFile).mock.calls]
        .map(([file]) => path.relative(root, String(file)).split(path.sep).join("/")).filter((file) => file.startsWith("history/"));
      const search = async (types: Record<string, string> = TYPES): Promise<{ scan: Awaited<ReturnType<typeof findUnregisteredItems>>; histories: string[]; listed: number }> => {
        for (const spy of [open, readFile, readdir]) vi.mocked(spy).mockClear();
        const scan = await findUnregisteredItems(root, types);
        return { scan, histories: opened(), listed: vi.mocked(readdir).mock.calls.length };
      };
      const none = { folders: [], unreadable_folders: [], item_files: [] };
      // The folders are the tracker itself, the histories, the tasks and the closed one, each listed once.
      expect(await search()).toEqual({ scan: none, histories: [], listed: 4 });

      // A stale copy of a deleted item takes a look at its own history, and is none.
      await write(root, { "plants/t-7.toon": item("t-7") });
      expect(await search()).toEqual({ scan: none, histories: ["history/t-7.jsonl"], listed: 5 });
      // The live item is left out once its type is not known, and it is the only one.
      expect((await search({ Plant: "plants" })).scan).toEqual({ ...none, folders: [{ folder: "tasks", item_count: 1, item_type: "Task" }], item_files: ["tasks/t-live.toon"] });

      // A folder nobody can list can hold an item only while one is missing, and only the histories tell.
      vi.mocked(readdir).mockImplementation((async (...args: Parameters<typeof readdir>) => {
        if (path.basename(String(args[0])) === "closed") throw Object.assign(new Error("denied"), { code: "EACCES" });
        return actual.readdir(...args);
      }) as unknown as typeof readdir);
      const closed = await search();
      expect(closed.scan).toEqual(none);
      expect(new Set(closed.histories)).toEqual(new Set(deleted.map((id) => `history/${id}.jsonl`)));
      await write(root, { "history/t-0.jsonl": '{"op":"create"}\n' });
      const missing = await search();
      expect(missing.scan).toEqual({ ...none, unreadable_folders: ["closed"] });
      // One missing item settles it.
      expect(missing.histories.length).toBeLessThan(deleted.length);
    });
  });

  it("does not take an item that is created during the search for one of an unknown type", async () => {
    await withTempDir("pm-unregistered-", async (root) => {
      await write(root, { "history/t-1.jsonl": '{"op":"create"}\n', "tasks/note.txt": "" });
      vi.mocked(readdir).mockImplementation((async (...args: Parameters<typeof readdir>) => {
        const entries = await actual.readdir(...args);
        // Its file appears right after its folder was listed.
        if (path.basename(String(args[0])) === "tasks") await write(root, { "tasks/t-1.toon": item("t-1", "Task") });
        return entries;
      }) as unknown as typeof readdir);
      expect(await findUnregisteredItems(root, TYPES)).toEqual({ folders: [], unreadable_folders: [], item_files: [] });
    });
  });

  it.runIf(process.platform !== "win32")("looks at a known folder again when its first listing failed or it has another name", async () => {
    await withTempDir("pm-unregistered-", async (root) => {
      await write(root, { "history/t-1.jsonl": "{}\n", "tasks/beds/t-1.toon": item("t-1", "Bed") });
      let failures = 1;
      vi.mocked(readdir).mockImplementation((async (...args: Parameters<typeof readdir>) => {
        if (args[1] !== undefined && path.basename(String(args[0])) === "tasks" && failures-- > 0) throw Object.assign(new Error("gone"), { code: "ENOENT" });
        return actual.readdir(...args);
      }) as unknown as typeof readdir);
      expect((await findUnregisteredItems(root, TYPES)).item_files).toEqual(["tasks/beds/t-1.toon"]);
      // As where case does not matter, the walk finds the folder under a name the types do not use.
      await fs.symlink("tasks", path.join(root, "Tasks"), "dir").catch(() => undefined);
      await write(root, { "history/t-2.jsonl": "{}\n" });
      vi.mocked(readdir).mockImplementation((async (...args: Parameters<typeof readdir>) => {
        const entries = await actual.readdir(...args);
        if (path.basename(String(args[0])) === "tasks") await write(root, { "tasks/t-2.toon": item("t-2", "Task") });
        return entries;
      }) as unknown as typeof readdir);
      expect((await findUnregisteredItems(root, TYPES)).item_files).toEqual(["tasks/beds/t-1.toon"]);
    });
  });

  it("takes a deleted item for deleted after maintenance of its history, and a snapshot for no home of an item", async () => {
    await withTempPmPath(async (context) => {
      for (const id of ["pm-gone", "pm-lost"]) createTaskFixture(context, id, "Old");
      for (const args of [["workspace", "snapshot", "create", "baseline"], ["delete", "pm-gone"], ["history-redact", "pm-gone", "--literal", "Old"]]) {
        expect(context.runCli([...args, "--json"]).code, args.join(" ")).toBe(0);
      }
      expect(await fs.readFile(path.join(context.pmPath, "history", "pm-gone.jsonl"), "utf8")).toMatch(/"op":"history_redact"[^\n]*\n$/u);
      // Nor does the copy in the snapshot count for an item whose file is gone without a deletion.
      await fs.rm(path.join(context.pmPath, "tasks", "pm-lost.toon"));
      expect(await findUnregisteredItems(context.pmPath, TYPES)).toEqual({ folders: [], unreadable_folders: [], item_files: [] });
      // Only the copies are left out, and not an item whose type had its folder beside them.
      await write(context.pmPath, { "runtime/workspace-snapshots/plants/pm-lost.toon": item("pm-lost") });
      expect((await findUnregisteredItems(context.pmPath, TYPES)).item_files).toEqual(["runtime/workspace-snapshots/plants/pm-lost.toon"]);
      // The deletion alone settles it, also where a copy lies in a folder the search looks into.
      await write(context.pmPath, { "plants/pm-gone.toon": item("pm-gone"), "plants/pm-lost.toon": item("pm-lost") });
      expect((await findUnregisteredItems(context.pmPath, TYPES)).item_files).toEqual(["plants/pm-lost.toon"]);
    });
  });

  it("makes every read that leaves them out say so, and a strict one refuse with the way to get them", async () => {
    await withTempPmPath(async (context) => {
      const id = "pm-known";
      createTaskFixture(context, id, "Known");
      const global = { path: context.pmPath };
      expect((await runList(undefined, { status: "all", full: true, strictRead: true }, global)).completeness).toEqual({
        status: "complete",
        unreadable_item_count: 0,
        unreadable_directory_count: 0,
      });
      await write(context.pmPath, { "plants/pm-plant.toon": item("pm-plant"), "history/pm-plant.jsonl": "{}\n" });
      const partial = await runList(undefined, { status: "all", full: true }, global);
      expect(partial).toMatchObject({
        total: 1,
        completeness: { status: "partial", unregistered_type_item_count: 1 },
        warnings: ["item_list_type_unregistered:plants:1"],
      });
      const inspected = inspectCompleteListResult(partial);
      expect(inspected.findings.map((finding) => finding.code)).toContain("unregistered_type_items");
      expect(() => assertCompleteListResult(partial)).toThrow();

      await expect(runList(undefined, { status: "all", full: true, strictRead: true }, global)).rejects.toMatchObject({
        message: "List source is incomplete: 1 item(s) have a type that is not registered (plants: 1).",
        context: { code: "list_source_incomplete", nextSteps: [expect.stringContaining("pm package install"), expect.stringMatching(/^Or declare the type without its package: pm .*schema add-type Plant --folder plants\. Where/u)] },
      });
      await write(context.pmPath, { "tasks/pm-torn.toon": "torn" });
      await expect(runList(undefined, { status: "all", full: true, strictRead: true }, global)).rejects.toMatchObject({
        message: "List source is incomplete: 1 item document(s) and 0 item directory/directories could not be read; 1 item(s) have a type that is not registered (plants: 1).",
        context: { nextSteps: expect.arrayContaining([expect.stringMatching(/^Run pm --pm-path .+ validate --check-storage-integrity to locate/u)]) },
      });
      await fs.rm(path.join(context.pmPath, "tasks", "pm-torn.toon"));

      const lookup = { paths: ["src/x.ts"] };
      expect((await runFilesLookup(lookup, global)).warnings).toEqual(["item_list_type_unregistered:plants:1"]);
      await expect(runFilesLookup({ ...lookup, strictRead: true }, global)).rejects.toMatchObject({
        context: { nextSteps: [expect.any(String), expect.stringContaining("add-type Plant")] },
      });

      const validated = await runValidate({ checkStorageIntegrity: true }, global);
      expect(validated.warnings).toContain("validate_storage_unregistered_type_items:1");
      expect(validated.checks[0]).toMatchObject({ status: "warn", details: { unregistered_type_folders: [{ folder: "plants", item_count: 1, item_type: "Plant" }] } });
      expect(validated.ok).toBe(true);
      // Fields of the package are unknown as well and no defect, but a file no one can read is one.
      await fs.writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ unknown_field_policy: "reject", fields: [] }));
      await write(context.pmPath, { "plants/pm-plant.toon": `${item("pm-plant")}depth: 3\n` });
      expect((await runValidate({ checkStorageIntegrity: true }, global)).warnings).not.toContain("validate_storage_unreadable_items:1");
      // Another spelling of the id is the same item, and another id is another one.
      await write(context.pmPath, { "plants/PM-Case.toon": item("pm-case"), "history/PM-Case.jsonl": "", "plants/pm-named.toon": item("pm-within"), "history/pm-named.jsonl": "" });
      expect((await runValidate({ checkStorageIntegrity: true }, global)).checks[0]).toMatchObject({
        details: { unreadable_item_files: [{ path: "plants/pm-named.toon", id: "pm-named", reason: "the file holds the item pm-within" }] },
      });
      for (const name of ["PM-Case", "pm-named"]) await fs.rm(path.join(context.pmPath, "plants", `${name}.toon`));
      await write(context.pmPath, { "plants/pm-bytes.toon": Buffer.from([0xff]), "history/pm-bytes.jsonl": "" });
      expect(await runValidate({ checkStorageIntegrity: true }, global)).toMatchObject({
        ok: false,
        checks: [{ status: "error", details: { unreadable_item_files: [{ path: "plants/pm-bytes.toon", id: "pm-bytes", reason: "the file is not valid UTF-8" }], unregistered_type_folders: [{ item_count: 2 }] } }],
      });
    });
  });
});
