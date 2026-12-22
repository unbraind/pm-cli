/**
 * @module sdk/governance/validate-combined-tags
 *
 * Finds stored tags that hold a semicolon in `pm validate --check-metadata`
 * (GH-1882). Such a tag is usually a list copied from compact output and
 * stored as one tag, which no exact tag filter matches. Each row carries the
 * command that splits it.
 */
import { renderPmCommand } from "../../core/shared/command-line.js";

/** Bounded number of item rows reported without `--verbose`. */
const COMBINED_TAG_ROW_LIMIT = 5;

/** One item that stores at least one combined tag. */
export interface CombinedTagRow {
  /** Item id. */
  id: string;
  /** Stored tags that hold a semicolon. */
  tags: string[];
  /** Command that stores the same list as separate tags. */
  fix_command: string;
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

/** Restate a stored list with each combined tag split; JSON whenever plain text would change a tag or read as a clear. */
function splitCombinedTags(tags: readonly string[]): string {
  const separate = [...new Set(tags.flatMap((tag) => tag.split(";")).map((tag) => tag.trim()).filter(Boolean))];
  const plain = separate.length > 1 && separate.every((tag) => /^[\w:./#@+-]+$/u.test(tag));
  return plain ? separate.join(",") : JSON.stringify(separate);
}

/** Summarize every item that stores a combined tag, or return undefined when none does. */
export function summarizeCombinedTags(
  items: readonly { id: string; tags?: unknown }[],
  verboseDiagnostics: boolean,
  scopeArgs: readonly string[] = [],
): CombinedTagSummary | undefined {
  const rows: CombinedTagRow[] = [];
  for (const item of items) {
    const tags = Array.isArray(item.tags) ? item.tags.filter((tag): tag is string => typeof tag === "string") : [];
    const combined = tags.filter((tag) => tag.includes(";"));
    if (combined.length === 0) continue;
    rows.push({
      id: item.id,
      tags: combined,
      fix_command: renderPmCommand([...scopeArgs, "update", item.id, `--tags=${splitCombinedTags(tags)}`]),
    });
  }
  if (rows.length === 0) return undefined;
  const shown = verboseDiagnostics ? rows : rows.slice(0, COMBINED_TAG_ROW_LIMIT);
  return {
    details: { items: rows.length, rows: shown, truncated: shown.length < rows.length },
    warning: `validate_metadata_combined_tags:${rows.length}`,
  };
}
