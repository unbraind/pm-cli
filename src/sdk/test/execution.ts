/**
 * @module sdk/test/execution
 *
 * Implements the pm test command surface and its agent-facing runtime behavior.
 */
import { readJsonPathValue, splitJsonPathSegments } from "./json-path.js";
import { isItemRevisionConflict } from "../lifecycle/item-revision.js";
import {
  countNameFilteredNodeTests,
  detectEmptyLinkedTestRun,
  findLinkedTestExecutionReceipt,
  renderLinkedTestRestoreCommand,
  resolveLinkedTestRestoreScope,
  type LinkedTestExecutionReceipt,
  type LinkedTestRestoreScope,
} from "./execution-receipts.js";
import { seedLinkedTestWorkspaceSnapshot } from "./workspace-snapshot.js";
import { detectLinkedTestCommandNotFound } from "./command-resolution.js";
import { updateLinkedTest, parseLinkedTestUpdateOptions, assertLinkedTestEditUsage } from "./update.js";
import { admitLinkedTestRequest, assertLinkedTestCommand, linkedTestsHaveSameIdentity } from "./entry.js";
import { countFailureCategories, createLinkedTestSetupGate, isLinkedTestSetup, orderLinkedTestsSetupFirst, parseLinkedTestPhase, resolveSetupWorkspaceRefusal, withLinkedTestSetupEntries, type LinkedTestFailureCategory } from "./run-phases.js";
import { assertInitializedTracker } from "../environment/tracker-preflight.js";
import { spawn, type ChildProcess } from "node:child_process";
import { killProcessTree, watchProcessGroup, type ProcessGroupWatch, type ProcessTreeRoot } from "../../core/shared/process-tree.js";

/** Linked-test cleanup lets a slow `taskkill` finish rather than abandoning the tree. */
const LINKED_TEST_TREE_KILL = { taskkillTimeoutMs: null } as const;
import {
  cp,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { getActiveExtensionRegistrations } from "../../core/extensions/index.js";
import {
  isFileMissingError,
  pathExists,
  readFileIfExists,
} from "../../core/fs/fs-utils.js";
import {
  getWorkspaceHistoryPath,
  writeWorkspaceJsonWithHistory,
} from "../../core/history/workspace-history.js";
import { resolveItemTypeRegistry } from "../../core/item/type-registry.js";
import {
  createStdinTokenResolver,
  parseCsvKv,
  parseOptionalNumber,
} from "../../core/item/parse.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import type { GlobalOptions } from "../../core/shared/command-types.js";
import { resolveAuthor } from "../../core/shared/author.js";
import { PmCliError } from "../../core/shared/errors.js";
import { stableValueEquals } from "../../core/shared/serialization.js";
import { nowIso } from "../../core/shared/time.js";
import {
  locateItem,
  mutateItem,
  readLocatedItem,
} from "../../core/store/item-store.js";
import {
  getSettingsPath,
  ITEM_FILE_EXTENSIONS,
  resolveGlobalPmRoot,
  resolvePmRoot,
} from "../../core/store/paths.js";
import { readSettings } from "../../core/store/settings.js";
import {
  appendTrackedTestRunSummary,
  buildTrackedTestRunHistory,
  recordedExecutions,
} from "../../core/test/item-test-run-tracking.js";
import { runInit } from "../init.js";
import {
  assertLinkedTestContext,
  looksLikeStructuredLinkedTestEntry,
  normalizeStructuredLinkedTestEntry,
} from "./entry.js";
import {
  LINKED_TEST_PM_CONTEXT_MODE_VALUES as PM_CONTEXT_MODE_VALUES,
  LINKED_TEST_PROTECTED_ENV_KEYS,
  parseLinkedTestAssertionEqualsMap,
  parseLinkedTestAssertionGteMap,
  parseLinkedTestBoolean as parseLinkedTestBooleanValue,
  parseLinkedTestContextMode as parseLinkedTestContextModeValue,
  parseLinkedTestEnvClear as parseLinkedTestEnvClearValue,
  parseLinkedTestEnvSet as parseLinkedTestEnvSetValue,
  parseLinkedTestJsonEntries,
  parseLinkedTestMinLines,
  parseLinkedTestRegexList,
  parseLinkedTestStringList,
  parseLinkedTestWorkspaceContextMode,
  type LinkedTestPmContextMode,
  type LinkedTestWorkspaceContextMode,
} from "./parsers.js";
import {
  parseOnlyIndexValue,
  resolveLinkedTestRunSelection,
  type LinkedTestRunSelection,
} from "../../core/test/run-selectors.js";
import { SCOPE_VALUES } from "../../types/index.js";
import type {
  ItemTestRunSummary,
  LinkedTest,
  LinkScope,
  TestRunMeasurement,
} from "../../types/index.js";
import {
  diffTestRunMeasurements,
  parseTestRunMeasurements,
  queryTestRunMeasurementsBelow,
  type TestRunMeasurementDiff,
} from "./measurements.js";
import { withHostEnvironmentBoundary } from "../environment/host-environment-errors.js";
import {
  linkedCollectionMutationFields,
  projectLinkedCollectionMutation,
  writtenLinkedEntries,
  type LinkedCollectionMutationReceipt,
} from "../linked-artifacts.js";
import type { AnnotationOmissionReceipt } from "../annotations.js";
import { SOURCE_CONTEXT_ACCESS_ENV } from "../environment/source-context.js";
import {
  assertTestMeasurementExecution,
  assertTestMeasurementRun,
} from "./prerequisites.js";
import {
  acknowledgeLinkedTests,
  attachLinkedTestMutationProvenance,
  resolveLinkedTestSourceRef,
  resolveLinkedTestSourceWorkspaceRoot,
  resolveLinkedTestTrust,
  type LinkedTestTrustDecision,
} from "./trust.js";

const TEST_OUTPUT_MAX_BUFFER_BYTES = 20 * 1024 * 1024;
const DEFAULT_LINKED_TEST_TIMEOUT_FORCE_KILL_DELAY_MS = 3000;
const DEFAULT_LINKED_TEST_HEARTBEAT_INTERVAL_MS = 10000;
const DEFAULT_LINKED_TEST_PIPE_CLOSE_GRACE_MS = 5000;
const MAX_LINKED_TEST_COMMAND_LABEL_LENGTH = 120;
type ResolvedLinkedTestPmContextMode = Exclude<LinkedTestPmContextMode, "auto">;
type ResolvedLinkedTestWorkspaceContextMode = LinkedTestWorkspaceContextMode;
const LINKED_TEST_TRACKER_DIRS_TO_SKIP = new Set([
  "locks",
  "extensions",
  "runtime",
]);
const LINKED_TEST_ITEM_COUNT_DIRS_TO_SKIP = new Set([
  "history",
  "index",
  "search",
  "extensions",
  "locks",
  "runtime",
]);
const LINKED_TEST_INFRA_COLLISION_PATTERNS = [
  /eaddrinuse/i,
  /address already in use/i,
  /port\s+\d+\s+is already in use/i,
  /web server[^.\n]*already running/i,
  /failed to listen on/i,
];
const LINKED_TEST_LOCK_ACQUISITION_PATTERN =
  /\b(?:could not|failed to|unable to)\s+acquire\b[^\n.]*\block\b/i;
const LINKED_TEST_LOCK_CONTENTION_CONTEXT_PATTERN =
  /\b(?:already running|timed?\s*out|timeout|held by another|lock\s+is\s+held)\b/i;
const PM_TRACKER_READ_SUBCOMMANDS = new Set([
  "activity",
  "calendar",
  "context",
  "ctx",
  "deps",
  "get",
  "health",
  "history",
  "list",
  "list-all",
  "list-blocked",
  "list-canceled",
  "list-closed",
  "list-draft",
  "list-in-progress",
  "list-open",
  "search",
  "stats",
  "test-all",
  "validate",
]);

function readPositiveIntegerEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

function linkedTestTimeoutForceKillDelayMs(): number {
  return readPositiveIntegerEnv(
    "PM_LINKED_TEST_TIMEOUT_FORCE_KILL_DELAY_MS",
    DEFAULT_LINKED_TEST_TIMEOUT_FORCE_KILL_DELAY_MS,
  );
}

function linkedTestHeartbeatIntervalMs(): number {
  return readPositiveIntegerEnv(
    "PM_LINKED_TEST_HEARTBEAT_INTERVAL_MS",
    DEFAULT_LINKED_TEST_HEARTBEAT_INTERVAL_MS,
  );
}

function linkedTestPipeCloseGraceMs(): number {
  return readPositiveIntegerEnv(
    "PM_LINKED_TEST_PIPE_CLOSE_GRACE_MS",
    DEFAULT_LINKED_TEST_PIPE_CLOSE_GRACE_MS,
  );
}

/** Captured outcome of one linked test command run. */
export interface LinkedTestExecutionResult {
  /** Standard output captured from the command. */
  stdout: string;
  /** Standard error captured from the command. */
  stderr: string;
  /** Exit code, or null when the process ended by signal or did not start. */
  exitCode: number | null;
  /** Signal that ended the process, when one did. */
  signal?: NodeJS.Signals | null;
  /** Whether the run exceeded its timeout and was stopped. */
  timedOut: boolean;
  /** Whether output exceeded the capture buffer. */
  maxBufferExceeded: boolean;
  /** Whether captured output was truncated before it was returned. */
  outputTruncated: boolean;
  /** Error message when the command could not be started. */
  spawnError?: string;
}

interface LinkedTestProgressContext {
  index: number;
  total: number;
  timeoutMs: number;
  command: string;
}

type LinkedTestProgressMode = "auto" | "always" | "off";

interface LinkedTestSandboxSourceRoots {
  projectPmRoot: string;
  globalPmRoot: string;
}

interface LinkedTestRuntimeDirectives {
  env_set: Record<string, string>;
  env_clear: string[];
  shared_host_safe: boolean;
}

/** Documents the test command options payload exchanged by command, SDK, and package integrations. */
export interface TestCommandOptions {
  /** Value that configures or reports add for this contract. */
  add?: string[];
  /** Value that configures or reports add json for this contract. */
  addJson?: string[];
  /** Value that configures or reports remove for this contract. */
  remove?: string[];
  /** Remove linked tests by their stable 1-based list position. */
  removeIndex?: Array<string | number>;
  /** Exact command=<value> or path=<value> selector for a metadata edit. */
  update?: string;
  /** One-based linked-test position for a metadata edit. */
  updateIndex?: string | number;
  /** JSON object containing explicit metadata changes; null clears optional fields. */
  setJson?: string;
  /** Value that configures or reports list for this contract. */
  list?: boolean;
  /** Return every linked test after a write instead of the bounded mutation receipt (pm-gh1700). */
  fullHistory?: boolean;
  /** Value that configures or reports run for this contract. */
  run?: boolean;
  /** Value that configures or reports match for this contract. */
  match?: string;
  /** Value that configures or reports only index for this contract. */
  onlyIndex?: string | number;
  /** Value that configures or reports only last for this contract. */
  onlyLast?: boolean;
  /** Value that configures or reports timeout for this contract. */
  timeout?: string;
  /** Value that configures or reports progress for this contract. */
  progress?: boolean;
  /** Value that configures or reports env set for this contract. */
  envSet?: string[];
  /** Value that configures or reports env clear for this contract. */
  envClear?: string[];
  /** Value that configures or reports shared host safe for this contract. */
  sharedHostSafe?: boolean;
  /** Value that configures or reports pm context for this contract. */
  pmContext?: string;
  /** Value that configures or reports override linked pm context for this contract. */
  overrideLinkedPmContext?: boolean;
  /** Source-workspace visibility and working-directory mode. */
  workspaceContext?: string;
  /** Force the run-level workspace mode over per-test metadata. */
  overrideLinkedWorkspaceContext?: boolean;
  /** Explicitly permit an untrusted linked command when project policy also permits it. */
  allowUntrustedLinkedTests?: boolean;
  /** Record clone-local acknowledgement for the item's current linked tests. */
  acknowledgeLinkedTests?: boolean;
  /** Value that configures or reports fail on context mismatch for this contract. */
  failOnContextMismatch?: boolean;
  /** Value that configures or reports fail on skipped for this contract. */
  failOnSkipped?: boolean;
  /** Value that configures or reports fail on empty test run for this contract. */
  failOnEmptyTestRun?: boolean;
  /** Value that configures or reports require assertions for pm for this contract. */
  requireAssertionsForPm?: boolean;
  /** Value that configures or reports check context for this contract. */
  checkContext?: boolean;
  /** Report every row's complete stdout and stderr; presentation only, so the SDK result is unchanged (pm-v1mp64). */
  fullOutput?: boolean;
  /** Value that configures or reports auto pm context for this contract. */
  autoPmContext?: boolean;
  /** Value that configures or reports author for this contract. */
  author?: string;
  /** Human-readable explanation suitable for logs and agent-facing output. */
  message?: string;
  /** Value that configures or reports force for this contract. */
  force?: boolean;
  /** Repeatable `name=value[,unit=...][,threshold=...]` numeric evidence; requires run=true. */
  measure?: string[];
  /** Filter recorded evidence below `name=value`. */
  metricBelow?: string;
  /** Compare the latest and previous values for one metric name. */
  metricDiff?: string;
}

export type { LinkedTestExecutionReceipt } from "./execution-receipts.js";
export type { LinkedTestFailureCategory } from "./run-phases.js";
export { countFailureCategories } from "./run-phases.js";

/** Documents the test run result payload exchanged by command, SDK, and package integrations. */
export interface TestRunResult {
  /** Value that configures or reports command for this contract. */
  command?: string;
  /** Filesystem path used for path resolution. */
  path?: string;
  /** Lifecycle state reported for status. */
  status: "passed" | "failed" | "skipped" | "refused";
  /** Value that configures or reports exit code for this contract. */
  exit_code?: number | null;
  /** Value that configures or reports failure category for this contract. */
  failure_category?: LinkedTestFailureCategory;
  /** Present on a setup entry's row (GH-1671). */
  phase?: "setup";
  /** The category a failed setup entry's execution was classified as before it became `setup_failed`. */
  setup_failure_cause?: LinkedTestFailureCategory;
  /** Recognized runner summary proving execution, including the stream that supplied it. */
  execution_receipt?: LinkedTestExecutionReceipt;
  /** Value that configures or reports execution context for this contract. */
  execution_context?: {
    requested_pm_context_mode: LinkedTestPmContextMode;
    pm_context_mode: LinkedTestPmContextMode;
    auto_pm_context_applied: boolean;
    is_pm_command: boolean;
    is_pm_tracker_read_command: boolean;
    source_project_pm_path: string;
    sandbox_project_pm_path: string;
    source_global_pm_path: string;
    sandbox_global_pm_path: string;
    source_project_item_count: number;
    sandbox_project_item_count: number;
    source_global_item_count: number;
    sandbox_global_item_count: number;
    mismatch_detected: boolean;
    project_extensions_seeded: boolean;
    global_extensions_seeded: boolean;
    requested_workspace_context_mode: LinkedTestWorkspaceContextMode;
    workspace_context_mode: LinkedTestWorkspaceContextMode;
    working_directory: string;
    source_workspace_root: string;
    trust: LinkedTestTrustDecision;
  };
  /** Value that configures or reports stdout for this contract. */
  stdout?: string;
  /** Value that configures or reports stderr for this contract. */
  stderr?: string;
  /** Value that configures or reports error for this contract. */
  error?: string;
}

/** Documents the test result payload exchanged by command, SDK, and package integrations. */
export interface TestResult {
  /** Whether the operation completed without a blocking failure. */
  ok: boolean;
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Value that configures or reports tests for this contract. */
  tests: LinkedTest[];
  /** Executes the results operation through the package runtime. */
  run_results: TestRunResult[];
  /** Failure counts by category; present only when the invocation ran linked tests (pm-gh1700). */
  failure_categories?: Record<LinkedTestFailureCategory, number>;
  /** Value that configures or reports selection for this contract. */
  selection?: Omit<LinkedTestRunSelection, "selected">;
  /** Present when a run selector narrowed `tests` to the selected entries; counts the stored tests left out and names the read that restores them. */
  tests_omitted?: { count: number; restore_with: string };
  /** Value that configures or reports fail on skipped triggered for this contract. */
  fail_on_skipped_triggered?: boolean;
  /** Value that configures or reports warnings for this contract. */
  warnings?: string[];
  /** Value that configures or reports changed for this contract. */
  changed: boolean;
  /** Whether this execution appended evidence to the item's immutable history. */
  evidence_recording?: {
    /** True only after the item history mutation succeeds. */
    recorded: boolean;
    /** Why the current execution did or did not reach item history. */
    reason: "recorded" | "tracking_disabled" | "write_failed";
    /** Identifier of the execution summary, even when item tracking is disabled. */
    run_id: string;
    /** Executable next step when recording was disabled. */
    recovery_command?: string;
  };
  /** Value that configures or reports count for this contract. */
  count: number;
  /** Number of linked-test entries removed by this mutation. */
  removed?: number;
  /** Mutations only: linked tests stored after the write (pm-gh1700). */
  total_count?: number;
  /** Mutations only: linked tests this response carries. */
  returned_count?: number;
  /** Mutations only: whether stored linked tests exist beyond the ones returned. */
  has_more?: boolean;
  /** Mutations only: what the write changed. */
  mutation_receipt?: LinkedCollectionMutationReceipt;
  /** Mutations only: withheld linked tests and the selector that restores them. */
  omission_receipt?: AnnotationOmissionReceipt;
  /** One-based position selected by an explicit linked-test metadata edit. */
  updated_index?: number;
  /** Normalized metadata fields changed by an explicit edit. */
  updated_fields?: string[];
  /** Measurements supplied for the current producing run. */
  measurements?: TestRunMeasurement[];
  /** Existing and current measurements below the selected threshold. */
  metric_below?: Array<TestRunMeasurement & { run_id: string }>;
  /** Latest-versus-previous comparison for the selected metric. */
  metric_diff?: TestRunMeasurementDiff;
}

function resolveTrackedRunId(kind: "test" | "test-all"): string {
  const fromEnv = process.env.PM_BACKGROUND_TEST_RUN_ID?.trim();
  if (fromEnv && fromEnv.length > 0) {
    return fromEnv;
  }
  return `${kind}-local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Count execution refusals alongside failures while keeping skipped runs separate. */
function summarizeRunResultStatuses(results: TestRunResult[]): {
  passed: number;
  failed: number;
  skipped: number;
} {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const entry of results) {
    if (entry.status === "passed") {
      passed += 1;
      continue;
    }
    if (entry.status === "failed" || entry.status === "refused") {
      failed += 1;
      continue;
    }
    skipped += 1;
  }
  return { passed, failed, skipped };
}

/** Implements summarize context preflight for the public runtime surface of this module. */
export function summarizeContextPreflight(runResults: TestRunResult[]): {
  checked_pm_commands: number;
  tracker_read_commands: number;
  mismatches: number;
  auto_remediated: number;
} {
  let checkedPmCommands = 0;
  let trackerReadCommands = 0;
  let mismatches = 0;
  let autoRemediated = 0;
  for (const result of runResults) {
    const context = result.execution_context;
    if (!context || context.is_pm_command !== true) {
      continue;
    }
    checkedPmCommands += 1;
    if (context.is_pm_tracker_read_command === true) {
      trackerReadCommands += 1;
    }
    if (context.mismatch_detected === true) {
      mismatches += 1;
    }
    if (context.auto_pm_context_applied === true) {
      autoRemediated += 1;
    }
  }
  return {
    checked_pm_commands: checkedPmCommands,
    tracker_read_commands: trackerReadCommands,
    mismatches,
    auto_remediated: autoRemediated,
  };
}

function ensureScope(raw: string | undefined): LinkScope {
  const value = (raw ?? "project") as LinkScope;
  if (!SCOPE_VALUES.includes(value)) {
    throw new PmCliError(`Invalid scope "${raw}"`, EXIT_CODE.USAGE);
  }
  return value;
}

function parsePmContextMode(raw: string | undefined): LinkedTestPmContextMode {
  if (!raw) {
    return "schema";
  }
  const normalized = raw.trim().toLowerCase();
  if ((PM_CONTEXT_MODE_VALUES as readonly string[]).includes(normalized)) {
    return normalized as LinkedTestPmContextMode;
  }
  throw new PmCliError(
    `Invalid --pm-context value "${raw}". Expected one of: ${PM_CONTEXT_MODE_VALUES.join(", ")}`,
    EXIT_CODE.USAGE,
  );
}

function parseWorkspaceContextMode(
  raw: string | undefined,
): LinkedTestWorkspaceContextMode {
  return parseLinkedTestWorkspaceContextMode(
    raw ?? "source",
    "--workspace-context",
  )!;
}

function resolveLinkedTestWorkspaceContextMode(
  linkedTest: LinkedTest,
  runLevelMode: LinkedTestWorkspaceContextMode,
  overrideLinkedMode: boolean,
): ResolvedLinkedTestWorkspaceContextMode {
  if (overrideLinkedMode) {
    return runLevelMode;
  }
  return (
    parseLinkedTestWorkspaceContextMode(
      linkedTest.workspace_context_mode,
      "linked test",
    ) ?? runLevelMode
  );
}

function resolveLinkedTestRequestedContextMode(
  linkedTest: LinkedTest,
  runLevelMode: LinkedTestPmContextMode,
  overrideLinkedPmContext: boolean,
): LinkedTestPmContextMode {
  if (overrideLinkedPmContext) {
    return runLevelMode;
  }
  if (
    typeof linkedTest.pm_context_mode !== "string" ||
    linkedTest.pm_context_mode.trim().length === 0
  ) {
    return runLevelMode;
  }
  return parsePmContextMode(linkedTest.pm_context_mode);
}

function resolveLinkedTestEffectiveContextMode(
  requestedMode: LinkedTestPmContextMode,
  isPmTrackerReadCommand: boolean,
): ResolvedLinkedTestPmContextMode {
  if (requestedMode === "auto") {
    return isPmTrackerReadCommand ? "tracker" : "schema";
  }
  return requestedMode;
}

function hasLinkedTestAssertions(linkedTest: LinkedTest): boolean {
  return Object.entries(linkedTest)
    .filter(([key]) => key.startsWith("assert_"))
    .some(([, value]) => {
      if (value === undefined || value === null) return false;
      if (Array.isArray(value)) return value.length > 0;
      if (typeof value === "object") return Object.keys(value).length > 0;
      if (typeof value === "string") return value.trim().length > 0;
      return true;
    });
}

/* c8 ignore start -- pm-context mismatch hint combinations are validated by tracker/schema integration runs */
function buildPmContextMismatchHint(params: {
  executionContext: NonNullable<TestRunResult["execution_context"]>;
  runLevelPmContextMode: LinkedTestPmContextMode;
  linkedOverridePmContextMode: LinkedTestPmContextMode | undefined;
}): string {
  const {
    executionContext,
    runLevelPmContextMode,
    linkedOverridePmContextMode,
  } = params;
  if (
    !executionContext.is_pm_tracker_read_command ||
    !executionContext.mismatch_detected
  ) {
    return "";
  }
  if (
    runLevelPmContextMode === "tracker" &&
    linkedOverridePmContextMode === "schema"
  ) {
    return (
      " Linked test metadata pm_context_mode=schema overrides run-level --pm-context tracker." +
      " Set pm_context_mode=tracker (or auto) on the linked test, or remove the override, to run against seeded tracker data."
    );
  }
  if (executionContext.pm_context_mode === "schema") {
    return (
      " Use --auto-pm-context to route PM tracker-read linked commands through seeded tracker data automatically." +
      " Alternatively, use --pm-context tracker for the whole run."
    );
  }
  return "";
}
/* c8 ignore stop */

function mergeEnvSetDirectives(
  entries: string[] | undefined,
  optionName: string,
): Record<string, string> {
  const merged: Record<string, string> = {};
  if (!entries) {
    return merged;
  }
  for (const entry of entries) {
    const parsed = parseLinkedTestEnvSetValue(entry, optionName);
    if (!parsed) {
      continue;
    }
    for (const [key, value] of Object.entries(parsed)) {
      merged[key] = value;
    }
  }
  return merged;
}

function mergeEnvClearDirectives(
  entries: string[] | undefined,
  optionName: string,
): string[] {
  if (!entries) {
    return [];
  }
  const values: string[] = [];
  for (const entry of entries) {
    const parsed = parseLinkedTestEnvClearValue(entry, optionName);
    if (parsed) {
      values.push(...parsed);
    }
  }
  return [...new Set(values)];
}

// Linked-test command detection helpers + constants live in a sibling leaf
// module to keep this command file under the per-file LOC budget. Re-exported
// here so no consumer outside this file changes.
import {
  BUN_GLOBAL_FLAGS_WITH_VALUE,
  NPM_GLOBAL_FLAGS_WITH_VALUE,
  PNPM_GLOBAL_FLAGS_WITH_VALUE,
  SCRIPT_RUN_FLAGS_WITH_VALUE,
  SCRIPT_RUN_SUBCOMMANDS,
  YARN_GLOBAL_FLAGS_WITH_VALUE,
  extractPmInvocationArgsFromSegment,
  parseLauncherSubcommand,
  parseNpmExecCommand,
  parseNpxCommand,
  parsePnpmDlxCommand,
  resolvePmSubcommandContext,
  splitNormalizedCommandSegments,
  stripLeadingEnvAssignments,
  SHELL_COMMAND_FLAG_PATTERNS,
  assertNoRecursiveTestAllCommand,
  invokesRecursiveTestAllCommand,
  normalizeCommandForValidation,
  segmentInvokesRecursiveTestAll,
} from "./linked-command-detection.js";

export { extractReferencedPmItemIdsFromCommand } from "./linked-command-detection.js";

function commandInvokesPmCli(command: string): boolean {
  const normalizedCommand = normalizeCommandForValidation(command);
  return splitNormalizedCommandSegments(normalizedCommand).some(
    (segment) => extractPmInvocationArgsFromSegment(segment) !== null,
  );
}

function commandInvokesPmTrackerReadCommand(command: string): boolean {
  const normalizedCommand = normalizeCommandForValidation(command);
  return splitNormalizedCommandSegments(normalizedCommand).some((segment) => {
    const invocationArgs = extractPmInvocationArgsFromSegment(segment);
    if (!invocationArgs) {
      return false;
    }
    const context = resolvePmSubcommandContext(invocationArgs);
    if (!context) {
      return false;
    }
    return PM_TRACKER_READ_SUBCOMMANDS.has(context.subcommand);
  });
}

function resolveDirectRunnerSubcommand(
  parsed: { subcommand: string; args: string[] } | null,
): string | undefined {
  if (!parsed) {
    return undefined;
  }
  if (!SCRIPT_RUN_SUBCOMMANDS.has(parsed.subcommand)) {
    return parsed.subcommand;
  }
  return parseLauncherSubcommand(parsed.args, SCRIPT_RUN_FLAGS_WITH_VALUE)
    ?.subcommand;
}

function firstDirectTestRunnerSubcommand(
  executable: string,
  args: string[],
): string | undefined {
  if (executable === "npx" || executable === "bunx") {
    return parseNpxCommand(args)?.command;
  }
  if (executable === "pnpm") {
    return resolveDirectRunnerSubcommand(
      parseLauncherSubcommand(args, PNPM_GLOBAL_FLAGS_WITH_VALUE),
    );
  }
  if (executable === "npm") {
    return resolveDirectRunnerSubcommand(
      parseLauncherSubcommand(args, NPM_GLOBAL_FLAGS_WITH_VALUE),
    );
  }
  if (executable === "yarn") {
    return resolveDirectRunnerSubcommand(
      parseLauncherSubcommand(args, YARN_GLOBAL_FLAGS_WITH_VALUE),
    );
  }
  if (executable === "bun") {
    return resolveDirectRunnerSubcommand(
      parseLauncherSubcommand(args, BUN_GLOBAL_FLAGS_WITH_VALUE),
    );
  }
  return undefined;
}

function isDirectTestRunnerSubcommand(token: string | undefined): boolean {
  if (!token) {
    return false;
  }
  return token === "vitest" || token === "test" || token.startsWith("test:");
}

function commandUsesSandboxRunner(normalizedCommand: string): boolean {
  return (
    normalizedCommand.includes("node scripts/run-tests.mjs ") ||
    normalizedCommand.endsWith("node scripts/run-tests.mjs") ||
    normalizedCommand.includes("node ./scripts/run-tests.mjs ") ||
    normalizedCommand.endsWith("node ./scripts/run-tests.mjs")
  );
}

function segmentInvokesDirectTestRunner(normalizedSegment: string): boolean {
  const rawTokens = normalizedSegment
    .split(" ")
    .filter((token) => token.length > 0);
  const tokens = stripLeadingEnvAssignments(rawTokens);
  if (tokens.length === 0) {
    return false;
  }
  const [executable, ...args] = tokens;
  const shellCommandFlagPattern = SHELL_COMMAND_FLAG_PATTERNS.get(executable);
  if (shellCommandFlagPattern) {
    const commandFlagIndex = args.findIndex((argument) =>
      shellCommandFlagPattern.test(argument),
    );
    return (
      commandFlagIndex >= 0 &&
      segmentInvokesDirectTestRunner(args.slice(commandFlagIndex + 1).join(" "))
    );
  }
  if (
    executable === "vitest" ||
    executable.endsWith("/vitest") ||
    executable.endsWith("/vitest.mjs")
  ) {
    return true;
  }
  if (executable === "node") {
    return nodeArgsInvokeDirectTestRunner(args);
  }
  return packageManagerInvokesDirectTestRunner(executable, args);
}

function nodeArgsInvokeDirectTestRunner(args: string[]): boolean {
  return (
    args.includes("--test") ||
    args.some(
      (arg) =>
        arg === "vitest" ||
        arg === "vitest.mjs" ||
        arg.endsWith("/vitest") ||
        arg.endsWith("/vitest.mjs"),
    )
  );
}

function packageManagerInvokesDirectTestRunner(
  executable: string,
  args: string[],
): boolean {
  if (executable === "npx" || executable === "bunx") {
    return isDirectTestRunnerSubcommand(parseNpxCommand(args)?.command);
  }
  if (executable === "pnpm" || executable === "npm") {
    return (
      isDirectTestRunnerSubcommand(
        (executable === "pnpm"
          ? parsePnpmDlxCommand(args)
          : parseNpmExecCommand(args)
        )?.command,
      ) ||
      isDirectTestRunnerSubcommand(
        firstDirectTestRunnerSubcommand(executable, args),
      )
    );
  }
  return (
    (executable === "yarn" || executable === "bun") &&
    isDirectTestRunnerSubcommand(
      firstDirectTestRunnerSubcommand(executable, args),
    )
  );
}

/** Describes the SDK-owned safety policy applied when a linked command is recorded. */
export interface LinkedTestCommandSafetyClassification {
  /** Whether intake accepts the command before provenance checks at execution time. */
  accepted: true;
  /** Capability-oriented command family, independent of shell wrapping. */
  command_kind: "direct_runner" | "sandbox_runner" | "other";
  /** Tracker isolation is injected by the linked-test runtime for every command. */
  tracker_isolation: "runtime_injected";
  /** Stored-command provenance and explicit acknowledgment form the execution trust boundary. */
  trust_boundary: "provenance";
  /** Human guidance for reproducible execution without presenting string shape as enforcement. */
  advisory: string;
}

/** Classify linked-test commands without pretending string shape is a security boundary. */
export function classifyLinkedTestCommandSafety(
  command: string,
): LinkedTestCommandSafetyClassification {
  const normalized = normalizeCommandForValidation(command);
  const segments = splitNormalizedCommandSegments(normalized);
  const directRunner = segments.some(
    (segment) =>
      !commandUsesSandboxRunner(segment) &&
      segmentInvokesDirectTestRunner(segment),
  );
  const sandboxRunner = segments.some(commandUsesSandboxRunner);
  return {
    accepted: true,
    command_kind: directRunner
      ? "direct_runner"
      : sandboxRunner
        ? "sandbox_runner"
        : "other",
    tracker_isolation: "runtime_injected",
    trust_boundary: "provenance",
    advisory: directRunner
      ? "Accepted with runtime-injected tracker isolation. Prefer the repository sandbox runner when available for reproducible build and coverage setup."
      : "Accepted with runtime-injected tracker isolation and provenance checks before execution.",
  };
}

function getRuntimeSafetySkipReason(command: string): string | undefined {
  if (!invokesRecursiveTestAllCommand(command)) return undefined;
  return 'Linked test command skipped: Linked test commands must not invoke "pm test-all"; this creates recursive orchestration.';
}

function parseAddEntries(raw: string[] | undefined): LinkedTest[] {
  if (!raw) return [];
  return raw.map(parseAddEntry);
}

function parseAddEntry(entry: string): LinkedTest {
  const trimmed = entry.trim();
  const kv = looksLikeStructuredLinkedTestEntry(trimmed)
    ? normalizeStructuredLinkedTestEntry(parseCsvKv(entry, "--add"), "--add")
    : { command: trimmed };
  const command = trimLinkedTestEntryField(kv.command);
  if (!command) {
    throw new PmCliError(
      "--add requires command=<value> or a bare command (path=<value> is optional metadata)",
      EXIT_CODE.USAGE,
    );
  }
  assertNoRecursiveTestAllCommand(command);
  return {
    command,
    path: trimLinkedTestEntryField(kv.path),
    scope: ensureScope(kv.scope),
    timeout_seconds: parseLinkedTestTimeoutSeconds(
      trimLinkedTestEntryField(kv.timeout_seconds),
      trimLinkedTestEntryField(kv.timeout),
    ),
    pm_context_mode: parseLinkedTestContextModeValue(
      trimLinkedTestEntryField(kv.pm_context_mode),
      "--add",
    ),
    workspace_context_mode: parseLinkedTestWorkspaceContextMode(
      trimLinkedTestEntryField(kv.workspace_context_mode),
      "--add",
    ),
    env_set: parseLinkedTestEnvSetValue(
      trimLinkedTestEntryField(kv.env_set),
      "--add",
    ),
    env_clear: parseLinkedTestEnvClearValue(
      trimLinkedTestEntryField(kv.env_clear),
      "--add",
    ),
    shared_host_safe: parseLinkedTestBooleanValue(
      trimLinkedTestEntryField(kv.shared_host_safe),
      "--add",
      "shared_host_safe",
    ),
    assert_stdout_contains: parseLinkedTestStringList(
      trimLinkedTestEntryField(kv.assert_stdout_contains),
    ),
    assert_stdout_regex: parseLinkedTestRegexList(
      trimLinkedTestEntryField(kv.assert_stdout_regex),
      "--add",
      "assert_stdout_regex",
    ),
    assert_stderr_contains: parseLinkedTestStringList(
      trimLinkedTestEntryField(kv.assert_stderr_contains),
    ),
    assert_stderr_regex: parseLinkedTestRegexList(
      trimLinkedTestEntryField(kv.assert_stderr_regex),
      "--add",
      "assert_stderr_regex",
    ),
    assert_stdout_min_lines: parseLinkedTestMinLines(
      trimLinkedTestEntryField(kv.assert_stdout_min_lines),
      "--add",
    ),
    assert_json_field_equals: parseLinkedTestAssertionEqualsMap(
      trimLinkedTestEntryField(kv.assert_json_field_equals),
      "--add",
    ),
    assert_json_field_gte: parseLinkedTestAssertionGteMap(
      trimLinkedTestEntryField(kv.assert_json_field_gte),
      "--add",
    ),
    note: trimLinkedTestEntryField(kv.note),
    phase: parseLinkedTestPhase(kv.phase, "--add"),
  };
}

function trimLinkedTestEntryField(
  value: string | undefined,
): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function parseLinkedTestTimeoutSeconds(
  timeoutSecondsRaw: string | undefined,
  timeoutAliasRaw: string | undefined,
): number | undefined {
  if (
    timeoutSecondsRaw &&
    timeoutAliasRaw &&
    timeoutSecondsRaw !== timeoutAliasRaw
  ) {
    throw new PmCliError(
      "--add timeout and timeout_seconds must match when both are provided",
      EXIT_CODE.USAGE,
    );
  }
  const timeoutRaw = timeoutSecondsRaw ?? timeoutAliasRaw;
  if (timeoutRaw === undefined) return undefined;
  const timeout = Math.floor(
    parseOptionalNumber(timeoutRaw, "timeout_seconds"),
  );
  if (timeout <= 0) {
    throw new PmCliError(
      "--add timeout_seconds must be a positive integer",
      EXIT_CODE.USAGE,
    );
  }
  return timeout;
}

/* c8 ignore start -- add-json validation matrix is covered by linked-test parser integration suites */
function parseAddJsonEntries(raw: string[] | undefined): LinkedTest[] {
  if (!raw) return [];
  return raw.flatMap((entry) => {
    const parsed = parseLinkedTestJsonEntries(entry, "--add-json");
    for (const linkedTest of parsed) {
      const command = linkedTest.command;
      if (!command) {
        throw new PmCliError(
          "--add-json requires a non-empty command string",
          EXIT_CODE.USAGE,
        );
      }
      assertNoRecursiveTestAllCommand(command);
    }
    return parsed;
  });
}
/* c8 ignore stop */

interface LinkedTestRemovalSelector {
  kind: "command" | "path" | "either";
  value: string;
}

function parseRemoveEntries(
  raw: string[] | undefined,
): LinkedTestRemovalSelector[] {
  if (!raw) return [];
  return raw.map((entry) => {
    const trimmed = entry.trim();
    if (!trimmed) {
      throw new PmCliError(
        "--remove requires command or path value",
        EXIT_CODE.USAGE,
      );
    }
    const identityPrefix = /^(command|path)\s*=/i.exec(trimmed);
    if (identityPrefix) {
      const value = trimmed.slice(identityPrefix[0].length).trim();
      if (!value) {
        throw new PmCliError(
          "--remove requires a non-empty command=<value> or path=<value>",
          EXIT_CODE.USAGE,
        );
      }
      return {
        kind: identityPrefix[1].toLowerCase() as "command" | "path",
        value,
      };
    }
    if (/^[A-Za-z_][\w-]*=\S+$/u.test(trimmed)) {
      throw new PmCliError(
        "--remove structured selectors require command=<value> or path=<value>",
        EXIT_CODE.USAGE,
      );
    }
    if (
      /^(?:[-*+]\s+)?(?:path|command)\s*:/i.test(trimmed) ||
      trimmed.startsWith("```")
    ) {
      const kv = parseCsvKv(trimmed, "--remove");
      const kind = kv.path !== undefined ? "path" : "command";
      const value = kv.path ?? kv.command;
      if (!value?.trim()) {
        throw new PmCliError(
          "--remove requires command=<value> and/or path=<value>",
          EXIT_CODE.USAGE,
        );
      }
      return { kind, value: value.trim() };
    }
    return { kind: "either", value: trimmed };
  });
}

function parseRemoveIndexes(raw: Array<string | number> | undefined): number[] {
  if (!raw) return [];
  return [
    ...new Set(
      raw.map((value) => {
        const parsed =
          typeof value === "number" ? value : Number.parseInt(value, 10);
        if (
          !Number.isInteger(parsed) ||
          parsed < 1 ||
          String(parsed) !== String(value).trim()
        ) {
          throw new PmCliError(
            "--remove-index must be a positive integer",
            EXIT_CODE.USAGE,
          );
        }
        return parsed;
      }),
    ),
  ];
}

/** Whether parsed entries exist and each passes the write path's linked-test context check, which throws otherwise. */
function admitsEach(tests: LinkedTest[]): boolean {
  for (const test of tests) assertLinkedTestContext(test);
  return tests.length > 0;
}

/**
 * Whether one value of a repeatable linked-test flag is a complete entry its
 * own parser admits (pm-gh1791). A usage refusal replays several values after
 * one flag as one occurrence each only when every value is admitted on its
 * own. A bare `--add` value is not, because it may be a word of a command the
 * shell split.
 */
export function admitsLinkedTestFlagValue(flag: string, value: string): boolean {
  try {
    // An added entry must also pass the write path's own executability check (an assignment-only command does not).
    if (flag === "--add") return looksLikeStructuredLinkedTestEntry(value.trim()) && admitsEach(parseAddEntries([value]));
    if (flag === "--add-json") return admitsEach(parseAddJsonEntries([value]));
    if (flag === "--remove") return /^(?:command|path)\s*[:=]/iu.test(value.trim()) && parseRemoveEntries([value]).length === 1;
    // --measure has its own attribute grammar, which bootstrap coalesces (`--measure a=1 threshold=5`), so it gets no replay.
    return flag === "--remove-index" && parseRemoveIndexes([value]).length === 1;
  } catch {
    return false;
  }
}

function closeLinkedTestStdin(child: ChildProcess): void {
  // Force EOF on child stdin so non-interactive runs do not wait on input.
  try {
    child.stdin?.end();
  } catch {
    // Child stdin can already be closed depending on command startup timing.
  }
}

function summarizeLinkedTestCommand(command: string): string {
  const normalized = command.trim().replaceAll(/\s+/g, " ");
  if (normalized.length <= MAX_LINKED_TEST_COMMAND_LABEL_LENGTH) {
    return normalized;
  }
  return `${normalized.slice(0, MAX_LINKED_TEST_COMMAND_LABEL_LENGTH - 3)}...`;
}

function shouldEmitLinkedTestProgress(mode: LinkedTestProgressMode): boolean {
  /* c8 ignore start -- reserved for future explicit "off" mode wiring. */
  if (mode === "off") {
    return false;
  }
  /* c8 ignore stop */
  if (mode === "always") {
    return true;
  }
  return process.stderr.isTTY === true;
}

function emitLinkedTestProgress(message: string): void {
  try {
    process.stderr.write(`${message}\n`);
  } catch {
    // Ignore transient stderr write failures.
  }
}

function beginLinkedTestProgress(
  context: LinkedTestProgressContext,
  mode: LinkedTestProgressMode,
): NodeJS.Timeout | null {
  if (!shouldEmitLinkedTestProgress(mode)) {
    return null;
  }
  const commandLabel = summarizeLinkedTestCommand(context.command);
  const startAt = Date.now();
  emitLinkedTestProgress(
    `[pm test] linked-test ${context.index}/${context.total} start timeout_ms=${context.timeoutMs} command="${commandLabel}"`,
  );
  const heartbeat = setInterval(() => {
    const elapsedMs = Date.now() - startAt;
    emitLinkedTestProgress(
      `[pm test] linked-test ${context.index}/${context.total} running elapsed_ms=${elapsedMs} command="${commandLabel}"`,
    );
  }, linkedTestHeartbeatIntervalMs());
  heartbeat.unref?.();
  return heartbeat;
}

function endLinkedTestProgress(
  context: LinkedTestProgressContext,
  executionResult: Pick<
    LinkedTestExecutionResult,
    "timedOut" | "maxBufferExceeded" | "outputTruncated" | "exitCode" | "signal"
  >,
  startedAt: number,
  mode: LinkedTestProgressMode,
): void {
  if (!shouldEmitLinkedTestProgress(mode)) {
    return;
  }
  const commandLabel = summarizeLinkedTestCommand(context.command);
  const elapsedMs = Date.now() - startedAt;
  const failed =
    executionResult.timedOut ||
    executionResult.maxBufferExceeded ||
    executionResult.exitCode !== 0;
  const statusLabel = failed ? "failed" : "passed";
  const reasonTokens: string[] = [];
  if (executionResult.timedOut) {
    reasonTokens.push("reason=timeout");
  }
  if (executionResult.maxBufferExceeded) {
    reasonTokens.push("reason=max_buffer");
  }
  if (executionResult.outputTruncated) {
    reasonTokens.push("output=truncated");
  }
  if (executionResult.signal) {
    reasonTokens.push(`signal=${executionResult.signal}`);
  }
  const exitLabel =
    executionResult.exitCode === null
      ? "null"
      : String(executionResult.exitCode);
  const reasonSuffix =
    reasonTokens.length > 0 ? ` ${reasonTokens.join(" ")}` : "";
  emitLinkedTestProgress(
    `[pm test] linked-test ${context.index}/${context.total} end status=${statusLabel} exit_code=${exitLabel} elapsed_ms=${elapsedMs}${reasonSuffix} command="${commandLabel}"`,
  );
}

/* c8 ignore start -- process lifecycle timing/error race branches are covered by cross-platform integration runners */
interface LinkedTestTimerState {
  heartbeat: NodeJS.Timeout | null;
  forceKillTimer: NodeJS.Timeout | null;
  timedOutTimer: NodeJS.Timeout | null;
  /**
   * Settles once a timed-out group needs nothing more: it was observed ended,
   * or the force deadline signalled what remained of it (GH-1837).
   */
  escalation: Promise<void> | null;
}

function clearLinkedTestTimers(timers: LinkedTestTimerState): void {
  if (timers.heartbeat) {
    clearInterval(timers.heartbeat);
  }
  if (timers.timedOutTimer) {
    clearTimeout(timers.timedOutTimer);
    timers.timedOutTimer = null;
  }
  if (timers.forceKillTimer) {
    clearTimeout(timers.forceKillTimer);
    timers.forceKillTimer = null;
  }
}

function createLinkedTestTerminationRequester(
  child: ReturnType<typeof spawn>,
  timers: LinkedTestTimerState,
  group: ProcessGroupWatch | null,
): () => Promise<void> {
  let terminationRequested = false;
  return async (): Promise<void> => {
    if (terminationRequested) {
      return;
    }
    terminationRequested = true;
    const pid = child.pid;
    // The root is identified by its handle: once Node reports its exit, its
    // PID may belong to another process and is never signalled again.
    const childRoot = {
      alive: (): boolean => child.exitCode === null && child.signalCode === null,
      kill: (): void => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      },
    };
    if (!pid || pid <= 0 || group === null) {
      // Linked-test cleanup waits for taskkill to finish, as it always did:
      // only an update lookup's teardown needs the short helper deadline.
      if (process.platform === "win32" && pid && pid > 0) {
        await killProcessTree(pid, childRoot, LINKED_TEST_TREE_KILL);
        return;
      }
      try {
        child.kill("SIGTERM");
      } catch {
        // Child can already be closed.
      }
      return;
    }
    // The group is signalled only while it cannot have been reassigned: a
    // group observed ended is never signalled again (GH-1837).
    if (!group.signal("SIGTERM") && childRoot.alive()) {
      /* c8 ignore next 4 -- platform-specific process-group fallback path. */
      try {
        child.kill("SIGTERM");
      } catch {
        // Child can already be closed.
      }
    }
    timers.escalation = awaitLinkedTestGroupEnd(child, childRoot, group, timers);
  };
}

/**
 * A member that ignores SIGTERM keeps the group alive after its leader exits.
 * The runner waits for the group to end or for the force deadline, whichever
 * comes first, so such a member is stopped before the result. The force timer
 * stays referenced: it is the only handle that keeps the process alive while
 * the runner awaits the escalation, and it is cleared as soon as the group is
 * observed ended and the leader has exited, in either order, unless the
 * deadline's kill has already started. When the group refused SIGTERM, the
 * leader got it through its handle; the deadline signals the group again and
 * stops a leader that is still running through its handle.
 */
function awaitLinkedTestGroupEnd(child: ChildProcess, childRoot: ProcessTreeRoot, group: ProcessGroupWatch, timers: LinkedTestTimerState): Promise<void> {
  return new Promise<void>((resolve) => {
    let forcing = false;
    const forceKillTimer = setTimeout(() => {
      // Once the deadline's kill starts, the wait follows it to its end.
      forcing = true;
      // The requester admits only a positive pid before it watches a group.
      void killProcessTree(child.pid as number, childRoot, { ...LINKED_TEST_TREE_KILL, group }).finally(resolve);
    }, linkedTestTimeoutForceKillDelayMs());
    timers.forceKillTimer = forceKillTimer;
    const finishWhenDone = (): void => {
      if (forcing || !group.ended() || childRoot.alive()) return;
      clearTimeout(forceKillTimer);
      resolve();
    };
    void group.settled.then(finishWhenDone);
    child.once("exit", finishWhenDone);
  });
}

function waitForLinkedTestChildClose(
  child: ReturnType<typeof spawn>,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve) => {
    let settled = false;
    let pipeCloseGraceTimer: NodeJS.Timeout | null = null;
    const settle = (
      value: { code: number | null; signal: NodeJS.Signals | null },
      destroyPipes = false,
    ): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (pipeCloseGraceTimer) {
        clearTimeout(pipeCloseGraceTimer);
        pipeCloseGraceTimer = null;
      }
      if (destroyPipes) {
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.stderr?.destroy();
      }
      resolve(value);
    };
    child.on("exit", (exitCode, exitSignal) => {
      if (settled) {
        return;
      }
      pipeCloseGraceTimer = setTimeout(() => {
        settle(
          {
            code: exitCode,
            signal: exitSignal,
          },
          true,
        );
      }, linkedTestPipeCloseGraceMs());
      pipeCloseGraceTimer.unref?.();
    });
    child.on("close", (closeCode, closeSignal) => {
      settle({
        code: closeCode,
        signal: closeSignal,
      });
    });
  });
}

/**
 * Watch the process group a detached POSIX linked test leads, so termination
 * never signals its id after the group ended; null on Windows, where the tree
 * is stopped through taskkill.
 */
function watchLinkedTestGroup(
  child: ReturnType<typeof spawn>,
): ProcessGroupWatch | null {
  const pid = child.pid;
  if (process.platform === "win32" || !pid || pid <= 0) return null;
  const group = watchProcessGroup(pid, {
    leaderAlive: () => child.exitCode === null && child.signalCode === null,
  });
  child.once("exit", () => group.leaderExited());
  return group;
}

function createLinkedTestChild(
  command: string,
  env: NodeJS.ProcessEnv,
  stdoutFd: number,
  stderrFd: number,
  cwd: string,
): ReturnType<typeof spawn> {
  return spawn(command, {
    cwd,
    env,
    shell: true,
    windowsHide: true,
    detached: process.platform !== "win32",
    // Regular files provide blocking writes to descendants. Node-created
    // pipes are non-blocking; runtimes such as Bun and Rust can inherit that
    // flag and abort on EAGAIN when their stdout briefly outruns the parent.
    stdio: ["pipe", stdoutFd, stderrFd],
  });
}

async function readLinkedTestCapture(
  capturePath: string,
): Promise<{ text: string; truncated: boolean }> {
  const handle = await open(capturePath, "r");
  try {
    const size = (await handle.stat()).size;
    const retainedBytes = Math.min(size, TEST_OUTPUT_MAX_BUFFER_BYTES);
    const buffer = Buffer.alloc(retainedBytes);
    if (retainedBytes > 0) {
      await handle.read(buffer, 0, retainedBytes, 0);
    }
    return {
      text: buffer.toString("utf8"),
      truncated: size > TEST_OUTPUT_MAX_BUFFER_BYTES,
    };
  } finally {
    await handle.close();
  }
}

async function runLinkedTestCommand(
  command: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
  progressContext: LinkedTestProgressContext,
  progressMode: LinkedTestProgressMode,
  cwd = process.cwd(),
): Promise<LinkedTestExecutionResult> {
  const startedAt = Date.now();
  const captureRoot = await mkdtemp(
    path.join(tmpdir(), "pm-linked-test-output-"),
  );
  try {
    const stdoutPath = path.join(captureRoot, "stdout.log");
    const stderrPath = path.join(captureRoot, "stderr.log");
    const [stdoutHandle, stderrHandle] = await Promise.all([
      open(stdoutPath, "w"),
      open(stderrPath, "w"),
    ]);
    let child: ReturnType<typeof spawn>;
    try {
      child = createLinkedTestChild(
        command,
        env,
        stdoutHandle.fd,
        stderrHandle.fd,
        cwd,
      );
    } catch (error: unknown) {
      await Promise.all([stdoutHandle.close(), stderrHandle.close()]);
      throw error;
    }
    const childClose = waitForLinkedTestChildClose(child);
    let spawnError: string | undefined;
    /* c8 ignore next 5 -- shell spawn error callbacks are non-deterministic across platforms. */
    child.on("error", (error) => {
      spawnError = error.message;
    });
    await Promise.all([stdoutHandle.close(), stderrHandle.close()]);
    closeLinkedTestStdin(child);
    const timers: LinkedTestTimerState = {
      heartbeat: beginLinkedTestProgress(progressContext, progressMode),
      forceKillTimer: null,
      timedOutTimer: null,
      escalation: null,
    };
    const group = watchLinkedTestGroup(child);
    const requestTermination = createLinkedTestTerminationRequester(
      child,
      timers,
      group,
    );
    let timedOut = false;
    /* c8 ignore next 4 -- callback scheduling timing is non-deterministic under coverage instrumentation. */
    timers.timedOutTimer = setTimeout(() => {
      timedOut = true;
      void requestTermination();
    }, timeoutMs);
    timers.timedOutTimer.unref?.();

    const { code, signal } = await childClose;
    if (timers.timedOutTimer) clearTimeout(timers.timedOutTimer);
    timers.timedOutTimer = null;
    if (timers.escalation) await timers.escalation;
    clearLinkedTestTimers(timers);
    group?.stop();
    const [stdout, stderr] = await Promise.all([
      readLinkedTestCapture(stdoutPath),
      readLinkedTestCapture(stderrPath),
    ]);
    const outputTruncated = stdout.truncated || stderr.truncated;
    const truncationNotice = outputTruncated
      ? `\n[pm linked-test output truncated at ${TEST_OUTPUT_MAX_BUFFER_BYTES} bytes per stream; the child process continued to completion]\n`
      : "";
    if (!spawnError && await detectLinkedTestCommandNotFound(command, { exitCode: code, stderr: stderr.text }, env, cwd)) {
      spawnError = "Linked test executable was not found. Install the tool or update the linked command before retrying.";
    }
    const executionResult: LinkedTestExecutionResult = {
      stdout: `${stdout.text}${truncationNotice}`,
      stderr: stderr.text,
      exitCode: code,
      signal,
      timedOut,
      maxBufferExceeded: false,
      outputTruncated,
      spawnError,
    };
    endLinkedTestProgress(
      progressContext,
      executionResult,
      startedAt,
      progressMode,
    );
    return executionResult;
  } finally {
    await rm(captureRoot, { recursive: true, force: true });
  }
}
/* c8 ignore stop */

function formatLinkedTestExecutionError(
  result: LinkedTestExecutionResult,
  timeoutMs: number,
): string {
  const details: string[] = [];
  if (result.maxBufferExceeded) {
    details.push(
      `Linked test output exceeded maxBuffer=${TEST_OUTPUT_MAX_BUFFER_BYTES} bytes. Reduce output volume or split the command.`,
    );
  }
  if (result.timedOut && timeoutMs > 0) {
    details.push(`Linked test timed out after ${timeoutMs}ms.`);
  }
  const signalMessage = result.signal
    ? `Linked test command terminated by signal ${result.signal}.`
    : undefined;
  const baseMessage =
    result.spawnError?.trim() || signalMessage || "Linked test command failed.";
  if (details.length === 0) {
    return baseMessage;
  }
  return `${baseMessage} ${details.join(" ")}`;
}

function hasInfraCollisionSignal(
  result: Pick<LinkedTestExecutionResult, "stdout" | "stderr" | "spawnError">,
): boolean {
  const combined = [result.spawnError ?? "", result.stderr, result.stdout].join(
    "\n",
  );
  return (
    LINKED_TEST_INFRA_COLLISION_PATTERNS.some((pattern) =>
      pattern.test(combined),
    ) ||
    combined
      .split(/\r?\n/u)
      .some(
        (line) =>
          LINKED_TEST_LOCK_ACQUISITION_PATTERN.test(line) &&
          LINKED_TEST_LOCK_CONTENTION_CONTEXT_PATTERN.test(line),
      )
  );
}

/** Implements classify linked test failure for the public runtime surface of this module. */
export function classifyLinkedTestFailure(
  result: Pick<
    LinkedTestExecutionResult,
    | "stdout"
    | "stderr"
    | "spawnError"
    | "signal"
    | "timedOut"
    | "maxBufferExceeded"
  >,
): LinkedTestFailureCategory {
  if (hasInfraCollisionSignal(result)) {
    return "infra_collision";
  }
  if (result.timedOut) {
    return "timeout";
  }
  if (result.maxBufferExceeded) {
    return "max_buffer";
  }
  if (result.spawnError) {
    return "spawn_error";
  }
  if (result.signal) {
    return "signal";
  }
  return "assertion_failure";
}

function applyEnvDirectiveStage(
  env: NodeJS.ProcessEnv,
  directives: Pick<LinkedTestRuntimeDirectives, "env_set" | "env_clear">,
): void {
  for (const [key, value] of Object.entries(directives.env_set)) {
    if (LINKED_TEST_PROTECTED_ENV_KEYS.has(key.toUpperCase())) {
      continue;
    }
    env[key] = value;
  }
  for (const key of directives.env_clear) {
    if (LINKED_TEST_PROTECTED_ENV_KEYS.has(key.toUpperCase())) {
      continue;
    }
    delete env[key];
  }
}

function applySharedHostSafeDefaults(env: NodeJS.ProcessEnv): void {
  if (env.PORT === undefined) {
    env.PORT = "0";
  }
  if (env.HOST === undefined) {
    env.HOST = "127.0.0.1";
  }
  if (env.PM_SHARED_HOST_SAFE === undefined) {
    env.PM_SHARED_HOST_SAFE = "1";
  }
  if (env.PLAYWRIGHT_HTML_OPEN === undefined) {
    env.PLAYWRIGHT_HTML_OPEN = "never";
  }
  if (env.PW_TEST_HTML_REPORT_OPEN === undefined) {
    env.PW_TEST_HTML_REPORT_OPEN = "never";
  }
}

function resolveEffectiveLinkedTestDirectives(
  runtimeDirectives: LinkedTestRuntimeDirectives,
  linkedTest: LinkedTest,
): LinkedTestRuntimeDirectives {
  const envSet = { ...runtimeDirectives.env_set, ...linkedTest.env_set };
  const envClear = [
    ...new Set([
      ...runtimeDirectives.env_clear,
      ...(linkedTest.env_clear ?? []),
    ]),
  ];
  const sharedHostSafe =
    linkedTest.shared_host_safe ?? runtimeDirectives.shared_host_safe;
  return {
    env_set: envSet,
    env_clear: envClear,
    shared_host_safe: sharedHostSafe,
  };
}

function resolveRuntimeDirectives(
  envSetEntries: string[] | undefined,
  envClearEntries: string[] | undefined,
  sharedHostSafe: boolean | undefined,
): LinkedTestRuntimeDirectives {
  return {
    env_set: mergeEnvSetDirectives(envSetEntries, "--env-set"),
    env_clear: mergeEnvClearDirectives(envClearEntries, "--env-clear"),
    shared_host_safe: sharedHostSafe === true,
  };
}

/* c8 ignore start -- sandbox copy race/path permutations are covered by filesystem integration suites */
async function copyIntoSandboxIfPresent(
  sourcePath: string,
  targetPath: string,
  recursive = false,
  makeDirectory: (
    targetPath: string,
    options: { recursive: true },
  ) => Promise<unknown> = mkdir,
): Promise<void> {
  if (!(await pathExists(sourcePath))) {
    return;
  }
  try {
    await withHostEnvironmentBoundary(
      "seed_linked_test",
      async () => {
        await makeDirectory(path.dirname(targetPath), { recursive: true });
        if (recursive) {
          await cp(sourcePath, targetPath, { recursive: true, force: true });
          return;
        }
        await cp(sourcePath, targetPath, { force: true });
      },
      {
        why: "Linked tests need an isolated PM context without mutating the source tracker.",
        nextSteps: [
          "Reclaim capacity on the filesystem that hosts the linked-test temporary directory.",
        ],
      },
    );
  } catch (error: unknown) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      isFileMissingError(error)
    ) {
      return;
    }
    throw error;
  }
}
/* c8 ignore stop */

/** Seed settings and extension configuration, auditing schema-only copies against their own initialized history. */
async function seedLinkedTestSandbox(
  sandboxPmPath: string,
  sandboxGlobalPath: string,
  sourceRoots: LinkedTestSandboxSourceRoots,
  auditSettings = false,
): Promise<void> {
  for (const [sourceRoot, sandboxRoot] of [
    [sourceRoots.projectPmRoot, sandboxPmPath],
    [sourceRoots.globalPmRoot, sandboxGlobalPath],
  ]) {
    if (auditSettings) {
      const raw = await readFileIfExists(getSettingsPath(sourceRoot));
      if (raw !== null) {
        const settings = await readSettings(sandboxRoot);
        await writeWorkspaceJsonWithHistory({
          pmRoot: sandboxRoot,
          filePath: getSettingsPath(sandboxRoot),
          raw,
          op: "settings:write",
          author: resolveAuthor(undefined, settings.author_default),
          lockTtlSeconds: settings.locks.ttl_seconds,
          lockWaitMs: settings.locks.wait_ms,
          recordCreation: true,
          message: "Seed linked-test schema settings history",
        });
      }
    } else {
      await copyIntoSandboxIfPresent(
        getSettingsPath(sourceRoot),
        getSettingsPath(sandboxRoot),
      );
    }
  }
  await copyIntoSandboxIfPresent(
    path.join(sourceRoots.projectPmRoot, "extensions"),
    path.join(sandboxPmPath, "extensions"),
    true,
  );
  await copyIntoSandboxIfPresent(
    path.join(sourceRoots.globalPmRoot, "extensions"),
    path.join(sandboxGlobalPath, "extensions"),
    true,
  );
}

async function seedLinkedTestTrackerData(
  sourceRoot: string,
  sandboxRoot: string,
): Promise<void> {
  if (!(await pathExists(sourceRoot))) {
    return;
  }
  const entries = await readdir(sourceRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (LINKED_TEST_TRACKER_DIRS_TO_SKIP.has(entry.name)) {
      continue;
    }
    const sourcePath = path.join(sourceRoot, entry.name);
    const targetPath = path.join(sandboxRoot, entry.name);
    if (entry.isDirectory()) {
      await copyIntoSandboxIfPresent(sourcePath, targetPath, true);
      continue;
    }
    if (entry.isFile()) {
      await copyIntoSandboxIfPresent(sourcePath, targetPath);
    }
  }
}

/**
 * Create an audited settings snapshot only for source trackers that predate
 * workspace history, while preserving any existing source history verbatim.
 */
async function seedMissingLinkedTestSettingsHistory(
  sourceRoot: string,
  sandboxRoot: string,
): Promise<void> {
  const sourceSettingsRaw = await readFileIfExists(getSettingsPath(sourceRoot));
  if (
    sourceSettingsRaw === null ||
    (await pathExists(getWorkspaceHistoryPath(sourceRoot)))
  ) {
    return;
  }
  const sandboxSettings = await readSettings(sandboxRoot);
  await rm(getWorkspaceHistoryPath(sandboxRoot), { force: true });
  await rm(getSettingsPath(sandboxRoot), { force: true });
  await writeWorkspaceJsonWithHistory({
    pmRoot: sandboxRoot,
    filePath: getSettingsPath(sandboxRoot),
    raw: sourceSettingsRaw,
    op: "settings:write",
    author: resolveAuthor(undefined, sandboxSettings.author_default),
    lockTtlSeconds: sandboxSettings.locks.ttl_seconds,
    lockWaitMs: sandboxSettings.locks.wait_ms,
    recordCreation: true,
    message: "Seed linked-test tracker settings history",
  });
}

async function countLinkedTestItemFiles(pmRoot: string): Promise<number> {
  if (!(await pathExists(pmRoot))) {
    return 0;
  }
  let total = 0;
  const entries = await readdir(pmRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      LINKED_TEST_ITEM_COUNT_DIRS_TO_SKIP.has(entry.name)
    ) {
      continue;
    }
    const folderPath = path.join(pmRoot, entry.name);
    let files;
    try {
      files = await readdir(folderPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.isFile()) {
        continue;
      }
      if (
        ITEM_FILE_EXTENSIONS.some((extension) =>
          file.name.toLowerCase().endsWith(extension),
        )
      ) {
        total += 1;
      }
    }
  }
  return total;
}

/** Implements resolve linked test failure exit code for the public runtime surface of this module. */
export function resolveLinkedTestFailureExitCode(
  execution: Pick<
    LinkedTestExecutionResult,
    "exitCode" | "timedOut" | "maxBufferExceeded"
  >,
): number {
  const rawExitCode =
    typeof execution.exitCode === "number" ? execution.exitCode : 1;
  if (
    (execution.timedOut || execution.maxBufferExceeded) &&
    rawExitCode === 0
  ) {
    return 1;
  }
  return rawExitCode;
}

/* c8 ignore start -- assertion-literal parsing edge cases are validated by assertion integration suites */
function parseAssertionLiteral(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "true") {
    return true;
  }
  if (trimmed === "false") {
    return false;
  }
  if (trimmed === "null") {
    return null;
  }
  const numeric = Number(trimmed);
  if (trimmed.length > 0 && Number.isFinite(numeric)) {
    return numeric;
  }
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      // Fall back to string comparison for malformed JSON literals.
    }
  }
  return trimmed;
}
/* c8 ignore stop */

function compareAssertionValues(actual: unknown, expected: unknown): boolean {
  if (
    typeof actual === "object" &&
    actual !== null &&
    typeof expected === "object" &&
    expected !== null
  ) {
    return stableValueEquals(actual, expected);
  }
  return Object.is(actual, expected);
}

/* c8 ignore start -- assertion failure-path permutations are covered by linked-test integration fixtures */
function evaluateLinkedTestAssertions(
  linkedTest: LinkedTest,
  stdout: string,
  stderr: string,
): string[] {
  const failures: string[] = [];
  failures.push(
    ...evaluateContainsAssertions(
      "stdout",
      stdout,
      linkedTest.assert_stdout_contains,
    ),
  );
  failures.push(
    ...evaluateRegexAssertions(
      "stdout",
      stdout,
      linkedTest.assert_stdout_regex,
    ),
  );
  failures.push(
    ...evaluateContainsAssertions(
      "stderr",
      stderr,
      linkedTest.assert_stderr_contains,
    ),
  );
  failures.push(
    ...evaluateRegexAssertions(
      "stderr",
      stderr,
      linkedTest.assert_stderr_regex,
    ),
  );
  failures.push(
    ...evaluateStdoutLineCountAssertion(
      stdout,
      linkedTest.assert_stdout_min_lines,
    ),
  );

  const jsonEqualsAssertions = linkedTest.assert_json_field_equals ?? {};
  const jsonGteAssertions = linkedTest.assert_json_field_gte ?? {};
  const needsJsonAssertions =
    Object.keys(jsonEqualsAssertions).length > 0 ||
    Object.keys(jsonGteAssertions).length > 0;
  if (!needsJsonAssertions) {
    return failures;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(stdout);
  } catch (error: unknown) {
    failures.push(
      `stdout is not valid JSON for assert_json_field_* checks: ${error instanceof Error ? error.message : String(error)}`,
    );
    return failures;
  }

  for (const [fieldPath, expectedRaw] of Object.entries(jsonEqualsAssertions)) {
    const resolved = readJsonPathValue(parsedJson, fieldPath);
    if (!resolved.found) {
      failures.push(`assert_json_field_equals missing path "${fieldPath}"`);
      continue;
    }
    const expected = parseAssertionLiteral(expectedRaw);
    if (!compareAssertionValues(resolved.value, expected)) {
      failures.push(
        `assert_json_field_equals mismatch at "${fieldPath}" (expected=${JSON.stringify(expected)} actual=${JSON.stringify(resolved.value)})`,
      );
    }
  }

  for (const [fieldPath, expectedMinimum] of Object.entries(
    jsonGteAssertions,
  )) {
    const resolved = readJsonPathValue(parsedJson, fieldPath);
    if (!resolved.found) {
      failures.push(`assert_json_field_gte missing path "${fieldPath}"`);
      continue;
    }
    if (
      typeof resolved.value !== "number" ||
      !Number.isFinite(resolved.value)
    ) {
      failures.push(
        `assert_json_field_gte path "${fieldPath}" resolved to non-numeric value`,
      );
      continue;
    }
    if (resolved.value < expectedMinimum) {
      failures.push(
        `assert_json_field_gte failed at "${fieldPath}" (expected >= ${expectedMinimum}, actual ${resolved.value})`,
      );
    }
  }

  return failures;
}
/* c8 ignore stop */

function evaluateContainsAssertions(
  streamName: "stdout" | "stderr",
  output: string,
  expectedValues: string[] | undefined,
): string[] {
  const failures: string[] = [];
  for (const expected of expectedValues ?? []) {
    if (!output.includes(expected)) {
      failures.push(`${streamName} missing required text: "${expected}"`);
    }
  }
  return failures;
}

function evaluateRegexAssertions(
  streamName: "stdout" | "stderr",
  output: string,
  patterns: string[] | undefined,
): string[] {
  const failures: string[] = [];
  for (const pattern of patterns ?? []) {
    try {
      const regex = new RegExp(pattern, "m");
      if (!regex.test(output)) {
        failures.push(`${streamName} failed regex assertion: /${pattern}/m`);
      }
    } catch (error: unknown) {
      failures.push(
        `${streamName} regex assertion is invalid: /${pattern}/ (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }
  return failures;
}

function evaluateStdoutLineCountAssertion(
  stdout: string,
  minimum: number | undefined,
): string[] {
  if (typeof minimum !== "number") {
    return [];
  }
  const lineCount = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0).length;
  return lineCount < minimum
    ? [`stdout line count ${lineCount} is below required minimum ${minimum}`]
    : [];
}

/** Return whether a linked command applies a runner-level test-name filter that must match at least one test. */
function commandUsesTestNameFilter(command: string): boolean {
  const normalized = normalizeCommandForValidation(command);
  if (
    /(?:^|\s)(?:--test-name-pattern|--testnamepattern)(?:=|\s)/u.test(
      normalized,
    )
  ) {
    return true;
  }
  return splitNormalizedCommandSegments(normalized).some(
    (segment) =>
      /(?:^|\s)-t(?:=|\s)/u.test(segment) &&
      segmentInvokesDirectTestRunner(segment),
  );
}

/** Options that control how pm test runs an item's linked test commands. */
export interface RunLinkedTestsOptions {
  /** Emit per-test progress on stderr. */
  progress?: boolean;
  /** Source roots mirrored into the sandbox the tests run in. */
  sourceRoots?: LinkedTestSandboxSourceRoots;
  /** Environment assignments (NAME=value) applied to each test process. */
  envSet?: string[];
  /** Environment variable names removed from each test process. */
  envClear?: string[];
  /** Mark the run as safe on a shared host, which relaxes host-isolation refusals. */
  sharedHostSafe?: boolean;
  /** Tracker context mode for the run (sandboxed or project). */
  pmContext?: string;
  /** Apply the run-level tracker context over each test's linked metadata. */
  overrideLinkedPmContext?: boolean;
  /** Fail a test whose linked context disagrees with the run context. */
  failOnContextMismatch?: boolean;
  /** Fail when a linked test command ran zero tests. */
  failOnEmptyTestRun?: boolean;
  /** Require tests that touch pm data to declare assertions. */
  requireAssertionsForPm?: boolean;
  /** Check each linked test's context without running it. */
  checkContext?: boolean;
  /** Choose the tracker context from each test's linked metadata. */
  autoPmContext?: boolean;
  /** Source-workspace visibility and working-directory mode. */
  workspaceContext?: string;
  /** Apply the run-level workspace mode over each test's linked metadata. */
  overrideLinkedWorkspaceContext?: boolean;
  /** Tracker storage root whose items own the linked tests. */
  pmRoot?: string;
  /** Explicitly permit untrusted commands when project policy also permits them. */
  allowUntrustedLinkedTests?: boolean;
  /** Whether project policy permits untrusted linked test commands at all. */
  untrustedLinkedTestsPolicyEnabled?: boolean;
}

/* c8 ignore start -- linked-test orchestration branch matrix is covered by end-to-end command integration runs */

interface LinkedTestSandboxLayout {
  root: string;
  schemaProjectPmPath: string;
  schemaGlobalPmPath: string;
  trackerProjectPmPath: string;
  trackerGlobalPmPath: string;
  workspaceSnapshotRoot: string;
  workspaceIsolatedRoot: string;
}

interface LinkedTestSandboxCounts {
  sourceProjectItemCount: number;
  sourceGlobalItemCount: number;
  schemaProjectItemCount: number;
  schemaGlobalItemCount: number;
  trackerProjectItemCount: number;
  trackerGlobalItemCount: number;
}

interface LinkedTestCommandContext {
  linkedOverridePmContextMode: LinkedTestPmContextMode | undefined;
  executionContext: NonNullable<TestRunResult["execution_context"]>;
}

function createLinkedTestSandboxLayout(
  sandboxRoot: string,
): LinkedTestSandboxLayout {
  return {
    root: sandboxRoot,
    schemaProjectPmPath: path.join(
      sandboxRoot,
      "schema",
      "project",
      ".agents",
      "pm",
    ),
    schemaGlobalPmPath: path.join(sandboxRoot, "schema", "global"),
    trackerProjectPmPath: path.join(
      sandboxRoot,
      "tracker",
      "project",
      ".agents",
      "pm",
    ),
    trackerGlobalPmPath: path.join(sandboxRoot, "tracker", "global"),
    workspaceSnapshotRoot: path.join(sandboxRoot, "workspace", "project"),
    workspaceIsolatedRoot: path.join(sandboxRoot, "workspace", "isolated"),
  };
}

function linkedTestsRequireWorkspaceSnapshot(
  tests: LinkedTest[],
  runLevelMode: LinkedTestWorkspaceContextMode,
  overrideLinkedMode: boolean,
): boolean {
  return tests.some(
    (linkedTest) =>
      resolveLinkedTestWorkspaceContextMode(
        linkedTest,
        runLevelMode,
        overrideLinkedMode,
      ) === "snapshot",
  );
}

async function bindSnapshotTracker(
  snapshotRoot: string,
  sandboxPmPath: string,
): Promise<void> {
  const agentsRoot = path.join(snapshotRoot, ".agents");
  const target = path.join(agentsRoot, "pm");
  await mkdir(agentsRoot, { recursive: true });
  await rm(target, { recursive: true, force: true });
  await symlink(
    sandboxPmPath,
    target,
    process.platform === "win32" ? "junction" : "dir",
  );
}

async function initializeLinkedTestSandboxes(
  layout: LinkedTestSandboxLayout,
  initialize: (
    ...args: Parameters<typeof runInit>
  ) => Promise<unknown> = runInit,
  includeTrackerData = true,
): Promise<void> {
  const initOptions = { defaults: true, agentGuidance: "skip" } as const;
  await initialize(
    undefined,
    { path: layout.schemaProjectPmPath },
    initOptions,
  );
  await initialize(undefined, { path: layout.schemaGlobalPmPath }, initOptions);
  if (!includeTrackerData) {
    return;
  }
  await initialize(
    undefined,
    { path: layout.trackerProjectPmPath },
    initOptions,
  );
  await initialize(
    undefined,
    { path: layout.trackerGlobalPmPath },
    initOptions,
  );
}

async function seedLinkedTestSandboxesFromSource(
  layout: LinkedTestSandboxLayout,
  sourceRoots: LinkedTestSandboxSourceRoots | undefined,
  includeTrackerData: boolean,
): Promise<void> {
  if (!sourceRoots) {
    return;
  }
  await seedLinkedTestSandbox(
    layout.schemaProjectPmPath,
    layout.schemaGlobalPmPath,
    sourceRoots,
    true,
  );
  if (!includeTrackerData) {
    return;
  }
  await seedLinkedTestSandbox(
    layout.trackerProjectPmPath,
    layout.trackerGlobalPmPath,
    sourceRoots,
  );
  await seedLinkedTestTrackerData(
    sourceRoots.projectPmRoot,
    layout.trackerProjectPmPath,
  );
  await seedLinkedTestTrackerData(
    sourceRoots.globalPmRoot,
    layout.trackerGlobalPmPath,
  );
  await seedMissingLinkedTestSettingsHistory(
    sourceRoots.projectPmRoot,
    layout.trackerProjectPmPath,
  );
  await seedMissingLinkedTestSettingsHistory(
    sourceRoots.globalPmRoot,
    layout.trackerGlobalPmPath,
  );
}

function linkedTestsRequireTrackerData(
  tests: LinkedTest[],
  runLevelPmContextMode: LinkedTestPmContextMode,
  options: RunLinkedTestsOptions | undefined,
): boolean {
  return tests.some((linkedTest) => {
    const command = linkedTest.command ?? "";
    const isPmTrackerReadCommand =
      command.length > 0 && commandInvokesPmTrackerReadCommand(command);
    const requestedPmContextMode =
      options?.autoPmContext === true && isPmTrackerReadCommand
        ? "auto"
        : resolveLinkedTestRequestedContextMode(
            linkedTest,
            runLevelPmContextMode,
            options?.overrideLinkedPmContext === true,
          );
    return (
      resolveLinkedTestEffectiveContextMode(
        requestedPmContextMode,
        isPmTrackerReadCommand,
      ) === "tracker"
    );
  });
}

async function countLinkedTestSandboxItems(
  layout: LinkedTestSandboxLayout,
  sourceRoots: LinkedTestSandboxSourceRoots | undefined,
): Promise<LinkedTestSandboxCounts> {
  return {
    sourceProjectItemCount: sourceRoots
      ? await countLinkedTestItemFiles(sourceRoots.projectPmRoot)
      : 0,
    sourceGlobalItemCount: sourceRoots
      ? await countLinkedTestItemFiles(sourceRoots.globalPmRoot)
      : 0,
    schemaProjectItemCount: await countLinkedTestItemFiles(
      layout.schemaProjectPmPath,
    ),
    schemaGlobalItemCount: await countLinkedTestItemFiles(
      layout.schemaGlobalPmPath,
    ),
    trackerProjectItemCount: await countLinkedTestItemFiles(
      layout.trackerProjectPmPath,
    ),
    trackerGlobalItemCount: await countLinkedTestItemFiles(
      layout.trackerGlobalPmPath,
    ),
  };
}

function buildLinkedTestExecutionContext(params: {
  layout: LinkedTestSandboxLayout;
  counts: LinkedTestSandboxCounts;
  sourceRoots: LinkedTestSandboxSourceRoots | undefined;
  isPmCommand: boolean;
  isPmTrackerReadCommand: boolean;
  requestedPmContextMode: LinkedTestPmContextMode;
  effectivePmContextMode: ResolvedLinkedTestPmContextMode;
  autoPmContextApplied: boolean;
  requestedWorkspaceContextMode: LinkedTestWorkspaceContextMode;
  workspaceContextMode: LinkedTestWorkspaceContextMode;
  sourceWorkspaceRoot: string;
  trust: LinkedTestTrustDecision;
}): NonNullable<TestRunResult["execution_context"]> {
  const trackerMode = params.effectivePmContextMode === "tracker";
  const selectedSandboxProjectPmPath = trackerMode
    ? params.layout.trackerProjectPmPath
    : params.layout.schemaProjectPmPath;
  const selectedSandboxGlobalPmPath = trackerMode
    ? params.layout.trackerGlobalPmPath
    : params.layout.schemaGlobalPmPath;
  const selectedSandboxProjectItemCount = trackerMode
    ? params.counts.trackerProjectItemCount
    : params.counts.schemaProjectItemCount;
  const selectedSandboxGlobalItemCount = trackerMode
    ? params.counts.trackerGlobalItemCount
    : params.counts.schemaGlobalItemCount;
  const workingDirectory =
    params.workspaceContextMode === "snapshot"
      ? params.layout.workspaceSnapshotRoot
      : params.workspaceContextMode === "isolated"
        ? params.layout.workspaceIsolatedRoot
        : params.sourceWorkspaceRoot;
  const exposedSourceWorkspaceRoot =
    params.workspaceContextMode === "isolated" ? "" : workingDirectory;
  return {
    requested_pm_context_mode: params.requestedPmContextMode,
    pm_context_mode: params.effectivePmContextMode,
    auto_pm_context_applied: params.autoPmContextApplied,
    is_pm_command: params.isPmCommand,
    is_pm_tracker_read_command: params.isPmTrackerReadCommand,
    source_project_pm_path: params.sourceRoots?.projectPmRoot ?? "",
    sandbox_project_pm_path: selectedSandboxProjectPmPath,
    source_global_pm_path: params.sourceRoots?.globalPmRoot ?? "",
    sandbox_global_pm_path: selectedSandboxGlobalPmPath,
    source_project_item_count: params.counts.sourceProjectItemCount,
    sandbox_project_item_count: selectedSandboxProjectItemCount,
    source_global_item_count: params.counts.sourceGlobalItemCount,
    sandbox_global_item_count: selectedSandboxGlobalItemCount,
    mismatch_detected:
      params.isPmCommand &&
      (params.counts.sourceProjectItemCount !==
        selectedSandboxProjectItemCount ||
        params.counts.sourceGlobalItemCount !== selectedSandboxGlobalItemCount),
    project_extensions_seeded: Boolean(params.sourceRoots),
    global_extensions_seeded: Boolean(params.sourceRoots),
    requested_workspace_context_mode: params.requestedWorkspaceContextMode,
    workspace_context_mode: params.workspaceContextMode,
    working_directory: workingDirectory,
    source_workspace_root: exposedSourceWorkspaceRoot,
    trust: params.trust,
  };
}

async function resolveLinkedTestCommandContext(params: {
  linkedTest: LinkedTest;
  layout: LinkedTestSandboxLayout;
  counts: LinkedTestSandboxCounts;
  sourceRoots: LinkedTestSandboxSourceRoots | undefined;
  runLevelPmContextMode: LinkedTestPmContextMode;
  options: RunLinkedTestsOptions | undefined;
  requestedWorkspaceContextMode: LinkedTestWorkspaceContextMode;
  workspaceContextMode: LinkedTestWorkspaceContextMode;
  currentSourceRef: string | undefined;
  sourceWorkspaceRoot: string;
}): Promise<LinkedTestCommandContext> {
  const linkedOverridePmContextMode =
    typeof params.linkedTest.pm_context_mode === "string" &&
    params.linkedTest.pm_context_mode.trim().length > 0
      ? parsePmContextMode(params.linkedTest.pm_context_mode)
      : undefined;
  const command =
    typeof params.linkedTest.command === "string" &&
    params.linkedTest.command.length > 0
      ? params.linkedTest.command
      : undefined;
  const isPmCommand = command ? commandInvokesPmCli(command) : false;
  const isPmTrackerReadCommand =
    isPmCommand && command
      ? commandInvokesPmTrackerReadCommand(command)
      : false;
  const autoPmContextApplied =
    params.options?.autoPmContext === true && isPmTrackerReadCommand;
  const requestedPmContextMode = autoPmContextApplied
    ? "auto"
    : resolveLinkedTestRequestedContextMode(
        params.linkedTest,
        params.runLevelPmContextMode,
        params.options?.overrideLinkedPmContext === true,
      );
  const effectivePmContextMode = resolveLinkedTestEffectiveContextMode(
    requestedPmContextMode,
    isPmTrackerReadCommand,
  );
  const selectedSandboxProjectPmPath =
    effectivePmContextMode === "tracker"
      ? params.layout.trackerProjectPmPath
      : params.layout.schemaProjectPmPath;
  if (params.workspaceContextMode === "snapshot") {
    await bindSnapshotTracker(
      params.layout.workspaceSnapshotRoot,
      selectedSandboxProjectPmPath,
    );
  }
  const trust = params.options?.pmRoot
    ? await resolveLinkedTestTrust(
        params.options.pmRoot,
        params.linkedTest,
        params.currentSourceRef,
      )
    : await resolveLinkedTestTrust(
        params.layout.root,
        params.linkedTest,
        params.currentSourceRef,
      );
  return {
    linkedOverridePmContextMode,
    executionContext: buildLinkedTestExecutionContext({
      layout: params.layout,
      counts: params.counts,
      sourceRoots: params.sourceRoots,
      isPmCommand,
      isPmTrackerReadCommand,
      requestedPmContextMode,
      effectivePmContextMode,
      autoPmContextApplied,
      requestedWorkspaceContextMode: params.requestedWorkspaceContextMode,
      workspaceContextMode: params.workspaceContextMode,
      sourceWorkspaceRoot: params.sourceWorkspaceRoot,
      trust,
    }),
  };
}

function buildLinkedTestSkippedResult(
  linkedTest: LinkedTest,
  executionContext: NonNullable<TestRunResult["execution_context"]>,
  error: string,
): TestRunResult {
  return {
    command: linkedTest.command,
    path: linkedTest.path,
    status: "skipped",
    execution_context: executionContext,
    error,
  };
}

function buildLinkedTestAssertionFailureResult(
  linkedTest: LinkedTest,
  executionContext: NonNullable<TestRunResult["execution_context"]>,
  error: string,
  output?: Pick<LinkedTestExecutionResult, "stdout" | "stderr">,
): TestRunResult {
  return {
    command: linkedTest.command,
    path: linkedTest.path,
    status: "failed",
    exit_code: 1,
    failure_category: "assertion_failure",
    execution_context: executionContext,
    ...(output ? { stdout: output.stdout, stderr: output.stderr } : {}),
    error,
  };
}

function buildLinkedTestTrustRefusalResult(
  linkedTest: LinkedTest,
  executionContext: NonNullable<TestRunResult["execution_context"]>,
  error: string,
): TestRunResult {
  return {
    command: linkedTest.command,
    path: linkedTest.path,
    status: "failed",
    exit_code: 1,
    failure_category: "trust_refusal",
    execution_context: executionContext,
    error,
  };
}

/** Build the fail-closed result for a command this clone has not trusted. */
function resolveLinkedTestTrustPreflightResult(params: {
  linkedTest: LinkedTest;
  executionContext: NonNullable<TestRunResult["execution_context"]>;
  options: RunLinkedTestsOptions | undefined;
}): TestRunResult | null {
  if (params.executionContext.trust.trusted) return null;
  const overrideRequested = params.options?.allowUntrustedLinkedTests === true;
  const policyEnabled =
    params.options?.untrustedLinkedTestsPolicyEnabled === true;
  if (overrideRequested && policyEnabled) return null;
  const recovery = policyEnabled
    ? "Retry with --allow-untrusted-linked-tests for this invocation, or acknowledge the current commands with --acknowledge-linked-tests."
    : "Set testing.allow_untrusted_linked_tests=true, then retry with --allow-untrusted-linked-tests; alternatively acknowledge the current commands with --acknowledge-linked-tests.";
  return buildLinkedTestTrustRefusalResult(
    params.linkedTest,
    params.executionContext,
    `Linked test command is not trusted by this clone (source_ref=${params.executionContext.trust.source_ref ?? "unknown"}, current_ref=${params.executionContext.trust.current_source_ref ?? "unknown"}). ${recovery}`,
  );
}

/** Resolve missing-command and runtime-safety skips before policy checks. */
function resolveLinkedTestSafetyPreflightResult(params: {
  linkedTest: LinkedTest;
  executionContext: NonNullable<TestRunResult["execution_context"]>;
}): TestRunResult | null {
  if (!params.linkedTest.command) {
    return buildLinkedTestSkippedResult(
      params.linkedTest,
      params.executionContext,
      "No command configured for this linked test.",
    );
  }
  const runtimeSafetySkipReason = getRuntimeSafetySkipReason(
    params.linkedTest.command,
  );
  return runtimeSafetySkipReason
    ? buildLinkedTestSkippedResult(
        params.linkedTest,
        params.executionContext,
        runtimeSafetySkipReason,
      )
    : null;
}

/** Refuse unbound PM context when a linked command could reach the source tracker. */
function resolveUnboundPmContextFailure(params: {
  linkedTest: LinkedTest;
  executionContext: NonNullable<TestRunResult["execution_context"]>;
}): TestRunResult | null {
  if (params.executionContext.pm_context_mode !== "none") return null;
  if (params.executionContext.workspace_context_mode === "source") {
    return buildLinkedTestConfigurationRefusalResult(
      params.linkedTest,
      params.executionContext,
      "pm_context_mode=none requires workspace_context_mode=isolated or snapshot so implicit tracker discovery cannot reach the source workspace.",
    );
  }
  if (params.executionContext.is_pm_command) {
    return buildLinkedTestConfigurationRefusalResult(
      params.linkedTest,
      params.executionContext,
      "pm_context_mode=none is for self-isolating SDK tests; direct PM commands require schema, tracker, or auto context.",
    );
  }
  return null;
}

/** Report an execution configuration refusal without inventing a child-process exit. */
function buildLinkedTestConfigurationRefusalResult(
  linkedTest: LinkedTest,
  executionContext: NonNullable<TestRunResult["execution_context"]>,
  error: string,
): TestRunResult {
  return { command: linkedTest.command, path: linkedTest.path, status: "refused", exit_code: null,
    failure_category: "config_refusal", execution_context: executionContext, error };
}

/** Explain a seeded-tracker mismatch before a linked PM command runs. */
function resolvePmContextMismatchFailure(params: {
  linkedTest: LinkedTest;
  executionContext: NonNullable<TestRunResult["execution_context"]>;
  runLevelPmContextMode: LinkedTestPmContextMode;
  linkedOverridePmContextMode: LinkedTestPmContextMode | undefined;
  options: RunLinkedTestsOptions | undefined;
}): TestRunResult | null {
  const failOnMismatchByDefault =
    params.executionContext.pm_context_mode === "schema" &&
    params.executionContext.is_pm_tracker_read_command &&
    params.executionContext.mismatch_detected;
  const failOnMismatchByFlag =
    params.options?.failOnContextMismatch === true &&
    params.executionContext.is_pm_command &&
    params.executionContext.mismatch_detected;
  if (!failOnMismatchByDefault && !failOnMismatchByFlag) return null;
  const mismatchHint = buildPmContextMismatchHint({
    executionContext: params.executionContext,
    runLevelPmContextMode: params.runLevelPmContextMode,
    linkedOverridePmContextMode: params.linkedOverridePmContextMode,
  });
  const mismatchPrefix =
    params.options?.checkContext === true
      ? "Linked test preflight PM context mismatch detected"
      : "Linked test PM context mismatch detected";
  return buildLinkedTestConfigurationRefusalResult(
    params.linkedTest,
    params.executionContext,
    `${mismatchPrefix} (source_project_items=${params.executionContext.source_project_item_count}, ` +
      `sandbox_project_items=${params.executionContext.sandbox_project_item_count}).${mismatchHint}`,
  );
}

/** Stop before execution on the first safety, trust, context or required-assertion admission failure. */
function resolveLinkedTestPreflightResult(params: {
  linkedTest: LinkedTest;
  executionContext: NonNullable<TestRunResult["execution_context"]>;
  runLevelPmContextMode: LinkedTestPmContextMode;
  linkedOverridePmContextMode: LinkedTestPmContextMode | undefined;
  options: RunLinkedTestsOptions | undefined;
}): TestRunResult | null {
  const safetyFailure = resolveLinkedTestSafetyPreflightResult(params);
  if (safetyFailure) return safetyFailure;
  const trustFailure = resolveLinkedTestTrustPreflightResult(params);
  if (trustFailure) return trustFailure;
  const unboundContextFailure = resolveUnboundPmContextFailure(params);
  if (unboundContextFailure) return unboundContextFailure;
  const mismatchFailure = resolvePmContextMismatchFailure(params);
  if (mismatchFailure) return mismatchFailure;
  if (
    params.options?.requireAssertionsForPm === true &&
    params.executionContext.is_pm_command &&
    !hasLinkedTestAssertions(params.linkedTest)
  ) {
    return buildLinkedTestConfigurationRefusalResult(
      params.linkedTest,
      params.executionContext,
      "Linked PM command requires assertions when --require-assertions-for-pm is enabled.",
    );
  }
  return null;
}

function buildLinkedTestExecutionEnv(params: {
  runtimeDirectives: LinkedTestRuntimeDirectives;
  linkedTest: LinkedTest;
  executionContext: NonNullable<TestRunResult["execution_context"]>;
}): NodeJS.ProcessEnv {
  const effectiveDirectives = resolveEffectiveLinkedTestDirectives(
    params.runtimeDirectives,
    params.linkedTest,
  );
  const executionEnv: NodeJS.ProcessEnv = {
    ...process.env,
    SENTRY_ENVIRONMENT: "test",
  };
  applyEnvDirectiveStage(executionEnv, params.runtimeDirectives);
  applyEnvDirectiveStage(executionEnv, {
    env_set: params.linkedTest.env_set ?? {},
    env_clear: params.linkedTest.env_clear ?? [],
  });
  if (effectiveDirectives.shared_host_safe) {
    applySharedHostSafeDefaults(executionEnv);
  }
  executionEnv.FORCE_COLOR = "0";
  if (params.executionContext.pm_context_mode === "none") {
    delete executionEnv.PM_PATH;
  } else {
    executionEnv.PM_PATH = params.executionContext.sandbox_project_pm_path;
  }
  executionEnv.PM_GLOBAL_PATH = params.executionContext.sandbox_global_pm_path;
  if (params.executionContext.workspace_context_mode !== "source") {
    delete executionEnv.PM_BUILD_CONSUMER_LEASE;
    delete executionEnv.PM_BUILD_CONSUMER_LEASE_ROOT;
  }
  if (params.executionContext.workspace_context_mode === "isolated") {
    delete executionEnv.PM_SOURCE_WORKSPACE_ROOT;
    delete executionEnv.PM_SOURCE_PM_PATH;
    delete executionEnv[SOURCE_CONTEXT_ACCESS_ENV];
  } else {
    executionEnv.PM_SOURCE_WORKSPACE_ROOT =
      params.executionContext.source_workspace_root;
    executionEnv.PM_SOURCE_PM_PATH =
      params.executionContext.workspace_context_mode === "snapshot"
        ? params.executionContext.sandbox_project_pm_path
        : params.executionContext.source_project_pm_path;
    executionEnv[SOURCE_CONTEXT_ACCESS_ENV] = "read_only";
  }
  return executionEnv;
}

function buildLinkedTestPassedResult(
  linkedTest: LinkedTest,
  executionContext: NonNullable<TestRunResult["execution_context"]>,
  execution: LinkedTestExecutionResult,
  receipt: TestRunResult["execution_receipt"],
): TestRunResult {
  return {
    command: linkedTest.command,
    path: linkedTest.path,
    status: "passed",
    exit_code: 0,
    execution_context: executionContext,
    stdout: execution.stdout,
    stderr: execution.stderr,
    ...(receipt ? { execution_receipt: receipt } : {}),
  };
}

function buildLinkedTestEmptyRunResult(params: {
  linkedTest: LinkedTest;
  executionContext: NonNullable<TestRunResult["execution_context"]>;
  execution: LinkedTestExecutionResult;
  emptyRunSignal: { code: string };
}): TestRunResult {
  return {
    command: params.linkedTest.command,
    path: params.linkedTest.path,
    status: "failed",
    exit_code: 1,
    failure_category: "empty_run",
    execution_context: params.executionContext,
    stdout: params.execution.stdout,
    stderr: params.execution.stderr,
    error:
      `Linked test reported an empty test run (${params.emptyRunSignal.code}). ` +
      "Update the test selection so at least one test executes; unfiltered commands may opt out by omitting --fail-on-empty-test-run.",
  };
}

function buildLinkedTestCommandFailureResult(params: {
  linkedTest: LinkedTest;
  executionContext: NonNullable<TestRunResult["execution_context"]>;
  execution: LinkedTestExecutionResult;
  timeoutMs: number;
}): TestRunResult {
  return {
    command: params.linkedTest.command,
    path: params.linkedTest.path,
    status: "failed",
    exit_code: resolveLinkedTestFailureExitCode(params.execution),
    failure_category: classifyLinkedTestFailure(params.execution),
    execution_context: params.executionContext,
    stdout: params.execution.stdout,
    stderr: params.execution.stderr,
    error: formatLinkedTestExecutionError(params.execution, params.timeoutMs),
  };
}

/** The receipt of a name-filtered run with the number of tests that ran, and whether the filter selected none. */
function countNameFilteredReceipt(
  receipt: LinkedTestExecutionReceipt | undefined,
  { linkedTest, execution }: { linkedTest: LinkedTest; execution: LinkedTestExecutionResult },
): { receipt: LinkedTestExecutionReceipt | undefined; isEmpty: boolean } {
  const count = receipt && countNameFilteredNodeTests(String(linkedTest.command), `${execution.stdout}\n${execution.stderr}`);
  return receipt && count ? { receipt: { ...receipt, executed_tests: count.executed }, isEmpty: count.selected === 0 } : { receipt, isEmpty: false };
}

function buildLinkedTestPassedExecutionResult(params: {
  linkedTest: LinkedTest;
  executionContext: NonNullable<TestRunResult["execution_context"]>;
  execution: LinkedTestExecutionResult;
  options: RunLinkedTestsOptions | undefined;
}): TestRunResult {
  const receipt = findLinkedTestExecutionReceipt(
    params.execution.stdout,
    params.execution.stderr,
  );
  // A setup entry builds rather than tests, so a name filter in it implies no execution receipt (GH-1671).
  const nameFiltered = params.linkedTest.phase !== "setup" && commandUsesTestNameFilter(params.linkedTest.command ?? "");
  if (params.options?.failOnEmptyTestRun === true || nameFiltered) {
    const emptyRunSignal = detectEmptyLinkedTestRun(
      params.execution.stdout,
      params.execution.stderr,
    );
    if (emptyRunSignal) {
      return buildLinkedTestEmptyRunResult({ ...params, emptyRunSignal });
    }
    if (nameFiltered && !receipt) {
      return buildLinkedTestEmptyRunResult({
        ...params,
        emptyRunSignal: { code: "missing_positive_execution_receipt" },
      });
    }
  }
  const counted = nameFiltered ? countNameFilteredReceipt(receipt, params) : { receipt, isEmpty: false };
  if (counted.isEmpty) {
    return { ...buildLinkedTestEmptyRunResult({ ...params, emptyRunSignal: { code: "name_filter_matched_no_test" } }), execution_receipt: counted.receipt };
  }
  const assertionFailures = evaluateLinkedTestAssertions(
    params.linkedTest,
    params.execution.stdout,
    params.execution.stderr,
  );
  if (assertionFailures.length > 0) {
    return buildLinkedTestAssertionFailureResult(
      params.linkedTest,
      params.executionContext,
      `Linked test assertion(s) failed: ${assertionFailures.join("; ")}`,
      params.execution,
    );
  }
  return buildLinkedTestPassedResult(
    params.linkedTest,
    params.executionContext,
    params.execution,
    counted.receipt,
  );
}

async function runSingleLinkedTest(params: {
  linkedTest: LinkedTest;
  index: number;
  total: number;
  defaultTimeoutSeconds: number | undefined;
  runtimeDirectives: LinkedTestRuntimeDirectives;
  progressMode: LinkedTestProgressMode;
  executionContext: NonNullable<TestRunResult["execution_context"]>;
  options: RunLinkedTestsOptions | undefined;
}): Promise<TestRunResult> {
  const command = params.linkedTest.command ?? "";
  const timeoutMs =
    (params.linkedTest.timeout_seconds ?? params.defaultTimeoutSeconds ?? 120) *
    1000;
  const execution = await runLinkedTestCommand(
    command,
    timeoutMs,
    buildLinkedTestExecutionEnv(params),
    {
      index: params.index + 1,
      total: params.total,
      timeoutMs,
      command,
    },
    params.progressMode,
    params.executionContext.working_directory,
  );
  const passed =
    execution.exitCode === 0 &&
    !execution.timedOut &&
    !execution.maxBufferExceeded;
  return passed
    ? buildLinkedTestPassedExecutionResult({ ...params, execution })
    : buildLinkedTestCommandFailureResult({ ...params, execution, timeoutMs });
}

/** Run linked tests in one shared sandbox, setup entries first (GH-1671); results are returned in run order. */
export async function runLinkedTests(
  tests: LinkedTest[],
  defaultTimeoutSeconds: number | undefined,
  options?: RunLinkedTestsOptions,
): Promise<TestRunResult[]> {
  const ordered = orderLinkedTestsSetupFirst(tests);
  for (const test of ordered) assertLinkedTestCommand(test.command);
  const results: TestRunResult[] = [];
  const sandboxRoot = await mkdtemp(path.join(tmpdir(), "pm-linked-test-"));
  const layout = createLinkedTestSandboxLayout(sandboxRoot);
  const runLevelPmContextMode = parsePmContextMode(options?.pmContext);
  const runLevelWorkspaceContextMode = parseWorkspaceContextMode(
    options?.workspaceContext,
  );
  const progressMode: LinkedTestProgressMode =
    options?.progress === true ? "always" : "auto";
  const runtimeDirectives = resolveRuntimeDirectives(
    options?.envSet,
    options?.envClear,
    options?.sharedHostSafe,
  );
  const sourceRoots = options?.sourceRoots;
  const sourceWorkspaceRoot = resolveLinkedTestSourceWorkspaceRoot();
  const includeTrackerData = linkedTestsRequireTrackerData(
    ordered,
    runLevelPmContextMode,
    options,
  );
  const includeWorkspaceSnapshot = linkedTestsRequireWorkspaceSnapshot(
    ordered,
    runLevelWorkspaceContextMode,
    options?.overrideLinkedWorkspaceContext === true,
  );
  const currentSourceRef =
    await resolveLinkedTestSourceRef(sourceWorkspaceRoot);

  try {
    await initializeLinkedTestSandboxes(layout, runInit, includeTrackerData);
    await mkdir(layout.workspaceIsolatedRoot, { recursive: true });
    await seedLinkedTestSandboxesFromSource(
      layout,
      sourceRoots,
      includeTrackerData,
    );
    if (includeWorkspaceSnapshot) {
      await seedLinkedTestWorkspaceSnapshot(
        sourceWorkspaceRoot,
        layout.workspaceSnapshotRoot,
        sourceRoots?.projectPmRoot,
        includeTrackerData,
      );
    }
    const counts = await countLinkedTestSandboxItems(layout, sourceRoots);
    const setupGate = createLinkedTestSetupGate();
    const resolveWorkspaceMode = (linkedTest: LinkedTest) => resolveLinkedTestWorkspaceContextMode(linkedTest, runLevelWorkspaceContextMode, options?.overrideLinkedWorkspaceContext === true);
    const regularWorkspaceModes = new Set(ordered.filter((test) => !isLinkedTestSetup(test)).map(resolveWorkspaceMode));
    const runEntry = async (linkedTest: LinkedTest, index: number): Promise<TestRunResult> => {
      const entryOptions = setupGate.options(linkedTest, options);
      const workspaceContextMode = resolveWorkspaceMode(linkedTest);
      const workspaceRefusal = resolveSetupWorkspaceRefusal(linkedTest, workspaceContextMode, regularWorkspaceModes);
      if (workspaceRefusal) return workspaceRefusal;
      const commandContext = await resolveLinkedTestCommandContext({
        linkedTest,
        layout,
        counts,
        sourceRoots,
        runLevelPmContextMode,
        options,
        requestedWorkspaceContextMode: runLevelWorkspaceContextMode,
        workspaceContextMode,
        currentSourceRef,
        sourceWorkspaceRoot,
      });
      const preflightResult = resolveLinkedTestPreflightResult({
        linkedTest,
        executionContext: commandContext.executionContext,
        runLevelPmContextMode,
        linkedOverridePmContextMode: commandContext.linkedOverridePmContextMode,
        options: entryOptions,
      });
      return preflightResult ?? await runSingleLinkedTest({
        linkedTest,
        index,
        total: ordered.length,
        defaultTimeoutSeconds,
        runtimeDirectives,
        progressMode,
        executionContext: commandContext.executionContext,
        options: entryOptions,
      });
    };
    for (let index = 0; index < ordered.length; index += 1) {
      const linkedTest = ordered[index];
      // An entry after a setup entry that did not pass is skipped without executing (GH-1671).
      results.push(setupGate.blocked(linkedTest) ?? setupGate.record(linkedTest, await runEntry(linkedTest, index)));
    }
  } finally {
    await rm(layout.root, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  }
  return results;
}

interface ResolvedTestItem {
  itemId: string;
  tests: LinkedTest[];
  testRuns: ItemTestRunSummary[];
  changed: boolean;
  removed: number;
  /** Present when the invocation mutated linked tests: the entries it added or rewrote. */
  written?: LinkedTest[];
  /** Stored linked tests the write removed, counted against the persisted lists before and after it. */
  storedRemoved?: number;
}

/** Stored linked tests with no same-identity entry left after a write (pm-gh1700), so an addition removed in the same call counts nothing. */
function countRemovedStoredTests(before: readonly LinkedTest[], after: readonly LinkedTest[]): number {
  const remaining = [...after];
  return before.filter((entry) => {
    const index = remaining.findIndex((candidate) => linkedTestsHaveSameIdentity(candidate, entry));
    if (index >= 0) remaining.splice(index, 1);
    return index < 0;
  }).length;
}

interface ResolvedTestRunOptions {
  defaultTimeoutSeconds: number | undefined;
  pmContextMode: LinkedTestPmContextMode;
  runSelection: LinkedTestRunSelection | undefined;
  testsToRun: LinkedTest[];
}

async function readLinkedTestItem(params: {
  id: string;
  pmRoot: string;
  settings: Awaited<ReturnType<typeof readSettings>>;
  typeToFolder: Record<string, string>;
}): Promise<ResolvedTestItem> {
  const { id, pmRoot, settings, typeToFolder } = params;
  const located = await locateItem(
    pmRoot,
    id,
    settings.id_prefix,
    settings.item_format,
    typeToFolder,
  );
  if (!located) {
    throw new PmCliError(`Item ${id} not found`, EXIT_CODE.NOT_FOUND);
  }
  const loaded = await readLocatedItem(located, { schema: settings.schema });
  return {
    itemId: located.id,
    tests: loaded.document.metadata.tests ?? [],
    testRuns: loaded.document.metadata.test_runs ?? [],
    changed: false,
    removed: 0,
  };
}

function appendMissingLinkedTests(
  current: LinkedTest[],
  additions: LinkedTest[],
): LinkedTest[] {
  const next = [...current];
  for (const addition of additions) {
    if (!next.some((entry) => linkedTestsHaveSameIdentity(entry, addition))) {
      next.push(addition);
    }
  }
  return next;
}

function removeLinkedTestsBySelector(
  current: LinkedTest[],
  removals: LinkedTestRemovalSelector[],
  removeIndexes: number[],
): { tests: LinkedTest[]; removed: number } {
  if (removals.length === 0 && removeIndexes.length === 0) {
    return { tests: current, removed: 0 };
  }
  const indexSet = new Set(removeIndexes);
  const tests = current.filter((entry, index) => {
    if (indexSet.has(index + 1)) return false;
    return !removals.some((selector) => {
      if (selector.kind === "command") return entry.command === selector.value;
      if (selector.kind === "path") return entry.path === selector.value;
      return entry.command === selector.value || entry.path === selector.value;
    });
  });
  return { tests, removed: current.length - tests.length };
}

function applyLinkedTestMutations(
  previous: LinkedTest[],
  adds: LinkedTest[],
  removes: LinkedTestRemovalSelector[],
  removeIndexes: number[],
): { tests: LinkedTest[]; removed: number } {
  return removeLinkedTestsBySelector(
    appendMissingLinkedTests(previous, adds),
    removes,
    removeIndexes,
  );
}

/** Identify directives that need an actual execution rather than registration alone. */
function hasTestRuntimeDirectiveFlags(options: TestCommandOptions): boolean {
  return [
    options.timeout !== undefined,
    options.progress === true,
    (options.envSet?.length ?? 0) > 0,
    (options.envClear?.length ?? 0) > 0,
    options.sharedHostSafe === true,
    options.pmContext !== undefined,
    options.overrideLinkedPmContext === true,
    options.failOnContextMismatch === true,
    options.failOnSkipped === true,
    options.failOnEmptyTestRun === true,
    options.requireAssertionsForPm === true,
    options.checkContext === true,
    options.fullOutput === true,
    options.autoPmContext === true,
    options.workspaceContext !== undefined,
    options.overrideLinkedWorkspaceContext === true,
    options.allowUntrustedLinkedTests === true,
  ].some(Boolean);
}

/** Reject run-only directives and keep trust acknowledgement separate from execution. */
function assertTestRunFlagUsage(options: TestCommandOptions): void {
  if (hasTestRuntimeDirectiveFlags(options) && options.run !== true) {
    throw new PmCliError(
      "--timeout, --progress, --env-set, --env-clear, --shared-host-safe, --pm-context, --override-linked-pm-context, --workspace-context, --override-linked-workspace-context, --allow-untrusted-linked-tests, --fail-on-context-mismatch, --fail-on-skipped, --fail-on-empty-test-run, --require-assertions-for-pm, --check-context, --full-output, and --auto-pm-context require --run",
      EXIT_CODE.USAGE,
    );
  }
  if (options.acknowledgeLinkedTests === true && options.run === true) {
    throw new PmCliError(
      "--acknowledge-linked-tests records trust without executing commands; run it separately before --run",
      EXIT_CODE.USAGE,
    );
  }
  const hasSelectorFlags =
    options.match !== undefined ||
    options.onlyIndex !== undefined ||
    options.onlyLast === true;
  if (hasSelectorFlags && options.run !== true) {
    throw new PmCliError(
      "--match, --only-index, and --only-last require --run",
      EXIT_CODE.USAGE,
    );
  }
}

/** Resolve links, admitting the effective selection under the writer lock before saving. */
async function resolveLinkedTestItem(params: {
  id: string;
  options: TestCommandOptions;
  pmRoot: string;
  settings: Awaited<ReturnType<typeof readSettings>>;
  typeToFolder: Record<string, string>;
  adds: LinkedTest[];
  removes: LinkedTestRemovalSelector[];
  removeIndexes: number[];
}): Promise<ResolvedTestItem> {
  const {
    id,
    options,
    pmRoot,
    settings,
    typeToFolder,
    adds,
    removes,
    removeIndexes,
  } = params;
  if (adds.length === 0 && removes.length === 0 && removeIndexes.length === 0) {
    return readLinkedTestItem({ id, pmRoot, settings, typeToFolder });
  }
  let removed = 0;
  let before: LinkedTest[] = [];
  const result = await mutateItem({
    pmRoot,
    settings,
    id,
    op: adds.length > 0 ? "tests_add" : "tests_remove",
    author: resolveAuthor(options.author, settings.author_default),
    message: options.message,
    force: options.force,
    skipNoop: true,
    mutate(document) {
      const previous = document.metadata.tests ?? [];
      const mutation = applyLinkedTestMutations(
        previous,
        adds,
        removes,
        removeIndexes,
      );
      admitLinkedTestRequest(() => resolveTestRunOptions(options, mutation.tests));
      removed = mutation.removed;
      if ((removes.length > 0 || removeIndexes.length > 0) && removed === 0) {
        throw new PmCliError(
          "No linked tests matched the requested removal selector",
          EXIT_CODE.NOT_FOUND,
          {
            code: "linked_test_remove_no_match",
            unmatched: [
              ...removes.map((entry) => `${entry.kind}=${entry.value}`),
              ...removeIndexes.map((index) => `index=${index}`),
            ],
            required:
              "List linked tests and retry with an exact command/path or a current 1-based --remove-index.",
            examples: [
              `pm test ${id} --list`,
              `pm test ${id} --remove-index 1`,
            ],
          },
        );
      }
      document.metadata.tests = mutation.tests;
      before = previous;
      return {
        changedFields: stableValueEquals(previous, mutation.tests)
          ? []
          : ["tests"],
      };
    },
  });
  const tests = result.item.tests ?? [];
  return {
    itemId: result.item.id,
    tests,
    testRuns: result.item.test_runs ?? [],
    changed: result.changedFields.length > 0,
    removed,
    // Diff the persisted lists before and after the write, so the receipt reports what storage saved.
    written: result.changedFields.length > 0 ? writtenLinkedEntries(before, tests) : [],
    storedRemoved: countRemovedStoredTests(before, tests),
  };
}

/** Parse all directives before checking usage and selecting the effective test list. */
function resolveTestRunOptions(
  options: TestCommandOptions,
  tests: LinkedTest[],
): ResolvedTestRunOptions {
  const pmContextMode = parsePmContextMode(options.pmContext);
  parseWorkspaceContextMode(options.workspaceContext);
  resolveRuntimeDirectives(options.envSet, options.envClear, options.sharedHostSafe);
  const selectorInput = {
    match: options.match,
    onlyIndex:
      options.onlyIndex === undefined
        ? undefined
        : parseOnlyIndexValue(options.onlyIndex),
    onlyLast: options.onlyLast,
  };
  const defaultTimeoutSeconds =
    options.timeout === undefined
      ? undefined
      : parseOptionalNumber(options.timeout, "--timeout");
  if (defaultTimeoutSeconds !== undefined && defaultTimeoutSeconds <= 0) {
    throw new PmCliError(
      `--timeout must be a positive number (got "${options.timeout}")`,
      EXIT_CODE.USAGE,
    );
  }
  assertTestRunFlagUsage(options);
  const runSelection = options.run === true ? withLinkedTestSetupEntries(resolveLinkedTestRunSelection(tests, selectorInput), tests) : undefined;
  if (runSelection) {
    for (const test of runSelection.selected) assertLinkedTestCommand(test.command);
  }
  return {
    defaultTimeoutSeconds,
    pmContextMode,
    runSelection,
    testsToRun: runSelection?.selected ?? tests,
  };
}

async function executeSelectedLinkedTests(params: {
  options: TestCommandOptions;
  runOptions: ResolvedTestRunOptions;
  pmRoot: string;
  untrustedLinkedTestsPolicyEnabled: boolean;
}): Promise<TestRunResult[]> {
  const { options, runOptions, pmRoot } = params;
  if (options.run !== true) {
    return [];
  }
  return await runLinkedTests(
    runOptions.testsToRun,
    runOptions.defaultTimeoutSeconds,
    {
      progress: options.progress,
      envSet: options.envSet,
      envClear: options.envClear,
      sharedHostSafe: options.sharedHostSafe,
      pmContext: runOptions.pmContextMode,
      overrideLinkedPmContext: options.overrideLinkedPmContext,
      failOnContextMismatch: options.failOnContextMismatch,
      failOnEmptyTestRun:
        options.failOnEmptyTestRun === true ||
        (options.measure?.length ?? 0) > 0,
      requireAssertionsForPm: options.requireAssertionsForPm,
      checkContext: options.checkContext,
      autoPmContext: options.autoPmContext,
      workspaceContext: options.workspaceContext,
      overrideLinkedWorkspaceContext: options.overrideLinkedWorkspaceContext,
      pmRoot,
      allowUntrustedLinkedTests: options.allowUntrustedLinkedTests,
      untrustedLinkedTestsPolicyEnabled:
        params.untrustedLinkedTestsPolicyEnabled,
      sourceRoots: {
        projectPmRoot: pmRoot,
        globalPmRoot: resolveGlobalPmRoot(process.cwd()),
      },
    },
  );
}

function buildTestWarnings(
  options: TestCommandOptions,
  runResults: TestRunResult[],
): string[] {
  const warnings: string[] = [];
  if (options.run === true && options.checkContext === true) {
    const preflight = summarizeContextPreflight(runResults);
    warnings.push(
      `context_preflight:checked_pm_commands=${preflight.checked_pm_commands};` +
        `tracker_read_commands=${preflight.tracker_read_commands};` +
        `mismatches=${preflight.mismatches};` +
        `auto_remediated=${preflight.auto_remediated}`,
    );
  }
  return warnings;
}

function buildTrackedTestRunSummary(params: {
  options: TestCommandOptions;
  /** Number of linked tests of the item when the run had all of them, so that no later reader takes a selection for a full run. */
  linkedTests: number | undefined;
  runStartedAt: string;
  runResults: TestRunResult[];
  failOnSkippedTriggered: boolean;
}): ItemTestRunSummary {
  const summary = summarizeRunResultStatuses(params.runResults);
  const parsedAttempt = Number.parseInt(
    process.env.PM_BACKGROUND_TEST_RUN_ATTEMPT?.trim() ?? "",
    10,
  );
  const resumedFrom = process.env.PM_BACKGROUND_TEST_RUN_RESUMED_FROM?.trim();
  const recordedAt = nowIso();
  const measurements = parseTestRunMeasurements(
    params.options.measure,
    recordedAt,
  );
  return {
    run_id: resolveTrackedRunId("test"),
    kind: "test",
    status:
      summary.failed > 0 || params.failOnSkippedTriggered ? "failed" : "passed",
    started_at: params.runStartedAt,
    finished_at: recordedAt,
    recorded_at: recordedAt,
    attempt:
      Number.isFinite(parsedAttempt) && parsedAttempt >= 1
        ? parsedAttempt
        : undefined,
    resumed_from:
      resumedFrom && resumedFrom.length > 0 ? resumedFrom : undefined,
    passed: summary.passed,
    failed: summary.failed,
    skipped: summary.skipped,
    linked_tests: params.linkedTests,
    fail_on_skipped_triggered: params.failOnSkippedTriggered ? true : undefined,
    measurements: measurements.length > 0 ? measurements : undefined,
    executions: recordedExecutions(params.runResults),
  };
}

async function recordTestRunSummary(params: {
  options: TestCommandOptions;
  /** Number of linked tests of the item when the run had all of them, so that no later reader takes a selection for a full run. */
  linkedTests: number | undefined;
  pmRoot: string;
  settings: Awaited<ReturnType<typeof readSettings>>;
  itemId: string;
  runStartedAt: string | undefined;
  runResults: TestRunResult[];
  failOnSkippedTriggered: boolean;
  warnings: string[];
}): Promise<
  | {
      entry: ItemTestRunSummary;
      receipt: NonNullable<TestResult["evidence_recording"]>;
    }
  | undefined
> {
  const {
    options,
    pmRoot,
    settings,
    itemId,
    runStartedAt,
    runResults,
    failOnSkippedTriggered,
    warnings,
  } = params;
  if (options.run !== true || !runStartedAt) {
    return undefined;
  }
  const entry = buildTrackedTestRunSummary({
    options,
    linkedTests: params.linkedTests,
    runStartedAt,
    runResults,
    failOnSkippedTriggered,
  });
  if (settings.testing.record_results_to_items !== true) {
    return {
      entry,
      receipt: {
        recorded: false,
        reason: "tracking_disabled",
        run_id: entry.run_id,
        recovery_command:
          "pm config project set test-result-tracking --policy enabled",
      },
    };
  }
  try {
    await appendTrackedTestRunSummary({
      pmRoot,
      settings,
      itemId,
      author: resolveAuthor(options.author, settings.author_default),
      message: `Track test run summary (${entry.run_id})`,
      entry,
      force: options.force,
    });
    return {
      entry,
      receipt: { recorded: true, reason: "recorded", run_id: entry.run_id },
    };
  } catch (error: unknown) {
    // Recording stays best-effort, except a declared expected revision (pm-gh1576) refuses typed.
    if (isItemRevisionConflict(error)) throw error;
    warnings.push(
      `test_result_tracking_failed:${itemId}:${error instanceof Error ? error.message : String(error)}`,
    );
    return {
      entry,
      receipt: {
        recorded: false,
        reason: "write_failed",
        run_id: entry.run_id,
      },
    };
  }
}

function buildTestMeasurementProjection(
  options: TestCommandOptions,
  runs: ItemTestRunSummary[],
  recordedRun: ItemTestRunSummary | undefined,
): Pick<TestResult, "measurements" | "metric_below" | "metric_diff"> {
  let metricBelow: Array<TestRunMeasurement & { run_id: string }> | undefined;
  if (options.metricBelow !== undefined) {
    const separator = options.metricBelow.indexOf("=");
    const name = options.metricBelow.slice(0, separator).trim();
    const thresholdText = options.metricBelow.slice(separator + 1).trim();
    const threshold = Number(thresholdText);
    if (
      separator <= 0 ||
      name.length === 0 ||
      thresholdText.length === 0 ||
      !Number.isFinite(threshold)
    ) {
      throw new PmCliError(
        "--metric-below must use name=value",
        EXIT_CODE.USAGE,
      );
    }
    metricBelow = queryTestRunMeasurementsBelow(runs, name, threshold);
  }
  return {
    measurements: recordedRun?.measurements,
    metric_below: metricBelow,
    metric_diff:
      options.metricDiff === undefined
        ? undefined
        : diffTestRunMeasurements(runs, options.metricDiff),
  };
}

/** Acknowledge current linked commands only when the dedicated mode is active. */
async function maybeAcknowledgeLinkedTests(
  options: TestCommandOptions,
  pmRoot: string,
  tests: LinkedTest[],
): Promise<{ acknowledged: number; fingerprints: string[] } | undefined> {
  if (options.acknowledgeLinkedTests !== true) return undefined;
  return acknowledgeLinkedTests(pmRoot, tests, nowIso());
}

/** Project execution, selection, and persistence into the public test receipt. */
function projectTestResult(input: {
  item: Awaited<ReturnType<typeof resolveLinkedTestItem>>;
  runResults: TestRunResult[];
  failureCategories: ReturnType<typeof countFailureCategories>;
  runSelection: ReturnType<typeof resolveTestRunOptions>["runSelection"];
  failOnSkippedTriggered: boolean;
  warnings: string[];
  recording: Awaited<ReturnType<typeof recordTestRunSummary>>;
  measurementProjection: ReturnType<typeof buildTestMeasurementProjection>;
  /** Tracker and extension scope of the invocation, so the restore command reproduces it. */
  restoreScope: LinkedTestRestoreScope;
  /** Whether the invocation ran linked tests, so failure counts are meaningful. */
  ran: boolean;
  /** Return every linked test after a write instead of the bounded receipt. */
  fullHistory: boolean;
}): TestResult {
  const {
    item,
    runResults,
    failureCategories,
    runSelection,
    failOnSkippedTriggered,
    warnings,
    recording,
    measurementProjection,
    restoreScope,
  } = input;
  const mutation = projectLinkedTestMutation(item, input.fullHistory);
  const returned = selectReturnedLinkedTests(item, runSelection, mutation, restoreScope);
  const { counts, receipts } = linkedCollectionMutationFields(mutation);
  return {
    ok:
      runResults.every((entry) => entry.status !== "failed" && entry.status !== "refused") &&
      failOnSkippedTriggered !== true,
    id: item.itemId,
    tests: returned.tests,
    ...returned.omitted,
    run_results: runResults,
    ...(input.ran ? { failure_categories: failureCategories } : {}),
    selection: runSelection
      ? {
          selector: runSelection.selector,
          requested: runSelection.requested,
          selected_indexes: runSelection.selected_indexes,
          selected_count: runSelection.selected_count,
          skipped_count: runSelection.skipped_count,
          ...(runSelection.setup_indexes ? { setup_indexes: runSelection.setup_indexes } : {}),
        }
      : undefined,
    fail_on_skipped_triggered: failOnSkippedTriggered ? true : undefined,
    warnings: warnings.length > 0 ? warnings : undefined,
    changed: item.changed || recording?.receipt.recorded === true,
    ...(recording ? { evidence_recording: recording.receipt } : {}),
    count: returned.count,
    ...(item.removed > 0 ? { removed: item.removed } : {}),
    ...counts,
    ...measurementProjection,
    ...receipts,
  };
}

/**
 * The linked tests a result carries: a write's bounded entries (pm-gh1700), a
 * run selector's selected entries with the restore command for the rest, or
 * every stored test.
 */
function selectReturnedLinkedTests(
  item: Awaited<ReturnType<typeof resolveLinkedTestItem>>,
  runSelection: ReturnType<typeof resolveTestRunOptions>["runSelection"],
  mutation: ReturnType<typeof projectLinkedTestMutation>,
  restoreScope: LinkedTestRestoreScope,
): { tests: LinkedTest[]; count: number; omitted: Pick<TestResult, "tests_omitted"> } {
  // A write's count is the entries it returns; a read's count stays the stored total, even when a run selector narrows it.
  if (mutation !== undefined) return { tests: mutation.entries, count: mutation.returned_count, omitted: {} };
  const narrowed = runSelection !== undefined && runSelection.selector !== null && runSelection.skipped_count > 0;
  if (!narrowed) return { tests: item.tests, count: item.tests.length, omitted: {} };
  return {
    tests: runSelection.selected,
    count: item.tests.length,
    omitted: {
      tests_omitted: {
        count: item.tests.length - runSelection.selected.length,
        restore_with: renderLinkedTestRestoreCommand(item.itemId, restoreScope),
      },
    },
  };
}

/** pm-gh1700: a write returns the linked tests it added or rewrote, never the whole stored list. */
function projectLinkedTestMutation(
  item: Awaited<ReturnType<typeof resolveLinkedTestItem>>,
  fullHistory: boolean,
): ReturnType<typeof projectLinkedCollectionMutation<LinkedTest>> | undefined {
  if (item.written === undefined) return undefined;
  return projectLinkedCollectionMutation({
    collectionKey: "tests",
    stored: item.tests,
    written: item.written,
    // Set together with written on every write.
    removedCount: item.storedRemoved!,
    fullHistory,
  });
}

/** Bound an explicit linked-test edit to the entry it rewrote (pm-gh1700); `fullHistory` returns every linked test. */
function projectLinkedTestEdit(
  result: Awaited<ReturnType<typeof updateLinkedTest>>,
  fullHistory: boolean,
): TestResult {
  const edited = result.tests[result.updated_index - 1];
  const mutation = projectLinkedCollectionMutation({
    collectionKey: "tests",
    stored: result.tests,
    written: result.changed && edited !== undefined ? [edited] : [],
    removedCount: 0,
    fullHistory,
  });
  const { counts, receipts } = linkedCollectionMutationFields(mutation);
  return {
    ...result,
    tests: mutation.entries,
    run_results: [],
    count: mutation.returned_count,
    ...counts,
    ...receipts,
  };
}

/** Implements run test for the public runtime surface of this module. */
export async function runTest(
  id: string,
  options: TestCommandOptions,
  global: GlobalOptions,
): Promise<TestResult> {
  const edit = parseLinkedTestUpdateOptions(options);
  if (edit) {
    assertLinkedTestEditUsage(options);
    assertTestRunFlagUsage(options);
    assertTestMeasurementRun(id, options, global, resolvePmRoot(process.cwd(), global.path));
    const result = await updateLinkedTest(id, { ...edit, author: options.author, message: options.message, force: options.force }, global);
    return projectLinkedTestEdit(result, options.fullHistory === true);
  }
  const stdinResolver = createStdinTokenResolver();
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  await assertInitializedTracker(pmRoot);
  const settings = await readSettings(pmRoot);
  assertTestMeasurementRun(id, options, global, pmRoot);
  parseTestRunMeasurements(options.measure, "validation");
  buildTestMeasurementProjection(options, [], undefined);
  const typeRegistry = resolveItemTypeRegistry(
    settings,
    getActiveExtensionRegistrations(),
  );
  const resolvedAdds = await stdinResolver.resolveList(options.add, "--add");
  const resolvedAddJsons = await stdinResolver.resolveList(
    options.addJson,
    "--add-json",
  );
  const resolvedRemoves = await stdinResolver.resolveList(
    options.remove,
    "--remove",
  );
  const parsedAdds = [
    ...parseAddEntries(resolvedAdds),
    ...parseAddJsonEntries(resolvedAddJsons),
  ];
  const adds =
    (await attachLinkedTestMutationProvenance(
      parsedAdds,
      resolveAuthor(options.author, settings.author_default),
      nowIso(),
    )) ?? [];
  const removes = parseRemoveEntries(resolvedRemoves);
  const removeIndexes = parseRemoveIndexes(options.removeIndex);
  const item = await resolveLinkedTestItem({
    id,
    options,
    pmRoot,
    settings,
    typeToFolder: typeRegistry.type_to_folder,
    adds,
    removes,
    removeIndexes,
  });
  const runOptions = admitLinkedTestRequest(() => resolveTestRunOptions(options, item.tests));
  const trustAcknowledgement = await maybeAcknowledgeLinkedTests(
    options,
    pmRoot,
    item.tests,
  );
  const runStartedAt = options.run === true ? nowIso() : undefined;
  const runResults = await executeSelectedLinkedTests({
    options,
    runOptions,
    pmRoot,
    untrustedLinkedTestsPolicyEnabled:
      settings.testing.allow_untrusted_linked_tests,
  });
  assertTestMeasurementExecution(id, options, global, pmRoot, runResults);
  const failureCategories = countFailureCategories(runResults);
  const failOnSkippedTriggered =
    options.run === true &&
    options.failOnSkipped === true &&
    runResults.some((entry) => entry.status === "skipped");
  const warnings = buildTestWarnings(options, runResults);
  if (trustAcknowledgement) {
    warnings.push(
      `linked_test_trust_acknowledged:${trustAcknowledgement.acknowledged}`,
    );
  }
  const recording = await recordTestRunSummary({
    options,
    linkedTests: runOptions.testsToRun.length === item.tests.length ? item.tests.length : undefined,
    pmRoot,
    settings,
    itemId: item.itemId,
    runStartedAt,
    runResults,
    failOnSkippedTriggered,
    warnings,
  });
  const runs = recording?.receipt.recorded
    ? buildTrackedTestRunHistory([...item.testRuns, recording.entry])
    : item.testRuns;
  const measurementProjection = buildTestMeasurementProjection(
    options,
    runs,
    recording?.entry,
  );

  return projectTestResult({
    item,
    runResults,
    failureCategories,
    runSelection: runOptions.runSelection,
    failOnSkippedTriggered,
    warnings,
    recording,
    measurementProjection,
    restoreScope: resolveLinkedTestRestoreScope(global, pmRoot),
    ran: options.run === true,
    fullHistory: options.fullHistory === true,
  });
}
/* c8 ignore stop */

/** Public contract for test only test command, shared by SDK and presentation-layer consumers. */
export const _testOnlyTestCommand = {
  buildLinkedTestExecutionContext,
  buildPmContextMismatchHint,
  commandInvokesPmCli,
  commandInvokesPmTrackerReadCommand,
  commandUsesTestNameFilter,
  copyIntoSandboxIfPresent,
  countLinkedTestItemFiles,
  createLinkedTestTerminationRequester,
  ensureScope,
  evaluateLinkedTestAssertions,
  endLinkedTestProgress,
  extractPmInvocationArgsFromSegment,
  firstDirectTestRunnerSubcommand,
  formatLinkedTestExecutionError,
  hasLinkedTestAssertions,
  initializeLinkedTestSandboxes,
  linkedTestsRequireTrackerData,
  parseAddJsonEntries,
  parseLinkedTestTimeoutSeconds,
  parsePmContextMode,
  readJsonPathValue,
  resolveAuthor,
  resolveDirectRunnerSubcommand,
  resolveLinkedTestEffectiveContextMode,
  resolveLinkedTestFailureExitCode,
  resolveLinkedTestRequestedContextMode,
  resolveTestRunOptions,
  resolveTrackedRunId,
  runLinkedTestCommand,
  seedMissingLinkedTestSettingsHistory,
  seedLinkedTestSandbox,
  seedLinkedTestTrackerData,
  segmentInvokesRecursiveTestAll,
  splitJsonPathSegments,
  summarizeRunResultStatuses,
};
