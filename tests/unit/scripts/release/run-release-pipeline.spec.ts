import { Buffer } from "node:buffer";
import os from "node:os";
import path from "node:path";
import * as fs from "node:fs";
import type * as ReleaseUtils from "../../../../scripts/release/utils.mjs";
import { createReleaseProvenance } from "../../../../scripts/release/release-tag-provenance.mjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createScriptHarness } from "../../../helpers/scriptModule";

const harness = createScriptHarness([
  "../../../../scripts/release/utils.mjs",
  "../../../../scripts/release/release-relevance.mjs",
]);

const SCRIPT = "scripts/release/run-release-pipeline.mjs";

type PipelineModule = {
  usage: () => void;
  getLastTag: () => string | null;
  getCommitCountSince: (lastTag: string | null) => number;
  detectUnchangedReleaseHead: () => string | null;
  writeUnchangedReleaseHeadOutput: (outputPath?: string) => string | null;
  getChangedFilesSince: (lastTag: string | null) => string[];
  listTodayTags: (todayKey: string) => string[];
  parseReleaseTagDate: (
    tag: string,
  ) => { year: number; month: number; day: number; ordinal: number | null } | null;
  ensureCleanWorkingTree: () => void;
  resolveVersion: (explicit: string | null, todayKey: string) => string;
  readPackageVersion: () => string;
  extractGeneratedChangelogSection: (changelog: string, heading: string) => string | null;
  ensureGeneratedReleaseSectionHasContent: (version: string, changelogPath?: string) => boolean;
  runReleaseGates: (options: {
    telemetryMode: string;
    skipCompatibility: boolean;
    skipTelemetrySentry: boolean;
  }) => { ok: boolean; telemetry_mode: string };
  withReleasePushCredentials: (
    options?: { env?: Record<string, string> } | null,
    token?: string,
  ) => { env?: Record<string, string> };
  pushReleaseRefs: (tagName: string, options?: { env?: Record<string, string> }, provenance?: ReturnType<typeof createReleaseProvenance>) => { retried: boolean };
  runPipeline: () => void;
};

/** Isolate command execution and the clock while retaining real release flag parsing. */
function mockUtils(runCommand: ReturnType<typeof vi.fn>, repoRoot?: string): void {
  vi.doMock("../../../../scripts/release/utils.mjs", async () => {
    const actual = await vi.importActual<typeof ReleaseUtils>(
      "../../../../scripts/release/utils.mjs",
    );
    return {
      ...actual,
      ...(repoRoot ? { repoRoot } : {}),
      utcDateKey: () => "2026.6.15",
      runCommand,
      fail(message: string, exitCode = 1) {
        throw new Error(`FAIL:${exitCode}:${message}`);
      },
    };
  });
}

/** Supply a clean release candidate and allow each test to override only its relevant Git boundary. */
function baseGitMock(overrides: (command: string, args: string[]) => unknown | undefined): ReturnType<typeof vi.fn> {
  return vi.fn((command: string, args: string[]) => {
    const custom = overrides(command, args);
    if (custom !== undefined) {
      return custom;
    }
    if (command === "git" && args[0] === "status") return { status: 0, stdout: "", stderr: "" };
    if (command === "git" && args[0] === "describe") return { status: 0, stdout: "v2026.6.13\n", stderr: "" };
    if (command === "git" && args[0] === "rev-list") return { status: 0, stdout: "3\n", stderr: "" };
    if (command === "git" && args[0] === "diff") return { status: 0, stdout: "src/cli/main.ts\n", stderr: "" };
    if (command === "git" && args[0] === "tag") return { status: 0, stdout: "", stderr: "" };
    if (command === "git" && args[0] === "rev-parse") return { status: 0, stdout: "a".repeat(40), stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  });
}

describe("run-release-pipeline", () => {
  beforeEach(() => {
    // Each case owns its output file and synthetic credentials. Hosted workflow
    // inputs must neither change coverage nor receive test-produced receipts.
    delete process.env.RELEASE_PIPELINE_OUTPUT;
    delete process.env.RELEASE_PUSH_TOKEN;
    delete process.env.RELEASE_POLICY_TOKEN;
    vi.stubEnv("GITHUB_EVENT_NAME", undefined);
    vi.stubEnv("RELEASE_TRIGGER_ORIGIN", undefined);
    vi.stubEnv("GITHUB_ACTIONS", undefined);
    vi.stubEnv("RELEASE_PRODUCER_BINDING_OUTPUT", undefined);
  });
  afterEach(() => vi.unstubAllEnvs());
  it.each([undefined, "false", "true"])("refuses unsupported --push before Git inspection or release mutation: GITHUB_ACTIONS=%s", async (hosted) => {
    vi.stubEnv("GITHUB_ACTIONS", hosted);
    const runCommand = baseGitMock(() => undefined);
    mockUtils(runCommand);
    const mod = await harness.importModule<PipelineModule>(SCRIPT, "unsupported-push");
    process.argv = ["node", "x", "--push"];
    expect(() => mod.runPipeline()).toThrow("hosted deferred publication");
    expect(runCommand).not.toHaveBeenCalled();
  });
  it.each([
    { GITHUB_EVENT_NAME: "schedule", RELEASE_TRIGGER_ORIGIN: "operator" },
    { GITHUB_EVENT_NAME: "workflow_dispatch", RELEASE_TRIGGER_ORIGIN: "unknown" },
  ])("refuses contradictory provenance before changing release assets %j", async (env) => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const runCommand = baseGitMock(() => undefined);
    mockUtils(runCommand);
    const mod = await harness.importModule<PipelineModule>(SCRIPT, "invalid-origin");
    process.argv = ["node", "x", "--push", "false"];
    expect(() => mod.runPipeline()).toThrow("trigger origin");
    expect(runCommand.mock.calls.some(([command]) => command !== "git")).toBe(false);
  });
  describe("exported helpers", () => {
    it("covers usage()", async () => {
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const mod = await harness.importModule<PipelineModule>(SCRIPT, "usage");
      mod.usage();
      expect(logSpy.mock.calls.some((c) => String(c[0]).includes("Usage:"))).toBe(true);
    });

    it("runPipeline prints usage and returns early on --help", async () => {
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const mod = await harness.importModule<PipelineModule>(SCRIPT, "help");
      process.argv = ["node", "x", "--help"];
      mod.runPipeline();
      expect(logSpy.mock.calls.some((c) => String(c[0]).includes("Usage:"))).toBe(true);
    });

    it("covers extractGeneratedChangelogSection variants", async () => {
      const mod = await harness.importModule<PipelineModule>(SCRIPT, "extract");
      const changelog = [
        "# Changelog",
        "",
        "## [2026.6.15]",
        "",
        "### Added",
        "- A feature",
        "",
        "## [2026.6.14]",
        "- Older",
      ].join("\n");
      expect(mod.extractGeneratedChangelogSection(changelog, "2026.6.15")).toContain("A feature");
      expect(mod.extractGeneratedChangelogSection(changelog, "2026.6.14")).toContain("Older");
      expect(mod.extractGeneratedChangelogSection(changelog, "2026.1.1")).toBeNull();
      const plain = ["## 2026.6.15", "- plain"].join("\n");
      expect(mod.extractGeneratedChangelogSection(plain, "2026.6.15")).toContain("plain");
    });

    it("covers ensureGeneratedReleaseSectionHasContent true and false", async () => {
      const root = await harness.createTempRoot("pm-pipeline-changelog-");
      const withSection = path.join(root, "with.md");
      const empty = path.join(root, "empty.md");
      fs.writeFileSync(withSection, "## [2026.6.15]\n\n- item\n", "utf8");
      fs.writeFileSync(empty, "# Changelog\n", "utf8");
      const mod = await harness.importModule<PipelineModule>(SCRIPT, "ensure");
      expect(mod.ensureGeneratedReleaseSectionHasContent("2026.6.15", withSection)).toBe(true);
      expect(mod.ensureGeneratedReleaseSectionHasContent("2026.6.15", empty)).toBe(false);
    });

    it("covers git helpers (getLastTag null + value, count, changed-files, today-tags)", async () => {
      const runCommand = vi.fn((command: string, args: string[]) => {
        if (args[0] === "describe") return { status: 0, stdout: "v2026.6.13\n", stderr: "" };
        if (args[0] === "rev-list" && args.includes("v2026.6.13..HEAD")) {
          return { status: 0, stdout: "5\n", stderr: "" };
        }
        if (args[0] === "rev-list") return { status: 0, stdout: "12\n", stderr: "" };
        if (args[0] === "diff") return { status: 0, stdout: "src/a.ts\n\n  src/b.ts \n", stderr: "" };
        if (args[0] === "ls-files") return { status: 0, stdout: "src/a.ts\nsrc/b.ts\n", stderr: "" };
        if (args[0] === "tag") return { status: 0, stdout: "v2026.6.15\nv2026.6.15-2\n", stderr: "" };
        return { status: 0, stdout: "", stderr: "" };
      });
      mockUtils(runCommand);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      expect(mod.getLastTag()).toBe("v2026.6.13");
      expect(mod.getCommitCountSince("v2026.6.13")).toBe(5);
      expect(mod.getCommitCountSince(null)).toBe(12);
      expect(mod.getChangedFilesSince("v2026.6.13")).toEqual(["src/a.ts", "src/b.ts"]);
      expect(mod.getChangedFilesSince(null)).toEqual(["src/a.ts", "src/b.ts"]);
      expect(mod.listTodayTags("2026.6.15")).toEqual(["v2026.6.15", "v2026.6.15-2"]);
    });

    it("matches same-day release tags exactly and never by date-key prefix", async () => {
      const runCommand = vi.fn((command: string, args: string[]) => {
        if (args[0] === "tag") {
          return {
            status: 0,
            stdout: [
              "v2026.6.1",
              "v2026.6.1-2",
              "v2026.6.10",
              "v2026.6.12",
              "v2026.6.19",
              "v2026.6.2",
              "v2026.16.1",
              "v2026.6.1-rc1",
              "pm-cli-v2026.6.1",
              "nightly",
            ].join("\n"),
            stderr: "",
          };
        }
        return { status: 0, stdout: "", stderr: "" };
      });
      mockUtils(runCommand);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);

      // Negative control: days 1-9 are string prefixes of 10-31 in the same
      // month, so a `v2026.6.1*` glob would report five spurious same-day tags.
      expect(mod.listTodayTags("2026.6.1")).toEqual(["v2026.6.1", "v2026.6.1-2"]);
      // A month key is likewise not a prefix of a different month.
      expect(mod.listTodayTags("2026.6.10")).toEqual(["v2026.6.10"]);
      // A day with no release reports no release, even with prefix neighbours.
      expect(mod.listTodayTags("2026.6.11")).toEqual([]);
      expect(mod.parseReleaseTagDate("v2026.6.1-2")).toEqual({
        year: 2026,
        month: 6,
        day: 1,
        ordinal: 2,
      });
      expect(mod.parseReleaseTagDate("v2026.6.1-rc1")).toBeNull();
      expect(mod.parseReleaseTagDate("pm-cli-v2026.6.1")).toBeNull();
      expect(() => mod.listTodayTags("not-a-date")).toThrow();
    });

    it("covers empty-stdout fallback in commit-count and changed-files", async () => {
      const runCommand = vi.fn((command: string, args: string[]) => {
        if (args[0] === "rev-list") return { status: 0, stdout: "   \n", stderr: "" };
        if (args[0] === "diff" || args[0] === "ls-files") return { status: 0, stdout: "", stderr: "" };
        return { status: 0, stdout: "", stderr: "" };
      });
      mockUtils(runCommand);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      expect(mod.getCommitCountSince("v2026.6.13")).toBe(0);
      expect(mod.getCommitCountSince(null)).toBe(0);
      expect(mod.getChangedFilesSince("v2026.6.13")).toEqual([]);
      expect(mod.getChangedFilesSince(null)).toEqual([]);
    });

    it("reads a head exactly at the newest release tag as unchanged through real git, and records it only then (GH-1839)", async () => {
      const repo = fs.mkdtempSync(path.join(os.tmpdir(), "pm-unchanged-release-head-"));
      try {
        const actual = await vi.importActual<typeof ReleaseUtils>("../../../../scripts/release/utils.mjs");
        const git = (...args: string[]) =>
          actual.runCommand("git", ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], {
            cwd: repo,
            capture: true,
            env: { GIT_AUTHOR_NAME: "spec", GIT_AUTHOR_EMAIL: "spec@example.invalid", GIT_COMMITTER_NAME: "spec", GIT_COMMITTER_EMAIL: "spec@example.invalid" },
          });
        git("init", "-q");
        git("commit", "-q", "--allow-empty", "-m", "first");
        mockUtils(vi.fn((command: string, args: string[], options: Record<string, unknown> = {}) =>
          actual.runCommand(command, args, { ...options, cwd: repo })));
        const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
        const output = path.join(repo, "github-output");
        // No release tag yet: there is a release to make.
        expect(mod.detectUnchangedReleaseHead()).toBeNull();
        git("tag", "v2026.6.13");
        expect(mod.detectUnchangedReleaseHead()).toBe("v2026.6.13");
        // Without an output file nothing is recorded, so the workflow still runs the gate.
        expect(mod.writeUnchangedReleaseHeadOutput("")).toBeNull();
        expect(fs.existsSync(output)).toBe(false);
        expect(mod.writeUnchangedReleaseHeadOutput(output)).toBe("v2026.6.13");
        expect(fs.readFileSync(output, "utf8")).toBe("unchanged_tag=v2026.6.13\n");
        // One commit after the tag is a candidate again, judged by the gate.
        git("commit", "-q", "--allow-empty", "-m", "second");
        expect(mod.detectUnchangedReleaseHead()).toBeNull();
        expect(mod.writeUnchangedReleaseHeadOutput(output)).toBeNull();
        expect(fs.readFileSync(output, "utf8")).toBe("unchanged_tag=v2026.6.13\n");
        // A tag that is not a release tag never marks the head released: the baseline stays the release tag.
        for (const tag of ["snapshot", "v2026.6.14-rc1", "v2026.6.14.1", "v2026.6.140", "v12026.6.14"]) git("tag", tag);
        // Many release-shaped tags the grammar refuses cannot exhaust the reader before the release tag behind them.
        for (let ordinal = 1; ordinal <= 40; ordinal += 1) git("tag", `v2026.6.14-2.${ordinal}`);
        expect(mod.getLastTag()).toBe("v2026.6.13");
        expect(mod.detectUnchangedReleaseHead()).toBeNull();
        // A same-day release tag with an ordinal is a release tag.
        git("tag", "v2026.6.14-2");
        expect(mod.detectUnchangedReleaseHead()).toBe("v2026.6.14-2");
      } finally {
        fs.rmSync(repo, { recursive: true, force: true });
      }
    });

    it("covers getLastTag failure + empty tag branches", async () => {
      let mode = "fail";
      const runCommand = vi.fn((command: string, args: string[]) => {
        if (args[0] === "describe") {
          if (mode === "fail") return { status: 1, stdout: "", stderr: "no tags" };
          if (mode === "malformed") return { status: 0, stdout: "v2026.6.14.1\n", stderr: "" };
          return { status: 0, stdout: "\n", stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      });
      mockUtils(runCommand);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      expect(mod.getLastTag()).toBeNull();
      mode = "empty";
      expect(mod.getLastTag()).toBeNull();
      // A name the globs admit but the release grammar refuses is no baseline.
      mode = "malformed";
      expect(mod.getLastTag()).toBeNull();
    });

    it("covers ensureCleanWorkingTree dirty failure", async () => {
      const runCommand = vi.fn((command: string, args: string[]) => {
        if (args[0] === "status") return { status: 0, stdout: " M file.ts\n", stderr: "" };
        return { status: 0, stdout: "", stderr: "" };
      });
      mockUtils(runCommand);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      expect(() => mod.ensureCleanWorkingTree()).toThrow(/clean working tree/);
    });

    it("resolves only an explicit or current UTC calendar version", async () => {
      const runCommand = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));
      mockUtils(runCommand);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      expect(mod.resolveVersion("2026.6.15", "2026.6.15")).toBe("2026.6.15");
      expect(mod.resolveVersion(null, "2026.6.15")).toBe("2026.6.15");
      expect(runCommand).not.toHaveBeenCalled();
    });

    it("rejects explicit past or future calendar targets", async () => {
      const runCommand = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));
      mockUtils(runCommand);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      expect(() => mod.resolveVersion("2026.6.14", "2026.6.15")).toThrow(/current UTC date/);
      expect(() => mod.resolveVersion("2026.6.16", "2026.6.15")).toThrow(/current UTC date/);
      expect(runCommand).not.toHaveBeenCalled();
    });

    it("covers runReleaseGates with skip flags", async () => {
      const calls: string[][] = [];
      const runCommand = vi.fn((command: string, args: string[]) => {
        calls.push(args);
        return { status: 0, stdout: "", stderr: "" };
      });
      mockUtils(runCommand);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      const result = mod.runReleaseGates({ telemetryMode: "off", skipCompatibility: true, skipTelemetrySentry: true });
      expect(result.ok).toBe(true);
      expect(result.telemetry_mode).toBe("off");
      expect(calls[0]).toEqual(["build"]);
      expect(calls[1]).toEqual([
        "dist/cli.js",
        "merge",
        "install",
        "--no-extensions",
      ]);
      const gateArgs = calls.find((a) => a[0] === "scripts/release/run-gates.mjs");
      expect(gateArgs).toContain("--skip-compatibility");
      expect(gateArgs).toContain("--skip-telemetry-sentry");
    });

    it("passes the policy token only to the gate runner", async () => {
      process.env.RELEASE_POLICY_TOKEN = "policy-token";
      const runCommand = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));
      mockUtils(runCommand);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      expect(process.env.RELEASE_POLICY_TOKEN).toBeUndefined();

      mod.runReleaseGates({
        telemetryMode: "required",
        skipCompatibility: false,
        skipTelemetrySentry: false,
      });

      expect(runCommand).toHaveBeenCalledWith(
        process.execPath,
        expect.arrayContaining(["scripts/release/run-gates.mjs"]),
        { env: { RELEASE_POLICY_TOKEN: "policy-token" } },
      );
    });

    it("covers runReleaseGates without skip flags", async () => {
      const calls: string[][] = [];
      const runCommand = vi.fn((command: string, args: string[]) => {
        calls.push(args);
        return { status: 0, stdout: "", stderr: "" };
      });
      mockUtils(runCommand);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      const result = mod.runReleaseGates({
        telemetryMode: "best-effort",
        skipCompatibility: false,
        skipTelemetrySentry: false,
      });
      expect(result.ok).toBe(true);
      const gateArgs = calls.find((a) => a[0] === "scripts/release/run-gates.mjs");
      expect(gateArgs).not.toContain("--skip-compatibility");
      expect(gateArgs).not.toContain("--skip-telemetry-sentry");
    });

    it("readPackageVersion reads version from package.json under repoRoot", async () => {
      const root = await harness.createTempRoot("pm-pipeline-pkg-");
      fs.mkdirSync(path.join(root, "packages"), { recursive: true });
      fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "2026.6.13" }), "utf8");
      mockUtils(vi.fn(() => ({ status: 0, stdout: "", stderr: "" })), root);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      expect(mod.readPackageVersion()).toBe("2026.6.13");
    });
  });

  describe("full pipeline", () => {
    it("skips on no-changes-since-last-tag (json + text)", async () => {
      const root = await harness.createTempRoot("pm-pipeline-output-");
      process.env.RELEASE_PIPELINE_OUTPUT = path.join(root, "outputs");
      const runCommand = baseGitMock((command, args) => {
        if (command === "git" && args[0] === "rev-list") return { status: 0, stdout: "0\n", stderr: "" };
        return undefined;
      });
      mockUtils(runCommand);
      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--json"];
      mod.runPipeline();
      const payload = JSON.parse(String(stdoutSpy.mock.calls.at(-1)?.[0] ?? "{}"));
      expect(payload.reason).toBe("no_changes_since_last_tag");
      expect(fs.readFileSync(process.env.RELEASE_PIPELINE_OUTPUT, "utf8")).toBe("pipeline_reason=no_changes_since_last_tag\n");

      vi.resetModules();
      mockUtils(runCommand);
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const mod2 = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x"];
      mod2.runPipeline();
      expect(logSpy.mock.calls.some((c) => String(c[0]).includes("No changes"))).toBe(true);
    });

    it("skips on tracker-only changes (json + text)", async () => {
      const trackerMock = baseGitMock((command, args) => {
        if (command === "git" && args[0] === "diff") {
          return { status: 0, stdout: ".agents/pm/tasks/pm-1.toon\n.agents/pm/history/pm-1.jsonl\n", stderr: "" };
        }
        return undefined;
      });
      mockUtils(trackerMock);
      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--json"];
      mod.runPipeline();
      const payload = JSON.parse(String(stdoutSpy.mock.calls.at(-1)?.[0] ?? "{}"));
      expect(payload.reason).toBe("tracker_only_changes_since_last_tag");

      vi.resetModules();
      mockUtils(trackerMock);
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const mod2 = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x"];
      mod2.runPipeline();
      expect(logSpy.mock.calls.some((c) => String(c[0]).includes("tracker changes"))).toBe(true);
    });

    it("skips on release-already-cut-today (json + text)", async () => {
      const runCommand = baseGitMock((command, args) => {
        if (command === "git" && args[0] === "tag") return { status: 0, stdout: "v2026.6.15\n", stderr: "" };
        return undefined;
      });
      mockUtils(runCommand);
      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--json"];
      mod.runPipeline();
      const payload = JSON.parse(String(stdoutSpy.mock.calls.at(-1)?.[0] ?? "{}"));
      expect(payload.reason).toBe("release_already_cut_today");

      vi.resetModules();
      mockUtils(runCommand);
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const mod2 = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x"];
      mod2.runPipeline();
      expect(logSpy.mock.calls.some((c) => String(c[0]).includes("Release already exists"))).toBe(true);
    });

    it("fails on unsupported telemetry mode and unsupported or ordinal versions", async () => {
      const runCommand = baseGitMock(() => undefined);
      mockUtils(runCommand);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--telemetry-mode", "bogus"];
      expect(() => mod.runPipeline()).toThrow(/Unsupported --telemetry-mode/);

      vi.resetModules();
      mockUtils(runCommand);
      const mod2 = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--version", "not-a-version", "--dry-run"];
      expect(() => mod2.runPipeline()).toThrow(/Unsupported target version/);

      vi.resetModules();
      mockUtils(runCommand);
      const mod3 = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--version", "2026.6.15-2", "--dry-run"];
      expect(() => mod3.runPipeline()).toThrow(/one production version per UTC day/);
    });

    it("rejects the removed same-day override before inspecting or mutating Git state", async () => {
      const runCommand = baseGitMock(() => undefined);
      mockUtils(runCommand);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--allow-same-day-release", "--dry-run"];
      expect(() => mod.runPipeline()).toThrow(/removed.*retry the existing tag/i);
      expect(runCommand).not.toHaveBeenCalled();
    });

    it("rejects ordinal and different-date targets before successful skip paths or Git inspection", async () => {
      for (const targetVersion of ["2026.6.15-2", "2026.6.16"]) {
        vi.resetModules();
        const runCommand = baseGitMock((command, args) => {
          if (command === "git" && args[0] === "rev-list") return { status: 0, stdout: "0\n", stderr: "" };
          return undefined;
        });
        mockUtils(runCommand);
        const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
        process.argv = ["node", "x", "--version", targetVersion, "--dry-run"];
        expect(() => mod.runPipeline()).toThrow(/Unsupported target version/);
        expect(runCommand).not.toHaveBeenCalled();
      }
    });

    it("dry-run with explicit version emits JSON result", async () => {
      const root = await harness.createTempRoot("pm-pipeline-dryjson-");
      process.env.RELEASE_PIPELINE_OUTPUT = path.join(root, "outputs");
      fs.mkdirSync(path.join(root, "packages"), { recursive: true });
      fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "2026.6.13" }), "utf8");
      const runCommand = baseGitMock((command, args) => {
        if (command === "git" && args[0] === "rev-list") return { status: 0, stdout: "2\n", stderr: "" };
        return undefined;
      });
      mockUtils(runCommand, root);
      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--json", "--dry-run", "--version", "2026.6.15", "--telemetry-mode", "off"];
      mod.runPipeline();
      const payload = JSON.parse(String(stdoutSpy.mock.calls.at(-1)?.[0] ?? "{}")) as {
        ok: boolean;
        skipped: boolean;
        dry_run: boolean;
        target_version: string;
        gates: { telemetry_mode: string };
      };
      expect(payload.ok).toBe(true);
      expect(payload.skipped).toBe(false);
      expect(payload.dry_run).toBe(true);
      expect(payload.target_version).toBe("2026.6.15");
      expect(payload.gates.telemetry_mode).toBe("off");
      expect(fs.readFileSync(process.env.RELEASE_PIPELINE_OUTPUT, "utf8")).toBe("pipeline_reason=dry_run\n");
    });

    it("dry-run text output identifies that no release mutation occurred", async () => {
      const root = await harness.createTempRoot("pm-pipeline-drytext-");
      fs.mkdirSync(path.join(root, "packages"), { recursive: true });
      fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "2026.6.13" }), "utf8");
      const runCommand = baseGitMock(() => undefined);
      mockUtils(runCommand, root);
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--dry-run", "--version", "2026.6.15", "--telemetry-mode", "off"];
      mod.runPipeline();
      expect(logSpy).toHaveBeenCalledWith("Release pipeline completed for 2026.6.15 (dry run).");
    });

    it("prepares hosted release assets and producer binding before deferred publication (json)", async () => {
      const root = await harness.createTempRoot("pm-pipeline-full-");
      process.env.RELEASE_PIPELINE_OUTPUT = path.join(root, "outputs");
      vi.stubEnv("GITHUB_ACTIONS", "true");
      vi.stubEnv("GITHUB_EVENT_NAME", "workflow_dispatch");
      vi.stubEnv("RELEASE_TRIGGER_ORIGIN", "operator");
      vi.stubEnv("GITHUB_RUN_ID", "42");
      vi.stubEnv("GITHUB_RUN_ATTEMPT", "1");
      vi.stubEnv("GITHUB_REPOSITORY", "owner/project");
      vi.stubEnv("RELEASE_PRODUCER_BINDING_OUTPUT", path.join(root, "producer-binding.json"));
      fs.mkdirSync(path.join(root, "packages"), { recursive: true });
      fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "2026.6.13" }), "utf8");

      const gitCalls: string[][] = [];
      let rejectRuntimePin = false;
      const runCommand = baseGitMock((command: string, args: string[]) => {
        gitCalls.push([command, ...args]);
        if (rejectRuntimePin && args.join(" ") === "scripts/sync-versions.mjs check") {
          throw new Error("Missing plugin runtime pin");
        }
        if (args.includes("changelog") && args.includes("generate")) {
          const outPath = args[args.indexOf("--output") + 1];
          const heading = args.includes("--date-from-version")
            ? "## 2026.6.15 - 2026-06-15"
            : "## 2026.6.15";
          fs.writeFileSync(outPath, `${heading}\n\n- thing\n`, "utf8");
          return { status: 0, stdout: "", stderr: "" };
        }
        return undefined;
      });
      mockUtils(runCommand, root);

      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = [
        "node",
        "x",
        "--json",
        "--version",
        "2026.6.15",
        "--telemetry-mode",
        "off",
        "--push",
        "--defer-push",
        "--author",
        "Release Bot!!",
        "--release-notes-output",
        path.join(root, "notes.md"),
      ];
      mod.runPipeline();
      const payload = JSON.parse(String(stdoutSpy.mock.calls.at(-1)?.[0] ?? "{}"));
      expect(payload.skipped).toBe(false);
      expect(payload.target_version).toBe("2026.6.15");
      expect(payload.pushed).toBe(false);
      expect(payload.push_deferred).toBe(true);
      expect(JSON.parse(fs.readFileSync(process.env.RELEASE_PRODUCER_BINDING_OUTPUT!, "utf8"))).toMatchObject({ schema: "pm-release-producer-binding/1", tag: "v2026.6.15", tag_sha: "a".repeat(40), tag_object_sha: "a".repeat(40), provenance: { run_id: 42, run_attempt: 1 } });
      expect(fs.readFileSync(process.env.RELEASE_PIPELINE_OUTPUT, "utf8")).toBe("pipeline_reason=prepared\n");
      expect(gitCalls.find((c) => c[0] === "git" && c[1] === "add")).toEqual(expect.arrayContaining([
        "plugins/pm-claude/package.json", "plugins/pm-codex/package.json",
      ]));
      expect(payload.author).toBe("Release Bot!!");
      expect(gitCalls.some((c) => c[0] === "git" && c[1] === "commit")).toBe(true);
      expect(gitCalls.some((c) => c[0] === "git" && c[1] === "push")).toBe(false);
      const annotated = gitCalls.find((call) => call[0] === "git" && call[1] === "tag" && call.includes("-a"));
      expect(annotated).toBeDefined();
      expect(JSON.parse(annotated![annotated!.indexOf("-m") + 1])).toMatchObject({ schema: "pm-release-provenance/1", tag: "v2026.6.15", trigger_origin: "operator", source_sha: "a".repeat(40), target_sha: "a".repeat(40) });
      expect(fs.existsSync(path.join(root, "CHANGELOG.md"))).toBe(true);
      expect(fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8"))
        .toBe("## 2026.6.15 - 2026-06-15\n\n- thing\n");
      gitCalls.length = 0;
      rejectRuntimePin = true;
      expect(() => mod.runPipeline()).toThrow("Missing plugin runtime pin");
      expect(gitCalls.some((call) => call[0] === "git" && ["add", "commit", "push"].includes(call[1]))).toBe(false);
      expect(gitCalls).not.toContainEqual(["git", "tag", "v2026.6.15"]);
    });

    it("rebases and retargets the tag when release push sees origin/main advance", async () => {
      const gitCalls: string[][] = [];
      let pushAttempts = 0;
      const runCommand = vi.fn((command: string, args: string[]) => {
        gitCalls.push([command, ...args]);
        if (command === "git" && args[0] === "push") {
          pushAttempts += 1;
          if (pushAttempts === 1) {
            return {
              status: 1,
              stdout: "",
              stderr: "! [rejected] HEAD -> main (fetch first)\nerror: failed to push some refs",
            };
          }
        }
        return { status: 0, stdout: "", stderr: "" };
      });
      mockUtils(runCommand);

      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      expect(mod.pushReleaseRefs("v2026.6.18")).toEqual({ retried: true });
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("origin/main advanced"));
      expect(gitCalls).toEqual([
        ["git", "push", "--atomic", "origin", "HEAD", "v2026.6.18"],
        ["git", "fetch", "origin", "main"],
        ["git", "rebase", "origin/main"],
        ["git", "tag", "-f", "v2026.6.18", "HEAD"],
        ["git", "push", "--atomic", "origin", "HEAD", "v2026.6.18"],
      ]);
    });

    it("returns retried false when release push succeeds on the first attempt", async () => {
      const runCommand = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));
      mockUtils(runCommand);

      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      expect(mod.pushReleaseRefs("v2026.6.18")).toEqual({ retried: false });
      expect(runCommand).toHaveBeenCalledWith(
        "git",
        ["push", "--atomic", "origin", "HEAD", "v2026.6.18"],
        expect.objectContaining({ allowFailure: true }),
      );
    });

    it("retains original origin and reviewed source while rebinding an unpublished tag after rebase", async () => {
      let pushes = 0;
      const runCommand = vi.fn((command: string, args: string[]) => {
        if (args[0] === "push" && ++pushes === 1) return { status: 1, stdout: "", stderr: "fetch first" };
        return { status: 0, stdout: args[0] === "rev-parse" ? "b".repeat(40) : "", stderr: "" };
      });
      mockUtils(runCommand);
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      const record = createReleaseProvenance("v2026.6.18", "a".repeat(40), "a".repeat(40), {});
      expect(mod.pushReleaseRefs("v2026.6.18", {}, record).retried).toBe(true);
      const call = runCommand.mock.calls.find(([, args]) => args.includes("-a"));
      expect(call?.[1]).toContain("-f");
      expect(JSON.parse(call![1][call![1].indexOf("-m") + 1])).toEqual({ ...record, target_sha: "b".repeat(40) });
    });

    it("refuses rebasing a hosted target after its producer binding has been sealed and records the advance", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "pm-advanced-"));
      const record = path.join(root, "record.json");
      process.env.RELEASE_FAILURE_RECORD = record;
      try {
        const runCommand = vi.fn((_command: string, args: string[]) => args[0] === "ls-remote"
          ? { status: 0, stdout: `${"c".repeat(40)}\tHEAD\n`, stderr: "" }
          : { status: 1, stdout: "", stderr: "fetch first" });
        mockUtils(runCommand);
        const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
        const provenance = createReleaseProvenance("v2026.6.18", "a".repeat(40), "b".repeat(40), { GITHUB_EVENT_NAME: "workflow_dispatch", RELEASE_TRIGGER_ORIGIN: "operator", GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "1", GITHUB_REPOSITORY: "owner/project" });
        expect(() => mod.pushReleaseRefs("v2026.6.18", {}, provenance)).toThrow(`sealed producer binding: the default branch advanced from ${"a".repeat(40)} to ${"c".repeat(40)}`);
        expect(runCommand).toHaveBeenCalledTimes(2);
        expect(runCommand).toHaveBeenCalledWith("git", ["push", "--atomic", "origin", "HEAD", "v2026.6.18"], expect.objectContaining({ allowFailure: true }));
        expect(runCommand).toHaveBeenLastCalledWith("git", ["ls-remote", "origin", "HEAD"], expect.objectContaining({ allowFailure: true, timeout: 60000 }));
        expect(JSON.parse(fs.readFileSync(record, "utf8"))).toMatchObject({ kind: "default_branch_advanced", stage: "default-branch-advanced", sealed_sha: "a".repeat(40), current_sha: "c".repeat(40) });
      } finally {
        delete process.env.RELEASE_FAILURE_RECORD;
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it.each([
      { name: "a stale-ref atomic transaction refusal with an advanced head", head: "c", advanced: true },
      { name: "an unrelated refusal while the head still equals the sealed source", head: "a", advanced: false },
      { name: "an unrelated refusal whose head cannot be read", head: null, advanced: false },
    ])("judges a hosted push failure by the default branch head: $name", async ({ head, advanced }) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "pm-advanced-"));
      const record = path.join(root, "record.json");
      process.env.RELEASE_FAILURE_RECORD = record;
      try {
        const runCommand = vi.fn((_command: string, args: string[]) => {
          if (args[0] === "ls-remote") return head === null ? { status: 128, stdout: "", stderr: "unreachable" } : { status: 0, stdout: `${head.repeat(40)}\tHEAD\n`, stderr: "" };
          return { status: 1, stdout: "", stderr: "! [remote rejected] HEAD -> main (cannot lock ref 'refs/heads/main': is at ccc but expected aaa)\nerror: atomic transaction failed" };
        });
        mockUtils(runCommand);
        const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
        const provenance = createReleaseProvenance("v2026.6.18", "a".repeat(40), "b".repeat(40), { GITHUB_EVENT_NAME: "workflow_dispatch", RELEASE_TRIGGER_ORIGIN: "morning_dispatcher", GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "1", GITHUB_REPOSITORY: "owner/project" });
        expect(() => mod.pushReleaseRefs("v2026.6.18", {}, provenance)).toThrow(advanced ? "the default branch advanced from" : "Command failed: git push --atomic origin HEAD v2026.6.18");
        expect(fs.existsSync(record)).toBe(advanced);
        if (advanced) expect(JSON.parse(fs.readFileSync(record, "utf8"))).toMatchObject({ sealed_sha: "a".repeat(40), current_sha: "c".repeat(40) });
        expect(runCommand.mock.calls.some(([, args]) => args[0] === "rebase")).toBe(false);
      } finally {
        delete process.env.RELEASE_FAILURE_RECORD;
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it.each([
      { status: 2, stdout: "" },
      { status: 0, stdout: "not a ref listing\n" },
    ])("records an unreadable default-branch head as null after a sealed refusal (%o)", async (remote) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "pm-advanced-"));
      const record = path.join(root, "record.json");
      process.env.RELEASE_FAILURE_RECORD = record;
      try {
        const runCommand = vi.fn((_command: string, args: string[]) => args[0] === "ls-remote"
          ? { ...remote, stderr: "" }
          : { status: 1, stdout: "", stderr: "non-fast-forward" });
        mockUtils(runCommand);
        const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
        const provenance = createReleaseProvenance("v2026.6.18", "a".repeat(40), "b".repeat(40), { GITHUB_EVENT_NAME: "schedule", RELEASE_TRIGGER_ORIGIN: "native_schedule", GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "1", GITHUB_REPOSITORY: "owner/project" });
        expect(() => mod.pushReleaseRefs("v2026.6.18", {}, provenance)).toThrow("to an unread head after this run captured its candidate");
        expect(JSON.parse(fs.readFileSync(record, "utf8"))).toMatchObject({ sealed_sha: "a".repeat(40), current_sha: null });
      } finally {
        delete process.env.RELEASE_FAILURE_RECORD;
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it("scopes RELEASE_PUSH_TOKEN to git push without leaving it in child environments", async () => {
      process.env.RELEASE_PUSH_TOKEN = "release-token";
      const runCommand = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));
      mockUtils(runCommand);

      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      expect(process.env.RELEASE_PUSH_TOKEN).toBeUndefined();
      expect(mod.pushReleaseRefs("v2026.6.18", { env: { GIT_AUTHOR_NAME: "release-bot" } })).toEqual({
        retried: false,
      });
      const expectedHeader = `Authorization: Basic ${Buffer.from(
        "x-access-token:release-token",
        "utf8",
      ).toString("base64")}`;
      expect(runCommand).toHaveBeenCalledWith(
        "git",
        ["push", "--atomic", "origin", "HEAD", "v2026.6.18"],
        expect.objectContaining({
          allowFailure: true,
          env: {
            GIT_AUTHOR_NAME: "release-bot",
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
            GIT_CONFIG_VALUE_0: expectedHeader,
          },
        }),
      );
      expect(mod.withReleasePushCredentials({ env: { GIT_AUTHOR_NAME: "release-bot" } }, "")).toEqual({
        env: { GIT_AUTHOR_NAME: "release-bot" },
      });
      expect(mod.withReleasePushCredentials({}, "release-token")).toEqual({
        env: {
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
          GIT_CONFIG_VALUE_0: expectedHeader,
        },
      });
      expect(mod.withReleasePushCredentials(null, "release-token")).toEqual({
        env: {
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
          GIT_CONFIG_VALUE_0: expectedHeader,
        },
      });
      expect(mod.withReleasePushCredentials({ env: { GIT_CONFIG_COUNT: "not-a-number" } }, "release-token")).toEqual({
        env: {
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
          GIT_CONFIG_VALUE_0: expectedHeader,
        },
      });
      expect(
        mod.withReleasePushCredentials(
          {
            env: {
              GIT_CONFIG_COUNT: "1",
              GIT_CONFIG_KEY_0: "safe.directory",
              GIT_CONFIG_VALUE_0: "/workspace/pm-cli",
            },
          },
          "release-token",
        ),
      ).toEqual({
        env: {
          GIT_CONFIG_COUNT: "2",
          GIT_CONFIG_KEY_0: "safe.directory",
          GIT_CONFIG_VALUE_0: "/workspace/pm-cli",
          GIT_CONFIG_KEY_1: "http.https://github.com/.extraheader",
          GIT_CONFIG_VALUE_1: expectedHeader,
        },
      });
    });

    it("aborts and fails when release push rebase cannot replay cleanly", async () => {
      const gitCalls: string[][] = [];
      const runCommand = vi.fn((command: string, args: string[]) => {
        gitCalls.push([command, ...args]);
        if (command === "git" && args[0] === "push") {
          return {
            status: 1,
            stdout: "",
            stderr: "Updates were rejected because the tip of your current branch is behind",
          };
        }
        if (command === "git" && args[0] === "rebase" && args[1] === "origin/main") {
          return {
            status: 1,
            stdout: "",
            stderr: "CONFLICT (content): Merge conflict in package.json",
          };
        }
        return { status: 0, stdout: "", stderr: "" };
      });
      mockUtils(runCommand);

      vi.spyOn(console, "warn").mockImplementation(() => {});
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      expect(() => mod.pushReleaseRefs("v2026.6.18", { env: { GIT_AUTHOR_NAME: "release-bot" } })).toThrow(
        "FAIL:1:Command failed: git rebase origin/main\nCONFLICT (content): Merge conflict in package.json",
      );
      expect(gitCalls).toEqual([
        ["git", "push", "--atomic", "origin", "HEAD", "v2026.6.18"],
        ["git", "fetch", "origin", "main"],
        ["git", "rebase", "origin/main"],
        ["git", "rebase", "--abort"],
      ]);
    });

    it("fails immediately when release push fails for a non-retryable reason", async () => {
      const gitCalls: string[][] = [];
      const runCommand = vi.fn((command: string, args: string[]) => {
        gitCalls.push([command, ...args]);
        if (command === "git" && args[0] === "push") {
          return {
            status: 1,
            stdout: "",
            stderr: "remote: permission denied\nerror: failed to push some refs to 'origin'",
          };
        }
        return { status: 0, stdout: "", stderr: "" };
      });
      mockUtils(runCommand);

      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      expect(() => mod.pushReleaseRefs("v2026.6.18")).toThrow(
        "FAIL:1:Command failed: git push --atomic origin HEAD v2026.6.18\nremote: permission denied\nerror: failed to push some refs to 'origin'",
      );
      expect(gitCalls).toEqual([["git", "push", "--atomic", "origin", "HEAD", "v2026.6.18"]]);
    });

    it("fails when release push retry is still rejected after rebase", async () => {
      let pushAttempts = 0;
      const runCommand = vi.fn((command: string, args: string[]) => {
        if (command === "git" && args[0] === "push") {
          pushAttempts += 1;
          return {
            status: 1,
            stdout: "",
            stderr: pushAttempts === 1
              ? "! [rejected] HEAD -> main (fetch first)"
              : "remote: protected branch update rejected",
          };
        }
        return { status: 0, stdout: "", stderr: "" };
      });
      mockUtils(runCommand);

      vi.spyOn(console, "warn").mockImplementation(() => {});
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      expect(() => mod.pushReleaseRefs("v2026.6.18")).toThrow(
        "FAIL:1:Command failed: git push --atomic origin HEAD v2026.6.18\nremote: protected branch update rejected",
      );
    });

    it("runs full non-dry-run path without push (text output)", async () => {
      const root = await harness.createTempRoot("pm-pipeline-nopush-");
      fs.mkdirSync(path.join(root, "packages"), { recursive: true });
      fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "2026.6.13" }), "utf8");
      const runCommand = vi.fn((command: string, args: string[]) => {
        if (command === "git" && args[0] === "status") return { status: 0, stdout: "", stderr: "" };
        if (command === "git" && args[0] === "describe") return { status: 0, stdout: "v2026.6.13\n", stderr: "" };
        if (command === "git" && args[0] === "rev-list") return { status: 0, stdout: "3\n", stderr: "" };
        if (command === "git" && args[0] === "diff") return { status: 0, stdout: "src/cli/main.ts\n", stderr: "" };
        if (command === "git" && args[0] === "rev-parse") return { status: 0, stdout: "a".repeat(40), stderr: "" };
        if (command === "git" && args[0] === "tag") return { status: 0, stdout: "", stderr: "" };
        if (args.includes("changelog") && args.includes("generate")) {
          const outPath = args[args.indexOf("--output") + 1];
          fs.writeFileSync(outPath, "## [2026.6.15]\n\n- thing\n", "utf8");
          return { status: 0, stdout: "", stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      });
      mockUtils(runCommand, root);
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--version", "2026.6.15", "--telemetry-mode", "off"];
      mod.runPipeline();
      expect(logSpy.mock.calls.some((c) => String(c[0]).includes("Release pipeline completed"))).toBe(true);
    });

    it("fails non-dry-run when generated changelog section empty and explicit version given", async () => {
      const root = await harness.createTempRoot("pm-pipeline-emptyexplicit-");
      fs.mkdirSync(path.join(root, "packages"), { recursive: true });
      fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "2026.6.13" }), "utf8");
      const runCommand = vi.fn((command: string, args: string[]) => {
        if (command === "git" && args[0] === "status") return { status: 0, stdout: "", stderr: "" };
        if (command === "git" && args[0] === "rev-parse") return { status: 0, stdout: "a".repeat(40), stderr: "" };
        if (command === "git" && args[0] === "describe") return { status: 0, stdout: "v2026.6.13\n", stderr: "" };
        if (command === "git" && args[0] === "rev-list") return { status: 0, stdout: "3\n", stderr: "" };
        if (command === "git" && args[0] === "diff") return { status: 0, stdout: "src/cli/main.ts\n", stderr: "" };
        if (command === "git" && args[0] === "tag") return { status: 0, stdout: "", stderr: "" };
        if (args.includes("changelog") && args.includes("generate")) {
          const outPath = args[args.indexOf("--output") + 1];
          fs.writeFileSync(outPath, "# Changelog\n", "utf8");
          return { status: 0, stdout: "", stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      });
      mockUtils(runCommand, root);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--version", "2026.6.15", "--telemetry-mode", "off"];
      expect(() => mod.runPipeline()).toThrow(/missing a non-empty section/);
    });

    it("skips when generated changelog section empty and no explicit version (json + text)", async () => {
      const root = await harness.createTempRoot("pm-pipeline-emptyskip-");
      fs.mkdirSync(path.join(root, "packages"), { recursive: true });
      fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "2026.6.13" }), "utf8");

      function makeRunCommand(): ReturnType<typeof vi.fn> {
        return vi.fn((command: string, args: string[]) => {
          if (command === "git" && args[0] === "status") return { status: 0, stdout: "", stderr: "" };
          if (command === "git" && args[0] === "rev-parse") return { status: 0, stdout: "a".repeat(40), stderr: "" };
          if (command === "git" && args[0] === "describe") return { status: 0, stdout: "v2026.6.13\n", stderr: "" };
          if (command === "git" && args[0] === "rev-list") return { status: 0, stdout: "3\n", stderr: "" };
          if (command === "git" && args[0] === "diff") return { status: 0, stdout: "src/cli/main.ts\n", stderr: "" };
          if (command === "git" && args[0] === "tag") return { status: 0, stdout: "", stderr: "" };
          if (args.includes("changelog") && args.includes("generate")) {
            const outPath = args[args.indexOf("--output") + 1];
            fs.writeFileSync(outPath, "# Changelog\n", "utf8");
            return { status: 0, stdout: "", stderr: "" };
          }
          return { status: 0, stdout: "", stderr: "" };
        });
      }

      mockUtils(makeRunCommand(), root);
      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--json", "--telemetry-mode", "off"];
      mod.runPipeline();
      const payload = JSON.parse(String(stdoutSpy.mock.calls.at(-1)?.[0] ?? "{}"));
      expect(payload.reason).toBe("empty_generated_changelog_section_for_target_version");

      vi.resetModules();
      mockUtils(makeRunCommand(), root);
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const mod2 = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--telemetry-mode", "off"];
      mod2.runPipeline();
      expect(logSpy.mock.calls.some((c) => String(c[0]).includes("no non-empty section"))).toBe(true);
      // No changelog was committed, so the skipped cut leaves none behind.
      expect(fs.existsSync(path.join(root, "CHANGELOG.md"))).toBe(false);
    });

    it("renders over the tracked CHANGELOG.md and leaves the committed bytes whenever the cut does not proceed (pm-ejdwy6)", async () => {
      const root = await harness.createTempRoot("pm-pipeline-inplace-");
      const changelogPath = path.join(root, "CHANGELOG.md");
      const committed = "# Changelog\n\n## 2026.6.13 - 2026-06-13\n\n### Dependencies\n\n- Bump a dependency\n";
      fs.mkdirSync(path.join(root, "packages"), { recursive: true });
      fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "2026.6.13" }), "utf8");

      /** One cut whose render writes `rendered` and exits `renderStatus`, optionally failing the version bump. */
      const runCut = async (rendered: string, options: { renderStatus?: number; failBump?: boolean; argv?: string[] } = {}) => {
        fs.writeFileSync(changelogPath, committed, "utf8");
        const outputs: string[] = [];
        vi.resetModules();
        mockUtils(baseGitMock((_command: string, args: string[]) => {
          if (args.includes("changelog") && args.includes("generate")) {
            const outPath = args[args.indexOf("--output") + 1]!;
            outputs.push(outPath);
            fs.writeFileSync(outPath, rendered, "utf8");
            return { status: options.renderStatus ?? 0, stdout: "", stderr: "" };
          }
          if (options.failBump && args[0] === "version") throw new Error("FAIL:1:npm version failed");
          return undefined;
        }), root);
        vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
        process.argv = ["node", "x", "--json", "--telemetry-mode", "off", ...(options.argv ?? [])];
        let thrown: unknown;
        try {
          mod.runPipeline();
        } catch (error) {
          thrown = error;
        }
        return { outputs, thrown };
      };

      // The render targets the tracked file, whose git history keeps item-less tagged sections.
      const empty = await runCut("# Changelog\n");
      expect(empty.outputs).toEqual([changelogPath]);
      expect(empty.thrown).toBeUndefined();
      expect(fs.readFileSync(changelogPath, "utf8")).toBe(committed);

      const failedRender = await runCut("partial", { renderStatus: 3 });
      expect(String(failedRender.thrown)).toContain("FAIL:3:pm-changelog could not render the 2026.6.15 changelog (exit 3); CHANGELOG.md is unchanged.");
      expect(fs.readFileSync(changelogPath, "utf8")).toBe(committed);

      const failedBump = await runCut("## 2026.6.15 - 2026-06-15\n\n- thing\n", { failBump: true, argv: ["--version", "2026.6.15"] });
      expect(String(failedBump.thrown)).toContain("npm version failed");
      expect(fs.readFileSync(changelogPath, "utf8")).toBe(committed);
    });

    it("treats a successful render that wrote nothing as an empty section and leaves no changelog behind", async () => {
      const root = await harness.createTempRoot("pm-pipeline-silentrender-");
      fs.mkdirSync(path.join(root, "packages"), { recursive: true });
      fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "2026.6.13" }), "utf8");
      mockUtils(baseGitMock((_command: string, args: string[]) =>
        args.includes("changelog") && args.includes("generate") ? { status: 0, stdout: "", stderr: "" } : undefined), root);
      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--json", "--telemetry-mode", "off"];
      mod.runPipeline();
      expect(JSON.parse(String(stdoutSpy.mock.calls.at(-1)?.[0] ?? "{}")).reason).toBe("empty_generated_changelog_section_for_target_version");
      expect(fs.existsSync(path.join(root, "CHANGELOG.md"))).toBe(false);
    });

    it("reports a failed render's own status when it wrote nothing and no changelog was committed", async () => {
      const root = await harness.createTempRoot("pm-pipeline-norender-");
      fs.mkdirSync(path.join(root, "packages"), { recursive: true });
      fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "2026.6.13" }), "utf8");
      mockUtils(baseGitMock((_command: string, args: string[]) =>
        args.includes("changelog") && args.includes("generate") ? { status: 4, stdout: "", stderr: "" } : undefined), root);
      const mod = await harness.importModuleStable<PipelineModule>(SCRIPT);
      process.argv = ["node", "x", "--json", "--telemetry-mode", "off"];
      expect(() => mod.runPipeline()).toThrow("FAIL:4:pm-changelog could not render the 2026.6.15 changelog (exit 4); CHANGELOG.md is unchanged.");
      expect(fs.existsSync(path.join(root, "CHANGELOG.md"))).toBe(false);
    });

    it("auto-runs runPipeline when imported as the CLI entrypoint", async () => {
      const runCommand = baseGitMock((command, args) => {
        if (command === "git" && args[0] === "rev-list") return { status: 0, stdout: "0\n", stderr: "" };
        return undefined;
      });
      mockUtils(runCommand);
      const scriptPath = path.join(process.cwd(), "scripts/release/run-release-pipeline.mjs");
      process.argv = ["node", scriptPath, "--json"];
      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      // importModuleStable runs the module body without a cache-bust query so the
      // `import.meta.url === pathToFileURL(process.argv[1]).href` guard matches and
      // the CLI auto-run invokes runPipeline().
      await harness.importModuleStable(SCRIPT);
      await harness.waitForCondition(() => {
        expect(stdoutSpy).toHaveBeenCalled();
      });
      const payload = JSON.parse(String(stdoutSpy.mock.calls.at(-1)?.[0] ?? "{}"));
      expect(payload.reason).toBe("no_changes_since_last_tag");
    });

  });
});
