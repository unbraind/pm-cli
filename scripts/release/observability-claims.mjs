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

/**
 * Read the complete item population of a repository's tracker with its
 * terminal statuses, the ones among them that mean dropped work, and the
 * tracker root the items came from, so a later write can name the same tracker.
 */
export async function readTrackerItems(repositoryRoot = repoRoot) {
  const pmRoot = resolvePmRoot(repositoryRoot);
  const context = await createAssuranceWorkspaceContext(pmRoot, {
    strict_read: true,
    include_history: false,
    resolve_tree: false,
  });
  // The workspace context always resolves both status lists from the status registry.
  return {
    pm_root: pmRoot,
    items: context.items,
    terminal_statuses: context.terminal_statuses,
    canceled_statuses: context.terminal_canceled_statuses,
  };
}

function claimRow(row) {
  return {
    short_id: row.issue_id,
    claim: row.claim,
    // Items still being worked come first, so the cut keeps the active owner.
    items: row.items.slice(0, MAX_CLAIM_ITEMS).map((item) => ({
      id: item.item_id,
      status: item.status,
      terminal: item.terminal,
      dispositioned: item.dispositioned,
    })),
    items_total: row.items.length,
  };
}

/** A failure as text that is safe to read from any thrown value. */
function failureReason(error) {
  try {
    return error instanceof Error ? error.message : String(error);
  } catch {
    return "the failure has no readable message";
  }
}

/**
 * Say who answers for each issue id. Never throws: an unreadable tracker, or
 * ids that are not a list, yield `checked: false` and the reason, because the
 * caller's verdict must not depend on the tracker being readable. At most
 * `MAX_CLAIM_ROWS` rows are returned, each naming at most `MAX_CLAIM_ITEMS`
 * items.
 */
export async function readObservabilityClaims(system, issueIds, options = {}) {
  try {
    if (issueIds.length === 0) {
      return { checked: true, warning: null, rows: [] };
    }
    const tracker = await (options?.readTracker ?? readTrackerItems)(
      options?.repositoryRoot,
    );
    const rows = classifyObservabilityIssueClaims(
      tracker.items,
      tracker.terminal_statuses,
      system,
      issueIds,
      tracker.canceled_statuses,
    );
    return {
      checked: true,
      warning: null,
      rows: rows.slice(0, MAX_CLAIM_ROWS).map((row) => claimRow(row)),
    };
  } catch (error) {
    return {
      checked: false,
      warning: `Tracker claims unavailable: ${failureReason(error)}`.slice(
        0,
        MAX_WARNING_LENGTH,
      ),
      rows: [],
    };
  }
}
