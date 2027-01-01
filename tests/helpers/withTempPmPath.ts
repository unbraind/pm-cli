import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runInit } from "../../src/cli/commands/workspace/init.js";
import { parseBootstrapCommandName } from "../../src/sdk/cli-bootstrap.js";
import {
  runDirectDistCli,
  runInProcessDistCli,
  type DirectCliRunResult,
} from "./cliRunner.js";
import { runWorkerCli } from "./cliWorkerBridge.js";

export type CliRunResult = DirectCliRunResult;

export interface TempPmContext {
  tempRoot: string;
  pmPath: string;
  env: NodeJS.ProcessEnv;
  runCli: (
    args: string[],
    options?: {
      expectJson?: boolean;
      cwd?: string;
      input?: string;
      preserveDefaultMutationOutput?: boolean;
    },
  ) => CliRunResult;
  runCliInProcess: (
    args: string[],
    options?: {
      expectJson?: boolean;
      cwd?: string;
      preserveDefaultMutationOutput?: boolean;
    },
  ) => Promise<CliRunResult>;
}

const LEGACY_NONE_TOKENS = new Set(["none", "null"]);
const LEGACY_FULL_RESULT_COMMANDS = new Set([
  "append",
  "claim",
  "close",
  "comments",
  "copy",
  "create",
  "delete",
  "docs",
  "files",
  "focus",
  "learnings",
  "notes",
  "plan",
  "release",
  "restore",
  "test",
  "update",
]);

const CREATE_VALUE_FLAG_TO_UNSET_FIELD: Readonly<
  Record<string, string | undefined>
> = {
  "--tags": "tags",
  "--deadline": "deadline",
  "--estimate": "estimate",
  "--estimated-minutes": "estimate",
  "--acceptance-criteria": "acceptance-criteria",
  "--ac": "acceptance-criteria",
  "--definition-of-ready": "definition-of-ready",
  "--definition_of_ready": "definition-of-ready",
  "--order": "order",
  "--rank": "order",
  "--goal": "goal",
  "--objective": "objective",
  "--value": "value",
  "--impact": "impact",
  "--outcome": "outcome",
  "--why-now": "why-now",
  "--why_now": "why-now",
  "--author": "author",
  "--assignee": "assignee",
  "--parent": "parent",
  "--reviewer": "reviewer",
  "--risk": "risk",
  "--confidence": "confidence",
  "--sprint": "sprint",
  "--release": "release",
  "--blocked-by": "blocked-by",
  "--blocked_by": "blocked-by",
  "--blocked-reason": "blocked-reason",
  "--blocked_reason": "blocked-reason",
  "--unblock-note": "unblock-note",
  "--unblock_note": "unblock-note",
  "--reporter": "reporter",
  "--severity": "severity",
  "--environment": "environment",
  "--repro-steps": "repro-steps",
  "--repro_steps": "repro-steps",
  "--resolution": "resolution",
  "--expected-result": "expected-result",
  "--expected_result": "expected-result",
  "--actual-result": "actual-result",
  "--actual_result": "actual-result",
  "--affected-version": "affected-version",
  "--affected_version": "affected-version",
  "--fixed-version": "fixed-version",
  "--fixed_version": "fixed-version",
  "--component": "component",
  "--regression": "regression",
  "--customer-impact": "customer-impact",
  "--customer_impact": "customer-impact",
};

const CREATE_REPEATABLE_CLEAR_FLAG: Readonly<
  Record<string, string | undefined>
> = {
  "--dep": "--clear-deps",
  "--comment": "--clear-comments",
  "--note": "--clear-notes",
  "--learning": "--clear-learnings",
  "--file": "--clear-files",
  "--test": "--clear-tests",
  "--doc": "--clear-docs",
  "--reminder": "--clear-reminders",
  "--event": "--clear-events",
  "--type-option": "--clear-type-options",
  "--type_option": "--clear-type-options",
};

const CREATE_VALUE_FLAGS = new Set([
  ...Object.keys(CREATE_VALUE_FLAG_TO_UNSET_FIELD),
  ...Object.keys(CREATE_REPEATABLE_CLEAR_FLAG),
  "--title",
  "--description",
  "--type",
  "--template",
  "--create-mode",
  "--create_mode",
  "--status",
  "--priority",
  "--body",
  "--message",
  "--close-reason",
  "--close_reason",
  "--metadata-profile",
  "--metadata_profile",
]);

interface LegacyCreateNormalizationState {
  normalized: string[];
  unsetCandidates: Set<string>;
  unsetWithConcreteValue: Set<string>;
  clearCandidates: Set<string>;
  clearWithConcreteValue: Set<string>;
  sawLegacyNone: boolean;
  hasCreateMode: boolean;
}

export const TEMP_PM_ENV_KEYS = [
  "PM_PATH",
  "PM_GLOBAL_PATH",
  "PM_AUTHOR",
  "PM_TELEMETRY_DISABLED",
  "PM_TELEMETRY_OTEL_DISABLED",
  "PM_TELEMETRY_PROMPT",
  "PM_DISABLE_OLLAMA_AUTO_DEFAULTS",
  "FORCE_COLOR",
] as const;

const TEMP_HARNESS_ENV_KEYS = ["AI_AGENT"] as const;

type TempPmEnvKey = (typeof TEMP_PM_ENV_KEYS)[number];
type TempPmEnv = NodeJS.ProcessEnv & Record<TempPmEnvKey, string>;
type TempPmEnvSnapshot = Record<string, string | undefined>;

function shouldNormalizeLegacyCreateArgs(
  args: string[],
  createIndex: number,
): boolean {
  return (
    createIndex >= 0 &&
    (createIndex === 0 ||
      args.slice(0, createIndex).every((token) => token.startsWith("-")))
  );
}

function createLegacyNormalizationState(
  args: string[],
  createIndex: number,
): LegacyCreateNormalizationState {
  return {
    normalized: args.slice(0, createIndex + 1),
    unsetCandidates: new Set<string>(),
    unsetWithConcreteValue: new Set<string>(),
    clearCandidates: new Set<string>(),
    clearWithConcreteValue: new Set<string>(),
    sawLegacyNone: false,
    hasCreateMode: false,
  };
}

function recordConcreteCreateValue(
  state: LegacyCreateNormalizationState,
  unsetField: string | undefined,
  clearFlag: string | undefined,
): void {
  if (unsetField) {
    state.unsetWithConcreteValue.add(unsetField);
  }
  if (clearFlag) {
    state.clearWithConcreteValue.add(clearFlag);
  }
}

function recordLegacyNoneCreateValue(
  state: LegacyCreateNormalizationState,
  unsetField: string | undefined,
  clearFlag: string | undefined,
): void {
  state.sawLegacyNone = true;
  if (unsetField) {
    state.unsetCandidates.add(unsetField);
  }
  if (clearFlag) {
    state.clearCandidates.add(clearFlag);
  }
}

function appendLegacyCreateClearArgs(
  state: LegacyCreateNormalizationState,
): void {
  if (!state.hasCreateMode) {
    state.normalized.push("--create-mode", "progressive");
  }

  for (const field of state.unsetCandidates) {
    if (!state.unsetWithConcreteValue.has(field)) {
      state.normalized.push("--unset", field);
    }
  }
  for (const clearFlag of state.clearCandidates) {
    if (!state.clearWithConcreteValue.has(clearFlag)) {
      state.normalized.push(clearFlag);
    }
  }
}

function normalizeLegacyCreateArgsForTests(args: string[]): string[] {
  const createIndex = args.indexOf("create");
  if (!shouldNormalizeLegacyCreateArgs(args, createIndex)) {
    return args;
  }

  const state = createLegacyNormalizationState(args, createIndex);

  for (let index = createIndex + 1; index < args.length; index += 1) {
    const token = args[index];
    if (!CREATE_VALUE_FLAGS.has(token)) {
      state.normalized.push(token);
      continue;
    }
    const next = args[index + 1];
    if (next === undefined) {
      state.normalized.push(token);
      continue;
    }
    const nextNormalized = next.trim().toLowerCase();
    const unsetField = CREATE_VALUE_FLAG_TO_UNSET_FIELD[token];
    const clearFlag = CREATE_REPEATABLE_CLEAR_FLAG[token];
    if (token === "--create-mode" || token === "--create_mode") {
      state.hasCreateMode = true;
    }
    if (!LEGACY_NONE_TOKENS.has(nextNormalized)) {
      state.normalized.push(token, next);
      recordConcreteCreateValue(state, unsetField, clearFlag);
      index += 1;
      continue;
    }
    recordLegacyNoneCreateValue(state, unsetField, clearFlag);
    index += 1;
  }

  if (!state.sawLegacyNone) {
    return args;
  }

  appendLegacyCreateClearArgs(state);
  return state.normalized;
}

function normalizeMutationOutputForTests(
  args: string[],
  preserveDefaultMutationOutput: boolean | undefined,
): string[] {
  if (
    preserveDefaultMutationOutput === true ||
    !LEGACY_FULL_RESULT_COMMANDS.has(parseBootstrapCommandName(args) ?? "") ||
    args[args.indexOf("--output-format") + 1] === "plain" && args.includes("--output-format") ||
    args.some((token) =>
      ["--full-changed-fields", "--no-changed-fields", "--id-only"].includes(
        token,
      ) || token === "--output-format=plain",
    )
  ) {
    return args;
  }
  // Most historical integration tests inspect the legacy full mutation result
  // to seed a later command. Keep that fixture contract explicit while focused
  // acceptance tests opt into and verify the real compact production default.
  return ["--full-changed-fields", ...args];
}

function runNodeCli(
  env: NodeJS.ProcessEnv,
  args: string[],
  options?: {
    expectJson?: boolean;
    cwd?: string;
    input?: string;
    preserveDefaultMutationOutput?: boolean;
  },
): CliRunResult {
  const normalizedArgs = normalizeMutationOutputForTests(
    normalizeLegacyCreateArgsForTests(args),
    options?.preserveDefaultMutationOutput,
  );
  // Default to the synchronous worker bridge (single dist import per vitest
  // fork) — it removes the per-call `spawnSync` Node-boot tax that dominated
  // the suite runtime. Calls that need real process semantics (stdin input,
  // custom cwd) and explicit opt-outs (PM_TEST_CLI_RUNNER=spawn) keep the
  // original spawn runner.
  const needsRealProcess =
    options?.cwd !== undefined ||
    options?.input !== undefined ||
    process.env.PM_TEST_CLI_RUNNER === "spawn";
  if (needsRealProcess) {
    return runDirectDistCli(normalizedArgs, {
      cwd: options?.cwd,
      env,
      input: options?.input,
      expectJson: options?.expectJson,
    });
  }
  return runWorkerCli(normalizedArgs, {
    env,
    expectJson: options?.expectJson,
  });
}

async function runNodeCliInProcess(
  env: NodeJS.ProcessEnv,
  args: string[],
  options?: {
    expectJson?: boolean;
    cwd?: string;
    preserveDefaultMutationOutput?: boolean;
  },
): Promise<CliRunResult> {
  const normalizedArgs = normalizeMutationOutputForTests(
    normalizeLegacyCreateArgsForTests(args),
    options?.preserveDefaultMutationOutput,
  );
  return runInProcessDistCli(normalizedArgs, {
    cwd: options?.cwd,
    env,
    expectJson: options?.expectJson,
  });
}

async function removeTempRoot(tempRoot: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(tempRoot, { recursive: true, force: true });
      return;
    } catch (error: unknown) {
      lastError = error;
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? String(error.code)
          : "";
      if (!new Set(["ENOTEMPTY", "EBUSY", "EPERM"]).has(code)) {
        throw error;
      }
      await delay(25 * (attempt + 1));
    }
  }
  throw lastError;
}

function buildTempPmEnv(tempRoot: string, pmPath: string): TempPmEnv {
  const env: TempPmEnv = {
    ...process.env,
    PM_PATH: pmPath,
    PM_GLOBAL_PATH: path.join(tempRoot, ".pm-cli-global"),
    PM_AUTHOR: "test-author",
    PM_TELEMETRY_DISABLED: "1",
    PM_TELEMETRY_OTEL_DISABLED: "1",
    PM_TELEMETRY_PROMPT: "0",
    PM_DISABLE_OLLAMA_AUTO_DEFAULTS: "1",
    FORCE_COLOR: "0",
  };
  for (const key of TEMP_HARNESS_ENV_KEYS) delete env[key];
  return env;
}

function snapshotTempPmEnv(): TempPmEnvSnapshot {
  const snapshot = {} as TempPmEnvSnapshot;
  for (const key of [...TEMP_PM_ENV_KEYS, ...TEMP_HARNESS_ENV_KEYS]) {
    snapshot[key] = process.env[key];
  }
  return snapshot;
}

export function applyTempPmEnv(env: NodeJS.ProcessEnv): void {
  for (const key of [...TEMP_PM_ENV_KEYS, ...TEMP_HARNESS_ENV_KEYS]) {
    const value = env[key];
    if (value === undefined) {
      delete process.env[key];
      continue;
    }
    process.env[key] = value;
  }
}

function restoreTempPmEnv(snapshot: TempPmEnvSnapshot): void {
  for (const key of [...TEMP_PM_ENV_KEYS, ...TEMP_HARNESS_ENV_KEYS]) {
    const value = snapshot[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

export async function withTempPmPath<T>(
  callback: (context: TempPmContext) => Promise<T>,
): Promise<T> {
  const tempRoot = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "pm-cli-test-")),
  );
  const pmPath = path.join(tempRoot, ".agents", "pm");
  const env = buildTempPmEnv(tempRoot, pmPath);

  const runCli = (
    args: string[],
    options?: {
      expectJson?: boolean;
      cwd?: string;
      input?: string;
      preserveDefaultMutationOutput?: boolean;
    },
  ): CliRunResult => runNodeCli(env, args, options);
  const runCliInProcess = (
    args: string[],
    options?: {
      expectJson?: boolean;
      cwd?: string;
      preserveDefaultMutationOutput?: boolean;
    },
  ): Promise<CliRunResult> => runNodeCliInProcess(env, args, options);

  const previousEnv = snapshotTempPmEnv();
  applyTempPmEnv(env);

  try {
    await runInit(
      undefined,
      {
        path: pmPath,
        json: true,
        quiet: false,
        noExtensions: false,
        profile: false,
      },
      { defaults: true },
    );
    return await callback({
      tempRoot,
      pmPath,
      env,
      runCli,
      runCliInProcess,
    });
  } finally {
    restoreTempPmEnv(previousEnv);
    await removeTempRoot(tempRoot);
  }
}
