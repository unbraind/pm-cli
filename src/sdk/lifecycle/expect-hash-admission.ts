/**
 * @module sdk/lifecycle/expect-hash-admission
 *
 * Which command paths admit an expected-revision guard (`--expect-hash`). The
 * runtime refusal (`assertExpectHashAdmissible`) and per-command discovery
 * (`pm contracts`, `pm help --json`; pm-6vk110) both read this predicate, so a
 * contract never advertises a guard the command refuses.
 */
import { PM_EXPECT_HASH_ACTIONS, PM_TOOL_ACTIONS } from "../cli-contracts/enum-contracts.js";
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
 * Whether a command path admits `--expect-hash`. A native action admits it only
 * when it can write an existing item (`PM_EXPECT_HASH_ACTIONS`): reads refuse
 * it, and so do native writers that create new items or write only settings
 * and caches (`create`, `copy`, `config`, `gc`, `profile`; pm-oehf5s). A
 * statically dispatched inventory and a read-only subcommand of a writer root
 * refuse it too. Extension and package actions stay admitted because only
 * their handlers know whether they write.
 */
export function isExpectHashAdmissibleAction(path: string): boolean {
  const normalized = path.trim().replace(/\s+/gu, " ");
  if (STATIC_INVENTORY_COMMAND_PATHS.has(normalized) || READ_ONLY_NATIVE_SUBCOMMANDS.has(normalized)) return false;
  const action = resolveExpectHashAction(path);
  return !NATIVE_ACTIONS.has(action) || PM_EXPECT_HASH_ACTIONS.has(action);
}
