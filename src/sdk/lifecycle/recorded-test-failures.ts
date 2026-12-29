/**
 * @module sdk/lifecycle/recorded-test-failures
 *
 * Reads the stored runs of an item's linked tests for the closure: which tests
 * failed when they last ran (GH-1915). It starts no test and judges no proof;
 * it only keeps a closure from passing over a failure pm already stored.
 */
import type { ItemMetadata, ItemTestRunSummary, LinkedTest } from "../../types/index.js";

/** Commands a run stores at most, so a full list can leave out a test that ran. */
const RECORDED_COMMAND_LIMIT = 32;

/** Tests that a run had, linked or set up for it. */
const testCount = (run: ItemTestRunSummary): number => run.passed + run.failed + run.skipped;

/** Whether a run lists some of its commands only: it filled the list, or an early release stored none. */
function listsSomeCommands(run: ItemTestRunSummary): boolean {
  const { executions } = run;
  if (executions === undefined) return run.passed + run.failed > 0;
  return executions.length >= RECORDED_COMMAND_LIMIT && testCount(run) > executions.length;
}

/**
 * Whether the run decides about the tests with this command.
 *
 * - A failed run decides about every command it lists, since it does not say
 *   which of its tests failed, and about any other when its list is not whole.
 * - A passed run decides about a command it lists as often as the item links
 *   it, because it does not say which of two tests with one command it had, and
 *   only where it skipped no command it lists.
 * - Where the list of a passed run is not whole, a run that had every linked
 *   test (`linked_tests`) decides about all of them. One that an early release
 *   stored without commands does as well, since nothing tells the two apart.
 */
function decidesAbout(run: ItemTestRunSummary, command: string, tests: readonly LinkedTest[]): boolean {
  const { executions = [], passed, skipped } = run;
  const listed = executions.filter((execution) => execution.command === command).length;
  const isPartOfList = listsSomeCommands(run);
  if (run.status === "failed") return listed > 0 || isPartOfList;
  // Tests without a command are always skipped, and no list has them.
  const withoutCommand = tests.filter((test) => !test.command?.trim()).length;
  const hadEveryTest = isPartOfList && (run.executions === undefined || run.linked_tests !== undefined) && skipped <= withoutCommand;
  const skippedNoCommand = isPartOfList ? skipped === 0 : passed >= executions.length;
  return hadEveryTest || (skippedNoCommand && listed >= tests.filter((test) => test.command?.trim() === command).length);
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
  const deciding = new Set(commands.map((command) => newestFirst.find((run) => decidesAbout(run, command, tests))));
  return newestFirst
    .filter((run) => run.status === "failed" && deciding.has(run))
    .map((run) => `${run.failed + (run.fail_on_skipped_triggered === true ? run.skipped : 0)} of ${testCount(run)} tests in ${run.run_id}`);
}
