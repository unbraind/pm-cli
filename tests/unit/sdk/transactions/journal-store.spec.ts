/**
 * A journal is one snapshot followed by a record per step, so the bytes a step writes do not grow with the batch. Every
 * interruption still leaves a journal that reads, resumes, compensates and abandons as before (GH-1893).
 */
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  abandonWorkspaceTransaction,
  commitWorkspaceTransaction,
  readWorkspaceTransaction,
  WorkspaceTransactionInterruptedError,
  type CommitWorkspaceTransactionOptions,
  type WorkspaceTransactionStep,
} from "../../../../src/sdk/workspace-transaction.js";
import { runWorkspaceTransactionGc } from "../../../../src/sdk/workspace-transaction-gc.js";
import { readStoredJournal } from "../../../../src/sdk/transactions/journal-store.js";

/** Sees every write and append the code under test submits, before it reaches the disk; the others run once, right before and after the next append. */
const observed = vi.hoisted(() => ({
  write: undefined as ((kind: "write" | "append", file: string, bytes: number) => Promise<void>) | undefined,
  appending: undefined as ((bytes: number) => Promise<void>) | undefined,
  appended: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const seen = async (kind: "write" | "append", file: unknown, data: unknown) => observed.write?.(kind, String(file), Buffer.byteLength(String(data)));
  const wrapped = {
    ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => { await seen("write", args[0], args[1]); return actual.writeFile(...args); },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const append = handle.appendFile.bind(handle);
      handle.appendFile = async (...data) => {
        await seen("append", args[0], data[0]);
        const { appending, appended } = observed;
        observed.appending = observed.appended = undefined;
        await appending?.(Buffer.byteLength(data[0] as Uint8Array));
        await append(...data);
        await appended?.();
      };
      return handle;
    },
  };
  return { ...wrapped, default: wrapped };
});
afterEach(() => { observed.write = observed.appending = observed.appended = undefined; });

const ID = "batch";
const diskFull = () => Object.assign(new Error("disk full"), { code: "ENOSPC" });
const LINE_BREAK = 0x0a;
const stepId = (index: number) => `step-${String(index).padStart(4, "0")}`;
const [FIRST, SECOND, THIRD] = [0, 1, 2].map(stepId) as [string, string, string];

/** In-memory steps whose effects outlive an interrupted attempt, as stored items do. */
function plan(count: number): { steps: WorkspaceTransactionStep[]; applied: Set<string> } {
  const applied = new Set<string>();
  const steps = Array.from({ length: count }, (_, index): WorkspaceTransactionStep => {
    const id = stepId(index);
    return {
      id,
      inspect: async () => (applied.has(id) ? { state: "applied", result: { id } } : { state: "pending" }),
      prepareCompensation: async () => ({ before: `${id} \uFFFD` }),
      apply: async () => { applied.add(id); return { id }; },
      compensate: async () => { applied.delete(id); },
    };
  });
  return { steps, applied };
}

async function withRoot(run: (pmRoot: string, file: string) => Promise<void>): Promise<void> {
  const pmRoot = await mkdtemp(path.join(tmpdir(), "pm-journal-store-"));
  try {
    await run(pmRoot, path.join(pmRoot, "transactions", "sdk", `${ID}.json`));
  } finally {
    await rm(pmRoot, { recursive: true, force: true });
  }
}

/** Another writer stores the same progress as a snapshot alone, optionally as long as the file is after the given append. */
async function replaceBySnapshot(file: string, appended?: number): Promise<void> {
  const text = JSON.stringify((await readStoredJournal(file) as { journal: unknown }).journal);
  const size = appended === undefined ? 0 : (await readFile(file)).length + appended;
  await writeFile(`${file}.new`, text + " ".repeat(Math.max(0, size - Buffer.byteLength(text))));
  await rename(`${file}.new`, file);
}

type Commit = Partial<CommitWorkspaceTransactionOptions> & { pmRoot: string; steps: WorkspaceTransactionStep[] };
type OnTransition = NonNullable<CommitWorkspaceTransactionOptions["onTransition"]>;
const commit = (options: Commit) => commitWorkspaceTransaction({ transactionId: ID, author: "agent", recoveryData: options.steps.map((step) => step.id), ...options });
const abandon = (pmRoot: string, steps: WorkspaceTransactionStep[], onTransition?: OnTransition) =>
  abandonWorkspaceTransaction({ pmRoot, transactionId: ID, author: "agent", reason: "replaced", resolveSteps: () => steps, onTransition });

/** Stop at the given transition of the given step as a crash would. */
const crashAt = (transition: string, step?: string): OnTransition => (context) => {
  if (context.transition === transition && context.stepId === step) throw new WorkspaceTransactionInterruptedError("crash");
};
const interrupt = (pmRoot: string, steps: WorkspaceTransactionStep[], transition: string, step?: string) =>
  expect(commit({ pmRoot, steps, onTransition: crashAt(transition, step) })).rejects.toThrow("crash");

const invalid = { context: { code: "transaction_journal_invalid" } };
/** The snapshot and the step records of a stored journal. */
const split = (text: string) => {
  const end = text.indexOf("\n}\n") + 3;
  return { snapshot: text.slice(0, end), records: text.slice(end).split("\n").slice(0, -1) };
};
const join = (snapshot: string, records: readonly string[]) => `${snapshot}${records.map((record) => `${record}\n`).join("")}`;

describe("stored transaction journals", () => {
  it("writes the same bytes per step whatever the batch size", async () => {
    const perStep: number[] = [];
    const appendSizes: number[][] = [];
    for (const count of [20, 200]) {
      await withRoot(async (pmRoot, file) => {
        let total = 0;
        const [snapshots, appends]: [number[], number[]] = [[], []];
        observed.write = async (kind, target, bytes) => {
          // A snapshot is written to a temporary file beside the journal and renamed over it.
          if (!path.basename(target).includes(`${ID}.json`)) return;
          total += bytes;
          if (kind === "append") expect(target).toBe(file);
          (kind === "append" ? appends : snapshots).push(bytes);
        };
        await commit({ pmRoot, steps: plan(count).steps });
        // Prepared, inspected and committed; a start and a completion per step, each always the same size.
        expect([snapshots.length, appends.length]).toEqual([3, count * 2]);
        appendSizes.push([...new Set(appends)]);
        perStep.push(total / count);
      });
    }
    expect(appendSizes[0]).toHaveLength(2);
    expect(appendSizes[1]).toEqual(appendSizes[0]);
    expect(perStep[1]).toBeLessThanOrEqual(perStep[0]);
  });

  it.each([
    ["prepared", undefined, [], []],
    ["step_applied", FIRST, [FIRST], []],
    ["step_recorded", FIRST, [FIRST], [FIRST]],
    ["step_applied", SECOND, [FIRST, SECOND], [FIRST]],
    ["step_recorded", SECOND, [FIRST, SECOND], [FIRST, SECOND]],
    ["committing", undefined, [FIRST, SECOND], [FIRST, SECOND]],
  ] as const)("reads and finishes a commit interrupted at %s %s", async (transition, step, started, completed) => {
    await withRoot(async (pmRoot, file) => {
      const { steps } = plan(2);
      await interrupt(pmRoot, steps, transition, step);
      const read = (await readWorkspaceTransaction(pmRoot, ID))!;
      expect(read).toMatchObject({ schemaVersion: 1, status: "applying", startedStepIds: started, completedStepIds: completed });
      expect({ ...read.compensationData }).toEqual(Object.fromEntries(started.map((id) => [id, { before: `${id} \uFFFD` }])));
      expect({ ...read.results }).toEqual(Object.fromEntries(completed.map((id) => [id, { id }])));
      // An earlier version refuses the file once it holds progress its snapshot does not.
      const text = await readFile(file, "utf8");
      if (started.length === 0) expect(JSON.parse(text)).toMatchObject({ startedStepIds: [] });
      else expect(() => JSON.parse(text)).toThrow(SyntaxError);
      await expect(commit({ pmRoot, steps })).resolves.toMatchObject({ recovered: true, results: { [FIRST]: { id: FIRST }, [SECOND]: { id: SECOND } } });
      // A finished journal is plain JSON, and the only file.
      expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ schemaVersion: 1, status: "committed", startedStepIds: [FIRST, SECOND], completedStepIds: [FIRST, SECOND], recoveryData: [FIRST, SECOND] });
      expect(await readdir(path.dirname(file))).toEqual([`${ID}.json`]);
    });
  });

  it("replays a commit interrupted after it was stored", async () => {
    await withRoot(async (pmRoot, file) => {
      const { steps } = plan(1);
      await interrupt(pmRoot, steps, "committed");
      const stored = await readFile(file, "utf8");
      // The answer comes from the journal: no step may be asked again.
      const refuse = async () => { throw new Error("A committed step was called again"); };
      const spent = steps.map(({ id }) => ({ id, inspect: refuse, prepareCompensation: refuse, apply: refuse, compensate: refuse }));
      await expect(commit({ pmRoot, steps: spent })).resolves.toMatchObject({ status: "committed", recovered: true, results: { [FIRST]: { id: FIRST } } });
      expect(await readFile(file, "utf8")).toBe(stored);
    });
  });

  it.each([
    ["compensating", undefined, "compensating", [FIRST, SECOND, THIRD]],
    ["step_compensating", THIRD, "compensating", [FIRST, SECOND, THIRD]],
    ["step_compensated", THIRD, "compensating", [FIRST, SECOND]],
    ["step_compensated", FIRST, "compensating", []],
    ["compensated", undefined, "compensated", []],
  ] as const)("keeps the progress of an abandonment interrupted at %s %s, and finishes it", async (transition, step, status, left) => {
    await withRoot(async (pmRoot, file) => {
      const { steps, applied } = plan(3);
      await interrupt(pmRoot, steps, "step_recorded", THIRD);
      await expect(abandon(pmRoot, steps, crashAt(transition, step))).rejects.toThrow("crash");
      const read = (await readWorkspaceTransaction(pmRoot, ID))!;
      expect(read).toMatchObject({ schemaVersion: 2, status, abandonment: { reason: "replaced" }, startedStepIds: left, completedStepIds: left });
      expect([Object.keys(read.results), Object.keys(read.compensationData)]).toEqual([left, left]);
      await expect(commit({ pmRoot, steps })).rejects.toMatchObject({ context: { code: "transaction_abandoned" } });
      await expect(abandon(pmRoot, steps)).resolves.toMatchObject({ status: "abandoned" });
      expect(applied.size).toBe(0);
      expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ schemaVersion: 2, status: "abandoned" });
    });
  });

  it("ignores a record cut short by a crash, and never appends after one", async () => {
    await withRoot(async (pmRoot, file) => {
      const { steps } = plan(2);
      await interrupt(pmRoot, steps, "step_recorded", FIRST);
      const whole = await readFile(file, "utf8");
      const [started, completed] = split(whole).records as [string, string];
      // Up to the whole record without its line break.
      for (let cut = 1; cut <= completed.length; cut += 1) {
        await writeFile(file, `${join(split(whole).snapshot, [started])}${completed.slice(0, cut)}`);
        expect(await readWorkspaceTransaction(pmRoot, ID), String(cut)).toMatchObject({ startedStepIds: [FIRST], completedStepIds: [] });
      }
      await writeFile(file, `${whole}${completed.slice(0, 90)}`);
      let appends = 0;
      observed.write = async (kind) => {
        if (kind !== "append") return;
        appends += 1;
        expect(await readWorkspaceTransaction(pmRoot, ID)).toMatchObject({ completedStepIds: [FIRST], startedStepIds: appends === 1 ? [FIRST] : [FIRST, SECOND] });
      };
      await expect(commit({ pmRoot, steps })).resolves.toMatchObject({ recovered: true, status: "committed" });
      expect(appends).toBe(2);
    });
  });

  it("refuses a file edited after its first record, and garbage collection keeps it", async () => {
    await withRoot(async (pmRoot, file) => {
      const { steps, applied } = plan(2);
      const crash = crashAt("step_applied", SECOND);
      await expect(commit({ pmRoot, steps, recoveryData: "\uFFFD", onTransition: crash })).rejects.toThrow("crash");
      const whole = await readFile(file, "utf8");
      const { snapshot, records } = split(whole);
      const [first, second, third] = records as [string, string, string];
      expect(records).toHaveLength(3);
      const edit = (change: Record<string, unknown>) => join(`${JSON.stringify({ ...JSON.parse(snapshot), ...change }, null, 2)}\n`, records);
      const bytes = Buffer.from(whole);
      // Decoded as text, a character that lost its last byte reads as the whole one.
      const cutCharacter = (character: number) => Buffer.concat([bytes.subarray(0, character + 2), bytes.subarray(character + 3)]);
      const damaged: Record<string, string | Buffer> = {
        "a dropped first record": join(snapshot, [second, third]),
        "a dropped middle record": join(snapshot, [first, third]),
        "reordered records": join(snapshot, [second, first, third]),
        "a repeated record": join(snapshot, [first, first, second, third]),
        "a record of another step": whole.replace(`"step":"${FIRST}"`, `"step":"${SECOND}"`),
        "another transition": whole.replace('"state":"started"', '"state":"compensated"'),
        "a cut record before others": join(snapshot, [first.slice(0, 80), second, third]),
        "an empty line": join(snapshot, [first, "", second, third]),
        "text after the last record": `${whole}{}\n`,
        "a damaged last line break": `${whole.slice(0, -1)}\v`,
        "a brace for the last line break": `${whole.slice(0, -1)}}`,
        "another length": join(snapshot, [first, second, `${third.slice(0, 74)}9${third.slice(75)}`]),
        "a length written differently": join(snapshot, [first, second, `${third.slice(0, 65)}+${third.slice(66)}`]),
        "no space after the length, and no last line break": `${whole.slice(0, 75 - third.length - 1)}0${third.slice(76)}0`,
        "a damaged last record without its line break": whole.slice(0, -1).replace(/"state":"started"([^\n]*)$/u, '"state":"startet"$1'),
        "only digits where a header was cut": `${whole.slice(0, 64 - third.length - 1)}${"0".repeat(8)}`,
        "an impossible length, and no last line break": `${whole.slice(0, 72 - third.length - 1)}1e5${third.slice(75)}0`,
        "an unreadable last record": Buffer.concat([bytes.subarray(0, -(third.length + 1 - 64)), Buffer.from(third.slice(64)).map((byte) => byte ^ 0x80), Buffer.from([LINE_BREAK ^ 0x80])]),
        "a byte lost in the snapshot": cutCharacter(bytes.indexOf("\uFFFD")),
        "a byte lost in a record": cutCharacter(bytes.lastIndexOf("\uFFFD")),
        "a snapshot marked committed": edit({ status: "committed" }),
        "a repeated started step": edit({ startedStepIds: [FIRST, FIRST] }),
        "a lost timestamp": edit({ updatedAt: null }),
        "a lost plan": edit({ stepIds: null }),
        "a form feed after the snapshot": `${snapshot}\f`,
        "a cut snapshot": snapshot.slice(0, -10),
        "an array": "[]",
        "no value": "null",
        "a number": "7",
        "no text": "",
      };
      const now = Date.now() + 86_400_000;
      for (const [name, content] of Object.entries(damaged)) {
        await writeFile(file, content);
        await expect(readWorkspaceTransaction(pmRoot, ID), name).rejects.toMatchObject(invalid);
        await expect(commit({ pmRoot, steps }), name).rejects.toMatchObject(invalid);
        expect(await runWorkspaceTransactionGc(pmRoot, { dryRun: false, retentionDays: 0, now }), name).toMatchObject({ removed: [], entries: [{ status: null, reason: "unparseable" }], warnings: [`transaction_journal_unparseable:${ID}.json`] });
        expect(await readFile(file), name).toEqual(Buffer.from(content));
      }
      expect(applied).toEqual(new Set([FIRST, SECOND]));
      await writeFile(file, whole);
      await expect(commit({ pmRoot, steps })).resolves.toMatchObject({ recovered: true, status: "committed" });
    });
  });

  it("refuses an abandonment whose retirement was removed instead of applying the plan again", async () => {
    await withRoot(async (pmRoot, file) => {
      const { steps } = plan(2);
      await interrupt(pmRoot, steps, "step_recorded", SECOND);
      await expect(abandon(pmRoot, steps, crashAt("step_compensated", SECOND))).rejects.toThrow("crash");
      const { snapshot, records } = split(await readFile(file, "utf8"));
      await writeFile(file, join(`${JSON.stringify({ ...JSON.parse(snapshot), schemaVersion: 1, abandonment: undefined }, null, 2)}\n`, records));
      await expect(commit({ pmRoot, steps })).rejects.toMatchObject(invalid);
    });
  });

  type Change = [string, (file: string) => Promise<void> | void];
  const changes: Change[] = [
    ["gone", (file) => rm(file)],
    ["without its last line break", async (file) => writeFile(file, (await readFile(file, "utf8")).slice(0, -1))],
    ["replaced by a snapshot of the same progress", (file) => replaceBySnapshot(file)],
    ["replaced by a snapshot of the same size", (file) => replaceBySnapshot(file, 0)],
  ];
  // Windows neither replaces a read-only file nor one that is still open.
  const posixChanges: Change[] = [
    ["not writable, only replaceable", (file) => chmod(file, 0o444)],
    ["replaced before the record is stored", (file) => { observed.appending = () => replaceBySnapshot(file); }],
    ["replaced by one of the expected size", (file) => { observed.appending = (bytes) => replaceBySnapshot(file, bytes); }],
    ["removed before the record is stored", (file) => { observed.appending = () => rm(file); }],
    ["removed after the record is stored", (file) => { observed.appended = () => rm(file); }],
  ];
  it.each(process.platform === "win32" ? changes : [...changes, ...posixChanges])("stores the whole journal again when the file is %s", async (_name, change) => {
    await withRoot(async (pmRoot, file) => {
      const { steps, applied } = plan(3);
      // Whatever a write finds, a reader without a lock could read until then.
      observed.write = async () => { await readWorkspaceTransaction(pmRoot, ID); };
      const seen: unknown[] = [];
      const read = async () => { const { startedStepIds, completedStepIds, compensationData } = (await readWorkspaceTransaction(pmRoot, ID))!; seen.push([startedStepIds, completedStepIds, Object.keys(compensationData)]); };
      const watched: WorkspaceTransactionStep = {
        ...steps[1]!,
        prepareCompensation: async () => { await change(file); return { before: SECOND }; },
        apply: async () => { await read(); return steps[1]!.apply(); },
      };
      const onTransition: OnTransition = async ({ transition, stepId: at }) => {
        if (transition === "committing") throw new Error("stop");
        // Garbage collection judged an earlier attempt of the same transaction and removes its file now.
        if (transition === "step_compensated" && at === THIRD) await change(file);
        if (transition === "step_compensated" && at === SECOND) await read();
      };
      await expect(commit({ pmRoot, steps: [steps[0]!, watched, steps[2]!], onTransition })).rejects.toThrow("stop");
      expect(seen).toEqual([[[FIRST, SECOND], [FIRST], [FIRST, SECOND]], [[FIRST], [FIRST], [FIRST]]]);
      expect(applied.size).toBe(0);
      expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ status: "compensated", startedStepIds: [] });
    });
  });

  it.each([
    ["is refused", "compensated", () => { observed.write = async (kind) => { if (kind === "append") { observed.write = undefined; throw diskFull(); } }; }],
    ["is cut before its line break, and no snapshot can replace it", "applying", (file: string) => {
      observed.appended = async () => {
        await writeFile(file, (await readFile(file, "utf8")).slice(0, -1));
        observed.write = async (_kind, written) => { if (path.basename(written).includes(`${ID}.json`)) throw diskFull(); };
        throw diskFull();
      };
    }],
  ])("neither applies nor undoes a step whose start %s", async (_name, status, fail) => {
    await withRoot(async (pmRoot, file) => {
      const { steps, applied } = plan(2);
      const calls: string[] = [];
      const watched: WorkspaceTransactionStep = {
        ...steps[1]!,
        // Another writer reaches the same state before the start is recorded.
        prepareCompensation: async () => { applied.add(SECOND); fail(file); return null; },
        apply: async () => { calls.push("apply"); return null; },
        compensate: async () => { calls.push("compensate"); },
      };
      const all = [steps[0]!, watched];
      await expect(commit({ pmRoot, steps: all })).rejects.toThrow("disk full");
      observed.write = undefined;
      expect(await readWorkspaceTransaction(pmRoot, ID)).toMatchObject({ status, startedStepIds: status === "applying" ? [FIRST] : [] });
      await abandon(pmRoot, all);
      expect(calls).toEqual([]);
      expect(applied).toEqual(new Set([SECOND]));
    });
  });

  it("resumes an unfinished journal an earlier version wrote", async () => {
    const at = "2026-12-01T00:00:00.000Z";
    const legacy = { schemaVersion: 1, transactionId: ID, author: "agent", status: "applying", attempt: 1, createdAt: at, updatedAt: at, stepIds: [FIRST, SECOND], startedStepIds: [FIRST], completedStepIds: [FIRST], results: { [FIRST]: { id: FIRST } }, compensationData: { [FIRST]: { before: FIRST } } };
    for (const text of [JSON.stringify(legacy), `${JSON.stringify(legacy, null, 2)}\n`, `${JSON.stringify(legacy, null, 2)}\n\n  \n`]) {
      await withRoot(async (pmRoot, file) => {
        const { steps, applied } = plan(2);
        applied.add(FIRST);
        const calls: string[] = [];
        const watched = steps.map((step): WorkspaceTransactionStep => ({
          ...step,
          apply: async () => { calls.push(`apply ${step.id}`); return step.apply(); },
          compensate: async (data) => { calls.push(`compensate ${step.id}`); await step.compensate(data); },
        }));
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, text);
        expect(await readWorkspaceTransaction(pmRoot, ID)).toEqual(legacy);
        await expect(commit({ pmRoot, steps: watched })).resolves.toMatchObject({ recovered: true, status: "committed" });
        expect(calls).toEqual([`apply ${SECOND}`]);
        expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ status: "committed", attempt: 1, startedStepIds: [FIRST, SECOND], completedStepIds: [FIRST, SECOND] });
      });
    }
  });

  it("judges the age of an unfinished journal by its latest record, and keeps it", async () => {
    await withRoot(async (pmRoot, file) => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T00:00:00.000Z") });
      try {
        await expect(commit({ pmRoot, steps: plan(1).steps, onTransition: (context) => {
          if (context.transition === "step_applied") vi.setSystemTime(new Date("2026-12-01T00:10:00.000Z"));
          return crashAt("step_recorded", FIRST)(context);
        } })).rejects.toThrow("crash");
      } finally {
        vi.useRealTimers();
      }
      const now = Date.parse("2026-12-01T00:11:00.000Z");
      expect(await readWorkspaceTransaction(pmRoot, ID)).toMatchObject({ updatedAt: "2026-12-01T00:10:00.000Z" });
      expect(await runWorkspaceTransactionGc(pmRoot, { dryRun: false, retentionDays: 0, now })).toMatchObject({ removed: [], warnings: [], entries: [{ status: "applying", age_seconds: 60, reason: "active" }] });
      // Another sweep removes the file between the listing and the read.
      const swept = await runWorkspaceTransactionGc(pmRoot, { dryRun: false, retentionDays: 0, now, hooks: { onRead: async (listed) => { await rm(listed); return []; } } });
      expect(swept).toMatchObject({ removed: [], entries: [{ status: null, reason: "unparseable" }] });
      await mkdir(file);
      await expect(readStoredJournal(file)).rejects.toMatchObject({ code: "EISDIR" });
    });
  });
});
