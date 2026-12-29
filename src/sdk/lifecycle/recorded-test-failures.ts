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
 * Whether the run decides about the tests with this command.
 *
 * - A failed run decides about every command it lists, since it does not say
 *   which of its tests failed.
 * - A passed run decides about a command it lists as often as the item links
 *   it, because it does not say which of two tests with one command it had. If
 *   it skipped something it lists, it decides about nothing.
 * - A run with more tests than it can list speaks for every test it does not
 *   list, so that a full run always settles an item. A run that ran no command
 *   speaks for none.
 */
function decidesAbout(run: ItemTestRunSummary, command: string, commands: readonly string[]): boolean {
  const { executions = [], passed, skipped } = run;
  const listed = executions.filter((execution) => execution.command === command).length;
  const isCutOff = run.executions === undefined ? passed + run.failed > 0 : executions.length >= RECORDED_COMMAND_LIMIT && testCount(run) > executions.length;
  if (run.status === "failed") return listed > 0 || isCutOff;
  const skippedNone = skipped === 0 || passed >= executions.length;
  return skippedNone && (listed === 0 ? isCutOff : listed >= commands.filter((linked) => linked === command).length);
}

/**
 * The newest recorded runs of the linked tests, as far as they failed: each
 * with its tests without a pass, all its tests and its id. Empty when none
 * failed. A later run of only some tests does not clear the others, and a test
 * that is no longer linked or was never recorded counts for nothing. A stopped
 * or canceled run has no outcome.
 */
export function readFailedTestRuns({ tests = [], test_runs: runs = [] }: Pick<ItemMetadata, "tests" | "test_runs">): string[] {
  const commands = tests.flatMap(({ command }) => command?.trim() || []);
  const newestFirst = runs.filter(({ status }) => status === "passed" || status === "failed").reverse();
  const deciding = new Set(commands.map((command) => newestFirst.find((run) => decidesAbout(run, command, commands))));
  return newestFirst
    .filter((run) => run.status === "failed" && deciding.has(run))
    .map((run) => `${run.failed + (run.fail_on_skipped_triggered === true ? run.skipped : 0)} of ${testCount(run)} tests in ${run.run_id}`);
}
