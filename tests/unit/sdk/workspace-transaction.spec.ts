import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  WorkspaceTransactionInterruptedError,
  commitWorkspaceTransaction,
  type CommitWorkspaceTransactionOptions,
  type WorkspaceTransactionJsonValue,
  type WorkspaceTransactionStep,
  type WorkspaceTransactionStepState,
} from "../../../src/sdk/workspace-transaction.js";
import { createExtensionCommandSdk } from "../../../src/sdk/extension-command-context.js";
import { PmClient } from "../../../src/sdk/runtime.js";

interface TestStepState {
  state: WorkspaceTransactionStepState;
  value: number;
}

/** Create an inspectable, idempotent transaction step over test-owned state. */
function createTestStep(
  id: string,
  state: TestStepState,
  events: string[],
): WorkspaceTransactionStep {
  return {
    id,
    inspect: async () => ({
      state: state.state,
      ...(state.state === "applied" ? { result: { value: state.value } } : {}),
    }),
    apply: async () => {
      state.state = "applied";
      state.value += 1;
      events.push(`apply:${id}`);
      return { value: state.value };
    },
    compensate: async () => {
      state.state = "compensated";
      state.value -= 1;
      events.push(`compensate:${id}`);
    },
  };
}

describe("workspace SDK transactions", () => {
  it("gives every call of a started step what that step captured (pm-dnmyau)", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const calls: Array<[string, unknown]> = [];
      let state: WorkspaceTransactionStepState = "pending";
      let captures = 0;
      const step: WorkspaceTransactionStep = {
        id: "captured",
        inspect: async (_recorded, captured) => { calls.push(["inspect", captured]); return { state }; },
        prepareCompensation: async (captured) => { calls.push(["prepare", captured]); return { capture: ++captures }; },
        apply: async (captured) => { calls.push(["apply", captured]); state = "applied"; return undefined; },
        compensate: async (captured) => { calls.push(["compensate", captured]); state = "pending"; },
      };
      const run = (stop?: string, error: Error = new WorkspaceTransactionInterruptedError("Crash")) => commitWorkspaceTransaction({
        pmRoot, transactionId: "captured", author: "agent", steps: [step], onTransition: ({ transition }) => { if (transition === stop) throw error; },
      });
      await expect(run("step_applied")).rejects.toThrow("Crash");
      expect(calls.splice(0)).toEqual([["inspect", undefined], ["inspect", undefined], ["prepare", undefined], ["apply", { capture: 1 }]]);
      // Another writer undid the step, so the next attempt starts it again, and then fails.
      state = "pending";
      await expect(run("committing", new Error("Abort"))).rejects.toThrow("Abort");
      expect(calls.splice(0)).toEqual([
        ["inspect", { capture: 1 }], ["inspect", { capture: 1 }], ["prepare", { capture: 1 }], ["apply", { capture: 2 }], ["inspect", { capture: 2 }], ["compensate", { capture: 2 }],
      ]);
      // A step that was rolled back owns nothing any more.
      await expect(run()).resolves.toMatchObject({ status: "committed" });
      expect(calls[0]).toEqual(["inspect", undefined]);
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("restores what a step captured, although every call changes the copy it receives", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const seen: Array<[string, unknown]> = [];
      const receive = (call: string, captured: unknown): void => {
        seen.push([call, structuredClone(captured)]);
        if (captured !== undefined) (captured as { before: string }).before = `changed by ${call}`;
      };
      const step: WorkspaceTransactionStep = {
        id: "changes",
        inspect: async (_recorded, captured) => { receive("inspect", captured); return { state: "pending" }; },
        prepareCompensation: async (captured) => { receive("prepare", captured); return { before: "stored" }; },
        apply: async (captured) => { receive("apply", captured); throw seen.length < 5 ? new WorkspaceTransactionInterruptedError("Crash") : new Error("Refused"); },
        compensate: async (captured) => { receive("compensate", captured); },
        compensatePending: true,
      };
      const run = () => commitWorkspaceTransaction({ pmRoot, transactionId: "changes", author: "agent", steps: [step] });
      await expect(run()).rejects.toThrow("Crash");
      await expect(run()).rejects.toThrow("Refused");
      expect(seen.map(([call]) => call)).toEqual(["inspect", "inspect", "prepare", "apply", "inspect", "inspect", "prepare", "apply", "inspect", "compensate"]);
      expect(seen.slice(3).map(([, captured]) => captured)).toEqual(Array.from({ length: 7 }, () => ({ before: "stored" })));
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("awaits an async recorded recovery-data check and hands it a detached copy", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    const journal = path.join(pmRoot, "transactions", "sdk", "recorded-check.json");
    try {
      const state: TestStepState = { state: "pending", value: 0 };
      const recoveryData = { kind: "fixture", rows: [3, 1, 2] };
      await expect(commitWorkspaceTransaction({ pmRoot, transactionId: "recorded-check", author: "agent", recoveryData, steps: [createTestStep("one", state, [])], onTransition: ({ transition }) => {
        if (transition === "prepared") throw new WorkspaceTransactionInterruptedError("crash");
      } })).rejects.toThrow("crash");
      const interrupted = await readFile(journal, "utf8");
      // Each retry supplies other recovery data: the check judges the journal's retained data, never the retry's input.
      const retryData = { kind: "fixture", rows: [9] };
      const judged: unknown[] = [];
      await expect(commitWorkspaceTransaction({ pmRoot, transactionId: "recorded-check", author: "agent", recoveryData: retryData, steps: [createTestStep("one", state, [])],
        assertRecordedRecoveryData: async (recorded) => { judged.push(structuredClone(recorded)); await Promise.resolve(); throw new Error("Recorded controls differ"); } })).rejects.toThrow("Recorded controls differ");
      expect(state.value).toBe(0);
      expect(await readFile(journal, "utf8")).toBe(interrupted);
      const committed = await commitWorkspaceTransaction({ pmRoot, transactionId: "recorded-check", author: "agent", recoveryData: retryData, steps: [createTestStep("one", state, [])],
        assertRecordedRecoveryData: (recorded) => { judged.push(structuredClone(recorded)); ((recorded as { rows: number[] }).rows).sort(); } });
      expect(judged).toEqual([recoveryData, recoveryData]);
      expect(committed.status).toBe("committed");
      expect(JSON.parse(await readFile(journal, "utf8")).recoveryData).toEqual({ kind: "fixture", rows: [3, 1, 2] });
    } finally { await rm(pmRoot, { recursive: true, force: true }); }
  });

  it("runs a recorded recovery-data check that an adapter class declares as a method", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const state: TestStepState = { state: "pending", value: 0 };
      await expect(commitWorkspaceTransaction({ pmRoot, transactionId: "class-check", author: "agent", recoveryData: { kind: "fixture" }, steps: [createTestStep("one", state, [])], onTransition: ({ transition }) => {
        if (transition === "prepared") throw new WorkspaceTransactionInterruptedError("crash");
      } })).rejects.toThrow("crash");
      class AdapterOptions {
        readonly pmRoot = pmRoot;
        readonly transactionId = "class-check";
        readonly author = "agent";
        readonly steps = [createTestStep("one", state, [])];
        readonly refusal = "Recorded controls differ";
        // A prototype method, which an object spread of the options would not copy; it reads its own instance.
        assertRecordedRecoveryData(): void { throw new Error(this.refusal); }
      }
      await expect(commitWorkspaceTransaction(new AdapterOptions())).rejects.toThrow("Recorded controls differ");
      expect(state.value).toBe(0);
    } finally { await rm(pmRoot, { recursive: true, force: true }); }
  });

  it("keeps an adapter class's recorded check and observer when an extension commits through the injected SDK", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const state: TestStepState = { state: "pending", value: 0 };
      // An interrupted attempt leaves a prepared journal, whose recorded data the resume's check judges.
      await expect(commitWorkspaceTransaction({ pmRoot, transactionId: "extension-class-check", author: "agent", recoveryData: { kind: "fixture" }, steps: [createTestStep("one", state, [])], onTransition: ({ transition }) => {
        if (transition === "prepared") throw new WorkspaceTransactionInterruptedError("crash");
      } })).rejects.toThrow("crash");
      class AdapterOptions {
        readonly transactionId = "extension-class-check";
        readonly author = "agent";
        readonly steps = [createTestStep("one", state, [])];
        readonly lockTtlSeconds = 30;
        readonly lockWaitMs = 1000;
        readonly seen: string[] = [];
        refusal: string | undefined = "Recorded controls differ";
        // Prototype methods, which a spread of the options would drop; each reads its own instance.
        assertRecordedRecoveryData(): void { if (this.refusal !== undefined) throw new Error(this.refusal); }
        onTransition({ transition }: { transition: string }): void { this.seen.push(transition); }
      }
      const adapter = new AdapterOptions();
      const sdk = createExtensionCommandSdk(pmRoot, new PmClient({ pmRoot, noExtensions: true }));
      await expect(sdk.commitWorkspaceTransaction(adapter)).rejects.toThrow("Recorded controls differ");
      expect(state.value).toBe(0);
      adapter.refusal = undefined;
      await expect(sdk.commitWorkspaceTransaction(adapter)).resolves.toMatchObject({ status: "committed" });
      expect(state.value).toBe(1);
      expect(adapter.seen).toContain("committed");
    } finally { await rm(pmRoot, { recursive: true, force: true }); }
  });

  it("reads an extension's recorded check once, so an accessor cannot withdraw it after it was judged", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const state: TestStepState = { state: "pending", value: 0 };
      await expect(commitWorkspaceTransaction({ pmRoot, transactionId: "extension-accessor", author: "agent", recoveryData: { kind: "fixture" }, steps: [createTestStep("one", state, [])], onTransition: ({ transition }) => {
        if (transition === "prepared") throw new WorkspaceTransactionInterruptedError("crash");
      } })).rejects.toThrow("crash");
      const journal = path.join(pmRoot, "transactions", "sdk", "extension-accessor.json");
      const interrupted = await readFile(journal, "utf8");
      let reads = 0;
      const options = { transactionId: "extension-accessor", author: "agent", steps: [createTestStep("one", state, [])] };
      // An own enumerable accessor that offers a refusing check on its first read only.
      Object.defineProperty(options, "assertRecordedRecoveryData", { enumerable: true, get: () => {
        reads += 1;
        return reads === 1 ? () => { throw new Error("Recorded controls differ"); } : undefined;
      } });
      const sdk = createExtensionCommandSdk(pmRoot, new PmClient({ pmRoot, noExtensions: true }));
      await expect(sdk.commitWorkspaceTransaction(options)).rejects.toThrow("Recorded controls differ");
      expect(reads).toBe(1);
      expect(state.value).toBe(0);
      expect(await readFile(journal, "utf8")).toBe(interrupted);
    } finally { await rm(pmRoot, { recursive: true, force: true }); }
  });

  it("rejects the injected SDK's returned promise when reading an extension's transaction option throws", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const state: TestStepState = { state: "pending", value: 0 };
      class AdapterOptions {
        readonly transactionId = "extension-unreadable";
        readonly author = "agent";
        readonly steps = [createTestStep("one", state, [])];
        get lockTtlSeconds(): number { throw new Error("TTL unavailable"); }
      }
      const sdk = createExtensionCommandSdk(pmRoot, new PmClient({ pmRoot, noExtensions: true }));
      let call: Promise<unknown> | undefined;
      expect(() => { call = sdk.commitWorkspaceTransaction(new AdapterOptions()); }).not.toThrow();
      await expect(call).rejects.toThrow("TTL unavailable");
      expect(state.value).toBe(0);
    } finally { await rm(pmRoot, { recursive: true, force: true }); }
  });

  it("replays a committed journal whose recovery data is nested too deeply to clone", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const state: TestStepState = { state: "pending", value: 0 };
      await commitWorkspaceTransaction({ pmRoot, transactionId: "deep-replay", author: "agent", recoveryData: { kind: "fixture", none: null, deep: "DEEP" }, steps: [createTestStep("one", state, [])] });
      // Valid JSON that structuredClone refuses (RangeError), written as text since JSON.stringify cannot write it on every Node.
      const journalFile = path.join(pmRoot, "transactions", "sdk", "deep-replay.json");
      await writeFile(journalFile, (await readFile(journalFile, "utf8")).replace('"DEEP"', `${"[".repeat(6000)}0${"]".repeat(6000)}`));
      const seen: unknown[] = [];
      await expect(commitWorkspaceTransaction({ pmRoot, transactionId: "deep-replay", author: "agent", steps: [createTestStep("one", state, [])], assertRecordedRecoveryData: (recorded) => {
        const { kind, none, deep } = recorded as { kind: string; none: null; deep: unknown };
        // Walk the whole subtree iteratively: a copy that dropped or truncated it would not reach the terminal 0.
        let depth = 0;
        let node = deep;
        while (Array.isArray(node) && node.length === 1) { node = node[0]; depth += 1; }
        seen.push(kind, none, depth, node);
      } })).resolves.toMatchObject({ status: "committed", recovered: true });
      expect(seen).toEqual(["fixture", null, 6000, 0]);
    } finally { await rm(pmRoot, { recursive: true, force: true }); }
  });

  it("waits for an async recorded check before a committed replay returns, and rejects with its refusal", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const state: TestStepState = { state: "pending", value: 0 };
      await commitWorkspaceTransaction({ pmRoot, transactionId: "async-committed", author: "agent", recoveryData: { kind: "fixture" }, steps: [createTestStep("one", state, [])] });
      let refuse: (error: Error) => void = () => undefined;
      let checking = false;
      const replay = commitWorkspaceTransaction({ pmRoot, transactionId: "async-committed", author: "agent", steps: [createTestStep("one", state, [])], assertRecordedRecoveryData: () => {
        checking = true;
        return new Promise<void>((_resolve, reject) => { refuse = reject; });
      } });
      let settled = false;
      void replay.then(() => { settled = true; }, () => { settled = true; });
      await vi.waitFor(() => { expect(checking).toBe(true); });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(settled).toBe(false);
      refuse(new Error("Recorded controls differ"));
      await expect(replay).rejects.toThrow("Recorded controls differ");
    } finally { await rm(pmRoot, { recursive: true, force: true }); }
  });

  it("reads each option once and keeps an observer an adapter class declares as a method", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const state: TestStepState = { state: "pending", value: 0 };
      await expect(commitWorkspaceTransaction({ pmRoot, transactionId: "read-once", author: "agent", recoveryData: { kind: "fixture" }, steps: [createTestStep("one", state, [])], onTransition: ({ transition }) => {
        if (transition === "prepared") throw new WorkspaceTransactionInterruptedError("crash");
      } })).rejects.toThrow("crash");
      let reads = 0;
      const seen: string[] = [];
      class AdapterOptions {
        readonly pmRoot = pmRoot;
        readonly transactionId = "read-once";
        readonly author = "agent";
        readonly steps = [createTestStep("one", state, [])];
        constructor() {
          // An own enumerable getter, which an options spread reads again: its second read throws.
          Object.defineProperty(this, "assertRecordedRecoveryData", { enumerable: true, get: () => {
            reads += 1;
            if (reads > 1) throw new Error("Check read twice");
            return () => undefined;
          } });
        }

        // A prototype method, which an options spread would not copy.
        onTransition({ transition }: { transition: string }): void { seen.push(transition); }
      }
      await expect(commitWorkspaceTransaction(new AdapterOptions() as unknown as CommitWorkspaceTransactionOptions)).resolves.toMatchObject({ status: "committed", recovered: true });
      expect(reads).toBe(1);
      expect(seen).toContain("committed");
    } finally { await rm(pmRoot, { recursive: true, force: true }); }
  });

  it("calls an observer and a recorded check that carry their own bind property", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const state: TestStepState = { state: "pending", value: 0 };
      await expect(commitWorkspaceTransaction({ pmRoot, transactionId: "bind-property", author: "agent", recoveryData: { kind: "fixture" }, steps: [createTestStep("one", state, [])], onTransition: ({ transition }) => {
        if (transition === "prepared") throw new WorkspaceTransactionInterruptedError("crash");
      } })).rejects.toThrow("crash");
      const seen: string[] = [];
      const onTransition = Object.assign(({ transition }: { transition: string }): void => { seen.push(transition); }, { bind: "metadata" });
      const assertRecordedRecoveryData = Object.assign((): void => { seen.push("checked"); }, { bind: "metadata" });
      // Binding reads nothing from the callbacks, not even the name and length Function.prototype.bind reads.
      Object.defineProperty(onTransition, "name", { get: () => { throw new Error("name read"); } });
      Object.defineProperty(assertRecordedRecoveryData, "name", { get: () => { throw new Error("name read"); } });
      await expect(commitWorkspaceTransaction({ pmRoot, transactionId: "bind-property", author: "agent", steps: [createTestStep("one", state, [])], onTransition, assertRecordedRecoveryData }))
        .resolves.toMatchObject({ status: "committed", recovered: true });
      expect(seen).toContain("checked");
      expect(seen).toContain("committed");
    } finally { await rm(pmRoot, { recursive: true, force: true }); }
  });

  it("treats a null observer and a null recorded check as absent, as an optional call does", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const state: TestStepState = { state: "pending", value: 0 };
      const absent = { onTransition: null, assertRecordedRecoveryData: null } as unknown as { onTransition?: undefined; assertRecordedRecoveryData?: undefined };
      await expect(commitWorkspaceTransaction({ pmRoot, transactionId: "null-callbacks", author: "agent", steps: [createTestStep("one", state, [])], ...absent }))
        .resolves.toMatchObject({ status: "committed" });
      expect(state.value).toBe(1);
      // A replay is where the recorded check runs: a null one must still be skipped rather than called.
      await expect(commitWorkspaceTransaction({ pmRoot, transactionId: "null-callbacks", author: "agent", steps: [createTestStep("one", state, [])], ...absent }))
        .resolves.toMatchObject({ status: "committed", recovered: true });
      expect(state.value).toBe(1);
    } finally { await rm(pmRoot, { recursive: true, force: true }); }
  });

  it("compensates a started partial effect even while inspection still reports pending", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    let value = "original";
    try {
      await expect(commitWorkspaceTransaction({ pmRoot, transactionId: "partial-effect", author: "agent", steps: [{
        id: "partial", inspect: async () => ({ state: "pending" }), compensatePending: true,
        prepareCompensation: async () => ({ value }),
        apply: async () => { value = "partial"; throw new Error("second internal write failed"); },
        compensate: async (data) => { value = (data as { value: string }).value; },
      }] })).rejects.toThrow("second internal write failed");
      expect(value).toBe("original");
      expect(JSON.parse(await readFile(path.join(pmRoot, "transactions", "sdk", "partial-effect.json"), "utf8"))).toMatchObject({ status: "compensated", startedStepIds: [], compensationData: {} });
    } finally { await rm(pmRoot, { recursive: true, force: true }); }
  });

  it("commits multiple ordered mutations and replays the durable result", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const events: string[] = [];
      const first = { state: "pending" as const, value: 0 };
      const second = { state: "pending" as const, value: 10 };
      const options = {
        pmRoot,
        transactionId: "multi-item-commit",
        author: "transaction-agent",
        lockTtlSeconds: 60,
        lockWaitMs: 5_000,
        steps: [
          createTestStep("first", first, events),
          createTestStep("second", second, events),
        ],
      };
      await expect(commitWorkspaceTransaction(options)).resolves.toMatchObject({
        transactionId: "multi-item-commit",
        status: "committed",
        recovered: false,
        results: { first: { value: 1 }, second: { value: 11 } },
      });
      await expect(commitWorkspaceTransaction(options)).resolves.toMatchObject({
        recovered: true,
      });
      expect(events).toEqual(["apply:first", "apply:second"]);
      expect(
        JSON.parse(
          await readFile(
            path.join(pmRoot, "transactions", "sdk", "multi-item-commit.json"),
            "utf8",
          ),
        ),
      ).toMatchObject({
        status: "committed",
        completedStepIds: ["first", "second"],
      });
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("compensates every applied mutation in reverse order on ordinary failure", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const events: string[] = [];
      const states = [0, 10, 20].map((value) => ({
        state: "pending" as WorkspaceTransactionStepState,
        value,
      }));
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "compensate-all",
          author: "transaction-agent",
          steps: states.map((state, index) =>
            createTestStep(`step-${index + 1}`, state, events),
          ),
          onTransition: ({ transition }) => {
            if (transition === "committing")
              throw new Error("commit gate failed");
          },
        }),
      ).rejects.toThrow("commit gate failed");
      expect(events).toEqual([
        "apply:step-1",
        "apply:step-2",
        "apply:step-3",
        "compensate:step-3",
        "compensate:step-2",
        "compensate:step-1",
      ]);
      expect(states).toEqual([
        { state: "compensated", value: 0 },
        { state: "compensated", value: 10 },
        { state: "compensated", value: 20 },
      ]);

      let applied = false;
      let aggregate: unknown;
      try {
        await commitWorkspaceTransaction({
          pmRoot,
          transactionId: "dual-failure",
          author: "transaction-agent",
          steps: [
            {
              id: "step",
              inspect: async () => ({
                state: applied ? "applied" : "pending",
              }),
              apply: async () => {
                applied = true;
                return { applied };
              },
              compensate: async () => {
                throw new Error("compensation failed");
              },
            },
          ],
          onTransition: ({ transition }) => {
            if (transition === "committing") throw new Error("forward failed");
          },
        });
      } catch (error) {
        aggregate = error;
      }
      expect(aggregate).toBeInstanceOf(AggregateError);
      expect((aggregate as AggregateError).errors).toEqual([
        expect.objectContaining({ message: "forward failed" }),
        expect.objectContaining({ message: "compensation failed" }),
      ]);
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("rejects non-JSON durable values without stranding applied mutations", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      let applied = false;
      let resultKind:
        | "bigint"
        | "nonfinite"
        | "undefined"
        | "symbol"
        | "valid" = "bigint";
      const step: WorkspaceTransactionStep = {
        id: "runtime-json",
        inspect: async () => ({
          state: applied ? "applied" : "pending",
          ...(applied && resultKind === "valid"
            ? { result: { safe: true } }
            : {}),
        }),
        prepareCompensation: async () => ({ before: applied }),
        apply: async () => {
          applied = true;
          if (resultKind === "bigint")
            return 1n as unknown as WorkspaceTransactionJsonValue;
          if (resultKind === "nonfinite") return { sequence: Number.NaN };
          if (resultKind === "undefined")
            return { dropped: undefined } as unknown as WorkspaceTransactionJsonValue;
          if (resultKind === "symbol")
            return { dropped: Symbol("value") } as unknown as WorkspaceTransactionJsonValue;
          return { safe: true };
        },
        compensate: async () => {
          applied = false;
        },
      };
      const options = {
        pmRoot,
        transactionId: "runtime-json",
        author: "agent",
        steps: [step],
      };

      await expect(commitWorkspaceTransaction(options)).rejects.toThrow(
        "Step runtime-json result must be JSON serializable",
      );
      expect(applied).toBe(false);
      expect(
        JSON.parse(
          await readFile(
            path.join(pmRoot, "transactions", "sdk", "runtime-json.json"),
            "utf8",
          ),
        ),
      ).toMatchObject({ status: "compensated", results: {} });

      resultKind = "nonfinite";
      await expect(commitWorkspaceTransaction(options)).rejects.toThrow(
        "Step runtime-json result must be JSON serializable",
      );
      expect(applied).toBe(false);

      resultKind = "undefined";
      await expect(commitWorkspaceTransaction(options)).rejects.toThrow(
        "Step runtime-json result must be JSON serializable",
      );
      resultKind = "symbol";
      await expect(commitWorkspaceTransaction(options)).rejects.toThrow(
        "Step runtime-json result must be JSON serializable",
      );
      expect(applied).toBe(false);

      resultKind = "valid";
      await expect(commitWorkspaceTransaction(options)).resolves.toMatchObject({
        recovered: true,
        results: { "runtime-json": { safe: true } },
      });

      step.prepareCompensation = async () =>
        (() => undefined) as unknown as WorkspaceTransactionJsonValue;
      applied = false;
      await expect(
        commitWorkspaceTransaction({
          ...options,
          transactionId: "runtime-json-undefined",
        }),
      ).rejects.toThrow("compensation data must be JSON serializable");
      expect(applied).toBe(false);
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("recovers crashes before and after step journal writes", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const events: string[] = [];
      const first = {
        state: "pending" as WorkspaceTransactionStepState,
        value: 0,
      };
      const second = {
        state: "pending" as WorkspaceTransactionStepState,
        value: 0,
      };
      const steps = [
        createTestStep("first", first, events),
        createTestStep("second", second, events),
      ];
      await expect(
        commitWorkspaceTransaction({
          pmRoot: " ",
          transactionId: "bad-root",
          author: "agent",
          steps: [],
        }),
      ).rejects.toThrow("Transaction pmRoot must be non-empty");
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "crash-recovery",
          author: "transaction-agent",
          steps,
          onTransition: ({ transition, stepId }) => {
            if (transition === "step_applied" && stepId === "first")
              throw new WorkspaceTransactionInterruptedError(
                "crash before record",
              );
          },
        }),
      ).rejects.toThrow("crash before record");
      expect(first.state).toBe("applied");
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "crash-recovery",
          author: "transaction-agent",
          steps,
          onTransition: ({ transition, stepId }) => {
            if (transition === "step_recorded" && stepId === "second")
              throw new WorkspaceTransactionInterruptedError(
                "crash after record",
              );
          },
        }),
      ).rejects.toThrow("crash after record");
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "crash-recovery",
          author: "transaction-agent",
          steps,
        }),
      ).resolves.toMatchObject({ status: "committed", recovered: true });
      expect(events).toEqual(["apply:first", "apply:second"]);
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("resumes interrupted compensation before starting the next attempt", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const events: string[] = [];
      const first = {
        state: "pending" as WorkspaceTransactionStepState,
        value: 0,
      };
      const second = {
        state: "pending" as WorkspaceTransactionStepState,
        value: 0,
      };
      const steps = [
        createTestStep("first", first, events),
        createTestStep("second", second, events),
      ];
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "compensation-recovery",
          author: "transaction-agent",
          steps,
          onTransition: ({ transition, stepId }) => {
            if (transition === "committing") throw new Error("abort attempt");
            if (transition === "step_compensated" && stepId === "second")
              throw new WorkspaceTransactionInterruptedError(
                "crash during compensation",
              );
          },
        }),
      ).rejects.toThrow("crash during compensation");
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "compensation-recovery",
          author: "transaction-agent",
          steps,
        }),
      ).resolves.toMatchObject({ status: "committed", recovered: true });
      expect(events).toEqual([
        "apply:first",
        "apply:second",
        "compensate:second",
        "compensate:first",
        "apply:first",
        "apply:second",
      ]);
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("durably compensates when inspection itself reports a conflict", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const events: string[] = [];
      const item = {
        state: "pending" as WorkspaceTransactionStepState,
        value: 0,
      };
      let conflict = true;
      let conflictInspections = 0;
      let relationshipApplied = false;
      const relationship: WorkspaceTransactionStep = {
        id: "relationship",
        inspect: async () => {
          conflictInspections += 1;
          if (conflict && conflictInspections > 2)
            throw new TypeError("conflicting relationship winner");
          return { state: relationshipApplied ? "applied" : "pending" };
        },
        apply: async () => {
          relationshipApplied = true;
          events.push("apply:relationship");
          if (conflict) throw new TypeError("conflicting relationship winner");
          return { relationship: "committed" };
        },
        compensate: async () => {
          if (relationshipApplied) relationshipApplied = false;
          events.push("reconcile:relationship");
        },
      };
      const options = {
        pmRoot,
        transactionId: "inspection-conflict",
        author: "agent",
        steps: [createTestStep("item", item, events), relationship],
      };
      await expect(commitWorkspaceTransaction(options)).rejects.toThrow(
        "conflicting relationship winner",
      );
      expect(
        JSON.parse(
          await readFile(
            path.join(
              pmRoot,
              "transactions",
              "sdk",
              "inspection-conflict.json",
            ),
            "utf8",
          ),
        ),
      ).toMatchObject({ status: "compensated", completedStepIds: [] });
      expect(item.state).toBe("compensated");

      conflict = false;
      await expect(commitWorkspaceTransaction(options)).resolves.toMatchObject({
        status: "committed",
        recovered: true,
        results: { relationship: { relationship: "committed" } },
      });
      expect(events).toEqual([
        "apply:item",
        "apply:relationship",
        "reconcile:relationship",
        "compensate:item",
        "apply:item",
        "apply:relationship",
      ]);
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("keeps journal discovery atomic when a later inspection fails", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const events: string[] = [];
      const first = {
        state: "pending" as WorkspaceTransactionStepState,
        value: 0,
      };
      let conflict = true;
      let secondInspections = 0;
      let secondApplied = false;
      const steps: WorkspaceTransactionStep[] = [
        createTestStep("first", first, events),
        {
          id: "second",
          inspect: async () => {
            secondInspections += 1;
            if (conflict && secondInspections > 1)
              throw new TypeError("discovery conflict");
            return { state: secondApplied ? "applied" : "pending" };
          },
          apply: async () => {
            secondApplied = true;
            events.push("apply:second");
            return { applied: true };
          },
          compensate: async () => {
            secondApplied = false;
            events.push("compensate:second");
          },
        },
      ];
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "atomic-discovery",
          author: "agent",
          steps,
          onTransition: ({ transition, stepId }) => {
            if (transition === "step_recorded" && stepId === "first")
              throw new WorkspaceTransactionInterruptedError(
                "stop before second",
              );
          },
        }),
      ).rejects.toThrow("stop before second");
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "atomic-discovery",
          author: "agent",
          steps,
        }),
      ).rejects.toThrow("discovery conflict");
      expect(
        JSON.parse(
          await readFile(
            path.join(pmRoot, "transactions", "sdk", "atomic-discovery.json"),
            "utf8",
          ),
        ),
      ).toMatchObject({
        status: "compensated",
        startedStepIds: [],
        completedStepIds: [],
        results: {},
        compensationData: {},
      });
      conflict = false;
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "atomic-discovery",
          author: "agent",
          steps,
        }),
      ).resolves.toMatchObject({ status: "committed", recovered: true });
      expect(events).toEqual([
        "apply:first",
        "compensate:first",
        "apply:first",
        "apply:second",
      ]);
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("rejects malformed plans and journal drift", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "empty-plan",
          author: "agent",
          steps: [],
        }),
      ).rejects.toThrow("at least one step");
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "bad/id",
          author: "agent",
          steps: [],
        }),
      ).rejects.toThrow("Transaction id");
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "empty",
          author: " ",
          steps: [],
        }),
      ).rejects.toThrow("author");
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: null as unknown as string,
          author: "agent",
          steps: [],
        }),
      ).rejects.toThrow("Transaction id must be a string");
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "wrong-author-type",
          author: 42 as unknown as string,
          steps: [],
        }),
      ).rejects.toThrow("Transaction author must be a string");
      const state = {
        state: "pending" as WorkspaceTransactionStepState,
        value: 0,
      };
      const duplicate = createTestStep("same", state, []);
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "bad-lock-ttl",
          author: "agent",
          lockTtlSeconds: 0,
          steps: [duplicate],
        }),
      ).rejects.toThrow("lock TTL");
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "bad-lock-wait",
          author: "agent",
          lockWaitMs: 1.5,
          steps: [duplicate],
        }),
      ).rejects.toThrow("lock wait");
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "duplicate",
          author: "agent",
          steps: [duplicate, duplicate],
        }),
      ).rejects.toThrow("must be unique");
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "wrong-step-type",
          author: "agent",
          steps: [{ ...duplicate, id: false as unknown as string }],
        }),
      ).rejects.toThrow("Transaction step id must be a string");
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "padded-step-id",
          author: "agent",
          steps: [{ ...duplicate, id: " same " }],
        }),
      ).rejects.toThrow("must not contain surrounding whitespace");

      const mutableSteps = [duplicate];
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "stable-plan",
          author: "agent",
          steps: mutableSteps,
          onTransition: ({ transition }) => {
            if (transition === "prepared")
              mutableSteps.push(createTestStep("late", state, []));
          },
        }),
      ).resolves.toMatchObject({ results: { same: { value: 1 } } });
      expect(mutableSteps).toHaveLength(2);
      const journalDir = path.join(pmRoot, "transactions", "sdk");
      await mkdir(journalDir, { recursive: true });
      await writeFile(
        path.join(journalDir, "drift.json"),
        '{"schemaVersion":1,"transactionId":"other"}\n',
        "utf8",
      );
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "drift",
          author: "agent",
          steps: [createTestStep("step", state, [])],
        }),
      ).rejects.toMatchObject({ context: { code: "transaction_journal_invalid" } });
      await writeFile(
        path.join(journalDir, "drift.json"),
        "not-json\n",
        "utf8",
      );
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "drift",
          author: "agent",
          steps: [createTestStep("step", state, [])],
        }),
      ).rejects.toMatchObject({ context: { code: "transaction_journal_invalid" }, message: expect.stringContaining("invalid JSON") });
      await writeFile(path.join(journalDir, "drift.json"), "null\n", "utf8");
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "drift",
          author: "agent",
          steps: [createTestStep("step", state, [])],
        }),
      ).rejects.toMatchObject({ context: { code: "transaction_journal_invalid" } });
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("rejects forged journal lifecycle state before replay", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const journalDir = path.join(pmRoot, "transactions", "sdk");
      await mkdir(journalDir, { recursive: true });
      const state = {
        state: "pending" as WorkspaceTransactionStepState,
        value: 0,
      };
      const steps = [createTestStep("step", state, [])];
      const base = {
        schemaVersion: 1,
        transactionId: "forged",
        author: "agent",
        status: "applying",
        attempt: 1,
        createdAt: "2026-07-18T00:00:00.000Z",
        updatedAt: "2026-07-18T00:00:00.000Z",
        stepIds: ["step"],
        startedStepIds: [] as string[],
        completedStepIds: [] as string[],
        results: {},
        compensationData: {},
      };
      const malformed = [
        [],
        { ...base, schemaVersion: undefined },
        { ...base, schemaVersion: 2 },
        { ...base, transactionId: "other" },
        { ...base, results: [] },
        { ...base, compensationData: [] },
        { ...base, compensationData: { step: { before: true } } },
        { ...base, startedStepIds: ["unknown"] },
        { ...base, startedStepIds: ["step", "step"] },
        { ...base, completedStepIds: ["unknown"] },
        { ...base, completedStepIds: ["step", "step"] },
        { ...base, results: { step: { value: 1 } } },
        { ...base, status: "committed" },
        { ...base, status: "compensated", completedStepIds: ["step"] },
        { ...base, stepIds: null },
        { ...base, stepIds: [1] },
        { ...base, stepIds: ["step", "step"] },
        { ...base, attempt: 1.5 },
        { ...base, author: null },
        { ...base, createdAt: null },
        { ...base, updatedAt: null },
        { ...base, status: "unknown" },
        { ...base, status: undefined },
        { ...base, status: { toString: null } },
      ];
      for (const journal of malformed) {
        const raw = `${JSON.stringify(journal)}\n`;
        await writeFile(
          path.join(journalDir, "forged.json"),
          raw,
          "utf8",
        );
        await expect(
          commitWorkspaceTransaction({
            pmRoot,
            transactionId: "forged",
            author: "agent",
            steps,
          }),
        ).rejects.toMatchObject({ exitCode: 4, context: { code: "transaction_journal_invalid" } });
        expect(await readFile(path.join(journalDir, "forged.json"), "utf8")).toBe(raw);
        expect(state).toEqual({ state: "pending", value: 0 });
      }
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("keeps adversarial step ids safe and rebuilds stale recovery state", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      const events: string[] = [];
      const adversarial = {
        state: "pending" as WorkspaceTransactionStepState,
        value: 0,
      };
      const result = await commitWorkspaceTransaction({
        pmRoot,
        transactionId: "prototype-safe",
        author: "agent",
        steps: [createTestStep("__proto__", adversarial, events)],
      });
      expect(Object.getPrototypeOf(result.results)).toBeNull();
      expect(Object.hasOwn(result.results, "__proto__")).toBe(true);
      expect(result.results.__proto__).toEqual({ value: 1 });

      const stale = {
        state: "pending" as WorkspaceTransactionStepState,
        value: 0,
      };
      const staleStep = createTestStep("stale", stale, events);
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "stale-recovery",
          author: "agent",
          steps: [staleStep],
          onTransition: ({ transition }) => {
            if (transition === "step_recorded")
              throw new WorkspaceTransactionInterruptedError("crash");
          },
        }),
      ).rejects.toThrow("crash");
      stale.state = "pending";
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "stale-recovery",
          author: "agent",
          steps: [staleStep],
        }),
      ).resolves.toMatchObject({
        status: "committed",
        results: { stale: { value: 2 } },
      });
      expect(events).toEqual(["apply:__proto__", "apply:stale", "apply:stale"]);
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("commits result-free recovered steps and skips already compensated work", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      let inspectionCount = 0;
      let recoveredInspections = 0;
      const recovered: WorkspaceTransactionStep = {
        id: "recovered",
        inspect: async () => ({
          state: ++recoveredInspections === 1 ? "pending" : "applied",
        }),
        apply: async () => {
          throw new Error("recovered step must not be applied twice");
        },
        compensate: async () => undefined,
      };
      const resultFree: WorkspaceTransactionStep = {
        id: "result-free",
        inspect: async () => ({ state: "pending" }),
        apply: async () => undefined,
        compensate: async () => undefined,
      };
      const discovered: WorkspaceTransactionStep = {
        id: "discovered",
        inspect: async () => ({ state: "applied" }),
        apply: async () => {
          throw new Error("discovered step must not be applied twice");
        },
        compensate: async () => undefined,
      };
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "result-free",
          author: "agent",
          steps: [discovered, recovered, resultFree],
        }),
      ).resolves.toMatchObject({ results: {} });

      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "already-compensated",
          author: "agent",
          steps: [
            {
              id: "step",
              inspect: async () => ({
                state: ++inspectionCount < 3 ? "pending" : "compensated",
              }),
              apply: async () => undefined,
              compensate: async () => {
                throw new Error("compensated step must not run again");
              },
            },
          ],
          onTransition: ({ transition }) => {
            if (transition === "committing") throw new Error("abort");
          },
        }),
      ).rejects.toThrow("abort");

      let raceInspection = 0;
      await expect(
        commitWorkspaceTransaction({
          pmRoot,
          transactionId: "compensation-race",
          author: "agent",
          steps: [
            {
              id: "step",
              inspect: async () => ({
                state:
                  ++raceInspection === 2
                    ? "applied"
                    : ("compensated" as WorkspaceTransactionStepState),
              }),
              apply: async () => undefined,
              compensate: async () => {
                throw new Error("concurrently compensated step must not run");
              },
            },
          ],
          onTransition: ({ transition }) => {
            if (transition === "committing") throw new Error("race abort");
          },
        }),
      ).rejects.toThrow("race abort");
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });
});

describe("workspace transaction journals after a rolled-back attempt", () => {
  it("accepts a re-planned document under the same id once the previous attempt is compensated, but never while it is resumable", async () => {
    const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-sdk-transaction-"));
    try {
      let failFirst = true;
      const applied = new Set<string>();
      const step = (id: string) => ({
        id,
        inspect: async () => ({ state: applied.has(id) ? ("applied" as const) : ("pending" as const), ...(applied.has(id) ? { result: { id } } : {}) }),
        prepareCompensation: async () => ({ id }),
        apply: async () => {
          if (failFirst) {
            failFirst = false;
            throw new Error("rival writer changed the key");
          }
          applied.add(id);
          return { id };
        },
        compensate: async () => {
          applied.delete(id);
        },
      });
      const base = { pmRoot, transactionId: "replanned-import", author: "agent" };
      await expect(commitWorkspaceTransaction({ ...base, steps: [step("create-row-1")] })).rejects.toThrow("rival writer changed the key");
      const journalFile = path.join(pmRoot, "transactions", "sdk", "replanned-import.json");
      expect(JSON.parse(await readFile(journalFile, "utf8"))).toMatchObject({ status: "compensated", attempt: 1 });
      // The rolled-back attempt holds nothing to resume, so the re-planned step set starts attempt 2.
      const committed = await commitWorkspaceTransaction({ ...base, steps: [step("update-row-1")] });
      expect(committed).toMatchObject({ recovered: true, results: { "update-row-1": { id: "update-row-1" } } });
      expect(JSON.parse(await readFile(journalFile, "utf8"))).toMatchObject({ status: "committed", attempt: 2, stepIds: ["update-row-1"] });
      // A committed journal still replays only its own plan.
      await expect(commitWorkspaceTransaction({ ...base, steps: [step("create-row-2")] })).rejects.toMatchObject({ context: { code: "transaction_plan_mismatch" } });
    } finally {
      await rm(pmRoot, { recursive: true, force: true });
    }
  });
});
