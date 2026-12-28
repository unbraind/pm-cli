import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveInvocationProject, runRuntimeCompatibleCli } from "../../../src/cli/runtime-compatibility-boundary.js";
import { registerSetupCommands } from "../../../src/cli/register-setup.js";
import { GLOBAL_VALUE_CONSUMING_FLAGS } from "../../../src/sdk/cli-contracts/bootstrap-command-scanner.js";
import { createPmCliProgram } from "../../../src/sdk/cli-program.js";
import { INIT_VALUE_OPTIONS } from "../../../src/sdk/environment/init-target.js";
import { PmCliError } from "../../../src/sdk/runtime-primitives.js";

const newerPin = {
  devDependencies: { "@unbrained/pm-cli": "2026.8.9" },
};
const roots: string[] = [];

afterEach(async () => {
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

  it.each([
    [["--json", "context"], true],
    [["--output-format", "json", "health", "--check-only"], true],
    [["--output-format=json", "context"], true],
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
      projectRoot,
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
      projectRoot,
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

  it("judges the project of the tracker the invocation names, and leaves an unreadable selection to the command", async () => {
    const projectRoot = await realpath(await mkdtemp(path.join(tmpdir(), "pm-runtime-selection-")));
    roots.push(projectRoot);
    await writeFile(path.join(projectRoot, "package.json"), JSON.stringify(newerPin));
    const pmRoot = path.join(projectRoot, ".agents", "pm");
    expect(resolveInvocationProject(tmpdir(), ["--pm-path", pmRoot, "create"])).toMatchObject({ projectRoot, pins: [{ version: "2026.8.9" }] });
    // Every spelling the command accepts, and the last selection when there are two.
    for (const argv of [["create", `--path=${pmRoot}`], ["create", "--pmPath", pmRoot], ["create", "--PM_PATH", pmRoot], ["--pm-path", tmpdir(), "--path", pmRoot, "create"]]) {
      expect(resolveInvocationProject(tmpdir(), argv), argv.join(" ")).toMatchObject({ projectRoot });
    }
    const working = vi.spyOn(path, "dirname").mockImplementation(() => {
      throw new Error("unreadable");
    });
    try {
      expect(resolveInvocationProject("/work", ["--pm-path", pmRoot, "create"])).toEqual({ projectRoot: "/work", argv: ["--pm-path", pmRoot, "create"] });
    } finally {
      working.mockRestore();
    }
  });

  it("judges the folder pm init is given, and hands on the spelling the command reads (pm-rjcxnk, pm-1o4d8t)", async () => {
    const [pinned, free] = await Promise.all(
      [newerPin, {}].map(async (manifest) => {
        const root = await realpath(await mkdtemp(path.join(tmpdir(), "pm-runtime-init-")));
        roots.push(root);
        await writeFile(path.join(root, "package.json"), JSON.stringify(manifest));
        await mkdir(path.join(root, "sub"));
        return root;
      }),
    );
    vi.stubEnv("PM_PATH", "");
    try {
      const judged = (cwd: string, ...argv: string[]) => resolveInvocationProject(cwd, argv).projectRoot;
      for (const argv of [
        ["init", "--workspace", pinned],
        ["init", `--workspace=${pinned}`, "t-"],
        ["workspace", "init", "--defaults", "--workspace", pinned],
        ["init", pinned],
        ["init", "--preset", "strict", "--id-prefix", "t-", pinned],
        ["--author", "init", "init", "--defaults", "--", pinned],
        ["init", "t-", "--pm-path", pinned],
      ]) {
        expect(judged(free, ...argv), argv.join(" ")).toBe(pinned);
      }
      // A prefix is no folder, and the word init elsewhere is no init command.
      for (const argv of [["init", "t-"], ["init", "--id-prefix", pinned], ["init"], ["list", "init", pinned], ["package", "init", pinned], ["--json"]]) {
        expect(judged(free, ...argv), argv.join(" ")).toBe(free);
      }
      // Two folders at once are refused by the command itself.
      expect(resolveInvocationProject(free, ["init", pinned, "--workspace", pinned])).toMatchObject({ projectRoot: free });
      expect(resolveInvocationProject(free, ["create", "--pmPath", pinned, "Task"]).argv).toEqual(["create", "--pm-path", pinned, "Task"]);
      // The last selection wins, also when it is empty.
      expect(judged(free, "--path", pinned, "create", "--path=")).toBe(free);
      expect(judged(free, "--path=", "create", "--path", pinned)).toBe(pinned);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("knows every init option that takes a value", () => {
    const program = createPmCliProgram("init-options");
    registerSetupCommands(program);
    const init = program.commands.find((command) => command.name() === "init")!;
    const spellings = init.options.filter((option) => option.required || option.optional).flatMap((option) => [option.short, option.long]).filter((flag) => flag !== undefined);
    expect(spellings.filter((flag) => !INIT_VALUE_OPTIONS.has(flag) && !GLOBAL_VALUE_CONSUMING_FLAGS.has(flag))).toEqual([]);
    expect([...INIT_VALUE_OPTIONS].filter((flag) => !spellings.includes(flag))).toEqual([]);
  });

  it("runs without a readable executable version and returns no exit code", async () => {
    const run = vi.fn(async () => undefined);
    const writeError = vi.fn();
    await expect(
      runRuntimeCompatibleCli({
        projectRoot: "/missing",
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
        projectRoot: "/missing",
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
        projectRoot,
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
