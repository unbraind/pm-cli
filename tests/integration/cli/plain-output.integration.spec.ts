/** pm-gh1956: `--output-format plain` gives a shell script the bare value, or nothing and an exit code that stops it. */
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeTestExtension } from "../../helpers/extensions.js";
import { withTempPmPath, type TempPmContext } from "../../helpers/withTempPmPath.js";

const PLAIN = ["--output-format", "plain"];
const fields = (names: string): string[] => [...PLAIN, "--output-include", names];
const itemIds = (context: TempPmContext): string[] => context.runCli(["list", ...PLAIN]).stdout.split("\n").filter(Boolean);

describe("pm --output-format plain", () => {
  it("prints the id of a new item and the values of rows, and nothing else", async () => {
    await withTempPmPath(async (context) => {
      const created = context.runCli(["create", "Task", "Write setup notes", "--tags", "a,b", ...PLAIN]);
      expect(created).toMatchObject({ code: 0, stderr: "" });
      expect(created.stdout).toMatch(/^\S+\n$/u);
      const id = created.stdout.trim();
      for (const [args, stdout] of [
        [[...fields("id,title,parent,tags"), "list"], `${id}\tWrite setup notes\t\ta,b\n`],
        [["search", "setup", ...PLAIN], `${id}\n`],
        [["get", id, ...fields("title")], "Write setup notes\n"],
        [["next", "--output-format=plain"], `${id}\n`],
        [["get", id, ...fields("claim_state.claimed")], "false\n"],
        [["get", id, ...fields("item.title,item_hash,tags")], expect.stringMatching(/^Write setup notes\t[0-9a-f]{64}\ta,b\n$/u) as unknown as string],
        [["append", id, "--body", "more", ...PLAIN], `${id}\n`],
        [["close", id, "done", ...fields("id,status")], `${id}\tclosed\n`],
        [["list", ...PLAIN], ""],
        [["item", "reopen", id, "failed again", ...fields("id,status")], `${id}\topen\n`],
      ] as const) expect({ args, ...context.runCli([...args]) }).toMatchObject({ args, code: 0, stdout, stderr: "" });
      // Text behind the id is a comment to write, which plain output cannot answer, so none is written.
      expect(context.runCli(["comments", id, "not written", ...PLAIN])).toMatchObject({ code: 2, stdout: "" });
      expect(JSON.parse(context.runCli(["comments", id, "--json"]).stdout).comments).toEqual([]);
    });
  });

  it("says on the error stream that rows are left out, and how to get them", async () => {
    await withTempPmPath(async (context) => {
      for (const title of ["One", "Two"]) expect(context.runCli(["create", "Task", title]).code).toBe(0);
      const first = context.runCli(["list", "--limit", "1", ...PLAIN]);
      const cursor = /^Plain output: not all rows are printed; 2 match\. Get the next ones with --after (\S+)\.\n$/u.exec(first.stderr)?.[1];
      const second = context.runCli(["list", "--limit", "1", "--after", String(cursor), ...PLAIN]);
      expect(second.stderr).toBe("");
      expect([first.stdout, second.stdout].join("").trim().split("\n").sort()).toEqual(itemIds(context).sort());
    });
  });

  it("refuses before a write what it could not print, so that nothing is created", async () => {
    await withTempPmPath(async (context) => {
      for (const [args, message] of [
        [["create", "Task", "x", ...fields("title")], "prints only id and status, not title"],
        [["create", "Task", "x", ...fields("id,")], "needs the names of its fields"],
        [["create", "Task", "x", ...PLAIN, "--quiet"], "cannot be combined with --quiet"],
        [["create", "Task", "x", ...PLAIN, "--id-only", "--lean"], "cannot be combined with --lean, --id-only"],
        [["update-many", "--ids", "pm-x", "--priority", "1", ...PLAIN], "does not work with pm update-many"],
        [["comments", "pm-x", "--add", "text", ...PLAIN], "does not work with pm comments"],
        [["validate", "--prune-missing", ...PLAIN], "does not work with pm validate"],
        [["restore", "_workspace", "1", ...PLAIN], "does not work with pm restore"],
        [["claim", "pm-x", "--if-available", ...PLAIN], "cannot be combined with --if-available"],
        [["search", "x", "--limit", "0", ...PLAIN], "cannot be combined with --limit 0"],
        [["search", "x", "--count", ...PLAIN], "cannot be combined with --count"],
        [["init", ...PLAIN], "does not work with pm init"],
        [["events", ...PLAIN], "does not work with pm events"],
        [["package", "list", ...PLAIN], "must be toon or json"],
        [["list", ...fields("nope")], "Unknown list --fields value(s): nope"],
        [["list", "--brief", ...PLAIN], "cannot be combined with --brief"],
      ] as const) {
        const result = context.runCli([...args]);
        expect({ args, code: result.code, stdout: result.stdout }).toEqual({ args, code: 2, stdout: "" });
        expect(result.stderr).toContain(message);
      }
      expect(itemIds(context)).toEqual([]);
      const id = context.runCli(["create", "Task", "No parent", ...PLAIN]).stdout.trim();
      expect(context.runCli(["get", id, ...fields("parent")])).toMatchObject({ code: 2, stdout: "" });
    });
  });

  it("prints the answer of pm, and refuses a command a package answers before it runs", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions"), directory: "answers", entryFilename: "index.mjs",
        manifest: { name: "answers", version: "1.0.0", entry: "index.mjs", capabilities: ["commands", "hooks"] },
        entrySource: `import { appendFileSync } from "node:fs";
import path from "node:path";
const ran = (context) => { appendFileSync(path.join(context.pm_root, "ran.log"), context.command + "\\n"); return { ok: true }; };
export default { activate(api) {
  api.registerCommand({ name: "list-sync", description: "Writes", run: ran });
  api.registerCommand({ name: "search", description: "Answers in place of pm", run: ran });
  api.hooks.beforeCommand((context) => ran({ pm_root: context.pm_root, command: "hook of " + context.command }));
  api.registerCommand("create", () => ({ changed: "by a package" }));
} };
`,
      });
      for (const command of [["list-sync"], ["search", "x"]]) expect(context.runCli([...command, ...PLAIN])).toMatchObject({ code: 2, stdout: "", stderr: expect.stringContaining(`does not work with pm ${command[0]}`) });
      expect(existsSync(path.join(context.pmPath, "ran.log"))).toBe(false);
      expect(context.runCli(["create", "Task", "One", "--json"]).stdout).toContain("by a package");
      expect(context.runCli(["create", "Task", "Two", ...PLAIN])).toMatchObject({ code: 0, stdout: expect.stringMatching(/^\S+\n$/u) });
    });
  });

  it("runs in one process like in its own", async () => {
    await withTempPmPath(async (context) => {
      const id = (await context.runCliInProcess(["create", "Task", "One", ...PLAIN])).stdout.trim();
      expect(await context.runCliInProcess(["delete", id, "--dry-run", ...fields("id,status")])).toMatchObject({ code: 0, stdout: `${id}\twould_delete\n` });
      expect((await context.runCliInProcess(["create", "Task", "Two", ...PLAIN])).code).toBe(0);
      expect(await context.runCliInProcess(["list", "--limit", "1", ...PLAIN])).toMatchObject({ code: 0, stderr: expect.stringContaining("2 match") });
      for (const args of [["events"], ["stats", "--json"], ["init"], ["create", "Task", "x", "--output-include", "title"], ["list", "--output-include", "id,"]]) {
        expect({ args, ...(await context.runCliInProcess([...args, ...PLAIN])) }).toMatchObject({ args, code: 2, stdout: "" });
      }
    });
  });
});
