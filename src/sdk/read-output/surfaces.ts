/**
 * @module sdk/read-output/surfaces
 *
 * Native read-surface identity and legacy projection-mode tables. Kept free of
 * renderer and budget imports so bootstrap-time recovery can derive a command's
 * completeness vocabulary without loading the output formatters.
 */
import { PM_READ_OUTPUT_SURFACES } from "./options.js";
import { resolveDispatchedLifecycleAction } from "../extension/lifecycle-action.js";
import { normalizeActionName, SDK_ACTION_ALIASES } from "../runtime-action-aliases.js";
import { canonicalLifecycleAliasOptions } from "../cli-contracts/lifecycle-alias-contracts.js";

/** Native read surface named by the universal output contract. */
type NativeReadOutputSurface = (typeof PM_READ_OUTPUT_SURFACES)[number];
/** Output dimension that a legacy flag aliases. */
type ReadOutputDimension = "include" | "amount" | "cost" | "encoding";

/** Legacy per-command flags grouped by the universal dimension they alias. */
export const LEGACY_FLAGS_BY_COMMAND: Readonly<
  Partial<Record<string, Partial<Record<ReadOutputDimension, string[]>>>>
> = {
  list: {
    include: ["--brief", "--compact", "--fields", "--full"],
    amount: ["--after", "--limit", "--no-truncate"],
    cost: ["--token-budget"],
    encoding: ["--format", "--stream"],
  },
  context: {
    include: ["--fields", "--section"],
    amount: ["--after", "--depth", "--limit"],
    cost: ["--token-budget"],
    encoding: ["--format"],
  },
  search: {
    include: ["--compact", "--fields", "--full"],
    amount: ["--after", "--limit"],
    cost: ["--token-budget"],
    encoding: ["--format"],
  },
  get: {
    include: ["--fields", "--full"],
    amount: ["--depth"],
    cost: ["--token-budget"],
    encoding: ["--format"],
  },
  // `--token-budget` on next is the recommended+ready selection ceiling, not a
  // response cost dimension; the universal default ceiling keeps binding.
  next: {
    amount: ["--blocked-limit", "--limit"],
    encoding: ["--format"],
  },
  health: {
    include: ["--brief", "--check-only", "--full", "--summary"],
  },
  deps: {
    include: ["--collapse", "--full", "--summary"],
    amount: ["--edge-limit", "--max-depth", "--node-limit"],
    cost: ["--token-budget"],
    encoding: ["--format"],
  },
  graph: {
    include: ["--full", "--summary"],
    amount: ["--after", "--limit", "--max-depth", "--max-paths"],
  },
  history: {
    include: ["--compact", "--full"],
    amount: ["--limit"],
    encoding: ["--format"],
  },
  activity: {
    include: ["--compact", "--full"],
    amount: ["--limit", "--unbounded", "--after"],
    encoding: ["--stream"],
  },
  validate: { include: ["--counts", "--full"] },
  events: {
    include: ["--full"],
    amount: ["--limit"],
    encoding: ["--follow"],
  },
  contracts: { include: ["--full", "--summary"] },
  comments: { amount: ["--limit"] },
  notes: { amount: ["--limit"] },
  learnings: { amount: ["--limit"] },
  files: {
    amount: ["--limit", "--no-truncate", "--offset"],
  },
  docs: {},
  stats: {},
  aggregate: {},
  duplicates: { amount: ["--limit"] },
  "package-catalog": {},
  "package-manage": {},
  "comments-audit": {},
  assurance: {},
};

/** Include aliases that carry a value rather than naming a projection mode. */
export const VALUE_BEARING_INCLUDE_ALIASES = new Set([
  "--collapse",
  "--fields",
  "--section",
]);

/** Legacy flags whose behavior the canonical dimension does not replace. */
export const BEHAVIOR_PRESERVING_MIGRATION_HINTS: Readonly<Record<string, string>> =
  Object.freeze({
    "--after":
      "--after retains cursor-position semantics; use --output-limit <n> separately to bound returned rows.",
    "--check-only":
      "--check-only retains health side-effect semantics; --output-include does not suppress vector refresh.",
    "--collapse":
      "--collapse retains dependency grouping semantics; --output-include does not replace it.",
    "--depth":
      "--depth retains traversal or detail-depth semantics; --output-limit does not replace it.",
    "--follow":
      "--follow retains event-tail semantics; --output-format does not enable following.",
    "--max-depth":
      "--max-depth retains graph traversal-depth semantics; --output-limit does not replace it.",
    "--max-paths":
      "--max-paths retains graph path-search semantics; use --output-limit separately to bound returned rows.",
    "--no-truncate":
      "--no-truncate is a compatibility alias; prefer --output-limit unbounded --output-budget unbounded.",
    "--offset":
      "--offset retains positional pagination semantics; use --output-limit separately to bound returned rows.",
    "--stream":
      "--stream retains command streaming semantics; --output-format selects only static result encoding.",
    "--unbounded":
      "--unbounded is a compatibility alias; prefer --output-limit unbounded.",
  });

/** Translate a CLI flag into the underscore selector used by projection-mode contracts. */
export function flagSelector(flag: string): string {
  return flag.slice(2).replaceAll("-", "_");
}

/** Every spelling of the package catalog read: subcommand, roots aliases and the dashed action names (pm-pe2llr). */
export const PACKAGE_CATALOG_SPELLINGS: ReadonlySet<string> = new Set([
  "package catalog",
  "packages catalog",
  "extension catalog",
  "extension-catalog",
  "package-catalog",
]);

/**
 * Every spelling of the package manager read: the subcommands, the packages
 * root alias (pm-6vk110), the extension spelling `--fields` keeps from the
 * legacy rewrite, and the dashed SDK and MCP action names (pm-bmov36).
 */
export const PACKAGE_MANAGE_SPELLINGS: ReadonlySet<string> = new Set([
  "package manage",
  "packages manage",
  "extension manage",
  "extension-manage",
  "package-manage",
]);

/** Lifecycle roots whose read mode is selected by an action flag or a positional action, not by the command path. */
export const LIFECYCLE_ROOTS: ReadonlySet<string> = new Set(["package", "packages", "extension"]);

/**
 * The read surface a bare lifecycle root (`pm package --manage`, SDK action
 * `package` with `manage: true`, the `package-manage` alias after it resolves)
 * reads, classified by the verb its handler dispatches (pm-bmov36). The
 * catalog flag keeps precedence, so `--catalog` beside a mutation verb still
 * reaches the hybrid mutation guard; otherwise the call reads only when
 * dispatch runs `manage` or `catalog`. A positional catalog token is judged
 * as dispatch judges it: an action flag beside it wins, and the token is
 * trimmed and case-folded first.
 */
function resolveLifecycleRootReadSurface(options: Record<string, unknown>): NativeReadOutputSurface | undefined {
  if (options.catalog === true) return "package-catalog";
  const target = typeof options.target === "string" ? options.target : undefined;
  const action = resolveDispatchedLifecycleAction(target, options);
  return action === "catalog" ? "package-catalog" : action === "manage" ? "package-manage" : undefined;
}

/**
 * The default options SDK dispatch gives a lifecycle alias (`extension-doctor`
 * selects `doctor`, `package-catalog` selects `catalog`), read from the alias
 * table dispatch itself uses, or `undefined` for any other command.
 */
/**
 * The lifecycle root or dashed alias a whitespace-free command spells, folded
 * as SDK dispatch folds action names (`package_manage` is `package-manage`), so
 * the public helpers judge an SDK spelling as dispatch runs it. A
 * space-delimited CLI path keeps its spelling, since its verb is forced, and
 * any command that folds to no lifecycle action is returned unchanged.
 */
export function lifecycleCommandSpelling(normalizedCommand: string): string {
  if (/\s/u.test(normalizedCommand)) return normalizedCommand;
  const folded = normalizeActionName(normalizedCommand);
  return LIFECYCLE_ROOTS.has(folded) || lifecycleAliasDefaults(folded) !== undefined ? folded : normalizedCommand;
}

function lifecycleAliasDefaults(normalizedCommand: string): Readonly<Record<string, unknown>> | undefined {
  const alias = Object.hasOwn(SDK_ACTION_ALIASES, normalizedCommand) ? SDK_ACTION_ALIASES[normalizedCommand]! : undefined;
  return alias !== undefined && (alias.action === "extension" || alias.action === "package") ? alias.options : undefined;
}

/**
 * The options a lifecycle call dispatches with: a dashed alias's default verb
 * beneath the caller's options, with each published key's nested snake_case
 * spelling renamed as SDK alias resolution renames it, so a call
 * is classified by the verb left after caller overrides (`extension-doctor`
 * with `{ doctor: false, manage: true }` reads installed package state).
 * Surface resolution and the hybrid mutation guard both read this, so the
 * public helpers judge a dashed alias the way a dispatched call is judged.
 * The space-delimited CLI subcommands force their verb instead and stay
 * classified by spelling. Other commands keep their options.
 */
export function dispatchedLifecycleOptions(normalizedCommand: string, options: Record<string, unknown>): Record<string, unknown> {
  const command = lifecycleCommandSpelling(normalizedCommand);
  const defaults = lifecycleAliasDefaults(command);
  return defaults === undefined ? options : { ...defaults, ...canonicalLifecycleAliasOptions(command, options) };
}

/** Paths of two words that are commands of pm on a read surface; an extension that replaces one keeps its surface. */
export const NATIVE_READ_SUBCOMMANDS: ReadonlySet<string> = new Set(["files discover", "files lookup"]);

/**
 * The options read-output admission and finalization judge a call by: a
 * lifecycle alias's {@link dispatchedLifecycleOptions}, and for the CLI
 * `files discover` subcommand the options as its handler reads them: always
 * the discovery branch (`discover: true`, never `lookupPath`, which the
 * subcommand does not consult) and `apply` as `Boolean(apply)`, as
 * runFilesDiscoverAction coerces it. The CLI `files lookup` subcommand always
 * runs the lookup branch, which writes nothing and reads no mutation option, so
 * it is judged with a non-empty `lookupPath` (the subcommand looks up its
 * positional operand; nothing here reads the value). Both stages read this, so
 * they judge one call alike.
 */
export function dispatchedReadOptions(normalizedCommand: string, options: Record<string, unknown>, nativeHandler = true): Record<string, unknown> {
  // The forced branches are the native subcommands'; an extension handler on the path reads its options its own way.
  if (nativeHandler && normalizedCommand === "files discover") return { ...options, lookupPath: undefined, discover: true, apply: Boolean(options.apply) };
  // Lookup takes precedence over discovery in resolveFilesActionRoute, so a non-empty lookupPath alone selects it.
  if (nativeHandler && normalizedCommand === "files lookup") return { ...options, lookupPath: ["<operand>"] };
  return dispatchedLifecycleOptions(normalizedCommand, options);
}

/** Resolve native read aliases without consulting request-local extension state. */
export function resolveNativeReadOutputSurface(normalizedCommand: string, options: Record<string, unknown> = {}): NativeReadOutputSurface | undefined {
  const lifecycle = lifecycleCommandSpelling(normalizedCommand);
  if (LIFECYCLE_ROOTS.has(lifecycle)) return resolveLifecycleRootReadSurface(options);
  if (lifecycleAliasDefaults(lifecycle) !== undefined) {
    return resolveLifecycleRootReadSurface(dispatchedLifecycleOptions(lifecycle, options));
  }
  const root = PACKAGE_CATALOG_SPELLINGS.has(normalizedCommand)
    ? "package-catalog"
    : PACKAGE_MANAGE_SPELLINGS.has(normalizedCommand)
      ? "package-manage"
      : normalizedCommand.split(" ")[0]!;
  const normalized = root.startsWith("list-")
    ? "list"
    : root === "ctx"
      ? "context"
      : root;
  return PM_READ_OUTPUT_SURFACES.includes(normalized as (typeof PM_READ_OUTPUT_SURFACES)[number])
    ? (normalized as NativeReadOutputSurface)
    : undefined;
}

/** Build compatibility include modes without invoking runtime registry discovery. */
export function readOutputIncludeModeOptionsForSurface(surface: string): ReadonlyMap<string, string> {
  return new Map(
    (LEGACY_FLAGS_BY_COMMAND[surface]?.include ?? [])
      .filter(
        (flag) =>
          !VALUE_BEARING_INCLUDE_ALIASES.has(flag) &&
          BEHAVIOR_PRESERVING_MIGRATION_HINTS[flag] === undefined,
      )
      .map((flag) => [flagSelector(flag), optionKey(flag)] as const),
  );
}

/** Convert a dashed CLI flag to the camel-case key accepted by command option records. */
export function optionKey(flag: string): string {
  return flag
    .slice(2)
    .replace(/-([a-z])/gu, (_, character: string) => character.toUpperCase());
}
