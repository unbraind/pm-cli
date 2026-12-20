import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { _testOnlyTestCommand as testInternals } from "../../../../src/cli/commands/test/test.js";
import { watchProcessGroup } from "../../../../src/core/shared/process-tree.js";

// GH-1837: a timed-out linked test's process group is signalled only while
// its id cannot have been reassigned, and a member that outlives its leader
// is still stopped at the force deadline.

// The deadline's kill can be held open, to observe what the wait does while
// it runs; it otherwise runs the real implementation.
const killGate = vi.hoisted(() => ({ hold: null as Promise<void> | null }));
vi.mock("../../../../src/core/shared/process-tree.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../src/core/shared/process-tree.js")>();
  return {
    ...actual,
    killProcessTree: async (...args: Parameters<typeof actual.killProcessTree>) => {
      if (killGate.hold !== null) await killGate.hold;
      return actual.killProcessTree(...args);
    },
  };
});

const refused = () => Object.assign(new Error("operation not permitted"), { code: "EPERM" });
const empty = () => Object.assign(new Error("no such process"), { code: "ESRCH" });

afterEach(() => {
  killGate.hold = null;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** A spawned linked test, as far as the termination requester reads it. */
class FakeLinkedTestChild extends EventEmitter {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly kill = vi.fn(() => true);
  constructor(readonly pid: number) {
    super();
  }
}

function newTimers() {
  return { heartbeat: null, forceKillTimer: null, timedOutTimer: null, escalation: null } as {
    heartbeat: NodeJS.Timeout | null;
    forceKillTimer: NodeJS.Timeout | null;
    timedOutTimer: NodeJS.Timeout | null;
    escalation: Promise<void> | null;
  };
}

describe.skipIf(process.platform === "win32")("linked-test group termination (GH-1837)", () => {
  it("never sends the force-kill to a group id reassigned after the original group ended", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PM_LINKED_TEST_TIMEOUT_FORCE_KILL_DELAY_MS", "1000");
    const child = new FakeLinkedTestChild(4242);
    let state: "alive" | "ended" | "reassigned" = "alive";
    const signals: Array<NodeJS.Signals | 0> = [];
    const group = watchProcessGroup(child.pid, {
      leaderAlive: () => child.exitCode === null && child.signalCode === null,
      pollMs: 10,
      signalGroup: (_pgid, signal) => {
        signals.push(signal);
        if (state === "ended") throw Object.assign(new Error("no such process"), { code: "ESRCH" });
      },
    });
    const timers = newTimers();
    const requestTermination = testInternals.createLinkedTestTerminationRequester(child as never, timers, group);

    await requestTermination();
    expect(signals).toEqual(["SIGTERM"]);
    // The leader exits on SIGTERM; its last member follows before the deadline.
    child.signalCode = "SIGTERM";
    group.leaderExited();
    state = "ended";
    vi.advanceTimersByTime(10);
    // The id is handed to an unrelated group before the force deadline.
    state = "reassigned";
    await vi.advanceTimersByTimeAsync(2000);
    await timers.escalation;

    expect(signals).not.toContain("SIGKILL");
    expect(child.kill).not.toHaveBeenCalled();
    clearTimeout(timers.forceKillTimer ?? undefined);
  });

  it("force-kills the group at the deadline while its leader still runs", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PM_LINKED_TEST_TIMEOUT_FORCE_KILL_DELAY_MS", "500");
    const child = new FakeLinkedTestChild(4343);
    const signals: Array<NodeJS.Signals | 0> = [];
    const group = watchProcessGroup(child.pid, {
      leaderAlive: () => child.exitCode === null && child.signalCode === null,
      signalGroup: (_pgid, signal) => {
        signals.push(signal);
      },
    });
    const timers = newTimers();
    const requestTermination = testInternals.createLinkedTestTerminationRequester(child as never, timers, group);

    await requestTermination();
    await requestTermination();
    await vi.advanceTimersByTimeAsync(500);
    await timers.escalation;

    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
    group.stop();
  });

  it("keeps the force timer referenced while the escalation is pending and clears it once the group ends", async () => {
    vi.stubEnv("PM_LINKED_TEST_TIMEOUT_FORCE_KILL_DELAY_MS", "60000");
    const child = new FakeLinkedTestChild(4444);
    const signals: Array<NodeJS.Signals | 0> = [];
    const group = watchProcessGroup(child.pid, {
      leaderAlive: () => child.exitCode === null && child.signalCode === null,
      signalGroup: (_pgid, signal) => {
        // Once the leader is gone the group is empty, so a probe fails.
        if (signal === 0 && child.signalCode !== null) throw Object.assign(new Error("no such process"), { code: "ESRCH" });
        signals.push(signal);
      },
    });
    const timers = newTimers();
    await testInternals.createLinkedTestTerminationRequester(child as never, timers, group)();

    // The runner awaits the escalation after the close event; this timer is
    // what keeps a standalone process alive until the force deadline.
    expect(timers.forceKillTimer?.hasRef()).toBe(true);
    child.signalCode = "SIGTERM";
    group.leaderExited();
    const settledEarly = await Promise.race([
      timers.escalation?.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000).unref()),
    ]);
    expect(settledEarly).toBe(true);
    expect(signals).toEqual(["SIGTERM"]);
  });

  it("still stops a live leader at the deadline when its group refused SIGTERM", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PM_LINKED_TEST_TIMEOUT_FORCE_KILL_DELAY_MS", "500");
    // The deadline walks the live leader's descendants with real ps: the pid
    // is above the kernel's PID_MAX_LIMIT (2^22), so no host process has it,
    // and individual signals are recorded instead of sent.
    const individual = vi.spyOn(process, "kill").mockImplementation(() => true);
    const child = new FakeLinkedTestChild(2 ** 22 + 2);
    const signals: Array<NodeJS.Signals | 0> = [];
    const group = watchProcessGroup(child.pid, {
      leaderAlive: () => child.exitCode === null && child.signalCode === null,
      signalGroup: (_pgid, signal) => {
        signals.push(signal);
        throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
      },
    });
    const timers = newTimers();
    await testInternals.createLinkedTestTerminationRequester(child as never, timers, group)();
    // A refusal proves nothing about the group's end; the leader got SIGTERM through its handle.
    expect(group.ended()).toBe(false);
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");

    // The leader ignores SIGTERM: the deadline signals the group again and,
    // refused once more, stops the leader through its handle.
    await vi.advanceTimersByTimeAsync(500);
    await timers.escalation;
    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(child.kill).toHaveBeenLastCalledWith("SIGKILL");
    expect(individual).not.toHaveBeenCalled();
  });

  it("ends the wait as soon as a leader whose group refused SIGTERM exits on its handle", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PM_LINKED_TEST_TIMEOUT_FORCE_KILL_DELAY_MS", "500");
    const individual = vi.spyOn(process, "kill").mockImplementation(() => true);
    const child = new FakeLinkedTestChild(2 ** 22 + 2);
    const group = watchProcessGroup(child.pid, {
      leaderAlive: () => child.exitCode === null && child.signalCode === null,
      // The policy refuses SIGTERM; a probe after the leader's exit finds the group empty.
      signalGroup: (_pgid, signal) => {
        if (signal !== 0) throw refused();
        if (child.signalCode !== null) throw empty();
      },
    });
    const timers = newTimers();
    await testInternals.createLinkedTestTerminationRequester(child as never, timers, group)();
    let finished = false;
    void timers.escalation?.then(() => {
      finished = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    // The leader still runs: the wait goes on.
    expect(finished).toBe(false);

    // The leader exits on the SIGTERM its handle received, long before the deadline.
    child.signalCode = "SIGTERM";
    child.emit("exit", null, "SIGTERM");
    await vi.advanceTimersByTimeAsync(0);
    expect(finished).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(child.kill).not.toHaveBeenCalledWith("SIGKILL");
    expect(individual).not.toHaveBeenCalled();
  });

  it("sends the group SIGKILL at the deadline when the policy refuses only SIGTERM", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PM_LINKED_TEST_TIMEOUT_FORCE_KILL_DELAY_MS", "500");
    const child = new FakeLinkedTestChild(2 ** 22 + 2);
    const signals: Array<NodeJS.Signals | 0> = [];
    const group = watchProcessGroup(child.pid, {
      leaderAlive: () => child.exitCode === null && child.signalCode === null,
      // A member outlives the leader, so every probe finds the group.
      signalGroup: (_pgid, signal) => {
        if (signal === "SIGTERM") throw refused();
        signals.push(signal);
      },
    });
    const timers = newTimers();
    await testInternals.createLinkedTestTerminationRequester(child as never, timers, group)();
    child.signalCode = "SIGTERM";
    child.emit("exit", null, "SIGTERM");
    group.leaderExited();
    await vi.advanceTimersByTimeAsync(500);
    await timers.escalation;
    expect(signals).toContain("SIGKILL");
    group.stop();
  });

  it("follows a started deadline kill to its end when the leader exits meanwhile", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PM_LINKED_TEST_TIMEOUT_FORCE_KILL_DELAY_MS", "500");
    let releaseKill = (): void => undefined;
    killGate.hold = new Promise<void>((resolve) => {
      releaseKill = resolve;
    });
    const child = new FakeLinkedTestChild(2 ** 22 + 2);
    const group = watchProcessGroup(child.pid, {
      leaderAlive: () => child.exitCode === null && child.signalCode === null,
      signalGroup: (_pgid, signal) => {
        if (signal !== 0) throw refused();
        if (child.signalCode !== null) throw empty();
      },
    });
    const timers = newTimers();
    await testInternals.createLinkedTestTerminationRequester(child as never, timers, group)();
    let finished = false;
    void timers.escalation?.then(() => {
      finished = true;
    });
    // The deadline starts its kill, which is held open; the leader exits meanwhile.
    await vi.advanceTimersByTimeAsync(500);
    child.signalCode = "SIGKILL";
    child.emit("exit", null, "SIGKILL");
    await vi.advanceTimersByTimeAsync(0);
    expect(finished).toBe(false);
    releaseKill();
    await timers.escalation;
    expect(finished).toBe(true);
  });

  it("falls back to the child's own handle when no group is watched", async () => {
    const child = new FakeLinkedTestChild(0);
    const timers = newTimers();
    await testInternals.createLinkedTestTerminationRequester(child as never, timers, null)();
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    expect(timers.escalation).toBeNull();
  });

  it("stops a group member that ignores SIGTERM at the force deadline after its leader exited (positive control)", async () => {
    const workdir = await mkdtemp(path.join(os.tmpdir(), "pm-linked-group-"));
    const pidFile = path.join(workdir, "member.pid");
    let memberPid: number | undefined;
    vi.stubEnv("PM_LINKED_TEST_TIMEOUT_FORCE_KILL_DELAY_MS", "300");
    try {
      // The member ignores SIGTERM and stays in the group; the leader exits on it.
      // The pid file reaches the shell through the environment, never through quoting.
      const command = `(trap '' TERM; exec sleep 30) & echo $! > "$PM_MEMBER_PID_FILE"; trap 'exit 0' TERM; while :; do sleep 0.05; done`;
      const result = await testInternals.runLinkedTestCommand(
        command,
        400,
        { ...process.env, PM_MEMBER_PID_FILE: pidFile },
        { index: 1, total: 1, command: "group member", timeoutMs: 400 },
        "off",
        workdir,
      );
      const recorded = Number((await readFile(pidFile, "utf8")).trim());
      expect(result.timedOut).toBe(true);
      // Only a positive pid names one process; 0 or a negative value would
      // signal a whole process group, the test runner's included.
      expect(Number.isInteger(recorded) && recorded > 0).toBe(true);
      memberPid = recorded;
      // SIGKILL is sent before the runner returns; the kernel may still be
      // tearing the member down, so its stop is awaited within a bound.
      expect(await waitUntilStopped(memberPid)).toBe(true);
    } finally {
      if (memberPid !== undefined && memberPid > 0 && !isStopped(memberPid)) process.kill(memberPid, "SIGKILL");
      await rm(workdir, { recursive: true, force: true });
    }
  });
});

/** Poll {@link isStopped} until it holds or `timeoutMs` passes. */
async function waitUntilStopped(pid: number, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!isStopped(pid)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return true;
}

/** Whether `pid` is gone or a zombie awaiting its reaper (killed, not running). */
function isStopped(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return true;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 1).trim().startsWith("Z");
  } catch {
    return false;
  }
}
