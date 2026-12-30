import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runRuntimeCompatibleCli } from "../../../src/cli/runtime-compatibility-boundary.js";
import { resolveTypedInvocationProjects } from "../../../src/cli/runtime/typed-invocation-projects.js";
import { PmCliError } from "../../../src/sdk/runtime-primitives.js";

const newerPin = {
  devDependencies: { "@unbrained/pm-cli": "2026.8.9" },
};
const roots: string[] = [];

beforeEach(() => {
  // The test runner selects a sandbox tracker, whose project would count instead of the folder of a test.
  vi.stubEnv("PM_PATH", "");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  process.exitCode = undefined;
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("CLI runtime compatibility boundary", () => {
  it("prints the built version without installed runtime dependencies", async () => {
    const projectRoot = await mkdtemp(path.join(tmpdir(), "pm-dist-version-"));
    roots.push(projectRoot);
    await cp(path.resolve("dist"), path.join(projectRoot, "dist"), { recursive: true });
    const manifest = await readFile(path.resolve("package.json"), "utf8");
    await writeFile(path.join(projectRoot, "package.json"), manifest);
    const result = spawnSync(process.execPath, ["dist/cli.js", "--version"], {
      cwd: projectRoot,
      encoding: "utf8",
      env: { ...process.env, PM_PATH: path.join(projectRoot, ".agents", "pm"), PM_GLOBAL_PATH: path.join(projectRoot, "global") },
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(JSON.parse(manifest).version);
  });

  it("loads no package parser and hardly a single file for a command that needs neither (pm-startup-unused-modules)", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "pm-startup-modules-"));
    roots.push(root);
    const report = path.join(root, "modules.json");
    const hook = path.join(root, "hook.mjs");
    await writeFile(hook, `import { registerHooks } from "node:module";
import { writeFileSync } from "node:fs";
const loaded = [];
registerHooks({ load(url, context, next) { loaded.push(url); return next(url, context); } });
process.on("exit", () => writeFileSync(process.env.MODULE_REPORT, JSON.stringify(loaded)));
`);
    const run = async (...args: string[]) => {
      const env = { ...process.env, MODULE_REPORT: report, PM_PATH: path.join(root, ".agents", "pm"), PM_GLOBAL_PATH: path.join(root, "global") };
      const result = spawnSync(process.execPath, ["--import", pathToFileURL(hook).href, path.resolve("dist/cli.js"), ...args, "--json"], { cwd: root, encoding: "utf8", env });
      expect(result.status, result.stderr).toBe(0);
      const files = (JSON.parse(await readFile(report, "utf8")) as string[]).filter((url) => url.startsWith("file:") && !url.endsWith("/hook.mjs"));
      const dependencies = files.filter((url) => url.includes("/node_modules/")).map((url) => /^(?:@[^/]+\/)?[^/]+/u.exec(url.slice(url.lastIndexOf("/node_modules/") + "/node_modules/".length))![0]);
      return { output: result.stdout, single: files.filter((url) => !url.includes("/node_modules/") && !url.includes("/dist/cli-bundle/")), dependencies: [...new Set(dependencies)].sort() };
    };
    await run("init", "startup", "--defaults", "--agent-guidance", "skip");
    const created = await run("create", "Task", "Measure the start");
    const id = (JSON.parse(created.output) as { id: string }).id;
    for (const command of [created, await run("get", id), await run("list"), await run("context"), await run("next"), await run("claim", id)]) {
      expect(command.dependencies).toEqual(["@toon-format/toon", "commander", "fast-json-patch"]);
      expect(command.single.length).toBeLessThanOrEqual(10);
    }
  }, 60_000);

  it.each([
    [["--json", "context"], true],
    [["--output-format", "json", "health", "--check-only"], true],
    [["--output-format=json", "context"], true],
    [["context", "--output_format", "json"], true],
    [["--json", "--output-format", "toon", "context"], false],
    [["--output-format=toon", "context", "--json"], false],
    [["--output-format=json", "context", "--output-format=toon"], false],
    [["--output-format=toon", "context", "--output-format=json"], true],
    [["context", "--", "--json"], false],
    [["context"], false],
  ] as const)("warns without blocking stale read %j", async (argv, json) => {
    const writeError = vi.fn();
    const run = vi.fn(async () => undefined);
    const projectRoot = await mkdtemp(
      path.join(tmpdir(), "pm-runtime-boundary-"),
    );
    roots.push(projectRoot);
    await writeFile(
      path.join(projectRoot, "package.json"),
      JSON.stringify(newerPin),
    );
    await runRuntimeCompatibleCli({
      executingVersion: "2026.8.7",
      cwd: projectRoot,
      argv,
      allowStale: false,
      run,
      writeError,
    });
    expect(process.exitCode).toBeUndefined();
    expect(run).toHaveBeenCalledOnce();
    const rendered = String(writeError.mock.calls[0]?.[0]);
    if (json) {
      expect(JSON.parse(rendered)).toMatchObject({
        type: "warning",
        code: "project_runtime_stale_read",
        executing_version: "2026.8.7",
        project_version: "2026.8.9",
      });
    } else {
      expect(rendered).toContain("project_runtime_stale_read");
      expect(rendered).toContain("Running 2026.8.7; project pin 2026.8.9");
      expect(rendered).toMatch(/^\[pm\] warning:/u);
    }
  });

  it.each([
    [["--json", "create"], true],
    [["--output-format", "json", "create"], true],
    [["--output-format=json", "create"], true],
    [["--json", "--output-format", "toon", "create"], false],
    [["--output-format=toon", "create", "--json"], false],
    [["--output-format=json", "create", "--output-format=toon"], false],
    [["--output-format=toon", "create", "--output-format=json"], true],
    [["create", "--", "--json"], false],
    [["create"], false],
  ] as const)("renders stale mutation recovery for %j", async (argv, json) => {
    const writeError = vi.fn();
    const run = vi.fn();
    const projectRoot = await mkdtemp(
      path.join(tmpdir(), "pm-runtime-boundary-"),
    );
    roots.push(projectRoot);
    await writeFile(
      path.join(projectRoot, "package.json"),
      JSON.stringify(newerPin),
    );
    await runRuntimeCompatibleCli({
      executingVersion: "2026.8.7",
      cwd: projectRoot,
      argv,
      allowStale: false,
      run,
      writeError,
    });
    expect(process.exitCode).toBe(4);
    expect(run).not.toHaveBeenCalled();
    const rendered = String(writeError.mock.calls[0]?.[0]);
    if (json) {
      expect(JSON.parse(rendered)).toMatchObject({
        code: "project_runtime_stale_mutation",
        exit_code: 4,
      });
    } else {
      expect(rendered).toContain("cannot mutate a project pinned to newer pm");
      expect(rendered.trimStart()).not.toMatch(/^\{/u);
    }
  });

  /** A folder with a pin, or without one. */
  async function folder(manifest: object = {}): Promise<string> {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "pm-runtime-selection-")));
    roots.push(root);
    await writeFile(path.join(root, "package.json"), JSON.stringify(manifest));
    return root;
  }
  const isPinned = (projectRoot: string) => expect.objectContaining({ projectRoot, pins: [expect.objectContaining({ version: "2026.8.9" })] });

  it("judges the project of the tracker the invocation names, and leaves an unreadable selection to the command", async () => {
    const [pinned, free] = [await folder(newerPin), await folder()];
    const pmRoot = path.join(pinned, ".agents", "pm");
    // Every spelling the command accepts, and the last selection when there are two.
    for (const argv of [["--pm-path", pmRoot, "create"], ["create", `--path=${pmRoot}`], ["create", "--pmPath", pmRoot], ["create", "--PM_PATH", pmRoot], ["--pm-path", free, "--path", pmRoot, "create"], ["--path=", "create", "--path", pinned], ["--path", pinned, "--", "create", "x", `--path=${free}`]]) {
      expect(resolveTypedInvocationProjects(free, argv), argv.join(" ")).toMatchObject({ written: [isPinned(pinned)] });
    }
    // The last selection wins, also when it is empty, and what stands elsewhere is no command.
    expect(resolveTypedInvocationProjects(free, ["--path", pinned, "create", "--path="])?.written).toEqual([{ projectRoot: free, pins: [] }]);
    for (const argv of [["list", "init"], ["--json"], [], ["update", "pm-a", "--help"]]) {
      expect(resolveTypedInvocationProjects(free, ["--path", pinned, ...argv]), argv.join(" ")).toMatchObject({ written: [], read: isPinned(pinned) });
    }
    // Arguments the command refuses, and a folder that cannot be found, are no reason for a refusal of their own.
    expect(resolveTypedInvocationProjects(free, ["comments", "a", "--id", "b", "--path", pinned])).toBeUndefined();
    expect(resolveTypedInvocationProjects(free, ["init", "--workspace", pinned, "--path", pinned])).toBeUndefined();
    const run = vi.fn(async () => undefined);
    await runRuntimeCompatibleCli({ executingVersion: "2026.8.7", cwd: pinned, argv: ["comments", "a", "--id", "b", "--add", "x"], allowStale: false, run, writeError: vi.fn() });
    expect(run).toHaveBeenCalledOnce();
  });

  it("leaves a selection that cannot be looked up to the command", async () => {
    const pinned = await folder(newerPin);
    const options = { executingVersion: "2026.8.7", cwd: pinned, argv: ["create", "Task", "x"], allowStale: false, writeError: vi.fn() };
    const unreadable = vi.spyOn(path, "dirname").mockImplementation(() => {
      throw new Error("unreadable");
    });
    const run = vi.fn(async () => undefined);
    try {
      await runRuntimeCompatibleCli({ ...options, run });
    } finally {
      unreadable.mockRestore();
    }
    expect(run).toHaveBeenCalledOnce();
  });

  it("leaves a command to its dispatch when only an unknown option decides whether it writes", async () => {
    const pinned = await folder(newerPin);
    const written = (...argv: string[]) => resolveTypedInvocationProjects(pinned, argv)?.written.length;
    // A package can add an option with a value to a command of pm.
    expect(written("comments", "t-1", "--added-option", "value")).toBe(0);
    expect(written("comments", "t-1", "text", "--added-option", "value")).toBe(1);
    expect(written("create", "Task", "x", "--added-option", "value")).toBe(1);
  });

  it("judges each command by the folders it writes to, from any folder (pm-4164wr)", async () => {
    const [pinned, free] = [await folder(newerPin), await folder()];
    const written = (cwd: string, argv: string[]) => resolveTypedInvocationProjects(cwd, argv)?.written.map((project) => project.projectRoot);
    // They write to the selected tracker, not to the current folder.
    for (const argv of [["config", "set", "id-prefix", "x"], ["install", "calendar"], ["package", "activate", "x"], ["upgrade"], ["package", "migrate", "--global"], ["merge", "reconcile"]]) {
      expect(written(free, ["--path", pinned, ...argv]), argv.join(" ")).toEqual([pinned]);
      expect(written(pinned, ["--path", free, ...argv]), argv.join(" ")).toEqual([free]);
    }
    // They write to the current folder, whatever tracker is selected.
    for (const argv of [["package", "init", "starter"], ["--", "package", "init", "x"], ["package", "describe", "x", "--output", "x.md"], ["history", "attest", "--output", "x.json"], ["merge", "driver", "item", "a", "b", "c"]]) {
      expect(resolveTypedInvocationProjects(free, ["--path", pinned, ...argv])?.written.flatMap((project) => project.pins), argv.join(" ")).toEqual([]);
      expect(written(pinned, ["--path", free, ...argv]), argv.join(" ")).toEqual([pinned]);
    }
    // They write to the folder they are given.
    expect(written(free, ["init", pinned])).toEqual([pinned]);
    expect(written(pinned, ["init", "--workspace", path.join(free, "sub")])).toEqual([path.join(free, "sub")]);
    expect(written(free, ["package", "init", path.join(pinned, "starter")])).toEqual([pinned]);
    // The checkout of `merge install` is the current one, or that of the tracker it is given.
    expect(written(pinned, ["merge", "install"])).toEqual([pinned]);
    expect(written(free, ["--path", pinned, "merge", "install"])).toEqual([pinned]);
    // Global settings belong to no project.
    for (const argv of [["config", "global", "set", "id-prefix", "x"], ["config", "set", "telemetry-tracking", "off"], ["install", "calendar", "--global"], ["telemetry", "clear"], ["upgrade", "--cli-only"]]) {
      expect(written(pinned, argv), argv.join(" ")).toEqual([]);
    }
    // Two places of one project are judged once, and a package command whose options pm does not declare is judged when it runs.
    expect(written(pinned, ["merge", "driver", "item", "a", "b", "c", "--item-path", path.join(pinned, "t.toon")])).toEqual([pinned]);
    expect(written(pinned, ["changelog", "generate"])).toEqual([]);
  });

  it("runs without a readable executable version and returns no exit code", async () => {
    const run = vi.fn(async () => undefined);
    const writeError = vi.fn();
    await expect(
      runRuntimeCompatibleCli({
        cwd: "/missing",
        argv: ["create"],
        allowStale: false,
        run,
        writeError,
      }),
    ).resolves.toBeUndefined();
    expect(run).toHaveBeenCalledOnce();
    expect(writeError).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it("rethrows non-pm defects from deferred dispatch", async () => {
    const defect = new TypeError("bundle defect");
    await expect(
      runRuntimeCompatibleCli({
        cwd: "/missing",
        argv: ["context"],
        allowStale: false,
        run: async () => {
          throw defect;
        },
        writeError: vi.fn(),
      }),
    ).rejects.toBe(defect);
  });

  it("renders one SDK refusal when a stale read fails during deferred dispatch", async () => {
    const projectRoot = await mkdtemp(path.join(tmpdir(), "pm-runtime-refusal-"));
    roots.push(projectRoot);
    await writeFile(path.join(projectRoot, "package.json"), JSON.stringify(newerPin));
    const writeError = vi.fn();
    await expect(
      runRuntimeCompatibleCli({
        executingVersion: "2026.8.7",
        cwd: projectRoot,
        argv: ["--json", "context"],
        allowStale: false,
        run: async () => {
          throw new PmCliError("Deferred refusal", 2, {
            code: "invalid_command_usage",
            required: "Use a valid command.",
          });
        },
        writeError,
      }),
    ).resolves.toBeUndefined();
    expect(process.exitCode).toBe(2);
    expect(writeError).toHaveBeenCalledOnce();
    expect(JSON.parse(String(writeError.mock.calls[0]?.[0]))).toMatchObject({
      code: "invalid_command_usage",
      exit_code: 2,
    });
  });
});
