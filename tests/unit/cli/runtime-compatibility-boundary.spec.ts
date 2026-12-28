import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertInitTargetCompatibility, resolveInvocationProject, runRuntimeCompatibleCli } from "../../../src/cli/runtime-compatibility-boundary.js";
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
      expect(resolveInvocationProject("/work", ["--pm-path", pmRoot, "create"])).toEqual({ projectRoot: "/work" });
    } finally {
      working.mockRestore();
    }
  });

  it("leaves pm init to the check of the parsed command (pm-rjcxnk)", async () => {
    const pinned = await realpath(await mkdtemp(path.join(tmpdir(), "pm-runtime-init-")));
    roots.push(pinned);
    await writeFile(path.join(pinned, "package.json"), JSON.stringify(newerPin));
    vi.stubEnv("PM_PATH", "");
    vi.stubEnv("PM_ALLOW_STALE_CLI", "");
    try {
      for (const argv of [["init"], ["workspace", "init", "t-"], ["--author", "init", "init"], ["--json", "workspace", "--quiet", "init"]]) {
        expect(resolveInvocationProject(pinned, argv), argv.join(" ")).toEqual({ projectRoot: pinned, pins: [] });
      }
      // The word init elsewhere is no init command.
      for (const argv of [["list", "init"], ["package", "init"], ["--author", "init", "create"], ["--json"], ["--"], ["--", "create"]]) {
        expect(resolveInvocationProject(pinned, argv), argv.join(" ")).toMatchObject({ projectRoot: pinned, pins: [{ version: "2026.8.9" }] });
      }
      // The last selection wins, also when it is empty.
      expect(resolveInvocationProject(tmpdir(), ["--path", pinned, "create", "--path="])).toMatchObject({ pins: [] });
      expect(resolveInvocationProject(tmpdir(), ["--path=", "create", "--path", pinned])).toMatchObject({ projectRoot: pinned });

      const cwd = tmpdir();
      const refusal = expect.objectContaining({ context: expect.objectContaining({ code: "project_runtime_stale_mutation" }) });
      for (const target of [{ prefix: pinned }, { workspace: pinned }, { path: pinned }, { path: "", prefix: pinned }]) {
        expect(() => assertInitTargetCompatibility("2026.8.7", { cwd, ...target }), JSON.stringify(target)).toThrow(refusal);
      }
      expect(() => assertInitTargetCompatibility("2026.8.7", { cwd: pinned })).toThrow(refusal);
      expect(() => assertInitTargetCompatibility("2026.8.7", { cwd: pinned, workspace: path.join(cwd, "pm-elsewhere") })).not.toThrow();
      expect(() => assertInitTargetCompatibility(undefined, { cwd: pinned })).not.toThrow();
      vi.stubEnv("PM_ALLOW_STALE_CLI", "1");
      expect(() => assertInitTargetCompatibility("2026.8.7", { cwd: pinned })).not.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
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
