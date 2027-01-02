/**
 * @module sdk/command-suggestions
 *
 * Provides deterministic, agent-oriented command suggestion ranking. Semantic
 * verb aliases rank first, bounded edit distance second, and substring matches
 * last so `log` never prefers `catalog` over item history commands.
 */
import { levenshteinDistanceWithinLimit } from "../../core/shared/levenshtein.js";
import { PM_COMMAND_ALIAS_CONTRACTS, resolvePmCommandAlias, resolvePmCommandOperation } from "../cli-contracts/command-aliases.js";
import { ownValue } from "../../core/shared/primitives.js";

/** Resolve the longest exact misplaced suffix under registered namespaces only when one canonical command owns it. */
export function resolveMisnestedCommandPath(
  unknownPath: string,
  availablePaths: readonly string[],
): string | undefined {
  const tokens = unknownPath.trim().split(/\s+/u);
  if (tokens.length < 2 || availablePaths.includes(tokens.join(" "))) return undefined;
  for (let namespaceLength = 1; namespaceLength < tokens.length; namespaceLength += 1) {
    if (!availablePaths.includes(tokens.slice(0, namespaceLength).join(" "))) return undefined;
    const suffix = tokens.slice(namespaceLength).join(" ");
    const alias = resolvePmCommandAlias(suffix);
    const candidates = new Set(availablePaths
      .filter((candidate) => candidate === suffix || candidate.endsWith(` ${suffix}`) || candidate === alias?.canonical)
      .map((candidate) => resolvePmCommandAlias(candidate)?.canonical ?? candidate)
      .filter((candidate) => availablePaths.includes(candidate)));
    if (candidates.size > 0) return candidates.size === 1 ? [...candidates][0] : undefined;
  }
  return undefined;
}

const COMMAND_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  add: ["create", "append"],
  fetch: ["get"],
  inspect: ["get", "health"],
  log: ["history", "comments", "notes"],
  ls: ["list"],
  pause: ["release"],
  read: ["get"],
  remove: ["delete"],
  rm: ["delete"],
  show: ["get"],
  start: ["start-task"],
};

/** Score one command path for a guessed command token; lower is better. */
export function scoreCommandPathMatch(
  commandPath: string,
  queryToken: string,
): number {
  const normalizedPath = commandPath.trim().toLowerCase();
  const normalizedToken = queryToken.trim().toLowerCase();
  if (normalizedToken.length === 0) return Number.POSITIVE_INFINITY;
  const segments = normalizedPath.split(" ");
  const semanticIndex =
    ownValue(COMMAND_SYNONYMS, normalizedToken)?.indexOf(resolvePmCommandOperation(normalizedPath));
  if (semanticIndex !== undefined && semanticIndex >= 0) return semanticIndex;
  if (normalizedPath === normalizedToken) return 10;
  if (segments.includes(normalizedToken)) return 11;
  if (segments.some((segment) => segment.startsWith(normalizedToken)))
    return 12;
  const maxDistance = normalizedToken.length >= 5 ? 2 : 1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const segment of segments) {
    const distance = levenshteinDistanceWithinLimit(
      segment,
      normalizedToken,
      maxDistance,
    );
    if (distance !== null) bestDistance = Math.min(bestDistance, distance);
  }
  if (Number.isFinite(bestDistance)) return 20 + bestDistance;
  if (normalizedPath.includes(normalizedToken)) return 30;
  return Number.POSITIVE_INFINITY;
}

/** Rank available command paths for one guessed token. */
export function rankCommandPaths(
  commandPaths: string[],
  queryToken: string,
): string[] {
  return commandPaths
    .map((path) => ({ path, score: scoreCommandPathMatch(path, queryToken) }))
    .filter((entry) => Number.isFinite(entry.score))
    .sort((left, right) => {
      if (left.score !== right.score) return left.score - right.score;
      if (left.path === right.path) return 0;
      return left.path < right.path ? -1 : 1;
    })
    .map((entry) => entry.path);
}

/**
 * Replace migration-only prefixes with installed canonical paths and required flags.
 * A query token prefers known semantic matches over weaker spelling guesses after
 * unavailable replacements have been removed.
 */
export function canonicalizeCommandSuggestions(
  candidates: readonly string[],
  availablePaths: readonly string[],
  queryToken?: string,
): string[] {
  const available = new Set(availablePaths);
  const aliases = PM_COMMAND_ALIAS_CONTRACTS
    .filter((alias) => alias.lifecycle === "deprecated")
    .slice().sort((left, right) => right.alias.length - left.alias.length);
  const preferred: string[] = [];
  const resolved = candidates.flatMap((candidate) => {
    const alias = aliases.find((entry) => candidate === entry.alias || candidate.startsWith(`${entry.alias} `));
    let canonical = candidate;
    if (alias) {
      const suffix = candidate.slice(alias.alias.length);
      if (!available.has(`${alias.canonical}${suffix}`)) return [];
      canonical = `${alias.canonical_argv.join(" ")}${suffix}`;
    }
    if (queryToken !== undefined && scoreCommandPathMatch(candidate, queryToken) < 10) preferred.push(canonical);
    return [canonical];
  });
  return [...new Set(preferred.length > 0 ? preferred : resolved)];
}
