import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { admitDispatchedCommand, protectIncompatibleTracker, type DispatchedCommand } from "../../../../src/cli/runtime/command-target-compatibility.js";
import { isTrackerProtected, protectTracker, runWithTrackerProtection } from "../../../../src/core/store/tracker-protection.js";

const refusal = expect.objectContaining({ context: expect.objectContaining({ code: "project_runtime_stale_mutation" }) });
let pinned: string;
let free: string;

beforeEach(async () => {
  [pinned, free] = await Promise.all(["pinned", "free"].map(async (name) => realpath(await mkdtemp(path.join(tmpdir(), `pm-target-${name}-`)))));
  await writeFile(path.join(pinned, "package.json"), JSON.stringify({ devDependencies: { "@unbrained/pm-cli": "2026.8.9" } }));
  await writeFile(path.join(free, "package.json"), "{}");
  for (const name of ["PM_PATH", "PM_ALLOW_STALE_CLI", "PM_SOURCE_WORKSPACE_ROOT", "PM_SOURCE_PM_PATH"]) vi.stubEnv(name, "");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all([pinned, free].map((root) => rm(root, { recursive: true, force: true })));
});

/** Admit a command that runs in a folder and acts on a tracker, as an executing pm that is older than the pin. */
function admit(cwd: string, pmRoot: string, line: string, options: Record<string, unknown> = {}, more: Partial<DispatchedCommand> = {}): () => void {
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  const [command = "", ...args] = line.split(" ");
  return () => admitDispatchedCommand("2026.8.7", { command, args, options, pmRoot, ...more });
}

describe("a command judged by what its handler receives", () => {
  it("counts the project of the tracker it acts on, wherever it runs (pm-vo09ia)", () => {
    expect(admit(free, pinned, "create")).toThrow(refusal);
    expect(admit(pinned, pinned, "create")).toThrow(refusal);
    expect(admit(pinned, free, "create")).not.toThrow();
    vi.stubEnv("PM_ALLOW_STALE_CLI", "1");
    expect(admit(free, pinned, "create")).not.toThrow();
    expect(protectIncompatibleTracker("2026.8.7", pinned)).toBe(false);
  });

  it("judges pm init by the folder it is given (pm-rjcxnk)", () => {
    for (const [line, options, more] of [[`init ${pinned}`], ["init", { workspace: pinned }], ["init", {}, { path: pinned }], [`init ${pinned}`, {}, { path: "" }], ["init t-", {}, { path: pinned }]] as const) {
      expect(admit(free, free, line, options, more), `${line} ${JSON.stringify([options, more])}`).toThrow(refusal);
    }
    expect(admit(pinned, pinned, "init")).toThrow(refusal);
    expect(admit(pinned, pinned, "init", { workspace: path.join(free, "sub") })).not.toThrow();
  });

  it("judges files of the current folder by its pin, and global settings by none (pm-4164wr)", () => {
    for (const [line, options] of [["changelog generate", {}], ["changelog export", { output: "notes.md" }], ["package init x", {}], ["package describe x", { output: "x.md" }], ["merge install", {}]] as const) {
      expect(admit(pinned, free, line, options), line).toThrow(refusal);
      expect(admit(free, free, line, options), line).not.toThrow();
    }
    expect(admit(free, pinned, "changelog generate")).not.toThrow();
    expect(admit(free, free, "changelog generate", { output: path.join(pinned, "docs", "NEWS.md") })).toThrow(refusal);
    for (const [line, options] of [["config global set id-prefix x", {}], ["config set telemetry-tracking off", {}], ["package install x", { global: true }], ["telemetry clear", {}]] as const) {
      expect(admit(pinned, pinned, line, options), line).not.toThrow();
    }
  });

  it.each<[string, Record<string, unknown>?]>([
    ["profile apply agile"],
    ["files t-1", { add: ["path=a.md"] }],
    ["files t-1", { addGlob: "*.md" }],
    // The handler of create reads no preview, so an override that asks for one changes nothing.
    ["create", { dryRun: false }],
    ["create", { dryRun: true }],
    ["comments t-1 text"],
    ["notes t-1 text"],
    // An operand is data, also when it reads like a switch.
    ["create Task --dry-run"],
    ["create Task -h"],
    ["files t-1 --help", { add: "path=a.md" }],
    // An override can use any spelling the handler reads, and a value that is no literal true turns no switch on.
    ["comments t-1", { text: "x" }],
    ["notes t-1", { note: "x" }],
    ["package manage", { offline: true, fix_managed_state: true }],
    ["package deactivate x", { global: "false" }],
    ["gc", { dryRun: "true" }],
    ["profile apply agile", { dry_run: true }],
    // A command that a package adds below one of pm is not declared by that one.
    ["item stamp"],
    // Nobody says what an undeclared command does.
    ["my-report"],
  ])("takes %s with the options %j for a write", (line, options) => {
    expect(admit(free, pinned, line, options)).toThrow(refusal);
  });

  it.each<[string, Record<string, unknown>?, Partial<DispatchedCommand>?]>([
    ["files t-1"],
    ["files t-1", { add: undefined, addGlob: null, remove: [], note: "x" }],
    ["gc", { dryRun: true, scope: ["index"] }],
    ["health", { refresh: false }],
    ["comments t-1", { limit: 5 }],
    ["get t-1 text"],
    ["files t-1 --add"],
    ["telemetry clear"],
    ["my-report", { since: 7 }, { packageHandler: { readOnly: true } }],
    ["create Task x", {}, { packageHandler: { readOnly: true } }],
    ["templates list", {}, { packageHandler: { readOnly: false } }],
    ["changelog audit", {}, { packageHandler: { readOnly: false } }],
  ])("lets %s with the options %j read there, and protects the tracker", (line, options, more) => {
    runWithTrackerProtection(() => {
      admit(free, pinned, line, options, more)();
      expect(isTrackerProtected(pinned)).toBe(true);
      expect(isTrackerProtected(free)).toBe(false);
    });
  });

  it("asks a package that takes over a command of pm what its own handler does", () => {
    expect(admit(free, pinned, "list")).not.toThrow();
    expect(admit(free, pinned, "list", {}, { packageHandler: { readOnly: false } })).toThrow(refusal);
    expect(admit(free, pinned, "templates save x", {}, { packageHandler: { readOnly: false } })).toThrow(refusal);
    // What the command itself names stays a place it writes to.
    expect(admit(free, free, "package describe x", { output: path.join(pinned, "x.json") }, { packageHandler: { readOnly: false } })).toThrow(refusal);
  });

  it("offers the preview of the refused command, and names reads that run (GH-1938)", () => {
    const steps = (line: string, more: Partial<DispatchedCommand> = {}): string[] => {
      try {
        admit(free, pinned, line, {}, more)();
      } catch (error) {
        return (error as { context: { nextSteps: string[] } }).context.nextSteps;
      }
      return [];
    };
    expect(steps("gc")).toEqual([
      expect.stringContaining("project's installed @unbrained/pm-cli 2026.8.9"),
      expect.stringContaining("run it again with --dry-run; it then writes nothing"),
      expect.stringContaining("such as pm health, pm list and pm get, run without an override"),
      expect.stringContaining("PM_ALLOW_STALE_CLI=1"),
    ]);
    expect(steps("create Task x").join("\n")).not.toContain("--dry-run");
    // Nothing says what the handler of another package does with the flag.
    expect(steps("gc", { packageHandler: { readOnly: false } }).join("\n")).not.toContain("--dry-run");
    expect(steps("create Task x")).toHaveLength(3);
  });
});

describe("the protection of a tracker", () => {
  it("comes from the pin of the project", () => {
    runWithTrackerProtection(() => {
      expect(protectIncompatibleTracker("2026.8.7", free)).toBe(false);
      expect(protectIncompatibleTracker("2026.8.7", pinned)).toBe(true);
      expect(isTrackerProtected(pinned)).toBe(true);
    });
  });

  it("holds for one invocation, by the folder and not by its name", async () => {
    const link = path.join(free, "link");
    await symlink(pinned, link, "junction");
    protectTracker(pinned);
    expect(isTrackerProtected(pinned)).toBe(false);
    runWithTrackerProtection(() => {
      protectTracker(link);
      expect(isTrackerProtected(pinned)).toBe(true);
      expect(isTrackerProtected(`${pinned}${path.sep}.`)).toBe(true);
      runWithTrackerProtection(() => expect(isTrackerProtected(pinned)).toBe(false));
    });
    expect(isTrackerProtected(pinned)).toBe(false);
  });
});
