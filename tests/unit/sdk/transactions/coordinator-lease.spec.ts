import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireLock } from "../../../../src/core/lock/lock.js";
import { captureProcessIdentity } from "../../../../src/core/shared/process-identity.js";
import {
  abandonWorkspaceTransaction,
  commitWorkspaceTransaction,
  readWorkspaceTransaction,
  WorkspaceTransactionInterruptedError,
  type CommitWorkspaceTransactionOptions,
  type WorkspaceTransactionStep,
  type WorkspaceTransactionStepState,
} from "../../../../src/sdk/workspace-transaction.js";

const LOCK = "sdk-workspace-transaction";
let pmRoot: string;
let events: string[];
let states: Map<string, WorkspaceTransactionStepState>;

beforeEach(async () => {
  pmRoot = await mkdtemp(path.join(tmpdir(), "pm-coordinator-lease-"));
  events = [];
  states = new Map();
});
afterEach(async () => { await rm(pmRoot, { recursive: true, force: true }); });

const lockFile = (): string => path.join(pmRoot, "locks", `${LOCK}.lock`);
const journalFile = (id = "batch"): string => path.join(pmRoot, "transactions", "sdk", `${id}.json`);

/** Change what the lock file records about its holder. */
async function rewriteLock(change: Record<string, unknown>): Promise<void> {
  await writeFile(lockFile(), JSON.stringify({ ...JSON.parse(await readFile(lockFile(), "utf8")) as object, ...change }));
}
const secondsAgo = (seconds: number): string => new Date(Date.now() - seconds * 1000).toISOString();
/** Another coordinator took the lock over, as it may once the lease has ended. */
const loseLock = (): Promise<void> => rewriteLock({ token: "other", owner: "other-coordinator", ttl_seconds: 300 });

function step(id: string): WorkspaceTransactionStep {
  return {
    id,
    inspect: async () => ({ state: states.get(id) ?? "pending" }),
    apply: async () => { events.push(`apply:${id}`); states.set(id, "applied"); return undefined; },
    compensate: async () => { events.push(`compensate:${id}`); states.set(id, "pending"); },
  };
}

const commit = (options: Partial<CommitWorkspaceTransactionOptions> = {}) =>
  commitWorkspaceTransaction({ pmRoot, transactionId: "batch", author: "agent", steps: [step("one"), step("two")], lockWaitMs: 50, ...options });
const abandon = (options: Partial<CommitWorkspaceTransactionOptions> = {}) =>
  abandonWorkspaceTransaction({ pmRoot, transactionId: "batch", author: "agent", reason: "Replaced", resolveSteps: () => [step("one"), step("two")], lockWaitMs: 50, ...options });
const interruptAt = (transition: string) => (event: { transition: string }): void => { if (event.transition === transition) throw new WorkspaceTransactionInterruptedError("Crash"); };

describe("the lease of a transaction coordinator (pm-wisa26)", () => {
  it.each([["commit", commit], ["abandon", abandon]] as const)("%s leaves a holder the lock for as long as the holder asked", async (_name, run) => {
    if (run === abandon) await expect(commit({ onTransition: interruptAt("step_recorded") })).rejects.toThrow("Crash");
    const applied = [...events];
    const release = await acquireLock(pmRoot, LOCK, 300, "migration", false, false, 0);
    // Whether a process on another host still runs is unknown, so the time it asked for decides.
    await rewriteLock({ host_identity: "0".repeat(64), created_at: secondsAgo(60) });
    await expect(run()).rejects.toMatchObject({ code: "lock_conflict", context: { reason: "lock_owner_unknown" } });
    expect(events).toEqual(applied);
    await rewriteLock({ created_at: secondsAgo(301) });
    await expect(run()).resolves.toMatchObject({ status: run === abandon ? "abandoned" : "committed" });
    await release();
  });

  it("takes the lock from a live holder once the time that holder asked for has passed", async () => {
    await acquireLock(pmRoot, LOCK, 40, "stalled", false, false, 0);
    await rewriteLock({ created_at: secondsAgo(35) });
    await expect(commit()).rejects.toMatchObject({ code: "lock_conflict" });
    await rewriteLock({ created_at: secondsAgo(41) });
    await expect(commit()).resolves.toMatchObject({ status: "committed" });
  });

  it("replaces a dead holder on this host at once", async (context) => {
    if ((await captureProcessIdentity()).host_identity === undefined) context.skip("the host exposes no process identity");
    await acquireLock(pmRoot, LOCK, 300, "killed", false, false, 0);
    await rewriteLock({ process_start_identity: "0" });
    await expect(commit()).resolves.toMatchObject({ status: "committed" });
  });

  it("stops before the next journal write once another coordinator has the lock, and undoes nothing", async () => {
    let before = "";
    const lost = commit({ onTransition: async ({ transition, stepId }) => {
      if (transition !== "step_applied" || stepId !== "one") return;
      await loseLock();
      before = await readFile(journalFile(), "utf8");
    } });
    await expect(lost).rejects.toMatchObject({
      code: "lock_lost",
      message: expect.stringMatching(/^Workspace transaction batch stopped, because it no longer holds the coordinator lock\./u),
      context: { item_id: LOCK, reason: "lease_taken_over", current_owner: { owner: "other-coordinator" }, required: expect.stringContaining("Repeat the interrupted call under the same transaction id") },
    });
    expect(events).toEqual(["apply:one"]);
    expect(await readFile(journalFile(), "utf8")).toBe(before);
    // Its lock is still there: a run that lost the lock does not release the one of its successor.
    expect(JSON.parse(await readFile(lockFile(), "utf8"))).toMatchObject({ owner: "other-coordinator" });
    await rm(lockFile());
    // The other coordinator, or a retry, finds the applied step and continues.
    await expect(commit()).resolves.toMatchObject({ status: "committed", recovered: true });
    expect(events).toEqual(["apply:one", "apply:two"]);
  });

  it("finishes no unfinished step after another coordinator took the lock", async () => {
    await expect(commit({ steps: [step("one")], onTransition: interruptAt("step_applied") })).rejects.toThrow("Crash");
    events = [];
    const unfinished: WorkspaceTransactionStep = { ...step("one"), inspect: async () => {
      events.push("inspect:one");
      // The second look, when the turn of the step has come, is the last one before it is applied.
      if (events.length === 2) await loseLock();
      return { state: "pending", unfinished: true };
    } };
    await expect(commit({ steps: [unfinished] })).rejects.toMatchObject({ code: "lock_lost" });
    expect(events).toEqual(["inspect:one", "inspect:one"]);
  });

  it("undoes a step whose own transaction on another tracker lost its lock", async () => {
    const otherRoot = await mkdtemp(path.join(tmpdir(), "pm-coordinator-lease-other-"));
    try {
      const otherLock = path.join(otherRoot, "locks", `${LOCK}.lock`);
      const nested: WorkspaceTransactionStep = { ...step("two"), apply: async () => {
        const loses = { ...step("inner"), apply: async () => { await writeFile(otherLock, JSON.stringify({ ...JSON.parse(await readFile(otherLock, "utf8")) as object, token: "other", owner: "other" })); return undefined; } };
        await commitWorkspaceTransaction({ pmRoot: otherRoot, transactionId: "nested", author: "agent", steps: [loses] });
        return undefined;
      } };
      await expect(commit({ steps: [step("one"), nested] })).rejects.toMatchObject({ code: "lock_lost" });
      expect(events).toEqual(["apply:one", "compensate:one"]);
      expect(await readWorkspaceTransaction(pmRoot, "batch")).toMatchObject({ status: "compensated" });
    } finally {
      await rm(otherRoot, { recursive: true, force: true });
    }
  });

  it("stops a rollback the same way", async () => {
    const steps = [step("one"), { ...step("two"), apply: () => Promise.reject(new Error("Refused")) }];
    const lost = commit({ steps, onTransition: async ({ transition }) => { if (transition === "step_compensating") await loseLock(); } });
    await expect(lost).rejects.toMatchObject({ errors: [{ message: "Refused" }, { code: "lock_lost" }] });
    // The undo of the step had not begun when the lock was lost.
    expect(events).toEqual(["apply:one"]);
    expect(await readWorkspaceTransaction(pmRoot, "batch")).toMatchObject({ status: "compensating", startedStepIds: ["one"] });
    await rm(lockFile());
    await expect(commit()).resolves.toMatchObject({ status: "committed", recovered: true });
    expect(events).toEqual(["apply:one", "compensate:one", "apply:one", "apply:two"]);
  });

  it("does not finish an abandonment under a lost lock", async () => {
    await expect(commit({ onTransition: interruptAt("step_recorded") })).rejects.toThrow("Crash");
    await expect(abandon({ onTransition: async ({ transition }) => { if (transition === "compensated") await loseLock(); } })).rejects.toMatchObject({ code: "lock_lost" });
    expect(await readWorkspaceTransaction(pmRoot, "batch")).toMatchObject({ status: "compensated", abandonment: { reason: "Replaced" } });
    await rm(lockFile());
    await expect(abandon()).resolves.toMatchObject({ status: "abandoned" });
  });

  it("refuses compensation data that a step hands over after its mutation ended (pm-22pvb2)", async () => {
    let late: ((data: string) => Promise<void>) | undefined;
    const one = { ...step("one"), apply: async (_captured: unknown, recapture?: (data: string) => Promise<void>) => { late = recapture; states.set("one", "applied"); return undefined; } } as WorkspaceTransactionStep;
    const two = { ...step("two"), apply: async () => { await late!("too late"); return undefined; } };
    await expect(commit({ steps: [one, two] })).rejects.toThrow("Step one captured compensation data after its mutation ended");
    expect(events).toEqual(["compensate:one"]);
  });

  it("reports a storage fault of a journal write as that fault, not as a lost lock", async () => {
    const failed = commit({ steps: [step("one")], onTransition: async ({ transition }) => {
      if (transition !== "step_applied") return;
      await rm(path.dirname(journalFile()), { recursive: true });
      await writeFile(path.dirname(journalFile()), "no folder");
    } });
    await expect(failed).rejects.toSatisfy((error: AggregateError) => error.errors.length === 2 && error.errors.every((cause: NodeJS.ErrnoException) => /^E(?:NOTDIR|EXIST)$/u.test(cause.code ?? "")));
    await rm(path.dirname(journalFile()));
    await mkdir(path.dirname(journalFile()));
  });
});
