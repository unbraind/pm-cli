import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { compareItemSourceFiles } from "../../../../src/core/store/item-source-scan.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const FOLDERS = { Task: "tasks", Issue: "issues", Ghost: "ghosts" };

describe("item source scan (pm-23lmm5)", () => {
  it("judges every item file under the proposed schema and today's, and reports which it strands", async () => {
    await withTempPmPath(async (context) => {
      for (const type of ["Task", "Issue"]) {
        expect(
          context.runCli(["create", "--title", `a ${type}`, "--type", type, "--description", "probe"]).code,
        ).toBe(0);
      }
      const { schema } = await readSettings(context.pmPath);
      // A type without items has no folder, and a file that is no item is not judged.
      await writeFile(path.join(context.pmPath, "tasks", "notes.txt"), "not an item", "utf8");
      expect(await compareItemSourceFiles(context.pmPath, FOLDERS, schema, schema)).toEqual({
        unreadable_folders: [],
        alike_files: new Map(),
        unchecked_files: [],
        stranded: [],
      });

      // The same files under a schema that requires a field none of them holds.
      const requiring = {
        ...schema,
        fields: [...schema.fields, { key: "owner_team", type: "string" as const, commands: ["create" as const], required: true }],
      };
      const [issue] = await readdir(path.join(context.pmPath, "issues"));
      const [task] = (await readdir(path.join(context.pmPath, "tasks"))).filter((file) => file !== "notes.txt");
      expect(await compareItemSourceFiles(context.pmPath, FOLDERS, schema, requiring)).toEqual({
        unreadable_folders: [],
        alike_files: new Map(),
        unchecked_files: [],
        // Folders and files are read in name order.
        stranded: [
          { path: `issues/${issue}`, reason: "missing required schema field: owner_team" },
          { path: `tasks/${task}`, reason: "missing required schema field: owner_team" },
        ],
      });

      // The read of one item refuses bytes that are not UTF-8 and a format this
      // runtime does not know under any schema, so the proposed one was never
      // shown to strand them: they are unchecked.
      const source = await readFile(path.join(context.pmPath, "tasks", task as string));
      await writeFile(path.join(context.pmPath, "tasks", "pm-bytes.toon"), Buffer.concat([source, Buffer.from([0xff])]));
      await writeFile(
        path.join(context.pmPath, "tasks", "pm-future.toon"),
        `${source.toString("utf8").replace(/^pm_format_version: .*\n/mu, "")}pm_format_version: 99\n`,
        "utf8",
      );
      const strict = await compareItemSourceFiles(context.pmPath, FOLDERS, schema, requiring);
      expect(strict.unchecked_files).toEqual(["tasks/pm-bytes.toon", "tasks/pm-future.toon"]);
      expect(strict.stranded.map((failure) => failure.path)).toEqual([`issues/${issue}`, `tasks/${task}`]);
      await Promise.all(["pm-bytes.toon", "pm-future.toon"].map((name) => rm(path.join(context.pmPath, "tasks", name))));

      // A file that is no item document is refused under any schema, so it is unchecked too.
      await writeFile(path.join(context.pmPath, "tasks", "pm-broken.toon"), "id: pm-broken\ntitle: [unterminated\n", "utf8");
      expect(await compareItemSourceFiles(context.pmPath, FOLDERS, schema, schema)).toEqual({
        unreadable_folders: [],
        alike_files: new Map(),
        unchecked_files: ["tasks/pm-broken.toon"],
        stranded: [],
      });
    });
  }, 60_000);

  it("lists each type folder once, however it is spelled, and passes over a directory named like an item (Codex review round 26 on PR #1848)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["create", "--title", "one", "--type", "Task", "--description", "probe"]).code).toBe(0);
      const { schema } = await readSettings(context.pmPath);
      const requiring = {
        ...schema,
        fields: [...schema.fields, { key: "owner_team", type: "string" as const, commands: ["create" as const], required: true }],
      };
      // A nested type folder whose name ends like an item file is judged as its own folder, never as a file.
      await mkdir(path.join(context.pmPath, "tasks", "reports.toon"));
      const [task] = (await readdir(path.join(context.pmPath, "tasks"))).filter((name) => name !== "reports.toon");
      const spellings = { Task: "tasks", Spike: "tasks/", Probe: "./tasks", Report: "tasks/reports.toon" };
      expect(await compareItemSourceFiles(context.pmPath, spellings, schema, requiring)).toEqual({
        unreadable_folders: [],
        alike_files: new Map(),
        unchecked_files: [],
        stranded: [{ path: `tasks/${task}`, reason: "missing required schema field: owner_team" }],
      });
    });
  }, 60_000);

  it("names a root-level type folder '.', never an absolute path (Codex review round 27 on PR #1848)", async () => {
    await withTempPmPath(async (context) => {
      const { schema } = await readSettings(context.pmPath);
      await writeFile(path.join(context.pmPath, "pm-broken.toon"), "id: pm-broken\ntitle: [unterminated\n", "utf8");
      const scan = await compareItemSourceFiles(context.pmPath, { Root: "./" }, schema, schema);
      expect(scan.unchecked_files).toEqual(["./pm-broken.toon"]);
    });
  }, 60_000);

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "lists a folder two names reach once, and passes over a directory it cannot open (Codex review round 27 on PR #1848)",
    async () => {
      await withTempPmPath(async (context) => {
        expect(context.runCli(["create", "--title", "one", "--type", "Task", "--description", "probe"]).code).toBe(0);
        const { schema } = await readSettings(context.pmPath);
        const requiring = {
          ...schema,
          fields: [...schema.fields, { key: "owner_team", type: "string" as const, commands: ["create" as const], required: true }],
        };
        const [task] = await readdir(path.join(context.pmPath, "tasks"));
        await symlink(path.join(context.pmPath, "tasks"), path.join(context.pmPath, "alias"), "dir");
        const sealed = path.join(context.pmPath, "tasks", "sealed.toon");
        await mkdir(sealed);
        // A link named like an item file that leads to a directory is no item either.
        await mkdir(path.join(context.pmPath, "elsewhere"));
        await symlink(path.join(context.pmPath, "elsewhere"), path.join(context.pmPath, "tasks", "pointer.toon"), "dir");
        await chmod(sealed, 0o000);
        try {
          // The link sorts first, so it names the folder; the sealed directory is a folder that cannot be listed.
          expect(await compareItemSourceFiles(context.pmPath, { Task: "tasks", Alias: "alias", Sealed: "tasks/sealed.toon" }, schema, requiring)).toEqual({
            unreadable_folders: ["tasks/sealed.toon"],
            alike_files: new Map(),
            unchecked_files: [],
            stranded: [{ path: `alias/${task}`, reason: "missing required schema field: owner_team" }],
          });
        } finally {
          await chmod(sealed, 0o755);
        }
      });
    },
    60_000,
  );

  it("reads the files and writes nothing", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["create", "--title", "one", "--type", "Task", "--description", "probe"]).code).toBe(0);
      expect(context.runCli(["list", "--json"]).code).toBe(0);
      const { schema } = await readSettings(context.pmPath);
      const runtime = path.join(context.pmPath, "runtime");
      const snapshot = async () =>
        Promise.all(
          (await readdir(runtime))
            .filter((name) => name.startsWith("metadata-cache"))
            .sort()
            .map(async (name) => [name, await readFile(path.join(runtime, name), "utf8")]),
        );
      const before = await snapshot();
      expect(before.length).toBeGreaterThan(0);
      await compareItemSourceFiles(context.pmPath, FOLDERS, schema, { ...schema, unknown_field_policy: "reject" });
      expect(await snapshot()).toEqual(before);
    });
  }, 60_000);

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports a type folder it cannot list, because the items in it were not judged",
    async () => {
      await withTempPmPath(async (context) => {
        const { schema } = await readSettings(context.pmPath);
        const folder = path.join(context.pmPath, "tasks");
        await mkdir(folder, { recursive: true });
        await chmod(folder, 0o000);
        try {
          expect(await compareItemSourceFiles(context.pmPath, FOLDERS, schema, schema)).toEqual({
            unreadable_folders: ["tasks"],
            alike_files: new Map(),
            unchecked_files: [],
            stranded: [],
          });
        } finally {
          await chmod(folder, 0o755);
        }
      });
    },
    60_000,
  );
});
