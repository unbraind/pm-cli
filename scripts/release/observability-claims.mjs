/**
 * @module scripts/release/observability-claims
 *
 * Reads the tracker and says which items claim a set of observability issues.
 * The release gate reports the claims beside its blocking issues. It never
 * reads them for its verdict, so a join cannot waive an issue.
 */
import {
  classifyObservabilityIssueClaims,
  createAssuranceWorkspaceContext,
  resolvePmRoot,
} from "../../dist/sdk/index.js";
import { repoRoot } from "./utils.mjs";

/** Most claim rows a report carries. */
export const MAX_CLAIM_ROWS = 25;
/** Most claiming items a claim row names; `items_total` keeps the true count. */
export const MAX_CLAIM_ITEMS = 5;

const MAX_WARNING_LENGTH = 300;

/** Read the complete item population and the terminal statuses of a repository's tracker. */
export async function readTrackerItems(repositoryRoot = repoRoot) {
  const context = await createAssuranceWorkspaceContext(
    resolvePmRoot(repositoryRoot),
    { strict_read: true, include_history: false, resolve_tree: false },
  );
  // The workspace context always resolves the terminal statuses from the status registry.
  return { items: context.items, terminal_statuses: context.terminal_statuses };
}

function claimRow(row) {
  return {
    short_id: row.issue_id,
    claim: row.claim,
    items: row.items.slice(0, MAX_CLAIM_ITEMS).map((item) => ({
      id: item.item_id,
      status: item.status,
      dispositioned: item.dispositioned,
    })),
    items_total: row.items.length,
  };
}

/**
 * Say who answers for each issue id. Never throws: an unreadable tracker
 * yields `checked: false` and the reason, because the caller's verdict must
 * not depend on the tracker being readable.
 */
export async function readObservabilityClaims(system, issueIds, options = {}) {
  if (issueIds.length === 0) {
    return { checked: true, warning: null, rows: [] };
  }
  try {
    const tracker = await (options.readTracker ?? readTrackerItems)(
      options.repositoryRoot,
    );
    const rows = classifyObservabilityIssueClaims(
      tracker.items,
      tracker.terminal_statuses,
      system,
      issueIds,
    );
    return {
      checked: true,
      warning: null,
      rows: rows.slice(0, MAX_CLAIM_ROWS).map((row) => claimRow(row)),
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      checked: false,
      warning: `Tracker claims unavailable: ${reason}`.slice(
        0,
        MAX_WARNING_LENGTH,
      ),
      rows: [],
    };
  }
}
