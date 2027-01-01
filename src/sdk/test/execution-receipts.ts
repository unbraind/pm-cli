/**
 * @module sdk/test/execution-receipts
 *
 * Recognizes runner execution summaries independently of process orchestration.
 * Explicit empty summaries remain authoritative; positive receipts retain the
 * output stream that supplied evidence for a filtered linked-test selection.
 */
import path from "node:path";
import { renderPmCommand } from "../command-line.js";

const EMPTY_LINKED_TEST_RUN_PATTERNS: Array<{ code: string; regex: RegExp }> = [
  {
    code: "no_projects_matched_filters",
    regex: /\bNo projects matched the filters\b/i,
  },
  { code: "no_test_files_found", regex: /\bNo test files found\b/i },
  { code: "no_tests_found", regex: /\bNo tests found\b/i },
  { code: "no_matching_tests", regex: /\bNo matching tests?\b/i },
  { code: "collected_zero_items", regex: /\bcollected 0 items?\b/i },
  {
    code: "reported_zero_tests",
    regex: /^\s*Ran 0 tests? across \d+ files?\./imu,
  },
  {
    code: "reported_zero_passes",
    regex:
      /(?:^\s*(?:#|ℹ)?\s*tests\s+0\s*$[\s\S]*^\s*(?:#|ℹ)?\s*pass\s+0\s*$|^\s*(?:#|ℹ)?\s*pass\s+0\s*$[\s\S]*^\s*(?:#|ℹ)?\s*tests\s+0\s*$)/imu,
  },
  {
    code: "reported_zero_tests",
    regex: /^\s*(?:#|ℹ)?\s*tests\s+0\s*$/imu,
  },
];

const POSITIVE_LINKED_TEST_RUN_PATTERNS = [
  {
    receiptCode: "reported_tests",
    regex: /^\s*(?:#|ℹ)?\s*tests\s+[1-9]\d*\s*$/imu,
  },
  {
    receiptCode: "reported_passes",
    regex: /^\s*(?:#|ℹ)?\s*pass\s+[1-9]\d*\s*$/imu,
  },
  { receiptCode: "tests_passed", regex: /\bTests?\s+[1-9]\d*\s+passed\b/iu },
  { receiptCode: "passed_count", regex: /\b[1-9]\d*\s+passed\b/iu },
  {
    receiptCode: "tests_summary",
    regex: /\bTests:\s+(?:.*\b)?[1-9]\d*\s+passed\b/iu,
  },
  { receiptCode: "bun_pass_count", regex: /^\s*[1-9]\d* pass\s*$/imu },
  {
    receiptCode: "bun_executed_tests",
    regex: /^\s*Ran [1-9]\d* tests? across \d+ files?\./imu,
  },
];

/** Runner summary that proves an execution, and how many tests a name filter of Node's runner selected. */
export interface LinkedTestExecutionReceipt {
  /** Summary that was recognized. */
  code: string;
  /** Stream that held it. */
  stream: "stdout" | "stderr";
  /** Tests that ran under `--test-name-pattern`: neither the files the runner lists because nothing in them matched, nor skipped tests. */
  executed_tests?: number;
}

const NAME_PATTERN_OPTION = "--test-name-pattern";
const SCRIPT_PATH = /\.[cm]?[jt]sx?$/u;

/** Node options that take the next word as their value, which is then no test file. */
const NODE_VALUE_OPTIONS: ReadonlySet<string> = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "--test-coverage-exclude", "--test-coverage-include", "--test-global-setup", "--test-reporter", "--test-reporter-destination", "--test-skip-pattern"]);

/** Programs that only print or read the word `--test`. Any other one may run tests with it. */
const PLAIN_PROGRAMS: ReadonlySet<string | undefined> = new Set(["echo", "printf", "grep", "rg"]);

/** Whether a shell runs a command inside the words of a line, which it does not for a text in single quotes or behind a backslash. */
function hasCommandSubstitution(command: string): boolean {
  return /`|\$\(/u.test(command.replace(/"(?:\\.|[^"\\])*"|'[^']*'|\\./gsu, (text) => (text.startsWith('"') ? text.replace(/\\./gsu, "_") : "_")));
}

/** Words of a condition or a loop, which only a shell follows. */
const SHELL_KEYWORDS: ReadonlySet<string | undefined> = new Set(["case", "do", "elif", "else", "for", "if", "then", "until", "while"]);

/** How the files are named that Node's runner looks for itself. */
const DISCOVERED_TEST_FILE = /(?:^|\/)(?:test\/(?:.*\/)?[^/]+|test|test-[^/]+|[^/]+[._-]test)\.[cm]?[jt]s$/u;

/** How the files of a glob are named beyond that. */
const SPEC_FILE = /[._-](?:test|spec)\.[cm]?[jt]sx?$/u;

/** One command of a command line. */
interface ShellCommand {
  /** Its words without quotes. */
  words: string[];
  /** Whether it stands behind `||`, so that it may not have run. The next `;` or line ends that, except for a group. */
  isFallback: boolean;
}

/** Whether a separator ends what only runs when something failed. A group, a pipe and a line that is still empty go on. */
function endsFallback(commands: readonly ShellCommand[], separator: string): boolean {
  return /^[;\n]+$/u.test(separator) && commands.at(-1)!.words.length > 0 && !commands.some(({ words, isFallback }) => isFallback && /^[({]/u.test(words.join(" ")));
}

/** The commands of a command line: enough to read the arguments of a runner, never to run anything. */
function splitCommands(command: string): ShellCommand[] {
  const commands: ShellCommand[] = [{ words: [], isFallback: false }];
  for (const [token] of command.matchAll(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'\\;&|])+|[;&|\n]+/gsu)) {
    if (/^[;&|\n]/u.test(token)) commands.push({ words: [], isFallback: token.includes("||") || (commands.at(-1)!.isFallback && !endsFallback(commands, token)) });
    else commands.at(-1)!.words.push(token.replace(/"((?:\\.|[^"\\])*)"|'([^']*)'|\\(.)/gsu, (_match, double?: string, single?: string, escaped?: string) => double?.replace(/\\(["\\$`])/gu, "$1") ?? single ?? String(escaped)));
  }
  return commands;
}

/**
 * A name pattern as Node reads it: `/source/flags`, or the source alone. None for one Node refuses. A word the
 * shell fills in first says nothing about a name, so it is taken to match each.
 */
function readNamePattern(source: string): RegExp[] {
  if (/`|\$[\w{(]|%\w+%/u.test(source)) return [/(?:)/u];
  const literal = /^\/(.*)\/([a-z]*)$/su.exec(source);
  try {
    // A global or sticky pattern remembers where it matched last, which would skip every second name.
    return [literal ? new RegExp(literal[1]!, literal[2]!.replace(/[gy]/gu, "")) : new RegExp(source)];
  } catch {
    return [];
  }
}

/** One run of Node's runner with a name filter. */
interface NameFilteredRun {
  /** Name patterns. */
  patterns: RegExp[];
  /** Scripts it names, and words the shell or the runner expands to some. */
  files: string[];
  /** Summaries it prints: one, or one for each reporter it names that gives one and writes to no file. */
  summaries: number;
}

/** The runs of Node's runner in a command. */
interface NodeTestRuns {
  /** Those with a name filter. */
  filtered: NameFilteredRun[];
  /** Whether another one has none, or may not have run, or the line holds what only a shell follows. */
  isMixed: boolean;
}

/** Whether the shell or the runner replaces a word by the files that fit it. */
const isExpanded = (word: string): boolean => /[*?{[$]/u.test(word);

/** Whether a word can name test files. */
const namesFile = (word: string): boolean => !word.startsWith("-") && (SCRIPT_PATH.test(word) || isExpanded(word));

/** The values an option has in a command, in order. */
const valuesOf = (words: readonly string[], option: string): string[] =>
  words.flatMap((word, index) => (word === option ? words.slice(index + 1, index + 2) : word.startsWith(`${option}=`) ? [word.slice(option.length + 1)] : []));

/** Whether the shell sends what a command prints to a file, which a copy to the other stream (`>&2`, split at its `&`) is not. */
const isSentAway = (words: readonly string[]): boolean => words.some((word, index) => /^1?>/u.test(word) && (!word.endsWith(">") || index < words.length - 1));

/** How many summaries a run of Node's runner prints where they can be read. Of several reporters each has a destination, in the same order. */
function countPrintedSummaries(words: readonly string[]): number {
  if (isSentAway(words)) return 0;
  const reporters = valuesOf(words, "--test-reporter");
  const destinations = valuesOf(words, "--test-reporter-destination");
  if (reporters.length === 0) return 1;
  return reporters.filter((reporter, index) => ["spec", "tap"].includes(reporter) && [undefined, "stdout", "stderr", "/dev/stdout", "/dev/stderr"].includes(destinations[index])).length;
}

/** Read the runs of a command, one a shell runs for it (`sh -c '…'`) included. */
function readNodeTestRuns(command: string): NodeTestRuns {
  const runs: NodeTestRuns = { filtered: [], isMixed: hasCommandSubstitution(command) };
  for (const { words, isFallback } of splitCommands(command).filter((entry) => !PLAIN_PROGRAMS.has(entry.words[0]))) {
    const run: NameFilteredRun = { patterns: [], files: [], summaries: countPrintedSummaries(words) };
    let previous = "";
    for (const word of words) {
      if (previous === NAME_PATTERN_OPTION) run.patterns.push(...readNamePattern(word));
      else if (word.startsWith(`${NAME_PATTERN_OPTION}=`)) run.patterns.push(...readNamePattern(word.slice(NAME_PATTERN_OPTION.length + 1)));
      else if (!NODE_VALUE_OPTIONS.has(previous) && /^[^-].*\s--test(?:[\s=-]|$)/su.test(word)) {
        const nested = readNodeTestRuns(word);
        runs.filtered.push(...nested.filtered);
        runs.isMixed ||= nested.isMixed || isFallback;
      } else if (!NODE_VALUE_OPTIONS.has(previous) && namesFile(word)) run.files.push(word);
      previous = word;
    }
    if (run.patterns.length > 0) runs.filtered.push(run);
    runs.isMixed ||= SHELL_KEYWORDS.has(words[0]) || (run.patterns.length > 0 ? isFallback : words.some((word) => word.startsWith("--test")));
  }
  return runs;
}

/** One of the two reports of Node's runner that give a summary. */
interface NodeReport {
  /** Mark in front of each line of the summary. */
  mark: string;
  /** Names of the passed entries without children on the top level. */
  readLeafEntries: (output: string) => string[];
}

const NODE_REPORTS: readonly NodeReport[] = [
  {
    mark: "ℹ",
    readLeafEntries: (output) => {
      const parents = new Set(Array.from(output.matchAll(/^▶ (.+?)(?: \(\d[\d.]*ms\))?\r?$/gmu), (match) => match[1]!));
      // A file can leave its last line open, and the runner goes on behind it. Entries below a parent are indented.
      return Array.from(output.matchAll(/^(?:(?!✔)\S.*?)?✔ (.+) \(\d[\d.]*ms\)\r?$/gmu), (match) => match[1]!).filter((name) => !parents.has(name));
    },
  },
  {
    mark: "#",
    // A child stands between the two lines of its parent, so that they follow each other only for a leaf.
    readLeafEntries: (output) => Array.from(output.matchAll(/^# Subtest: (.+)\r?\nok \d+ - (.+)\r?$/gmu)).filter((match) => match[1] === match[2]).map((match) => match[1]!.replace(/\\([#\\])/gu, "$1")),
  },
];

/** A number of the summary of every run in the output. */
function readSummary(output: string, mark: string, label: string): number[] {
  return Array.from(output.matchAll(new RegExp(`^\\s*${mark}\\s*${label}\\s+(\\d+)\\s*$`, "gmu")), (match) => Number(match[1]));
}

/** Add up a number of the summary over every run in the output; undefined when no run states it. */
function sumSummary(output: string, mark: string, label: string): number | undefined {
  const counts = readSummary(output, mark, label);
  return counts.length === 0 ? undefined : counts.reduce((sum, count) => sum + count, 0);
}

const comparablePath = (value: string): string => path.posix.normalize(value.replaceAll("\\", "/"));

/**
 * Whether the runner ran a path as a test file: the command names it, or the command leaves the
 * search to the shell or the runner and the path is named like a test file. A command that names
 * each of its files ran no other, so any other script path is the name of a test.
 */
function isRunnerFile(name: string, files: readonly string[]): boolean {
  const target = comparablePath(name);
  if (files.some((file) => comparablePath(file) === target)) return true;
  if (files.length === 0) return DISCOVERED_TEST_FILE.test(target);
  return files.some(isExpanded) && (DISCOVERED_TEST_FILE.test(target) || SPEC_FILE.test(target));
}

/** Tests a name filter selected, and those of them that ran. */
export interface NameFilteredTestCount {
  /** Tests the filter matched. */
  selected: number;
  /** Selected tests that were not skipped. */
  executed: number;
}

/**
 * Count the tests Node's runner selected under a name filter (pm-gh1960). For a file in
 * which nothing matched it reports the file itself as one passed test. An entry of a single
 * run is such a file when it is a script path and either the runner ran that path, or the
 * filter does not match it, which a selected test always does.
 *
 * The report of several runs does not tell which entry came from which of them, and a test
 * can be named like a script (pm-gh1964). When each of them has a filter and printed its
 * summaries, an entry is a file only if it fits none, and the report only tells something
 * when no test ran. Otherwise it tells nothing: one without a filter, one that may not have
 * run or prints no summary, or summaries of something else. Undefined then, and without a
 * name pattern or a summary of Node.
 */
export function countNameFilteredNodeTests(command: string, output: string): NameFilteredTestCount | undefined {
  const { filtered, isMixed } = readNodeTestRuns(command);
  const expected = filtered.reduce((sum, { summaries }) => sum + summaries, 0);
  const printed = NODE_REPORTS.reduce((sum, { mark }) => sum + readSummary(output, mark, "tests").length, 0);
  if (isMixed || printed > expected || (filtered.length > 1 && (printed < expected || filtered.some(({ summaries }) => summaries === 0)))) return undefined;
  const [only, isSeveral] = [filtered[0], filtered.length > 1];
  const isUnmatchedFile = (name: string): boolean => SCRIPT_PATH.test(name) && ((!isSeveral && isRunnerFile(name, only!.files)) || !filtered.some(({ patterns }) => patterns.some((pattern) => pattern.test(name))));
  const counts = NODE_REPORTS.flatMap(({ mark, readLeafEntries }): NameFilteredTestCount[] => {
    const total = sumSummary(output, mark, "tests");
    if (total === undefined) return [];
    const entries = readLeafEntries(output);
    const unmatched = entries.filter(isUnmatchedFile);
    // A test can print lines of a runner it started itself. One that ran is never taken for none.
    const selected = Math.max(entries.length > unmatched.length ? 1 : 0, total - unmatched.length);
    return [{ selected, executed: Math.max(0, selected - (sumSummary(output, mark, "skipped") ?? 0)) }];
  });
  // Two reporters give a run twice.
  const count = counts.sort((left, right) => right.selected - left.selected)[0];
  return isSeveral && counts.some(({ executed }) => executed > 0) ? undefined : count;
}

/** The receipt of a name-filtered run with the number of tests that ran, and whether the filter selected none. */
export function countNameFilteredReceipt(receipt: LinkedTestExecutionReceipt | undefined, command: string, output: string): { receipt: LinkedTestExecutionReceipt | undefined; isEmpty: boolean } {
  const count = receipt && countNameFilteredNodeTests(command, output);
  return receipt && count ? { receipt: { ...receipt, executed_tests: count.executed }, isEmpty: count.selected === 0 } : { receipt, isEmpty: false };
}

/** Detect explicit empty-run summaries even when another output line reports a positive count. */
export function detectEmptyLinkedTestRun(
  stdout: string,
  stderr: string,
): { code: string } | null {
  const combined = `${stdout}\n${stderr}`;
  for (const pattern of EMPTY_LINKED_TEST_RUN_PATTERNS) {
    if (pattern.regex.test(combined)) {
      return { code: pattern.code };
    }
  }
  return null;
}

/** Find the first supported positive execution summary, preferring stdout over stderr. */
export function findLinkedTestExecutionReceipt(
  stdout: string,
  stderr: string,
): LinkedTestExecutionReceipt | undefined {
  for (const [stream, output] of [
    ["stdout", stdout],
    ["stderr", stderr],
  ] as const) {
    const matched = POSITIVE_LINKED_TEST_RUN_PATTERNS.find((pattern) =>
      pattern.regex.test(output),
    );
    if (matched) return { code: matched.receiptCode, stream };
  }
  return undefined;
}

/** Invocation scope a narrowed `pm test` receipt must carry into its restore command. */
export interface LinkedTestRestoreScope {
  /** Tracker the invocation selected explicitly (`--pm-path` or `PM_PATH`), if any. */
  trackerPath?: string;
  /** True when the invocation suppressed extensions, so the restore command must too. */
  noExtensions?: boolean;
  /** Shell dialect to quote for; defaults to the current platform. */
  platform?: NodeJS.Platform;
}

/**
 * Derive the restore scope of an invocation. A tracker chosen through
 * `PM_PATH` has no `--path` flag, so its resolved root is kept explicitly;
 * a tracker found by discovery stays implicit, as the next shell finds it too.
 */
export function resolveLinkedTestRestoreScope(
  global: { path?: string; noExtensions?: boolean },
  pmRoot: string,
): LinkedTestRestoreScope {
  // Same precedence as resolvePmRoot: a blank --path falls through to PM_PATH.
  const trackerPath =
    global.path?.trim() ? global.path : process.env.PM_PATH?.trim() ? pmRoot : undefined;
  return { trackerPath, noExtensions: global.noExtensions };
}

/**
 * Render the command that lists every linked test of an item on the same
 * tracker and extension scope as the narrowed invocation. Each argument is
 * quoted for the platform shell, so a copied tracker path never expands `$`
 * or command substitutions.
 */
export function renderLinkedTestRestoreCommand(
  itemId: string,
  scope: LinkedTestRestoreScope = {},
): string {
  return renderPmCommand(
    [
      "test",
      itemId,
      "--list",
      ...(scope.noExtensions === true ? ["--no-extensions"] : []),
      ...(scope.trackerPath?.trim() ? ["--pm-path", scope.trackerPath] : []),
    ],
    scope.platform,
  );
}
