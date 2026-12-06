import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { scanItemSourceFiles } from "../../../../src/core/store/item-source-scan.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const FOLDERS = { Task: "tasks", Issue: "issues", Ghost: "ghosts" };

describe("item source scan (pm-23lmm5)", () => {
  it("parses every item file under the given schema and reports the ones the reader refuses", async () => {
    await withTempPmPath(async (context) => {
      for (const type of ["Task", "Issue"]) {
        expect(
          context.runCli(["create", "--title", `a ${type}`, "--type", type, "--description", "probe"]).code,
        ).toBe(0);
      }
      const { schema } = await readSettings(context.pmPath);
      // A type without items has no folder, and a file that is no item is not judged.
      await writeFile(path.join(context.pmPath, "tasks", "notes.txt"), "not an item", "utf8");
      expect(await scanItemSourceFiles(context.pmPath, FOLDERS, schema)).toEqual({
        unreadable_folders: [],
        failures: [],
      });

      // The same files under a schema that requires a field none of them holds.
      const requiring = {
        ...schema,
        fields: [...schema.fields, { key: "owner_team", type: "string" as const, commands: ["create" as const], required: true }],
      };
      const [issue] = await readdir(path.join(context.pmPath, "issues"));
      const [task] = (await readdir(path.join(context.pmPath, "tasks"))).filter((file) => file !== "notes.txt");
      expect(await scanItemSourceFiles(context.pmPath, FOLDERS, requiring)).toEqual({
        unreadable_folders: [],
        // Folders and files are read in name order.
        failures: [
          { path: `issues/${issue}`, reason: "missing required schema field: owner_team" },
          { path: `tasks/${task}`, reason: "missing required schema field: owner_team" },
        ],
      });

      // The read of one item refuses bytes that are not UTF-8 and a format this
      // runtime does not know, so the scan refuses them too.
      const source = await readFile(path.join(context.pmPath, "tasks", task as string));
      await writeFile(path.join(context.pmPath, "tasks", "pm-bytes.toon"), Buffer.concat([source, Buffer.from([0xff])]));
      await writeFile(
        path.join(context.pmPath, "tasks", "pm-future.toon"),
        `${source.toString("utf8").replace(/^pm_format_version: .*\n/mu, "")}pm_format_version: 99\n`,
        "utf8",
      );
      const strict = await scanItemSourceFiles(context.pmPath, FOLDERS, schema);
      expect(strict.failures.map((failure) => failure.path)).toEqual(["tasks/pm-bytes.toon", "tasks/pm-future.toon"]);
      expect(strict.failures[0]?.reason).toBe("the file is not valid UTF-8");
      expect(strict.failures[1]?.reason).toContain("format");
      await Promise.all(["pm-bytes.toon", "pm-future.toon"].map((name) => rm(path.join(context.pmPath, "tasks", name))));

      // A file that is no item document is refused under any schema, with the reader's reason.
      await writeFile(path.join(context.pmPath, "tasks", "pm-broken.toon"), "id: pm-broken\ntitle: [unterminated\n", "utf8");
      const broken = await scanItemSourceFiles(context.pmPath, FOLDERS, schema);
      expect(broken.failures.map((failure) => failure.path)).toEqual(["tasks/pm-broken.toon"]);
      expect(broken.failures[0]?.reason.length).toBeGreaterThan(0);
    });
  }, 60_000);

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
      await scanItemSourceFiles(context.pmPath, FOLDERS, { ...schema, unknown_field_policy: "reject" });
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
          expect(await scanItemSourceFiles(context.pmPath, FOLDERS, schema)).toEqual({
            unreadable_folders: ["tasks"],
            failures: [],
          });
        } finally {
          await chmod(folder, 0o755);
        }
      });
    },
    60_000,
  );
});
