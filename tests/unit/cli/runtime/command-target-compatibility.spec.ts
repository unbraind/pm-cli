import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertCommandTargetCompatibility } from "../../../../src/cli/runtime/command-target-compatibility.js";

const refusal = expect.objectContaining({ context: expect.objectContaining({ code: "project_runtime_stale_mutation" }) });
let pinned: string;
let free: string;

/** Judge one parsed command from a folder, as an executing pm that is older than the pin. */
function judge(cwd: string, commandPath: string, target: { args?: string[]; options?: Record<string, unknown>; path?: string } = {}): () => void {
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  return () => assertCommandTargetCompatibility("2026.8.7", { commandPath, args: [], options: {}, ...target });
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
  it("judges pm init by the folder its parsed arguments name", () => {
    for (const target of [{ args: [pinned] }, { options: { workspace: pinned } }, { path: pinned }, { path: "", args: [pinned] }, { args: ["t-"], path: pinned }]) {
      expect(judge(free, "init", target), JSON.stringify(target)).toThrow(refusal);
    }
    expect(judge(pinned, "init")).toThrow(refusal);
    expect(judge(pinned, "init", { args: ["t-"] })).toThrow(refusal);
    expect(judge(pinned, "init", { options: { workspace: path.join(free, "sub") } })).not.toThrow();
    vi.stubEnv("PM_ALLOW_STALE_CLI", "1");
    expect(judge(pinned, "init")).not.toThrow();
  });

  it("leaves every other command to the check before dispatch", () => {
    expect(judge(pinned, "create")).not.toThrow();
    expect(judge(pinned, "merge", { args: ["reconcile"] })).not.toThrow();
  });
});
