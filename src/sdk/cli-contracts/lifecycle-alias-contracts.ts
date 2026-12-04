/**
 * @module sdk/cli-contracts/lifecycle-alias-contracts
 *
 * Strict parameter contracts of the dashed lifecycle aliases
 * (`extension-manage`, `package-doctor`, …) and the nested-option spelling
 * rule they share. This module imports no other runtime module, so SDK dispatch,
 * read-output admission and output finalization read one mapping without
 * loading the tool-schema graph (pm-yjjo4l).
 */
import type { PmActionSchemaContract } from "./tool-schema.js";

/** The strict contracts of one lifecycle family's dashed aliases; the family root keeps its contract in tool-schema. */
export function managedLifecycleAliasSchemaContracts(
  prefix: "extension" | "package",
): Record<string, PmActionSchemaContract> {
  return {
    [`${prefix}-init`]: {
      required: ["target"],
      optional: [
        "scope",
        "capability",
        ...(prefix === "package" ? ["declarative"] : []),
      ],
    },
    [`${prefix}-install`]: {
      optional: ["target", "github", "scope", "ref", "dryRun"],
      anyOfRequired: [["target"], ["github"]],
    },
    [`${prefix}-uninstall`]: { required: ["target"], optional: ["scope"] },
    [`${prefix}-explore`]: { optional: ["scope", "fields"] },
    [`${prefix}-manage`]: {
      optional: ["scope", "runtimeProbe", "fixManagedState", "offline", "fields"],
    },
    [`${prefix}-describe`]: {
      optional: ["target", "scope", "markdown", "output"],
    },
    [`${prefix}-reload`]: { optional: ["scope", "watch"] },
    [`${prefix}-doctor`]: {
      optional: [
        "scope",
        "detail",
        "trace",
        "fixManagedState",
        "isolated",
        "ignoreGlobal",
        "strictExit",
        "failOnWarn",
      ],
    },
    [`${prefix}-catalog`]: { optional: ["scope", "fields"] },
    [`${prefix}-adopt`]: {
      required: ["target"],
      optional: ["scope", "github", "ref"],
    },
    [`${prefix}-adopt-all`]: { optional: ["scope"] },
    [`${prefix}-activate`]: { required: ["target"], optional: ["scope"] },
    [`${prefix}-deactivate`]: { required: ["target"], optional: ["scope"] },
  };
}

const LIFECYCLE_ALIAS_SCHEMA_CONTRACTS: Readonly<Record<string, PmActionSchemaContract>> = Object.freeze({
  ...managedLifecycleAliasSchemaContracts("extension"),
  ...managedLifecycleAliasSchemaContracts("package"),
});

/** The published, non-target keys of a dashed lifecycle alias's strict contract; none for any other action. */
export function lifecycleAliasPublishedKeys(alias: string): string[] {
  if (!Object.hasOwn(LIFECYCLE_ALIAS_SCHEMA_CONTRACTS, alias)) return [];
  const contract = LIFECYCLE_ALIAS_SCHEMA_CONTRACTS[alias]!;
  return [contract.required, contract.optional].flatMap((keys) => keys ?? []).filter((key) => key !== "target");
}

/**
 * Nested keys the lifecycle handler reads as the same operand as a published
 * key: `gh` supplies the GitHub source exactly as `github` does, and the
 * handler (`resolveGithubOption`) reads either only as a non-blank string.
 */
const LIFECYCLE_OPTION_SYNONYMS: Readonly<Record<string, readonly string[]>> = Object.freeze({ github: ["gh"] });

/**
 * The option keys a lifecycle verb with no alias contract of its own reads,
 * declared from its handler until that alias is published (pm-yjjo4l):
 * `migrate` reads `dryRun` (runExtensionMigrateAction) and the scope
 * selectors (resolveScope), and nothing else of the family root's contract,
 * such as `ref`. A spec pins that every selector verb without an alias
 * contract has an entry here.
 */
export const LIFECYCLE_UNALIASED_VERB_KEYS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  migrate: Object.freeze(["dryRun", "scope", "project", "local", "global"]),
});

/**
 * Published lifecycle keys that never change an SDK result: the describe file
 * flags (`markdown`, `output`), which the SDK handler never reads, and the
 * doctor exit flags (`strictExit`, `failOnWarn`), which it reads only to refuse
 * them beside another verb; only the CLI wrapper applies them (pm-yjjo4l). A
 * call that dispatches another alias's verb never inherits them as honoured, so
 * the MCP warning still says they have no effect (Codex review round 41 of PR
 * #1815).
 */
export const LIFECYCLE_CLI_ONLY_KEYS: ReadonlySet<string> = new Set(["markdown", "output", "strictExit", "failOnWarn"]);

/**
 * Whether nested options already supply a published key, under its own name
 * or a synonym the handler reads. A key with synonyms is supplied only by a
 * non-blank string, as the handler reads it; any other key by any defined value.
 */
export function lifecycleNestedOptionSupplied(key: string, nested: Readonly<Record<string, unknown>>): boolean {
  const synonyms = LIFECYCLE_OPTION_SYNONYMS[key];
  if (synonyms === undefined) return nested[key] !== undefined;
  return [key, ...synonyms].some((name) => {
    const value = nested[name];
    return typeof value === "string" && value.trim().length > 0;
  });
}

/** The synonyms the lifecycle handler reads for any of `keys` (`gh` for `github`). */
export function lifecycleOptionSynonyms(keys: readonly string[]): string[] {
  return keys.flatMap((key) => LIFECYCLE_OPTION_SYNONYMS[key] ?? []);
}

/** The snake_case spelling of a camelCase option key. */
export function snakeCaseOptionKey(key: string): string {
  return key.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);
}

/**
 * A dashed lifecycle alias's nested options with each published key's
 * snake_case spelling (`fix_managed_state`) renamed to the camelCase key the
 * handler reads; an explicit camelCase value wins. Options of any other action
 * are returned as given. Dispatch, read-output admission and finalization all
 * call this, so they judge one spelling of a call alike.
 */
export function canonicalLifecycleAliasOptions(alias: string, nested: Record<string, unknown>): Record<string, unknown> {
  const published = lifecycleAliasPublishedKeys(alias);
  if (published.length === 0) return nested;
  const canonical = { ...nested };
  for (const key of published) {
    const snakeKey = snakeCaseOptionKey(key);
    if (canonical[key] === undefined && canonical[snakeKey] !== undefined) canonical[key] = canonical[snakeKey];
  }
  return canonical;
}
