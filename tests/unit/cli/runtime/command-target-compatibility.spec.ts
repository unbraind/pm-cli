import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertInitTargetCompatibility, type InitTargetSelection } from "../../../../src/cli/runtime/command-target-compatibility.js";

const refusal = expect.objectContaining({ context: expect.objectContaining({ code: "project_runtime_stale_mutation" }) });
let pinned: string;
let free: string;

/** Judge one init from a folder, as an executing pm that is older than the pin. */
function judge(cwd: string, selection: Partial<InitTargetSelection> = {}): () => void {
  vi.spyOn(process, "cwd").mockReturnValue(cwd);
  return () => assertInitTargetCompatibility("2026.8.7", { operand: undefined, mergeFence: true, ...selection });
}

const manifest = (version: string): string => JSON.stringify({ devDependencies: { "@unbrained/pm-cli": version } });

beforeEach(async () => {
  [pinned, free] = await Promise.all(["pinned", "free"].map(async (name) => realpath(await mkdtemp(path.join(tmpdir(), `pm-target-${name}-`)))));
  await writeFile(path.join(pinned, "package.json"), manifest("2026.8.9"));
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

  it("also judges a new tracker by the checkout whose Git configuration it changes", async () => {
    const own = path.join(pinned, "packages", "own");
    await Promise.all([mkdir(path.join(pinned, ".git")), mkdir(own, { recursive: true })]);
    await writeFile(path.join(own, "package.json"), manifest("2026.8.7"));
    expect(judge(pinned, { workspace: own })).toThrow(refusal);
    expect(judge(own)).toThrow(refusal);
    // Without the merge drivers, or with a tracker that is there already, the checkout stays as it is.
    expect(judge(pinned, { workspace: own, mergeFence: false })).not.toThrow();
    await mkdir(path.join(own, ".agents", "pm"), { recursive: true });
    await writeFile(path.join(own, ".agents", "pm", "settings.json"), "{}");
    expect(judge(pinned, { workspace: own })).not.toThrow();
  });
});
