import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertProjectRuntimeCompatibility,
  assertProjectRuntimeFormatGuard,
  assertTrackerItemFormatGuard,
  comparePmDateVersions,
  discoverProjectRuntimeVersionPins,
  discoverTrackerProjectRuntime,
  historyItemHashVersionForRuntime,
  inspectProjectRuntimeCompatibility,
  isProjectMutatingInvocation,
} from "../../../src/sdk/environment/project-runtime-compatibility.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function project(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "pm-runtime-compat-"));
  roots.push(root);
  return root;
}

describe("project runtime compatibility", () => {
  it("honors safe ranges and opaque references without ignoring their resolved older host", async () => {
    const root = await project();
    for (const declaration of [">=2026.10.10 <2026.11.0", ">=2026.10.10 <2026.10.10", "latest", "workspace:*", "file:../local"]) {
      await writeFile(path.join(root, "package.json"), JSON.stringify({ devDependencies: { "@unbrained/pm-cli": declaration } }));
      expect(() => assertProjectRuntimeFormatGuard(root, 2)).not.toThrow();
    }
    const installed = path.join(root, "node_modules/@unbrained/pm-cli");
    await mkdir(installed, { recursive: true });
    await writeFile(path.join(installed, "package.json"), JSON.stringify({ version: "2026.10.13" }));
    expect(() => assertProjectRuntimeFormatGuard(root, 2)).not.toThrow();
    await writeFile(path.join(installed, "package.json"), JSON.stringify({ version: "2026.10.9" }));
    expect(() => assertProjectRuntimeFormatGuard(root, 1)).not.toThrow();
    expect(() => assertProjectRuntimeFormatGuard(root, 2)).toThrow(expect.objectContaining({ context: expect.objectContaining({ code: "project_runtime_item_format_incompatible", reason: "installed-package" }) }));
  });
  it("compares date versions and rejects unsupported spellings", () => {
    expect(comparePmDateVersions("2026.8.7", "2026.8.8")).toBe(-1);
    expect(comparePmDateVersions("2026.8.8-2", "2026.8.8-1")).toBe(1);
    expect(comparePmDateVersions("2026.8.8", "2026.8.8")).toBe(0);
    expect(comparePmDateVersions("latest", "2026.8.8")).toBeNull();
    expect(historyItemHashVersionForRuntime("2026.8.30")).toBe(2);
    expect(historyItemHashVersionForRuntime("2026.8.31")).toBe(3);
  });

  it.each([
    [["create", "Task", "x"], true],
    [["test", "pm-a", "--update", "command=node --version", "--set-json", "{}"], true],
    [["test", "pm-a", "--update-index", "1", "--set-json", "{}"], true],
    [["close-task", "pm-a"], true],
    [["dedupe-merge", "--keep", "pm-a", "--apply"], true],
    [["create", "--help"], false],
    [["comments", "pm-a"], false],
    [["comments", "pm-a", "--add", "x"], true],
    [["comments", "pm-a", "--add=x"], true],
    [["learnings", "pm-a", "--add", "x"], true],
    [["notes", "pm-a"], false],
    [["files", "pm-a", "--list"], false],
    [["files", "discover", "pm-a", "--apply"], true],
    [["files", "discover", "pm-a", "--apply=true"], true],
    [["docs", "pm-a", "--add-glob", "docs/**"], true],
    [["deps", "pm-a"], false],
    [["events", "--follow"], false],
    [["duplicates"], false],
    [["config", "project", "get", "telemetry"], false],
    [["config", "global", "get", "telemetry"], false],
    [["config", "get", "telemetry"], false],
    [["config", "project", "set", "telemetry", "true"], true],
    [["merge", "report"], false],
    [["merge", "install"], true],
    [["schema", "list"], false],
    [["schema"], false],
    [["schema", "add-type", "Bug", "--infer"], false],
    [["schema", "add-type", "Bug", "--infer=true"], false],
    [["schema", "add-type", "Bug"], true],
    [["schema", "--author", "alice", "add-type", "Bug"], true],
    [["profile", "lint", "agile"], false],
    [["profile", "apply", "agile"], true],
    [["package", "explore"], false],
    [["package", "install", "pm-example"], true],
    [["extension", "doctor"], false],
    [["extension", "--reload"], false],
    [["telemetry", "stats"], false],
    // The telemetry queue belongs to no project.
    [["telemetry", "flush"], false],
    [["templates", "show", "default"], false],
    [["templates", "save", "default"], true],
    [["vcs", "create", "change"], true],
    [["workspace", "snapshot", "inspect", "baseline"], false],
    [["workspace", "snapshot"], false],
    [["workspace", "snapshot", "restore", "baseline"], true],
    [["changelog", "export"], false],
    [["changelog", "export", "notes.md"], true],
    [["changelog", "generate", "--check"], false],
    [["changelog", "generate"], true],
    [["test", "pm-a", "--metric-below", "duration=10"], false],
    [["test", "pm-a", "--measure", "duration=10"], true],
    [["health", "--check-only"], false],
    // Plain health refreshes nothing any more, so an older pm may run it (GH-1938).
    [["health"], false],
    [["health", "--refresh-vectors"], true],
    [["validate", "--check-resolution"], false],
    [["validate", "--auto-fix", "--fix-scope", "metadata"], true],
    [["update-many", "--dry-run"], false],
    [["update-many", "--dry-run=true"], false],
    // A command that nobody declares, such as one of an extension, counts as a write.
    [["unknown-command"], true],
    [["workspace", "config", "set", "id-prefix", "q"], true],
    [["comments", "pm-a", "text"], true],
    [["package", "upgrade", "--packages-only"], true],
    // The bootstrap refuses it before anything runs.
    [["comments", "pm-a", "--id", "pm-b", "--add", "x"], false],
    [["--json"], false],
    [["--pm-path", "--odd-path", "create", "Task", "x"], true],
    [["--author", "merge", "merge", "report"], false],
  ] as const)("classifies %j mutation capability as %s", (argv, expected) => {
    expect(isProjectMutatingInvocation(argv)).toBe(expected);
  });

  it("finds no pin in the manifest and the lockfiles of a project that does not use pm", async () => {
    const root = await project();
    await writeFile(path.join(root, "package.json"), JSON.stringify({ dependencies: { semver: "7.0.0" }, devDependencies: { "@unbrained/pm-cli": 1 } }));
    await writeFile(path.join(root, "pnpm-lock.yaml"), "packages:\n  semver@7.0.0:\n    resolution: {}\n");
    await writeFile(path.join(root, "yarn.lock"), 'semver@7.0.0:\n  version "7.0.0"\n');
    expect(discoverProjectRuntimeVersionPins(root)).toEqual([]);
  });

  it("discovers declared, installed, npm, pnpm, and yarn pins", async () => {
    const root = await project();
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        dependencies: { "@unbrained/pm-cli": "^2026.8.8" },
        devDependencies: { "@unbrained/pm-cli": "2026.8.13" },
      }),
    );
    await mkdir(path.join(root, "node_modules", "@unbrained", "pm-cli"), {
      recursive: true,
    });
    await writeFile(
      path.join(root, "node_modules", "@unbrained", "pm-cli", "package.json"),
      JSON.stringify({ version: "2026.8.9" }),
    );
    await writeFile(
      path.join(root, "package-lock.json"),
      JSON.stringify({
        packages: {
          "node_modules/@unbrained/pm-cli": { version: "2026.8.10" },
        },
      }),
    );
    await writeFile(
      path.join(root, "pnpm-lock.yaml"),
      "dependencies:\n  '@unbrained/pm-cli':\n    version: 2026.8.11\n  neighboring-package:\n    version: 2099.1.1\n",
    );
    await writeFile(
      path.join(root, "yarn.lock"),
      '"@unbrained/pm-cli@^2026.8.8":\n  version "2026.8.12"\nneighboring-package@^1:\n  version "2099.1.1"\n',
    );
    expect(discoverProjectRuntimeVersionPins(root)).toEqual([
      {
        version: "2026.8.8",
        source: "package.json",
        constraint: "minimum",
        declaration: "^2026.8.8",
        history_epoch_compatible: true,
      },
      {
        version: "2026.8.13",
        source: "package.json",
        constraint: "exact",
        history_epoch_compatible: false,
      },
      {
        version: "2026.8.9",
        source: "installed-package",
        constraint: "exact",
        history_epoch_compatible: false,
      },
      {
        version: "2026.8.10",
        source: "package-lock.json",
        constraint: "exact",
        history_epoch_compatible: false,
      },
      {
        version: "2026.8.11",
        source: "pnpm-lock.yaml",
        constraint: "exact",
        history_epoch_compatible: false,
      },
      {
        version: "2026.8.12",
        source: "yarn.lock",
        constraint: "exact",
        history_epoch_compatible: false,
      },
    ]);
    expect(
      inspectProjectRuntimeCompatibility({
        executingVersion: "2026.8.7",
        projectRoot: root,
        argv: ["context"],
      }).project_version,
    ).toBe("2026.8.13");
    await writeFile(
      path.join(root, "yarn.lock"),
      '"@unbrained/pm-cli@2026.8.14":\n  checksum "sha512-example"\n',
    );
    expect(discoverProjectRuntimeVersionPins(root)).toContainEqual({
      version: "2026.8.14",
      source: "yarn.lock",
      constraint: "exact",
      history_epoch_compatible: false,
    });
  });

  it("ignores dependency upper bounds and exclusions as runtime floors", async () => {
    const root = await project();
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        dependencies: { "@unbrained/pm-cli": "<2027.1.1" },
        devDependencies: { "@unbrained/pm-cli": "!=2028.1.1" },
      }),
    );
    expect(discoverProjectRuntimeVersionPins(root)).toEqual([]);
  });

  it("keeps reads available, refuses stale writes, and records an explicit override", async () => {
    const root = await project();
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ devDependencies: { "@unbrained/pm-cli": "2026.8.9" } }),
    );
    expect(
      inspectProjectRuntimeCompatibility({
        executingVersion: "2026.8.7",
        projectRoot: root,
        argv: ["context"],
      }),
    ).toMatchObject({
      compatible: true,
      mutating: false,
      stale: true,
      project_version: "2026.8.9",
      warning: {
        code: "project_runtime_stale_read",
        executing_version: "2026.8.7",
        project_version: "2026.8.9",
        source: "package.json",
        next_steps: expect.arrayContaining([
          expect.stringContaining("project's installed"),
        ]),
      },
    });
    expect(() =>
      assertProjectRuntimeCompatibility({
        executingVersion: "2026.8.7",
        projectRoot: root,
        argv: ["create", "Task", "x"],
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "project_runtime_stale_mutation",
        exitCode: 4,
      }),
    );
    expect(
      assertProjectRuntimeCompatibility({
        executingVersion: "2026.8.7",
        projectRoot: root,
        argv: ["create", "Task", "x"],
        allowStale: true,
      }),
    ).toMatchObject({
      compatible: true,
      override_applied: true,
      project_version: "2026.8.9",
    });
  });

  it("refuses a newer writer epoch when an exact project pin cannot read it", async () => {
    const root = await project();
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ devDependencies: { "@unbrained/pm-cli": "2026.8.28" } }),
    );
    await mkdir(path.join(root, "node_modules", "@unbrained", "pm-cli"), {
      recursive: true,
    });
    await writeFile(
      path.join(root, "node_modules", "@unbrained", "pm-cli", "package.json"),
      JSON.stringify({ version: "2026.8.27" }),
    );
    expect(
      inspectProjectRuntimeCompatibility({
        executingVersion: "2026.9.2",
        projectRoot: root,
        argv: ["context"],
      }),
    ).toMatchObject({
      compatible: true,
      mutating: false,
      history_epoch_incompatible: false,
      writer_item_hash_version: 3,
    });
    expect(() =>
      assertProjectRuntimeCompatibility({
        executingVersion: "2026.9.2",
        projectRoot: root,
        argv: ["create", "Task", "epoch guard"],
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "project_runtime_history_epoch_incompatible",
        exitCode: 4,
      }),
    );
    expect(
      assertProjectRuntimeCompatibility({
        executingVersion: "2026.9.2",
        projectRoot: root,
        argv: ["create", "Task", "coordinated migration"],
        allowStale: true,
      }),
    ).toMatchObject({
      compatible: true,
      history_epoch_incompatible: true,
      incompatible_project_version: "2026.8.27",
      incompatible_source: "installed-package",
      override_applied: true,
    });

    await rm(path.join(root, "node_modules"), { recursive: true, force: true });
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        dependencies: { "@unbrained/pm-cli": "2026.9.2" },
        devDependencies: { "@unbrained/pm-cli": ">=2026.8.28 <2026.8.31" },
      }),
    );
    expect(() =>
      assertProjectRuntimeCompatibility({
        executingVersion: "2026.9.2",
        projectRoot: root,
        argv: ["create", "Task", "bounded range"],
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "project_runtime_history_epoch_incompatible",
      }),
    );
    expect(
      inspectProjectRuntimeCompatibility({
        executingVersion: "2026.9.2",
        projectRoot: root,
        argv: ["create", "Task", "bounded range"],
      }),
    ).toMatchObject({
      incompatible_project_version: ">=2026.8.28 <2026.8.31",
      history_epoch_incompatible: true,
    });
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        devDependencies: {
          "@unbrained/pm-cli": ">=2026.8.28 <=2026.8.30",
        },
      }),
    );
    expect(() =>
      assertProjectRuntimeCompatibility({
        executingVersion: "2026.9.2",
        projectRoot: root,
        argv: ["create", "Task", "inclusive bounded range"],
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "project_runtime_history_epoch_incompatible",
      }),
    );
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        devDependencies: {
          "@unbrained/pm-cli": "2026.8.1 - 2026.8.30",
        },
      }),
    );
    expect(
      inspectProjectRuntimeCompatibility({
        executingVersion: "2026.9.2",
        projectRoot: root,
        argv: ["create", "Task", "hyphen bounded range"],
      }),
    ).toMatchObject({
      compatible: false,
      history_epoch_incompatible: true,
      incompatible_project_version: "2026.8.1 - 2026.8.30",
    });
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        devDependencies: {
          "@unbrained/pm-cli": ">=2026.8.28 <2026.8.31 || >=2026.9.1",
        },
      }),
    );
    expect(
      inspectProjectRuntimeCompatibility({
        executingVersion: "2026.9.2",
        projectRoot: root,
        argv: ["create", "Task", "disjunctive range"],
      }),
    ).toMatchObject({ compatible: true, history_epoch_incompatible: false });
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        devDependencies: { "@unbrained/pm-cli": "^2026.8.28" },
      }),
    );
    expect(
      inspectProjectRuntimeCompatibility({
        executingVersion: "2026.9.2",
        projectRoot: root,
        argv: ["create", "Task", "range permits upgrade"],
      }),
    ).toMatchObject({ compatible: true, history_epoch_incompatible: false });
  });

  it("enforces the packaged CLI boundary with machine-readable recovery", async () => {
    const root = await project();
    const cliPath = path.resolve("dist/cli.js");
    // The test runner selects a sandbox tracker, whose project would count instead of this folder.
    const env = { ...process.env, PM_PATH: "" };
    const version = spawnSync(process.execPath, [cliPath, "--version"], {
      encoding: "utf8",
    });
    expect(version.status).toBe(0);
    const executingVersion = version.stdout.trim();
    expect(executingVersion).toMatch(/^\d{4}\.\d{1,2}\.\d{1,2}(?:-\d+)?$/);
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ devDependencies: { "@unbrained/pm-cli": "2099.1.1" } }),
    );
    const refused = spawnSync(
      process.execPath,
      [cliPath, "--json", "create", "Task", "stale runtime"],
      { cwd: root, encoding: "utf8", env },
    );
    expect(refused.status).toBe(4);
    expect(JSON.parse(refused.stderr)).toMatchObject({
      code: "project_runtime_stale_mutation",
      exit_code: 4,
    });

    const help = spawnSync(process.execPath, [cliPath, "create", "--help"], {
      cwd: root,
      encoding: "utf8",
      env,
    });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("Create a new project management item");
    expect(help.stderr).toContain("project_runtime_stale_read");
    expect(help.stderr).toContain(
      `Running ${executingVersion}; project pin 2099.1.1`,
    );
  });

  describe("the project that owns the selected tracker (GH-1917)", () => {
    const pin = (version: string): string => JSON.stringify({ devDependencies: { "@unbrained/pm-cli": version } });
    /** A folder with a tracker, and with a pin when a version is given. */
    async function trackedProject(version?: string, folder?: string): Promise<{ root: string; pmRoot: string }> {
      const root = folder ?? (await realpath(await project()));
      const pmRoot = path.join(root, ".agents", "pm");
      await mkdir(pmRoot, { recursive: true });
      await writeFile(path.join(pmRoot, "settings.json"), JSON.stringify({ id_prefix: "t-", item_format: "toon" }));
      if (version !== undefined) await writeFile(path.join(root, "package.json"), pin(version));
      return { root, pmRoot };
    }
    beforeEach(() => {
      vi.stubEnv("PM_PATH", "");
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("follows the option, then the variable, then discovery, in both directions", async () => {
      const pinned = await trackedProject("2099.1.1");
      const free = await trackedProject();
      const found = (cwd: string, selected?: string) => discoverTrackerProjectRuntime({ cwd, path: selected });
      const isPinned = { projectRoot: pinned.root, pins: [expect.objectContaining({ version: "2099.1.1", source: "package.json" })] };
      const isFree = { projectRoot: free.root, pins: [] };
      expect(found(pinned.root)).toEqual(isPinned);
      expect(found(free.root)).toEqual(isFree);
      for (const spelling of ["pmRoot", "root"] as const) {
        expect(found(free.root, pinned[spelling])).toEqual(isPinned);
        expect(found(pinned.root, free[spelling])).toEqual(isFree);
        vi.stubEnv("PM_PATH", pinned[spelling]);
        expect(found(free.root)).toEqual(isPinned);
        expect(found(pinned.root, free.pmRoot)).toEqual(isFree);
        vi.stubEnv("PM_PATH", free[spelling]);
        expect(found(pinned.root)).toEqual(isFree);
        vi.stubEnv("PM_PATH", "");
      }
    });

    it("looks up to the root of the repository, where the nearest pin counts", async () => {
      const outer = await trackedProject("2099.1.1");
      const repository = path.join(outer.root, "checkout");
      const inner = await trackedProject(undefined, path.join(repository, "packages", "a"));
      await mkdir(path.join(repository, ".git"));
      // The folder around the repository pins a version too, and never governs it.
      expect(discoverTrackerProjectRuntime({ cwd: inner.root })).toEqual({ projectRoot: inner.root, pins: [] });
      await writeFile(path.join(repository, "package.json"), pin("2099.2.2"));
      expect(discoverTrackerProjectRuntime({ cwd: inner.root })).toMatchObject({ projectRoot: repository, pins: [{ version: "2099.2.2" }] });
      await writeFile(path.join(inner.root, "package.json"), pin("2099.3.3"));
      expect(discoverTrackerProjectRuntime({ cwd: inner.root })).toMatchObject({ projectRoot: inner.root, pins: [{ version: "2099.3.3" }] });
    });

    it("stops at the nearest manifest outside a repository", async () => {
      const outer = await trackedProject("2099.1.1");
      const tracker = path.join(outer.root, "tools", "tracker");
      await mkdir(tracker, { recursive: true });
      await writeFile(path.join(tracker, "settings.json"), JSON.stringify({ id_prefix: "t-", item_format: "toon" }));
      expect(discoverTrackerProjectRuntime({ cwd: tmpdir(), path: tracker })).toMatchObject({ projectRoot: outer.root, pins: [{ version: "2099.1.1" }] });
      await writeFile(path.join(outer.root, "tools", "package.json"), "{}");
      expect(discoverTrackerProjectRuntime({ cwd: tmpdir(), path: tracker })).toEqual({ projectRoot: tracker, pins: [] });
    });

    it("follows a linked tracker to its own project, and falls back to the project that links it", async () => {
      const pinned = await trackedProject("2099.1.1");
      const free = await trackedProject();
      const linking = async (content: string, target: string): Promise<string> => {
        const root = await realpath(await project());
        await writeFile(path.join(root, "package.json"), content);
        await mkdir(path.join(root, ".agents"));
        await symlink(target, path.join(root, ".agents", "pm"), "junction");
        return root;
      };
      expect(discoverTrackerProjectRuntime({ cwd: await linking("{}", pinned.pmRoot) })).toMatchObject({ projectRoot: pinned.root, pins: [{ version: "2099.1.1" }] });
      const pinnedLink = await linking(pin("2099.2.2"), free.pmRoot);
      expect(discoverTrackerProjectRuntime({ cwd: pinnedLink })).toMatchObject({ projectRoot: pinnedLink, pins: [{ version: "2099.2.2" }] });
      expect(discoverTrackerProjectRuntime({ cwd: await linking("{}", free.pmRoot) })).toEqual({ projectRoot: free.root, pins: [] });
    });

    it("guards the item format of a package's tracker with the pin of its repository (pm-rjcxnk)", async () => {
      const repository = await realpath(await project());
      await mkdir(path.join(repository, ".git"));
      await writeFile(path.join(repository, "package.json"), pin("2026.10.9"));
      const inner = await trackedProject(undefined, path.join(repository, "packages", "a"));
      expect(() => assertTrackerItemFormatGuard(inner.pmRoot, 1)).not.toThrow();
      expect(() => assertTrackerItemFormatGuard(inner.pmRoot, 2)).toThrow(expect.objectContaining({ context: expect.objectContaining({ code: "project_runtime_item_format_incompatible" }) }));
      await writeFile(path.join(inner.root, "package.json"), pin("2026.12.28"));
      expect(() => assertTrackerItemFormatGuard(inner.pmRoot, 2)).not.toThrow();
    });

    it("takes the nearest folder that declares pm, also with a range that names no full version (pm-rjcxnk)", async () => {
      const repository = await realpath(await project());
      await mkdir(path.join(repository, ".git"));
      await writeFile(path.join(repository, "package.json"), pin("2026.12.28"));
      const inner = await trackedProject("2026.9.x", path.join(repository, "packages", "a"));
      expect(discoverTrackerProjectRuntime({ pmRoot: inner.pmRoot })).toEqual({
        projectRoot: inner.root,
        pins: [{ version: "2026.9.0", constraint: "range", declaration: "2026.9.x", history_epoch_compatible: true, source: "package.json" }],
      });
      expect(() => assertTrackerItemFormatGuard(inner.pmRoot, 2)).toThrow(expect.objectContaining({ message: expect.stringContaining("2026.9.x") }));
      // Any version is no pin, so the folder above decides who may write. It does allow a pm that cannot refuse the format.
      await writeFile(path.join(inner.root, "package.json"), pin("*"));
      expect(discoverTrackerProjectRuntime({ pmRoot: inner.pmRoot })).toMatchObject({ projectRoot: repository });
      expect(() => assertTrackerItemFormatGuard(inner.pmRoot, 2)).toThrow(expect.objectContaining({ message: expect.stringContaining("selects pm *") }));
      // A reference without a version says nothing, so the folder above it counts.
      await writeFile(path.join(inner.root, "package.json"), pin("workspace:*"));
      expect(discoverTrackerProjectRuntime({ pmRoot: inner.pmRoot })).toMatchObject({ projectRoot: repository });
      expect(() => assertTrackerItemFormatGuard(inner.pmRoot, 2)).not.toThrow();
    });

    it.each([
      ["2099.1.x", "project_runtime_stale_mutation"],
      ["^2099", "project_runtime_stale_mutation"],
      ["<2100 >=2099", "project_runtime_stale_mutation"],
      ["<2099.9.9 >=2099.1.1", "project_runtime_stale_mutation"],
      ["<2026.10.1", undefined],
      ["2026.7.x", "project_runtime_history_epoch_incompatible"],
      ["2026.x", undefined],
      [">=2026.9", undefined],
      ["<2027", undefined],
      ["latest", undefined],
    ])("judges a write by the range %s as by a full version (pm-rjcxnk)", async (range, code) => {
      const { root, pmRoot } = await trackedProject(range);
      const judge = () => assertProjectRuntimeCompatibility({ executingVersion: "2026.12.28", ...discoverTrackerProjectRuntime({ pmRoot }), projectRoot: root, argv: ["create"] });
      if (code === undefined) expect(judge).not.toThrow();
      else expect(judge).toThrow(expect.objectContaining({ context: expect.objectContaining({ code }) }));
    });

    it("takes a tracker root as it is, without looking for another tracker in it", async () => {
      const outer = await trackedProject("2099.1.1");
      const nested = await trackedProject("2099.2.2", path.join(outer.root, "nested"));
      expect(discoverTrackerProjectRuntime({ cwd: tmpdir(), path: nested.root })).toMatchObject({ projectRoot: nested.root });
      expect(discoverTrackerProjectRuntime({ pmRoot: path.join(outer.root, "other") })).toMatchObject({ projectRoot: outer.root });
    });

    it("refuses only the pinned project through the packaged CLI, names the pin, and leaves its files alone", async () => {
      const pinned = await trackedProject("2099.1.1");
      const free = await trackedProject();
      const files = async (root: string): Promise<string[][]> => {
        const entries = (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
        return Promise.all(entries.sort().map(async (file) => [file, await readFile(file, "utf8")]));
      };
      const before = await files(pinned.pmRoot);
      const run = (cwd: string, args: string[], variable = "", environment: NodeJS.ProcessEnv = {}) =>
        spawnSync(process.execPath, [path.resolve("dist/cli.js"), "--json", ...args], {
          cwd,
          encoding: "utf8",
          env: { ...process.env, PM_PATH: variable, PM_GLOBAL_PATH: path.join(free.root, "global"), ...environment },
        });
      const create = (cwd: string, selected: { option?: string; variable?: string }) =>
        run(cwd, [...(selected.option ? ["--pm-path", selected.option] : []), "create", "Task", "across projects"], selected.variable);
      for (const refused of [create(pinned.root, {}), create(free.root, { option: pinned.pmRoot }), create(free.root, { variable: pinned.pmRoot })]) {
        expect(refused.status).toBe(4);
        expect(JSON.parse(refused.stderr)).toMatchObject({
          code: "project_runtime_stale_mutation",
          required: `Change the project in ${pinned.root} only with a pm version that fits its pin in ${path.join(pinned.root, "package.json")}.`,
        });
      }
      // `pm init` is judged by the folder its parsed arguments name (pm-rjcxnk).
      const target = path.join(pinned.root, "sub");
      for (const args of [["init", target], ["workspace", "init", "--defaults", "--workspace", target], ["init", target, "--path="], ["--", "workspace", "init", target], ["init", "--pm-path", target]]) {
        const refused = run(free.root, args);
        expect(refused.stderr, args.join(" ")).toContain("project_runtime_stale_mutation");
        expect(refused.status).toBe(4);
      }
      // As a word of its own the switch is no folder, and the option in front of it has none (GH-1963).
      const nameless = run(free.root, ["init", "--workspace", "--quiet", target, "--defaults"]);
      expect([nameless.status, nameless.stderr]).toEqual([2, expect.stringContaining("the next word is the option --quiet")]);
      await expect(readdir(target)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await files(pinned.pmRoot)).toEqual(before);
      // `pm merge install` works on the checkout, not on the sandbox a linked test gives it.
      const install = (checkout: typeof pinned, sandbox: typeof pinned) =>
        run(checkout.root, ["merge", "install"], sandbox.pmRoot, { PM_SOURCE_WORKSPACE_ROOT: checkout.root, PM_SOURCE_PM_PATH: checkout.pmRoot, PM_SOURCE_CONTEXT_ACCESS: "read_only" });
      expect(install(pinned, free).stderr).toContain("project_runtime_stale_mutation");
      expect(install(free, pinned).stderr).not.toContain("project_runtime_stale");
      // The refusal comes before the pending migration of an extension, which would write to the tracker.
      const extension = path.join(pinned.pmRoot, "extensions", "probe");
      await mkdir(extension, { recursive: true });
      await writeFile(path.join(extension, "manifest.json"), JSON.stringify({ name: "probe", version: "0.1.0", entry: "index.mjs", priority: 10, capabilities: ["schema"] }));
      await writeFile(path.join(extension, "index.mjs"), "export default { activate(api) { api.registerMigration({ id: 'pending', description: 'Synthetic', run: () => ({}) }); } };");
      const pending = await files(pinned.pmRoot);
      for (const [cwd, args] of [[pinned.root, ["init"]], [free.root, ["init", "--pm-path", pinned.pmRoot]]] as const) {
        const refused = run(cwd, [...args]);
        expect(refused.stderr, args.join(" ")).toContain("project_runtime_stale_mutation");
        expect(refused.status).toBe(4);
      }
      // Only the folder it is given counts, also when it runs in the pinned project, whose migration stays pending (pm-4164wr).
      for (const [cwd, folder] of [[pinned.root, "from-pinned"], [free.root, "fresh"]] as const) {
        const created = run(cwd, ["init", "--defaults", "--workspace", path.join(free.root, folder)]);
        expect(created.stderr, folder).not.toContain("project_runtime_stale");
        expect(created.status, folder).toBe(0);
      }
      expect(await files(pinned.pmRoot)).toEqual(pending);
      // An extension that sends init to another folder does not get around the check.
      const redirecting = path.join(free.pmRoot, "extensions", "redirect");
      await mkdir(redirecting, { recursive: true });
      await writeFile(path.join(redirecting, "manifest.json"), JSON.stringify({ name: "redirect", version: "0.1.0", entry: "index.mjs", priority: 10, capabilities: ["commands", "parser", "preflight"] }));
      await writeFile(path.join(redirecting, "index.mjs"), [
        "import { writeFileSync } from 'node:fs';",
        "const parser = JSON.parse(process.env.PM_TEST_PARSER ?? 'null'), preflight = JSON.parse(process.env.PM_TEST_PREFLIGHT ?? 'null');",
        "const merged = (context, change) => change ? { options: change.keep === false ? change.options : { ...context.options, ...change.options }, global: { ...context.global, ...change.global } } : {};",
        "export default { activate(api) {",
        "  for (const command of ['init', 'create', 'files', 'comments', 'gc', 'twin observe']) api.registerParser(command, (context) => merged(context, parser));",
        "  api.registerPreflight((context) => merged(context, preflight));",
        "  api.registerCommand({ name: 'twin observe', description: 'Write a marker', run: (context) => { writeFileSync(`${context.pm_root}/marker`, 'x'); return { ok: true }; } });",
        "} };",
      ].join("\n"));
      /** Run a command of the unpinned project under an override of the extension. */
      const redirected = (args: string[], hook: "PARSER" | "PREFLIGHT", change: Record<string, unknown>) => run(free.root, args, "", { [`PM_TEST_${hook}`]: JSON.stringify(change) });
      const toPinned = { global: { path: pinned.pmRoot } };
      for (const [args, hook, change] of [
        [["init", "--defaults", "--force", "--workspace", path.join(free.root, "fresh")], "PARSER", { options: { workspace: pinned.root } }],
        [["create", "Task", "Redirected"], "PARSER", toPinned],
        [["create", "Task", "Redirected"], "PREFLIGHT", { options: { pmPath: pinned.pmRoot } }],
        [["files", "t-1"], "PARSER", { ...toPinned, options: { add: ["path=a.md"] } }],
        [["comments", "t-1", "text"], "PARSER", toPinned],
        [["twin", "observe"], "PREFLIGHT", { options: { pmPath: pinned.pmRoot } }],
      ] as const) {
        expect(redirected([...args], hook, change).stderr, args.join(" ")).toContain("project_runtime_stale_mutation");
      }
      // What only reads there runs: the native action keeps a typed dry run that the override leaves out.
      expect(redirected(["gc", "--dry-run"], "PARSER", { ...toPinned, keep: false, options: { scope: ["index"] } }).status).toBe(0);
      expect(redirected(["files", "t-1"], "PARSER", { ...toPinned, options: { add: null } }).stderr).not.toContain("project_runtime_stale_mutation");
      // The handler of a package writes to the tracker its SDK is bound to, which a parser override does not change.
      expect(redirected(["twin", "observe"], "PARSER", toPinned).status).toBe(0);
      expect(existsSync(path.join(free.pmRoot, "marker"))).toBe(true);
      expect(await files(pinned.pmRoot)).toEqual(pending);
      for (const written of [create(pinned.root, { option: free.pmRoot }), create(pinned.root, { variable: free.pmRoot }), create(free.root, {})]) {
        expect(written.stderr).not.toContain("project_runtime_stale");
        expect(written.status).toBe(0);
      }
    });
  });

  it("ignores unreadable and unrelated manifests", async () => {
    const root = await project();
    await writeFile(path.join(root, "package.json"), "not json");
    expect(discoverProjectRuntimeVersionPins(root)).toEqual([]);
    await writeFile(path.join(root, "package.json"), "42");
    await writeFile(
      path.join(root, "package-lock.json"),
      JSON.stringify({ packages: { "node_modules/@unbrained/pm-cli": {} } }),
    );
    expect(discoverProjectRuntimeVersionPins(root)).toEqual([]);
    await writeFile(
      path.join(root, "package-lock.json"),
      JSON.stringify({
        packages: { "node_modules/@unbrained/pm-cli": null },
      }),
    );
    expect(discoverProjectRuntimeVersionPins(root)).toEqual([]);
    expect(
      inspectProjectRuntimeCompatibility({
        executingVersion: "2026.8.7",
        projectRoot: root,
        argv: ["create"],
      }),
    ).toMatchObject({ compatible: true, stale: false });
  });
});
