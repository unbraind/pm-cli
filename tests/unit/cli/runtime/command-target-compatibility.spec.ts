import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SOURCE_CONTEXT_ACCESS_ENV, SOURCE_CONTEXT_WRITE_OVERRIDE_ENV } from "../../../../src/sdk/environment/source-context.js";
import { assertCommandTargetCompatibility } from "../../../../src/cli/runtime/command-target-compatibility.js";

const refusal = expect.objectContaining({ context: expect.objectContaining({ code: "project_runtime_stale_mutation" }) });
let pinned: string;
let free: string;

/** Judge one parsed command from a folder, as an executing pm that is older than the pin. */
function judge(cwd: string, commandPath: string, target: { args?: string[]; options?: Record<string, unknown>; path?: string } = {}): Promise<void> {
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  return assertCommandTargetCompatibility("2026.8.7", { commandPath, args: [], options: {}, ...target });
}

beforeEach(async () => {
  [pinned, free] = await Promise.all(["pinned", "free"].map(async (name) => realpath(await mkdtemp(path.join(tmpdir(), `pm-target-${name}-`)))));
  await writeFile(path.join(pinned, "package.json"), JSON.stringify({ devDependencies: { "@unbrained/pm-cli": "2026.8.9" } }));
  await writeFile(path.join(free, "package.json"), "{}");
  for (const name of ["PM_PATH", "PM_ALLOW_STALE_CLI", "PM_SOURCE_WORKSPACE_ROOT", "PM_SOURCE_PM_PATH"]) vi.stubEnv(name, "");
  for (const name of [SOURCE_CONTEXT_ACCESS_ENV, SOURCE_CONTEXT_WRITE_OVERRIDE_ENV]) vi.stubEnv(name, undefined);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all([pinned, free].map((root) => rm(root, { recursive: true, force: true })));
});

describe("commands with a target of their own (pm-rjcxnk)", () => {
  it("judges pm init by the folder its parsed arguments name", async () => {
    for (const target of [{ args: [pinned] }, { options: { workspace: pinned } }, { path: pinned }, { path: "", args: [pinned] }, { args: ["t-"], path: pinned }]) {
      await expect(judge(free, "init", target), JSON.stringify(target)).rejects.toThrow(refusal);
    }
    await expect(judge(pinned, "init")).rejects.toThrow(refusal);
    await expect(judge(pinned, "init", { args: ["t-"] })).rejects.toThrow(refusal);
    await expect(judge(pinned, "init", { options: { workspace: path.join(free, "sub") } })).resolves.toBeUndefined();
    vi.stubEnv("PM_ALLOW_STALE_CLI", "1");
    await expect(judge(pinned, "init")).resolves.toBeUndefined();
  });

  it("judges pm merge install by the source project that a sandbox inherits", async () => {
    vi.stubEnv("PM_PATH", path.join(free, ".agents", "pm"));
    vi.stubEnv("PM_SOURCE_WORKSPACE_ROOT", pinned);
    vi.stubEnv("PM_SOURCE_PM_PATH", path.join(pinned, ".agents", "pm"));
    await expect(judge(free, "merge", { args: ["install"] })).rejects.toThrow(refusal);
    await expect(judge(free, "merge", { args: ["install"], options: { dryRun: true } })).resolves.toBeUndefined();
    await expect(judge(free, "merge", { args: ["install"], path: free })).resolves.toBeUndefined();
  });

  it("leaves every other command to the check before dispatch", async () => {
    await expect(judge(pinned, "create")).resolves.toBeUndefined();
    await expect(judge(pinned, "merge", { args: ["reconcile"] })).resolves.toBeUndefined();
  });
});
