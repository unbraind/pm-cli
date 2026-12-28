import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertInitTargetCompatibility, assertRedirectedTrackerCompatibility, type DispatchedCommand, type InitTargetSelection } from "../../../../src/cli/runtime/command-target-compatibility.js";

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
  /** Judge one command that was typed with one tracker and runs with another, or with other arguments. */
  function judgeRedirection(typed: string | undefined, path: string | undefined, line: string, dispatched: Partial<DispatchedCommand> = {}): () => void {
    vi.spyOn(process, "cwd").mockReturnValue(free);
    const [command = "", ...args] = line.split(" ");
    return () => assertRedirectedTrackerCompatibility("2026.8.7", { argv: line.split(" "), path: typed }, { command, args, options: {}, path, ...dispatched });
  }

  it("is judged by the project of the tracker it reaches", () => {
    expect(judgeRedirection(undefined, pinned, "create")).toThrow(refusal);
    expect(judgeRedirection(free, pinned, "create")).toThrow(refusal);
    expect(judgeRedirection(pinned, free, "create")).not.toThrow();
    // A read may run there, and an unchanged selection was judged before dispatch.
    expect(judgeRedirection(undefined, pinned, "list")).not.toThrow();
    expect(judgeRedirection(pinned, pinned, "create")).not.toThrow();
    vi.stubEnv("PM_ALLOW_STALE_CLI", "1");
    expect(judgeRedirection(undefined, pinned, "create")).not.toThrow();
  });

  it("counts as a write when the typed arguments or those of the handler are one", () => {
    // The stable name of a command tells more than its noun-first spelling, and an override can add a write or drop a dry run.
    expect(judgeRedirection(undefined, pinned, "workspace profile apply agile", { command: "profile", args: ["apply", "agile"] })).toThrow(refusal);
    for (const options of [{ add: ["path=a.md"] }, { addGlob: "*.md" }]) expect(judgeRedirection(undefined, pinned, "files t-1", { options })).toThrow(refusal);
    expect(judgeRedirection(undefined, pinned, "create --dry-run", { args: [], options: {} })).toThrow(refusal);
    expect(judgeRedirection(undefined, pinned, "files t-1 --add path=a.md", { args: ["t-1"], options: {} })).toThrow(refusal);
    for (const options of [{}, { add: undefined }, { add: [] }, { note: "x" }]) expect(judgeRedirection(undefined, pinned, "files t-1", { options })).not.toThrow();
    expect(judgeRedirection(undefined, pinned, "create --dry-run", { args: [], options: { dryRun: true } })).not.toThrow();
    expect(judgeRedirection(undefined, pinned, "health --no-refresh", { args: [], options: { refresh: false } })).not.toThrow();
  });

  it("stays judged by the current folder when it does not change the selected tracker", () => {
    expect(judgeRedirection(undefined, pinned, "telemetry clear")).not.toThrow();
  });
});
