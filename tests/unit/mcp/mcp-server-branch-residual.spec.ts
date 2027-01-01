import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createEmptyExtensionCommandRegistry,
  createEmptyExtensionHookRegistry,
  createEmptyExtensionParserRegistry,
  createEmptyExtensionPreflightRegistry,
  createEmptyExtensionRegistrationRegistry,
  createEmptyExtensionRendererRegistry,
  createEmptyExtensionServiceRegistry,
} from "../../../src/core/extensions/extension-registries.js";
import { createDefaultExtensionGovernancePolicy } from "../../../src/core/extensions/extension-types.js";
import { EXIT_CODE } from "../../../src/core/shared/constants.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

const CONFIG_SDK_MODULE = "../../../src/sdk/config.js";
const DEPENDENCIES_SDK_MODULE = "../../../src/sdk/dependencies.js";
const GRAPH_RUN_SDK_MODULE = "../../../src/sdk/graph/run.js";
const QUERY_GET_SDK_MODULE = "../../../src/sdk/query/get.js";
const LIFECYCLE_COPY_SDK_MODULE = "../../../src/sdk/lifecycle/copy.js";
const LIFECYCLE_DELETE_SDK_MODULE = "../../../src/sdk/lifecycle/delete.js";
const LIFECYCLE_FOCUS_SDK_MODULE = "../../../src/sdk/lifecycle/focus.js";
const LIFECYCLE_CLOSE_SDK_MODULE = "../../../src/sdk/lifecycle/close.js";
const LIFECYCLE_UPDATE_SDK_MODULE = "../../../src/sdk/lifecycle/update.js";
const LIFECYCLE_CLAIM_SDK_MODULE = "../../../src/sdk/lifecycle/claim.js";
const LIFECYCLE_APPEND_SDK_MODULE = "../../../src/sdk/lifecycle/append.js";
const LIFECYCLE_PLAN_SDK_MODULE = "../../../src/sdk/lifecycle/plan.js";
const LIFECYCLE_UPDATE_MANY_SDK_MODULE =
  "../../../src/sdk/lifecycle/update-many.js";
const LIFECYCLE_CLOSE_MANY_SDK_MODULE =
  "../../../src/sdk/lifecycle/close-many.js";
const QUERY_ACTIVITY_SDK_MODULE = "../../../src/sdk/query/activity.js";
const QUERY_AGGREGATE_SDK_MODULE = "../../../src/sdk/query/aggregate.js";
const QUERY_HISTORY_SDK_MODULE = "../../../src/sdk/query/history.js";
const COMMENTS_SDK_MODULE = "../../../src/sdk/comments.js";
const NOTES_SDK_MODULE = "../../../src/sdk/notes.js";
const LEARNINGS_SDK_MODULE = "../../../src/sdk/learnings.js";
const DOCS_SDK_MODULE = "../../../src/sdk/docs.js";
const FILES_SDK_MODULE = "../../../src/sdk/files.js";
const HISTORY_COMPACT_SDK_MODULE = "../../../src/sdk/history-compact.js";
const HISTORY_REDACT_SDK_MODULE = "../../../src/sdk/history-redact.js";
const HISTORY_REPAIR_SDK_MODULE = "../../../src/sdk/history-repair.js";
const SCHEMA_SDK_MODULE = "../../../src/sdk/schema.js";
const STATS_SDK_MODULE = "../../../src/sdk/stats.js";
const TELEMETRY_SDK_MODULE = "../../../src/sdk/telemetry.js";
const TEST_EXECUTION_SDK_MODULE = "../../../src/sdk/test/execution.js";
const VALIDATE_SDK_MODULE = "../../../src/sdk/governance/validate.js";
const PACKAGE_ROOT_MODULE = "../../../src/core/packages/root.js";
const EXTENSIONS_MODULE = "../../../src/core/extensions/index.js";
const TOOLS_MODULE = "../../../src/mcp/tool-definitions.js";
const PM_MCP_PROTOCOL_VERSION = "2026-07-28";
const PM_MCP_TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
const PM_MCP_META_KEYS = {
  clientCapabilities: "io.modelcontextprotocol/clientCapabilities",
  clientInfo: "io.modelcontextprotocol/clientInfo",
  protocolVersion: "io.modelcontextprotocol/protocolVersion",
} as const;

const INITIAL_PM_PACKAGE_ROOT = process.env.PM_CLI_PACKAGE_ROOT;

// pm-zumn: every native action now runs inside the extension activation cycle.
// Force a zero-extension workspace by stubbing only the loader, then let the REAL
// activate/teardown engine run over it — so the activation result the cycle sees always
// matches the production contract (no hand-rolled registry shape that could silently
// drift), while option-normalization unit tests stay hermetic and fast instead of
// activating the repo's own extensions on every call.
function mockEmptyExtensionWorkspace() {
  vi.doMock(EXTENSIONS_MODULE, async () => {
    const actual =
      await vi.importActual<
        typeof import("../../../src/core/extensions/index.js")
      >(EXTENSIONS_MODULE);
    const emptyLoadResult = {
      disabled_by_flag: false,
      roots: { global: "", project: "" },
      configured_enabled: [],
      configured_disabled: [],
      discovered: [],
      effective: [],
      warnings: [],
      policy: createDefaultExtensionGovernancePolicy(),
      failed: [],
      loaded: [],
    };
    return {
      ...actual,
      loadExtensions: vi.fn(async () => emptyLoadResult),
    };
  });
}

function buildCommandMocks() {
  return {
    runGet: vi.fn(async () => ({ action: "get" })),
    runCopy: vi.fn(async () => ({ action: "copy" })),
    runFocus: vi.fn(async () => ({ action: "focus" })),
    runUpdate: vi.fn(async () => ({ action: "update" })),
    runClaim: vi.fn(async () => ({ action: "claim" })),
    runRelease: vi.fn(async () => ({ action: "release" })),
    runClose: vi.fn(async () => ({ action: "close" })),
    runComments: vi.fn(async () => ({ action: "comments" })),
    runNotes: vi.fn(async () => ({ action: "notes" })),
    runLearnings: vi.fn(async () => ({ action: "learnings" })),
    runFiles: vi.fn(async () => ({ action: "files" })),
    runFilesDiscover: vi.fn(async () => ({ action: "files-discover" })),
    runHistory: vi.fn(async () => ({ action: "history" })),
    runActivity: vi.fn(async () => ({ action: "activity" })),
    runAggregate: vi.fn(async () => ({ action: "aggregate" })),
    runHistoryRedact: vi.fn(async () => ({ action: "history-redact" })),
    runHistoryCompact: vi.fn(async () => ({ action: "history-compact" })),
    runHistoryCompactBulk: vi.fn(async () => ({
      action: "history-compact-bulk",
    })),
    assertHistoryCompactTarget: vi.fn(),
    runTelemetry: vi.fn(async () => ({ action: "telemetry" })),
    runConfig: vi.fn(async () => ({ action: "config" })),
    runPlan: vi.fn(async () => ({ action: "plan" })),
    runSchemaAddStatus: vi.fn(async () => ({ action: "schema-add-status" })),
    runSchemaAddType: vi.fn(async () => ({ action: "schema-add-type" })),
    runSchemaInferTypes: vi.fn(async () => ({ action: "schema-infer-types" })),
    runStats: vi.fn(async () => ({ action: "stats" })),
    runAppend: vi.fn(async () => ({ action: "append" })),
    runUpdateMany: vi.fn(async () => ({ action: "update-many" })),
    runCloseMany: vi.fn(async () => ({ action: "close-many" })),
    runDeps: vi.fn(async () => ({ action: "deps" })),
    runGraph: vi.fn(async () => ({ action: "graph" })),
    runDocs: vi.fn(async () => ({ action: "docs" })),
    runTest: vi.fn(async () => ({ action: "test" })),
    runValidate: vi.fn(async () => ({ action: "validate", ok: true, checks: [], projection: { mode: "full" } })),
    runDelete: vi.fn(async () => ({ action: "delete" })),
    runHistoryRepair: vi.fn(async () => ({ action: "history-repair" })),
    runHistoryRepairAll: vi.fn(async () => ({ action: "history-repair-all" })),
    assertHistoryRepairTarget: vi.fn(),
  };
}

async function importServerWithCommandMocks(
  commandMocks: Record<string, unknown>,
  applyAdditionalMocks?: () => void,
) {
  await vi.resetModules();
  applyAdditionalMocks?.();
  vi.doMock(DEPENDENCIES_SDK_MODULE, () => ({ runDeps: commandMocks.runDeps }));
  vi.doMock(GRAPH_RUN_SDK_MODULE, async () => {
    const actual =
      await vi.importActual<typeof import("../../../src/sdk/graph/run.js")>(
        GRAPH_RUN_SDK_MODULE,
      );
    return { ...actual, runGraph: commandMocks.runGraph };
  });
  vi.doMock(QUERY_GET_SDK_MODULE, () => ({ runGet: commandMocks.runGet }));
  vi.doMock(LIFECYCLE_COPY_SDK_MODULE, () => ({
    runCopy: commandMocks.runCopy,
  }));
  vi.doMock(LIFECYCLE_DELETE_SDK_MODULE, () => ({
    runDelete: commandMocks.runDelete,
  }));
  vi.doMock(LIFECYCLE_FOCUS_SDK_MODULE, () => ({
    runFocus: commandMocks.runFocus,
  }));
  vi.doMock(LIFECYCLE_CLOSE_SDK_MODULE, async () => {
    const actual = await vi.importActual<
      typeof import("../../../src/sdk/lifecycle/close.js")
    >(LIFECYCLE_CLOSE_SDK_MODULE);
    return { ...actual, runClose: commandMocks.runClose };
  });
  vi.doMock(LIFECYCLE_UPDATE_SDK_MODULE, () => ({
    runUpdate: commandMocks.runUpdate,
  }));
  vi.doMock(LIFECYCLE_CLAIM_SDK_MODULE, () => ({
    runClaim: commandMocks.runClaim,
    runRelease: commandMocks.runRelease,
  }));
  vi.doMock(LIFECYCLE_APPEND_SDK_MODULE, () => ({
    runAppend: commandMocks.runAppend,
  }));
  vi.doMock(LIFECYCLE_PLAN_SDK_MODULE, () => ({
    runPlan: commandMocks.runPlan,
  }));
  vi.doMock(LIFECYCLE_UPDATE_MANY_SDK_MODULE, () => ({
    runUpdateMany: commandMocks.runUpdateMany,
  }));
  vi.doMock(LIFECYCLE_CLOSE_MANY_SDK_MODULE, () => ({
    runCloseMany: commandMocks.runCloseMany,
  }));
  vi.doMock(QUERY_ACTIVITY_SDK_MODULE, () => ({
    runActivity: commandMocks.runActivity,
  }));
  vi.doMock(QUERY_AGGREGATE_SDK_MODULE, () => ({
    runAggregate: commandMocks.runAggregate,
  }));
  vi.doMock(QUERY_HISTORY_SDK_MODULE, () => ({
    runHistory: commandMocks.runHistory,
  }));
  vi.doMock(COMMENTS_SDK_MODULE, () => ({
    runComments: commandMocks.runComments,
  }));
  vi.doMock(NOTES_SDK_MODULE, () => ({ runNotes: commandMocks.runNotes }));
  vi.doMock(LEARNINGS_SDK_MODULE, () => ({
    runLearnings: commandMocks.runLearnings,
  }));
  vi.doMock(CONFIG_SDK_MODULE, () => ({ runConfig: commandMocks.runConfig }));
  vi.doMock(DOCS_SDK_MODULE, () => ({ runDocs: commandMocks.runDocs }));
  vi.doMock(FILES_SDK_MODULE, () => ({
    runFiles: commandMocks.runFiles,
    runFilesDiscover: commandMocks.runFilesDiscover,
  }));
  vi.doMock(HISTORY_COMPACT_SDK_MODULE, () => ({
    assertHistoryCompactTarget: commandMocks.assertHistoryCompactTarget,
    runHistoryCompact: commandMocks.runHistoryCompact,
    runHistoryCompactBulk: commandMocks.runHistoryCompactBulk,
  }));
  vi.doMock(HISTORY_REDACT_SDK_MODULE, () => ({
    runHistoryRedact: commandMocks.runHistoryRedact,
  }));
  vi.doMock(HISTORY_REPAIR_SDK_MODULE, () => ({
    assertHistoryRepairTarget: commandMocks.assertHistoryRepairTarget,
    runHistoryRepair: commandMocks.runHistoryRepair,
    runHistoryRepairAll: commandMocks.runHistoryRepairAll,
  }));
  vi.doMock(SCHEMA_SDK_MODULE, async () => {
    const actual =
      await vi.importActual<typeof import("../../../src/sdk/schema.js")>(
        SCHEMA_SDK_MODULE,
      );
    return {
      ...actual,
      runSchemaAddStatus: commandMocks.runSchemaAddStatus,
      runSchemaAddType: commandMocks.runSchemaAddType,
      runSchemaInferTypes: commandMocks.runSchemaInferTypes,
    };
  });
  vi.doMock(STATS_SDK_MODULE, async () => {
    const actual =
      await vi.importActual<typeof import("../../../src/sdk/stats.js")>(
        STATS_SDK_MODULE,
      );
    return { ...actual, runStats: commandMocks.runStats };
  });
  vi.doMock(TELEMETRY_SDK_MODULE, async () => {
    const actual =
      await vi.importActual<typeof import("../../../src/sdk/telemetry.js")>(
        TELEMETRY_SDK_MODULE,
      );
    return { ...actual, runTelemetry: commandMocks.runTelemetry };
  });
  vi.doMock(TEST_EXECUTION_SDK_MODULE, async () => {
    const actual = await vi.importActual<
      typeof import("../../../src/sdk/test/execution.js")
    >(TEST_EXECUTION_SDK_MODULE);
    return { ...actual, runTest: commandMocks.runTest };
  });
  vi.doMock(VALIDATE_SDK_MODULE, async () => {
    const actual =
      await vi.importActual<
        typeof import("../../../src/sdk/governance/validate.js")
      >(VALIDATE_SDK_MODULE);
    return { ...actual, runValidate: commandMocks.runValidate };
  });
  return import("../../../src/mcp/server.js");
}

describe("mcp server branch residual coverage", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.doUnmock(CONFIG_SDK_MODULE);
    vi.doUnmock(DEPENDENCIES_SDK_MODULE);
    vi.doUnmock(QUERY_GET_SDK_MODULE);
    vi.doUnmock(LIFECYCLE_COPY_SDK_MODULE);
    vi.doUnmock(LIFECYCLE_DELETE_SDK_MODULE);
    vi.doUnmock(LIFECYCLE_FOCUS_SDK_MODULE);
    vi.doUnmock(LIFECYCLE_CLOSE_SDK_MODULE);
    vi.doUnmock(LIFECYCLE_UPDATE_SDK_MODULE);
    vi.doUnmock(LIFECYCLE_CLAIM_SDK_MODULE);
    vi.doUnmock(LIFECYCLE_APPEND_SDK_MODULE);
    vi.doUnmock(LIFECYCLE_PLAN_SDK_MODULE);
    vi.doUnmock(LIFECYCLE_UPDATE_MANY_SDK_MODULE);
    vi.doUnmock(LIFECYCLE_CLOSE_MANY_SDK_MODULE);
    vi.doUnmock(QUERY_ACTIVITY_SDK_MODULE);
    vi.doUnmock(QUERY_AGGREGATE_SDK_MODULE);
    vi.doUnmock(QUERY_HISTORY_SDK_MODULE);
    vi.doUnmock(COMMENTS_SDK_MODULE);
    vi.doUnmock(NOTES_SDK_MODULE);
    vi.doUnmock(LEARNINGS_SDK_MODULE);
    vi.doUnmock(DOCS_SDK_MODULE);
    vi.doUnmock(FILES_SDK_MODULE);
    vi.doUnmock(HISTORY_COMPACT_SDK_MODULE);
    vi.doUnmock(HISTORY_REDACT_SDK_MODULE);
    vi.doUnmock(HISTORY_REPAIR_SDK_MODULE);
    vi.doUnmock(SCHEMA_SDK_MODULE);
    vi.doUnmock(STATS_SDK_MODULE);
    vi.doUnmock(TELEMETRY_SDK_MODULE);
    vi.doUnmock(TEST_EXECUTION_SDK_MODULE);
    vi.doUnmock(VALIDATE_SDK_MODULE);
    vi.doUnmock(PACKAGE_ROOT_MODULE);
    vi.doUnmock(EXTENSIONS_MODULE);
    vi.doUnmock(TOOLS_MODULE);
    if (INITIAL_PM_PACKAGE_ROOT === undefined) {
      delete process.env.PM_CLI_PACKAGE_ROOT;
    } else {
      process.env.PM_CLI_PACKAGE_ROOT = INITIAL_PM_PACKAGE_ROOT;
    }
    await vi.resetModules();
  });

  it("covers module initialization env/version fallback branches", async () => {
    const previousRoot = process.env.PM_CLI_PACKAGE_ROOT;
    process.env.PM_CLI_PACKAGE_ROOT = "/tmp/preconfigured-pm-root";
    vi.doMock(PACKAGE_ROOT_MODULE, async () => {
      const actual =
        await vi.importActual<
          typeof import("../../../src/core/packages/root.js")
        >(PACKAGE_ROOT_MODULE);
      return {
        ...actual,
        resolvePmCliVersion: vi.fn(() => undefined),
      };
    });
    const server = await import("../../../src/mcp/server.js");
    const initializeResult = await server.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {},
    });
    expect(
      (initializeResult as { serverInfo?: { version?: string } }).serverInfo
        ?.version,
    ).toBe("0.0.0");
    expect(process.env.PM_CLI_PACKAGE_ROOT).toBe("/tmp/preconfigured-pm-root");
    if (previousRoot === undefined) {
      delete process.env.PM_CLI_PACKAGE_ROOT;
    } else {
      process.env.PM_CLI_PACKAGE_ROOT = previousRoot;
    }
  });

  it("throws clearly when runtime test hooks are accessed outside test environments", async () => {
    const previousHooks = globalThis.__pmCliActionRunnerTestHooks;
    globalThis.__pmCliActionRunnerTestHooks = undefined;
    try {
      const server = await import("../../../src/mcp/server.js");
      globalThis.__pmCliActionRunnerTestHooks = undefined;
      expect(server._testOnly.runAction).toBeTypeOf("function");
      expect(() => server._testOnly.normalizeActionName).toThrow(
        'MCP runtime test hook "normalizeActionName" is only available in test environments.',
      );
    } finally {
      globalThis.__pmCliActionRunnerTestHooks = previousHooks;
    }
  });

  it("covers runAction option-fallback branches with mocked command handlers", async () => {
    const commandMocks = buildCommandMocks();
    const server = await importServerWithCommandMocks(
      commandMocks,
      mockEmptyExtensionWorkspace,
    );
    const runAction = server._testOnly.runAction;

    expect(
      server._testOnly.normalizeActionName("---Hello---World___42---"),
    ).toBe("hello-world-42");

    await runAction({ action: "get", options: { id: "pm-1" } });
    await runAction({
      action: "copy",
      title: "top-level-title",
      message: "top-level-message",
      author: "top-level-author",
      options: {
        id: "pm-2",
        title: "options-title",
        message: "options-message",
        author: "options-author",
      },
    });
    await runAction({
      action: "copy",
      author: "inject-author",
      options: { id: "pm-2b" },
    });
    await runAction({ action: "focus", id: "pm-2c" });
    await runAction({ action: "focus", options: { clear: true } });
    await runAction({ action: "focus", clear: true });
    await runAction({
      action: "update",
      options: { id: "pm-3", description: "updated" },
    });
    await runAction({ action: "claim", options: { id: "pm-4" } });
    await runAction({ action: "claim", options: { id: "pm-4b", force: true } });
    await runAction({ action: "release", options: { id: "pm-5" } });
    await runAction({
      action: "close",
      options: { id: "pm-6", reason: "done" },
    });
    await runAction({ action: "close", options: { id: "pm-6b" } });

    await runAction({
      action: "comments",
      options: { id: "pm-7", full: true },
    });
    await runAction({
      action: "comments",
      options: { id: "pm-7", add: "new comment", ifAbsent: true },
    });
    await runAction({
      action: "comments",
      ifAbsent: true,
      options: { id: "pm-7-flat", add: "flat comment" },
    });
    await runAction({
      action: "notes",
      options: { id: "pm-8", add: "new note", ifAbsent: true },
    });
    await runAction({
      action: "notes",
      ifAbsent: true,
      options: { id: "pm-8-flat", add: "flat note" },
    });
    await runAction({
      action: "learnings",
      options: { id: "pm-9", add: "new learning", ifAbsent: true },
    });
    await runAction({
      action: "learnings",
      ifAbsent: true,
      options: { id: "pm-9-flat", add: "flat learning" },
    });
    await runAction({
      action: "files",
      options: { id: "pm-10", add: "src/file.ts" },
    });
    await runAction({
      action: "files",
      options: { id: "pm-10", discover: true, discoveryNote: "auto" },
    });
    await runAction({
      action: "docs",
      options: { id: "pm-11", add: "docs/guide.md" },
    });
    await runAction({
      action: "test",
      options: { id: "pm-12", add: "node test.js" },
    });
    await runAction({ action: "deps", options: { id: "pm-13" } });
    await runAction({ action: "graph", subcommand: "analyze", options: {} });
    expect(commandMocks.runGraph).toHaveBeenLastCalledWith(
      "analyze",
      undefined,
      undefined,
      expect.objectContaining({ summary: false }),
      expect.objectContaining({ json: true }),
    );
    await runAction({
      action: "graph",
      id: "pm-13a",
      options: { subcommand: "impact", direction: "incoming", limit: 3 },
    });
    expect(commandMocks.runGraph).toHaveBeenLastCalledWith(
      "impact",
      "pm-13a",
      undefined,
      expect.objectContaining({ direction: "incoming", limit: 3 }),
      expect.anything(),
    );
    await runAction({
      action: "graph",
      options: {
        subcommand: "paths",
        id: "pm-13b",
        target: "pm-13c",
        kind: "blocked_by",
        maxPaths: "2",
      },
    });
    expect(commandMocks.runGraph).toHaveBeenLastCalledWith(
      "paths",
      "pm-13b",
      "pm-13c",
      expect.objectContaining({ kind: "blocked_by", maxPaths: "2" }),
      expect.anything(),
    );
    await runAction({ action: "delete", options: { id: "pm-14" } });

    await runAction({ action: "telemetry", limit: 12, options: {} });
    await runAction({ action: "telemetry", options: { limit: 8 } });
    await runAction({ action: "telemetry", options: { limit: "9" } });
    await runAction({
      action: "telemetry",
      limit: "5",
      options: { limit: NaN },
    });
    await runAction({
      action: "config",
      options: { configAction: "get", key: "telemetry-tracking" },
    });

    await runAction({ action: "files-discover", options: { id: "pm-15a" } });
    await runAction({ action: "history", options: { id: "pm-15b" } });
    await runAction({ action: "history-redact", options: { id: "pm-15c" } });
    await runAction({ action: "history-compact", options: { id: "pm-15d" } });
    await runAction({
      action: "history-compact",
      options: { id: "pm-15d", dry_run: true },
    });
    await runAction({
      action: "history-compact",
      options: {
        ids: "pm-15e, pm-15f",
        scope: "closed",
        all_over: "3",
        min_entries: 4,
        dry_run: true,
      },
    });
    await runAction({
      action: "history-compact",
      options: { ids: ["pm-15g"], closed: true },
    });
    await runAction({
      action: "history-compact",
      options: { ids: ["pm-15h"], allStreams: true },
    });
    await runAction({
      action: "history-compact",
      options: { ids: ["pm-15i"], all_streams: true },
    });
    await runAction({
      action: "history-compact",
      options: { ids: ["pm-15j"], scope: "all-streams" },
    });
    await expect(
      runAction({
        action: "history-compact",
        options: { closed: true, allStreams: true },
      }),
    ).rejects.toMatchObject({
      exitCode: EXIT_CODE.USAGE,
      message: expect.stringMatching(/mutually exclusive/),
    });
    await expect(
      runAction({
        action: "history-compact",
        options: { closed: true, all_streams: true },
      }),
    ).rejects.toThrow(/mutually exclusive/);
    await expect(
      runAction({
        action: "history-compact",
        options: { closed: true, scope: "all-streams" },
      }),
    ).rejects.toThrow(/mutually exclusive/);
    await runAction({ action: "history-repair", options: { id: "pm-15" } });
    await runAction({ action: "history-repair", options: { all: true } });

    await runAction({
      action: "plan",
      options: { subcommand: "show", id: "pm-16", reorderTo: "7th" },
    });
    await runAction({
      action: "plan",
      options: { subcommand: "show", id: "pm-16a", reorderTo: 4 },
    });
    await runAction({
      action: "plan",
      options: { subcommand: "show", id: "pm-16b", stepRef: "step-1" },
    });
    await runAction({
      action: "plan",
      subcommand: "show",
      options: { id: "pm-16h" },
    });
    await runAction({
      action: "schema",
      subcommand: "add-status",
      name: "review",
      order: "3",
      options: {},
    });
    await runAction({
      action: "schema",
      subcommand: "add-status",
      name: "queued",
      options: {},
    });
    await runAction({
      action: "schema",
      subcommand: "add-type",
      name: "Initiative",
      options: {},
    });
    await runAction({
      action: "schema",
      subcommand: "add-type",
      name: "Inferred",
      infer: true,
      options: {},
    });
    await runAction({ action: "stats", options: { tagPrefix: "topic:" } });
    await runAction({ action: "stats", options: { tagPrefix: 42 } });
    await runAction({
      action: "append",
      options: { id: "pm-17", body: "body" },
    });
    await runAction({
      action: "update-many",
      options: {
        filterStatus: "open",
        list: { type: "Task" },
        update: { priority: 2 },
        checkpoint: true,
      },
    });
    await runAction({
      action: "close-many",
      reason: "bulk-close",
      options: { filterStatus: "open", list: { type: "Task" } },
    });

    await expect(
      runAction({
        action: "schema",
        subcommand: "add-status",
        name: "blocked",
        order: "1.5",
        options: {},
      }),
    ).rejects.toThrow(/finite integer/);

    await expect(
      runAction({
        action: "plan",
        options: { subcommand: "show", id: "pm-16d", reorderTo: "abc" },
      }),
    ).rejects.toThrow(/finite integer/);
    await expect(
      runAction({
        action: "plan",
        options: { subcommand: "show", id: "pm-16f", reorderTo: "1.5" },
      }),
    ).rejects.toThrow(/finite integer/);
    await expect(
      runAction({
        action: "plan",
        options: { subcommand: "show", id: "pm-16c", reorderTo: 1.5 },
      }),
    ).rejects.toThrow(/finite integer/);
    await expect(
      runAction({
        action: "plan",
        options: {
          subcommand: "show",
          id: "pm-16g",
          reorderTo: "9".repeat(400),
        },
      }),
    ).rejects.toThrow(/finite integer/);
    await expect(
      runAction({
        action: "plan",
        options: { subcommand: "show", id: "pm-16e", reorderTo: Number.NaN },
      }),
    ).rejects.toThrow(/finite integer/);

    await expect(
      runAction({ action: "toString", options: {} }),
    ).rejects.toMatchObject({
      exitCode: EXIT_CODE.USAGE,
      message: expect.stringMatching(/Unsupported native pm action: tostring/),
    });
    await expect(
      runAction({
        action: "schema",
        subcommand: "typo",
        infer: true,
        options: {},
      }),
    ).rejects.toThrow(/Unknown pm schema subcommand "typo"/);
    await expect(
      runAction({ action: "profile", options: { subcommand: "constructor" } }),
    ).rejects.toThrow(/Unknown pm profile subcommand "constructor"/);

    expect(
      server._testOnly.updateManyOptionsFromFlat({
        update: { title: "bulk" },
      } as never),
    ).toMatchObject({
      list: expect.any(Object),
      update: expect.objectContaining({ title: "bulk" }),
    });
    expect(
      server._testOnly.updateManyOptionsFromFlat({ checkpoint: true } as never),
    ).toMatchObject({
      checkpoint: undefined,
    });
    expect(server._testOnly.nearestDeclaredKey("abce", ["abcd", "abcf"])).toBe(
      "abcd",
    );

    await expect(
      server.handleRequest({
        jsonrpc: "2.0",
        id: 99,
        method: undefined,
      } as never),
    ).rejects.toThrow(/Unsupported MCP method: \(missing\)/);

    await server.handleRequest({
      jsonrpc: "2.0",
      id: 42,
      method: "tools/call",
      params: { name: "pm_focus", arguments: { id: "pm-foc" } },
    } as never);
    expect(commandMocks.runFocus).toHaveBeenCalled();

    await expect(
      server.handleRequest({
        jsonrpc: "2.0",
        id: 43,
        method: "tools/call",
        params: { name: "toString", arguments: {} },
      } as never),
    ).rejects.toThrow(/Unknown pm MCP tool: toString/);

    expect(
      server._testOnly.errorContent(new Error("plain-error")),
    ).toMatchObject({ isError: true });
    expect(server._testOnly.errorContent("primitive-error")).toMatchObject({
      isError: true,
    });
    // GH-1631: a separately bundled expected error keeps its typed context,
    // and producer diagnostics are bounded the same way the CLI bounds them.
    const bundled = Object.assign(new Error("bundled refusal"), {
      name: "PmCliError",
      exitCode: 2,
      context: { code: "probe_expected", details: { report: { excluded: 1 } } },
    });
    expect(server._testOnly.errorContent(bundled)).toMatchObject({
      structuredContent: { error: "bundled refusal", code: 2, details: { code: "probe_expected", details: { report: { excluded: 1 } } } },
    });
    const oversized = Object.assign(new Error("oversized refusal"), {
      name: "PmCliError",
      exitCode: 2,
      context: { code: "probe_expected", details: { text: "x".repeat(5000) } },
    });
    const bounded = server._testOnly.errorContent(oversized) as { structuredContent: { details: Record<string, unknown> } };
    expect(bounded.structuredContent.details).toEqual({
      code: "probe_expected",
      details_omitted: { reason: "byte_limit", byte_limit: 4096 },
    });
    expect(oversized.context.details.text).toHaveLength(5000);
    // A context JSON cannot encode still yields a written response.
    const unserializable = Object.assign(new Error("bigint refusal"), {
      name: "PmCliError",
      exitCode: 2,
      context: { code: "probe_expected", debug: 1n },
    });
    expect(server._testOnly.errorContent(unserializable)).toMatchObject({
      structuredContent: { code: 2, details: { code: "probe_expected", context_unserializable: true } },
    });
    const unnamed = Object.assign(new Error("bigint refusal"), { name: "PmCliError", exitCode: 2, context: { debug: 1n } });
    expect((server._testOnly.errorContent(unnamed) as { structuredContent: { details: unknown } }).structuredContent.details).toEqual({ context_unserializable: true });
    // A context-level serializer never runs: diagnostics are admitted from the context itself.
    let serializations = 0;
    const swapping = Object.assign(new Error("toJSON refusal"), {
      name: "PmCliError",
      exitCode: 2,
      context: {
        code: "probe_expected",
        toJSON() {
          serializations += 1;
          if (serializations > 1) throw new Error("second serialization");
          return { code: "probe_expected", details: { text: "x".repeat(5000) } };
        },
      },
    });
    const swapped = server._testOnly.errorContent(swapping) as { structuredContent: { details: Record<string, unknown> }; content: Array<{ text: string }> };
    expect(swapped.structuredContent.details).toEqual({ code: "probe_expected" });
    expect(serializations).toBe(0);
    // Diagnostics with a nested getter or shared amplifying references are admitted without running or expanding them.
    let getterCalls = 0;
    let shared: unknown = "leaf";
    for (let level = 0; level < 8; level += 1) shared = new Array(10).fill(shared);
    const guarded = Object.assign(new Error("guarded refusal"), {
      name: "PmCliError",
      exitCode: 2,
      context: {
        code: "probe_expected",
        details: Object.defineProperty({ ok: 1 }, "lazy", { enumerable: true, get() { getterCalls += 1; return "ran"; } }),
        hint: { nested: true },
      },
    });
    expect((server._testOnly.errorContent(guarded) as { structuredContent: { details: unknown } }).structuredContent.details).toEqual({
      code: "probe_expected",
      hint: { nested: true },
      details_omitted: { reason: "unsupported_value", path: "details.lazy", byte_limit: 4096 },
    });
    expect(getterCalls).toBe(0);
    const amplified = Object.assign(new Error("amplified refusal"), { name: "PmCliError", exitCode: 2, context: { code: "probe_expected", details: { shared } } });
    expect((server._testOnly.errorContent(amplified) as { structuredContent: { details: unknown } }).structuredContent.details).toEqual({
      code: "probe_expected",
      details_omitted: { reason: "byte_limit", byte_limit: 4096 },
    });
    // A revoked-proxy context cannot be recognized, so the generic error envelope is written instead of throwing.
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    expect(server._testOnly.errorContent(Object.assign(new Error("revoked refusal"), { name: "PmCliError", exitCode: 2, context: revoked.proxy }))).toMatchObject({
      isError: true,
      structuredContent: { error: "revoked refusal", code: 1 },
    });
    // An uninspectable context is forwarded as an empty one instead of breaking the response.
    const hostile = Object.assign(new Error("proxy refusal"), {
      name: "PmCliError",
      exitCode: 2,
      context: new Proxy({}, { ownKeys: () => { throw new Error("trap fault"); } }),
    });
    expect(server._testOnly.errorContent(hostile)).toMatchObject({ structuredContent: { code: 2, details: {} } });

    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    server._testOnly.writeError(1, "primitive-write-error");
    expect(writeSpy).toHaveBeenCalled();
    server._testOnly.writeError(2, oversized);
    const written = JSON.parse(String(writeSpy.mock.calls.at(-1)?.[0])) as { error: { code: number; data: Record<string, unknown> } };
    expect(written.error).toMatchObject({ code: 2, data: { code: "probe_expected", details_omitted: { reason: "byte_limit" } } });

    const parseSpy = vi.spyOn(JSON, "parse").mockImplementation(() => {
      throw "bad-json";
    });
    await server.processRpcLine("{ definitely not json");
    parseSpy.mockRestore();

    expect(commandMocks.runClaim).toHaveBeenCalledWith(
      "pm-4b",
      true,
      expect.any(Object),
      expect.objectContaining({ force: true }),
    );
    expect(commandMocks.runCopy).toHaveBeenCalledTimes(2);
    expect(commandMocks.runComments).toHaveBeenCalledTimes(3);
    expect(commandMocks.runComments).toHaveBeenNthCalledWith(
      2,
      "pm-7",
      expect.objectContaining({ add: "new comment", ifAbsent: true }),
      expect.any(Object),
    );
    expect(commandMocks.runComments).toHaveBeenLastCalledWith(
      "pm-7-flat",
      expect.objectContaining({ add: "flat comment", ifAbsent: true }),
      expect.any(Object),
    );
    expect(commandMocks.runNotes).toHaveBeenNthCalledWith(
      1,
      "pm-8",
      expect.objectContaining({ add: "new note", ifAbsent: true }),
      expect.any(Object),
    );
    expect(commandMocks.runNotes).toHaveBeenLastCalledWith(
      "pm-8-flat",
      expect.objectContaining({ add: "flat note", ifAbsent: true }),
      expect.any(Object),
    );
    expect(commandMocks.runLearnings).toHaveBeenNthCalledWith(
      1,
      "pm-9",
      expect.objectContaining({ add: "new learning", ifAbsent: true }),
      expect.any(Object),
    );
    expect(commandMocks.runLearnings).toHaveBeenLastCalledWith(
      "pm-9-flat",
      expect.objectContaining({ add: "flat learning", ifAbsent: true }),
      expect.any(Object),
    );
    expect(commandMocks.runHistoryRepair).toHaveBeenCalledTimes(1);
    expect(commandMocks.runHistoryRepairAll).toHaveBeenCalledTimes(1);
    expect(commandMocks.assertHistoryRepairTarget).toHaveBeenCalledTimes(2);
    expect(commandMocks.runSchemaInferTypes).toHaveBeenCalledTimes(1);
    expect(commandMocks.runPlan).toHaveBeenCalledWith(
      expect.objectContaining({ id: "pm-16a", reorderTo: 4 }),
    );
  });

  it("covers modern MRTR task eligibility, resume, and protocol-failure branches", async () => {
    const commandMocks = buildCommandMocks();
    const server = await importServerWithCommandMocks(
      commandMocks,
      mockEmptyExtensionWorkspace,
    );
    const contextWithTasks = server._testOnly.resolveMcpRequestContext({
      _meta: {
        [PM_MCP_META_KEYS.protocolVersion]: PM_MCP_PROTOCOL_VERSION,
        [PM_MCP_META_KEYS.clientCapabilities]: {
          extensions: { [PM_MCP_TASKS_EXTENSION]: {} },
        },
      },
    });
    const contextWithoutTasks = server._testOnly.resolveMcpRequestContext({
      _meta: {
        [PM_MCP_META_KEYS.protocolVersion]: PM_MCP_PROTOCOL_VERSION,
        [PM_MCP_META_KEYS.clientCapabilities]: {},
      },
    });
    expect(server._testOnly.mcpTaskPrincipal(contextWithTasks)).toBe(
      "anonymous-stdio",
    );
    expect(
      server._testOnly.shouldCreateMcpTask(
        { name: "pm_validate" },
        contextWithoutTasks,
      ),
    ).toBe(false);
    for (const name of ["pm_validate", "pm_health", "pm_graph"]) {
      expect(
        server._testOnly.shouldCreateMcpTask({ name }, contextWithTasks),
      ).toBe(true);
    }
    expect(
      server._testOnly.shouldCreateMcpTask(
        { name: "pm_test", arguments: { subcommand: "run" } },
        contextWithTasks,
      ),
    ).toBe(true);
    expect(
      server._testOnly.shouldCreateMcpTask(
        {
          name: "pm_test",
          arguments: { options: { subcommand: "run" } },
        },
        contextWithTasks,
      ),
    ).toBe(true);
    expect(
      server._testOnly.shouldCreateMcpTask(
        { name: "pm_test", arguments: { subcommand: "list" } },
        contextWithTasks,
      ),
    ).toBe(false);
    expect(
      server._testOnly.shouldCreateMcpTask(
        { name: "pm_run", arguments: { action: "validate" } },
        contextWithTasks,
      ),
    ).toBe(true);
    expect(
      server._testOnly.shouldCreateMcpTask(
        { name: "pm_run", arguments: { action: 7 } },
        contextWithTasks,
      ),
    ).toBe(false);
    expect(
      server._testOnly.shouldCreateMcpTask(undefined, contextWithTasks),
    ).toBe(false);

    const modernParams = (
      capabilities: Record<string, unknown>,
      params: Record<string, unknown>,
    ) => ({
      ...params,
      _meta: {
        [PM_MCP_META_KEYS.protocolVersion]: PM_MCP_PROTOCOL_VERSION,
        [PM_MCP_META_KEYS.clientCapabilities]: capabilities,
        [PM_MCP_META_KEYS.clientInfo]: {
          name: "mrtr-branch-host",
          version: "1.0.0",
        },
      },
    });
    const inputRequest = {
      approval: {
        method: "elicitation/create",
        params: {
          mode: "form",
          message: "Approve validation?",
          requestedSchema: { type: "object" },
        },
      },
    };

    await withTempPmPath(async () => {
      commandMocks.runValidate.mockRejectedValueOnce(
        server._testOnly.createMcpInputRequiredError({
          inputRequests: inputRequest,
          requestState: "sync-state",
        }),
      );
      await expect(
        server.handleRequest({
          jsonrpc: "2.0",
          id: 201,
          method: "tools/call",
          params: modernParams(
            { elicitation: {} },
            { name: "pm_validate", arguments: {} },
          ),
        }),
      ).resolves.toMatchObject({
        resultType: "input_required",
        requestState: "sync-state",
      });

      commandMocks.runValidate
        .mockImplementationOnce(async () => {
          // Exceed the former nominal 500ms attempt budget without changing task semantics.
          await new Promise<void>((resolve) => setTimeout(resolve, 1000));
          throw server._testOnly.createMcpInputRequiredError({
            inputRequests: inputRequest,
            requestState: "task-state",
          });
        })
        .mockResolvedValueOnce({ action: "validate", ok: true, checks: [], projection: { mode: "full" } } as never);
      const taskCapabilities = {
        elicitation: {},
        extensions: { [PM_MCP_TASKS_EXTENSION]: {} },
      };
      const created = await server.handleRequest({
        jsonrpc: "2.0",
        id: 202,
        method: "tools/call",
        params: modernParams(taskCapabilities, {
          name: "pm_validate",
          arguments: {},
        }),
      });
      const taskId = String(created?.taskId);

      let taskReadId = 203;
      const waitForTaskStatus = (expectedTaskId: string, status: string) =>
        vi.waitFor(async () => {
          const result = await server.handleRequest({
            jsonrpc: "2.0",
            id: taskReadId++,
            method: "tasks/get",
            params: modernParams(taskCapabilities, { taskId: expectedTaskId }),
          });
          expect(result).toMatchObject({ status });
          return result;
        }, { timeout: 10_000, interval: 25 });
      await expect(waitForTaskStatus(taskId, "input_required")).resolves.toMatchObject({
        inputRequests: { approval: { method: "elicitation/create" } },
      });
      await server.handleRequest({
        jsonrpc: "2.0",
        id: 304,
        method: "tasks/update",
        params: modernParams(taskCapabilities, {
          taskId,
          inputResponses: { approval: { action: "accept" } },
        }),
      });
      await expect(waitForTaskStatus(taskId, "completed")).resolves.toMatchObject({
        result: { resultType: "complete", structuredContent: { result: { action: "validate", ok: true } } },
      });
      // Durable status can precede the detached executor's final cleanup.
      await new Promise<void>((resolve) => setImmediate(resolve));
      await expect(waitForTaskStatus(taskId, "completed")).resolves.toMatchObject({
        result: { resultType: "complete", structuredContent: { result: { action: "validate", ok: true } } },
      });

      commandMocks.runValidate.mockRejectedValueOnce(
        server._testOnly.createMcpProtocolError(
          "task protocol failure",
          -32602,
        ),
      );
      const failedCreated = await server.handleRequest({
        jsonrpc: "2.0",
        id: 305,
        method: "tools/call",
        params: modernParams(taskCapabilities, {
          name: "pm_validate",
          arguments: {},
        }),
      });
      const failedTaskId = String(failedCreated?.taskId);
      await expect(waitForTaskStatus(failedTaskId, "failed")).resolves.toMatchObject({
        status: "failed",
        error: { code: -32602, message: "task protocol failure" },
      });
    });
  });

  it("settles detached task persistence failures without rejecting", async () => {
    const server = await importServerWithCommandMocks(buildCommandMocks());

    await expect(
      server._testOnly.settleMcpTaskExecution(
        "task-persistence-failure",
        Promise.reject(new Error("durable task store unavailable")),
      ),
    ).resolves.toBeUndefined();
  });

  it("covers extension-dispatch fallback branches", async () => {
    const commandMocks = buildCommandMocks();
    const runActiveCommandHandler = vi.fn(async () => ({
      handled: false,
      warnings: [],
      result: undefined,
    }));
    const server = await importServerWithCommandMocks(commandMocks, () => {
      vi.doMock(EXTENSIONS_MODULE, async () => {
        const actual =
          await vi.importActual<
            typeof import("../../../src/core/extensions/index.js")
          >(EXTENSIONS_MODULE);
        return {
          ...actual,
          loadExtensions: vi.fn(async () => ({ loaded: [] })),
          activateExtensions: vi.fn(async () => ({
            commands: { handlers: [] },
            hooks: { before: [], after: [] },
            parsers: { itemTypes: [] },
            preflight: { checks: [] },
            services: { records: new Map() },
            renderers: { itemSections: [] },
            registrations: {
              commands: [{ action: "custom", command: "pm custom" }],
              flags: [],
            },
          })),
          runActiveCommandHandler,
          deactivateExtensions: vi.fn(async () => undefined),
          setActiveExtensionCommands: vi.fn(),
          setActiveExtensionHooks: vi.fn(),
          setActiveExtensionParsers: vi.fn(),
          setActiveExtensionPreflight: vi.fn(),
          setActiveExtensionServices: vi.fn(),
          setActiveExtensionRenderers: vi.fn(),
          setActiveExtensionRegistrations: vi.fn(),
        };
      });
    });

    await withTempPmPath(async (context) => {
      await expect(
        server._testOnly.runAction({
          action: "custom",
          path: context.pmPath,
          options: {},
        }),
      ).rejects.toMatchObject({
        exitCode: EXIT_CODE.USAGE,
        message: expect.stringMatching(/Unsupported native pm action: custom/),
      });
      expect(runActiveCommandHandler).toHaveBeenCalledTimes(1);
    });
  });

  it("covers activation-failure cleanup branch and schema-key fallback", async () => {
    const commandMocks = buildCommandMocks();
    const server = await importServerWithCommandMocks(commandMocks, () => {
      vi.doMock(EXTENSIONS_MODULE, async () => {
        const actual =
          await vi.importActual<
            typeof import("../../../src/core/extensions/index.js")
          >(EXTENSIONS_MODULE);
        return {
          ...actual,
          loadExtensions: vi.fn(async () => ({ loaded: [] })),
          // Activation fails with an Error (its stack is logged), a bare value, an Error whose
          // stack getter throws, and an Error whose message is not a string: only primitives log.
          activateExtensions: vi.fn()
            .mockRejectedValueOnce(new Error("activation failed"))
            .mockRejectedValueOnce("bare activation failure")
            .mockRejectedValueOnce(Object.defineProperty(new Error("hostile"), "stack", {
              get: () => {
                throw new Error("stack getter");
              },
            }))
            .mockRejectedValue(Object.defineProperties(new Error("opaque"), {
              stack: { value: undefined },
              message: { get: () => ({ details: { producer: "owned" } }) },
            })),
          deactivateExtensions: vi.fn(async () => undefined),
        };
      });
      vi.doMock(TOOLS_MODULE, async () => {
        const actual =
          await vi.importActual<
            typeof import("../../../src/mcp/tool-definitions.js")
          >(TOOLS_MODULE);
        return {
          ...actual,
          TOOLS: [
            ...actual.TOOLS,
            {
              name: "pm_test_no_properties",
              description: "Test tool missing properties for coverage",
              inputSchema: { type: "object" },
            },
          ],
        };
      });
    });

    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      await withTempPmPath(async (context) => {
        // CLI parity (pm-zumn): a load/activate failure must never break a built-in
        // action — it falls back to running with no active extensions.
        const stats = await server._testOnly.runAction({
          action: "stats",
          path: context.pmPath,
          options: {},
        });
        expect(stats).toEqual({ action: "stats" });
        // A dynamic extension action, by contrast, cannot resolve once activation failed.
        await expect(
          server._testOnly.runAction({
            action: "custom",
            path: context.pmPath,
            options: {},
          }),
        ).rejects.toMatchObject({
          exitCode: EXIT_CODE.USAGE,
          message: expect.stringMatching(
            /Unsupported native pm action: custom/,
          ),
        });
      });
      // The swallowed activation failure is surfaced on stderr for diagnosability: an
      // Error as its stack (a primitive string that still names the failing frame).
      expect(errorSpy).toHaveBeenCalledWith(
        "[pm-sdk] extension activation failed; continuing without active extensions:",
        expect.stringMatching(/^Error: activation failed\n\s+at /u),
      );
      // A hostile stack getter and a non-string message still leave the fallback running.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await withTempPmPath(async (context) => {
          expect(await server._testOnly.runAction({ action: "stats", path: context.pmPath, options: {} })).toEqual({ action: "stats" });
        });
      }
      const activationLogs = errorSpy.mock.calls.filter(
        ([label]) => label === "[pm-sdk] extension activation failed; continuing without active extensions:",
      );
      expect(activationLogs.map(([, description]) => typeof description)).toEqual(["string", "string", "string", "string"]);
      expect(activationLogs.slice(1).map(([, description]) => description)).toEqual(["Unknown failure", "Unknown failure", "Unknown failure"]);
    } finally {
      errorSpy.mockRestore();
    }
    const warnings = server._testOnly.detectUnexpectedTopLevelKeys(
      "pm_test_no_properties",
      { typo: "value" },
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("declared arguments are:");
  });

  it("clears partial active registries before running the activation-failure fallback", async () => {
    const setActiveExtensionHooks = vi.fn();
    let setCommandCalls = 0;
    const setActiveExtensionCommands = vi.fn(() => {
      setCommandCalls += 1;
      if (setCommandCalls === 1) {
        throw new Error("command registry publish failed");
      }
    });
    const setActiveExtensionParsers = vi.fn();
    const setActiveExtensionPreflight = vi.fn();
    const setActiveExtensionServices = vi.fn();
    const setActiveExtensionRenderers = vi.fn();
    const setActiveExtensionRegistrations = vi.fn();
    const deactivateExtensions = vi.fn(async () => undefined);
    const commandMocks = {
      ...buildCommandMocks(),
      runStats: vi.fn(async () => {
        expect(setActiveExtensionHooks).toHaveBeenLastCalledWith(
          createEmptyExtensionHookRegistry(),
        );
        expect(setActiveExtensionCommands).toHaveBeenLastCalledWith(
          createEmptyExtensionCommandRegistry(),
        );
        expect(setActiveExtensionParsers).toHaveBeenLastCalledWith(
          createEmptyExtensionParserRegistry(),
        );
        expect(setActiveExtensionPreflight).toHaveBeenLastCalledWith(
          createEmptyExtensionPreflightRegistry(),
        );
        expect(setActiveExtensionServices).toHaveBeenLastCalledWith(
          createEmptyExtensionServiceRegistry(),
        );
        expect(setActiveExtensionRenderers).toHaveBeenLastCalledWith(
          createEmptyExtensionRendererRegistry(),
        );
        expect(setActiveExtensionRegistrations).toHaveBeenLastCalledWith(
          createEmptyExtensionRegistrationRegistry(),
        );
        return { action: "stats" };
      }),
    };
    const server = await importServerWithCommandMocks(commandMocks, () => {
      vi.doMock(EXTENSIONS_MODULE, async () => {
        const actual =
          await vi.importActual<
            typeof import("../../../src/core/extensions/index.js")
          >(EXTENSIONS_MODULE);
        return {
          ...actual,
          loadExtensions: vi.fn(async () => ({ loaded: [] })),
          activateExtensions: vi.fn(async () => ({
            hooks: createEmptyExtensionHookRegistry(),
            commands: createEmptyExtensionCommandRegistry(),
            parsers: createEmptyExtensionParserRegistry(),
            preflight: createEmptyExtensionPreflightRegistry(),
            services: createEmptyExtensionServiceRegistry(),
            renderers: createEmptyExtensionRendererRegistry(),
            registrations: createEmptyExtensionRegistrationRegistry(),
          })),
          deactivateExtensions,
          setActiveExtensionHooks,
          setActiveExtensionCommands,
          setActiveExtensionParsers,
          setActiveExtensionPreflight,
          setActiveExtensionServices,
          setActiveExtensionRenderers,
          setActiveExtensionRegistrations,
        };
      });
    });

    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      await withTempPmPath(async (context) => {
        await expect(
          server._testOnly.runAction({
            action: "stats",
            path: context.pmPath,
            options: {},
          }),
        ).resolves.toEqual({
          action: "stats",
        });
      });
      expect(commandMocks.runStats).toHaveBeenCalledTimes(1);
      expect(setCommandCalls).toBe(3);
      expect(deactivateExtensions).toHaveBeenCalledTimes(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("skips extension activation for the no-extensions flag and missing-workspace paths (pm-zumn)", async () => {
    const commandMocks = buildCommandMocks();
    const server = await importServerWithCommandMocks(commandMocks);
    const runAction = server._testOnly.runAction;

    // --no-extensions short-circuit: built-in actions still run; dynamic actions
    // cannot resolve because nothing was activated.
    await runAction({
      action: "get",
      noExtensions: true,
      options: { id: "pm-1" },
    });
    await expect(
      runAction({ action: "custom", noExtensions: true, options: {} }),
    ).rejects.toMatchObject({
      exitCode: EXIT_CODE.USAGE,
      message: expect.stringMatching(/Unsupported native pm action: custom/),
    });

    // Missing-workspace path: with no settings file the activation cycle is skipped
    // entirely, so a built-in action runs and a dynamic action is unsupported.
    const emptyDir = await mkdtemp(path.join(tmpdir(), "pm-mcp-no-ws-"));
    try {
      await runAction({
        action: "get",
        path: emptyDir,
        options: { id: "pm-2" },
      });
      await expect(
        runAction({ action: "custom", path: emptyDir, options: {} }),
      ).rejects.toMatchObject({
        exitCode: EXIT_CODE.USAGE,
        message: expect.stringMatching(/Unsupported native pm action: custom/),
      });
    } finally {
      await rm(emptyDir, { recursive: true, force: true });
    }
    expect(commandMocks.runGet).toHaveBeenCalledTimes(2);
  });
});
