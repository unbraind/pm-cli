/** Tests the bounded restart of publish jobs GitHub gave no hosted runner (pm-2ispk7). */
import type * as ChildProcess from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { endedWithoutRunner, failedOnlyWithoutRunner, LOOK_INTERVAL_MS, MAX_FAILED_LOOKS, MAX_RUNNER_RETRIES, RESTART_NEEDS_MS, RUNNER_RETRY_DELAY_MS, WATCH_LIMIT_MS, watchReleaseRun } from "../../../../scripts/release/watch-release-run.mjs";

const transport = vi.hoisted(() => ({ execFileSync: vi.fn() }));
const timers = vi.hoisted(() => ({ setTimeout: vi.fn(async () => undefined) }));
vi.mock("node:child_process", () => transport);
vi.mock("node:timers/promises", () => timers);
afterEach(() => { vi.restoreAllMocks(); transport.execFileSync.mockReset(); });

const MINUTE = 60_000;
const VIEW = "run view 42 --json attempt,status,conclusion,jobs";
const unplaced = { name: "Bun (macos-latest)", status: "completed", conclusion: "cancelled", steps: [] };
const passed = { name: "Bun (windows-latest)", status: "completed", conclusion: "success", steps: [{ name: "Setup Bun" }] };
const skipped = { name: "Publish", status: "completed", conclusion: "skipped", steps: [] };
const failed = { name: "Publish", status: "completed", conclusion: "failure", steps: [{ name: "Publish to npm" }] };
const shortage = { conclusion: "failure", jobs: [unplaced, passed, skipped] };
const success = { conclusion: "success", jobs: [passed] };

/** How an attempt ends, after how long, and from when somebody else started it rather than the watch. */
interface Attempt { conclusion: string; jobs: unknown[]; takes?: number; startedAt?: number }

/** Watch a run on a GitHub with its own clock: each restart begins the next attempt, which may show late, and calls may fail or be slow. */
async function watching(attempts: Attempt[], { shownAfter = 0, call = 0, fails = () => undefined }: { shownAfter?: number; call?: number; fails?: (action: string, time: number) => string | undefined } = {}) {
  let now = 0;
  const started = [0];
  const reruns: number[] = [];
  const lines: string[] = [];
  const github = (args: string[]): string => {
    const action = args[1];
    // Without --failed, GitHub would repeat the jobs that passed too, the publish among them.
    expect(args.join(" ")).toBe(action === "rerun" ? "run rerun 42 --failed" : VIEW);
    // GitHub answers with the state at the beginning of a slow call.
    const time = now;
    now += call;
    if (action === "rerun") { reruns.push(time); }
    const refused = fails(action!, time);
    if (action === "rerun" && !refused?.startsWith("refused")) started.push(time);
    if (refused !== undefined) throw new Error(refused);
    const next = attempts[started.length];
    if (next?.startedAt !== undefined && time >= next.startedAt) started.push(next.startedAt);
    let index = started.length - 1;
    if (index > 0 && time < started[index]! + shownAfter) index -= 1;
    const { takes = MINUTE, conclusion, jobs } = attempts[index]!;
    const done = time >= started[index]! + takes;
    return JSON.stringify({ attempt: index + 1, status: done ? "completed" : "in_progress", conclusion: done ? conclusion : "", jobs: done ? jobs : [{ name: "Publish", status: "in_progress", conclusion: "", steps: [] }] });
  };
  const status = await watchReleaseRun({ runId: "42", github, wait: async (ms: number) => { now += ms; }, clock: () => now, write: (line: string) => { lines.push(line); } } as never);
  return { status, reruns, lines, time: now };
}

describe("watch-release-run", () => {
  it("waits five minutes for a runner, looks every half minute and bears ten refused looks", () => {
    expect([RUNNER_RETRY_DELAY_MS, LOOK_INTERVAL_MS, MAX_FAILED_LOOKS, MAX_RUNNER_RETRIES]).toEqual([5 * MINUTE, MINUTE / 2, 10, 3]);
  });

  it("tells a job that never started from one that ran", () => {
    expect([unplaced, passed, skipped, failed, { conclusion: "cancelled", steps: [{}] }, { conclusion: "cancelled" }, null].map(endedWithoutRunner)).toEqual([true, false, false, false, false, false, false]);
    const completed = { ...shortage, attempt: 1, status: "completed" };
    expect(failedOnlyWithoutRunner(completed)).toBe(true);
    for (const run of [
      { ...completed, conclusion: "cancelled" },
      { ...completed, status: "in_progress" },
      { ...completed, jobs: [unplaced, failed] },
      { ...completed, jobs: [unplaced, null] },
      { ...completed, jobs: [passed] },
      { ...completed, jobs: "none" },
      null,
    ]) expect(failedOnlyWithoutRunner(run), JSON.stringify(run)).toBe(false);
  });

  it("follows a run to its end and says only what changed", async () => {
    expect(await watching([{ ...success, takes: 90_000 }])).toEqual({ status: 0, reruns: [], lines: ["Attempt 1: in_progress, Publish (in_progress)", "Attempt 1: success"], time: 90_000 });
  });

  it("starts jobs without a runner again after the delay and follows the new attempt", async () => {
    const { status, reruns, lines } = await watching([shortage, success]);
    expect({ status, reruns }).toEqual({ status: 0, reruns: [MINUTE + RUNNER_RETRY_DELAY_MS] });
    expect(lines.slice(1, 4)).toEqual(["Attempt 1: failure", "No hosted runner for: Bun (macos-latest)", "Starting them again (1 of 3)"]);
  });

  it("gives up after the last restart", async () => {
    const { status, reruns, lines, time } = await watching(Array.from({ length: MAX_RUNNER_RETRIES + 2 }, () => shortage));
    // Each of the four attempts takes its minute and is looked at for five more before the watch acts on it.
    expect({ status, restarts: reruns.length, last: lines.at(-1), time }).toEqual({ status: 1, restarts: MAX_RUNNER_RETRIES, last: "No restart is left.", time: (MAX_RUNNER_RETRIES + 1) * (MINUTE + RUNNER_RETRY_DELAY_MS) });
  });

  it("gives the last restart the same time to show, even if its answer was lost", async () => {
    let requests = 0;
    const { status, reruns } = await watching([shortage, success], { shownAfter: 3 * MINUTE, fails: (action) => (action !== "rerun" ? undefined : (requests += 1) < MAX_RUNNER_RETRIES ? "refused: HTTP 503" : "timed out") });
    expect({ status, restarts: reruns.length }).toEqual({ status: 0, restarts: MAX_RUNNER_RETRIES });
    // So does one just before the last hour, in which nothing else would start.
    const late = await watching([{ ...shortage, takes: WATCH_LIMIT_MS - RESTART_NEEDS_MS - RUNNER_RETRY_DELAY_MS }, success], { shownAfter: 3 * MINUTE, fails: (action) => (action === "rerun" ? "timed out" : undefined) });
    expect(late).toMatchObject({ status: 0, reruns: [WATCH_LIMIT_MS - RESTART_NEEDS_MS] });
    // An answer that arrives after the delay, to a look that began within it, does not end the watch: the attempt shows
    // 450 seconds after its start, between the look that began at 445 and the next one at 534.
    const slow = await watching([{ ...shortage, takes: WATCH_LIMIT_MS - RESTART_NEEDS_MS - 10 * MINUTE }, success], { call: 59_000, shownAfter: 450_000, fails: (action) => (action === "rerun" ? "timed out" : undefined) });
    expect({ status: slow.status, restarts: slow.reruns.length }).toEqual({ status: 0, restarts: 1 });
  });

  it("never judges the old attempt again after a restart, however long GitHub shows it", async () => {
    for (const second of [success, { conclusion: "failure", jobs: [failed] }]) {
      const { status, reruns } = await watching([shortage, second], { shownAfter: 40 * MINUTE });
      expect({ status, restarts: reruns.length }).toEqual({ status: second === success ? 0 : 1, restarts: 1 });
    }
  });

  it.each([
    ["a step failed", { conclusion: "failure", jobs: [unplaced, failed] }],
    ["somebody cancelled the run", { conclusion: "cancelled", jobs: [unplaced] }],
  ])("ends at once when %s, in the first attempt as in a later one", async (_name, attempt) => {
    expect(await watching([attempt, success])).toMatchObject({ status: 1, reruns: [], time: MINUTE });
    expect(await watching([shortage, attempt, success])).toMatchObject({ status: 1, reruns: [expect.any(Number)] });
  });

  it("follows an attempt somebody else starts during the delay, without counting it", async () => {
    // It is over before the next look, so only its number tells it from the first one.
    const started = { startedAt: 3 * MINUTE + 1, takes: 1_000 };
    expect(await watching([shortage, { ...success, ...started }])).toMatchObject({ status: 0, reruns: [] });
    // A shortage of the other attempt waits its own full delay, and all restarts are still there for it.
    const { status, reruns } = await watching([shortage, { ...shortage, ...started }, ...Array.from({ length: MAX_RUNNER_RETRIES }, () => shortage)]);
    expect({ status, restarts: reruns.length, first: reruns[0] }).toEqual({ status: 1, restarts: MAX_RUNNER_RETRIES, first: 3 * MINUTE + LOOK_INTERVAL_MS + RUNNER_RETRY_DELAY_MS });
  });

  it("ends the watch when a later look at the same attempt shows a failed step", async () => {
    let looks = 0;
    const github = vi.fn(() => JSON.stringify({ ...shortage, attempt: 1, status: "completed", jobs: (looks += 1) < 3 ? [unplaced] : [unplaced, failed] }));
    let time = 0;
    expect(await watchReleaseRun({ runId: "42", github, wait: async (ms: number) => { time += ms; }, clock: () => time, write: () => undefined } as never)).toBe(1);
    expect(github).toHaveBeenCalledTimes(3);
  });

  it("keeps following the run while GitHub answers now and then, and gives up when it stops", async () => {
    // Every look but each tenth fails, also right after the restart.
    let looks = 0;
    const now = await watching([shortage, success], { fails: (action) => (action === "view" && (looks += 1) % MAX_FAILED_LOOKS !== 0 ? "HTTP 502" : undefined) });
    expect({ status: now.status, restarts: now.reruns.length }).toEqual({ status: 0, restarts: 1 });
    expect(await watching([success], { fails: () => "HTTP 502" })).toEqual({ status: 1, reruns: [], lines: ["Could not read the run: HTTP 502"], time: (MAX_FAILED_LOOKS - 1) * LOOK_INTERVAL_MS });
  });

  it("asks again when GitHub refuses a restart, and follows one it accepted in spite of an error", async () => {
    const refusals = await watching([shortage], { fails: (action) => (action === "rerun" ? "refused: HTTP 403" : undefined) });
    expect({ status: refusals.status, requests: refusals.reruns.length }).toEqual({ status: 1, requests: MAX_RUNNER_RETRIES });
    expect(refusals.lines).toContain("Could not start the run again: refused: HTTP 403");
    const accepted = await watching([shortage, success], { fails: (action) => (action === "rerun" ? "timed out" : undefined) });
    expect({ status: accepted.status, requests: accepted.reruns.length }).toEqual({ status: 0, requests: 1 });
  });

  it("looks a last time at the very end, and starts nothing it can't follow", async () => {
    // The run passes ten seconds before the end, between two looks.
    const late = await watching([{ ...success, takes: WATCH_LIMIT_MS - 10_000 }], { call: 7 });
    expect(late.status).toBe(0);
    expect(late.time).toBeLessThanOrEqual(WATCH_LIMIT_MS + 14);
    // A slow call that begins before the end and answers after it is not the last one.
    for (const call of [31_000, 45_000, 59_000]) expect((await watching([{ ...success, takes: WATCH_LIMIT_MS }], { call })).status).toBe(0);
    const endless = await watching([{ ...success, takes: WATCH_LIMIT_MS + 1 }]);
    expect(endless).toMatchObject({ status: 1, time: WATCH_LIMIT_MS });
    // Slow calls stretch neither the delay nor the looks past the end by more than the last two calls.
    for (const rest of [RUNNER_RETRY_DELAY_MS - MINUTE, RUNNER_RETRY_DELAY_MS + 1]) {
      const slow = await watching([{ ...shortage, takes: WATCH_LIMIT_MS - rest }, success], { call: 59_000 });
      expect(slow).toMatchObject({ status: 1, reruns: [] });
      expect(slow.time).toBeLessThanOrEqual(WATCH_LIMIT_MS + 118_000);
    }
  });

  it("starts nothing again in the last hour, so a report of failure is not followed by a release", async () => {
    expect(RESTART_NEEDS_MS).toBe(60 * MINUTE);
    // The last restart that still has its hour is followed to its end.
    const inTime = await watching([{ ...shortage, takes: WATCH_LIMIT_MS - RESTART_NEEDS_MS - RUNNER_RETRY_DELAY_MS }, { ...success, takes: RESTART_NEEDS_MS }]);
    expect(inTime).toMatchObject({ status: 0, reruns: [WATCH_LIMIT_MS - RESTART_NEEDS_MS], time: WATCH_LIMIT_MS });
    // One look later the hour is no longer complete when the delay ends.
    const late = await watching([{ ...shortage, takes: WATCH_LIMIT_MS - RESTART_NEEDS_MS - RUNNER_RETRY_DELAY_MS + 1 }, success]);
    expect(late).toMatchObject({ status: 1, reruns: [], time: WATCH_LIMIT_MS - RESTART_NEEDS_MS + LOOK_INTERVAL_MS });
    expect(late.lines.at(-1)).toBe("Too little time is left to follow another attempt.");
  });

  it("asks gh itself, bounded, and waits in real time between two looks", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const looks = [{ attempt: 1, status: "queued", conclusion: "" }, { ...success, attempt: 1, status: "completed" }];
    transport.execFileSync.mockImplementation(() => JSON.stringify(looks.shift()));
    expect(await watchReleaseRun({ runId: "42" })).toBe(0);
    expect(timers.setTimeout.mock.calls).toEqual([[LOOK_INTERVAL_MS]]);
    expect(transport.execFileSync.mock.calls.map(([command, args, options]) => [command, (args as string[]).join(" "), (options as { timeout: number }).timeout])).toEqual(Array.from({ length: 2 }, () => ["gh", VIEW, MINUTE]));
    expect(log.mock.calls).toEqual([["Attempt 1: queued"], ["Attempt 1: success"]]);
    // An error that is no Error object is named all the same.
    transport.execFileSync.mockImplementation(() => { throw "offline"; });
    expect(await watchReleaseRun({ runId: "42" })).toBe(1);
    expect(log).toHaveBeenLastCalledWith("Could not read the run: offline");
  });

  it("refuses anything but a run id", async () => {
    for (const runId of [undefined, "", "--repo", "42x"]) await expect(watchReleaseRun({ runId } as never)).rejects.toThrow("Usage: watch-release-run.mjs <run id>");
  });

  it.skipIf(process.platform === "win32")("ends with the status of the run as a command", async () => {
    const { spawnSync } = await vi.importActual<typeof ChildProcess>("node:child_process");
    const root = mkdtempSync(path.join(tmpdir(), "pm-watch-release-"));
    try {
      const gh = path.join(root, "gh");
      for (const [run, status] of [[{ conclusion: "failure", jobs: [failed] }, 1], [success, 0]] as const) {
        writeFileSync(gh, `#!/bin/sh\necho "$@" > "${root}/calls"\necho '${JSON.stringify({ ...run, attempt: 1, status: "completed" })}'\n`);
        chmodSync(gh, 0o755);
        expect(spawnSync(process.execPath, [path.resolve("scripts/release/watch-release-run.mjs"), "42"], { encoding: "utf8", env: { ...process.env, PATH: `${root}${path.delimiter}${process.env.PATH}` } }).status).toBe(status);
        expect(readFileSync(path.join(root, "calls"), "utf8").trim()).toBe(VIEW);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
