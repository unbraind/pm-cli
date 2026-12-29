/**
 * @module sdk/lifecycle/recorded-test-failures
 *
 * Reads the stored runs of an item's linked tests for the closure: which tests
 * failed when they last ran (GH-1915). It starts no test and judges no proof;
 * it only keeps a closure from passing over a failure pm already stored.
 */
import type { ItemMetadata, ItemTestRunSummary } from "../../types/index.js";

/** Commands a run stores at most, so a full list can leave out a test that ran. */
const RECORDED_COMMAND_LIMIT = 32;

/** Tests that a run had, linked or set up for it. */
const testCount = (run: ItemTestRunSummary): number => run.passed + run.failed + run.skipped;

/**
 * Whether the run decides about the tests with this command. A failed run does
 * where it can have had one of them. A passed run does only where it had all of
 * them and skipped nothing it lists: two linked tests can share a command, and
 * a run says neither which of the two it had nor which one it skipped. Where
 * the stored list of commands is cut off at the limit or missing, as many
 * passed tests as linked ones have to answer. A shorter list is whole: only
 * tests without a command, which are always skipped, are not in it.
 */
function decidesAbout(run: ItemTestRunSummary, command: string, commands: readonly string[]): boolean {
  const { executions = [] } = run;
  const listed = executions.filter((execution) => execution.command === command).length;
  const isWholeList = run.executions !== undefined && (executions.length < RECORDED_COMMAND_LIMIT || executions.length === testCount(run));
  if (run.status === "failed") return listed > 0 || !isWholeList;
  return isWholeList
    ? run.passed >= executions.length && listed >= commands.filter((linked) => linked === command).length
    : run.passed >= commands.length;
}

/** What the runs say in which the linked tests of an item last ran and failed. */
export interface RecordedTestFailures {
  /** Tests without a pass in those runs. A run stores one outcome for all of its tests, not which of them failed. */
  failed: number;
  /** Tests that those runs had. */
  total: number;
  /** Ids of those runs, the newest first. */
  runs: string[];
}

/**
 * The newest recorded runs of the linked tests, as far as they failed;
 * undefined when none did. A later run of only some tests does not clear the
 * others, and a test that is no longer linked or was never recorded counts for
 * nothing. A stopped or canceled run has no outcome.
 */
export function readRecordedTestFailures({ tests = [], test_runs: runs = [] }: Pick<ItemMetadata, "tests" | "test_runs">): RecordedTestFailures | undefined {
  const commands = tests.flatMap(({ command }) => command?.trim() || []);
  const newestFirst = runs.filter(({ status }) => status === "passed" || status === "failed").reverse();
  const deciding = new Set(commands.map((command) => newestFirst.find((run) => decidesAbout(run, command, commands))));
  const failing = newestFirst.filter((run) => run.status === "failed" && deciding.has(run));
  if (failing.length === 0) return undefined;
  const sum = (count: (run: ItemTestRunSummary) => number): number => failing.reduce((total, run) => total + count(run), 0);
  return {
    failed: sum((run) => run.failed + (run.fail_on_skipped_triggered === true ? run.skipped : 0)),
    total: sum(testCount),
    runs: failing.map((run) => run.run_id),
  };
}
