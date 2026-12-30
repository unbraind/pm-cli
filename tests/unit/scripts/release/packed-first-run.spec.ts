import path from "node:path";
import {
  mkdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { createScriptHarness } from "../../../helpers/scriptModule.js";
import { withTempDir } from "../../../helpers/temp.js";
import type * as FirstRunModule from "../../../../scripts/release/packed-first-run.mjs";
import { assertCompleteBundle, collectTelemetryCompletion, readDocumentedCommands, readQuickstartCommands } from "../../../../scripts/release/packed-first-run.mjs";

describe("packed first run", () => {
  it("waits for completion across real delivery batches and rejects missing completion", async () => {
    const collector = createServer();
    collector.listen(0, "127.0.0.1");
    await once(collector, "listening");
    const address = collector.address();
    if (address === null || typeof address === "string") throw new Error("Missing collector address");
    const endpoint = `http://127.0.0.1:${address.port}/v1/events`;
    try {
      const delivery = collectTelemetryCompletion(collector, 2000);
      const outcome = delivery.then((count) => ({ count }), (error: unknown) => ({ error }));
      for (const event_type of ["command_start", "command_finish"]) {
        const response = await fetch(endpoint, {
          method: "POST",
          body: JSON.stringify({ events: [{ event_type }] }),
          signal: AbortSignal.timeout(1000),
        });
        expect(response.status).toBe(202);
        await response.text();
      }
      expect(await outcome).toEqual({ count: 2 });
      expect(collector.listenerCount("request")).toBe(0);
      await expect(collectTelemetryCompletion(collector, 10)).rejects.toMatchObject({ name: "AbortError" });
      expect(collector.listenerCount("request")).toBe(0);
      const owner = new AbortController();
      const interrupted = collectTelemetryCompletion(collector, 2000, owner.signal);
      const stopped = expect(interrupted).rejects.toMatchObject({ name: "AbortError" });
      owner.abort();
      await stopped;
      expect(collector.listenerCount("request")).toBe(0);
      const incoming = once(collector, "request");
      const stalled = collectTelemetryCompletion(collector, 500);
      const refused = expect(stalled).rejects.toMatchObject({ name: "AbortError" });
      const incomplete = request(endpoint, { method: "POST" });
      incomplete.on("error", () => {});
      incomplete.write('{"events":');
      try {
        const [unfinished] = await incoming as [IncomingMessage, ServerResponse];
        expect(unfinished.complete).toBe(false);
        await refused;
        expect(collector.listenerCount("request")).toBe(0);
      } finally {
        incomplete.destroy();
      }
    } finally {
      collector.closeAllConnections();
      await new Promise<void>((resolve) => collector.close(() => resolve()));
    }
  });

  it("extracts the actual documented cold-start commands", async () => {
    const commands = readQuickstartCommands(
      await readFile("README.md", "utf8"),
    );
    expect(commands.map((args) => (Array.isArray(args) ? args[0] : args.file))).toEqual(["init", "create", "list", "claim", "update", "restore.test.mjs", "files", "test", "test", "close", "release"]);
    expect(commands[1]).toContain("Fix stale lock restore failure");
    // A module by its name, so the example works whatever type the reader's package.json declares.
    expect(commands[5]).toEqual({ file: "restore.test.mjs", text: "import assert from 'node:assert'; assert.ok(true);" });
    expect(commands[7]).toEqual(["test", "<item-id>", "--add", "command=node --test,timeout_seconds=240"]);
  });

  it("refuses missing, reordered, and shell-bearing quickstarts", () => {
    expect(() => readQuickstartCommands("# Other")).toThrow(
      "60 Second Example",
    );
    expect(() => readQuickstartCommands("## 60 Second Example\nEmpty")).toThrow(
      "bash block",
    );
    const block = (commands: string) => `## 60 Second Example\n\`\`\`bash\n${commands}\n\`\`\``;
    for (const command of ["other init", "pm list"]) {
      expect(() => readQuickstartCommands(block(command)), command).toThrow();
    }
    // Behind the three expected commands, only the syntax of the line can be refused.
    const prefix = "pm init\npm create 'example'\npm list";
    expect(readQuickstartCommands(block(`${prefix}\npm next`))).toHaveLength(4);
    for (const command of [
      "pm init; evil",
      "pm files <other>",
      'echo "$HOME" > file',
      'echo "text" > ../file',
      'pm init "broken',
      "```oops",
      "pm list (all)",
      "pm list *",
      "pm list # all",
      "pm list {a,b}",
      "pm list ~/tracker",
      "pm list \\(all\\)",
    ]) {
      expect(() => readQuickstartCommands(block(`${prefix}\n${command}`)), command).toThrow();
    }
    expect(
      readQuickstartCommands(
        "## 60 Second Example\n```bash\npm init\npm create 'example'\npm list\n```",
      ),
    ).toEqual([["init"], ["create", "example"], ["list"]]);
    // A longer fence closes the block as well, but one that opens it is refused: a shorter fence inside would be text.
    expect(() => readDocumentedCommands("## A\n`````bash\npm next\n````\npm list\n`````", "## A")).toThrow("bash block");
    expect(readDocumentedCommands("## A\n```bash\npm next\n````\npm list", "## A")).toEqual([["next"]]);
    // A command named echo stays a command, which pm then refuses; only the shell's echo writes a file.
    expect(readDocumentedCommands("## A\n```bash\npm echo text file.md\necho \"text\" > file.md\n```", "## A")).toEqual([
      ["echo", "text", "file.md"],
      { file: "file.md", text: "text" },
    ]);
  });

  it("requires all platform and runtime combinations to consume the same packed artifact", async () => {
    const workflow = parse(
      await readFile(".github/workflows/ci.yml", "utf8"),
    ) as {
      jobs: Record<
        string,
        {
          needs?: string;
          strategy?: { matrix: { os: string[] } };
          steps: Array<{ name?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> }>;
        }
      >;
    };
    // pm-m6ig79: one runtime job per OS runs both Node versions in sequence.
    const job = workflow.jobs["build-test"];
    expect(job.needs).toBe("build-foundation");
    expect(job.strategy?.matrix).toEqual({
      os: ["ubuntu-latest", "macos-latest", "windows-latest"],
    });
    expect(
      job.steps.some((step) => step.with?.name === "packed-first-run"),
    ).toBe(true);
    const firstRuns = job.steps.filter((step) => step.run?.includes("packed-first-run.mjs"));
    expect(firstRuns.map((step) => step.env?.PM_FIRST_RUN_NODE)).toEqual(["22.18.0", "24"]);
    for (const firstRun of firstRuns) {
      const setup = job.steps.slice(0, job.steps.indexOf(firstRun)).filter((step) => step.uses?.startsWith("actions/setup-node@")).at(-1);
      expect(String(setup?.with?.["node-version"])).toBe(firstRun.env?.PM_FIRST_RUN_NODE);
      // Each Node version starts from its own empty prefix, cache and home.
      expect(firstRun.run).toContain('first_run_root="${RUNNER_TEMP}/pm-first-run-node${PM_FIRST_RUN_NODE}"');
      expect(firstRun.run).toContain('export npm_config_prefix="${first_run_root}/prefix"');
      expect(firstRun.run).toContain('export npm_config_cache="${first_run_root}/cache"');
      expect(firstRun.run).toContain('export HOME="${first_run_root}/home"');
      expect(firstRun.run).toContain('export USERPROFILE="${HOME}"');
    }
    expect(job.steps.findIndex((step) => step.run?.includes("pnpm install"))).toBeGreaterThan(job.steps.indexOf(firstRuns[1]!));
    const run = firstRuns[0]!.run ?? "";
    expect(run).toContain("npm install --global --ignore-scripts");
    expect(run).toContain(
      'node scripts/release/packed-first-run.mjs "${package_root}"',
    );
    expect(run).toContain("pm --version");
    const install = run
      .split("\n")
      .find((line) => line.startsWith("npm install "));
    expect(install).toBeDefined();
    await withTempDir("pm-workflow-install-", async (tempRoot) => {
      const root = await realpath(tempRoot);
      for (const folder of ["fixture", "packed", "home"])
        await mkdir(path.join(root, folder));
      await writeFile(
        path.join(root, "fixture", "package.json"),
        JSON.stringify({ name: "packed-first-run-fixture", version: "1.0.0" }),
      );
      const execute = promisify(execFile);
      const env = {
        // Windows keeps the first case-insensitive key; inherited NPM_CONFIG_*
        // aliases must not override this fixture's lower-case npm settings.
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            ([name]) => !/^(?:npm_config_|home$|userprofile$)/iu.test(name),
          ),
        ),
        HOME: path.join(root, "home"),
        USERPROFILE: path.join(root, "home"),
        npm_config_prefix: path.join(root, "prefix"),
        npm_config_cache: path.join(root, "cache"),
      };
      const { stdout: modules } = await execute(
        "bash",
        ["-c", "npm root --global"],
        {
          cwd: root,
          env,
          timeout: 15_000,
        },
      );
      const relativeModules = path.relative(
        path.join(root, "prefix"),
        modules.trim(),
      );
      expect(path.isAbsolute(relativeModules)).toBe(false);
      expect(
        relativeModules.split(path.sep),
        `npm root ${modules.trim()} must remain inside ${path.join(root, "prefix")}`,
      ).not.toContain("..");
      await execute(
        "bash",
        ["-c", "npm pack --ignore-scripts --pack-destination ../packed"],
        { cwd: path.join(root, "fixture"), env, timeout: 15_000 },
      );
      await execute("bash", ["-c", install ?? "exit 1"], {
        cwd: root,
        env,
        timeout: 15_000,
      });
      const installed = JSON.parse(
        await readFile(
          path.join(modules.trim(), "packed-first-run-fixture", "package.json"),
          "utf8",
        ),
      );
      expect(installed.version).toBe("1.0.0");
    });
  }, 40_000);

  it("refuses an install that lacks or changes a file its bundle manifest names (pm-torn-install-maps)", async () => {
    await withTempDir("pm-packed-bundle-", async (root) => {
      const bundle = path.join(root, "dist", "cli-bundle");
      await mkdir(bundle, { recursive: true });
      const describeBundle = (...files: string[]) => writeFile(path.join(bundle, "bundle-manifest.json"), JSON.stringify({ files: files.map((file) => ({ path: file, sha256: createHash("sha256").update("built").digest("hex") })) }));
      await writeFile(path.join(bundle, "main.js"), "built");
      await describeBundle("main.js");
      await expect(assertCompleteBundle(root)).resolves.toBeUndefined();
      await describeBundle("main.js", "main.js.map");
      await expect(assertCompleteBundle(root)).rejects.toMatchObject({ code: "ENOENT" });
      await writeFile(path.join(bundle, "main.js.map"), "changed");
      await expect(assertCompleteBundle(root)).rejects.toThrow("The installed main.js.map is not the one");
      await describeBundle();
      await expect(assertCompleteBundle(root)).rejects.toThrow("names no file");
    });
  });

  it("runs its CLI entrypoint and refuses an unspecified installation", async () => {
    const harness = createScriptHarness([]);
    const previous = process.argv;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      vi.resetModules();
      process.argv = [
        process.execPath,
        path.resolve("scripts/release/packed-first-run.mjs"),
        path.resolve("."),
      ];
      await harness.importModuleStable<typeof FirstRunModule>(
        "scripts/release/packed-first-run.mjs",
      );
      expect(log).toHaveBeenCalledWith(expect.stringContaining('"ok":true'));
      const receipt = JSON.parse(String(log.mock.calls[0][0]));
      expect(receipt).toMatchObject({
        ok: true,
        mcp: true,
        merge_history: true,
        detached_telemetry: true,
      });
      expect(receipt.steps.map((step: { command: string }) => step.command)).toEqual([
        "init", "create", "list", "claim", "update", "files", "test", "test", "close", "release", // README
        "files", "docs", "test", // quickstart, for a second item
      ]);
      vi.resetModules();
      process.argv = process.argv.slice(0, 2);
      await expect(
        harness.importModuleStable("scripts/release/packed-first-run.mjs"),
      ).rejects.toThrow("Pass the installed");
      vi.resetModules();
      process.argv = [];
      await harness.importModuleStable("scripts/release/packed-first-run.mjs");
    } finally {
      process.argv = previous;
      log.mockRestore();
    }
  }, 60_000);
});
