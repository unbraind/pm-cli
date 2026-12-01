/**
 * @module sdk/lifecycle/expect-hash-admission
 *
 * Which command paths admit an expected-revision guard (`--expect-hash`). The
 * runtime refusal (`assertExpectHashAdmissible`) and per-command discovery
 * (`pm contracts`, `pm help --json`; pm-6vk110) both read this predicate, so a
 * contract never advertises a guard the command refuses.
 */
import { PM_EXPECT_HASH_ACTIONS, PM_TOOL_ACTIONS } from "../cli-contracts/enum-contracts.js";
import { isMutationAction } from "../mutation-guard.js";

const NATIVE_ACTIONS: ReadonlySet<string> = new Set(PM_TOOL_ACTIONS);

/** The native action a CLI path names (`package catalog` is `package-catalog`), else the path itself. */
export function resolveExpectHashAction(path: string): string {
  const hyphenated = path.trim().replace(/\s+/gu, "-");
  return NATIVE_ACTIONS.has(hyphenated) ? hyphenated : path;
}

/**
 * Whether a command path admits `--expect-hash`. A native action that never
 * writes items refuses it (`deps` is a conditional mutation in the history
 * inventory, but only reads). Extension and package actions stay admitted
 * because only their handlers know whether they write.
 */
export function isExpectHashAdmissibleAction(path: string): boolean {
  const action = resolveExpectHashAction(path);
  return !(NATIVE_ACTIONS.has(action) && (!isMutationAction(action) || action === "deps") && !PM_EXPECT_HASH_ACTIONS.has(action));
}
