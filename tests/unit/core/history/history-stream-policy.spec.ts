import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as fsUtils from "../../../../src/core/fs/fs-utils.js";
import { enforceHistoryStreamPolicyForItems } from "../../../../src/core/history/history-stream-policy.js";
import {
  clearActiveExtensionHooks,
  setActiveExtensionHooks,
} from "../../../../src/core/extensions/index.js";
import { getHistoryPath } from "../../../../src/core/store/paths.js";
import { protectTracker, runWithTrackerProtection } from "../../../../src/core/store/tracker-protection.js";
import { SETTINGS_DEFAULTS } from "../../../../src/core/shared/constants.js";
import type { PmSettings } from "../../../../src/types/index.js";

const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  clearActiveExtensionHooks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function trackerRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "pm-stream-policy-"));
  roots.push(root);
  await mkdir(path.join(root, "history"), { recursive: true });
  return root;
}

function settings(missingStream: "auto_create" | "strict_error"): PmSettings {
  return {
    ...SETTINGS_DEFAULTS,
    history: { ...SETTINGS_DEFAULTS.history, missing_stream: missingStream },
  } as PmSettings;
}

describe("history stream policy probes (GH-1664)", () => {
  it("creates only the streams still missing when their turn comes, in sorted order", async () => {
    const pmRoot = await trackerRoot();
    await writeFile(getHistoryPath(pmRoot, "pm-present"), "");
    const written: string[] = [];
    setActiveExtensionHooks({
      beforeCommand: [],
      afterCommand: [],
      onRead: [],
      onIndex: [],
      onWrite: [
        {
          layer: "project",
          name: "creates-the-next-stream",
          run: async (context) => {
            written.push(path.basename(context.path));
            // An earlier creation's hook creates a later missing stream.
            if (context.path.endsWith("pm-a.jsonl")) await writeFile(getHistoryPath(pmRoot, "pm-b"), "");
          },
        },
      ],
    });
    const result = await enforceHistoryStreamPolicyForItems({
      pmRoot,
      settings: settings("auto_create"),
      itemIds: ["pm-c", "pm-b", "pm-present", "pm-a", " ", "pm-a"],
      commandLabel: "activity",
    });
    expect(result.auto_created_ids).toEqual(["pm-a", "pm-c"]);
    expect(result.warnings).toEqual(["history_stream_auto_created:pm-a", "history_stream_auto_created:pm-c"]);
    expect(written).toEqual(["pm-a.jsonl", "pm-c.jsonl"]);
    await expect(stat(getHistoryPath(pmRoot, "pm-b"))).resolves.toBeTruthy();
  });

  it("reports a missing stream and leaves it in a tracker this pm must not change (pm-cqbh53)", async () => {
    const pmRoot = await trackerRoot();
    const enforce = (missing: "auto_create" | "strict_error") => enforceHistoryStreamPolicyForItems({ pmRoot, settings: settings(missing), itemIds: ["pm-a", "pm-b"], commandLabel: "activity" });
    await runWithTrackerProtection(async () => {
      protectTracker(pmRoot);
      expect(await enforce("auto_create")).toEqual({ auto_created_ids: [], warnings: ["history_stream_missing:pm-a", "history_stream_missing:pm-b"] });
      await expect(enforce("strict_error")).rejects.toThrow("pm-a");
    });
    await expect(stat(getHistoryPath(pmRoot, "pm-a"))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await enforce("auto_create")).auto_created_ids).toEqual(["pm-a", "pm-b"]);
  });

  it("recreates a later stream that an earlier creation's write hook removed", async () => {
    const pmRoot = await trackerRoot();
    await writeFile(getHistoryPath(pmRoot, "pm-c"), "");
    setActiveExtensionHooks({
      beforeCommand: [], afterCommand: [], onRead: [], onIndex: [],
      onWrite: [{ layer: "project", name: "removes-a-later-stream", run: async (context) => {
        if (context.path.endsWith("pm-a.jsonl")) await rm(getHistoryPath(pmRoot, "pm-c"));
      } }],
    });
    const result = await enforceHistoryStreamPolicyForItems({ pmRoot, settings: settings("auto_create"), itemIds: ["pm-a", "pm-c"], commandLabel: "stats" });
    expect(result.auto_created_ids).toEqual(["pm-a", "pm-c"]);
    await expect(stat(getHistoryPath(pmRoot, "pm-c"))).resolves.toBeTruthy();
  });

  it("does not report a stream another writer created after the bulk probe", async () => {
    const pmRoot = await trackerRoot();
    const probes = new Map<string, number>();
    const actual = fsUtils.pathExists;
    vi.spyOn(fsUtils, "pathExists").mockImplementation(async (target: string) => {
      const seen = (probes.get(target) ?? 0) + 1;
      probes.set(target, seen);
      // The bulk probe sees pm-b missing; another writer creates it before its turn.
      if (target.endsWith("pm-b.jsonl") && seen === 2) await writeFile(target, "");
      return actual(target);
    });
    const result = await enforceHistoryStreamPolicyForItems({ pmRoot, settings: settings("auto_create"), itemIds: ["pm-a", "pm-b"], commandLabel: "activity" });
    expect(result.auto_created_ids).toEqual(["pm-a"]);
  });

  it("raises an invalid id's error at its own sorted turn, after earlier missing streams", async () => {
    const pmRoot = await trackerRoot();
    const ids = ["pm-a", "pm-z/escape"];
    await expect(enforceHistoryStreamPolicyForItems({ pmRoot, settings: settings("strict_error"), itemIds: ids, commandLabel: "activity" }))
      .rejects.toThrow("Missing history stream for pm-a");
    await expect(enforceHistoryStreamPolicyForItems({ pmRoot, settings: settings("auto_create"), itemIds: ids, commandLabel: "activity" }))
      .rejects.toThrow("Invalid history item id");
    await expect(stat(getHistoryPath(pmRoot, "pm-a"))).resolves.toBeTruthy();
  });

  it("re-probes streams the bulk probe found present once it had to create one", async () => {
    const pmRoot = await trackerRoot();
    await writeFile(getHistoryPath(pmRoot, "pm-c"), "");
    const actual = fsUtils.pathExists;
    let removed = false;
    let pmAProbes = 0;
    vi.spyOn(fsUtils, "pathExists").mockImplementation(async (target: string) => {
      // The second pm-a probe is its pre-creation check, after the bulk probe
      // saw pm-c present; another process removes pm-c then.
      if (target.endsWith("pm-a.jsonl") && ++pmAProbes === 2) {
        removed = true;
        await rm(getHistoryPath(pmRoot, "pm-c"));
      }
      return actual(target);
    });
    const result = await enforceHistoryStreamPolicyForItems({ pmRoot, settings: settings("auto_create"), itemIds: ["pm-a", "pm-c"], commandLabel: "activity" });
    expect(removed).toBe(true);
    expect(result.auto_created_ids).toEqual(["pm-a", "pm-c"]);
    await expect(stat(getHistoryPath(pmRoot, "pm-c"))).resolves.toBeTruthy();
  });

  it("verifies in sorted order once anything is missing, so an earlier stream removed after the bulk probe comes first", async () => {
    const pmRoot = await trackerRoot();
    const actual = fsUtils.pathExists;
    const presentAtBulkProbe = () => {
      let pmAProbes = 0;
      // pm-a looks present to the bulk probe, then is found missing: a checkout
      // removed it in between. pm-c is missing all along.
      return vi.spyOn(fsUtils, "pathExists").mockImplementation(async (target: string) => {
        if (target.endsWith("pm-a.jsonl") && ++pmAProbes === 1) return true;
        return actual(target);
      });
    };
    let spy = presentAtBulkProbe();
    await expect(enforceHistoryStreamPolicyForItems({ pmRoot, settings: settings("strict_error"), itemIds: ["pm-c", "pm-a"], commandLabel: "activity" }))
      .rejects.toThrow("Missing history stream for pm-a");
    spy.mockRestore();
    spy = presentAtBulkProbe();
    const created = await enforceHistoryStreamPolicyForItems({ pmRoot, settings: settings("auto_create"), itemIds: ["pm-c", "pm-a"], commandLabel: "activity" });
    spy.mockRestore();
    expect(created.auto_created_ids).toEqual(["pm-a", "pm-c"]);
    expect(created.warnings).toEqual(["history_stream_auto_created:pm-a", "history_stream_auto_created:pm-c"]);
  });

  it("stops probing after the first chunk that holds a missing stream under strict_error", async () => {
    const pmRoot = await trackerRoot();
    const ids = Array.from({ length: 200 }, (_, index) => `pm-${String(index).padStart(3, "0")}`);
    for (const id of ids.filter((_, index) => index !== 70)) await writeFile(getHistoryPath(pmRoot, id), "");
    const probed = new Set<string>();
    const actual = fsUtils.pathExists;
    vi.spyOn(fsUtils, "pathExists").mockImplementation(async (target: string) => {
      probed.add(path.basename(target));
      return actual(target);
    });
    await expect(enforceHistoryStreamPolicyForItems({ pmRoot, settings: settings("strict_error"), itemIds: ids, commandLabel: "activity" }))
      .rejects.toThrow("Missing history stream for pm-070");
    // Chunks of 64: pm-064..pm-127 holds the missing stream, so later chunks are never probed.
    expect(probed.has("pm-127.jsonl")).toBe(true);
    expect(probed.has("pm-128.jsonl")).toBe(false);
  });

  it("still refuses a missing stream past the early stop when the first one was created meanwhile", async () => {
    const pmRoot = await trackerRoot();
    const ids = Array.from({ length: 200 }, (_, index) => `pm-${String(index).padStart(3, "0")}`);
    for (const id of ids.filter((_, index) => index !== 70 && index !== 150)) await writeFile(getHistoryPath(pmRoot, id), "");
    const actual = fsUtils.pathExists;
    let pm070Probes = 0;
    vi.spyOn(fsUtils, "pathExists").mockImplementation(async (target: string) => {
      // Another writer creates pm-070 between the bulk probe and its turn.
      if (target.endsWith("pm-070.jsonl") && ++pm070Probes === 2) await writeFile(target, "");
      return actual(target);
    });
    await expect(enforceHistoryStreamPolicyForItems({ pmRoot, settings: settings("strict_error"), itemIds: ids, commandLabel: "activity" }))
      .rejects.toThrow("Missing history stream for pm-150");
  });

  it("probes beyond one concurrency chunk and refuses the first missing stream under strict_error", async () => {
    const pmRoot = await trackerRoot();
    const ids = Array.from({ length: 130 }, (_, index) => `pm-${String(index).padStart(3, "0")}`);
    for (const id of ids.filter((_, index) => index !== 70 && index !== 90)) {
      await writeFile(getHistoryPath(pmRoot, id), "");
    }
    await expect(
      enforceHistoryStreamPolicyForItems({ pmRoot, settings: settings("strict_error"), itemIds: ids, commandLabel: "activity" }),
    ).rejects.toThrow("Missing history stream for pm-070");
    const created = await enforceHistoryStreamPolicyForItems({ pmRoot, settings: settings("auto_create"), itemIds: ids, commandLabel: "activity" });
    expect(created.auto_created_ids).toEqual(["pm-070", "pm-090"]);
  });
});
