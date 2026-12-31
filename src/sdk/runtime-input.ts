/**
 * @module sdk/runtime-input
 *
 * Normalizes untyped action payload values at the SDK runtime boundary. These
 * primitives are shared by native action dispatchers and MCP-specific adapters.
 */
import { EXIT_CODE } from "../core/shared/constants.js";
import type { GlobalOptions } from "../core/shared/command-types.js";
import { PmCliError } from "../core/shared/errors.js";
import { asRecordClone } from "../core/shared/primitives.js";
import { resolveCheckpointRollbackId } from "../core/checkpoint/mutation-checkpoint.js";
import { withLiteralMutationInput } from "./lifecycle/cli-input.js";
import { isCliMutationInput } from "../core/item/literal-mutation-input.js";
import { assertMutationItemOperand, assertNativeMutationValueTypes } from "./runtime/mutation-value-validation.js";
import { foldNullClearsIntoUnset } from "./lifecycle/shared-unset-fields.js";
import {
  normalizeListOptions,
  normalizeCreateOptions,
  normalizeUpdateOptions,
} from "./cli-contracts/registration-helpers.js";
import type { CloseManyCommandOptions } from "./lifecycle/close-many.js";
import type { UpdateManyCommandOptions } from "./lifecycle/update-many.js";
import { CREATE_COMMANDER_OPTION_REGISTRATION_CONTRACTS, CREATE_COMMANDER_REPEATABLE_OPTION_CONTRACTS, CREATE_COMMANDER_STRING_OPTION_CONTRACTS, UPDATE_COMMANDER_OPTION_REGISTRATION_CONTRACTS, UPDATE_COMMANDER_REPEATABLE_OPTION_CONTRACTS, UPDATE_COMMANDER_STRING_OPTION_CONTRACTS } from "./cli-contracts/commander-mutation-options.js";
import { TOOL_CREATE_OPTION_CONTRACTS, TOOL_SHARED_CREATE_UPDATE_OPTION_CONTRACTS, TOOL_UPDATE_OPTION_CONTRACTS } from "./cli-contracts/tool-option-contracts.js";
import { PM_TOOL_PARAMETER_PROPERTIES } from "./cli-contracts/tool-parameter-tables.js";
import { PM_TOOL_ACTION_PARAMETER_CONTRACTS, pmToolActionNestedOptionKeys } from "./cli-contracts/tool-schema.js";
import { normalizeActionName, SDK_ACTION_ALIASES } from "./runtime-action-aliases.js";

export { normalizeActionName };
import { EXTENSION_ACTION_FLAG_SELECTORS, resolveDispatchedLifecycleAction } from "./extension/lifecycle-action.js";
import { dispatchedLifecycleOptions } from "./read-output/surfaces.js";
import type { PmToolAction } from "./cli-contracts/enum-contracts.js";
import { BULK_FLAG_FILTERS, bulkContentFilters } from "./query/bulk-filters.js";
import { canonicalLifecycleAliasOptions, LIFECYCLE_CLI_ONLY_KEYS, LIFECYCLE_UNALIASED_VERB_KEYS, lifecycleAliasPublishedKeys, lifecycleNestedOptionSupplied, lifecycleOptionSynonyms, snakeCaseOptionKey } from "./cli-contracts/lifecycle-alias-contracts.js";
import type { GraphCommandOptions } from "./graph/run.js";
import type { ListOptions } from "./query/list.js";
import {
  normalizeBulkIdsValue,
  type BulkIdsValue,
} from "../core/io/bulk-ids-input.js";
import {
  commaSeparatedTagInput,
  overlayMutationStdinTokenPolicy,
  preserveMutationStdinTokenLiterals,
  transferMutationStdinTokenPolicy,
} from "../core/item/parse.js";

const MCP_MUTATION_TRANSPORT = Symbol("pm.mcp-mutation-transport");
const LITERAL_MUTATION_ACTIONS = new Set(["create", "update", "append"]);
/** Actions whose tag arrays state tags to store, not a filter; the plan and scheduling actions create items. */
const TAG_WRITING_ACTIONS = new Set(["create", "update", "update-many", "plan", "meet", "event", "remind", "claim", "release", "start-task", "pause-task"]);

const MCP_MUTATION_OPTION_CONTRACTS = {
  create: { parameters: TOOL_CREATE_OPTION_CONTRACTS, aliases: CREATE_COMMANDER_OPTION_REGISTRATION_CONTRACTS, strings: CREATE_COMMANDER_STRING_OPTION_CONTRACTS, repeatables: CREATE_COMMANDER_REPEATABLE_OPTION_CONTRACTS },
  update: { parameters: TOOL_UPDATE_OPTION_CONTRACTS, aliases: UPDATE_COMMANDER_OPTION_REGISTRATION_CONTRACTS, strings: UPDATE_COMMANDER_STRING_OPTION_CONTRACTS, repeatables: UPDATE_COMMANDER_REPEATABLE_OPTION_CONTRACTS },
};
type McpMutationAction = keyof typeof MCP_MUTATION_OPTION_CONTRACTS;

const WORKSPACE_CONTRACTS_CACHE_PRESERVING_ACTIONS = new Set([
  "activity",
  "aggregate",
  "context",
  "contracts",
  "deps",
  "files-discover",
  "files-lookup",
  "get",
  "graph",
  "health",
  "history",
  "history-attest",
  "list",
  "next",
  "search",
  "stats",
  "telemetry",
  "validate",
]);

/** Mark an action object decoded from the MCP JSON-RPC transport. */
export function markMcpMutationTransportInput<T extends object>(input: T): T {
  Object.defineProperty(input, MCP_MUTATION_TRANSPORT, {
    value: true,
    enumerable: true,
  });
  return input;
}

/** Identify transport provenance without trusting caller-supplied JSON fields. */
export function isMcpMutationTransportInput(input: object): boolean {
  return MCP_MUTATION_TRANSPORT in input;
}

function preserveTransportLiteralOptions<T extends object>(
  source: object,
  options: T,
): T {
  return isMcpMutationTransportInput(source)
    ? preserveMutationStdinTokenLiterals(options)
    : transferMutationStdinTokenPolicy(source, options);
}

/** Clone mutation options with overrides while retaining stdin provenance. */
export function mutationOptionsWithOverrides<
  Source extends object,
  Overrides extends object,
>(
  source: Source,
  overrides: Overrides,
  omittedKeys: readonly PropertyKey[] = [],
): Source & Overrides {
  const options = transferMutationStdinTokenPolicy(source, {
    ...source,
    ...overrides,
  });
  for (const key of omittedKeys) Reflect.deleteProperty(options, key);
  return options;
}

/** Read a non-empty string without altering its caller-provided whitespace. */
export function readRuntimeString(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.trim().length > 0
    ? value
    : undefined;
}

/** The `target` operand dispatch reads: a non-blank top-level value, else a non-blank nested one. */
export function readRuntimeTarget(args: Record<string, unknown>, nested: Record<string, unknown>): string | undefined {
  return readRuntimeString(args, "target") ?? readRuntimeString(nested, "target");
}

/** Normalize a non-empty string or finite number into a scalar string. */
export function readRuntimeScalarString(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = args[key];
  if (typeof value === "string") {
    return value.trim().length > 0 ? value : undefined;
  }
  return typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : undefined;
}

/** Normalize a string, including blank text, or a finite number into text. */
export function readRuntimeScalarStringAllowBlank(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = args[key];
  if (typeof value === "string") {
    return value;
  }
  return typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : undefined;
}

/** Narrow unknown values to plain record-shaped action payloads. */
export function isRuntimeRecord(
  value: unknown,
): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Parse an integer-valued MCP option while retaining a caller-specific label. */
export function parseRuntimeInteger(
  value: unknown,
  label: string,
): number | undefined {
  if (typeof value === "number") {
    if (!Number.isInteger(value)) {
      throw new PmCliError(
        `${label} must be a finite integer.`,
        EXIT_CODE.USAGE,
      );
    }
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (!Number.isInteger(parsed)) {
      throw new PmCliError(
        `${label} must be a finite integer.`,
        EXIT_CODE.USAGE,
      );
    }
    return parsed;
  }
  return undefined;
}

/** Resolve a numeric-or-string limit from top-level and nested action inputs. */
export function resolveRuntimeLimit(
  args: Record<string, unknown>,
  options: Record<string, unknown>,
): number | string | undefined {
  if (typeof args.limit === "number" && Number.isFinite(args.limit)) {
    return args.limit;
  }
  if (typeof options.limit === "number" && Number.isFinite(options.limit)) {
    return options.limit;
  }
  return (
    readRuntimeString(args, "limit") ?? readRuntimeString(options, "limit")
  );
}

/** Fixed SDK-runtime global options derived from one untyped action payload. */
export function actionGlobalOptions(
  args: Record<string, unknown>,
): GlobalOptions {
  const outputFormat = readRuntimeString(args, "outputFormat");
  return {
    json: true,
    quiet: true,
    author: readRuntimeString(args, "author"),
    path: readRuntimeString(args, "path"),
    noExtensions: args.noExtensions === true || args.no_extensions === true,
    noPager: true,
    outputInclude: readRuntimeString(args, "outputInclude"),
    outputLimit: readRuntimeScalarString(args, "outputLimit"),
    outputBudget: readRuntimeScalarString(args, "outputBudget"),
    outputSession: readRuntimeString(args, "outputSession"),
    outputCursor: readRuntimeString(args, "outputCursor"),
    outputFormat:
      outputFormat === "json" || outputFormat === "toon"
        ? outputFormat
        : undefined,
  };
}

/** Fields whose MCP array values collapse into the CLI's CSV spelling. */
const ARRAY_TO_CSV_FIELDS = new Set([
  "tags",
  "blockedBy",
  "blocked_by",
  "skills",
  "fields",
]);

/** Fields whose scalar MCP values promote into the CLI's repeatable arrays. */
const SCALAR_TO_ARRAY_FIELDS = new Set([
  "comment",
  "note",
  "learning",
  "reminder",
  "event",
  "dep",
  "depRemove",
  "dep_remove",
  "file",
  "doc",
  "test",
  "unset",
  "addGlob",
  "add_glob",
  "migrate",
  "envSet",
  "env_set",
  "envClear",
  "env_clear",
]);
const ANNOTATION_SCALAR_TO_ARRAY_FIELDS = new Set(
  [...SCALAR_TO_ARRAY_FIELDS].filter((field) => field !== "file"),
);

// Actions where the linked-resource fields `add` and `remove` are string[] arrays.
// For other actions (comments/notes/learnings) `add` and `remove` are scalar strings
// and must NOT be auto-promoted.
const ARRAY_ADD_REMOVE_ACTIONS = new Set([
  "files",
  "files-discover",
  "docs",
  "test",
  "test-all",
]);

const SCALAR_ANNOTATION_SOURCE_ACTIONS = new Set([
  "comments",
  "notes",
  "learnings",
]);

function assertMcpAnnotationFileUnavailable(
  action: string,
  options: Record<string, unknown>,
): void {
  if (
    !SCALAR_ANNOTATION_SOURCE_ACTIONS.has(action) ||
    !Object.prototype.hasOwnProperty.call(options, "file")
  ) {
    return;
  }
  throw new PmCliError(
    `MCP ${action} does not accept options.file. Pass annotation text in options.add instead.`,
    EXIT_CODE.USAGE,
    {
      code: "mcp_annotation_file_unavailable",
      required:
        "Pass annotation text as JSON data; MCP annotation actions cannot read server-local files.",
    },
  );
}

/** Lifecycle actions where a top-level assignee argument aliases the author. */
const LIFECYCLE_AUTHOR_ALIAS_ACTIONS = new Set([
  "claim",
  "release",
  "start-task",
  "pause-task",
  "close-task",
]);

/** Supported top-level aliases, shared with native mutation admission. */
export const HOISTED_ACTION_OPTION_KEYS: Readonly<Record<string, readonly string[]>> =
  {
    history: ["order"],
    "history-attest": ["verify", "output", "hashAlgorithm"],
    list: ["status", "type", "tag", "priority", "limit", "offset"],
    search: ["mode", "status", "type", "tag", "priority", "limit"],
    create: [
      "title",
      "type",
      "status",
      "description",
      "body",
      "priority",
      "tags",
      "parent",
      "createMode",
      "create_mode",
      "allowMissingParent",
      "allowDuplicate",
      "inheritFocus",
    ],
    update: ["parent", "allowMissingParent", "completedAt"],
    copy: ["allowDuplicate"],
    close: ["duplicateOf", "completedAt", "releaseAssignment"],
    claim: ["start", "next", "ifAvailable", "takeoverStale"],
    "start-task": ["takeoverStale"],
    release: ["pause", "handoff"],
    comments: ["ifAbsent"],
    notes: ["ifAbsent"],
    learnings: ["ifAbsent"],
    extension: ["dryRun", "offline", "fields", "scope"],
    package: ["dryRun", "offline", "fields", "scope"],
    install: ["dryRun"],
    upgrade: [
      "scope",
      "dryRun",
      "cliOnly",
      "packagesOnly",
      "repair",
      "tag",
      "packageName",
    ],
    // pm-7u9j: the narrow pm_append tool declares `body` top-level; runAppend
    // reads it from options, while schema/config consume their top-level values
    // directly in runAction and therefore need no hoisting.
    append: ["body"],
  };

/**
 * Reads whose handler takes every parameter from its options. Each one it
 * declares counts at the top of a call and as a nested snake_case spelling as
 * well; before, nearly all of them were dropped there without a word, so a
 * history with a limit of 1 returned every entry (pm-flat-read-parameters).
 */
const OPTION_READ_ACTIONS = [
  "activity",
  "aggregate",
  "contracts",
  "deps",
  "duplicates",
  "health",
  "history",
  "stats",
  "validate",
] as const satisfies readonly PmToolAction[];

/**
 * Actions whose strict tool contract declares their parameters flat: the
 * intent, projection and filter reads (pm-hke9z7), the reads above and the
 * annotation, linked-artifact and linked-test actions (pm-wsqxwb), whose
 * declared `add` used to fall through to a listing read.
 */
const CONTRACT_HOISTED_ACTIONS: ReadonlySet<string> = new Set([
  ...OPTION_READ_ACTIONS,
  "context",
  "get",
  "list",
  "next",
  "search",
  "comments",
  "notes",
  "learnings",
  "files",
  "docs",
  "test",
]);

/**
 * Operands the handlers take from the top-level arguments rather than
 * options: the search query and its alias, the item id, and annotation
 * `text`, which {@link foldAnnotationTextOperand} binds to `add`.
 */
const ACTION_OPERAND_KEYS: ReadonlySet<string> = new Set(["query", "keywords", "id", "text"]);

/** Hoist every optional parameter an action's tool contract declares, so no declared flat argument is silently ignored. */
function declaredContractActionOptionKeys(action: string): readonly string[] {
  return CONTRACT_HOISTED_ACTIONS.has(action)
    ? PM_TOOL_ACTION_PARAMETER_CONTRACTS[action as PmToolAction].optional!.filter(
        // The activity of a workspace has no operand: its id is a filter like the others.
        (key) => action === "activity" || !ACTION_OPERAND_KEYS.has(key),
      )
    : [];
}

/** The lifecycle actions whose handler reads only its options and the target operand. */
const LIFECYCLE_ACTIONS: ReadonlySet<string> = new Set(["extension", "package"]);
/** The boolean flags that select a lifecycle verb, read by every extension and package call. */
const LIFECYCLE_SELECTOR_FLAGS: readonly string[] = EXTENSION_ACTION_FLAG_SELECTORS.map(([flag]) => flag);

/**
 * The options a lifecycle alias dispatches with, beneath the alias's own
 * verb: every parameter its strict contract publishes
 * (`extension-doctor`'s `fixManagedState`, `extension-describe`'s `markdown`)
 * taken from its flat form unless the nested options carry it, and a nested
 * snake_case spelling (`fix_managed_state`) renamed to the camelCase key the
 * handler reads. The extension and package handlers read nothing else but the
 * target, so before this a published flat key, or a nested snake_case one,
 * was accepted and silently ignored, and read-output admission could not see
 * it beside `outputLimit` (pm-yjjo4l, pm-bmov36). Other actions keep their
 * nested options unchanged; the target stays an operand.
 */
export function lifecycleAliasOptions(
  alias: string,
  resolvedAction: string,
  args: Record<string, unknown>,
  nested: Record<string, unknown>,
): Record<string, unknown> {
  const published = LIFECYCLE_ACTIONS.has(resolvedAction) ? lifecycleAliasPublishedKeys(alias) : [];
  if (published.length === 0) return nested;
  const canonical = canonicalLifecycleAliasOptions(alias, nested);
  const flat = published.filter((key) => args[key] !== undefined && !lifecycleNestedOptionSupplied(key, canonical)).map((key) => [key, args[key]]);
  // Flat values fill only keys the nested options leave undefined, including an explicit undefined, under their own
  // name or a synonym the handler reads (a nested `gh` supplies `github`).
  return { ...canonical, ...Object.fromEntries(flat) };
}

/**
 * The nested option keys a lifecycle call honours beyond its action's own
 * strict contract, so the MCP unknown-option warning never calls an honoured
 * key ineffective, and never accepts one dispatch ignores (pm-yjjo4l): the
 * snake_case spelling of each key the invoked alias publishes
 * (`fix_managed_state`), the only spellings {@link lifecycleAliasOptions}
 * renames; the shared lifecycle selector flags (`manage`, `doctor`, …), which
 * the handler reads, but no other key of the family root's contract; and the keys
 * of the alias for the verb the call dispatches after caller overrides, or, for
 * a verb with no alias of its own (`migrate`), the keys its handler reads
 * ({@link LIFECYCLE_UNALIASED_VERB_KEYS})
 * (`extension-doctor` with `{ doctor: false, manage: true }` runs as
 * `extension-manage`, and the root `package` with `manage: true` as
 * `package-manage`, read-output keys included). The verb comes from the
 * dispatched options, the target dispatch reads ({@link readRuntimeTarget})
 * and the shared lifecycle precedence, as read-output admission resolves it,
 * so a call that dispatches `explore` is still warned about `outputLimit`.
 * Empty for any other action.
 */
export function lifecycleAliasHonouredOptionKeys(action: string, args: Record<string, unknown>, nested: Record<string, unknown>): string[] {
  const root = Object.hasOwn(SDK_ACTION_ALIASES, action) ? SDK_ACTION_ALIASES[action]!.action : action;
  if (!LIFECYCLE_ACTIONS.has(root)) return [];
  const verb = resolveDispatchedLifecycleAction(readRuntimeTarget(args, nested), dispatchedLifecycleOptions(action, nested));
  // A verb with no alias of its own (migrate) is described by the keys its handler reads, never the whole root contract.
  // A key the verb's alias publishes but the handler never reads (describe's markdown) is not inherited.
  const verbKeys = (verb === undefined ? [] : (pmToolActionNestedOptionKeys(`${root}-${verb}`) ?? LIFECYCLE_UNALIASED_VERB_KEYS[verb]!)).filter((key) => !LIFECYCLE_CLI_ONLY_KEYS.has(key));
  // Dispatch reads a nested target as the operand (readRuntimeTarget), whichever verb runs, and the handler reads
  // each honoured key's synonyms (gh for github).
  const honoured = [...lifecycleAliasPublishedKeys(action).map(snakeCaseOptionKey), ...LIFECYCLE_SELECTOR_FLAGS, "target", ...verbKeys];
  return [...honoured, ...lifecycleOptionSynonyms([...honoured, ...lifecycleAliasPublishedKeys(action)])];
}

/** The actions above, and annotation, linked-artifact and linked-test ones, whose handlers read only camelCase option keys. */
const CAMEL_CASE_NORMALIZED_ACTIONS: ReadonlySet<string> = new Set([
  ...OPTION_READ_ACTIONS,
  "claim",
  "start-task",
  "comments",
  "notes",
  "learnings",
  "files",
  "docs",
  "test",
]);

/** The declared parameters of an action that dispatch also reads in their snake_case spelling below `options`, each with that spelling. */
function renamedOptionSpellings(action: string | undefined): Array<[snakeKey: string, key: string]> {
  if (action === undefined || !CAMEL_CASE_NORMALIZED_ACTIONS.has(action)) return [];
  return PM_TOOL_ACTION_PARAMETER_CONTRACTS[action as PmToolAction].optional!
    .map((key): [string, string] => [snakeCaseOptionKey(key), key])
    .filter(([snakeKey, key]) => snakeKey !== key);
}

/**
 * The snake_case spellings below `options` that a call of this action honours:
 * those dispatch renames, and those of the read-output controls it declares.
 * The MCP warning about unknown options asks here, so it calls none of them ineffective.
 */
export function honouredOptionSpellings(action: string, declared: readonly string[]): string[] {
  const controls: ReadonlySet<string> = new Set(UNIVERSAL_READ_OUTPUT_OPTION_KEYS);
  return [...renamedOptionSpellings(action).map(([spelling]) => spelling), ...declared.filter((key) => controls.has(key)).map(snakeCaseOptionKey)];
}

/**
 * Rename a nested snake_case spelling of a declared parameter (expect_at,
 * if_absent, add_glob) to the camelCase key the handler reads. Hoisting already lets either
 * nested spelling win over the flat argument, so without this a nested
 * expect_at would silently drop the guard. An explicit camelCase key wins.
 */
function camelCaseDeclaredOptions(
  action: string | undefined,
  options: Record<string, unknown>,
): Record<string, unknown> {
  const renamed: Record<string, unknown> = { ...options };
  for (const [snakeKey, key] of renamedOptionSpellings(action)) {
    if (renamed[snakeKey] === undefined) continue;
    renamed[key] ??= renamed[snakeKey];
    delete renamed[snakeKey];
  }
  return renamed;
}

/**
 * Bind the declared annotation `text` operand (top level or nested) to the
 * `add` source the SDK reads, as the CLI binds positional text. Text that
 * disagrees with an explicit `add` is refused rather than silently dropped.
 */
function foldAnnotationTextOperand(
  action: string | undefined,
  args: Record<string, unknown>,
  normalized: Record<string, unknown>,
): Record<string, unknown> {
  if (!SCALAR_ANNOTATION_SOURCE_ACTIONS.has(action ?? "")) return normalized;
  const options = normalized;
  const text = options.text ?? args.text;
  if (text === undefined) return options;
  if (options.add !== undefined && options.add !== text) {
    const noun = action!.replace(/s$/u, "");
    throw new PmCliError(
      `Specify ${noun} text either as text or with add, not both.`,
      EXIT_CODE.USAGE,
      {
        code: "annotation_text_source_conflict",
        field: "text",
        required: `Pass the ${noun} text once: text and add are the same source.`,
      },
    );
  }
  const folded: Record<string, unknown> = { ...options, add: text };
  delete folded.text;
  return folded;
}

/** Whether nested options already carry a key under its camelCase or snake_case spelling. */
function nestedOptionPresent(
  nested: Record<string, unknown>,
  key: string,
): boolean {
  const snakeKey = key.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);
  return nested[key] !== undefined || nested[snakeKey] !== undefined;
}

/** Every top-level argument an action reads from options: its hand-listed keys, declared read parameters, and universal read-output controls. */
function hoistedActionOptionKeys(action: string): readonly string[] {
  return [
    ...(HOISTED_ACTION_OPTION_KEYS[action] ?? []),
    ...declaredContractActionOptionKeys(action),
    ...UNIVERSAL_READ_OUTPUT_OPTION_KEYS,
  ];
}

/**
 * Read-output controls every action hoists from the top level, the same set the
 * strict tool schema publishes; a published control left off this list was
 * accepted and silently ignored in its flat form (outputRowContract until pm-1e71e4).
 */
const UNIVERSAL_READ_OUTPUT_OPTION_KEYS = [
  "outputInclude",
  "outputLimit",
  "outputBudget",
  "outputFormat",
  "outputSession",
  "outputCursor",
  "outputRowContract",
] as const;

/** Join an array for a CLI list flag; in a tag list to store, a semicolon stays part of its tag (GH-1882). */
function joinListValue(key: string, value: readonly unknown[], action: string): string {
  const joined = value.join(",");
  return key === "tags" && TAG_WRITING_ACTIONS.has(action) ? commaSeparatedTagInput(joined) : joined;
}

/** Reconcile MCP array/scalar option spellings with CLI flag expectations. */
export function normalizeMcpOptionsArrays(
  options: Record<string, unknown>,
  action = "",
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const promoteAddRemove = ARRAY_ADD_REMOVE_ACTIONS.has(action);
  const preserveStandaloneNote =
    action === "files" || action === "files-discover" || action === "docs";
  const scalarToArrayFields = SCALAR_ANNOTATION_SOURCE_ACTIONS.has(action)
    ? ANNOTATION_SCALAR_TO_ARRAY_FIELDS
    : SCALAR_TO_ARRAY_FIELDS;
  for (const [key, value] of Object.entries(options)) {
    if (Array.isArray(value) && ARRAY_TO_CSV_FIELDS.has(key)) {
      result[key] = joinListValue(key, value, action);
      continue;
    }
    if (key === "note" && preserveStandaloneNote) {
      result[key] = value;
      continue;
    }
    if (typeof value === "string" && scalarToArrayFields.has(key)) {
      result[key] = [value];
      continue;
    }
    if (
      typeof value === "string" &&
      promoteAddRemove &&
      (key === "add" || key === "remove")
    ) {
      result[key] = [value];
      continue;
    }
    result[key] = value;
  }
  Object.assign(result, Object.fromEntries(
    Object.getOwnPropertySymbols(options).map((symbol) => [symbol, Reflect.get(options, symbol)]),
  ));
  return result;
}

/**
 * Whether the caller asks for a preview, in whatever place and spelling. The
 * handlers read only `options.dryRun`; a `dryRun` beside `options` or a nested
 * `dry_run` was dropped, and the call wrote (pm-flat-preview-writes). Of two
 * contradicting answers the one that writes nothing counts.
 */
function asksForPreview(args: Readonly<Record<string, unknown>>, nested: Readonly<Record<string, unknown>>): boolean {
  return [args, nested].some((source) => ["dryRun", "dry_run"].some((key) => source[key] !== undefined && source[key] !== null && source[key] !== false && source[key] !== "false"));
}

/** Join the arguments of a call with its options, which win where they hold a value; an explicit undefined is none. */
export function optionsOverArguments(args: Readonly<Record<string, unknown>>, options: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const undefinedKeys = Object.keys(options).filter((key) => options[key] === undefined && args[key] !== undefined);
  return { ...args, ...options, ...Object.fromEntries(undefinedKeys.map((key) => [key, args[key]])) };
}

/**
 * Give the handler the preview the caller asked for, where the contract of the
 * action publishes one. A read gets it as well, so that one which writes with
 * another parameter, such as the observation of stats, refuses it.
 */
function withRequestedPreview(isNative: boolean, action: string | undefined, args: Record<string, unknown>, options: Record<string, unknown>): Record<string, unknown> {
  const isPublished = isNative && action !== undefined && Object.hasOwn(PM_TOOL_ACTION_PARAMETER_CONTRACTS, action) && PM_TOOL_ACTION_PARAMETER_CONTRACTS[action as PmToolAction].optional?.includes("dryRun") === true;
  return (isPublished || (isNative && OPTION_READ_ACTIONS.some((read) => read === action))) && asksForPreview(args, asRecordClone(args.options)) ? { ...options, dryRun: true } : options;
}

/** Resolve the explicit or lifecycle-assignee author accepted by MCP actions. */
function resolveMcpActionAuthor(
  args: Record<string, unknown>,
  options: Record<string, unknown>,
  action?: string,
): string | undefined {
  const author = readRuntimeString(args, "author");
  if (author !== undefined) {
    return author;
  }
  return action !== undefined && LIFECYCLE_AUTHOR_ALIAS_ACTIONS.has(action)
    ? (readRuntimeString(args, "assignee") ??
        readRuntimeString(options, "assignee"))
    : undefined;
}

/** Add a resolved author only when the normalized options do not provide one. */
function withResolvedAuthor(
  options: Record<string, unknown>,
  author: string | undefined,
): Record<string, unknown> {
  return author !== undefined && options.author === undefined
    ? { ...options, author }
    : options;
}

/** Select canonical and compatibility MCP mutation fields without overriding nested aliases. */
function hoistedMcpMutationOptions(
  action: McpMutationAction,
  args: Record<string, unknown>,
  nested: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const contracts = MCP_MUTATION_OPTION_CONTRACTS[action];
  const parameters = new Set([
    ...contracts.parameters.map(({ param }) => param),
    ...TOOL_SHARED_CREATE_UPDATE_OPTION_CONTRACTS.map(({ param }) => param),
    ...HOISTED_ACTION_OPTION_KEYS[action]!, ...UNIVERSAL_READ_OUTPUT_OPTION_KEYS, "force",
  ]);
  for (const param of parameters) {
    const keys = contracts.aliases.find((contract) => contract.keys.includes(param))?.keys ?? [param];
    if (args[param] === undefined || keys.some((key) => nested[key] !== undefined)) continue;
    result[param] = args[param];
  }
  return result;
}

/** Refuse discarded mutation values without reflecting caller data or writing state. */
function refuseMcpMutationValue(action: McpMutationAction, field: string): never {
  throw new PmCliError(`Invalid MCP ${action} value for "${field}". No changes were made.`, EXIT_CODE.USAGE, {
    code: "invalid_argument_value", reason: "invalid_mutation_option_value", changed: false, field,
    required: `Provide valid ${action} field values and an options object; inspect the pm_${action} input schema for supported types.`,
  });
}

/** Validate declared action booleans and transport receipt controls without constraining custom fields. */
function assertMcpMutationBooleans(
  action: McpMutationAction,
  args: Record<string, unknown>,
  options: Record<string, unknown>,
): void {
  const contracts = MCP_MUTATION_OPTION_CONTRACTS[action];
  const parameters = [...contracts.parameters, ...TOOL_SHARED_CREATE_UPDATE_OPTION_CONTRACTS, { param: "force" }];
  for (const { param } of parameters) {
    if (asRecordClone(PM_TOOL_PARAMETER_PROPERTIES[param]).type !== "boolean") continue;
    const keys = contracts.aliases.find((contract) => contract.keys.includes(param))?.keys ?? [param];
    const invalid = keys.find((key) => options[key] !== undefined && typeof options[key] !== "boolean");
    if (invalid !== undefined) refuseMcpMutationValue(action, invalid);
  }
  for (const key of ["idOnly", "fullChangedFields"]) {
    if (args[key] !== undefined && typeof args[key] !== "boolean") refuseMcpMutationValue(action, key);
  }
}

/** Keep malformed fields from disappearing during typed mutation normalization. */
function checkedMcpMutationOptions(
  action: McpMutationAction,
  args: Record<string, unknown>,
  options: Record<string, unknown>,
): Record<string, unknown> {
  if (args.options !== undefined && !isRuntimeRecord(args.options)) refuseMcpMutationValue(action, "options");
  assertMcpMutationBooleans(action, args, options);
  for (const key of ARRAY_TO_CSV_FIELDS) {
    const value = options[key];
    if (Array.isArray(value) && value.some((entry) => typeof entry !== "string")) refuseMcpMutationValue(action, key);
  }
  const normalized = normalizeMcpMutationOptions(options, action);
  const contracts = MCP_MUTATION_OPTION_CONTRACTS[action];
  for (const { keys, target } of contracts.strings) {
    if (keys.some((key) => options[key] !== undefined) && normalized[target] === undefined) refuseMcpMutationValue(action, target);
  }
  const invalidRepeatable = contracts.repeatables.flatMap(({ keys }) => keys).find((key) => {
    const value = options[key];
    return value !== undefined && typeof value !== "string" && (!Array.isArray(value) || value.some((entry) => typeof entry !== "string"));
  });
  if (invalidRepeatable !== undefined) refuseMcpMutationValue(action, invalidRepeatable);
  return normalized;
}

/**
 * Normalize MCP mutation aliases after merging explicit nested values over
 * flat fields. The core array rewrites (`tags` joined to CSV, `dep` promoted to
 * an array, ...) describe native command fields, so an extension action keeps
 * the caller's values and its declared flag contract normalizes them
 * (pm-gh1726): a declared scalar `--dep` must not receive an array.
 */
function normalizedActionOptions(
  args: Record<string, unknown>,
  action: string | undefined,
  hoisted: Record<string, unknown>,
  nested: Record<string, unknown>,
  nativeAction: boolean,
): Record<string, unknown> {
  const mcpMutation = (action === "create" || action === "update") && isMcpMutationTransportInput(args);
  // A flat value is hoisted only where the nested options hold none, so an explicit undefined among them does not remove it.
  const options = {
    ...nested,
    ...(mcpMutation ? hoistedMcpMutationOptions(action, args, nested) : hoisted),
  };
  if ((action === "create" || action === "update") && !mcpMutation) {
    const cli = isRuntimeRecord(args.options) && isCliMutationInput(args.options);
    // `options` is this dispatch's own merged copy, so typed null clears fold into unset here (GH-1655).
    if (!cli) foldNullClearsIntoUnset(action, options);
    assertNativeMutationValueTypes(action, options, true, cli);
  }
  if (mcpMutation) return checkedMcpMutationOptions(action, args, options);
  return nativeAction ? normalizeMcpOptionsArrays(options, action) : options;
}

/** Apply literal data policy to mutation actions while preserving every other action's options. */
function literalActionOptions(action: string | undefined, options: Record<string, unknown>): Record<string, unknown> {
  if (!LITERAL_MUTATION_ACTIONS.has(action ?? "") || isCliMutationInput(options)) return options;
  return withLiteralMutationInput(options);
}

/**
 * Merge hoisted top-level action arguments and author aliases into options.
 * Pass `nativeAction: false` for an extension-contributed action, whose
 * options skip the native field array rewrites.
 */
export function optionsWithAuthor(
  args: Record<string, unknown>,
  action?: string,
  { nativeAction = true }: { nativeAction?: boolean } = {},
): Record<string, unknown> {
  assertMutationItemOperand(action, args);
  const sourceOptions = isRuntimeRecord(args.options)
    ? args.options
    : undefined;
  const baseOptions = asRecordClone(args.options);
  const hoistedTopLevel: Record<string, unknown> = {};
  const hoistKey = (key: string): void => {
    // A nested value under either spelling (tokenBudget or token_budget) wins over the flat argument.
    if (nestedOptionPresent(baseOptions, key) || args[key] === undefined) {
      return;
    }
    hoistedTopLevel[key] = args[key];
  };
  for (const key of hoistedActionOptionKeys(action ?? "")) {
    hoistKey(key);
  }
  if (action !== undefined && isMcpMutationTransportInput(args)) {
    assertMcpAnnotationFileUnavailable(action, baseOptions);
  }
  const options = foldAnnotationTextOperand(
    action,
    args,
    withRequestedPreview(nativeAction, action, args, camelCaseDeclaredOptions(
      action,
      normalizedActionOptions(args, action, hoistedTopLevel, baseOptions, nativeAction),
    )),
  );
  if (action === "history-attest" && isMcpMutationTransportInput(args)) {
    if (options.output !== undefined || typeof options.verify === "string") {
      throw new PmCliError(
        "MCP history attest does not accept server-local proof paths. Export the returned JSON bundle and pass that JSON object as verify.",
        EXIT_CODE.USAGE,
      );
    }
  }
  const stdinPolicySource = isMcpMutationTransportInput(args)
    ? args
    : (sourceOptions ?? args);
  const resolved = preserveTransportLiteralOptions(
    stdinPolicySource,
    withResolvedAuthor(options, resolveMcpActionAuthor(args, options, action)),
  );
  return literalActionOptions(action, resolved);
}

// GH-170 (pm-pfnx): the narrow pm_files/pm_docs tools spell the CLI --note flag
// as `addNote` (the shared `note` parameter is the array-typed create/update
// note seed). Translate it onto the runner's `note` option; an explicit
// options.note (pm_run callers) wins.
/** Translate the MCP-only addNote spelling onto the runner note option. */
export function withAddNoteOption(
  options: Record<string, unknown>,
): Record<string, unknown> {
  if (options.addNote === undefined) {
    return options;
  }
  const next: Record<string, unknown> = { ...options };
  if (next.note === undefined && typeof next.addNote === "string") {
    next.note = next.addNote;
  }
  delete next.addNote;
  return next;
}

/** Map files-discover MCP controls onto the files runner's option shape. */
export function withFilesDiscoveryOptions(
  options: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...options };
  if (
    next.discoveryNote !== undefined &&
    next.note === undefined &&
    typeof next.discoveryNote === "string"
  ) {
    next.note = next.discoveryNote;
  }
  delete next.discover;
  delete next.discoveryNote;
  return next;
}


/** Return whether an action can change workspace extension contracts. */
export function shouldInvalidateWorkspaceContractsCacheAfterAction(
  action: string,
): boolean {
  return !WORKSPACE_CONTRACTS_CACHE_PRESERVING_ACTIONS.has(
    normalizeActionName(action),
  );
}

/** Canonicalize one space-separated command path for lookup comparisons. */
export function normalizeCommandPath(value: string): string {
  return value.trim().toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

/**
 * The subcommand a subcommand-dispatched action (schema) runs: a top-level
 * `subcommand` wins over `options.subcommand`, the precedence its handler reads.
 * Revision-guard admission reads the same verb (pm-oehf5s).
 */
export function readDispatchSubcommand(
  args: Record<string, unknown>,
  options: Record<string, unknown>,
): string | undefined {
  return readRuntimeString(args, "subcommand") ?? readRuntimeString(options, "subcommand");
}

/** Coerce an unknown payload value into a non-empty string array. */
export function readRuntimeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((entry) => String(entry))
    .filter((entry) => entry.length > 0);
}

/** Merge non-reserved top-level extension arguments into the options record. */
export function extensionOptionsFromArgs(
  args: Record<string, unknown>,
  options: Record<string, unknown>,
): Record<string, unknown> {
  const reserved = new Set([
    "action",
    "args",
    "author",
    "cwd",
    "fullChangedFields",
    "id",
    "options",
    "path",
    "query",
    "reason",
    "target",
  ]);
  const passthrough: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (!reserved.has(key)) {
      passthrough[key] = value;
    }
  }
  const normalizedOptions = { ...passthrough, ...options };
  delete normalizedOptions.args;
  delete normalizedOptions.author;
  return normalizedOptions;
}

/** Mutation tools (create/update/close/append/update-many) return a verbose `changed_fields` array. On the agent path we drop it to a `changed_field_count` by default for token efficiency, restoring the full array only when the caller explicitly passes the MCP-level fullChangedFields=true control. Mutation options are forwarded unchanged so runtime fields named `full` remain valid user data. */
export function withMutationCompaction(
  args: Record<string, unknown>,
  options?: Record<string, unknown> | null,
): {
  changedFields: "full" | "compact";
  idOnly: boolean;
  runnerOptions: Record<string, unknown>;
} {
  const runnerOptions = preserveTransportLiteralOptions(options ?? {}, {
    ...options,
  });
  return {
    changedFields: args.fullChangedFields === true ? "full" : "compact",
    idOnly: args.idOnly === true,
    runnerOptions,
  };
}

/** Translate flat MCP filter parameters into the shared list-option shape. */
export function mutationListOptions(
  options: Record<string, unknown>,
): ListOptions {
  return {
    type: readRuntimeScalarString(options, "filterType"),
    tag: readRuntimeScalarString(options, "filterTag"),
    priority: readRuntimeScalarString(options, "filterPriority"),
    deadlineBefore: readRuntimeScalarString(options, "filterDeadlineBefore"),
    deadlineAfter: readRuntimeScalarString(options, "filterDeadlineAfter"),
    updatedAfter: readRuntimeScalarString(options, "filterUpdatedAfter"),
    updatedBefore: readRuntimeScalarString(options, "filterUpdatedBefore"),
    createdAfter: readRuntimeScalarString(options, "filterCreatedAfter"),
    createdBefore: readRuntimeScalarString(options, "filterCreatedBefore"),
    ids: normalizeBulkIdsValue(
      options.ids as string | number | readonly string[] | undefined,
    ),
    assignee: readRuntimeScalarString(options, "filterAssignee"),
    assigneeFilter:
      readRuntimeScalarString(options, "filterAssigneeFilter") ??
      readRuntimeScalarString(options, "filterAssignee_filter"),
    parent: readRuntimeScalarString(options, "filterParent"),
    sprint: readRuntimeScalarString(options, "filterSprint"),
    release: readRuntimeScalarString(options, "filterRelease"),
    ...bulkContentFilters(options),
    limit: readRuntimeScalarString(options, "limit"),
    offset: readRuntimeScalarString(options, "offset"),
  };
}

/** Read one graph option that accepts scalar strings or repeatable arrays. */
function readGraphIdListOption(value: unknown): string | string[] | undefined {
  if (typeof value === "string" && value.trim().length > 0) return value;
  if (Array.isArray(value)) return readRuntimeStringArray(value);
  return undefined;
}

/** Read one graph bound that accepts integer numbers or numeric strings. */
function readGraphBoundOption(value: unknown): string | number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) return value;
  return undefined;
}

/** Build graph command options from one flat MCP parameter payload. */
export function graphOptionsFromFlat(
  options: Record<string, unknown>,
): GraphCommandOptions {
  const kind = readGraphIdListOption(options.kind);
  const exemptIsolate = readGraphIdListOption(options.exemptIsolate);
  const exemptIsolateType = readGraphIdListOption(options.exemptIsolateType);
  return {
    ...(kind === undefined ? {} : { kind }),
    maxDepth: readGraphBoundOption(options.maxDepth),
    limit: readGraphBoundOption(options.limit),
    after: readRuntimeString(options, "after"),
    direction: readRuntimeString(options, "direction"),
    maxPaths: readGraphBoundOption(options.maxPaths),
    sample: readGraphBoundOption(options.sample),
    ...(exemptIsolate === undefined ? {} : { exemptIsolate }),
    ...(exemptIsolateType === undefined ? {} : { exemptIsolateType }),
    saveBaseline: options.saveBaseline === true,
    rebuild: options.rebuild === true,
    clear: options.clear === true,
    summary: options.summary === true,
    ...(options.full === true ? { full: true } : {}),
  };
}

function normalizeBulkMutationListOptions(
  options: Record<string, unknown>,
): ListOptions {
  const normalized = normalizeListOptions(options);
  if (options.ids !== undefined) {
    normalized.ids = normalizeBulkIdsValue(options.ids as BulkIdsValue);
  }
  return normalized;
}

/** Build close-many command options from one flat MCP parameter payload. */
export function closeManyOptionsFromFlat(
  options: Record<string, unknown>,
): CloseManyCommandOptions {
  return {
    status: readRuntimeScalarString(options, "filterStatus"),
    list: isRuntimeRecord(options.list)
      ? normalizeBulkMutationListOptions(options.list)
      : mutationListOptions(options),
    reason: readRuntimeString(options, "reason"),
    completedAt: readRuntimeString(options, "completedAt") ?? readRuntimeString(options, "completed_at"),
    resolution: readRuntimeString(options, "resolution"),
    expectedResult:
      readRuntimeString(options, "expectedResult") ??
      readRuntimeString(options, "expected_result") ??
      readRuntimeString(options, "expected"),
    actualResult:
      readRuntimeString(options, "actualResult") ??
      readRuntimeString(options, "actual_result") ??
      readRuntimeString(options, "actual"),
    validateClose:
      readRuntimeString(options, "validateClose") ??
      readRuntimeString(options, "validate_close"),
    author: readRuntimeString(options, "author"),
    message: readRuntimeString(options, "message"),
    force: options.force === true ? true : undefined,
    dryRun:
      options.dryRun === true || options.dry_run === true ? true : undefined,
    rollback: resolveCheckpointRollbackId(options.rollback),
    checkpoint:
      options.checkpoint === false ||
      options.noCheckpoint === true ||
      options.no_checkpoint === true
        ? false
        : undefined,
  };
}

/** Flat update-many parameters that steer batching instead of item fields. */
export const UPDATE_MANY_FLAT_CONTROL_KEYS = new Set([
  ...BULK_FLAG_FILTERS,
  "filterStatus",
  "filterType",
  "filterTag",
  "filterPriority",
  "filterDeadlineBefore",
  "filterDeadlineAfter",
  "filterUpdatedAfter",
  "filterUpdatedBefore",
  "filterCreatedAfter",
  "filterCreatedBefore",
  "filterAssignee",
  "filterAssigneeFilter",
  "filterAssignee_filter",
  "filterParent",
  "filterSprint",
  "filterRelease",
  "ids",
  "list",
  "update",
  "limit",
  "offset",
  "dryRun",
  "dry_run",
  "rollback",
  "checkpoint",
  "noCheckpoint",
  "no_checkpoint",
]);

/** Extract per-item update fields from one flat update-many payload. */
export function updateManyUpdateOptionsFromFlat(
  options: Record<string, unknown>,
): Record<string, unknown> {
  const update: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (UPDATE_MANY_FLAT_CONTROL_KEYS.has(key)) {
      continue;
    }
    update[key] = value;
  }
  return normalizeMcpUpdateOptions(update);
}

/** Normalize MCP update fields onto the CLI update option contract. */
export function normalizeMcpUpdateOptions(
  options: Record<string, unknown>,
): Record<string, unknown> {
  return normalizeMcpMutationOptions(options, "update");
}

/** Coerce supported mutation aliases without dropping project-defined metadata. */
function normalizeMcpMutationOptions(
  options: Record<string, unknown>,
  action: McpMutationAction,
): Record<string, unknown> {
  const normalizedInput = normalizeMcpOptionsArrays(options, action);
  const contracts = MCP_MUTATION_OPTION_CONTRACTS[action];
  const booleanishKeys = new Set([...contracts.parameters, ...TOOL_SHARED_CREATE_UPDATE_OPTION_CONTRACTS]
    .filter(({ booleanish }) => booleanish === true).map(({ param }) => param));
  for (const { keys } of contracts.repeatables) {
    for (const key of keys) {
      if (typeof normalizedInput[key] === "string") normalizedInput[key] = [normalizedInput[key]];
    }
  }
  for (const contract of contracts.strings) {
    for (const key of contract.keys) {
      const value = normalizedInput[key];
      // Preserve explicit false for value-bearing boolean metadata; true retains flag-presence semantics.
      if ((typeof value === "number" && Number.isFinite(value)) || (value === false && booleanishKeys.has(key))) {
        normalizedInput[key] = String(value);
      }
    }
  }
  return action === "create"
    ? { ...normalizeCreateOptions(normalizedInput, { requireType: false }) }
    : normalizeUpdateOptions(normalizedInput);
}

/** Canonical update option for each accepted spelling, so a null keeps its field through alias normalization. */
const UPDATE_OPTION_TARGET_BY_KEY: ReadonlyMap<string, string> = new Map(
  UPDATE_COMMANDER_OPTION_REGISTRATION_CONTRACTS.flatMap(({ target, keys }) => keys.map((key): [string, string] => [key, target])),
);

/** Flat update-many keys that select rows; a null there is neither a filter value nor a field clear. */
function isUpdateManySelectionKey(key: string): boolean {
  return key.startsWith("filter") || key === "ids" || key === "limit" || key === "offset";
}

/** Refuse a typed null that is neither a field clear nor a selection value, naming the key. */
function refuseUpdateManyNull(key: string, required: string): never {
  throw new PmCliError(`update-many "${key}" cannot be null. No changes were made.`, EXIT_CODE.USAGE, {
    code: "invalid_argument_value", reason: "invalid_mutation_option_value", changed: false, field: key, required,
  });
}

/** Per-item update fields of a flat payload before normalization, so typed nulls stay visible. */
function flatUpdateManyFields(options: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(options).filter(([key]) => !UPDATE_MANY_FLAT_CONTROL_KEYS.has(key)));
}

/**
 * Keep typed nulls that string normalization would drop (pm-w7clh6). A typed
 * caller's `null` on an update field reaches the update judge under its
 * canonical option, which clears a clearable field and refuses any other by
 * name, exactly as a single update does. A `null` on a selection or control
 * key (flat or inside `list`), on an outer key beside a nested `update`, and
 * on a key that is no declared update option are refused here by name. Only a typed SDK dispatch opts in: an MCP client's
 * `null` commonly stands for an omitted argument, so it stays absent there.
 */
function carryUpdateManyNulls(
  typedNulls: boolean,
  options: Record<string, unknown>,
  normalizedUpdate: Record<string, unknown>,
): void {
  if (!typedNulls) return;
  const list = isRuntimeRecord(options.list) ? options.list : {};
  const nested = isRuntimeRecord(options.update) ? options.update : undefined;
  // A null on a selection or control key (ids, list, dryRun, ...) would be read as absent and widen or change the run;
  // beside a nested update record no other outer key is an update field, so a null there has no meaning either.
  const strayKey = Object.keys(options).find((key) => options[key] === null && (nested !== undefined || UPDATE_MANY_FLAT_CONTROL_KEYS.has(key) || isUpdateManySelectionKey(key)))
    ?? Object.keys(list).filter((key) => list[key] === null).map((key) => `list.${key}`)[0];
  if (strayKey !== undefined) {
    refuseUpdateManyNull(strayKey, `"${strayKey}" selects rows or controls the run: omit it or pass a value. To clear an item field, pass null on the field itself${nested === undefined ? "" : " inside update"}.`);
  }
  const updateSource = nested ?? flatUpdateManyFields(options);
  for (const [key, value] of Object.entries(updateSource)) {
    if (value !== null) continue;
    const target = UPDATE_OPTION_TARGET_BY_KEY.get(key);
    // Only a declared update option has a clear-or-refuse rule; a schema or extension field would coerce null into a stored value.
    if (target === undefined) refuseUpdateManyNull(key, `Pass unset: ["${key}"] to clear a field, or omit "${key}".`);
    normalizedUpdate[target] = null;
  }
}

/** Run-wide attribution a caller may state once beside a nested update record. */
const UPDATE_MANY_OUTER_ATTRIBUTION_KEYS = ["author", "message"] as const;

/**
 * Carry outer `author`, `message` and a literal `force: true` into a nested update
 * record, which is otherwise the only source of per-row options; the record's own value wins.
 */
function withOuterAttribution(options: Record<string, unknown>, update: Record<string, unknown>): Record<string, unknown> {
  const carried: Record<string, unknown> = Object.fromEntries(UPDATE_MANY_OUTER_ATTRIBUTION_KEYS
    .filter((key) => typeof options[key] === "string" && update[key] === undefined)
    .map((key) => [key, options[key]]));
  // Only a literal true forces: a carried "false" would otherwise be read as a truthy override.
  if (options.force === true && update.force === undefined) carried.force = true;
  return Object.keys(carried).length === 0 ? update : transferMutationStdinTokenPolicy(update, { ...update, ...carried });
}

/**
 * Build update-many command options from one flat or nested action payload.
 * `typedNulls` is set for a typed SDK dispatch, where a `null` is a decision
 * (clear or refusal) instead of an omitted argument.
 */
export function updateManyOptionsFromFlat(
  options: Record<string, unknown>,
  typedNulls = false,
): UpdateManyCommandOptions {
  if (isRuntimeRecord(options.list) || isRuntimeRecord(options.update)) {
    const updateSource = isRuntimeRecord(options.update)
      ? withOuterAttribution(options, options.update)
      : updateManyUpdateOptionsFromFlat(options);
    const normalizedUpdate = preserveTransportLiteralOptions(
      options,
      normalizeMcpUpdateOptions(updateSource),
    );
    carryUpdateManyNulls(typedNulls, options, normalizedUpdate);
    return {
      status: readRuntimeScalarString(options, "filterStatus"),
      list: isRuntimeRecord(options.list)
        ? normalizeBulkMutationListOptions(options.list)
        : mutationListOptions(options),
      update: overlayMutationStdinTokenPolicy(
        updateSource,
        normalizedUpdate,
      ) as never,
      dryRun:
        options.dryRun === true || options.dry_run === true ? true : undefined,
      rollback: resolveCheckpointRollbackId(options.rollback),
      checkpoint:
        options.checkpoint === false ||
        options.noCheckpoint === true ||
        options.no_checkpoint === true
          ? false
          : undefined,
    };
  }
  const flatUpdate = preserveTransportLiteralOptions(
    options,
    updateManyUpdateOptionsFromFlat(options),
  );
  carryUpdateManyNulls(typedNulls, options, flatUpdate);
  return {
    status: readRuntimeScalarString(options, "filterStatus"),
    list: mutationListOptions(options),
    update: flatUpdate as never,
    dryRun:
      options.dryRun === true || options.dry_run === true ? true : undefined,
    rollback: resolveCheckpointRollbackId(options.rollback),
    checkpoint:
      options.checkpoint === false ||
      options.noCheckpoint === true ||
      options.no_checkpoint === true
        ? false
        : undefined,
  };
}

/**
 * Separate the `expectHash` precondition (pm-gh1576) from action arguments.
 * The strict tool schema declares it both at the top level and inside the
 * nested `options` object, so dispatch reads every placement: a guard supplied
 * in either place is enforced, never silently dropped.
 */
/** Whether a record carries an expected-revision key, even one set to undefined. */
function hasExpectHashKey(record: Record<string, unknown>): boolean {
  return "expectHash" in record || "expect_hash" in record;
}

/**
 * Return every supplied guard and the arguments with all placements removed.
 * One placement passes through unchanged (so its validation message names it
 * exactly); several are merged into one token list, so no placement is
 * dropped, and a conflicting hash for one id still refuses at binding with
 * `expected_revision_duplicate`. A supplied `null` counts as supplied, so
 * validation can refuse it.
 */
export function splitExpectHashInput(args: Record<string, unknown>): { expectHash: unknown; dispatchArgs: Record<string, unknown> } {
  // Arguments with no placement at all pass through untouched (identity and markers preserved).
  if (!hasExpectHashKey(args) && !(isRuntimeRecord(args.options) && hasExpectHashKey(args.options))) return { expectHash: undefined, dispatchArgs: args };
  const { expectHash, expect_hash: alias, ...rest } = args;
  const options = isRuntimeRecord(rest.options) ? rest.options : {};
  const { expectHash: nested, expect_hash: nestedAlias, ...nestedRest } = options;
  const supplied = [expectHash, alias, nested, nestedAlias].filter((candidate) => candidate !== undefined);
  const merged = supplied.length > 1 ? supplied.flatMap((candidate) => (Array.isArray(candidate) ? candidate : [candidate])) : supplied[0];
  // Clones keep the CLI/literal mutation-input markers and stdin policy of the objects they replace.
  const dispatchArgs = transferMutationStdinTokenPolicy(args, "options" in rest
    ? { ...rest, options: isRuntimeRecord(rest.options) ? transferMutationStdinTokenPolicy(rest.options, nestedRest) : rest.options }
    : rest);
  return { expectHash: merged, dispatchArgs };
}
