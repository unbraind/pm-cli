/**
 * @module sdk/governance/validate-combined-tags
 *
 * Finds stored tags that hold a semicolon in `pm validate --check-metadata`
 * (GH-1882). Such a tag is usually a list copied from compact output and
 * stored as one tag, which no exact tag filter matches. Each row carries the
 * command that splits it.
 */
import { EXPLICIT_ITEM_ID_PATTERN } from "../../core/item/id.js";
import { renderPmCommand } from "../../core/shared/command-line.js";

/** Bounded number of item rows reported without `--verbose`. */
const COMBINED_TAG_ROW_LIMIT = 5;

/** One item that stores at least one combined tag. */
export interface CombinedTagRow {
  /** Item id. */
  id: string;
  /** Stored tags that hold a semicolon. */
  tags: string[];
  /** Command that replaces the combined tags with their parts and leaves the other tags alone; absent when it might miss. */
  fix_command?: string;
}

/** The combined-tag summary attached to the metadata check. */
export interface CombinedTagSummary {
  /** Details merged into the metadata check under `combined_tags`. */
  details: {
    /** Number of items that store a combined tag. */
    items: number;
    /** Bounded rows, or every row with verbose diagnostics. */
    rows: CombinedTagRow[];
    /** True when rows were bounded. */
    truncated: boolean;
  };
  /** Warning token `validate_metadata_combined_tags:<items>`. */
  warning: string;
}

/** Arguments that replace combined tags with their parts; other tags are not restated, so a concurrent edit survives. */
function splitTagArguments(combined: readonly string[]): string[] {
  const parts = [...new Set(combined.flatMap((tag) => tag.split(";")).map((tag) => tag.trim()).filter(Boolean))];
  const list = parts.every((tag) => /^[\w:./#@+-]+$/u.test(tag)) ? parts.join(",") : JSON.stringify(parts);
  return [`--remove-tags=${JSON.stringify(combined)}`, ...(parts.length === 0 ? [] : [`--add-tags=${list}`])];
}

/**
 * Whether a printed repair is certain to reach this item with these tags. An id outside pm's own form, or one another
 * item shares or prefixes, can resolve to that other item; a tag with shell metacharacters does not survive every launcher.
 */
function isRepairCertain(id: string, combined: readonly string[], items: readonly { id: string }[]): boolean {
  return EXPLICIT_ITEM_ID_PATTERN.test(id)
    && combined.every((tag) => /^[\w:./#@+;, -]+$/u.test(tag))
    && items.filter((other) => other.id.toLowerCase() === id || other.id.toLowerCase().endsWith(`-${id}`)).length === 1;
}

/** Summarize every item that stores a combined tag, or return undefined when none does. */
export function summarizeCombinedTags(
  items: readonly { id: string; tags?: unknown }[],
  verboseDiagnostics: boolean,
  scopeArgs: readonly string[] | null = [],
): CombinedTagSummary | undefined {
  const rows: CombinedTagRow[] = [];
  for (const item of items) {
    const tags = Array.isArray(item.tags) ? item.tags.filter((tag): tag is string => typeof tag === "string") : [];
    const combined = tags.filter((tag) => tag.includes(";"));
    if (combined.length === 0) continue;
    // `pm update many` is the bulk command, so an imported item with that id is addressed as `#many`.
    rows.push({
      id: item.id,
      tags: combined,
      ...(scopeArgs === null || !isRepairCertain(item.id, combined, items) ? {} : { fix_command: renderPmCommand([...scopeArgs, "update", item.id === "many" ? "#many" : item.id, ...splitTagArguments(combined)]) }),
    });
  }
  if (rows.length === 0) return undefined;
  const shown = verboseDiagnostics ? rows : rows.slice(0, COMBINED_TAG_ROW_LIMIT);
  return {
    details: { items: rows.length, rows: shown, truncated: shown.length < rows.length },
    warning: `validate_metadata_combined_tags:${rows.length}`,
  };
}
