import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Command } from "commander";
import { describe, expect, it, vi } from "vitest";
import {
  collectMandatoryMigrationBlockers,
  decideWriteGate,
  enforceItemFormatWriteGateAndPreflightMigration,
  enforceMandatoryMigrationWriteGate,
  resolveMigrationId,
  resolveNormalizedMigrationStatus,
} from "../../../src/cli/migration-gates.js";
import {
  _testOnly,
  applyActiveCommandResultService,
  applyDefaultOutputFormat,
  buildBackgroundTestAllCommandArgs,
  buildBackgroundTestCommandArgs,
  collect,
  extractUpdateManyMutationOptionSource,
  getCommandPath,
  getGlobalOptions,
  invalidateSearchCachesForMutation,
  normalizeActivityOptions,
  normalizeAggregateOptions,
  normalizeContextOptions,
  normalizeCreateOptions,
  normalizeListOptions,
  normalizeNextOptions,
  normalizeSearchOptions,
  normalizeSearchKeywordsInput,
  normalizeUpdateOptions,
  printActivityJsonStream,
  printListJsonStream,
  resolveActivityStreamMode,
  clearResolvedGlobalOptions,
  setResolvedGlobalOptions,
  syncCommanderActionOptions,
} from "../../../src/cli/registration-helpers.js";
import { setActiveExtensionServices } from "../../../src/core/extensions/index.js";
import {
  readSettings,
  writeSettings,
} from "../../../src/core/store/settings.js";
import { EXIT_CODE } from "../../../src/core/shared/constants.js";
import { PmCliError } from "../../../src/core/shared/errors.js";

describe("registration helpers", () => {
  it("labels changed overrides as cli while retaining unchanged defaults", () => {
    const command = new Command()
      .option("--stdin-json [value]", "Read input", "-")
      .option("--label <value>")
      .option("--safe", "Default flag", false)
      .parse([], { from: "user" });
    command.setOptionValueWithSource("label", "environment value", "env");
    syncCommanderActionOptions(command, { stdinJson: "{}", label: "override value", safe: false });
    expect(command.getOptionValueSource("stdinJson")).toBe("cli");
    expect(command.getOptionValueSource("label")).toBe("cli");
    expect(command.getOptionValueSource("safe")).toBe("default");
    expect(command.opts()).toMatchObject({ stdinJson: "{}", label: "override value", safe: false });
  });

  it("preserves option origins while synchronizing normalized parser values", () => {
    const command = new Command()
      .option("--stdin-json", "Read stdin", true)
      .option("--label <value>")
      .parse(["--label", "raw"], { from: "user" });
    syncCommanderActionOptions(command, { stdinJson: true, label: "normalized", loose: "parsed" });
    expect(command.getOptionValueSource("stdinJson")).toBe("default");
    expect(command.opts()).toMatchObject({ stdinJson: true, label: "normalized", loose: "parsed" });
    expect(command.getOptionValueSource("label")).toBe("cli");
    expect(command.getOptionValueSource("loose")).toBe("cli");
  });

  it("uses an active package command-result override when handled", async () => {
    setActiveExtensionServices({
      overrides: [
        {
          layer: "project",
          name: "result-decorator",
          service: "command_result",
          run: () => ({ decorated: true }),
        },
      ],
    });
    try {
      await expect(
        applyActiveCommandResultService(
          "update",
          [],
          {},
          {},
          { original: true },
        ),
      ).resolves.toEqual({ decorated: true });
    } finally {
      setActiveExtensionServices(null);
    }
  });

  it("falls back to opts() for command-like objects without optsWithGlobals", () => {
    const command = {
      opts: () => ({ json: true, quiet: true, path: ".pm" }),
    } as unknown as Command;

    expect(getGlobalOptions(command)).toEqual({
      json: true,
      quiet: true,
      noChangedFields: false,
      path: ".pm",
      noExtensions: false,
      noPager: false,
      profile: false,
      idOnly: false,
    });
  });

  it("reads globals through optsWithGlobals and defaults a non-command input to empty options", () => {
    const command = {
      optsWithGlobals: () => ({
        pmPath: "/explicit/pm",
        changedFields: false,
        idOnly: true,
        extensions: false,
        noPager: true,
        profile: true,
        fullChangedFields: true,
        tokenAccounting: true,
        outputInclude: "id,title",
        outputLimit: "5",
        outputBudget: "800",
        outputFormat: "toon",
        outputSession: '{"version":1}',
        outputRowContract: true,
      }),
    } as unknown as Command;
    expect(getGlobalOptions(command)).toEqual({
      json: undefined,
      quiet: false,
      noChangedFields: true,
      idOnly: true,
      path: "/explicit/pm",
      noExtensions: true,
      noPager: true,
      profile: true,
      fullChangedFields: true,
      tokenAccounting: true,
      outputInclude: "id,title",
      outputLimit: "5",
      outputBudget: "800",
      outputFormat: "toon",
      outputSession: '{"version":1}',
      outputRowContract: true,
    });

    // A primitive (non-object) command yields an empty options reader so every option resolves to its default.
    expect(getGlobalOptions("not-a-command" as unknown as Command)).toEqual({
      json: undefined,
      quiet: false,
      noChangedFields: false,
      idOnly: false,
      path: undefined,
      noExtensions: false,
      noPager: false,
      profile: false,
    });
  });

  it("builds a space-joined command path from the commander parent chain", () => {
    const program = new Command("pm");
    const parent = program.command("schema");
    const child = parent.command("add-type");
    expect(getCommandPath(child)).toBe("schema add-type");
    expect(getGlobalOptions(child)).toMatchObject({
      command: "schema add-type",
    });
    // A root command with no parent yields an empty path.
    expect(getCommandPath(program)).toBe("");
  });

  it("prefers explicit resolved globals over command option fallbacks", () => {
    const command = new Command("demo");
    setResolvedGlobalOptions(command, {
      json: true,
      quiet: true,
      path: ".agents/pm",
      noExtensions: true,
      noPager: true,
      profile: true,
    });

    expect(getGlobalOptions(command)).toEqual({
      json: true,
      quiet: true,
      path: ".agents/pm",
      noExtensions: true,
      noPager: true,
      profile: true,
    });

    clearResolvedGlobalOptions(command);
    expect(getGlobalOptions(command)).toMatchObject({
      json: undefined,
      quiet: false,
      path: undefined,
    });
  });

  it("builds background test command arguments from valid option values only", () => {
    expect(
      buildBackgroundTestCommandArgs("pm-123", {
        add: ["pnpm test", "", 42],
        addJson: ['{"command":"pnpm typecheck"}'],
        remove: ["old"],
        removeIndex: [2, " 3 "],
        match: " unit ",
        onlyIndex: 2,
        onlyLast: true,
        measure: ["coverage=100,unit=percent"],
        metricBelow: "coverage=100",
        metricDiff: "coverage",
        timeout: "120",
        envSet: ["A=1"],
        envClear: ["OLD"],
        sharedHostSafe: true,
        pmContext: "pm-w13j",
        overrideLinkedPmContext: true,
        workspaceContext: "snapshot",
        overrideLinkedWorkspaceContext: true,
        allowUntrustedLinkedTests: true,
        failOnContextMismatch: true,
        failOnSkipped: true,
        failOnEmptyTestRun: true,
        requireAssertionsForPm: true,
        checkContext: true,
        autoPmContext: true,
        author: "agent",
        message: "coverage",
        force: true,
      }),
    ).toEqual([
      "test",
      "pm-123",
      "--run",
      "--json",
      "--progress",
      "--add",
      "pnpm test",
      "--add-json",
      '{"command":"pnpm typecheck"}',
      "--remove",
      "old",
      "--remove-index",
      "2",
      "--remove-index",
      "3",
      "--match",
      "unit",
      "--only-index",
      "2",
      "--only-last",
      "--measure",
      "coverage=100,unit=percent",
      "--metric-below",
      "coverage=100",
      "--metric-diff",
      "coverage",
      "--timeout",
      "120",
      "--env-set",
      "A=1",
      "--env-clear",
      "OLD",
      "--shared-host-safe",
      "--pm-context",
      "pm-w13j",
      "--override-linked-pm-context",
      "--workspace-context",
      "snapshot",
      "--override-linked-workspace-context",
      "--allow-untrusted-linked-tests",
      "--fail-on-context-mismatch",
      "--fail-on-skipped",
      "--fail-on-empty-test-run",
      "--require-assertions-for-pm",
      "--check-context",
      "--auto-pm-context",
      "--author",
      "agent",
      "--message",
      "coverage",
      "--force",
    ]);
  });

  it("builds background test-all command arguments without item-only controls", () => {
    expect(
      buildBackgroundTestAllCommandArgs({
        status: "open",
        limit: "5",
        offset: "1",
        timeout: "30",
        envSet: ["A=1"],
        envClear: ["B"],
        sharedHostSafe: true,
        pmContext: "pm-w13j",
        overrideLinkedPmContext: true,
        workspaceContext: "snapshot",
        overrideLinkedWorkspaceContext: true,
        allowUntrustedLinkedTests: true,
        failOnContextMismatch: true,
        failOnSkipped: true,
        failOnEmptyTestRun: true,
        requireAssertionsForPm: true,
        checkContext: true,
        autoPmContext: true,
        author: "agent",
      }),
    ).toEqual([
      "test-all",
      "--json",
      "--progress",
      "--status",
      "open",
      "--limit",
      "5",
      "--offset",
      "1",
      "--timeout",
      "30",
      "--env-set",
      "A=1",
      "--env-clear",
      "B",
      "--shared-host-safe",
      "--pm-context",
      "pm-w13j",
      "--override-linked-pm-context",
      "--workspace-context",
      "snapshot",
      "--override-linked-workspace-context",
      "--allow-untrusted-linked-tests",
      "--fail-on-context-mismatch",
      "--fail-on-skipped",
      "--fail-on-empty-test-run",
      "--require-assertions-for-pm",
      "--check-context",
      "--auto-pm-context",
      "--author",
      "agent",
    ]);
  });

  it("collects repeatable option values in-place for Commander callbacks", () => {
    const existing = ["first"];
    expect(collect("second", existing)).toBe(existing);
    expect(existing).toEqual(["first", "second"]);
    expect(collect("only", undefined)).toEqual(["only"]);
  });

  it("normalizes create and update options from camel and underscore aliases", () => {
    expect(() => normalizeCreateOptions({ title: "Missing type" })).toThrow(
      PmCliError,
    );
    try {
      normalizeCreateOptions({ title: "Missing type" });
    } catch (error) {
      expect(error).toMatchObject({ exitCode: EXIT_CODE.USAGE });
    }

    const create = normalizeCreateOptions(
      {
        title: "Title",
        description: "Description",
        type: "Task",
        acceptanceCriteria: "one criterion",
        acceptance_criteria: ["second criterion"],
        ac: ["third criterion"],
        addTags: ["coverage"],
        closeReason: "Delivered upstream",
        completedAt: "2025-12-31T23:59:00.000Z",
        regression: true,
        allowMissingParent: true,
        clearDocs: true,
        customRuntimeField: "kept",
      },
      { requireType: false },
    );
    expect(create).toMatchObject({
      title: "Title",
      description: "Description",
      type: "Task",
      acceptanceCriteria: "one criterion; second criterion; third criterion",
      addTags: ["coverage"],
      closeReason: "Delivered upstream",
      completedAt: "2025-12-31T23:59:00.000Z",
      regression: "true",
      allowMissingParent: true,
      clearDocs: true,
      customRuntimeField: "kept",
    });
    expect(
      normalizeCreateOptions(
        { type: "Task", allow_missing_parent: true },
        { requireType: false },
      ).allowMissingParent,
    ).toBe(true);

    const update = normalizeUpdateOptions({
      acceptanceCriteria: ["first"],
      acceptance_criteria: undefined,
      ac: ["second"],
      addTags: ["tests"],
      regression: true,
      depRemove: ["pm-old"],
      ownershipMetadataBypass: true,
      ownershipDependencyBypass: true,
      replaceTests: true,
      clearEvents: true,
      extra: "kept",
    });
    expect(update).toMatchObject({
      addTags: ["tests"],
      regression: "true",
      acceptanceCriteria: "first; second",
      depRemove: ["pm-old"],
      ownershipMetadataBypass: true,
      ownershipDependencyBypass: true,
      replaceTests: true,
      clearEvents: true,
      extra: "kept",
    });
    expect(
      normalizeUpdateOptions({ acceptanceCriteria: ["valid", 1] })
        .acceptanceCriteria,
    ).toBeUndefined();
    const sharedAliases = ["second", "first"];
    expect(
      normalizeUpdateOptions({
        acceptanceCriteria: sharedAliases,
        ac: sharedAliases,
      }).acceptanceCriteria,
    ).toBe("second; first");

    expect(
      normalizeCreateOptions({
        type: "Task",
        file: ["canonical-create-file"],
        linkedFile: ["alias-create-file"],
        test: ["canonical-create-test"],
        linkedTest: ["alias-create-test"],
      }),
    ).toMatchObject({
      file: ["canonical-create-file", "alias-create-file"],
      test: ["canonical-create-test", "alias-create-test"],
    });
    expect(
      normalizeUpdateOptions({
        file: ["canonical-update-file"],
        linkedFile: ["alias-update-file"],
        test: ["canonical-update-test"],
        linkedTest: ["alias-update-test"],
      }),
    ).toMatchObject({
      file: ["canonical-update-file", "alias-update-file"],
      test: ["canonical-update-test", "alias-update-test"],
    });
  });

  it("skips unsafe prototype keys while preserving unknown extension options", () => {
    const options: Record<string, unknown> = {
      title: "Title",
      type: "Task",
      customRuntimeField: "kept",
      constructor: "blocked",
      prototype: "blocked",
    };
    Object.defineProperty(options, "__proto__", {
      enumerable: true,
      value: "blocked",
    });

    const normalized = normalizeCreateOptions(options, { requireType: false });

    expect(normalized).toMatchObject({
      title: "Title",
      type: "Task",
      customRuntimeField: "kept",
    });
    expect(Object.hasOwn(normalized, "__proto__")).toBe(false);
    expect(Object.hasOwn(normalized, "constructor")).toBe(false);
    expect(Object.hasOwn(normalized, "prototype")).toBe(false);
  });

  it("emits profiled search refresh warnings for mutation invalidation", async () => {
    const cacheModule = await import("../../../src/core/search/cache.js");
    const backgroundRefreshModule =
      await import("../../../src/core/search/background-refresh.js");
    const refreshSpy = vi
      .spyOn(cacheModule, "refreshSearchArtifactsForMutation")
      .mockResolvedValueOnce({ warnings: ["refresh_warning"] } as never);
    const foregroundSpy = vi
      .spyOn(backgroundRefreshModule, "shouldRunSearchRefreshInForeground")
      .mockReturnValueOnce(false);
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    try {
      await invalidateSearchCachesForMutation(
        { profile: true, path: undefined } as never,
        { id: "pm-123" },
      );
      expect(
        stderrSpy.mock.calls.map((call) => String(call[0])).join(""),
      ).toContain("profile:search_refresh_warnings=");
    } finally {
      stderrSpy.mockRestore();
      foregroundSpy.mockRestore();
      refreshSpy.mockRestore();
    }
  });

  it("skips optional value flags whose trimmed value is empty", () => {
    // A whitespace-only --match value trims to empty, so the flag is dropped.
    expect(buildBackgroundTestCommandArgs("pm-1", { match: "   " })).toEqual([
      "test",
      "pm-1",
      "--run",
      "--json",
      "--progress",
    ]);
  });

  it("leaves create and update clear/boolean flags undefined when absent", () => {
    const create = normalizeCreateOptions({ type: "Task" });
    expect(create).toMatchObject({
      allowMissingParent: false,
      clearDeps: undefined,
      clearComments: undefined,
      clearNotes: undefined,
      clearLearnings: undefined,
      clearFiles: undefined,
      clearTests: undefined,
      clearDocs: undefined,
      clearReminders: undefined,
      clearEvents: undefined,
      clearTypeOptions: undefined,
    });

    const update = normalizeUpdateOptions({});
    expect(update).toMatchObject({
      force: false,
      ownershipMetadataBypass: undefined,
      ownershipDependencyBypass: undefined,
      replaceDeps: undefined,
      replaceTests: undefined,
      clearDeps: undefined,
      clearEvents: undefined,
      clearTypeOptions: undefined,
    });
  });

  it("leaves list and aggregate boolean filters undefined when their flags are absent", () => {
    const list = normalizeListOptions({});
    expect(list).toMatchObject({
      includeBody: undefined,
      compact: undefined,
      brief: undefined,
      full: undefined,
      tree: undefined,
      noTruncate: undefined,
      filterAcMissing: undefined,
      filterEstimatesMissing: undefined,
      filterResolutionMissing: undefined,
      filterMetadataMissing: undefined,
    });

    const aggregate = normalizeAggregateOptions({});
    expect(aggregate).toMatchObject({
      groupBy: undefined,
      count: undefined,
      completion: undefined,
      sum: undefined,
      avg: undefined,
      includeUnparented: false,
      status: undefined,
    });
  });

  it("sets every create and update clear/boolean flag when all are enabled", () => {
    const create = normalizeCreateOptions({
      type: "Task",
      allowMissingParent: true,
      clearDeps: true,
      clearComments: true,
      clearNotes: true,
      clearLearnings: true,
      clearFiles: true,
      clearTests: true,
      clearDocs: true,
      clearReminders: true,
      clearEvents: true,
      clearTypeOptions: true,
    });
    expect(create).toMatchObject({
      allowMissingParent: true,
      clearDeps: true,
      clearComments: true,
      clearNotes: true,
      clearLearnings: true,
      clearFiles: true,
      clearTests: true,
      clearDocs: true,
      clearReminders: true,
      clearEvents: true,
      clearTypeOptions: true,
    });

    const update = normalizeUpdateOptions({
      force: true,
      ownershipMetadataBypass: true,
      ownershipDependencyBypass: true,
      replaceDeps: true,
      replaceTests: true,
      clearDeps: true,
      clearComments: true,
      clearNotes: true,
      clearLearnings: true,
      clearFiles: true,
      clearTests: true,
      clearDocs: true,
      clearReminders: true,
      clearEvents: true,
      clearTypeOptions: true,
    });
    expect(update).toMatchObject({
      force: true,
      ownershipMetadataBypass: true,
      ownershipDependencyBypass: true,
      replaceDeps: true,
      clearDeps: true,
      clearTypeOptions: true,
    });
  });

  it("sets every list/aggregate boolean filter when its flag is enabled", () => {
    const list = normalizeListOptions({
      brief: true,
      full: true,
      filterAcMissing: true,
      filterEstimateMissing: true,
      filterResolutionMissing: true,
      filterMetadataMissing: true,
    });
    expect(list).toMatchObject({
      brief: true,
      full: true,
      filterAcMissing: true,
      filterEstimatesMissing: true,
      filterResolutionMissing: true,
      filterMetadataMissing: true,
    });

    const aggregate = normalizeAggregateOptions({
      includeUnparented: true,
      status: "open",
    });
    expect(aggregate).toMatchObject({
      includeUnparented: true,
      status: "open",
    });
  });

  it("sets every search boolean filter when its flag is enabled", () => {
    const normalized = normalizeSearchOptions({
      count: true,
      includeLinked: true,
      titleExact: true,
      phraseExact: true,
      highlight: true,
    });
    expect(normalized).toMatchObject({
      count: true,
      includeLinked: true,
      titleExact: true,
      phraseExact: true,
      highlight: true,
    });

    // String-valued minScore/semanticWeight flow through readSearchStringOrNumber's string branch.
    const stringScores = normalizeSearchOptions({
      minScore: "0.5",
      semanticWeight: "0.3",
    });
    expect(stringScores).toMatchObject({
      minScore: "0.5",
      semanticWeight: "0.3",
    });
  });

  it("sets every content-field and governance-missing filter when its flag triggers the true branch (list)", () => {
    // Presence flags are plain booleans; absence flags use commander negation
    // (e.g. --no-notes -> notes=false) except --empty-body which is its own dest.
    const list = normalizeListOptions({
      filterReviewerMissing: true,
      filterRiskMissing: true,
      filterConfidenceMissing: true,
      filterSprintMissing: true,
      filterReleaseMissing: true,
      hasNotes: true,
      hasLearnings: true,
      hasFiles: true,
      hasDocs: true,
      hasTests: true,
      hasComments: true,
      hasDeps: true,
      hasBody: true,
      hasLinkedCommand: true,
      notes: false,
      learnings: false,
      filterFilesMissing: true,
      filterDocsMissing: true,
      files: false,
      docs: false,
      tests: false,
      comments: false,
      deps: false,
      emptyBody: true,
      linkedCommand: false,
    });
    expect(list).toMatchObject({
      filterReviewerMissing: true,
      filterRiskMissing: true,
      filterConfidenceMissing: true,
      filterSprintMissing: true,
      filterReleaseMissing: true,
      hasNotes: true,
      hasLearnings: true,
      hasFiles: true,
      hasDocs: true,
      hasTests: true,
      hasComments: true,
      hasDeps: true,
      hasBody: true,
      hasLinkedCommand: true,
      noNotes: true,
      noLearnings: true,
      noFiles: true,
      filterFilesMissing: true,
      noDocs: true,
      filterDocsMissing: true,
      noTests: true,
      noComments: true,
      noDeps: true,
      emptyBody: true,
      noLinkedCommand: true,
    });
  });

  it("maps list docs/files missing aliases to the existing absence filters", () => {
    expect(
      normalizeListOptions({
        filterFilesMissing: true,
        filterDocsMissing: true,
      }),
    ).toMatchObject({
      noFiles: true,
      filterFilesMissing: true,
      noDocs: true,
      filterDocsMissing: true,
    });
  });

  it("leaves every content-field and governance-missing filter undefined when no flag is set (list)", () => {
    const list = normalizeListOptions({});
    for (const key of [
      "filterReviewerMissing",
      "filterRiskMissing",
      "filterConfidenceMissing",
      "filterSprintMissing",
      "filterReleaseMissing",
      "hasNotes",
      "hasLearnings",
      "hasFiles",
      "hasDocs",
      "hasTests",
      "hasComments",
      "hasDeps",
      "hasBody",
      "hasLinkedCommand",
      "noNotes",
      "noLearnings",
      "noFiles",
      "filterFilesMissing",
      "noDocs",
      "filterDocsMissing",
      "noTests",
      "noComments",
      "noDeps",
      "emptyBody",
      "noLinkedCommand",
    ] as const) {
      expect((list as Record<string, unknown>)[key], key).toBeUndefined();
    }
  });

  it("sets every content-field and governance-missing filter when its flag triggers the true branch (search)", () => {
    const search = normalizeSearchOptions({
      filterReviewerMissing: true,
      filterRiskMissing: true,
      filterConfidenceMissing: true,
      filterSprintMissing: true,
      filterReleaseMissing: true,
      hasNotes: true,
      hasLearnings: true,
      hasFiles: true,
      hasDocs: true,
      hasTests: true,
      hasComments: true,
      hasDeps: true,
      hasBody: true,
      hasLinkedCommand: true,
      notes: false,
      learnings: false,
      filterFilesMissing: true,
      filterDocsMissing: true,
      files: false,
      docs: false,
      tests: false,
      comments: false,
      deps: false,
      emptyBody: true,
      linkedCommand: false,
    });
    expect(search).toMatchObject({
      filterReviewerMissing: true,
      filterRiskMissing: true,
      filterConfidenceMissing: true,
      filterSprintMissing: true,
      filterReleaseMissing: true,
      hasNotes: true,
      hasLearnings: true,
      hasFiles: true,
      hasDocs: true,
      hasTests: true,
      hasComments: true,
      hasDeps: true,
      hasBody: true,
      hasLinkedCommand: true,
      noNotes: true,
      noLearnings: true,
      noFiles: true,
      filterFilesMissing: true,
      noDocs: true,
      filterDocsMissing: true,
      noTests: true,
      noComments: true,
      noDeps: true,
      emptyBody: true,
      noLinkedCommand: true,
    });
  });

  it("maps search docs/files missing aliases to the existing absence filters", () => {
    expect(
      normalizeSearchOptions({
        filterFilesMissing: true,
        filterDocsMissing: true,
      }),
    ).toMatchObject({
      noFiles: true,
      filterFilesMissing: true,
      noDocs: true,
      filterDocsMissing: true,
    });
  });

  it("leaves every content-field and governance-missing filter undefined when no flag is set (search)", () => {
    const search = normalizeSearchOptions({});
    for (const key of [
      "filterReviewerMissing",
      "filterRiskMissing",
      "filterConfidenceMissing",
      "filterSprintMissing",
      "filterReleaseMissing",
      "hasNotes",
      "hasLearnings",
      "hasFiles",
      "hasDocs",
      "hasTests",
      "hasComments",
      "hasDeps",
      "hasBody",
      "hasLinkedCommand",
      "noNotes",
      "noLearnings",
      "noFiles",
      "filterFilesMissing",
      "noDocs",
      "filterDocsMissing",
      "noTests",
      "noComments",
      "noDeps",
      "emptyBody",
      "noLinkedCommand",
    ] as const) {
      expect((search as Record<string, unknown>)[key], key).toBeUndefined();
    }
  });

  it("resolves activity digest, raw, full, and provenance modes", () => {
    expect(normalizeActivityOptions({ full: true })).toMatchObject({
      compact: false,
      raw: true,
    });
    expect(normalizeActivityOptions({ raw: true })).toMatchObject({
      compact: true,
      raw: true,
    });
    expect(normalizeActivityOptions({ raw: true, full: true })).toMatchObject({
      compact: false,
      raw: true,
    });
    expect(
      normalizeActivityOptions({ compact: false }).compact,
    ).toBeUndefined();
    expect(normalizeActivityOptions({}).compact).toBeUndefined();
    expect(
      normalizeActivityOptions({
        provenance: true,
        provenanceSummary: true,
        harness: ["codex"],
        agentInstance: ["instance-a"],
        provenanceFilter: ["model=gpt-5.6-sol"],
      }),
    ).toMatchObject({
      compact: false,
      provenance: true,
      provenanceSummary: true,
      harness: ["codex"],
      agentInstance: ["instance-a"],
      provenanceFilter: ["model=gpt-5.6-sol"],
    });
  });

  it("separates update-many mutation options from selector controls", () => {
    expect(
      extractUpdateManyMutationOptionSource({
        ids: "pm-1,pm-2",
        filterStatus: "open",
        filterAssignee_filter: "alice",
        dryRun: true,
        rollback: true,
        message: "done",
        status: "closed",
      }),
    ).toEqual({
      message: "done",
      status: "closed",
    });
  });

  it("removes every update-many selector and execution control from mutation input", () => {
    const controlOptions = {
      filterStatus: "open",
      filterType: "Task",
      filterTag: "sdk",
      filterPriority: "1",
      filterDeadlineBefore: "2026-09-01",
      filterDeadlineAfter: "2026-08-01",
      filterUpdatedAfter: "2026-08-01",
      filterUpdatedBefore: "2026-09-01",
      filterCreatedAfter: "2026-08-01",
      filterCreatedBefore: "2026-09-01",
      filterAssignee: "agent",
      filterAssigneeFilter: "agent",
      filterAssignee_filter: "agent",
      filterParent: "pm-parent",
      filterSprint: "sprint",
      filterRelease: "release",
      filterAcMissing: true,
      filterEstimatesMissing: true,
      filterEstimateMissing: true,
      filterResolutionMissing: true,
      filterMetadataMissing: true,
      filterReviewerMissing: true,
      filterRiskMissing: true,
      filterConfidenceMissing: true,
      filterSprintMissing: true,
      filterReleaseMissing: true,
      filterHasNotes: true,
      filterNoNotes: true,
      filterHasLearnings: true,
      filterNoLearnings: true,
      filterHasFiles: true,
      filterNoFiles: true,
      filterHasDocs: true,
      filterNoDocs: true,
      filterHasTests: true,
      filterNoTests: true,
      filterHasComments: true,
      filterNoComments: true,
      filterHasDeps: true,
      filterNoDeps: true,
      filterHasBody: true,
      filterEmptyBody: true,
      filterHasLinkedCommand: true,
      filterNoLinkedCommand: true,
      ids: "pm-1",
      limit: "2",
      offset: "1",
      dryRun: true,
      rollback: true,
      checkpoint: "checkpoint.json",
      status: "closed",
    };
    expect(extractUpdateManyMutationOptionSource(controlOptions)).toEqual({
      status: "closed",
    });
  });

  it("normalizes list and aggregate filters with numeric list fallbacks", () => {
    expect(
      normalizeListOptions({
        status: "open",
        ids: "pm-1",
        priority: 1,
        includeBody: true,
        compact: true,
        tree: true,
        treeDepth: 2,
        custom: "kept",
      }),
    ).toMatchObject({
      status: "open",
      ids: "pm-1",
      priority: "1",
      includeBody: true,
      compact: true,
      tree: true,
      treeDepth: "2",
      custom: "kept",
    });

    // Commander stores --no-truncate as truncate=false; removed --all has no semantics.
    expect(normalizeListOptions({ truncate: false }).noTruncate).toBe(true);
    expect(normalizeListOptions({ all: true }).noTruncate).toBeUndefined();
    expect(normalizeListOptions({ truncate: true }).noTruncate).toBeUndefined();

    expect(
      normalizeAggregateOptions({
        groupBy: "status",
        count: true,
        completion: true,
        sum: "estimate",
        avg: "estimate",
        include_unparented: true,
        type: "Task",
        priority: 2,
      }),
    ).toMatchObject({
      groupBy: "status",
      count: true,
      completion: true,
      sum: "estimate",
      avg: "estimate",
      includeUnparented: true,
      type: "Task",
      priority: "2",
    });
  });

  it("prints list and activity JSON streams with warnings and quiet/write-stop paths", () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write");
    stdoutSpy.mockImplementation(() => true);
    try {
      printListJsonStream(
        "list",
        {
          count: 2,
          now: "2026-06-13T00:00:00.000Z",
          filters: { status: "open" },
          warnings: ["stale"],
          items: [{ id: "pm-a" }, { id: "pm-b" }],
        } as never,
        { quiet: false },
      );
      const listLines = stdoutSpy.mock.calls
        .map((call) => String(call[0]).trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      expect(listLines).toEqual([
        {
          type: "meta",
          command: "list",
          count: 2,
          now: "2026-06-13T00:00:00.000Z",
          filters: { status: "open" },
          warnings: ["stale"],
        },
        { type: "item", command: "list", item: { id: "pm-a" } },
        { type: "item", command: "list", item: { id: "pm-b" } },
        { type: "end", command: "list", count: 2 },
      ]);

      stdoutSpy.mockClear();
      printActivityJsonStream(
        {
          count: 1,
          compact: true,
          compact_activity: [{ op: "comment" }],
          activity: [{ op: "raw" }],
        } as never,
        {
          id: "pm-a",
          op: "comment",
          author: "agent",
          from: "a",
          to: "b",
          limit: "1",
        },
        { quiet: false },
      );
      const activityLines = stdoutSpy.mock.calls
        .map((call) => String(call[0]).trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      expect(activityLines).toEqual([
        {
          type: "meta",
          command: "activity",
          count: 1,
          filters: {
            id: "pm-a",
            op: "comment",
            author: "agent",
            from: "a",
            to: "b",
            limit: "1",
          },
        },
        { type: "entry", command: "activity", entry: { op: "comment" } },
        { type: "end", command: "activity", count: 1 },
      ]);

      stdoutSpy.mockClear();
      const receipt = { reason: "summary_missing", streams_read: 600, streams_total: 600 };
      printActivityJsonStream({ count: 0, compact: false, history_read: receipt } as never, {}, { quiet: false });
      expect(JSON.parse(String(stdoutSpy.mock.calls[0]![0]))).toMatchObject({ type: "meta", history_read: receipt });

      stdoutSpy.mockClear();
      printActivityJsonStream(
        { count: 0, compact: false } as never,
        {},
        { quiet: false },
      );
      expect(
        stdoutSpy.mock.calls
          .map((call) => String(call[0]).trim())
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      ).toEqual([
        {
          type: "meta",
          command: "activity",
          count: 0,
          filters: {
            id: null,
            op: null,
            author: null,
            from: null,
            to: null,
            limit: null,
          },
        },
        { type: "end", command: "activity", count: 0 },
      ]);

      stdoutSpy.mockClear();
      printListJsonStream(
        "list",
        { count: 0, now: "now", filters: {}, items: [] } as never,
        { quiet: true },
      );
      printActivityJsonStream(
        { count: 0, activity: [] } as never,
        {},
        { quiet: true },
      );
      expect(stdoutSpy).not.toHaveBeenCalled();

      stdoutSpy.mockClear();
      stdoutSpy.mockImplementationOnce(() => false);
      printListJsonStream(
        "list",
        { count: 1, now: "now", filters: {}, items: [{ id: "pm-a" }] } as never,
        {
          quiet: false,
        },
      );
      const writeStopLines = stdoutSpy.mock.calls
        .map((call) => String(call[0]).trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      expect(writeStopLines).toEqual([
        { type: "meta", command: "list", count: 1, now: "now", filters: {} },
        { type: "item", command: "list", item: { id: "pm-a" } },
        { type: "end", command: "list", count: 1 },
      ]);

      // result without warnings omits the warnings key entirely.
      stdoutSpy.mockClear();
      printListJsonStream(
        "list",
        { count: 0, now: "now", filters: {}, items: [] } as never,
        { quiet: false },
      );
      const noWarnMeta = JSON.parse(String(stdoutSpy.mock.calls[0]![0]));
      expect(noWarnMeta).not.toHaveProperty("warnings");

      // Activity stream without compact data falls back to result.activity.
      stdoutSpy.mockClear();
      printActivityJsonStream(
        { count: 1, compact: false, activity: [{ op: "raw" }] } as never,
        {},
        { quiet: false },
      );
      const rawActivity = stdoutSpy.mock.calls
        .map((call) => String(call[0]).trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      expect(rawActivity).toContainEqual({
        type: "entry",
        command: "activity",
        entry: { op: "raw" },
      });
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it("stops the list stream when stdout signals a broken pipe", () => {
    // writeStdout returns false only when process.stdout.write throws EPIPE, so
    // simulate the broken pipe to exercise the early-return backpressure guards.
    const epipe = Object.assign(new Error("broken pipe"), { code: "EPIPE" });
    const stdoutSpy = vi.spyOn(process.stdout, "write");
    try {
      // Meta write succeeds, the first item write throws EPIPE: the stream stops before --end.
      stdoutSpy
        .mockImplementationOnce(() => true)
        .mockImplementationOnce(() => {
          throw epipe;
        });
      printListJsonStream(
        "list",
        {
          count: 2,
          now: "now",
          filters: {},
          items: [{ id: "pm-a" }, { id: "pm-b" }],
        } as never,
        { quiet: false },
      );
      expect(stdoutSpy).toHaveBeenCalledTimes(2);

      // The meta write itself throws EPIPE: nothing else is written.
      stdoutSpy.mockReset();
      stdoutSpy.mockImplementationOnce(() => {
        throw epipe;
      });
      printListJsonStream(
        "list",
        { count: 1, now: "now", filters: {}, items: [{ id: "pm-a" }] } as never,
        {
          quiet: false,
        },
      );
      expect(stdoutSpy).toHaveBeenCalledTimes(1);

      // Activity meta write succeeds, the entry write throws EPIPE.
      stdoutSpy.mockReset();
      stdoutSpy
        .mockImplementationOnce(() => true)
        .mockImplementationOnce(() => {
          throw epipe;
        });
      printActivityJsonStream(
        { count: 2, activity: [{ op: "a" }, { op: "b" }] } as never,
        {},
        { quiet: false },
      );
      expect(stdoutSpy).toHaveBeenCalledTimes(2);

      // Activity meta write itself throws EPIPE: returns before any entries.
      stdoutSpy.mockReset();
      stdoutSpy.mockImplementationOnce(() => {
        throw epipe;
      });
      printActivityJsonStream(
        { count: 1, activity: [{ op: "a" }] } as never,
        {},
        { quiet: false },
      );
      expect(stdoutSpy).toHaveBeenCalledTimes(1);
    } finally {
      stdoutSpy.mockRestore();
    }
  });

  it("preserves numeric semanticWeight values while normalizing search options", () => {
    const normalized = normalizeSearchOptions({
      hybrid: true,
      semanticWeight: 0.4,
    });

    expect(normalized.mode).toBe("hybrid");
    expect(normalized.semanticWeight).toBe(0.4);
  });

  it("accepts semantic_weight alias from tool-style payloads", () => {
    const normalized = normalizeSearchOptions({
      mode: "hybrid",
      semantic_weight: 0.25,
    });

    expect(normalized.mode).toBe("hybrid");
    expect(normalized.semanticWeight).toBe(0.25);
  });

  it("defaults search output to compact and leaves boolean filters undefined when absent", () => {
    // No --compact/--full/--fields, so the default-compact path sets compact and leaves full undefined.
    const normalized = normalizeSearchOptions({});
    expect(normalized).toMatchObject({
      mode: undefined,
      count: undefined,
      includeLinked: undefined,
      titleExact: undefined,
      phraseExact: undefined,
      compact: true,
      full: undefined,
    });

    // --fields suppresses default-compact; --full takes precedence over the compact default.
    const withFields = normalizeSearchOptions({ fields: "id,title" });
    expect(withFields.compact).toBeUndefined();
    const withFull = normalizeSearchOptions({ full: true });
    expect(withFull).toMatchObject({ full: true, compact: undefined });

    // semantic mode wins over hybrid/string mode; a non-finite numeric weight is dropped.
    const semantic = normalizeSearchOptions({
      semantic: true,
      semanticWeight: Number.NaN,
    });
    expect(semantic.mode).toBe("semantic");
    expect(semantic.semanticWeight).toBeUndefined();
  });

  it("normalizes search keywords and rejects empty search input", () => {
    expect(normalizeSearchKeywordsInput([" coverage ", "", " main.ts "])).toBe(
      "coverage main.ts",
    );
    expect(() => normalizeSearchKeywordsInput([" ", "\t"])).toThrow(
      "Search query must not be empty",
    );
  });

  it("normalizes activity stream and context option variants", () => {
    expect(resolveActivityStreamMode(true)).toBe(true);
    expect(resolveActivityStreamMode("")).toBe(true);
    expect(resolveActivityStreamMode("yes")).toBe(true);
    expect(resolveActivityStreamMode("jsonl")).toBe(true);
    expect(resolveActivityStreamMode("0")).toBe(false);
    expect(resolveActivityStreamMode("off")).toBe(false);
    expect(resolveActivityStreamMode(null)).toBe(false);
    expect(() => resolveActivityStreamMode("maybe")).toThrow(
      "Activity --stream accepts rows|ndjson|jsonl",
    );
    // A non-string, non-boolean value skips the string-parsing block and reaches the throw.
    expect(() => resolveActivityStreamMode(42)).toThrow(
      "Activity --stream accepts rows|ndjson|jsonl",
    );

    expect(
      normalizeActivityOptions({
        id: "pm-w13j",
        op: "comment",
        author: "agent",
        full: true,
      }),
    ).toEqual({
      id: "pm-w13j",
      op: "comment",
      author: "agent",
      compact: false,
      raw: true,
    });

    expect(
      normalizeContextOptions({
        date: "2026-06-13",
        past: true,
        section: "summary",
        maxItems: "5",
        activityLimit: "3",
        staleThreshold: 14,
        extra: "kept",
      }),
    ).toMatchObject({
      date: "2026-06-13",
      past: true,
      section: ["summary"],
      limit: "5",
      activityLimit: "3",
      staleThreshold: undefined,
      extra: "kept",
    });

    expect(
      normalizeContextOptions({ section: [" agenda ", "", "items"] }),
    ).toMatchObject({
      section: [" agenda ", "items"],
    });

    // --parent subtree scope flows through context normalization (pm-ds0m).
    expect(normalizeContextOptions({ parent: "pm-epic" })).toMatchObject({
      parent: "pm-epic",
    });
    expect(normalizeContextOptions({}).parent).toBeUndefined();
    expect(normalizeContextOptions({ tokenBudget: 800 }).tokenBudget).toBe(800);
    expect(
      normalizeContextOptions({ extensionHealth: false }).noExtensionHealth,
    ).toBe(true);
    expect(
      normalizeContextOptions({ tokenBudget: Number.NaN }).tokenBudget,
    ).toBeUndefined();
    expect(
      normalizeNextOptions({ priority: 2, tokenBudget: 900 }),
    ).toMatchObject({ priority: 2, tokenBudget: 900 });
  });

  it("applies default output format only when settings are available and JSON was not requested", async () => {
    const settingsRoot = await mkdtemp(
      path.join(tmpdir(), "pm-output-default-"),
    );
    try {
      // Persist settings.json directly into the temp root so resolvePmRoot
      // treats it as an initialized tracker without spawning the CLI.
      const settings = await readSettings(settingsRoot);
      settings.output.default_format = "json";
      await writeSettings(settingsRoot, settings, "test:output-default");

      // --json short-circuits before reading settings, so the input is returned untouched.
      await expect(
        applyDefaultOutputFormat({
          json: true,
          quiet: false,
          path: settingsRoot,
        }),
      ).resolves.toEqual({
        json: true,
        quiet: false,
        path: settingsRoot,
      });
      // Without --json, the persisted default_format flows through onto the resolved options.
      await expect(
        applyDefaultOutputFormat({ quiet: false, path: settingsRoot }),
      ).resolves.toMatchObject({
        defaultOutputFormat: "json",
      });
    } finally {
      await rm(settingsRoot, { recursive: true, force: true });
    }

    const emptyRoot = await mkdtemp(path.join(tmpdir(), "pm-empty-settings-"));
    try {
      // No settings.json present, so the options are returned without a default format.
      await expect(
        applyDefaultOutputFormat({ quiet: false, path: emptyRoot }),
      ).resolves.toEqual({
        quiet: false,
        path: emptyRoot,
      });
    } finally {
      await rm(emptyRoot, { recursive: true, force: true });
    }
  });

  it("collects affected mutation item ids from result variants for search refresh", () => {
    expect(_testOnly.collectMutationItemIds(null)).toEqual([]);
    expect(
      _testOnly.collectMutationItemIds({
        id: " pm-b ",
        item: { id: "pm-a" },
        ids: ["pm-c", "", 42, "pm-a"],
        items: [{ id: "pm-d" }, null, { id: " " }],
      }),
    ).toEqual(["pm-a", "pm-b", "pm-c", "pm-d"]);
  });

  it("sorts mandatory migration blockers and enforces write gates with force semantics", async () => {
    expect(resolveMigrationId({}, 4)).toBe("migration-005");
    expect(resolveNormalizedMigrationStatus({ status: " PENDING " })).toBe(
      "pending",
    );
    expect(
      collectMandatoryMigrationBlockers([
        {
          layer: "project",
          name: "zeta",
          definition: { mandatory: true, id: "z", status: "pending" },
        },
        { layer: "global", name: "alpha", definition: { mandatory: true } },
        {
          layer: "project",
          name: "done",
          definition: { mandatory: true, status: "applied" },
        },
        {
          layer: "project",
          name: "optional",
          definition: { mandatory: false },
        },
      ]),
    ).toEqual([
      {
        layer: "global",
        name: "alpha",
        id: "migration-002",
        status: "pending",
      },
      { layer: "project", name: "zeta", id: "z", status: "pending" },
    ]);

    expect(decideWriteGate("list", {})).toEqual({
      isMutation: false,
      forceCapable: false,
      forceRequested: false,
    });
    expect(decideWriteGate("comments", { add: "note", force: true })).toEqual({
      isMutation: true,
      forceCapable: true,
      forceRequested: true,
    });
    expect(
      decideWriteGate("files", { add: [], remove: ["path=src/a.ts"] }),
    ).toMatchObject({ isMutation: true });
    expect(() =>
      enforceMandatoryMigrationWriteGate("create", {}, [
        { layer: "project", name: "pkg", id: "m1", status: "pending" },
      ]),
    ).toThrow(/does not support --force bypass/);
    expect(() =>
      enforceMandatoryMigrationWriteGate("update", { force: true }, [
        { layer: "project", name: "pkg", id: "m1", status: "pending" },
      ]),
    ).not.toThrow();

    const emptyRoot = await mkdtemp(path.join(tmpdir(), "pm-migration-gate-"));
    try {
      await expect(
        enforceItemFormatWriteGateAndPreflightMigration("list", {}, emptyRoot, {
          enforce_item_format_gate: true,
          run_preflight_item_format_sync: true,
          enforce_mandatory_migration_gate: true,
          run_extension_migrations: true,
        }),
      ).resolves.toBeUndefined();
      await expect(
        enforceItemFormatWriteGateAndPreflightMigration(
          "update",
          {},
          emptyRoot,
          {
            enforce_item_format_gate: false,
            run_preflight_item_format_sync: false,
            enforce_mandatory_migration_gate: true,
            run_extension_migrations: true,
          },
        ),
      ).resolves.toBeUndefined();
    } finally {
      await rm(emptyRoot, { recursive: true, force: true });
    }
  });
});
