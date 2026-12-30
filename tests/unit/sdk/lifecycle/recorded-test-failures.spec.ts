/** A closure reads the stored runs of the linked tests and never passes over a recorded failure in silence (GH-1915). */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { isMarkedDuplicate } from "../../../../src/sdk/lifecycle/duplicate-mark.js";
import { readFailedTestRuns } from "../../../../src/sdk/lifecycle/recorded-test-failures.js";
import { closeItem, runClose, type CloseCommandOptions } from "../../../../src/sdk/lifecycle/close.js";
import { runUpdate } from "../../../../src/sdk/lifecycle/update.js";
import { renderPmCommand } from "../../../../src/sdk/command-line.js";
import { readItemRevision, withExpectedItemRevisions } from "../../../../src/sdk/lifecycle/item-revision.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import type { ItemMetadata, ItemTestRunSummary } from "../../../../src/types/index.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

/** As many commands as a run stores. */
const MANY = Array.from({ length: 32 }, (_, index) => `c${index}`);
const FAIL = 'node -e "process.exit(5)"';
const PASS = 'node -e "process.exit(0)"';
const EVIDENCE: CloseCommandOptions = { resolution: "Built", expectedResult: "Works", actualResult: "Works" };

const run = (id: string, status: ItemTestRunSummary["status"], commands: string[] | undefined, counts: Partial<ItemTestRunSummary> = {}): ItemTestRunSummary => ({
  run_id: id, kind: "test", status, started_at: "", finished_at: "", recorded_at: "",
  passed: status === "passed" ? 1 : 0, failed: status === "failed" ? 1 : 0, skipped: 0,
  ...(commands === undefined ? {} : { executions: commands.map((command) => ({ command })) }),
  ...counts,
});
const item = (commands: Array<string | undefined>, test_runs?: ItemTestRunSummary[]): Pick<ItemMetadata, "tests" | "test_runs"> =>
  ({ tests: commands.map((command) => ({ command, path: "a.spec.ts", scope: "project" })), test_runs });

describe("readFailedTestRuns", () => {
  const failedA = run("1", "failed", ["a"]);
  const A = ["1 of 1 tests in 1"];
  it.each<[string, Parameters<typeof readFailedTestRuns>[0], string[]]>([
    ["no linked test", {}, []],
    ["no recorded run", item(["a"]), []],
    ["a passing newest run", item(["a"], [failedA, run("2", "passed", ["a"])]), []],
    ["a failing newest run", item(["a"], [run("1", "passed", ["a"]), run("2", "failed", ["a"])]), ["1 of 1 tests in 2"]],
    ["a later run of another test", item(["a", " b "], [run("1", "failed", ["a", "b"], { passed: 1 }), run("2", "passed", ["b"])]), ["1 of 2 tests in 1"]],
    ["failures in two runs", item(["a", "b"], [failedA, run("2", "failed", ["b"])]), ["1 of 1 tests in 2", ...A]],
    ["a run of a test that is no longer linked", item(["b"], [failedA]), []],
    ["a link without a command", item([undefined], [failedA]), []],
    ["a stopped and a canceled run after a failure", item(["a"], [failedA, run("2", "stopped", ["a"]), run("3", "canceled", ["a"])]), A],
    ["a run that failed for a skipped test", item(["a"], [run("1", "failed", ["a"], { failed: 0, passed: 1, skipped: 1, fail_on_skipped_triggered: true })]), ["1 of 2 tests in 1"]],
    // One command, two tests.
    ["a run of one of two tests with the same command", item(["a", "a"], [failedA, run("2", "passed", ["a"])]), A],
    ["a run of both tests with the same command", item(["a", "a"], [failedA, run("2", "passed", ["a", "a"], { passed: 2 })]), []],
    // Skipped tests.
    ["a passed run that skipped the test", item(["a"], [failedA, run("2", "passed", ["a"], { passed: 0, skipped: 1 })]), A],
    ["a passed run that skipped only a test without a command", item(["a", undefined], [failedA, run("2", "passed", ["a"], { skipped: 1 })]), []],
    ["a run that only skipped a test without a command", item(["a", undefined], [failedA, run("2", "passed", undefined, { passed: 0, skipped: 1 })]), A],
    // Runs that list none or not all of their commands.
    ["a failed run that stores no commands", item(["a"], [run("1", "failed", undefined)]), A],
    ["a passed run that stores no commands", item(["a"], [failedA, run("2", "passed", undefined)]), []],
    ["a passed run of exactly as many tests as it stores", item(["a", ...MANY], [failedA, run("2", "passed", MANY, { passed: 32 })]), A],
    ["a failed run of more tests than it stores", item(["last"], [run("1", "failed", MANY, { passed: 32 })]), ["1 of 33 tests in 1"]],
    // A run that had every linked test says how many those are.
    ["a full run of more tests than it stores", item(["a", ...MANY], [failedA, run("2", "passed", MANY, { passed: 33, linked_tests: 33 })]), []],
    ["the same run beside a test without a command", item(["a", ...MANY, undefined], [failedA, run("2", "passed", MANY, { passed: 33, skipped: 1, linked_tests: 34 })]), []],
    ["the same run that skipped a command", item(["a", ...MANY], [failedA, run("2", "passed", MANY, { passed: 32, skipped: 1, linked_tests: 33 })]), A],
    ["a full run of two tests with a command it lists once", item(["c0", "c0", ...MANY], [run("1", "failed", ["c0"]), run("2", "passed", MANY, { passed: 34, linked_tests: 34 })]), []],
    ["a selection of more tests than it stores, for a test it does not list", item(["a", ...MANY], [failedA, run("2", "passed", MANY, { passed: 33 })]), A],
    ["a selection that a test without a command makes longer than its list", item(["a", ...MANY, undefined], [failedA, run("2", "passed", MANY, { passed: 32, skipped: 1 })]), A],
    ["the same selection, for a test it lists", item(["c0", "z"], [run("1", "failed", ["c0"]), run("2", "passed", MANY, { passed: 33 })]), []],
    ["the same selection, for one of two tests with a command it lists", item(["c0", "c0"], [run("1", "failed", ["c0"]), run("2", "passed", MANY, { passed: 33 })]), ["1 of 1 tests in 1"]],
    ["the same selection with skipped tests", item(["c0"], [run("1", "failed", ["c0"]), run("2", "passed", MANY, { passed: 31, skipped: 2 })]), A],
  ])("reads %s", (_name, metadata, expected) => {
    expect(readFailedTestRuns(metadata)).toEqual(expected);
  });
});

async function recordRuns(context: TempPmContext, enabled: boolean): Promise<void> {
  const file = path.join(context.pmPath, "settings.json");
  const settings = JSON.parse(await readFile(file, "utf8")) as { testing?: Record<string, unknown> };
  await writeFile(file, JSON.stringify({ ...settings, testing: { ...settings.testing, record_results_to_items: enabled } }));
}

async function strictByDefault(context: TempPmContext): Promise<void> {
  const file = path.join(context.pmPath, "settings.json");
  const settings = JSON.parse(await readFile(file, "utf8")) as { governance?: Record<string, unknown> };
  await writeFile(file, JSON.stringify({ ...settings, governance: { ...settings.governance, preset: "custom", close_validation_default: "strict" } }));
}

/** An item with a failing and a passing linked test, both run and recorded. */
async function withFailedRun(work: (scope: { context: TempPmContext; client: PmClient; id: string }) => Promise<void>): Promise<void> {
  await withTempPmPath(async (context) => {
    await recordRuns(context, true);
    const client = new PmClient({ pmRoot: context.pmPath });
    const { id } = (await client.create({ title: "Tested work", type: "Task", createMode: "progressive" } as never)).item;
    for (const command of [FAIL, PASS]) expect(context.runCli(["test", id, "--add", `command=${command}`, "--json"]).code).toBe(0);
    expect(context.runCli(["test", id, "--run", "--json"]).code).not.toBe(0);
    await work({ context, client, id });
  });
}

const refused = async (attempt: Promise<unknown>): Promise<PmCliError> => {
  const error: unknown = await attempt.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(PmCliError);
  return error as PmCliError;
};

describe("a closure over a recorded test failure", () => {
  it("is refused by strict with both ways out, and goes through after a passing run of all tests", async () => {
    await withFailedRun(async ({ context, client, id }) => {
      const error = await refused(runClose(id, "Done; linked test passed.", { ...EVIDENCE, validateClose: "strict" }, { path: context.pmPath }));
      expect(error.message).toMatch(new RegExp(`^Cannot close item ${id}: its linked tests failed when they last ran \\(1 of 2 tests in test-[^)]+\\)\\.$`, "u"));
      const rerun = error.context.recovery?.next_best_command;
      expect(rerun).toMatch(new RegExp(` test ${id} --run$`, "u"));
      expect(error.context).toMatchObject({
        code: "close_linked_test_failed",
        required: `Record a passing run of all linked tests with ${rerun}, then repeat the same close.`,
        nextSteps: [expect.any(String), expect.stringMatching(new RegExp(` close ${id} "<why the failed run does not count>" .*--validate-close warn$`, "u"))],
      });
      expect((await client.get(id)).item).toMatchObject({ status: "open" });

      // A passing run of the other test alone leaves the failure as it is, and only a run of all tests says that it had them.
      expect(context.runCli(["test", id, "--run", "--only-index", "2", "--json"]).code).toBe(0);
      const { test_runs: recorded } = (await client.get(id, { full: true })).item as ItemMetadata;
      expect(recorded!.map((entry) => entry.linked_tests)).toEqual([2, undefined]);
      expect((await refused(runClose(id, "Done", { ...EVIDENCE, validateClose: "strict" }, { path: context.pmPath }))).context.code).toBe("close_linked_test_failed");

      expect(context.runCli(["test", id, "--remove", FAIL, "--json"]).code).toBe(0);
      expect(context.runCli(["test", id, "--run", "--json"]).code).toBe(0);
      const closed = await runClose(id, "Done", { ...EVIDENCE, validateClose: "strict" }, { path: context.pmPath });
      expect(closed).toMatchObject({ item: { status: "closed" }, warnings: [] });
    });
  });

  it("prints an exception close that runs as it stands, also for a repeated closure with a guard", async () => {
    await withFailedRun(async ({ context, id }) => {
      const scope = { path: context.pmPath };
      const owner = { pmRoot: context.pmPath };
      await runClose(id, "First", { ...EVIDENCE, validateClose: "off" }, scope);
      const itemHash = (await readItemRevision(id, owner)).item_hash;
      const error = await refused(withExpectedItemRevisions([{ id, itemHash }], () => runClose(id, "Second", { ...EVIDENCE, force: true, validateClose: "strict" }, scope), owner));
      expect(error.context.required).toMatch(/then repeat the same close with the item_hash that pm get reports after the run\.$/u);
      const printed = error.context.nextSteps![1]!.replace(/^[^:]+: /u, "");
      const tokens = ["--pm-path", context.pmPath, "close", id, "<why the failed run does not count>", "--resolution=Built", "--expected-result=Works", "--actual-result=Works", "--force", `--expect-hash=${id}=${itemHash}`, "--validate-close", "warn"];
      expect(printed).toBe(renderPmCommand(tokens));
      const closed = context.runCli([...tokens.map((token) => (token.startsWith("<") ? "The service is gone" : token)), "--json"], { expectJson: true });
      expect(closed.code, closed.stderr).toBe(0);
      expect(closed.stdout).toContain("close_linked_test_failed");

      const unreplayable = await refused(closeItem(id, "Third", { ...EVIDENCE, force: true, validateClose: "strict", lifecyclePolicy: { requireCloseReason: false } }, scope));
      expect(unreplayable.context.nextSteps![1]).toMatch(/repeat the same SDK close with validateClose "warn" and the reason why; its lifecyclePolicy override/u);
    });
  });

  it("names the tracker itself in the refusal of a preview", async () => {
    await withFailedRun(async ({ context, client, id }) => {
      await strictByDefault(context);
      await client.update(id, EVIDENCE);
      const error = await refused(client.previewItemMutations({ transactionId: "review", mutations: [{ op: "close", id, reason: "Done" }] }));
      expect(error.context).toMatchObject({ code: "close_linked_test_failed", recovery: { next_best_command: renderPmCommand(["--pm-path", context.pmPath, "test", id, "--run", `--author=${context.env.PM_AUTHOR}`]) } });
      expect(JSON.stringify(error.context)).not.toContain("pm-transaction-preview");
    });
  });

  it("prints the rerun for the actor of the close, and judges no test the closing update itself links", async () => {
    await withFailedRun(async ({ context, client, id }) => {
      const scope = { path: context.pmPath };
      await client.update(id, { assignee: "holder" });
      const error = await refused(runClose(id, "Done", { ...EVIDENCE, author: "alice", force: true, validateClose: "strict" }, scope));
      const rerun = ["--pm-path", context.pmPath, "test", id, "--run", "--author=alice", "--force"];
      expect(error.context.recovery?.next_best_command).toBe(renderPmCommand(rerun));
      await strictByDefault(context);
      expect(context.runCli(["test", id, "--remove", FAIL, "--force", "--json"]).code).toBe(0);
      // The override reaches the record of the run, or the close would still see the failure.
      const recorded = context.runCli([...rerun, "--json"], { expectJson: true });
      expect(recorded.code, recorded.stderr).toBe(0);
      expect(recorded.json).toMatchObject({ evidence_recording: { recorded: true } });
      await client.update(id, { assignee: "test-author", force: true });
      expect((await client.update(id, { status: "closed", closeReason: "Done", test: [`command=${FAIL}`], ...EVIDENCE } as never)).item).toMatchObject({ status: "closed", tests: expect.arrayContaining([expect.objectContaining({ command: FAIL })]) });
    });
  });

  it("judges an item whose schema field stores a number under duplicate_of", async () => {
    await withFailedRun(async ({ context, client, id }) => {
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "same_as", metadata_key: "duplicate_of", type: "number", commands: ["update"], cli_flag: "same-as" }] }));
      await client.update(id, { sameAs: 42 } as never);
      expect(isMarkedDuplicate({ duplicate_of: " " })).toBe(false);
      expect((await refused(runClose(id, "Done", { ...EVIDENCE, validateClose: "strict" }, { path: context.pmPath }))).context.code).toBe("close_linked_test_failed");
    });
  });

  it("does not judge a duplicate whose mark a schema field of the closing update stores", async () => {
    await withFailedRun(async ({ context, client, id }) => {
      await strictByDefault(context);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "same_as", metadata_key: "duplicate_of", type: "string", commands: ["update"], cli_flag: "same-as" }] }));
      const canonical = (await client.create({ title: "Canonical", type: "Task", createMode: "progressive" } as never)).item.id;
      expect((await client.update(id, { status: "closed", closeReason: "Duplicate", sameAs: canonical, ...EVIDENCE } as never)).item).toMatchObject({ status: "closed", duplicate_of: canonical });
    });
  });

  it("is reported by warn, and says nothing when off, untracked or a duplicate", async () => {
    await withFailedRun(async ({ context, client, id }) => {
      const scope = { path: context.pmPath };
      const reopen = () => client.update(id, { status: "open" });
      const warned = await runClose(id, "The service is gone", { ...EVIDENCE, validateClose: "warn" }, scope);
      expect(warned.warnings).toEqual([expect.stringMatching(new RegExp(`^close_linked_test_failed:${id}:1 of 2 tests in [^:]+:.* test ${id} --run$`, "u"))]);
      await reopen();
      expect((await runClose(id, "Done", { validateClose: "off" }, scope)).warnings).toEqual([]);
      await reopen();
      const canonical = (await client.create({ title: "Canonical", type: "Task", createMode: "progressive" } as never)).item.id;
      expect((await runClose(id, undefined, { duplicateOf: canonical, validateClose: "strict" }, scope)).warnings).toEqual([]);
      await reopen();
      // Without tracking no passing run could take the place of the stored failure.
      await recordRuns(context, false);
      expect((await runClose(id, "Done", { ...EVIDENCE, validateClose: "strict" }, scope)).warnings).toEqual([]);
    });
  });

  it("keeps the warning close from being offered over open children", async () => {
    await withFailedRun(async ({ context, client, id }) => {
      await client.create({ title: "Child", type: "Task", parent: id, createMode: "progressive" } as never);
      const { context: refusal } = await refused(runClose(id, "Done", { ...EVIDENCE, validateClose: "strict" }, { path: context.pmPath }));
      expect(refusal).toMatchObject({ code: "close_validation_active_children" });
      expect(refusal.nextSteps!.at(-1)).toMatch(/settle the linked tests first: they failed when they last ran/u);
    });
  });

  it("is judged the same way for an update that closes the item, the client and MCP", async () => {
    await withFailedRun(async ({ context, client, id }) => {
      await strictByDefault(context);
      const updated = await refused(runUpdate(id, { status: "closed", closeReason: "Done", ...EVIDENCE, title: "Renamed", message: "Rename" }, { path: context.pmPath }));
      expect(updated.context).toMatchObject({
        code: "close_linked_test_failed",
        required: expect.stringMatching(/then repeat the same update\.$/u),
        nextSteps: [expect.any(String), expect.stringMatching(/only pm close takes the reason why\. It stores the closure and none of the other fields of this update: (?!.*--message).*--validate-close warn$/u)],
      });
      const owner = { pmRoot: context.pmPath };
      const guards = [{ id, itemHash: (await readItemRevision(id, owner)).item_hash }];
      const guarded = await refused(withExpectedItemRevisions(guards, () => runUpdate(id, { status: "closed", closeReason: "Done", ...EVIDENCE }, { path: context.pmPath }), owner));
      expect(guarded.context.required).toMatch(/then repeat the same update with the item_hash that pm get reports after the run\.$/u);
      expect((await client.get(id)).item).toMatchObject({ status: "open", title: "Tested work" });
      expect((await refused(client.close(id, "Done", EVIDENCE))).context.code).toBe("close_linked_test_failed");
    });
  });
});
