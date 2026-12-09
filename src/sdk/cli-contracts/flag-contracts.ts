/**
 * @module sdk/cli-contracts/flag-contracts
 *
 * Per-command CLI flag contracts — the canonical `--flag` vocabulary every pm
 * command accepts. The argv bootstrap normalizer, Commander registration, shell
 * completion, and the `pm contracts` command all read these contracts so the
 * flag surface stays single-sourced across the CLI, SDK, and MCP boundaries.
 */
import { resolvePmHistoryOperation } from "./command-aliases.js";
import { normalizeUniqueStringList } from "./string-lists.js";
import { GRAPH_QUERY_DEFAULTS } from "../graph/query-contracts.js";
import { RESERVED_EXTENSION_HOST_FLAGS } from "../../core/extensions/reserved-host-flags.js";
import { resolveNativeReadOutputSurface } from "../read-output/surfaces.js";
import { CONTEXT_DEPTH_VALUES } from "../../types.js";
import { GET_DEPTH_INPUT_VALUES, PLAN_SHOW_DEPTH_VALUES } from "../query/projection-contracts.js";
import {
  PM_POSITIONAL_ACTION_CONTRACTS,
  type PmPositionalActionContract,
} from "./grammar-contracts.js";

/** A single CLI flag's contract: its canonical `--flag`, optional short form, aliases, value metadata, and repeat/list semantics. One source of truth shared by Commander registration, argv normalization, shell completion, and the `pm contracts` command so every surface agrees on the flag vocabulary. */
export interface CliFlagContract {
  /** Value that configures or reports flag for this contract. */
  flag: string;
  /** Value that configures or reports short for this contract. */
  short?: string;
  /** Value that configures or reports aliases for this contract. */
  aliases?: string[];
  /** Value that configures or reports description for this contract. */
  description?: string;
  /** Value that configures or reports required for this contract. */
  required?: boolean;
  /** Value that configures or reports repeatable for this contract. */
  repeatable?: boolean;
  /** Comma-separated multi-value flag whose repeated occurrences should accumulate (e.g. `--tag a --tag b` ≡ `--tags a,b`). Argv normalization coalesces repeats of these into one comma-joined token to avoid scalar keep-last data loss in Commander. */
  list?: boolean;
  /** Value that configures or reports value name for this contract. */
  value_name?: string;
  /** Schema type that determines the shape and validation rules for this value. */
  value_type?: "string" | "number" | "boolean";
  /** Declared omitted-flag default, preserving scalar and list value types. */
  default?: string | number | boolean | Array<string | number | boolean>;
  /** Explicit argv value-token grammar. When absent, legacy core vocabulary inference applies. */
  value_arity?: "none" | "required" | "optional";
  /** Closed value domain the flag accepts, when the command declares one (for example `--depth brief|standard|deep|full`). */
  values?: readonly string[];
  /** Marks a presentation-only flag that may change paging or rendering without invalidating continuation. Omission means the flag is query-semantic. */
  cursor_semantics?: "presentation";
  /** Host reservation boundary: inherited flags are forbidden on extensions; root-only flags may have command-local meanings. */
  reservation_scope?: "inherited" | "root_only";
  /** Runtime that owns the flag on an extension command: `host` flags reach the handler through `context.global`, `extension` flags through `context.options` (pm-gh1666). */
  owner?: "host" | "extension";
  /** Handler key an extension flag is delivered under in `context.options`, and the key a direct `PmClient.run` or test-harness caller passes (pm-gh1665). */
  sdk_option?: string;
}

/** Maps an MCP tool option `param` to the CLI `flag` it forwards to, plus the value semantics (`allowEmpty`, `repeatable`, `booleanish`) the bridge needs to translate a structured tool call into argv. */
export interface ToolOptionFlagContract {
  /** Value that configures or reports param for this contract. */
  param: string;
  /** Value that configures or reports flag for this contract. */
  flag: string;
  /** Value that configures or reports allow empty for this contract. */
  allowEmpty?: boolean;
  /** Value that configures or reports repeatable for this contract. */
  repeatable?: boolean;
  /** Value that configures or reports booleanish for this contract. */
  booleanish?: boolean;
}

function normalizeFlagAliasKey(flag: string): string {
  if (!flag.startsWith("--")) {
    return flag;
  }
  return `--${flag.slice(2).replaceAll("_", "-")}`;
}

/** Returns the flag contracts with their `aliases` populated by folding every dash/underscore spelling of a flag into its canonical `--kebab-case` entry, so a single contract row advertises all accepted spellings. */
export function withFlagAliasMetadata(
  flagContracts: CliFlagContract[],
): CliFlagContract[] {
  const aliasesByCanonical = new Map<string, Set<string>>();
  for (const contract of flagContracts) {
    const canonical = normalizeFlagAliasKey(contract.flag);
    const bucket = aliasesByCanonical.get(canonical) ?? new Set<string>();
    if (contract.flag !== canonical) {
      bucket.add(contract.flag);
    }
    for (const alias of contract.aliases ?? []) {
      if (alias !== canonical) {
        bucket.add(alias);
      }
    }
    aliasesByCanonical.set(canonical, bucket);
  }

  return flagContracts.map((contract) => {
    const canonical = normalizeFlagAliasKey(contract.flag);
    if (contract.flag !== canonical) {
      return contract;
    }
    const aliases = normalizeUniqueStringList([
      ...(contract.aliases ?? []),
      ...aliasesByCanonical.get(canonical)!,
    ]).filter((alias) => alias !== canonical);
    if (aliases.length === 0) {
      return contract;
    }
    return {
      ...contract,
      aliases,
    };
  });
}

/**
 * Collapses alias-only duplicate rows into their canonical flag: runs
 * {@link withFlagAliasMetadata}, then drops contracts that merely restate an
 * alias already attached to a canonical flag, yielding a deduplicated list.
 */
export function compactFlagAliasContracts(
  flagContracts: CliFlagContract[],
): CliFlagContract[] {
  const withAliases = withFlagAliasMetadata(flagContracts);
  const canonicalFlags = new Set(withAliases.map((contract) => contract.flag));
  return withAliases.filter((contract) => {
    const canonical = normalizeFlagAliasKey(contract.flag);
    return contract.flag === canonical || !canonicalFlags.has(canonical);
  });
}

/** Public contract for subcommand global flag contracts, shared by SDK and presentation-layer consumers. */
export const SUBCOMMAND_GLOBAL_FLAG_CONTRACTS: CliFlagContract[] =
  RESERVED_EXTENSION_HOST_FLAGS.map((definition) => ({
    flag: definition.flag,
    reservation_scope: "inherited",
    ...(definition.aliases ? { aliases: [...definition.aliases] } : {}),
    ...(definition.value_name ? { value_name: definition.value_name } : {}),
    // A repeated --expect-hash guards one item each; every projection of the host row says so (cubic review).
    ...(definition.repeatable === true ? { repeatable: true } : {}),
  }));

/**
 * Inventory paths the CLI dispatches statically, without lifecycle hooks
 * (`list` is the inventory's alias, pm-gh1777). They never write items, so a
 * revision guard is refused, and their only output budget is `unbounded`
 * because the inventory cannot trim rows to fit.
 */
export const STATIC_INVENTORY_COMMAND_PATHS: ReadonlySet<string> = new Set(
  ["package", "packages", "extension"].flatMap((root) => [`${root} inventory`, `${root} list`]),
);

/** Command operations an optional package owns; core keeps only compatibility paths for them. */
export const PACKAGE_OWNED_COMMANDS: ReadonlySet<string> = new Set<string>([
  "meet",
  "event",
  "remind",
  "search-advanced",
  "dedupe-audit",
  "dedupe-merge",
  "comments-audit",
  "cal",
  "calendar",
  "completion",
  "completion-statuses",
  "completion-tags",
  "completion-types",
  "guide",
  "reindex",
  "normalize",
  "templates",
  "templates list",
  "templates save",
  "templates show",
  "test-runs",
  "test-runs list",
  "test-runs status",
  "test-runs logs",
  "test-runs stop",
  "test-runs resume",
]);

/** Command groups without an action or flags of their own. */
const BARE_NAMESPACE_COMMANDS: ReadonlySet<string> = new Set(["item", "ops"]);

/**
 * Whether a core command path publishes inherited host rows (pm-6vk110): it
 * has its own flag table and is neither a package-owned compatibility path
 * (calendar, guide) nor a bare namespace (item, ops). `pm contracts` and
 * `pm help --json` both read this, so the two surfaces always agree.
 */
export function hasCoreInheritedFlagSurface(command: string): boolean {
  const operation = normalizeCommandNameForContracts(command);
  return (
    hasSubcommandFlagContractsForCommand(command) &&
    !PACKAGE_OWNED_COMMANDS.has(operation) &&
    !BARE_NAMESPACE_COMMANDS.has(operation)
  );
}

/** Project one reserved host flag as a per-command inherited row owned by the host. */
function toInheritedHostFlagContract(
  definition: (typeof RESERVED_EXTENSION_HOST_FLAGS)[number],
  extraAliases: readonly string[] = [],
): CliFlagContract {
  const valueName = definition.value_name ?? definition.discovery_value_name;
  const aliases = normalizeUniqueStringList([...(definition.aliases ?? []), ...extraAliases]);
  return {
    flag: definition.flag,
    ...(definition.short === undefined ? {} : { short: definition.short }),
    reservation_scope: "inherited",
    owner: "host",
    ...(aliases.length > 0 ? { aliases } : {}),
    value_arity: valueName === undefined ? "none" : "required",
    ...(valueName === undefined ? {} : { value_name: valueName }),
    ...(definition.repeatable === true ? { repeatable: true } : {}),
  };
}

/**
 * Host-owned flags an extension command accepts, marked `owner: "host"` because
 * they reach the handler through `context.global` (pm-gh1666). Read-output
 * controls apply only when the command declares structured read output, and
 * `--no-extensions` is never listed because it removes the command itself.
 * The availability is declared beside each reserved flag, so a new host flag
 * is classified where it is reserved.
 */
export function resolveExtensionCommandInheritedFlagContracts(
  options: { readOutput?: boolean } = {},
): CliFlagContract[] {
  return RESERVED_EXTENSION_HOST_FLAGS.filter(
    (definition) =>
      definition.extension_command_availability === undefined ||
      (definition.extension_command_availability === "read_output" &&
        options.readOutput === true),
  ).map((definition) => toInheritedHostFlagContract(definition));
}

/**
 * Host-owned flags a core command accepts from the root program, as rows
 * marked `owner: "host"` like an extension command's (pm-6vk110). They come
 * from the same reserved table, with two differences that follow from how a
 * core command runs: `--no-extensions` is listed, because a core command
 * survives it, and the read-output controls are listed only when the path is
 * a native read surface, judged by the resolver that refuses them elsewhere
 * with `read_output_surface_unsupported`. `--expect-hash` is listed only when
 * the caller reports the command admits a revision guard (the predicate behind
 * `expect_hash_requires_mutation`). A host flag the command declares itself
 * (`close --author`, the `--output-format` encoding row) stays in its own
 * rows, so each spelling has one owner; the encoding row's `--format` alias is
 * carried onto the host row where help lists it as inherited.
 */
export function resolveCoreCommandInheritedFlagContracts(
  command: string,
  declaredSpellings: Iterable<string> = [],
  options: { expectHashAdmissible?: boolean; expectHashCondition?: string } = {},
): CliFlagContract[] {
  const normalized = normalizeCommandNameForContracts(command);
  const readOutput = resolveNativeReadOutputSurface(normalized) !== undefined;
  // A lifecycle root (package, packages, extension) reads only in its catalog and manage modes, so the controls apply there only.
  const lifecycleReadModes = readOutput ? [] : LIFECYCLE_READ_MODES.filter((mode) => resolveNativeReadOutputSurface(normalized, { [mode.option]: true }) !== undefined);
  const catalogReadOutput = lifecycleReadModes.length > 0;
  const declared = new Set(declaredSpellings);
  // A command whose legacy --format selects the output encoding accepts it as a spelling of the host row.
  const encodingAliases =
    resolveSubcommandFlagContractsForCommand(normalized).find(
      (contract) => contract.flag === "--output-format" && contract.aliases?.includes("--format"),
    )?.aliases ?? [];
  return RESERVED_EXTENSION_HOST_FLAGS.filter(
    (definition) =>
      (definition.extension_command_availability !== "read_output" || readOutput || catalogReadOutput) &&
      // The runtime refuses a revision guard on a command that writes no items (expect_hash_requires_mutation).
      // Fail closed: the guard is listed only when the caller reports admission.
      (definition.flag !== "--expect-hash" || options.expectHashAdmissible === true) &&
      ![definition.flag, ...(definition.aliases ?? [])].some((spelling) => declared.has(spelling)),
  ).map((definition) => {
    const row = toInheritedHostFlagContract(definition, definition.flag === "--output-format" ? encodingAliases : []);
    if (definition.flag === "--expect-hash" && options.expectHashCondition !== undefined) {
      // A guard admitted only in some modes (schema migrations) says which, as --catalog does below.
      return { ...row, description: options.expectHashCondition };
    }
    return catalogReadOutput && definition.extension_command_availability === "read_output"
      ? { ...row, description: `Applies only with ${lifecycleReadModes.map((mode) => mode.reads).join(" or ")}.` }
      : row;
  }).concat(staticInventoryBudgetRow(normalized, declared));
}

/** The lifecycle root modes that read, each with the flag that selects it (pm-bmov36). */
const LIFECYCLE_READ_MODES: readonly { option: string; reads: string }[] = [
  { option: "catalog", reads: "--catalog (reads the package catalog)" },
  { option: "manage", reads: "--manage without --fix-managed-state (reads installed package state)" },
];

/** A static inventory accepts an unbounded output budget, though it is not a read surface (Codex review round 2). */
function staticInventoryBudgetRow(command: string, declared: ReadonlySet<string>): CliFlagContract[] {
  const budget = RESERVED_EXTENSION_HOST_FLAGS.find((definition) => definition.flag === "--output-budget");
  return STATIC_INVENTORY_COMMAND_PATHS.has(command) && budget !== undefined && !declared.has(budget.flag)
    ? [{ ...toInheritedHostFlagContract(budget), values: ["unbounded"], description: "Only unbounded is accepted: the inventory cannot trim rows to fit." }]
    : [];
}

/** Every spelling a contract row owns: its flag, short form and aliases. */
export function cliFlagContractSpellings(contracts: readonly CliFlagContract[]): string[] {
  return contracts.flatMap((contract) =>
    [contract.flag, contract.short, ...(contract.aliases ?? [])].filter(
      (spelling): spelling is string => typeof spelling === "string",
    ),
  );
}

/** Public contract for global flag contracts, shared by SDK and presentation-layer consumers. */
export const GLOBAL_FLAG_CONTRACTS: CliFlagContract[] = [
  ...SUBCOMMAND_GLOBAL_FLAG_CONTRACTS,
  { flag: "--version", value_type: "boolean", reservation_scope: "root_only" },
  { flag: "--all", value_type: "boolean", reservation_scope: "root_only", description: "Expand root help to every command." },
  { flag: "--explain", value_type: "boolean", reservation_scope: "root_only", description: "Expand root help with command guidance." },
];

/** Governance-missing (GH-236) + content-field presence/absence (GH-242) selection-filter flags shared verbatim by the `list` and `search` flag tables. Module-private on purpose — spread into both tables at the same position so the published contract order is unchanged. */
const GOVERNANCE_AND_CONTENT_FILTER_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--filter-reviewer-missing" },
  { flag: "--filter-risk-missing" },
  { flag: "--filter-confidence-missing" },
  { flag: "--filter-sprint-missing" },
  { flag: "--filter-release-missing" },
  { flag: "--has-notes" },
  { flag: "--no-notes" },
  { flag: "--has-learnings" },
  { flag: "--no-learnings" },
  { flag: "--has-files" },
  { flag: "--no-files" },
  { flag: "--filter-files-missing" },
  { flag: "--has-docs" },
  { flag: "--no-docs" },
  { flag: "--filter-docs-missing" },
  { flag: "--has-tests" },
  { flag: "--no-tests" },
  { flag: "--has-comments" },
  { flag: "--no-comments" },
  { flag: "--has-deps" },
  { flag: "--no-deps" },
  { flag: "--has-body" },
  { flag: "--empty-body" },
  { flag: "--has-linked-command" },
  { flag: "--no-linked-command" },
];

/** `--filter-*`-prefixed governance/content selection flags plus the trailing `--ids`/`--limit`/`--offset` scoping entries shared verbatim by the bulk `update-many` and `close-many` flag tables. Module-private on purpose — spread into both tables at the same position so the published contract order is unchanged. */
const MANY_GOVERNANCE_AND_CONTENT_FILTER_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--filter-reviewer-missing" },
  { flag: "--filter-risk-missing" },
  { flag: "--filter-confidence-missing" },
  { flag: "--filter-sprint-missing" },
  { flag: "--filter-release-missing" },
  { flag: "--filter-has-notes" },
  { flag: "--filter-no-notes" },
  { flag: "--filter-has-learnings" },
  { flag: "--filter-no-learnings" },
  { flag: "--filter-has-files" },
  { flag: "--filter-no-files" },
  { flag: "--filter-has-docs" },
  { flag: "--filter-no-docs" },
  { flag: "--filter-has-tests" },
  { flag: "--filter-no-tests" },
  { flag: "--filter-has-comments" },
  { flag: "--filter-no-comments" },
  { flag: "--filter-has-deps" },
  { flag: "--filter-no-deps" },
  { flag: "--filter-has-body" },
  { flag: "--filter-empty-body" },
  { flag: "--filter-has-linked-command" },
  { flag: "--filter-no-linked-command" },
  { flag: "--ids", list: true },
  { flag: "--limit" },
  { flag: "--offset" },
];

/** Public contract for list filter flag contracts, shared by SDK and presentation-layer consumers. */
export const LIST_FILTER_FLAG_CONTRACTS: CliFlagContract[] =
  withCursorSemantics(
    [
      { flag: "--for", value_name: "intent" },
      { flag: "--token-budget", aliases: ["--token_budget"] },
      { flag: "--status", list: true },
      { flag: "--all", value_type: "boolean" },
      { flag: "--type", list: true },
      { flag: "--tag", aliases: ["--tags"], list: true },
      { flag: "--priority", list: true },
      { flag: "--deadline-before" },
      { flag: "--deadline-after" },
      { flag: "--today" },
      { flag: "--recent" },
      { flag: "--updated-after" },
      { flag: "--updated-before" },
      { flag: "--created-after" },
      { flag: "--created-before" },
      { flag: "--ids", list: true },
      { flag: "--assignee", list: true },
      { flag: "--assignee-filter" },
      { flag: "--assignee_filter" },
      { flag: "--parent" },
      { flag: "--sprint", list: true },
      { flag: "--release", list: true },
      { flag: "--filter-ac-missing" },
      {
        flag: "--filter-estimates-missing",
        aliases: ["--filter-estimate-missing"],
      },
      { flag: "--filter-resolution-missing" },
      { flag: "--filter-metadata-missing" },
      ...GOVERNANCE_AND_CONTENT_FILTER_FLAG_CONTRACTS,
      { flag: "--limit" },
      { flag: "--offset" },
      { flag: "--after" },
      { flag: "--no-truncate" },
      { flag: "--compact" },
      { flag: "--brief" },
      { flag: "--full" },
      { flag: "--fields", list: true },
      { flag: "--sort" },
      { flag: "--order" },
      { flag: "--tree" },
      { flag: "--tree-depth" },
      { flag: "--tree_depth" },
      { flag: "--include-body" },
      { flag: "--strict-read" },
      { flag: "--format" },
      { flag: "--stream" },
    ],
    new Set([
      "--limit",
      "--token-budget",
      "--offset",
      "--after",
      "--no-truncate",
      "--compact",
      "--brief",
      "--full",
      "--fields",
      "--include-body",
      "--strict-read",
    ]),
  );

/** Public contract for aggregate flag contracts, shared by SDK and presentation-layer consumers. */
export const AGGREGATE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--group-by", list: true },
  { flag: "--set-mode" },
  { flag: "--limit" },
  { flag: "--after" },
  { flag: "--count" },
  { flag: "--completion" },
  { flag: "--sum" },
  { flag: "--avg" },
  { flag: "--include-unparented" },
  { flag: "--include_unparented" },
  { flag: "--status", list: true },
  { flag: "--type", list: true },
  { flag: "--tag", list: true },
  { flag: "--priority", list: true },
  { flag: "--deadline-before" },
  { flag: "--deadline-after" },
  { flag: "--assignee", list: true },
  { flag: "--assignee-filter" },
  { flag: "--assignee_filter" },
  { flag: "--parent" },
  { flag: "--sprint", list: true },
  { flag: "--release", list: true },
];

/** Public contract for comments flag contracts, shared by SDK and presentation-layer consumers. */
export const COMMENTS_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--add", aliases: ["--comment", "--body", "--text"] },
  { flag: "--stdin" },
  { flag: "--file" },
  { flag: "--edit" },
  { flag: "--delete" },
  { flag: "--expect-at" },
  { flag: "--limit" },
  { flag: "--full-history" },
  { flag: "--if-absent", value_type: "boolean" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
];

function withCursorSemantics(
  contracts: CliFlagContract[],
  presentationFlags: ReadonlySet<string>,
): CliFlagContract[] {
  return contracts.map((contract) =>
    presentationFlags.has(contract.flag)
      ? { ...contract, cursor_semantics: "presentation" }
      : contract,
  );
}

/** Public contract for notes flag contracts, shared by SDK and presentation-layer consumers. */
export const NOTES_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--add", aliases: ["--note", "--text"] },
  { flag: "--add-json" },
  { flag: "--stdin" },
  { flag: "--file" },
  { flag: "--edit" },
  { flag: "--delete" },
  { flag: "--expect-at" },
  { flag: "--limit" },
  { flag: "--since" },
  { flag: "--event-type" },
  { flag: "--include-meta" },
  { flag: "--full-history" },
  { flag: "--if-absent", value_type: "boolean" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
];

/** Public contract for learnings flag contracts, shared by SDK and presentation-layer consumers. */
export const LEARNINGS_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--add", aliases: ["--learning", "--text"] },
  { flag: "--stdin" },
  { flag: "--file" },
  { flag: "--edit" },
  { flag: "--delete" },
  { flag: "--expect-at" },
  { flag: "--limit" },
  { flag: "--full-history" },
  { flag: "--if-absent", value_type: "boolean" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
];

/** Public contract for files flag contracts, shared by SDK and presentation-layer consumers. */
export const FILES_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--add" },
  { flag: "--add-glob" },
  { flag: "--remove" },
  { flag: "--migrate" },
  // GH-170 (pm-pfnx): single-value note applied to every --add/--add-glob link
  // in the invocation (embedded note= wins; usage error without an add).
  { flag: "--note" },
  // GH-1716: how an add treats a stored link with a different note.
  { flag: "--note-conflict", value_name: "mode", values: ["refuse", "replace", "append"], default: "refuse" },
  { flag: "--list" },
  { flag: "--append-stable" },
  { flag: "--validate-paths" },
  { flag: "--full-history" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
];

/**
 * `pm files discover <id>` (pm-9ke7h9): a preview of the file paths named in
 * item text, which writes only with `--apply`.
 */
export const FILES_DISCOVER_FLAG_CONTRACTS: CliFlagContract[] = [
  // Bootstrap rewrites --id <item-id> into the positional id, as for pm files <id>.
  { flag: "--id", value_name: "item-id" },
  { flag: "--apply", value_type: "boolean" },
  { flag: "--note" },
  { flag: "--append-stable", value_type: "boolean" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force", value_type: "boolean" },
];

/**
 * `pm files lookup <paths...>` (pm-9ke7h9): the bounded reverse query. Its
 * flags belong to this subcommand; `pm files <id>` refuses them.
 */
export const FILES_LOOKUP_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--scope", value_name: "scope", values: ["project", "global"] },
  { flag: "--limit", value_name: "n", value_type: "number" },
  { flag: "--offset", value_name: "n", value_type: "number" },
  { flag: "--no-truncate", value_type: "boolean" },
  { flag: "--strict-read", value_type: "boolean" },
  { flag: "--explain", value_type: "boolean" },
  { flag: "--lines", value_name: "start:end" },
  { flag: "--decision-depth", value_name: "n", value_type: "number" },
];

/** Public contract for docs flag contracts, shared by SDK and presentation-layer consumers. */
export const DOCS_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--add" },
  { flag: "--add-glob" },
  { flag: "--remove" },
  { flag: "--migrate" },
  // GH-170 (pm-pfnx): see FILES_FLAG_CONTRACTS --note.
  { flag: "--note" },
  // GH-1716: see FILES_FLAG_CONTRACTS --note-conflict.
  { flag: "--note-conflict", value_name: "mode", values: ["refuse", "replace", "append"], default: "refuse" },
  { flag: "--list" },
  { flag: "--validate-paths" },
  { flag: "--full-history" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
];

/** Public contract for history flag contracts, shared by SDK and presentation-layer consumers. */
export const HISTORY_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--limit" },
  { flag: "--order", value_name: "value", value_type: "string" },
  { flag: "--compact" },
  { flag: "--full" },
  { flag: "--provenance" },
  { flag: "--provenance-summary" },
  { flag: "--harness", repeatable: true },
  { flag: "--agent-instance", repeatable: true },
  { flag: "--provenance-filter", repeatable: true },
  { flag: "--diff" },
  { flag: "--field" },
  { flag: "--verify" },
  { flag: "--strict-exit" },
  { flag: "--fail-on-warn" },
  { flag: "--format" },
];

/** Public contract for merge flag contracts, shared by SDK and presentation-layer consumers. */
export const MERGE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--dry-run" },
  { flag: "--pre-commit-hook", value_type: "boolean" },
  { flag: "--stage", value_type: "boolean" },
  { flag: "--message" },
  { flag: "--force" },
  { flag: "--include-reconciled" },
  { flag: "--output" },
  { flag: "--item-path" },
  { flag: "--prefer" },
];

/** Public contract for history redact flag contracts, shared by SDK and presentation-layer consumers. */
export const HISTORY_REDACT_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--literal" },
  { flag: "--regex" },
  { flag: "--replacement" },
  { flag: "--dry-run" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
];

/** Public contract for history repair flag contracts, shared by SDK and presentation-layer consumers. */
export const HISTORY_REPAIR_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--all" },
  { flag: "--dry-run" },
  { flag: "--normalize-provenance" },
  { flag: "--salvage-tail", value_type: "boolean" },
  { flag: "--append-only", value_type: "boolean" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
];

/** Public contract for append-only unknown-author acknowledgment flags. */
export const HISTORY_AUTHOR_ACKNOWLEDGE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--event", repeatable: true },
  { flag: "--all-actionable" },
  { flag: "--dry-run" },
  { flag: "--plan-fingerprint" },
  { flag: "--limit", value_type: "number" },
  { flag: "--attributed-author", aliases: ["--attributed_author"] },
  { flag: "--reviewer" },
  { flag: "--reason" },
];

/** Public contract for history compact flag contracts, shared by SDK and presentation-layer consumers. */
export const HISTORY_COMPACT_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--before" },
  { flag: "--ids", list: true },
  { flag: "--all-over", value_type: "number" },
  { flag: "--closed" },
  { flag: "--all-streams" },
  { flag: "--min-entries", value_type: "number" },
  { flag: "--dry-run" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
];

/** Detached proof export and read-only comparison options. */
export const HISTORY_ATTEST_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--verify", value_name: "file", value_type: "string" },
  { flag: "--output", value_name: "file", value_type: "string" },
  { flag: "--hash-algorithm", value_name: "name", value_type: "string" },
];

/** Public contract for schema flag contracts, shared by SDK and presentation-layer consumers. */
export const SCHEMA_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--definition", value_name: "json" },
  { flag: "--policy", value_name: "id" },
  { flag: "--message", value_name: "value" },
  { flag: "--description" },
  { flag: "--default-status", aliases: ["--default_status"] },
  { flag: "--folder" },
  { flag: "--alias" },
  // --role is a repeatable Commander collect flag (NOT a comma-list contract),
  // mirroring --alias; list:false keeps the bootstrap coalescer from corrupting
  // values.
  { flag: "--role" },
  { flag: "--order" },
  // add-field flags (custom runtime fields). --commands/--required-types are
  // repeatable Commander collect flags (comma-splitting handled in the action),
  // so they stay off the comma-list contract for the same reason as --alias.
  { flag: "--type" },
  { flag: "--commands" },
  { flag: "--cli-flag" },
  { flag: "--required" },
  { flag: "--required-on-create" },
  { flag: "--no-allow-unset" },
  { flag: "--required-types" },
  // add-type --infer flags (title-prefix type inference).
  { flag: "--infer" },
  { flag: "--min-count" },
  { flag: "--apply", value_type: "boolean" },
  // Lossless schema evolution flags.
  { flag: "--to" },
  { flag: "--migration-id", aliases: ["--migration_id"] },
  { flag: "--dry-run" },
  { flag: "--author" },
  { flag: "--force" },
];

/** Flags accepted by the `pm profile` command (list/show/apply subcommands). */
export const PROFILE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--dry-run" },
  { flag: "--author" },
  { flag: "--force" },
];

/** Public contract for plan flag contracts, shared by SDK and presentation-layer consumers. */
export const PLAN_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--title" },
  { flag: "--description" },
  { flag: "--scope" },
  { flag: "--parent" },
  { flag: "--inherit-focus", value_type: "boolean", default: true },
  { flag: "--no-inherit-focus", value_type: "boolean" },
  { flag: "--related" },
  { flag: "--blocks" },
  { flag: "--blocked-by", aliases: ["--blocked_by"] },
  { flag: "--harness" },
  { flag: "--mode" },
  { flag: "--resume-context", aliases: ["--resume_context"] },
  { flag: "--tags", aliases: ["--tag"], list: true },
  { flag: "--priority" },
  { flag: "--status", short: "-s" },
  { flag: "--create-mode", aliases: ["--create_mode"] },
  { flag: "--deadline" },
  {
    flag: "--estimate",
    aliases: ["--estimated-minutes", "--estimated_minutes"],
  },
  {
    flag: "--acceptance-criteria",
    aliases: ["--acceptance_criteria", "--ac"],
    repeatable: true,
  },
  { flag: "--definition-of-ready", aliases: ["--definition_of_ready"] },
  { flag: "--order" },
  { flag: "--rank" },
  { flag: "--goal" },
  { flag: "--objective" },
  { flag: "--value" },
  { flag: "--impact" },
  { flag: "--outcome" },
  { flag: "--why-now", aliases: ["--why_now"] },
  { flag: "--assignee" },
  { flag: "--reviewer" },
  { flag: "--risk" },
  { flag: "--confidence" },
  { flag: "--sprint" },
  { flag: "--release" },
  { flag: "--blocked-reason", aliases: ["--blocked_reason"] },
  { flag: "--unblock-note", aliases: ["--unblock_note"] },
  { flag: "--reporter" },
  { flag: "--severity" },
  { flag: "--environment" },
  { flag: "--repro-steps", aliases: ["--repro_steps"] },
  { flag: "--resolution" },
  {
    flag: "--expected-result",
    aliases: ["--expected_result", "--expected"],
  },
  {
    flag: "--actual-result",
    aliases: ["--actual_result", "--actual"],
  },
  { flag: "--affected-version", aliases: ["--affected_version"] },
  { flag: "--fixed-version", aliases: ["--fixed_version"] },
  { flag: "--component" },
  { flag: "--regression" },
  { flag: "--customer-impact", aliases: ["--customer_impact"] },
  { flag: "--comment", repeatable: true },
  { flag: "--note", repeatable: true },
  { flag: "--learning", repeatable: true },
  { flag: "--reminder", repeatable: true },
  { flag: "--event", repeatable: true },
  {
    flag: "--type-option",
    aliases: ["--type_option"],
    repeatable: true,
  },
  { flag: "--body" },
  { flag: "--claim" },
  { flag: "--from-search", aliases: ["--from_search"] },
  { flag: "--template" },
  { flag: "--step-title", aliases: ["--step_title"] },
  // pm-6mit: --step is a Commander collect repeatable (ordered step titles on
  // create; single-value stepTitle alias elsewhere). It must NOT be list:true —
  // the bootstrap coalescer comma-joins list flags and would corrupt titles
  // containing commas.
  { flag: "--step" },
  { flag: "--step-body", aliases: ["--step_body"] },
  { flag: "--step-owner", aliases: ["--step_owner"] },
  { flag: "--step-status", aliases: ["--step_status"] },
  { flag: "--step-evidence", aliases: ["--step_evidence"] },
  { flag: "--step-blocked-reason", aliases: ["--step_blocked_reason"] },
  { flag: "--step-replacement", aliases: ["--step_replacement"] },
  { flag: "--depends-on", aliases: ["--depends_on"] },
  { flag: "--link" },
  { flag: "--link-kind", aliases: ["--link_kind"] },
  { flag: "--link-note", aliases: ["--link_note"] },
  { flag: "--promote-to-item-dep", aliases: ["--promote_to_item_dep"] },
  { flag: "--allow-multiple-active", aliases: ["--allow_multiple_active"] },
  { flag: "--file" },
  { flag: "--test" },
  { flag: "--doc" },
  { flag: "--decision-text", aliases: ["--decision_text", "--decision"] },
  { flag: "--decision-rationale", aliases: ["--decision_rationale"] },
  { flag: "--decision-evidence", aliases: ["--decision_evidence"] },
  { flag: "--discovery-text", aliases: ["--discovery_text", "--discovery"] },
  { flag: "--validation-text", aliases: ["--validation_text", "--validation"] },
  { flag: "--validation-command", aliases: ["--validation_command"] },
  { flag: "--validation-expected", aliases: ["--validation_expected"] },
  { flag: "--depth", values: PLAN_SHOW_DEPTH_VALUES },
  { flag: "--field" },
  { flag: "--fields", list: true },
  { flag: "--steps" },
  { flag: "--materialize-type", aliases: ["--materialize_type"] },
  { flag: "--materialize-parent", aliases: ["--materialize_parent"] },
  { flag: "--materialize-tags", aliases: ["--materialize_tags"] },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
];

/** Public contract for init flag contracts, shared by SDK and presentation-layer consumers. */
export const INIT_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id-prefix", aliases: ["--prefix"] },
  { flag: "--preset" },
  { flag: "--type-preset" },
  { flag: "--defaults", short: "-y", aliases: ["--yes"] },
  { flag: "--author" },
  { flag: "--agent-guidance" },
  { flag: "--with-packages" },
  { flag: "--no-merge-fence" },
  { flag: "--workspace" },
  { flag: "--force" },
  { flag: "--verbose" },
];

/** Public contract for config flag contracts, shared by SDK and presentation-layer consumers. */
export const CONFIG_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--value", value_name: "value" },
  { flag: "--criterion" },
  { flag: "--clear-criteria" },
  { flag: "--format" },
  { flag: "--policy" },
  { flag: "--default-depth" },
  { flag: "--activity-limit" },
  { flag: "--stale-threshold-days" },
  { flag: "--section-hierarchy" },
  { flag: "--section-activity" },
  { flag: "--section-progress" },
  { flag: "--section-blockers" },
  { flag: "--section-files" },
  { flag: "--section-workload" },
  { flag: "--section-staleness" },
  { flag: "--section-tests" },
];

/** Public contract for extension flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--dry-run" },
  { flag: "--init" },
  { flag: "--scaffold" },
  { flag: "--capability" },
  { flag: "--install" },
  { flag: "--uninstall" },
  { flag: "--explore" },
  { flag: "--list" },
  { flag: "--manage" },
  { flag: "--offline", value_type: "boolean" },
  { flag: "--describe" },
  { flag: "--markdown" },
  { flag: "--output" },
  { flag: "--reload" },
  { flag: "--watch" },
  { flag: "--doctor" },
  { flag: "--catalog" },
  { flag: "--adopt" },
  { flag: "--adopt-all" },
  { flag: "--activate" },
  { flag: "--deactivate" },
  { flag: "--project" },
  { flag: "--local" },
  { flag: "--global" },
  { flag: "--gh" },
  { flag: "--github" },
  { flag: "--ref" },
  { flag: "--detail" },
  { flag: "--trace" },
  { flag: "--runtime-probe" },
  { flag: "--fix-managed-state" },
  { flag: "--isolated" },
  { flag: "--ignore-global" },
  { flag: "--strict-exit" },
  { flag: "--fail-on-warn" },
];

/** Public contract for extension scope flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_SCOPE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--project" },
  { flag: "--local" },
  { flag: "--global" },
];

/** Public contract for extension init flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_INIT_FLAG_CONTRACTS: CliFlagContract[] = [
  ...EXTENSION_SCOPE_FLAG_CONTRACTS,
  { flag: "--capability" },
];

// `pm package` / `pm packages` additionally accept `--declarative` to scaffold the
// `composeExtension` blueprint starter. It is a runtime SDK *value* import that only
// package-mode authoring links, so `pm extension` omits it — the lone flag where the
// package surface diverges from the extension surface.
/** Public contract for package flag contracts, shared by SDK and presentation-layer consumers. */
export const PACKAGE_FLAG_CONTRACTS: CliFlagContract[] = [
  ...EXTENSION_FLAG_CONTRACTS,
  { flag: "--declarative" },
];

/** Public contract for package init flag contracts, shared by SDK and presentation-layer consumers. */
export const PACKAGE_INIT_FLAG_CONTRACTS: CliFlagContract[] = [
  ...EXTENSION_INIT_FLAG_CONTRACTS,
  { flag: "--declarative" },
];

/** Public contract for extension install flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_INSTALL_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--dry-run" },
  { flag: "--project" },
  { flag: "--local" },
  { flag: "--global" },
  { flag: "--gh" },
  { flag: "--github" },
  { flag: "--ref" },
];

/** Public contract for extension uninstall flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_UNINSTALL_FLAG_CONTRACTS: CliFlagContract[] =
  EXTENSION_SCOPE_FLAG_CONTRACTS;
/** Row projection every package listing accepts (pm-gh1777). */
const EXTENSION_LISTING_FIELDS_FLAG_CONTRACT: CliFlagContract = { flag: "--fields", list: true };
/** Public contract for extension explore flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_EXPLORE_FLAG_CONTRACTS: CliFlagContract[] = [
  ...EXTENSION_SCOPE_FLAG_CONTRACTS,
  EXTENSION_LISTING_FIELDS_FLAG_CONTRACT,
];
/** Flags of `package inventory` and its `list` alias: scope plus the listing row projection. */
export const EXTENSION_INVENTORY_FLAG_CONTRACTS: CliFlagContract[] = [
  ...EXTENSION_SCOPE_FLAG_CONTRACTS,
  EXTENSION_LISTING_FIELDS_FLAG_CONTRACT,
];
/** Public contract for extension describe flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_DESCRIBE_FLAG_CONTRACTS: CliFlagContract[] = [
  ...EXTENSION_SCOPE_FLAG_CONTRACTS,
  { flag: "--markdown" },
  { flag: "--output" },
];
/** Public contract for extension adopt all flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_ADOPT_ALL_FLAG_CONTRACTS: CliFlagContract[] =
  EXTENSION_SCOPE_FLAG_CONTRACTS;
/** Public contract for extension activate flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_ACTIVATE_FLAG_CONTRACTS: CliFlagContract[] =
  EXTENSION_SCOPE_FLAG_CONTRACTS;
/** Public contract for extension deactivate flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_DEACTIVATE_FLAG_CONTRACTS: CliFlagContract[] =
  EXTENSION_SCOPE_FLAG_CONTRACTS;
/** Public contract for extension migration flag contracts. */
export const EXTENSION_MIGRATE_FLAG_CONTRACTS: CliFlagContract[] = [
  ...EXTENSION_SCOPE_FLAG_CONTRACTS,
  { flag: "--dry-run" },
];

/** Public contract for extension manage flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_MANAGE_FLAG_CONTRACTS: CliFlagContract[] = [
  ...EXTENSION_SCOPE_FLAG_CONTRACTS,
  { flag: "--offline", value_type: "boolean" },
  { flag: "--runtime-probe" },
  { flag: "--fix-managed-state" },
  EXTENSION_LISTING_FIELDS_FLAG_CONTRACT,
];

/** Public contract for extension reload flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_RELOAD_FLAG_CONTRACTS: CliFlagContract[] = [
  ...EXTENSION_SCOPE_FLAG_CONTRACTS,
  { flag: "--watch" },
];

/** Public contract for extension doctor flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_DOCTOR_FLAG_CONTRACTS: CliFlagContract[] = [
  ...EXTENSION_SCOPE_FLAG_CONTRACTS,
  { flag: "--detail" },
  { flag: "--trace" },
  { flag: "--fix-managed-state" },
  { flag: "--isolated" },
  { flag: "--ignore-global" },
  { flag: "--strict-exit" },
  { flag: "--fail-on-warn" },
];

/** Public contract for extension catalog flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_CATALOG_FLAG_CONTRACTS: CliFlagContract[] = [
  ...EXTENSION_SCOPE_FLAG_CONTRACTS,
  EXTENSION_LISTING_FIELDS_FLAG_CONTRACT,
];

/** Public contract for extension adopt flag contracts, shared by SDK and presentation-layer consumers. */
export const EXTENSION_ADOPT_FLAG_CONTRACTS: CliFlagContract[] = [
  ...EXTENSION_SCOPE_FLAG_CONTRACTS,
  { flag: "--gh" },
  { flag: "--github" },
  { flag: "--ref" },
];

/** Public contract for install flag contracts, shared by SDK and presentation-layer consumers. */
export const INSTALL_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--dry-run" },
  { flag: "--project" },
  { flag: "--local" },
  { flag: "--global" },
  { flag: "--gh" },
  { flag: "--github" },
  { flag: "--ref" },
];

/** Public contract for upgrade flag contracts, shared by SDK and presentation-layer consumers. */
export const UPGRADE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--dry-run" },
  { flag: "--cli-only" },
  { flag: "--packages-only" },
  { flag: "--project" },
  { flag: "--local" },
  { flag: "--global" },
  { flag: "--repair" },
  { flag: "--tag" },
  { flag: "--package-name" },
];

/** Public contract for reindex flag contracts, shared by SDK and presentation-layer consumers. */
export const REINDEX_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--mode" },
  { flag: "--progress" },
];

/** Public contract for close flag contracts, shared by SDK and presentation-layer consumers. */
export const CLOSE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--release-assignment", value_type: "boolean" },
  { flag: "--id", value_name: "item-id" },
  // The close parser accepts -r, -d and -m; the census compares short spellings too (pm-9ke7h9).
  { flag: "--reason", short: "-r", value_name: "value" },
  { flag: "--close-reason", value_name: "value" },
  { flag: "--completed-at", value_name: "value" },
  { flag: "--duplicate-of", short: "-d", value_name: "value" },
  { flag: "--author", value_name: "value" },
  { flag: "--message", short: "-m", value_name: "value" },
  {
    flag: "--validate-close",
    value_name: "off|warn|strict",
  },
  // pm-fl0c #11 (2026-05-28) + Codex P2 follow-up: inline closure-validation
  // fields. Surface them through the contract so `pm contracts --command
  // close`, the JSON help payload, and bootstrap flag normalization /
  // suggestions all stay consistent with the commander registration.
  { flag: "--resolution", value_name: "value" },
  {
    flag: "--expected-result",
    aliases: ["--expected_result", "--expected"],
    value_name: "value",
  },
  {
    flag: "--actual-result",
    aliases: ["--actual_result", "--actual"],
    value_name: "value",
  },
  { flag: "--force", value_type: "boolean" },
];

// close-many shares update-many's `--filter-*` scoping family and close's
// inline closure-validation fields. The shared close reason is required for the
// audited bulk close (each matched item routes through runClose semantics).
/** Public contract for close many flag contracts, shared by SDK and presentation-layer consumers. */
export const CLOSE_MANY_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--filter-status", list: true },
  { flag: "--filter-type" },
  { flag: "--filter-tag" },
  { flag: "--filter-priority" },
  { flag: "--filter-deadline-before" },
  { flag: "--filter-deadline-after" },
  { flag: "--filter-updated-after" },
  { flag: "--filter-updated-before" },
  { flag: "--filter-created-after" },
  { flag: "--filter-created-before" },
  { flag: "--filter-assignee" },
  { flag: "--filter-assignee-filter" },
  { flag: "--filter-assignee_filter" },
  { flag: "--filter-parent" },
  { flag: "--filter-sprint" },
  { flag: "--filter-release" },
  ...MANY_GOVERNANCE_AND_CONTENT_FILTER_FLAG_CONTRACTS,
  { flag: "--reason" },
  { flag: "--completed-at" },
  { flag: "--resolution" },
  { flag: "--expected-result", aliases: ["--expected_result", "--expected"] },
  { flag: "--actual-result", aliases: ["--actual_result", "--actual"] },
  { flag: "--validate-close" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
  { flag: "--dry-run" },
  { flag: "--rollback" },
  { flag: "--no-checkpoint" },
];

/** Public contract for append flag contracts, shared by SDK and presentation-layer consumers. */
export const APPEND_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--body", short: "-b" },
  { flag: "--text" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
];

/** Public contract for claim flag contracts, shared by SDK and presentation-layer consumers. */
export const CLAIM_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--start", value_type: "boolean" },
  { flag: "--id", value_name: "item-id" },
  { flag: "--author", aliases: ["--assignee"] },
  { flag: "--message" },
  { flag: "--force" },
  { flag: "--if-available" },
  { flag: "--takeover-stale" },
  { flag: "--next" },
  { flag: "--type" },
  { flag: "--tag" },
  { flag: "--priority" },
  { flag: "--assignee-filter" },
  { flag: "--parent" },
  { flag: "--sprint" },
  { flag: "--release" },
  { flag: "--max-attempts" },
  { flag: "--include-decisions" },
  { flag: "--include-gates" },
  { flag: "--include-containers" },
  { flag: "--token-budget", aliases: ["--token_budget"] },
  { flag: "--explain-ranking", aliases: ["--explain_ranking"] },
];

/** Public contract for restore flag contracts, shared by SDK and presentation-layer consumers. */
export const RESTORE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
];

/** Public contract for delete flag contracts, shared by SDK and presentation-layer consumers. */
export const DELETE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--dry-run" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
];

/** Public contract for release flag contracts, shared by SDK and presentation-layer consumers. */
export const RELEASE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--pause", value_type: "boolean" },
  { flag: "--handoff", value_name: "status" },
  { flag: "--id", value_name: "item-id" },
  { flag: "--author", aliases: ["--assignee"] },
  { flag: "--message" },
  { flag: "--force" },
];

/** Public contract for start task flag contracts, shared by SDK and presentation-layer consumers. */
export const START_TASK_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--author", aliases: ["--assignee"] },
  { flag: "--message" },
  { flag: "--force" },
  { flag: "--takeover-stale" },
];

/** Public contract for pause task flag contracts, shared by SDK and presentation-layer consumers. */
export const PAUSE_TASK_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--author", aliases: ["--assignee"] },
  { flag: "--message" },
  { flag: "--force" },
];

/** Public contract for close task flag contracts, shared by SDK and presentation-layer consumers. */
export const CLOSE_TASK_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--author", aliases: ["--assignee"] },
  { flag: "--message" },
  { flag: "--validate-close", value_name: "off|warn|strict" },
  { flag: "--force" },
];

/** Shared create-passthrough flags for every scheduling shortcut (GH-217). */
const SCHEDULING_SHORTCUT_COMMON_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--parent" },
  { flag: "--allow-missing-parent" },
  { flag: "--tags" },
  { flag: "--priority" },
  { flag: "--body" },
  { flag: "--description" },
  { flag: "--author" },
  { flag: "--message" },
];

/** Public contract for meet flag contracts, shared by SDK and presentation-layer consumers. */
export const MEET_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--start" },
  { flag: "--duration" },
  { flag: "--end" },
  { flag: "--location" },
  { flag: "--timezone" },
  { flag: "--all-day" },
  ...SCHEDULING_SHORTCUT_COMMON_FLAG_CONTRACTS,
];

/** Public contract for event flag contracts, shared by SDK and presentation-layer consumers. */
export const EVENT_FLAG_CONTRACTS: CliFlagContract[] = MEET_FLAG_CONTRACTS;

/** Public contract for remind flag contracts, shared by SDK and presentation-layer consumers. */
export const REMIND_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--at" },
  { flag: "--text" },
  ...SCHEDULING_SHORTCUT_COMMON_FLAG_CONTRACTS,
];

/** Public contract for test flag contracts, shared by SDK and presentation-layer consumers. */
export const TEST_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--list" },
  { flag: "--id", value_name: "item-id" },
  { flag: "--add" },
  { flag: "--add-json" },
  { flag: "--remove" },
  { flag: "--remove-index", repeatable: true },
  { flag: "--update" },
  { flag: "--update-index" },
  { flag: "--set-json" },
  { flag: "--run" },
  { flag: "--match" },
  { flag: "--only-index" },
  { flag: "--only-last" },
  { flag: "--full-history" },
  { flag: "--background" },
  { flag: "--timeout" },
  { flag: "--progress" },
  { flag: "--env-set" },
  { flag: "--env-clear" },
  { flag: "--shared-host-safe" },
  { flag: "--pm-context" },
  { flag: "--override-linked-pm-context" },
  { flag: "--workspace-context" },
  { flag: "--override-linked-workspace-context" },
  { flag: "--allow-untrusted-linked-tests" },
  { flag: "--acknowledge-linked-tests" },
  { flag: "--fail-on-context-mismatch" },
  { flag: "--fail-on-skipped" },
  { flag: "--fail-on-empty-test-run" },
  { flag: "--require-assertions-for-pm" },
  { flag: "--check-context" },
  { flag: "--full-output" },
  { flag: "--auto-pm-context" },
  { flag: "--measure", list: true, description: "Record numeric measurement evidence; requires --run and an executed linked command." },
  { flag: "--metric-below" },
  { flag: "--metric-diff" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
];

/** Public contract for test all flag contracts, shared by SDK and presentation-layer consumers. */
export const TEST_ALL_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--status" },
  { flag: "--limit" },
  { flag: "--offset" },
  { flag: "--background" },
  { flag: "--timeout" },
  { flag: "--progress" },
  { flag: "--env-set" },
  { flag: "--env-clear" },
  { flag: "--shared-host-safe" },
  { flag: "--pm-context" },
  { flag: "--override-linked-pm-context" },
  { flag: "--workspace-context" },
  { flag: "--override-linked-workspace-context" },
  { flag: "--allow-untrusted-linked-tests" },
  { flag: "--fail-on-context-mismatch" },
  { flag: "--fail-on-skipped" },
  { flag: "--fail-on-empty-test-run" },
  { flag: "--require-assertions-for-pm" },
  { flag: "--check-context" },
  { flag: "--full-output" },
  { flag: "--auto-pm-context" },
];

/** Public contract for telemetry flag contracts, shared by SDK and presentation-layer consumers. */
export const TELEMETRY_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--limit" },
];

/** Public contract for test runs flag contracts, shared by SDK and presentation-layer consumers. */
export const TEST_RUNS_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--status" },
  { flag: "--limit" },
  { flag: "--stream" },
  { flag: "--tail" },
  { flag: "--force" },
  { flag: "--author" },
];

/** Public contract for gc flag contracts, shared by SDK and presentation-layer consumers. */
export const GC_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--dry-run" },
  { flag: "--scope" },
];

/** Public contract for stats flag contracts, shared by SDK and presentation-layer consumers. */
export const STATS_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--include-empty" },
  { flag: "--storage" },
  { flag: "--metadata-coverage" },
  { flag: "--field-utilization" },
  { flag: "--by-assignee" },
  { flag: "--by-tag" },
  { flag: "--by-priority" },
  { flag: "--tag-prefix" },
  { flag: "--analytics" },
];

/** Public contract for duplicate-cluster discovery flags. */
export const DUPLICATES_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--exhaustive", value_type: "boolean" },
  { flag: "--status", repeatable: true, list: true },
  { flag: "--since" },
  { flag: "--threshold" },
  { flag: "--limit" },
];

/** Public contract for health flag contracts, shared by SDK and presentation-layer consumers. */
export const HEALTH_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--strict-directories" },
  { flag: "--require-merge-drivers" },
  { flag: "--strict-exit" },
  { flag: "--fail-on-warn" },
  { flag: "--check-only" },
  { flag: "--check-telemetry" },
  { flag: "--no-refresh" },
  { flag: "--refresh-vectors" },
  { flag: "--verbose-stale-items" },
  { flag: "--verbose-author-events" },
  { flag: "--brief" },
  { flag: "--summary" },
  { flag: "--skip-vectors" },
  { flag: "--skip-integrity" },
  { flag: "--skip-drift" },
  { flag: "--full" },
];

/** Public contract for validate flag contracts, shared by SDK and presentation-layer consumers. */
export const VALIDATE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--check-completeness", value_type: "boolean" },
  { flag: "--check-metadata" },
  { flag: "--metadata-profile" },
  { flag: "--check-resolution" },
  { flag: "--check-lifecycle" },
  { flag: "--check-stale-blockers" },
  { flag: "--dependency-cycle-severity" },
  { flag: "--parent-cycle-severity" },
  { flag: "--check-files" },
  { flag: "--scan-mode" },
  { flag: "--include-pm-internals" },
  { flag: "--verbose-file-lists" },
  { flag: "--verbose-diagnostics" },
  { flag: "--all-affected-ids" },
  { flag: "--strict-exit" },
  { flag: "--fail-on-warn" },
  { flag: "--fix-hints" },
  { flag: "--auto-fix" },
  { flag: "--dry-run" },
  // NOT list:true — repeatable via Commander's collector; the bootstrap
  // coalescer must not comma-join occurrences (values may also be
  // comma-separated lists which the resolver splits itself).
  { flag: "--fix-scope" },
  { flag: "--prune-missing" },
  { flag: "--check-history-drift" },
  { flag: "--check-command-references" },
  { flag: "--check-storage-integrity" },
  { flag: "--counts" },
  { flag: "--full" },
];

/** Public assurance registry and gate-evaluation flag contracts. */
export const ASSURANCE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--definition", value_name: "json" },
  { flag: "--trigger", value_name: "value" },
  { flag: "--tree", value_name: "value" },
  { flag: "--gate", value_name: "id" },
  { flag: "--limit", value_name: "number" },
  { flag: "--dry-run" },
  { flag: "--author", value_name: "value" },
  { flag: "--message", value_name: "value" },
  { flag: "--owner", value_name: "item-id" },
  { flag: "--apply", value_type: "boolean" },
  { flag: "--enforcement", value_name: "level" },
];

const ITEM_OWNERSHIP_AND_ISSUE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--assignee" },
  { flag: "--parent" },
  { flag: "--allow-missing-parent" },
  { flag: "--allow-unresolved-deps" },
  { flag: "--reviewer" },
  { flag: "--risk" },
  { flag: "--confidence" },
  { flag: "--sprint" },
  { flag: "--release" },
  { flag: "--blocked-by" },
  { flag: "--blocked-reason" },
  { flag: "--unblock-note" },
  { flag: "--reporter" },
  { flag: "--severity" },
  { flag: "--environment" },
  { flag: "--repro-steps" },
  { flag: "--resolution" },
  { flag: "--expected-result" },
  { flag: "--actual-result" },
  { flag: "--affected-version" },
  { flag: "--fixed-version" },
];

const ITEM_PORTFOLIO_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--component" },
  { flag: "--regression" },
  { flag: "--customer-impact" },
  { flag: "--customer_impact" },
  { flag: "--definition-of-ready" },
  { flag: "--definition_of_ready" },
  { flag: "--order" },
  { flag: "--rank" },
  { flag: "--goal" },
  { flag: "--objective" },
  { flag: "--value" },
  { flag: "--impact" },
  { flag: "--outcome" },
  { flag: "--why-now" },
  { flag: "--why_now" },
];

const ITEM_CONTENT_METADATA_FLAG_CONTRACTS: CliFlagContract[] = [
  { short: "-p", flag: "--priority" },
  { flag: "--type" },
  { flag: "--tags", aliases: ["--tag"], list: true },
  { flag: "--add-tags", aliases: ["--add_tags"] },
  { flag: "--remove-tags", aliases: ["--remove_tags"] },
  { flag: "--deadline" },
  { flag: "--estimate" },
  { flag: "--estimated-minutes" },
  { flag: "--estimated_minutes" },
  { flag: "--acceptance-criteria" },
  { flag: "--acceptance_criteria" },
  { flag: "--ac" },
  { flag: "--add-ac", aliases: ["--add_ac"] },
  { flag: "--remove-ac", aliases: ["--remove_ac"] },
];

/** Creates flag contracts using the validated operation inputs. */
export const CREATE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--inherit-focus", value_type: "boolean", default: true },
  { flag: "--no-inherit-focus", value_type: "boolean" },
  { flag: "--stdin-json" },
  { short: "-t", flag: "--title" },
  { flag: "--id" },
  { short: "-d", flag: "--description" },
  { flag: "--type" },
  { flag: "--template" },
  { flag: "--create-mode" },
  { flag: "--create_mode" },
  // GH-1713: Commander's repeatable collector gathers --defer; values may also be comma lists.
  { flag: "--defer", repeatable: true },
  { flag: "--defer-reason", aliases: ["--defer_reason"] },
  { flag: "--schedule-preset" },
  { flag: "--schedule_preset" },
  { short: "-s", flag: "--status" },
  { flag: "--close-reason" },
  { flag: "--close_reason" },
  { flag: "--completed-at" },
  { flag: "--completed_at" },
  { short: "-p", flag: "--priority" },
  { flag: "--tags", aliases: ["--tag"], list: true },
  // NOT list:true — these use Commander's repeatable collector. Marking them
  // list:true would make the bootstrap coalescer comma-join repeated
  // occurrences (`--add-tags '["a","b"]' --add-tags c` -> `["a","b"],c`),
  // corrupting the JSON-array value form before parseTags sees it.
  { flag: "--add-tags", aliases: ["--add_tags"] },
  { short: "-b", flag: "--body", value_name: "value" },
  { flag: "--body-file" },
  { flag: "--deadline" },
  { flag: "--estimate" },
  { flag: "--estimated-minutes" },
  { flag: "--estimated_minutes" },
  { flag: "--acceptance-criteria" },
  { flag: "--acceptance_criteria" },
  { flag: "--ac" },
  { flag: "--author" },
  { flag: "--message" },
  ...ITEM_OWNERSHIP_AND_ISSUE_FLAG_CONTRACTS,
  ...ITEM_PORTFOLIO_FLAG_CONTRACTS,
  { flag: "--blocked_by" },
  { flag: "--blocked_reason" },
  { flag: "--unblock_note" },
  { flag: "--repro_steps" },
  { flag: "--expected_result" },
  { flag: "--actual_result" },
  { flag: "--expected" },
  { flag: "--actual" },
  { flag: "--affected_version" },
  { flag: "--fixed_version" },
  { flag: "--dep" },
  { flag: "--type-option" },
  { flag: "--type_option" },
  { flag: "--field" },
  { flag: "--reminder" },
  { flag: "--event" },
  { flag: "--comment" },
  { flag: "--note" },
  { flag: "--learning" },
  { flag: "--file", aliases: ["--linked-file"] },
  { flag: "--test", aliases: ["--linked-test"] },
  { flag: "--doc" },
  { flag: "--unset", repeatable: true },
  { flag: "--clear-deps" },
  { flag: "--clear-comments" },
  { flag: "--clear-notes" },
  { flag: "--clear-learnings" },
  { flag: "--clear-files" },
  { flag: "--clear-tests" },
  { flag: "--clear-docs" },
  { flag: "--clear-reminders" },
  { flag: "--clear-events" },
  { flag: "--clear-type-options" },
  { flag: "--allow-duplicate", value_type: "boolean" },
];

/** Atomic item-batch flags shared by contracts, help, and completions. */
export const ITEM_MUTATE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--transaction-id", value_name: "value" },
  { flag: "--stdin-json" },
  { flag: "--from", value_name: "path" },
  { flag: "--upsert-key", value_name: "field" },
  { flag: "--dry-run" },
  { flag: "--create-compensation", value_name: "mode" },
  { flag: "--create-conflict", value_name: "mode" },
  { flag: "--lock-ttl-seconds", value_name: "n" },
  { flag: "--lock-wait-ms", value_name: "n" },
  { flag: "--author", value_name: "value" },
];

/** Atomic item-completion flags shared by contracts, help, and completions. */
export const ITEM_COMPLETE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--transaction-id", value_name: "value", required: true },
  { flag: "--reason", value_name: "value" },
  { flag: "--file", value_name: "value", repeatable: true },
  { flag: "--doc", value_name: "value", repeatable: true },
  { flag: "--test", value_name: "value", repeatable: true },
  { flag: "--comment", value_name: "value", repeatable: true },
  { flag: "--note", value_name: "value", repeatable: true },
  { flag: "--learning", value_name: "value", repeatable: true },
  { flag: "--resolution", value_name: "value" },
  { flag: "--expected-result", value_name: "value" },
  { flag: "--actual-result", value_name: "value" },
  { flag: "--completed-at", value_name: "value" },
  { flag: "--validate-close", value_name: "off|warn|strict" },
  { flag: "--lock-ttl-seconds", value_name: "n" },
  { flag: "--lock-wait-ms", value_name: "n" },
  { flag: "--dry-run" },
  { flag: "--force" },
  { flag: "--author", value_name: "value" },
];

/** Recurrence transition flags shared by CLI, SDK, MCP, help, and completion. */
export const ITEM_REOPEN_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--status", value_name: "open|in_progress" },
  { flag: "--expected-result", value_name: "value", aliases: ["--expected"] },
  { flag: "--message", value_name: "value" },
  { flag: "--force" },
  { flag: "--author", value_name: "value" },
];

/** Public contract for copy flag contracts, shared by SDK and presentation-layer consumers. */
export const COPY_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--title", value_name: "value" },
  { flag: "--author", value_name: "value" },
  { flag: "--message", value_name: "value" },
  { flag: "--allow-duplicate", value_type: "boolean" },
];

/** Public contract for focus flag contracts, shared by SDK and presentation-layer consumers. */
export const FOCUS_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--clear" },
];

/** Public contract for update flag contracts, shared by SDK and presentation-layer consumers. */
export const UPDATE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--stdin-json" },
  { short: "-t", flag: "--title" },
  { short: "-d", flag: "--description" },
  { short: "-b", flag: "--body" },
  { flag: "--body-file" },
  { short: "-s", flag: "--status" },
  { flag: "--close-reason" },
  { flag: "--close_reason" },
  { flag: "--completed-at" },
  // NOT list:true — Commander's repeatable collector accumulates these, so
  // bootstrap coalescing must not comma-join repeated occurrences (it would
  // corrupt JSON-array values like `--add-tags '["a","b"]' --add-tags c`).
  ...ITEM_CONTENT_METADATA_FLAG_CONTRACTS,
  ...ITEM_OWNERSHIP_AND_ISSUE_FLAG_CONTRACTS,
  { flag: "--fixed_version" },
  ...ITEM_PORTFOLIO_FLAG_CONTRACTS,
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--blocked_by" },
  { flag: "--blocked_reason" },
  { flag: "--unblock_note" },
  { flag: "--repro_steps" },
  { flag: "--expected_result" },
  { flag: "--actual_result" },
  { flag: "--expected" },
  { flag: "--actual" },
  { flag: "--affected_version" },
  { flag: "--dep" },
  { flag: "--dep-remove" },
  { flag: "--dep_remove" },
  { flag: "--replace-deps" },
  { flag: "--replace-tests" },
  { flag: "--replace-files" },
  { flag: "--replace-docs" },
  { flag: "--comment" },
  { flag: "--note" },
  { flag: "--learning" },
  { flag: "--file", aliases: ["--linked-file"] },
  { flag: "--test", aliases: ["--linked-test"] },
  { flag: "--doc" },
  { flag: "--reminder" },
  { flag: "--event" },
  { flag: "--type-option" },
  { flag: "--type_option" },
  { flag: "--field" },
  { flag: "--unset", repeatable: true },
  { flag: "--clear-deps" },
  { flag: "--clear-comments" },
  { flag: "--clear-notes" },
  { flag: "--clear-learnings" },
  { flag: "--clear-files" },
  { flag: "--clear-tests" },
  { flag: "--clear-docs" },
  { flag: "--clear-reminders" },
  { flag: "--clear-events" },
  { flag: "--clear-type-options" },
  { flag: "--force" },
];

/** Public contract for update many flag contracts, shared by SDK and presentation-layer consumers. */
export const UPDATE_MANY_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--status", short: "-s" },
  { flag: "--assignee" },
  { flag: "--parent" },
  { flag: "--blocked-by", aliases: ["--blocked_by"] },
  { flag: "--blocked-reason", aliases: ["--blocked_reason"] },
  { flag: "--unblock-note", aliases: ["--unblock_note"] },
  { flag: "--filter-status", list: true },
  { flag: "--filter-type", list: true },
  { flag: "--filter-tag", list: true },
  { flag: "--filter-priority", list: true },
  { flag: "--filter-deadline-before" },
  { flag: "--filter-deadline-after" },
  { flag: "--filter-updated-after" },
  { flag: "--filter-updated-before" },
  { flag: "--filter-created-after" },
  { flag: "--filter-created-before" },
  { flag: "--filter-assignee", list: true },
  { flag: "--filter-assignee-filter" },
  { flag: "--filter-assignee_filter" },
  { flag: "--filter-parent" },
  { flag: "--filter-sprint", list: true },
  { flag: "--filter-release", list: true },
  { flag: "--filter-ac-missing" },
  {
    flag: "--filter-estimates-missing",
    aliases: ["--filter-estimate-missing"],
  },
  { flag: "--filter-resolution-missing" },
  { flag: "--filter-metadata-missing" },
  ...MANY_GOVERNANCE_AND_CONTENT_FILTER_FLAG_CONTRACTS,
  { flag: "--dry-run" },
  { flag: "--rollback" },
  { flag: "--no-checkpoint" },
  { short: "-t", flag: "--title" },
  { short: "-d", flag: "--description" },
  { short: "-b", flag: "--body" },
  // NOT list:true — Commander's repeatable collector accumulates these, so
  // bootstrap coalescing must not comma-join repeated occurrences (it would
  // corrupt JSON-array values like `--add-tags '["a","b"]' --add-tags c`).
  ...ITEM_CONTENT_METADATA_FLAG_CONTRACTS,
  { flag: "--definition-of-ready" },
  { flag: "--definition_of_ready" },
  { flag: "--order" },
  { flag: "--rank" },
  { flag: "--goal" },
  { flag: "--objective" },
  { flag: "--value" },
  { flag: "--impact" },
  { flag: "--outcome" },
  { flag: "--why-now" },
  { flag: "--why_now" },
  { flag: "--reviewer" },
  { flag: "--risk" },
  { flag: "--confidence" },
  { flag: "--sprint" },
  { flag: "--release" },
  { flag: "--reporter" },
  { flag: "--severity" },
  { flag: "--environment" },
  { flag: "--repro-steps" },
  { flag: "--repro_steps" },
  { flag: "--resolution" },
  { flag: "--expected-result" },
  { flag: "--expected_result" },
  { flag: "--expected" },
  { flag: "--actual-result" },
  { flag: "--actual_result" },
  { flag: "--actual" },
  { flag: "--affected-version" },
  { flag: "--affected_version" },
  { flag: "--fixed-version" },
  { flag: "--fixed_version" },
  { flag: "--component" },
  { flag: "--regression" },
  { flag: "--customer-impact" },
  { flag: "--customer_impact" },
  { flag: "--allow-unresolved-deps" },
  { flag: "--dep" },
  { flag: "--dep-remove" },
  { flag: "--dep_remove" },
  { flag: "--replace-deps" },
  { flag: "--replace-tests" },
  { flag: "--replace-files" },
  { flag: "--replace-docs" },
  { flag: "--comment" },
  { flag: "--note" },
  { flag: "--learning" },
  { flag: "--file" },
  { flag: "--test" },
  { flag: "--doc" },
  { flag: "--reminder" },
  { flag: "--event" },
  { flag: "--type-option" },
  { flag: "--type_option" },
  { flag: "--unset", repeatable: true },
  { flag: "--clear-deps" },
  { flag: "--clear-comments" },
  { flag: "--clear-notes" },
  { flag: "--clear-learnings" },
  { flag: "--clear-files" },
  { flag: "--clear-tests" },
  { flag: "--clear-docs" },
  { flag: "--clear-reminders" },
  { flag: "--clear-events" },
  { flag: "--clear-type-options" },
  { flag: "--author" },
  { flag: "--message" },
  { flag: "--force" },
];

/** Public contract for calendar flag contracts, shared by SDK and presentation-layer consumers. */
export const CALENDAR_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--view" },
  { flag: "--date" },
  { flag: "--from" },
  { flag: "--to" },
  { flag: "--past" },
  { flag: "--full-period" },
  { flag: "--full_period" },
  { flag: "--type" },
  { flag: "--tag" },
  { flag: "--priority" },
  { flag: "--status" },
  { flag: "--assignee" },
  { flag: "--assignee-filter" },
  { flag: "--assignee_filter" },
  { flag: "--sprint" },
  { flag: "--release" },
  { flag: "--include" },
  { flag: "--recurrence-lookahead-days" },
  { flag: "--recurrence-lookback-days" },
  { flag: "--occurrence-limit" },
  { flag: "--limit" },
  { flag: "--after", cursor_semantics: "presentation" },
  { flag: "--format" },
];

/** Public contract for activity flag contracts, shared by SDK and presentation-layer consumers. */
export const ACTIVITY_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id" },
  { flag: "--op" },
  { flag: "--author" },
  { flag: "--from" },
  { flag: "--to" },
  { flag: "--limit" },
  { flag: "--after", cursor_semantics: "presentation" },
  { flag: "--unbounded" },
  { flag: "--compact" },
  { flag: "--raw" },
  { flag: "--full" },
  { flag: "--provenance" },
  { flag: "--provenance-summary" },
  { flag: "--harness", repeatable: true },
  { flag: "--agent-instance", repeatable: true },
  { flag: "--provenance-filter", repeatable: true },
  { flag: "--stream" },
];

/** Public contract for mutation event stream flags shared by SDK and CLI consumers. */
export const EVENTS_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--verify" },
  { flag: "--since" },
  { flag: "--type", repeatable: true },
  { flag: "--author", repeatable: true },
  { flag: "--item", repeatable: true },
  { flag: "--limit", value_type: "number" },
  { flag: "--cursor-mode", value_name: "batch|row" },
  { flag: "--full" },
  { flag: "--provenance" },
  { flag: "--provenance-summary" },
  { flag: "--harness", repeatable: true },
  { flag: "--agent-instance", repeatable: true },
  { flag: "--provenance-filter", repeatable: true },
  { flag: "--follow" },
  { flag: "--interval-ms", value_type: "number" },
];

/** Public contract for context flag contracts, shared by SDK and presentation-layer consumers. */
export const CONTEXT_FLAG_CONTRACTS: CliFlagContract[] = withCursorSemantics(
  [
    { flag: "--for", value_name: "intent" },
    { flag: "--date" },
    { flag: "--from" },
    { flag: "--to" },
    { flag: "--past" },
    { flag: "--type" },
    { flag: "--tag" },
    { flag: "--priority" },
    { flag: "--assignee" },
    { flag: "--assignee-filter" },
    { flag: "--assignee_filter" },
    { flag: "--sprint" },
    { flag: "--release" },
    { flag: "--parent" },
    { flag: "--limit", aliases: ["--max-items"] },
    { flag: "--after" },
    { flag: "--format" },
    { flag: "--depth", values: CONTEXT_DEPTH_VALUES },
    { flag: "--fields", list: true },
    { flag: "--section" },
    { flag: "--activity-limit" },
    { flag: "--stale-threshold" },
    { flag: "--explain-ranking" },
    { flag: "--explain_ranking" },
    { flag: "--token-budget", aliases: ["--token_budget"] },
    { flag: "--no-extension-health" },
    { flag: "--no-tags" },
  ],
  new Set([
    "--limit",
    "--after",
    "--format",
    "--fields",
    "--section",
    "--activity-limit",
    "--stale-threshold",
    "--explain-ranking",
    "--explain_ranking",
    "--no-extension-health",
    "--no-tags",
  ]),
);

/** Public contract for get flag contracts, shared by SDK and presentation-layer consumers. */
export const GET_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--for", value_name: "intent" },
  { flag: "--token-budget", aliases: ["--token_budget"] },
  { flag: "--depth", values: GET_DEPTH_INPUT_VALUES },
  { flag: "--full", value_type: "boolean" },
  { flag: "--fields", list: true },
  { flag: "--at" },
  { flag: "--tree" },
  { flag: "--tree-depth" },
  { flag: "--tree_depth" },
  { flag: "--format" },
];

/** Public contract for guide flag contracts, shared by SDK and presentation-layer consumers. */
export const GUIDE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--list" },
  { flag: "--format" },
  { flag: "--depth" },
];

/** Public contract for deps flag contracts, shared by SDK and presentation-layer consumers. */
export const DEPS_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--id", value_name: "item-id" },
  { flag: "--format" },
  { flag: "--max-depth" },
  { flag: "--collapse" },
  { flag: "--summary" },
  { flag: "--full" },
  { flag: "--node-limit" },
  { flag: "--edge-limit" },
  { flag: "--token-budget" },
  { flag: "--cursor" },
  { flag: "--direction" },
  { flag: "--kind", list: true },
];

/** Public contract for graph flag contracts, shared by SDK and presentation-layer consumers. */
export const GRAPH_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--kind", list: true },
  { flag: "--max-depth", description: `Maximum traversal depth; paths default to ${GRAPH_QUERY_DEFAULTS.path_depth}.` },
  { flag: "--limit", description: `Maximum rows per collection; default ${GRAPH_QUERY_DEFAULTS.rows}. Use --full to remove the row cap.` },
  { flag: "--after" },
  { flag: "--direction" },
  { flag: "--max-paths", description: `Maximum enumerated paths; default ${GRAPH_QUERY_DEFAULTS.paths}.` },
  { flag: "--sample", description: `Maximum evidence examples per audit finding; default ${GRAPH_QUERY_DEFAULTS.samples}.` },
  { flag: "--exempt-isolate", list: true },
  { flag: "--exempt-isolate-type", list: true },
  { flag: "--save-baseline" },
  { flag: "--rebuild" },
  { flag: "--clear" },
  { flag: "--summary" },
  { flag: "--full" },
];

/** Public contract for eval flag contracts, shared by SDK and presentation-layer consumers. */
export const EVAL_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--mode" },
  { flag: "--k" },
  { flag: "--fail-under" },
  { flag: "--queries" },
  { flag: "--format" },
];

/** Public contract for guarded portable workspace snapshot command paths. */
export const WORKSPACE_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--dry-run" },
  { flag: "--force" },
  { flag: "--author" },
  { flag: "--message" },
];

/** Flagless bounded workspace position read. */
export const WORKSPACE_POSITION_FLAG_CONTRACTS: CliFlagContract[] = [];

/** Public contract for next flag contracts, shared by SDK and presentation-layer consumers. */
export const NEXT_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--include-decisions" },
  { flag: "--include-gates" },
  { flag: "--include-containers" },
  { flag: "--for", value_name: "intent" },
  { flag: "--type" },
  { flag: "--tag" },
  { flag: "--priority" },
  { flag: "--assignee" },
  { flag: "--assignee-filter" },
  { flag: "--assignee_filter" },
  { flag: "--sprint" },
  { flag: "--release" },
  { flag: "--parent" },
  { flag: "--limit" },
  { flag: "--blocked-limit" },
  { flag: "--blocked_limit" },
  { flag: "--ready-only" },
  { flag: "--ready_only" },
  { flag: "--format" },
  { flag: "--explain-ranking" },
  { flag: "--explain_ranking" },
  { flag: "--token-budget", aliases: ["--token_budget"] },
];

/** Public contract for search flag contracts, shared by SDK and presentation-layer consumers. */
export const SEARCH_FLAG_CONTRACTS: CliFlagContract[] = withCursorSemantics(
  [
    { flag: "--for", value_name: "intent" },
    { flag: "--token-budget", aliases: ["--token_budget"] },
    { flag: "--mode" },
    { flag: "--semantic" },
    { flag: "--hybrid" },
    { flag: "--match-mode" },
    { flag: "--min-score" },
    { flag: "--count" },
    { flag: "--semantic-weight" },
    { flag: "--include-linked" },
    { flag: "--title-exact" },
    { flag: "--phrase-exact" },
    { flag: "--highlight" },
    { flag: "--compact" },
    { flag: "--full" },
    { flag: "--fields", list: true },
    { flag: "--format" },
    { flag: "--limit" },
    { flag: "--after" },
    { flag: "--status", list: true },
    { flag: "--type", list: true },
    { flag: "--tag", aliases: ["--tags"], list: true },
    { flag: "--priority", list: true },
    { flag: "--deadline-before" },
    { flag: "--deadline-after" },
    { flag: "--updated-after" },
    { flag: "--updated-before" },
    { flag: "--created-after" },
    { flag: "--created-before" },
    { flag: "--assignee", list: true },
    { flag: "--sprint", list: true },
    { flag: "--release", list: true },
    { flag: "--parent" },
    ...GOVERNANCE_AND_CONTENT_FILTER_FLAG_CONTRACTS,
  ],
  new Set([
    "--highlight",
    "--compact",
    "--full",
    "--fields",
    "--format",
    "--limit",
    "--token-budget",
    "--after",
  ]),
);

/** Public contract for contracts flag contracts, shared by SDK and presentation-layer consumers. */
export const CONTRACTS_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--action" },
  { flag: "--command" },
  { flag: "--summary" },
  { flag: "--schema-only" },
  { flag: "--flags-only" },
  { flag: "--availability-only" },
  { flag: "--runtime-only" },
  { flag: "--active-only" },
  { flag: "--full" },
];

/** Public contract for completion flag contracts, shared by SDK and presentation-layer consumers. */
export const COMPLETION_FLAG_CONTRACTS: CliFlagContract[] = [
  { flag: "--eager-tags" },
];

/** Deduplicates flag contracts by their `flag`/`short`/`aliases` identity, preserving first-seen order. Used when merging the shared subcommand-global flags into a command's own contracts so a flag declared by both surfaces is registered only once. */
export function toUniqueFlagContracts(
  contracts: CliFlagContract[],
): CliFlagContract[] {
  const seen = new Set<string>();
  const unique: CliFlagContract[] = [];
  for (const contract of contracts) {
    const aliasKey = (contract.aliases ?? []).join(",");
    const key = `${contract.flag}|${contract.short ?? ""}|${aliasKey}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(contract);
  }
  return unique;
}

/** Merge inherited controls and eligible core encoding aliases while preserving declared domain formats. */
function withSubcommandGlobalFlags(
  contracts: CliFlagContract[],
  allowOutputFormatAlias = false,
): CliFlagContract[] {
  const byCanonicalFlag = new Map<string, CliFlagContract>();
  for (const contract of [...SUBCOMMAND_GLOBAL_FLAG_CONTRACTS, ...contracts]) {
    const canonicalFlag = normalizeFlagAliasKey(contract.flag);
    const prior = byCanonicalFlag.get(canonicalFlag);
    const { aliases: declaredAliases, ...contractWithoutAliases } = contract;
    const aliases = normalizeUniqueStringList([
      ...(declaredAliases ?? []),
      ...(contract.flag === canonicalFlag ? [] : [contract.flag]),
    ]).filter((alias) => alias !== canonicalFlag);
    const normalizedContract: CliFlagContract = {
      ...contractWithoutAliases,
      flag: canonicalFlag,
      ...(aliases.length > 0 ? { aliases } : {}),
    };
    const mergedAliases = normalizeUniqueStringList([
      ...(prior?.aliases ?? []),
      ...(normalizedContract.aliases ?? []),
    ]);
    byCanonicalFlag.set(
      canonicalFlag,
      prior === undefined
        ? normalizedContract
        : {
            ...prior,
            ...normalizedContract,
            ...(mergedAliases.length > 0 ? { aliases: mergedAliases } : {}),
          },
    );
  }
  // Core commands without a domain-specific format accept the compatibility
  // spelling through bootstrap normalization. Extensions keep their own flags.
  if (allowOutputFormatAlias && contracts.length > 0 && !byCanonicalFlag.has("--format")) {
    const encoding = byCanonicalFlag.get("--output-format")!;
    byCanonicalFlag.set("--output-format", {
      ...encoding,
      aliases: [...(encoding.aliases ?? []), "--format"],
    });
  }
  return withFlagAliasMetadata([...byCanonicalFlag.values()]);
}

const FIXED_STATUS_LIST_COMMAND_ALIASES = [
  "list-draft",
  "list-open",
  "list-in-progress",
  "list-blocked",
  "list-closed",
  "list-canceled",
];
const FIXED_STATUS_LIST_FLAG_CONTRACTS = LIST_FILTER_FLAG_CONTRACTS.filter(
  (contract) => contract.flag !== "--status" && contract.flag !== "--all",
);

function indexCliFlagContracts(
  contracts: readonly CliFlagContract[],
): Map<string, CliFlagContract[]> {
  const index = new Map<string, CliFlagContract[]>();
  for (const contract of contracts) {
    for (const spelling of [contract.flag, ...(contract.aliases ?? [])]) {
      const matches = index.get(spelling) ?? [];
      matches.push(contract);
      index.set(spelling, matches);
    }
  }
  return index;
}

const PLAN_FLAG_CONTRACT_INDEX = indexCliFlagContracts(PLAN_FLAG_CONTRACTS);
const ASSURANCE_FLAG_CONTRACT_INDEX = indexCliFlagContracts(
  ASSURANCE_FLAG_CONTRACTS,
);
const POSITIONAL_ACTION_FLAG_INDEX_BY_PARENT = new Map([
  ["assurance", ASSURANCE_FLAG_CONTRACT_INDEX],
  ["plan", PLAN_FLAG_CONTRACT_INDEX],
  ["workspace", indexCliFlagContracts(WORKSPACE_POSITION_FLAG_CONTRACTS)],
  ["workspace snapshot", indexCliFlagContracts(WORKSPACE_FLAG_CONTRACTS)],
]);

/** Resolve every positional action's accepted flags against one parent contract. */
export function resolvePmPositionalActionFlagContracts(
  actions: readonly PmPositionalActionContract[] = PM_POSITIONAL_ACTION_CONTRACTS,
): Array<readonly [string, CliFlagContract[]]> {
  return actions.map(({ command, parent, accepted_flags: acceptedFlags }) => {
    const parentFlagIndex = POSITIONAL_ACTION_FLAG_INDEX_BY_PARENT.get(parent);
    if (!parentFlagIndex) {
      throw new Error(
        `Positional action ${command} has no flag-contract index for ${parent}.`,
      );
    }
    const selected = acceptedFlags.map((acceptedFlag) => {
      const matches = parentFlagIndex.get(acceptedFlag) ?? [];
      if (matches.length !== 1) {
        throw new Error(
          `Positional action ${command} accepted flag ${acceptedFlag} does not resolve to exactly one ${parent} flag contract.`,
        );
      }
      return matches[0]!;
    });
    return [command, selected] as const;
  });
}

/** Validated positional action flag entries shared by registration and contracts. */
export const PM_POSITIONAL_ACTION_FLAG_CONTRACTS =
  resolvePmPositionalActionFlagContracts();

// Single-token command (plus the `list`/`cal`/`ctx`/`templates` aliases) → its
// dedicated flag-contract table. Lookups fall back to the subcommand-global set,
// so tokens absent here (`reindex`, `help`, or any unknown command) degrade to
// globals exactly as the prior `switch` `default` arm did. A `Map` (rather than a
// plain object) keeps an untrusted command token from ever resolving an inherited
// member such as `constructor` or `toString`.
const SUBCOMMAND_FLAG_CONTRACTS_BY_COMMAND = new Map<string, CliFlagContract[]>(
  [
    ["list", LIST_FILTER_FLAG_CONTRACTS],
    ["list-all", LIST_FILTER_FLAG_CONTRACTS],
    ...FIXED_STATUS_LIST_COMMAND_ALIASES.map(
      (command): [string, CliFlagContract[]] => [
        command,
        FIXED_STATUS_LIST_FLAG_CONTRACTS,
      ],
    ),
    ["templates", CREATE_FLAG_CONTRACTS],
    ["cal", CALENDAR_FLAG_CONTRACTS],
    ["ctx", CONTEXT_FLAG_CONTRACTS],
    ["test-runs-worker", []],
    ["init", INIT_FLAG_CONTRACTS],
    ["config", CONFIG_FLAG_CONTRACTS],
    ["extension", EXTENSION_FLAG_CONTRACTS],
    // `--declarative` is package-only (see PACKAGE_FLAG_CONTRACTS).
    ["package", PACKAGE_FLAG_CONTRACTS],
    ["packages", PACKAGE_FLAG_CONTRACTS],
    ["install", INSTALL_FLAG_CONTRACTS],
    ["upgrade", UPGRADE_FLAG_CONTRACTS],
    ["create", CREATE_FLAG_CONTRACTS],
    ["item", []],
    ["item mutate", ITEM_MUTATE_FLAG_CONTRACTS],
    ["item complete", ITEM_COMPLETE_FLAG_CONTRACTS],
    ["item reopen", ITEM_REOPEN_FLAG_CONTRACTS],
    ["copy", COPY_FLAG_CONTRACTS],
    ["focus", FOCUS_FLAG_CONTRACTS],
    ["aggregate", AGGREGATE_FLAG_CONTRACTS],
    ["calendar", CALENDAR_FLAG_CONTRACTS],
    ["context", CONTEXT_FLAG_CONTRACTS],
    ["get", GET_FLAG_CONTRACTS],
    ["guide", GUIDE_FLAG_CONTRACTS],
    ["search", SEARCH_FLAG_CONTRACTS],
    ["next", NEXT_FLAG_CONTRACTS],
    ["eval", EVAL_FLAG_CONTRACTS],
    ["workspace", WORKSPACE_FLAG_CONTRACTS],
    ["workspace position", WORKSPACE_POSITION_FLAG_CONTRACTS],
    ["workspace snapshot", WORKSPACE_FLAG_CONTRACTS],
    ["workspace snapshot create", WORKSPACE_FLAG_CONTRACTS],
    ["workspace snapshot list", WORKSPACE_FLAG_CONTRACTS],
    ["workspace snapshot inspect", WORKSPACE_FLAG_CONTRACTS],
    ["workspace snapshot restore", WORKSPACE_FLAG_CONTRACTS],
    ["workspace snapshot delete", WORKSPACE_FLAG_CONTRACTS],
    ["history", HISTORY_FLAG_CONTRACTS],
    ["history-redact", HISTORY_REDACT_FLAG_CONTRACTS],
    ["history-repair", HISTORY_REPAIR_FLAG_CONTRACTS],
    ["history-author-acknowledge", HISTORY_AUTHOR_ACKNOWLEDGE_FLAG_CONTRACTS],
    ["history-compact", HISTORY_COMPACT_FLAG_CONTRACTS],
    ["history-attest", HISTORY_ATTEST_FLAG_CONTRACTS],
    ["merge", MERGE_FLAG_CONTRACTS],
    ["schema", SCHEMA_FLAG_CONTRACTS],
    ["profile", PROFILE_FLAG_CONTRACTS],
    ["plan", PLAN_FLAG_CONTRACTS],
    ["activity", ACTIVITY_FLAG_CONTRACTS],
    ["events", EVENTS_FLAG_CONTRACTS],
    ["restore", RESTORE_FLAG_CONTRACTS],
    ["update", UPDATE_FLAG_CONTRACTS],
    ["update-many", UPDATE_MANY_FLAG_CONTRACTS],
    ["close", CLOSE_FLAG_CONTRACTS],
    ["close-many", CLOSE_MANY_FLAG_CONTRACTS],
    ["delete", DELETE_FLAG_CONTRACTS],
    ["append", APPEND_FLAG_CONTRACTS],
    ["comments", COMMENTS_FLAG_CONTRACTS],
    ["notes", NOTES_FLAG_CONTRACTS],
    ["learnings", LEARNINGS_FLAG_CONTRACTS],
    ["files", FILES_FLAG_CONTRACTS],
    ["files discover", FILES_DISCOVER_FLAG_CONTRACTS],
    ["files lookup", FILES_LOOKUP_FLAG_CONTRACTS],
    ["docs", DOCS_FLAG_CONTRACTS],
    ["deps", DEPS_FLAG_CONTRACTS],
    ["graph", GRAPH_FLAG_CONTRACTS],
    ["test", TEST_FLAG_CONTRACTS],
    ["test-all", TEST_ALL_FLAG_CONTRACTS],
    ["telemetry", TELEMETRY_FLAG_CONTRACTS],
    ["health", HEALTH_FLAG_CONTRACTS],
    ["assurance", ASSURANCE_FLAG_CONTRACTS],
    ...PM_POSITIONAL_ACTION_FLAG_CONTRACTS,
    ["validate", VALIDATE_FLAG_CONTRACTS],
    ["gc", GC_FLAG_CONTRACTS],
    ["stats", STATS_FLAG_CONTRACTS],
    ["duplicates", DUPLICATES_FLAG_CONTRACTS],
    ["contracts", CONTRACTS_FLAG_CONTRACTS],
    ["completion", COMPLETION_FLAG_CONTRACTS],
    ["claim", CLAIM_FLAG_CONTRACTS],
    ["release", RELEASE_FLAG_CONTRACTS],
    ["start-task", START_TASK_FLAG_CONTRACTS],
    ["pause-task", PAUSE_TASK_FLAG_CONTRACTS],
    ["close-task", CLOSE_TASK_FLAG_CONTRACTS],
    ["meet", MEET_FLAG_CONTRACTS],
    ["event", EVENT_FLAG_CONTRACTS],
    ["remind", REMIND_FLAG_CONTRACTS],
  ],
);

// `extension`/`package`/`packages <subcommand>` lifecycle flag tables. `init` is
// resolved separately because its `--declarative` flag is package-only; every
// other lifecycle subcommand shares one table across the extension and package
// command roots.
const EXTENSION_LIFECYCLE_FLAG_CONTRACTS_BY_SUBCOMMAND = new Map<
  string,
  CliFlagContract[]
>([
  ["install", EXTENSION_INSTALL_FLAG_CONTRACTS],
  ["uninstall", EXTENSION_UNINSTALL_FLAG_CONTRACTS],
  ["explore", EXTENSION_EXPLORE_FLAG_CONTRACTS],
  ["manage", EXTENSION_MANAGE_FLAG_CONTRACTS],
  ["describe", EXTENSION_DESCRIBE_FLAG_CONTRACTS],
  ["reload", EXTENSION_RELOAD_FLAG_CONTRACTS],
  ["doctor", EXTENSION_DOCTOR_FLAG_CONTRACTS],
  ["catalog", EXTENSION_CATALOG_FLAG_CONTRACTS],
  ["inventory", EXTENSION_INVENTORY_FLAG_CONTRACTS],
  ["list", EXTENSION_INVENTORY_FLAG_CONTRACTS],
  ["adopt", EXTENSION_ADOPT_FLAG_CONTRACTS],
  ["adopt-all", EXTENSION_ADOPT_ALL_FLAG_CONTRACTS],
  ["activate", EXTENSION_ACTIVATE_FLAG_CONTRACTS],
  ["deactivate", EXTENSION_DEACTIVATE_FLAG_CONTRACTS],
  ["migrate", EXTENSION_MIGRATE_FLAG_CONTRACTS],
]);

/** Bind normalized native history paths to the stable operation keys used by shared flag contracts. */
function normalizeCommandNameForContracts(
  commandName: string | undefined,
): string {
  if (typeof commandName !== "string") {
    return "";
  }
  return resolvePmHistoryOperation(commandName.trim().toLowerCase());
}

/** Returns whether a normalized command path owns a concrete core flag-contract row. Surface-less commands such as `help` intentionally return false, while positional virtual paths such as `workspace snapshot create` return true. */
export function hasSubcommandFlagContractsForCommand(
  commandName: string | undefined,
): boolean {
  const normalized = normalizeCommandNameForContracts(commandName);
  if (SUBCOMMAND_FLAG_CONTRACTS_BY_COMMAND.has(normalized)) {
    return true;
  }
  const [rootCommand, lifecycleSubcommand, ...extraParts] =
    normalized.split(/\s+/);
  const packageRoot = rootCommand === "package" || rootCommand === "packages";
  return (
    (rootCommand === "extension" || packageRoot) &&
    lifecycleSubcommand !== undefined &&
    extraParts.length === 0 &&
    (lifecycleSubcommand === "init" ||
      lifecycleSubcommand === "scaffold" ||
      // `package upgrade` has its own table outside the shared lifecycle map (pm-9ke7h9).
      (packageRoot && lifecycleSubcommand === "upgrade") ||
      EXTENSION_LIFECYCLE_FLAG_CONTRACTS_BY_SUBCOMMAND.has(lifecycleSubcommand))
  );
}

/**
 * Nested command paths with their own flag table: multi-word entries
 * (`files lookup`, `workspace snapshot create`) and the extension and package
 * lifecycle subcommands. Recovery uses them to name where a flag no top-level
 * command declares is accepted (pm-9ke7h9).
 */
export function listNestedSubcommandFlagContractPaths(): string[] {
  const lifecycle = ["extension", "package"].flatMap((root) => [
    `${root} init`,
    ...[...EXTENSION_LIFECYCLE_FLAG_CONTRACTS_BY_SUBCOMMAND.keys()].map((subcommand) => `${root} ${subcommand}`),
  ]);
  return [...[...SUBCOMMAND_FLAG_CONTRACTS_BY_COMMAND.keys()].filter((path) => path.includes(" ")), ...lifecycle, "package upgrade"];
}

/** Resolves the flag contracts an `extension`/`package <subcommand>` lifecycle invocation accepts. `init` carries the package-only `--declarative` flag, so `package`/`packages init` resolve to the package init table while `extension init` resolves to the extension init table; every other lifecycle subcommand shares one table, and an unknown subcommand falls back to globals-only. */
function resolveExtensionLifecycleFlagContracts(
  rootCommand: string,
  lifecycleSubcommand: string,
): CliFlagContract[] {
  if (lifecycleSubcommand === "init" || lifecycleSubcommand === "scaffold") {
    // `--declarative` is package-only, so `package init` / `packages init` carry it.
    return rootCommand === "extension"
      ? EXTENSION_INIT_FLAG_CONTRACTS
      : PACKAGE_INIT_FLAG_CONTRACTS;
  }
  return (
    EXTENSION_LIFECYCLE_FLAG_CONTRACTS_BY_SUBCOMMAND.get(lifecycleSubcommand) ??
    []
  );
}

/** Resolves the flag contracts a given command (or list/extension subcommand) accepts, merged with the shared subcommand-global flags. Returns the global set for unknown or surface-less commands so completion and validation degrade gracefully. */
export function resolveSubcommandFlagContractsForCommand(
  commandName: string | undefined,
): CliFlagContract[] {
  const normalized = normalizeCommandNameForContracts(commandName);
  if (normalized.length === 0) {
    return withSubcommandGlobalFlags([]);
  }
  const [rootCommand, lifecycleSubcommand, ...extraParts] =
    normalized.split(/\s+/);
  if (
    (rootCommand === "extension" ||
      rootCommand === "package" ||
      rootCommand === "packages") &&
    lifecycleSubcommand !== undefined &&
    extraParts.length === 0
  ) {
    if (
      (rootCommand === "package" || rootCommand === "packages") &&
      lifecycleSubcommand === "upgrade"
    ) {
      return withSubcommandGlobalFlags(UPGRADE_FLAG_CONTRACTS, true);
    }
    return withSubcommandGlobalFlags(
      resolveExtensionLifecycleFlagContracts(rootCommand, lifecycleSubcommand),
      hasSubcommandFlagContractsForCommand(normalized),
    );
  }
  const contracts = SUBCOMMAND_FLAG_CONTRACTS_BY_COMMAND.get(normalized) ?? [];
  return withSubcommandGlobalFlags(contracts, hasSubcommandFlagContractsForCommand(normalized));
}

/** Renders a space-separated, de-duplicated list of every flag spelling (short, canonical, and aliases) for shell-completion candidate generation, optionally appending the shared subcommand-global flags. */
export function toCompletionFlagString(
  flagContracts: CliFlagContract[],
  includeGlobal = true,
): string {
  const aliasAwareContracts = withFlagAliasMetadata(flagContracts);
  const scoped = aliasAwareContracts
    .flatMap((entry) => [entry.short, entry.flag, ...(entry.aliases ?? [])])
    .filter((value): value is string => Boolean(value));
  const all = includeGlobal
    ? [
        ...scoped,
        ...SUBCOMMAND_GLOBAL_FLAG_CONTRACTS.flatMap((entry) => [
          entry.short,
          entry.flag,
          ...(entry.aliases ?? []),
        ]).filter((value): value is string => Boolean(value)),
      ]
    : scoped;
  return normalizeUniqueStringList(all).join(" ");
}
