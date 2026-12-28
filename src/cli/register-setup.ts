/**
 * @module cli/register-setup
 *
 * Provides CLI runtime support for Register Setup.
 */
import { readCliLifecycleSelector, readCliLifecycleWriteFlag } from "../sdk/read-output-contracts.js";
import type { Command } from "commander";
import fs from "node:fs/promises";
import path from "node:path";
import {
  type GlobalOptions,
  EXIT_CODE,
  PmCliError,
  defaultConfigScope,
  readSettings,
  resolvePmCliVersion,
  resolvePmRoot,
} from "../sdk/runtime-primitives.js";
import { assertInitTargetCompatibility } from "./runtime/command-target-compatibility.js";
import {
  renderPmCommandAliasMigrationHint,
  resolvePmCommandAlias,
} from "../sdk/cli-contracts.js";
import {
  collect,
  getGlobalOptions,
  printError,
  printResult,
  selectedOutputFormat,
  writeStdout,
} from "./registration-helpers.js";
import {
  runExtension,
  type ExtensionCommandResult,
} from "./commands/extension/extension.js";
import { SCAFFOLD_CAPABILITIES } from "./commands/extension/scaffold.js";
import {
  renderExtensionDescribeMarkdown,
  type ExtensionDescribeResult,
} from "./commands/extension/describe.js";
import { runConfig } from "./commands/workspace/config.js";
import { runInit, summarizeInitResult } from "./commands/workspace/init.js";
import { runUpgrade } from "./commands/workspace/upgrade.js";
import { declareCliHandlerOptionView, declareCliHandlerOptionViewTree, readCliHandlerOptions } from "./runtime/invocation-options.js";
import {
  INVENTORY_ROW_FIELDS,
  inspectStaticExtensionInventory,
  parseListingFields,
  projectListingRows,
  readStaticDefaultOutputFormat,
  readStaticDeprecationHints,
  refuseStaticInventoryForeignOptions,
  refuseStaticInventoryReadOutputControls,
} from "../sdk/extension/static-inventory.js";

/**
 * The static installed-package listing (`pm package list` / `inventory`): reads manifests and saved state only,
 * never activates extension code, and applies the tracker's presentation defaults statically (pm-gh1777).
 */
async function runStaticInventoryCommand(name: string | undefined, command: Command, vocabulary: LifecycleCommandVocabulary): Promise<void> {
  const baseGlobalOptions = getGlobalOptions(command);
  const options = readCliHandlerOptions(command);
  const projectRoot = resolvePmRoot(process.cwd(), baseGlobalOptions.path);
  // The deprecated extension spelling keeps its migration hint, read statically (Codex review round 11).
  if (vocabulary === "extension" && (await readStaticDeprecationHints(projectRoot))) {
    printError(renderPmCommandAliasMigrationHint(resolvePmCommandAlias("extension")!));
  }
  // The static route skips the host's default-format step, so it applies the tracker default itself, and only
  // when the caller requested no encoding (Codex review rounds 9 and 11).
  const globalOptions = baseGlobalOptions.json === true || options.outputFormat !== undefined ? baseGlobalOptions : {
    ...baseGlobalOptions,
    defaultOutputFormat: await readStaticDefaultOutputFormat(projectRoot),
  };
  if (options.global === true && (options.project === true || options.local === true)) {
    throw new PmCliError("--global and --project/--local are mutually exclusive.", EXIT_CODE.USAGE);
  }
  refuseStaticInventoryForeignOptions(options);
  refuseStaticInventoryReadOutputControls({ ...globalOptions, outputFormat: options.outputFormat });
  const fields = parseListingFields(options.fields, INVENTORY_ROW_FIELDS, "list");
  const result = await inspectStaticExtensionInventory({
    pmRoot: projectRoot,
    scope: options.global === true ? "global" : "project",
    name,
  });
  printResult(fields === undefined ? result : { ...result, extensions: projectListingRows(result.extensions, fields) }, globalOptions);
  if (!result.complete) {
    process.exitCode = EXIT_CODE.GENERIC_FAILURE;
  }
}

type ExtensionSubcommandAction =
  | "init"
  | "install"
  | "uninstall"
  | "explore"
  | "manage"
  | "describe"
  | "reload"
  | "doctor"
  | "catalog"
  | "adopt"
  | "adopt-all"
  | "activate"
  | "deactivate"
  | "migrate";

type LifecycleCommandVocabulary = "extension" | "package";

const LIFECYCLE_DEPRECATION_ALIASES: Record<
  LifecycleCommandVocabulary,
  "extension" | undefined
> = {
  extension: "extension",
  package: undefined,
};

async function emitDeprecatedAliasHint(
  alias: "extension" | "install" | "upgrade" | undefined,
  command: Command,
): Promise<void> {
  if (!alias) return;
  const aliasContract = resolvePmCommandAlias(alias)!;
  const globalOptions = getGlobalOptions(command);
  const deprecationHints = await readSettings(
    resolvePmRoot(process.cwd(), globalOptions.path),
  ).then((settings) => settings.ux!.deprecation_hints!);
  if (deprecationHints) {
    printError(renderPmCommandAliasMigrationHint(aliasContract));
  }
}

const EXTENSION_ACTION_OPTION_KEYS: Record<ExtensionSubcommandAction, string> =
  {
    init: "init",
    install: "install",
    uninstall: "uninstall",
    explore: "explore",
    manage: "manage",
    describe: "describe",
    reload: "reload",
    doctor: "doctor",
    catalog: "catalog",
    adopt: "adopt",
    "adopt-all": "adoptAll",
    activate: "activate",
    deactivate: "deactivate",
    migrate: "migrate",
  };

/** Normalize the repeatable scaffold capability selector without losing conflicting intent. */
function resolveScaffoldCapability(
  options: Record<string, unknown>,
): string | undefined {
  const rawCapability = options.capability;
  const values =
    typeof rawCapability === "string"
      ? [rawCapability]
      : Array.isArray(rawCapability)
        ? rawCapability.filter(
            (entry): entry is string => typeof entry === "string",
          )
        : [];
  const capabilities = [
    ...new Set(
      values
        .map((capability) => capability.trim().toLowerCase())
        .filter((capability) => capability.length > 0),
    ),
  ];
  if (capabilities.length > 1) {
    throw new PmCliError(
      `Multiple scaffold capabilities cannot be combined yet: ${capabilities.join(", ")}. Choose one capability per scaffold.`,
      EXIT_CODE.USAGE,
    );
  }
  return capabilities[0];
}

function normalizeExtensionOptions(
  options: Record<string, unknown>,
  forcedAction?: ExtensionSubcommandAction,
  vocabulary: LifecycleCommandVocabulary = "extension",
): Record<string, unknown> {
  const normalizedOptions = { ...options };
  if (forcedAction !== undefined) {
    normalizedOptions[EXTENSION_ACTION_OPTION_KEYS[forcedAction]] = true;
  }
  const readBoolean = (...keys: string[]): boolean =>
    keys.some((key) => normalizedOptions[key] === true);
  const readString = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      if (typeof normalizedOptions[key] === "string") {
        return normalizedOptions[key] as string;
      }
    }
    return undefined;
  };
  return {
    init: readBoolean("init"),
    scaffold: readBoolean("scaffold"),
    install: readCliLifecycleWriteFlag(normalizedOptions, "install"),
    uninstall: readBoolean("uninstall"),
    explore: readCliLifecycleSelector(normalizedOptions, "explore"),
    manage: readBoolean("manage"),
    describe: readBoolean("describe"),
    markdown: readBoolean("markdown"),
    reload: readBoolean("reload"),
    doctor: readBoolean("doctor"),
    catalog: readBoolean("catalog"),
    adopt: readBoolean("adopt"),
    adoptAll: readCliLifecycleSelector(normalizedOptions, "adoptAll"),
    activate: readBoolean("activate"),
    deactivate: readBoolean("deactivate"),
    migrate: readBoolean("migrate"),
    project: readBoolean("project"),
    local: readBoolean("local"),
    global: readBoolean("global"),
    gh: readString("gh"),
    github: readString("github"),
    ref: readString("ref"),
    capability: resolveScaffoldCapability(options),
    declarative: readBoolean("declarative"),
    fields: readString("fields"),
    detail: readString("detail"),
    output: readString("output"),
    trace: readBoolean("trace"),
    watch: readBoolean("watch"),
    runtimeProbe: readBoolean("runtimeProbe", "runtime_probe", "runtime-probe"),
    offline: readBoolean("offline"),
    fixManagedState: readCliLifecycleWriteFlag(normalizedOptions, "fixManagedState"),
    isolated: readBoolean("isolated"),
    ignoreGlobal: readBoolean("ignoreGlobal", "ignore_global", "ignore-global"),
    strictExit: readBoolean("strictExit", "strict_exit", "strict-exit"),
    failOnWarn: readBoolean("failOnWarn", "fail_on_warn", "fail-on-warn"),
    dryRun: readBoolean("dryRun", "dry_run", "dry-run"),
    vocabulary,
  };
}

async function looksLikeShellExpandedWildcard(
  targets: string[],
): Promise<boolean> {
  // Only ever called by normalizeInstallTargets after it has already returned
  // early for length <= 1, so targets always has more than one entry here.
  const visibleEntries = (await fs.readdir(process.cwd()))
    .filter((entry) => !entry.startsWith("."))
    .sort((left, right) => left.localeCompare(right));
  const normalizedTargets = [...targets].sort((left, right) =>
    left.localeCompare(right),
  );
  return (
    visibleEntries.length === normalizedTargets.length &&
    visibleEntries.every((entry, index) => entry === normalizedTargets[index])
  );
}

async function normalizeInstallTargets(
  targets: string[] | undefined,
): Promise<string[] | undefined> {
  // Commander variadic `[targets...]` always yields an array (empty when no
  // targets are given), so a single nullish coalesce covers every input.
  /* c8 ignore start -- commander variadic `[targets...]` always passes an array; the `?? []` arm is an unreachable nullish guard */
  const normalizedTargets = (targets ?? [])
    .map((target) => target.trim())
    .filter((target) => target.length > 0);
  /* c8 ignore stop */
  if (normalizedTargets.length <= 1) {
    return normalizedTargets.length === 0 ? undefined : normalizedTargets;
  }
  if (await looksLikeShellExpandedWildcard(normalizedTargets)) {
    return ["*"];
  }
  return normalizedTargets;
}

function validateExtensionMarkdownOptions(
  normalizedOptions: Record<string, unknown>,
  globalOptions: GlobalOptions,
  outputPath: string | undefined,
): void {
  const wantsMarkdown = normalizedOptions.markdown === true;
  if (outputPath !== undefined && outputPath === "") {
    throw new PmCliError(
      "--output requires a non-empty file path.",
      EXIT_CODE.USAGE,
    );
  }
  if (outputPath !== undefined && !wantsMarkdown) {
    throw new PmCliError(
      "--output is only supported with --markdown describe output.",
      EXIT_CODE.USAGE,
    );
  }
  if (!wantsMarkdown) {
    return;
  }
  if (globalOptions.json) {
    throw new PmCliError(
      "Cannot combine --json with --markdown.",
      EXIT_CODE.USAGE,
    );
  }
  if (normalizedOptions.describe !== true) {
    throw new PmCliError(
      "--markdown is only supported by the describe action.",
      EXIT_CODE.USAGE,
    );
  }
}

async function emitExtensionMarkdownResult(params: {
  result: { details?: unknown; warnings: string[] };
  vocabulary: LifecycleCommandVocabulary;
  outputPath: string | undefined;
  globalOptions: GlobalOptions;
}): Promise<void> {
  const markdown = renderExtensionDescribeMarkdown(
    params.result.details as unknown as ExtensionDescribeResult,
    params.vocabulary,
  );
  if (params.outputPath !== undefined) {
    const resolvedOutputPath = path.resolve(params.outputPath);
    await fs.mkdir(path.dirname(resolvedOutputPath), { recursive: true });
    await fs.writeFile(resolvedOutputPath, markdown, "utf8");
  }
  if (params.globalOptions.quiet) {
    return;
  }
  for (const warning of params.result.warnings) {
    printError(`warning: ${warning}`);
  }
  if (params.outputPath === undefined) {
    writeStdout(markdown);
  }
}

function applyExtensionDoctorStrictExit(
  result: { action: string; details?: unknown; warnings: string[] },
  normalizedOptions: Record<string, unknown>,
): void {
  const strictExit =
    Boolean(normalizedOptions.strictExit) ||
    Boolean(normalizedOptions.failOnWarn);
  if (result.action !== "doctor" || !strictExit) {
    return;
  }
  const detailsRecord =
    result.details !== null && typeof result.details === "object"
      ? (result.details as Record<string, unknown>)
      : {};
  const summary =
    detailsRecord.summary !== null && typeof detailsRecord.summary === "object"
      ? (detailsRecord.summary as Record<string, unknown>)
      : null;
  const summaryStatus =
    summary && typeof summary.status === "string" ? summary.status : undefined;
  const shouldFail =
    result.warnings.length > 0 ||
    (summaryStatus !== undefined && summaryStatus !== "ok");
  if (shouldFail) {
    process.exitCode = EXIT_CODE.GENERIC_FAILURE;
  }
}

async function executeExtensionCommand(
  target: string | undefined,
  options: Record<string, unknown>,
  command: Command,
  forcedAction?: ExtensionSubcommandAction,
  vocabulary: LifecycleCommandVocabulary = "extension",
): Promise<void> {
  const globalOptions = getGlobalOptions(command);
  const startedAt = Date.now();
  const effectiveVocabulary =
    vocabulary === "extension" ? "package" : vocabulary;
  await emitDeprecatedAliasHint(
    LIFECYCLE_DEPRECATION_ALIASES[vocabulary],
    command,
  );
  const normalizedOptions = normalizeExtensionOptions(
    options,
    forcedAction,
    effectiveVocabulary,
  );
  const outputOption =
    typeof normalizedOptions.output === "string"
      ? normalizedOptions.output
      : undefined;
  const outputPath = outputOption?.trim();
  validateExtensionMarkdownOptions(
    normalizedOptions,
    globalOptions,
    outputPath,
  );
  const result = await runExtension(target, normalizedOptions, globalOptions);
  if (normalizedOptions.markdown === true) {
    await emitExtensionMarkdownResult({
      result,
      vocabulary: effectiveVocabulary,
      outputPath,
      globalOptions,
    });
  } else {
    printResult(result, globalOptions);
  }
  applyExtensionDoctorStrictExit(result, normalizedOptions);
  if (result.ok === false) {
    process.exitCode = EXIT_CODE.GENERIC_FAILURE;
  }
  if (globalOptions.profile) {
    printError(`profile:command=extension took_ms=${Date.now() - startedAt}`);
  }
}

function extractExtensionInstallDetails(
  result: ExtensionCommandResult,
): Record<string, unknown> {
  return result.details !== null && typeof result.details === "object"
    ? result.details
    : {};
}

function serializeExtensionInstallError(
  error: unknown,
): Record<string, unknown> {
  if (error instanceof PmCliError) {
    return {
      message: error.message,
      exit_code: error.exitCode,
      ...error.context,
    };
  }
  return {
    message: error instanceof Error ? error.message : String(error),
    exit_code: EXIT_CODE.GENERIC_FAILURE,
  };
}

/** Install targets sequentially, preserving each verification/rollback receipt and aggregating warnings and failure exit codes. */
async function runMultiTargetExtensionInstalls(
  targets: string[],
  options: Record<string, unknown>,
  globalOptions: GlobalOptions,
): Promise<{
  rows: Array<Record<string, unknown>>;
  warnings: string[];
  failureExitCode: number;
}> {
  const rows: Array<Record<string, unknown>> = [];
  const warnings: string[] = [];
  let failureExitCode: number = EXIT_CODE.GENERIC_FAILURE;
  for (const target of targets) {
    try {
      const result = await runExtension(target, options, globalOptions);
      const details = extractExtensionInstallDetails(result);
      const targetWarnings = Array.isArray(result.warnings)
        ? result.warnings
        : [];
      warnings.push(...targetWarnings);
      const targetOk = result.ok === true;
      rows.push({
        target,
        ok: targetOk,
        extension: details.extension,
        source: details.source,
        install_plan: details.install_plan,
        dry_run: details.dry_run,
        destination_path: details.destination_path,
        activated: details.activated,
        settings_changed: details.settings_changed,
        previous_state_preserved: details.previous_state_preserved,
        rollback: details.rollback,
        command_paths: details.command_paths,
        action_paths: details.action_paths,
        runtime_activation_status: details.runtime_activation_status,
        activation_diagnostics: details.activation_diagnostics,
        command_discovery: details.command_discovery,
        verification: details.verification,
        warnings: targetWarnings,
        ...(targetOk
          ? {}
          : {
              error: {
                message:
                  "Extension install returned ok=false without throwing an error.",
                exit_code: EXIT_CODE.GENERIC_FAILURE,
                code: "extension_install_soft_failed",
              },
            }),
      });
    } catch (error: unknown) {
      const serializedError = serializeExtensionInstallError(error);
      const exitCode = serializedError.exit_code;
      if (
        typeof exitCode === "number" &&
        failureExitCode === EXIT_CODE.GENERIC_FAILURE &&
        exitCode !== EXIT_CODE.GENERIC_FAILURE
      ) {
        failureExitCode = exitCode;
      }
      rows.push({
        target,
        ok: false,
        error: serializedError,
      });
    }
  }
  return { rows, warnings, failureExitCode };
}

/** Dispatch package targets while refusing ambiguous multi-target GitHub installation. */
async function executeExtensionInstallCommand(
  targets: string[] | undefined,
  options: Record<string, unknown>,
  command: Command,
  vocabulary: LifecycleCommandVocabulary,
): Promise<void> {
  const effectiveVocabulary =
    vocabulary === "extension" ? "package" : vocabulary;
  await emitDeprecatedAliasHint(
    LIFECYCLE_DEPRECATION_ALIASES[vocabulary],
    command,
  );
  const normalizedTargets = await normalizeInstallTargets(targets);
  if (normalizedTargets === undefined || normalizedTargets.length <= 1) {
    await executeExtensionCommand(
      normalizedTargets?.[0],
      options,
      command,
      "install",
      effectiveVocabulary,
    );
    return;
  }

  const globalOptions = getGlobalOptions(command);
  const startedAt = Date.now();
  const normalizedOptions = normalizeExtensionOptions(
    options,
    "install",
    effectiveVocabulary,
  );
  validateExtensionMarkdownOptions(normalizedOptions, globalOptions, undefined);
  const hasForcedGithubSource = [
    normalizedOptions.gh,
    normalizedOptions.github,
  ].some((value) => typeof value === "string" && value.trim().length > 0);
  if (hasForcedGithubSource) {
    throw new PmCliError(
      "Multiple install targets cannot be combined with --gh/--github. Install one GitHub source per command, or pass multiple explicit local, bundled, or npm: targets.",
      EXIT_CODE.USAGE,
      {
        code: "multi_target_github_install_ambiguous",
        required:
          "Use exactly one positional target with --gh/--github, or omit --gh/--github when installing multiple targets.",
        examples: [
          "pm package install --gh owner/repo",
          "pm package install npm:pm-guide-shell pm-todos",
        ],
      },
    );
  }

  const { rows, warnings, failureExitCode } =
    await runMultiTargetExtensionInstalls(
      normalizedTargets,
      normalizedOptions,
      globalOptions,
    );

  const failedCount = rows.filter((row) => row.ok !== true).length;
  const result = {
    ok: failedCount === 0,
    action: "install",
    scope: normalizedOptions.global === true ? "global" : "project",
    installed_count: normalizedOptions.dryRun === true ? 0 : rows.length - failedCount,
    ...(normalizedOptions.dryRun === true ? { dry_run: true, planned_count: rows.length - failedCount } : {}),
    failed_count: failedCount,
    targets: rows,
    warnings: [...new Set(warnings)].sort((left, right) =>
      left.localeCompare(right),
    ),
  };
  printResult(result, globalOptions);
  if (failedCount > 0) {
    process.exitCode = failureExitCode;
  }
  if (globalOptions.profile) {
    printError(`profile:command=extension took_ms=${Date.now() - startedAt}`);
  }
}

function addExtensionScopeOptions<T extends Command>(command: T): T {
  return command
    .option("--project", "Use project extension scope (default)")
    .option("--local", "Alias for --project")
    .option("--global", "Use global extension scope");
}

function addPackageScopeOptions<T extends Command>(command: T): T {
  return command
    .option("--project", "Use project package scope (default)")
    .option("--local", "Alias for --project")
    .option("--global", "Use global package scope");
}

function addLifecycleScopeOptions<T extends Command>(
  command: T,
  vocabulary: LifecycleCommandVocabulary,
): T {
  return vocabulary === "package"
    ? addPackageScopeOptions(command)
    : addExtensionScopeOptions(command);
}

function addUpgradeOptions<T extends Command>(command: T): T {
  return command
    .option(
      "--dry-run",
      "Plan CLI/package upgrades without running npm or reinstalling packages",
    )
    .option("--cli-only", "Upgrade only the pm CLI/SDK npm package")
    .option("--packages-only", "Upgrade only managed pm packages")
    .option(
      "--repair",
      "Force npm global reinstall when upgrading the pm CLI/SDK",
    )
    .option(
      "--tag <value>",
      "npm dist-tag/version for CLI and registry package upgrades",
    )
    .option(
      "--package-name <value>",
      "Override the CLI package name for self-upgrade testing",
    );
}

async function executeUpgradeCommand(
  target: string | undefined,
  command: Command,
  legacyAlias: boolean,
): Promise<void> {
  const globalOptions = getGlobalOptions(command);
  const startedAt = Date.now();
  if (legacyAlias) {
    await emitDeprecatedAliasHint("upgrade", command);
  }
  const result = await runUpgrade(
    target,
    readCliHandlerOptions(command),
    globalOptions,
  );
  printResult(result, globalOptions);
  if (!result.ok) {
    process.exitCode = EXIT_CODE.GENERIC_FAILURE;
  }
  if (globalOptions.profile) {
    printError(
      `profile:command=package-upgrade took_ms=${Date.now() - startedAt}`,
    );
  }
}

function registerLifecycleCommand(
  program: Command,
  vocabulary: LifecycleCommandVocabulary,
): void {
  const noun = vocabulary === "package" ? "package" : "extension";
  const plural = vocabulary === "package" ? "packages" : "extensions";
  const commandName = vocabulary;
  const lifecycleCommand = program
    .command(commandName, { hidden: vocabulary === "extension" })
    .argument(
      "[target]",
      `${noun[0]!.toUpperCase()}${noun.slice(1)} source, name, or scaffold path`,
    )
    .option("--init", `Generate a starter ${noun} scaffold at target path`)
    .option("--scaffold", "Alias for --init")
    .option(
      "--capability <kind>",
      "Starter capability for --init (default: commands)",
      collect,
    )
    .option("--install", `Install a ${noun} source`)
    .option("--dry-run", "Preview install without writes or activation")
    .option("--uninstall", `Uninstall an installed ${noun}`)
    .option("--explore", `List discovered ${plural} in selected scope`)
    .option("--list", "Alias for --explore")
    .option("--manage", `List managed ${plural} and updates`)
    .option("--offline", "Skip remote freshness checks during manage")
    .option(
      "--describe",
      `Show surfaces registered by a loaded ${noun}`,
    )
    .option(
      "--markdown",
      "Render describe as Markdown",
    )
    .option(
      "--output <path>",
      "Write Markdown to a file",
    )
    .option("--reload", `Reload ${plural} without import cache`)
    .option("--watch", "Use watch mode with --reload")
    .option(
      "--doctor",
      `Run ${noun} diagnostics`,
    )
    .option("--catalog", `List bundled first-party ${noun} catalog metadata`)
    .option(
      "--adopt",
      `Adopt unmanaged ${noun}`,
    )
    .option(
      "--adopt-all",
      `Adopt all unmanaged ${plural}`,
    )
    .option("--activate", `Activate a ${noun} in selected scope settings`)
    .option("--deactivate", `Deactivate a ${noun} in selected scope settings`)
    .option("--project", `Use project ${noun} scope (default)`)
    .option("--local", "Alias for --project")
    .option("--global", `Use global ${noun} scope`)
    .option(
      "--gh <github-source>",
      "Install from GitHub shorthand source (owner/repo[/path])",
    )
    .option("--github <github-source>", "Alias for --gh")
    .option("--ref <ref>", "Git ref/branch/tag for GitHub install sources")
    .option(
      "--detail <mode>",
      `${noun[0]!.toUpperCase()}${noun.slice(1)} diagnostics detail mode (summary|deep)`,
    )
    .option(
      "--trace",
      "Include actionable registration traces in doctor deep diagnostics",
    )
    .option(
      "--runtime-probe",
      "Opt-in runtime activation probe for manage output parity",
    )
    .option(
      "--fix-managed-state",
      `Adopt unmanaged ${plural} before diagnostics/update checks`,
    )
    .option(
      "--isolated",
      `Run doctor against project-scope ${plural} only, ignoring global registrations`,
    )
    .option("--ignore-global", "Alias for --isolated")
    .option(
      "--strict-exit",
      "Return non-zero exit when doctor warnings are present (ok=false)",
    )
    .option("--fail-on-warn", "Alias for --strict-exit (doctor)")
    .description(
      vocabulary === "package"
        ? "Manage package lifecycle in project or global scope."
        : "Manage extension lifecycle in project or global scope.",
    )
    .action(
      async (
        target: string | undefined,
        _options: Record<string, unknown>,
        command,
      ) => {
        await executeExtensionCommand(
          target,
          readCliHandlerOptions(command),
          command,
          undefined,
          vocabulary,
        );
      },
    );

  if (vocabulary === "package") {
    lifecycleCommand.alias("packages");
    // `--declarative` scaffolds a `composeExtension` blueprint starter, which is a
    // runtime SDK *value* import — only package-mode authoring links the SDK, so the
    // flag is package-only. It is advertised solely on `pm package` (the top-level
    // lifecycle command and its `init` subcommand below); `scaffoldExtensionProject`
    // still rejects extension-mode + declarative as defense-in-depth for the
    // programmatic/MCP path.
    lifecycleCommand.option(
      "--declarative",
      "Scaffold the composeExtension blueprint starter (any capability)",
    );
  }

  const initCommand = lifecycleCommand
    .command("init")
    .alias("scaffold")
    .argument("<target>", `Scaffold target directory path`)
    .option(
      "--capability <kind>",
      `Capability the starter targets (${SCAFFOLD_CAPABILITIES.join("|")}; default commands)`,
      collect,
    )
    .description(
      vocabulary === "package"
        ? "Generate a starter package scaffold with package metadata, manifest, and entrypoint."
        : "Generate a starter extension scaffold with manifest and entrypoint.",
    );
  if (vocabulary === "package") {
    initCommand.option(
      "--declarative",
      "Scaffold the composeExtension blueprint starter (any capability)",
    );
  }
  addLifecycleScopeOptions(initCommand, vocabulary).action(
    async (target: string, _options: Record<string, unknown>, command) => {
      await executeExtensionCommand(
        target,
        readCliHandlerOptions(command),
        command,
        "init",
        vocabulary,
      );
    },
  );

  addLifecycleScopeOptions(
    lifecycleCommand
      .command("install")
      .option("--dry-run", "Resolve sources and estimate copying without destination writes or activation")
      .argument(
        "[targets...]",
        `${noun[0]!.toUpperCase()}${noun.slice(1)} source (local path, bundled alias, npm: source, wildcard, or GitHub source)`,
      )
      .option(
        "--gh <github-source>",
        "Install from GitHub shorthand source (owner/repo[/path])",
      )
      .option("--github <github-source>", "Alias for --gh")
      .option("--ref <ref>", "Git ref/branch/tag for GitHub install sources")
      .description(
        `Install ${noun} from local path, bundled alias, npm: source, wildcard, or GitHub source.`,
      ),
    vocabulary,
  ).action(
    async (
      targets: string[] | undefined,
      _options: Record<string, unknown>,
      command,
    ) => {
      await executeExtensionInstallCommand(
        targets,
        readCliHandlerOptions(command),
        command,
        vocabulary,
      );
    },
  );

  addLifecycleScopeOptions(
    lifecycleCommand
      .command("uninstall")
      .argument("<target>", `${noun[0]!.toUpperCase()}${noun.slice(1)} name`)
      .description(`Uninstall an installed ${noun}.`),
    vocabulary,
  ).action(
    async (target: string, _options: Record<string, unknown>, command) => {
      await executeExtensionCommand(
        target,
        readCliHandlerOptions(command),
        command,
        "uninstall",
        vocabulary,
      );
    },
  );

  addLifecycleScopeOptions(
    lifecycleCommand
      .command("explore")
      .option("--fields <value>", "Render compact comma-separated row fields, for example: name,version,activation_status")
      .description(`List discovered ${plural} in selected scope.`),
    vocabulary,
  ).action(async (_options: Record<string, unknown>, command) => {
    await executeExtensionCommand(
      undefined,
      readCliHandlerOptions(command),
      command,
      "explore",
      vocabulary,
    );
  });

  addLifecycleScopeOptions(
    lifecycleCommand
      .command("inventory")
      .alias("list")
      .argument("[name]", `${noun[0]!.toUpperCase()}${noun.slice(1)} name or directory to inspect`)
      .option("--fields <value>", `Render compact comma-separated row fields, for example: ${INVENTORY_ROW_FIELDS.slice(0, 3).join(",")},update`)
      .description(`List installed ${plural} in the selected scope, with the last observed update, without activating extension code.`),
    vocabulary,
  ).action(async (name: string | undefined, _options: Record<string, unknown>, command) => {
    await runStaticInventoryCommand(name, command, vocabulary);
  });

  addLifecycleScopeOptions(
    lifecycleCommand
      .command("manage")
      .option("--offline", "Skip remote freshness checks and report unknown update availability")
      .option("--fields <value>", "Render compact comma-separated row fields, for example: name,version,update_available,last_update_remote_version")
      .option(
        "--runtime-probe",
        "Opt-in runtime activation probe for manage output parity",
      )
      .option(
        "--fix-managed-state",
        `Adopt unmanaged ${plural} before diagnostics/update checks`,
      )
      .description(`List managed ${plural} with update-check metadata.`),
    vocabulary,
  ).action(async (_options: Record<string, unknown>, command) => {
    await executeExtensionCommand(
      undefined,
      readCliHandlerOptions(command),
      command,
      "manage",
      vocabulary,
    );
  });

  addLifecycleScopeOptions(
    lifecycleCommand
      .command("describe")
      .argument(
        "[target]",
        `${noun[0]!.toUpperCase()}${noun.slice(1)} name to describe (omit for every loaded ${noun})`,
      )
      .option(
        "--markdown",
        "Render the surface map as a Markdown reference document instead of toon/json",
      )
      .option(
        "--output <path>",
        "Write Markdown output to a file (requires --markdown)",
      )
      .description(
        `Map every surface a loaded ${noun} registers (commands, hooks, item types, providers, overrides, ...).`,
      ),
    vocabulary,
  ).action(
    async (
      target: string | undefined,
      _options: Record<string, unknown>,
      command,
    ) => {
      await executeExtensionCommand(
        target,
        readCliHandlerOptions(command),
        command,
        "describe",
        vocabulary,
      );
    },
  );

  addLifecycleScopeOptions(
    lifecycleCommand
      .command("reload")
      .option("--watch", "Use watch mode for repeated reload checks")
      .description(`Reload ${plural} with cache-busted module imports.`),
    vocabulary,
  ).action(async (_options: Record<string, unknown>, command) => {
    await executeExtensionCommand(
      undefined,
      readCliHandlerOptions(command),
      command,
      "reload",
      vocabulary,
    );
  });

  addLifecycleScopeOptions(
    lifecycleCommand
      .command("doctor")
      .option(
        "--detail <mode>",
        `Detail mode for ${noun} diagnostics (summary|deep)`,
      )
      .option(
        "--trace",
        "Include actionable registration traces in doctor deep diagnostics",
      )
      .option(
        "--fix-managed-state",
        `Adopt unmanaged ${plural} before diagnostics/update checks`,
      )
      .option(
        "--isolated",
        `Run doctor against project-scope ${plural} only, ignoring global registrations`,
      )
      .option("--ignore-global", "Alias for --isolated")
      .option(
        "--strict-exit",
        "Return non-zero exit when doctor warnings are present (ok=false)",
      )
      .option("--fail-on-warn", "Alias for --strict-exit (doctor)")
      .description(
        `Run consolidated ${noun} diagnostics (summary/deep modes).`,
      ),
    vocabulary,
  ).action(async (_options: Record<string, unknown>, command) => {
    await executeExtensionCommand(
      undefined,
      readCliHandlerOptions(command),
      command,
      "doctor",
      vocabulary,
    );
  });

  addLifecycleScopeOptions(
    lifecycleCommand
      .command("catalog")
      .option(
        "--fields <value>",
        "Render compact comma-separated catalog fields, for example: alias,installed,install_command",
      )
      .description(`List bundled first-party ${noun} catalog metadata.`),
    vocabulary,
  ).action(async (_options: Record<string, unknown>, command) => {
    await executeExtensionCommand(
      undefined,
      readCliHandlerOptions(command),
      command,
      "catalog",
      vocabulary,
    );
  });

  addLifecycleScopeOptions(
    lifecycleCommand
      .command("adopt")
      .argument("<target>", `${noun[0]!.toUpperCase()}${noun.slice(1)} name`)
      .option(
        "--gh <owner/repo[/path]>",
        `GitHub provenance shorthand for adopted ${noun}`,
      )
      .option("--github <owner/repo[/path]>", "Alias for --gh")
      .option("--ref <ref>", "Git ref/branch/tag for GitHub shorthand source")
      .description(
        `Adopt an existing unmanaged ${noun} into managed metadata.`,
      ),
    vocabulary,
  ).action(
    async (target: string, _options: Record<string, unknown>, command) => {
      await executeExtensionCommand(
        target,
        readCliHandlerOptions(command),
        command,
        "adopt",
        vocabulary,
      );
    },
  );

  addLifecycleScopeOptions(
    lifecycleCommand
      .command("adopt-all")
      .description(`Adopt all unmanaged ${plural} into managed metadata.`),
    vocabulary,
  ).action(async (_options: Record<string, unknown>, command) => {
    await executeExtensionCommand(
      undefined,
      readCliHandlerOptions(command),
      command,
      "adopt-all",
      vocabulary,
    );
  });

  addLifecycleScopeOptions(
    lifecycleCommand
      .command("migrate")
      .option(
        "--dry-run",
        "Plan active migrations without invoking extension code",
      )
      .description(
        `Plan or apply active ${noun} migrations with durable receipts.`,
      ),
    vocabulary,
  ).action(async (_options: Record<string, unknown>, command) => {
    await executeExtensionCommand(
      undefined,
      readCliHandlerOptions(command),
      command,
      "migrate",
      vocabulary,
    );
  });

  addLifecycleScopeOptions(
    lifecycleCommand
      .command("activate")
      .argument("<target>", `${noun[0]!.toUpperCase()}${noun.slice(1)} name`)
      .description(`Activate a ${noun} in selected scope settings.`),
    vocabulary,
  ).action(
    async (target: string, _options: Record<string, unknown>, command) => {
      await executeExtensionCommand(
        target,
        readCliHandlerOptions(command),
        command,
        "activate",
        vocabulary,
      );
    },
  );

  addLifecycleScopeOptions(
    lifecycleCommand
      .command("deactivate")
      .argument("<target>", `${noun[0]!.toUpperCase()}${noun.slice(1)} name`)
      .description(`Deactivate a ${noun} in selected scope settings.`),
    vocabulary,
  ).action(
    async (target: string, _options: Record<string, unknown>, command) => {
      await executeExtensionCommand(
        target,
        readCliHandlerOptions(command),
        command,
        "deactivate",
        vocabulary,
      );
    },
  );

  if (vocabulary === "package") {
    addUpgradeOptions(
      addPackageScopeOptions(
        lifecycleCommand
          .command("upgrade")
          .argument(
            "[target]",
            "Optional managed package name/source to upgrade; omit to upgrade pm CLI and all managed packages",
          )
          .description(
            "Upgrade the pm CLI/SDK and refresh managed installable pm packages.",
          ),
      ),
    ).action(
      async (
        target: string | undefined,
        _options: Record<string, unknown>,
        command,
      ) => {
        await executeUpgradeCommand(target, command, false);
      },
    );
  }
  // Every lifecycle handler reads Commander's optsWithGlobals(), where the parent's value of a flag both declare
  // wins; read-output admission judges that same view (Codex review round 21 of PR #1815).
  declareCliHandlerOptionViewTree(lifecycleCommand, "ancestors-win");
}

async function runInitCommandAction(
  prefix: string | undefined,
  options: Record<string, unknown>,
  command: Command,
): Promise<void> {
  const globalOptions = getGlobalOptions(command);
  const startedAt = Date.now();
  const workspace = typeof options.workspace === "string" ? options.workspace : undefined;
  const mergeFence = options.mergeFence !== false;
  // Judged here, with what the command runs with: before the action, an extension could still change it (pm-rjcxnk).
  assertInitTargetCompatibility(resolvePmCliVersion(import.meta.url, ["../.."]) ?? "0.0.0", { operand: prefix, path: globalOptions.path, workspace, mergeFence });
  const result = await runInit(prefix, globalOptions, {
    idPrefix:
      typeof options.idPrefix === "string" ? options.idPrefix : undefined,
    preset: typeof options.preset === "string" ? options.preset : undefined,
    defaults: options.defaults === true || options.yes === true,
    author: typeof options.author === "string" ? options.author : undefined,
    agentGuidance:
      typeof options.agentGuidance === "string"
        ? options.agentGuidance
        : undefined,
    typePreset:
      typeof options.typePreset === "string" ? options.typePreset : undefined,
    withPackages: options.withPackages === true,
    mergeFence,
    force: options.force === true,
    workspace,
  });
  const verbose = options.verbose === true;
  // JSON in any spelling is for programs, so it carries the full result, effective telemetry included (GH-1852).
  const emitFullTree = verbose || selectedOutputFormat(globalOptions) === "json";
  printResult(
    emitFullTree ? result : summarizeInitResult(result, true),
    globalOptions,
  );
  if (globalOptions.profile) {
    printError(`profile:command=init took_ms=${Date.now() - startedAt}`);
  }
}

function resolveConfigPositionals(
  scope: string | undefined,
  action: string | undefined,
  key: string | undefined,
  value: string | undefined,
): {
  resolvedScope: string;
  resolvedAction: string;
  resolvedKey: string | undefined;
  resolvedValue: string | undefined;
} {
  const actionShorthands = new Set(["get", "set", "list", "export"]);
  const scopeShorthand = scope !== undefined && actionShorthands.has(scope);
  return {
    resolvedScope: scopeShorthand ? defaultConfigScope(action) : (scope ?? "project"),
    resolvedAction: scopeShorthand ? scope : (action ?? "list"),
    resolvedKey: scopeShorthand ? action : key,
    resolvedValue: scopeShorthand ? key : value,
  };
}

function buildConfigOptions(
  options: Record<string, unknown>,
): Record<string, unknown> {
  return {
    criterion: Array.isArray(options.criterion)
      ? (options.criterion as string[])
      : [],
    format: typeof options.format === "string" ? options.format : undefined,
    policy: typeof options.policy === "string" ? options.policy : undefined,
    value: typeof options.value === "string" ? options.value : undefined,
    clearCriteria: options.clearCriteria === true,
    defaultDepth:
      typeof options.defaultDepth === "string"
        ? options.defaultDepth
        : undefined,
    activityLimit:
      typeof options.activityLimit === "string"
        ? options.activityLimit
        : undefined,
    staleThresholdDays:
      typeof options.staleThresholdDays === "string"
        ? options.staleThresholdDays
        : undefined,
    sectionHierarchy:
      typeof options.sectionHierarchy === "string"
        ? options.sectionHierarchy
        : undefined,
    sectionActivity:
      typeof options.sectionActivity === "string"
        ? options.sectionActivity
        : undefined,
    sectionProgress:
      typeof options.sectionProgress === "string"
        ? options.sectionProgress
        : undefined,
    sectionBlockers:
      typeof options.sectionBlockers === "string"
        ? options.sectionBlockers
        : undefined,
    sectionFiles:
      typeof options.sectionFiles === "string"
        ? options.sectionFiles
        : undefined,
    sectionWorkload:
      typeof options.sectionWorkload === "string"
        ? options.sectionWorkload
        : undefined,
    sectionStaleness:
      typeof options.sectionStaleness === "string"
        ? options.sectionStaleness
        : undefined,
    sectionTests:
      typeof options.sectionTests === "string"
        ? options.sectionTests
        : undefined,
  };
}

async function runConfigCommandAction(
  scope: string | undefined,
  action: string | undefined,
  key: string | undefined,
  value: string | undefined,
  options: Record<string, unknown>,
  command: Command,
): Promise<void> {
  const globalOptions = getGlobalOptions(command);
  const startedAt = Date.now();
  const { resolvedScope, resolvedAction, resolvedKey, resolvedValue } =
    resolveConfigPositionals(scope, action, key, value);
  const result = await runConfig(
    resolvedScope,
    resolvedAction,
    resolvedKey,
    buildConfigOptions(options),
    globalOptions,
    typeof resolvedValue === "string" ? resolvedValue : undefined,
  );
  printResult(result, globalOptions);
  if (globalOptions.profile) {
    printError(`profile:command=config took_ms=${Date.now() - startedAt}`);
  }
}

/** Internal setup helpers exposed only for deterministic unit coverage. */
export const _testOnlyRegisterSetup = {
  normalizeExtensionOptions,
};

/** Register initialization, configuration, package, and extension setup commands. */
export function registerSetupCommands(program: Command): void {
  program
    .command("init")
    .argument(
      "[prefix-or-path]",
      "Optional id prefix, or path-like tracker target such as ./pm-sandbox",
    )
    .option(
      "--prefix, --id-prefix <value>",
      "Set the item ID prefix (alias for the positional prefix)",
    )
    .option(
      "--preset <value>",
      "Governance preset for new setups: minimal|default|strict",
    )
    .option(
      "--defaults",
      "Use non-interactive setup defaults without opening the wizard",
    )
    .option("-y, --yes", "Alias for --defaults (non-interactive setup)")
    .option(
      "--author <value>",
      "Set the default mutation author for this project",
    )
    .option(
      "--agent-guidance <mode>",
      "Agent guidance mode: ask|add|skip|status",
    )
    .option(
      "--type-preset <name>",
      "Register domain item types during init: agile|ops|research",
    )
    .option(
      "--with-packages",
      "Install all bundled first-party packages during initialization",
    )
    .option(
      "--no-merge-fence",
      "Skip automatic merge-driver installation for a fresh Git-backed tracker",
    )
    .option(
      "--workspace <dir>",
      "Initialize repository-local tracker storage at <dir>/.agents/pm",
    )
    .option(
      "--force",
      "Allow initializing tracker files directly in a directory that looks like a workspace root",
    )
    .option(
      "--verbose",
      "Include the full resolved settings tree in the output (default output is a concise summary)",
    )
    .description(
      "Initialize pm storage and defaults for the current workspace or a path-like tracker target.",
    )
    .action(
      async (
        prefix: string | undefined,
        options: Record<string, unknown>,
        command,
      ) => {
        await runInitCommandAction(prefix, options, command);
      },
    );

  program
    .command("config")
    .argument(
      "[scope]",
      "Config scope: project|global, or action shorthand list|export|get|set for project scope",
    )
    .argument("[action]", "Config action: get|set|list|export")
    .argument(
      "[key]",
      "Config key for get|set; use `pm config project list` for the complete typed inventory, including mutation-guard-* policies",
    )
    .argument(
      "[value]",
      'Value for set, validated by key. Dotted leaves accept values (e.g. context.default_depth deep); the context group takes --default-depth/--section-* flags.',
    )
    .option(
      "--criterion <text>",
      "Criteria value for definition-of-done, metadata-required-fields, or lifecycle pattern keys (repeatable for set)",
      collect,
    )
    .option(
      "--clear-criteria",
      "Clear criteria-list keys for config set operations",
    )
    .option("--format <value>", "Item format for item-format key: toon")
    .option(
      "--policy <value>",
      "Policy key values: history-missing-stream-policy=auto_create|strict_error; sprint-release-format-policy=warn|strict_error; parent-reference-policy=warn|strict_error; governance-preset=minimal|default|strict|custom; governance-ownership-enforcement=none|warn|strict; governance-create-mode-default=progressive|strict; governance-close-validation-default=off|warn|strict; governance-require-close-reason=enabled|disabled; governance-parent-reference-policy=warn|strict_error; governance-metadata-validation-profile=core|strict|custom; governance-force-required-for-stale-lock=enabled|disabled; governance-duplicate-detection-mode=off|advisory|strict; test-result-tracking=enabled|disabled; untrusted-linked-test-execution=enabled|disabled; telemetry-tracking=enabled|disabled",
    )
    .option(
      "--value <value>",
      "Typed nested setting value. Mutation guards: require-attributed-author=true|false, secret-guard=off|advise|block, stale-in-progress-hours=integer>=1. Kebab-case is preferred; underscore aliases remain accepted.",
    )
    .option(
      "--default-depth <value>",
      "Context default depth: brief|standard|deep|full",
    )
    .option("--activity-limit <n>", "Context default activity limit")
    .option("--stale-threshold-days <n>", "Context staleness cutoff in days")
    .option(
      "--section-hierarchy <value>",
      "Enable/disable context hierarchy section (true|false)",
    )
    .option(
      "--section-activity <value>",
      "Enable/disable context activity section (true|false)",
    )
    .option(
      "--section-progress <value>",
      "Enable/disable context progress section (true|false)",
    )
    .option(
      "--section-blockers <value>",
      "Enable/disable context blockers section (true|false)",
    )
    .option(
      "--section-files <value>",
      "Enable/disable context files section (true|false)",
    )
    .option(
      "--section-workload <value>",
      "Enable/disable context workload section (true|false)",
    )
    .option(
      "--section-staleness <value>",
      "Enable/disable context staleness section (true|false)",
    )
    .option(
      "--section-tests <value>",
      "Enable/disable context tests section (true|false)",
    )
    .description(
      "Read or update pm settings for the current workspace or global profile.",
    )
    .action(
      async (
        scope: string | undefined,
        action: string | undefined,
        key: string | undefined,
        value: string | undefined,
        options: Record<string, unknown>,
        command,
      ) => {
        await runConfigCommandAction(
          scope,
          action,
          key,
          value,
          options,
          command,
        );
      },
    );

  registerLifecycleCommand(program, "extension");
  registerLifecycleCommand(program, "package");

  declareCliHandlerOptionView(addPackageScopeOptions(
    program
      .command("install", { hidden: true })
      .option("--dry-run", "Resolve sources and estimate copying without destination writes or activation")
      .argument(
        "[targets...]",
        "Package source (local path, bundled alias, npm: source, wildcard, or GitHub source)",
      )
      .option(
        "--gh <github-source>",
        "Install from GitHub shorthand source (owner/repo[/path])",
      )
      .option("--github <github-source>", "Alias for --gh")
      .option("--ref <ref>", "Git ref/branch/tag for GitHub install sources")
      .description(
        "Install a pm package into the project package scope by default.",
      ),
  ).action(
    async (
      targets: string[] | undefined,
      _options: Record<string, unknown>,
      command,
    ) => {
      await emitDeprecatedAliasHint("install", command);
      await executeExtensionInstallCommand(
        targets,
        readCliHandlerOptions(command),
        command,
        "package",
      );
    },
  ), "ancestors-win");

  declareCliHandlerOptionView(addUpgradeOptions(
    addPackageScopeOptions(
      program
        .command("upgrade", { hidden: true })
        .argument(
          "[target]",
          "Optional managed package name/source to upgrade; omit to upgrade pm CLI and all managed packages",
        )
        .description(
          "Upgrade the pm CLI/SDK and refresh managed installable pm packages.",
        ),
    ),
  ).action(
    async (
      target: string | undefined,
      _options: Record<string, unknown>,
      command,
    ) => {
      await executeUpgradeCommand(target, command, true);
    },
  ), "ancestors-win");
}
