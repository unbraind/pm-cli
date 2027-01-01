import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  _testOnlyContractsCommand,
  runContracts,
} from "../../../../src/cli/commands/workspace/contracts.js";
import {
  buildMcpToolContracts,
  TOOLS,
} from "../../../../src/mcp/tool-definitions.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { EXIT_CODE } from "../../../../src/core/shared/constants.js";
import {
  KNOWN_EXTENSION_CAPABILITIES,
  KNOWN_EXTENSION_POLICY_MODES,
  KNOWN_EXTENSION_POLICY_SURFACES,
  KNOWN_EXTENSION_SANDBOX_PROFILES,
  KNOWN_EXTENSION_SERVICE_NAMES,
  KNOWN_EXTENSION_TRUST_MODES,
} from "../../../../src/core/extensions/extension-types.js";
import type { GlobalOptions } from "../../../../src/core/shared/command-types.js";
import {
  readSettings,
  writeSettings,
} from "../../../../src/core/store/settings.js";
import {
  PM_EXTENSION_CAPABILITY_CONTRACTS,
  PM_EXTENSION_POLICY_MODE_CONTRACTS,
  PM_EXTENSION_POLICY_SURFACE_CONTRACTS,
  PM_EXTENSION_SANDBOX_PROFILE_CONTRACTS,
  PM_EXTENSION_SERVICE_NAME_CONTRACTS,
  PM_EXTENSION_TRUST_MODE_CONTRACTS,
  PM_TOOL_PARAMETERS_SCHEMA_MAJOR,
  PM_TOOL_PARAMETERS_SCHEMA_VERSION,
  resolveSubcommandFlagContractsForCommand,
} from "../../../../src/sdk/cli-contracts.js";
import {
  PM_TOOL_PARAMETER_METADATA,
  PM_TOOL_PARAMETER_PROPERTIES,
} from "../../../../src/sdk/cli-contracts/tool-parameter-tables.js";
import { writeTestExtension } from "../../../helpers/extensions.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const GLOBAL_OPTIONS: GlobalOptions = {
  json: true,
  quiet: false,
  noExtensions: false,
  profile: false,
};

describe("content + governance filter contract surface", () => {
  const CONTENT_PRESENCE_FLAGS = [
    "--has-notes",
    "--no-notes",
    "--has-learnings",
    "--no-learnings",
    "--has-files",
    "--no-files",
    "--has-docs",
    "--no-docs",
    "--has-tests",
    "--no-tests",
    "--has-comments",
    "--no-comments",
    "--has-deps",
    "--no-deps",
    "--has-body",
    "--empty-body",
    "--has-linked-command",
    "--no-linked-command",
  ];
  const GOVERNANCE_MISSING_FLAGS = [
    "--filter-reviewer-missing",
    "--filter-risk-missing",
    "--filter-confidence-missing",
    "--filter-sprint-missing",
    "--filter-release-missing",
  ];

  function flagSet(command: string): Set<string> {
    return new Set(
      resolveSubcommandFlagContractsForCommand(command).map(
        (entry) => entry.flag,
      ),
    );
  }

  it("exposes content-presence + governance-missing flags on list and search", () => {
    for (const command of ["list", "list-open", "list-all", "search"]) {
      const flags = flagSet(command);
      for (const flag of [
        ...CONTENT_PRESENCE_FLAGS,
        ...GOVERNANCE_MISSING_FLAGS,
      ]) {
        expect(flags.has(flag), `${command} should declare ${flag}`).toBe(true);
      }
    }
  });

  it("exposes --filter- prefixed content + governance flags on update-many and close-many", () => {
    const prefixed = [
      ...CONTENT_PRESENCE_FLAGS.map((flag) => `--filter-${flag.slice(2)}`),
      ...GOVERNANCE_MISSING_FLAGS,
    ];
    for (const command of ["update-many", "close-many"]) {
      const flags = flagSet(command);
      for (const flag of prefixed) {
        expect(flags.has(flag), `${command} should declare ${flag}`).toBe(true);
      }
    }
  });

  it("exposes --field-utilization on stats", () => {
    expect(flagSet("stats").has("--field-utilization")).toBe(true);
  });

  it("scopes --declarative to the package lifecycle, not the extension lifecycle", () => {
    // `--declarative` scaffolds a composeExtension blueprint (a runtime SDK value
    // import), so it is package-only — declared on `pm package` / `pm packages` and
    // their `init` subcommand, but never on `pm extension`.
    expect(flagSet("package").has("--declarative")).toBe(true);
    expect(flagSet("packages").has("--declarative")).toBe(true);
    expect(flagSet("package init").has("--declarative")).toBe(true);
    expect(flagSet("packages init").has("--declarative")).toBe(true);
    expect(flagSet("extension").has("--declarative")).toBe(false);
    expect(flagSet("extension init").has("--declarative")).toBe(false);
    // The split is the only difference: every other lifecycle flag is shared.
    expect(flagSet("extension init").has("--capability")).toBe(true);
    expect(flagSet("package init").has("--capability")).toBe(true);
  });

  it("declares MCP parameter properties for the new content/governance/stats params", () => {
    for (const param of [
      "hasNotes",
      "noNotes",
      "emptyBody",
      "hasLinkedCommand",
      "filterReviewerMissing",
      "filterHasNotes",
      "filterNoDeps",
      "filterEmptyBody",
      "fieldUtilization",
    ]) {
      expect(
        PM_TOOL_PARAMETER_PROPERTIES[param],
        `${param} should be a declared MCP parameter`,
      ).toEqual({
        type: "boolean",
      });
    }
  });

  it("keeps the MCP output-budget escape hatch aligned with CLI and SDK", () => {
    expect(PM_TOOL_PARAMETER_PROPERTIES.outputBudget).toEqual({
      anyOf: [{ type: "integer", minimum: 1 }, { const: "unbounded" }],
    });
    expect(PM_TOOL_PARAMETER_METADATA.outputBudget?.examples).toEqual([
      600,
      1200,
      "unbounded",
    ]);
  });
});

describe("contracts command helper coverage", () => {
  it("falls back when settings dependencies fail unexpectedly", async () => {
    const rejectSettings = async (): Promise<never> => {
      throw new Error("settings dependency failed");
    };

    await expect(
      _testOnlyContractsCommand.readContractsSettings(
        "/tmp/pm-contracts-settings-failure",
        rejectSettings,
      ),
    ).resolves.toEqual(expect.objectContaining({ version: 1 }));

    await withTempPmPath(async (context) => {
      const probe =
        await _testOnlyContractsCommand.resolveRuntimeExtensionActionProbe(
          { ...GLOBAL_OPTIONS, path: context.pmPath },
          rejectSettings,
        );
      expect(probe).toMatchObject({
        disabledReason: "extension_runtime_probe_failed",
        commandDefinitions: [],
        flagRegistrations: [],
        registrations: null,
      });
      expect([...probe.handlers]).toEqual([]);
    });
  });

  it("maps package-owned and prefixed actions back to command paths", () => {
    expect(
      _testOnlyContractsCommand.packageOwnedActionForCommand("templates show"),
    ).toBe("templates-show");
    expect(
      _testOnlyContractsCommand.packageOwnedActionForCommand("templates list"),
    ).toBe("templates-list");
    expect(
      _testOnlyContractsCommand.packageOwnedActionForCommand(
        "test-runs status",
      ),
    ).toBe("test-runs-status");
    expect(
      _testOnlyContractsCommand.packageOwnedActionForCommand("test-runs tail"),
    ).toBe("test-runs-tail");
    expect(
      _testOnlyContractsCommand.packageOwnedActionForCommand("create"),
    ).toBe("create");
    expect(
      _testOnlyContractsCommand.resolveActionCommandPath("extension-reload"),
    ).toBe("extension reload");
    expect(
      _testOnlyContractsCommand.resolveActionCommandPath("package-install"),
    ).toBe("package install");
    expect(
      _testOnlyContractsCommand.resolveActionCommandPath("test-runs-status"),
    ).toBe("test-runs status");
    expect(
      _testOnlyContractsCommand.resolveActionCommandPath("templates-show"),
    ).toBe("templates show");
    expect(
      _testOnlyContractsCommand.resolveActionCommandPath("duplicates"),
    ).toBe("item duplicates|duplicates");
    expect(
      _testOnlyContractsCommand.resolveActionCommandPath("not-real-action"),
    ).toBeNull();
  });

  it("normalizes command aliases and resolves scoped commands", () => {
    expect(
      _testOnlyContractsCommand.normalizeCommandPath("  Extension   Reload "),
    ).toBe("extension reload");
    expect(
      _testOnlyContractsCommand.normalizeActionNameFromCommand(
        "extension reload",
      ),
    ).toBe("extension-reload");
    expect(
      _testOnlyContractsCommand.splitCommandPathAliases(
        " create | extension  reload | ",
      ),
    ).toEqual(["create", "extension reload"]);
    expect(_testOnlyContractsCommand.splitCommandPathAliases(" | ")).toEqual(
      [],
    );
    expect(
      _testOnlyContractsCommand.actionDescriptorMatchesSelectedCommand(
        {
          action: "extension-reload",
          provider: "core",
          requires_extension: false,
          command_path: "extension reload",
        },
        "extension",
      ),
    ).toBe(true);
    expect(
      _testOnlyContractsCommand.actionDescriptorMatchesSelectedCommand(
        {
          action: "hidden",
          provider: "core",
          requires_extension: false,
          command_path: null,
        },
        "extension",
      ),
    ).toBe(false);
    expect(
      _testOnlyContractsCommand.resolveScopedCommandsFromActionDescriptors(
        [
          {
            action: "a",
            provider: "core",
            requires_extension: false,
            command_path: "extension reload",
          },
          {
            action: "b",
            provider: "core",
            requires_extension: false,
            command_path: "package install",
          },
          {
            action: "c",
            provider: "core",
            requires_extension: false,
            command_path: "",
          },
          {
            action: "d",
            provider: "core",
            requires_extension: false,
            command_path: "   | ",
          },
        ],
        ["extension", "extension reload", "package"],
      ),
    ).toEqual(["extension reload", "package"]);
  });

  it("filters schema branches by action names", () => {
    const schema = {
      type: "object",
      oneOf: [
        { properties: { action: { const: "create" } } },
        { properties: { action: { const: "update" } } },
        { properties: { action: {} } },
        { properties: null },
        null,
      ],
    } as Record<string, unknown>;

    expect(
      _testOnlyContractsCommand.extractActionBranches({ type: "object" }),
    ).toEqual([]);
    expect(
      _testOnlyContractsCommand.extractActionBranches(schema),
    ).toHaveLength(4);
    expect(
      _testOnlyContractsCommand.filterSchemaByAction(schema, undefined)
        .oneOf as unknown[],
    ).toHaveLength(5);
    expect(
      _testOnlyContractsCommand.filterSchemaByAction(schema, "create")
        .oneOf as unknown[],
    ).toHaveLength(1);
    expect(
      _testOnlyContractsCommand.filterSchemaByActions(
        schema,
        new Set(["create", "missing"]),
      ).oneOf as unknown[],
    ).toHaveLength(1);
  });

  it("builds runtime field flag contracts with alias normalization and deduplication", () => {
    const contracts = _testOnlyContractsCommand.buildRuntimeFieldFlagContracts({
      definitions: [
        {
          key: "reviewUrl",
          metadata_key: "review_url",
          cli_flag: "review-url",
          cli_aliases: ["-r", "--review", "--review-url", " "],
          commands: ["create", "update"],
        },
        {
          key: "hidden",
          metadata_key: "hidden",
          cli_flag: " ",
          cli_aliases: [],
          commands: ["create"],
        },
      ],
    });

    expect(_testOnlyContractsCommand.toRuntimeLongFlagToken("review-url")).toBe(
      "--review-url",
    );
    expect(_testOnlyContractsCommand.toRuntimeLongFlagToken(" ")).toBeNull();
    expect(_testOnlyContractsCommand.toRuntimeShortFlagToken("-r")).toBe("-r");
    expect(_testOnlyContractsCommand.toRuntimeShortFlagToken("r")).toBeNull();
    expect(
      _testOnlyContractsCommand.toRuntimeShortFlagToken("--review"),
    ).toBeNull();
    expect(contracts.get("create")).toEqual([
      { flag: "--review-url", short: "-r" },
      { flag: "--review" },
    ]);
    expect(contracts.get("update")).toEqual([
      { flag: "--review-url", short: "-r" },
      { flag: "--review" },
    ]);
  });

  it("attaches create required-option metadata only to create schema branches", () => {
    const noBranches = { type: "object" } as Record<string, unknown>;
    expect(
      _testOnlyContractsCommand.attachCreateRequiredOptionContracts(
        noBranches,
        { Task: ["title"] },
      ),
    ).toBe(noBranches);

    const malformedPropertiesBranch = {
      type: "object",
      oneOf: [{ properties: null }],
    } as Record<string, unknown>;
    expect(
      _testOnlyContractsCommand.attachCreateRequiredOptionContracts(
        malformedPropertiesBranch,
        { Task: ["title"] },
      ),
    ).toBe(malformedPropertiesBranch);

    const untouched = {
      type: "object",
      oneOf: [{ properties: { action: {} } }],
    } as Record<string, unknown>;
    expect(
      _testOnlyContractsCommand.attachCreateRequiredOptionContracts(untouched, {
        Task: ["title"],
      }),
    ).toBe(untouched);
    const malformedActionBranch = {
      type: "object",
      oneOf: [{ properties: { action: null } }],
    } as Record<string, unknown>;
    expect(
      _testOnlyContractsCommand.attachCreateRequiredOptionContracts(
        malformedActionBranch,
        { Task: ["title"] },
      ),
    ).toBe(malformedActionBranch);

    const enriched =
      _testOnlyContractsCommand.attachCreateRequiredOptionContracts(
        {
          type: "object",
          oneOf: [
            { properties: { action: { const: "create" } } },
            { properties: { action: { const: "update" } } },
          ],
        } as Record<string, unknown>,
        { Task: ["title"] },
      );

    expect(enriched).not.toBe(untouched);
    expect(
      (enriched.oneOf as Array<Record<string, unknown>>)[0][
        "x-create-required-options"
      ],
    ).toEqual({
      Task: ["title"],
    });
    expect(
      (enriched.oneOf as Array<Record<string, unknown>>)[1][
        "x-create-required-options"
      ],
    ).toBeUndefined();
  });

  it("builds extension command contracts, schema branches, availability, and runtime field flags", () => {
    expect(
      _testOnlyContractsCommand.toRuntimeLongFlagToken(" field-name "),
    ).toBe("--field-name");
    expect(_testOnlyContractsCommand.toRuntimeLongFlagToken("--already")).toBe(
      "--already",
    );
    expect(_testOnlyContractsCommand.toRuntimeLongFlagToken("-x")).toBeNull();
    expect(_testOnlyContractsCommand.toRuntimeLongFlagToken(" ")).toBeNull();
    expect(_testOnlyContractsCommand.toRuntimeShortFlagToken("-x")).toBe("-x");
    expect(
      _testOnlyContractsCommand.toRuntimeShortFlagToken("--long"),
    ).toBeNull();
    expect(
      _testOnlyContractsCommand.toRuntimeShortFlagToken("field"),
    ).toBeNull();
    expect(
      _testOnlyContractsCommand.normalizeCommandForRuntimeFieldFlags(
        "list-open",
      ),
    ).toBe("list");
    expect(
      _testOnlyContractsCommand.normalizeCommandForRuntimeFieldFlags("cal"),
    ).toBe("calendar");
    expect(
      _testOnlyContractsCommand.normalizeCommandForRuntimeFieldFlags("ctx"),
    ).toBe("context");
    expect(
      _testOnlyContractsCommand.normalizeCommandForRuntimeFieldFlags(
        "update-many",
      ),
    ).toBe("update_many");

    const runtimeFieldFlags =
      _testOnlyContractsCommand.buildRuntimeFieldFlagContracts({
        definitions: [
          {
            key: "reviewer",
            metadata_key: "reviewer",
            cli_flag: "reviewer",
            cli_aliases: ["-r", "review-by", "--reviewer"],
            description: "Reviewer",
            type: "string",
            commands: ["create", "update_many"],
            repeatable: false,
            required: true,
            required_on_create: false,
            required_types: [],
            allow_unset: true,
          },
          {
            key: "bad",
            metadata_key: "bad",
            cli_flag: "-x",
            cli_aliases: [],
            type: "boolean",
            commands: ["create"],
            repeatable: false,
            required: false,
            required_on_create: false,
            required_types: [],
            allow_unset: true,
          },
        ],
        by_key: new Map(),
        by_cli_token: new Map(),
        command_to_fields: new Map(),
      });
    expect(runtimeFieldFlags.get("create")).toEqual([
      { flag: "--reviewer", short: "-r" },
      { flag: "--review-by" },
    ]);
    expect(runtimeFieldFlags.get("update_many")).toEqual([
      { flag: "--reviewer", short: "-r" },
      { flag: "--review-by" },
    ]);

    const flagsByCommand =
      _testOnlyContractsCommand.collectExtensionFlagContractsByCommand([
        {
          layer: "project",
          name: "pkg-b",
          target_command: "  pkg run ",
          flags: [
            {
              long: "--count",
              short: "-c",
              description: "Count",
              required: true,
              value_type: "number",
            },
            { long: "--count", short: "-c", repeatable: true },
            { long: "", short: "--bad" },
          ],
        },
        {
          layer: "global",
          name: "pkg-a",
          target_command: "pkg run",
          flags: [{ short: "-v", description: "Verbose", type: "boolean" }],
        },
        {
          layer: "project",
          name: "empty",
          target_command: " ",
          flags: [{ long: "--ignored" }],
        },
      ] as never);
    expect(flagsByCommand.get("pkg run")).toEqual({
      flags: [
        {
          flag: "--count",
          short: "-c",
          description: "Count",
          required: true,
          value_type: "number",
          value_name: "value",
          value_arity: "required",
        },
        { flag: "-v", description: "Verbose", value_type: "boolean", value_arity: "none" },
      ],
      sources: [
        { layer: "global", name: "pkg-a" },
        { layer: "project", name: "pkg-b" },
      ],
    });

    const extensionContracts =
      _testOnlyContractsCommand.collectExtensionCommandContracts({
        handlers: new Set(["pkg run"]),
        disabledReason: null,
        policyState: {
          mode: "warn",
          trust_mode: "warn",
          default_sandbox_profile: "restricted",
        },
        commandDefinitions: [
          {
            command: "pkg run",
            action: "pkg-run",
            description: "Run package",
            intent: null,
            arguments: [
              {
                name: "target",
                required: true,
                variadic: false,
                description: null,
              },
              { name: "", required: true, variadic: false },
            ],
            flags: [],
            examples: ["pm pkg run"],
            failure_hints: ["Install pkg"],
            source: { layer: "project", name: "pkg-b" },
          },
          {
            command: " ",
            action: "ignored",
            arguments: [],
            flags: [],
            examples: [],
            failure_hints: [],
            source: null,
          },
        ],
        flagRegistrations: [
          {
            layer: "project",
            name: "pkg-b",
            target_command: "pkg run",
            flags: [{ long: "--level", repeatable: true, value_name: "level" }],
          },
          {
            layer: "global",
            name: "standalone",
            target_command: "standalone command",
            flags: [{ long: "--flag" }],
          },
        ],
      } as never);
    expect(extensionContracts).toEqual([
      expect.objectContaining({
        command: "pkg run",
        action: "pkg-run",
        arguments: [
          {
            name: "target",
            required: true,
            variadic: false,
            description: null,
          },
        ],
        flags: [
          expect.objectContaining({
            flag: "--level",
            repeatable: true,
            value_name: "level",
          }),
        ],
      }),
      expect.objectContaining({
        command: "standalone command",
        action: "standalone-command",
        flags: [expect.objectContaining({ flag: "--flag" })],
      }),
    ]);
    expect(extensionContracts[0]).not.toHaveProperty("displaced_sources");

    // pm-j5za12: a collision keeps the last registrant as the source and
    // publishes every displaced registrant, so the grammar gate can tell a
    // sole registrant from the winner of a collision.
    const collided = _testOnlyContractsCommand.collectExtensionCommandContracts({
      handlers: new Set(["pkg run"]),
      disabledReason: null,
      policyState: { mode: "warn", trust_mode: "warn", default_sandbox_profile: "restricted" },
      commandDefinitions: ["pkg-a", "pkg-b", "pkg-c"].map((name) => ({
        command: "pkg run",
        action: "pkg-run",
        arguments: [],
        flags: [],
        examples: [],
        failure_hints: [],
        layer: "project",
        name,
      })),
      flagRegistrations: [],
    } as never);
    expect(collided).toEqual([
      expect.objectContaining({
        command: "pkg run",
        source: { layer: "project", name: "pkg-c" },
        displaced_sources: [
          { layer: "project", name: "pkg-a" },
          { layer: "project", name: "pkg-b" },
        ],
      }),
    ]);

    expect(
      _testOnlyContractsCommand.extensionSchemaPropertyNameFromFlag({
        flag: "----",
      }),
    ).toBeNull();
    const branch = _testOnlyContractsCommand.buildExtensionActionSchemaBranch({
      command: "pkg run|pkg execute",
      action: "pkg-run",
      source: { layer: "project", name: "pkg-b" },
      description: null,
      intent: null,
      arguments: [
        { name: "target", required: true, variadic: false, description: null },
        {
          name: "rest",
          required: false,
          variadic: true,
          description: "Rest args",
        },
      ],
      flags: [
        { flag: "--level", value_type: "number", required: true },
        { flag: "--items", repeatable: true, value_type: "string" },
        { flag: "--labels", list: true, value_type: "string" },
        { flag: "----" },
      ],
      examples: [],
      failure_hints: [],
    });
    expect(branch).toMatchObject({
      required: ["action", "target", "level"],
      "x-extension-command": "pkg run",
      "x-extension-commands": ["pkg run", "pkg execute"],
    });
    expect((branch.properties as Record<string, unknown>).rest).toMatchObject({
      type: "array",
    });
    expect((branch.properties as Record<string, unknown>).level).toMatchObject({
      type: ["number", "string"],
    });
    expect((branch.properties as Record<string, unknown>).items).toMatchObject({
      type: "array",
    });
    expect((branch.properties as Record<string, unknown>).labels).toMatchObject(
      { type: "array" },
    );

    const merged = _testOnlyContractsCommand.mergeExtensionContractsByAction([
      {
        command: "b command",
        action: "same",
        source: null,
        description: null,
        intent: null,
        arguments: [],
        flags: [{ flag: "--count" }],
        examples: ["b"],
        failure_hints: ["hint"],
      },
      {
        command: "a command",
        action: "same",
        source: null,
        description: null,
        intent: null,
        arguments: [
          { name: "id", required: true, variadic: false, description: null },
        ],
        flags: [
          { flag: "--count", required: true },
          { flag: "--new", repeatable: true },
        ],
        examples: ["a", "b"],
        failure_hints: ["hint", "next"],
      },
    ]);
    expect(merged).toEqual([
      expect.objectContaining({
        action: "same",
        command: "a command|b command",
        arguments: [
          { name: "id", required: true, variadic: false, description: null },
        ],
        flags: [
          { flag: "--count", required: true },
          { flag: "--new", repeatable: true },
        ],
        examples: ["b", "a"],
        failure_hints: ["hint", "next"],
      }),
    ]);

    expect(_testOnlyContractsCommand.isCoreCommandPath("create")).toBe(true);
    expect(_testOnlyContractsCommand.isCoreCommandPath("calendar")).toBe(false);
    expect(
      _testOnlyContractsCommand.resolveCoreCommandFlags("missing"),
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ flag: "--json" })]),
    );
    expect(
      _testOnlyContractsCommand.resolveActionAvailability(
        {
          action: "create",
          provider: "core",
          requires_extension: false,
          command_path: "create",
        },
        {
          handlers: new Set(),
          disabledReason: null,
          policyState: {
            mode: "warn",
            trust_mode: "warn",
            default_sandbox_profile: "restricted",
          },
          commandDefinitions: [],
          flagRegistrations: [],
        } as never,
      ),
    ).toMatchObject({ action: "create", invocable: true, provider: "core" });
    expect(
      _testOnlyContractsCommand.resolveActionAvailability(
        {
          action: "calendar",
          provider: "extension",
          requires_extension: true,
          command_path: "calendar",
        },
        {
          handlers: new Set(),
          disabledReason: null,
          policyState: {
            mode: "warn",
            trust_mode: "warn",
            default_sandbox_profile: "restricted",
          },
          commandDefinitions: [],
          flagRegistrations: [],
        } as never,
      ),
    ).toMatchObject({
      action: "calendar",
      invocable: false,
      disabled_reason: "optional_package_not_installed:calendar",
      cli_exposed: false,
    });
    expect(
      _testOnlyContractsCommand
        .collectActionContractDescriptors(
          [
            {
              command: "custom command",
              action: "custom-action",
              source: null,
              description: null,
              intent: null,
              arguments: [],
              flags: [],
              examples: [],
              failure_hints: [],
            },
          ],
          { includePackageOwnedActions: true },
        )
        .some(
          (descriptor) =>
            descriptor.action === "custom-action" &&
            descriptor.provider === "extension",
        ),
    ).toBe(true);
  });
});

describe("contracts command runtime", () => {
  it("returns schema, actions, command flags, and alias surfaces", async () => {
    const result = await runContracts({ full: true }, GLOBAL_OPTIONS);
    expect(result.schema_version).toBe(PM_TOOL_PARAMETERS_SCHEMA_VERSION);
    expect(result.schema_id).toBe(
      `https://schema.unbrained.dev/pm-cli/tool-parameters-v${PM_TOOL_PARAMETERS_SCHEMA_MAJOR}.schema.json`,
    );
    expect(result.selected.runtime_only).toBe(false);
    expect(result.actions ?? []).toContain("contracts");
    expect(result.actions ?? []).toContain("aggregate");
    expect(result.actions ?? []).toContain("extension-reload");
    expect(result.actions ?? []).toContain("package-install");
    expect(result.actions ?? []).toContain("package-catalog");
    expect(result.actions ?? []).not.toContain("install");
    expect(result.actions ?? []).not.toContain("upgrade");
    expect(result.commands).toContain("contracts");
    expect(result.commands).toContain("aggregate");
    expect(result.commands).toContain("package");
    expect(result.commands).toContain("packages");
    expect(result.commands).not.toContain("install");
    expect(result.commands).not.toContain("upgrade");
    expect(result.command_aliases).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ canonical: "context", aliases: ["ctx"] }),
        expect.objectContaining({
          canonical: "package",
          aliases: ["extension", "packages"],
        }),
      ]),
    );
    expect(result.schema).toBeDefined();
    expect(result.schema_omitted_reason).toBeUndefined();
    expect(result.command_flags).toBeDefined();
    expect(result.command_flags_omitted_reason).toBeUndefined();
    expect(result.commander_aliases).toBeDefined();
    expect(result.commander_aliases_omitted_reason).toBeUndefined();
    expect(
      (result.action_availability ?? []).some(
        (entry) => entry.action === "create" && entry.invocable,
      ),
    ).toBe(true);
    expect(
      (result.action_availability ?? []).some(
        (entry) =>
          entry.action === "package-install" &&
          entry.command_path === "package install" &&
          entry.cli_exposed,
      ),
    ).toBe(true);
    const packageInstallFlags = await runContracts(
      { command: "package install", flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(packageInstallFlags.command_flags).toEqual([
      expect.objectContaining({
        command: "package install",
        provider: "core",
        flags: expect.arrayContaining([
          expect.objectContaining({ flag: "--project" }),
          expect.objectContaining({ flag: "--github" }),
          expect.objectContaining({ flag: "--ref" }),
        ]),
      }),
    ]);
    const packageCatalogFlags = await runContracts(
      { command: "package catalog", flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(packageCatalogFlags.command_flags?.[0]?.flags).toEqual(
      expect.arrayContaining([expect.objectContaining({ flag: "--fields" })]),
    );
    const optionalCalendarAvailability = await runContracts(
      { command: "calendar", availabilityOnly: true, runtimeOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(optionalCalendarAvailability.action_availability).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "calendar",
          available: false,
          disabled_reason: "optional_package_not_installed:calendar",
        }),
      ]),
    );
    const fullResult = await runContracts({ full: true }, GLOBAL_OPTIONS);
    expect(fullResult.schema).toBeDefined();
    expect(fullResult.schema_omitted_reason).toBeUndefined();
    expect(
      fullResult.command_flags?.some((entry) => entry.command === "contracts"),
    ).toBe(true);
    expect(
      fullResult.command_flags?.find((entry) => entry.command === "aggregate")
        ?.flags,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ flag: "--group-by" }),
        expect.objectContaining({ flag: "--count" }),
      ]),
    );
    expect(
      fullResult.command_flags?.find((entry) => entry.command === "get")?.flags,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ flag: "--depth" }),
        expect.objectContaining({ flag: "--full" }),
        expect.objectContaining({ flag: "--fields" }),
      ]),
    );
    expect(
      fullResult.command_flags?.every(
        (entry) =>
          entry.canonical_command === undefined &&
          entry.visibility === undefined &&
          entry.flag_invocations === undefined,
      ),
    ).toBe(true);
    expect(fullResult.commander_aliases).toBeDefined();
    expect(
      fullResult.commander_aliases?.create_string_options.length,
    ).toBeGreaterThan(0);
    expect(fullResult.commander_aliases?.list_string_options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: "fields" }),
        expect.objectContaining({ target: "sort" }),
      ]),
    );
    expect(result.extension_contracts).toMatchObject({
      capabilities: expect.arrayContaining(["commands", "schema", "services"]),
      services: expect.arrayContaining(["output_format", "history_append"]),
      policy_modes: expect.arrayContaining(["off", "warn", "enforce"]),
      policy_mode_scope: "extensions.policy.mode",
      policy_surfaces: expect.arrayContaining([
        "commands.handler",
        "hooks.beforecommand",
        "search.provider",
      ]),
      trust_modes: expect.arrayContaining(["off", "warn", "enforce"]),
      trust_mode_scope: "extensions.policy.trust_mode",
      sandbox_profiles: expect.arrayContaining([
        "none",
        "restricted",
        "strict",
      ]),
      manifest_versions: [1, 2],
      compatibility: {
        current: "v2",
        previous: ["v1"],
        breaking_strategy: "versioned_breaking",
      },
    });
    expect(result.extension_contracts?.capabilities).toEqual([
      ...KNOWN_EXTENSION_CAPABILITIES,
    ]);
    expect(result.extension_contracts?.services).toEqual([
      ...KNOWN_EXTENSION_SERVICE_NAMES,
    ]);
    expect(result.extension_contracts?.policy_modes).toEqual([
      ...KNOWN_EXTENSION_POLICY_MODES,
    ]);
    expect(result.extension_contracts?.policy_surfaces).toEqual([
      ...KNOWN_EXTENSION_POLICY_SURFACES,
    ]);
    expect(result.extension_contracts?.trust_modes).toEqual([
      ...KNOWN_EXTENSION_TRUST_MODES,
    ]);
    expect(result.extension_contracts?.sandbox_profiles).toEqual([
      ...KNOWN_EXTENSION_SANDBOX_PROFILES,
    ]);
    expect(result.governance_contracts).toEqual({
      ownership_enforcement_modes: ["none", "warn", "strict"],
      create_modes: ["progressive", "strict"],
      close_validation_modes: ["off", "warn", "strict"],
      workflow_enforcement_modes: ["off", "warn", "strict"],
    });
    expect(PM_EXTENSION_CAPABILITY_CONTRACTS).toEqual(
      KNOWN_EXTENSION_CAPABILITIES,
    );
    expect(PM_EXTENSION_SERVICE_NAME_CONTRACTS).toEqual(
      KNOWN_EXTENSION_SERVICE_NAMES,
    );
    expect(PM_EXTENSION_POLICY_MODE_CONTRACTS).toEqual(
      KNOWN_EXTENSION_POLICY_MODES,
    );
    expect(PM_EXTENSION_POLICY_SURFACE_CONTRACTS).toEqual(
      KNOWN_EXTENSION_POLICY_SURFACES,
    );
    expect(PM_EXTENSION_TRUST_MODE_CONTRACTS).toEqual(
      KNOWN_EXTENSION_TRUST_MODES,
    );
    expect(PM_EXTENSION_SANDBOX_PROFILE_CONTRACTS).toEqual(
      KNOWN_EXTENSION_SANDBOX_PROFILES,
    );
  });

  it("keeps every advertised governance mode executable by config set", async () => {
    await withTempPmPath(async (context) => {
      const contracts = await runContracts(
        { full: true },
        { ...GLOBAL_OPTIONS, path: context.pmPath },
      );
      const governance = contracts.governance_contracts;
      expect(governance).toBeDefined();
      if (!governance) throw new Error("governance contracts are required");
      const setters = [
        {
          key: "governance-ownership-enforcement",
          values: governance.ownership_enforcement_modes,
        },
        {
          key: "governance-create-mode-default",
          values: governance.create_modes,
        },
        {
          key: "governance-close-validation-default",
          values: governance.close_validation_modes,
        },
        {
          key: "governance-workflow-enforcement",
          values: governance.workflow_enforcement_modes,
        },
      ];
      for (const { key, values } of setters) {
        expect(values.length, key).toBeGreaterThan(0);
        for (const mode of values) {
          const result = context.runCli([
            "config",
            "project",
            "set",
            key,
            mode,
            "--json",
          ]);
          expect(result.code, `${key}=${mode}: ${result.stderr}`).toBe(0);
        }
      }
    });
  });

  it("supports schema-only mode with action filtering", async () => {
    const result = await runContracts(
      {
        action: "create",
        schemaOnly: true,
      },
      GLOBAL_OPTIONS,
    );
    expect(result.selected.action).toBe("create");
    expect(result.selected.schema_only).toBe(true);
    expect(result.selected.runtime_only).toBe(false);
    expect(result.command_flags).toBeUndefined();
    const oneOf = (result.schema?.oneOf ?? []) as Array<{
      properties?: { action?: { const?: string } };
    }>;
    expect(oneOf).toHaveLength(1);
    expect(oneOf[0]?.properties?.action?.const).toBe("create");
    const createRequiredContracts = (oneOf[0] as Record<string, unknown>)[
      "x-create-required-options"
    ] as
      | {
          default_create_mode?: string;
          by_create_mode?: {
            strict?: {
              by_type?: Record<string, { required_flags?: string[] }>;
            };
            progressive?: {
              by_type?: Record<string, { required_flags?: string[] }>;
            };
          };
        }
      | undefined;
    expect(createRequiredContracts?.default_create_mode).toBe("strict");
    expect(
      createRequiredContracts?.by_create_mode?.strict?.by_type?.Task
        ?.required_flags,
    ).toEqual(
      expect.arrayContaining([
        "--title",
        "--description",
        "--type",
        "--status",
        "--priority",
        "--message",
        "--dep",
        "--comment",
        "--doc",
      ]),
    );
    expect(
      createRequiredContracts?.by_create_mode?.progressive?.by_type?.Task
        ?.required_flags,
    ).toEqual(expect.arrayContaining(["--title", "--type"]));
    expect(
      createRequiredContracts?.by_create_mode?.progressive?.by_type?.Task
        ?.required_flags,
    ).not.toEqual(
      expect.arrayContaining(["--dep", "--comment", "--doc", "--description"]),
    );
  });

  it("supports summary mode for cheap command bootstrap", async () => {
    const result = await runContracts({ summary: true }, GLOBAL_OPTIONS);
    expect(result.selected.summary).toBe(true);
    expect(result.runtime_schema).toBeUndefined();
    expect(result.schema).toBeUndefined();
    expect(result.command_flags).toBeUndefined();
    expect(result.command_summaries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          command: "contracts",
          intent: "Inspect contracts.",
          flags: [
            "--command",
            "--flags-only",
            "--summary",
            "--runtime-only",
            "--availability-only",
            "--full",
          ],
          default_max_estimated_tokens: 3000,
        }),
        expect.objectContaining({
          command: "list",
          intent: "List work.",
          flags: [
            "--status",
            "--type",
            "--limit",
            "--after",
            "--brief",
            "--fields",
          ],
          default_max_estimated_tokens: 4000,
        }),
        expect.objectContaining({
          command: "context next",
          flags: [
            "--limit",
            "--blocked-limit",
            "--ready-only",
            "--token-budget",
            "--explain-ranking",
            "--format",
          ],
        }),
        expect.objectContaining({
          command: "history activity",
          flags: ["--limit", "--after", "--full"],
        }),
        expect.objectContaining({
          command: "history",
          flags: ["--limit", "--compact", "--full", "--format"],
        }),
        expect.objectContaining({
          command: "workspace",
          intent: "Manage workspaces.",
        }),
        expect.objectContaining({
          command: "plan create",
          intent: "Create plan.",
        }),
        expect.objectContaining({
          command: "assurance run",
          intent: "Run assurance.",
        }),
      ]),
    );
    expect(
      result.command_summaries?.every(
        (summary) =>
          summary.default_max_estimated_tokens_by_format === undefined,
      ),
    ).toBe(true);
    expect(
      result.command_summaries?.find(
        (summary) => summary.command === "contracts",
      )?.intent_source,
    ).toBeUndefined();
    expect(result.output_policy).toEqual({
      token_estimate: "ceil(utf8_bytes / 4)",
      degradation_ladder: ["full", "compact", "brief", "summary", "counts"],
      allows_unbounded_opt_out: true,
    });
    expect(result.commands).toEqual([]);
    expect(JSON.stringify(result).length).toBeLessThan(40_000);

    const scoped = await runContracts(
      { command: "contracts", summary: true },
      GLOBAL_OPTIONS,
    );
    expect(scoped.command_summaries).toEqual([
      expect.objectContaining({
        command: "contracts",
        intent_source: "command",
        default_max_estimated_tokens_by_format: {
          toon: 3000,
          json: 4500,
        },
      }),
    ]);
  });

  it("publishes one meaningful intent and budget for every exact command path", async () => {
    const result = await runContracts({ full: true }, GLOBAL_OPTIONS);
    const summaries = result.command_summaries ?? [];
    expect(summaries.map((entry) => entry.command)).toEqual(
      [...result.commands].sort((left, right) => left.localeCompare(right)),
    );
    expect(new Set(summaries.map((entry) => entry.command)).size).toBe(
      result.commands.length,
    );
    for (const summary of summaries) {
      expect(summary.intent.trim().length).toBeGreaterThan(0);
      expect(summary.intent).not.toBe("Inspect flags.");
      expect(summary.default_max_estimated_tokens).toBeGreaterThan(0);
    }
    expect(
      summaries.find((entry) => entry.command === "workspace snapshot create")
        ?.intent,
    ).toBe("Create workspace snapshot.");
    expect(
      summaries.find((entry) => entry.command === "package install")?.intent,
    ).not.toBe(summaries.find((entry) => entry.command === "package")?.intent);
    expect(
      summaries.find((entry) => entry.command === "package upgrade")?.intent,
    ).toBe("Upgrade package.");
    expect(
      summaries.find((entry) => entry.command === "packages upgrade")?.intent,
    ).toBe("Upgrade packages.");
  });

  it("contracts every workspace snapshot command path", async () => {
    const inheritedFlags = [
      { flag: "--dry-run" },
      { flag: "--force" },
      { flag: "--author" },
      { flag: "--message" },
    ];
    const restoreFlags = [
      { flag: "--author" },
      { flag: "--dry-run" },
      { flag: "--force" },
      { flag: "--message" },
    ];
    for (const [command, flags] of [
      ["workspace", inheritedFlags],
      ["workspace snapshot", inheritedFlags],
      ["workspace snapshot create", []],
      ["workspace snapshot list", []],
      ["workspace snapshot inspect", []],
      ["workspace snapshot restore", restoreFlags],
      ["workspace snapshot delete", []],
    ] as const) {
      const result = await runContracts(
        { command, flagsOnly: true },
        GLOBAL_OPTIONS,
      );
      expect(result.selected.command).toBe(command);
      expect(result.command_flags).toEqual([
        expect.objectContaining({
          command,
          provider: "core",
          flags: flags.length === 0 ? [] : [...flags, {
            flag: "--output-format",
            aliases: ["--format"],
            reservation_scope: "inherited",
            value_name: "toon|json|plain",
          }],
        }),
      ]);
    }
  });

  it("summarizes aliased and namespaced commands for compact bootstrap output", () => {
    expect(
      _testOnlyContractsCommand.buildCommandSummarySurface([
        "list-open",
        "history-compact",
        "ctx",
        "completion",
        "packages",
        "guide",
        "ops",
        "reindex",
        "extension adopt-all",
        "package adopt-all",
        "workspace snapshot list",
        "mystery list",
        "mystery command",
      ]),
    ).toEqual(
      [
        ["completion", "Generate shell completions."],
        ["ctx", "Build context."],
        ["extension adopt-all", "Adopt all extensions."],
        ["guide", "Show user guides."],
        ["history-compact", "Compact history."],
        ["list-open", "List open work."],
        ["mystery command", "Run mystery command."],
        ["mystery list", "List mystery."],
        ["ops", "Run operations."],
        ["package adopt-all", "Adopt all packages."],
        ["packages", "Manage packages."],
        ["reindex", "Refresh search index."],
        ["workspace snapshot list", "List workspace snapshots."],
      ].map(([command, intent]) =>
        expect.objectContaining({ command, intent }),
      ),
    );
  });

  it("includes bounded extension flags in exact-path command summaries", () => {
    const extensionContract = {
      command: "custom list|custom ls",
      action: "custom-list",
      source: { layer: "project", name: "custom" },
      description: "List custom records.",
      intent: "List custom records.",
      arguments: [],
      flags: [{ flag: "--limit" }, { flag: "--custom-filter" }],
      examples: [],
      failure_hints: [],
    } as const;

    expect(
      _testOnlyContractsCommand.buildCommandSummarySurface(
        ["custom list", "custom ls"],
        [extensionContract],
      ),
    ).toEqual([
      expect.objectContaining({ command: "custom list", flags: ["--limit"] }),
      expect.objectContaining({ command: "custom ls", flags: ["--limit"] }),
    ]);
  });

  it("normalizes extension flag names defensively", () => {
    expect(
      _testOnlyContractsCommand.normalizeExtensionFlagName(
        " --package-flag ",
        "long",
      ),
    ).toBe("--package-flag");
    expect(
      _testOnlyContractsCommand.normalizeExtensionFlagName(" -p ", "short"),
    ).toBe("-p");
    expect(
      _testOnlyContractsCommand.normalizeExtensionFlagName("-", "short"),
    ).toBeNull();
    expect(
      _testOnlyContractsCommand.normalizeExtensionFlagName(null, "long"),
    ).toBeNull();
    expect(() =>
      _testOnlyContractsCommand.normalizeExtensionFlagName(42, "long"),
    ).toThrow("Expected string for extension flag name.");
  });

  it("rejects summary combined with another contracts projection", async () => {
    await expect(
      runContracts({ summary: true, flagsOnly: true }, GLOBAL_OPTIONS),
    ).rejects.toMatchObject<PmCliError>({
      exitCode: EXIT_CODE.USAGE,
    });
  });

  it("publishes strict MCP action contracts for docs list, add notes, and history repair", async () => {
    const schemaResult = await runContracts(
      { schemaOnly: true, full: true },
      GLOBAL_OPTIONS,
    );
    expect(schemaResult.schema?.["x-schema-version"]).toBe(
      PM_TOOL_PARAMETERS_SCHEMA_VERSION,
    );
    const actionSchemas = (schemaResult.schema?.oneOf ?? []) as Array<{
      allOf?: unknown[];
      oneOf?: unknown[];
      properties?: Record<string, unknown>;
    }>;
    const findActionSchema = (action: string) =>
      actionSchemas.find((entry) => {
        const actionProperty = entry.properties?.action as
          | { const?: string }
          | undefined;
        return actionProperty?.const === action;
      });

    const docsFlags = await runContracts(
      { command: "docs", flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(docsFlags.command_flags?.[0]?.flags).toEqual(
      expect.arrayContaining([expect.objectContaining({ flag: "--list" })]),
    );

    const addNotePrecondition = {
      if: { required: ["addNote"] },
      // eslint-disable-next-line unicorn/no-thenable -- JSON Schema conditional keyword, not a Promise-like object.
      then: { anyOf: [{ required: ["add"] }, { required: ["addGlob"] }] },
    };
    const docsSchema = findActionSchema("docs");
    expect(docsSchema?.properties).toHaveProperty("list");
    expect(docsSchema?.allOf).toEqual(
      expect.arrayContaining([addNotePrecondition]),
    );
    const filesSchema = findActionSchema("files");
    expect(filesSchema?.allOf).toEqual(
      expect.arrayContaining([addNotePrecondition]),
    );

    const historyRepairSchema = findActionSchema("history-repair");
    expect(historyRepairSchema?.oneOf).toEqual([
      { required: ["id"], not: { anyOf: [{ required: ["all"] }] } },
      {
        required: ["all"],
        not: { anyOf: [{ required: ["id"] }] },
        properties: { all: { const: true } },
      },
    ]);
  });

  it("exposes activity projection flags in the action schema", async () => {
    const result = await runContracts(
      {
        action: "activity",
        schemaOnly: true,
      },
      GLOBAL_OPTIONS,
    );
    const oneOf = (result.schema?.oneOf ?? []) as Array<{
      properties?: Record<string, unknown>;
    }>;

    expect(oneOf).toHaveLength(1);
    expect(oneOf[0]?.properties).toHaveProperty("compact");
    expect(oneOf[0]?.properties).toHaveProperty("full");
  });

  it("omits package-owned audit bypass parameters from core action schemas", async () => {
    const createResult = await runContracts(
      {
        action: "create",
        schemaOnly: true,
      },
      GLOBAL_OPTIONS,
    );
    const updateResult = await runContracts(
      {
        action: "update",
        schemaOnly: true,
      },
      GLOBAL_OPTIONS,
    );
    const createSchema = (createResult.schema?.oneOf ?? [])[0] as
      | { properties?: Record<string, unknown> }
      | undefined;
    const updateSchema = (updateResult.schema?.oneOf ?? [])[0] as
      | { properties?: Record<string, unknown> }
      | undefined;

    expect(createSchema?.properties).not.toHaveProperty(
      "allowOwnershipMetadataBypass",
    );
    expect(updateSchema?.properties).not.toHaveProperty(
      "allowOwnershipMetadataBypass",
    );
  });

  it("accepts health and validate diagnostic flags in action schemas", async () => {
    const healthResult = await runContracts(
      {
        action: "health",
        schemaOnly: true,
      },
      GLOBAL_OPTIONS,
    );
    const validateResult = await runContracts(
      {
        action: "validate",
        schemaOnly: true,
      },
      GLOBAL_OPTIONS,
    );
    const healthSchema = (healthResult.schema?.oneOf ?? [])[0] as
      | { properties?: Record<string, unknown> }
      | undefined;
    const validateSchema = (validateResult.schema?.oneOf ?? [])[0] as
      | { properties?: Record<string, unknown> }
      | undefined;

    expect(healthSchema?.properties).toEqual(
      expect.objectContaining({
        skipVectors: expect.objectContaining({ type: "boolean" }),
        skipIntegrity: expect.objectContaining({ type: "boolean" }),
        skipDrift: expect.objectContaining({ type: "boolean" }),
      }),
    );
    expect(validateSchema?.properties).toEqual(
      expect.objectContaining({
        verboseDiagnostics: expect.objectContaining({ type: "boolean" }),
      }),
    );
  });

  it("accepts init force in the action schema", async () => {
    const result = await runContracts(
      {
        action: "init",
        schemaOnly: true,
      },
      GLOBAL_OPTIONS,
    );
    const initSchema = (result.schema?.oneOf ?? [])[0] as
      | { properties?: Record<string, unknown> }
      | undefined;

    expect(initSchema?.properties).toHaveProperty("force");
  });

  it("emits a usable plan action schema for strict clients", async () => {
    const result = await runContracts(
      {
        action: "plan",
        schemaOnly: true,
      },
      GLOBAL_OPTIONS,
    );
    const oneOf = (result.schema?.oneOf ?? []) as Array<{
      required?: string[];
      properties?: Record<
        string,
        { type?: string; enum?: string[]; anyOf?: Array<{ type?: string }> }
      >;
    }>;
    const planSchema = oneOf[0];

    expect(planSchema?.required).toEqual(["action", "subcommand"]);
    expect(planSchema?.properties?.subcommand?.enum).toEqual(
      expect.arrayContaining(["create", "show", "add-step", "materialize"]),
    );
    expect(planSchema?.properties?.stepRef?.type).toBe("string");
    expect(planSchema?.properties?.reorderTo?.anyOf).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "number" })]),
    );
    expect(planSchema?.properties?.scope).toMatchObject({ type: "string" });
    expect(planSchema?.properties?.scope).not.toHaveProperty("enum");
    expect(planSchema?.properties?.mode?.enum).toEqual(
      expect.arrayContaining(["draft", "research", "approved", "completed"]),
    );
    expect(planSchema?.properties?.file?.anyOf).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "string" }),
        expect.objectContaining({ type: "array" }),
      ]),
    );
    expect(planSchema?.properties?.test?.anyOf).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "string" }),
        expect.objectContaining({ type: "array" }),
      ]),
    );
    expect(planSchema?.properties?.doc?.anyOf).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "string" }),
        expect.objectContaining({ type: "array" }),
      ]),
    );
  });

  it("includes runtime field flags for list aliases and runtime schema command metadata", async () => {
    await withTempPmPath(async (context) => {
      const settings = await readSettings(context.pmPath);
      settings.schema.fields = [
        ...(settings.schema.fields ?? []),
        {
          key: "customer_segment",
          type: "string",
          commands: ["list", "create", "update", "search"],
          cli_aliases: ["segment"],
        },
        {
          key: "single_review_stage",
          type: "string",
          commands: ["update"],
          cli_flag: "single-review-stage",
        },
        {
          key: "bulk_review_stage",
          type: "string",
          commands: ["update_many"],
          cli_flag: "bulk-review-stage",
        },
      ];
      await writeSettings(context.pmPath, settings, "settings:write");

      const listAliasContracts = await runContracts(
        { command: "list-open", flagsOnly: true },
        {
          ...GLOBAL_OPTIONS,
          path: context.pmPath,
        },
      );
      expect(listAliasContracts.command_flags?.[0]?.flags).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ flag: "--customer-segment" }),
          expect.objectContaining({ flag: "--segment" }),
        ]),
      );

      const updateManyContracts = await runContracts(
        { command: "update-many", flagsOnly: true },
        {
          ...GLOBAL_OPTIONS,
          path: context.pmPath,
        },
      );
      const updateManyFlags =
        updateManyContracts.command_flags?.[0]?.flags.map(
          (entry) => entry.flag,
        ) ?? [];
      expect(updateManyFlags).toContain("--bulk-review-stage");
      expect(updateManyFlags).not.toContain("--single-review-stage");

      const runtimeContracts = await runContracts(
        { full: true },
        {
          ...GLOBAL_OPTIONS,
          path: context.pmPath,
        },
      );
      expect(runtimeContracts.runtime_schema.fields_by_command.list).toEqual(
        expect.arrayContaining(["--customer-segment"]),
      );

      const scopedRuntimeContracts = await runContracts(
        { command: "list" },
        {
          ...GLOBAL_OPTIONS,
          path: context.pmPath,
        },
      );
      expect(
        scopedRuntimeContracts.runtime_schema.fields_by_command.list,
      ).toEqual(expect.arrayContaining(["--customer-segment"]));
      expect(
        Object.keys(scopedRuntimeContracts.runtime_schema.fields_by_command),
      ).toEqual(["list"]);
    });
  });

  it("supports runtime-only filtering without advertising optional package actions as static core actions", async () => {
    const result = await runContracts(
      {
        runtimeOnly: true,
      },
      {
        ...GLOBAL_OPTIONS,
        noExtensions: true,
      },
    );
    expect(result.selected.runtime_only).toBe(true);
    expect(result.actions ?? []).not.toContain("beads-import");
    expect(result.actions ?? []).toContain("validate");
    expect(
      (result.action_availability ?? []).every((entry) => entry.invocable),
    ).toBe(true);

    const fullResult = await runContracts(
      {},
      {
        ...GLOBAL_OPTIONS,
        noExtensions: true,
      },
    );
    expect(fullResult.actions ?? []).not.toContain("beads-import");
    expect(
      (fullResult.action_availability ?? []).some(
        (entry) => entry.action === "beads-import",
      ),
    ).toBe(false);
  });

  it("narrows action and schema scope by command filter by default", async () => {
    const result = await runContracts(
      { command: "list", runtimeOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(result.selected.command).toBe("list");
    expect(result.selected.command_scoped).toBe(true);
    expect(result.actions).toEqual(["list"]);
    expect(result.action_availability).toEqual([
      expect.objectContaining({
        action: "list",
        command_path: "list",
        cli_exposed: true,
      }),
    ]);
    expect(result.commands).toEqual(["list"]);
    expect(result.extension_contracts).toBeUndefined();
    expect(result.governance_contracts).toBeUndefined();
    expect(result.relationship_kind_contracts).toBeUndefined();
    expect(result.commander_aliases).toBeUndefined();
    const oneOf = (result.schema?.oneOf ?? []) as Array<{
      properties?: { action?: { const?: string } };
    }>;
    expect(oneOf).toHaveLength(1);
    expect(oneOf[0]?.properties?.action?.const).toBe("list");
  });

  it("keeps multi-token command action, availability, and schema projections exact", async () => {
    const itemComplete = await runContracts(
      { command: "item complete" },
      GLOBAL_OPTIONS,
    );
    expect(itemComplete.actions).toEqual([]);
    expect(itemComplete.action_availability).toEqual([]);
    expect(itemComplete.schema?.oneOf).toEqual([]);

    for (const [command, action] of [
      ["workspace snapshot create", "workspace"],
      ["plan create", "plan"],
    ] as const) {
      const result = await runContracts({ command }, GLOBAL_OPTIONS);
      expect(result.actions).toEqual([action]);
      expect(result.action_availability).toEqual([
        expect.objectContaining({ action, invocable: true }),
      ]);
      expect(
        (
          (result.schema?.oneOf ?? []) as Array<{
            properties?: { action?: { const?: string } };
          }>
        ).map((branch) => branch.properties?.action?.const),
      ).toEqual([action]);
    }
  });

  it("publishes the authoritative assurance source and trigger vocabularies", async () => {
    const result = await runContracts({ command: "assurance" }, GLOBAL_OPTIONS);
    expect(result.assurance_contracts).toEqual({
      measurement_source_kinds: [
        "items",
        "dependency_kind",
        "prose_edge_gap",
        "graph",
        "validate",
        "health",
        "history",
        "links",
        "provider",
        "derived",
      ],
      gate_triggers: [
        "pre-commit",
        "pre-push",
        "pre-merge",
        "ci",
        "pre-release",
        "post-release",
        "scheduled",
        "on-claim",
        "on-close",
      ],
    });
  });

  it("supports lightweight flags-only and availability-only projections", async () => {
    const flagsOnly = await runContracts(
      { command: "update", flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(flagsOnly.selected.flags_only).toBe(true);
    expect(flagsOnly.selected.availability_only).toBe(false);
    expect(flagsOnly.command_flags?.map((entry) => entry.command)).toEqual([
      "update",
    ]);
    expect(flagsOnly.schema).toBeUndefined();
    expect(flagsOnly.actions).toBeUndefined();
    expect(flagsOnly.action_availability).toBeUndefined();
    expect(flagsOnly.commander_aliases).toBeUndefined();

    const appendFlags = await runContracts(
      { command: "append", flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(appendFlags.command_flags?.[0]?.flags).toEqual(
      expect.arrayContaining([expect.objectContaining({ flag: "--body" })]),
    );

    const createFlags = await runContracts(
      { command: "create", flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    const createAcceptanceFlag = createFlags.command_flags?.[0]?.flags.find(
      (entry) => entry.flag === "--acceptance-criteria",
    );
    expect(createAcceptanceFlag?.aliases).toEqual(
      expect.arrayContaining(["--acceptance_criteria"]),
    );
    expect(
      createFlags.command_flags?.[0]?.flags.some(
        (entry) => entry.flag === "--acceptance_criteria",
      ),
    ).toBe(false);

    const updateFlags = await runContracts(
      { command: "update", flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    const updateWhyNowFlag = updateFlags.command_flags?.[0]?.flags.find(
      (entry) => entry.flag === "--why-now",
    );
    expect(updateWhyNowFlag?.aliases).toEqual(
      expect.arrayContaining(["--why_now"]),
    );
    expect(
      updateFlags.command_flags?.[0]?.flags.some(
        (entry) => entry.flag === "--why_now",
      ),
    ).toBe(false);

    const initFlags = await runContracts(
      { command: "init", flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    const initDefaultsFlag = initFlags.command_flags?.[0]?.flags.find(
      (entry) => entry.flag === "--defaults",
    );
    expect(initDefaultsFlag).toMatchObject({
      flag: "--defaults",
      short: "-y",
    });
    expect(initDefaultsFlag?.aliases).toEqual(
      expect.arrayContaining(["--yes"]),
    );
    expect(
      initFlags.command_flags?.[0]?.flags.some(
        (entry) => entry.flag === "--yes",
      ),
    ).toBe(false);
    expect(
      initFlags.command_flags?.[0]?.flags.some(
        (entry) => entry.flag === "--verbose",
      ),
    ).toBe(true);
    expect(
      initFlags.command_flags?.[0]?.flags.some(
        (entry) => entry.flag === "--type-preset",
      ),
    ).toBe(true);

    const schemaAction = await runContracts(
      { action: "schema", schemaOnly: true },
      GLOBAL_OPTIONS,
    );
    const schemaBranch = (schemaAction.schema?.oneOf ?? [])[0] as
      | { required?: string[]; properties?: Record<string, unknown> }
      | undefined;
    expect(schemaBranch?.required).toEqual(["action", "subcommand"]);
    expect(schemaBranch?.properties?.name).toBeDefined();
    expect(schemaBranch).toMatchObject({
      allOf: expect.arrayContaining([
        expect.objectContaining({
          if: {
            properties: { subcommand: { const: "show" } },
            required: ["subcommand"],
          },
          // eslint-disable-next-line unicorn/no-thenable -- JSON Schema conditional keyword, not a Promise-like object.
          then: { required: ["name"] },
        }),
      ]),
    });

    const activityFlags = await runContracts(
      { command: "activity", flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(activityFlags.command_flags?.[0]?.flags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ flag: "--id" }),
        expect.objectContaining({ flag: "--op" }),
        expect.objectContaining({ flag: "--author" }),
        expect.objectContaining({ flag: "--from" }),
        expect.objectContaining({ flag: "--to" }),
        expect.objectContaining({ flag: "--stream" }),
      ]),
    );

    const compactFlags = await runContracts(
      { flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(compactFlags.commands).toContain("context");
    expect(compactFlags.commands).toContain("package");
    expect(compactFlags.commands).toContain("ctx");
    expect(compactFlags.commands).not.toContain("extension");
    expect(compactFlags.commands).toContain("packages");
    expect(compactFlags.commands).not.toContain("install");
    expect(
      compactFlags.command_flags?.some((entry) => entry.command === "ctx"),
    ).toBe(true);
    expect(
      compactFlags.command_flags?.some(
        (entry) => entry.command === "extension",
      ),
    ).toBe(false);
    expect(
      compactFlags.command_flags?.some((entry) => entry.command === "packages"),
    ).toBe(true);
    expect(
      compactFlags.command_flags?.some((entry) => entry.command === "install"),
    ).toBe(false);
    expect(compactFlags.command_aliases).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ canonical: "context", aliases: ["ctx"] }),
        expect.objectContaining({
          canonical: "package",
          aliases: ["extension", "packages"],
        }),
      ]),
    );

    const selectedAliasFlags = await runContracts(
      { command: "ctx", flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(selectedAliasFlags.commands).toEqual(["ctx"]);
    expect(
      selectedAliasFlags.command_flags?.map((entry) => entry.command),
    ).toEqual(["ctx"]);

    const installFlags = await runContracts(
      { command: "install", flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(installFlags.command_flags?.[0]?.flags).toEqual([
      { flag: "--dry-run" },
      { flag: "--project" },
      { flag: "--local" },
      { flag: "--global" },
      { flag: "--gh" },
      { flag: "--github" },
      { flag: "--ref" },
      { flag: "--output-format", aliases: ["--format"], reservation_scope: "inherited", value_name: "toon|json|plain" },
    ]);
    expect(
      installFlags.command_flags?.[0]?.flags.some(
        (entry) => entry.flag === "--doctor" || entry.flag === "--init",
      ),
    ).toBe(false);

    const commandFlagParityChecks: Array<{ command: string; flags: string[] }> =
      [
        {
          command: "create",
          flags: [
            "--acceptance-criteria",
            "--definition-of-ready",
            "--blocked-by",
            "--why-now",
            "--customer-impact",
          ],
        },
        {
          command: "update",
          flags: [
            "--acceptance-criteria",
            "--definition-of-ready",
            "--blocked-by",
            "--why-now",
            "--customer-impact",
          ],
        },
        {
          command: "update-many",
          flags: [
            "--acceptance-criteria",
            "--definition-of-ready",
            "--why-now",
            "--customer-impact",
          ],
        },
        {
          command: "comments",
          flags: [
            "--add",
            "--stdin",
            "--file",
            "--edit",
            "--delete",
            "--limit",
            "--author",
            "--message",
            "--force",
          ],
        },
        {
          command: "notes",
          flags: ["--add", "--limit", "--author", "--message", "--force"],
        },
        {
          command: "learnings",
          flags: ["--add", "--limit", "--author", "--message", "--force"],
        },
        {
          command: "files",
          flags: [
            "--add",
            "--add-glob",
            "--note",
            "--list",
            "--append-stable",
            "--validate-paths",
          ],
        },
        {
          command: "docs",
          flags: [
            "--add",
            "--add-glob",
            "--note",
            "--list",
            "--validate-paths",
          ],
        },
        {
          command: "history",
          flags: ["--limit", "--compact", "--full", "--diff", "--verify"],
        },
        {
          command: "history-compact",
          flags: ["--before", "--dry-run", "--author", "--message", "--force"],
        },
        {
          command: "history-redact",
          flags: [
            "--literal",
            "--regex",
            "--replacement",
            "--dry-run",
            "--author",
            "--message",
            "--force",
          ],
        },
        {
          command: "plan",
          flags: [
            "--title",
            "--scope",
            "--harness",
            "--mode",
            "--resume-context",
            "--step-title",
            "--step",
            "--step-status",
            "--step-evidence",
            "--depends-on",
            "--link",
            "--link-kind",
            "--depth",
            "--steps",
            "--materialize-type",
            "--decision-text",
            "--discovery-text",
            "--validation-text",
            "--allow-multiple-active",
            "--promote-to-item-dep",
            "--author",
            "--message",
            "--force",
          ],
        },
        {
          command: "config",
          flags: ["--criterion", "--clear-criteria", "--format", "--policy"],
        },
        {
          command: "init",
          flags: [
            "--preset",
            "--defaults",
            "--author",
            "--agent-guidance",
            "--with-packages",
          ],
        },
        { command: "restore", flags: ["--author", "--message", "--force"] },
        {
          command: "delete",
          flags: ["--dry-run", "--author", "--message", "--force"],
        },
        {
          command: "test",
          flags: [
            "--run",
            "--background",
            "--pm-context",
            "--override-linked-pm-context",
            "--fail-on-empty-test-run",
            "--check-context",
            "--auto-pm-context",
          ],
        },
        {
          command: "test-all",
          flags: [
            "--status",
            "--limit",
            "--offset",
            "--background",
            "--pm-context",
            "--override-linked-pm-context",
            "--fail-on-empty-test-run",
            "--check-context",
            "--auto-pm-context",
          ],
        },
        { command: "gc", flags: ["--dry-run", "--scope"] },
        {
          command: "list-open",
          flags: [
            "--compact",
            "--brief",
            "--full",
            "--fields",
            "--include-body",
          ],
        },
        {
          command: "search",
          flags: [
            "--mode",
            "--semantic",
            "--hybrid",
            "--semantic-weight",
            "--include-linked",
          ],
        },
        {
          command: "extension",
          flags: [
            "--init",
            "--capability",
            "--install",
            "--doctor",
            "--catalog",
            "--runtime-probe",
            "--strict-exit",
          ],
        },
        {
          command: "package",
          flags: [
            "--init",
            "--capability",
            "--install",
            "--doctor",
            "--catalog",
            "--runtime-probe",
            "--strict-exit",
          ],
        },
        {
          command: "packages install",
          flags: ["--gh", "--github", "--ref", "--project", "--global"],
        },
        {
          command: "package catalog",
          flags: ["--fields", "--project", "--global"],
        },
        {
          command: "package upgrade",
          flags: [
            "--dry-run",
            "--cli-only",
            "--packages-only",
            "--repair",
            "--tag",
          ],
        },
        {
          command: "install",
          flags: ["--gh", "--github", "--ref", "--project", "--global"],
        },
        {
          command: "upgrade",
          flags: [
            "--dry-run",
            "--cli-only",
            "--packages-only",
            "--repair",
            "--tag",
          ],
        },
        {
          command: "update-many",
          flags: [
            "--filter-status",
            "--dry-run",
            "--rollback",
            "--no-checkpoint",
            "--dep",
            "--replace-tests",
            "--clear-docs",
            "--clear-events",
          ],
        },
        {
          command: "validate",
          flags: [
            "--check-metadata",
            "--metadata-profile",
            "--check-lifecycle",
            "--check-stale-blockers",
            "--dependency-cycle-severity",
            "--verbose-file-lists",
            "--verbose-diagnostics",
          ],
        },
        {
          command: "health",
          flags: [
            "--check-only",
            "--no-refresh",
            "--refresh-vectors",
            "--verbose-stale-items",
            "--brief",
            "--summary",
            "--skip-vectors",
            "--skip-integrity",
            "--skip-drift",
            "--full",
          ],
        },
      ];
    for (const check of commandFlagParityChecks) {
      const parityResult = await runContracts(
        { command: check.command, flagsOnly: true },
        GLOBAL_OPTIONS,
      );
      expect(parityResult.command_flags?.[0]?.flags).toEqual(
        expect.arrayContaining(
          check.flags.map((flag) => expect.objectContaining({ flag })),
        ),
      );
      if (check.command === "plan") {
        expect(parityResult.command_flags?.[0]?.flags).toEqual(
          expect.arrayContaining([
            // pm-6mit: --step is a standalone Commander collect repeatable (no
            // longer an alias of --step-title).
            expect.objectContaining({
              flag: "--step-title",
              aliases: expect.arrayContaining(["--step_title"]),
            }),
            expect.objectContaining({ flag: "--step" }),
          ]),
        );
      }
    }

    const availabilityOnly = await runContracts(
      { command: "update", availabilityOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(availabilityOnly.selected.flags_only).toBe(false);
    expect(availabilityOnly.selected.availability_only).toBe(true);
    expect(availabilityOnly.actions).toEqual(["update", "update-many"]);
    expect(availabilityOnly.action_availability).toEqual([
      expect.objectContaining({
        action: "update",
        command_path: "update",
        cli_exposed: true,
      }),
      expect.objectContaining({
        action: "update-many",
        command_path: "update many|update-many",
        cli_exposed: true,
      }),
    ]);
    expect(availabilityOnly.schema).toBeUndefined();
    expect(availabilityOnly.command_flags).toBeUndefined();
    expect(availabilityOnly.commander_aliases).toBeUndefined();

    const optionalActionAvailability = await runContracts(
      { action: "calendar", availabilityOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(optionalActionAvailability.actions).toEqual(["calendar"]);
    expect(optionalActionAvailability.action_availability).toEqual([
      expect.objectContaining({
        action: "calendar",
        command_path: "calendar|cal",
        disabled_reason: "optional_package_not_installed:calendar",
      }),
    ]);

    const optionalRootCommandAvailability = await runContracts(
      { command: "templates", availabilityOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(optionalRootCommandAvailability.actions).toEqual(["templates-list"]);
    expect(optionalRootCommandAvailability.action_availability).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "templates-list",
          disabled_reason: "optional_package_not_installed:templates",
        }),
      ]),
    );
  });

  it("scopes command_flags by action when no command filter is provided", async () => {
    const commentsAction = await runContracts(
      { action: "comments", flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(commentsAction.commands).toEqual(["comments", "item comments"]);
    expect(commentsAction.command_flags?.map((entry) => entry.command)).toEqual(
      ["comments", "item comments"],
    );
    expect(commentsAction.command_flags?.[0]?.flags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ flag: "--stdin" }),
        expect.objectContaining({ flag: "--file" }),
      ]),
    );

    const assuranceAction = await runContracts(
      { action: "assurance", flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(assuranceAction.command_flags).toEqual([
      expect.objectContaining({
        command: "assurance",
        provider: "core",
        flags: expect.arrayContaining([
          expect.objectContaining({ flag: "--definition", value_name: "json" }),
          expect.objectContaining({ flag: "--trigger", value_name: "value" }),
          expect.objectContaining({ flag: "--tree", value_name: "value" }),
          expect.objectContaining({ flag: "--gate", value_name: "id" }),
          expect.objectContaining({ flag: "--limit", value_name: "number" }),
          expect.objectContaining({ flag: "--dry-run" }),
          expect.objectContaining({ flag: "--author", value_name: "value" }),
          expect.objectContaining({ flag: "--message", value_name: "value" }),
        ]),
      }),
    ]);
  });

  it("rejects conflicting contracts projection flags", async () => {
    await expect(
      runContracts({ schemaOnly: true, flagsOnly: true }, GLOBAL_OPTIONS),
    ).rejects.toMatchObject<PmCliError>({
      exitCode: EXIT_CODE.USAGE,
    });
    await expect(
      runContracts({ flagsOnly: true, availabilityOnly: true }, GLOBAL_OPTIONS),
    ).rejects.toMatchObject<PmCliError>({
      exitCode: EXIT_CODE.USAGE,
    });
  });

  it("reports lifecycle action command-path discoverability metadata", async () => {
    const result = await runContracts({ action: "start-task" }, GLOBAL_OPTIONS);
    expect(result.actions).toEqual(["start-task"]);
    expect(result.action_availability).toEqual([
      expect.objectContaining({
        action: "start-task",
        command_path: "start-task",
        cli_exposed: true,
      }),
    ]);
  });

  it("preserves command contracts for an explicitly selected deprecated action", async () => {
    const result = await runContracts(
      { action: "list-open", flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(result.commands).toEqual(["list-open"]);
    expect(result.command_flags).toEqual([
      expect.objectContaining({ command: "list-open" }),
    ]);
  });

  it("rejects optional package actions from the static SDK schema when the package command is not installed", async () => {
    await expect(
      runContracts(
        {
          action: "beads-import",
          runtimeOnly: true,
          schemaOnly: true,
        },
        {
          ...GLOBAL_OPTIONS,
          noExtensions: true,
        },
      ),
    ).rejects.toMatchObject<PmCliError>({
      exitCode: EXIT_CODE.USAGE,
    });

    await expect(
      runContracts(
        {
          action: "calendar",
          runtimeOnly: true,
          schemaOnly: true,
        },
        {
          ...GLOBAL_OPTIONS,
          noExtensions: true,
        },
      ),
    ).rejects.toMatchObject<PmCliError>({
      exitCode: EXIT_CODE.USAGE,
    });

    await expect(
      runContracts(
        {
          action: "templates-save",
          runtimeOnly: true,
          schemaOnly: true,
        },
        {
          ...GLOBAL_OPTIONS,
          noExtensions: true,
        },
      ),
    ).rejects.toMatchObject<PmCliError>({
      exitCode: EXIT_CODE.USAGE,
    });
  });

  it("keeps installed extension actions visible in runtime-only mode", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: context.pmPath,
        placement: "projectRoot",
        directory: "beads-contract-action",
        manifest: {
          name: "beads-contract-action",
          version: "1.0.0",
          entry: "./index.mjs",
          capabilities: ["commands", "schema"],
        },
        entryFilename: "index.mjs",
        entrySource: [
          "export default {",
          "  activate(api) {",
          "    api.registerCommand({",
          "      name: 'beads import',",
          "      action: 'beads-import',",
          "      flags: [{ long: '--file', value_name: 'path', value_type: 'string' }],",
          "      run: () => ({ ok: true }),",
          "    });",
          "  },",
          "};",
          "",
        ].join("\n"),
      });

      const result = await runContracts(
        {
          action: "beads-import",
          runtimeOnly: true,
          schemaOnly: true,
        },
        {
          ...GLOBAL_OPTIONS,
          path: context.pmPath,
        },
      );
      expect(result.actions).toEqual(["beads-import"]);
      expect(result.action_availability).toEqual([
        {
          action: "beads-import",
          invocable: true,
          available: true,
          requires_extension: true,
          provider: "extension",
          disabled_reason: null,
          command_path: "beads import",
          cli_exposed: true,
          policy_state: {
            mode: "off",
            trust_mode: "off",
            default_sandbox_profile: "none",
          },
        },
      ]);
      const oneOf = (result.schema?.oneOf ?? []) as Array<{
        properties?: { action?: { const?: string } };
      }>;
      expect(oneOf).toHaveLength(1);
      expect(oneOf[0]?.properties?.action?.const).toBe("beads-import");
    });
  });

  it("does not synthesize optional package action availability when extension runtime probing fails before activation", async () => {
    await withTempPmPath(async (context) => {
      const settingsPath = path.join(context.pmPath, "settings.json");
      await rm(settingsPath, { force: true });
      await mkdir(settingsPath, { recursive: true });

      const result = await runContracts(
        {},
        {
          ...GLOBAL_OPTIONS,
          path: context.pmPath,
        },
      );

      expect(result.actions ?? []).not.toContain("beads-import");
      expect(
        (result.action_availability ?? []).some(
          (entry) => entry.action === "beads-import",
        ),
      ).toBe(false);
    });
  });

  it("publishes the loader's override claimants and inventory declarations (pm-j5za12)", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: context.pmPath,
        placement: "projectRoot",
        directory: "ownership-facts",
        manifest: {
          name: "ownership-facts",
          version: "1.0.0",
          entry: "./index.mjs",
          capabilities: ["commands"],
          activation: { commands: ["facts run"] },
          contributions: { schema_version: 1, commands: ["facts run", "facts hidden"] },
        },
        entryFilename: "index.mjs",
        entrySource: [
          "export default {",
          "  activate(api) {",
          "    api.registerCommand({ name: 'facts run', action: 'facts-run', run: () => ({ ok: true }) });",
          "    api.registerCommand({ name: 'facts hidden', action: 'facts-hidden', run: () => ({ ok: true }) });",
          "    api.registerCommand('facts run', () => ({ overridden: true }));",
          "  },",
          "};",
          "",
        ].join("\n"),
      });

      const result = await runContracts({ full: true }, { ...GLOBAL_OPTIONS, path: context.pmPath });
      const entries = (result.extension_commands ?? []) as Array<Record<string, unknown>>;
      const byCommand = new Map(entries.map((entry) => [entry.command, entry]));
      // The override on a path with a handler is the loader's overlap collision.
      expect(byCommand.get("facts run")).toMatchObject({
        source: { layer: "project", name: "ownership-facts" },
        override_sources: [{ layer: "project", name: "ownership-facts" }],
      });
      expect(byCommand.get("facts run")).not.toHaveProperty("inventory_declared");
      // The activation list excludes the second path, so no inventory declares it.
      expect(byCommand.get("facts hidden")).toMatchObject({ inventory_declared: false });
      expect(byCommand.get("facts hidden")).not.toHaveProperty("override_sources");
    });
  });

  it("merges active extension command/action schemas into contracts output", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: context.pmPath,
        placement: "projectRoot",
        directory: "migrate-asset-contracts",
        manifest: {
          name: "migrate-asset-contracts",
          version: "1.0.0",
          entry: "./index.mjs",
          capabilities: ["commands", "schema"],
        },
        entryFilename: "index.mjs",
        entrySource: [
          "export default {",
          "  activate(api) {",
          "    api.registerCommand({",
          "      name: 'migrate-asset',",
          "      action: 'migrate-asset',",
          "      description: 'Migrate asset payloads to the current schema version.',",
          "      intent: 'Validate and migrate asset payloads before writing output.',",
          "      examples: [",
          "        'pm migrate-asset --source assets/source.json --target assets/output.json'",
          "      ],",
          "      failure_hints: [",
          "        'Ensure --source points to an existing readable file.'",
          "      ],",
          "      arguments: [",
          "        { name: 'assetId', required: false, description: 'Optional asset identifier override.' }",
          "      ],",
          "      flags: [",
          "        { long: '--source', value_name: 'path', required: true, description: 'Source asset payload path.' },",
          "        { long: '--target', value_name: 'path', description: 'Destination payload path.' },",
          "        { long: '--dry-run', description: 'Preview migration only.' }",
          "      ],",
          "      run: (context) => ({",
          "        command: context.command,",
          "        options: context.options,",
          "      }),",
          "    });",
          "  },",
          "};",
          "",
        ].join("\n"),
      });

      const result = await runContracts(
        {
          action: "migrate-asset",
          command: "migrate-asset",
          full: true,
        },
        {
          ...GLOBAL_OPTIONS,
          path: context.pmPath,
        },
      );

      expect(result.actions).toEqual(["migrate-asset"]);
      expect(result.commands).toEqual(["migrate-asset"]);
      expect(result.action_availability).toEqual([
        expect.objectContaining({
          action: "migrate-asset",
          provider: "extension",
          requires_extension: true,
          invocable: true,
          available: true,
          disabled_reason: null,
        }),
      ]);
      expect(result.extension_commands).toEqual([
        expect.objectContaining({
          command: "migrate-asset",
          action: "migrate-asset",
          source: {
            layer: "project",
            name: "migrate-asset-contracts",
          },
          description: "Migrate asset payloads to the current schema version.",
          intent: "Validate and migrate asset payloads before writing output.",
          arguments: [
            {
              name: "assetId",
              required: false,
              variadic: false,
              description: "Optional asset identifier override.",
            },
          ],
          flags: [
            {
              flag: "--source",
              description: "Source asset payload path.",
              required: true,
              value_name: "path",
              value_type: "string",
              value_arity: "required",
            },
            {
              flag: "--target",
              description: "Destination payload path.",
              value_name: "path",
              value_type: "string",
              value_arity: "required",
            },
            { flag: "--dry-run", description: "Preview migration only.", value_arity: "none" },
          ],
          examples: [
            "pm migrate-asset --source assets/source.json --target assets/output.json",
          ],
          failure_hints: [
            "Ensure --source points to an existing readable file.",
          ],
        }),
      ]);
      expect(result.command_flags).toEqual([
        expect.objectContaining({
          command: "migrate-asset",
          provider: "extension",
          flags: [
            {
              flag: "--source",
              description: "Source asset payload path.",
              required: true,
              value_name: "path",
              value_type: "string",
              value_arity: "required",
              owner: "extension",
              sdk_option: "source",
            },
            {
              flag: "--target",
              description: "Destination payload path.",
              value_name: "path",
              value_type: "string",
              value_arity: "required",
              owner: "extension",
              sdk_option: "target",
            },
            { flag: "--dry-run", description: "Preview migration only.", value_arity: "none", owner: "extension", sdk_option: "dryRun" },
          ],
          // pm-gh1666: host flags the command inherits, without read-output controls (no read_output declared).
          inherited_flags: expect.arrayContaining([
            expect.objectContaining({ flag: "--json", owner: "host", value_arity: "none" }),
            expect.objectContaining({ flag: "--pm-path", owner: "host", value_name: "path" }),
          ]),
          extension_sources: [
            {
              layer: "project",
              name: "migrate-asset-contracts",
            },
          ],
        }),
      ]);
      expect(result.command_summaries).toEqual([
        expect.objectContaining({
          command: "migrate-asset",
          intent: "Validate and migrate asset payloads before writing output.",
          intent_source: "command",
        }),
      ]);

      const oneOf = (result.schema?.oneOf ?? []) as Array<{
        properties?: {
          action?: { const?: string };
          assetId?: unknown;
          source?: unknown;
          target?: unknown;
          dryRun?: unknown;
        };
        ["x-extension-source"]?: { layer?: string; name?: string } | null;
        ["x-extension-commands"]?: string[];
      }>;
      const migrateBranch = oneOf.find(
        (entry) => entry.properties?.action?.const === "migrate-asset",
      );
      expect(migrateBranch).toBeDefined();
      // Positional arguments and string-valued flags both surface as plain
      // string schema properties carrying the contract description.
      expect(migrateBranch?.properties?.assetId).toMatchObject({
        type: "string",
        description: "Optional asset identifier override.",
      });
      expect(migrateBranch?.properties?.target).toMatchObject({
        type: "string",
        description: "Destination payload path.",
      });
      expect(migrateBranch?.properties?.source).toMatchObject({
        type: "string",
      });
      expect(migrateBranch?.properties?.dryRun).toMatchObject({
        type: "boolean",
      });
      expect(
        (migrateBranch as { required?: string[] } | undefined)?.required,
      ).toContain("source");
      expect(migrateBranch?.["x-extension-source"]).toEqual({
        layer: "project",
        name: "migrate-asset-contracts",
      });
      expect(migrateBranch?.["x-extension-commands"]).toEqual([
        "migrate-asset",
      ]);
    });
  });

  it("discloses extension-description fallback intent provenance", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: context.pmPath,
        placement: "projectRoot",
        directory: "description-intent-contract",
        manifest: {
          name: "description-intent-contract",
          version: "1.0.0",
          entry: "./index.mjs",
          capabilities: ["commands"],
        },
        entryFilename: "index.mjs",
        entrySource: [
          "export default {",
          "  activate(api) {",
          "    api.registerCommand({",
          "      name: 'describe-only',",
          "      description: 'Describe package-owned context without an explicit intent.',",
          "      run: () => ({ ok: true }),",
          "    });",
          "  },",
          "};",
          "",
        ].join("\n"),
      });

      const result = await runContracts(
        { summary: true },
        { ...GLOBAL_OPTIONS, path: context.pmPath },
      );
      expect(result.command_summaries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            command: "describe-only",
            intent:
              "Describe package-owned context without an explicit intent.",
            intent_source: "description",
          }),
        ]),
      );
    });
  });

  it("keeps extension command aliases selectable in command-scoped output", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: context.pmPath,
        placement: "projectRoot",
        directory: "alias-contracts",
        name: "alias-contracts",
        manifest: {
          name: "alias-contracts",
          version: "1.0.0",
          entry: "./index.mjs",
          capabilities: ["commands", "schema"],
        },
        entryFilename: "index.mjs",
        entrySource: [
          "const flags = [{ long: '--label', list: true, value_type: 'string' }];",
          "export default {",
          "  activate(api) {",
          "    api.registerCommand({ name: 'alias primary', action: 'alias-action', flags, run: () => ({ ok: true }) });",
          "    api.registerCommand({ name: 'alias alt', action: 'alias-action', flags, run: () => ({ ok: true }) });",
          "  },",
          "};",
          "",
        ].join("\n"),
      });

      const result = await runContracts(
        { command: "alias alt" },
        {
          ...GLOBAL_OPTIONS,
          path: context.pmPath,
        },
      );

      expect(result.extension_commands).toEqual([
        expect.objectContaining({
          command: "alias alt",
          action: "alias-action",
          flags: [expect.objectContaining({ flag: "--label", list: true })],
        }),
      ]);
      const oneOf = (result.schema?.oneOf ?? []) as Array<{
        properties?: Record<string, unknown>;
      }>;
      const aliasBranch = oneOf.find(
        (entry) =>
          (entry.properties?.action as { const?: string } | undefined)
            ?.const === "alias-action",
      );
      expect(aliasBranch?.properties?.label).toMatchObject({ type: "array" });
    });
  });

  it("deduplicates extension schema branches by action while preserving command aliases", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: context.pmPath,
        placement: "projectRoot",
        directory: "alias-action-contracts",
        manifest: {
          name: "alias-action-contracts",
          version: "1.0.0",
          entry: "./index.mjs",
          capabilities: ["commands", "schema"],
        },
        entryFilename: "index.mjs",
        entrySource: [
          "const flags = [{ long: '--view', value_name: 'value', value_type: 'string', description: 'View.' }];",
          "export default {",
          "  activate(api) {",
          "    api.registerCommand({ name: 'alias-main', action: 'alias-action', flags, run: () => ({ ok: true }) });",
          "    api.registerCommand({ name: 'alias-short', action: 'alias-action', flags, run: () => ({ ok: true }) });",
          "  },",
          "};",
          "",
        ].join("\n"),
      });

      const result = await runContracts(
        { action: "alias-action", schemaOnly: true },
        { ...GLOBAL_OPTIONS, path: context.pmPath },
      );
      const branches = (result.schema?.oneOf ?? []) as Array<{
        properties?: { action?: { const?: string }; view?: unknown };
        ["x-extension-commands"]?: string[];
      }>;
      expect(
        branches.filter(
          (branch) => branch.properties?.action?.const === "alias-action",
        ),
      ).toHaveLength(1);
      expect(branches[0]?.["x-extension-commands"]).toEqual([
        "alias-main",
        "alias-short",
      ]);
      expect(branches[0]?.properties?.view).toMatchObject({ type: "string" });
    });
  });

  it("rejects command namespace roots and suggests concrete child commands", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: context.pmPath,
        placement: "projectRoot",
        directory: "changelog-namespace-contracts",
        manifest: {
          name: "changelog-namespace-contracts",
          version: "1.0.0",
          entry: "./index.mjs",
          capabilities: ["commands", "schema"],
        },
        entryFilename: "index.mjs",
        entrySource: [
          "export default {",
          "  activate(api) {",
          "    api.registerCommand({",
          "      name: 'changelog generate',",
          "      action: 'changelog-generate',",
          "      flags: [{ long: '--output', value_name: 'file', value_type: 'string' }],",
          "      run: () => ({ ok: true }),",
          "    });",
          "    api.registerCommand({",
          "      name: 'changelog export',",
          "      action: 'changelog-export',",
          "      flags: [{ long: '--format', value_name: 'format', value_type: 'string' }],",
          "      run: () => ({ ok: true }),",
          "    });",
          "  },",
          "};",
          "",
        ].join("\n"),
      });

      await expect(
        runContracts(
          { command: "changelog", flagsOnly: true },
          { ...GLOBAL_OPTIONS, path: context.pmPath },
        ),
      ).rejects.toMatchObject<PmCliError>({
        message:
          'Command "changelog" is a command namespace. Choose a concrete child command: changelog export, changelog generate.',
        exitCode: EXIT_CODE.USAGE,
        context: expect.objectContaining({
          code: "command_namespace",
          required:
            "Use a concrete child command path listed under this namespace.",
          why: expect.stringContaining(
            "command flag contracts belong to executable child commands",
          ),
          examples: expect.arrayContaining([
            'pm contracts --command "changelog export" --flags-only --json',
            'pm contracts --command "changelog generate" --flags-only --json',
          ]),
          recovery: expect.objectContaining({
            suggested_retry:
              'pm contracts --command "changelog export" --flags-only --json',
            fallback_candidates: expect.arrayContaining([
              {
                source: "command_namespace",
                command:
                  'pm contracts --command "changelog generate" --flags-only --json',
                reason: "Child command under changelog",
              },
            ]),
          }),
        }),
      });

      const childResult = await runContracts(
        { command: "changelog generate", flagsOnly: true },
        { ...GLOBAL_OPTIONS, path: context.pmPath },
      );
      expect(childResult.command_flags).toEqual([
        expect.objectContaining({
          command: "changelog generate",
          provider: "extension",
          flags: [expect.objectContaining({ flag: "--output" })],
        }),
      ]);
    });
  });

  it("caps command namespace suggestions for large extension command groups", async () => {
    await withTempPmPath(async (context) => {
      const commandRegistrations = Array.from(
        { length: 25 },
        (_entry, index) => {
          const suffix = String(index).padStart(2, "0");
          return [
            "    api.registerCommand({",
            `      name: 'bulk action-${suffix}',`,
            `      action: 'bulk-action-${suffix}',`,
            "      flags: [{ long: '--target', value_name: 'id', value_type: 'string' }],",
            "      run: () => ({ ok: true }),",
            "    });",
          ].join("\n");
        },
      );
      await writeTestExtension({
        root: context.pmPath,
        placement: "projectRoot",
        directory: "bulk-namespace-contracts",
        manifest: {
          name: "bulk-namespace-contracts",
          version: "1.0.0",
          entry: "./index.mjs",
          capabilities: ["commands", "schema"],
        },
        entryFilename: "index.mjs",
        entrySource: [
          "export default {",
          "  activate(api) {",
          ...commandRegistrations,
          "  },",
          "};",
          "",
        ].join("\n"),
      });

      let thrown: unknown;
      try {
        await runContracts(
          { command: "bulk", flagsOnly: true },
          { ...GLOBAL_OPTIONS, path: context.pmPath },
        );
      } catch (error: unknown) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(PmCliError);
      if (!(thrown instanceof PmCliError)) {
        throw new Error("Expected runContracts to throw PmCliError");
      }
      const error = thrown;
      const errorContext = error.context as {
        recovery?: {
          fallback_candidates?: Array<{ command: string }>;
        };
      };
      expect(error.message).toContain("bulk action-00");
      expect(error.message).toContain("bulk action-09");
      expect(error.message).toContain("and 15 more");
      expect(error.message).not.toContain("bulk action-10");
      expect(errorContext.recovery?.fallback_candidates).toHaveLength(20);
      expect(errorContext.recovery?.fallback_candidates?.at(0)?.command).toBe(
        'pm contracts --command "bulk action-00" --flags-only --json',
      );
      expect(errorContext.recovery?.fallback_candidates?.at(-1)?.command).toBe(
        'pm contracts --command "bulk action-19" --flags-only --json',
      );
    });
  });

  it("rejects unknown action and command filters", async () => {
    await expect(
      runContracts({ action: "unknown-action" }, GLOBAL_OPTIONS),
    ).rejects.toMatchObject<PmCliError>({
      message: 'Unknown action: "unknown-action".',
      exitCode: EXIT_CODE.USAGE,
    });
    await expect(
      runContracts({ command: "unknown-command" }, GLOBAL_OPTIONS),
    ).rejects.toMatchObject<PmCliError>({
      message: 'Unknown command: "unknown-command".',
      exitCode: EXIT_CODE.USAGE,
      context: expect.objectContaining({
        code: "unknown_command",
        required: expect.any(String),
        why: expect.any(String),
        examples: expect.arrayContaining(["pm contracts --flags-only --json"]),
        nextSteps: expect.arrayContaining([expect.any(String)]),
        recovery: expect.objectContaining({
          suggested_retry: "pm contracts --flags-only --json",
        }),
      }),
    });
    await expect(
      runContracts(
        { command: "calendar" },
        { ...GLOBAL_OPTIONS, path: "/tmp/pm-contracts-no-calendar" },
      ),
    ).rejects.toMatchObject<PmCliError>({
      message: expect.stringContaining("pm package install calendar --project"),
      exitCode: EXIT_CODE.USAGE,
      context: expect.objectContaining({
        code: "unknown_command",
        required: expect.any(String),
        why: expect.any(String),
        examples: expect.arrayContaining(["pm package install calendar --project"]),
        nextSteps: expect.arrayContaining([expect.any(String)]),
        recovery: expect.objectContaining({
          suggested_retry: "pm package install calendar --project",
        }),
      }),
    });
  });

  it("rejects action and command filters that do not map to each other", async () => {
    await expect(
      runContracts({ command: "create", action: "update" }, GLOBAL_OPTIONS),
    ).rejects.toMatchObject<PmCliError>({
      message:
        'Action "update" is not mapped to command "create" in contracts output.',
      exitCode: EXIT_CODE.USAGE,
    });
  });

  it("snapshots the MCP tool surface in full output only (pm-4os2)", async () => {
    const fullResult = await runContracts({ full: true }, GLOBAL_OPTIONS);
    expect(fullResult.mcp_tools).toEqual(buildMcpToolContracts());

    const names = (fullResult.mcp_tools ?? []).map((tool) => tool.name);
    // Sorted, unique, and inclusive of the workspace-configuration narrow tools.
    expect(names).toEqual(
      [...names].sort((left, right) => left.localeCompare(right)),
    );
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining([
        "pm_run",
        "pm_append",
        "pm_schema",
        "pm_config",
        "pm_copy",
        "pm_plan",
      ]),
    );
    expect(names).toHaveLength(TOOLS.length);

    // Default brief / projection modes omit the MCP tool surface.
    const briefResult = await runContracts({}, GLOBAL_OPTIONS);
    expect(briefResult.mcp_tools).toBeUndefined();
    const flagsOnlyResult = await runContracts(
      { full: true, flagsOnly: true },
      GLOBAL_OPTIONS,
    );
    expect(flagsOnlyResult.mcp_tools).toBeUndefined();
  });

  it("builds stable MCP tool contracts with required fields and schema shapes (pm-4os2)", () => {
    const contracts = buildMcpToolContracts();
    const byName = new Map(contracts.map((tool) => [tool.name, tool]));

    // Required top-level fields surface per tool (pm-v68d/pm-7u9j).
    expect(byName.get("pm_schema")?.required).toEqual(["subcommand"]);
    expect(byName.get("pm_config")?.required).toEqual(["configAction"]);
    expect(byName.get("pm_append")?.required).toEqual(["id"]);
    expect(byName.get("pm_update")?.required).toEqual(["id", "options"]);
    expect(byName.get("pm_run")?.required).toEqual(["action"]);
    expect(byName.get("pm_list")?.required).toEqual([]);

    for (const tool of contracts) {
      expect(tool.description.length).toBeGreaterThan(0);
      const schema = tool.input_schema as {
        type?: string;
        properties?: Record<string, unknown>;
        required?: string[];
        additionalProperties?: boolean;
      };
      expect(schema.type).toBe("object");
      // Every tool inherits the shared base properties (TOOL_SCHEMA_BASE).
      expect(Object.keys(schema.properties ?? {})).toEqual(
        expect.arrayContaining(["cwd", "path", "author"]),
      );
      // The contract's required projection is the sorted schema required list.
      expect(tool.required).toEqual(
        [...(schema.required ?? [])].sort((left, right) =>
          left.localeCompare(right),
        ),
      );
      // Passthrough stays enabled so options forwarding keeps working.
      expect(schema.additionalProperties).toBe(true);
    }
  });

  it("marks a core command with extension-registered flags as mixed provider", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: context.pmPath,
        placement: "projectRoot",
        directory: "list-flag-augment",
        manifest: {
          name: "list-flag-augment",
          version: "1.0.0",
          entry: "./index.mjs",
          capabilities: ["commands", "schema"],
        },
        entryFilename: "index.mjs",
        entrySource: [
          "export default {",
          "  activate(api) {",
          "    api.registerFlags('list', [",
          "      { long: '--augment', value_name: 'value', value_type: 'string', description: 'Extension-registered list flag.' },",
          "    ]);",
          "  },",
          "};",
          "",
        ].join("\n"),
      });

      const result = await runContracts(
        { command: "list", flagsOnly: true },
        { ...GLOBAL_OPTIONS, path: context.pmPath },
      );
      const listSurface = result.command_flags?.find(
        (entry) => entry.command === "list",
      );
      expect(listSurface?.provider).toBe("mixed");
      expect(
        listSurface?.flags.some((entry) => entry.flag === "--augment"),
      ).toBe(true);
      // Core flags survive the merge alongside the extension-registered one.
      expect(
        listSurface?.flags.some((entry) => entry.flag === "--status"),
      ).toBe(true);
    });
  });
});
