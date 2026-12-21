/**
 * @module core/schema/status-token
 *
 * Owns the canonical bounded status-token normalization primitive used by
 * schema files, runtime registries, workflows, and package-facing SDK helpers.
 */
import { evictOldestMemoEntries } from "../shared/memo.js";

const STATUS_TOKEN_MEMO_MAX_ENTRIES = 2_000;
const statusTokenMemo = new Map<string, string>();

/** Lowercase a status token and collapse whitespace or hyphen runs to one underscore. */
export function normalizeStatusToken(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }
  const memoized = statusTokenMemo.get(value);
  if (memoized !== undefined) {
    return memoized;
  }
  const normalized = value
    .trim()
    .toLowerCase()
    .replaceAll(/[\s-]+/g, "_");
  if (statusTokenMemo.size >= STATUS_TOKEN_MEMO_MAX_ENTRIES) {
    evictOldestMemoEntries(statusTokenMemo);
  }
  statusTokenMemo.set(value, normalized);
  return normalized;
}

/** Spellings pm accepts for a built-in status besides its id, keyed by their normalized status token. */
export const BUILTIN_STATUS_SPELLINGS: Readonly<Record<string, string>> = Object.freeze({ cancelled: "canceled" });

/**
 * The registered status a normalized token names: the status that declares the token, else, for a built-in spelling no
 * status declares (`cancelled` for `canceled`), the status the built-in name resolves to. The spelling stays free for a
 * status to declare, and only own spellings count, so an undeclared `constructor` names no status. Every reader that
 * resolves a status token (inputs, workflow roles, transition rules, removal warnings) calls this one rule, so they all
 * name the status a write persists (pm-bivcrl).
 */
export function resolveStatusTokenId(aliasToId: ReadonlyMap<string, string> | undefined, token: string): string | undefined {
  const declared = aliasToId?.get(token);
  if (declared !== undefined || !Object.hasOwn(BUILTIN_STATUS_SPELLINGS, token)) return declared;
  return aliasToId?.get(BUILTIN_STATUS_SPELLINGS[token]!);
}
