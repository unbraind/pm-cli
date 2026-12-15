import type * as childProcess from "node:child_process";

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PM_COMMAND_DESTINATION_CONTRACTS,
  PM_COMMAND_POSITIONAL_CONTRACTS,
} from "../../../../src/sdk/cli-contracts/grammar-contracts.js";
import { PM_COMMAND_ALIAS_CONTRACTS } from "../../../../src/sdk/cli-contracts/command-aliases.js";
import { _testOnlyContractsCommand } from "../../../../src/sdk/cli-contracts/runtime-contracts.js";
import { createScriptHarness } from "../../../helpers/scriptModule.js";

const harness = createScriptHarness();
const initialExitCode = process.exitCode;
const HIDDEN_TOP_LEVEL_ALIASES = new Set(
  PM_COMMAND_ALIAS_CONTRACTS.filter(
    ({ alias, hidden }) => hidden && !alias.includes(" "),
  ).map(({ alias }) => alias),
);

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = initialExitCode;
});

/**
 * Execute the real grammar gate against controlled CLI discovery and all-status
 * ownership snapshots. Capture its report and exit status so negative controls
 * prove that incomplete context and stale owners fail the release gate.
 */
async function runGrammarGate(
  commandSummaries: unknown,
  options: {
    argumentOverrides?: Readonly<Record<string, readonly unknown[]>>;
    extensionCommands?: unknown;
    helpFailures?: readonly string[];
    resolvedPaths?: Readonly<Record<string, string>>;
    rootHelpRows?: readonly unknown[];
    positionalSignatures?: unknown;
    runtimeCommands?: readonly string[];
    ownerStatus?: string;
    ownerSnapshot?: Record<string, unknown>;
  } = {},
): Promise<{
  report: {
    ok: boolean;
    command_count: number;
    findings: Array<{ code: string; spelling: string }>;
    positionals: {
      ok: boolean;
      findings: Array<{ code: string; command: string }>;
      inactive_package_commands: string[];
      derived_package_commands: string[];
    };
    derived_package_destinations: Array<{ command: string; owner: string }>;
    mcp: {
      ok: boolean;
      findings: Array<{ code: string }>;
      option_parity: {
        create: { ok: boolean; parameter_count: number };
        update: { ok: boolean; parameter_count: number };
      };
    };
  };
  exitCode: number | string | null | undefined;
  module: {
    collectLiveCliCommandPaths: (
      loadHelp?: (
        commandPath?: string[],
        disableExtensions?: boolean,
      ) => unknown,
      activePackageCommands?: string[],
      registeredCommandSeeds?: string[],
    ) => string[];
    verifyMcpGrammar: (
      actions: string[],
      tools: Array<Record<string, unknown>>,
      narrowActions: Record<string, string>,
    ) => { ok: boolean; findings: Array<{ code: string }> };
  };
}> {
  const derivedPositionalSignatures = Array.isArray(commandSummaries)
    ? commandSummaries
        .filter(
          (summary): summary is { command: string; positionals?: unknown[] } =>
            typeof summary === "object" &&
            summary !== null &&
            typeof (summary as { command?: unknown }).command === "string",
        )
        .map(({ command, positionals }) => ({
          command,
          slots: Array.isArray(positionals) ? positionals : [],
        }))
    : undefined;
  const runtimeCommands =
    options.runtimeCommands ??
    PM_COMMAND_DESTINATION_CONTRACTS.map(({ command }) => command);
  const coreRuntimeCommands = PM_COMMAND_DESTINATION_CONTRACTS.filter(
    ({ disposition }) => disposition !== "package_owned",
  ).map(({ command }) => command);
  const ownerSnapshot = options.ownerSnapshot ?? { items: [...new Set(PM_COMMAND_DESTINATION_CONTRACTS.map(({ owner }) => owner))].filter((id) => id !== "pm-xkgq" || options.ownerStatus !== "missing").map((id) => ({ id, status: id === "pm-xkgq" ? options.ownerStatus ?? "open" : "open" })), completeness: { status: "complete" }, has_more: false };
  const extensionContracts = Object.hasOwn(options, "extensionCommands")
    ? { extension_commands: options.extensionCommands }
    : {};
  // Like the CLI, help for a refused registration resolves to a parent's help.
  const resolveHelpPath = (args: string[]): string => {
    const requested = args.slice(args.indexOf("help") + 1, args.indexOf("--output-budget")).join(" ");
    return options.resolvedPaths?.[requested] ?? requested;
  };
  const execFileSync = vi.fn((_executable: string, args: string[]) => {
    if (args[1] === "list") {
      return JSON.stringify(ownerSnapshot);
    }
    if (args.includes("contracts")) {
      return JSON.stringify({
        command_summaries: commandSummaries,
        ...extensionContracts,
        grammar_contracts: {
          positional_signatures: Object.hasOwn(options, "positionalSignatures")
            ? options.positionalSignatures
            : derivedPositionalSignatures,
        },
      });
    }
    const parent = resolveHelpPath(args);
    const helpCommands = args.includes("--no-extensions")
      ? coreRuntimeCommands
      : runtimeCommands;
    if (
      parent.length > 0 &&
      !helpCommands.some(
        (command) => command === parent || command.startsWith(`${parent} `),
      )
    ) {
      throw new Error(`Synthetic missing command ${parent}`);
    }
    if (options.helpFailures?.includes(parent) === true) {
      throw new Error(`Synthetic help failure for ${parent}`);
    }
    const prefix = parent.length > 0 ? `${parent} ` : "";
    const subcommands: unknown[] = [
      ...new Set(
        helpCommands.flatMap((command) => {
          if (!command.startsWith(prefix)) return [];
          const remainder = command.slice(prefix.length);
          const name = remainder.split(" ")[0];
          if (parent.length === 0 && HIDDEN_TOP_LEVEL_ALIASES.has(name ?? "")) {
            return [];
          }
          return typeof name === "string" && name.length > 0 ? [name] : [];
        }),
      ),
    ].map((name) => ({
      name,
      aliases:
        name === "context" ? ["ctx"] : name === "package" ? ["packages"] : [],
    }));
    if (parent.length === 0) subcommands.push(...(options.rootHelpRows ?? []));
    const contract = PM_COMMAND_POSITIONAL_CONTRACTS.find(
      ({ command }) => command === parent,
    );
    return JSON.stringify({
      resolved_path: parent,
      arguments:
        options.argumentOverrides?.[parent] ??
        contract?.slots.map(({ name, required, variadic }) => ({
          name,
          required,
          variadic,
        })) ??
        [],
      subcommands,
    });
  });
  vi.doMock("node:child_process", async (importOriginal) => ({
    ...(await importOriginal<typeof childProcess>()),
    execFileSync,
  }));
  let output = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });

  const module = await harness.importModule<{
    collectLiveCliCommandPaths: (
      loadHelp?: (
        commandPath?: string[],
        disableExtensions?: boolean,
      ) => unknown,
      activePackageCommands?: string[],
      registeredCommandSeeds?: string[],
    ) => string[];
    verifyMcpGrammar: (
      actions: string[],
      tools: Array<Record<string, unknown>>,
      narrowActions: Record<string, string>,
    ) => { ok: boolean; findings: Array<{ code: string }> };
  }>("scripts/release/command-grammar-gate.mjs", "commandGrammarGate");
  expect(execFileSync).toHaveBeenCalledWith(
    process.execPath,
    expect.arrayContaining(["contracts", "--full", "--json"]),
    expect.objectContaining({
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: 120_000,
    }),
  );
  return {
    report: JSON.parse(output) as {
      ok: boolean;
      command_count: number;
      findings: Array<{ code: string; spelling: string }>;
      positionals: {
        ok: boolean;
        findings: Array<{ code: string; command: string }>;
        inactive_package_commands: string[];
        derived_package_commands: string[];
      };
      derived_package_destinations: Array<{ command: string; owner: string }>;
      mcp: {
        ok: boolean;
        findings: Array<{ code: string }>;
        option_parity: {
          create: { ok: boolean; parameter_count: number };
          update: { ok: boolean; parameter_count: number };
        };
      };
    },
    exitCode: process.exitCode,
    module,
  };
}

describe("command grammar gate", () => {
  const liveCommandSummaries = PM_COMMAND_POSITIONAL_CONTRACTS.map(
    ({ command, slots: positionals }) => ({ command, positionals }),
  );

  it("accepts the exhaustive live destination census and ignores malformed rows", async () => {
    const result = await runGrammarGate(
      [...liveCommandSummaries, null, { command: 42 }, {}],
      {
        rootHelpRows: [
          null,
          {},
          { name: 42 },
          { name: " " },
          { name: "context", aliases: "ctx" },
          { name: "context", aliases: [null, "", "ctx"] },
        ],
      },
    );
    expect(result.report).toMatchObject({
      ok: true,
      command_count: PM_COMMAND_DESTINATION_CONTRACTS.length,
      positionals: { ok: true, findings: [] },
      mcp: {
        ok: true,
        findings: [],
        option_parity: {
          create: { ok: true, parameter_count: 48 },
          update: { ok: true, parameter_count: 48 },
        },
      },
    });
    expect(result.exitCode ?? 0).toBe(0);
    expect(
      result.module.collectLiveCliCommandPaths(
        undefined,
        [],
        liveCommandSummaries.map(({ command }) => command),
      ),
    ).toEqual(
      PM_COMMAND_DESTINATION_CONTRACTS.map(({ command }) => command).sort(
        (left, right) => left.localeCompare(right),
      ),
    );
  });

  it("admits a subcommand a newly published managed package adds under its own root (pm-j5za12)", async () => {
    const changelogRegistrations = PM_COMMAND_DESTINATION_CONTRACTS.filter(
      ({ owner }) => owner === "package:pm-changelog",
    ).map(({ command }) => ({
      command,
      source: { layer: "project", name: "pm-changelog" },
    }));
    const runtimeCommands = [
      ...PM_COMMAND_DESTINATION_CONTRACTS.map(({ command }) => command),
      "changelog digest",
    ];
    const summaries = [
      ...liveCommandSummaries,
      { command: "changelog digest", positionals: [] },
    ];
    const argumentOverrides = {
      "changelog digest": [{ name: "window", required: false, variadic: false }],
    };
    // Negative control: without a same-package anchor the new command still fails.
    const undeclared = await runGrammarGate(summaries, {
      argumentOverrides,
      runtimeCommands,
      extensionCommands: [
        ...changelogRegistrations,
        null,
        { command: 42 },
        { command: "changelog digest" },
        { command: "changelog digest", source: { layer: "project", name: 7 } },
        { command: "changelog digest", source: { layer: "project", name: "pm-other" } },
      ],
    });
    expect(undeclared.exitCode).toBe(1);
    expect(undeclared.report.findings).toContainEqual(
      expect.objectContaining({ code: "missing_destination", spelling: "changelog digest" }),
    );
    expect(undeclared.report.positionals.findings).toContainEqual(
      expect.objectContaining({ code: "stale_observed_signature", command: "changelog digest" }),
    );
    expect(undeclared.report.derived_package_destinations).toEqual([]);
    process.exitCode = initialExitCode;
    vi.resetModules();

    const derived = await runGrammarGate(summaries, {
      argumentOverrides,
      runtimeCommands,
      extensionCommands: [
        ...changelogRegistrations,
        { command: "changelog digest", source: { layer: "project", name: "pm-changelog" } },
        // A flag-only alias carries no source: discovery hides it, so the gate must not observe it.
        { command: "list-open", source: null },
      ],
    });
    expect(derived.report).toMatchObject({
      ok: true,
      findings: [],
      positionals: { ok: true, findings: [], derived_package_commands: ["changelog digest"] },
      derived_package_destinations: [
        expect.objectContaining({ command: "changelog digest", owner: "package:pm-changelog" }),
      ],
    });
    expect(derived.exitCode ?? 0).toBe(0);
    process.exitCode = initialExitCode;
    vi.resetModules();

    // The real contracts producer publishes the loader's ownership facts, and
    // each of them keeps the gate from deriving the command.
    const produce = (names: string[], extras: Record<string, unknown> = {}) =>
      _testOnlyContractsCommand.collectExtensionCommandContracts({
        handlers: new Set(["changelog digest"]),
        disabledReason: null,
        policyState: { mode: "warn", trust_mode: "warn", default_sandbox_profile: "restricted" },
        commandDefinitions: names.map((name) => ({
          command: "changelog digest",
          action: "changelog-digest",
          arguments: [],
          flags: [],
          examples: [],
          failure_hints: [],
          layer: "project",
          name,
        })),
        flagRegistrations: [],
        ...extras,
      } as never);
    // A collision the winner hides from source still counts every registrant.
    const displaced = produce(["pm-other", "pm-changelog"]);
    expect(displaced).toEqual([
      expect.objectContaining({
        source: { layer: "project", name: "pm-changelog" },
        displaced_sources: [{ layer: "project", name: "pm-other" }],
      }),
    ]);
    // An override on a path with a handler is a loader collision too.
    const overridden = produce(["pm-changelog"], {
      commandOverrides: [
        { command: "changelog digest", layer: "project", name: "pm-other" },
        { command: "changelog digest", layer: "global", name: "pm-third" },
      ],
      inventoryDeclaredByPackage: new Map([["project:pm-changelog", new Set(["changelog digest"])]]),
    });
    expect(overridden).toEqual([
      expect.objectContaining({
        override_sources: [
          { layer: "project", name: "pm-other" },
          { layer: "global", name: "pm-third" },
        ],
      }),
    ]);
    expect(overridden[0]).not.toHaveProperty("inventory_declared");
    // A path the registrant's own inventory does not declare never establishes
    // ownership, even when another package's inventory declares it.
    const uninventoried = produce(["pm-changelog"], {
      inventoryDeclaredByPackage: new Map([["project:pm-other", new Set(["changelog digest"])]]),
    });
    expect(uninventoried).toEqual([expect.objectContaining({ inventory_declared: false })]);
    expect(uninventoried[0]).not.toHaveProperty("override_sources");
    for (const produced of [displaced, overridden, uninventoried]) {
      vi.resetModules();
      const collided = await runGrammarGate(summaries, {
        argumentOverrides,
        runtimeCommands,
        extensionCommands: [
          ...changelogRegistrations,
          ...produced,
          { command: "changelog other", source: null, displaced_sources: [null], override_sources: [null] },
        ],
      });
      expect(collided.exitCode).toBe(1);
      expect(collided.report.findings).toContainEqual(
        expect.objectContaining({ code: "missing_destination", spelling: "changelog digest" }),
      );
      expect(collided.report.derived_package_destinations).toEqual([]);
    }
  });

  it("refuses to derive a registration the CLI's help resolves to a parent", async () => {
    const changelogRegistrations = PM_COMMAND_DESTINATION_CONTRACTS.filter(
      ({ owner }) => owner === "package:pm-changelog",
    ).map(({ command }) => ({
      command,
      source: { layer: "project", name: "pm-changelog" },
    }));
    // The CLI refused the registration (for example beneath a reserved alias
    // leaf), so structured help for the path resolves to its parent.
    const result = await runGrammarGate(
      [...liveCommandSummaries, { command: "changelog digest", positionals: [] }],
      {
        runtimeCommands: PM_COMMAND_DESTINATION_CONTRACTS.map(({ command }) => command),
        resolvedPaths: { "changelog digest": "changelog" },
        extensionCommands: [
          ...changelogRegistrations,
          { command: "changelog digest", source: { layer: "project", name: "pm-changelog" } },
        ],
      },
    );
    // Fails closed: nothing derives, and the parent's rows read under the
    // refused path have no destination either.
    expect(result.exitCode).toBe(1);
    expect(result.report.derived_package_destinations).toEqual([]);
    expect(result.report.findings).toContainEqual(
      expect.objectContaining({ code: "missing_destination", spelling: "changelog digest generate" }),
    );
    // Help that cannot be read for the path never confirms a derivation either.
    vi.resetModules();
    const unreadable = await runGrammarGate(
      [...liveCommandSummaries, { command: "changelog digest", positionals: [] }],
      {
        runtimeCommands: [
          ...PM_COMMAND_DESTINATION_CONTRACTS.map(({ command }) => command),
          "changelog digest",
        ],
        helpFailures: ["changelog digest"],
        extensionCommands: [
          ...changelogRegistrations,
          { command: "changelog digest", source: { layer: "project", name: "pm-changelog" } },
        ],
      },
    );
    expect(unreadable.exitCode).toBe(1);
    expect(unreadable.report.derived_package_destinations).toEqual([]);
  });

  it("observes a colliding registered parent and refuses its nested child", async () => {
    const changelogRegistrations = PM_COMMAND_DESTINATION_CONTRACTS.filter(
      ({ owner }) => owner === "package:pm-changelog",
    ).map(({ command }) => ({
      command,
      source: { layer: "project", name: "pm-changelog" },
    }));
    const result = await runGrammarGate(
      [...liveCommandSummaries, { command: "changelog digest show", positionals: [] }],
      {
        runtimeCommands: [
          ...PM_COMMAND_DESTINATION_CONTRACTS.map(({ command }) => command),
          "changelog digest show",
        ],
        extensionCommands: [
          ...changelogRegistrations,
          {
            command: "changelog digest",
            source: { layer: "project", name: "pm-changelog" },
            displaced_sources: [{ layer: "project", name: "pm-changelog" }],
          },
          { command: "changelog digest show", source: { layer: "project", name: "pm-changelog" } },
        ],
      },
    );
    expect(result.exitCode).toBe(1);
    expect(result.report.findings).toContainEqual(
      expect.objectContaining({ code: "missing_destination", spelling: "changelog digest" }),
    );
    // The child derives only under a parent that has a destination.
    expect(result.report.derived_package_destinations).toEqual([]);
  });

  it("leaves a new implicit group, and the nested command under it, to the census", async () => {
    const templateRegistrations = PM_COMMAND_DESTINATION_CONTRACTS.filter(
      ({ owner }) => owner === "package:builtin-templates",
    ).map(({ command }) => ({
      command,
      source: { layer: "project", name: "builtin-templates" },
    }));
    const result = await runGrammarGate(
      [...liveCommandSummaries, { command: "templates import remote", positionals: [] }],
      {
        runtimeCommands: [
          ...PM_COMMAND_DESTINATION_CONTRACTS.map(({ command }) => command),
          "templates import remote",
        ],
        extensionCommands: [
          ...templateRegistrations,
          {
            command: "templates import remote",
            source: { layer: "project", name: "builtin-templates" },
            displaced_sources: "not-a-list",
          },
        ],
      },
    );
    // An implicit group carries no definition, so an override on it would be
    // invisible: the new group fails until the census lists it.
    expect(result.exitCode).toBe(1);
    expect(result.report.findings).toContainEqual(
      expect.objectContaining({ code: "missing_destination", spelling: "templates import" }),
    );
    expect(result.report.derived_package_destinations).toEqual([]);
  });

  it.each(["closed", "canceled", "missing"])("rejects a %s consolidation owner through the mandatory gate", async (ownerStatus) => {
    const result = await runGrammarGate(liveCommandSummaries, { ownerStatus });
    expect(result.exitCode).toBe(1);
    expect(result.report.findings).toContainEqual(expect.objectContaining({ code: "terminal_consolidation_owner", spelling: "aggregate" }));
  });

  it.each([
    {},
    { items: [], has_more: true, completeness: { status: "complete" } },
    { items: [], has_more: false },
    { items: [], has_more: false, completeness: { status: "unchecked" } },
  ])("refuses to certify ownership from an incomplete snapshot: %j", async (ownerSnapshot) => {
    await expect(runGrammarGate(liveCommandSummaries, { ownerSnapshot })).rejects.toThrow(
      "Consolidation owner verification requires a complete all-status tracker snapshot.",
    );
  });

  it("observes hidden aliases independently of discovery", async () => {
    const summaries = liveCommandSummaries.filter(({ command }) => !HIDDEN_TOP_LEVEL_ALIASES.has(command));
    const valid = await runGrammarGate(summaries);
    expect(valid.report.ok).toBe(true);
    expect(valid.report.command_count).toBe(PM_COMMAND_DESTINATION_CONTRACTS.length);
  });

  it("rejects missing hidden alias registrations independently of discovery", async () => {
    const summaries = liveCommandSummaries.filter(({ command }) => !HIDDEN_TOP_LEVEL_ALIASES.has(command));
    const missing = await runGrammarGate(summaries, {
      runtimeCommands: PM_COMMAND_DESTINATION_CONTRACTS.map(({ command }) => command).filter((command) => command !== "start-task"),
    });
    expect(missing.report.ok).toBe(false);
    expect(missing.report.findings).toContainEqual(expect.objectContaining({ code: "stale_destination", spelling: "start-task" }));
  });

  it("loads positional help for an active package command absent from root help", async () => {
    const { module } = await runGrammarGate(liveCommandSummaries);
    const loadHelp = vi.fn((commandPath: string[] = []) =>
      commandPath.length === 0
        ? { subcommands: [{ name: "help", aliases: ["h"] }] }
        : {
            arguments: [
              null,
              { name: "", required: true, variadic: false },
              { name: "query", required: false, variadic: true },
            ],
            subcommands: [],
          },
    );

    expect(
      module.collectLiveCliCommandPaths(loadHelp, ["package search"]),
    ).toEqual(["h", "help", "package search"]);
    expect(loadHelp).toHaveBeenCalledWith(["package", "search"]);
  });

  it("continues across action-specific help failures in every runtime dispatcher", async () => {
    const { module } = await runGrammarGate(liveCommandSummaries);
    const failedActions = new Set([
      "assurance run",
      "plan create",
      "workspace snapshot create",
    ]);
    const loadHelp = vi.fn((commandPath: string[] = []) => {
      const command = commandPath.join(" ");
      if (failedActions.has(command)) {
        throw new Error(`Synthetic action help failure for ${command}`);
      }
      return { arguments: [], subcommands: [] };
    });

    expect(() =>
      module.collectLiveCliCommandPaths(
        loadHelp,
        [],
        ["assurance", "plan", "workspace snapshot"],
      ),
    ).not.toThrow();
    expect(loadHelp).toHaveBeenCalledWith(["assurance", "verdicts"]);
    expect(loadHelp).toHaveBeenCalledWith(["plan", "show"]);
    expect(loadHelp).toHaveBeenCalledWith(["workspace", "snapshot", "list"]);
  });

  it("fails closed for MCP action and narrow-tool drift", async () => {
    const { module } = await runGrammarGate(liveCommandSummaries);
    const result = module.verifyMcpGrammar(
      ["create"],
      [
        {
          name: "pm_run",
          inputSchema: { properties: { action: { enum: ["update"] } } },
        },
        { name: "pm_run", inputSchema: {} },
        { name: "pm_orphan", inputSchema: {} },
        { name: "pm_unbound", inputSchema: {} },
      ],
      { pm_missing: "create", pm_orphan: "missing" },
    );

    expect(result.ok).toBe(false);
    expect(result.findings.map(({ code }) => code)).toEqual(
      expect.arrayContaining([
        "duplicate_mcp_tool",
        "missing_pm_run_action",
        "stale_pm_run_action",
        "missing_narrow_mcp_tool",
        "undiscoverable_narrow_action",
        "unbound_narrow_mcp_tool",
      ]),
    );
  });

  it("rejects a missing or untyped pm_run dispatcher", async () => {
    const { module } = await runGrammarGate(liveCommandSummaries);
    expect(module.verifyMcpGrammar([], [], {}).findings).toContainEqual(
      expect.objectContaining({ code: "missing_pm_run_tool" }),
    );
    expect(
      module.verifyMcpGrammar([], [{ name: "pm_run", inputSchema: {} }], {})
        .findings,
    ).toContainEqual(
      expect.objectContaining({ code: "invalid_pm_run_action_enum" }),
    );
  });

  it("accepts SDK-owned composite MCP primitives without action bindings", async () => {
    const { module } = await runGrammarGate(liveCommandSummaries);
    expect(
      module.verifyMcpGrammar(
        [],
        [
          {
            name: "pm_run",
            inputSchema: { properties: { action: { enum: [] } } },
          },
          { name: "pm_discover", inputSchema: {} },
          { name: "pm_mutate", inputSchema: {} },
        ],
        {},
      ),
    ).toMatchObject({ ok: true, findings: [] });
  });

  it("fails closed when the contracts response omits its summary array", async () => {
    const result = await runGrammarGate(undefined);
    expect(result.report.ok).toBe(false);
    expect(result.report.findings).toContainEqual(
      expect.objectContaining({
        spelling: "contracts.command_summaries",
        nearest_target: "pm contracts --full --json",
      }),
    );
    expect(result.exitCode).toBe(1);
  });

  it("fails closed when a declared contract has no live CLI registration", async () => {
    const result = await runGrammarGate(liveCommandSummaries, {
      runtimeCommands: PM_COMMAND_DESTINATION_CONTRACTS.map(
        ({ command }) => command,
      ).filter((command) => command !== "create"),
    });
    expect(result.report).toMatchObject({
      ok: false,
      command_count: PM_COMMAND_DESTINATION_CONTRACTS.length - 1,
      findings: [
        expect.objectContaining({
          code: "stale_destination",
          spelling: "create",
        }),
      ],
    });
    expect(result.exitCode).toBe(1);
  });

  it("ignores longer Commander aliases while preserving termination", async () => {
    const result = await runGrammarGate(liveCommandSummaries, {
      rootHelpRows: [{ name: "loop", aliases: ["loop loop"] }],
    });
    expect(result.report).toMatchObject({
      ok: false,
      findings: expect.arrayContaining([
        expect.objectContaining({
          code: "missing_destination",
          spelling: "loop",
        }),
      ]),
    });
    expect(result.report.findings).toHaveLength(1);
    expect(result.exitCode).toBe(1);
  });

  it("fails closed when an observed positional slot changes arity", async () => {
    const schemaSlots = PM_COMMAND_POSITIONAL_CONTRACTS.find(
      ({ command }) => command === "schema",
    )!.slots;
    const result = await runGrammarGate(liveCommandSummaries, {
      argumentOverrides: {
        schema: schemaSlots.map(({ name, required, variadic }, index) => ({
          name,
          required: index === 0 ? !required : required,
          variadic,
        })),
      },
    });
    expect(result.report).toMatchObject({
      ok: false,
      positionals: {
        ok: false,
        findings: [
          expect.objectContaining({
            code: "positional_signature_mismatch",
            command: "schema",
          }),
        ],
      },
    });
    expect(result.exitCode).toBe(1);
  });

  it("fails closed when active package help omits its positional slots", async () => {
    const omittedCommand = "changelog export";
    const result = await runGrammarGate(liveCommandSummaries, {
      argumentOverrides: { [omittedCommand]: [] },
    });
    expect(result.report).toMatchObject({
      ok: false,
      positionals: {
        ok: false,
        findings: [
          expect.objectContaining({
            code: "positional_signature_mismatch",
            command: omittedCommand,
          }),
        ],
      },
    });
    expect(result.exitCode).toBe(1);
  });

  it("reports an active package command whose live help cannot be read", async () => {
    const unreadableCommand = "changelog export";
    const result = await runGrammarGate(liveCommandSummaries, {
      helpFailures: [unreadableCommand],
      runtimeCommands: PM_COMMAND_DESTINATION_CONTRACTS.map(
        ({ command }) => command,
      ).filter((command) => command !== unreadableCommand),
    });
    expect(result.report).toMatchObject({
      ok: false,
      findings: expect.arrayContaining([
        expect.objectContaining({
          code: "missing_destination",
          spelling: unreadableCommand,
          nearest_target: `pm ${unreadableCommand} --help --json`,
        }),
      ]),
    });
    expect(result.exitCode).toBe(1);
  });

  it.each(["search-advanced", "cal", "calendar"])("retains one declaration for inactive package command %s", async (inactiveCommand) => {
    const result = await runGrammarGate(
      liveCommandSummaries.filter(({ command }) => command !== inactiveCommand),
      {
        runtimeCommands: PM_COMMAND_DESTINATION_CONTRACTS.map(
          ({ command }) => command,
        ).filter((command) => command !== inactiveCommand),
      },
    );
    expect(result.report).toMatchObject({
      ok: true,
      positionals: {
        ok: true,
        inactive_package_commands: [inactiveCommand],
        findings: [],
      },
    });
    expect(result.exitCode ?? 0).toBe(0);
  });

  it.each([
    ["cal", false], ["cal", true], ["calendar", false], ["calendar", true],
  ] as const)("independently validates active %s required=%s package arguments", async (command, required) => {
    const summaries = liveCommandSummaries.map((row) => row.command === command
      ? { command, positionals: [{ name: "view", required: false, variadic: false, value_kind: "string", polymorphic: true }] }
      : row);
    const result = await runGrammarGate(summaries, {
      argumentOverrides: { [command]: [{ name: "view", required, variadic: false }] },
    });
    expect(result.report.ok).toBe(!required);
    expect(result.report.positionals.findings).toEqual(required
      ? [expect.objectContaining({ code: "positional_signature_mismatch", command })]
      : []);
    expect(result.exitCode ?? 0).toBe(required ? 1 : 0);
  });
});
