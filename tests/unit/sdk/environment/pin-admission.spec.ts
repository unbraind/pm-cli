import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const ROOT_MODULE = "../../../../src/core/packages/root.js";

describe("the version an admission compares", () => {
  let project: string;

  afterEach(async () => {
    vi.doUnmock(ROOT_MODULE);
    vi.unstubAllEnvs();
    await rm(project, { recursive: true, force: true });
  });

  it.each([["refuses nothing when it cannot be read", undefined, false], ["is the one of the package that runs", "2026.12.1", true]])("%s", async (_, version, refused) => {
    vi.stubEnv("PM_ALLOW_STALE_CLI", "");
    project = await mkdtemp(path.join(tmpdir(), "pm-admission-version-"));
    await writeFile(path.join(project, "package.json"), JSON.stringify({ devDependencies: { "@unbrained/pm-cli": "2099.1.1" } }));
    vi.resetModules();
    vi.doMock(ROOT_MODULE, async (original) => ({ ...(await original<object>()), resolvePmCliVersion: () => version }));
    const { admitTracker } = await import("../../../../src/sdk/runtime/pin-admission.js");
    const write = () => admitTracker(path.join(project, ".agents", "pm"), { writes: true });
    if (refused) expect(write).toThrow(/pm 2026\.12\.1 cannot mutate a project pinned to newer pm 2099\.1\.1/u);
    else expect(write).not.toThrow();
  });

  it("protects a tracker for a reader of another entry point, which is a bundle of its own", async () => {
    project = await mkdtemp(path.join(tmpdir(), "pm-admission-bundles-"));
    vi.resetModules();
    const host = await import("../../../../src/core/store/tracker-protection.js");
    vi.resetModules();
    const reader = await import("../../../../src/core/store/tracker-protection.js");
    expect(reader).not.toBe(host);
    host.runWithTrackerProtection(() => {
      host.protectTracker(project);
      expect(reader.isTrackerProtected(project)).toBe(true);
    });
    expect(reader.isTrackerProtected(project)).toBe(false);
  });
});
