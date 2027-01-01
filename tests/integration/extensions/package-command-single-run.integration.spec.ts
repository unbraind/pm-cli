/**
 * A package command runs at most once per call (pm-gh1957), gets no operand it did
 * not declare (pm-gh1958), and ends the process with the exit code it declares
 * (pm-declared-exit-codes).
 */
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { handleRequest } from "../../../src/mcp/server.js";
import { PmClient } from "../../../src/sdk/index.js";
import { runRegisteredCommandForTest, activateExtensionForTest } from "../../../src/sdk/testing.js";
import { writeTestExtension } from "../../helpers/extensions.js";
import { createTestItemId } from "../../helpers/itemFactory.js";
import { withTempPmPath, type TempPmContext } from "../../helpers/withTempPmPath.js";

const SOURCE = `import { appendFileSync } from "node:fs";
import path from "node:path";
export function activate(api) {
  const register = (name, run, extra = {}) => api.registerCommand({ name: "once " + name, description: "Counts its runs", ...extra, run: (context) => {
    appendFileSync(path.join(context.pm_root, "runs.log"), name + "\\n");
    return run(context);
  } });
  register("plain", () => { throw new Error("first failure"); });
  register("rejected", async () => { throw new TypeError("fetch failed", { cause: new Error("offline") }); });
  register("text", () => { throw "no error object"; });
  register("coded", () => { throw Object.assign(new Error("refused"), { code: "demo_refused", exitCode: 4 }); });
  register("disk", () => { throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", errno: -28, syscall: "write" }); });
  register("free", (context) => ({ args: context.args }));
  register("none", () => ({ ok: true }), { arguments: [] });
  register("one", (context) => ({ args: context.args }), { arguments: [{ name: "first", required: true }], failure_hints: ["Separate patterns with a comma."] });
  register("rest", (context) => ({ args: context.args }), { arguments: [{ name: "first", required: true }, { name: "more", variadic: true }] });
  register("flagged", (context) => ({ args: context.args, depth: context.options.depth }), { arguments: [{ name: "first" }], flags: [{ long: "--depth", value_type: "number", value_name: "n", description: "Depth" }] });
  const flags = [{ long: "--name", short: "-n", value_type: "string", value_name: "text", description: "Name" }, { long: "--dry-run", value_type: "boolean", description: "Writes nothing" }, { long: "--level", value_type: "number", value_name: "n", description: "Level" }, { long: "--quiet-run", short: "-q", value_type: "bool", visible: false, description: "Hidden" }, { short: "-S", value_type: "string", value_name: "order", description: "Order" }];
  const apply = (kind) => (context) => {
    if (context.options.dryRun !== true) appendFileSync(path.join(context.pm_root, "runs.log"), kind + "\\n");
    return { dry: context.options.dryRun === true, name: context.options.name, level: context.options.level, order: context.options.S };
  };
  api.registerCommand({ name: "probe apply", description: "Writes without a preview", flags, run: apply("apply") });
  const output = { long: "--output", value_type: "string", value_name: "path", description: "Path" };
  api.registerCommand({ name: "shared", description: "Above", flags: [output, { long: "--color", value_type: "boolean", description: "Colors" }], run: apply("shared") });
  api.registerCommand({ name: "shared export", description: "Below", flags: [output, { long: "--dry-run", short: "-d", value_type: "boolean", description: "Writes nothing" }, { long: "--verbose-run", short: "-v", value_type: "boolean", description: "Says more" }], run: apply("shared export") });
  api.registerImporter("probe", apply("import"), { flags });
  api.registerExporter("probe", apply("export"), { flags });
  for (const code of [1, 9, 255]) register("exit-" + code, () => ({ ok: false, exit_code: code }));
  api.registerImporter("leave", async () => ({ ok: false, exit_code: 9 }));
  api.registerExporter("leave", async () => ({ ok: false, exit_code: 9 }), { output: { channel: "stdout" } });
  api.registerCommand({ name: "leave envelope", description: "States its code on the envelope", run: () => ({ __pm_suppress_host_output: "@unbrained/pm-cli:suppress-host-output:v1", exit_code: 9, result: { exit_code: 1 } }) });
  api.registerCommand({ name: "table export", description: "Takes many", arguments: [{ name: "ids", variadic: true }], run: (context) => ({ args: context.args }) });
  api.registerExporter("table-export", async (context) => ({ args: context.args }));
  api.registerImporter("once", async (context) => { appendFileSync(path.join(context.pm_root, "runs.log"), "import\\n"); throw new Error("import failed"); });
  api.registerExporter("once", async (context) => { appendFileSync(path.join(context.pm_root, "runs.log"), "export\\n"); throw new Error("export failed"); });
  api.registerCommand({ name: "search", description: "Narrows a core command", arguments: [{ name: "query" }], run: (context) => ({ args: context.args }) });
  api.registerCommand({ name: "stats", description: "Overrides a core command and fails", run: (context) => {
    appendFileSync(path.join(context.pm_root, "runs.log"), "stats\\n");
    throw new Error("override failed");
  } });
}
export default { activate };
`;
const MANIFEST = { name: "once", version: "1.0.0", entry: "index.mjs", capabilities: ["commands", "importers", "schema"] };

async function withPackage(run: (context: TempPmContext, runs: () => number) => Promise<void>): Promise<void> {
  await withTempPmPath(async (context) => {
    await writeTestExtension({ root: path.join(context.pmPath, "extensions"), directory: "once", manifest: MANIFEST, entryFilename: "index.mjs", entrySource: SOURCE });
    const log = path.join(context.pmPath, "runs.log");
    await run(context, () => {
      try {
        return readFileSync(log, "utf8").trim().split("\n").length;
      } catch {
        return 0;
      } finally {
        rmSync(log, { force: true });
      }
    });
  });
}

describe("a package command on the command line", () => {
  it("runs its handler once, whatever it throws, and reports that run", async () => {
    await withPackage(async (context, runs) => {
      for (const [command, code, detail] of [
        ["once plain", 1, "first failure"],
        ["once rejected", 1, "fetch failed"],
        ["once text", 1, "no error object"],
        ["once coded", 4, "refused"],
        // A fault of the host inside a handler stays the failure of its command, in the words of the package.
        ["once disk", 1, "no space left on device"],
        ["once import", 1, "import failed"],
        ["once export", 1, "export failed"],
      ] as const) {
        for (const format of [[], ["--json"]]) {
          const result = context.runCli([...command.split(" "), ...format]);
          expect({ command, format, code: result.code, runs: runs() }).toEqual({ command, format, code, runs: 1 });
          expect(result.stderr).toContain(detail);
        }
      }
    });
  });

  it("falls back to the native action where it only overrides a core command", async () => {
    await withPackage(async (context, runs) => {
      const result = context.runCli(["stats", "--json"]);
      expect({ code: result.code, runs: runs() }).toEqual({ code: 0, runs: 1 });
      expect(JSON.parse(result.stdout)).toHaveProperty("totals");
    });
  });

  it("refuses an option that would take the next option as its value, before the handler runs (GH-1963)", async () => {
    await withPackage(async (context, runs) => {
      const names = ["probe apply", "probe import", "probe export"];
      for (const [words, missing, next] of [
        [["--name", "--dry-run"], "--name <text>", "--dry-run"],
        [["-n", "--dry-run=true"], "--name <text>", "--dry-run"],
        [["--name", "--Dry-Run"], "--name <text>", "--Dry-Run"],
        [["--name", "--no-dry-run"], "--name <text>", "--no-dry-run"],
        [["--name", "-dry-run"], "--name <text>", "-dry-run"],
        // One that help leaves out is declared all the same, and its letter is read behind two hyphens as well.
        [["--name", "--quiet-run"], "--name <text>", "--quiet-run"],
        [["--name", "--q"], "--name <text>", "--q"],
        [["--name", "--no-quiet-run"], "--name <text>", "--no-quiet-run"],
        [["--dry-run", "--level", "-n", "x"], "--level <n>", "-n"],
        [["--name", "--name", "x"], "--name <text>", "--name"],
        [["--dry-run", "--name"], "--name <text>", ""],
      ] as const) {
        const command = names[words.length % names.length]!;
        for (const name of words.join(" ") === "--name --dry-run" ? names : [command]) {
          const result = context.runCli([...name.split(" "), ...words, "--json"]);
          expect({ name, words, code: result.code, runs: runs() }).toEqual({ name, words, code: 2, runs: 0 });
          const { code, detail } = JSON.parse(result.stderr.slice(result.stderr.indexOf("{"))) as { code: string; detail: string };
          expect(code).toBe("invalid_command_usage");
          expect(detail).toMatch(new RegExp(`option '(?:-n, )?${missing}' argument missing${next === "" ? "$" : `: the next word is the option ${next}\\.`}`, "u"));
        }
      }
    });
  }, 60_000);

  it("judges what a command above took by the options of the command that runs", async () => {
    await withPackage(async (context, runs) => {
      for (const words of [["--output", "--dry-run"], ["--output", "-d"], ["--output", "-d=true"], ["--output", "-vd"]]) {
        const refused = context.runCli(["shared", "export", ...words, "--json"]);
        expect({ words, code: refused.code, runs: runs() }).toEqual({ words, code: 2, runs: 0 });
        expect(refused.stderr).toContain(`the next word is the option ${words[1]!.split("=")[0]}. Write --output=<value>`);
      }
      expect(JSON.parse(context.runCli(["shared", "export", "--output", "report", "-d=true", "--json"]).stdout)).toMatchObject({ dry: true });
      expect([context.runCli(["shared", "export", "--output=--dry-run", "--json"]).code, runs()]).toEqual([0, 1]);
      // Only the command above reads this one, and it does not run.
      expect([context.runCli(["shared", "export", "--output", "--no-color", "--json"]).code, runs()]).toEqual([0, 1]);
      // The command above has no such option, so there the word is a value.
      expect([context.runCli(["shared", "--output", "--dry-run", "--json"]).code, runs()]).toEqual([0, 1]);
      // A namespace of pm, and an option of the program itself.
      const id = createTestItemId(context, { title: "Linked" });
      for (const words of [["files", "discover", id, "--note", "--apply"], ["list", "--output-limit", "--type=Task"], ["comments", id, "--add", "--if-absent", "--add", "Resolved"]]) {
        const refused = context.runCli([...words, "--json"]);
        expect([words, refused.code, refused.stderr]).toEqual([words, 2, expect.stringContaining("argument missing: the next word is the option")]);
      }
      expect(context.runCli(["comments", id, "--json"], { expectJson: true }).json).toMatchObject({ count: 0 });
      // Without `--json` the words behind it would become the body and the title of a task.
      const created = context.runCli(["create", "--body", "--json", "Bug", "Broken login"]);
      expect([created.code, created.stderr]).toEqual([2, expect.stringContaining("the next word is the option --json")]);
      expect(context.runCli(["list", "--json"], { expectJson: true }).json).toMatchObject({ count: 1 });
    });
  }, 60_000);

  it("never runs the handler for a request for help behind an option without a value", async () => {
    await withPackage(async (context, runs) => {
      for (const help of ["--help", "-h"]) {
        const refused = context.runCli(["probe", "apply", "--name", help]);
        expect({ help, code: refused.code, runs: runs() }).toEqual({ help, code: 2, runs: 0 });
        expect(refused.stderr).toContain(`the next word is the option ${help}`);
      }
      // Help as JSON is answered before any option is read.
      expect([context.runCli(["probe", "apply", "--name", "--help", "--json"]).code, runs()]).toEqual([0, 0]);
    });
  });

  it("keeps every other word a value, also one that starts with a hyphen", async () => {
    await withPackage(async (context, runs) => {
      for (const [words, answer, count] of [
        [["--name=--dry-run", "--dry-run"], { dry: true, name: "--dry-run" }, 0],
        [["--name", "ordinary", "--dry-run"], { dry: true, name: "ordinary" }, 0],
        [["--name", "-5", "--dry-run", "--level", "-3"], { dry: true, name: "-5", level: -3 }, 0],
        [["--name", "--nobody declares this", "--dry-run"], { dry: true, name: "--nobody declares this" }, 0],
        [["--name", "--undeclared"], { dry: false, name: "--undeclared" }, 1],
        // Words that look like an option of the command, which neither parser reads as one.
        [["--name", "--no-dry-run=true"], { dry: false, name: "--no-dry-run=true" }, 1],
        [["--name", "--help=topic"], { dry: false, name: "--help=topic" }, 1],
        [["--name", "-none"], { dry: false, name: "-none" }, 1],
        [["-S", "--"], { dry: false, order: "--" }, 1],
      ] as const) {
        const result = context.runCli(["probe", "apply", ...words, "--json"]);
        expect({ words, code: result.code, runs: runs() }).toEqual({ words, code: 0, runs: count });
        expect(JSON.parse(result.stdout)).toMatchObject(answer);
      }
    });
  }, 60_000);

  it("refuses extra operands before the handler runs, with the usage and a stable code", async () => {
    await withPackage(async (context, runs) => {
      for (const [args, detail] of [
        [["once", "none", "x"], "Too many arguments for extension command 'once none': x. Usage: pm once none"],
        [["once", "one", "a", "b", "c"], "Too many arguments for extension command 'once one': b c. Usage: pm once one <first> Separate patterns with a comma."],
        [["once", "flagged", "a", "--depth", "2", "b"], "Too many arguments for extension command 'once flagged': b. Usage: pm once flagged [first]"],
        [["once", "one", "a", "-30"], "Too many arguments for extension command 'once one': -30. Usage: pm once one <first> Separate patterns with a comma."],
        [["search", "alpha", "beta"], "Too many arguments for extension command 'search': beta. Usage: pm search [query]"],
        [["once", "import", "a", "b"], "Too many arguments for extension command 'once import': b. Usage: pm once import [file]"],
      ] as const) {
        const result = context.runCli(["--json", ...args]);
        expect({ args, code: result.code, runs: runs() }).toEqual({ args, code: 2, runs: 0 });
        // A warning that the package also overrides a core command can stand before the refusal.
        expect(JSON.parse(result.stderr.slice(result.stderr.indexOf("{")))).toMatchObject({ code: "too_many_arguments", detail });
      }
    });
  });

  it("hands over what the declaration allows, and everything without one", async () => {
    await withPackage(async (context, runs) => {
      for (const [args, received] of [
        [["once", "one", "a"], ["a"]],
        [["once", "rest", "a", "b", "c"], ["a", "b", "c"]],
        [["once", "free", "a", "b"], ["a", "b"]],
        // An unset variable of a shell leaves a blank value.
        [["once", "one", "a", ""], ["a", ""]],
        [["once", "one", " ", "a"], [" ", "a"]],
        // An option the command does not know is no operand, and neither is the value behind it.
        [["once", "one", "a", "--unknown", "b"], ["a", "--unknown", "b"]],
        [["once", "one", "--unknown", "b", "--", "-draft"], ["--unknown", "b", "--", "-draft"]],
      ] as const) {
        const result = context.runCli(["--json", ...args]);
        expect({ args, code: result.code, runs: runs() }).toEqual({ args, code: 0, runs: 1 });
        expect(JSON.parse(result.stdout).args).toEqual(received);
      }
    });
  });

  it("ends the process with each declared exit code", async () => {
    await withPackage(async (context) => {
      for (const code of [1, 9, 255]) {
        for (const format of [[], ["--json"], ["--quiet"]]) expect(context.runCli(["once", `exit-${code}`, ...format]).code).toBe(code);
      }
      // An exporter that writes its own output reports the code as well.
      for (const adapter of ["import", "export", "envelope"]) for (const format of [[], ["--json"], ["--quiet"]]) expect(context.runCli(["leave", adapter, ...format]).code).toBe(9);
    });
  });
});

describe("a package command from a program", () => {
  it("is judged by the same declaration and runs once", async () => {
    await withPackage(async (context, runs) => {
      const client = new PmClient({ pmRoot: context.pmPath, cwd: context.tempRoot });
      await expect(client.run("once one", { args: ["a", "b"] })).rejects.toMatchObject({ code: "too_many_arguments", exitCode: 2 });
      for (const args of [["x"], ["--", "--depth", "2"]]) await expect(client.run("once none", { args })).rejects.toMatchObject({ code: "too_many_arguments" });
      expect(runs()).toBe(0);
      await expect(client.run("once one", { first: "a" })).resolves.toMatchObject({ args: ["a"] });
      await expect(client.run("once free", { args: ["a", "b"] })).resolves.toMatchObject({ args: ["a", "b"] });
      expect(runs()).toBe(2);
      await expect(client.run("once plain", {})).rejects.toThrow("first failure");
      expect(runs()).toBe(1);
    });
  });

  it("keeps the arguments of the command a flattened name stands for", async () => {
    await withPackage(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, cwd: context.tempRoot });
      expect(JSON.parse(context.runCli(["--json", "table-export", "export", "a", "b"]).stdout)).toMatchObject({ args: ["a", "b"] });
      await expect(client.run("table-export export", { args: ["a", "b"] })).resolves.toMatchObject({ args: ["a", "b"] });
      // The action of the exporter still publishes its own `file`.
      await expect(client.run("table-export export", { file: "a.csv" })).resolves.toMatchObject({ args: ["a.csv"] });
    });
  });

  it("is refused over MCP with the same code", async () => {
    await withPackage(async (context, runs) => {
      const call = (args: string[]) => handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pm_run", arguments: { action: "once-one", path: context.pmPath, options: { args } } } } as never);
      await expect(call(["a", "b"])).rejects.toMatchObject({ code: "too_many_arguments", exitCode: 2 });
      expect(runs()).toBe(0);
      await expect(call(["a"])).resolves.toMatchObject({ structuredContent: { result: { args: ["a"] } } });
      expect(runs()).toBe(1);
    });
  });

  it("is refused in the test harness of a package as well", async () => {
    const activation = await activateExtensionForTest({
      activate(api) {
        api.registerCommand({ name: "once one", arguments: [{ name: "first", required: true }], run: (context) => ({ args: context.args }) });
      },
    }, { capabilities: ["commands"] });
    const commands = activation.commands;
    await expect(runRegisteredCommandForTest(commands, { command: "once one", args: ["a", "b"] })).rejects.toMatchObject({ code: "too_many_arguments" });
    await expect(runRegisteredCommandForTest(commands, { command: "once one", args: ["a"] })).resolves.toMatchObject({ handled: true, result: { args: ["a"] } });
  });
});
