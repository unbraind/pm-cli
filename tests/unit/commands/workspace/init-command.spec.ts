import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import type * as InitModule from "../../../../src/cli/commands/workspace/init.js";
import type * as GuidanceModule from "../../../../src/sdk/init-agent-guidance.js";
import type * as ExtensionModule from "../../../../src/sdk/extension.js";
import os from "node:os";
import path from "node:path";
import * as readline from "node:readline/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runHealth } from "../../../../src/cli/commands/governance/health.js";
import {
  _testOnly as initInternals,
  runInit,
  summarizeInitResult,
} from "../../../../src/cli/commands/workspace/init.js";
import { runPmCli } from "../../../../src/cli/main.js";
import {
  _testOnly as initGuidanceInternals,
  runInitAgentGuidance,
} from "../../../../src/sdk/init-agent-guidance.js";
import {
  EXIT_CODE,
  PM_REQUIRED_SUBDIRS,
  SETTINGS_DEFAULTS,
  TYPE_TO_FOLDER,
} from "../../../../src/core/shared/constants.js";
import {
  clearActiveExtensionHooks,
  setActiveExtensionHooks,
  type ExtensionHookRegistry,
} from "../../../../src/core/extensions/index.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { readSettings, writeSettings } from "../../../../src/core/store/settings.js";
import { renderPmCommand } from "../../../../src/sdk/command-line.js";
import {
  buildMergeAttributePatterns,
  PM_GITATTRIBUTES_V2_END,
  PM_GITATTRIBUTES_V2_START,
} from "../../../../src/sdk/merge/install.js";
import { getPmGitignoreBlock } from "../../../../src/sdk/workspace.js";

describe("runInit", () => {
  beforeEach(() => {
    Object.defineProperty(process.stdin, "isTTY", {
      configurable: true,
      value: false,
    });
    Object.defineProperty(process.stdout, "isTTY", {
      configurable: true,
      value: false,
    });
  });

  afterEach(() => {
    clearActiveExtensionHooks();
    initInternals.setInitReadlineFactoryForTests(undefined);
    initGuidanceInternals.setAgentGuidanceReadlineFactoryForTests(undefined);
    vi.restoreAllMocks();
    Object.defineProperty(process.stdin, "isTTY", {
      configurable: true,
      value: false,
    });
    Object.defineProperty(process.stdout, "isTTY", {
      configurable: true,
      value: false,
    });
  });

  it("covers init option normalizers and governance application", async () => {
    initInternals.setInitReadlineFactoryForTests(undefined);
    initGuidanceInternals.setAgentGuidanceReadlineFactoryForTests(undefined);

    expect(
      initInternals.normalizeInitGovernancePreset(undefined),
    ).toBeUndefined();
    expect(initInternals.normalizeInitGovernancePreset("lite")).toBe("minimal");
    expect(initInternals.normalizeInitGovernancePreset("minimum")).toBe(
      "minimal",
    );
    expect(initInternals.normalizeInitGovernancePreset("strict")).toBe(
      "strict",
    );
    expect(() => initInternals.normalizeInitGovernancePreset(" ")).toThrow(
      /--preset must not be empty/,
    );
    expect(() => initInternals.normalizeInitGovernancePreset("heavy")).toThrow(
      /Invalid --preset/,
    );

    expect(initInternals.normalizeInitTypePreset(undefined)).toBeUndefined();
    expect(initInternals.normalizeInitTypePreset("research")).toBe("research");
    expect(() => initInternals.normalizeInitTypePreset(" ")).toThrow(
      /--type-preset must not be empty/,
    );
    expect(() => initInternals.normalizeInitTypePreset("sales")).toThrow(
      /Invalid --type-preset/,
    );

    expect(
      initInternals.normalizeOptionalInitAuthor(undefined),
    ).toBeUndefined();
    expect(initInternals.normalizeOptionalInitAuthor(" agent ")).toBe("agent");
    expect(() => initInternals.normalizeOptionalInitAuthor(" ")).toThrow(
      /--author must not be empty/,
    );
    expect(initInternals.isPathLikeInitTarget(undefined)).toBe(false);
    expect(initInternals.isPathLikeInitTarget("  ")).toBe(false);
    expect(initInternals.isPathLikeInitTarget("acme")).toBe(false);
    expect(initInternals.isPathLikeInitTarget("./sandbox")).toBe(true);
    expect(initInternals.isPathLikeInitTarget("/tmp/pm-test")).toBe(true);
    expect(initInternals.isPathLikeInitTarget("C:tracker")).toBe(true);
    expect(
      initInternals.resolveInitInvocation("/repo", {}, "./sandbox"),
    ).toEqual({
      pmRoot: path.resolve("/repo", "sandbox"),
      prefixArg: undefined,
      target: {
        mode: "tracker-path",
        tracker_root: path.resolve("/repo", "sandbox"),
      },
    });
    expect(
      initInternals.resolveInitInvocation(
        "/repo",
        { path: "/repo/.agents/pm" },
        "./sandbox",
      ),
    ).toEqual({
      // resolvePmRoot delegates to path.resolve(cwd, explicitPath), so the
      // expectation must be platform-native (POSIX `/repo/.agents/pm`,
      // win32 `<drive>\repo\.agents\pm`) rather than a hardcoded forward-slash
      // literal that only matches on POSIX nightly runners (pm-i84i).
      pmRoot: path.resolve("/repo", "/repo/.agents/pm"),
      prefixArg: "./sandbox",
      target: {
        mode: "tracker-path",
        tracker_root: path.resolve("/repo", "/repo/.agents/pm"),
      },
    });
    const discoveryInvocation = initInternals.resolveInitInvocation(
      "/repo",
      {},
      "acme",
    );
    expect(discoveryInvocation).toMatchObject({
      prefixArg: "acme",
      target: {
        mode: "workspace-discovery",
        workspace_root: path.dirname(path.dirname(discoveryInvocation.pmRoot)),
      },
    });
    expect(discoveryInvocation.target.tracker_root).toBe(
      discoveryInvocation.pmRoot,
    );
    expect(
      initInternals.resolveInitPrefixInput(undefined, undefined),
    ).toBeUndefined();
    expect(initInternals.resolveInitPrefixInput("app", undefined)).toBe("app");
    expect(initInternals.resolveInitPrefixInput(undefined, "ops")).toBe("ops");
    expect(initInternals.resolveInitPrefixInput("app", "app-")).toBe("app-");
    expect(() => initInternals.resolveInitPrefixInput(undefined, " ")).toThrow(
      "--id-prefix must not be empty",
    );
    expect(() =>
      initInternals.resolveInitPrefixInput(undefined, "./tracker"),
    ).toThrow(
      expect.objectContaining({
        context: expect.objectContaining({ code: "init_id_prefix_path_like" }),
      }),
    );
    expect(() =>
      initInternals.resolveInitPrefixInput(undefined, "C:tracker"),
    ).toThrow(
      expect.objectContaining({
        context: expect.objectContaining({ code: "init_id_prefix_path_like" }),
      }),
    );
    expect(() => initInternals.resolveInitPrefixInput("app", "ops")).toThrow(
      expect.objectContaining({
        context: expect.objectContaining({ code: "init_id_prefix_conflict" }),
      }),
    );
    expect(
      initInternals.resolveInitInvocation("/repo", {}, "acme", "./workspace"),
    ).toEqual({
      pmRoot: path.resolve("/repo/workspace/.agents/pm"),
      prefixArg: "acme",
      target: {
        mode: "workspace-path",
        tracker_root: path.resolve("/repo/workspace/.agents/pm"),
        workspace_root: path.resolve("/repo/workspace"),
      },
    });
    expect(() =>
      initInternals.resolveInitInvocation("/repo", {}, undefined, " "),
    ).toThrow("--workspace must not be empty");
    expect(() =>
      initInternals.resolveInitInvocation(
        "/repo",
        { path: "/tmp/pm" },
        undefined,
        "./workspace",
      ),
    ).toThrow("cannot be combined");
    expect(() =>
      initInternals.resolveInitInvocation(
        "/repo",
        {},
        "./tracker",
        "./workspace",
      ),
    ).toThrow("cannot be combined");

    const discoverySteps = initInternals.buildInitNextSteps({
      installBundledPackages: false,
      registeredTypePreset: undefined,
      agentGuidanceNextSteps: ["Run pm context before editing."],
      target: {
        mode: "workspace-discovery",
        tracker_root: path.resolve("/repo/.agents/pm"),
        workspace_root: "/repo",
      },
    });
    expect(discoverySteps).toContain("Run pm context before editing.");
    const scopedSteps = initInternals.buildInitNextSteps({
      installBundledPackages: true,
      registeredTypePreset: {
        preset: "agile",
        registered: [],
        updated: ["Story"],
      },
      agentGuidanceNextSteps: [
        "Run pm context before editing.",
        "Run pm context before editing.",
      ],
      target: {
        mode: "tracker-path",
        tracker_root: path.resolve("/tmp/tracker"),
      },
    });
    expect(scopedSteps).toContain(
      `Run pm --pm-path ${path.resolve("/tmp/tracker")} context before editing.`,
    );
    expect(
      scopedSteps.filter((step) => step.includes("context before editing")),
    ).toHaveLength(1);
    expect(scopedSteps).toContain(
      `Inspect registered preset types: pm --pm-path ${path.resolve("/tmp/tracker")} schema list, pm --pm-path ${path.resolve("/tmp/tracker")} schema show Story`,
    );
    const replacementSensitivePath = path.resolve("/tmp/tracker$&cash$$tail");
    expect(
      initInternals.buildInitNextSteps({
        installBundledPackages: true,
        registeredTypePreset: undefined,
        agentGuidanceNextSteps: ["Run pm context before editing."],
        target: {
          mode: "tracker-path",
          tracker_root: replacementSensitivePath,
        },
      }),
    ).toContain(
      `Run ${renderPmCommand(["--pm-path", replacementSensitivePath, "context"])} before editing.`,
    );

    expect(initInternals.normalizeInitAgentGuidanceMode(undefined)).toBe("ask");
    expect(initInternals.normalizeInitAgentGuidanceMode("status")).toBe(
      "status",
    );
    expect(() => initInternals.normalizeInitAgentGuidanceMode(" ")).toThrow(
      /--agent-guidance must not be empty/,
    );
    expect(() => initInternals.normalizeInitAgentGuidanceMode("later")).toThrow(
      /Invalid --agent-guidance/,
    );

    expect(initInternals.parseYesNoChoice("", true)).toBe(true);
    expect(initInternals.parseYesNoChoice("Y", false)).toBe(true);
    expect(initInternals.parseYesNoChoice("no", true)).toBe(false);
    expect(initInternals.parseYesNoChoice("maybe", false)).toBe(false);

    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-governance-helper-"),
    );
    try {
      await runInit("pm", { path: tempRoot }, { defaults: true });
      const settings = await readSettings(tempRoot);
      initInternals.applyGovernancePreset(settings, "strict");
      expect(settings.governance.preset).toBe("strict");
      expect(settings.validation.parent_reference).toBe(
        settings.governance.parent_reference,
      );
      expect(settings.validation.metadata_profile).toBe(
        settings.governance.metadata_profile,
      );
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("updates author on an existing tracker when init is forced", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-existing-author-"),
    );
    try {
      await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true, author: "first-agent" },
      );

      const result = await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true, force: true, author: "second-agent" },
      );
      const settings = await readSettings(tempRoot);

      expect(settings.author_default).toBe("second-agent");
      expect(result.warnings).toContain("updated:author_default:second-agent");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("distinguishes current and ancestor tracker discovery before settings updates", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-discovery-provenance-"),
    );
    const workspaceRoot = path.join(tempRoot, "workspace");
    const pmRoot = path.join(workspaceRoot, ".agents", "pm");
    const nestedRoot = path.join(workspaceRoot, "nested");
    const originalCwd = process.cwd();
    const originalPmPath = process.env.PM_PATH;
    try {
      await mkdir(nestedRoot, { recursive: true });
      await runInit("pm", { path: pmRoot }, { defaults: true });
      const canonicalPmRoot = await realpath(pmRoot);
      const canonicalNestedRoot = await realpath(nestedRoot);
      delete process.env.PM_PATH;

      process.chdir(workspaceRoot);
      const currentResult = await runInit(
        "pm",
        {},
        { defaults: true, agentGuidance: "skip" },
      );
      expect(currentResult).toMatchObject({
        target: { discovery: "current" },
      });
      expect(await realpath(currentResult.target.tracker_root)).toBe(
        canonicalPmRoot,
      );

      process.chdir(nestedRoot);
      const ancestorFailure = await runInit(
        "nested",
        {},
        { defaults: true, agentGuidance: "skip" },
      ).then(
        () => undefined,
        (error: unknown) => error as PmCliError,
      );
      if (!(ancestorFailure instanceof PmCliError)) {
        throw new Error("Expected ancestor tracker discovery to fail");
      }
      expect(ancestorFailure).toMatchObject<PmCliError>({
        context: expect.objectContaining({
          code: "init_existing_settings_requires_force",
          examples: expect.arrayContaining([
            'pm init <name> --yes --pm-path "$PWD/.agents/pm"',
          ]),
          nextSteps: expect.arrayContaining([
            'To create a new tracker in the current directory, rerun with --pm-path "$PWD/.agents/pm".',
          ]),
        }),
      });
      expect(
        await realpath(String(ancestorFailure.context?.requested_path)),
      ).toBe(canonicalNestedRoot);
      expect(
        await realpath(String(ancestorFailure.context?.resolved_path)),
      ).toBe(canonicalPmRoot);
      expect(ancestorFailure.context?.suggested_path).toBe(
        path.join(
          String(ancestorFailure.context?.requested_path),
          ".agents",
          "pm",
        ),
      );
    } finally {
      process.chdir(originalCwd);
      if (originalPmPath === undefined) {
        delete process.env.PM_PATH;
      } else {
        process.env.PM_PATH = originalPmPath;
      }
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("rejects ancestor settings before recreating missing tracker directories", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-ancestor-no-mutation-"),
    );
    const workspaceRoot = path.join(tempRoot, "workspace");
    const pmRoot = path.join(workspaceRoot, ".agents", "pm");
    const nestedRoot = path.join(workspaceRoot, "nested");
    const missingDirectory = path.join(pmRoot, PM_REQUIRED_SUBDIRS[1]);
    const originalCwd = process.cwd();
    const originalPmPath = process.env.PM_PATH;
    try {
      await mkdir(nestedRoot, { recursive: true });
      await runInit("pm", { path: pmRoot }, { defaults: true });
      await rm(missingDirectory, { recursive: true });
      delete process.env.PM_PATH;
      process.chdir(nestedRoot);

      await expect(
        runInit("nested", {}, { defaults: true, agentGuidance: "skip" }),
      ).rejects.toMatchObject<PmCliError>({
        context: { code: "init_existing_settings_requires_force" },
      });
      await expect(stat(missingDirectory)).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      process.chdir(originalCwd);
      if (originalPmPath === undefined) {
        delete process.env.PM_PATH;
      } else {
        process.env.PM_PATH = originalPmPath;
      }
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("summarizes package install details and guards workspace-root tracker paths", async () => {
    expect(
      initInternals.summarizeInstalledPackages({
        ok: true,
        warnings: ["warn"],
        details: {
          installed_all: true,
          installed_count: 2,
          skipped_count: 1,
          failed_count: 0,
          packages: [
            { alias: "calendar", ok: true },
            { alias: "guide", ok: false },
            { alias: 42, ok: false },
            null,
            [{ alias: "array-package", ok: true }],
          ],
        },
      }),
    ).toEqual({
      installed_all: true,
      installed_count: 2,
      packages: [
        { alias: "calendar", ok: true },
        { alias: "guide", ok: false },
        { alias: "", ok: false },
      ],
    });

    expect(
      initInternals.summarizeInstalledPackages({
        ok: true,
        warnings: [],
        details: {},
      }),
    ).toMatchObject({ installed_all: false, installed_count: 0, packages: [] });

    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-workspace-guard-"),
    );
    try {
      expect(await initInternals.isLikelyWorkspaceRoot(tempRoot)).toBe(false);
      await writeFile(path.join(tempRoot, "package.json"), "{}\n", "utf8");
      expect(await initInternals.isLikelyWorkspaceRoot(tempRoot)).toBe(true);
      await expect(
        initInternals.assertExplicitTrackerPathIsNotWorkspaceRoot(
          tempRoot,
          true,
          false,
        ),
      ).rejects.toHaveProperty("context.code", "workspace_root_pm_path");
      await expect(
        initInternals.assertExplicitTrackerPathIsNotWorkspaceRoot(
          tempRoot,
          true,
          true,
        ),
      ).resolves.toBeUndefined();
      await runInit("pm", { path: tempRoot }, { defaults: true, force: true });
      await expect(
        initInternals.assertExplicitTrackerPathIsNotWorkspaceRoot(
          tempRoot,
          true,
          false,
        ),
      ).resolves.toBeUndefined();
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it.each(["option", "variable"])("configures the checkout whose root is the tracker, not the repository around it, selected with the %s (pm-rjcxnk)", async (selection) => {
    const outer = await mkdtemp(path.join(os.tmpdir(), "pm-init-nested-checkout-"));
    try {
      const child = path.join(outer, "child");
      await mkdir(child);
      for (const cwd of [outer, child]) execFileSync("git", ["init", "--quiet"], { cwd });
      if (selection === "option") await runInit("pm", { path: child }, { defaults: true, force: true });
      else {
        vi.stubEnv("PM_PATH", child);
        expect((await runInit("pm", {}, { defaults: true, force: true })).target).not.toHaveProperty("workspace_root");
      }
      expect(await readFile(path.join(child, ".gitattributes"), "utf8")).toContain("merge=");
      expect(execFileSync("git", ["status", "--porcelain", "--", ".gitignore", ".gitattributes"], { cwd: outer, encoding: "utf8" })).toBe("");
      expect(execFileSync("git", ["config", "--local", "--list"], { cwd: outer, encoding: "utf8" })).not.toContain("merge.");
    } finally {
      vi.unstubAllEnvs();
      await rm(outer, { recursive: true, force: true });
    }
  });

  it("covers agent guidance helper branches without prompting", () => {
    const projectRoot = path.join("tmp", "project");
    const agentsPath = path.join(projectRoot, "AGENTS.md");
    const claudePath = path.join(projectRoot, "CLAUDE.md");
    const block = initGuidanceInternals.buildAgentGuidanceBlock("\r\n");

    expect(
      initGuidanceInternals.toPortableRelativePath(projectRoot, projectRoot),
    ).toBe("project");
    expect(
      initGuidanceInternals.toPortableRelativePath(
        projectRoot,
        path.join(projectRoot, "nested", "AGENTS.md"),
      ),
    ).toBe("nested/AGENTS.md");
    expect(initGuidanceInternals.ensureTrailingNewline("missing")).toBe(
      "missing\n",
    );
    expect(initGuidanceInternals.ensureTrailingNewline("already\n")).toBe(
      "already\n",
    );
    expect(initGuidanceInternals.detectLineEnding(block)).toBe("\r\n");
    expect(
      initGuidanceInternals.findGuidanceBlockRange("plain text"),
    ).toBeNull();
    expect(
      initGuidanceInternals.findGuidanceBlockRange(
        "<!-- pm-cli:agent-guidance:start:v1 -->\nmissing end",
      ),
    ).toBeNull();
    expect(
      initGuidanceInternals.findGuidanceBlockRange(block)?.start_index,
    ).toBe(0);

    const inserted =
      initGuidanceInternals.upsertAgentGuidanceBlock("# Existing");
    expect(inserted.changed).toBe(true);
    expect(inserted.next_content).toContain(
      "<!-- pm-cli:agent-guidance:start:v1 -->",
    );
    const unchanged = initGuidanceInternals.upsertAgentGuidanceBlock(
      initGuidanceInternals.buildAgentGuidanceBlock("\n"),
    );
    expect(unchanged.next_content).toContain(
      "Author identity is automatic for supported agent harnesses",
    );
    const crlfTrimmed = initGuidanceInternals.upsertAgentGuidanceBlock(
      `${initGuidanceInternals.buildAgentGuidanceBlock("\r\n")}# Tail`,
    );
    expect(crlfTrimmed.next_content).toContain("# Tail");
    const plainTail = initGuidanceInternals.upsertAgentGuidanceBlock(
      `${initGuidanceInternals.buildAgentGuidanceBlock("\n").replace(/\n$/, "")}#tail`,
    );
    expect(plainTail.next_content).toContain("#tail");

    expect(
      initGuidanceInternals.resolveProjectRoot(
        path.join(projectRoot, ".agents", "pm"),
        process.cwd(),
      ),
    ).toBe(projectRoot);
    expect(initGuidanceInternals.resolveProjectRoot("custom-pm", "/repo")).toBe(
      path.resolve("/repo", "custom-pm"),
    );
    expect(
      initGuidanceInternals.resolveTargetGuidancePath(
        [
          {
            file_path: agentsPath,
            exists: false,
            has_guidance: false,
            has_marker: false,
          },
          {
            file_path: claudePath,
            exists: true,
            has_guidance: false,
            has_marker: false,
          },
        ],
        projectRoot,
      ),
    ).toBe(claudePath);

    expect(initGuidanceInternals.parsePromptChoice("", true)).toBe(true);
    expect(initGuidanceInternals.parsePromptChoice("yes", false)).toBe(true);
    expect(initGuidanceInternals.parsePromptChoice("n", true)).toBe(false);
    expect(initGuidanceInternals.parsePromptChoice("later", false)).toBe(false);

    const settings = {
      agent_guidance: {
        prompt_completed: true,
        declined: true,
        declined_at: "2026-01-01T00:00:00.000Z",
        template_version: 0,
        last_checked_files: [" CLAUDE.md ", "", "AGENTS.md", "AGENTS.md"],
      },
    } as Parameters<
      typeof initGuidanceInternals.normalizeAgentGuidanceState
    >[0];
    expect(initGuidanceInternals.normalizeAgentGuidanceState(settings)).toEqual(
      {
        prompt_completed: true,
        declined: true,
        declined_at: "2026-01-01T00:00:00.000Z",
        template_version: 1,
        last_checked_files: ["AGENTS.md", "CLAUDE.md"],
      },
    );
    expect(
      initGuidanceInternals.normalizeAgentGuidanceState(
        {} as Parameters<
          typeof initGuidanceInternals.normalizeAgentGuidanceState
        >[0],
      ),
    ).toEqual({
      prompt_completed: false,
      declined: false,
      declined_at: "",
      template_version: 1,
      last_checked_files: [],
    });
    const stateUpdate = initGuidanceInternals.applyAgentGuidanceState(
      settings,
      {
        prompt_completed: false,
        declined: false,
        declined_at: "",
        template_version: 1,
        last_checked_files: ["AGENTS.md"],
      },
    );
    expect(stateUpdate.changed).toBe(true);
    expect(settings.agent_guidance?.last_checked_files).toEqual(["AGENTS.md"]);

    const nextSteps = [
      "Add workflow guidance later: pm init --agent-guidance add",
    ];
    initGuidanceInternals.pushUnique(
      nextSteps,
      "Add workflow guidance later: pm init --agent-guidance add",
    );
    expect(nextSteps).toEqual([
      "Add workflow guidance later: pm init --agent-guidance add",
    ]);
  });

  it("covers stale-scan no-op add and ask guidance write branches", async () => {
    const projectRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-guidance-stale-scan-"),
    );
    const pmRoot = path.join(projectRoot, ".agents", "pm");
    const guidancePath = path.join(projectRoot, "AGENTS.md");
    const claudePath = path.join(projectRoot, "CLAUDE.md");
    const staleScanContent = "# Guidance scan snapshot";
    const currentGuidance = initGuidanceInternals.buildAgentGuidanceBlock("\n");

    try {
      {
        vi.resetModules();
        let readCount = 0;
        const readFileMock = vi.fn(async (filePath: string) => {
          if (filePath === guidancePath) {
            readCount += 1;
            return readCount === 1 ? staleScanContent : currentGuidance;
          }
          throw new Error(`unexpected read path: ${filePath}`);
        });
        const writeFileMock = vi.fn(async () => undefined);
        const pathExistsMock = vi.fn(
          async (filePath: string) => filePath === guidancePath,
        );

        vi.doMock("node:fs/promises", () => ({
          default: { readFile: readFileMock, writeFile: writeFileMock },
          readFile: readFileMock,
          writeFile: writeFileMock,
        }));
        vi.doMock("../../../../src/core/fs/fs-utils.js", () => ({
          pathExists: pathExistsMock,
        }));
        vi.doMock("../../../../src/core/extensions/index.js", () => ({
          runActiveOnWriteHooks: vi.fn(async () => []),
        }));

        try {
          const mockedModule = await vi.importActual<typeof GuidanceModule>(
            "../../../../src/sdk/init-agent-guidance.js",
          );
          const addResult = await mockedModule.runInitAgentGuidance({
            pm_root: pmRoot,
            cwd: projectRoot,
            mode: "add",
            interactive: false,
            settings: {} as Parameters<
              typeof mockedModule.runInitAgentGuidance
            >[0]["settings"],
          });
          expect(addResult.summary.applied).toBe(false);
          expect(
            addResult.warnings.some((warning) =>
              warning.startsWith("agent_guidance:added:"),
            ),
          ).toBe(false);
          expect(writeFileMock).not.toHaveBeenCalled();
        } finally {
          vi.doUnmock("node:fs/promises");
          vi.doUnmock("../../../../src/core/fs/fs-utils.js");
          vi.doUnmock("../../../../src/core/extensions/index.js");
          vi.resetModules();
        }
      }

      {
        vi.resetModules();
        let readCount = 0;
        const readFileMock = vi.fn(async (filePath: string) => {
          if (filePath === guidancePath) {
            readCount += 1;
            return readCount === 1 ? staleScanContent : currentGuidance;
          }
          throw new Error(`unexpected read path: ${filePath}`);
        });
        const writeFileMock = vi.fn(async () => undefined);
        const pathExistsMock = vi.fn(
          async (filePath: string) => filePath === guidancePath,
        );
        const writeSpy = vi
          .spyOn(process.stdout, "write")
          .mockImplementation(() => true);

        vi.doMock("node:fs/promises", () => ({
          default: { readFile: readFileMock, writeFile: writeFileMock },
          readFile: readFileMock,
          writeFile: writeFileMock,
        }));
        vi.doMock("../../../../src/core/fs/fs-utils.js", () => ({
          pathExists: pathExistsMock,
        }));
        vi.doMock("../../../../src/core/extensions/index.js", () => ({
          runActiveOnWriteHooks: vi.fn(async () => []),
        }));

        try {
          const mockedModule = await vi.importActual<typeof GuidanceModule>(
            "../../../../src/sdk/init-agent-guidance.js",
          );
          mockedModule._testOnly.setAgentGuidanceReadlineFactoryForTests(
            () =>
              ({
                question: vi.fn(async () => "yes"),
                close: vi.fn(),
              }) as unknown as ReturnType<typeof readline.createInterface>,
          );
          const askResult = await mockedModule.runInitAgentGuidance({
            pm_root: pmRoot,
            cwd: projectRoot,
            mode: "ask",
            interactive: true,
            settings: {} as Parameters<
              typeof mockedModule.runInitAgentGuidance
            >[0]["settings"],
          });
          expect(askResult.summary.prompted).toBe(true);
          expect(askResult.summary.applied).toBe(false);
          expect(
            askResult.warnings.some((warning) =>
              warning.startsWith("agent_guidance:added:"),
            ),
          ).toBe(false);
          expect(writeFileMock).not.toHaveBeenCalled();
        } finally {
          writeSpy.mockRestore();
          vi.doUnmock("node:fs/promises");
          vi.doUnmock("../../../../src/core/fs/fs-utils.js");
          vi.doUnmock("../../../../src/core/extensions/index.js");
          vi.resetModules();
        }
      }
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it("preserves prior declined_at on explicit skip and keeps present guidance in ask mode", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-guidance-branch-state-"),
    );
    try {
      await writeFile(
        tempRoot + "/AGENTS.md",
        initGuidanceInternals.buildAgentGuidanceBlock("\n"),
        "utf8",
      );

      const askResult = await runInitAgentGuidance({
        pm_root: tempRoot,
        cwd: path.dirname(tempRoot),
        mode: "ask",
        interactive: false,
        settings: {} as Parameters<typeof runInitAgentGuidance>[0]["settings"],
      });
      expect(askResult.summary.present).toBe(true);
      expect(askResult.summary.prompted).toBe(false);
      expect(askResult.settings_changed).toBe(false);

      const priorDeclinedAt = "2026-01-02T00:00:00.000Z";
      const skipSettings = {
        agent_guidance: {
          prompt_completed: true,
          declined: true,
          declined_at: priorDeclinedAt,
          template_version: 1,
          last_checked_files: [],
        },
      } as Parameters<typeof runInitAgentGuidance>[0]["settings"];
      const skipResult = await runInitAgentGuidance({
        pm_root: tempRoot,
        cwd: path.dirname(tempRoot),
        mode: "skip",
        interactive: false,
        settings: skipSettings,
      });
      expect(skipResult.summary.declined).toBe(true);
      expect(skipResult.summary.prompt_completed).toBe(true);
      expect(skipSettings.agent_guidance?.declined_at).toBe(priorDeclinedAt);

      const missingDeclinedAtSettings = {
        agent_guidance: {
          prompt_completed: true,
          declined: true,
          template_version: 1,
          last_checked_files: [],
        },
      } as unknown as Parameters<typeof runInitAgentGuidance>[0]["settings"];
      await expect(
        runInitAgentGuidance({
          pm_root: tempRoot,
          cwd: path.dirname(tempRoot),
          mode: "skip",
          interactive: false,
          settings: missingDeclinedAtSettings,
        }),
      ).resolves.toMatchObject({
        summary: {
          declined: true,
          prompt_completed: true,
        },
      });
      expect(missingDeclinedAtSettings.agent_guidance?.declined_at).not.toBe(
        "",
      );
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("initializes a new tracker path with normalized prefix", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-init-create-"));
    try {
      const result = await runInit(" AcMe ", { path: tempRoot });
      expect(result.ok).toBe(true);
      expect(result.path).toBe(tempRoot);
      expect(result.settings.id_prefix).toBe("acme-");
      expect(result.created_dirs).toHaveLength(
        PM_REQUIRED_SUBDIRS.length - 1 + 4,
      );
      expect(result.warnings).toContain(`already_exists:${tempRoot}`);
      expect(result.warnings).toContain(
        "agent_guidance:missing_non_interactive",
      );
      expect(result.agent_guidance).toMatchObject({
        mode: "ask",
        present: false,
        prompted: false,
        applied: false,
      });
      expect(result.next_steps).toContain(
        `Add workflow guidance later: ${renderPmCommand(["--pm-path", tempRoot, "init", "--agent-guidance", "add"])}`,
      );

      for (const subdir of PM_REQUIRED_SUBDIRS) {
        const expectedPath = subdir ? path.join(tempRoot, subdir) : tempRoot;
        if (subdir === "") {
          expect(result.created_dirs).not.toContain(expectedPath);
        } else {
          expect(result.created_dirs).toContain(expectedPath);
        }
      }
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("forwards the canonical id-prefix CLI flag through setup registration", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-id-prefix-registration-"),
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    try {
      await runPmCli([
        "--pm-path",
        tempRoot,
        "init",
        "--id-prefix",
        "ops",
        "--yes",
        "--json",
      ]);
      expect((await readSettings(tempRoot)).id_prefix).toBe("ops-");
    } finally {
      writeSpy.mockRestore();
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("prints the effective telemetry state on first run and names the input that turns it off (GH-1852)", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-init-telemetry-"));
    const signals = ["VITEST", "VITEST_WORKER_ID", "NODE_TEST_CONTEXT", "NODE_ENV", "PM_TELEMETRY_DISABLED", "DO_NOT_TRACK", "PM_NO_TELEMETRY", "PM_TELEMETRY_ENDPOINT", "PM_TELEMETRY_SOURCE_CONTEXT", "PM_TELEMETRY_SEND_TEST_EVENTS", "PM_GLOBAL_PATH"];
    const saved = new Map(signals.map((key) => [key, process.env[key]]));
    try {
      // The global profile consents at max capture, as the runtime reads it.
      const globalRoot = path.join(tempRoot, "global");
      process.env.PM_GLOBAL_PATH = globalRoot;
      await mkdir(globalRoot, { recursive: true });
      const globalSettings = await readSettings(globalRoot);
      await writeSettings(globalRoot, { ...globalSettings, telemetry: { ...globalSettings.telemetry, enabled: true, capture_level: "max" } });
      // The test runner's own signals are cleared, so the environment decides nothing unless a case sets it.
      for (const key of signals.filter((name) => name !== "PM_GLOBAL_PATH")) delete process.env[key];
      const enabled = await runInit("acme", { path: path.join(tempRoot, "enabled") }, { defaults: true });
      expect(enabled.effective_telemetry).toEqual({ enabled: true, configured_enabled: true, decided_by: null });
      expect(summarizeInitResult(enabled, true).telemetry).toBe("enabled (max)");
      process.env.PM_TELEMETRY_DISABLED = "1";
      const optedOut = await runInit("acme", { path: path.join(tempRoot, "opted-out") }, { defaults: true });
      // The full result (JSON and --verbose), the concise result and the first-run line all say the same (Codex review on PR #1862).
      const effective = { enabled: false, configured_enabled: true, decided_by: "env:PM_TELEMETRY_DISABLED" };
      expect(optedOut.effective_telemetry).toEqual(effective);
      // A summary reports the policy the init recorded, not the environment it is summarized under.
      expect(summarizeInitResult(enabled).effective_telemetry).toEqual({ enabled: true, configured_enabled: true, decided_by: null });
      expect(summarizeInitResult(enabled, true).telemetry).toBe("enabled (max)");
      expect(summarizeInitResult(optedOut).effective_telemetry).toEqual(effective);
      expect(summarizeInitResult(optedOut, true).telemetry).toBe("disabled by PM_TELEMETRY_DISABLED (configured: enabled (max))");
      // A configured decline needs no cause: it already reads disabled.
      const declined = {
        ...optedOut,
        settings: { ...optedOut.settings, telemetry: { ...optedOut.settings.telemetry, enabled: false } },
        effective_telemetry: { ...effective, configured_enabled: false },
      };
      expect(summarizeInitResult(declined, true).telemetry).toBe("disabled (max)");
      // A result built by hand without the field resolves the same state from its settings and the environment.
      const { effective_telemetry: _recorded, ...handBuilt } = optedOut;
      expect(summarizeInitResult(handBuilt).effective_telemetry).toEqual(effective);
      expect(summarizeInitResult(handBuilt, true).telemetry).toBe("disabled by PM_TELEMETRY_DISABLED (configured: enabled (max))");
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("summarizes an init result into a concise projection without the full settings tree", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-init-summary-"));
    try {
      const result = await runInit(
        "acme",
        { path: tempRoot },
        { defaults: true },
      );
      const summary = summarizeInitResult(result);

      // Drops the verbose settings tree but keeps the surfaced essentials.
      expect(summary).not.toHaveProperty("settings");
      expect(summary.ok).toBe(true);
      expect(summary.path).toBe(tempRoot);
      expect(summary.target).toEqual(result.target);
      expect(summary.id_prefix).toBe("acme-");
      expect(summary.governance_preset).toBe(result.governance_preset);
      expect(summary.telemetry).toEqual({
        enabled: result.settings.telemetry.enabled,
        capture_level: result.settings.telemetry.capture_level,
      });
      expect(summary.output_format).toBe(result.settings.output.default_format);
      expect(summary.created_dirs_count).toBe(result.created_dirs.length);
      expect(summary.created_dirs).toEqual(result.created_dirs);
      // No init-only information is lost: all warnings (including already_exists)
      // and next steps survive into the concise summary.
      expect(summary.warnings).toEqual(result.warnings);
      expect(summary.warnings).toContain(`already_exists:${tempRoot}`);
      expect(summary.next_steps).toEqual(result.next_steps);
      expect(summary.agent_guidance).toEqual(result.agent_guidance);
      expect(summary.hint).toContain("--verbose");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("carries an installed-packages summary into the concise projection when present", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-summary-pkgs-"),
    );
    try {
      const result = await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true },
      );
      const installedPackages = {
        installed_all: true,
        installed_count: 1,
        packages: [{ alias: "calendar", ok: true }],
      };
      const summary = summarizeInitResult({
        ...result,
        installed_packages: installedPackages,
      });
      expect(summary.installed_packages).toEqual(installedPackages);
      expect(summary.installed_packages?.installed_all).toBe(true);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("registers domain type presets into runtime schema during initialization", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-type-preset-"),
    );
    try {
      const result = await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true, typePreset: "agile" },
      );
      expect(result.registered_type_preset).toMatchObject({
        name: "agile",
        registered: ["Story", "Spike"],
        updated: [],
      });
      expect(result.warnings).toContain("registered_type_preset:agile");
      expect(result.next_steps).toContain(
        `Inspect registered preset types: ${renderPmCommand(["--pm-path", tempRoot, "schema", "list"])}, ${renderPmCommand(["--pm-path", tempRoot, "schema", "show", "Story"])}`,
      );
      expect((await stat(path.join(tempRoot, "stories"))).isDirectory()).toBe(
        true,
      );
      expect((await stat(path.join(tempRoot, "spikes"))).isDirectory()).toBe(
        true,
      );

      const summary = summarizeInitResult(result);
      expect(summary.registered_type_preset).toEqual(
        result.registered_type_preset,
      );

      const types = JSON.parse(
        await readFile(path.join(tempRoot, "schema", "types.json"), "utf8"),
      ) as {
        definitions: Array<{
          name: string;
          aliases?: string[];
          folder?: string;
        }>;
      };
      expect(types.definitions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "Spike",
            folder: "spikes",
            aliases: ["research-spike"],
          }),
          expect.objectContaining({
            name: "Story",
            folder: "stories",
            aliases: ["user-story"],
          }),
        ]),
      );

      const rerun = await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true, typePreset: "agile" },
      );
      expect(rerun.registered_type_preset).toMatchObject({
        name: "agile",
        registered: [],
        updated: ["Story", "Spike"],
      });
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("repairs missing folders for runtime schema item types on re-run", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-schema-folders-"),
    );
    try {
      await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true, agentGuidance: "skip" },
      );
      await writeFile(
        path.join(tempRoot, "schema", "types.json"),
        `${JSON.stringify(
          {
            definitions: [{ name: "ShowType" }, { name: "Type" }],
          },
          null,
          2,
        )}\n`,
        "utf8",
      );

      const before = await runHealth(
        { path: tempRoot },
        { checkOnly: true, full: true },
      );
      const beforeDirectories = before.checks.find(
        (check) => check.name === "directories",
      );
      expect(beforeDirectories).toMatchObject({ status: "ok" });
      expect(beforeDirectories?.details.missing_required).toEqual([]);
      expect(beforeDirectories?.details.missing_optional).toEqual([
        "showtypes",
        "types",
      ]);

      const repaired = await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true, agentGuidance: "skip" },
      );
      expect(repaired.created_dirs).toEqual([
        path.join(tempRoot, "showtypes"),
        path.join(tempRoot, "types"),
      ]);

      const after = await runHealth(
        { path: tempRoot },
        { checkOnly: true, full: true },
      );
      const afterDirectories = after.checks.find(
        (check) => check.name === "directories",
      );
      expect(afterDirectories?.details.missing_required).toEqual([]);
      expect(afterDirectories?.details.missing_optional).toEqual([]);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("emits already-exists warnings and requires force before updating init-managed existing settings", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-init-reinit-"));
    try {
      const initial = await runInit("pm", { path: tempRoot });
      expect(initial.settings.id_prefix).toBe("pm-");

      const expectedSettingsPath = path.join(tempRoot, "settings.json");
      await expect(
        runInit("next", { path: tempRoot }),
      ).rejects.toMatchObject<PmCliError>({
        context: expect.objectContaining({
          code: "init_existing_settings_requires_force",
          required: "--force for id_prefix",
        }),
      });
      expect((await readSettings(tempRoot)).id_prefix).toBe("pm-");

      const updated = await runInit(
        "next",
        { path: tempRoot },
        { force: true },
      );

      expect(updated.created_dirs).toEqual([]);
      expect(updated.settings.id_prefix).toBe("next-");
      expect(updated.warnings).toContain(
        `already_exists:${expectedSettingsPath}`,
      );
      expect(updated.warnings).toContain("updated:id_prefix:next-");
      expect(
        updated.warnings.filter((warning) =>
          warning.startsWith("already_exists:"),
        ),
      ).toHaveLength(PM_REQUIRED_SUBDIRS.length + 1);

      const unchanged = await runInit("next", { path: tempRoot });
      expect(unchanged.warnings).toContain(
        `already_exists:${expectedSettingsPath}`,
      );
      expect(unchanged.warnings).not.toContain("updated:id_prefix:next-");

      const persisted = await readSettings(tempRoot);
      expect(persisted.id_prefix).toBe("next-");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("persists explicit skip state and supports idempotent explicit guidance add", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-agent-guidance-"),
    );
    try {
      const skipped = await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true, agentGuidance: "skip" },
      );
      expect(skipped.agent_guidance).toMatchObject({
        mode: "skip",
        present: false,
        skipped: true,
        declined: true,
        prompt_completed: true,
      });
      expect(skipped.warnings).toContain("agent_guidance:explicit_skip");

      const added = await runInit(
        "pm",
        { path: tempRoot },
        { agentGuidance: "add" },
      );
      const guidancePath = path.join(tempRoot, "AGENTS.md");
      const firstGuidance = await readFile(guidancePath, "utf8");
      expect(added.agent_guidance).toMatchObject({
        mode: "add",
        present: true,
        applied: true,
        declined: false,
        prompt_completed: true,
      });
      expect(firstGuidance).toContain(
        "<!-- pm-cli:agent-guidance:start:v1 -->",
      );
      expect(firstGuidance).toContain("`pm context --for orient`");
      expect(firstGuidance).not.toContain("--for orient --limit");
      expect(firstGuidance).not.toContain("pm context --limit 10");
      expect(firstGuidance).toContain("Author identity is automatic");

      const readded = await runInit(
        "pm",
        { path: tempRoot },
        { agentGuidance: "add" },
      );
      const secondGuidance = await readFile(guidancePath, "utf8");
      expect(readded.agent_guidance.applied).toBe(false);
      expect(secondGuidance).toBe(firstGuidance);

      const status = await runInit(
        "pm",
        { path: tempRoot },
        { agentGuidance: "status" },
      );
      expect(status.agent_guidance).toMatchObject({
        mode: "status",
        present: true,
      });
      expect(status.warnings).not.toContain("agent_guidance:missing");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("reports guidance status, prior decline skip, and existing CLAUDE guidance", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-agent-guidance-status-"),
    );
    try {
      const statusMissing = await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true, agentGuidance: "status" },
      );
      expect(statusMissing.agent_guidance).toMatchObject({
        mode: "status",
        present: false,
      });
      expect(statusMissing.warnings).toContain("agent_guidance:missing");
      expect(statusMissing.next_steps).toContain(
        `Add workflow guidance later: ${renderPmCommand(["--pm-path", tempRoot, "init", "--agent-guidance", "add"])}`,
      );

      const skipped = await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true, agentGuidance: "skip" },
      );
      const declinedAt = skipped.settings.agent_guidance.declined_at;
      expect(declinedAt).not.toBe("");

      const skippedAgain = await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true },
      );
      expect(skippedAgain.agent_guidance).toMatchObject({
        mode: "ask",
        skipped: true,
        declined: true,
        prompt_completed: true,
      });
      expect(skippedAgain.settings.agent_guidance.declined_at).toBe(declinedAt);
      expect(skippedAgain.warnings).toContain(
        "agent_guidance:skipped_declined",
      );

      await writeFile(
        path.join(tempRoot, "CLAUDE.md"),
        [
          "pm init",
          "pm context",
          "pm search",
          "pm create",
          "pm claim",
          "pm files",
          "pm docs",
          "pm test --run",
          "pm close",
          "pm release",
          "pm_author",
          "",
        ].join("\n"),
        "utf8",
      );
      const detected = await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true },
      );
      expect(detected.agent_guidance).toMatchObject({
        present: true,
        declined: false,
        prompt_completed: true,
      });
      expect(detected.agent_guidance.files_with_guidance).toEqual([
        "CLAUDE.md",
      ]);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("appends guidance to existing AGENTS files and preserves CRLF endings", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-agent-guidance-replace-"),
    );
    try {
      const guidancePath = path.join(tempRoot, "AGENTS.md");
      await writeFile(
        guidancePath,
        ["# Existing", "Project notes", ""].join("\r\n"),
        "utf8",
      );
      const hooks: ExtensionHookRegistry = {
        beforeCommand: [],
        afterCommand: [],
        onWrite: [
          {
            layer: "project",
            name: "guidance-write-trace",
            run: () => "guidance hook warning",
          },
        ],
        onRead: [],
        onIndex: [],
      };
      setActiveExtensionHooks(hooks);

      const result = await runInit(
        "pm",
        { path: path.join(tempRoot, ".agents", "pm") },
        { defaults: true, agentGuidance: "add" },
      );
      const guidance = await readFile(guidancePath, "utf8");
      expect(result.agent_guidance).toMatchObject({
        present: true,
        applied: true,
      });
      expect(guidance).toContain("<!-- pm-cli:agent-guidance:start:v1 -->\r\n");
      expect(guidance).toContain(
        "Author identity is automatic for supported agent harnesses",
      );
      expect(guidance).toContain("# Existing\r\n");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("validates init option values before writing tracker settings", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-invalid-options-"),
    );
    try {
      await expect(
        runInit(
          "pm",
          { path: path.join(tempRoot, "preset") },
          { preset: "   " },
        ),
      ).rejects.toMatchObject<PmCliError>({
        message: expect.stringContaining("--preset must not be empty"),
      });
      await expect(
        runInit(
          "pm",
          { path: path.join(tempRoot, "preset-bad") },
          { preset: "heavy" },
        ),
      ).rejects.toMatchObject<PmCliError>({
        message: expect.stringContaining("Invalid --preset value"),
      });
      await expect(
        runInit(
          "pm",
          { path: path.join(tempRoot, "type") },
          { typePreset: "   " },
        ),
      ).rejects.toMatchObject<PmCliError>({
        message: expect.stringContaining("--type-preset must not be empty"),
      });
      await expect(
        runInit(
          "pm",
          { path: path.join(tempRoot, "type-bad") },
          { typePreset: "sales" },
        ),
      ).rejects.toMatchObject<PmCliError>({
        message: expect.stringContaining("Invalid --type-preset value"),
      });
      await expect(
        runInit(
          "pm",
          { path: path.join(tempRoot, "author") },
          { author: "   " },
        ),
      ).rejects.toMatchObject<PmCliError>({
        message: expect.stringContaining("--author must not be empty"),
      });
      await expect(
        runInit(
          "pm",
          { path: path.join(tempRoot, "guidance") },
          { agentGuidance: "   " },
        ),
      ).rejects.toMatchObject<PmCliError>({
        message: expect.stringContaining("--agent-guidance must not be empty"),
      });
      await expect(
        runInit(
          "pm",
          { path: path.join(tempRoot, "guidance-bad") },
          { agentGuidance: "maybe" },
        ),
      ).rejects.toMatchObject<PmCliError>({
        message: expect.stringContaining("Invalid --agent-guidance value"),
      });
      for (const directory of [
        "preset",
        "preset-bad",
        "type",
        "type-bad",
        "author",
        "guidance",
        "guidance-bad",
      ]) {
        await expect(
          stat(path.join(tempRoot, directory)),
        ).rejects.toMatchObject({
          code: "ENOENT",
        });
      }
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("writes agent guidance to the explicitly resolved workspace", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-explicit-workspace-"),
    );
    const workspace = path.join(tempRoot, "workspace");
    try {
      const result = await runInit(
        undefined,
        {},
        {
          workspace,
          defaults: true,
          agentGuidance: "add",
        },
      );
      expect(result.target.workspace_root).toBe(workspace);
      expect(
        await readFile(path.join(workspace, "AGENTS.md"), "utf8"),
      ).toContain("pm Workflow (Agent Quickstart)");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("applies governance presets through init options for new and existing trackers", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-governance-preset-"),
    );
    try {
      const strictInit = await runInit(
        "pm",
        { path: tempRoot },
        { preset: "strict" },
      );
      expect(strictInit.governance_preset).toBe("strict");
      expect(strictInit.wizard_used).toBe(false);
      expect(strictInit.settings.governance).toMatchObject({
        preset: "strict",
        ownership_enforcement: "strict",
        create_mode_default: "strict",
        close_validation_default: "strict",
      });

      await expect(
        runInit("pm", { path: tempRoot }, { preset: "minimal" }),
      ).rejects.toMatchObject<PmCliError>({
        context: expect.objectContaining({
          code: "init_existing_settings_requires_force",
          required: "--force for governance_preset",
        }),
      });

      const minimalInit = await runInit(
        "pm",
        { path: tempRoot },
        { preset: "minimal", force: true },
      );
      expect(minimalInit.governance_preset).toBe("minimal");
      expect(minimalInit.warnings).toContain(
        "updated:governance_preset:minimal",
      );
      expect(minimalInit.settings.governance).toMatchObject({
        preset: "minimal",
        ownership_enforcement: "none",
        create_mode_default: "progressive",
        close_validation_default: "off",
      });
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("can install bundled first-party packages during initialization", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-with-packages-"),
    );
    try {
      const result = await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true, author: "init-agent", withPackages: true },
      );

      expect(result.ok).toBe(true);
      expect(result.installed_packages).toMatchObject({
        installed_all: true,
      });
      expect(result.installed_packages?.installed_count).toBeGreaterThanOrEqual(
        8,
      );
      expect(
        result.installed_packages?.packages.map((entry) => entry.alias),
      ).toEqual(expect.arrayContaining(["calendar", "templates"]));

      const persisted = await readSettings(tempRoot);
      expect(persisted.author_default).toBe("init-agent");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  }, 90_000);

  it("fails init --with-packages when bundled installs report unsuccessful entries", async () => {
    vi.resetModules();
    const runExtensionMock = vi.fn(async () => ({
      action: "extension",
      status: "ok",
      scope: "project",
      details: {
        installed_all: false,
        installed_count: 1,
        packages: [{ alias: "calendar", ok: false }],
      },
      warnings: [],
    }));
    vi.doMock("../../../../src/sdk/extension.js", async () => {
      const actual = await vi.importActual<typeof ExtensionModule>(
        "../../../../src/sdk/extension.js",
      );
      return {
        ...actual,
        runExtension: runExtensionMock,
      };
    });

    try {
      const initModule = await vi.importActual<typeof InitModule>(
        "../../../../src/cli/commands/workspace/init.js",
      );
      const tempRoot = await mkdtemp(
        path.join(os.tmpdir(), "pm-init-with-packages-fail-"),
      );
      try {
        await expect(
          initModule.runInit(
            "pm",
            { path: tempRoot },
            { defaults: true, withPackages: true, agentGuidance: "skip" },
          ),
        ).rejects.toMatchObject({
          exitCode: EXIT_CODE.GENERIC_FAILURE,
          message: expect.stringContaining(
            "pm init --with-packages did not install all bundled packages successfully: calendar",
          ),
        });
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }

      runExtensionMock.mockResolvedValue({
        action: "extension",
        status: "ok",
        scope: "project",
        details: { installed_all: false, installed_count: 0, packages: [] },
        warnings: [],
      });
      const emptyFailureRoot = await mkdtemp(
        path.join(os.tmpdir(), "pm-init-with-packages-empty-fail-"),
      );
      try {
        await expect(
          initModule.runInit(
            "pm",
            { path: emptyFailureRoot },
            { defaults: true, withPackages: true, agentGuidance: "skip" },
          ),
        ).rejects.toMatchObject({
          exitCode: EXIT_CODE.GENERIC_FAILURE,
          message: expect.stringMatching(/successfully\.$/),
        });
      } finally {
        await rm(emptyFailureRoot, { recursive: true, force: true });
      }
    } finally {
      vi.doUnmock("../../../../src/sdk/extension.js");
      vi.resetModules();
    }
  });

  it("dispatches onWrite hooks for init directory ensure operations", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-init-hooks-"));
    try {
      const trace: string[] = [];
      const hooks: ExtensionHookRegistry = {
        beforeCommand: [],
        afterCommand: [],
        onWrite: [
          {
            layer: "project",
            name: "init-write-trace",
            run: (context) => {
              trace.push(`${context.op}:${context.path}`);
            },
          },
          {
            layer: "project",
            name: "init-write-boom",
            run: () => {
              throw new Error("boom");
            },
          },
        ],
        onRead: [],
        onIndex: [],
      };
      setActiveExtensionHooks(hooks);

      const result = await runInit("pm", { path: tempRoot });
      const expectedTargets = PM_REQUIRED_SUBDIRS.map((subdir) =>
        subdir ? path.join(tempRoot, subdir) : tempRoot,
      );
      const settingsPath = path.join(tempRoot, "settings.json");
      const workspaceHistoryLockPath = path.join(
        tempRoot,
        "locks",
        "workspace-history.lock",
      );
      const expectedSchemaFiles = [
        path.join(tempRoot, "schema", "types.json"),
        path.join(tempRoot, "schema", "statuses.json"),
        path.join(tempRoot, "schema", "fields.json"),
        path.join(tempRoot, "schema", "workflows.json"),
      ];

      expect(trace).toEqual([
        ...expectedTargets.map((target) => `init:ensure_dir:${target}`),
        `lock:create:${workspaceHistoryLockPath}`,
        `lock:release:${workspaceHistoryLockPath}`,
        `settings:write:${settingsPath}`,
        ...expectedSchemaFiles.map(
          (target) => `init:runtime_schema_file:${target}`,
        ),
      ]);
      expect(result.warnings).toContain(`already_exists:${tempRoot}`);
      expect(
        result.warnings.filter(
          (warning) =>
            warning === "extension_hook_failed:project:init-write-boom:onWrite",
        ),
      ).toHaveLength(PM_REQUIRED_SUBDIRS.length + 4);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("covers the init wizard choices through a mocked readline prompt", async () => {
    const writes: string[] = [];
    const close = vi.fn();
    const question = vi
      .fn()
      .mockResolvedValueOnce(" Ticket ")
      .mockResolvedValueOnce("strict")
      .mockResolvedValueOnce("n");
    initInternals.setInitReadlineFactoryForTests(
      () =>
        ({
          question,
          close,
        }) as unknown as ReturnType<typeof readline.createInterface>,
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: string | Uint8Array) => {
        writes.push(String(chunk));
        return true;
      });

    try {
      const choices = await initInternals.runInitWizard("pm-", true);

      expect(choices).toEqual({
        prefix: "ticket-",
        preset: "strict",
        telemetry_enabled: false,
      });
      expect(question).toHaveBeenCalledWith("Item ID prefix [pm-]: ");
      expect(question).toHaveBeenCalledWith(
        "Governance preset [minimal/default/strict] (default: minimal): ",
      );
      expect(question).toHaveBeenCalledWith(
        "Enable telemetry for this CLI install? [Y/n] ",
      );
      expect(writes.join("")).toContain("pm init setup wizard");
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      writeSpy.mockRestore();
    }
  });

  it("defaults an unrecognized governance preset answer to minimal instead of aborting the wizard", async () => {
    const writes: string[] = [];
    const close = vi.fn();
    const question = vi
      .fn()
      .mockResolvedValueOnce("pm-")
      .mockResolvedValueOnce("totally-bogus-preset")
      .mockResolvedValueOnce("y");
    initInternals.setInitReadlineFactoryForTests(
      () =>
        ({
          question,
          close,
        }) as unknown as ReturnType<typeof readline.createInterface>,
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: string | Uint8Array) => {
        writes.push(String(chunk));
        return true;
      });

    try {
      const choices = await initInternals.runInitWizard("pm-", true);
      expect(choices.preset).toBe("minimal");
      expect(writes.join("")).toContain(
        'Unrecognized governance preset "totally-bogus-preset"; using minimal.',
      );
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      writeSpy.mockRestore();
      initInternals.setInitReadlineFactoryForTests(undefined);
    }
  });

  it("falls back to wizard defaults on blank answers and restores readline fallback factory", async () => {
    const close = vi.fn();
    const question = vi
      .fn()
      .mockResolvedValueOnce("   ")
      .mockResolvedValueOnce("   ")
      .mockResolvedValueOnce("   ");
    initInternals.setInitReadlineFactoryForTests(
      () =>
        ({
          question,
          close,
        }) as unknown as ReturnType<typeof readline.createInterface>,
    );
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);

    try {
      const choices = await initInternals.runInitWizard("pm-", false);
      expect(choices).toEqual({
        prefix: "pm-",
        preset: "minimal",
        telemetry_enabled: false,
      });
      expect(question).toHaveBeenCalledWith(
        "Enable telemetry for this CLI install? [y/N] ",
      );
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      writeSpy.mockRestore();
      initInternals.setInitReadlineFactoryForTests(undefined);
    }
  });

  it("uses the default readline factory when no test factory is configured", async () => {
    vi.resetModules();
    const close = vi.fn();
    const question = vi
      .fn()
      .mockResolvedValueOnce("pm-")
      .mockResolvedValueOnce("minimal")
      .mockResolvedValueOnce("y")
      .mockResolvedValueOnce("pm-")
      .mockResolvedValueOnce("minimal")
      .mockResolvedValueOnce("y");
    const createInterfaceMock = vi.fn(() => ({
      question,
      close,
    }));
    vi.doMock("node:readline/promises", () => ({
      default: {
        createInterface: createInterfaceMock,
      },
    }));
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);

    try {
      const mockedInitModule = await vi.importActual<typeof InitModule>(
        "../../../../src/cli/commands/workspace/init.js",
      );
      const firstChoices = await mockedInitModule._testOnly.runInitWizard(
        "pm-",
        true,
      );
      expect(firstChoices).toEqual({
        prefix: "pm-",
        preset: "minimal",
        telemetry_enabled: true,
      });
      mockedInitModule._testOnly.setInitReadlineFactoryForTests(undefined);
      const secondChoices = await mockedInitModule._testOnly.runInitWizard(
        "pm-",
        true,
      );
      expect(secondChoices).toEqual({
        prefix: "pm-",
        preset: "minimal",
        telemetry_enabled: true,
      });
      expect(createInterfaceMock).toHaveBeenCalledTimes(2);
      expect(close).toHaveBeenCalledTimes(2);
    } finally {
      writeSpy.mockRestore();
      vi.doUnmock("node:readline/promises");
      vi.resetModules();
    }
  });

  it("uses default agent-guidance readline fallback and no-op write path", async () => {
    vi.resetModules();
    const close = vi.fn();
    const question = vi
      .fn()
      .mockResolvedValueOnce("no")
      .mockResolvedValueOnce("yes");
    const createInterfaceMock = vi.fn(() => ({
      question,
      close,
    }));
    vi.doMock("node:readline/promises", () => ({
      default: {
        createInterface: createInterfaceMock,
      },
    }));
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-guidance-default-factory-"),
    );

    try {
      const mockedGuidanceModule = await vi.importActual<typeof GuidanceModule>(
        "../../../../src/sdk/init-agent-guidance.js",
      );
      const declinedPrompt =
        await mockedGuidanceModule._testOnly.promptForGuidanceWrite(
          "AGENTS.md",
        );
      expect(declinedPrompt).toBe(false);
      mockedGuidanceModule._testOnly.setAgentGuidanceReadlineFactoryForTests(
        undefined,
      );
      const acceptedPrompt =
        await mockedGuidanceModule._testOnly.promptForGuidanceWrite(
          "AGENTS.md",
        );
      expect(acceptedPrompt).toBe(true);
      expect(createInterfaceMock).toHaveBeenCalledTimes(2);
      expect(close).toHaveBeenCalledTimes(2);

      const guidancePath = path.join(tempRoot, "AGENTS.md");
      const normalizedGuidance =
        mockedGuidanceModule._testOnly.upsertAgentGuidanceBlock(
          "# Existing header",
        ).next_content;
      await writeFile(guidancePath, normalizedGuidance, "utf8");
      const noChangeWrite =
        await mockedGuidanceModule._testOnly.writeGuidanceFile(guidancePath);
      expect(noChangeWrite).toEqual({ changed: false, warnings: [] });
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
      writeSpy.mockRestore();
      vi.doUnmock("node:readline/promises");
      vi.resetModules();
    }
  });

  it("uses the init wizard when running interactively without defaults", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-interactive-wizard-"),
    );
    const close = vi.fn();
    const question = vi
      .fn()
      .mockResolvedValueOnce(" Ticket ")
      .mockResolvedValueOnce("strict")
      .mockResolvedValueOnce("n");
    initInternals.setInitReadlineFactoryForTests(
      () =>
        ({
          question,
          close,
        }) as unknown as ReturnType<typeof readline.createInterface>,
    );
    Object.defineProperty(process.stdin, "isTTY", {
      configurable: true,
      value: true,
    });
    Object.defineProperty(process.stdout, "isTTY", {
      configurable: true,
      value: true,
    });
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const globalRoot = path.join(tempRoot, ".pm-cli-global");
    vi.stubEnv("PM_GLOBAL_PATH", globalRoot);
    vi.stubEnv("PM_TELEMETRY_SEND_TEST_EVENTS", "1");
    vi.stubEnv("DO_NOT_TRACK", "");

    try {
      const result = await runInit(
        "pm",
        { path: tempRoot },
        { agentGuidance: "skip" },
      );

      expect(result.wizard_used).toBe(true);
      expect(result.settings.id_prefix).toBe("ticket-");
      expect(result.governance_preset).toBe("strict");
      expect(result.settings.telemetry.enabled).toBe(false);
      expect(result.settings.telemetry.first_run_prompt_completed).toBe(true);
      expect(close).toHaveBeenCalledTimes(1);
      // GH-1660: the decline is recorded where the telemetry runtime reads consent,
      // and the project file carries no telemetry block that nothing would read.
      const globalSettings = await readSettings(globalRoot);
      expect(globalSettings.telemetry.enabled).toBe(false);
      expect(globalSettings.telemetry.first_run_prompt_completed).toBe(true);
      const projectFile = JSON.parse(await readFile(path.join(tempRoot, "settings.json"), "utf8")) as Record<string, unknown>;
      expect(projectFile).not.toHaveProperty("telemetry");
      expect(projectFile.id_prefix).toBe("ticket-");
      // A later project write keeps the stored shape.
      const reread = await readSettings(tempRoot);
      reread.testing.record_results_to_items = true;
      await writeSettings(tempRoot, reread);
      const rewritten = JSON.parse(await readFile(path.join(tempRoot, "settings.json"), "utf8")) as Record<string, unknown>;
      expect(rewritten).not.toHaveProperty("telemetry");
      expect(rewritten.testing).toMatchObject({ record_results_to_items: true });
    } finally {
      vi.unstubAllEnvs();
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("keeps the telemetry block when init targets the global profile itself (GH-1660)", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-init-global-wizard-"));
    const question = vi.fn().mockResolvedValueOnce("pm-").mockResolvedValueOnce("minimal").mockResolvedValueOnce("n");
    initInternals.setInitReadlineFactoryForTests(
      () => ({ question, close: vi.fn() }) as unknown as ReturnType<typeof readline.createInterface>,
    );
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.stubEnv("PM_GLOBAL_PATH", tempRoot);
    vi.stubEnv("PM_TELEMETRY_SEND_TEST_EVENTS", "1");
    vi.stubEnv("DO_NOT_TRACK", "");
    try {
      await runInit("pm", { path: tempRoot }, { agentGuidance: "skip" });
      const stored = JSON.parse(await readFile(path.join(tempRoot, "settings.json"), "utf8")) as { telemetry?: { enabled?: boolean } };
      expect(stored.telemetry?.enabled).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("keeps the global telemetry block when init reaches the global profile through an alias (GH-1660)", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-init-alias-global-"));
    const globalRoot = path.join(tempRoot, "global");
    const alias = path.join(tempRoot, "alias");
    await mkdir(globalRoot, { recursive: true });
    await symlink(globalRoot, alias, "junction");
    const question = vi.fn().mockResolvedValueOnce("pm-").mockResolvedValueOnce("minimal").mockResolvedValueOnce("n");
    initInternals.setInitReadlineFactoryForTests(
      () => ({ question, close: vi.fn() }) as unknown as ReturnType<typeof readline.createInterface>,
    );
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.stubEnv("PM_GLOBAL_PATH", globalRoot);
    vi.stubEnv("PM_TELEMETRY_SEND_TEST_EVENTS", "1");
    vi.stubEnv("DO_NOT_TRACK", "");
    try {
      await runInit("pm", { path: alias }, { agentGuidance: "skip" });
      const stored = JSON.parse(await readFile(path.join(globalRoot, "settings.json"), "utf8")) as { telemetry?: Record<string, unknown> };
      expect(stored.telemetry).toMatchObject({ enabled: false, first_run_prompt_completed: true });
    } finally {
      vi.unstubAllEnvs();
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("skips the wizard telemetry question under an environment opt-out without recording consent (GH-1660)", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-init-env-optout-"));
    const globalRoot = path.join(tempRoot, ".pm-cli-global");
    const question = vi.fn().mockResolvedValueOnce("pm-").mockResolvedValueOnce("minimal").mockResolvedValue("y");
    initInternals.setInitReadlineFactoryForTests(
      () => ({ question, close: vi.fn() }) as unknown as ReturnType<typeof readline.createInterface>,
    );
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.stubEnv("PM_GLOBAL_PATH", globalRoot);
    vi.stubEnv("DO_NOT_TRACK", "1");
    try {
      await runInit("pm", { path: path.join(tempRoot, "project") }, { agentGuidance: "skip" });
      expect(question).toHaveBeenCalledTimes(2);
      await expect(readFile(path.join(globalRoot, "settings.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      vi.unstubAllEnvs();
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("never asks again or overrides a recorded global telemetry choice or an environment opt-out (GH-1660)", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-init-decided-consent-"));
    const globalRoot = path.join(tempRoot, ".pm-cli-global");
    const declined = structuredClone(SETTINGS_DEFAULTS);
    declined.telemetry.enabled = false;
    declined.telemetry.first_run_prompt_completed = true;
    await writeSettings(globalRoot, declined);
    const question = vi.fn().mockResolvedValueOnce("pm-").mockResolvedValueOnce("minimal").mockResolvedValue("y");
    initInternals.setInitReadlineFactoryForTests(
      () => ({ question, close: vi.fn() }) as unknown as ReturnType<typeof readline.createInterface>,
    );
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    const writes: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => { writes.push(String(chunk)); return true; });
    vi.stubEnv("PM_GLOBAL_PATH", globalRoot);
    vi.stubEnv("PM_TELEMETRY_SEND_TEST_EVENTS", "1");
    vi.stubEnv("DO_NOT_TRACK", "");
    try {
      await runInit("pm", { path: path.join(tempRoot, "project") }, { agentGuidance: "skip" });
      expect(question).toHaveBeenCalledTimes(2);
      expect(writes.join("")).toContain("2/2 Governance preset");
      expect((await readSettings(globalRoot)).telemetry.enabled).toBe(false);
      // An environment opt-out also skips the question.
      vi.stubEnv("DO_NOT_TRACK", "1");
      question.mockClear();
      expect((await initInternals.runInitWizard("pm-", undefined)).telemetry_enabled).toBeUndefined();
      expect(question).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllEnvs();
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("keeps a telemetry choice another process records while the wizard prompt is open (GH-1660)", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-init-concurrent-consent-"));
    const globalRoot = path.join(tempRoot, ".pm-cli-global");
    await writeSettings(globalRoot, structuredClone(SETTINGS_DEFAULTS));
    const question = vi.fn().mockResolvedValueOnce("pm-").mockResolvedValueOnce("minimal").mockImplementationOnce(async () => {
      // Another process opts out while the telemetry question is open.
      const declined = await readSettings(globalRoot);
      declined.telemetry.enabled = false;
      declined.telemetry.first_run_prompt_completed = true;
      await writeSettings(globalRoot, declined);
      return "y";
    });
    initInternals.setInitReadlineFactoryForTests(
      () => ({ question, close: vi.fn() }) as unknown as ReturnType<typeof readline.createInterface>,
    );
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.stubEnv("PM_GLOBAL_PATH", globalRoot);
    vi.stubEnv("PM_TELEMETRY_SEND_TEST_EVENTS", "1");
    vi.stubEnv("DO_NOT_TRACK", "");
    try {
      const result = await runInit("pm", { path: path.join(tempRoot, "project") }, { agentGuidance: "skip" });
      expect(question).toHaveBeenCalledTimes(3);
      expect((await readSettings(globalRoot)).telemetry.enabled).toBe(false);
      expect(result.warnings).toContain("telemetry_consent_kept:recorded_while_prompting");
      // The result reports the consent the runtime reads, not the wizard's stale answer.
      expect(result.settings.telemetry.enabled).toBe(false);
      expect(summarizeInitResult(result, true).telemetry).toMatch(/^disabled /u);
    } finally {
      vi.unstubAllEnvs();
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("records nothing when the global profile becomes unreadable while the wizard prompt is open (GH-1660)", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-init-unreadable-during-prompt-"));
    const globalRoot = path.join(tempRoot, ".pm-cli-global");
    await writeSettings(globalRoot, structuredClone(SETTINGS_DEFAULTS));
    const question = vi.fn().mockResolvedValueOnce("pm-").mockResolvedValueOnce("minimal").mockImplementationOnce(async () => {
      await writeFile(path.join(globalRoot, "settings.json"), "{not json\n", "utf8");
      return "y";
    });
    initInternals.setInitReadlineFactoryForTests(
      () => ({ question, close: vi.fn() }) as unknown as ReturnType<typeof readline.createInterface>,
    );
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.stubEnv("PM_GLOBAL_PATH", globalRoot);
    vi.stubEnv("PM_TELEMETRY_SEND_TEST_EVENTS", "1");
    vi.stubEnv("DO_NOT_TRACK", "");
    try {
      const result = await runInit("pm", { path: path.join(tempRoot, "project") }, { agentGuidance: "skip" });
      expect(result.warnings).toContain("telemetry_consent_not_recorded:global_settings_unreadable");
      expect(await readFile(path.join(globalRoot, "settings.json"), "utf8")).toBe("{not json\n");
    } finally {
      vi.unstubAllEnvs();
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("does not ask for telemetry consent when the global profile cannot record it (GH-1660)", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-init-unreadable-global-"));
    const globalRoot = path.join(tempRoot, ".pm-cli-global");
    await mkdir(globalRoot, { recursive: true });
    await writeFile(path.join(globalRoot, "settings.json"), "{not json\n", "utf8");
    const question = vi.fn().mockResolvedValueOnce("pm-").mockResolvedValueOnce("minimal").mockResolvedValue("y");
    initInternals.setInitReadlineFactoryForTests(
      () => ({ question, close: vi.fn() }) as unknown as ReturnType<typeof readline.createInterface>,
    );
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.stubEnv("PM_GLOBAL_PATH", globalRoot);
    vi.stubEnv("PM_TELEMETRY_SEND_TEST_EVENTS", "1");
    vi.stubEnv("DO_NOT_TRACK", "");
    try {
      await runInit("pm", { path: path.join(tempRoot, "project") }, { agentGuidance: "skip" });
      expect(question).toHaveBeenCalledTimes(2);
      expect(await readFile(path.join(globalRoot, "settings.json"), "utf8")).toBe("{not json\n");
    } finally {
      vi.unstubAllEnvs();
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("reports the global telemetry consent for a non-interactive init, not the project default (GH-1660)", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-init-reported-consent-"));
    const globalRoot = path.join(tempRoot, ".pm-cli-global");
    const declined = structuredClone(SETTINGS_DEFAULTS);
    declined.telemetry.enabled = false;
    declined.telemetry.first_run_prompt_completed = true;
    declined.telemetry.endpoint = "https://user:s3cret@collector.example/v1/events";
    declined.telemetry.installation_id = "inst-1234";
    await writeSettings(globalRoot, declined);
    vi.stubEnv("PM_GLOBAL_PATH", globalRoot);
    try {
      const result = await runInit("pm", { path: path.join(tempRoot, "project") }, { defaults: true, agentGuidance: "skip" });
      expect(result.settings.telemetry.enabled).toBe(false);
      expect(summarizeInitResult(result).telemetry.enabled).toBe(false);
      // Only consent is taken from the global profile: its endpoint credentials and installation id never appear.
      expect(JSON.stringify(result)).not.toMatch(/s3cret|inst-1234/u);
      const projectFile = JSON.parse(await readFile(path.join(tempRoot, "project", "settings.json"), "utf8")) as Record<string, unknown>;
      expect(projectFile).not.toHaveProperty("telemetry");
    } finally {
      vi.unstubAllEnvs();
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("prompts for missing agent guidance interactively and records accept/decline state", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-guidance-interactive-"),
    );
    try {
      await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true, agentGuidance: "status" },
      );
      const acceptedSettings = await readSettings(tempRoot);
      const acceptClose = vi.fn();
      const acceptQuestion = vi.fn().mockResolvedValue("yes");
      initGuidanceInternals.setAgentGuidanceReadlineFactoryForTests(
        () =>
          ({
            question: acceptQuestion,
            close: acceptClose,
          }) as unknown as ReturnType<typeof readline.createInterface>,
      );
      const writeSpy = vi
        .spyOn(process.stdout, "write")
        .mockImplementation(() => true);

      const accepted = await runInitAgentGuidance({
        pm_root: tempRoot,
        cwd: path.dirname(tempRoot),
        mode: "ask",
        interactive: true,
        settings: acceptedSettings,
      });

      expect(accepted.summary).toMatchObject({
        prompted: true,
        applied: true,
        present: true,
        declined: false,
        prompt_completed: true,
      });
      expect(accepted.warnings).toContain("agent_guidance:added:AGENTS.md");
      expect(acceptQuestion).toHaveBeenCalledWith(
        "Add a compact pm workflow section to AGENTS.md? [Y/n] ",
      );
      expect(acceptClose).toHaveBeenCalledTimes(1);

      const declinedRoot = await mkdtemp(
        path.join(os.tmpdir(), "pm-init-guidance-decline-"),
      );
      await runInit(
        "pm",
        { path: declinedRoot },
        { defaults: true, agentGuidance: "status" },
      );
      const declinedSettings = await readSettings(declinedRoot);
      const declineQuestion = vi.fn().mockResolvedValue("no");
      initGuidanceInternals.setAgentGuidanceReadlineFactoryForTests(
        () =>
          ({
            question: declineQuestion,
            close: vi.fn(),
          }) as unknown as ReturnType<typeof readline.createInterface>,
      );

      const declined = await runInitAgentGuidance({
        pm_root: declinedRoot,
        cwd: path.dirname(declinedRoot),
        mode: "ask",
        interactive: true,
        settings: declinedSettings,
      });

      expect(declined.summary).toMatchObject({
        prompted: true,
        applied: false,
        skipped: true,
        declined: true,
        prompt_completed: true,
      });
      expect(declined.warnings).toContain("agent_guidance:declined");
      expect(declined.next_steps).toContain(
        "Add workflow guidance later: pm init --agent-guidance add",
      );
      await rm(declinedRoot, { recursive: true, force: true });
      writeSpy.mockRestore();
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("deduplicates guidance next steps that already exist in init output", async () => {
    vi.resetModules();
    const runInitAgentGuidanceMock = vi.fn(async () => ({
      summary: {
        mode: "status" as const,
        present: false,
        prompted: false,
        applied: false,
        skipped: false,
        declined: false,
        prompt_completed: false,
        template_version: 1,
        target_file: "AGENTS.md",
        checked_files: ["AGENTS.md", "CLAUDE.md"],
        files_with_guidance: [],
        missing_files: ["AGENTS.md", "CLAUDE.md"],
      },
      warnings: [],
      next_steps: [
        "Set PM_AUTHOR=<your-agent-id> so mutations attribute to the right caller.",
      ],
      settings_changed: false,
    }));

    vi.doMock("../../../../src/sdk/init-agent-guidance.js", async () => {
      const actual = await vi.importActual<typeof GuidanceModule>(
        "../../../../src/sdk/init-agent-guidance.js",
      );
      return {
        ...actual,
        runInitAgentGuidance: runInitAgentGuidanceMock,
      };
    });

    try {
      const initModule = await vi.importActual<typeof InitModule>(
        "../../../../src/cli/commands/workspace/init.js",
      );
      const tempRoot = await mkdtemp(
        path.join(os.tmpdir(), "pm-init-next-step-dedupe-"),
      );
      try {
        const result = await initModule.runInit(
          "pm",
          { path: tempRoot },
          { defaults: true, agentGuidance: "status" },
        );
        expect(
          result.next_steps.filter(
            (step) =>
              step ===
              "Supported agent harnesses are attributed automatically; use --author or PM_AUTHOR only when an explicit identity override is required.",
          ),
        ).toHaveLength(1);
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    } finally {
      vi.doUnmock("../../../../src/sdk/init-agent-guidance.js");
      vi.resetModules();
    }
  });

  it("keeps agent guidance unchanged when add mode runs on an already-upserted file", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-guidance-noop-"),
    );
    try {
      await runInit(
        "pm",
        { path: tempRoot },
        { defaults: true, agentGuidance: "status" },
      );
      const settings = await readSettings(tempRoot);

      const firstAdd = await runInitAgentGuidance({
        pm_root: tempRoot,
        cwd: path.dirname(tempRoot),
        mode: "add",
        interactive: false,
        settings,
      });
      expect(firstAdd.summary.applied).toBe(true);

      const secondAdd = await runInitAgentGuidance({
        pm_root: tempRoot,
        cwd: path.dirname(tempRoot),
        mode: "add",
        interactive: false,
        settings,
      });
      expect(secondAdd.summary.applied).toBe(false);
      expect(secondAdd.summary.present).toBe(true);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("installs fresh Git merge safety by default, supports opt-out, and keeps status reporting read-only", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-init-merge-"));
    try {
      const workspace = path.join(tempRoot, "workspace");
      const pmRoot = path.join(workspace, ".agents", "pm");
      await mkdir(workspace, { recursive: true });
      execFileSync("git", ["init", "--quiet"], { cwd: workspace });

      const initialized = await runInit(
        undefined,
        { path: pmRoot },
        { defaults: true, agentGuidance: "skip" },
      );
      const mergeFenceWarning = initialized.warnings.find((warning) =>
        warning.startsWith("updated:merge_fence:"),
      );
      expect(mergeFenceWarning).toBeDefined();
      expect(
        await realpath(
          mergeFenceWarning?.slice("updated:merge_fence:".length) ?? "",
        ),
      ).toBe(await realpath(path.join(workspace, ".gitattributes")));
      expect(
        await readFile(path.join(workspace, ".gitattributes"), "utf8"),
      ).toContain(PM_GITATTRIBUTES_V2_START);
      const historyDriver = execFileSync(
        "git",
        ["config", "--local", "--get", "merge.pm-history.driver"],
        { cwd: workspace, encoding: "utf8" },
      );
      const configuredRuntime = /^'([^']+)' /.exec(historyDriver)?.[1];
      expect(configuredRuntime).toBeDefined();
      expect(await realpath(configuredRuntime ?? "")).toBe(
        await realpath(process.execPath),
      );
      expect(historyDriver).toContain(
        `'${path.join(process.cwd(), "dist", "cli.js")}' merge driver history`,
      );

      const gitignorePath = path.join(workspace, ".gitignore");
      await writeFile(gitignorePath, "sentinel\n", "utf8");
      await runInit(
        undefined,
        { path: pmRoot },
        { defaults: true, agentGuidance: "status" },
      );
      expect(await readFile(gitignorePath, "utf8")).toBe("sentinel\n");

      const optedOutWorkspace = path.join(tempRoot, "opted-out");
      const optedOutPmRoot = path.join(optedOutWorkspace, ".agents", "pm");
      await mkdir(optedOutWorkspace, { recursive: true });
      execFileSync("git", ["init", "--quiet"], { cwd: optedOutWorkspace });
      await runInit(
        undefined,
        { path: optedOutPmRoot },
        { defaults: true, agentGuidance: "skip", mergeFence: false },
      );
      await expect(
        readFile(path.join(optedOutWorkspace, ".gitattributes"), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });

      const preFencedWorkspace = path.join(tempRoot, "pre-fenced");
      const preFencedPmRoot = path.join(preFencedWorkspace, ".agents", "pm");
      await mkdir(preFencedWorkspace, { recursive: true });
      execFileSync("git", ["init", "--quiet"], { cwd: preFencedWorkspace });
      await writeFile(
        path.join(preFencedWorkspace, ".gitattributes"),
        `${[
          PM_GITATTRIBUTES_V2_START,
          ...buildMergeAttributePatterns(
            ".agents/pm",
            [...new Set(Object.values(TYPE_TO_FOLDER))].sort((left, right) =>
              left.localeCompare(right),
            ),
          ),
          PM_GITATTRIBUTES_V2_END,
        ].join("\n")}\n`,
        "utf8",
      );
      await writeFile(
        path.join(preFencedWorkspace, ".gitignore"),
        `${getPmGitignoreBlock()}\n`,
        "utf8",
      );
      const preFenced = await runInit(
        undefined,
        { path: preFencedPmRoot },
        { defaults: true, agentGuidance: "skip" },
      );
      expect(
        preFenced.warnings.some((warning) =>
          warning.startsWith("updated:merge_fence:"),
        ),
      ).toBe(false);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("returns actionable recovery when fresh merge-fence installation cannot write Git config", async () => {
    const tempRoot = await mkdtemp(
      path.join(os.tmpdir(), "pm-init-merge-recovery-"),
    );
    try {
      const workspace = path.join(tempRoot, "workspace");
      const pmRoot = path.join(workspace, ".agents", "pm");
      await mkdir(workspace, { recursive: true });
      execFileSync("git", ["init", "--quiet"], { cwd: workspace });
      await writeFile(
        path.join(workspace, ".git", "config.lock"),
        "held by init recovery test\n",
        "utf8",
      );

      const initialized = await runInit(
        undefined,
        { path: pmRoot },
        { defaults: true, agentGuidance: "skip" },
      );

      expect(initialized.ok).toBe(true);
      expect(initialized.warnings).toContainEqual(
        expect.stringMatching(
          /^merge_fence_skipped:install_failed:merge_git_config_unwritable:.*run pm merge install/,
        ),
      );
      await expect(
        readFile(path.join(workspace, ".gitattributes"), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("recovers typed merge-fence failures without masking unexpected errors", async () => {
    const warnings: string[] = [];
    await initInternals.installInitMergeFence(
      "/tracker",
      "/workspace",
      warnings,
      async () => {
        throw new PmCliError(
          "planned merge-fence failure",
          EXIT_CODE.GENERIC_FAILURE,
        );
      },
    );
    expect(warnings).toContain(
      "merge_fence_skipped:install_failed:pm_error:planned merge-fence failure:run pm merge install after resolving the Git repository error",
    );

    const failure = new Error("unexpected merge-fence failure");
    await expect(
      initInternals.installInitMergeFence(
        "/tracker",
        "/workspace",
        [],
        async () => {
          throw failure;
        },
      ),
    ).rejects.toBe(failure);
  });
});
