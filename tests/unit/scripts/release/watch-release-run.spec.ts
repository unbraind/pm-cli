/** Tests the bounded restart of publish jobs GitHub gave no hosted runner (pm-2ispk7). */
import type * as ChildProcess from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { endedWithoutRunner, failedOnlyWithoutRunner, MAX_RUNNER_RETRIES, RUNNER_RETRY_DELAY_MS, WATCH_LIMIT_MS, watchReleaseRun } from "../../../../scripts/release/watch-release-run.mjs";

const transport = vi.hoisted(() => ({ execFileSync: vi.fn(), spawnSync: vi.fn() }));
const timers = vi.hoisted(() => ({ setTimeout: vi.fn(async () => undefined) }));
vi.mock("node:child_process", () => transport);
vi.mock("node:timers/promises", () => timers);
afterEach(() => { vi.restoreAllMocks(); transport.execFileSync.mockReset(); transport.spawnSync.mockReset(); });

const unplaced = { name: "Bun (macos-latest)", conclusion: "cancelled", steps: [] };
const passed = { name: "Bun (windows-latest)", conclusion: "success", steps: [{ name: "Setup Bun" }] };
const skipped = { name: "Publish", conclusion: "skipped", steps: [] };
const failed = { name: "Publish", conclusion: "failure", steps: [{ name: "Publish to npm" }] };
const shortage = { attempt: 1, status: "completed", conclusion: "failure", jobs: [unplaced, passed, skipped] };

/** Run the watcher over scripted exit statuses and run states, recording every GitHub call and wait. One watch takes `took`, one call `call`. */
async function watching(statuses: number[], run: unknown = shortage, read?: (args: string[]) => string, took = 0, call = 0) {
  const calls: string[] = [];
  const waits: number[] = [];
  const lines: string[] = [];
  const limits: number[] = [];
  let [time, restarts] = [1_000, 0];
  const status = await watchReleaseRun({
    runId: "42",
    watch: (id: string, limit: number) => { calls.push(`watch ${id}`); limits.push(limit); time += took; return statuses.shift()!; },
    read: read ?? ((args: string[]) => {
      time += call;
      calls.push(args.join(" "));
      restarts += Number(args[1] === "rerun");
      return JSON.stringify({ ...(run as object), attempt: 1 + restarts });
    }),
    wait: async (ms: number) => { waits.push(ms); time += ms; },
    clock: () => time,
    write: (line: string) => { lines.push(line); },
  } as never);
  return { status, calls, waits, lines, limits };
}

describe("watch-release-run", () => {
  it("tells a job that never started from one that ran", () => {
    expect([unplaced, passed, skipped, failed, { conclusion: "cancelled", steps: [{}] }, { conclusion: "cancelled" }, null].map(endedWithoutRunner)).toEqual([true, false, false, false, false, false, false]);
    expect(failedOnlyWithoutRunner(shortage)).toBe(true);
    for (const run of [
      { ...shortage, conclusion: "cancelled" },
      { ...shortage, status: "in_progress" },
      { ...shortage, jobs: [unplaced, failed] },
      { ...shortage, jobs: [unplaced, null] },
      { ...shortage, jobs: [passed] },
      { ...shortage, jobs: "none" },
      null,
    ]) expect(failedOnlyWithoutRunner(run), JSON.stringify(run)).toBe(false);
  });

  it("leaves a run that passes alone", async () => {
    expect(await watching([0])).toEqual({ status: 0, calls: ["watch 42"], waits: [], lines: [], limits: [WATCH_LIMIT_MS] });
  });

  it("starts jobs without a runner again and reports the run that follows", async () => {
    const { status, calls, waits, lines } = await watching([1, 0]);
    expect(status).toBe(0);
    const view = "run view 42 --json attempt,status,conclusion,jobs";
    expect(calls).toEqual(["watch 42", view, view, "run rerun 42 --failed", view, "watch 42"]);
    expect(waits).toEqual([RUNNER_RETRY_DELAY_MS]);
    expect(lines).toEqual(["No hosted runner for: Bun (macos-latest). Starting them again after a wait (1 of 3)."]);
  });

  it("gives up after the last retry with the watch's own status", async () => {
    const { status, calls } = await watching(Array.from({ length: MAX_RUNNER_RETRIES + 1 }, () => 7));
    expect(status).toBe(7);
    expect(calls.filter((call) => call.startsWith("run rerun"))).toHaveLength(MAX_RUNNER_RETRIES);
  });

  it("watches again only once GitHub shows the new attempt, and gives up looking after five minutes", async () => {
    for (const [hidden, looks] of [[3, 3], [99, 15]] as const) {
      let since = -1;
      const read = (args: string[]) => {
        if (since >= 0 || args[1] === "rerun") since += 1;
        return JSON.stringify({ ...shortage, attempt: since > hidden ? 2 : 1 });
      };
      const { status, waits } = await watching([1, 0], shortage, read);
      expect({ status, waits }).toEqual({ status: 0, waits: [RUNNER_RETRY_DELAY_MS, ...Array.from({ length: looks }, () => 20_000)] });
    }
  });

  it("starts nothing again once its time is up, and tells the watch what is left of it", async () => {
    const minutes = 60_000;
    const { status, calls, limits } = await watching([7, 7, 7, 7], shortage, undefined, 115 * minutes);
    expect(status).toBe(7);
    expect(limits).toEqual([WATCH_LIMIT_MS, WATCH_LIMIT_MS - 120 * minutes]);
    expect(calls.filter((call) => call.startsWith("run rerun"))).toHaveLength(1);
    // Calls that use up the rest of the time end the watch before a restart, and the looks for a new attempt after one.
    const left = (rest: number, call: number) => watching([7, 7], shortage, undefined, WATCH_LIMIT_MS - RUNNER_RETRY_DELAY_MS - rest, call);
    const reruns = (calls: string[]) => calls.filter((call) => call.startsWith("run rerun")).length;
    const late = await left(20_000, 10_000);
    expect({ status: late.status, reruns: reruns(late.calls), limits: late.limits }).toEqual({ status: 7, reruns: 0, limits: [WATCH_LIMIT_MS] });
    // gh refuses a limit of zero, so a last watch gets one millisecond.
    const last = await left(25_000, 10_000);
    expect({ reruns: reruns(last.calls), waits: last.waits, limits: last.limits }).toEqual({ reruns: 1, waits: [RUNNER_RETRY_DELAY_MS], limits: [WATCH_LIMIT_MS, 1] });
    const hidden = (rest: number) => watching([7, 7], shortage, () => JSON.stringify(shortage), WATCH_LIMIT_MS - RUNNER_RETRY_DELAY_MS - rest);
    expect((await hidden(50_000)).waits).toEqual([RUNNER_RETRY_DELAY_MS, 20_000, 20_000]);
  });

  it.each([
    ["a step failed", { ...shortage, jobs: [unplaced, failed] }],
    ["somebody cancelled the run", { ...shortage, conclusion: "cancelled" }],
  ])("never starts it again when %s", async (_name, run) => {
    const { status, calls, waits } = await watching([1], run);
    expect({ status, waits }).toEqual({ status: 1, waits: [] });
    expect(calls).toEqual(["watch 42", "run view 42 --json attempt,status,conclusion,jobs"]);
  });

  it.each([
    ["failed a step", { ...shortage, attempt: 2, jobs: [failed] }],
    ["was cancelled", { ...shortage, attempt: 2, conclusion: "cancelled" }],
    ["is short of runners too", { ...shortage, attempt: 2 }],
  ])("never restarts on the first look when the attempt after the wait %s", async (_name, second) => {
    const runs: unknown[] = [shortage, second];
    const calls: string[] = [];
    const read = (args: string[]) => { calls.push(args[1]!); return JSON.stringify(runs.shift()); };
    expect((await watching([1, 0], shortage, read)).status).toBe(0);
    expect(calls).toEqual(["view", "view"]);
  });

  it("counts only the restarts it asked for, not those of somebody else", async () => {
    let attempt = 0;
    const calls: string[] = [];
    // Every look at the run finds a newer attempt until the third, so somebody restarts it twice during the wait.
    const read = (args: string[]) => {
      calls.push(args[1]!);
      attempt += Number(args[1] === "rerun" || calls.length <= 4);
      return JSON.stringify({ ...shortage, attempt });
    };
    expect((await watching(Array.from({ length: MAX_RUNNER_RETRIES + 3 }, () => 7), shortage, read)).status).toBe(7);
    expect(calls.filter((call) => call === "rerun")).toHaveLength(MAX_RUNNER_RETRIES);
  });

  it("ends the watch when the second look at the same attempt shows a failed step", async () => {
    const runs: unknown[] = [shortage, { ...shortage, jobs: [unplaced, failed] }];
    const calls: string[] = [];
    const read = (args: string[]) => { calls.push(args[1]!); return JSON.stringify(runs.shift()); };
    expect((await watching([6, 0], shortage, read)).status).toBe(6);
    expect(calls).toEqual(["view", "view"]);
  });

  it("keeps the failure when GitHub can't be asked", async () => {
    for (const error of [new Error("HTTP 502"), "offline"]) {
      const read = vi.fn(() => { throw error; });
      const { status, lines } = await watching([3], shortage, read);
      expect({ status, lines }).toEqual({ status: 3, lines: [`Could not start the run again: ${error instanceof Error ? error.message : error}`] });
    }
  });

  it("follows and restarts the run through gh itself, and counts a watch that was killed as failed", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    transport.spawnSync.mockReturnValueOnce({ status: null }).mockReturnValueOnce({ status: 0 });
    const views = [shortage, shortage, undefined, { ...shortage, attempt: 2 }];
    transport.execFileSync.mockImplementation(() => JSON.stringify(views.shift() ?? {}));
    expect(await watchReleaseRun({ runId: "42" })).toBe(0);
    expect(timers.setTimeout.mock.calls).toEqual([[RUNNER_RETRY_DELAY_MS]]);
    expect(transport.spawnSync.mock.calls.map(([command, args]) => [command, args])).toEqual(Array.from({ length: 2 }, () => ["gh", ["run", "watch", "42", "--compact", "--exit-status", "--interval", "30"]]));
    for (const [, , options] of transport.spawnSync.mock.calls) {
      expect((options as { timeout: number }).timeout).toBeGreaterThan(WATCH_LIMIT_MS - 60_000);
      expect((options as { timeout: number }).timeout).toBeLessThanOrEqual(WATCH_LIMIT_MS);
    }
    expect(transport.execFileSync.mock.calls.map(([command, args]) => [command, (args as string[]).slice(0, 3).join(" ")])).toEqual([["gh", "run view 42"], ["gh", "run view 42"], ["gh", "run rerun 42"], ["gh", "run view 42"]]);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("refuses anything but a run id", async () => {
    for (const runId of [undefined, "", "--repo", "42x"]) await expect(watchReleaseRun({ runId } as never)).rejects.toThrow("Usage: watch-release-run.mjs <run id>");
  });

  it.skipIf(process.platform === "win32")("passes the real gh status through as a command", async () => {
    const { spawnSync } = await vi.importActual<typeof ChildProcess>("node:child_process");
    const root = mkdtempSync(path.join(tmpdir(), "pm-watch-release-"));
    try {
      const gh = path.join(root, "gh");
      writeFileSync(gh, `#!/bin/sh\necho "$@" >> "${root}/calls"\nif [ "$2" = view ]; then echo '${JSON.stringify({ ...shortage, jobs: [failed] })}'; exit 0; fi\nexit 5\n`);
      chmodSync(gh, 0o755);
      const result = spawnSync(process.execPath, [path.resolve("scripts/release/watch-release-run.mjs"), "42"], { encoding: "utf8", env: { ...process.env, PATH: `${root}${path.delimiter}${process.env.PATH}` } });
      expect(result.status).toBe(5);
      expect(readFileSync(path.join(root, "calls"), "utf8").trim().split("\n")).toEqual(["run watch 42 --compact --exit-status --interval 30", "run view 42 --json attempt,status,conclusion,jobs"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
