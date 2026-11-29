/** Tests the bounded once-per-UTC-day re-preparation after the default branch advanced (pm-td81nb). */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cli, main, RE_PREPARATION_ORIGIN, rePrepareRelease } from "../../../../scripts/release/re-prepare-release.mjs";

const transport = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFileSync: transport }));
afterEach(() => { transport.mockReset(); });

const now = new Date("2026-11-29T05:22:00Z");
const base = { repository: "owner/repo", defaultBranch: "main", now };

/** A census transport answering the runs listing and recording every dispatch. */
function census(rows: Array<Record<string, unknown>>) {
  return vi.fn((args: string[]) => {
    if (args[0] === "api") return JSON.stringify([{ total_count: rows.length, workflow_runs: rows }]);
    return "";
  });
}

describe("re-prepare release", () => {
  it.each(["native_schedule", "morning_dispatcher", "blocker_retry"])("dispatches one fresh candidate for an advanced %s run", (origin) => {
    const read = census([{ id: 7, display_title: "Auto Release (morning_dispatcher)" }]);
    expect(rePrepareRelease({ ...base, origin, read })).toEqual({ repository: "owner/repo", origin, day: "2026-11-29", outcome: "dispatched" });
    const listing = read.mock.calls[0]?.[0] ?? [];
    expect(listing[1]).toBe("repos/owner/repo/actions/workflows/auto-release.yml/runs?event=workflow_dispatch&branch=main&created=%3E%3D2026-11-29T00%3A00%3A00Z&per_page=100");
    expect(read).toHaveBeenLastCalledWith([
      "workflow", "run", "auto-release.yml", "--repo", "owner/repo", "--ref", "main",
      "-f", "push=true", "-f", "dry_run=false", "-f", "telemetry_mode=off", "-f", `trigger_origin=${RE_PREPARATION_ORIGIN}`,
    ]);
  });

  it("never dispatches a second re-preparation on the same UTC day, whatever the earlier run's state", () => {
    const read = census([{ id: 9, head_branch: "main", display_title: "Auto Release (re_preparation)", status: "queued" }]);
    expect(rePrepareRelease({ ...base, origin: "morning_dispatcher", read })).toMatchObject({ outcome: "already_attempted", previous_run_id: 9 });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("spends no allowance on a re-preparation the job guard skipped", () => {
    const read = census([{ id: 11, head_branch: "main", display_title: "Auto Release (re_preparation)", status: "completed", conclusion: "skipped" }]);
    expect(rePrepareRelease({ ...base, origin: "native_schedule", read }).outcome).toBe("dispatched");
  });

  it("spends no allowance on a re-preparation dispatched on another branch", () => {
    const read = census([{ id: 10, head_branch: "test/workflow", display_title: "Auto Release (re_preparation)", status: "completed" }]);
    expect(rePrepareRelease({ ...base, origin: "morning_dispatcher", read }).outcome).toBe("dispatched");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it.each([RE_PREPARATION_ORIGIN, "operator", undefined])("refuses origin %s without reading or dispatching", (origin) => {
    const read = census([]);
    expect(rePrepareRelease({ ...base, origin, read })).toMatchObject({ outcome: "not_eligible", origin: origin ?? null });
    expect(read).not.toHaveBeenCalled();
  });

  it("fails closed on invalid identities and an incomplete census", () => {
    expect(() => rePrepareRelease({ ...base, repository: "../bad", origin: "morning_dispatcher", read: census([]) })).toThrow("repository");
    expect(() => rePrepareRelease({ ...base, repository: undefined as unknown as string, origin: "morning_dispatcher", read: census([]) })).toThrow("repository");
    expect(() => rePrepareRelease({ ...base, defaultBranch: "-main", origin: "morning_dispatcher", read: census([]) })).toThrow("default branch");
    expect(() => rePrepareRelease({ ...base, defaultBranch: undefined as unknown as string, origin: "morning_dispatcher", read: census([]) })).toThrow("default branch");
    const truncated = vi.fn(() => JSON.stringify([{ total_count: 2, workflow_runs: [{ id: 1 }] }]));
    expect(() => rePrepareRelease({ ...base, origin: "morning_dispatcher", read: truncated })).toThrow("Incomplete");
    expect(truncated).toHaveBeenCalledTimes(1);
  });

  it("writes the outcome as a step output, as unavailable when the census or dispatch fails", () => {
    const root = mkdtempSync(path.join(tmpdir(), "pm-re-prepare-"));
    try {
      const output = path.join(root, "output");
      writeFileSync(output, "");
      const env = { GITHUB_REPOSITORY: "owner/repo", RELEASE_TRIGGER_ORIGIN: "morning_dispatcher", DEFAULT_BRANCH: "main", GITHUB_OUTPUT: output };
      expect(main(env, census([])).outcome).toBe("dispatched");
      expect(main(env, vi.fn(() => { throw new Error("HTTP 403"); }))).toEqual({ outcome: "unavailable", error: "HTTP 403" });
      expect(main(env, vi.fn(() => { throw "offline"; }))).toEqual({ outcome: "unavailable", error: "offline" });
      expect(readFileSync(output, "utf8")).toBe("outcome=dispatched\noutcome=unavailable\noutcome=unavailable\n");
      expect(main({ ...env, GITHUB_OUTPUT: "", RELEASE_TRIGGER_ORIGIN: "operator" }, census([])).outcome).toBe("not_eligible");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("exits 1 only when the census or dispatch was unavailable, through the function and the real entrypoint", async () => {
    const lines: string[] = [];
    const env = { GITHUB_REPOSITORY: "owner/repo", RELEASE_TRIGGER_ORIGIN: "morning_dispatcher", DEFAULT_BRANCH: "main" };
    expect(cli(env, census([]), (line) => lines.push(line))).toBe(0);
    expect(cli(env, vi.fn(() => { throw new Error("HTTP 502"); }), (line) => lines.push(line))).toBe(1);
    expect(lines.map((line) => JSON.parse(line).outcome)).toEqual(["dispatched", "unavailable"]);
    const { spawnSync } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const script = path.resolve("scripts/release/re-prepare-release.mjs");
    const run = (extra: Record<string, string>) => spawnSync(process.execPath, [script], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", DEFAULT_BRANCH: "main", ...extra } });
    const skipped = run({ GITHUB_REPOSITORY: "owner/repo", RELEASE_TRIGGER_ORIGIN: "operator" });
    expect(skipped.status).toBe(0);
    expect(JSON.parse(skipped.stdout)).toMatchObject({ outcome: "not_eligible" });
    const refused = run({ GITHUB_REPOSITORY: "../bad", RELEASE_TRIGGER_ORIGIN: "morning_dispatcher" });
    expect(refused.status).toBe(1);
    expect(JSON.parse(refused.stdout)).toEqual({ outcome: "unavailable", error: "Invalid repository." });
    expect(cli({ ...env, RELEASE_TRIGGER_ORIGIN: "operator" }, census([]))).toBe(0);
  });

  it("uses a bounded gh transport by default", () => {
    transport.mockReturnValue('[{"total_count":0,"workflow_runs":[]}]');
    expect(main({ GITHUB_REPOSITORY: "owner/repo", RELEASE_TRIGGER_ORIGIN: "native_schedule", DEFAULT_BRANCH: "main" }).outcome).toBe("dispatched");
    expect(transport).toHaveBeenCalledWith("gh", expect.any(Array), expect.objectContaining({ timeout: 60000 }));
  });
});
