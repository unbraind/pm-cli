import fs from "node:fs";
import { buildCanonicalExtensionAliases } from "../../../src/sdk/extension/action-operands.js";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as NodeModule from "node:module";
import type * as CliEntrypointModule from "../../../src/cli.js";

// `node:module.enableCompileCache` is a Node 22+ API. The CI coverage gate runs on
// Node 20, where it is absent and src/cli.ts's compile-cache startup block
// early-returns, leaving its cache-key branches unexecuted. Supply a no-op stub when
// the real API is missing so the block is exercised version-agnostically; on Node 22+
// the real implementation is preserved unchanged. Only src/cli.ts reads node:module.
vi.mock("node:module", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeModule>();
  const enableCompileCache =
    typeof (actual as { enableCompileCache?: unknown }).enableCompileCache === "function" ? actual.enableCompileCache : (_cacheDir?: string) => ({ status: 0 });
  return { ...actual, enableCompileCache };
});

import { _testOnly } from "../../../src/cli/main.js";
import { emitPreflightWarning, runWithPreflightWarnings } from "../../../src/cli/preflight-warnings.js";
import {
  clearActiveExtensionHooks,
  getActiveCommandResult,
  recordAfterCommandAffectedItem,
  setActiveCommandResult,
  setActiveExtensionCommands,
  setActiveExtensionParsers,
  runActiveServiceOverrideSync,
  setActiveExtensionRegistrations,
  setActiveExtensionServices,
} from "../../../src/core/extensions/index.js";
import { createEmptyExtensionRegistrationRegistry } from "../../../src/core/extensions/loader.js";
import { readSettings, writeSettings } from "../../../src/core/store/settings.js";
import { _testOnly as helpJsonTestOnly, maybeRenderBootstrapJsonHelp } from "../../../src/cli/help-json-payload.js";
import {
  applyBootstrapPagerPolicy,
  coalesceRepeatedListFlags,
  listAliasPluralKeys,
  mergeLinkedTestTwoTokenEntries,
  normalizeBootstrapInvocation,
  normalizeLegacyExtensionActionSyntax,
  parseBootstrapGlobalOptions,
  parseBootstrapCommandName,
  parseBootstrapHelpRequest,
  parseBootstrapTypeValue,
  stripGlobalBootstrapTokens,
} from "../../../src/cli/bootstrap-args.js";
import {
  _testOnly as commanderUsageTestOnly,
  BUILTIN_TYPE_HELP_VALUES,
  buildUnknownCommandGuidanceFromRuntime,
  collectRuntimeCommandPaths,
  formatCommanderUsageJson,
  formatCommanderUsageMessage,
  isKnownHelpCommandPath,
  resolveChildCommandByToken,
  resolveCommanderUsageContext,
  scoreCommandPathMatch,
} from "../../../src/cli/commander-usage.js";
import {
  applyDynamicExtensionArguments,
  applyDynamicExtensionFlagOptions,
  buildResidualDynamicExtensionFlagHelp,
  extensionFlagTakesValueForInvocation,
  findDeclaredExtensionFlag,
  findInvokedExtensionCommand,
  buildDynamicExtensionCommandMetadataHelp,
  buildDynamicExtensionHelpOptionSummaries,
  collectDynamicExtensionFlagHelpByCommand,
  collectExtensionCommandHelpDescriptors,
  commandAliases,
  ensureCommandPath,
  findCommandByPath,
  findDirectChildCommand,
  mergeHelpOptionSummaries,
  type ExtensionCommandHelpDescriptor,
} from "../../../src/cli/extension-command-help.js";
import {
  ROOT_HELP_BUNDLE,
  attachRichHelpText,
  getPmCommandHelpVisibilityTier,
  normalizeHelpCommandPath,
  resolveHelpBundleForPath,
  resolveHelpDetailMode,
  resolveHelpNarrative,
  setPmCommandHelpVisibilityTier,
} from "../../../src/cli/help-content.js";
import {
  buildLinkedTestQuotedRetryCommand,
  classifyCommanderError,
  classifyPmCliError,
  classifyUnknownError,
  formatCommanderErrorForDisplay,
  formatCommanderErrorForJson,
  formatPmCliErrorForDisplay,
  formatPmCliErrorForJson,
  formatUnknownErrorForJson,
  renderGuidanceMessage,
} from "../../../src/cli/error-guidance.js";
import { listGuideTopicIds, listGuideTopics, resolveGuideTopic } from "../../../src/sdk/guide-topics.js";
import {
  collectMandatoryMigrationBlockers,
  decideWriteGate,
  enforceItemFormatWriteGateAndPreflightMigration,
  enforceMandatoryMigrationWriteGate,
  resolveMigrationId,
  resolveNormalizedMigrationStatus,
} from "../../../src/cli/migration-gates.js";
import { EXIT_CODE, SETTINGS_DEFAULTS } from "../../../src/core/shared/constants.js";
import { resolveItemTypeRegistry } from "../../../src/core/item/type-registry.js";
import { writeTestExtension } from "../../helpers/extensions.js";
import { importFreshSourceModule } from "../../helpers/sourceModule.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

interface SourceCliRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function chunkToString(chunk: unknown, encoding?: BufferEncoding): string {
  if (typeof chunk === "string") {
    return chunk;
  }
  if (chunk instanceof Uint8Array) {
    return Buffer.from(chunk).toString(encoding ?? "utf8");
  }
  if (chunk === undefined || chunk === null) {
    return "";
  }
  return String(chunk);
}

async function runSourceCli(args: string[], env: NodeJS.ProcessEnv): Promise<SourceCliRunResult> {
  const changedEnvKeys = new Set<string>();
  for (const key of Object.keys(env)) {
    if (env[key] !== process.env[key]) {
      changedEnvKeys.add(key);
    }
  }
  const previousEnv = new Map<string, string | undefined>();
  for (const key of changedEnvKeys) {
    previousEnv.set(key, process.env[key]);
  }

  const previousArgv = process.argv;
  const previousExitCode = process.exitCode;
  const previousStdoutWrite = process.stdout.write;
  const previousStderrWrite = process.stderr.write;
  let stdout = "";
  let stderr = "";

  try {
    for (const key of changedEnvKeys) {
      const value = env[key];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }

    process.argv = [process.execPath, path.resolve("src/cli.ts"), ...args];
    process.exitCode = undefined;
    (process.stdout as unknown as { write: typeof process.stdout.write }).write = ((chunk, encoding, callback) => {
      stdout += chunkToString(chunk, typeof encoding === "string" ? encoding : undefined);
      if (typeof encoding === "function") {
        encoding();
      } else if (typeof callback === "function") {
        callback();
      }
      return true;
    }) as typeof process.stdout.write;
    (process.stderr as unknown as { write: typeof process.stderr.write }).write = ((chunk, encoding, callback) => {
      stderr += chunkToString(chunk, typeof encoding === "string" ? encoding : undefined);
      if (typeof encoding === "function") {
        encoding();
      } else if (typeof callback === "function") {
        callback();
      }
      return true;
    }) as typeof process.stderr.write;

    const loaded = await importFreshSourceModule<{
      runPmCli: (argv: string[]) => Promise<void>;
    }>("cli/main.js", "sourceCli");
    await loaded.runPmCli(args);
    return {
      code: process.exitCode ?? EXIT_CODE.SUCCESS,
      stdout,
      stderr,
    };
  } finally {
    (process.stdout as unknown as { write: typeof process.stdout.write }).write = previousStdoutWrite;
    (process.stderr as unknown as { write: typeof process.stderr.write }).write = previousStderrWrite;
    process.argv = previousArgv;
    process.exitCode = previousExitCode;
    for (const key of changedEnvKeys) {
      const value = previousEnv.get(key);
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

afterEach(() => {
  _testOnly.setActiveExtensionHookContextForTest(null);
  clearActiveExtensionHooks();
  setActiveExtensionCommands(null);
  setActiveExtensionRegistrations(null);
  setActiveExtensionServices(null);
  setActiveCommandResult(undefined);
});

function captureStderrSync(run: () => void): string {
  const previousStderrWrite = process.stderr.write;
  let stderr = "";
  try {
    (process.stderr as unknown as { write: typeof process.stderr.write }).write = ((chunk, encoding, callback) => {
      stderr += chunkToString(chunk, typeof encoding === "string" ? encoding : undefined);
      if (typeof encoding === "function") {
        encoding();
      } else if (typeof callback === "function") {
        callback();
      }
      return true;
    }) as typeof process.stderr.write;
    run();
    return stderr;
  } finally {
    (process.stderr as unknown as { write: typeof process.stderr.write }).write = previousStderrWrite;
  }
}

async function captureStderrAsync(run: () => Promise<void>): Promise<string> {
  const previousStderrWrite = process.stderr.write;
  let stderr = "";
  try {
    (process.stderr as unknown as { write: typeof process.stderr.write }).write = ((chunk, encoding, callback) => {
      stderr += chunkToString(chunk, typeof encoding === "string" ? encoding : undefined);
      if (typeof encoding === "function") {
        encoding();
      } else if (typeof callback === "function") {
        callback();
      }
      return true;
    }) as typeof process.stderr.write;
    await run();
    return stderr;
  } finally {
    (process.stderr as unknown as { write: typeof process.stderr.write }).write = previousStderrWrite;
  }
}

describe("CLI main error helpers", () => {
  it("only treats Commander-owned codes as Commander errors", () => {
    expect(_testOnly.isCommanderError({ code: "commander.unknownOption" })).toBe(true);
    expect(
      _testOnly.isCommanderError({
        code: "ENOENT",
        exitCode: EXIT_CODE.NOT_FOUND,
      }),
    ).toBe(false);
    expect(_testOnly.isCommanderError(new Error("plain"))).toBe(false);
  });

  it("recognizes commander catch-path candidates without capturing generic coded errors", () => {
    expect(
      _testOnly.shouldHandleRunPmCliCommanderError({
        code: "commander.unknownOption",
      }),
    ).toBe(true);
    expect(
      _testOnly.shouldHandleRunPmCliCommanderError({
        code: "commander.version",
      }),
    ).toBe(true);
    expect(
      _testOnly.shouldHandleRunPmCliCommanderError({
        code: "not-commander",
        message: "rendered (outputHelp)",
      }),
    ).toBe(true);
    expect(
      _testOnly.shouldHandleRunPmCliCommanderError({
        code: "not-commander",
        message: 42,
      }),
    ).toBe(false);
    expect(_testOnly.shouldHandleRunPmCliCommanderError({ code: "not-commander" })).toBe(false);
    expect(_testOnly.shouldHandleRunPmCliCommanderError(new Error("plain"))).toBe(false);
  });

  it("handles unknown-help fallback errors without a Commander code", async () => {
    await withTempPmPath(async (context) => {
      const invocationArgv = ["--no-extensions", "definitely-missing", "--help"];
      const emitTelemetryCommandError = vi.fn(async () => ({
        errorCategory: "usage" as const,
        commandResolution: "unknown_command" as const,
      }));
      const previousExitCode = process.exitCode;
      try {
        const stderr = await captureStderrAsync(async () => {
          await expect(
            _testOnly.handleRunPmCliHelpDisplayError(
              {
                error: { message: "(outputHelp)" },
                invocationArgv,
                bootstrapGlobal: parseBootstrapGlobalOptions(invocationArgv),
                jsonErrors: false,
                bootstrapPmRoot: context.pmPath,
                attemptedCommand: "definitely-missing",
                emitTelemetryCommandError,
              } as never,
              undefined,
              "(outputHelp)",
            ),
          ).resolves.toBe(true);
        });
        expect(stderr).toContain("Unknown command definitely-missing");
        expect(emitTelemetryCommandError).toHaveBeenCalledWith(
          expect.objectContaining({
            options: expect.objectContaining({
              commander_code: "commander.helpDisplayed",
            }),
          }),
        );

        const jsonInvocationArgv = [
          "--no-extensions",
          "--json",
          "--lean",
          "definitely-missing",
          "--help",
        ];
        const jsonStderr = await captureStderrAsync(async () => {
          await expect(
            _testOnly.handleRunPmCliHelpDisplayError(
              {
                error: { message: "(outputHelp)" },
                invocationArgv: jsonInvocationArgv,
                bootstrapGlobal:
                  parseBootstrapGlobalOptions(jsonInvocationArgv),
                jsonErrors: true,
                bootstrapPmRoot: context.pmPath,
                attemptedCommand: "definitely-missing",
                emitTelemetryCommandError,
              } as never,
              undefined,
              "(outputHelp)",
            ),
          ).resolves.toBe(true);
        });
        expect(JSON.parse(jsonStderr)).toMatchObject({
          code: "unknown_command",
        });
      } finally {
        process.exitCode = previousExitCode;
      }
    });
  });

  it("resolves unknown help tokens from command path, command name, and fallback", () => {
    expect(_testOnly.resolveUnknownHelpToken(["help", "missing-command"])).toBe("missing-command");
    expect(_testOnly.resolveUnknownHelpToken(["unknown-command"])).toBe("unknown-command");
    expect(_testOnly.resolveUnknownHelpToken([])).toBe("<command>");
  });

  it("sets recovered extension services for both null and loaded snapshots", () => {
    // A loaded snapshot installs its service registry: the recovered override
    // becomes the active handler for its service.
    _testOnly.setRecoveredExtensionServices({
      services: {
        overrides: [
          {
            layer: "project",
            name: "recovered-help-wrapper",
            service: "help_format",
            run: (context) => `recovered:${(context.payload as { command?: string }).command}`,
          },
        ],
      },
    });
    expect(runActiveServiceOverrideSync("help_format", { command: "list" })).toEqual({
      handled: true,
      result: "recovered:list",
      warnings: [],
    });

    // A null snapshot resets to an empty registry: no override handles the
    // service and the payload passes through unchanged.
    _testOnly.setRecoveredExtensionServices(null);
    const passthrough = runActiveServiceOverrideSync("help_format", {
      command: "list",
    });
    expect(passthrough.handled).toBe(false);
    expect(passthrough.result).toEqual({ command: "list" });
  });

  it("makes top-level command registration idempotent so re-entry never throws (pm-zyez / PM-CLI-1R)", () => {
    const program = new Command();
    _testOnly.ensureIdempotentTopLevelCommandRegistration(program);

    // First registration of `init` behaves exactly like Commander.
    const init = program.command("init").description("Initialize");
    expect(init.name()).toBe("init");
    expect(program.commands.filter((entry) => entry.name() === "init")).toHaveLength(1);

    // A second `program.command("init")` (a re-entrant registration on the same
    // singleton) no longer throws "cannot add command 'init'..."; it returns a
    // throwaway command and leaves the original in place.
    expect(() => program.command("init").argument("[prefix]").description("dup")).not.toThrow();
    expect(program.commands.filter((entry) => entry.name() === "init")).toHaveLength(1);

    // Distinct names with arguments still register normally through the guard.
    const list = program.command("list <id>").description("List");
    list.alias("ls");
    expect(list.name()).toBe("list");
    expect(program.commands.some((entry) => entry.name() === "list")).toBe(true);

    // A duplicate registration that matches an existing command's ALIAS (not just
    // its name) is also guarded, matching Commander's own dedup semantics.
    expect(() => program.command("ls").description("dup alias")).not.toThrow();
    expect(program.commands.filter((entry) => entry.name() === "list" || entry.name() === "ls")).toHaveLength(1);

    // Re-installing the guard on the same program is a no-op (Symbol flag).
    _testOnly.ensureIdempotentTopLevelCommandRegistration(program);
    expect(() => program.command("init")).not.toThrow();
    expect(program.commands.filter((entry) => entry.name() === "init")).toHaveLength(1);
  });

  it("reads finite numeric thrown exit codes only", () => {
    expect(_testOnly.readThrownExitCode({ exitCode: EXIT_CODE.CONFLICT })).toBe(EXIT_CODE.CONFLICT);
    expect(_testOnly.readThrownExitCode({ exitCode: 2.8 })).toBe(2.8);
    expect(_testOnly.readThrownExitCode({ exitCode: Number.NaN })).toBeUndefined();
    expect(_testOnly.readThrownExitCode({ exitCode: "2" })).toBeUndefined();
    expect(_testOnly.readThrownExitCode(null)).toBeUndefined();
  });

  it("normalizes invalid thrown exit codes to generic failure instead of success", () => {
    expect(_testOnly.normalizeThrownExitCode(EXIT_CODE.USAGE)).toBe(EXIT_CODE.USAGE);
    expect(_testOnly.normalizeThrownExitCode(2.9)).toBe(2);
    expect(_testOnly.normalizeThrownExitCode(0)).toBe(EXIT_CODE.GENERIC_FAILURE);
    expect(_testOnly.normalizeThrownExitCode(-1)).toBe(EXIT_CODE.GENERIC_FAILURE);
  });

  it("preserves non-Error thrown exit codes for Sentry filtering", () => {
    const wrapped = _testOnly.wrapThrownErrorForSentry({ exitCode: EXIT_CODE.USAGE }, "Calendar accepts at most one positional view") as Error & { exitCode?: number };

    expect(wrapped).toBeInstanceOf(Error);
    expect(wrapped.message).toBe("Calendar accepts at most one positional view");
    expect(wrapped.exitCode).toBe(EXIT_CODE.USAGE);
  });

  it("preserves command-specific fallback recovery while adding invocation context", () => {
    const context = _testOnly.buildPmCliRecoveryContext(
      {
        code: "npm_package_not_found",
        recovery: {
          attempted_command: "pm install --project npm:pm-brief",
          normalized_args: ["install", "--project", "npm:pm-brief"],
          fallback_candidates: [
            {
              source: "github.com/unbraind/pm-brief",
              command: "pm install --project github.com/unbraind/pm-brief",
              reason: "canonical first-party GitHub repository fallback",
            },
          ],
          allowed_values: ["npm", "github"],
          candidate_commands: [
            {
              command: "pm install --project github.com/unbraind/pm-brief",
              shared_flags: ["--project"],
            },
          ],
          candidate_commands_total: 15,
          candidate_commands_truncated: true,
          next_best_command: "pm install --project github.com/unbraind/pm-brief",
        },
      },
      ["--json", "install", "npm:pm-brief", "--project"],
      'npm package "pm-brief" was not found in the registry.',
    );

    expect(context.recovery).toMatchObject({
      attempted_command: "pm install --project npm:pm-brief",
      normalized_args: ["install", "--project", "npm:pm-brief"],
      provided_fields: ["--json", "--project"],
      fallback_candidates: [
        {
          source: "github.com/unbraind/pm-brief",
          command: "pm install --project github.com/unbraind/pm-brief",
          reason: "canonical first-party GitHub repository fallback",
        },
      ],
      allowed_values: ["npm", "github"],
      candidate_commands: [
        {
          command: "pm install --project github.com/unbraind/pm-brief",
          shared_flags: ["--project"],
        },
      ],
      candidate_commands_total: 15,
      candidate_commands_truncated: true,
      next_best_command: "pm install --project github.com/unbraind/pm-brief",
    });
  });

  it("does not infer missing flags or retries from plain error prose", () => {
    const context = _testOnly.buildPmCliRecoveryContext(
      { code: "missing_required_option" },
      ["create", "--json", "--title", "Strict task"],
      "Missing required option --description and --type",
    );

    expect(context.recovery).toMatchObject({
      attempted_command: 'pm create --json --title "Strict task"',
      normalized_args: ["create", "--json", "--title", "Strict task"],
      provided_fields: ["--json", "--title"],
    });
    expect(context.recovery?.missing).toBeUndefined();
    expect(context.recovery?.suggested_retry).toBeUndefined();
  });

  it("uses extension flag arity when constructing suggested retries", () => {
    const descriptors = new Map([
      [
        "todos sync",
        {
          command: "todos sync",
          action: "sync",
          examples: [],
          failure_hints: [],
          arguments: [],
          flags: [
            { long: "--allow-empty" },
            { long: "--source", value_name: "path" },
            { long: "--count", value_type: "number" },
            { long: "--label", type: "string" },
            { long: "--token", required: true },
            { long: "--from <tracker>", short: "-F", required: true },
          ],
        },
      ],
      [
        "todos",
        {
          command: "todos",
          action: "todos",
          examples: [],
          failure_hints: [],
          arguments: [],
          flags: [],
        },
      ],
    ]);
    expect(extensionFlagTakesValueForInvocation(["todos", "sync", "items.json"], "--allow-empty", descriptors)).toBe(false);
    expect(extensionFlagTakesValueForInvocation(["--author", "todos", "todos", "sync"], "--allow-empty", descriptors)).toBe(false);
    expect(extensionFlagTakesValueForInvocation(["todos", "sync", "--source", "todos"], "--allow-empty", descriptors)).toBe(false);
    expect(extensionFlagTakesValueForInvocation(["todos", "sync"], "--source", descriptors)).toBe(true);
    expect(extensionFlagTakesValueForInvocation(["todos", "sync"], "--label", descriptors)).toBe(true);
    expect(extensionFlagTakesValueForInvocation(["todos", "sync"], "--missing", descriptors)).toBeUndefined();
    expect(extensionFlagTakesValueForInvocation(["missing", "sync"], "--source", descriptors)).toBeUndefined();
    expect(extensionFlagTakesValueForInvocation(["--json"], "--source", descriptors)).toBeUndefined();
    expect(extensionFlagTakesValueForInvocation(["todos", "sync"], "--count", descriptors)).toBe(true);
    expect(extensionFlagTakesValueForInvocation(["todos", "sync"], "--token", descriptors)).toBe(true);
    // A declaration with its value name inline is found by the plain flag, and by its short spelling.
    const { descriptor, end } = findInvokedExtensionCommand(["--author", "todos", "todos", "sync", "todos"], descriptors)!;
    expect(end).toBe(4);
    // With something between the words of a longer command, the parser may have run that one.
    const nested = new Map(["build", "build run", "build run all"].map((command) => [command, { ...descriptor, command }]));
    const invoked = (...argv: string[]) => { const found = findInvokedExtensionCommand(argv, nested); return found && [found.descriptor.command, found.end, found.isAmbiguous]; };
    expect(invoked("build", "run", "spec")).toEqual(["build run", 2, false]);
    expect(invoked("build", "--json", "run", "spec")).toEqual(["build", 1, true]);
    expect(invoked("build", "spec")).toEqual(["build", 1, false]);
    expect(invoked("build", "--", "run")).toEqual(["build", 1, true]);
    expect(invoked("build", "--cache", "x", "run")).toEqual(["build", 1, true]);
    expect(invoked("build", "run", "--cache", "x", "all")).toEqual(["build run", 2, true]);
    expect(findInvokedExtensionCommand(["build", "--path", "run", "run"], new Map([["build run", descriptor]]))).toMatchObject({ isAmbiguous: true });
    expect(invoked("--json")).toBeUndefined();
    expect(invoked("list", "build")).toBeUndefined();
    for (const spelling of ["--from", "-F"]) {
      expect(findDeclaredExtensionFlag(descriptor, spelling)).toEqual({ takesValue: true, isPlain: true, spellings: ["--from", "-F"] });
    }
    expect(findDeclaredExtensionFlag(undefined, "--from")).toBeUndefined();
  });

  it("maps flattened aliases only within the same extension registration", () => {
    const aliases = buildCanonicalExtensionAliases(
      [
        { command: "csv-export export", layer: "project", name: "csv" },
        { command: "hot-reload reload", layer: "project", name: "hot-reload" },
        { command: "sync-sync", layer: "project", name: "sync" },
      ],
      [
        { command: "csv export", layer: "project", name: "csv" },
        { command: "hot reload", layer: "project", name: "other" },
        { command: "sync", layer: "project", name: "sync" },
      ],
    );

    expect([...aliases]).toEqual([
      ["csv-export export", "csv export"],
      ["sync-sync", "sync"],
    ]);
  });

  it("does not suggest retries for flags that were already provided", () => {
    const context = _testOnly.buildPmCliRecoveryContext(undefined, ["update", "pm-123", "--message", "done"], "Missing required option --message");

    expect(context.recovery).toEqual({
      attempted_command: "pm update pm-123 --message done",
      normalized_args: ["update", "pm-123", "--message", "done"],
      provided_fields: ["--message"],
    });
  });

  it("does not invent top-level retries from nested extension failures", () => {
    const context = _testOnly.buildPmCliRecoveryContext(
      undefined,
      ["todos", "import", "items.json"],
      'Command "todos import" failed in extension handler (extension_command_handler_failed:project:todos:todos import). Nested command failed: missing --limit',
    );

    expect(context.recovery).toEqual({
      attempted_command: "pm todos import items.json",
      normalized_args: ["todos", "import", "items.json"],
    });
  });

  it("keeps compact recovery payloads compact unless explain is requested", () => {
    const context = _testOnly.buildPmCliRecoveryContext(
      {
        code: "missing_required_option",
        recovery: {
          recovery_mode: "compact",
          missing: ["--message"],
          missing_required_fields: ["--message"],
          suggested_flags: ["--create-mode progressive", "--message"],
        },
      },
      ["create", "--json", "--title", "Strict task", "--description", "Needs message", "--type", "Task"],
      'Missing required option --message for type "Task"',
    );

    expect(context.recovery).toEqual({
      recovery_mode: "compact",
      missing: ["--message"],
      missing_required_fields: ["--message"],
      suggested_flags: ["--create-mode progressive", "--message"],
    });
  });

  it("sanitizes inherited history-redact recovery fields in compact and expanded modes", () => {
    const canary = "inherited-recovery-canary-864";
    for (const explain of [false, true]) {
      const invocationArgv = ["history-redact", "pm-example", `--literal=${canary}`, ...(explain ? ["--explain"] : [])];
      const context = _testOnly.buildPmCliRecoveryContext(
        {
          recovery: {
            recovery_mode: "compact",
            attempted_command: `pm history-redact pm-example --literal=${canary}`,
            normalized_args: ["history-redact", "pm-example", `--literal=${canary}`],
            suggested_retry: `pm history-redact pm-example --literal=${canary}`,
            suggested_retry_args: ["history-redact", "pm-example", `--literal=${canary}`],
          },
        },
        invocationArgv,
        "Invalid history-redact input",
      );

      expect(JSON.stringify(context)).not.toContain(canary);
      expect(context.recovery).toMatchObject({
        attempted_command: expect.stringContaining("--literal=[redacted]"),
        normalized_args: expect.arrayContaining(["--literal=[redacted]"]),
        suggested_retry: expect.stringContaining("--literal=[redacted]"),
        suggested_retry_args: expect.arrayContaining(["--literal=[redacted]"]),
      });
    }
  });

  it("renders a flag-typo refusal's history-redact attempt from the redacted invocation, as every history-redact refusal (Codex reviews on PR #1862)", () => {
    for (const code of ["flag_typo_requires_retry", "mutating_flag_typo_requires_retry"]) {
      const context = _testOnly.buildPmCliRecoveryContext(
        {
          code,
          recovery: {
            // A producer attempt in the typed spelling is replaced, so no typo exemption remains (Codex review on PR #1862).
            attempted_command: 'pm history-redact pm-example --literl "[redacted]"',
            normalized_args: ["history-redact", "pm-example", "--literal", "[redacted]"],
            provided_fields: ["--literal"],
            suggested_retry: 'pm history-redact pm-example --literal "[redacted]"',
          },
        },
        ["history-redact", "pm-example", "--literal", "typed-attempt-canary"],
        "Refusing to auto-correct option --literl",
      );
      expect(JSON.stringify(context), code).not.toContain("typed-attempt-canary");
      expect(context.recovery, code).toMatchObject({
        attempted_command: 'pm history-redact pm-example --literal "[redacted]"',
        provided_fields: ["--literal"],
        suggested_retry: expect.stringContaining("--literal"),
      });
    }
  });

  it("expands compact recovery payloads when explain is requested", () => {
    const context = _testOnly.buildPmCliRecoveryContext(
      {
        code: "missing_required_option",
        recovery: {
          recovery_mode: "compact",
          missing: ["--message"],
          missing_required_fields: ["--message"],
          suggested_flags: ["--create-mode progressive", "--message"],
        },
      },
      ["create", "--json", "--explain", "--title", "Strict task", "--description", "Needs message", "--type", "Task"],
      'Missing required option --message for type "Task"',
    );

    expect(context.recovery).toMatchObject({
      recovery_mode: "compact",
      attempted_command: 'pm create --json --explain --title "Strict task" --description "Needs message" --type Task',
      normalized_args: ["create", "--json", "--explain", "--title", "Strict task", "--description", "Needs message", "--type", "Task"],
      provided_fields: ["--json", "--explain", "--title", "--description", "--type"],
      missing: ["--message"],
      missing_required_fields: ["--message"],
      suggested_flags: ["--create-mode progressive", "--message"],
    });
  });

  it("keeps expected retry errors off the synchronous Sentry path by default", () => {
    const previous = process.env.PM_SENTRY_CAPTURE_EXPECTED_ERRORS;
    try {
      delete process.env.PM_SENTRY_CAPTURE_EXPECTED_ERRORS;
      expect(_testOnly.shouldLogHandledErrorToSentry(EXIT_CODE.USAGE)).toBe(false);
      expect(_testOnly.shouldLogHandledErrorToSentry(EXIT_CODE.NOT_FOUND)).toBe(false);
      expect(_testOnly.shouldLogHandledErrorToSentry(EXIT_CODE.CONFLICT)).toBe(false);
      expect(_testOnly.shouldLogHandledErrorToSentry(EXIT_CODE.GENERIC_FAILURE)).toBe(true);

      process.env.PM_SENTRY_CAPTURE_EXPECTED_ERRORS = "1";
      expect(_testOnly.shouldLogHandledErrorToSentry(EXIT_CODE.USAGE)).toBe(true);
    } finally {
      if (previous === undefined) {
        delete process.env.PM_SENTRY_CAPTURE_EXPECTED_ERRORS;
      } else {
        process.env.PM_SENTRY_CAPTURE_EXPECTED_ERRORS = previous;
      }
    }
  });

  it("logs handled expected errors to Sentry when explicitly opted in", async () => {
    const previous = process.env.PM_SENTRY_CAPTURE_EXPECTED_ERRORS;
    try {
      process.env.PM_SENTRY_CAPTURE_EXPECTED_ERRORS = "true";
      await expect(
        _testOnly.maybeLogHandledCliErrorToSentry({
          command: "list",
          error_code: "invalid_command_usage",
          error_category: "usage",
          exit_code: EXIT_CODE.USAGE,
          error_message: "expected usage error",
          command_resolution: "invalid_usage",
          resolution_stage: "parse",
        }),
      ).resolves.toBe(true);
    } finally {
      if (previous === undefined) {
        delete process.env.PM_SENTRY_CAPTURE_EXPECTED_ERRORS;
      } else {
        process.env.PM_SENTRY_CAPTURE_EXPECTED_ERRORS = previous;
      }
    }
  });

  it("accepts true-like Sentry expected-error capture environment values", () => {
    const previous = process.env.PM_SENTRY_CAPTURE_EXPECTED_ERRORS;
    try {
      process.env.PM_SENTRY_CAPTURE_EXPECTED_ERRORS = " YES ";
      expect(_testOnly.shouldLogHandledErrorToSentry(EXIT_CODE.USAGE)).toBe(true);
      process.env.PM_SENTRY_CAPTURE_EXPECTED_ERRORS = "off";
      expect(_testOnly.shouldLogHandledErrorToSentry(EXIT_CODE.USAGE)).toBe(false);
    } finally {
      if (previous === undefined) {
        delete process.env.PM_SENTRY_CAPTURE_EXPECTED_ERRORS;
      } else {
        process.env.PM_SENTRY_CAPTURE_EXPECTED_ERRORS = previous;
      }
    }
  });

  it("normalizes primitive error and telemetry helper inputs defensively", () => {
    expect(_testOnly.describeUnknownError(new Error("boom"))).toBe("boom");
    expect(_testOnly.describeUnknownError("plain failure")).toBe("Unknown failure");
    expect(_testOnly.inferMissingFieldsFromErrorMessage("missing --title, --type and --title")).toEqual(["--title", "--type"]);
    expect(_testOnly.inferMissingFieldsFromErrorMessage("missing title")).toBeUndefined();

    const record = {
      blank: "  ",
      name: "  Alice  ",
      disabled: false,
      count: 2.9,
      badCount: Number.NaN,
    };
    expect(_testOnly.readRecordString(record, "blank", "name")).toBe("Alice");
    expect(_testOnly.readRecordString(null, "name")).toBeUndefined();
    expect(_testOnly.readRecordBoolean(record, "disabled")).toBe(false);
    expect(_testOnly.readRecordBoolean(record, "missing")).toBeUndefined();
    expect(_testOnly.readRecordNumber(record, "count")).toBe(2);
    expect(_testOnly.readRecordNumber(record, "badCount")).toBeUndefined();

    expect(_testOnly.normalizeTelemetryCommandResolution(" Validation_Failed ")).toBe("validation_failed");
    expect(_testOnly.normalizeTelemetryCommandResolution("not-real")).toBeUndefined();
    expect(_testOnly.normalizeTelemetryResolutionStage("PARSE")).toBe("parse");
    expect(_testOnly.normalizeTelemetryResolutionStage("late")).toBeUndefined();
    expect(_testOnly.normalizeTelemetryErrorCategory(" Conflict ")).toBe("conflict");
    expect(_testOnly.normalizeTelemetryErrorCategory("other")).toBeUndefined();
  });

  it("reads true-like env flags case-insensitively", () => {
    const previous = process.env.PM_TEST_TRUE_LIKE;
    try {
      process.env.PM_TEST_TRUE_LIKE = " On ";
      expect(_testOnly.envFlagEnabled("PM_TEST_TRUE_LIKE")).toBe(true);
      process.env.PM_TEST_TRUE_LIKE = "0";
      expect(_testOnly.envFlagEnabled("PM_TEST_TRUE_LIKE")).toBe(false);
      delete process.env.PM_TEST_TRUE_LIKE;
      expect(_testOnly.envFlagEnabled("PM_TEST_TRUE_LIKE")).toBe(false);
    } finally {
      if (previous === undefined) {
        delete process.env.PM_TEST_TRUE_LIKE;
      } else {
        process.env.PM_TEST_TRUE_LIKE = previous;
      }
    }
  });

  it("covers linked-test retry and guidance helper empty inputs", () => {
    expect(buildLinkedTestQuotedRetryCommand(undefined)).toBeUndefined();
    expect(buildLinkedTestQuotedRetryCommand(["pm", "list", "--add", "command", "npm", "test"])).toBeUndefined();
    expect(buildLinkedTestQuotedRetryCommand(["pm", "test", "--add", "command", "npm", "test"])).toBeUndefined();
    expect(
      renderGuidanceMessage({
        title: "Needs input",
        happened: "A required value is missing.",
        required: "Provide the value.",
      }),
    ).toContain("Error: Needs input");
  });
});

describe("CLI bootstrap and usage helper tails", () => {
  it("verifies collection recovery item ids against the selected tracker", async () => {
    await withTempPmPath(async (context) => {
      const created = context.runCli(
        ["create", "--json", "--title", "Recovery target", "--description", "Existing item for usage recovery", "--type", "Task", "--status", "open"],
        { expectJson: true },
      );
      const itemId = (created.json as { item: { id: string } }).item.id;
      const previousArgv = process.argv;
      try {
        process.argv = ["node", "pm", "--pm-path", context.pmPath, "files", "add", itemId];
        const verified = await resolveCommanderUsageContext(new Error("error: too many arguments for 'files'. Expected 1 argument but got 2."), new Command("pm"), new Map());
        expect(verified.verifiedCollectionItemId).toBe(itemId);

        process.argv[process.argv.length - 1] = "pm-missing";
        const missing = await resolveCommanderUsageContext(new Error("error: too many arguments for 'files'. Expected 1 argument but got 2."), new Command("pm"), new Map());
        expect(missing.verifiedCollectionItemId).toBeUndefined();

        process.argv[process.argv.length - 2] = "list";
        const nonAdd = await resolveCommanderUsageContext(new Error("error: too many arguments for 'files'. Expected 1 argument but got 2."), new Command("pm"), new Map());
        expect(nonAdd.verifiedCollectionItemId).toBeUndefined();

        process.argv = ["node", "pm", "--pm-path", context.pmPath];
        const commandless = await resolveCommanderUsageContext(new Error("error: too many arguments"), new Command("pm"), new Map());
        expect(commandless.verifiedCollectionItemId).toBeUndefined();
      } finally {
        process.argv = previousArgv;
      }
    });
  });

  it("covers bootstrap normalization tie and value-consuming branches", () => {
    expect(listAliasPluralKeys("story")).toEqual(["storys", "stories"]);

    const repeated = coalesceRepeatedListFlags(["--title", "--literal-flag"], new Set(["--tag"]), new Set(["--title"]));
    expect(repeated.argv).toEqual(["--title", "--literal-flag"]);

    const normalized = normalizeBootstrapInvocation(["create", "--titel", "x"]);
    expect(normalized.trace.some((event) => event.reason === "flag_typo")).toBe(true);

    expect(stripGlobalBootstrapTokens(["create", "--title", "x"], new Set(["--json"]))).toEqual(["create", "--title", "x"]);
  });

  it("covers command usage ranking and package hint empty branches", async () => {
    const command = new Command("pm");
    command.exitOverride();
    command.command("alpha").option("--beta <value>").option("--bet <value>");
    command.command("beta").option("--alpha <value>");

    const previousArgv = process.argv;
    process.argv = ["node", "pm", "alpha", "--bta"];
    try {
      const emptyContext = await resolveCommanderUsageContext(new Error("error: unknown option '--bta'"), command, new Map());
      expect(emptyContext.commandName).toBe("alpha");
      expect(emptyContext.attemptedCommand).toBe("pm alpha --bta");
      expect(emptyContext.normalizedInvocationArgs).toEqual(["alpha", "--bta"]);
    } finally {
      process.argv = previousArgv;
    }

    process.argv = ["node", "pm", "alpha", "--bta"];
    const ranked = await formatCommanderUsageJson(new Error("error: unknown option '--bta'"), command, new Map());
    process.argv = previousArgv;
    expect(ranked).toContain("Unknown option --bta");

    process.argv = ["node", "pm", "unknown", "--help"];
    const message = await formatCommanderUsageMessage(new Error("error: unknown command 'unknown'"), command, new Map());
    process.argv = previousArgv;
    expect(message).toContain("Unknown command");

    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-commander-usage-"));
    const pmRoot = path.join(tempRoot, ".agents", "pm");
    const settingsPath = path.join(pmRoot, "settings.json");
    const typeRegistryModule = await import("../../../src/core/item/type-registry.js");
    const registrySpy = vi.spyOn(typeRegistryModule, "resolveItemTypeRegistry").mockReturnValue({ types: [] } as never);
    try {
      await mkdir(pmRoot, { recursive: true });
      await writeFile(settingsPath, `${JSON.stringify({ version: 1, id_prefix: "pm", item_format: "toon" })}\n`, "utf8");
      process.argv = ["node", "pm", "--pm-path", pmRoot, "alpha", "--bta"];
      const emptyTypes = await resolveCommanderUsageContext(new Error("error: unknown option '--bta'"), command, new Map());
      expect(emptyTypes.allowedTypes).toBe(BUILTIN_TYPE_HELP_VALUES);

      process.argv = ["node", "pm", "--no-extensions", "--pm-path", pmRoot, "alpha", "--bta"];
      await resolveCommanderUsageContext(new Error("error: unknown option '--bta'"), command, new Map());
      expect(registrySpy.mock.calls.at(-1)?.[1]).toBeUndefined();

      process.argv = ["node", "pm", "--pm-path", path.join(tempRoot, "missing"), "alpha", "--bta"];
      const missingSettings = await resolveCommanderUsageContext(new Error("error: unknown option '--bta'"), command, new Map());
      expect(missingSettings.allowedTypes).toBe(BUILTIN_TYPE_HELP_VALUES);
    } finally {
      registrySpy.mockRestore();
      process.argv = previousArgv;
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});

describe("CLI settings-read warning surfacing", () => {
  it.each(["usage", "help"])("accounts for preflight warnings emitted by the %s refusal handler", async (kind) => {
    await withTempPmPath(async (context) => {
      const previousExitCode = process.exitCode;
      const invocationArgv = kind === "help"
        ? ["--no-extensions", "missing-help-target", "--help", "--json", "--token-accounting"]
        : ["--no-extensions", "list", "--definitely-missing", "--json", "--token-accounting"];
      const errorContext = {
        error: { message: "error: unknown option '--definitely-missing'" }, invocationArgv,
        bootstrapGlobal: parseBootstrapGlobalOptions(invocationArgv), jsonErrors: true,
        bootstrapPmRoot: context.pmPath, attemptedCommand: "list",
        emitTelemetryCommandError: async () => ({ errorCategory: "usage", commandResolution: "invalid_usage" }),
      };
      try {
        const stderr = await captureStderrAsync(() => runWithPreflightWarnings(true, async () => {
          emitPreflightWarning("settings_read_invalid_schema", "Run pm health for remediation.");
          if (kind === "help") await _testOnly.handleUnknownHelpCommandError(errorContext as never, "commander.helpDisplayed");
          else await _testOnly.handleRunPmCliCommanderUsageError(errorContext as never, "commander.unknownOption");
        }));
        expect(process.exitCode).toBe(EXIT_CODE.USAGE);
        const { token_accounting: accounting, ...payload } = JSON.parse(stderr);
        expect(payload.warnings).toContain("settings_read_invalid_schema");
        expect(payload.warning_details).toEqual(expect.arrayContaining([expect.objectContaining({ code: "settings_read_invalid_schema" })]));
        const bytes = Buffer.byteLength(`${JSON.stringify(payload, null, 2)}\n`);
        expect(accounting.total_bytes).toBe(bytes);
        expect(accounting.accounting_receipt_bytes).toBe(Buffer.byteLength(stderr) - bytes);
      } finally { process.exitCode = previousExitCode; }
    });
  });

  it.each([
    ["--json"],
    ["--output-format", "json"],
    ["--format", "json"],
    ["--format=JSON"],
    ["--format", " json "],
  ])("preserves structured settings warnings with JSON output flags %j", async (...flags) => {
    await withTempPmPath(async (context) => {
      const settingsPath = path.join(context.pmPath, "settings.json");
      await writeFile(settingsPath, `${JSON.stringify({ version: 1, id_prefix: 123, item_format: "toon" })}\n`, "utf8");

      const result = context.runCli(["list", ...flags], { expectJson: true });
      expect(result.stderr).toContain("settings_read_invalid_schema");
      expect(result.stderr).toContain("run pm health for remediation");
      expect(JSON.parse(result.stderr)).toMatchObject({
        type: "warning",
        warnings: ["settings_read_invalid_schema"],
        warning_details: [{ code: "settings_read_invalid_schema", message: expect.stringContaining("run pm health for remediation") }],
      });
      // stdout stays clean machine-readable JSON despite the stderr warning.
      expect(result.code).toBe(0);
      expect(result.stdout).not.toContain("settings_read_invalid_schema");
      expect(() => JSON.parse(result.stdout)).not.toThrow();
    });
  });

  it("surfaces settings_read_invalid_json on stderr when settings.json is not parseable", async () => {
    await withTempPmPath(async (context) => {
      const settingsPath = path.join(context.pmPath, "settings.json");
      await writeFile(settingsPath, '{ "version": 1, "id_prefix":', "utf8");

      const result = context.runCli(["list"]);
      expect(result.stderr).toContain("settings_read_invalid_json");
      expect(result.stderr).toContain("run pm health for remediation");
      expect(result.stdout).not.toContain("settings_read_invalid_json");
    });
  });

  it("surfaces the warning even with --no-extensions (the common safe mode)", async () => {
    await withTempPmPath(async (context) => {
      const settingsPath = path.join(context.pmPath, "settings.json");
      await writeFile(settingsPath, `${JSON.stringify({ version: 1, id_prefix: 123, item_format: "toon" })}\n`, "utf8");

      const result = context.runCli(["--no-extensions", "list", "--json"], {
        expectJson: true,
      });
      expect(result.stderr).toContain("settings_read_invalid_schema");
      expect(result.code).toBe(0);
      expect(() => JSON.parse(result.stdout)).not.toThrow();
    });
  });
});

const CALENDAR_VERSION_PATTERN = /^\d{4}\.\d+\.\d+(?:-\d+)?$/;

describe("CLI bootstrap entrypoints", () => {
  it("covers the direct cli.ts fast-version entrypoint and exported startup helpers", async () => {
    const previousArgv = process.argv;
    const previousExitCode = process.exitCode;
    const previousDisableCompileCache = process.env.PM_CLI_DISABLE_COMPILE_CACHE;
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-cli-entry-"));
    const nested = path.join(tempRoot, "nested", "child.js");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    try {
      await writeFile(path.join(tempRoot, "package.json"), JSON.stringify({ version: "9.8.7" }), "utf8");
      await writeFile(nested, "", "utf8").catch(async () => {
        const { mkdir } = await import("node:fs/promises");
        await mkdir(path.dirname(nested), { recursive: true });
        await writeFile(nested, "", "utf8");
      });

      process.argv = ["node", "pm", "--no-extensions", "--version"];
      const cliModule = await importFreshSourceModule<typeof CliEntrypointModule>("cli.js", "entryFastVersion");

      expect(
        logSpy.mock.calls
          .map((call) => String(call[0]))
          .join("")
          .trim(),
      ).toMatch(CALENDAR_VERSION_PATTERN);
      expect(cliModule._testOnly.findPackageJson(nested)).toBe(path.join(tempRoot, "package.json"));
      expect(cliModule._testOnly.findPackageJson(path.parse(tempRoot).root)).toBeUndefined();
      expect(cliModule._testOnly.readPackageVersionForPath(nested)).toBe("9.8.7");

      const missingVersionRoot = await mkdtemp(path.join(os.tmpdir(), "pm-cli-version-missing-"));
      const invalidJsonRoot = await mkdtemp(path.join(os.tmpdir(), "pm-cli-version-invalid-"));
      await mkdir(path.join(missingVersionRoot, "nested"), { recursive: true });
      await mkdir(path.join(invalidJsonRoot, "nested"), { recursive: true });
      await writeFile(path.join(missingVersionRoot, "package.json"), JSON.stringify({ name: "no-version" }), "utf8");
      await writeFile(path.join(invalidJsonRoot, "package.json"), "{", "utf8");
      try {
        expect(cliModule._testOnly.readPackageVersionForPath(path.join(missingVersionRoot, "nested", "cli.js"))).toBeUndefined();
        expect(cliModule._testOnly.readPackageVersionForPath(path.join(invalidJsonRoot, "nested", "cli.js"))).toBeUndefined();
      } finally {
        await rm(missingVersionRoot, { recursive: true, force: true });
        await rm(invalidJsonRoot, { recursive: true, force: true });
      }

      logSpy.mockClear();
      process.argv = ["node", "pm", "--no-extensions", "-V"];
      expect(cliModule._testOnly.printFastVersionIfRequested()).toBe(true);
      expect(
        logSpy.mock.calls
          .map((call) => String(call[0]))
          .join("")
          .trim(),
      ).toMatch(CALENDAR_VERSION_PATTERN);

      process.argv = ["node", "pm", "--no-extensions", "--version", "--json"];
      expect(cliModule._testOnly.printFastVersionIfRequested()).toBe(false);
      expect(cliModule._testOnly.readPackageVersionForPath(path.parse(tempRoot).root)).toBeUndefined();

      const existsSpy = vi.spyOn(fs, "existsSync").mockReturnValue(false);
      try {
        process.argv = ["node", "pm", "--version"];
        expect(cliModule._testOnly.printFastVersionIfRequested()).toBe(false);
      } finally {
        existsSpy.mockRestore();
      }

      process.env.PM_CLI_DISABLE_COMPILE_CACHE = "1";
      expect(cliModule._testOnly.enableNodeCompileCache()).toBeUndefined();

      // Exercise the non-getuid cache-key fallback (os.userInfo username) without disabling caching.
      delete process.env.PM_CLI_DISABLE_COMPILE_CACHE;
      const originalGetuid = process.getuid;
      try {
        Object.defineProperty(process, "getuid", {
          value: undefined,
          configurable: true,
        });
        expect(cliModule._testOnly.enableNodeCompileCache()).toBeUndefined();
      } finally {
        Object.defineProperty(process, "getuid", {
          value: originalGetuid,
          configurable: true,
        });
      }
      process.env.PM_CLI_DISABLE_COMPILE_CACHE = "1";
    } finally {
      logSpy.mockRestore();
      process.argv = previousArgv;
      process.exitCode = previousExitCode;
      if (previousDisableCompileCache === undefined) {
        delete process.env.PM_CLI_DISABLE_COMPILE_CACHE;
      } else {
        process.env.PM_CLI_DISABLE_COMPILE_CACHE = previousDisableCompileCache;
      }
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("uses the direct cli entrypoint fast path for --version with --no-extensions", async () => {
    await withTempPmPath(async (context) => {
      const result = context.runCli(["--no-extensions", "--version"]);
      expect(result.code).toBe(EXIT_CODE.SUCCESS);
      expect(result.stdout.trim()).toMatch(CALENDAR_VERSION_PATTERN);
      expect(result.stderr).toBe("");
    });
  });

  it("covers CLI main package-root environment guard branches", async () => {
    const previousPackageRoot = process.env.PM_CLI_PACKAGE_ROOT;
    try {
      process.env.PM_CLI_PACKAGE_ROOT = " ";
      await importFreshSourceModule<{
        runPmCli: (argv: string[]) => Promise<void>;
      }>("cli/main.js", "packageRootBlank");
      expect(process.env.PM_CLI_PACKAGE_ROOT?.trim()).not.toBe("");

      process.env.PM_CLI_PACKAGE_ROOT = "/tmp/existing-pm-package-root";
      await importFreshSourceModule<{
        runPmCli: (argv: string[]) => Promise<void>;
      }>("cli/main.js", "packageRootPresent");
      expect(process.env.PM_CLI_PACKAGE_ROOT).toBe("/tmp/existing-pm-package-root");
    } finally {
      if (previousPackageRoot === undefined) {
        delete process.env.PM_CLI_PACKAGE_ROOT;
      } else {
        process.env.PM_CLI_PACKAGE_ROOT = previousPackageRoot;
      }
    }
  });

  it("falls through the direct cli.ts entrypoint when fast-version arguments do not match", async () => {
    await withTempPmPath(async (context) => {
      const previousArgv = process.argv;
      const previousExitCode = process.exitCode;
      const changedEnvKeys = Object.keys(context.env).filter((key) => context.env[key] !== process.env[key]);
      const previousEnv = new Map(changedEnvKeys.map((key) => [key, process.env[key]]));
      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      try {
        for (const key of changedEnvKeys) {
          const value = context.env[key];
          if (value === undefined) {
            delete process.env[key];
          } else {
            process.env[key] = value;
          }
        }
        process.argv = ["node", path.resolve("src/cli.ts"), "--no-extensions", "--json", "--version"];
        process.exitCode = undefined;
        await importFreshSourceModule<typeof CliEntrypointModule>("cli.js", "entryFallthrough");

        expect(process.exitCode ?? EXIT_CODE.SUCCESS).toBe(EXIT_CODE.SUCCESS);
        expect(
          stdoutSpy.mock.calls
            .map((call) => String(call[0]))
            .join("")
            .trim(),
        ).toMatch(CALENDAR_VERSION_PATTERN);
        expect(stderrSpy).not.toHaveBeenCalled();
      } finally {
        stdoutSpy.mockRestore();
        stderrSpy.mockRestore();
        process.argv = previousArgv;
        process.exitCode = previousExitCode;
        for (const key of changedEnvKeys) {
          const value = previousEnv.get(key);
          if (value === undefined) {
            delete process.env[key];
          } else {
            process.env[key] = value;
          }
        }
      }
    });
  });

  it("renders unknown help requests through runPmCli in-process bootstrap handling", { timeout: 60_000 }, async () => {
    await withTempPmPath(async (context) => {
      const result = await context.runCliInProcess(["--json", "definitely-missing", "--help"]);
      expect(result.code).toBe(EXIT_CODE.USAGE);
      expect(result.stdout).toBe("");
      const payload = JSON.parse(result.stderr);
      expect(payload).toMatchObject({
        code: "unknown_command",
        title: "Unknown command definitely-missing",
        recovery: expect.objectContaining({
          attempted_command: "pm --json definitely-missing --help",
        }),
      });
    });
  });

  it("refuses bootstrap flag typo corrections until the user retries explicitly", async () => {
    await withTempPmPath(async (context) => {
      const result = await context.runCliInProcess(["create", "--titel", "Needs explicit retry"], { preserveDefaultMutationOutput: true });
      expect(result.code).toBe(EXIT_CODE.USAGE);
      expect(result.stderr).toContain("Refusing to auto-correct mutating option --titel to --title");
      expect(result.stderr).toContain("pm create --title");
    });
  });

  it("drives source runPmCli success and parse-error rendering branches", async () => {
    await withTempPmPath(async (context) => {
      const version = await runSourceCli(["--no-extensions", "--version"], context.env);
      expect(version).toMatchObject({
        code: EXIT_CODE.SUCCESS,
        stderr: "",
      });
      expect(version.stdout.trim()).toMatch(CALENDAR_VERSION_PATTERN);

      const help = await runSourceCli(["--no-extensions", "list", "--help"], context.env);
      expect(help.code).toBe(EXIT_CODE.SUCCESS);
      expect(help.stdout).toContain("Usage: pm list");
      expect(help.stderr).toBe("");

      const bareHelp = await runSourceCli([], context.env);
      expect(bareHelp.code).toBe(EXIT_CODE.SUCCESS);
      expect(bareHelp.stdout).toContain("Usage: pm");
      expect(bareHelp.stderr).toBe("");

      const fullHelp = await runSourceCli(
        ["--no-extensions", "--all"],
        context.env,
      );
      expect(fullHelp.code).toBe(EXIT_CODE.SUCCESS);
      expect(fullHelp.stdout).toContain("Usage: pm");
      expect(fullHelp.stderr).toBe("");

      const jsonHelp = await runSourceCli(["--json", "--help"], context.env);
      expect(jsonHelp.code).toBe(EXIT_CODE.SUCCESS);
      expect(jsonHelp.stdout).toContain('"format": "pm_help_v1"');
      expect(jsonHelp.stderr).toBe("");

      const typo = await runSourceCli(["--no-extensions", "--json", "create", "--titel", "Needs retry"], context.env);
      expect(typo.code).toBe(EXIT_CODE.USAGE);
      expect(typo.stdout).toBe("");
      const typoPayload = JSON.parse(typo.stderr);
      expect(typoPayload).toMatchObject({
        code: "mutating_flag_typo_requires_retry",
        recovery: {
          // GH-1855: the attempt is echoed as typed; only the retry is corrected.
          attempted_command: 'pm --no-extensions --json create --titel "Needs retry"',
          suggested_retry: 'pm --no-extensions --json create --title "Needs retry"',
        },
      });

      const commander = await runSourceCli(["--no-extensions", "--json", "list", "--definitely-not-real"], context.env);
      expect(commander.code).toBe(EXIT_CODE.USAGE);
      expect(commander.stdout).toBe("");
      const commanderPayload = JSON.parse(commander.stderr);
      expect(commanderPayload).toMatchObject({
        code: "unknown_option",
        recovery: expect.objectContaining({
          attempted_command: "pm --no-extensions --json list --definitely-not-real",
          normalized_args: ["--no-extensions", "--json", "list", "--definitely-not-real"],
          provided_fields: ["--no-extensions", "--json", "--definitely-not-real"],
        }),
      });

      const accountedMissingItem = await runSourceCli(["--no-extensions", "--json", "--lean", "get", "--token-accounting", "pm-does-not-exist"], context.env);
      expect(accountedMissingItem.code).toBe(EXIT_CODE.NOT_FOUND);
      expect(JSON.parse(accountedMissingItem.stderr)).toMatchObject({
        token_accounting: {
          measurement_scope: "output_before_token_accounting",
        },
      });

      const nonJsonCommander = await runSourceCli(["--no-extensions", "list", "--definitely-not-real"], {
        ...context.env,
        PM_SENTRY_CAPTURE_EXPECTED_ERRORS: "true",
      });
      expect(nonJsonCommander.code).toBe(EXIT_CODE.USAGE);
      expect(nonJsonCommander.stdout).toBe("");
      expect(nonJsonCommander.stderr).toContain("Unknown option");
      expect(nonJsonCommander.stderr).toContain("attempted_command: pm --no-extensions list --definitely-not-real");

      const commanderWithRecoveryDiscovery = await runSourceCli(["--json", "list", "--definitely-not-real"], context.env);
      expect(commanderWithRecoveryDiscovery.code).toBe(EXIT_CODE.USAGE);
      expect(commanderWithRecoveryDiscovery.stdout).toBe("");
      expect(JSON.parse(commanderWithRecoveryDiscovery.stderr)).toMatchObject({
        code: "unknown_option",
      });

      const unknownHelp = await runSourceCli(["--no-extensions", "definitely-missing", "--help"], context.env);
      expect(unknownHelp.code).toBe(EXIT_CODE.USAGE);
      expect(unknownHelp.stdout).toBe("");
      expect(unknownHelp.stderr).toContain("Unknown command definitely-missing");

      const partialHelpPath = await runSourceCli(
        ["help", "package", "definitely-missing"],
        context.env,
      );
      expect(partialHelpPath.code).toBe(EXIT_CODE.USAGE);
      expect(partialHelpPath.stdout).toBe("");
      expect(partialHelpPath.stderr).toContain("Unknown command");

      const positionalActionHelp = await runSourceCli(
        ["plan", "create", "--help"],
        context.env,
      );
      expect(positionalActionHelp.code).toBe(EXIT_CODE.SUCCESS);
      expect(positionalActionHelp.stdout).toContain("Usage: pm plan");
      expect(positionalActionHelp.stderr).toBe("");

      const reportedUnknownHelp = await runSourceCli(["--no-extensions", "definitely-missing", "--help"], {
        ...context.env,
        PM_SENTRY_CAPTURE_EXPECTED_ERRORS: "true",
      });
      expect(reportedUnknownHelp.code).toBe(EXIT_CODE.USAGE);
      expect(reportedUnknownHelp.stdout).toBe("");
      expect(reportedUnknownHelp.stderr).toContain("Unknown command definitely-missing");

      const leanUnknownHelp = await runSourceCli(
        ["--no-extensions", "--json", "--lean", "definitely-missing", "--help"],
        context.env,
      );
      expect(leanUnknownHelp.code).toBe(EXIT_CODE.USAGE);
      expect(leanUnknownHelp.stdout).toBe("");
      expect(JSON.parse(leanUnknownHelp.stderr)).toMatchObject({
        code: "unknown_command",
        title: "Unknown command definitely-missing",
      });

      const missingItem = await runSourceCli(["--no-extensions", "get", "pm-does-not-exist"], {
        ...context.env,
        PM_SENTRY_CAPTURE_EXPECTED_ERRORS: "true",
      });
      expect(missingItem.code).toBe(EXIT_CODE.NOT_FOUND);
      expect(missingItem.stdout).toBe("");
      expect(missingItem.stderr).toContain("Error: Item ID not found");
      expect(missingItem.stderr).toContain("attempted_command: pm --no-extensions get pm-does-not-exist");
    });
  });

  it("renders invalid reproducible process configuration at the public CLI boundary", async () => {
    const result = await runSourceCli(["--json", "--version"], {
      ...process.env,
      PM_CLOCK: "2026-08-22T12:00:00.000Z",
      PM_SEED: undefined,
    });

    expect(result.code).toBe(EXIT_CODE.USAGE);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toMatchObject({
      code: "invalid_reproducible_process_environment",
      exit_code: EXIT_CODE.USAGE,
      recovery: { missing_required_fields: ["PM_SEED"] },
    });
  });

  it("attributes early machine-readable failures on a TTY using their bootstrap flags", async () => {
    const previousEnv = process.env;
    const previousExitCode = process.exitCode;
    const descriptors = [process.stdin, process.stdout].map((stream) => Object.getOwnPropertyDescriptor(stream, "isTTY"));
    const helpers = await import("../../../src/core/sentry/helpers.js");
    const contextSpy = vi.spyOn(helpers, "sentrySetCommandContext").mockImplementation(() => {});
    const logSpy = vi.spyOn(helpers, "sentryLogCliUsageError").mockImplementation(() => {});
    try {
      process.env = { ...previousEnv, PM_SENTRY_DISABLED: "1", PM_TELEMETRY_DISABLED: "1" };
      for (const key of ["VITEST", "VITEST_WORKER_ID", "NODE_TEST_CONTEXT", "NODE_ENV", "CI", "PM_TELEMETRY_SOURCE_CONTEXT"]) delete process.env[key];
      for (const stream of [process.stdin, process.stdout]) Object.defineProperty(stream, "isTTY", { configurable: true, value: true });
      for (const bootstrapGlobal of [{ json: true }, { quiet: true }]) {
        await captureStderrAsync(() => _testOnly.handleGenericRunPmCliError({
          error: new Error("early failure"), attemptedCommand: "probe", bootstrapGlobal: bootstrapGlobal as never,
          emitTelemetryCommandError: async () => ({ errorCategory: "runtime", commandResolution: "runtime_failed" }),
        }));
        expect(contextSpy).toHaveBeenLastCalledWith("probe", [], {}, expect.objectContaining({ source_context: "automation" }));
        await _testOnly.maybeLogHandledCliErrorToSentry({ command: "probe", error_code: "early_fault", error_category: "runtime", exit_code: 1, error_message: "early failure" }, bootstrapGlobal as never);
        expect(logSpy).toHaveBeenLastCalledWith(expect.objectContaining({ source_context: "automation" }));
      }
    } finally {
      contextSpy.mockRestore();
      logSpy.mockRestore();
      process.env = previousEnv;
      process.exitCode = previousExitCode;
      [process.stdin, process.stdout].forEach((stream, index) => {
        const descriptor = descriptors[index];
        if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
        else delete (stream as { isTTY?: boolean }).isTTY;
      });
    }
  });

  it("renders generic runPmCli failures through JSON and display handlers", async () => {
    const previousExitCode = process.exitCode;
    const emitTelemetryCommandError = vi.fn(async () => ({
      errorCategory: "runtime" as const,
      commandResolution: "runtime_failed" as const,
    }));
    try {
      const jsonStderr = await captureStderrAsync(async () => {
        await _testOnly.handleGenericRunPmCliError({
          error: new Error("generic extension failure"),
          attemptedCommand: "boom",
          bootstrapGlobal: { json: true } as never,
          emitTelemetryCommandError,
        });
      });
      expect(process.exitCode).toBe(EXIT_CODE.GENERIC_FAILURE);
      expect(emitTelemetryCommandError).toHaveBeenCalledWith(
        expect.objectContaining({
          command: "boom",
          errorCode: "unknown_error",
          errorMessage: "generic extension failure",
          exitCode: EXIT_CODE.GENERIC_FAILURE,
          resolutionStage: "execute",
        }),
      );
      expect(JSON.parse(jsonStderr)).toMatchObject({
        code: "unknown_error",
        title: "Unhandled error",
        exit_code: EXIT_CODE.GENERIC_FAILURE,
      });

      const displayStderr = await captureStderrAsync(async () => {
        await _testOnly.handleGenericRunPmCliError({
          error: "string failure",
          attemptedCommand: "boom",
          bootstrapGlobal: { json: false } as never,
          emitTelemetryCommandError,
        });
      });
      expect(displayStderr.trim()).toBe("Unknown failure");

      const reportingFailureStderr = await captureStderrAsync(async () => {
        await _testOnly.handleGenericRunPmCliError({
          error: new Error("visible before telemetry"),
          attemptedCommand: "boom",
          bootstrapGlobal: { json: false } as never,
          emitTelemetryCommandError: vi.fn(async () => {
            throw new Error("telemetry stalled");
          }),
        });
      });
      expect(reportingFailureStderr).toContain("visible before telemetry");
      expect(reportingFailureStderr).toContain("Failed to report error: telemetry stalled");
      expect(reportingFailureStderr.indexOf("visible before telemetry")).toBeLessThan(reportingFailureStderr.indexOf("Failed to report error: telemetry stalled"));
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it("covers parseAsync numeric/help/generic catch branches in runPmCli", async () => {
    await withTempPmPath(async (context) => {
      const parseSpy = vi.spyOn(Command.prototype, "parseAsync");
      const helpJsonModule = await import("../../../src/cli/help-json-payload.js");
      const bootstrapHelpSpy = vi.spyOn(helpJsonModule, "maybeRenderBootstrapJsonHelp");
      try {
        parseSpy.mockRejectedValueOnce({
          exitCode: 2.8,
          message: "numeric path",
        });
        const numeric = await runSourceCli(["--no-extensions", "list"], context.env);
        expect(numeric.code).toBe(2);
        expect(numeric.stderr).toContain("Command failed");

        parseSpy.mockRejectedValueOnce({
          code: undefined,
          message: "(outputHelp)",
        });
        const helpFallback = await runSourceCli(["--no-extensions", "list", "--help"], { ...context.env, PM_SENTRY_CAPTURE_EXPECTED_ERRORS: "true" });
        expect(helpFallback.code).toBe(EXIT_CODE.SUCCESS);

        parseSpy.mockRejectedValueOnce({ code: "commander.helpDisplayed" });
        const helpNoMessage = await runSourceCli(["--no-extensions", "list", "--help"], context.env);
        expect(helpNoMessage.code).toBe(EXIT_CODE.SUCCESS);

        bootstrapHelpSpy.mockResolvedValueOnce(false);
        parseSpy.mockRejectedValueOnce({
          code: "commander.helpDisplayed",
          message: "(outputHelp)",
        });
        const jsonHelpFallback = await runSourceCli(["--json", "list", "--help"], { ...context.env, PM_SENTRY_CAPTURE_EXPECTED_ERRORS: "true" });
        expect(jsonHelpFallback.code).toBe(EXIT_CODE.SUCCESS);

        parseSpy.mockRejectedValueOnce(new Error("parse exploded"));
        const generic = await runSourceCli(["--no-extensions", "list"], context.env);
        expect(generic.code).toBe(EXIT_CODE.GENERIC_FAILURE);
        expect(generic.stderr).toContain("parse exploded");
      } finally {
        bootstrapHelpSpy.mockRestore();
        parseSpy.mockRestore();
      }
    });
  });

  it("renders empty invocation author overrides through the central usage handler", async () => {
    await withTempPmPath(async (context) => {
      const result = await runSourceCli(["--json", "--author=", "list"], context.env);

      expect(result.code).toBe(EXIT_CODE.USAGE);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("--author requires a non-empty value");
      expect(JSON.parse(result.stderr)).toMatchObject({
        code: "missing_required_argument",
        next_steps: ["Pass an explicit author identifier with --author <id>."],
      });

      const missingValue = await runSourceCli(["--author", "--json", "list"], context.env);
      expect(missingValue.code).toBe(EXIT_CODE.USAGE);
      expect(JSON.parse(missingValue.stderr)).toMatchObject({
        code: "missing_required_argument",
      });
    });
  });

  it("surfaces hook and flush reporting failures in generic error handling", async () => {
    const previousExitCode = process.exitCode;
    const sentryHelpers = await import("../../../src/core/sentry/helpers.js");
    const extensions = await import("../../../src/core/extensions/index.js");
    const clearSpy = vi.spyOn(extensions, "clearActiveExtensionHooks").mockImplementationOnce(() => {
      throw new Error("clear hooks failed");
    });
    const flushSpy = vi.spyOn(sentryHelpers, "sentryFlush").mockRejectedValueOnce(new Error("flush failed"));
    try {
      const stderr = await captureStderrAsync(async () => {
        await _testOnly.handleGenericRunPmCliError({
          error: new Error("generic failure"),
          attemptedCommand: "boom",
          bootstrapGlobal: { json: false } as never,
          emitTelemetryCommandError: vi.fn(async () => ({
            errorCategory: "runtime" as const,
            commandResolution: "runtime_failed" as const,
          })),
        });
      });
      expect(stderr).toContain("Failed to run error hooks: clear hooks failed");
      expect(stderr).toContain("Failed to flush error reporting: flush failed");
    } finally {
      clearSpy.mockRestore();
      flushSpy.mockRestore();
      process.exitCode = previousExitCode;
    }
  });
});

describe("CLI main bootstrap helper coverage", () => {
  it("selects core command families and auxiliary registration gates from bootstrap argv", () => {
    expect(_testOnly.resolveCoreCommandRegistrationSelection(["--version"])).toEqual({
      setup: false,
      listQuery: false,
      mutation: false,
      operation: false,
    });
    expect(_testOnly.resolveCoreCommandRegistrationSelection([])).toMatchObject({
      setup: true,
      listQuery: true,
      mutation: true,
      operation: true,
    });
    expect(_testOnly.resolveCoreCommandRegistrationSelection(["--json", "ctx"])).toMatchObject({
      listQuery: true,
      targetCommandName: "ctx",
    });
    expect(_testOnly.resolveCoreCommandRegistrationSelection(["config"])).toEqual({
      setup: true,
      listQuery: false,
      mutation: false,
      operation: false,
      targetCommandName: "config",
    });
    expect(_testOnly.resolveCoreCommandRegistrationSelection(["create"])).toMatchObject({
      mutation: true,
      targetCommandName: "create",
    });
    expect(_testOnly.resolveCoreCommandRegistrationSelection(["health"])).toMatchObject({
      operation: true,
      targetCommandName: "health",
    });
    expect(_testOnly.resolveCoreCommandRegistrationSelection(["--json"])).toMatchObject({
      setup: true,
      listQuery: true,
      mutation: true,
      operation: true,
    });
    expect(_testOnly.resolveCoreCommandRegistrationSelection(["unknown"])).toMatchObject({
      setup: true,
      listQuery: true,
      mutation: true,
      operation: true,
    });

    expect(_testOnly.shouldAttachRichHelpTextForInvocation([])).toBe(true);
    expect(_testOnly.shouldAttachRichHelpTextForInvocation(["create", "--help"])).toBe(true);
    expect(_testOnly.shouldAttachRichHelpTextForInvocation(["--explain"])).toBe(true);
    expect(_testOnly.shouldAttachRichHelpTextForInvocation(["--json", "--explain"])).toBe(true);
    expect(_testOnly.shouldAttachRichHelpTextForInvocation(["create"])).toBe(false);
    expect(_testOnly.shouldRegisterDynamicExtensionPaths(new Command(), ["--version"])).toBe(false);
    expect(_testOnly.shouldRegisterDynamicExtensionPaths(new Command(), ["create"])).toBe(true);
    expect(_testOnly.shouldRegisterDynamicExtensionPaths(new Command(), ["--help"])).toBe(true);
    expect(_testOnly.shouldRegisterDynamicExtensionPaths(new Command(), [])).toBe(false);
    expect(_testOnly.shouldRegisterRuntimeSchemaFlags(["create"])).toBe(true);
    expect(_testOnly.shouldRegisterRuntimeSchemaFlags(["templates", "save"])).toBe(true);
    expect(_testOnly.shouldRegisterRuntimeSchemaFlags(["health"])).toBe(false);
    expect(_testOnly.shouldRegisterRuntimeSchemaFlags(["--json"])).toBe(false);
    expect(_testOnly.shouldRegisterRuntimeSchemaFlags(["-V"])).toBe(false);
  });

  it("builds activation probes and extension activation decisions", () => {
    expect(_testOnly.collectLeadingCommandArgs(["daily", "--json", "ignored"])).toEqual(["daily"]);
    expect(_testOnly.collectLeadingCommandArgs([" ", "sub command"])).toEqual(["sub command"]);
    expect(
      _testOnly.collectActivationCommandCandidates({
        commandPath: "standup",
        commandArgs: ["daily", "--json"],
      }),
    ).toEqual(["standup", "standup daily"]);
    expect(_testOnly.buildBootstrapActivationProbe(["--json", "standup", "daily"])).toEqual({
      commandPath: "standup",
      commandArgs: ["daily"],
      allowCommandPrefixMatch: false,
    });
    expect(_testOnly.buildBootstrapActivationProbe(["standup", "daily", "--help"])).toEqual({
      commandPath: "standup",
      commandArgs: ["daily"],
      allowCommandPrefixMatch: true,
    });
    expect(_testOnly.buildBootstrapActivationProbe(["--json"])).toEqual({});
    expect(_testOnly.commandPathNeedsSearchExtensions("search-advanced")).toBe(true);
    expect(_testOnly.commandPathNeedsSearchExtensions("list")).toBe(false);
    expect(
      _testOnly.commandPathNeedsTemplateExtensions({
        commandPath: "create",
        commandArgs: ["--template=bug"],
      }),
    ).toBe(true);
    expect(
      _testOnly.commandPathNeedsTemplateExtensions({
        commandPath: "create",
        commandArgs: ["--template", "bug"],
      }),
    ).toBe(true);
    expect(
      _testOnly.commandPathNeedsTemplateExtensions({
        commandPath: "create",
        commandArgs: ["--title", "bug"],
      }),
    ).toBe(false);

    const extension = (overrides: Record<string, unknown>) => ({
      layer: "project",
      name: "ext",
      root: "/tmp/ext",
      manifest_path: "/tmp/ext/pm-package.json",
      manifest: { name: "ext", version: "1.0.0" },
      commands: [],
      ...overrides,
    });
    expect(_testOnly.hasGlobalExtensionContributions({ schema_version: 1 })).toBe(false);
    expect(
      _testOnly.hasGlobalExtensionContributions({
        schema_version: 1,
        hooks: ["before_command"],
        preflight_overrides: 0,
        item_types: [],
        item_fields: [],
        relationship_kinds: [],
        service_overrides: [],
        renderer_overrides: [],
        renderer_ownership: [],
      }),
    ).toBe(true);
    expect(
      _testOnly.hasGlobalExtensionContributions({
        schema_version: 1,
        assurance_providers: ["quality"],
      }),
    ).toBe(true);
    expect(
      _testOnly.extensionNeedsActivationForProbe(
        extension({
          capabilities: ["hooks"],
          contributions: { schema_version: 1, hooks: ["before_command"] },
        }),
        { commandPath: "list" },
      ),
    ).toBe(true);
    expect(
      _testOnly.extensionNeedsActivationForProbe(
        extension({
          capabilities: ["commands"],
          contributions: {
            schema_version: 1,
            commands: ["list"],
          },
        }),
        { commandPath: "list" },
      ),
    ).toBe(true);
    expect(
      _testOnly.extensionNeedsActivationForProbe(extension({ activation: { commands: ["standup"] }, capabilities: [] }), { commandPath: "standup", commandArgs: ["daily"] }),
    ).toBe(true);
    expect(
      _testOnly.extensionNeedsActivationForProbe(
        extension({
          activation: { commands: ["templates"] },
          capabilities: [],
        }),
        { commandPath: "create", commandArgs: ["--template"] },
      ),
    ).toBe(true);
    expect(
      _testOnly.extensionNeedsActivationForProbe(extension({ activation: { commands: ["standup"] }, capabilities: [] }), {
        commandPath: "list",
      }),
    ).toBe(false);
    expect(_testOnly.extensionNeedsActivationForProbe(extension({ capabilities: ["search"] }), { commandPath: "search" })).toBe(true);
    expect(
      _testOnly.extensionNeedsActivationForProbe(extension({ capabilities: ["importers"] }), {
        commandPath: "import",
        allowCommandPrefixMatch: true,
      }),
    ).toBe(true);
    // Importers register import/export command handlers, so a pure-importers
    // extension without declared activation commands must activate on direct
    // invocation too (not only on a help prefix) or its command never dispatches.
    expect(
      _testOnly.extensionNeedsActivationForProbe(extension({ capabilities: ["importers"] }), {
        commandPath: "tickets",
        commandArgs: ["import"],
      }),
    ).toBe(true);
    // search + command-bearing capabilities: the search gate must not shadow the
    // conservative `commands` activation when the invoked command is not a
    // built-in search command (pm-nacb).
    expect(
      _testOnly.extensionNeedsActivationForProbe(extension({ capabilities: ["search", "commands"] }), {
        commandPath: "kanban",
        commandArgs: ["board", "ping"],
      }),
    ).toBe(true);
    // A pure search provider (no command-bearing capability) stays scoped to the
    // built-in search commands and is not activated for unrelated commands.
    expect(_testOnly.extensionNeedsActivationForProbe(extension({ capabilities: ["search"] }), { commandPath: "list" })).toBe(false);
    expect(_testOnly.discoveryNeedsActivationForProbe({ effective: [], warnings: [] }, { commandPath: "search" })).toBe(false);
    expect(
      _testOnly.discoveryNeedsActivationForProbe(
        {
          effective: [extension({ capabilities: ["services"] })],
          warnings: [],
        },
        {},
      ),
    ).toBe(true);
    expect(_testOnly.collectActivationCommandCandidates({ commandPath: " " })).toEqual([]);
    expect(
      _testOnly.extensionNeedsActivationForProbe(
        extension({
          activation: { commands: ["daily standup"] },
          capabilities: [],
        }),
        {
          commandPath: "daily",
          commandArgs: [],
          allowCommandPrefixMatch: true,
        },
      ),
    ).toBe(true);
    expect(
      _testOnly.extensionNeedsActivationForProbe(extension({ capabilities: ["hooks"] }), {
        commandPath: "unrelated",
      }),
    ).toBe(true);
    expect(
      _testOnly.extensionNeedsActivationForProbe(
        extension({
          activation: { commands: ["maintenance"] },
          capabilities: ["commands", "hooks"],
        }),
        { commandPath: "list" },
      ),
    ).toBe(false);
    expect(
      _testOnly.extensionNeedsActivationForProbe(
        extension({
          activation: { commands: ["maintenance"] },
          capabilities: ["commands"],
        }),
        { commandPath: "list" },
      ),
    ).toBe(false);
    expect(
      _testOnly.extensionNeedsActivationForProbe(extension({ capabilities: ["commands", "hooks"] }), {
        commandPath: "unrelated",
      }),
    ).toBe(true);
    expect(
      _testOnly.extensionNeedsActivationForProbe(extension({ capabilities: ["commands"] }), {
        commandPath: "unrelated",
      }),
    ).toBe(true);
    expect(_testOnly.extensionNeedsActivationForProbe(extension({ capabilities: ["search"] }), {})).toBe(false);
    expect(_testOnly.extensionNeedsActivationForProbe(extension({ capabilities: [] }), { commandPath: "unrelated" })).toBe(false);
    expect(_testOnly.discoveryNeedsActivationForProbe({ effective: [extension({ capabilities: ["search"] })], warnings: [] }, {})).toBe(true);
    expect(_testOnly.buildRuntimeExtensionActivationScope({})).toBe("all");
    expect(
      _testOnly.buildRuntimeExtensionActivationScope({
        commandPath: "create",
        commandArgs: ["--template", "bug"],
      }),
    ).toBe("exact:create:--template");
    expect(_testOnly.buildRuntimeExtensionFilterForProbe({})).toBeUndefined();
  });

  it("selects extension flag definitions for exact and nested invocations", () => {
    const registrations = {
      flags: [
        {
          target_command: "tools",
          flags: [{ long: "--root-flag" }],
        },
        {
          target_command: "tools export",
          flags: [{ long: "--format" }],
        },
        {
          target_command: "other",
          flags: [{ long: "--ignored" }],
        },
      ],
    };

    expect(_testOnly.collectExtensionFlagDefinitionsForCommand(registrations, " tools ")).toEqual([{ long: "--root-flag" }]);
    expect(_testOnly.collectExtensionFlagDefinitionsForCommand(registrations, " ")).toEqual([]);
    expect(_testOnly.collectExtensionFlagDefinitionsForInvocation(registrations, "tools", ["export", "--format", "json"])).toEqual([{ long: "--format" }]);
    expect(_testOnly.collectExtensionFlagDefinitionsForInvocation(registrations, "tools", ["--root-flag"])).toEqual([{ long: "--root-flag" }]);
  });

  it("extracts command-scoped options without leaking global output controls", () => {
    const command = new Command("tools");
    command.option("--json", "JSON").option("--quiet", "quiet").option("--id-only", "id only").option("--pm-path <dir>", "pm path").option("--known <value>", "Known option");
    command.allowUnknownOption(true);
    command.parseOptions(["--json", "--quiet", "--id-only", "--pm-path", "/tmp/pm", "--known", "yes", "--loose", "value"]);
    command.args = ["--loose", "value"];

    const scoped = _testOnly.extractCommandScopedOptions(command, command.args);
    expect(scoped).toMatchObject({
      known: "yes",
      loose: "value",
    });
    expect(scoped).not.toHaveProperty("json");
    expect(scoped).not.toHaveProperty("quiet");
    expect(scoped).not.toHaveProperty("idOnly");
    expect(scoped).not.toHaveProperty("pmPath");

    const extensionScoped = _testOnly.extractCommandScopedOptions(command, ["--score", "42"], [{ long: "--score", type: "number", value_type: "number" }]);
    expect(extensionScoped.score).toBe(42);
  });

  it("identifies importer/exporter command paths for positional-arg rejection", () => {
    const registrations = {
      ...createEmptyExtensionRegistrationRegistry(),
      importers: [{ layer: "project" as const, name: "todos-ext", importer: "todos" }],
      exporters: [{ layer: "project" as const, name: "todos-ext", exporter: "todos" }],
    };
    expect(_testOnly.isImporterOrExporterCommandPath(registrations, "todos import")).toBe(true);
    expect(_testOnly.isImporterOrExporterCommandPath(registrations, "todos export")).toBe(true);
    expect(_testOnly.isImporterOrExporterCommandPath(registrations, "acme sync")).toBe(false);
    // No active registry (e.g. extensions disabled) is never an importer path.
    expect(_testOnly.isImporterOrExporterCommandPath(null, "todos import")).toBe(false);
  });

  it("validates descriptor-backed dynamic command arity and unknown options", () => {
    const descriptor = {
      command: "tools export",
      action: "tools-export",
      arguments_declared: true as const,
      arguments: [{ name: "target", required: true, variadic: false }],
      flags: [{ long: "--format", value_type: "string" }],
      examples: [],
      failure_hints: [],
    };

    expect(() => _testOnly.validateDynamicExtensionCommandInvocation(descriptor, [], {}, [{ long: "--format", value_type: "string" }])).toThrow(
      /Missing required argument.*pm tools export <target>/,
    );
    expect(() => _testOnly.validateDynamicExtensionCommandInvocation(descriptor, ["report", "extra"], {}, [{ long: "--format", value_type: "string" }])).toThrow(
      /Too many arguments.*extra.*pm tools export <target>/,
    );
    expect(() => _testOnly.validateDynamicExtensionCommandInvocation({ ...descriptor, command: "tools", arguments: [], flags: [] }, ["extra"], {}, [])).toThrow(
      /Too many arguments.*extra.*Usage: pm tools$/,
    );
    // failure_hints are appended to both arity errors so importers/exporters can
    // steer the caller toward the right flag (e.g. --folder).
    expect(() =>
      _testOnly.validateDynamicExtensionCommandInvocation(
        {
          ...descriptor,
          command: "tools import",
          arguments: [],
          flags: [],
          failure_hints: ["Use --folder <path>."],
        },
        ["stray.md"],
        {},
        [],
      ),
    ).toThrow(/Too many arguments.*stray\.md.*Usage: pm tools import Use --folder <path>\.$/);
    expect(() =>
      _testOnly.validateDynamicExtensionCommandInvocation(
        {
          ...descriptor,
          command: "tools export",
          arguments: [{ name: "target", required: true, variadic: false }],
          flags: [],
          failure_hints: ["Use --folder <path>."],
        },
        [],
        {},
        [],
      ),
    ).toThrow(/Missing required argument.*pm tools export <target> Use --folder <path>\.$/);
    expect(() =>
      _testOnly.validateDynamicExtensionCommandInvocation(
        {
          ...descriptor,
          arguments: [
            { name: "target", required: true, variadic: false },
            { name: "extras", required: false, variadic: true },
          ],
        },
        [],
        {},
        [{ long: "--format", value_type: "string" }],
      ),
    ).toThrow(/Missing required argument.*pm tools export <target> \[extras\.\.\.\]/);
    expect(() => _testOnly.validateDynamicExtensionCommandInvocation({ ...descriptor, command: "tools", arguments: [], flags: [] }, [], {}, [])).not.toThrow();
    expect(() => _testOnly.validateDynamicExtensionCommandInvocation({ ...descriptor, command: "tools", arguments: [], flags: [] }, [], { definitelyNotReal: true }, [])).toThrow(
      /Unknown option '--definitely-not-real'.*declares no flags; it accepts only the host flags --json,/,
    );
    expect(() =>
      _testOnly.validateDynamicExtensionCommandInvocation({ ...descriptor, command: "tools", arguments: [], flags: [] }, [], { noDefinitelyNotReal: false }, []),
    ).toThrow(/Unknown option '--no-definitely-not-real'.*declares no flags/);
    expect(() =>
      _testOnly.validateDynamicExtensionCommandInvocation(
        {
          ...descriptor,
          arguments: [{ name: "target", required: true, variadic: true }],
        },
        ["report", "extra"],
        { format: "json" },
        [{ long: "--format", value_type: "string" }],
      ),
    ).not.toThrow();
  });

  it("registers runtime field options while avoiding duplicate short and long flags", () => {
    const command = new Command("create");
    command.option("--customer-segment <value>", "Existing runtime field");
    command.option("-s <value>", "Existing short field");

    expect(_testOnly.toLooseFieldDefinitionType("number")).toBe("number");
    expect(_testOnly.toLooseFieldDefinitionType("boolean")).toBe("boolean");
    expect(_testOnly.toLooseFieldDefinitionType("unknown")).toBe("string");

    _testOnly.addRuntimeFieldOption(command, " ", "Blank flag", false);
    _testOnly.addRuntimeFieldOption(command, "--customer-segment", "Duplicate long", true);
    _testOnly.addRuntimeFieldOption(command, "-s", "Duplicate short", true);
    _testOnly.addRuntimeFieldOption(command, "segment", "Segment", true);
    _testOnly.addRuntimeFieldOption(command, "-u", "", false);
    _testOnly.addRuntimeFieldOption(command, "-r", "Reviewer", true);
    _testOnly.addRuntimeFieldOption(command, "--score", "Score", false);

    expect(command.options.map((option) => option.flags)).toEqual(
      expect.arrayContaining(["--customer-segment <value>", "-s <value>", "--segment <value>", "-u <value>", "-r <value>", "--score <value>"]),
    );
    expect(command.options.filter((option) => option.long === "--customer-segment")).toHaveLength(1);
    expect(command.options.filter((option) => option.short === "-s")).toHaveLength(1);
    expect(command.options.find((option) => option.long === "--segment")?.description).toBe("Segment (repeatable)");
    expect(command.options.find((option) => option.short === "-u")?.description).toBe("Runtime schema field (-u)");
    expect(command.options.find((option) => option.short === "-r")?.description).toBe("Reviewer (repeatable)");
    for (const [flag, present] of [["--score", true], ["-u", true], ["--missing", false], ["-x", false]] as const) expect(_testOnly.commandHasOption(command, flag)).toBe(present);
  });

  it("loads runtime schema loose flag definitions and registers command options from settings", async () => {
    const missingSettingsRoot = await mkdtemp(path.join(os.tmpdir(), "pm-runtime-flags-missing-"));
    try {
      expect(await _testOnly.collectRuntimeFieldLooseFlagDefinitionsForCommand("health", missingSettingsRoot)).toEqual([]);
      expect(await _testOnly.collectRuntimeFieldLooseFlagDefinitionsForCommand("create", missingSettingsRoot)).toEqual([]);
      expect(await _testOnly.collectRuntimeFieldLooseFlagDefinitionsForCommand("create", missingSettingsRoot)).toEqual([]);
    } finally {
      await rm(missingSettingsRoot, { recursive: true, force: true });
    }

    const schemaRoot = await mkdtemp(path.join(os.tmpdir(), "pm-runtime-flags-schema-"));
    try {
      const pmRoot = path.join(schemaRoot, ".agents", "pm");
      const settingsPath = path.join(pmRoot, "settings.json");
      await mkdir(path.dirname(settingsPath), { recursive: true });
      await writeFile(
        settingsPath,
        `${JSON.stringify({
          version: 1,
          id_prefix: "pm-",
          author_default: "test-author",
          locks: { ttl_seconds: 1800 },
          output: { default_format: "toon" },
          extensions: { enabled: [], disabled: [] },
          search: {
            score_threshold: 0,
            hybrid_semantic_weight: 0.7,
            max_results: 50,
            embedding_model: "",
            embedding_batch_size: 32,
            scanner_max_batch_retries: 3,
          },
          providers: {
            openai: { base_url: "", api_key: "", model: "" },
            ollama: { base_url: "", model: "" },
          },
          vector_store: {
            qdrant: { url: "", api_key: "" },
            lancedb: { path: "" },
          },
          schema: {
            fields: [
              {
                key: "customer_segment",
                type: "string",
                cli_flag: "segment",
                cli_aliases: ["cust-seg"],
                commands: ["create"],
                description: "Customer segment",
              },
              {
                key: "risk_score",
                type: "number",
                cli_flag: "risk-score",
                commands: ["create"],
              },
            ],
          },
        })}\n`,
        "utf8",
      );

      await expect(_testOnly.collectRuntimeFieldLooseFlagDefinitionsForCommand("create", pmRoot)).resolves.toEqual([
        { long: "--segment", type: "string", value_type: "string" },
        { long: "--cust-seg", type: "string", value_type: "string" },
        { long: "--risk-score", type: "number", value_type: "number" },
      ]);

      const root = new Command().name("pm");
      root.command("create").option("--segment <value>", "Existing field");
      root.command("list");
      await _testOnly.registerRuntimeSchemaFieldFlags(root, ["--pm-path", pmRoot, "create"]);

      const create = root.commands.find((command) => command.name() === "create");
      expect(create?.options.map((option) => option.flags)).toEqual(expect.arrayContaining(["--segment <value>", "--cust-seg <value>", "--risk-score <value>"]));
      expect(create?.options.filter((option) => option.long === "--segment")).toHaveLength(1);
    } finally {
      await rm(schemaRoot, { recursive: true, force: true });
    }
  });

  it("returns no runtime schema flags when a tracker has no settings file", async () => {
    const missingSettingsRoot = await mkdtemp(path.join(os.tmpdir(), "pm-runtime-register-missing-"));
    try {
      const root = new Command().name("pm");
      root.command("create");
      await expect(_testOnly.registerRuntimeSchemaFieldFlags(root, ["--pm-path", missingSettingsRoot, "create"])).resolves.toBeUndefined();
      expect(root.commands.find((command) => command.name() === "create")?.options).toHaveLength(0);
    } finally {
      await rm(missingSettingsRoot, { recursive: true, force: true });
    }
  });

  it("covers bootstrap warning and policy-help helper fallbacks", async () => {
    expect(_testOnly.invocationRequestsVersion(["--json", "-V"])).toBe(true);
    expect(_testOnly.invocationRequestsVersion(["--json", "list"])).toBe(false);
    expect(_testOnly.wrapThrownErrorForSentry(new Error("already wrapped"), "fallback").message).toBe("already wrapped");
    expect(_testOnly.readRecordBoolean(null, "enabled")).toBeUndefined();
    expect(_testOnly.readRecordNumber(null, "count")).toBeUndefined();
    expect(_testOnly.inferPostActionErrorCode(false, EXIT_CODE.USAGE)).toBe("invalid_command_usage");

    const settingsWarning = captureStderrSync(() => _testOnly.emitSettingsReadWarnings(["schema_bootstrap_created", "settings_read_invalid_json"]));
    expect(settingsWarning).toContain("settings_read_invalid_json");
    expect(settingsWarning).not.toContain("schema_bootstrap_created");

    await expect(
      _testOnly.maybeLogHandledCliErrorToSentry({
        command: "list",
        error_code: "invalid_command_usage",
        error_category: "usage",
        exit_code: EXIT_CODE.USAGE,
        error_message: "expected usage error",
      }),
    ).resolves.toBe(false);

    const program = new Command().name("pm");
    program.command("create").description("Create item");
    await expect(_testOnly.maybeAttachCreateUpdatePolicyHelpText(program, "/path/that/does/not/exist", ["list", "--help"], { item_types: [] } as never)).resolves.toBeUndefined();
    await expect(_testOnly.maybeAttachCreateUpdatePolicyHelpText(program, "/path/that/does/not/exist", ["create", "--help"], { item_types: [] } as never)).resolves.toBeUndefined();
  });

  it("covers activation predicate helpers and profile rendering fallbacks", () => {
    expect(_testOnly.buildRuntimeExtensionSnapshotCacheKey("/tmp/project/.agents/pm")).toBe("pm-root:/tmp/project/.agents/pm");
    expect(_testOnly.buildRuntimeExtensionDiscoverySnapshotCacheKey("/tmp/project/.agents/pm")).toBe("pm-root:/tmp/project/.agents/pm");
    expect(_testOnly.bootstrapProfileEnabled(["list", "--profile"])).toBe(true);
    expect(_testOnly.bootstrapProfileEnabled(["list"])).toBe(false);

    const rootForCreate = new Command("pm");
    const create = rootForCreate.command("create").option("--template <name>", "Template");
    create.setOptionValue("template", "bug");
    expect(_testOnly.collectParsedActivationCommandArgs(create)).toEqual(["--template"]);
    const list = new Command("list");
    list.args = ["open", "--json"];
    expect(_testOnly.collectParsedActivationCommandArgs(list)).toEqual(["open", "--json"]);

    const extension = {
      activation: { commands: ["standup"] },
      capabilities: [" Hooks ", "search", ""],
    };
    expect(_testOnly.extensionActivationCommands(extension as never)).toEqual(["standup"]);
    expect([..._testOnly.extensionCapabilities(extension as never)].sort()).toEqual(["", "hooks", "search"]);
    expect(_testOnly.hasAnyCapability(new Set(["hooks"]), new Set(["parser", "hooks"]))).toBe(true);
    expect(_testOnly.hasAnyCapability(new Set(["commands"]), new Set(["parser", "hooks"]))).toBe(false);
    expect(_testOnly.probeUsesAnyFlag({ commandArgs: ["--template=bug"] }, new Set(["--template"]))).toBe(true);
    expect(_testOnly.probeUsesAnyFlag({ commandArgs: ["--template", "bug"] }, new Set(["--template"]))).toBe(true);
    expect(_testOnly.probeUsesAnyFlag({ commandArgs: ["--title", "bug"] }, new Set(["--template"]))).toBe(false);
    expect(_testOnly.extensionProvidesTemplatesRuntime(["templates save"])).toBe(true);
    expect(_testOnly.extensionProvidesTemplatesRuntime(["create"])).toBe(false);
    expect(
      _testOnly.activationCommandMatchesProbe("standup", {
        commandPath: "standup",
        commandArgs: ["daily"],
      }),
    ).toBe(true);
    expect(
      _testOnly.activationCommandMatchesProbe("standup daily", {
        commandPath: "standup",
        commandArgs: [],
        allowCommandPrefixMatch: true,
      }),
    ).toBe(true);
    expect(_testOnly.activationCommandMatchesProbe(" ", { commandPath: "standup" })).toBe(false);

    const profile = captureStderrSync(() =>
      _testOnly.emitExtensionProfile(
        { profile: true } as never,
        {
          loadedCount: 2,
          loadFailedCount: 1,
          loadWarnings: ["load"],
          activationFailedCount: 1,
          activationWarnings: ["activate"],
          hooks: {
            beforeCommand: [1],
            afterCommand: [2],
            onWrite: [],
            onRead: [3],
            onIndex: [],
          },
          commands: { overrides: [], handlers: [1] },
          parsers: { overrides: [1] },
          preflight: { overrides: [] },
          services: { overrides: [1, 2] },
          renderers: { overrides: [] },
        } as never,
      ),
    );
    expect(profile).toContain("profile:extensions loaded=2 failed=1");
    expect(profile).toContain("activation_warnings=activate");

    expect(captureStderrSync(() => _testOnly.emitExtensionProfile({ profile: false } as never, {} as never))).toBe("");
    const skipped = captureStderrSync(() =>
      _testOnly.emitExtensionSkippedProfile(
        true,
        {
          discovery: {
            effective: [{ name: "one" }, { name: "two" }],
            warnings: ["warn"],
          },
          discoveryMs: 7,
        } as never,
        {},
      ),
    );
    expect(skipped).toContain("activation=skipped command=<none> effective=2 warnings=1 discovery_ms=7");
    expect(
      captureStderrSync(() =>
        _testOnly.emitExtensionSkippedProfile(false, {} as never, {
          commandPath: "list",
        }),
      ),
    ).toBe("");
  });

  it("executes registered runtime migrations and records failed definitions", async () => {
    const pmRoot = await mkdtemp(path.join(os.tmpdir(), "pm-runtime-extension-migrations-"));
    const migrations = [
      {
        layer: "project",
        name: "already",
        definition: { id: "done", status: "applied", reason: "old" },
      },
      {
        layer: "project",
        name: "missing-runner",
        definition: { id: "skip", status: "pending" },
      },
      {
        layer: "project",
        name: "success",
        definition: {
          id: "ok",
          status: "pending",
          reason: "queued",
          error: "old",
          message: "old",
        },
        runtime_definition: {
          run: vi.fn(),
        },
      },
      {
        layer: "global",
        name: "failure",
        definition: { id: "bad", status: "pending" },
        runtime_definition: {
          run: vi.fn(() => {
            throw new Error("cannot migrate");
          }),
        },
      },
      {
        layer: "project",
        name: "generated-id",
        definition: { status: "pending" },
        runtime_definition: {
          run: vi.fn(),
        },
      },
    ];

    const warnings = await _testOnly.executeRegisteredRuntimeMigrations(migrations as never, pmRoot);

    expect(warnings).toEqual(["extension_migration_failed:global:failure:bad"]);
    expect(migrations[2].runtime_definition.run).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "ok",
        command: "migration",
        layer: "project",
        extension: "success",
        pm_root: pmRoot,
      }),
    );
    expect(migrations[2].definition).toEqual({ id: "ok", status: "applied" });
    expect(migrations[3].definition).toMatchObject({
      id: "bad",
      status: "failed",
      reason: "cannot migrate",
    });
    expect(migrations[4].runtime_definition.run).toHaveBeenCalledWith(expect.objectContaining({ id: "migration-005" }));
    await rm(pmRoot, { recursive: true, force: true });
  });

  it("names the migrations it leaves pending in a tracker this pm must not change (pm-cqbh53)", async () => {
    const pmRoot = await mkdtemp(path.join(os.tmpdir(), "pm-main-migrations-left-"));
    const run = vi.fn();
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const migration = (id: string, status: string) => ({ layer: "project", name: "probe", definition: { id, status }, runtime_definition: { run } });
    expect(await _testOnly.executeRegisteredRuntimeMigrations([migration("a", "pending"), migration("b", "pending"), migration("c", "applied")] as never, pmRoot, true)).toEqual([]);
    expect(stderr.mock.calls.map(([text]) => String(text)).join("")).toContain("warning:extension_migrations_left_pending:project:probe:a,project:probe:b: this pm is not the version the project pins");
    stderr.mockClear();
    expect(await _testOnly.executeRegisteredRuntimeMigrations([migration("c", "applied")] as never, pmRoot, true)).toEqual([]);
    expect(stderr).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(await readdir(pmRoot)).toEqual([]);
    stderr.mockRestore();
    await rm(pmRoot, { recursive: true, force: true });
  });

  it("loads extension discovery and activation snapshots with command descriptors", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions"),
        directory: "snapshot-tools",
        manifest: {
          name: "snapshot-tools",
          capabilities: ["commands", "schema"],
          entry: "./index.mjs",
        },
        entryFilename: "index.mjs",
        entrySource: `
export default {
  activate(api) {
    api.registerCommand({
      name: "tools export",
      action: "tools-export",
      description: "Export tool state",
      intent: "Export state from a runtime extension",
      examples: ["pm tools export --format json"],
      failure_hints: ["Choose a supported format"],
      arguments: [{ name: "target", required: false, description: "Target name" }],
      flags: [{ long: "--format", value_name: "kind", description: "Output format", required: true }],
      run(context) {
        return { ok: true, command: context.command, args: context.args, format: context.options.format };
      }
    });
  }
};
`,
      });

      const discovery = await _testOnly.loadRuntimeExtensionDiscoverySnapshot(context.pmPath);
      expect(discovery?.discovery.effective.map((extension) => extension.name)).toContain("snapshot-tools");
      expect(await _testOnly.loadRuntimeExtensionDiscoverySnapshot(context.pmPath)).toBe(discovery);

      const probe = _testOnly.buildBootstrapActivationProbe(["--pm-path", context.pmPath, "tools", "--help"]);
      const snapshot = await _testOnly.loadRuntimeExtensionSnapshot(context.pmPath, probe);
      expect(snapshot?.commandHandlers).toEqual(["tools export"]);
      expect(snapshot?.commandDescriptors.get("tools export")).toMatchObject({
        action: "tools-export",
        description: "Export tool state",
        intent: "Export state from a runtime extension",
      });
      expect(snapshot?.commandFlagHelp.get("tools export")).toContain("--format");
      expect(snapshot?.loadedCount).toBe(1);
      expect(await _testOnly.loadRuntimeExtensionSnapshot(context.pmPath, probe)).toBe(snapshot);

      const recoveryDescriptors = await _testOnly.loadRuntimeExtensionCommandDescriptorsForRecovery(context.pmPath);
      expect(recoveryDescriptors.get("tools export")?.failure_hints).toEqual(["Choose a supported format"]);
    });
  });

  it("caches extension snapshots with settings-read warnings", async () => {
    const brokenRoot = await mkdtemp(path.join(os.tmpdir(), "pm-runtime-broken-"));
    try {
      await mkdir(path.join(brokenRoot, "config"), { recursive: true });
      await writeFile(path.join(brokenRoot, "settings.json"), "{", "utf8");

      const discovery = await _testOnly.loadRuntimeExtensionDiscoverySnapshot(brokenRoot);
      expect(discovery?.settingsReadWarnings).toContain("settings_read_invalid_json");
      expect(await _testOnly.loadRuntimeExtensionDiscoverySnapshot(brokenRoot)).toBe(discovery);
      const snapshot = await _testOnly.loadRuntimeExtensionSnapshot(brokenRoot);
      expect(snapshot?.settings).toStrictEqual(discovery?.settings);
      expect(snapshot?.loadWarnings).toEqual([]);
      expect(await _testOnly.loadRuntimeExtensionSnapshot(brokenRoot)).toBe(snapshot);
      await expect(_testOnly.loadRuntimeExtensionCommandDescriptorsForRecovery(brokenRoot)).resolves.toBeInstanceOf(Map);
    } finally {
      await rm(brokenRoot, { recursive: true, force: true });
    }
  });

  it("caches extension snapshots when the tracker root cannot be traversed", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-runtime-file-root-"));
    const fileRoot = path.join(tempRoot, "not-a-directory");
    try {
      await writeFile(fileRoot, "not a tracker directory", "utf8");

      const firstDiscovery = await _testOnly.loadRuntimeExtensionDiscoverySnapshot(fileRoot);
      const secondDiscovery = await _testOnly.loadRuntimeExtensionDiscoverySnapshot(fileRoot);
      expect(secondDiscovery).toBe(firstDiscovery);
      const firstSnapshot = await _testOnly.loadRuntimeExtensionSnapshot(fileRoot);
      const secondSnapshot = await _testOnly.loadRuntimeExtensionSnapshot(fileRoot);
      expect(secondSnapshot).toBe(firstSnapshot);
      if (firstDiscovery === null) {
        expect(firstSnapshot).toBeNull();
      }
      await expect(_testOnly.loadRuntimeExtensionCommandDescriptorsForRecovery(fileRoot)).resolves.toBeInstanceOf(Map);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("caches null extension snapshots when settings dependencies fail unexpectedly", async () => {
    const discoveryRoot = path.join(os.tmpdir(), `pm-runtime-discovery-failure-${process.pid}-${Date.now()}`);
    const activationRoot = path.join(os.tmpdir(), `pm-runtime-activation-failure-${process.pid}-${Date.now()}`);
    const rejectSettings = async (): Promise<never> => {
      throw new Error("settings dependency failed");
    };

    expect(await _testOnly.loadRuntimeExtensionDiscoverySnapshot(discoveryRoot, rejectSettings)).toBeNull();
    expect(await _testOnly.loadRuntimeExtensionDiscoverySnapshot(discoveryRoot)).toBeNull();
    expect(await _testOnly.loadRuntimeExtensionSnapshot(activationRoot, undefined, rejectSettings)).toBeNull();
    expect(await _testOnly.loadRuntimeExtensionSnapshot(activationRoot)).toBeNull();
    await expect(_testOnly.loadRuntimeExtensionCommandDescriptorsForRecovery(activationRoot)).resolves.toBeInstanceOf(Map);

    const root = new Command().name("pm");
    root.option("--pm-path <dir>", "PM path");
    await expect(_testOnly.registerDynamicExtensionCommandPaths(root, ["--pm-path", discoveryRoot, "missing"])).resolves.toBeUndefined();
    await expect(
      _testOnly.prepareExtensionServicesForRunPmCliError({
        invocationArgv: ["missing"],
        bootstrapGlobal: parseBootstrapGlobalOptions(["--pm-path", discoveryRoot, "missing"]),
        bootstrapPmRoot: discoveryRoot,
      }),
    ).resolves.toBeUndefined();
  });

  it("skips runtime extension activation for no-extension and no-op discovery paths", async () => {
    const missingRoot = await mkdtemp(path.join(os.tmpdir(), "pm-runtime-noext-"));
    try {
      const noExtensions = new Command("list");
      noExtensions.option("--no-extensions", "Disable extensions");
      noExtensions.option("--pm-path <dir>", "PM path");
      noExtensions.setOptionValue("extensions", false);
      noExtensions.setOptionValue("pmPath", missingRoot);

      await expect(_testOnly.maybeLoadRuntimeExtensions(noExtensions)).resolves.toBeNull();
    } finally {
      await rm(missingRoot, { recursive: true, force: true });
    }

    await withTempPmPath(async (context) => {
      const root = new Command().name("pm");
      root.option("--pm-path <dir>", "PM path");
      root.option("--profile", "Profile");
      const list = root.command("list");
      list.option("--pm-path <dir>", "PM path");
      list.option("--profile", "Profile");
      list.setOptionValue("pmPath", context.pmPath);
      list.setOptionValue("profile", true);

      const stderr = await captureStderrAsync(async () => {
        await expect(_testOnly.maybeLoadRuntimeExtensions(list)).resolves.toBeNull();
      });
      expect(stderr).toContain("profile:extensions activation=skipped command=list");
    });
  });

  it("returns null when runtime extension activation snapshot loading fails after discovery", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions"),
        directory: "late-broken",
        manifest: {
          name: "late-broken",
          capabilities: ["commands"],
          activation: { commands: ["late"] },
          entry: "./missing.mjs",
        },
      });

      const root = new Command().name("pm");
      root.option("--pm-path <dir>", "PM path").option("--profile", "Profile");
      const late = root.command("late");
      late.setOptionValue("pmPath", context.pmPath);
      late.setOptionValue("profile", true);

      const stderr = await captureStderrAsync(async () => {
        await expect(_testOnly.maybeLoadRuntimeExtensions(late)).resolves.toBeNull();
      });
      expect(stderr).toContain("profile:extensions");
      await expect(
        _testOnly.prepareExtensionServicesForRunPmCliError({
          invocationArgv: ["late"],
          bootstrapGlobal: parseBootstrapGlobalOptions(["--pm-path", context.pmPath, "late"]),
          bootstrapPmRoot: context.pmPath,
        }),
      ).resolves.toBeUndefined();
    });
  });

  it("returns null from maybeLoad when discovery snapshot is unavailable", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "pm-runtime-maybe-load-file-root-"));
    const fileRoot = path.join(tempRoot, "not-a-directory");
    try {
      await writeFile(fileRoot, "not a tracker directory", "utf8");
      const root = new Command().name("pm");
      root.option("--pm-path <dir>", "PM path");
      const command = root.command("missing");
      command.setOptionValue("pmPath", fileRoot);
      await expect(_testOnly.maybeLoadRuntimeExtensions(command)).resolves.toBeNull();
      await expect(
        _testOnly.prepareExtensionServicesForRunPmCliError({
          invocationArgv: ["missing"],
          bootstrapGlobal: parseBootstrapGlobalOptions(["--pm-path", fileRoot, "missing"]),
          bootstrapPmRoot: fileRoot,
        }),
      ).resolves.toBeUndefined();
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("returns an empty runtime snapshot when activation handlers fail after discovery", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions"),
        directory: "late-good",
        manifest: {
          name: "late-good",
          capabilities: ["commands"],
          activation: { commands: ["late"] },
          entry: "./index.mjs",
        },
        entryFilename: "index.mjs",
        entrySource: `
export default {
  activate(api) {
    throw new Error("activation failed");
  }
};
`,
      });

      const root = new Command().name("pm");
      root.option("--pm-path <dir>", "PM path").option("--profile", "Profile");
      const late = root.command("late");
      late.setOptionValue("pmPath", context.pmPath);
      await expect(_testOnly.maybeLoadRuntimeExtensions(late)).resolves.toMatchObject({
        commands: { handlers: [] },
        registrations: { commands: [] },
      });
    });
  });

  it("loads runtime extension registries for an activated command", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions"),
        directory: "activated-tools",
        manifest: {
          name: "activated-tools",
          capabilities: ["commands", "hooks", "parser", "preflight", "schema"],
          activation: { commands: ["tools"] },
          entry: "./index.mjs",
        },
        entryFilename: "index.mjs",
        entrySource: `
export default {
  activate(api) {
    api.registerParser("tools", (context) => context);
    api.registerPreflight((context) => context);
    api.hooks.beforeCommand(() => undefined);
    api.hooks.afterCommand(() => undefined);
    api.registerMigration({ id: "activated-tools-migration", status: "applied", mandatory: true });
    api.registerCommand({
      name: "tools",
      description: "Activated tools",
      run: () => ({ ok: true })
    });
  }
};
`,
      });

      const root = new Command().name("pm");
      root.option("--pm-path <dir>", "PM path").option("--profile", "Profile");
      const tools = root.command("tools");
      tools.setOptionValue("pmPath", context.pmPath);
      tools.setOptionValue("profile", true);

      const stderr = await captureStderrAsync(async () => {
        const runtime = await _testOnly.maybeLoadRuntimeExtensions(tools);
        expect(runtime).not.toBeNull();
        expect(runtime?.pmRoot).toBe(context.pmPath);
        expect(runtime?.hooks.beforeCommand).toHaveLength(1);
        expect(runtime?.hooks.afterCommand).toHaveLength(1);
        expect(runtime?.commands.handlers.map((handler) => handler.command)).toContain("tools");
        expect(runtime?.parsers.overrides.map((parser) => parser.command)).toContain("tools");
        expect(runtime?.preflight.overrides).toHaveLength(1);
        expect(runtime?.registrations.migrations.map((migration) => migration.definition.id)).toContain("activated-tools-migration");
      });
      expect(stderr).toContain("profile:extensions loaded=1");
    });
  });

  it("runs the global preAction and postAction extension lifecycle for activated core commands", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions"),
        directory: "lifecycle-tools",
        manifest: {
          name: "lifecycle-tools",
          capabilities: ["hooks", "parser", "preflight", "schema"],
          activation: { commands: ["list"] },
          entry: "./index.mjs",
        },
        entryFilename: "index.mjs",
        entrySource: `
export default {
  activate(api) {
    api.registerParser("list", () => {
      throw new Error("parser warning");
    });
    api.registerPreflight(() => {
      throw new Error("preflight warning");
    });
    api.registerMigration({ id: "lifecycle-applied", status: "applied", mandatory: true });
    api.registerMigration({
      id: "lifecycle-fails",
      status: "pending",
      run: () => {
        throw new Error("migration warning");
      }
    });
    api.hooks.beforeCommand(() => {
      throw new Error("before warning");
    });
    api.hooks.afterCommand(() => {
      throw new Error("after warning");
    });
  }
};
`,
      });

      const result = await runSourceCli(["--pm-path", context.pmPath, "--profile", "list"], context.env);

      expect(result.code).toBe(EXIT_CODE.SUCCESS);
      expect(result.stdout).toContain("count: 0");
      expect(result.stderr).toContain("profile:extensions loaded=1");
      expect(result.stderr).toContain("profile:extensions parser_warnings=extension_parser_override_failed");
      expect(result.stderr).toContain("profile:extensions preflight_warnings=extension_preflight_override_failed");
      expect(result.stderr).toContain("profile:extensions migration_warnings=extension_migration_failed");
      expect(result.stderr).toContain("profile:extensions hook_warnings=extension_hook_failed");
      expect(result.stderr).toContain("[pm] warning: afterCommand hook_warnings=extension_hook_failed");
    });
  });

  it("uses activated extension services during parse-error recovery", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions"),
        directory: "parse-recovery-tools",
        manifest: {
          name: "parse-recovery-tools",
          capabilities: ["commands", "services"],
          activation: { commands: ["list"] },
          entry: "./index.mjs",
        },
        entryFilename: "index.mjs",
        entrySource: `
export default {
  activate(api) {
    api.registerCommand({ name: "list", run: () => ({ ok: true }) });
    api.registerService("output", (context) => ({ handled: false, result: context.payload, warnings: [] }));
  }
};
`,
      });

      const result = await runSourceCli(["--pm-path", context.pmPath, "--json", "list", "--definitely-not-real"], context.env);

      expect(result.code).toBe(EXIT_CODE.USAGE);
      expect(result.stdout).toBe("");
      expect(JSON.parse(result.stderr)).toMatchObject({
        code: "unknown_option",
      });
    });
  });

  it("registers and runs dynamic extension command paths", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions"),
        directory: "dynamic-tools",
        manifest: {
          name: "dynamic-tools",
          capabilities: ["commands", "schema"],
          entry: "./index.mjs",
        },
        entryFilename: "index.mjs",
        entrySource: `
export default {
  activate(api) {
    api.registerCommand({
      name: "tools export",
      action: "tools-export",
      description: "Export dynamic tools",
      arguments: [{ name: "target", required: false }],
      flags: [{ long: "--format", value_name: "kind", description: "Output format" }],
      run(context) {
        return {
          command: context.command,
          args: context.args,
          format: context.options.format,
          path: context.global.path
        };
      }
    });
  }
};
`,
      });

      const root = new Command()
        .name("pm")
        .exitOverride()
        .configureOutput({ writeOut: () => {}, writeErr: () => {} });
      root.option("--json", "Output JSON").option("--quiet", "Quiet").option("--pm-path <dir>", "PM path").option("--profile", "Profile");

      await _testOnly.registerDynamicExtensionCommandPaths(root, ["--pm-path", context.pmPath, "--json", "tools", "export"]);
      const probe = _testOnly.buildBootstrapActivationProbe(["--pm-path", context.pmPath, "tools", "--help"]);
      const snapshot = await _testOnly.loadRuntimeExtensionSnapshot(context.pmPath, probe);
      setActiveExtensionRegistrations(snapshot?.registrations ?? null);
      setActiveExtensionCommands(snapshot?.commands ?? null);

      expect(findCommandByPath(root, ["tools", "export"])?.description()).toBe("Export dynamic tools");

      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      try {
        await root.parseAsync(["node", "pm", "--pm-path", context.pmPath, "--json", "tools", "export", "backup", "--format", "json"]);
        const payload = JSON.parse(stdoutSpy.mock.calls.map((call) => String(call[0])).join(""));
        expect(payload).toMatchObject({
          command: "tools export",
          args: ["backup"],
          format: "json",
          path: context.pmPath,
        });

        stdoutSpy.mockClear();
        stderrSpy.mockClear();
        await root.parseAsync(["node", "pm", "--pm-path", context.pmPath, "--json", "--profile", "tools", "export", "archive", "--format", "toon"]);
        const profilePayload = JSON.parse(stdoutSpy.mock.calls.map((call) => String(call[0])).join(""));
        expect(profilePayload).toMatchObject({
          command: "tools export",
          args: ["archive"],
          format: "toon",
          path: context.pmPath,
        });
        expect(stderrSpy.mock.calls.map((call) => String(call[0])).join("")).toContain("profile:command=tools export took_ms=");
      } finally {
        stdoutSpy.mockRestore();
        stderrSpy.mockRestore();
      }
    });
  });

  it("skips blank and descriptorless cached dynamic command paths safely", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions"),
        directory: "dynamic-cache-mutator",
        manifest: {
          name: "dynamic-cache-mutator",
          capabilities: ["commands"],
          entry: "./index.mjs",
        },
        entryFilename: "index.mjs",
        entrySource: `
export default {
  activate(api) {
    api.registerCommand({ name: "tools export", run: () => ({ ok: true }) });
  }
};
`,
      });

      const probe = _testOnly.buildBootstrapActivationProbe(["--pm-path", context.pmPath, "tools", "--help"]);
      const snapshot = await _testOnly.loadRuntimeExtensionSnapshot(context.pmPath, probe);
      if (!snapshot) {
        throw new Error("expected runtime extension snapshot");
      }
      snapshot.commandHandlers.push("   ");
      snapshot.commandHandlers.push("ghost");
      snapshot.commandDescriptors.delete("ghost");

      const root = new Command().name("pm");
      root.option("--pm-path <dir>", "PM path");
      await _testOnly.registerDynamicExtensionCommandPaths(root, ["--pm-path", context.pmPath, "tools", "--help"]);

      expect(findCommandByPath(root, ["ghost"])?.name()).toBe("ghost");
      expect(getPmCommandHelpVisibilityTier(findCommandByPath(root, ["ghost"]))).toBe("standard");
    });
  });

  it("sorts multiple dynamic extension command paths before registration", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions"),
        directory: "sorted-tools",
        manifest: {
          name: "sorted-tools",
          capabilities: ["commands"],
          entry: "./index.mjs",
        },
        entryFilename: "index.mjs",
        entrySource: `
export default {
  activate(api) {
    api.registerCommand({ name: "tools zebra", run: () => ({ ok: true }) });
    api.registerCommand({ name: "tools alpha", run: () => ({ ok: true }) });
  }
};
`,
      });

      const root = new Command().name("pm");
      root.option("--pm-path <dir>", "PM path");
      await _testOnly.registerDynamicExtensionCommandPaths(root, ["--pm-path", context.pmPath, "tools", "--help"]);

      expect(root.commands.map((command) => command.name())).toEqual(["tools"]);
      expect(findCommandByPath(root, ["tools"])?.commands.map((command) => command.name())).toEqual(["alpha", "zebra"]);
    });
  });

  it("enhances existing dynamic command paths with extension flags and metadata", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions"),
        directory: "create-enhancer",
        manifest: {
          name: "create-enhancer",
          capabilities: ["commands", "schema"],
          activation: { commands: ["create"] },
          entry: "./index.mjs",
        },
        entryFilename: "index.mjs",
        entrySource: `
export default {
  activate(api) {
    api.registerCommand({
      name: "create",
      action: "create-enhancer",
      description: "Enhance create",
      intent: "Create with extension metadata",
      examples: ["pm create --title Demo --type Task --template bug"],
      failure_hints: ["Pick a valid template"],
      flags: [{ long: "--template", value_name: "name", description: "Template name" }],
      run: () => ({ ok: true })
    });
  }
};
`,
      });

      const root = new Command()
        .name("pm")
        .exitOverride()
        .configureOutput({ writeOut: () => {}, writeErr: () => {} });
      root.option("--pm-path <dir>", "PM path");
      const create = root.command("create").description("Create item");

      await _testOnly.registerDynamicExtensionCommandPaths(root, ["--pm-path", context.pmPath, "create", "--help"]);

      expect(findCommandByPath(root, ["create"])).toBe(create);
      expect(create.options.some((option) => option.long === "--template")).toBe(true);
      const helpText = create.helpInformation();
      expect(helpText).toContain("Template name");
    });
  });

  it("enhances existing commands and no-extension dynamic bootstrap paths", async () => {
    await withTempPmPath(async (context) => {
      const noExtRoot = new Command().name("pm");
      noExtRoot.option("--no-extensions", "Disable extensions").option("--pm-path <dir>", "PM path");
      noExtRoot.command("create").description("Create item");
      await expect(_testOnly.registerDynamicExtensionCommandPaths(noExtRoot, ["--no-extensions", "--pm-path", context.pmPath, "create", "--help"])).resolves.toBeUndefined();

      expect(findCommandByPath(noExtRoot, ["create"])?.description()).toBe("Create item");
    });
  });

  it("keeps dynamic registration empty when discovery or activation snapshots fail", async () => {
    const brokenRoot = await mkdtemp(path.join(os.tmpdir(), "pm-dynamic-broken-"));
    try {
      await writeFile(path.join(brokenRoot, "settings.json"), "{", "utf8");
      const root = new Command().name("pm");
      root.option("--pm-path <dir>", "PM path");
      await expect(_testOnly.registerDynamicExtensionCommandPaths(root, ["--pm-path", brokenRoot, "missing"])).resolves.toBeUndefined();
      expect(findCommandByPath(root, ["missing"])).toBeNull();
    } finally {
      await rm(brokenRoot, { recursive: true, force: true });
    }

    const fileRoot = await mkdtemp(path.join(os.tmpdir(), "pm-dynamic-file-parent-"));
    const filePmRoot = path.join(fileRoot, "not-a-directory");
    try {
      await writeFile(filePmRoot, "not a tracker directory", "utf8");
      const root = new Command().name("pm");
      root.option("--pm-path <dir>", "PM path");
      await expect(_testOnly.registerDynamicExtensionCommandPaths(root, ["--pm-path", filePmRoot, "missing"])).resolves.toBeUndefined();
      expect(findCommandByPath(root, ["missing"])).toBeNull();
    } finally {
      await rm(fileRoot, { recursive: true, force: true });
    }

    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions"),
        directory: "broken-activation",
        manifest: {
          name: "broken-activation",
          capabilities: ["commands"],
          activation: { commands: ["broken"] },
          entry: "./missing.mjs",
        },
      });
      const root = new Command().name("pm");
      root.option("--pm-path <dir>", "PM path");
      root.command("create").description("Create item");
      await expect(_testOnly.registerDynamicExtensionCommandPaths(root, ["--pm-path", context.pmPath, "create", "--help"])).resolves.toBeUndefined();
      expect(findCommandByPath(root, ["broken"])).toBeNull();
    });
  });

  it("skips dynamic command registration when discovery has nothing to activate", async () => {
    await withTempPmPath(async (context) => {
      const root = new Command()
        .name("pm")
        .exitOverride()
        .configureOutput({ writeOut: () => {}, writeErr: () => {} });
      root.option("--pm-path <dir>", "PM path").option("--profile", "Profile");
      root.command("list").description("List items");

      const stderr = await captureStderrAsync(async () => {
        await _testOnly.registerDynamicExtensionCommandPaths(root, ["--pm-path", context.pmPath, "--profile", "list"]);
      });
      expect(stderr).toContain("profile:extensions activation=skipped command=list");
      expect(findCommandByPath(root, ["list"])?.description()).toBe("List items");
      expect(findCommandByPath(root, ["blank"])).toBeNull();
    });
  });

  it("reports extension command handler misses and failures", async () => {
    await withTempPmPath(async (context) => {
      const root = new Command().name("pm");
      root.option("--pm-path <dir>", "PM path");
      const command = root.command("tools");
      command.setOptionValue("pmPath", context.pmPath);

      setActiveExtensionCommands({ overrides: [], handlers: [] });
      await expect(
        _testOnly.runRequiredExtensionCommand(command, {}, {
          path: context.pmPath,
        } as never),
      ).rejects.toThrow('Command "tools" is provided by extensions and is not currently available.');

      setActiveExtensionCommands({
        overrides: [],
        handlers: [
          {
            layer: "project",
            name: "broken-tools",
            command: "tools",
            run: () => {
              throw new Error("handler exploded");
            },
          },
        ],
      });
      await expect(
        _testOnly.runRequiredExtensionCommand(command, {}, {
          path: context.pmPath,
        } as never),
      ).rejects.toThrow('Command "tools" failed in extension handler (extension_command_handler_failed:project:broken-tools:tools). handler exploded');

      setActiveExtensionCommands({
        overrides: [],
        handlers: [
          {
            layer: "project",
            name: "structured-tools",
            command: "tools",
            run: () => ({
              ok: false,
              exit_code: 9,
              code: "policy_failed",
              remediation: "Fix the policy configuration.",
            }),
          },
        ],
      });
      process.exitCode = undefined;
      await expect(
        _testOnly.runRequiredExtensionCommand(command, {}, {
          path: context.pmPath,
        } as never),
      ).resolves.toMatchObject({ ok: false, exit_code: 9 });
      expect(process.exitCode).toBe(9);
      process.exitCode = undefined;

      setActiveExtensionCommands({
        overrides: [],
        handlers: [
          {
            layer: "project",
            name: "recoverable-tools",
            command: "tools",
            run: () => {
              throw {
                message: "policy rejected",
                code: "policy_rejected",
                remediation: "Update policy.yml.",
              };
            },
          },
        ],
      });
      await expect(
        _testOnly.runRequiredExtensionCommand(command, {}, {
          path: context.pmPath,
        } as never),
      ).rejects.toMatchObject({
        code: "policy_rejected",
        context: { nextSteps: ["Update policy.yml."] },
      });

      setActiveExtensionParsers({
        overrides: [
          {
            layer: "project",
            name: "parser-tools",
            command: "tools",
            run: (runtimeContext) => ({
              args: ["rewritten", ...runtimeContext.args],
              options: { ...runtimeContext.options, parsed: true },
              global: { ...runtimeContext.global, profile: true },
              pm_root: runtimeContext.pm_root,
            }),
          },
        ],
      });
      setActiveExtensionCommands({
        overrides: [],
        handlers: [
          {
            layer: "project",
            name: "ok-tools",
            command: "tools",
            run: (runtimeContext) => ({
              args: runtimeContext.args,
              parsed: runtimeContext.options.parsed,
              profile: runtimeContext.global.profile,
            }),
          },
        ],
      });

      const stderr = await captureStderrAsync(async () => {
        await expect(
          _testOnly.runRequiredExtensionCommand(command, {}, {
            path: context.pmPath,
            profile: true,
          } as never),
        ).resolves.toEqual({
          args: ["rewritten"],
          parsed: true,
          profile: true,
        });
      });
      expect(stderr).toBe("");
    });
  });

  it("prints profile warnings from parser and command handler overrides", async () => {
    await withTempPmPath(async (context) => {
      const root = new Command().name("pm");
      root.option("--pm-path <dir>", "PM path").option("--profile", "Profile");
      const command = root.command("tools");
      command.setOptionValue("pmPath", context.pmPath);
      command.setOptionValue("profile", true);

      setActiveExtensionParsers({
        overrides: [
          {
            layer: "project",
            name: "parser-warning",
            command: "tools",
            run: () => {
              throw new Error("parser rejected args");
            },
          },
        ],
      });
      setActiveExtensionCommands({
        overrides: [],
        handlers: [
          {
            layer: "project",
            name: "handler-warning",
            command: "tools",
            run: () => {
              throw new Error("handler used fallback");
            },
          },
        ],
      });

      const stderr = await captureStderrAsync(async () => {
        await expect(
          _testOnly.runRequiredExtensionCommand(command, {}, {
            path: context.pmPath,
            profile: true,
          } as never),
        ).rejects.toThrow("handler used fallback");
      });

      expect(stderr).toContain("profile:extensions parser_warnings=extension_parser_override_failed");
      expect(stderr).toContain("profile:extensions command_handler_warnings=extension_command_handler_failed");
    });
  });

  it("wraps core action handlers so extension handlers can intercept execution", async () => {
    await withTempPmPath(async (context) => {
      const root = new Command()
        .name("pm")
        .exitOverride()
        .configureOutput({ writeOut: () => {}, writeErr: () => {} });
      root.option("--json", "Output JSON").option("--quiet", "Quiet").option("--pm-path <dir>", "PM path").option("--profile", "Profile");
      let originalCalled = false;
      root
        .command("demo [value]")
        .option("--level <value>", "Level")
        .action(() => {
          originalCalled = true;
          return { source: "core" };
        });

      setActiveExtensionRegistrations(createEmptyExtensionRegistrationRegistry());
      setActiveExtensionCommands({
        overrides: [],
        handlers: [
          {
            layer: "project",
            name: "demo-extension",
            command: "demo",
            run: (runtimeContext) => ({
              source: "extension",
              args: runtimeContext.args,
              level: runtimeContext.options.level,
              pmRoot: runtimeContext.pm_root,
            }),
          },
        ],
      });

      _testOnly.wrapProgramActionsForExtensionHandlers(root);

      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      try {
        await root.parseAsync(["node", "pm", "--pm-path", context.pmPath, "--json", "demo", "alpha", "--level", "7"]);
        expect(originalCalled).toBe(false);
        expect(getActiveCommandResult()).toMatchObject({
          source: "extension",
          args: ["alpha"],
          level: "7",
          pmRoot: context.pmPath,
        });
        const payload = JSON.parse(stdoutSpy.mock.calls.map((call) => String(call[0])).join(""));
        expect(payload.source).toBe("extension");
      } finally {
        stdoutSpy.mockRestore();
      }
    });
  });

  it("reports wrapped action profile warnings and falls back to the core action when handlers decline", async () => {
    await withTempPmPath(async (context) => {
      const root = new Command()
        .name("pm")
        .exitOverride()
        .configureOutput({ writeOut: () => {}, writeErr: () => {} });
      root.option("--json", "Output JSON").option("--pm-path <dir>", "PM path").option("--profile", "Profile");
      let originalCalls = 0;
      root
        .command("demo [value]")
        .option("--level <value>", "Level")
        .action(() => {
          originalCalls += 1;
          return { source: "core" };
        });

      setActiveExtensionRegistrations(createEmptyExtensionRegistrationRegistry());
      setActiveExtensionParsers({
        overrides: [
          {
            layer: "project",
            name: "demo-parser",
            command: "demo",
            run: () => {
              throw new Error("parser declined");
            },
          },
        ],
      });
      setActiveExtensionCommands({
        overrides: [],
        handlers: [
          {
            layer: "project",
            name: "demo-handler",
            command: "demo",
            run: () => {
              throw new Error("handler declined");
            },
          },
        ],
      });

      _testOnly.wrapProgramActionsForExtensionHandlers(root);

      const stderr = await captureStderrAsync(async () => {
        await root.parseAsync(["node", "pm", "--pm-path", context.pmPath, "--profile", "demo", "alpha", "--level", "7"]);
      });

      expect(originalCalls).toBe(1);
      expect(stderr).toContain("profile:extensions parser_warnings=extension_parser_override_failed");
      expect(stderr).toContain("profile:extensions command_handler_warnings=extension_command_handler_failed");

      setActiveExtensionParsers(null);
      setActiveExtensionCommands({
        overrides: [],
        handlers: [
          {
            layer: "project",
            name: "demo-handler",
            command: "demo",
            run: () => ({ source: "extension" }),
          },
        ],
      });
      originalCalls = 0;

      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const successStderr = await captureStderrAsync(async () => {
        await root.parseAsync(["node", "pm", "--pm-path", context.pmPath, "--json", "--profile", "demo", "beta"]);
      });
      try {
        expect(originalCalls).toBe(0);
        expect(JSON.parse(stdoutSpy.mock.calls.map((call) => String(call[0])).join(""))).toMatchObject({
          source: "extension",
        });
      } finally {
        stdoutSpy.mockRestore();
      }
      expect(successStderr).toContain("profile:command=demo took_ms=");
    });
  });

  it("falls back to wrapped core actions when extension handlers do not handle the command", async () => {
    await withTempPmPath(async (context) => {
      const root = new Command()
        .name("pm")
        .exitOverride()
        .configureOutput({ writeOut: () => {}, writeErr: () => {} });
      root.option("--pm-path <dir>", "PM path");
      let originalValue = "";
      root.command("demo [value]").action((value: string | undefined) => {
        originalValue = value ?? "";
      });

      setActiveExtensionRegistrations(createEmptyExtensionRegistrationRegistry());
      setActiveExtensionCommands({ overrides: [], handlers: [] });

      _testOnly.wrapProgramActionsForExtensionHandlers(root);
      await root.parseAsync(["node", "pm", "--pm-path", context.pmPath, "demo", "alpha"]);

      expect(originalValue).toBe("alpha");
      expect(getActiveCommandResult()).toBeUndefined();
    });
  });

  it("rejects unexpected positionals for importer/exporter commands on the wrapped dispatch path (pm-90hp)", async () => {
    await withTempPmPath(async (context) => {
      const buildRoot = (): Command => {
        const root = new Command()
          .name("pm")
          .exitOverride()
          .configureOutput({ writeOut: () => {}, writeErr: () => {} });
        root.option("--pm-path <dir>", "PM path");
        root.option("--json", "JSON output");
        const group = root.command("demo");
        group
          .command("import")
          .allowExcessArguments(true)
          .allowUnknownOption(true)
          .action(() => {});
        group
          .command("run")
          .allowExcessArguments(true)
          .allowUnknownOption(true)
          .action(() => {});
        return root;
      };
      const registrations = {
        ...createEmptyExtensionRegistrationRegistry(),
        importers: [{ layer: "project" as const, name: "demo-ext", importer: "demo" }],
      };
      let handled = 0;
      const installRuntime = (descriptors: Map<string, ExtensionCommandHelpDescriptor>): Command => {
        const root = buildRoot();
        setActiveExtensionRegistrations(registrations);
        setActiveExtensionCommands({
          overrides: [],
          handlers: [
            {
              layer: "project",
              name: "demo-ext",
              command: "demo import",
              run: () => ((handled += 1), { ok: true }),
            },
            {
              layer: "project",
              name: "demo-ext",
              command: "demo run",
              run: () => ((handled += 1), { ok: true }),
            },
          ],
        });
        _testOnly.setActiveRuntimeExtensionCommandDescriptorsForTest(descriptors);
        _testOnly.wrapProgramActionsForExtensionHandlers(root);
        return root;
      };
      const importerDescriptor = (args: ExtensionCommandHelpDescriptor["arguments"]): ExtensionCommandHelpDescriptor => ({
        command: "demo import",
        action: "demo-import",
        arguments: args,
        arguments_declared: true,
        flags: [],
        examples: [],
        failure_hints: ["Use --folder <path>."],
      });

      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      try {
        // Importer + no declared args + stray positional -> rejected with the hint.
        const rejecting = installRuntime(new Map([["demo import", importerDescriptor([])]]));
        await expect(rejecting.parseAsync(["node", "pm", "--pm-path", context.pmPath, "--json", "demo", "import", "stray.md"])).rejects.toThrow(
          /Too many arguments for extension command 'demo import': stray\.md.*Use --folder <path>\./,
        );
        expect(handled).toBe(0);

        // Importer with no positional dispatches to the handler (count-zero path).
        const flagOnly = installRuntime(new Map([["demo import", importerDescriptor([])]]));
        await flagOnly.parseAsync(["node", "pm", "--pm-path", context.pmPath, "--json", "demo", "import", "--folder", "x"]);
        expect(handled).toBe(1);

        // Sparse/malformed descriptors with missing arguments use the no-declared-args path.
        const missingArgumentsDescriptor = installRuntime(
          new Map([
            [
              "demo import",
              {
                ...importerDescriptor([]),
                arguments: undefined as unknown as ExtensionCommandHelpDescriptor["arguments"],
                arguments_declared: undefined,
                failure_hints: undefined as unknown as string[],
              },
            ],
          ]),
        );
        await missingArgumentsDescriptor.parseAsync(["node", "pm", "--pm-path", context.pmPath, "--json", "demo", "import", "--folder", "x"]);
        expect(handled).toBe(2);

        // Importer that declares arguments is validated before the handler.
        const declaredArgs = installRuntime(new Map([["demo import", importerDescriptor([{ name: "target", required: false, variadic: false }])]]));
        await declaredArgs.parseAsync(["node", "pm", "--pm-path", context.pmPath, "--json", "demo", "import", "x"]);
        expect(handled).toBe(3);

        const tooManyDeclaredArgs = installRuntime(new Map([["demo import", importerDescriptor([{ name: "target", required: false, variadic: false }])]]));
        await expect(tooManyDeclaredArgs.parseAsync(["node", "pm", "--pm-path", context.pmPath, "--json", "demo", "import", "x", "y"])).rejects.toThrow(
          /Too many arguments for extension command 'demo import': y.*Use --folder <path>\./,
        );
        expect(handled).toBe(3);

        const missingRequiredDeclaredArg = installRuntime(new Map([["demo import", importerDescriptor([{ name: "target", required: true, variadic: false }])]]));
        await expect(missingRequiredDeclaredArg.parseAsync(["node", "pm", "--pm-path", context.pmPath, "--json", "demo", "import"])).rejects.toThrow(
          /Missing required argument for extension command 'demo import'.*Use --folder <path>\./,
        );
        expect(handled).toBe(3);

        // A non-importer command path accepts free-form positionals via context.args.
        const freeForm = installRuntime(
          new Map([
            [
              "demo run",
              {
                ...importerDescriptor([]),
                command: "demo run",
                action: "demo-run",
                // Nothing states its arguments, as an importer always does, so its handler gets what is typed.
                arguments_declared: undefined,
              },
            ],
          ]),
        );
        await freeForm.parseAsync(["node", "pm", "--pm-path", context.pmPath, "--json", "demo", "run", "anything"]);
        expect(handled).toBe(4);
      } finally {
        stdoutSpy.mockRestore();
      }
    });
  });

  it("reprocesses wrapped variadic action arguments after parser overrides", async () => {
    await withTempPmPath(async (context) => {
      const root = new Command()
        .name("pm")
        .exitOverride()
        .configureOutput({ writeOut: () => {}, writeErr: () => {} });
      root.option("--pm-path <dir>", "PM path");
      let observedValues: string[] = [];
      root.command("collect [values...]").action((values: string[]) => {
        observedValues = values;
      });

      setActiveExtensionRegistrations(createEmptyExtensionRegistrationRegistry());
      setActiveExtensionParsers({
        overrides: [
          {
            layer: "project",
            name: "collect-parser",
            command: "collect",
            run: (runtimeContext) => ({
              args: ["rewritten", ...runtimeContext.args],
              options: runtimeContext.options,
              global: runtimeContext.global,
              pm_root: runtimeContext.pm_root,
            }),
          },
        ],
      });
      setActiveExtensionCommands({ overrides: [], handlers: [] });

      _testOnly.wrapProgramActionsForExtensionHandlers(root);
      await root.parseAsync(["node", "pm", "--pm-path", context.pmPath, "collect", "original"]);

      expect(observedValues).toEqual(["rewritten", "original"]);
    });
  });

  it("passes parser-derived options into wrapped core action handlers", async () => {
    await withTempPmPath(async (context) => {
      const root = new Command().name("pm").exitOverride();
      root.option("--pm-path <dir>", "PM path");
      let observedOptions: Record<string, unknown> = {};
      root
        .command("mutate")
        .option("--original")
        .action((options) => {
          observedOptions = options;
        });

      setActiveExtensionRegistrations(createEmptyExtensionRegistrationRegistry());
      setActiveExtensionParsers({
        overrides: [
          {
            layer: "project",
            name: "mutate-parser",
            command: "mutate",
            run: (runtimeContext) => ({
              options: {
                ...runtimeContext.options,
                ownershipMetadataBypass: true,
              },
            }),
          },
        ],
      });
      setActiveExtensionCommands({ overrides: [], handlers: [] });

      _testOnly.wrapProgramActionsForExtensionHandlers(root);
      await root.parseAsync(["node", "pm", "--pm-path", context.pmPath, "mutate", "--original"]);

      expect(observedOptions).toMatchObject({
        original: true,
        ownershipMetadataBypass: true,
      });
    });
  });

  it("infers post-action telemetry outcomes from command results and process exit codes", () => {
    const previousExitCode = process.exitCode;
    try {
      process.exitCode = undefined;
      setActiveCommandResult({
        exit_code: EXIT_CODE.DEPENDENCY_FAILED,
        warnings: [" linked test failed "],
      });
      expect(_testOnly.buildPostActionTelemetryOutcome()).toMatchObject({
        ok: false,
        exit_code: EXIT_CODE.DEPENDENCY_FAILED,
        error_code: "dependency_failed",
        error: "linked test failed",
        resolution_stage: "execute",
      });

      setActiveCommandResult({
        exitCode: EXIT_CODE.USAGE,
        errorCode: "custom_error",
        errorCategory: "validation",
        commandResolution: "validation_failed",
        resolutionStage: "preflight",
        message: "bad input",
      });
      expect(_testOnly.buildPostActionTelemetryOutcome()).toMatchObject({
        ok: false,
        error_code: "custom_error",
        error_category: "validation",
        command_resolution: "validation_failed",
        resolution_stage: "preflight",
        error: "bad input",
      });

      process.exitCode = EXIT_CODE.CONFLICT;
      setActiveCommandResult({ exit_code: EXIT_CODE.SUCCESS });
      expect(_testOnly.buildPostActionTelemetryOutcome()).toMatchObject({
        ok: false,
        exit_code: EXIT_CODE.CONFLICT,
        error_code: "lock_conflict",
      });

      process.exitCode = undefined;
      setActiveCommandResult({
        exitCode: Number.NaN,
        warnings: [42, "  retry needed  "],
        run_results: [{ status: "passed" }],
      });
      expect(_testOnly.buildPostActionTelemetryOutcome()).toMatchObject({
        ok: true,
        exit_code: EXIT_CODE.SUCCESS,
        error: undefined,
      });

      expect(
        _testOnly.inferPostActionFailureMessage({
          failOnSkippedTriggered: true,
        }),
      ).toBe("linked_test_fail_on_skipped_triggered");
      expect(_testOnly.inferPostActionFailureMessage({ failed: 3 })).toBe("failed_runs:3");
      expect(
        _testOnly.inferPostActionFailureMessage({
          run_results: [{ status: "failed" }, { status: "passed" }],
        }),
      ).toBe("failed_runs:1");
      expect(_testOnly.inferPostActionFailureMessage({})).toBeUndefined();
      expect(_testOnly.inferPostActionErrorCode(false, EXIT_CODE.NOT_FOUND)).toBe("item_not_found");
      expect(_testOnly.inferPostActionErrorCode(false, 99)).toBe("command_failed");
      expect(_testOnly.inferPostActionErrorCode(true, EXIT_CODE.SUCCESS)).toBeUndefined();
    } finally {
      process.exitCode = previousExitCode;
      setActiveCommandResult(undefined);
    }
  });

  it("runs after-command hooks and surfaces warnings outside JSON mode", async () => {
    setActiveCommandResult({ changed: true });
    _testOnly.setActiveExtensionHookContextForTest({
      hooks: {
        beforeCommand: [],
        afterCommand: [
          {
            layer: "project",
            name: "after-warn",
            run: () => {
              throw new Error("after hook failed");
            },
          },
        ],
        onWrite: [],
        onRead: [],
        onIndex: [],
      },
      commandName: "update",
      commandArgs: ["pm-123"],
      commandOptions: { title: "Done" },
      globalOptions: { profile: true } as never,
      pmRoot: "/tmp/pm-root",
      profileEnabled: true,
      migrationBlockers: [],
    });

    const stderr = await captureStderrAsync(async () => {
      await _testOnly.runAndClearAfterCommandHooks({
        ok: false,
        error: "failed",
        exit_code: EXIT_CODE.GENERIC_FAILURE,
        error_code: "command_failed",
        error_category: "runtime",
        command_resolution: "runtime_failed",
        resolution_stage: "execute",
      });
    });

    expect(stderr).toContain("[pm] warning: afterCommand hook_warnings=");
    expect(stderr).toContain("extension_hook_failed:project:after-warn:afterCommand");
    expect(stderr).toContain("profile:extensions hook_warnings=");
  });

  it("attributes mutation feedback to the configured default author", async () => {
    const pmRoot = await mkdtemp(path.join(os.tmpdir(), "pm-default-author-"));
    const previousAuthor = process.env.PM_AUTHOR;
    delete process.env.PM_AUTHOR;
    try {
      await writeSettings(pmRoot, {
        ...(await readSettings(pmRoot)),
        author_default: "configured-agent",
      });
      recordAfterCommandAffectedItem({
        id: "pm-default-author",
        type: "Task",
        status: "open",
        changed_fields: ["status"],
        snapshot: { id: "pm-default-author", type: "Task", status: "open" },
      });
      _testOnly.setActiveExtensionHookContextForTest({
        hooks: {
          beforeCommand: [],
          afterCommand: [],
          onWrite: [],
          onRead: [],
          onIndex: [],
        },
        commandName: "update",
        commandArgs: ["pm-default-author"],
        commandOptions: {},
        globalOptions: {} as never,
        pmRoot,
        profileEnabled: false,
        migrationBlockers: [],
      });
      await _testOnly.runAndClearAfterCommandHooks({
        ok: true,
        exit_code: EXIT_CODE.SUCCESS,
        command_resolution: "success",
        resolution_stage: "execute",
      });
      expect(await readFile(path.join(pmRoot, "runtime", "context-usage.jsonl"), "utf8")).toContain('"author":"configured-agent"');
    } finally {
      if (previousAuthor === undefined) delete process.env.PM_AUTHOR;
      else process.env.PM_AUTHOR = previousAuthor;
      await rm(pmRoot, { recursive: true, force: true });
    }
  });

  it("falls back to raw after-command exception messages", async () => {
    _testOnly.setActiveExtensionHookContextForTest({
      hooks: {
        beforeCommand: [],
        afterCommand: [] as never,
        onWrite: [],
        onRead: [],
        onIndex: [],
      },
      commandName: "update",
      commandArgs: ["pm-123"],
      commandOptions: {},
      globalOptions: { profile: true } as never,
      pmRoot: "/tmp/pm-root",
      profileEnabled: true,
      migrationBlockers: [],
    });

    const extensions = await import("../../../src/core/extensions/index.js");
    const spy = vi.spyOn(extensions, "runAfterCommandHooks").mockRejectedValueOnce("plain after failure");
    try {
      const stderr = await captureStderrAsync(async () => {
        await _testOnly.runAndClearAfterCommandHooks({
          ok: false,
          error: "failed",
          exit_code: EXIT_CODE.GENERIC_FAILURE,
          error_code: "command_failed",
          error_category: "runtime",
          command_resolution: "runtime_failed",
          resolution_stage: "execute",
        });
      });
      expect(stderr).toContain("afterCommand hooks failed: plain after failure");
    } finally {
      spy.mockRestore();
    }
  });

  it("clears after-command hooks without stderr when no runtime or JSON output suppresses warnings", async () => {
    const noRuntimeStderr = await captureStderrAsync(async () => {
      await _testOnly.runAndClearAfterCommandHooks({
        ok: true,
        exit_code: EXIT_CODE.SUCCESS,
        command_resolution: "success",
        resolution_stage: "execute",
      });
    });
    expect(noRuntimeStderr).toBe("");

    _testOnly.setActiveExtensionHookContextForTest({
      hooks: {
        beforeCommand: [],
        afterCommand: [
          {
            layer: "project",
            name: "after-json",
            run: () => {
              throw new Error("suppressed");
            },
          },
        ],
        onWrite: [],
        onRead: [],
        onIndex: [],
      },
      commandName: "list",
      commandArgs: [],
      commandOptions: {},
      globalOptions: { json: true, profile: false } as never,
      pmRoot: "/tmp/pm-root",
      profileEnabled: false,
      migrationBlockers: [],
    });

    const jsonSuppressedStderr = await captureStderrAsync(async () => {
      await _testOnly.runAndClearAfterCommandHooks({
        ok: false,
        error: "failed",
        exit_code: EXIT_CODE.GENERIC_FAILURE,
        error_code: "command_failed",
        error_category: "runtime",
        command_resolution: "runtime_failed",
        resolution_stage: "execute",
      });
    });
    expect(jsonSuppressedStderr).toBe("");
  });

  /** A history-redact typo refusal whose inline value is redacted in every field, the typo named as typed. */
  function expectInlineTypoRedacted(params: { typo: string; canonical: string; normalized: string; canary: string }): void {
    const { typo, canonical, normalized, canary } = params;
    let thrown: unknown;
    try {
      _testOnly.enforceExplicitRetryForFlagTypos({
        commandName: "history-redact",
        argv: ["history-redact", "pm-example", `${normalized}=${canary}`],
        trace: [{ reason: "flag_typo", from: `${typo}=${canary}`, to: `${canonical}=${canary}` }],
      }, ["history-redact", "pm-example", `${normalized}=${canary}`]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeDefined();
    expect(JSON.stringify(thrown)).not.toContain(canary);
    expect(thrown).toMatchObject({ message: expect.not.stringContaining(canary) });
    expect(thrown).toMatchObject({
      message: expect.stringContaining(`${typo}=[redacted]`),
      context: {
        examples: [expect.stringContaining(`${normalized}=[redacted]`)],
        recovery: {
          normalized_args: expect.arrayContaining([`${normalized}=[redacted]`]),
          suggested_retry: expect.stringContaining(`${normalized}=[redacted]`),
        },
      },
    });
  }

  it("builds default preflight decisions and rejects canonicalized flag typos explicitly", () => {
    // The tests pass the argv they build as the typed one too, unless a case says otherwise.
    type TypoInvocation = Parameters<typeof _testOnly.enforceExplicitRetryForFlagTypos>[0];
    const enforceTypo = (invocation: TypoInvocation, rawArgv: readonly string[] = invocation.argv): void =>
      _testOnly.enforceExplicitRetryForFlagTypos(invocation, rawArgv);
    expect(_testOnly.defaultPreflightDecision()).toEqual({
      enforce_item_format_gate: true,
      run_preflight_item_format_sync: true,
      run_extension_migrations: true,
      enforce_mandatory_migration_gate: true,
    });
    expect(() =>
      enforceTypo({
        commandName: "list",
        argv: ["list", "--status", "open"],
        trace: [{ reason: "flag_typo", from: "--stats", to: "--status" }],
      }),
    ).toThrow("Refusing to auto-correct option --stats to --status");
    expect(() =>
      enforceTypo({
        commandName: "create",
        argv: ["create", "--title", "bug"],
        trace: [{ reason: "flag_typo", from: "--titel", to: ["--title"] }],
      }),
    ).toThrow("Refusing to auto-correct mutating option --titel to --title");
    expect(
      enforceTypo({
        commandName: undefined,
        argv: [],
        trace: [{ reason: "flag_typo", from: "--titel", to: ["--title"] }],
      }),
    ).toBeUndefined();
    expect(() =>
      enforceTypo({
        commandName: "list",
        argv: ["list", "--status", "open"],
        trace: [{ reason: "flag_typo", from: "--stats", to: undefined } as never],
      }),
    ).toThrow("to the canonical flag");

    for (const { typo, canonical } of [
      { typo: "--litteral", canonical: "--literal" },
      { typo: "--regx", canonical: "--regex" },
      { typo: "--replacment", canonical: "--replacement" },
    ]) {
      const canary = `${canonical.slice(2)}-typo-canary-864`;
      // Bootstrap's normalized argv carries the corrected flag; a normalized argv that still carried the typo
      // spelling is redacted by the corrected reading and shown as normalized (Codex review on PR #1862).
      for (const normalized of [canonical, typo]) expectInlineTypoRedacted({ typo, canonical, normalized, canary });
    }

    const separateValueCanary = "separate-typo-canary-864";
    let separateValueError: unknown;
    try {
      enforceTypo({
        commandName: "history-redact",
        argv: ["history-redact", "pm-example", "--litteral", separateValueCanary],
        trace: [{ reason: "flag_typo", from: "--litteral", to: "--literal" }],
      });
    } catch (error) {
      separateValueError = error;
    }
    // The value is redacted by the corrected reading, and the token shows as normalized (Codex review on PR #1862).
    expect(separateValueError).toMatchObject({
      context: {
        recovery: {
          normalized_args: ["history-redact", "pm-example", "--litteral", "[redacted]"],
        },
      },
    });
    expect(JSON.stringify(separateValueError)).not.toContain(separateValueCanary);

    // The recovery keeps what the caller typed; only the retry carries the correction (GH-1855).
    const typed = ["--pm-path", "/tmp/t", "get", "pm-1", "--deph", "full", "--json"];
    expect(() =>
      enforceTypo(
        { commandName: "get", argv: ["--pm-path", "/tmp/t", "get", "pm-1", "--depth", "full", "--json"], trace: [{ reason: "flag_typo", from: "--deph", to: "--depth" }] },
        typed,
      ),
    ).toThrow(
      expect.objectContaining({
        context: expect.objectContaining({
          recovery: {
            attempted_command: "pm --pm-path /tmp/t get pm-1 --deph full --json",
            normalized_args: ["--pm-path", "/tmp/t", "get", "pm-1", "--depth", "full", "--json"],
            provided_fields: ["--pm-path", "--deph", "--json"],
            suggested_retry: "pm --pm-path /tmp/t get pm-1 --depth full --json",
          },
        }),
      }),
    );
    // Greptile review on PR #1862: every mistyped sensitive flag is redacted, not just the first one the refusal names.
    for (const rawArgv of [
      ["history-redact", "pm-example", "--literl=first-typo-canary", "--replacment=second-typo-canary"],
      ["history-redact", "pm-example", "--literl", "first-typo-canary", "--replacment", "second-typo-canary"],
    ]) {
      let twoTypoError: unknown;
      try {
        enforceTypo(normalizeBootstrapInvocation([...rawArgv]), rawArgv);
      } catch (error) {
        twoTypoError = error;
      }
      expect(JSON.stringify(twoTypoError)).not.toContain("first-typo-canary");
      expect(JSON.stringify(twoTypoError)).not.toContain("second-typo-canary");
      expect((twoTypoError as Error).message).not.toMatch(/typo-canary/u);
    }

    expect(() =>
      enforceTypo({
        commandName: "history-redact",
        argv: ["history-redact", "--literal", "value"],
        trace: [{ reason: "flag_typo", from: undefined, to: "--literal" } as never],
      }),
    ).toThrow("Refusing to auto-correct");
    // A history-redact typo with no recorded correction names the canonical flag generically.
    expect(() =>
      enforceTypo({
        commandName: "history-redact",
        argv: ["history-redact", "pm-example", "--dry-run"],
        trace: [{ reason: "flag_typo", from: "--dry-rn", to: [] } as never],
      }),
    ).toThrow("option --dry-rn to the canonical flag");
  });

  it("echoes a flag-typo refusal's typed attempt outside history redact, and the normalized redaction inside it (GH-1855, Codex and Greptile reviews on PR #1862)", () => {
    type TypoInvocation = Parameters<typeof _testOnly.enforceExplicitRetryForFlagTypos>[0];
    const refusal = (rawArgv: string[], invocation: TypoInvocation = normalizeBootstrapInvocation([...rawArgv])) => {
      try {
        _testOnly.enforceExplicitRetryForFlagTypos(invocation, rawArgv);
      } catch (error) {
        // The CLI renders the recovery through buildPmCliRecoveryContext, so the fields are read as a caller gets them.
        const { context, message } = error as Error & { context: { examples: string[]; recovery: { attempted_command?: string } } };
        const { recovery } = _testOnly.buildPmCliRecoveryContext(context as never, invocation.argv, message) as { recovery: { attempted_command: string; provided_fields: string[] } };
        return { attempted: recovery.attempted_command, producerAttempt: context.recovery.attempted_command, fields: recovery.provided_fields, examples: context.examples, message, text: `${message}\u0000${JSON.stringify(error)}\u0000${JSON.stringify(recovery)}` };
      }
      throw new Error("expected a typo refusal");
    };
    // Outside history redact nothing is redacted, so the attempt is what was typed, whatever bootstrap merges,
    // replaces or binds; an executable alias is dropped, and provided_fields stops at the terminator.
    expect(refusal(["create", "Task", "Sample", "--tags", "first", "--tgs", "second", "--json"]))
      .toMatchObject({ attempted: "pm create Task Sample --tags first --tgs second --json", fields: ["--tags", "--tgs", "--json"] });
    expect(refusal(["get", "pm-example", "--deph", "--help", "--depth", "brief", "--json"]))
      .toMatchObject({ attempted: "pm get pm-example --deph --help --depth brief --json", fields: ["--deph", "--help", "--depth", "--json"] });
    expect(refusal(["history", "attest", "pm-example", "--verify", "--ouput", "--output", "done", "--json"]))
      .toMatchObject({ attempted: "pm history attest pm-example --verify --ouput --output done --json", fields: ["--verify", "--ouput", "--output", "--json"] });
    for (const executable of ["pm", "pm-cli"]) {
      expect(refusal([executable, "get", "pm-example", "--deph=full", "--json"]), executable)
        .toMatchObject({ attempted: "pm get pm-example --deph=full --json", fields: ["--deph", "--json"] });
    }
    expect(refusal(["get", "pm-example", "--deph", "full", "--", "--other"]).fields).toEqual(["--deph"]);
    // The exception follows the normalized command: a typo whose value reads like the redact subcommand is a
    // history query, echoed as typed.
    expect(refusal(["history", "--authr", "redact", "pm-example", "--json"]))
      .toMatchObject({ attempted: "pm history --authr redact pm-example --json", fields: ["--authr", "--json"] });
    // Bootstrap reads any long spelling as a typo candidate, a leading underscore included, so provided_fields lists it.
    expect(refusal(["history", "--_authr", "redact", "pm-example", "--json"]))
      .toMatchObject({ attempted: "pm history --_authr redact pm-example --json", fields: ["--_authr", "--json"] });
    // A token bootstrap corrected is a flag whatever its shape, so a spelling with a space keeps its typed name.
    expect(refusal(["update", "pm-example", "--close reason=done", "--json"]).fields).toEqual(["--close reason", "--json"]);
    // Recovery fields are trimmed when written, so a spelling that differs only by a trailing space is one field.
    expect(refusal(["get", "pm-example", "--depth =brief", "--depth=full", "--json"]).fields).toEqual(["--depth", "--json"]);
    // history redact never shows a matcher value. Bootstrap moves and reshapes tokens, so no reading of the typed
    // tokens can be bound to its redaction: the attempt is the normalized, redacted invocation, as on main, and the
    // message still names the typo.
    expect(refusal(["history", "redact", "pm-example", "--literl", "word-value-canary", "--replacement", "done"])).toMatchObject({
      attempted: 'pm history redact pm-example --literal "[redacted]" --replacement "[redacted]"',
      producerAttempt: undefined,
      fields: ["--literal", "--replacement"],
      message: expect.stringContaining("--literl"),
    });
    expect(refusal(["pm", "history-redact", "pm-example", "--literl=prefixed-value-canary"]))
      .toMatchObject({ attempted: 'pm history-redact pm-example "--literal=[redacted]"', message: expect.stringContaining("--literl=[redacted]") });
    // Each reproduction from the review rounds keeps every hidden value out of every field, the message included.
    for (const rawArgv of [
      ["history", "redact", "pm-example", "--dry-rn", "--literl", "word", "--json", "--", "--literl", "--replacement", "done-value-canary"],
      ["--json", "history", "redact", "pm-example", "message=Use --json", "--literl", "story-value-canary", "--replacement", "done"],
      ["history", "redact", "--dry-rn", "--literal", "message=done-value-canary", "--replacement", "--mesage", "pm-example", "--json"],
      ["history", "redact", "pm-example", "literal:apple-value-canary", "--replacment", "done"],
      ["history", "redact", "pm-example", "literl=bare-value-canary", "--replacment", "again"],
      ["history-redact", "--literl", "--id", "pm-example", "--mess_age=apple-value-canary", "--replacement", "done", "--json"],
      ["history", "redact", "--id=--literl=apple-value-canary", "--replacement", "done", "--json"],
      ["history", "redact", "pm-example", "--literl", "apple", "--pm-path", "--literl", "--replacment", "done-value-canary", "--json"],
      ["history-redact", "pm-example", "--literal=--mesage literal:done-value-canary", "--mesage", "literal:shown", "--json"],
      ["history", "redact", "pm-example", "--json", "--dry-rn", "--literl", "--", "--literl", "--reason", "done"],
    ]) {
      expect(refusal(rawArgv).text, rawArgv.join(" ")).not.toMatch(/value-canary/u);
    }
    // A typo bootstrap read as a matcher value is named in the message by neither spelling, even when an operand
    // after the terminator, which bootstrap never corrects, has the corrected spelling.
    for (const rawArgv of [
      ["--json", "history", "redact", "--lit_eral", "--dry-rn=apple-value-canary", "pm-example"],
      ["history", "redact", "pm-example", "--literal", "--dry-rn", "--json", "--", "--dry-run"],
      // A hidden occurrence withholds the typo even when a later one, typed correctly, is shown.
      ["history", "redact", "pm-example", "--literal", "--dry-rn", "--dry-run", "--json"],
      // A list merge folds the corrected token's value into a hidden matcher, and option binding folds the corrected
      // token itself into one.
      ["--Author", "create", "history", "redact", "pm-example", "--literal", "--tgs=done-value-canary", "--tags=apple", "--json"],
      ["--Author", "history attest", "history-redact", "pm-example", "--literal", "--verify", "--ouput=done-value-canary", "--json"],
      // A merged contribution that holds a comma.
      ["--Author", "create", "history", "redact", "pm-example", "--literal", "--tgs=done-value-canary,pear", "--tags=apple", "--json"],
    ]) {
      const hiddenTypo = refusal(rawArgv);
      expect(hiddenTypo.message, rawArgv.join(" ")).toContain("option [redacted] to [redacted]");
      expect(hiddenTypo.text, rawArgv.join(" ")).not.toMatch(/value-canary|--dry-rn/u);
    }
    // The message shows flag names only, an inline value redacted, and names the typo when neither name occurs in
    // any hidden text, a typo help discovery replaced included, as on main.
    expect(refusal(["history-redact", "pm-example", "--dry-rn", "--help", "--json"]).message).toContain("option --dry-rn to --dry-run");
    expect(refusal(["history", "redact", "pm-example", "--literal", "word", "--mesage=apple", "--json"]).message)
      .toContain("option --mesage=[redacted] to --message=[redacted]");
    // A matcher holding only the typed spelling, trailing space trimmed, withholds the typo but keeps the correction,
    // so the refusal's surface stays the corrected flag, as on main.
    expect(refusal(["history", "redact", "pm-example", "--literal=--mesage", "--mesage=done", "--json"]).message)
      .toContain("option [redacted] to --message=[redacted]");
    expect(refusal(["history", "redact", "pm-example", "--literal=--replacment", "--replacment =done", "--json"]).message)
      .toContain("option [redacted] to --replacement=[redacted]");
    // The message never shows a typo's value, even one that repeats a matcher.
    const repeatedValue = refusal(["history", "redact", "pm-example", "--literal", "secret-value-canary", "--mesage=secret-value-canary", "--json"]);
    expect(repeatedValue.message).toContain("option --mesage=[redacted] to --message=[redacted]");
    expect(repeatedValue.message).not.toContain("value-canary");
    // Without source positions a matcher that holds the flag's name cannot be told apart from the typo, so the
    // message names neither, though main names the typo in these (pm-y0kn93).
    for (const rawArgv of [
      ["history", "redact", "pm-example", "--dry-rn", "--json", "--", "--literal", "--dry-run"],
      ["history", "redact", "pm-example", "--literal", "--message=done", "--mesage=apple", "--json"],
      ["history-redact", "pm-example", "--literal", "--message=done", "--mesage", "--help", "--json"],
      ["history-redact", "pm-example", "--literal", "title=--message", "--mesage", "--help", "--json"],
      ["history", "redact", "pm-example", "--literal", "--message=done,apple", "--mesage=apple", "--json"],
    ]) {
      expect(refusal(rawArgv).message, rawArgv.join(" ")).toContain("option [redacted] to [redacted]");
    }
    // provided_fields reads the same redaction the attempt shows, and stops where the normalized terminator stood,
    // even when the redaction hid it as a matcher value.
    expect(refusal(["history-redact", "pm-example", "--literl", "word", "--pm-path", "--literl", "--message", "done", "--json"]))
      .toMatchObject({ attempted: 'pm history-redact pm-example --literal "[redacted]" --pm-path --literl --message done --json', fields: ["--literal", "--pm-path", "--literl", "--message", "--json"] });
    expect(refusal(["history", "redact", "pm-example", "--json", "--dry-rn", "--literl", "--", "--literl", "--reason", "done"]))
      .toMatchObject({ attempted: 'pm history redact pm-example --json --dry-run --literal "[redacted]" --literl --reason done', fields: ["--json", "--dry-run", "--literal"] });
    // Bootstrap rewrites nothing past the terminator, so the corrected reading stops there: the operands keep their
    // own spelling and only the replacement value after them is redacted.
    expect(refusal(["history", "redact", "pm-example", "--literl", "word", "--json", "--", "--literl", "--replacement", "done"]).examples)
      .toEqual(['pm history redact pm-example --literal "[redacted]" --json -- --literl --replacement "[redacted]"']);
    // examples show the normalized tokens, so a path value spelled like the typo is not re-spelled, and the
    // replacement value stays redacted.
    expect(refusal(["history", "redact", "pm-example", "--literl", "literal", "--json", "--pm-path", "--literl"]).examples)
      .toEqual(['pm history redact pm-example --literal "[redacted]" --json --pm-path --literl']);
  });

  it("collects mandatory migration blockers with normalized statuses and stable fallback ids", () => {
    expect(resolveMigrationId({ id: " explicit " }, 0)).toBe("explicit");
    expect(resolveMigrationId({ id: " " }, 4)).toBe("migration-005");
    expect(resolveNormalizedMigrationStatus({ status: " FAILED " })).toBe("failed");
    expect(resolveNormalizedMigrationStatus({ status: " " })).toBe("pending");

    expect(
      collectMandatoryMigrationBlockers([
        {
          layer: "project",
          name: "beta",
          definition: {
            mandatory: true,
            id: "project-beta",
            status: "PENDING",
          },
        },
        {
          layer: "project",
          name: "alpha",
          definition: { mandatory: true, status: "failed" },
        },
        {
          layer: "project",
          name: "alpha",
          definition: {
            mandatory: true,
            id: "migration-001",
            status: "pending",
          },
        },
        {
          layer: "global",
          name: "zeta",
          definition: { mandatory: true, id: "done", status: "applied" },
        },
        {
          layer: "global",
          name: "alpha",
          definition: {
            mandatory: true,
            id: "global-alpha",
            status: "blocked",
          },
        },
        {
          layer: "project",
          name: "ignored",
          definition: {
            mandatory: false,
            id: "not-mandatory",
            status: "pending",
          },
        },
      ]),
    ).toEqual([
      {
        layer: "global",
        name: "alpha",
        id: "global-alpha",
        status: "blocked",
      },
      {
        layer: "project",
        name: "alpha",
        id: "migration-001",
        status: "pending",
      },
      {
        layer: "project",
        name: "alpha",
        id: "migration-002",
        status: "failed",
      },
      {
        layer: "project",
        name: "beta",
        id: "project-beta",
        status: "pending",
      },
    ]);
  });

  it("classifies write-gate mutation commands and force bypass support", () => {
    expect(decideWriteGate("create", { force: true })).toEqual({
      isMutation: true,
      forceCapable: false,
      forceRequested: false,
    });
    expect(decideWriteGate("update", { force: true })).toEqual({
      isMutation: true,
      forceCapable: true,
      forceRequested: true,
    });
    expect(decideWriteGate("comments", { add: "note" })).toMatchObject({
      isMutation: true,
      forceCapable: true,
    });
    expect(decideWriteGate("notes", { add: ["not-mutating-for-notes"] })).toMatchObject({
      isMutation: false,
      forceCapable: true,
    });
    expect(decideWriteGate("files", { add: [], remove: ["src/cli/main.ts"] })).toMatchObject({
      isMutation: true,
      forceCapable: true,
    });
    expect(decideWriteGate("docs", { add: [], remove: [] })).toMatchObject({
      isMutation: false,
      forceCapable: true,
    });
    expect(decideWriteGate("list", { force: true })).toEqual({
      isMutation: false,
      forceCapable: false,
      forceRequested: false,
    });
  });

  it("blocks unresolved mandatory migrations only for mutating writes without an allowed force bypass", () => {
    const blockers = [
      {
        layer: "project" as const,
        name: "schema-pack",
        id: "schema-v2",
        status: "pending",
      },
    ];

    expect(() => enforceMandatoryMigrationWriteGate("create", {}, [])).not.toThrow();
    expect(() => enforceMandatoryMigrationWriteGate("list", {}, blockers)).not.toThrow();
    expect(() => enforceMandatoryMigrationWriteGate("update", { force: true }, blockers)).not.toThrow();

    expect(() => enforceMandatoryMigrationWriteGate("update", {}, blockers)).toThrow(
      /extension_migration_blocking:project:schema-pack:schema-v2:pending.*Re-run this command with --force to bypass/,
    );
    expect(() => enforceMandatoryMigrationWriteGate("create", { force: true }, blockers)).toThrow(/This command path does not support --force bypass/);
  });

  it("short-circuits item-format preflight gates for reads, disabled decisions, and missing settings", async () => {
    const missingSettingsRoot = await mkdtemp(path.join(os.tmpdir(), "pm-migration-gate-"));
    try {
      await enforceItemFormatWriteGateAndPreflightMigration("create", {}, missingSettingsRoot, {
        enforce_item_format_gate: true,
        run_preflight_item_format_sync: true,
        run_extension_migrations: true,
        enforce_mandatory_migration_gate: true,
      });
    } finally {
      await rm(missingSettingsRoot, { recursive: true, force: true });
    }

    await withTempPmPath(async (context) => {
      await enforceItemFormatWriteGateAndPreflightMigration("list", {}, context.pmPath, {
        enforce_item_format_gate: true,
        run_preflight_item_format_sync: true,
        run_extension_migrations: true,
        enforce_mandatory_migration_gate: true,
      });
      await enforceItemFormatWriteGateAndPreflightMigration("create", {}, context.pmPath, {
        enforce_item_format_gate: false,
        run_preflight_item_format_sync: false,
        run_extension_migrations: true,
        enforce_mandatory_migration_gate: true,
      });
      await enforceItemFormatWriteGateAndPreflightMigration("create", {}, context.pmPath, {
        enforce_item_format_gate: true,
        run_preflight_item_format_sync: true,
        run_extension_migrations: true,
        enforce_mandatory_migration_gate: true,
      });

      const settingsPath = path.join(context.pmPath, "settings.json");
      await writeFile(settingsPath, `${JSON.stringify({ version: 1 })}\n`, "utf8");
      const typeRegistryModule = await import("../../../src/core/item/type-registry.js");
      const migrationRegistrySpy = vi.spyOn(typeRegistryModule, "resolveItemTypeRegistry");
      const fallbackStderr = await captureStderrAsync(async () => {
        await enforceItemFormatWriteGateAndPreflightMigration("create", {}, context.pmPath, {
          enforce_item_format_gate: true,
          run_preflight_item_format_sync: true,
          run_extension_migrations: true,
          enforce_mandatory_migration_gate: true,
        });
      });
      expect(fallbackStderr).toContain("warning:settings_read_invalid_schema");
      // pm-4zpq71: an unreadable document is never rewritten by the automatic
      // format pin, and the pre-mutation format migration never runs on the
      // fallback's format and schema.
      expect(await readFile(settingsPath, "utf8")).toBe(`${JSON.stringify({ version: 1 })}\n`);
      expect(migrationRegistrySpy).not.toHaveBeenCalled();
      migrationRegistrySpy.mockRestore();

      // A readable document without an explicit item_format is still pinned.
      await writeFile(settingsPath, `${JSON.stringify({ ...SETTINGS_DEFAULTS, item_format: undefined }, null, 2)}\n`, "utf8");
      await enforceItemFormatWriteGateAndPreflightMigration("create", {}, context.pmPath, {
        enforce_item_format_gate: true,
        run_preflight_item_format_sync: false,
        run_extension_migrations: true,
        enforce_mandatory_migration_gate: true,
      });
      expect(await readFile(settingsPath, "utf8")).toContain('"item_format": "toon"');
    });
  });
});

describe("CLI bootstrap argument helpers", () => {
  it("parses global bootstrap flags with pm-path precedence and help command paths", () => {
    expect(parseBootstrapGlobalOptions(["--path", "legacy", "--pm-path=preferred", "--no-extensions", "--no-pager", "--json", "--quiet", "list"])).toEqual({
      path: "preferred",
      noExtensions: true,
      noPager: true,
      json: true,
      quiet: true,
      lean: false,
      tokenAccounting: false,
    });

    expect(parseBootstrapHelpRequest(["--json", "help", "extension", "doctor", "--explain"])).toEqual({
      requested: true,
      commandPathTokens: ["extension", "doctor"],
    });
    expect(parseBootstrapHelpRequest(["help", "extension", "-x", "doctor"])).toEqual({
      requested: true,
      commandPathTokens: ["extension"],
    });
    expect(parseBootstrapHelpRequest(["--json", "create", "--type", "Task", "--help"])).toEqual({
      requested: true,
      commandPathTokens: ["create"],
    });
    expect(parseBootstrapTypeValue(["create", "--type=", "--type", " Task "])).toBe("Task");
  });

  it("covers pager, path, command-token, and help parsing edge cases", () => {
    expect(parseBootstrapGlobalOptions(["--path=", "--pm-path", "", "--", "--json"])).toEqual({
      path: undefined,
      noExtensions: false,
      noPager: false,
      json: false,
      quiet: false,
      lean: false,
      tokenAccounting: false,
    });
    expect(stripGlobalBootstrapTokens(["--json", "--pm-path", "tracker", "--profile", "list", "--", "--quiet"])).toEqual(["list"]);
    expect(stripGlobalBootstrapTokens(["--path=tracker", "--pm-path=preferred", "list"])).toEqual(["list"]);
    expect(parseBootstrapCommandName(["--path", "tracker", "--unknown", "list"])).toBe("list");
    expect(parseBootstrapCommandName(["--", "list"])).toBeUndefined();
    expect(parseBootstrapHelpRequest(["help", "--json", "ignored"])).toEqual({
      requested: true,
      commandPathTokens: ["ignored"],
    });
    expect(parseBootstrapHelpRequest(["--", "list", "--help"])).toEqual({
      requested: false,
      commandPathTokens: [],
    });

    const previousPager = process.env.PAGER;
    const previousManpager = process.env.MANPAGER;
    const previousGitPager = process.env.GIT_PAGER;
    const previousLess = process.env.LESS;
    const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    try {
      Object.defineProperty(process.stdout, "isTTY", {
        configurable: true,
        value: true,
      });
      process.env.PAGER = "less";
      process.env.MANPAGER = "less";
      process.env.GIT_PAGER = "less";
      process.env.LESS = " ";
      applyBootstrapPagerPolicy(["list", "--help"]);
      expect(process.env.PAGER).toBe("less");

      Object.defineProperty(process.stdout, "isTTY", {
        configurable: true,
        value: false,
      });
      applyBootstrapPagerPolicy(["list", "--help"]);
      expect(process.env.PAGER).toBe("cat");
      expect(process.env.MANPAGER).toBe("cat");
      expect(process.env.GIT_PAGER).toBe("cat");
      expect(process.env.LESS).toBe("FRX");

      process.env.LESS = "R";
      applyBootstrapPagerPolicy(["--no-pager", "list"]);
      expect(process.env.LESS).toBe("R");
    } finally {
      if (stdoutDescriptor) {
        Object.defineProperty(process.stdout, "isTTY", stdoutDescriptor);
      }
      if (previousPager === undefined) delete process.env.PAGER;
      else process.env.PAGER = previousPager;
      if (previousManpager === undefined) delete process.env.MANPAGER;
      else process.env.MANPAGER = previousManpager;
      if (previousGitPager === undefined) delete process.env.GIT_PAGER;
      else process.env.GIT_PAGER = previousGitPager;
      if (previousLess === undefined) delete process.env.LESS;
      else process.env.LESS = previousLess;
    }
  });

  it("normalizes extension action syntax, aliases, bare fields, linked tests, and list flags", () => {
    expect(normalizeLegacyExtensionActionSyntax(["list"])).toEqual(["list"]);
    expect(normalizeLegacyExtensionActionSyntax(["extension"])).toEqual(["extension"]);
    expect(normalizeLegacyExtensionActionSyntax(["extension", "--doctor"])).toEqual(["extension", "--doctor"]);
    expect(normalizeLegacyExtensionActionSyntax(["extension", "unknown"])).toEqual(["extension", "unknown"]);
    expect(normalizeLegacyExtensionActionSyntax(["extension", "doctor", "--doctor"])).toEqual(["extension", "doctor", "--doctor"]);
    expect(normalizeLegacyExtensionActionSyntax(["extension", "doctor", "pkg"])).toEqual(["extension", "--doctor", "pkg"]);
    expect(normalizeLegacyExtensionActionSyntax(["extension", "doctor", "--help"])).toEqual(["extension", "doctor", "--help"]);

    expect(listAliasPluralKeys("priority")).toEqual(["prioritys", "priorities"]);
    expect(listAliasPluralKeys("status")).toEqual(["statuss"]);

    const trace: Parameters<typeof mergeLinkedTestTwoTokenEntries>[2] = [];
    expect(mergeLinkedTestTwoTokenEntries(["comments", "pm-1", "--add", "body", "done"], "comments", [])).toEqual(["comments", "pm-1", "--add", "body", "done"]);
    expect(mergeLinkedTestTwoTokenEntries(["test", "pm-1", "--add", "command", "pnpm test -- unit"], "test", trace)).toEqual([
      "test",
      "pm-1",
      "--add",
      "command=pnpm test -- unit",
    ]);
    expect(trace).toEqual([
      {
        from: "--add command pnpm test -- unit",
        to: ["--add", "command=pnpm test -- unit"],
        reason: "bare_key_value",
        confidence: "high",
      },
    ]);
    expect(mergeLinkedTestTwoTokenEntries(["test", "pm-1", "--add", "command", "pnpm", "test"], "test", [])).toEqual(["test", "pm-1", "--add", "command", "pnpm", "test"]);

    const coalesced = coalesceRepeatedListFlags(["--pm-path", "--tags", "create", "--tags", "alpha", "--tags=beta", "--tags"], new Set(["--tags"]), new Set(["--pm-path"]));
    expect(coalesced.argv).toEqual(["--pm-path", "--tags", "create", "--tags=alpha,beta", "--tags"]);
    expect(coalesced.events).toEqual([
      {
        from: "--tags (x2)",
        to: ["--tags=alpha,beta"],
        reason: "list_merge",
        confidence: "high",
      },
    ]);
    expect(coalesceRepeatedListFlags(["--tags", "alpha", "--"], new Set(["--tags"])).argv).toEqual(["--tags", "alpha", "--"]);
    expect(coalesceRepeatedListFlags(["--tags", "alpha"], new Set(["--tags"])).argv).toEqual(["--tags", "alpha"]);
    expect(coalesceRepeatedListFlags(["--tags"], new Set(["--tags"])).argv).toEqual(["--tags"]);
    expect(coalesceRepeatedListFlags(["--pm-path", "--tags", "--tags", "alpha"], new Set(["--tags"]), new Set(["--pm-path"])).argv).toEqual([
      "--pm-path",
      "--tags",
      "--tags",
      "alpha",
    ]);
    expect(coalesceRepeatedListFlags(["--tags", "alpha", "--labels", "beta"], new Set(["--tags", "--labels"])).argv).toEqual(["--tags", "alpha", "--labels", "beta"]);

    const normalized = normalizeBootstrapInvocation(["show", "pm-1", "title:Fixed", "--add-tag", "coverage", "--add_tag=cli"]);
    expect(normalized.commandName).toBe("get");
    expect(normalized.argv[0]).toBe("get");
    expect(normalized.trace.map((entry) => entry.reason)).toEqual(expect.arrayContaining(["command_alias"]));

    const createNormalized = normalizeBootstrapInvocation(["create", "add_tag=coverage", "tilte=Bug", "--tags", "one", "--tags=two"]);
    expect(createNormalized.argv).toEqual(expect.arrayContaining(["--add-tags", "coverage", "--title", "Bug", "--tags=one,two"]));
    expect(createNormalized.trace.map((entry) => entry.reason)).toEqual(expect.arrayContaining(["bare_key_value", "list_merge"]));

    expect(normalizeBootstrapInvocation(["test", "pm-1", "--add", "command", "PM_PATH=/tmp/x"])).toMatchObject({
      argv: ["item", "test", "pm-1", "--add", "command=PM_PATH=/tmp/x"],
    });
    expect(normalizeBootstrapInvocation(["extension", "install", "guide-shell"]).trace).toEqual([
      {
        from: "extension install guide-shell",
        to: ["extension", "--install", "guide-shell"],
        reason: "legacy_extension_action",
        confidence: "high",
      },
    ]);
    expect(normalizeBootstrapInvocation(["package", "install", "--package-source", "builtin"]).commandName).toBe("package");
    expect(parseBootstrapTypeValue(["create", "--type="])).toBeUndefined();
    expect(parseBootstrapTypeValue(["create", "--type", " "])).toBeUndefined();
  });
});

describe("CLI guide topic helpers", () => {
  it("resolves aliases and returns defensive topic copies", () => {
    expect(listGuideTopicIds()).toEqual(expect.arrayContaining(["quickstart", "commands", "workflows", "sdk", "extensions", "skills", "harnesses", "release"]));
    expect(resolveGuideTopic("agent_skills")?.id).toBe("skills");
    expect(resolveGuideTopic("  ")).toBeNull();
    expect(resolveGuideTopic(undefined)).toBeNull();

    const topics = listGuideTopics();
    const quickstart = topics.find((topic) => topic.id === "quickstart");
    expect(quickstart).toBeDefined();
    quickstart?.aliases.push("mutated");
    quickstart?.workflows[0]?.commands.push("pm mutated");
    if (quickstart?.docs[0]) {
      quickstart.docs[0].path = "mutated.md";
    }

    const freshQuickstart = listGuideTopics().find((topic) => topic.id === "quickstart");
    expect(freshQuickstart?.aliases).not.toContain("mutated");
    expect(freshQuickstart?.workflows[0]?.commands).not.toContain("pm mutated");
    expect(freshQuickstart?.docs[0]?.path).toBe("README.md");
  });
});

describe("CLI error guidance helpers", () => {
  it("normalizes PmCliError context and derives invalid-value recovery", () => {
    const json = formatPmCliErrorForJson("Invalid status must be one of: open, closed", EXIT_CODE.USAGE, {
      code: " ",
      examples: [" ", "pm update pm-1 --status open"],
      nextSteps: [" ", "Use an active status"],
      recovery: {
        normalized_args: ["update", "pm-1", "--status", "done"],
        provided_fields: ["--status"],
      },
    });

    expect(json).toMatchObject({
      code: "invalid_argument_value",
      title: "Invalid argument value",
      recovery: {
        normalized_args: ["update", "pm-1", "--status", "done"],
        provided_fields: ["--status"],
      },
    });
    expect(json.examples).toEqual(["pm update pm-1 --status open"]);
    expect(classifyPmCliError("Custom failure", { code: "custom_code" }).title).toBe("Custom failure");
    expect(formatPmCliErrorForDisplay("Item undefined not found")).toContain("placeholder");
  });

  it("formats Commander recovery variants and linked-test quoting retries", () => {
    expect(buildLinkedTestQuotedRetryCommand(undefined)).toBeUndefined();
    expect(buildLinkedTestQuotedRetryCommand(["test", "--add", "command", "pnpm", "test"])).toBeUndefined();
    expect(buildLinkedTestQuotedRetryCommand(["test", "pm-1", "--add", "command", "pnpm", "test", "--", "unit"])).toBe('pm test pm-1 --add "command=pnpm test -- unit"');

    const missingArgument = classifyCommanderError("missing required argument 'id'", "get", "Task");
    expect(missingArgument).toMatchObject({
      code: "missing_required_argument",
      recovery: { missing: ["id"] },
    });

    const updateFile = formatCommanderErrorForJson("unknown option '--file'", "update", "Task", EXIT_CODE.USAGE, {
      normalizedInvocationArgs: ["update", "pm-1", "--file", "src/a.ts"],
      providedOptionFlags: ["--file"],
      unknownOptionSuggestions: ["--files", " "],
    });
    expect(updateFile).toMatchObject({
      code: "unsupported_update_option",
      recovery: {
        suggested_flags: ["--files"],
        provided_fields: ["--file"],
      },
    });

    const linked = formatCommanderErrorForDisplay("too many arguments", "test", "Task", {
      normalizedInvocationArgs: ["test", "pm-1", "--add", "command", "pnpm", "test", "--", "unit"],
    });
    expect(linked).toContain("Linked-test --add value must be one argument");
    expect(linked).toContain('pm test pm-1 --add "command=pnpm test -- unit"');
  });

  it("formats unknown module errors and generic guidance bundles", () => {
    expect(formatUnknownErrorForJson("Cannot find module './missing.js'", EXIT_CODE.GENERIC_FAILURE)).toMatchObject({
      code: "module_import_failed",
      title: "Module import failed",
    });
    expect(classifyUnknownError("Something else exploded")).toMatchObject({
      code: "unknown_error",
      title: "Unhandled error",
    });
    expect(
      renderGuidanceMessage({
        code: "demo",
        type: "urn:pm-cli:error:demo",
        title: "Demo",
        happened: "It happened",
        required: "Do something",
        recovery: {
          attempted_command: "pm demo",
          normalized_args: ["demo"],
          provided_fields: ["--demo"],
          missing: ["id"],
          missing_required_fields: ["type"],
          suggested_flags: ["--type"],
          suggested_retry: "pm demo --type Task",
          next_best_command: "pm help",
          fallback_candidates: [
            {
              source: "package",
              command: "pm guide",
              reason: "optional package",
            },
          ],
        },
      }),
    ).toContain("fallback_candidates:");
  });

  it("preserves padded and empty retry operands while refusing malformed executable argument vectors", () => {
    const args = ["comments", "pm-live", "--add", "  $HOME `literal`  ", ""];
    const error = formatPmCliErrorForJson("Item pm-live is locked (owner process alive)", EXIT_CODE.CONFLICT, {
      code: "lock_conflict", recovery: { normalized_args: args },
    });
    expect(error).toMatchObject({ recovery: { normalized_args: args, suggested_retry_args: args } });
    expect(error.examples?.join(" ")).not.toMatch(/--force|pm-a1b2/u);
    expect(error.examples?.[0]).toMatch(/^pm comments /u);
    for (const malformed of [[], ["comments", 7]]) {
      const refused = formatPmCliErrorForJson("Item pm-live is locked", EXIT_CODE.CONFLICT, {
        recovery: { normalized_args: malformed as string[], suggested_retry_args: malformed as string[] },
      });
      expect(refused.recovery?.normalized_args).toBeUndefined();
      expect(refused.recovery?.suggested_retry_args).toBeUndefined();
    }
  });

  it("formats specific pm errors, commander package hints, and fallback titles", () => {
    expect(formatPmCliErrorForDisplay("Tracker is not initialized at /tmp/demo. Run pm init first.")).toContain("Tracker is not initialized");
    expect(formatPmCliErrorForDisplay("pm-1 is assigned to alice. Use --force to override")).toContain("Ownership conflict");
    expect(formatPmCliErrorForJson("pm-1 is locked by another command", EXIT_CODE.CONFLICT)).toMatchObject({
      code: "lock_conflict",
    });
    // A producer's own code wins over the lock heuristic: a stored value may spell "is locked" (GH-1846).
    const typed = formatPmCliErrorForJson('Field "phase" was not registered: pm-1 (phase must be one of: is locked)', EXIT_CODE.CONFLICT, {
      code: "schema_field_unreadable_items",
      nextSteps: ["Change or set the stored value."],
      recovery: { normalized_args: ["schema", "add-field", "phase"] },
    });
    expect(typed.code).toBe("schema_field_unreadable_items");
    expect(typed.recovery?.suggested_retry).toBeUndefined();
    expect(typed.next_steps?.[0]).toBe("Change or set the stored value.");
    expect(formatPmCliErrorForJson("Missing required options --title, --type", EXIT_CODE.USAGE)).toMatchObject({
      code: "missing_required_option",
      title: "Missing required options",
    });
    expect(formatPmCliErrorForJson("No update flags provided", EXIT_CODE.USAGE)).toMatchObject({
      code: "no_update_fields",
    });
    expect(
      classifyPmCliError("A".repeat(140), {
        code: "custom_failed",
      }),
    ).toMatchObject({
      code: "custom_failed",
      title: `${"A".repeat(117)}...`,
    });

    const requiredType = formatCommanderErrorForJson("error: required option '--type <type>' not specified", "create", "Task|Bug", EXIT_CODE.USAGE, {
      providedOptionFlags: ["--title"],
      suggestedRetryCommand: 'pm create --title "Bug" --type Task',
    });
    expect(requiredType).toMatchObject({
      code: "missing_required_option",
      recovery: {
        missing: ["--type"],
      },
    });
    expect(requiredType.next_steps?.join("\n")).toContain("Already provided options: --title");

    expect(formatCommanderErrorForJson("unknown command 'guide'", "guide", "Task", EXIT_CODE.USAGE)).toMatchObject({
      code: "unknown_command",
      examples: expect.arrayContaining(["pm install guide-shell"]),
    });
    expect(formatCommanderErrorForDisplay("too many arguments", "list")).toContain("Invalid command usage");
  });

  it("normalizes linked-test retry and recovery edge cases", () => {
    expect(buildLinkedTestQuotedRetryCommand(["list", "pm-1", "--add", "command", "pnpm", "test"])).toBeUndefined();
    expect(buildLinkedTestQuotedRetryCommand(["test", "--add", "command", "pnpm", "test"])).toBeUndefined();
    expect(buildLinkedTestQuotedRetryCommand(["test", "pm-1", "--add", "scope", "unit", "extra"])).toBeUndefined();
    expect(buildLinkedTestQuotedRetryCommand(["test", "pm-1", "--remove", "path", "tests/a.ts", "--json"])).toBeUndefined();
    expect(buildLinkedTestQuotedRetryCommand(["test", "pm-1", "--json"])).toBeUndefined();
    expect(buildLinkedTestQuotedRetryCommand(["test", "pm-1", "--remove", "path", "tests/a.ts", "--", "unit"])).toBe('pm test pm-1 --remove "path=tests/a.ts -- unit"');
  });

  it("normalizes empty recovery bundles and optional guidance fields defensively", () => {
    const display = renderGuidanceMessage({
      code: "demo",
      type: "urn:pm-cli:error:demo",
      title: "Demo",
      happened: "It happened",
      required: "Do something",
      examples: [],
      nextSteps: [],
      recovery: {
        attempted_command: " ",
        normalized_args: [" ", "demo"],
        provided_fields: [" "],
        missing: [" "],
        missing_required_fields: [42 as never, " "],
        suggested_flags: [null as never, " "],
        suggested_retry: " ",
        next_best_command: " ",
        fallback_candidates: [{ source: " ", command: "pm demo", reason: " " }],
      },
    });

    expect(display).toContain("Recovery bundle:");
    expect(display).toContain("normalized_args:   demo");
    expect(display).not.toContain("Examples:");
    expect(display).not.toContain("Next steps:");

    const json = formatCommanderErrorForJson("unknown command 'demo'", undefined, undefined, EXIT_CODE.USAGE, {
      unknownCommandExamples: [],
      unknownCommandNextSteps: [],
      providedOptionFlags: [],
      unknownOptionSuggestions: [],
      unknownOptionOtherCommands: [],
    });
    expect(json.examples).toEqual(["pm --help"]);
    expect(json.next_steps).toEqual(["Verify spelling and active extensions, then rerun."]);
    expect(json.recovery).toBeUndefined();
  });

  it("covers package command hints, empty context lists, and generic retry fallbacks", () => {
    expect(formatCommanderErrorForJson("unknown command 'templates'", "templates", "Task", EXIT_CODE.USAGE).examples).toEqual(expect.arrayContaining(["pm install templates"]));
    expect(formatCommanderErrorForJson("unknown command 'calendar'", "calendar", "Task", EXIT_CODE.USAGE).next_steps).toEqual(
      expect.arrayContaining(['"calendar" is provided by the @unbrained/pm-calendar package. Install it with: pm install calendar']),
    );
    expect(formatCommanderErrorForJson("unknown command 'cal'", "cal", "Task", EXIT_CODE.USAGE).examples).toEqual(expect.arrayContaining(["pm install calendar"]));

    const invalidWithoutRecovery = formatPmCliErrorForJson("Invalid status must be one of: open|closed", EXIT_CODE.USAGE);
    expect(invalidWithoutRecovery.examples).toEqual(["pm <command> --help", "pm contracts --command <command> --flags-only --json"]);

    const emptyTitle = classifyPmCliError("\n\n", { code: "blank_failed" });
    expect(emptyTitle).toMatchObject({
      code: "blank_failed",
      title: "Command failed",
    });

    const rendered = renderGuidanceMessage({
      code: "demo",
      type: "urn:pm-cli:error:demo",
      title: "Demo",
      happened: "It happened",
      required: "Do something",
      recovery: {
        normalized_args: [],
        provided_fields: undefined,
        missing: undefined,
        missing_required_fields: undefined,
        suggested_flags: undefined,
      },
    });
    expect(rendered).not.toContain("Recovery bundle:");
  });

  it("covers display fallback and linked-test retry non-rewrite branches", () => {
    expect(formatCommanderErrorForJson("unknown command 'guide'", "  ", "Task", EXIT_CODE.USAGE)).toMatchObject({
      code: "unknown_command",
      examples: expect.arrayContaining(["pm install guide-shell"]),
    });

    const noFieldReplacement = formatPmCliErrorForJson("Invalid value must be one of: Task, Issue", EXIT_CODE.USAGE, {
      recovery: {
        normalized_args: ["create", "--title", "Bug"],
        provided_fields: ["--type"],
      },
    });
    expect(noFieldReplacement.recovery?.suggested_retry).toBeUndefined();

    expect(formatPmCliErrorForJson("Invalid value must be one of: Bad value!", EXIT_CODE.USAGE).examples).toEqual([
      "pm <command> --help",
      "pm contracts --command <command> --flags-only --json",
    ]);

    expect(buildLinkedTestQuotedRetryCommand(["test", "pm-1", "--add", "command", "pnpm"])).toBeUndefined();
    expect(buildLinkedTestQuotedRetryCommand(["test", "pm-1", "--remove", "path", "tests/a.ts"])).toBeUndefined();
  });
});

describe("CLI Commander usage recovery helpers", () => {
  it("marks every generated extension namespace without changing built-in commands", () => {
    const program = new Command().name("pm");
    const builtIn = program.command("built-in");
    builtIn.command("child");
    const automation = program.command("automation");
    const jobs = automation.command("jobs");
    const run = jobs.command("run");
    const descriptorless = program.command("descriptorless");
    const descriptors = new Map<string, ExtensionCommandHelpDescriptor>([
      [
        "automation jobs run",
        {
          command: "automation jobs run",
          action: "automation-jobs-run",
          description: "Run an automation job.",
          examples: [],
          failure_hints: [],
          arguments: [],
          flags: [],
          tier: "full",
          family: "automation",
        },
      ],
      [
        "built-in child",
        {
          command: "built-in child",
          action: "built-in-child",
          description: "Built-in child.",
          examples: [],
          failure_hints: [],
          arguments: [],
          flags: [],
          tier: "internal",
          family: "internal",
        },
      ],
    ]);

    _testOnly.applyDynamicExtensionRootHelpVisibility(program, new Set(["built-in"]), descriptors);

    expect(getPmCommandHelpVisibilityTier(automation)).toBe("full");
    expect(getPmCommandHelpVisibilityTier(jobs)).toBe("full");
    expect(getPmCommandHelpVisibilityTier(run)).toBe("full");
    expect(getPmCommandHelpVisibilityTier(descriptorless)).toBe("standard");
    expect(getPmCommandHelpVisibilityTier(builtIn)).toBeUndefined();
    expect(getPmCommandHelpVisibilityTier(builtIn.commands[0]!)).toBeUndefined();
  });

  it("collects runtime command paths from Commander and extension descriptors while skipping internals", () => {
    const program = new Command().name("pm");
    program.command("list").alias("ls").description("List items");
    const packageCommand = program.command("package").description("Package commands");
    packageCommand.command("install").description("Install packages");
    program.command("_internal").command("debug").description("Hidden internal command");

    const descriptors = new Map([
      [
        "standup daily",
        {
          command: "standup daily",
          action: "standup",
          examples: [],
          failure_hints: [],
          arguments: [],
          flags: [],
        },
      ],
      [
        "_hidden task",
        {
          command: "_hidden task",
          action: "hidden",
          examples: [],
          failure_hints: [],
          arguments: [],
          flags: [],
        },
      ],
      [
        "   ",
        {
          command: "blank",
          action: "blank",
          examples: [],
          failure_hints: [],
          arguments: [],
          flags: [],
        },
      ],
    ]);

    expect(collectRuntimeCommandPaths(program, descriptors)).toEqual(["list", "package", "package install", "standup daily"]);
    expect(collectRuntimeCommandPaths(new Command().name("pm"), new Map([["_internal", {} as never]]))).toEqual([]);

    const queueHole = new Command().name("pm");
    (queueHole.commands as unknown[]).push(undefined);
    expect(collectRuntimeCommandPaths(queueHole, new Map())).toEqual([]);
  });

  it("scores command path matches and builds alias, package, and optional-install suggestions", () => {
    const program = new Command().name("pm");
    program.command("get").description("Get item");
    program.command("list").description("List items");
    program.command("lst-long").description("List long-form report");
    program.command("calendar").description("Calendar package command");
    const standup = program.command("standup").description("Standup package command");
    standup.command("daily").description("Daily standup");

    const descriptors = new Map([
      [
        "standup daily",
        {
          command: "standup daily",
          action: "standup-daily",
          examples: [],
          failure_hints: [],
          arguments: [],
          flags: [],
          source: {
            layer: "project" as const,
            name: "standup",
            package: "@unbrained/pm-standup",
          },
        },
      ],
    ]);

    expect(scoreCommandPathMatch("standup daily", "")).toBe(Number.POSITIVE_INFINITY);
    expect(scoreCommandPathMatch("standup daily", "standup daily")).toBe(0);
    expect(scoreCommandPathMatch("standup daily", "daily")).toBe(1);
    expect(scoreCommandPathMatch("standup daily", "sta")).toBe(2);
    expect(scoreCommandPathMatch("standup daily", "up da")).toBe(3);
    expect(scoreCommandPathMatch("list", "lst")).toBeGreaterThanOrEqual(4);
    expect(scoreCommandPathMatch("list", "calendar")).toBe(Number.POSITIVE_INFINITY);

    const aliasGuidance = buildUnknownCommandGuidanceFromRuntime("unknown command 'show'", program, descriptors);
    expect(aliasGuidance?.unknownCommandNextSteps?.[0]).toContain("get");
    expect(aliasGuidance?.unknownCommandExamples?.[0]).toBe("pm get --help");
    expect(aliasGuidance?.unknownCommandExamples).toContain("pm get --help");

    const packageGuidance = buildUnknownCommandGuidanceFromRuntime("unknown command 'pm-standup'", program, descriptors);
    expect(packageGuidance?.unknownCommandNextSteps?.[0]).toContain("standup daily");

    const noSourceGuidance = buildUnknownCommandGuidanceFromRuntime(
      "unknown command 'pm-unknown'",
      program,
      new Map([
        [
          "orphan",
          {
            command: "orphan",
            action: "orphan",
            examples: [],
            failure_hints: [],
            arguments: [],
            flags: [],
            source: { layer: "project" as const, name: "", package: " " },
          },
        ],
      ]),
    );
    expect(noSourceGuidance?.unknownCommandNextSteps?.[0]).not.toContain("orphan");

    const optionalGuidance = buildUnknownCommandGuidanceFromRuntime("unknown command 'cal'", program, descriptors);
    expect(optionalGuidance?.unknownCommandNextSteps).toContain('"cal" is provided by the "calendar" package. Install it with: pm package install calendar --project. Command after installation: pm cal.');

    const tiedRankGuidance = buildUnknownCommandGuidanceFromRuntime(
      "unknown command 'sta subcommand'",
      program,
      new Map([
        [
          "standup alpha",
          {
            command: "standup alpha",
            action: "alpha",
            examples: [],
            failure_hints: [],
            arguments: [],
            flags: [],
          },
        ],
        [
          "standup beta",
          {
            command: "standup beta",
            action: "beta",
            examples: [],
            failure_hints: [],
            arguments: [],
            flags: [],
          },
        ],
      ]),
    );
    expect(tiedRankGuidance?.unknownCommandNextSteps?.[0]).toContain("standup alpha, standup beta");

    const rankedGuidance = buildUnknownCommandGuidanceFromRuntime("unknown command 'lst'", program, descriptors);
    expect(rankedGuidance?.unknownCommandNextSteps?.[0]).toContain("lst-long");

    expect(buildUnknownCommandGuidanceFromRuntime("plain error", program, descriptors)).toBeUndefined();
    expect(buildUnknownCommandGuidanceFromRuntime("unknown command '   '", program, descriptors)).toBeUndefined();
    expect(buildUnknownCommandGuidanceFromRuntime("unknown command 'missing'", new Command().name("pm"), new Map())).toBeUndefined();
  });

  it("suggests the canonical command for a typo of an executable command alias (GH/pm-i35t)", () => {
    // `show`/`view` -> `get`, `comment` -> `comments`, etc. are rewritten before
    // commander parses, so they are never runtime command paths; a typo of one
    // must still resolve to the canonical command that would actually run.
    const program = new Command().name("pm");
    program.command("get").description("Get item");
    program.command("comments").description("Comments");
    program.command("list").description("List items");

    const showTypo = buildUnknownCommandGuidanceFromRuntime("unknown command 'shwo'", program, new Map());
    expect(showTypo?.unknownCommandNextSteps?.[0]).toContain("get");
    expect(showTypo?.unknownCommandExamples?.[0]).toBe("pm get --help");

    const viewTypo = buildUnknownCommandGuidanceFromRuntime("unknown command 'viee'", program, new Map());
    expect(viewTypo?.unknownCommandNextSteps?.[0]).toContain("get");

    const commentTypo = buildUnknownCommandGuidanceFromRuntime("unknown command 'comemnt'", program, new Map());
    expect(commentTypo?.unknownCommandNextSteps?.[0]).toContain("comments");

    // The alias token matches its canonical command better than the canonical
    // command name itself does (exact alias score beats the prefix match), so the
    // alias-sourced score replaces the command-path score.
    const aliasBeatsPath = buildUnknownCommandGuidanceFromRuntime("unknown command 'comment'", program, new Map());
    expect(aliasBeatsPath?.unknownCommandExamples?.[0]).toBe("pm comments --help");
    // When the command path already scores best (exact match), the weaker
    // alias-sourced score does not displace it.
    const pathBeatsAlias = buildUnknownCommandGuidanceFromRuntime("unknown command 'comments'", program, new Map());
    expect(pathBeatsAlias?.unknownCommandExamples?.[0]).toBe("pm comments --help");

    // A genuine list typo still ranks the real command above any alias.
    const listTypo = buildUnknownCommandGuidanceFromRuntime("unknown command 'lsit'", program, new Map());
    expect(listTypo?.unknownCommandNextSteps?.[0]).toContain("list");

    // An alias whose canonical command is absent from the runtime is not suggested.
    const sparseProgram = new Command().name("pm");
    sparseProgram.command("list").description("List items");
    const noCanonical = buildUnknownCommandGuidanceFromRuntime("unknown command 'comemnt'", sparseProgram, new Map());
    expect(noCanonical?.unknownCommandNextSteps?.[0] ?? "").not.toContain("comments");
  });

  it("resolves complete child command paths through aliases", () => {
    const program = new Command().name("pm");
    program.command("context").alias("ctx").description("Context");
    const packageCommand = program
      .command("package")
      .alias("pkg")
      .argument("[target]")
      .description("Package");
    packageCommand.command("install").alias("add").description("Install");
    program
      .command("plan")
      .argument("[subcommand]")
      .argument("[id]")
      .description("Plan");
    program.command("labels").argument("<values...>");
    program.command("version");

    expect(resolveChildCommandByToken(program, "package")?.name()).toBe("package");
    expect(resolveChildCommandByToken(program, "CTX")?.name()).toBe("context");
    expect(resolveChildCommandByToken(program, "missing")).toBeUndefined();
    const nonFunctionAliasesParent = {
      commands: [
        {
          name: () => "shadow",
          aliases: ["sh"],
        },
      ],
    } as unknown as Command;
    expect(resolveChildCommandByToken(nonFunctionAliasesParent, "sh")).toBeUndefined();
    expect(isKnownHelpCommandPath(program, [])).toBe(true);
    expect(isKnownHelpCommandPath(program, ["pkg", "add"])).toBe(true);
    expect(isKnownHelpCommandPath(program, ["pkg", "missing"])).toBe(false);
    expect(isKnownHelpCommandPath(program, ["plan", "create"])).toBe(true);
    expect(isKnownHelpCommandPath(program, ["plan", "show", "pm-1"])).toBe(
      true,
    );
    expect(
      isKnownHelpCommandPath(program, ["plan", "show", "pm-1", "extra"]),
    ).toBe(false);
    expect(isKnownHelpCommandPath(program, ["labels", "one", "two"])).toBe(
      true,
    );
    expect(isKnownHelpCommandPath(program, ["version", "extra"])).toBe(false);
    expect(isKnownHelpCommandPath(program, ["missing"])).toBe(false);
  });

  it("adds unknown-option suggestions, cross-command hints, and missing-required retry guidance", async () => {
    const program = new Command().name("pm");
    program.command("update").description("Update");
    const previousArgv = process.argv;
    try {
      process.argv = ["node", "pm", "comments", "pm-123", "--boddy=done"];
      const unknown = await resolveCommanderUsageContext({ message: "error: unknown option '--boddy'" }, program, new Map());
      expect(unknown.commandName).toBe("comments");
      expect(unknown.unknownOptionSuggestions).toContain("--body");
      expect(unknown.suggestedRetryCommand).toBe("pm item comments pm-123 --body=done");

      process.argv = ["node", "pm", "test-all", "--type", "Task"];
      const otherCommand = await resolveCommanderUsageContext({ message: "error: unknown option '--type'" }, program, new Map());
      expect(otherCommand.unknownOptionOtherCommands).toEqual(expect.arrayContaining(["create", "list"]));
      expect(otherCommand.unknownOptionOtherCommandsTotal).toBe(otherCommand.unknownOptionOtherCommands?.length ?? 0);
      expect(otherCommand.unknownOptionOtherCommandsTruncated).toBeUndefined();

      const shortUnknown = await resolveCommanderUsageContext({ message: "error: unknown option '-z'" }, program, new Map());
      expect(shortUnknown.unknownOptionOtherCommands).toBeUndefined();

      const noOtherCommand = await resolveCommanderUsageContext({ message: "error: unknown option '--definitely-not-real'" }, program, new Map());
      expect(noOtherCommand.unknownOptionOtherCommands).toBeUndefined();

      process.argv = ["node", "pm", "create", "--"];
      const emptyLong = await resolveCommanderUsageContext({ message: "error: unknown option '--'" }, program, new Map());
      expect(emptyLong.unknownOptionSuggestions).toEqual([]);

      process.argv = ["node", "pm", "create", "--title"];
      const exactComparable = await resolveCommanderUsageContext({ message: "error: unknown option '--title'" }, program, new Map());
      expect(exactComparable.unknownOptionSuggestions).not.toContain("--title");

      process.argv = ["node", "pm", "comments", "pm-123"];
      const missing = await resolveCommanderUsageContext({ message: "error: required option '--add <text>,;' not specified" }, program, new Map());
      expect(missing.suggestedRetryCommand).toBe('pm item comments pm-123 --add "<value>"');

      process.argv = ["node", "pm", "comments", "pm-123", "--add", "done"];
      const alreadyProvided = await resolveCommanderUsageContext({ message: "error: required option '--add <text>,' not specified" }, program, new Map());
      expect(alreadyProvided.suggestedRetryCommand).toBeUndefined();

      process.argv = ["node", "pm", "comments", "pm-123"];
      const noRewrite = await resolveCommanderUsageContext({ message: "error: unknown option '--body'" }, program, new Map());
      expect(noRewrite.unknownOptionSuggestions).toContain("--add");
      expect(noRewrite.suggestedRetryCommand).toBeUndefined();

      process.argv = ["node", "pm", "comments", "pm-123", "--json"];
      const mismatchRewrite = await resolveCommanderUsageContext({ message: "error: unknown option '--body'" }, program, new Map());
      expect(mismatchRewrite.unknownOptionSuggestions).toContain("--add");
      expect(mismatchRewrite.suggestedRetryCommand).toBeUndefined();

      process.argv = ["node", "pm", "comments", "pm-123"];
      const compactMissing = await resolveCommanderUsageContext({ message: "error: required option '--add,;' not specified" }, program, new Map());
      expect(compactMissing.suggestedRetryCommand).toBe('pm item comments pm-123 --add "<value>"');

      process.argv = ["node", "pm", "comments", "pm-123", "--boddy=done"];
      const json = JSON.parse(await formatCommanderUsageJson({ message: "error: unknown option '--boddy'" }, program, new Map()));
      expect(json.recovery.suggested_retry).toContain("--body=done");

      const display = await formatCommanderUsageMessage({ message: "error: unknown option '--boddy'" }, program, new Map());
      expect(display).toContain("Unknown option --boddy");

      setActiveExtensionServices({
        overrides: [
          {
            layer: "project",
            name: "help-wrapper",
            service: "help_format",
            run: (context) => `wrapped:${(context.payload as { command?: string }).command}`,
          },
        ],
      });
      const wrapped = await formatCommanderUsageMessage({ message: "error: unknown option '--body'" }, program, new Map());
      expect(wrapped).toBe("wrapped:comments");
    } finally {
      setActiveExtensionServices(null);
      process.argv = previousArgv;
    }
  });

  it("ranks nearest long-option suggestions by prefix, distance, and flag name", async () => {
    const program = new Command().name("pm");
    program.command("create").description("Create");

    const previousArgv = process.argv;
    try {
      process.argv = ["node", "pm", "create", "--desc"];
      const prefix = await resolveCommanderUsageContext({ message: "error: unknown option '--desc'" }, program, new Map());
      expect(prefix.unknownOptionSuggestions).toContain("--description");

      process.argv = ["node", "pm", "create", "--tilte"];
      const editDistance = await resolveCommanderUsageContext({ message: "error: unknown option '--tilte'" }, program, new Map());
      expect(editDistance.unknownOptionSuggestions).toContain("--title");

      process.argv = ["node", "pm", "create", "--create"];
      const noRewrite = await resolveCommanderUsageContext({ message: "error: unknown option '--create'" }, program, new Map());
      expect(noRewrite.suggestedRetryCommand).toBe("pm create --create-mode");

      process.argv = ["node", "pm", "create", "--creat"];
      const distanceThenName = await resolveCommanderUsageContext({ message: "error: unknown option '--creat'" }, program, new Map());
      expect(distanceThenName.unknownOptionSuggestions).toContain("--create-mode");

      process.argv = ["node", "pm", "update", "--statuz"];
      const updateTypo = await resolveCommanderUsageContext({ message: "error: unknown option '--statuz'" }, program, new Map());
      expect(updateTypo.unknownOptionSuggestions?.[0]).toBe("--status");
    } finally {
      process.argv = previousArgv;
    }
  });

  it("covers package-hint and flag-suggestion helper edge branches", () => {
    expect(commanderUsageTestOnly.resolveOptionalPackageInstallHint("   ")).toBeNull();

    const descriptors = new Map([
      [
        "first",
        {
          command: "standup daily",
          action: "standup",
          examples: [],
          failure_hints: [],
          arguments: [],
          flags: [],
          source: {
            layer: "project" as const,
            name: "@unbrained/pm-standup",
            package: "@unbrained/pm-standup",
          },
        },
      ],
      [
        "second",
        {
          command: "standup daily",
          action: "standup-duplicate",
          examples: [],
          failure_hints: [],
          arguments: [],
          flags: [],
          source: {
            layer: "project" as const,
            name: "standup",
            package: "pm-standup",
          },
        },
      ],
      [
        "third",
        {
          command: "alpha brief",
          action: "alpha",
          examples: [],
          failure_hints: [],
          arguments: [],
          flags: [],
          source: {
            layer: "project" as const,
            name: "pm-standup",
            package: "@unbrained/pm-standup",
          },
        },
      ],
      [
        "fourth",
        {
          command: "unused fallback",
          action: "unused",
          examples: [],
          failure_hints: [],
          arguments: [],
          flags: [],
          source: {
            layer: "project" as const,
            name: undefined,
            package: undefined,
          } as never,
        },
      ],
    ]);
    expect(commanderUsageTestOnly.collectInstalledPackageCommandPathHints("@unbrained/pm-", descriptors)).toEqual([]);
    expect(commanderUsageTestOnly.collectInstalledPackageCommandPathHints("pm-standup", descriptors)).toEqual(["alpha brief", "standup daily"]);
    expect(commanderUsageTestOnly.collectKnownLongFlags("create", [{ flag: "-x", aliases: ["-y", "--yes"] }] as never)).toEqual(["--yes"]);

    expect(commanderUsageTestOnly.suggestNearestLongFlags("--statu", ["--status", "--stats", "--statu-two", "--statu-one"])).toEqual(["--status", "--statu-one", "--statu-two"]);
    expect(commanderUsageTestOnly.resolveSuggestedRetryForMissingOption("error: required option '--add <value>' not specified", ["test", "pm-123", "--add-json", "{}"])).toContain(
      '--add "<value>"',
    );
    expect(
      commanderUsageTestOnly.resolveSuggestedRetryForMissingOption("error: required option '--add <value>' not specified", ["test", "pm-123", "--add=command"]),
    ).toBeUndefined();
    expect(commanderUsageTestOnly.resolveSuggestedRetryForMissingOption("error: required option '--add <value>' not specified", [])).toBeUndefined();
  });

  it("falls back to a default commander usage message for non-object errors", async () => {
    const previousArgv = process.argv;
    try {
      process.argv = ["node", "pm", "list"];
      const context = await resolveCommanderUsageContext("plain error", new Command().name("pm"), new Map());
      expect(context.message).toBe("Invalid command usage");
    } finally {
      process.argv = previousArgv;
    }
  });

  it("normalizes list flags, linked-test entries, and bare key-value aliases without corrupting values", () => {
    expect(
      coalesceRepeatedListFlags(["--pm-path", "--tags", "list", "--tags", "agent", "--tags=coverage", "--", "--tags", "literal"], new Set(["--tags"]), new Set(["--pm-path"])),
    ).toEqual({
      argv: ["--pm-path", "--tags", "list", "--tags=agent,coverage", "--", "--tags", "literal"],
      events: [
        {
          from: "--tags (x2)",
          to: ["--tags=agent,coverage"],
          reason: "list_merge",
          confidence: "high",
        },
      ],
    });
    expect(coalesceRepeatedListFlags(["--tags", "--other", "--tags", "one"], new Set(["--tags"]))).toEqual({
      argv: ["--tags", "--other", "--tags", "one"],
      events: [],
    });

    const linkedTrace: Parameters<typeof mergeLinkedTestTwoTokenEntries>[2] = [];
    expect(mergeLinkedTestTwoTokenEntries(["pm-1", "--add", "cmd", "pnpm test", "--remove", "path", "a.spec.ts"], "test", linkedTrace)).toEqual([
      "pm-1",
      "--add",
      "cmd=pnpm test",
      "--remove",
      "path=a.spec.ts",
    ]);
    expect(linkedTrace).toHaveLength(2);
    expect(mergeLinkedTestTwoTokenEntries(["--add", "command", "pnpm", "test"], "test", [])).toEqual(["--add", "command", "pnpm", "test"]);

    const normalized = normalizeBootstrapInvocation(["create", "priority=2", "deadline:2026-06-13", "https://example.test/a=b", "--titel=Bug"]);
    expect(normalized.argv).toContain("--priority");
    expect(normalized.argv).toContain("2");
    expect(normalized.argv).toContain("--deadline");
    expect(normalized.argv).toContain("2026-06-13");
    expect(normalized.argv).toContain("https://example.test/a=b");
    expect(normalized.trace.map((entry) => entry.reason)).toEqual(expect.arrayContaining(["bare_key_value", "flag_typo"]));

    expect(normalizeBootstrapInvocation(["extension", "doctor", "target=project"]).commandName).toBe("extension");
    expect(normalizeBootstrapInvocation(["test", "pm-1", "--add", "command", "PM_PATH=/tmp/pm pnpm test"]).argv).toContain("command=PM_PATH=/tmp/pm pnpm test");
    expect(parseBootstrapTypeValue(["create", "--type=Task"])).toBe("Task");
    expect(parseBootstrapTypeValue(["create", "--type", ""])).toBeUndefined();
  });

  it("covers ambiguous bootstrap aliases and terminator edge cases", () => {
    expect(normalizeBootstrapInvocation(["create", "foo=", "x=1", "tags:agent", "--createmode", "progressive", "--label", "ui"]).trace).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from: "tags:agent",
          to: ["--tags", "agent"],
          reason: "bare_key_value",
        }),
        expect.objectContaining({
          from: "--createmode",
          to: ["--create-mode"],
          reason: "flag_alias",
        }),
      ]),
    );

    const ambiguousTypo = normalizeBootstrapInvocation(["create", "--stat", "open"]);
    expect(ambiguousTypo.argv).toEqual(["create", "--stat", "open"]);
    expect(ambiguousTypo.trace).toEqual([]);

    expect(coalesceRepeatedListFlags(["--tags", "one", "--tags", "--"], new Set(["--tags"]))).toEqual({
      argv: ["--tags", "one", "--tags", "--"],
      events: [],
    });

    const terminatorTrace: Parameters<typeof mergeLinkedTestTwoTokenEntries>[2] = [];
    expect(mergeLinkedTestTwoTokenEntries(["--add", "command", "pnpm test", "--", "--literal"], "test", terminatorTrace)).toEqual([
      "--add",
      "command=pnpm test",
      "--",
      "--literal",
    ]);
    expect(terminatorTrace).toEqual([
      {
        from: "--add command pnpm test",
        to: ["--add", "command=pnpm test"],
        reason: "bare_key_value",
        confidence: "high",
      },
    ]);
  });
});

describe("CLI extension command help helpers", () => {
  it("formats extension descriptors, flags, metadata, hidden definitions, and invalid flag shapes", () => {
    const descriptors = collectExtensionCommandHelpDescriptors(
      ["tools export", "tools export", "tools sync"],
      [
        {
          layer: "project",
          name: "blank-ext",
          command: " ",
          action: "blank",
          examples: [],
          failure_hints: [],
          arguments: undefined,
        },
        {
          layer: "project",
          name: "minimal-ext",
          command: "minimal",
          action: " RUN ",
          examples: undefined as unknown as string[],
          failure_hints: [123, " ", "hint"] as unknown as string[],
          arguments: undefined,
        },
        {
          layer: "project",
          name: "tools-ext",
          source_package: "@unbrained/pm-tools",
          command: " Tools   Export ",
          action: " ",
          description: " Export assets ",
          intent: " Ship assets ",
          examples: ["pm tools export", "pm tools export", "", "pm tools export"],
          failure_hints: ["missing token", "missing token"],
          arguments: [
            { name: 123 },
            {
              name: " target ",
              required: true,
              variadic: true,
              description: " Target name ",
            },
            { name: "plain", description: 123 },
            { name: " " },
          ],
        },
      ],
      [
        {
          target_command: "tools export",
          flags: [
            { long: "--plain" },
            {
              long: "--format",
              short: "-f",
              value_name: "kind",
              description: "Output format",
              required: true,
            },
            { long: "--hidden", visible: false },
            { long: "format", short: "--bad" },
            {
              long: "--disabled",
              description: "Disabled flag",
              enabled: false,
            },
            { short: "-q", description: "Short only" },
          ],
        },
        { target_command: " ", flags: [{ long: "--ignored" }] },
      ],
    );

    const descriptor = descriptors.get("tools export");
    expect(descriptor).toMatchObject({
      command: "tools export",
      action: "tools-export",
      description: "Export assets",
      intent: "Ship assets",
      examples: ["pm tools export"],
      failure_hints: ["missing token"],
      arguments: expect.arrayContaining([
        {
          name: "target",
          required: true,
          variadic: true,
          description: "Target name",
        },
      ]),
      source: {
        layer: "project",
        name: "tools-ext",
        package: "@unbrained/pm-tools",
      },
    });
    expect(descriptors.get("tools sync")).toMatchObject({
      action: "tools-sync",
      examples: [],
      failure_hints: [],
      arguments: [],
    });
    expect(descriptors.has("")).toBe(false);
    expect(descriptors.get("minimal")).toMatchObject({
      action: "run",
      examples: [],
      failure_hints: ["hint"],
      arguments: [],
    });
    expect(descriptor?.arguments).toEqual(
      expect.arrayContaining([
        {
          name: "target",
          required: true,
          variadic: true,
          description: "Target name",
        },
        { name: "plain", required: false, variadic: false },
      ]),
    );

    const helpByCommand = collectDynamicExtensionFlagHelpByCommand([
      {
        target_command: " Tools Export ",
        flags: descriptor?.flags ?? [],
      },
    ]);
    expect(helpByCommand.get("tools export")).toContain("-f, --format <kind>  Output format [required]");
    expect(helpByCommand.get("tools export")).toContain("--plain  Extension-provided option.");
    expect(helpByCommand.get("tools export")).toContain("--disabled  Disabled flag [disabled]");
    expect(helpByCommand.get("tools export")).not.toContain("--hidden");
    expect(helpByCommand.get("tools export")).not.toContain("Short only");
    expect(collectDynamicExtensionFlagHelpByCommand([{ target_command: "", flags: [{ long: "--ignored" }] }]).size).toBe(0);
    expect(
      collectDynamicExtensionFlagHelpByCommand([
        {
          target_command: "tools hidden",
          flags: [{ long: "--ignored", visible: false }],
        },
      ]).size,
    ).toBe(0);
    // Two distinct command paths exercise the entries sort comparator.
    expect([
      ...collectDynamicExtensionFlagHelpByCommand([
        { target_command: "zebra", flags: [{ long: "--zz" }] },
        { target_command: "alpha", flags: [{ long: "--aa" }] },
      ]).keys(),
    ]).toEqual(["alpha", "zebra"]);

    const summaries = buildDynamicExtensionHelpOptionSummaries(descriptor);
    expect(summaries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          flags: "-f, --format <kind>",
          long: "--format",
          short: "-f",
          takes_value: true,
          value_required: true,
          required: true,
        }),
        expect.objectContaining({
          flags: "--disabled",
          description: "Disabled flag [disabled]",
          takes_value: false,
        }),
        expect.objectContaining({
          flags: "-q",
          long: null,
          short: "-q",
          description: "Short only",
        }),
      ]),
    );
    expect(buildDynamicExtensionHelpOptionSummaries(undefined)).toEqual([]);
    expect(mergeHelpOptionSummaries(summaries.slice(0, 1), summaries)).toHaveLength(summaries.length);

    const metadata = buildDynamicExtensionCommandMetadataHelp(descriptor!);
    expect(metadata).toContain("Intent: Ship assets");
    expect(metadata).toContain("Action contract: tools-export");
    expect(metadata).toContain("Examples:");
    expect(metadata).toContain("Common failure hints:");
    expect(
      buildDynamicExtensionCommandMetadataHelp({
        command: "x",
        action: "",
        examples: [],
        failure_hints: [],
        arguments: [],
        flags: [],
      }),
    ).toBeNull();
  });

  it("applies dynamic extension arguments and parse options while compacting duplicates", () => {
    const descriptor = {
      command: "tools export",
      action: "tools-export",
      examples: [],
      failure_hints: [],
      arguments: [
        { name: "mode", required: false, variadic: false },
        {
          name: "target",
          required: true,
          variadic: true,
          description: "Target files",
        },
      ],
      flags: [
        {
          long: "--format",
          short: "-f",
          value_name: "kind",
          value_type: "string",
          description: "Output format",
        },
        {
          long: "--format",
          short: "-x",
          value_name: "kind",
          description: "Duplicate long",
        },
        { long: "--enabled", type: "boolean", description: "Boolean flag" },
        { short: "-q", description: "Short flag", required: true },
        { long: "--secret", visible: false },
        { long: "--bad", short: "--also-bad", visible: true },
        { long: " ", short: " " },
      ],
    };

    const command = new Command("export").exitOverride().configureOutput({ writeOut: () => {}, writeErr: () => {} });
    command.option("--existing", "Existing option");
    command.option("--format <kind>", "Already registered format");
    applyDynamicExtensionArguments(command, descriptor);
    applyDynamicExtensionFlagOptions(command, descriptor.flags);

    expect(command.registeredArguments.map((argument) => argument.required)).toEqual([false, true]);
    expect(command.registeredArguments.map((argument) => argument.variadic)).toEqual([false, true]);
    expect(command.options.map((option) => option.flags)).toEqual(expect.arrayContaining(["--existing", "--format <kind>", "--enabled", "-q <value>", "--bad"]));
    expect(command.options.map((option) => option.flags)).not.toContain("--secret");
    expect(command.options.filter((option) => option.long === "--format")).toHaveLength(1);
    expect(command.options.find((option) => option.flags === "-q <value>")?.description).toBe("Short flag [required]");

    // Once flags are registered as real options, the residual after-text block
    // omits them entirely (no duplicate "Extension-provided flags:" section).
    expect(buildResidualDynamicExtensionFlagHelp(command, descriptor.flags)).toBeNull();
    // A flag not registered as a real option (e.g. on a command without it) still
    // surfaces in the residual block so its documentation is not lost.
    const bareCommand = new Command("import").exitOverride().configureOutput({ writeOut: () => {}, writeErr: () => {} });
    const residual = buildResidualDynamicExtensionFlagHelp(bareCommand, [{ long: "--folder", value_name: "path", description: "Source folder." }]);
    expect(residual).toContain("Extension-provided flags:");
    expect(residual).toContain("--folder <path>  Source folder.");
  });

  it("finds, creates, and aliases extension command paths through normalized direct-child helpers", () => {
    const root = new Command().name("pm");
    const packageCommand = root.command("package").alias("pkg").description("Package");
    packageCommand.command("install").alias("add").description("Install");

    expect(commandAliases(packageCommand)).toEqual(["pkg"]);
    expect(findDirectChildCommand(root, "PKG")?.name()).toBe("package");
    expect(findDirectChildCommand(root, "missing")).toBeNull();
    expect(findCommandByPath(root, ["pkg", "add"])?.name()).toBe("install");
    expect(findCommandByPath(root, ["pkg", "missing"])).toBeNull();
    expect(ensureCommandPath(root, [])).toBeNull();
    expect(ensureCommandPath(root, ["package", "sync"])?.name()).toBe("sync");
    expect(ensureCommandPath(root, ["tools", "export"])?.description()).toBe("Extension-provided command path.");
    expect(findCommandByPath(root, ["tools"])?.description()).toBe("Extension-provided command group.");

    // Bare invocation of an extension-created group must render group help on
    // stdout instead of exiting silently (the root writeErr channel is a no-op).
    const helpRoot = new Command().name("pm").exitOverride();
    let bareGroupHelp = "";
    helpRoot.configureOutput({
      writeOut: (str) => {
        bareGroupHelp += str;
      },
      writeErr: () => {},
    });
    ensureCommandPath(helpRoot, ["changelog", "generate"]);
    expect(() => helpRoot.parse(["changelog"], { from: "user" })).toThrowError(expect.objectContaining({ code: "commander.help" }));
    expect(bareGroupHelp).toContain("Extension-provided command group.");
    expect(bareGroupHelp).toContain("generate");

    const fallbackAliasCommand = {
      aliases: undefined,
      alias: () => "Legacy",
    } as unknown as Command;
    expect(commandAliases(fallbackAliasCommand)).toEqual(["legacy"]);

    const privateAliasCommand = {
      aliases: undefined,
      alias: undefined,
      _aliases: [" Short ", ""],
    } as unknown as Command;
    expect(commandAliases(privateAliasCommand)).toEqual(["short"]);

    const noAliasCommand = {
      aliases: undefined,
      alias: () => " ",
      _aliases: undefined,
    } as unknown as Command;
    expect(commandAliases(noAliasCommand)).toEqual([]);
  });
});

describe("CLI rich help content", () => {
  it("covers JSON help option helper fallbacks and alias compaction sorting", () => {
    expect(helpJsonTestOnly.readOptionAttributeName({})).toBeNull();
    expect(helpJsonTestOnly.buildHelpOptionSummaries({} as never)).toEqual([]);
    const aliasMap = helpJsonTestOnly.buildOptionAliasMap([
      { long: "--title", attributeName: () => "title" },
      { long: "--title-alt", attributeName: "title" },
      { long: "   ", attributeName: "title" },
      { long: "--missing-attr" },
    ]);
    expect(aliasMap.get("title")).toEqual(["--title", "--title-alt"]);

    const compacted = helpJsonTestOnly.compactHelpOptionAliases([
      {
        flags: "--title <value>",
        long: "--title",
        short: null,
        description: "Title",
        takes_value: true,
        value_required: true,
        value_name: "value",
        variadic: false,
        required: false,
        aliases: ["--title-z"],
        alias_for: null,
      },
      {
        flags: "--title-a <value>",
        long: "--title-a",
        short: null,
        description: "Alias for --title",
        takes_value: true,
        value_required: true,
        value_name: "value",
        variadic: false,
        required: false,
        aliases: [],
        alias_for: "--title",
      },
    ]);
    expect(compacted).toEqual([
      expect.objectContaining({
        long: "--title",
        aliases: ["--title-a", "--title-z"],
      }),
    ]);
    expect(
      helpJsonTestOnly.compactHelpOptionAliases([
        {
          flags: "--count <value>",
          long: "--count",
          short: null,
          description: "Count",
          takes_value: true,
          value_required: true,
          value_name: "value",
          variadic: false,
          required: false,
          alias_for: null,
        },
        {
          flags: "--count-alt <value>",
          long: "--count-alt",
          short: null,
          description: "Alias for --count",
          takes_value: true,
          value_required: true,
          value_name: "value",
          variadic: false,
          required: false,
          alias_for: "--count",
        },
        {
          flags: "--orphan",
          long: null,
          short: null,
          description: "",
          takes_value: false,
          value_required: false,
          value_name: null,
          variadic: false,
          required: false,
          alias_for: null,
        },
      ] as never)[0],
    ).toMatchObject({ long: "--count", aliases: ["--count-alt"] });

    const optionSummaries = helpJsonTestOnly.buildHelpOptionSummaries({
      options: [
        { attributeName: () => "  " },
        {
          flags: "--title <value>",
          long: "--title",
          description: "Title",
          attributeName: "title",
        },
        {
          flags: "--title-old <value>",
          long: "--title-old",
          description: "Alias for --title",
          attributeName: "title",
        },
        {
          flags: "--ghost [value]",
          long: "  ",
          description: 42,
          attributeName: "ghost",
        },
      ],
    });
    expect(optionSummaries).toEqual(expect.arrayContaining([expect.objectContaining({ long: "--title", aliases: ["--title-old"] }), expect.objectContaining({ long: null })]));
    const blankValueName = helpJsonTestOnly.buildHelpOptionSummaries({
      options: [
        {
          flags: "--empty <   >",
          long: "--empty",
          description: "Empty value name",
        },
      ],
    } as never);
    expect(blankValueName[0]?.value_name).toBeNull();

    const argumentSummaries = helpJsonTestOnly.buildHelpArgumentSummaries({
      registeredArguments: "invalid",
      _args: [
        {
          name: "target",
          required: true,
          variadic: false,
          description: "Target item",
        },
        {
          name: undefined,
          required: false,
          variadic: false,
          description: "   ",
        },
      ],
    });
    expect(argumentSummaries).toEqual([
      {
        name: "target",
        required: true,
        variadic: false,
        description: "Target item",
      },
      { name: "argument", required: false, variadic: false, description: null },
    ]);
    expect(
      helpJsonTestOnly.buildHelpArgumentSummaries({
        registeredArguments: "invalid",
        _args: "invalid",
      } as never),
    ).toEqual([]);
  });

  it("covers unknown-help runtime fallback payload and quiet/noisy render branches", async () => {
    const program = new Command().name("pm").option("--json", "JSON output").option("--quiet", "Quiet");
    program.command("known").description("Known");
    const originalExitCode = process.exitCode;
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await expect(maybeRenderBootstrapJsonHelp(program, ["--json", "missing", "--help"], new Map())).resolves.toBe(true);
      const emptyProgram = new Command().name("pm").option("--json", "JSON output").option("--quiet", "Quiet");
      await expect(maybeRenderBootstrapJsonHelp(emptyProgram, ["--json", "missing", "--help"], new Map())).resolves.toBe(true);
      await expect(maybeRenderBootstrapJsonHelp(program, ["--json", "--quiet", "missing", "--help"], new Map())).resolves.toBe(true);
      await expect(maybeRenderBootstrapJsonHelp(program, ["--json", "--quiet", "known", "--help"], new Map())).resolves.toBe(true);
    } finally {
      stderrSpy.mockRestore();
      process.exitCode = originalExitCode;
    }
  });

  it("uses fallback compact examples when extension descriptor omits examples", async () => {
    const program = new Command().name("pm").option("--json", "JSON output");
    const known = program.command("known").description("Known");
    setPmCommandHelpVisibilityTier(known, "core");
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      await expect(
        maybeRenderBootstrapJsonHelp(
          program,
          ["--json", "known", "--help"],
          new Map([
            [
              "known child",
              {
                command: "known child",
                action: "known-child",
                description: "Known",
                examples: [],
                failure_hints: [],
                arguments: [],
                flags: [],
                tier: "core",
                family: "automation",
              },
            ],
          ]),
        ),
      ).resolves.toBe(true);
      const payload = JSON.parse(stdoutSpy.mock.calls.map((call) => String(call[0])).join(""));
      expect(Array.isArray(payload.examples)).toBe(true);
      expect(payload.examples.length).toBeGreaterThan(0);
      expect(payload.visibility_tier).toBe("core");
      expect(payload.capability_family).toBe("automation");
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it("renders bootstrap JSON help payloads for known commands", async () => {
    const program = new Command()
      .name("pm")
      .description("pm root")
      .exitOverride()
      .configureOutput({ writeOut: () => {}, writeErr: () => {} });
    program.option("--json", "JSON output");
    program.option("--quiet", "Suppress output");
    program
      .command("sample <id>")
      .alias("s")
      .description("Sample command")
      .option("--title <value>", "Title value")
      .option("--title-alias <value>", "Alias for --title")
      .option("--count [value]", "Optional count", "3");
    const sample = program.commands.find((command) => command.name() === "sample");
    const titleAlias = sample?.options.find((option) => option.long === "--title-alias");
    if (titleAlias) {
      (titleAlias as unknown as { attributeName: string }).attributeName = "title";
    }
    sample?.option("--orphan-alias <value>", "Alias for --missing");

    const originalExitCode = process.exitCode;
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const handled = await maybeRenderBootstrapJsonHelp(program, ["--json", "sample", "--help"], new Map());
      expect(handled).toBe(true);
      expect(process.exitCode).toBe(EXIT_CODE.SUCCESS);
      const payload = JSON.parse(writeSpy.mock.calls.map((call) => String(call[0])).join(""));
      expect(payload).toMatchObject({
        format: "pm_help_v1",
        root_command: "pm",
        requested_path: ["sample"],
        resolved_path: "sample",
        description: "Sample command",
        has_subcommands: false,
      });
      expect(payload.arguments).toEqual([
        {
          name: "id",
          required: true,
          variadic: false,
          description: null,
        },
      ]);
      expect(payload.options).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            long: "--title",
            aliases: ["--title-alias"],
            takes_value: true,
            value_required: true,
            value_name: "value",
          }),
          expect.objectContaining({
            long: "--count",
            takes_value: true,
            value_required: false,
            default_value: "3",
          }),
        ]),
      );
    } finally {
      writeSpy.mockRestore();
      process.exitCode = originalExitCode;
    }
  });

  it("renders root and subcommand JSON help summaries with fallback argument metadata", async () => {
    const program = new Command()
      .name("pm")
      .description("pm root")
      .exitOverride()
      .configureOutput({ writeOut: () => {}, writeErr: () => {} });
    program.option("--json", "JSON output").option("--quiet", "Suppress output");
    program.command("alpha").description("Alpha command");
    program.command("beta").alias("b").description("Beta command");
    program.command("legacy <target...>").description("Legacy args");

    const originalExitCode = process.exitCode;
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      await expect(maybeRenderBootstrapJsonHelp(program, ["--json", "help"], new Map())).resolves.toBe(true);
      const rootPayload = JSON.parse(writeSpy.mock.calls.map((call) => String(call[0])).join(""));
      expect(rootPayload.resolved_path).toBe("pm");
      expect(rootPayload.has_subcommands).toBe(true);
      expect(rootPayload.subcommands).toEqual([
        {
          name: "alpha",
          aliases: [],
          description: "Alpha command",
          tier: "standard",
          family: "internal",
        },
        {
          name: "beta",
          aliases: ["b"],
          description: "Beta command",
          tier: "standard",
          family: "internal",
        },
        {
          name: "help",
          aliases: [],
          description: "display help for command",
          tier: "standard",
          family: "internal",
        },
        {
          name: "legacy",
          aliases: [],
          description: "Legacy args",
          tier: "standard",
          family: "internal",
        },
      ]);

      writeSpy.mockClear();
      await expect(maybeRenderBootstrapJsonHelp(program, ["--json", "legacy", "--help"], new Map())).resolves.toBe(true);
      const legacyPayload = JSON.parse(writeSpy.mock.calls.map((call) => String(call[0])).join(""));
      expect(legacyPayload.arguments).toEqual([
        {
          name: "target",
          required: true,
          variadic: true,
          description: null,
        },
      ]);

      writeSpy.mockClear();
      await expect(maybeRenderBootstrapJsonHelp(program, ["alpha"], new Map())).resolves.toBe(false);
      await expect(maybeRenderBootstrapJsonHelp(program, ["--json", "alpha"], new Map())).resolves.toBe(false);
      expect(writeSpy).not.toHaveBeenCalled();
    } finally {
      writeSpy.mockRestore();
      process.exitCode = originalExitCode;
    }
  });

  it("merges extension JSON help metadata and quiets bootstrap help output", async () => {
    const program = new Command()
      .name("pm")
      .description("pm root")
      .exitOverride()
      .configureOutput({ writeOut: () => {}, writeErr: () => {} });
    program.option("--json", "JSON output");
    program.option("--quiet", "Suppress output");
    const tools = program.command("tools").description("Tool commands");
    tools.command("export [target]").description("Export tools").option("--format <kind>", "Format").option("--format_alias <kind>", "Alias for --format");

    const descriptors = new Map([
      [
        "tools export",
        {
          command: "tools export",
          description: "Export from an extension",
          intent: "Export extension data",
          examples: ["pm tools export --format json", "pm tools export backup --format toon"],
          failure_hints: ["Choose a configured format"],
          flags: [
            {
              flag: "--dry-run",
              long: "--dry-run",
              description: "Preview export",
              type: "boolean",
            },
          ],
        },
      ],
    ]);

    const originalExitCode = process.exitCode;
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const handled = await maybeRenderBootstrapJsonHelp(program, ["--json", "tools", "export", "--help", "--explain"], descriptors);
      expect(handled).toBe(true);
      const payload = JSON.parse(stdoutSpy.mock.calls.map((call) => String(call[0])).join(""));
      expect(payload).toMatchObject({
        detail_mode: "detailed",
        resolved_path: "tools export",
        intent: "Export extension data",
        examples: ["pm tools export --format json", "pm tools export backup --format toon"],
        tips: ["Choose a configured format"],
        has_subcommands: false,
      });
      expect(payload.arguments).toEqual([
        {
          name: "target",
          required: false,
          variadic: false,
          description: null,
        },
      ]);
      expect(payload.options).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            long: "--format",
            aliases: ["--format_alias"],
          }),
          expect.objectContaining({
            long: "--dry-run",
            description: "Preview export",
          }),
        ]),
      );

      stdoutSpy.mockClear();
      stderrSpy.mockClear();
      await expect(maybeRenderBootstrapJsonHelp(program, ["--json", "--quiet", "missing", "--help"], descriptors)).resolves.toBe(true);
      expect(process.exitCode).toBe(EXIT_CODE.USAGE);
      expect(stdoutSpy).not.toHaveBeenCalled();
      expect(stderrSpy).not.toHaveBeenCalled();
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
      process.exitCode = originalExitCode;
    }
  });

  it("compacts extension JSON help narrative and falls back when descriptor lists are empty", async () => {
    const program = new Command()
      .name("pm")
      .description("pm root")
      .exitOverride()
      .configureOutput({ writeOut: () => {}, writeErr: () => {} });
    program.option("--json", "JSON output");
    program.option("--quiet", "Suppress output");
    const tools = program.command("tools").description("Tool commands");
    tools.command("export [target]").description("Export tools");

    const richDescriptors = new Map([
      [
        "tools export",
        {
          command: "tools export",
          intent: "Export extension data",
          examples: ["pm tools export --format json", "pm tools export backup"],
          failure_hints: ["Choose a configured format"],
          flags: [],
        },
      ],
    ]);
    // Descriptor without intent/examples/hints exercises the defensive fallback
    // path for malformed extension descriptors and example/tips defaulting.
    const sparseDescriptors = new Map([["tools export", { command: "tools export", flags: [] }]]);

    const originalExitCode = process.exitCode;
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      // Compact mode (no --explain): single descriptor example, no tips.
      await maybeRenderBootstrapJsonHelp(program, ["--json", "tools", "export", "--help"], richDescriptors as never);
      const compact = JSON.parse(stdoutSpy.mock.calls.map((call) => String(call[0])).join(""));
      expect(compact.detail_mode).toBe("compact");
      expect(compact.intent).toBe("Export extension data");
      expect(compact.examples).toEqual(["pm tools export --format json"]);
      expect(compact.tips).toEqual([]);

      stdoutSpy.mockClear();
      // Sparse descriptor falls back to the built-in narrative examples/tips.
      await maybeRenderBootstrapJsonHelp(program, ["--json", "tools", "export", "--help", "--explain"], sparseDescriptors as never);
      const sparse = JSON.parse(stdoutSpy.mock.calls.map((call) => String(call[0])).join(""));
      expect(sparse.detail_mode).toBe("detailed");
      expect(Array.isArray(sparse.examples)).toBe(true);
      expect(Array.isArray(sparse.tips)).toBe(true);
    } finally {
      stdoutSpy.mockRestore();
      process.exitCode = originalExitCode;
    }
  });

  it("returns usage JSON for unknown bootstrap JSON help requests", async () => {
    const program = new Command()
      .name("pm")
      .description("pm root")
      .exitOverride()
      .configureOutput({ writeOut: () => {}, writeErr: () => {} });
    program.option("--json", "JSON output");
    program.option("--quiet", "Suppress output");
    program.command("list").description("List items");

    const originalExitCode = process.exitCode;
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const handled = await maybeRenderBootstrapJsonHelp(program, ["--json", "lst", "--help"], new Map());
      expect(handled).toBe(true);
      expect(process.exitCode).toBe(EXIT_CODE.USAGE);
      const payload = JSON.parse(writeSpy.mock.calls.map((call) => String(call[0])).join(""));
      expect(payload).toMatchObject({
        code: "unknown_command",
        title: "Unknown command lst",
        recovery: expect.objectContaining({
          attempted_command: "pm --json lst --help",
        }),
      });
      expect(JSON.stringify(payload)).toContain("pm list");
    } finally {
      writeSpy.mockRestore();
      process.exitCode = originalExitCode;
    }
  });

  it("ignores non-json or non-help bootstrap invocations", async () => {
    const program = new Command().name("pm").option("--json", "JSON output");
    expect(await maybeRenderBootstrapJsonHelp(program, ["sample", "--help"], new Map())).toBe(false);
    expect(await maybeRenderBootstrapJsonHelp(program, ["--json", "sample"], new Map())).toBe(false);
  });

  it("renders type-aware create/update policy help text", () => {
    const registry = resolveItemTypeRegistry({
      item_types: {
        definitions: [
          {
            name: "Incident",
            aliases: ["inc"],
            folder: "incidents",
            required_create_fields: ["title", "type"],
            required_create_repeatables: ["comment"],
            options: [
              {
                key: "severity",
                values: ["low", "high"],
                required: true,
                aliases: ["sev"],
                description: "Incident severity",
              },
              {
                key: "customer",
                values: [],
              },
            ],
            command_option_policies: [
              { command: "create", option: "status", required: true },
              { command: "create", option: "body", enabled: false },
              { command: "create", option: "reviewer", visible: false },
              {
                command: "create",
                option: "not-a-real-option",
                required: true,
              },
              { command: "update", option: "force", required: true },
            ],
          },
          {
            name: "Reminder",
            folder: "reminders",
            required_create_fields: [],
            required_create_repeatables: [],
            options: [],
          },
        ],
      },
    } as never);

    expect(helpJsonTestOnly.buildCreateUpdatePolicyHelpText("create", registry, ["create", "--help"])).toContain("pass --type <value>");
    expect(helpJsonTestOnly.buildCreateUpdatePolicyHelpText("update", registry, ["update", "--help"])).not.toContain("scheduling shortcut");
    expect(helpJsonTestOnly.buildCreateUpdatePolicyHelpText("create", registry, ["create", "--type", "Missing"])).toContain('type "Missing" is not in the active registry');

    const createText = helpJsonTestOnly.buildCreateUpdatePolicyHelpText("create", registry, ["create", "--type", "inc", "--help"]);
    expect(createText).toContain("Type-aware option policies for Incident");
    expect(createText).toContain("required: --title, --type, --status");
    expect(createText).toContain("required in strict mode: --comment");
    expect(createText).toContain("explicit empty assertion: --clear-comments");
    expect(createText).toContain("disabled: --body");
    expect(createText).toContain("hidden: --reviewer");
    expect(createText).toContain("values: high|low");
    expect(createText).toContain("aliases: sev");
    expect(createText).toContain("description: Incident severity");
    expect(createText).toContain('Unsupported command_option_policies option "not-a-real-option"');
    expect(createText).toContain("values: any non-empty string");
    expect(createText).toContain("aliases: none");

    const strictInlineText = helpJsonTestOnly.buildCreateUpdatePolicyHelpText("create", registry, ["create", "--type", "inc", "--create-mode=strict"]);
    expect(strictInlineText).toContain("required: --title, --type, --comment, --status");
    const strictSpacedText = helpJsonTestOnly.buildCreateUpdatePolicyHelpText("create", registry, ["create", "--type", "inc", "--create-mode", "strict"]);
    expect(strictSpacedText).toContain("required: --title, --type, --comment, --status");

    const updateText = helpJsonTestOnly.buildCreateUpdatePolicyHelpText("update", registry, ["update", "--type=Incident"]);
    expect(updateText).toContain("required: --force");

    const reminderText = helpJsonTestOnly.buildCreateUpdatePolicyHelpText("create", registry, ["create", "--type", "Reminder"]);
    expect(reminderText).toContain("schedule preset: --schedule-preset lightweight");
    expect(reminderText).toContain("strict parity remains available via --create-mode strict.");
    expect(reminderText).toContain("type options: none");

    const program = new Command().name("pm");
    const createCommand = program.command("create").description("Create item");
    let renderedCreateHelp = "";
    createCommand.configureOutput({
      writeOut: (text) => {
        renderedCreateHelp += text;
      },
    });
    const renderCreateHelp = (): string => {
      renderedCreateHelp = "";
      createCommand.outputHelp();
      return renderedCreateHelp;
    };

    // Non-create invocations attach nothing: `list` is not a policy command and
    // the `update` bootstrap finds no matching child command on this program.
    helpJsonTestOnly.attachCreateUpdatePolicyHelpText(program, registry, ["list", "--help"]);
    helpJsonTestOnly.attachCreateUpdatePolicyHelpText(program, registry, ["update", "--type", "Incident"]);
    expect(renderCreateHelp()).not.toContain("Type-aware option policies for Incident");

    // The create-path invocation appends the policy block to `pm create` help.
    helpJsonTestOnly.attachCreateUpdatePolicyHelpText(program, registry, ["create", "--type", "Incident"]);
    const attachedHelp = renderCreateHelp();
    expect(attachedHelp).toContain("Type-aware option policies for Incident");
    expect(attachedHelp).toContain("aliases: sev");
  });

  it("normalizes help command paths and resolves --explain detail mode", () => {
    expect(normalizeHelpCommandPath("  Package   INIT ")).toBe("package init");
    expect(normalizeHelpCommandPath("")).toBe("");
    expect(resolveHelpDetailMode(["list", "--explain"])).toBe("detailed");
    expect(resolveHelpDetailMode(["list", "--help"])).toBe("compact");
  });

  it("resolves command help bundles including aliases and the root fallback", () => {
    expect(resolveHelpBundleForPath(undefined)).toBe(ROOT_HELP_BUNDLE);
    expect(resolveHelpBundleForPath("   ")).toBe(ROOT_HELP_BUNDLE);
    expect(resolveHelpBundleForPath("no-such-command")).toBe(ROOT_HELP_BUNDLE);
    expect(resolveHelpBundleForPath("ctx")).toBe(resolveHelpBundleForPath("context"));
    expect(resolveHelpBundleForPath("list").why).toContain("Lists active items");
  });

  it("builds compact and detailed help narratives", () => {
    const compact = resolveHelpNarrative("create", "compact");
    expect(compact.examples).toHaveLength(1);
    expect(compact.tips).toEqual([]);
    expect(compact.detail_mode).toBe("compact");

    const detailed = resolveHelpNarrative("create", "detailed");
    expect(detailed.examples.length).toBeGreaterThan(1);
    expect(detailed.tips.length).toBeGreaterThan(0);
    expect(detailed.intent).toBe(compact.intent);

    // list-blocked has no tips; detailed narratives still resolve cleanly.
    expect(resolveHelpNarrative("list-blocked", "detailed").tips).toEqual([]);
  });

  it("attaches compact help text only to commands that exist on the program", () => {
    const capture = (helpArgv: string[], detailArgv: string[]): string => {
      let out = "";
      const program = new Command().name("pm");
      program.exitOverride().configureOutput({
        writeOut: (chunk) => {
          out += chunk;
        },
        writeErr: () => {},
      });
      program.command("list").description("List items");
      const packageCommand = program.command("package").description("Packages");
      packageCommand.command("init").description("Scaffold");
      attachRichHelpText(program, detailArgv);
      try {
        program.parse(helpArgv, { from: "user" });
      } catch {
        // commander.helpDisplayed via exitOverride
      }
      return out;
    };

    expect(capture(["--help"], ["--help"])).toContain(ROOT_HELP_BUNDLE.why);
    const listHelp = capture(["list", "--help"], ["--help"]);
    expect(listHelp).toContain("Intent:");
    expect(listHelp).toContain("Re-run with --explain.");
    expect(capture(["package", "init", "--help"], ["--help"])).toContain("Intent:");
  });

  it("renders detailed bundles with tips under --explain", () => {
    let out = "";
    const program = new Command().name("pm");
    program.exitOverride().configureOutput({
      writeOut: (chunk) => {
        out += chunk;
      },
      writeErr: () => {},
    });
    program.command("init").description("Initialize");
    attachRichHelpText(program, ["init", "--explain"]);
    try {
      program.parse(["init", "--help"], { from: "user" });
    } catch {
      // commander.helpDisplayed via exitOverride
    }

    expect(out).toContain("Why use this command:");
    expect(out).toContain("Tips:");
    expect(out).not.toContain("Re-run with --explain.");
  });
});
