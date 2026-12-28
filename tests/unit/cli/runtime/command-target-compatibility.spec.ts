import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertInitTargetCompatibility, assertRedirectedTrackerCompatibility, type InitTargetSelection } from "../../../../src/cli/runtime/command-target-compatibility.js";

const refusal = expect.objectContaining({ context: expect.objectContaining({ code: "project_runtime_stale_mutation" }) });
let pinned: string;
let free: string;

/** Judge one init from a folder, as an executing pm that is older than the pin. */
function judge(cwd: string, selection: Partial<InitTargetSelection> = {}): () => void {
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  return () => assertInitTargetCompatibility("2026.8.7", { operand: undefined, ...selection });
}

beforeEach(async () => {
  [pinned, free] = await Promise.all(["pinned", "free"].map(async (name) => realpath(await mkdtemp(path.join(tmpdir(), `pm-target-${name}-`)))));
  await writeFile(path.join(pinned, "package.json"), JSON.stringify({ devDependencies: { "@unbrained/pm-cli": "2026.8.9" } }));
  await writeFile(path.join(free, "package.json"), "{}");
  for (const name of ["PM_PATH", "PM_ALLOW_STALE_CLI"]) vi.stubEnv(name, "");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all([pinned, free].map((root) => rm(root, { recursive: true, force: true })));
});

describe("the target of pm init (pm-rjcxnk)", () => {
  it("judges pm init by the folder it is given", () => {
    for (const selection of [{ operand: pinned }, { workspace: pinned }, { path: pinned }, { path: "", operand: pinned }, { operand: "t-", path: pinned }]) {
      expect(judge(free, selection), JSON.stringify(selection)).toThrow(refusal);
    }
    expect(judge(pinned)).toThrow(refusal);
    expect(judge(pinned, { operand: "t-" })).toThrow(refusal);
    expect(judge(pinned, { workspace: path.join(free, "sub") })).not.toThrow();
    vi.stubEnv("PM_ALLOW_STALE_CLI", "1");
    expect(judge(pinned)).not.toThrow();
  });
});

describe("a command that an extension sends to another tracker (pm-vo09ia)", () => {
  /** Judge one command that was typed with one tracker, or without one, and runs with another. */
  function judgeRedirection(typed: string | undefined, pmRoot: string, line: string, options: Record<string, unknown> = {}): () => void {
    vi.spyOn(process, "cwd").mockReturnValue(free);
    const [command = "", ...args] = line.split(" ");
    return () => assertRedirectedTrackerCompatibility("2026.8.7", typed, { command, args, options, pmRoot });
  }

  it("is judged by the project of the tracker it reaches", () => {
    expect(judgeRedirection(undefined, pinned, "create")).toThrow(refusal);
    expect(judgeRedirection(free, pinned, "create")).toThrow(refusal);
    expect(judgeRedirection(pinned, free, "create")).not.toThrow();
    // A read may run there, and an unchanged selection was judged before dispatch, however it is spelled.
    expect(judgeRedirection(undefined, pinned, "list")).not.toThrow();
    for (const typed of [pinned, `${pinned}${path.sep}.`, path.relative(free, pinned)]) expect(judgeRedirection(typed, pinned, "create"), typed).not.toThrow();
    vi.stubEnv("PM_ALLOW_STALE_CLI", "1");
    expect(judgeRedirection(undefined, pinned, "create")).not.toThrow();
  });

  it.each<[string, Record<string, unknown>?]>([
    ["profile apply agile"],
    ["files t-1", { add: ["path=a.md"] }],
    ["files t-1", { addGlob: "*.md" }],
    ["create", { dryRun: false }],
    ["comments t-1 text"],
    ["notes t-1 text"],
    ["create Task --dry-run"],
    ["create Task -h"],
    ["files t-1 --help", { add: "path=a.md" }],
  ])("takes %s with the options %j for a write", (line, options) => {
    expect(judgeRedirection(undefined, pinned, line, options)).toThrow(refusal);
  });

  it.each<[string, Record<string, unknown>?]>([
    ["files t-1"],
    ["files t-1", { add: undefined, addGlob: null, remove: [], note: "x" }],
    ["create", { dryRun: true }],
    ["health", { refresh: false }],
    ["comments t-1", { limit: 5 }],
    ["get t-1 text"],
    ["files t-1 --add"],
    // It is judged by the current folder, whatever tracker is selected.
    ["telemetry clear"],
  ])("lets %s with the options %j run there", (line, options) => {
    expect(judgeRedirection(undefined, pinned, line, options)).not.toThrow();
  });
});
