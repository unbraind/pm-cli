import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * File system metadata an unprivileged test cannot produce: ownership it
 * reports for chosen paths (no chown), and links whose readlink fails as if
 * replaced between the harness's lstat and readlink.
 */
const ownership = vi.hoisted(() => ({
  overrides: new Map<string, { uid?: number; gid?: number }>(),
  linkOverrides: new Map<string, { uid?: number; gid?: number }>(),
  unreadableLinks: new Set<string>(),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const stat = (async (target: string, ...rest: unknown[]) => {
    const info = await (actual.stat as (...args: unknown[]) => Promise<object>)(target, ...rest);
    const override = ownership.overrides.get(path.resolve(String(target)));
    return override === undefined ? info : Object.assign(Object.create(Object.getPrototypeOf(info) as object) as object, info, override);
  }) as typeof actual.stat;
  // A link's own ownership, as lchown leaves it, reported by lstat without touching what the link reaches.
  const lstat = (async (target: string, ...rest: unknown[]) => {
    const info = await (actual.lstat as (...args: unknown[]) => Promise<object>)(target, ...rest);
    const override = ownership.linkOverrides.get(path.resolve(String(target)));
    return override === undefined ? info : Object.assign(Object.create(Object.getPrototypeOf(info) as object) as object, info, override);
  }) as typeof actual.lstat;
  const readlink = (async (target: string, ...rest: unknown[]) => {
    if (ownership.unreadableLinks.has(path.resolve(String(target)))) throw Object.assign(new Error("EINVAL: invalid argument, readlink"), { code: "EINVAL" });
    return (actual.readlink as (...args: unknown[]) => Promise<string>)(target, ...rest);
  }) as typeof actual.readlink;
  return { ...actual, default: { ...actual, stat, lstat, readlink }, stat, lstat, readlink };
});

const { fingerprintTrackerState, trackerStateChanged } = await import("../../../../src/sdk/extension/harness-read-surfaces.js");

describe("harness tracker fingerprints count ownership (Codex review round 29 of PR #1815)", () => {
  const roots: string[] = [];
  afterEach(async () => {
    ownership.overrides.clear();
    ownership.linkOverrides.clear();
    ownership.unreadableLinks.clear();
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it("counts a group or owner change of a file, a directory or the root, but not of nothing", async () => {
    const pmRoot = await mkdtemp(path.join(os.tmpdir(), "pm-harness-owner-"));
    roots.push(pmRoot);
    await mkdir(path.join(pmRoot, "history"));
    await writeFile(path.join(pmRoot, "settings.json"), "{}\n");
    const before = await fingerprintTrackerState(pmRoot);
    expect(await fingerprintTrackerState(pmRoot)).toBe(before);
    for (const [target, change] of [
      ["settings.json", { gid: 4242 }],
      ["settings.json", { uid: 4242 }],
      ["history", { gid: 4242 }],
      [".", { gid: 4242 }],
    ] as const) {
      ownership.overrides.set(path.resolve(pmRoot, target), change);
      expect(trackerStateChanged(before, await fingerprintTrackerState(pmRoot)), `${target} ${JSON.stringify(change)}`).toBe(true);
      ownership.overrides.clear();
    }
    expect(await fingerprintTrackerState(pmRoot)).toBe(before);
  });

  it("still exempts a readable runtime directory a read creates, whatever its owner", async () => {
    const pmRoot = await mkdtemp(path.join(os.tmpdir(), "pm-harness-owner-"));
    roots.push(pmRoot);
    const before = await fingerprintTrackerState(pmRoot);
    await mkdir(path.join(pmRoot, "runtime"));
    ownership.overrides.set(path.resolve(pmRoot, "runtime"), { uid: 4242, gid: 4343 });
    expect(trackerStateChanged(before, await fingerprintTrackerState(pmRoot))).toBe(false);
  });

  // Windows creates symbolic links only with Developer Mode or elevation (CodeRabbit review).
  it.skipIf(process.platform === "win32")("treats a symlinked root whose link cannot be read as unobserved, never as a crash (CodeRabbit review of PR #1815)", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "pm-harness-link-"));
    roots.push(parent);
    await mkdir(path.join(parent, "target"));
    const pmRoot = path.join(parent, "pm");
    await symlink(path.join(parent, "target"), pmRoot);
    const readable = await fingerprintTrackerState(pmRoot);
    expect(readable).toContain(`./->${path.join(parent, "target")}`);
    ownership.unreadableLinks.add(path.resolve(pmRoot));
    const first = await fingerprintTrackerState(pmRoot);
    expect(first).toContain("./->:unobserved:");
    expect(trackerStateChanged(first, await fingerprintTrackerState(pmRoot))).toBe(true);
  });

  it.skipIf(process.platform === "win32")("counts regrouping only a link, inside the tracker or as the tracker root (Codex review round 30 of PR #1815)", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "pm-harness-lchown-"));
    roots.push(parent);
    await mkdir(path.join(parent, "target"));
    await writeFile(path.join(parent, "target", "settings.json"), "{}\n");
    await symlink("settings.json", path.join(parent, "target", "settings-link.json"));
    const pmRoot = path.join(parent, "pm");
    await symlink(path.join(parent, "target"), pmRoot);
    const before = await fingerprintTrackerState(pmRoot);
    for (const link of [path.join(pmRoot, "settings-link.json"), pmRoot]) {
      ownership.linkOverrides.set(path.resolve(link), { gid: 4242 });
      expect(trackerStateChanged(before, await fingerprintTrackerState(pmRoot)), link).toBe(true);
      ownership.linkOverrides.clear();
    }
    expect(await fingerprintTrackerState(pmRoot)).toBe(before);
  });
});
