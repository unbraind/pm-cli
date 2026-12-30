/**
 * @module sdk/cli-contracts/runtime-contracts
 *
 * Assembles executable core and package contracts into bounded discovery
 * projections shared by CLI, SDK, and MCP consumers.
 */
import { publishReadOnlyDeclaration } from "../../core/extensions/command-visibility-tier.js";
import { PM_TOOL_PARAMETER_PROPERTIES } from "./tool-parameter-tables.js";
import {
  resolveExtensionFlagValueContract,
  resolveExtensionLongFlagName,
  EXIT_CODE,
  SETTINGS_DEFAULTS,
  type GlobalOptions,
  PmCliError,
  activateExtensions,
  collectRegistrableExtensionCommandsByPackage,
  getActiveExtensionRegistrations,
  loadExtensions,
  type ExtensionRegistrationRegistry,
  type FlagDefinition,
  type RegisteredExtensionCommandDefinition,
  type RegisteredExtensionFlagDefinitions,
  pathExists,
  commandOptionFlagLabel,
  resolveCommandOptionPolicyState,
  resolveItemTypeRegistry,
  resolveRuntimeFieldRegistry,
  resolveRuntimeStatusRegistry,
  type RuntimeFieldRegistry,
  getSettingsPath,
  resolvePmRoot,
  readSettings,
} from "../runtime-primitives.js";
import { PM_HISTORY_OPERATION_CONTRACT } from "../../core/history/operation-contract.js";
import {
  buildMcpToolContracts,
  type McpToolContract,
} from "../../mcp/tool-definitions.js";
import {
  ACTIVITY_COMMANDER_STRING_OPTION_CONTRACTS,
  ACTIVITY_FLAG_CONTRACTS,
  AGGREGATE_FLAG_CONTRACTS,
  ASSURANCE_FLAG_CONTRACTS,
  APPEND_FLAG_CONTRACTS,
  CALENDAR_COMMANDER_STRING_OPTION_CONTRACTS,
  CALENDAR_FLAG_CONTRACTS,
  CLAIM_FLAG_CONTRACTS,
  CLOSE_TASK_FLAG_CONTRACTS,
  COMMENTS_FLAG_CONTRACTS,
  CLOSE_FLAG_CONTRACTS,
  CLOSE_MANY_FLAG_CONTRACTS,
  COMPLETION_FLAG_CONTRACTS,
  CONFIG_FLAG_CONTRACTS,
  CONTRACTS_FLAG_CONTRACTS,
  COPY_FLAG_CONTRACTS,
  CONTEXT_COMMANDER_STRING_OPTION_CONTRACTS,
  CONTEXT_FLAG_CONTRACTS,
  CREATE_COMMANDER_REPEATABLE_OPTION_CONTRACTS,
  CREATE_COMMANDER_STRING_OPTION_CONTRACTS,
  CREATE_FLAG_CONTRACTS,
  DELETE_FLAG_CONTRACTS,
  DEPS_FLAG_CONTRACTS,
  GRAPH_FLAG_CONTRACTS,
  DOCS_FLAG_CONTRACTS,
  EXTENSION_ACTIVATE_FLAG_CONTRACTS,
  EXTENSION_ADOPT_ALL_FLAG_CONTRACTS,
  EXTENSION_ADOPT_FLAG_CONTRACTS,
  EXTENSION_CATALOG_FLAG_CONTRACTS,
  EXTENSION_DEACTIVATE_FLAG_CONTRACTS,
  EXTENSION_DESCRIBE_FLAG_CONTRACTS,
  EXTENSION_DOCTOR_FLAG_CONTRACTS,
  EXTENSION_EXPLORE_FLAG_CONTRACTS,
  EXTENSION_INVENTORY_FLAG_CONTRACTS,
  EXTENSION_FLAG_CONTRACTS,
  EXTENSION_INIT_FLAG_CONTRACTS,
  EXTENSION_INSTALL_FLAG_CONTRACTS,
  EXTENSION_MANAGE_FLAG_CONTRACTS,
  EXTENSION_MIGRATE_FLAG_CONTRACTS,
  EXTENSION_RELOAD_FLAG_CONTRACTS,
  EXTENSION_UNINSTALL_FLAG_CONTRACTS,
  FILES_FLAG_CONTRACTS,
  FOCUS_FLAG_CONTRACTS,
  GC_FLAG_CONTRACTS,
  GET_FLAG_CONTRACTS,
  GUIDE_FLAG_CONTRACTS,
  GLOBAL_FLAG_CONTRACTS,
  HEALTH_FLAG_CONTRACTS,
  HISTORY_FLAG_CONTRACTS,
  HISTORY_COMPACT_FLAG_CONTRACTS,
  HISTORY_REDACT_FLAG_CONTRACTS,
  HISTORY_REPAIR_FLAG_CONTRACTS,
  HISTORY_AUTHOR_ACKNOWLEDGE_FLAG_CONTRACTS,
  INSTALL_FLAG_CONTRACTS,
  INIT_FLAG_CONTRACTS,
  ITEM_COMPLETE_FLAG_CONTRACTS,
  ITEM_MUTATE_FLAG_CONTRACTS,
  ITEM_REOPEN_FLAG_CONTRACTS,
  LEARNINGS_FLAG_CONTRACTS,
  LIST_COMMANDER_STRING_OPTION_CONTRACTS,
  LIST_FILTER_FLAG_CONTRACTS,
  MERGE_FLAG_CONTRACTS,
  NOTES_FLAG_CONTRACTS,
  PACKAGE_FLAG_CONTRACTS,
  PACKAGE_INIT_FLAG_CONTRACTS,
  PM_EXTENSION_CAPABILITY_CONTRACTS,
  PM_EXTENSION_POLICY_MODE_CONTRACTS,
  PM_EXTENSION_POLICY_SURFACE_CONTRACTS,
  PM_EXTENSION_SANDBOX_PROFILE_CONTRACTS,
  PM_EXTENSION_SERVICE_NAME_CONTRACTS,
  PM_EXTENSION_TRUST_MODE_CONTRACTS,
  PM_OUTPUT_DEGRADATION_STEPS,
  PLAN_FLAG_CONTRACTS,
  PM_CORE_COMMAND_NAMES,
  PM_DEPRECATED_TOOL_ACTIONS,
  PM_TOOL_ACTIONS,
  PM_TOOL_PARAMETERS_SCHEMA,
  REINDEX_FLAG_CONTRACTS,
  RELEASE_FLAG_CONTRACTS,
  RESTORE_FLAG_CONTRACTS,
  SCHEMA_FLAG_CONTRACTS,
  PROFILE_FLAG_CONTRACTS,
  SEARCH_COMMANDER_STRING_OPTION_CONTRACTS,
  EVAL_FLAG_CONTRACTS,
  EVENTS_FLAG_CONTRACTS,
  WORKSPACE_FLAG_CONTRACTS,
  NEXT_FLAG_CONTRACTS,
  SEARCH_FLAG_CONTRACTS,
  STATS_FLAG_CONTRACTS,
  DUPLICATES_FLAG_CONTRACTS,
  START_TASK_FLAG_CONTRACTS,
  PAUSE_TASK_FLAG_CONTRACTS,
  TELEMETRY_FLAG_CONTRACTS,
  TEST_ALL_FLAG_CONTRACTS,
  TEST_FLAG_CONTRACTS,
  TEST_RUNS_FLAG_CONTRACTS,
  UPDATE_COMMANDER_REPEATABLE_OPTION_CONTRACTS,
  UPDATE_COMMANDER_STRING_OPTION_CONTRACTS,
  UPDATE_FLAG_CONTRACTS,
  UPDATE_MANY_FLAG_CONTRACTS,
  UPGRADE_FLAG_CONTRACTS,
  VALIDATE_FLAG_CONTRACTS,
  compactFlagAliasContracts,
  SUBCOMMAND_GLOBAL_FLAG_CONTRACTS,
  PM_COMMAND_ALIAS_CONTRACTS,
  PM_DIAGNOSTIC_OUTPUT_BUDGET_CONTRACTS,
  resolvePmCommandOutputBudget,
  type CliFlagContract,
  type CommanderOptionAliasContract,
  type PmCommandOutputBudgetContract,
  type PmDiagnosticOutputBudgetContract,
  type PmCommandAliasContract,
} from "../cli-contracts.js";
import { PM_NAMESPACED_COMMAND_ALIASES, resolvePmCommandOperation } from "./command-aliases.js";
import {
  FILES_DISCOVER_FLAG_CONTRACTS,
  FILES_LOOKUP_FLAG_CONTRACTS,
  HISTORY_ATTEST_FLAG_CONTRACTS,
  PACKAGE_OWNED_COMMANDS,
  hasCoreInheritedFlagSurface,
  PM_POSITIONAL_ACTION_FLAG_CONTRACTS,
  cliFlagContractSpellings,
  resolveCoreCommandInheritedFlagContracts,
  resolveExtensionCommandInheritedFlagContracts,
  resolveSubcommandFlagContractsForCommand,
} from "./flag-contracts.js";
import { collectExtensionFlagDefinitionsForCommand, isCommandOptionName, isDirectOptionName, resolveExtensionFlagOptionKey } from "../extension/command-options.js";
import { hasNamedOperands, neededOperandCount } from "../extension/action-operands.js";
import { expectHashAdmissionCondition, isExpectHashAdmissibleAction } from "../lifecycle/expect-hash-admission.js";
import {
  GOVERNANCE_CLOSE_VALIDATION_DEFAULT_VALUES,
  GOVERNANCE_CREATE_MODE_DEFAULT_VALUES,
  GOVERNANCE_OWNERSHIP_ENFORCEMENT_VALUES,
  GOVERNANCE_WORKFLOW_ENFORCEMENT_VALUES,
} from "../../types.js";
import {
  BRIEF_LIST_FIELDS,
  DEFAULT_COMPACT_LIST_FIELDS,
  LIST_COMMAND_DEFAULT_PROJECTIONS,
  type ListCommandName,
  type ListProjectionMode,
} from "../query/list.js";
import {
  getActiveContextIntentContracts,
  type PmContextIntentContract,
} from "../context-intent-contracts.js";
import {
  readOutputIncludeModeOptions,
  resolveReadOutputSurface,
  PM_READ_OUTPUT_SURFACE_CONTRACTS,
  type PmReadOutputSurfaceContract,
} from "../read-output-contracts.js";
import {
  enrichCliFlagInvocationContracts,
  type CliFlagInvocationContract,
} from "../flag-invocation-contracts.js";
import {
  resolvePmCommandVisibilityTier,
  type PmCommandVisibilityTier,
} from "../agent-capability-contracts.js";
import { PM_ERROR_CODE_CATALOG } from "../generated-error-code-catalog.js";
import type { PmErrorCodeContract } from "../error-code-catalog.js";
import {
  resolvePmCommandOutputEnvelope,
  type PmCommandOutputEnvelopeContract,
} from "../output-contracts.js";
import {
  PM_COMMAND_EXIT_OUTCOME_CONTRACTS,
  resolvePmCommandExitContract,
  type PmCommandExitContract,
  type PmCommandExitOutcomeContract,
} from "./command-exit-contracts.js";
import { BUILTIN_RELATIONSHIP_KINDS } from "../relationship-kinds/contract.js";
import {
  ASSURANCE_GATE_TRIGGERS,
  ASSURANCE_MEASUREMENT_SOURCE_KINDS,
} from "../governance/assurance.js";
import {
  PM_CLI_GRAMMAR_CONTRACT,
  PM_COMMAND_DESTINATION_CONTRACTS,
  PM_COMMAND_POSITIONAL_CONTRACTS,
  PM_POSITIONAL_ACTION_CONTRACTS,
  positionalShapeKey,
  resolvePmCommandPositionalContract,
  type PmCommandPositionalContract,
  type PmCommandDestinationContract,
} from "./grammar-contracts.js";

/** Documents the contracts command options payload exchanged by command, SDK, and package integrations. */
export interface ContractsCommandOptions {
  /** Value that configures or reports action for this contract. */
  action?: string;
  /** Value that configures or reports command for this contract. */
  command?: string;
  /** Value that configures or reports summary for this contract. */
  summary?: boolean;
  /** Value that configures or reports schema only for this contract. */
  schemaOnly?: boolean;
  /** Value that configures or reports flags only for this contract. */
  flagsOnly?: boolean;
  /** Value that configures or reports availability only for this contract. */
  availabilityOnly?: boolean;
  /** Value that configures or reports runtime only for this contract. */
  runtimeOnly?: boolean;
  /** Value that configures or reports full for this contract. */
  full?: boolean;
}

interface CommandFlagSurface {
  command: string;
  canonical_command?: string;
  visibility?: PmCommandVisibilityTier;
  flags: CliFlagContract[];
  positionals?: PmCommandPositionalContract["slots"];
  flag_invocations?: CliFlagInvocationContract[];
  /** Host-owned flags the command accepts beyond its own rows: every extension-provided command (pm-gh1666), and a core command when the request names it (pm-6vk110). */
  inherited_flags?: CliFlagContract[];
  provider?: "core" | "extension" | "mixed";
  extension_sources?: Array<{
    layer: "global" | "project";
    name: string;
  }>;
}

/** Grouped command-alias projection retained for backward-compatible consumers. */
export interface CommandAliasSurface {
  /** Canonical command path shared by the grouped aliases. */
  canonical: string;
  /** Accepted alternate spellings for the canonical path. */
  aliases: string[];
  /** Per-spelling lifecycle, visibility, replacement, and ownership metadata. */
  contracts?: PmCommandAliasContract[];
}

/** Machine-readable projection behavior for one list command. */
interface ListCommandProjectionSurface {
  command: ListCommandName;
  default: Exclude<ListProjectionMode, "fields">;
  brief_fields: string[];
  compact_fields: string[];
}

/** Documents the contracts result payload exchanged by command, SDK, and package integrations. */
export interface ContractsResult {
  /** Immutable event names, historical aliases, and package operation grammar. */
  history_operations?: typeof PM_HISTORY_OPERATION_CONTRACT;
  /** Value that configures or reports schema version for this contract. */
  schema_version: string | null;
  /** Value that configures or reports schema id for this contract. */
  schema_id: string | null;
  /** Value that configures or reports selected for this contract. */
  selected: {
    action: string | null;
    command: string | null;
    summary: boolean;
    schema_only: boolean;
    flags_only: boolean;
    availability_only: boolean;
    runtime_only: boolean;
    command_scoped: boolean;
  };
  /** Value that configures or reports actions for this contract. */
  actions?: string[];
  /** Value that configures or reports action availability for this contract. */
  action_availability?: ContractsActionAvailability[];
  /** Value that configures or reports commands for this contract. */
  commands: string[];
  /** Value that configures or reports schema for this contract. */
  schema?: Record<string, unknown>;
  /** Value that configures or reports schema omitted reason for this contract. */
  schema_omitted_reason?: string;
  /** Value that configures or reports command flags omitted reason for this contract. */
  command_flags_omitted_reason?: string;
  /** Why an unscoped catalog lists no inherited host rows on core commands, and how to read them (pm-6vk110). */
  core_inherited_flags_omitted_reason?: string;
  /** Value that configures or reports commander aliases omitted reason for this contract. */
  commander_aliases_omitted_reason?: string;
  /** Value that configures or reports command flags for this contract. */
  command_flags?: CommandFlagSurface[];
  /** Default and named field projections for list-family commands in scope. */
  list_projections?: ListCommandProjectionSurface[];
  /** Value that configures or reports command aliases for this contract. */
  command_aliases?: CommandAliasSurface[];
  /** Compact projections omit alias lifecycle metadata; restore it with --full. */
  command_alias_contracts_omitted_reason?: string;
  /** Noun–verb routing policy and exhaustive current-command destinations. */
  grammar_contracts?: {
    nouns: readonly string[];
    shared_verbs: readonly string[];
    scope_before_verb: boolean;
    visible_top_level_ceiling: number;
    ceiling_raise_requires_pm_item: boolean;
    positional_shape_budget: number;
    positional_shape_count: number;
    positional_action_count: number;
    positional_action_parents: readonly string[];
    positional_signatures?: readonly PmCommandPositionalContract[];
    destinations?: readonly PmCommandDestinationContract[];
  };
  /** Value that configures or reports commander aliases for this contract. */
  commander_aliases?: Record<string, CommanderOptionAliasContract[]>;
  /** Value that configures or reports extension commands for this contract. */
  extension_commands?: ExtensionCommandContract[];
  /** Value that configures or reports command summaries for this contract. */
  command_summaries?: CommandSummarySurface[];
  /** Shared deterministic degradation policy for command output budgets. */
  output_policy?: {
    token_estimate: "ceil(utf8_bytes / 4)";
    degradation_ladder: string[];
    allows_unbounded_opt_out: boolean;
  };
  /** Exact per-command projection vocabularies and the scope of the compatibility union. */
  output_projection_contracts?: {
    global_ladder_field: "output_policy.degradation_ladder";
    global_ladder_scope: "union_not_per_command";
    discovery: "pm contracts --command <command> --summary";
    commands?: Array<{ command: string; modes: string[] }>;
  };
  /** Value that configures or reports runtime schema for this contract. */
  runtime_schema?: {
    statuses: string[];
    open_status: string;
    close_status: string;
    canceled_status: string;
    types: string[];
    fields_by_command: Record<string, string[]>;
  };
  /** Canonical relationship ontology and accepted compatibility aliases. */
  relationship_kind_contracts?: Array<{
    canonical: string;
    aliases: string[];
    inverse?: string;
    ordering: boolean;
    hierarchy: boolean;
  }>;
  /** Value that configures or reports extension contracts for this contract. */
  extension_contracts?: {
    capabilities: string[];
    services: string[];
    policy_modes: string[];
    /** Settings path governed by policy_modes; prevents conflation with workflow governance. */
    policy_mode_scope: "extensions.policy.mode";
    policy_surfaces: string[];
    trust_modes: string[];
    /** Settings path governed by trust_modes. */
    trust_mode_scope: "extensions.policy.trust_mode";
    sandbox_profiles: string[];
    manifest_versions: number[];
    compatibility: {
      current: string;
      previous: string[];
      breaking_strategy: string;
    };
  };
  /** Canonical value domains accepted by project governance config setters. */
  governance_contracts?: {
    ownership_enforcement_modes: string[];
    create_modes: string[];
    close_validation_modes: string[];
    workflow_enforcement_modes: string[];
  };
  /** Authoritative assurance declaration vocabularies for SDK and host validation. */
  assurance_contracts?: {
    measurement_source_kinds: readonly string[];
    gate_triggers: readonly string[];
  };
  // pm-4os2: static MCP tool surface (tool names, required fields, inputSchema
  // shapes) so the contract golden file catches unintended MCP schema drift.
  // Emitted with --full only — the snapshot script runs `pm contracts --full`.
  /** Value that configures or reports mcp tools for this contract. */
  mcp_tools?: McpToolContract[];
  /** Built-in intent-scoped read projections available to CLI, SDK, MCP, and package consumers. */
  context_intents?: readonly PmContextIntentContract[];
  /** Canonical include, amount, cost, and encoding contracts for every built-in read surface. */
  read_output_dimensions?: readonly PmReadOutputSurfaceContract[];
  /** Exhaustive stable and provisional machine-readable failure vocabulary. */
  error_codes?: readonly PmErrorCodeContract[];
  /** Format-aware budgets and envelope families for every active command. */
  command_output_contracts?: Array<{
    budget: PmCommandOutputBudgetContract;
    envelope: PmCommandOutputEnvelopeContract;
  }>;
  /** Binding ceilings and action-preserving degradation for diagnostic families. */
  diagnostic_output_contracts?: readonly PmDiagnosticOutputBudgetContract[];
  /** Stable outcome vocabulary and exhaustive per-command process exit sets. */
  command_exit_contracts?: {
    vocabulary: readonly PmCommandExitOutcomeContract[];
    command_sets: Array<{
      commands: string[];
      exit_codes: PmCommandExitContract["exit_codes"];
    }>;
  };
}

type PmToolAction = (typeof PM_TOOL_ACTIONS)[number];

/** Documents the contracts action availability payload exchanged by command, SDK, and package integrations. */
export interface ContractsActionAvailability {
  /** Value that configures or reports action for this contract. */
  action: string;
  /** Value that configures or reports invocable for this contract. */
  invocable: boolean;
  /** Value that configures or reports available for this contract. */
  available: boolean;
  /** Value that configures or reports requires extension for this contract. */
  requires_extension: boolean;
  /** Value that configures or reports provider for this contract. */
  provider: "core" | "extension";
  /** Value that configures or reports disabled reason for this contract. */
  disabled_reason: string | null;
  /** Filesystem path used for command resolution. */
  command_path: string | null;
  /** Value that configures or reports cli exposed for this contract. */
  cli_exposed: boolean;
  /** Value that configures or reports policy state for this contract. */
  policy_state?: {
    mode: string;
    trust_mode: string;
    default_sandbox_profile: string;
  };
}

/** A package that overrides a command path during activation. */
interface ExtensionCommandOverrideClaimant {
  command: string;
  layer: "global" | "project";
  name: string;
}

interface RuntimeExtensionActionProbe {
  handlers: Set<string>;
  disabledReason: string | null;
  commandDefinitions: RegisteredExtensionCommandDefinition[];
  flagRegistrations: RegisteredExtensionFlagDefinitions[];
  /** Override registrations from activation; absent in probes that predate them. */
  commandOverrides?: ExtensionCommandOverrideClaimant[];
  /**
   * Per package (`<layer>:<name>`), the paths it declares in its contribution
   * inventory under its activation list
   * (`collectRegistrableExtensionCommandsByPackage`); absent when unknown.
   */
  inventoryDeclaredByPackage?: ReadonlyMap<string, ReadonlySet<string>>;
  registrations: ExtensionRegistrationRegistry | null;
  policyState: {
    mode: string;
    trust_mode: string;
    default_sandbox_profile: string;
  };
}

interface ExtensionCommandContract {
  /** Read-only structured output declaration contributed by the package. */
  read_output?: RegisteredExtensionCommandDefinition["read_output"];
  /** Package-declared discovery tier, retained for full and scoped inspection. */
  tier?: PmCommandVisibilityTier;
  command: string;
  action: string;
  source: {
    layer: "global" | "project";
    name: string;
  } | null;
  /**
   * Earlier registrants of the same command path, in registration order, when
   * more than one package registered it; the last registrant (`source`) wins
   * dispatch and activation warns `extension_command_handler_collision`.
   * Absent when the command has a single registrant (pm-j5za12).
   */
  displaced_sources?: Array<{
    layer: "global" | "project";
    name: string;
  }>;
  /**
   * Packages that override this command path, in registration order. An
   * override on a path that also has a handler is a collision the loader warns
   * as `extension_command_override_handler_overlap`. Absent without overrides.
   */
  override_sources?: Array<{
    layer: "global" | "project";
    name: string;
  }>;
  /**
   * False when the registering package (`source`) does not declare this path
   * in its own contribution inventory under its activation list (the loader's
   * `collectRegistrableExtensionCommandsByPackage` reading). Either the package
   * has no inventory and activates through capability heuristics, or it serves
   * the path only during unrestricted discovery. Absent otherwise.
   */
  inventory_declared?: false;
  /** True when the package declares that the command only reads, so an older pm may run it in a pinned project (pm-1o4d8t). */
  read_only?: true;
  description: string | null;
  intent: string | null;
  arguments: Array<{
    name: string;
    required: boolean;
    variadic: boolean;
    description: string | null;
  }>;
  /**
   * Present when a call as an action gives the operands in order as args, because one
   * of the names already means something else there (pm-gh1940): `required`, or
   * `optional` where none is needed or an option of the command has the name.
   */
  operands_in_order?: "required" | "optional";
  flags: CliFlagContract[];
  examples: string[];
  failure_hints: string[];
}

interface CommandSummarySurface {
  command: string;
  aliases?: string[];
  intent: string;
  /** Non-default provenance in compact output; exhaustive provenance in full output. */
  intent_source?: "command" | "description" | "generated";
  flags?: string[];
  default_max_estimated_tokens: number;
  /** Full-projection format detail; compact summaries retain the canonical default only. */
  default_max_estimated_tokens_by_format?: {
    toon: number;
    json: number;
  };
}

const AGENT_BOOTSTRAP_FLAGS = new Map<string, readonly string[]>([
  // Bootstrap exposes bounded paging; compatibility projections remain in full contracts/help.
  ["activity", ["--limit", "--after", "--full"]],
  [
    "claim",
    [
      "--if-available",
      "--next",
      "--type",
      "--priority",
      "--token-budget",
      "--explain-ranking",
    ],
  ],
  [
    "close",
    [
      "--reason",
      "--validate-close",
      "--resolution",
      "--expected-result",
      "--actual-result",
      "--message",
    ],
  ],
  [
    "context",
    [
      "--limit",
      "--after",
      "--depth",
      "--section",
      "--token-budget",
      "--explain-ranking",
    ],
  ],
  [
    "contracts",
    [
      "--command",
      "--flags-only",
      "--summary",
      "--runtime-only",
      "--availability-only",
      "--full",
    ],
  ],
  [
    "create",
    ["--title", "--type", "--status", "--priority", "--dep", "--comment"],
  ],
  [
    "get",
    ["--full", "--depth", "--fields", "--tree", "--tree-depth", "--format"],
  ],
  [
    "health",
    [
      "--check-only",
      "--summary",
      "--brief",
      "--check-telemetry",
      "--strict-exit",
      "--full",
    ],
  ],
  ["list", ["--status", "--type", "--limit", "--after", "--brief", "--fields"]],
  [
    "next",
    [
      "--limit",
      "--blocked-limit",
      "--ready-only",
      "--token-budget",
      "--explain-ranking",
      "--format",
    ],
  ],
  [
    "search",
    ["--mode", "--status", "--type", "--limit", "--after", "--fields"],
  ],
  [
    "update",
    ["--status", "--message", "--dep", "--comment", "--file", "--test"],
  ],
  [
    "validate",
    [
      "--check-resolution",
      "--check-history-drift",
      "--check-storage-integrity",
      "--counts",
      "--strict-exit",
      "--fix-hints",
    ],
  ],
]);

const AGENT_BOUNDED_FLAG_PRIORITY = [
  "--limit",
  "--after",
  "--offset",
  "--token-budget",
  "--brief",
  "--summary",
  "--compact",
  "--fields",
  "--full",
  "--format",
  "--since",
  "--until",
] as const;

const LIST_COMMAND_NAMES = new Set([
  "list",
  "list-all",
  "list-draft",
  "list-open",
  "list-in-progress",
  "list-blocked",
  "list-closed",
  "list-canceled",
]);

const PACKAGE_OWNED_ACTIONS = new Set<string>([
  "calendar",
  "guide",
  "reindex",
  "completion",
  "test-runs-list",
  "test-runs-status",
  "test-runs-logs",
  "test-runs-stop",
  "test-runs-resume",
  "templates-list",
  "templates-save",
  "templates-show",
]);



const PACKAGE_OWNED_COMMAND_INSTALL_HINTS = new Map<string, string>([
  ["meet", "calendar"],
  ["event", "calendar"],
  ["remind", "calendar"],
  ["search-advanced", "search-advanced"],
  ["dedupe-audit", "governance-audit"],
  ["dedupe-merge", "governance-audit"],
  ["comments-audit", "governance-audit"],
  ["cal", "calendar"],
  ["calendar", "calendar"],
  ["completion", "guide-shell"],
  ["completion-statuses", "guide-shell"],
  ["completion-tags", "guide-shell"],
  ["completion-types", "guide-shell"],
  ["guide", "guide-shell"],
  ["reindex", "search-advanced"],
  ["normalize", "governance-audit"],
  ["templates", "templates"],
  ["templates list", "templates"],
  ["templates save", "templates"],
  ["templates show", "templates"],
  ["test-runs", "linked-test-adapters"],
  ["test-runs list", "linked-test-adapters"],
  ["test-runs status", "linked-test-adapters"],
  ["test-runs logs", "linked-test-adapters"],
  ["test-runs stop", "linked-test-adapters"],
  ["test-runs resume", "linked-test-adapters"],
]);

const PACKAGE_OWNED_ACTION_COMMAND_PATHS = new Map<string, string>([
  ["calendar", "calendar|cal"],
  ["guide", "guide"],
  ["reindex", "reindex"],
  ["completion", "completion"],
  ["test-runs-list", "test-runs|test-runs list"],
  ["test-runs-status", "test-runs status"],
  ["test-runs-logs", "test-runs logs"],
  ["test-runs-stop", "test-runs stop"],
  ["test-runs-resume", "test-runs resume"],
  ["templates-list", "templates|templates list"],
  ["templates-save", "templates save"],
  ["templates-show", "templates show"],
]);

const PACKAGE_OWNED_COMMAND_ACTIONS = new Map(
  [...PACKAGE_OWNED_ACTION_COMMAND_PATHS.entries()].flatMap(
    ([action, commandPaths]) =>
      splitCommandPathAliases(commandPaths).map(
        (commandPath) => [commandPath, action] as const,
      ),
  ),
);

const CANONICAL_COMMAND_ALIASES: CommandAliasSurface[] = [
  {
    canonical: "context",
    aliases: ["ctx"],
  },
  {
    canonical: "package",
    aliases: ["extension", "packages"],
  },
];

const COMMAND_ALIAS_TO_CANONICAL = new Map(
  CANONICAL_COMMAND_ALIASES.flatMap((entry) =>
    entry.aliases.map((alias) => [alias, entry.canonical] as const),
  ),
);

const COMMAND_NAMESPACE_DISPLAY_LIMIT = 10;
const COMMAND_NAMESPACE_FALLBACK_LIMIT = 20;

const COMMAND_INTENTS = new Map<string, string>([
  ["activity", "Read activity."],
  ["aggregate", "Group counts."],
  ["append", "Append body."],
  ["assurance", "Evaluate assurance."],
  ["assurance derive", "Derive checks."],
  ["assurance risk", "Select checks for changes."],
  ["assurance lineages", "Measure recurrence coverage."],
  ["beads", "Manage Beads interoperability."],
  ["cal", "Manage calendar integration."],
  ["calendar", "Manage calendar integration."],
  ["changelog", "Generate changelog output."],
  ["claim", "Claim work."],
  ["close", "Close work."],
  ["close-many", "Close matching work."],
  ["close-task", "Close task work."],
  ["command-kit", "Inspect command authoring primitives."],
  ["comments", "Manage comments."],
  ["comments-audit", "Audit comment governance."],
  ["completion", "Generate shell completions."],
  ["config", "Manage settings."],
  ["context", "Build context."],
  ["contracts", "Inspect contracts."],
  ["copy", "Copy work."],
  ["create", "Create work."],
  ["dedupe-audit", "Audit duplicate work."],
  ["dedupe-merge", "Merge duplicate work."],
  ["delete", "Delete work."],
  ["deps", "Manage deps."],
  ["duplicates", "Find duplicate clusters."],
  ["docs", "Link docs."],
  ["eval", "Run evaluations."],
  ["event", "Manage events."],
  ["events", "Read events."],
  ["files", "Link files."],
  ["focus", "Manage focus."],
  ["gc", "Clean caches."],
  ["get", "Read item."],
  ["graph", "Query graph."],
  ["guide", "Show user guides."],
  ["health", "Check health."],
  ["help", "Show help."],
  ["history", "Inspect history."],
  ["init", "Initialize workspace."],
  ["install", "Install packages."],
  ["item", "Mutate items."],
  ["learnings", "Manage learnings."],
  ["list", "List work."],
  ["list-all", "List work across every status."],
  ["list-blocked", "List blocked work."],
  ["list-canceled", "List canceled work."],
  ["list-closed", "List closed work."],
  ["list-draft", "List draft work."],
  ["list-in-progress", "List in-progress work."],
  ["list-open", "List open work."],
  ["meet", "Record meeting context."],
  ["merge", "Manage tracker merges."],
  ["next", "Pick next work."],
  ["notes", "Manage notes."],
  ["normalize", "Normalize tracker data."],
  ["ops", "Run operations."],
  ["package", "Manage packages."],
  ["packages", "Manage packages."],
  ["pause-task", "Pause task work."],
  ["plan", "Manage plans."],
  ["profile", "Manage profiles."],
  ["reindex", "Refresh search index."],
  ["release", "Release claim."],
  ["remind", "Manage reminders."],
  ["restore", "Restore history."],
  ["schema", "Customize schema."],
  ["search", "Search work."],
  ["search-advanced", "Run advanced search."],
  ["start-task", "Start task work."],
  ["stats", "Show stats."],
  ["telemetry", "Manage telemetry."],
  ["templates", "Manage work templates."],
  ["test", "Run linked tests."],
  ["test-all", "Run all linked tests."],
  ["test-runs", "Inspect background test runs."],
  ["todos", "Manage source-code todos."],
  ["twin", "Manage repository twins."],
  ["update", "Update work."],
  ["update-many", "Update matching work."],
  ["upgrade", "Upgrade packages."],
  ["validate", "Validate data."],
  ["vcs", "Inspect version-control context."],
  ["workspace", "Manage workspaces."],
  ["history-author-acknowledge", "Acknowledge reviewed history authors."],
  ["history-compact", "Compact history."],
  ["history-attest", "Export or verify detached history proof."],
  ["history-redact", "Redact sensitive history values."],
  ["history-repair", "Repair history integrity."],
]);

// Lifecycle subcommand flag contracts for `pm extension`. Package lifecycle
// swaps in the declarative init contract and adds the package-only upgrade
// command; every shared extension/package subcommand remains byte-identical.
const EXTENSION_LIFECYCLE_FLAG_CONTRACTS: Array<
  readonly [string, CliFlagContract[]]
> = [
  ["init", EXTENSION_INIT_FLAG_CONTRACTS],
  ["install", EXTENSION_INSTALL_FLAG_CONTRACTS],
  ["uninstall", EXTENSION_UNINSTALL_FLAG_CONTRACTS],
  ["explore", EXTENSION_EXPLORE_FLAG_CONTRACTS],
  ["inventory", EXTENSION_INVENTORY_FLAG_CONTRACTS],
  ["manage", EXTENSION_MANAGE_FLAG_CONTRACTS],
  ["describe", EXTENSION_DESCRIBE_FLAG_CONTRACTS],
  ["reload", EXTENSION_RELOAD_FLAG_CONTRACTS],
  ["doctor", EXTENSION_DOCTOR_FLAG_CONTRACTS],
  ["catalog", EXTENSION_CATALOG_FLAG_CONTRACTS],
  ["adopt", EXTENSION_ADOPT_FLAG_CONTRACTS],
  ["adopt-all", EXTENSION_ADOPT_ALL_FLAG_CONTRACTS],
  ["activate", EXTENSION_ACTIVATE_FLAG_CONTRACTS],
  ["deactivate", EXTENSION_DEACTIVATE_FLAG_CONTRACTS],
  ["migrate", EXTENSION_MIGRATE_FLAG_CONTRACTS],
];

const PACKAGE_LIFECYCLE_FLAG_CONTRACTS: Array<
  readonly [string, CliFlagContract[]]
> = [
  ...EXTENSION_LIFECYCLE_FLAG_CONTRACTS.map(([subcommand, flags]) =>
    subcommand === "init"
      ? ([subcommand, PACKAGE_INIT_FLAG_CONTRACTS] as const)
      : ([subcommand, flags] as const),
  ),
  ["upgrade", UPGRADE_FLAG_CONTRACTS],
];

const CORE_COMMAND_FLAG_CONTRACT_ENTRIES: Array<
  readonly [string, CliFlagContract[]]
> = [
  ...EXTENSION_LIFECYCLE_FLAG_CONTRACTS.map(
    ([subcommand, flags]) => [`extension ${subcommand}`, flags] as const,
  ),
  ...PACKAGE_LIFECYCLE_FLAG_CONTRACTS.flatMap(([subcommand, flags]) => [
    [`package ${subcommand}`, flags] as const,
    [`packages ${subcommand}`, flags] as const,
  ]),
  // The `list` alias of the installed-package inventory (pm-gh1777), discoverable under the spelling agents use.
  ["package list", EXTENSION_INVENTORY_FLAG_CONTRACTS],
  ["packages list", EXTENSION_INVENTORY_FLAG_CONTRACTS],
  ["extension list", EXTENSION_INVENTORY_FLAG_CONTRACTS],
  ["init", INIT_FLAG_CONTRACTS],
  ["config", CONFIG_FLAG_CONTRACTS],
  ["extension", EXTENSION_FLAG_CONTRACTS],
  ["package", PACKAGE_FLAG_CONTRACTS],
  ["packages", PACKAGE_FLAG_CONTRACTS],
  ["install", INSTALL_FLAG_CONTRACTS],
  ["create", CREATE_FLAG_CONTRACTS],
  ["item mutate", ITEM_MUTATE_FLAG_CONTRACTS],
  ["item complete", ITEM_COMPLETE_FLAG_CONTRACTS],
  ["item reopen", ITEM_REOPEN_FLAG_CONTRACTS],
  ["copy", COPY_FLAG_CONTRACTS],
  ["focus", FOCUS_FLAG_CONTRACTS],
  ["update", UPDATE_FLAG_CONTRACTS],
  ["update-many", UPDATE_MANY_FLAG_CONTRACTS],
  ["upgrade", UPGRADE_FLAG_CONTRACTS],
  ["calendar", CALENDAR_FLAG_CONTRACTS],
  ["cal", CALENDAR_FLAG_CONTRACTS],
  ["context", CONTEXT_FLAG_CONTRACTS],
  ["ctx", CONTEXT_FLAG_CONTRACTS],
  ["get", GET_FLAG_CONTRACTS],
  ["search", SEARCH_FLAG_CONTRACTS],
  ["eval", EVAL_FLAG_CONTRACTS],
  ["events", EVENTS_FLAG_CONTRACTS],
  ["workspace", WORKSPACE_FLAG_CONTRACTS],
  ["workspace position", []],
  ["workspace snapshot", WORKSPACE_FLAG_CONTRACTS],
  ["workspace snapshot create", WORKSPACE_FLAG_CONTRACTS],
  ["workspace snapshot list", WORKSPACE_FLAG_CONTRACTS],
  ["workspace snapshot inspect", WORKSPACE_FLAG_CONTRACTS],
  ["workspace snapshot restore", WORKSPACE_FLAG_CONTRACTS],
  ["workspace snapshot delete", WORKSPACE_FLAG_CONTRACTS],
  ["next", NEXT_FLAG_CONTRACTS],
  ["aggregate", AGGREGATE_FLAG_CONTRACTS],
  ["deps", DEPS_FLAG_CONTRACTS],
  ["graph", GRAPH_FLAG_CONTRACTS],
  ["guide", GUIDE_FLAG_CONTRACTS],
  ["reindex", REINDEX_FLAG_CONTRACTS],
  ["history", HISTORY_FLAG_CONTRACTS],
  ["history-compact", HISTORY_COMPACT_FLAG_CONTRACTS],
  ["history-attest", HISTORY_ATTEST_FLAG_CONTRACTS],
  ["history-redact", HISTORY_REDACT_FLAG_CONTRACTS],
  ["history-repair", HISTORY_REPAIR_FLAG_CONTRACTS],
  ["history-author-acknowledge", HISTORY_AUTHOR_ACKNOWLEDGE_FLAG_CONTRACTS],
  ["merge", MERGE_FLAG_CONTRACTS],
  ["schema", SCHEMA_FLAG_CONTRACTS],
  ["profile", PROFILE_FLAG_CONTRACTS],
  ["plan", PLAN_FLAG_CONTRACTS],
  ["restore", RESTORE_FLAG_CONTRACTS],
  ["delete", DELETE_FLAG_CONTRACTS],
  ["close", CLOSE_FLAG_CONTRACTS],
  ["close-many", CLOSE_MANY_FLAG_CONTRACTS],
  ["append", APPEND_FLAG_CONTRACTS],
  ["claim", CLAIM_FLAG_CONTRACTS],
  ["release", RELEASE_FLAG_CONTRACTS],
  ["start-task", START_TASK_FLAG_CONTRACTS],
  ["pause-task", PAUSE_TASK_FLAG_CONTRACTS],
  ["close-task", CLOSE_TASK_FLAG_CONTRACTS],
  ["comments", COMMENTS_FLAG_CONTRACTS],
  ["notes", NOTES_FLAG_CONTRACTS],
  ["learnings", LEARNINGS_FLAG_CONTRACTS],
  ["files", FILES_FLAG_CONTRACTS],
  ["files discover", FILES_DISCOVER_FLAG_CONTRACTS],
  ["files lookup", FILES_LOOKUP_FLAG_CONTRACTS],
  ["docs", DOCS_FLAG_CONTRACTS],
  ["test", TEST_FLAG_CONTRACTS],
  ["test-runs-worker", []],
  ["test-all", TEST_ALL_FLAG_CONTRACTS],
  ["telemetry", TELEMETRY_FLAG_CONTRACTS],
  ["test-runs", TEST_RUNS_FLAG_CONTRACTS],
  ["gc", GC_FLAG_CONTRACTS],
  ["stats", STATS_FLAG_CONTRACTS],
  ["ops", []],
  ["duplicates", DUPLICATES_FLAG_CONTRACTS],
  ["validate", VALIDATE_FLAG_CONTRACTS],
  ["health", HEALTH_FLAG_CONTRACTS],
  ["assurance", ASSURANCE_FLAG_CONTRACTS],
  ...PM_POSITIONAL_ACTION_FLAG_CONTRACTS,
  ["contracts", CONTRACTS_FLAG_CONTRACTS],
  ["completion", COMPLETION_FLAG_CONTRACTS],
  ["activity", ACTIVITY_FLAG_CONTRACTS],
  ...[...LIST_COMMAND_NAMES].map(
    (command) => [command, LIST_FILTER_FLAG_CONTRACTS] as const,
  ),
];

const CORE_COMMAND_FLAG_CONTRACTS_BY_COMMAND = new Map(CORE_COMMAND_FLAG_CONTRACT_ENTRIES);
for (const { alias, canonical } of PM_NAMESPACED_COMMAND_ALIASES) {
  const flags = CORE_COMMAND_FLAG_CONTRACTS_BY_COMMAND.get(alias);
  if (flags !== undefined) CORE_COMMAND_FLAG_CONTRACTS_BY_COMMAND.set(canonical, flags);
}

/* c8 ignore start -- extension contract shaping utilities are exercised by dedicated extension/runtime integration suites. */
function packageOwnedActionForCommand(command: string): string {
  const exactAction = PACKAGE_OWNED_COMMAND_ACTIONS.get(command);
  if (exactAction) {
    return exactAction;
  }
  if (command.startsWith("test-runs ")) {
    return `test-runs-${command.slice("test-runs ".length)}`;
  }
  if (command.startsWith("templates ")) {
    return `templates-${command.slice("templates ".length)}`;
  }
  return command;
}

/** Project stable SDK/MCP actions into discoverable CLI paths, retaining native and legacy spellings. */
function resolveActionCommandPath(action: PmToolAction): string | null {
  const historyAlias = PM_NAMESPACED_COMMAND_ALIASES.find((contract) => contract.alias === action);
  if (historyAlias) return `${historyAlias.canonical}|${historyAlias.alias}`;
  if (
    PM_CORE_COMMAND_NAMES.includes(
      action as (typeof PM_CORE_COMMAND_NAMES)[number],
    )
  ) {
    return normalizeCommandPath(action);
  }
  if (action.startsWith("extension-")) {
    return normalizeCommandPath(
      `extension ${action.slice("extension-".length)}`,
    );
  }
  if (action.startsWith("package-")) {
    return normalizeCommandPath(`package ${action.slice("package-".length)}`);
  }
  if (action.startsWith("item-")) {
    return normalizeCommandPath(`item ${action.slice("item-".length)}`);
  }
  if (action.startsWith("test-runs-")) {
    return normalizeCommandPath(
      `test-runs ${action.slice("test-runs-".length)}`,
    );
  }
  if (action.startsWith("templates-")) {
    return normalizeCommandPath(
      `templates ${action.slice("templates-".length)}`,
    );
  }
  if (PACKAGE_OWNED_ACTIONS.has(action)) {
    return (
      PACKAGE_OWNED_ACTION_COMMAND_PATHS.get(action) ??
      normalizeCommandPath(action)
    );
  }
  return null;
}

/** Select the exact history operation or a compatible parent/child path when filtering action descriptors. */
function actionDescriptorMatchesSelectedCommand(
  descriptor: ActionContractDescriptor,
  selectedCommand: string,
): boolean {
  const historyOperation = resolvePmCommandOperation(selectedCommand);
  if (historyOperation !== selectedCommand || PM_NAMESPACED_COMMAND_ALIASES.some((entry) => entry.alias === selectedCommand)) return descriptor.action === historyOperation;
  if (descriptor.command_path === null) {
    return false;
  }
  return splitCommandPathAliases(descriptor.command_path).some(
    (commandPath) => {
      if (commandPath === selectedCommand) {
        return true;
      }
      return (
        commandPath.startsWith(`${selectedCommand} `) ||
        selectedCommand.startsWith(`${commandPath} `)
      );
    },
  );
}

function splitCommandPathAliases(commandPath: string): string[] {
  return commandPath
    .split("|")
    .map((entry) => normalizeCommandPath(entry))
    .filter((entry) => entry.length > 0);
}

function resolveScopedCommandsFromActionDescriptors(
  descriptors: ActionContractDescriptor[],
  commandCatalog: string[],
): string[] {
  const commandSet = new Set(commandCatalog);
  const scoped = new Set<string>();
  for (const descriptor of descriptors) {
    if (!descriptor.command_path) {
      continue;
    }
    for (const commandPath of splitCommandPathAliases(
      descriptor.command_path,
    )) {
      const tokens = commandPath.split(" ").filter((entry) => entry.length > 0);
      if (tokens.length === 0) {
        continue;
      }
      for (let end = tokens.length; end > 0; end -= 1) {
        const candidate = tokens.slice(0, end).join(" ");
        if (!commandSet.has(candidate)) {
          continue;
        }
        scoped.add(candidate);
        break;
      }
    }
  }
  return [...scoped].sort((left, right) => left.localeCompare(right));
}

function normalizeToken(value: string | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : undefined;
}

function extractActionBranches(
  schema: Record<string, unknown>,
): Record<string, unknown>[] {
  const oneOf = schema.oneOf;
  if (!Array.isArray(oneOf)) {
    return [];
  }
  return oneOf.filter(
    (entry): entry is Record<string, unknown> =>
      typeof entry === "object" && entry !== null,
  );
}

function filterSchemaByAction(
  schema: Record<string, unknown>,
  action: string | undefined,
): Record<string, unknown> {
  if (!action) {
    return { ...schema };
  }
  const branches = extractActionBranches(schema);
  const filtered = branches.filter((entry) => {
    const properties = entry.properties;
    if (typeof properties !== "object" || properties === null) {
      return false;
    }
    const actionProperty = (properties as Record<string, unknown>).action;
    if (typeof actionProperty !== "object" || actionProperty === null) {
      return false;
    }
    return (actionProperty as { const?: unknown }).const === action;
  });
  return {
    ...schema,
    oneOf: filtered,
  };
}

function filterSchemaByActions(
  schema: Record<string, unknown>,
  actions: ReadonlySet<string>,
): Record<string, unknown> {
  const branches = extractActionBranches(schema);
  const filtered = branches.filter((entry) => {
    const properties = entry.properties;
    if (typeof properties !== "object" || properties === null) {
      return false;
    }
    const actionProperty = (properties as Record<string, unknown>).action;
    if (typeof actionProperty !== "object" || actionProperty === null) {
      return false;
    }
    const actionConst = (actionProperty as { const?: unknown }).const;
    return typeof actionConst === "string" && actions.has(actionConst);
  });
  return {
    ...schema,
    oneOf: filtered,
  };
}

function normalizeCommandPath(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((entry) => entry.length > 0)
    .join(" ");
}

function normalizeActionNameFromCommand(commandPath: string): string {
  return commandPath.replace(/\s+/g, "-");
}

function toOptionalTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeStringList(values: string[] | undefined): string[] {
  if (!Array.isArray(values)) {
    return [];
  }
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const trimmed = toOptionalTrimmedString(value);
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  return normalized;
}

function assignExtensionFlagBoolean(
  contract: CliFlagContract,
  key: "required" | "repeatable" | "list",
  enabled: boolean,
): void {
  if (enabled) {
    contract[key] = true;
  }
}

function normalizeExtensionFlagName(
  value: unknown,
  kind: "long" | "short",
): string | null {
  if (value == null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new TypeError("Expected string for extension flag name.");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (kind === "long") {
    return trimmed.startsWith("--") && trimmed.length > 2 ? resolveExtensionLongFlagName(trimmed) : null;
  }
  return trimmed.startsWith("-") &&
    !trimmed.startsWith("--") &&
    trimmed.length > 1
    ? trimmed
    : null;
}

/** Project an extension declaration into runtime discovery, retaining omitted-flag defaults. */
function toExtensionFlagContract(
  definition: FlagDefinition,
): CliFlagContract | null {
  const normalizedLong = normalizeExtensionFlagName(definition.long, "long");
  const normalizedShort = normalizeExtensionFlagName(definition.short, "short");
  const flag = normalizedLong ?? normalizedShort;
  if (!flag) {
    return null;
  }
  const contract: CliFlagContract = { flag };
  if (normalizedShort && normalizedLong) {
    contract.short = normalizedShort;
  }
  assignExtensionFlagBoolean(
    contract,
    "required",
    definition.required === true,
  );
  assignExtensionFlagBoolean(
    contract,
    "repeatable",
    definition.repeatable === true,
  );
  assignExtensionFlagBoolean(contract, "list", definition.list === true);
  if (definition.default !== undefined) contract.default = definition.default;
  const description = toOptionalTrimmedString(definition.description);
  if (description) {
    contract.description = description;
  }
  const value = resolveExtensionFlagValueContract(definition);
  contract.value_arity = value.value_arity;
  // Explicit legacy labels remain discoverable even for a switch; value_arity
  // determines whether the label represents an actual consumed argv token.
  const valueName = toOptionalTrimmedString(definition.value_name) ?? value.value_name;
  if (valueName) contract.value_name = valueName;
  const rawValueType = value.value_type ?? (value.value_name ? "string" : null);
  if (rawValueType) {
    contract.value_type = rawValueType;
  }
  return contract;
}

function collectExtensionFlagContractsByCommand(
  registrations: RegisteredExtensionFlagDefinitions[],
): Map<
  string,
  {
    flags: CliFlagContract[];
    sources: Array<{ layer: "global" | "project"; name: string }>;
  }
> {
  const grouped = new Map<
    string,
    {
      flags: CliFlagContract[];
      sources: Array<{ layer: "global" | "project"; name: string }>;
      dedupe: Set<string>;
      sourceDedupe: Set<string>;
    }
  >();
  for (const registration of registrations) {
    const commandPath = normalizeCommandPath(registration.target_command);
    if (commandPath.length === 0) {
      continue;
    }
    const bucket = grouped.get(commandPath) ?? {
      flags: [],
      sources: [],
      dedupe: new Set<string>(),
      sourceDedupe: new Set<string>(),
    };
    const sourceKey = `${registration.layer}:${registration.name}`;
    if (!bucket.sourceDedupe.has(sourceKey)) {
      bucket.sourceDedupe.add(sourceKey);
      bucket.sources.push({
        layer: registration.layer,
        name: registration.name,
      });
    }
    for (const definition of registration.flags) {
      const contract = toExtensionFlagContract(definition);
      if (!contract) {
        continue;
      }
      const key = `${contract.flag}|${contract.short ?? ""}`;
      if (bucket.dedupe.has(key)) {
        continue;
      }
      bucket.dedupe.add(key);
      bucket.flags.push(contract);
    }
    grouped.set(commandPath, bucket);
  }
  const normalized = new Map<
    string,
    {
      flags: CliFlagContract[];
      sources: Array<{ layer: "global" | "project"; name: string }>;
    }
  >();
  for (const [commandPath, bucket] of grouped.entries()) {
    normalized.set(commandPath, {
      flags: bucket.flags,
      sources: bucket.sources.sort((left, right) => {
        const layerOrder = left.layer.localeCompare(right.layer);
        if (layerOrder !== 0) {
          return layerOrder;
        }
        return (left.name ?? "").localeCompare(right.name ?? "");
      }),
    });
  }
  return normalized;
}

/** Publish what a package declares about a reading command, with universal controls only for structured read output. */
function extensionReadDiscovery(definition: RegisteredExtensionCommandDefinition, flags: CliFlagContract[]): Pick<ExtensionCommandContract, "flags" | "read_only" | "read_output"> {
  const readOnly = publishReadOnlyDeclaration(definition);
  if (definition.read_output === undefined) return { ...readOnly, flags };
  return {
    ...readOnly,
    read_output: definition.read_output,
    flags: [...flags, ...SUBCOMMAND_GLOBAL_FLAG_CONTRACTS.filter(({ flag }) => flag.startsWith("--output-"))],
  };
}

/** Say of a package command whether a call gives its operands in order, by the option grammar that dispatch uses. */
function operandOrder(flagRegistrations: RegisteredExtensionFlagDefinitions[], command: string, operands: ExtensionCommandContract["arguments"]): Pick<ExtensionCommandContract, "operands_in_order"> {
  const flags = collectExtensionFlagDefinitionsForCommand({ flags: flagRegistrations }, command);
  const policy = { undeclaredKeys: isCoreCommandPath(command) ? "pass" : "refuse" } as const;
  if (hasNamedOperands(operands, (name) => isDirectOptionName(name, flags, policy))) return {};
  // An option of the command can take the place of the operand; one of pm itself, such as path, cannot.
  const isNeeded = neededOperandCount(operands) > 0 && !operands.some(({ name }) => isCommandOptionName(name, flags, policy));
  return { operands_in_order: isNeeded ? "required" : "optional" };
}

/** Preserve registered package metadata and combine handler, argument, and flag contributions by command path. */
function collectExtensionCommandContracts(
  runtimeProbe: RuntimeExtensionActionProbe,
): ExtensionCommandContract[] {
  const flagsByCommand = collectExtensionFlagContractsByCommand(
    runtimeProbe.flagRegistrations,
  );
  const definitionsByCommand = new Map<string, ExtensionCommandContract>();
  const registrantsByCommand = new Map<
    string,
    NonNullable<ExtensionCommandContract["displaced_sources"]>
  >();
  for (const definition of runtimeProbe.commandDefinitions) {
    const command = normalizeCommandPath(definition.command);
    if (command.length === 0) {
      continue;
    }
    const action =
      toOptionalTrimmedString(definition.action) ??
      normalizeActionNameFromCommand(command);
    const args = Array.isArray(definition.arguments)
      ? definition.arguments
          .map((argument) => {
            const name = toOptionalTrimmedString(argument.name);
            if (!name) {
              return null;
            }
            return {
              name,
              required: argument.required === true,
              variadic: argument.variadic === true,
              description: toOptionalTrimmedString(argument.description),
            };
          })
          .filter(
            (
              argument,
            ): argument is {
              name: string;
              required: boolean;
              variadic: boolean;
              description: string | null;
            } => argument !== null,
          )
      : [];
    const registrants = registrantsByCommand.get(command) ?? [];
    registrants.push({ layer: definition.layer, name: definition.name });
    registrantsByCommand.set(command, registrants);
    const displaced = registrants.slice(0, -1);
    definitionsByCommand.set(command, {
      ...(definition.tier === undefined ? {} : { tier: definition.tier }),
      ...(displaced.length === 0 ? {} : { displaced_sources: displaced }),
      ...extensionReadDiscovery(definition, flagsByCommand.get(command)?.flags ?? []),
      command,
      action,
      source: {
        layer: definition.layer,
        name: definition.name,
      },
      description: toOptionalTrimmedString(definition.description),
      intent: toOptionalTrimmedString(definition.intent),
      arguments: args,
      ...operandOrder(runtimeProbe.flagRegistrations, command, args),
      examples: normalizeStringList(definition.examples),
      failure_hints: normalizeStringList(definition.failure_hints),
    });
  }

  const extensionCommands = new Set<string>();
  for (const command of runtimeProbe.handlers) {
    extensionCommands.add(normalizeCommandPath(command));
  }
  for (const command of definitionsByCommand.keys()) {
    extensionCommands.add(command);
  }
  for (const command of flagsByCommand.keys()) {
    extensionCommands.add(command);
  }

  const overridesByCommand = groupCommandOverrideClaimants(runtimeProbe.commandOverrides);
  const contracts: ExtensionCommandContract[] = [];
  for (const command of [...extensionCommands].sort((left, right) =>
    left.localeCompare(right),
  )) {
    const definition = withLoaderOwnershipFacts(
      definitionsByCommand.get(command),
      overridesByCommand.get(command),
      runtimeProbe.inventoryDeclaredByPackage,
    );
    contracts.push(
      buildCollectedExtensionCommandContract(
        command,
        definition,
        flagsByCommand.get(command)?.flags ?? [],
      ),
    );
  }
  return contracts;
}

/** Group override claimants by command path, keeping registration order. */
function groupCommandOverrideClaimants(
  overrides: readonly ExtensionCommandOverrideClaimant[] | undefined,
): Map<string, Array<{ layer: "global" | "project"; name: string }>> {
  const grouped = new Map<string, Array<{ layer: "global" | "project"; name: string }>>();
  for (const override of overrides ?? []) {
    grouped.set(override.command, [
      ...(grouped.get(override.command) ?? []),
      { layer: override.layer, name: override.name },
    ]);
  }
  return grouped;
}

/**
 * Add the loader's ownership facts to a registered command: its override
 * claimants, and whether the registering package's own contribution inventory
 * declares it. A command without a definition is left as is (pm-j5za12).
 */
function withLoaderOwnershipFacts(
  definition: ExtensionCommandContract | undefined,
  overrides: Array<{ layer: "global" | "project"; name: string }> | undefined,
  inventoryDeclared: ReadonlyMap<string, ReadonlySet<string>> | undefined,
): ExtensionCommandContract | undefined {
  if (definition === undefined) {
    return undefined;
  }
  // Every collected definition carries the source that registered it.
  const registrant = `${definition.source!.layer}:${definition.source!.name}`;
  const undeclared =
    inventoryDeclared !== undefined &&
    inventoryDeclared.get(registrant)?.has(definition.command) !== true;
  return {
    ...definition,
    ...(overrides === undefined ? {} : { override_sources: overrides }),
    ...(undeclared ? { inventory_declared: false as const } : {}),
  };
}

function buildCollectedExtensionCommandContract(
  command: string,
  definition: ExtensionCommandContract | undefined,
  registeredFlags: CliFlagContract[],
): ExtensionCommandContract {
  if (definition) {
    return {
      ...definition,
      flags: definition.flags.length > 0 ? definition.flags : registeredFlags,
    };
  }
  return {
    command,
    action: normalizeActionNameFromCommand(command),
    source: null,
    description: null,
    intent: null,
    arguments: [],
    flags: registeredFlags,
    examples: [],
    failure_hints: [],
  };
}

/** Name a flag's MCP tool property after the handler key, so a structured call reaches the handler under the key it reads (pm-gh1665). */
function extensionSchemaPropertyNameFromFlag(
  flag: CliFlagContract,
): string | null {
  const long = flag.flag.startsWith("--") ? flag.flag : undefined;
  const key = resolveExtensionFlagOptionKey({
    long,
    short: long === undefined ? flag.flag : undefined,
  });
  // A dash-only spelling names no option a handler could read.
  return key !== null && /[a-z0-9]/iu.test(key) ? key : null;
}

function buildExtensionArgumentSchema(
  argument: ExtensionCommandContract["arguments"][number],
  action: string,
): Record<string, unknown> {
  if (argument.variadic) {
    return {
      type: "array",
      items: { type: "string" },
      description:
        argument.description ??
        `Variadic argument '${argument.name}' for extension action '${action}'.`,
    };
  }
  return {
    type: "string",
    description:
      argument.description ??
      `Argument '${argument.name}' for extension action '${action}'.`,
  };
}

/** Describe an option's accepted structured values and declared omitted-flag default. */
function buildExtensionFlagSchema(
  flag: CliFlagContract,
  action: string,
): Record<string, unknown> {
  const valueType = flag.value_type ?? "boolean";
  const schemaType =
    valueType === "boolean"
      ? "boolean"
      : valueType === "number"
        ? ["number", "string"]
        : "string";
  const acceptsMultipleValues = flag.repeatable === true || flag.list === true;
  return {
    type: acceptsMultipleValues ? "array" : schemaType,
    ...(acceptsMultipleValues ? { items: { type: schemaType } } : {}),
    ...(flag.default !== undefined ? { default: flag.default } : {}),
    description:
      flag.description ??
      `Extension option '${flag.flag}' for action '${action}'.`,
  };
}

/** Describe the operands of a command by their names, or as `args` where a call cannot name them. */
function buildExtensionOperandSchema({ action, arguments: declared, operands_in_order: isInOrder }: ExtensionCommandContract): { properties: Record<string, unknown>; required: string[] } {
  if (isInOrder === undefined) {
    const needed = declared.slice(0, neededOperandCount(declared));
    return {
      properties: Object.fromEntries(declared.map((argument) => [argument.name, {
        ...buildExtensionArgumentSchema(argument, action),
        ...(argument.variadic && needed.includes(argument) ? { minItems: 1 } : {}),
      }])),
      required: needed.map((argument) => argument.name),
    };
  }
  return { properties: { args: { type: "array", items: { type: "string" }, minItems: neededOperandCount(declared), description: `Operands of action '${action}' in order: ${declared.map((argument) => argument.name).join(", ")}.` } }, required: isInOrder === "required" ? ["args"] : [] };
}

function buildExtensionActionSchemaBranch(
  contract: ExtensionCommandContract,
): Record<string, unknown> {
  const commands = contract.command
    .split("|")
    .map((command) => command.trim())
    .filter((command) => command.length > 0);
  const properties: Record<string, unknown> = {
    action: {
      type: "string",
      const: contract.action,
      description:
        contract.intent ??
        contract.description ??
        `Invoke extension command '${contract.command}'.`,
    },
  };
  const operands = buildExtensionOperandSchema(contract);
  Object.assign(properties, operands.properties);
  const required: string[] = ["action", ...operands.required];
  for (const flag of contract.flags) {
    const propertyName = extensionSchemaPropertyNameFromFlag(flag);
    if (!propertyName || properties[propertyName] !== undefined) {
      continue;
    }
    properties[propertyName] = SUBCOMMAND_GLOBAL_FLAG_CONTRACTS.some((host) => host.flag === flag.flag && host.flag.startsWith("--output-")) ? PM_TOOL_PARAMETER_PROPERTIES[propertyName] : buildExtensionFlagSchema(flag, contract.action);
    if (flag.required === true) {
      required.push(propertyName);
    }
  }

  return {
    type: "object",
    properties,
    required,
    additionalProperties: true,
    "x-extension-source": contract.source,
    "x-extension-command": commands[0] ?? contract.command,
    "x-extension-commands": commands,
  };
}

function mergeExtensionFlagContract(
  existing: CliFlagContract,
  incoming: CliFlagContract,
): void {
  existing.description ??= incoming.description;
  existing.value_name ??= incoming.value_name;
  existing.value_type ??= incoming.value_type;
  if (incoming.required === true) {
    existing.required = true;
  }
  if (incoming.repeatable === true) {
    existing.repeatable = true;
  }
}

/** Combine the operands of two commands with one action. A call runs the first of them, so names that differ do not tell which operand they mean. */
function mergeExtensionOperands(existing: ExtensionCommandContract, incoming: ExtensionCommandContract): void {
  const [known, added] = [existing, incoming].map((contract) => contract.arguments.map(({ name }) => name).join(" "));
  if (known !== added) existing.operands_in_order = "optional";
  if (incoming.arguments.length > existing.arguments.length) existing.arguments = incoming.arguments;
}

function mergeExtensionContractsByAction(
  contracts: ExtensionCommandContract[],
): ExtensionCommandContract[] {
  const byAction = new Map<string, ExtensionCommandContract>();
  for (const contract of contracts) {
    const existing = byAction.get(contract.action);
    if (!existing) {
      byAction.set(contract.action, {
        ...contract,
        flags: [...contract.flags],
        examples: [...contract.examples],
        failure_hints: [...contract.failure_hints],
      });
      continue;
    }
    existing.command = [...new Set([existing.command, contract.command])]
      .sort((left, right) => left.localeCompare(right))
      .join("|");
    mergeExtensionOperands(existing, contract);
    const flagKeys = new Set(
      existing.flags.map((flag) => `${flag.flag}|${flag.short ?? ""}`),
    );
    for (const flag of contract.flags) {
      const key = `${flag.flag}|${flag.short ?? ""}`;
      if (!flagKeys.has(key)) {
        flagKeys.add(key);
        existing.flags.push(flag);
      } else {
        const existingFlag = existing.flags.find(
          (candidate) => `${candidate.flag}|${candidate.short ?? ""}` === key,
        );
        if (existingFlag) {
          mergeExtensionFlagContract(existingFlag, flag);
        }
      }
    }
    existing.examples = [
      ...new Set([...existing.examples, ...contract.examples]),
    ];
    existing.failure_hints = [
      ...new Set([...existing.failure_hints, ...contract.failure_hints]),
    ];
  }
  return [...byAction.values()].sort((left, right) =>
    left.action.localeCompare(right.action),
  );
}
/* c8 ignore stop */

async function resolveRuntimeExtensionActionProbe(
  global: GlobalOptions,
  readSettingsFn: typeof readSettings = readSettings,
): Promise<RuntimeExtensionActionProbe> {
  const defaultPolicyState = {
    mode: SETTINGS_DEFAULTS.extensions.policy.mode,
    trust_mode: SETTINGS_DEFAULTS.extensions.policy.trust_mode,
    default_sandbox_profile:
      SETTINGS_DEFAULTS.extensions.policy.default_sandbox_profile,
  };
  if (global.noExtensions) {
    return {
      handlers: new Set<string>(),
      disabledReason: "extensions_disabled",
      commandDefinitions: [],
      flagRegistrations: [],
      registrations: null,
      policyState: defaultPolicyState,
    };
  }

  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  if (!(await pathExists(getSettingsPath(pmRoot)))) {
    return {
      handlers: new Set<string>(),
      disabledReason: null,
      commandDefinitions: [],
      flagRegistrations: [],
      registrations: null,
      policyState: defaultPolicyState,
    };
  }

  try {
    const settings = await readSettingsFn(pmRoot);
    const loadResult = await loadExtensions({
      pmRoot,
      settings,
      cwd: process.cwd(),
      noExtensions: false,
    });
    const activationResult = await activateExtensions({
      ...loadResult,
      loaded: loadResult.loaded,
    });
    const handlers = new Set<string>(
      activationResult.commands.handlers.map((entry) =>
        normalizeCommandPath(entry.command),
      ),
    );
    return {
      handlers,
      disabledReason: null,
      commandDefinitions: activationResult.registrations.commands,
      flagRegistrations: activationResult.registrations.flags,
      commandOverrides: activationResult.commands.overrides.map((entry) => ({
        command: normalizeCommandPath(entry.command),
        layer: entry.layer,
        name: entry.name,
      })),
      inventoryDeclaredByPackage: new Map(
        [...collectRegistrableExtensionCommandsByPackage(loadResult, settings)].map(
          ([key, commands]) => [key, new Set(commands.map(normalizeCommandPath))],
        ),
      ),
      registrations: activationResult.registrations,
      policyState: {
        mode: loadResult.policy.mode,
        trust_mode: loadResult.policy.trust_mode,
        default_sandbox_profile: loadResult.policy.default_sandbox_profile,
      },
    };
  } catch {
    return {
      handlers: new Set<string>(),
      disabledReason: "extension_runtime_probe_failed",
      commandDefinitions: [],
      flagRegistrations: [],
      registrations: null,
      policyState: defaultPolicyState,
    };
  }
}

interface ActionContractDescriptor {
  action: string;
  provider: "core" | "extension";
  requires_extension: boolean;
  command_path: string | null;
}

/** Merge stable core and package action identities with canonical command paths for contract discovery. */
function collectActionContractDescriptors(
  extensionContracts: ExtensionCommandContract[],
  options: { includePackageOwnedActions?: boolean } = {},
): ActionContractDescriptor[] {
  /* c8 ignore start -- package-owned action descriptor permutations are covered in package-install integration suites. */
  const descriptors = new Map<string, ActionContractDescriptor>();
  for (const action of PM_TOOL_ACTIONS) {
    const packageOwned = PACKAGE_OWNED_ACTIONS.has(action);
    if (packageOwned && !options.includePackageOwnedActions) {
      continue;
    }
    const commandPath = resolveActionCommandPath(action as PmToolAction);
    descriptors.set(action, {
      action,
      provider: packageOwned ? "extension" : "core",
      requires_extension: packageOwned,
      command_path: commandPath,
    });
  }
  if (options.includePackageOwnedActions) {
    for (const action of PACKAGE_OWNED_ACTIONS) {
      if (descriptors.has(action)) {
        continue;
      }
      descriptors.set(action, {
        action,
        provider: "extension",
        requires_extension: true,
        command_path: resolveActionCommandPath(action as PmToolAction),
      });
    }
  }
  for (const contract of extensionContracts) {
    if (descriptors.has(contract.action)) {
      continue;
    }
    descriptors.set(contract.action, {
      action: contract.action,
      provider: "extension",
      requires_extension: true,
      command_path: PM_NAMESPACED_COMMAND_ALIASES.find((entry) => entry.alias === contract.command)?.canonical ?? normalizeCommandPath(contract.command),
    });
  }
  return [...descriptors.values()].sort((left, right) =>
    (left.action ?? "").localeCompare(right.action ?? ""),
  );
  /* c8 ignore stop */
}

/** Derive invocability from active handlers and policy, preserving installation hints for unavailable optional operations. */
function resolveActionAvailability(
  descriptor: ActionContractDescriptor,
  runtimeProbe: RuntimeExtensionActionProbe,
): ContractsActionAvailability {
  /* c8 ignore start -- runtime extension availability branches are exercised in extension policy integration tests. */
  if (descriptor.provider === "core" && !descriptor.requires_extension) {
    return {
      action: descriptor.action,
      invocable: true,
      available: true,
      requires_extension: false,
      provider: "core",
      disabled_reason: null,
      command_path: descriptor.command_path,
      cli_exposed: descriptor.command_path !== null &&
        (!PACKAGE_OWNED_COMMANDS.has(descriptor.action) ||
          runtimeProbe.handlers.has(descriptor.action)),
    };
  }

  const commandPaths = descriptor.command_path
    ? splitCommandPathAliases(descriptor.command_path)
    : [];
  const extensionCommandAvailable = commandPaths.some((commandPath) =>
    runtimeProbe.handlers.has(commandPath) || runtimeProbe.handlers.has(resolvePmCommandOperation(commandPath)),
  );
  const optionalPackageHint = commandPaths
    .map((commandPath) => PACKAGE_OWNED_COMMAND_INSTALL_HINTS.get(resolvePmCommandOperation(commandPath)))
    .find((hint): hint is string => typeof hint === "string");
  const invocable =
    runtimeProbe.disabledReason === null && extensionCommandAvailable;
  return {
    action: descriptor.action,
    invocable,
    available: invocable,
    requires_extension: true,
    provider: "extension",
    disabled_reason: invocable
      ? null
      : (runtimeProbe.disabledReason ??
        (optionalPackageHint
          ? `optional_package_not_installed:${optionalPackageHint}`
          : "extension_command_not_registered")),
    command_path: descriptor.command_path,
    cli_exposed: extensionCommandAvailable,
    policy_state: {
      mode: runtimeProbe.policyState.mode,
      trust_mode: runtimeProbe.policyState.trust_mode,
      default_sandbox_profile: runtimeProbe.policyState.default_sandbox_profile,
    },
  };
  /* c8 ignore stop */
}

/** Expose core flags with the encoding alias accepted by the shared SDK parser. */
function resolveCoreCommandFlags(command: string): CliFlagContract[] {
  const flags = (
    CORE_COMMAND_FLAG_CONTRACTS_BY_COMMAND.get(command) ?? GLOBAL_FLAG_CONTRACTS
  );
  const encoding = resolveSubcommandFlagContractsForCommand(command).find(
    (contract) => contract.flag === "--output-format" && contract.aliases?.includes("--format"),
  );
  return encoding ? [...flags, encoding] : flags;
}

/** Recognize core flag contracts while keeping package-owned operations outside the core provider surface. */
export function isCoreCommandPath(command: string): boolean {
  if (PACKAGE_OWNED_COMMANDS.has(resolvePmCommandOperation(command))) {
    return false;
  }
  return CORE_COMMAND_FLAG_CONTRACTS_BY_COMMAND.has(command);
}

function normalizeCommandForRuntimeFieldFlags(command: string): string {
  if (LIST_COMMAND_NAMES.has(command)) {
    return "list";
  }
  if (command === "cal") {
    return "calendar";
  }
  if (command === "ctx") {
    return "context";
  }
  if (command === "update-many") {
    return "update_many";
  }
  return command;
}

function toRuntimeLongFlagToken(token: string): string | null {
  const trimmed = token.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith("--")) {
    return trimmed;
  }
  if (trimmed.startsWith("-")) {
    return null;
  }
  return `--${trimmed}`;
}

function toRuntimeShortFlagToken(token: string): string | null {
  const trimmed = token.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith("--")) {
    return null;
  }
  if (trimmed.startsWith("-")) {
    return trimmed;
  }
  return null;
}

function buildRuntimeFieldFlagContracts(
  fieldRegistry: RuntimeFieldRegistry,
): Map<string, CliFlagContract[]> {
  /* c8 ignore start -- runtime-field alias collision branches are validated in schema/runtime flag integration tests. */
  const buckets = new Map<
    string,
    { flags: CliFlagContract[]; seen: Set<string> }
  >();
  for (const definition of fieldRegistry.definitions) {
    const primaryFlag = toRuntimeLongFlagToken(definition.cli_flag);
    if (!primaryFlag) {
      continue;
    }
    const shortAlias = definition.cli_aliases
      .map((alias) => toRuntimeShortFlagToken(alias))
      .find((alias) => alias !== null);
    const longAliases = definition.cli_aliases
      .map((alias) => toRuntimeLongFlagToken(alias))
      .filter(
        (alias): alias is string => alias !== null && alias !== primaryFlag,
      );
    for (const command of definition.commands) {
      const bucket = buckets.get(command) ?? {
        flags: [],
        seen: new Set<string>(),
      };
      const primaryContract: CliFlagContract = shortAlias
        ? { flag: primaryFlag, short: shortAlias }
        : { flag: primaryFlag };
      const primaryKey = `${primaryContract.flag}|${primaryContract.short ?? ""}`;
      if (!bucket.seen.has(primaryKey)) {
        bucket.seen.add(primaryKey);
        bucket.flags.push(primaryContract);
      }
      for (const alias of longAliases) {
        const key = `${alias}|`;
        if (bucket.seen.has(key)) {
          continue;
        }
        bucket.seen.add(key);
        bucket.flags.push({ flag: alias });
      }
      buckets.set(command, bucket);
    }
  }
  const result = new Map<string, CliFlagContract[]>();
  for (const [command, bucket] of buckets.entries()) {
    result.set(command, compactFlagAliasContracts(bucket.flags));
  }
  return result;
  /* c8 ignore stop */
}

function mergeFlagContracts(
  primary: CliFlagContract[],
  secondary: CliFlagContract[],
): CliFlagContract[] {
  /* c8 ignore start -- flag merge dedupe permutations are covered via command-surface integration fixtures. */
  const merged: CliFlagContract[] = [];
  const seen = new Set<string>();
  for (const contract of [...primary, ...secondary]) {
    const key = `${contract.flag}|${contract.short ?? ""}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push(contract);
  }
  return compactFlagAliasContracts(merged);
  /* c8 ignore stop */
}

/** Mark a package-declared flag as extension-owned and publish the `context.options` key its handler reads (pm-gh1665). */
function withExtensionFlagOwnership(contract: CliFlagContract): CliFlagContract {
  // A row's flag is its long spelling, or its short one when it declares no long flag.
  const sdkOption = resolveExtensionFlagOptionKey(
    contract.flag.startsWith("--") ? { long: contract.flag } : { short: contract.flag },
  );
  return {
    ...contract,
    owner: "extension",
    ...(sdkOption === null ? {} : { sdk_option: sdkOption }),
  };
}

/**
 * Mark extension-contributed flags with their owner and handler key, and derive
 * the host flags an extension-provided command inherits (pm-gh1665,
 * pm-gh1666). Core rows, and core commands without a core flag table, are
 * left as they are.
 */
function resolveExtensionCommandOwnership(
  command: string,
  provider: CommandFlagSurface["provider"],
  extensionFlags: CliFlagContract[] | undefined,
  extensionContracts: readonly ExtensionCommandContract[],
): { flags: CliFlagContract[]; inherited: Pick<CommandFlagSurface, "inherited_flags"> } {
  // Extension-contributed rows carry their owner and handler key on every command, including core commands
  // an extension only augments (provider mixed); only extension-provided commands inherit host rows here.
  const flags = (extensionFlags ?? []).map(withExtensionFlagOwnership);
  const registered =
    provider === "extension" &&
    (extensionFlags !== undefined || isRegisteredExtensionCommand(command, extensionContracts));
  return {
    flags,
    inherited: registered
      ? {
          inherited_flags: resolveExtensionCommandInheritedFlagContracts({
            readOutput: declaresExtensionReadOutput(command, extensionContracts),
          }),
        }
      : {},
  };
}

/** Find the package contract registered for a command path by operation identity. */
function findExtensionCommandContract(
  command: string,
  extensionContracts: readonly ExtensionCommandContract[],
): ExtensionCommandContract | undefined {
  const operation = resolvePmCommandOperation(command);
  return extensionContracts.find(
    (entry) => resolvePmCommandOperation(entry.command) === operation,
  );
}

/** Whether a package registered the command, as opposed to a core command without a core flag table. */
function isRegisteredExtensionCommand(
  command: string,
  extensionContracts: readonly ExtensionCommandContract[],
): boolean {
  return findExtensionCommandContract(command, extensionContracts) !== undefined;
}

/** Whether the package declared structured read output for a command, which admits the read-output host controls. */
function declaresExtensionReadOutput(
  command: string,
  extensionContracts: readonly ExtensionCommandContract[],
): boolean {
  return findExtensionCommandContract(command, extensionContracts)?.read_output !== undefined;
}

/**
 * Host flags a core command inherits from the root program (pm-6vk110). Like
 * the other per-command semantic metadata, they are published when the
 * request names one command; an unscoped catalog says so in
 * `core_inherited_flags_omitted_reason` instead of repeating the same host
 * rows on every core command.
 */
function coreInheritedFlagRows(
  command: string,
  provider: CommandFlagSurface["provider"],
  flags: CliFlagContract[],
  commandScoped: boolean,
): Pick<CommandFlagSurface, "inherited_flags"> {
  // Every spelling `flags` already publishes (including the `--output-format` encoding row) keeps its one row.
  // JSON help applies the same eligibility, so a bare namespace (ops, item) or a package-owned path has neither.
  return commandScoped && provider !== "extension" && hasCoreInheritedFlagSurface(command)
    ? {
        inherited_flags: resolveCoreCommandInheritedFlagContracts(command, cliFlagContractSpellings(flags), {
          expectHashAdmissible: isExpectHashAdmissibleAction(resolvePmCommandOperation(command)),
          expectHashCondition: expectHashAdmissionCondition(resolvePmCommandOperation(command)),
        }),
      }
    : {};
}

/** Merge core, runtime field, and extension flags for each public command path with optional semantic metadata. */
function buildCommandFlagSurface(
  commands: string[],
  extensionFlagMap: ReturnType<typeof collectExtensionFlagContractsByCommand>,
  runtimeFieldFlagMap: Map<string, CliFlagContract[]>,
  includeSemanticMetadata: boolean,
  extensionContracts: readonly ExtensionCommandContract[],
): CommandFlagSurface[] {
  const flagsByPath = new Map(extensionFlagMap);
  for (const { alias, canonical } of PM_NAMESPACED_COMMAND_ALIASES) {
    const flags = extensionFlagMap.get(canonical) ?? extensionFlagMap.get(alias);
    if (flags) {
      flagsByPath.set(alias, flags);
      flagsByPath.set(canonical, flags);
    }
  }
  return commands
    .map((command) => {
      const isCoreCommand = isCoreCommandPath(command);
      const coreFlags = isCoreCommand ? resolveCoreCommandFlags(command) : [];
      const runtimeFlags =
        runtimeFieldFlagMap.get(
          normalizeCommandForRuntimeFieldFlags(command),
        ) ?? [];
      const extensionFlags = flagsByPath.get(command);
      const coreWithRuntime = mergeFlagContracts(coreFlags, runtimeFlags);
      const provider: CommandFlagSurface["provider"] =
        coreFlags.length > 0 && (extensionFlags?.flags.length ?? 0) > 0
          ? "mixed"
          : isCoreCommand
            ? "core"
            : "extension";
      const ownership = resolveExtensionCommandOwnership(
        command,
        provider,
        extensionFlags?.flags,
        extensionContracts,
      );
      const flags = mergeFlagContracts(coreWithRuntime, ownership.flags);
      return {
        command,
        flags,
        ...ownership.inherited,
        ...coreInheritedFlagRows(command, provider, flags, includeSemanticMetadata),
        ...(includeSemanticMetadata
          ? {
              canonical_command: canonicalSummaryCommand(command),
              visibility: runtimeCommandVisibilityTier(command, extensionContracts),
              positionals:
                resolvePmCommandPositionalContract(command)?.slots ?? [],
              flag_invocations: enrichCliFlagInvocationContracts(
                command,
                flags,
              ),
            }
          : {}),
        provider,
        extension_sources: extensionFlags?.sources,
      };
    })
    .sort((left, right) => left.command.localeCompare(right.command));
}

/** Build the executable alias projection from a command catalog and alias table. */
export function buildCommandAliasSurface(
  commands: string[],
  aliasContracts: readonly PmCommandAliasContract[] = PM_COMMAND_ALIAS_CONTRACTS,
): CommandAliasSurface[] {
  const commandSet = new Set(commands);
  const grouped = new Map<
    string,
    CommandAliasSurface & { contracts: PmCommandAliasContract[] }
  >();
  for (const entry of CANONICAL_COMMAND_ALIASES) {
    const aliases = entry.aliases.filter((alias) => commandSet.has(alias));
    grouped.set(entry.canonical, {
      canonical: entry.canonical,
      aliases,
      contracts: [],
    });
  }
  for (const contract of aliasContracts) {
    if (!commandSet.has(contract.canonical)) {
      continue;
    }
    if (
      contract.registration === "commander" &&
      !commandSet.has(contract.alias)
    ) {
      continue;
    }
    const entry = grouped.get(contract.canonical) ?? {
      canonical: contract.canonical,
      aliases: [],
      contracts: [],
    };
    if (!entry.aliases.includes(contract.alias)) {
      entry.aliases.push(contract.alias);
    }
    entry.contracts.push(contract);
    grouped.set(contract.canonical, entry);
  }
  return [...grouped.values()]
    .map(({ contracts, ...entry }) =>
      contracts.length === 0 ? entry : { ...entry, contracts },
    )
    .sort((left, right) => left.canonical.localeCompare(right.canonical));
}

function buildCommanderAliasSurface(): Record<
  string,
  CommanderOptionAliasContract[]
> {
  return {
    create_string_options: CREATE_COMMANDER_STRING_OPTION_CONTRACTS,
    create_repeatable_options: CREATE_COMMANDER_REPEATABLE_OPTION_CONTRACTS,
    update_string_options: UPDATE_COMMANDER_STRING_OPTION_CONTRACTS,
    update_repeatable_options: UPDATE_COMMANDER_REPEATABLE_OPTION_CONTRACTS,
    list_string_options: LIST_COMMANDER_STRING_OPTION_CONTRACTS,
    search_string_options: SEARCH_COMMANDER_STRING_OPTION_CONTRACTS,
    calendar_string_options: CALENDAR_COMMANDER_STRING_OPTION_CONTRACTS,
    context_string_options: CONTEXT_COMMANDER_STRING_OPTION_CONTRACTS,
    activity_string_options: ACTIVITY_COMMANDER_STRING_OPTION_CONTRACTS,
  };
}

function resolveCreateRequiredOptionContract(
  typeDefinition: ReturnType<typeof resolveItemTypeRegistry>["by_type"][string],
  createMode: "strict" | "progressive",
): {
  required_option_keys: string[];
  required_flags: string[];
  required_type_options: string[];
  policy_errors: string[];
} {
  /* c8 ignore start -- create-option policy shaping is validated by dedicated create command contract fixtures. */
  const baseRequiredOptions = new Set<string>(["title", "type"]);
  if (createMode === "strict") {
    for (const field of typeDefinition.required_create_fields) {
      baseRequiredOptions.add(field);
    }
    for (const field of typeDefinition.required_create_repeatables) {
      baseRequiredOptions.add(field);
    }
  }
  const policyState = resolveCommandOptionPolicyState(
    typeDefinition,
    "create",
    baseRequiredOptions,
  );
  const requiredOptionKeys = [...new Set(policyState.required)].sort(
    (left, right) => left.localeCompare(right),
  );
  const requiredFlags = [
    ...new Set(
      requiredOptionKeys.map((option) =>
        commandOptionFlagLabel("create", option),
      ),
    ),
  ].sort((left, right) => left.localeCompare(right));
  const requiredTypeOptions = [
    ...new Set(
      typeDefinition.options
        .filter((option) => option.required === true)
        .map((option) => option.key),
    ),
  ].sort((left, right) => left.localeCompare(right));
  return {
    required_option_keys: requiredOptionKeys,
    required_flags: requiredFlags,
    required_type_options: requiredTypeOptions,
    policy_errors: [...new Set(policyState.errors)].sort((left, right) =>
      left.localeCompare(right),
    ),
  };
  /* c8 ignore stop */
}

function buildCreateRequiredOptionContracts(
  typeRegistry: ReturnType<typeof resolveItemTypeRegistry>,
): Record<string, unknown> {
  const byTypeStrict: Record<string, unknown> = {};
  const byTypeProgressive: Record<string, unknown> = {};
  for (const typeName of [...typeRegistry.types].sort((left, right) =>
    left.localeCompare(right),
  )) {
    const typeDefinition = typeRegistry.by_type[typeName];
    byTypeStrict[typeName] = resolveCreateRequiredOptionContract(
      typeDefinition,
      "strict",
    );
    byTypeProgressive[typeName] = resolveCreateRequiredOptionContract(
      typeDefinition,
      "progressive",
    );
  }
  return {
    default_create_mode: "strict",
    by_create_mode: {
      strict: {
        by_type: byTypeStrict,
      },
      progressive: {
        by_type: byTypeProgressive,
      },
    },
  };
}

function attachCreateRequiredOptionContracts(
  schema: Record<string, unknown>,
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  const branches = extractActionBranches(schema);
  if (branches.length === 0) {
    return schema;
  }
  let touched = false;
  const enrichedBranches = branches.map((branch) => {
    const properties = branch.properties;
    if (typeof properties !== "object" || properties === null) {
      return branch;
    }
    const actionProperty = (properties as Record<string, unknown>).action;
    if (typeof actionProperty !== "object" || actionProperty === null) {
      return branch;
    }
    if ((actionProperty as { const?: unknown }).const !== "create") {
      return branch;
    }
    touched = true;
    return {
      ...branch,
      "x-create-required-options": metadata,
    };
  });
  if (!touched) {
    return schema;
  }
  return {
    ...schema,
    oneOf: enrichedBranches,
  };
}

interface ContractsSelection {
  selectedAction: string | undefined;
  selectedCommand: string | undefined;
  summary: boolean;
  schemaOnly: boolean;
  flagsOnly: boolean;
  availabilityOnly: boolean;
  runtimeOnly: boolean;
  fullOutput: boolean;
  omitUnfilteredSchema: boolean;
  omitUnfilteredCommandFlags: boolean;
  omitUnfilteredCommanderAliases: boolean;
}

interface ContractsRuntimeContext {
  settings: Awaited<ReturnType<typeof readSettings>>;
  runtimeProbe: RuntimeExtensionActionProbe;
  typeRegistry: ReturnType<typeof resolveItemTypeRegistry>;
  statusRegistry: ReturnType<typeof resolveRuntimeStatusRegistry>;
  runtimeFieldRegistry: RuntimeFieldRegistry;
  runtimeFieldFlagMap: Map<string, CliFlagContract[]>;
  createRequiredOptionContracts: Record<string, unknown>;
  extensionContracts: ExtensionCommandContract[];
  mergedExtensionContracts: ExtensionCommandContract[];
  extensionFlagMap: ReturnType<typeof collectExtensionFlagContractsByCommand>;
}

interface ContractsActionContext {
  actionDescriptors: ActionContractDescriptor[];
  commandCatalog: string[];
  commandScopedDescriptors: ActionContractDescriptor[];
  scopedActionDescriptors: ActionContractDescriptor[];
  selectedPackageOwnedAction: string | undefined;
  actionAvailability: ContractsActionAvailability[];
  actions: string[];
}

interface ContractsSchemaContext {
  mergedSchema: Record<string, unknown>;
  filteredSchema: Record<string, unknown>;
}

function resolveContractsSelection(
  options: ContractsCommandOptions,
): ContractsSelection {
  const explicitlyScoped =
    normalizeToken(options.action) !== undefined ||
    normalizeToken(options.command) !== undefined;
  const projectionSelected =
    options.schemaOnly === true ||
    options.flagsOnly === true ||
    options.availabilityOnly === true;
  const summary =
    options.summary === true ||
    (options.full !== true &&
      options.runtimeOnly !== true &&
      !explicitlyScoped &&
      !projectionSelected);
  const schemaOnly = options.schemaOnly === true;
  const flagsOnly = options.flagsOnly === true;
  const availabilityOnly = options.availabilityOnly === true;
  const runtimeOnly = options.runtimeOnly === true;
  const fullOutput = options.full === true;
  const selectedAction = normalizeToken(options.action);
  const selectedCommand = normalizeToken(options.command);
  const unfilteredDefaultBriefMode =
    !summary &&
    !fullOutput &&
    !schemaOnly &&
    !flagsOnly &&
    !availabilityOnly &&
    !selectedAction &&
    !selectedCommand;
  return {
    selectedAction,
    selectedCommand,
    summary,
    schemaOnly,
    flagsOnly,
    availabilityOnly,
    runtimeOnly,
    fullOutput,
    omitUnfilteredSchema: unfilteredDefaultBriefMode,
    omitUnfilteredCommandFlags: unfilteredDefaultBriefMode,
    omitUnfilteredCommanderAliases:
      unfilteredDefaultBriefMode ||
      (selectedCommand !== undefined && !fullOutput),
  };
}

function assertSingleContractsProjection(selection: ContractsSelection): void {
  const projectionFlagsEnabled = [
    selection.summary,
    selection.schemaOnly,
    selection.flagsOnly,
    selection.availabilityOnly,
  ].filter((value) => value).length;
  if (projectionFlagsEnabled > 1) {
    throw new PmCliError(
      "Choose only one projection flag: --summary, --schema-only, --flags-only, or --availability-only.",
      EXIT_CODE.USAGE,
    );
  }
}

async function readContractsSettings(
  pmRoot: string,
  readSettingsFn: typeof readSettings = readSettings,
): Promise<Awaited<ReturnType<typeof readSettings>>> {
  try {
    return await readSettingsFn(pmRoot);
  } catch {
    return structuredClone(SETTINGS_DEFAULTS);
  }
}

/** Load the active schema and package registry, filtering discovery paths before merging equivalent actions. */
async function resolveContractsRuntimeContext(
  global: GlobalOptions,
  pmRoot: string,
  selection: ContractsSelection,
): Promise<ContractsRuntimeContext> {
  const settings = await readContractsSettings(pmRoot);
  const runtimeProbe = await resolveRuntimeExtensionActionProbe(global);
  const typeRegistry = resolveItemTypeRegistry(
    settings,
    runtimeProbe.registrations ?? getActiveExtensionRegistrations(),
  );
  const runtimeFieldRegistry = resolveRuntimeFieldRegistry(settings.schema);
  const extensionContracts = collectExtensionCommandContracts(runtimeProbe);
  return {
    settings,
    runtimeProbe,
    typeRegistry,
    statusRegistry: resolveRuntimeStatusRegistry(settings.schema),
    runtimeFieldRegistry,
    runtimeFieldFlagMap: buildRuntimeFieldFlagContracts(runtimeFieldRegistry),
    createRequiredOptionContracts:
      buildCreateRequiredOptionContracts(typeRegistry),
    extensionContracts,
    mergedExtensionContracts:
      mergeExtensionContractsByAction(extensionContracts.filter((entry) => isCommandDiscoverable(selection, entry.command, extensionContracts))),
    extensionFlagMap: collectExtensionFlagContractsByCommand(
      runtimeProbe.flagRegistrations,
    ),
  };
}

/** Include absent optional actions only when explicitly requested through availability discovery. */
function shouldIncludePackageOwnedActions(
  selection: ContractsSelection,
): boolean {
  return (
    selection.availabilityOnly &&
    ((selection.selectedAction !== undefined &&
      PACKAGE_OWNED_ACTIONS.has(selection.selectedAction)) ||
      (selection.selectedCommand !== undefined &&
        PACKAGE_OWNED_COMMANDS.has(resolvePmCommandOperation(selection.selectedCommand))))
  );
}

/** Scope action discovery and synthesize optional package descriptors needed to explain unavailable command selections. */
function collectContractsActionDescriptors(
  selection: ContractsSelection,
  mergedExtensionContracts: ExtensionCommandContract[],
): ActionContractDescriptor[] {
  const actionDescriptors = collectActionContractDescriptors(
    mergedExtensionContracts,
    {
      includePackageOwnedActions: shouldIncludePackageOwnedActions(selection),
    },
  );
  if (
    selection.selectedAction === undefined &&
    selection.selectedCommand === undefined
  ) {
    const deprecatedActions = new Set<string>(PM_DEPRECATED_TOOL_ACTIONS);
    return actionDescriptors.filter(
      (descriptor) => !deprecatedActions.has(descriptor.action) &&
        (selection.fullOutput || (mergedExtensionContracts.find((entry) => entry.action === descriptor.action)?.tier ?? resolvePmCommandVisibilityTier(descriptor.action)) !== "internal"),
    );
  }
  if (
    shouldIncludePackageOwnedActions(selection) &&
    selection.selectedCommand !== undefined &&
    PACKAGE_OWNED_COMMANDS.has(resolvePmCommandOperation(selection.selectedCommand)) &&
    !actionDescriptors.some(
      (entry) => entry.command_path === selection.selectedCommand,
    )
  ) {
    actionDescriptors.push({
      action: packageOwnedActionForCommand(resolvePmCommandOperation(selection.selectedCommand)),
      provider: "extension",
      requires_extension: true,
      command_path: selection.selectedCommand,
    });
  }
  return actionDescriptors;
}

function assertKnownContractsAction(
  selection: ContractsSelection,
  actionDescriptors: ActionContractDescriptor[],
): void {
  const actionNames = new Set(actionDescriptors.map((entry) => entry.action));
  if (selection.selectedAction && !actionNames.has(selection.selectedAction)) {
    throw new PmCliError(
      `Unknown action: "${selection.selectedAction}".`,
      EXIT_CODE.USAGE,
    );
  }
}

/** Collect sorted core and active package command paths, retaining native namespace paths and compatibility aliases. */
function buildContractsCommandCatalog(
  actionDescriptors: ActionContractDescriptor[],
  mergedExtensionContracts: ExtensionCommandContract[],
): string[] {
  return [
    ...new Set([
      ...PM_CORE_COMMAND_NAMES.filter(
        (entry) => !PACKAGE_OWNED_COMMANDS.has(resolvePmCommandOperation(entry)),
      ),
      ...[...CORE_COMMAND_FLAG_CONTRACTS_BY_COMMAND.keys()].filter(
        (entry) => !PACKAGE_OWNED_COMMANDS.has(resolvePmCommandOperation(entry)),
      ),
      /* c8 ignore next -- action descriptors always include concrete command paths in command-scoped test fixtures. */
      ...actionDescriptors.flatMap((entry) =>
        entry.command_path ? splitCommandPathAliases(entry.command_path).filter(
          (command) => entry.provider === "extension" || !PACKAGE_OWNED_COMMANDS.has(resolvePmCommandOperation(command)) ||
            mergedExtensionContracts.some((contract) => contract.action === entry.action),
        ) : [],
      ),
      ...mergedExtensionContracts.flatMap((entry) => entry.command.split("|").flatMap((command) => {
        const alias = PM_NAMESPACED_COMMAND_ALIASES.find((entry) => entry.alias === command || entry.canonical === command);
        return alias === undefined ? [command] : [alias.alias, alias.canonical];
      })),
    ]),
  ]
    .map((entry) => normalizeCommandPath(entry))
    .filter((entry) => entry.length > 0)
    .sort((left, right) => left.localeCompare(right));
}

function buildCommandNamespaceError(
  command: string,
  namespaceChildren: string[],
): PmCliError {
  const displayedNamespaceChildren = namespaceChildren.slice(
    0,
    COMMAND_NAMESPACE_DISPLAY_LIMIT,
  );
  const hiddenNamespaceChildCount =
    namespaceChildren.length - displayedNamespaceChildren.length;
  const displayedChildCommandList =
    hiddenNamespaceChildCount > 0
      ? `${displayedNamespaceChildren.join(", ")}, and ${hiddenNamespaceChildCount} more`
      : displayedNamespaceChildren.join(", ");
  const fallbackCandidates = namespaceChildren.slice(
    0,
    COMMAND_NAMESPACE_FALLBACK_LIMIT,
  );
  const childCommandExamples = namespaceChildren
    .slice(0, 5)
    .map(
      (childCommand) =>
        `pm contracts --command "${childCommand}" --flags-only --json`,
    );
  const suggestedChildCommand = namespaceChildren[0];
  return new PmCliError(
    `Command "${command}" is a command namespace. Choose a concrete child command: ${displayedChildCommandList}.`,
    EXIT_CODE.USAGE,
    {
      code: "command_namespace",
      required:
        "Use a concrete child command path listed under this namespace.",
      why: "Command groups expose help at the namespace root, but command flag contracts belong to executable child commands.",
      examples: childCommandExamples,
      nextSteps: [
        `Retry with a child command, for example: ${childCommandExamples[0]}`,
      ],
      recovery: {
        suggested_retry: `pm contracts --command "${suggestedChildCommand}" --flags-only --json`,
        fallback_candidates: fallbackCandidates.map((childCommand) => ({
          source: "command_namespace",
          command: `pm contracts --command "${childCommand}" --flags-only --json`,
          reason: `Child command under ${command}`,
        })),
      },
    },
  );
}

/** Explain an unavailable package command with canonical installation and discovery retries. */
function buildPackageOwnedCommandError(
  command: string,
  packageHint: string,
): PmCliError {
  return new PmCliError(
    `Unknown command: "${command}". Command "${command}" is provided by the optional "${packageHint}" package. Run "pm package install ${packageHint} --project" and retry.`,
    EXIT_CODE.USAGE,
    {
      code: "unknown_command",
      required: `Install the optional "${packageHint}" package, or choose a command from pm contracts --flags-only --json.`,
      why: "Command contracts include core commands plus commands registered by active packages and extensions.",
      examples: [
        `pm package install ${packageHint} --project`,
        `pm contracts --command ${command} --flags-only --json`,
      ],
      nextSteps: [
        `Install the optional package first: pm package install ${packageHint} --project`,
      ],
      recovery: {
        suggested_retry: `pm package install ${packageHint} --project`,
      },
    },
  );
}

function buildUnknownCommandError(command: string): PmCliError {
  return new PmCliError(`Unknown command: "${command}".`, EXIT_CODE.USAGE, {
    code: "unknown_command",
    required: "Use a command path listed by pm contracts --flags-only --json.",
    why: "Command contracts are generated from the active core, package, and extension command registry.",
    examples: ["pm contracts --flags-only --json", "pm --help"],
    nextSteps: [
      "Verify spelling and active packages/extensions, then rerun with a known command path.",
    ],
    recovery: {
      suggested_retry: "pm contracts --flags-only --json",
    },
  });
}

/** Validate a selected command and distinguish namespace, missing package, and unknown command recovery. */
function assertKnownContractsCommand(
  selection: ContractsSelection,
  commandCatalog: string[],
): void {
  if (!selection.selectedCommand) {
    return;
  }
  const commandNames = new Set(commandCatalog);
  if (commandNames.has(selection.selectedCommand)) {
    return;
  }
  const namespaceChildren = commandCatalog.filter((command) =>
    command.startsWith(`${selection.selectedCommand} `),
  );
  if (namespaceChildren.length > 0) {
    throw buildCommandNamespaceError(
      selection.selectedCommand,
      namespaceChildren,
    );
  }
  const packageHint = PACKAGE_OWNED_COMMAND_INSTALL_HINTS.get(
    resolvePmCommandOperation(selection.selectedCommand),
  );
  if (packageHint) {
    throw buildPackageOwnedCommandError(selection.selectedCommand, packageHint);
  }
  throw buildUnknownCommandError(selection.selectedCommand);
}

/** Validate command and action selection together, then derive scoped descriptors and runtime availability. */
function resolveContractsActionContext(
  selection: ContractsSelection,
  runtime: ContractsRuntimeContext,
): ContractsActionContext {
  const actionDescriptors = collectContractsActionDescriptors(
    selection,
    runtime.mergedExtensionContracts,
  );
  assertKnownContractsAction(selection, actionDescriptors);
  const commandCatalog = buildContractsCommandCatalog(
    actionDescriptors,
    runtime.mergedExtensionContracts,
  );
  assertKnownContractsCommand(selection, commandCatalog);
  const selectedPackageOwnedAction = selection.selectedCommand
    ? PACKAGE_OWNED_COMMAND_ACTIONS.get(resolvePmCommandOperation(selection.selectedCommand))
    : undefined;
  const commandScopedDescriptors = selection.selectedCommand
    ? actionDescriptors.filter((descriptor) =>
        selectedPackageOwnedAction
          ? descriptor.action === selectedPackageOwnedAction
          : actionDescriptorMatchesSelectedCommand(
              descriptor,
              selection.selectedCommand as string,
            ),
      )
    : actionDescriptors;
  if (
    selection.selectedCommand &&
    selection.selectedAction &&
    !commandScopedDescriptors.some(
      (descriptor) => descriptor.action === selection.selectedAction,
    )
  ) {
    throw new PmCliError(
      `Action "${selection.selectedAction}" is not mapped to command "${selection.selectedCommand}" in contracts output.`,
      EXIT_CODE.USAGE,
    );
  }
  const scopedActionDescriptors = selection.selectedAction
    ? commandScopedDescriptors.filter(
        (descriptor) => descriptor.action === selection.selectedAction,
      )
    : commandScopedDescriptors;
  const allActionAvailability = [
    ...new Map(
      scopedActionDescriptors
        .map((descriptor) =>
          resolveActionAvailability(descriptor, runtime.runtimeProbe),
        )
        .map(
          (entry) =>
            [
              /* c8 ignore next -- keyed dedupe by action|path is covered by runtime policy integration tests. */
              selectedPackageOwnedAction
                ? entry.action
                : `${entry.action}|${entry.command_path ?? ""}`,
              entry,
            ] as const,
        ),
    ).values(),
  ];
  const actionAvailability =
    selection.runtimeOnly &&
    !selection.selectedAction &&
    !selection.availabilityOnly
      ? allActionAvailability.filter((entry) => entry.invocable)
      : allActionAvailability;
  return {
    actionDescriptors,
    commandCatalog,
    commandScopedDescriptors,
    scopedActionDescriptors,
    selectedPackageOwnedAction,
    actionAvailability,
    actions: [...new Set(actionAvailability.map((entry) => entry.action))],
  };
}

function buildSchemaActionSet(schema: Record<string, unknown>): Set<string> {
  return new Set(
    extractActionBranches(schema)
      .map((entry) => {
        const properties = entry.properties;
        /* c8 ignore start -- PM_TOOL_PARAMETERS_SCHEMA action branches always carry a properties object; the property-less fallback is validated in schema-level contract tests. */
        if (typeof properties !== "object" || properties === null) {
          return null;
        }
        /* c8 ignore stop */
        const actionProperty = (properties as Record<string, unknown>).action;
        /* c8 ignore start -- PM_TOOL_PARAMETERS_SCHEMA action branches always carry an action object; the missing-action fallback is validated in schema-level contract tests. */
        if (typeof actionProperty !== "object" || actionProperty === null) {
          return null;
        }
        /* c8 ignore stop */
        const actionConst = (actionProperty as { const?: unknown }).const;
        /* c8 ignore start -- the action.const is always a string in PM_TOOL_PARAMETERS_SCHEMA; the non-string fallback is validated in schema-level contract tests. */
        return typeof actionConst === "string" ? actionConst : null;
        /* c8 ignore stop */
      })
      .filter((entry): entry is string => entry !== null),
  );
}

function buildMergedContractsSchema(
  mergedExtensionContracts: ExtensionCommandContract[],
): Record<string, unknown> {
  const schema = PM_TOOL_PARAMETERS_SCHEMA as Record<string, unknown>;
  const schemaBranches = extractActionBranches(schema);
  const schemaActionSet = buildSchemaActionSet(schema);
  const extensionBranches = mergedExtensionContracts
    .filter((contract) => !schemaActionSet.has(contract.action))
    .map((contract) => buildExtensionActionSchemaBranch(contract));
  return extensionBranches.length > 0
    ? {
        ...schema,
        oneOf: [...schemaBranches, ...extensionBranches],
      }
    : schema;
}

function filterContractsSchema(
  selection: ContractsSelection,
  actionContext: ContractsActionContext,
  mergedSchema: Record<string, unknown>,
): Record<string, unknown> {
  const descriptorActionSet = new Set(
    actionContext.actionDescriptors.map((descriptor) => descriptor.action),
  );
  const filteredSchema = selection.selectedAction
    ? filterSchemaByAction(mergedSchema, selection.selectedAction)
    : selection.selectedCommand
      ? filterSchemaByActions(
          mergedSchema,
          new Set(
            actionContext.scopedActionDescriptors.map(
              (descriptor) => descriptor.action,
            ),
          ),
        )
      : filterSchemaByActions(mergedSchema, descriptorActionSet);
  return selection.runtimeOnly && !selection.selectedAction
    ? filterSchemaByActions(filteredSchema, new Set(actionContext.actions))
    : filteredSchema;
}

function resolveContractsSchemaContext(
  selection: ContractsSelection,
  runtime: ContractsRuntimeContext,
  actionContext: ContractsActionContext,
): ContractsSchemaContext {
  const mergedSchema = buildMergedContractsSchema(
    runtime.mergedExtensionContracts,
  );
  const includeSchemaSurface =
    !selection.flagsOnly && !selection.availabilityOnly;
  const filteredSchema = includeSchemaSurface
    ? attachCreateRequiredOptionContracts(
        filterContractsSchema(selection, actionContext, mergedSchema),
        runtime.createRequiredOptionContracts,
      )
    : filterContractsSchema(selection, actionContext, mergedSchema);
  return { mergedSchema, filteredSchema };
}

function resolveContractsCommands(
  selection: ContractsSelection,
  actionContext: ContractsActionContext,
): string[] {
  if (selection.selectedCommand !== undefined) {
    return [selection.selectedCommand];
  }
  if (selection.selectedAction) {
    return resolveScopedCommandsFromActionDescriptors(
      actionContext.scopedActionDescriptors,
      actionContext.commandCatalog,
    );
  }
  return actionContext.commandCatalog;
}

/** Resolve package-declared tiers before falling back to the built-in operation contract. */
function runtimeCommandVisibilityTier(command: string, extensionContracts: readonly ExtensionCommandContract[]): PmCommandVisibilityTier {
  return extensionContracts.find((entry) => resolvePmCommandOperation(entry.command) === resolvePmCommandOperation(command))?.tier ?? resolvePmCommandVisibilityTier(command);
}

/** Include internal commands only when the caller requests full or scoped inspection. */
function isCommandDiscoverable(selection: ContractsSelection, command: string, extensionContracts: readonly ExtensionCommandContract[]): boolean {
  return selection.fullOutput || selection.selectedCommand !== undefined ||
    selection.selectedAction !== undefined || runtimeCommandVisibilityTier(command, extensionContracts) !== "internal";
}

/** Hide internal plumbing and compatibility aliases in default discovery while preserving explicit inspection. */
function resolveOutputCommands(
  selection: ContractsSelection,
  commands: string[],
  extensionContracts: readonly ExtensionCommandContract[],
): string[] {
  if (
    selection.selectedCommand !== undefined ||
    selection.selectedAction !== undefined
  ) {
    return commands;
  }
  const hiddenAliases = new Set(
    PM_COMMAND_ALIAS_CONTRACTS.filter(
      (contract) => contract.hidden && (contract.lifecycle === "deprecated" || (!selection.fullOutput && !selection.availabilityOnly)),
    ).map((contract) => contract.alias),
  );
  if (selection.summary && !selection.fullOutput) {
    for (const alias of COMMAND_ALIAS_TO_CANONICAL.keys()) hiddenAliases.add(alias);
  }
  return commands.filter((command) => !hiddenAliases.has(command) && isCommandDiscoverable(selection, command, extensionContracts));
}

/** Resolve a command's summary identity through explicit namespace aliases and established root aliases. */
function canonicalSummaryCommand(command: string): string {
  const historyAlias = PM_NAMESPACED_COMMAND_ALIASES.find((contract) => contract.alias === command || contract.canonical === command);
  if (historyAlias) return historyAlias.canonical;
  const rootCommand = command.split(" ")[0]!;
  if (rootCommand.startsWith("list-")) return "list";
  return COMMAND_ALIAS_TO_CANONICAL.get(rootCommand) ?? rootCommand;
}

const COMMAND_OPERATION_INTENTS = new Map<string, string>([
  ["activate", "Activate"],
  ["adopt", "Adopt"],
  ["adopt-all", "Adopt all"],
  ["catalog", "Catalog"],
  ["complete", "Complete"],
  ["create", "Create"],
  ["deactivate", "Deactivate"],
  ["delete", "Delete"],
  ["describe", "Describe"],
  ["doctor", "Diagnose"],
  ["explore", "Explore"],
  ["init", "Initialize"],
  ["inspect", "Inspect"],
  ["install", "Install"],
  ["list", "List"],
  ["manage", "Manage"],
  ["migrate", "Migrate"],
  ["mutate", "Mutate"],
  ["reload", "Reload"],
  ["restore", "Restore"],
  ["run", "Run"],
  ["snapshot", "Manage snapshots for"],
  ["uninstall", "Uninstall"],
  ["upgrade", "Upgrade"],
]);

const COMMAND_INTENT_SUBJECT_OVERRIDES = new Map<string, string>([
  ["extension adopt-all", "extensions"],
  ["package adopt-all", "packages"],
  ["workspace snapshot list", "workspace snapshots"],
]);

/** Prefer declared core or extension intent and retain provenance when generating a fallback operation description. */
function summarizeCommandIntent(
  command: string,
  extensionContracts: readonly ExtensionCommandContract[],
): Required<Pick<CommandSummarySurface, "intent" | "intent_source">> {
  const declared =
    COMMAND_INTENTS.get(resolvePmCommandOperation(command)) ??
    (command.includes(" ")
      ? undefined
      : COMMAND_INTENTS.get(canonicalSummaryCommand(command)));
  if (declared !== undefined) {
    return { intent: declared, intent_source: "command" };
  }
  const extensionContract = extensionContracts.find((contract) =>
    splitCommandPathAliases(contract.command).some((path) => resolvePmCommandOperation(path) === resolvePmCommandOperation(command)),
  );
  if (
    extensionContract?.intent !== null &&
    extensionContract?.intent !== undefined
  ) {
    return { intent: extensionContract.intent, intent_source: "command" };
  }
  if (
    extensionContract?.description !== null &&
    extensionContract?.description !== undefined
  ) {
    return {
      intent: extensionContract.description,
      intent_source: "description",
    };
  }
  const tokens = command.split(" ");
  const operation = tokens.at(-1)!;
  const subject = tokens.slice(0, -1).join(" ");
  const verb = COMMAND_OPERATION_INTENTS.get(operation);
  const intentSubject =
    COMMAND_INTENT_SUBJECT_OVERRIDES.get(command) ?? subject;
  return {
    intent:
      verb === undefined || subject.length === 0
        ? `Run ${command}.`
        : `${verb} ${intentSubject}.`,
    intent_source: "generated",
  };
}

/** Build stable agent summaries with available bootstrap flags and independently selectable budget and intent metadata. */
function buildCommandSummarySurface(
  commands: readonly string[],
  extensionContracts: readonly ExtensionCommandContract[] = [],
  options: {
    includeFormatBudgets?: boolean;
    includeIntentProvenance?: boolean;
  } = {},
): CommandSummarySurface[] {
  const includeFormatBudgets = options.includeFormatBudgets ?? true;
  const includeIntentProvenance = options.includeIntentProvenance ?? true;
  return [...new Set(commands.map(normalizeCommandPath))]
    .filter((command) => command.length > 0)
    .sort((left, right) => left.localeCompare(right))
    .map((command) => {
      const budget = resolvePmCommandOutputBudget(command, {
        generateFallback: true,
      });
      const rootCommand = command.split(" ")[0]!;
      const canonicalRoot =
        COMMAND_ALIAS_TO_CANONICAL.get(rootCommand) ??
        (rootCommand.startsWith("list-")
          ? "list"
          : rootCommand.startsWith("history-")
            ? "history"
            : rootCommand);
      const availableFlags = new Set([
        ...resolveCoreCommandFlags(command).map((contract) => contract.flag),
        ...extensionContracts
          .filter((contract) =>
            splitCommandPathAliases(contract.command).some((path) => resolvePmCommandOperation(path) === resolvePmCommandOperation(command)),
          )
          .flatMap((contract) => contract.flags.map((flag) => flag.flag)),
      ]);
      const flags = (
        AGENT_BOOTSTRAP_FLAGS.get(resolvePmCommandOperation(command)) ??
        AGENT_BOOTSTRAP_FLAGS.get(canonicalRoot) ??
        AGENT_BOUNDED_FLAG_PRIORITY
      ).filter((flag) => availableFlags.has(flag));
      const intent = summarizeCommandIntent(command, extensionContracts);
      return {
        command,
        intent: intent.intent,
        ...(includeIntentProvenance || intent.intent_source !== "command"
          ? { intent_source: intent.intent_source }
          : {}),
        ...(flags.length > 0 ? { flags } : {}),
        default_max_estimated_tokens: budget.default_max_estimated_tokens,
        ...(includeFormatBudgets
          ? {
              default_max_estimated_tokens_by_format: {
                ...budget.default_max_estimated_tokens_by_format,
              },
            }
          : {}),
      };
    });
}

function buildCommandOutputContracts(
  commands: readonly string[],
): NonNullable<ContractsResult["command_output_contracts"]> {
  return commands.map((command) => ({
    budget: resolvePmCommandOutputBudget(command, {
      generateFallback: true,
    }),
    envelope: resolvePmCommandOutputEnvelope(command),
  }));
}

function buildCommandExitContractGroups(
  commands: readonly string[],
): NonNullable<ContractsResult["command_exit_contracts"]>["command_sets"] {
  const groups = new Map<
    string,
    NonNullable<
      ContractsResult["command_exit_contracts"]
    >["command_sets"][number]
  >();
  for (const command of commands) {
    const contract = resolvePmCommandExitContract(command);
    const exitCodes =
      contract === undefined
        ? [
            EXIT_CODE.SUCCESS,
            EXIT_CODE.GENERIC_FAILURE,
            EXIT_CODE.USAGE,
            EXIT_CODE.NOT_FOUND,
            EXIT_CODE.CONFLICT,
            EXIT_CODE.DEPENDENCY_FAILED,
          ]
        : contract.exit_codes;
    const key = exitCodes.join(",");
    const group = groups.get(key) ?? { commands: [], exit_codes: exitCodes };
    group.commands.push(command);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Select provider contracts by semantic operation or action scope, preserving equivalent public command paths. */
function resolveExtensionCommandContracts(
  selection: ContractsSelection,
  runtime: ContractsRuntimeContext,
  outputCommands: string[],
): ExtensionCommandContract[] {
  if (selection.selectedCommand) {
    return runtime.extensionContracts.filter((entry) =>
      splitCommandPathAliases(entry.command).some((path) => resolvePmCommandOperation(path) === resolvePmCommandOperation(selection.selectedCommand as string)),
    );
  }
  if (selection.selectedAction) {
    const outputCommandSet = new Set(outputCommands);
    return runtime.extensionContracts.filter((entry) =>
      splitCommandPathAliases(entry.command).some((command) =>
        outputCommandSet.has(command),
      ),
    );
  }
  return runtime.extensionContracts.filter((entry) => isCommandDiscoverable(selection, entry.command, runtime.extensionContracts));
}

function createContractsResult(
  selection: ContractsSelection,
  schemaContext: ContractsSchemaContext,
  actionContext: ContractsActionContext,
  outputCommands: string[],
): ContractsResult {
  return {
    schema_version:
      /* c8 ignore next -- schema version/id fallbacks are exercised by schema snapshot tests. */
      typeof schemaContext.mergedSchema["x-schema-version"] === "string"
        ? (schemaContext.mergedSchema["x-schema-version"] as string)
        : null,
    schema_id:
      /* c8 ignore next -- schema version/id fallbacks are exercised by schema snapshot tests. */
      typeof schemaContext.mergedSchema.$id === "string"
        ? (schemaContext.mergedSchema.$id as string)
        : null,
    selected: {
      action: selection.selectedAction ?? null,
      command: selection.selectedCommand ?? null,
      summary: selection.summary,
      schema_only: selection.schemaOnly,
      flags_only: selection.flagsOnly,
      availability_only: selection.availabilityOnly,
      runtime_only: selection.runtimeOnly,
      command_scoped: selection.selectedCommand !== undefined,
    },
    commands: selection.summary ? [] : outputCommands,
    ...(!selection.summary && !selection.flagsOnly
      ? {
          actions: actionContext.actions,
          action_availability: actionContext.actionAvailability,
        }
      : {}),
  };
}

function attachRuntimeContractsResult(
  result: ContractsResult,
  runtime: ContractsRuntimeContext,
  selection: ContractsSelection,
): void {
  if ((selection.selectedCommand === "history" || selection.fullOutput) && !selection.flagsOnly && !selection.schemaOnly && !selection.availabilityOnly) {
    result.history_operations = PM_HISTORY_OPERATION_CONTRACT;
  }
  const selectedCommand = selection.selectedCommand;
  result.runtime_schema = {
    statuses: runtime.statusRegistry.definitions.map(
      (definition) => definition.id,
    ),
    open_status: runtime.statusRegistry.open_status,
    close_status: runtime.statusRegistry.close_status,
    canceled_status: runtime.statusRegistry.canceled_status,
    types: [...runtime.typeRegistry.types],
    fields_by_command: Object.fromEntries(
      [...runtime.runtimeFieldRegistry.command_to_fields.entries()]
        .filter(
          ([command]) =>
            selectedCommand === undefined || command === selectedCommand,
        )
        .map(([command, definitions]) => [
          command,
          [
            ...new Set(
              definitions.map((definition) => `--${definition.cli_flag}`),
            ),
          ].sort((left, right) => left.localeCompare(right)),
        ]),
    ),
  };
  if (selectedCommand !== undefined && !selection.fullOutput) {
    return;
  }
  result.extension_contracts = {
    capabilities: [...PM_EXTENSION_CAPABILITY_CONTRACTS],
    services: [...PM_EXTENSION_SERVICE_NAME_CONTRACTS],
    policy_modes: [...PM_EXTENSION_POLICY_MODE_CONTRACTS],
    policy_mode_scope: "extensions.policy.mode",
    policy_surfaces: [...PM_EXTENSION_POLICY_SURFACE_CONTRACTS],
    trust_modes: [...PM_EXTENSION_TRUST_MODE_CONTRACTS],
    trust_mode_scope: "extensions.policy.trust_mode",
    sandbox_profiles: [...PM_EXTENSION_SANDBOX_PROFILE_CONTRACTS],
    manifest_versions: [1, 2],
    compatibility: {
      current: "v2",
      previous: ["v1"],
      breaking_strategy: "versioned_breaking",
    },
  };
  result.governance_contracts = {
    ownership_enforcement_modes: [...GOVERNANCE_OWNERSHIP_ENFORCEMENT_VALUES],
    create_modes: [...GOVERNANCE_CREATE_MODE_DEFAULT_VALUES],
    close_validation_modes: [...GOVERNANCE_CLOSE_VALIDATION_DEFAULT_VALUES],
    workflow_enforcement_modes: [...GOVERNANCE_WORKFLOW_ENFORCEMENT_VALUES],
  };
  result.relationship_kind_contracts = [
    ...BUILTIN_RELATIONSHIP_KINDS,
    ...(runtime.runtimeProbe.registrations?.relationship_kinds ?? []).flatMap(
      (registration) => registration.definitions,
    ),
  ]
    .sort((left, right) => left.kind.localeCompare(right.kind))
    .map((definition) => ({
      canonical: definition.kind,
      aliases: [...(definition.aliases ?? [])],
      ...(definition.inverse === undefined
        ? {}
        : { inverse: definition.inverse }),
      ordering: definition.ordering,
      hierarchy: definition.hierarchy,
    }));
}

function attachSchemaContractsResult(
  result: ContractsResult,
  selection: ContractsSelection,
  schemaContext: ContractsSchemaContext,
  extensionCommandContracts: ExtensionCommandContract[],
): void {
  if (selection.flagsOnly || selection.availabilityOnly) {
    return;
  }
  if (!selection.omitUnfilteredSchema) {
    result.schema = schemaContext.filteredSchema;
    result.extension_commands = extensionCommandContracts;
    return;
  }
  result.schema_omitted_reason = "unfiltered_default_brief";
  result.extension_commands = extensionCommandContracts;
}

/** Why an unscoped catalog lists no host rows on core commands, and how to read them. */
const CORE_INHERITED_FLAGS_OMITTED_REASON =
  "command_scoped; core rows list inherited host flags for pm contracts --command <command> --flags-only --json";

/** Attach flags, projections, and alias detail at the requested disclosure level with explicit omission reasons. */
function attachFlagContractsResult(
  result: ContractsResult,
  selection: ContractsSelection,
  runtime: ContractsRuntimeContext,
  outputCommands: string[],
  commandAliases: CommandAliasSurface[],
): void {
  if (selection.schemaOnly || selection.availabilityOnly) {
    return;
  }
  if (!selection.omitUnfilteredCommandFlags) {
    result.command_flags = buildCommandFlagSurface(
      outputCommands,
      runtime.extensionFlagMap,
      runtime.runtimeFieldFlagMap,
      selection.selectedCommand !== undefined,
      runtime.extensionContracts,
    );
    const commandSet = new Set(outputCommands);
    result.list_projections = (
      Object.entries(LIST_COMMAND_DEFAULT_PROJECTIONS) as Array<
        [
          ListCommandName,
          (typeof LIST_COMMAND_DEFAULT_PROJECTIONS)[ListCommandName],
        ]
      >
    )
      .filter(([command]) => commandSet.has(command))
      .map(([command, defaultProjection]) => ({
        command,
        default: defaultProjection,
        brief_fields: [...BRIEF_LIST_FIELDS, "priority"],
        compact_fields: [...DEFAULT_COMPACT_LIST_FIELDS],
      }));
    if (selection.selectedCommand === undefined) {
      result.core_inherited_flags_omitted_reason = CORE_INHERITED_FLAGS_OMITTED_REASON;
    }
  } else {
    result.command_flags_omitted_reason = "unfiltered_default_brief";
  }
  result.command_aliases = selection.fullOutput
    ? commandAliases
    : commandAliases.map(({ canonical, aliases }) => ({ canonical, aliases }));
  if (!selection.fullOutput) {
    result.command_alias_contracts_omitted_reason = "compact_projection; restore with --full";
  }
}

function attachCommanderAliasContractsResult(
  result: ContractsResult,
  selection: ContractsSelection,
): void {
  if (
    selection.schemaOnly ||
    selection.flagsOnly ||
    selection.availabilityOnly
  ) {
    return;
  }
  if (!selection.omitUnfilteredCommanderAliases) {
    result.commander_aliases = buildCommanderAliasSurface();
    return;
  }
  result.commander_aliases_omitted_reason = selection.selectedCommand
    ? "command_scoped"
    : "unfiltered_default_brief";
}

/** Attach the compact agent-facing command semantics shared by summary and full projections. */
function attachAgentCommandContractsResult(
  result: ContractsResult,
  outputCommands: string[],
  extensionCommandContracts: ExtensionCommandContract[],
  options: {
    includeFormatBudgets: boolean;
    includeIntentProvenance: boolean;
    includePositionalSignatures: boolean;
    includeProjectionModeMatrix: boolean;
  },
): void {
  result.command_summaries = buildCommandSummarySurface(
    outputCommands,
    extensionCommandContracts,
    {
      includeFormatBudgets: options.includeFormatBudgets,
      includeIntentProvenance: options.includeIntentProvenance,
    },
  );
  result.output_policy = {
    token_estimate: "ceil(utf8_bytes / 4)",
    degradation_ladder: [...PM_OUTPUT_DEGRADATION_STEPS],
    allows_unbounded_opt_out: true,
  };
  result.output_projection_contracts = {
    global_ladder_field: "output_policy.degradation_ladder",
    global_ladder_scope: "union_not_per_command",
    discovery: "pm contracts --command <command> --summary",
    ...(options.includeProjectionModeMatrix
      ? {
          commands: [...new Set(outputCommands.map(normalizeCommandPath))]
            .filter(
              (command) => resolveReadOutputSurface(command) !== undefined,
            )
            .sort((left, right) => left.localeCompare(right))
            .map((command) => ({
              command,
              modes: [...readOutputIncludeModeOptions(command).keys()],
            })),
        }
      : {}),
  };
  result.grammar_contracts = {
    nouns: PM_CLI_GRAMMAR_CONTRACT.nouns,
    shared_verbs: PM_CLI_GRAMMAR_CONTRACT.shared_verbs,
    scope_before_verb: PM_CLI_GRAMMAR_CONTRACT.scope_before_verb,
    visible_top_level_ceiling:
      PM_CLI_GRAMMAR_CONTRACT.visible_top_level_ceiling,
    ceiling_raise_requires_pm_item:
      PM_CLI_GRAMMAR_CONTRACT.ceiling_raise_requires_pm_item,
    positional_shape_budget: PM_CLI_GRAMMAR_CONTRACT.positional_shape_budget,
    positional_shape_count: new Set(
      PM_COMMAND_POSITIONAL_CONTRACTS.map(({ slots }) =>
        positionalShapeKey(slots),
      ),
    ).size,
    positional_action_count: PM_POSITIONAL_ACTION_CONTRACTS.length,
    positional_action_parents: [
      ...new Set(PM_POSITIONAL_ACTION_CONTRACTS.map(({ parent }) => parent)),
    ].sort((left, right) => left.localeCompare(right)),
    ...(options.includePositionalSignatures
      ? { positional_signatures: PM_COMMAND_POSITIONAL_CONTRACTS }
      : {}),
  };
}

/** Assemble the requested command or action projection from the active SDK registry without exposing internal paths in default discovery. */
export async function runContracts(
  options: ContractsCommandOptions,
  global: GlobalOptions,
): Promise<ContractsResult> {
  const selection = resolveContractsSelection(options);
  assertSingleContractsProjection(selection);
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  const runtime = await resolveContractsRuntimeContext(global, pmRoot, selection);
  const actionContext = resolveContractsActionContext(selection, runtime);
  const schemaContext = resolveContractsSchemaContext(
    selection,
    runtime,
    actionContext,
  );
  const commands = resolveContractsCommands(selection, actionContext);
  const outputCommands = resolveOutputCommands(selection, commands, runtime.extensionContracts);
  const result = createContractsResult(
    selection,
    schemaContext,
    actionContext,
    outputCommands,
  );
  const extensionCommandContracts = resolveExtensionCommandContracts(
    selection,
    runtime,
    outputCommands,
  );
  const includeCommandDetails =
    selection.fullOutput || selection.selectedCommand !== undefined;

  if (selection.summary || selection.fullOutput) {
    attachAgentCommandContractsResult(
      result,
      outputCommands,
      extensionCommandContracts,
      {
        includeFormatBudgets: includeCommandDetails,
        includeIntentProvenance: includeCommandDetails,
        includePositionalSignatures: includeCommandDetails,
        includeProjectionModeMatrix: includeCommandDetails,
      },
    );
  }
  if (selection.summary) {
    return result;
  }
  const commandAliases = buildCommandAliasSurface(actionContext.commandCatalog.filter((command) => isCommandDiscoverable(selection, command, runtime.extensionContracts)));
  if (!(selection.flagsOnly && !selection.fullOutput)) {
    attachRuntimeContractsResult(result, runtime, selection);
  }
  attachSchemaContractsResult(
    result,
    selection,
    schemaContext,
    extensionCommandContracts,
  );
  attachFlagContractsResult(
    result,
    selection,
    runtime,
    outputCommands,
    commandAliases,
  );
  attachCommanderAliasContractsResult(result, selection);
  if (selection.selectedCommand === "assurance" || selection.fullOutput) {
    result.assurance_contracts = {
      measurement_source_kinds: [...ASSURANCE_MEASUREMENT_SOURCE_KINDS],
      gate_triggers: [...ASSURANCE_GATE_TRIGGERS],
    };
  }
  if (selection.fullOutput && result.grammar_contracts) {
    // Uniform scalar columns preserve TOON's compact table encoding when only exceptions need a reason.
    result.grammar_contracts.destinations = PM_COMMAND_DESTINATION_CONTRACTS.map((row) => ({ ...row, reason: row.reason ?? "" }));
  }

  // pm-4os2: snapshot the static MCP tool surface in the full projection so
  // `pnpm contracts:check` (CI static gate) fails on unintended inputSchema
  // drift in src/mcp/tool-definitions.ts.
  if (
    selection.fullOutput &&
    !selection.schemaOnly &&
    !selection.flagsOnly &&
    !selection.availabilityOnly
  ) {
    result.mcp_tools = buildMcpToolContracts();
    result.context_intents = getActiveContextIntentContracts();
    result.read_output_dimensions = PM_READ_OUTPUT_SURFACE_CONTRACTS;
    result.error_codes = PM_ERROR_CODE_CATALOG;
    result.command_output_contracts =
      buildCommandOutputContracts(outputCommands);
    result.diagnostic_output_contracts = PM_DIAGNOSTIC_OUTPUT_BUDGET_CONTRACTS;
    result.command_exit_contracts = {
      vocabulary: PM_COMMAND_EXIT_OUTCOME_CONTRACTS,
      command_sets: buildCommandExitContractGroups(outputCommands),
    };
  }

  return result;
}

/** Public contract for test only contracts command, shared by SDK and presentation-layer consumers. */
export const _testOnlyContractsCommand = {
  actionDescriptorMatchesSelectedCommand,
  attachCreateRequiredOptionContracts,
  buildExtensionActionSchemaBranch,
  buildCommandSummarySurface,
  buildCommandOutputContracts,
  buildCommandExitContractGroups,
  buildRuntimeFieldFlagContracts,
  collectActionContractDescriptors,
  collectExtensionCommandContracts,
  collectExtensionFlagContractsByCommand,
  extractActionBranches,
  extensionSchemaPropertyNameFromFlag,
  withExtensionFlagOwnership,
  filterSchemaByAction,
  filterSchemaByActions,
  isCoreCommandPath,
  mergeExtensionContractsByAction,
  normalizeExtensionFlagName,
  normalizeActionNameFromCommand,
  normalizeCommandForRuntimeFieldFlags,
  normalizeCommandPath,
  packageOwnedActionForCommand,
  readContractsSettings,
  resolveActionCommandPath,
  resolveActionAvailability,
  resolveCoreCommandFlags,
  resolveRuntimeExtensionActionProbe,
  resolveScopedCommandsFromActionDescriptors,
  splitCommandPathAliases,
  toRuntimeLongFlagToken,
  toRuntimeShortFlagToken,
};
