/**
 * @module sdk/lifecycle/expect-hash-admission
 *
 * Which command paths admit an expected-revision guard (`--expect-hash`). The
 * runtime refusal (`assertExpectHashAdmissible`) and per-command discovery
 * (`pm contracts`, `pm help --json`; pm-6vk110) both read this predicate, so a
 * contract never advertises a guard the command refuses.
 */
import { PM_EXPECT_HASH_ACTIONS, PM_EXPECT_HASH_CONDITIONAL_ACTIONS, PM_EXPECT_HASH_HANDLER_DECIDED_ACTIONS, PM_EXPECT_HASH_SCHEMA_SUBCOMMANDS, PM_TOOL_ACTIONS } from "../cli-contracts/enum-contracts.js";
import { STATIC_INVENTORY_COMMAND_PATHS } from "../cli-contracts/flag-contracts.js";

const NATIVE_ACTIONS: ReadonlySet<string> = new Set(PM_TOOL_ACTIONS);

/**
 * Read-only subcommands of a writer root: they classify as no native action of
 * their own, so they are named here (`files lookup` only queries links;
 * CodeRabbit review of PR #1807).
 */
const READ_ONLY_NATIVE_SUBCOMMANDS: ReadonlySet<string> = new Set(["files lookup", "item files lookup"]);

/**
 * The native action a CLI path names (`package catalog` is `package-catalog`),
 * else the path itself. The `packages` root is Commander's alias of `package`,
 * so it classifies as the action the runtime dispatches.
 */
export function resolveExpectHashAction(path: string): string {
  const hyphenated = path.trim().replace(/^packages(?=\s|$)/u, "package").replace(/\s+/gu, "-");
  return NATIVE_ACTIONS.has(hyphenated) ? hyphenated : path;
}

/**
 * The action an SDK or MCP call's guard is judged on: the caller's own action
 * name when it is native, since an alias such as `package-catalog` names its
 * operation exactly as `pm package catalog` does, else the action it resolves
 * to (an extension action, or a non-native shorthand such as `ctx`).
 */
export function resolveExpectHashCallAction(requested: string | undefined, resolved: string): string {
  return requested !== undefined && NATIVE_ACTIONS.has(requested) ? requested : resolved;
}

/**
 * Schema subcommands that write existing items through the guarded item-write
 * path: the migrations (`sdk/schema-migration.ts`) and `policy-approve`, which
 * records an approval in the item's history (`sdk/governance/workflow-policy.ts`).
 * Its other subcommands write settings or the policy registry only.
 */
const ITEM_REWRITING_SCHEMA_SUBCOMMANDS: readonly string[] = PM_EXPECT_HASH_SCHEMA_SUBCOMMANDS;

/**
 * Whether a command path admits `--expect-hash` in at least one mode, the
 * answer discovery publishes. A native action admits it when it can write an
 * existing item (`PM_EXPECT_HASH_ACTIONS`), and `schema` does in its item
 * rewriting migrations and policy approvals; reads refuse it, and so do native writers that create
 * new items or write only settings and caches (`create`, `copy`, `config`,
 * `gc`, `profile`; pm-oehf5s). A statically dispatched inventory and a
 * read-only subcommand of a writer root refuse it too. Extension and package
 * actions stay admitted because only their handlers know whether they write.
 */
export function isExpectHashAdmissibleAction(path: string): boolean {
  const normalized = path.trim().replace(/\s+/gu, " ");
  if (STATIC_INVENTORY_COMMAND_PATHS.has(normalized) || READ_ONLY_NATIVE_SUBCOMMANDS.has(normalized)) return false;
  const action = resolveExpectHashAction(path);
  return (
    !NATIVE_ACTIONS.has(action) ||
    PM_EXPECT_HASH_ACTIONS.has(action) ||
    PM_EXPECT_HASH_CONDITIONAL_ACTIONS.has(action) ||
    PM_EXPECT_HASH_HANDLER_DECIDED_ACTIONS.has(action)
  );
}

/**
 * Whether one invocation admits `--expect-hash`, the answer the runtime
 * enforces: as {@link isExpectHashAdmissibleAction}, except that `schema`
 * admits it only for the subcommands that rewrite existing items.
 */
export function isExpectHashAdmissibleInvocation(path: string, subcommand: unknown): boolean {
  if (!isExpectHashAdmissibleAction(path)) return false;
  return (
    resolveExpectHashAction(path) !== "schema" ||
    (typeof subcommand === "string" && ITEM_REWRITING_SCHEMA_SUBCOMMANDS.includes(subcommand.trim().toLowerCase()))
  );
}

/** The schema subcommands that admit the guard, for refusal guidance that names the same list. */
export function expectHashAdmittedSchemaSubcommands(): readonly string[] {
  return ITEM_REWRITING_SCHEMA_SUBCOMMANDS;
}

/** The mode condition discovery states beside an admitted guard, when the action admits it only in some modes. */
export function expectHashAdmissionCondition(path: string): string | undefined {
  return resolveExpectHashAction(path) === "schema"
    ? `Applies only to ${ITEM_REWRITING_SCHEMA_SUBCOMMANDS.join(", ")}, which write existing items.`
    : undefined;
}
