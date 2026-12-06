/**
 * @module sdk/query/context
 *
 * Implements the pm context command surface and its agent-facing runtime behavior.
 */
import path from "node:path";
import type { PmReadOutputMetadata } from "../read-output-contracts.js";
import { scanInProgressWork, type InProgressWorkScan } from "../governance/stale-work.js";
import {
  SETTINGS_DEFAULTS,
  EXIT_CODE,
  type GlobalOptions,
  PmCliError,
  compareTimestampStrings,
  nowIso,
  isTerminalStatus,
  normalizeStatusForRegistry,
  normalizeStatusInput,
  resolveRuntimeStatusRegistry,
  type RuntimeStatusRegistry,
  resolvePmRoot,
  readSettings,
  resolveAuthor,
  discoverExtensions,
  resolveItemTypeRegistry,
} from "../runtime-primitives.js";
import { getActiveExtensionRegistrations } from "../../core/extensions/index.js";
import {
  findApplicableUpdateObservation,
  findManagedRecordForInstallation,
  readExtensionUpdateObservations,
  readStrictManagedRecords,
  resolveObservedUpdateVersion,
} from "../extension/update-observations.js";
import { buildExtensionUpgradeHints } from "../extension/upgrade-hints.js";
import type { ItemTypeRegistry } from "../../core/item/type-registry.js";
import {
  collectDependencyBlockedIds,
  resolveItemBlockers,
  resolveItemExecutionRole,
  computeActionabilityReport,
} from "../actionability.js";
import type {
  ContextDepth,
  ContextSectionName,
  ContextSettings,
  ItemMetadata,
  ItemStatus,
  PmSettings,
} from "../../types/index.js";
import {
  CONTEXT_DEPTH_VALUES,
  CONTEXT_SECTION_VALUES,
} from "../../types/index.js";
import { parseIntegerLimit } from "./parsers.js";
import {
  runCalendar,
  type CalendarOptions,
  type CalendarRow,
} from "./calendar.js";
import { runList, type ListOptions } from "./list.js";
import {
  readRecentActivity,
  type ActivityHistoryReadReceipt,
  type CompactActivityEntry,
  type RecentActivityResult,
} from "./activity.js";
import {
  scoreContextCandidatesWithActiveExtensions,
  type ContextRelevanceContributions,
  type ContextRecencyEvidence,
  type ContextRelevanceReport,
  type ContextRelevanceSignalName,
} from "../context-relevance.js";
export { buildItemContextRelevanceCandidates } from "../context-relevance.js";
import {
  createQueryFingerprint,
  encodeQueryCursor,
  resolveQueryCursorStart,
  selectCursorSemanticOptions,
} from "../pagination.js";
import { rememberReadOutputFocusRows, refreshReadOutputDeliveredCounts } from "../read-output-rows.js";
import { CONTEXT_FLAG_CONTRACTS } from "../cli-contracts/flag-contracts.js";
import {
  packContextCandidates,
  type ContextPackingReport,
} from "../context-packing.js";
import {
  attachContextUsageServingReceipt,
  collectContextUsageDeliveredItemIds,
  readContextUsageAffinity,
  recordContextUsageServing,
} from "../context-usage.js";
import {
  readWorkspaceContextSignals,
  type ContextSignalStoreReadResult,
} from "../context-signal-store.js";
import {
  readWorkspaceMemory,
  selectWorkspaceMemory,
  type WorkspaceMemoryRollup,
} from "../workspace-memory.js";
import { detectAgentIdentity } from "../../core/shared/author.js";
import {
  readSessionState,
  semanticAttributionKey,
} from "../../core/session/session-state.js";
import { semanticAttributionAffinity } from "../context/semantic-session-attribution.js";

// ---------------------------------------------------------------------------
// Output format
// ---------------------------------------------------------------------------

/** Supported values accepted by the context output contract. */
export const CONTEXT_OUTPUT_VALUES = [
  "markdown",
  "toon",
  "json",
  "ndjson",
] as const;
/** Restricts context output format values accepted by command, SDK, and storage contracts. */
export type ContextOutputFormat = (typeof CONTEXT_OUTPUT_VALUES)[number];

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

/** Documents the context options payload exchanged by command, SDK, and package integrations. */
export interface ContextOptions {
  /** Value that configures or reports date for this contract. */
  date?: string;
  /** Value that configures or reports from for this contract. */
  from?: string;
  /** Value that configures or reports to for this contract. */
  to?: string;
  /** Value that configures or reports past for this contract. */
  past?: boolean;
  /** Schema type that determines the shape and validation rules for this value. */
  type?: string;
  /** Value that configures or reports tag for this contract. */
  tag?: string;
  /** Value that configures or reports priority for this contract. */
  priority?: string;
  /** Value that configures or reports assignee for this contract. */
  assignee?: string;
  /** Value that configures or reports assignee filter for this contract. */
  assigneeFilter?: string;
  /** Value that configures or reports sprint for this contract. */
  sprint?: string;
  /** Value that configures or reports release for this contract. */
  release?: string;
  /** Value that configures or reports limit for this contract. */
  limit?: string;
  /** Value that configures or reports max items for this contract. */
  maxItems?: string;
  /** Opaque cursor returned by a previous context focus page. */
  after?: string;
  /** Value that configures or reports format for this contract. */
  format?: string;
  /** Value that configures or reports depth for this contract. */
  depth?: string;
  /** Value that configures or reports fields for this contract. */
  fields?: string;
  /** Value that configures or reports section for this contract. */
  section?: string[];
  /** Value that configures or reports activity limit for this contract. */
  activityLimit?: string;
  /** Value that configures or reports stale threshold for this contract. */
  staleThreshold?: string;
  /** Value that configures or reports parent for this contract. */
  parent?: string;
  /** Value that configures or reports explain ranking for this contract. */
  explainRanking?: boolean;
  /** Maximum estimated tokens spent on ranked focus rows. */
  tokenBudget?: string | number;
  /** Omit tag arrays from every context focus-row collection. */
  noTags?: boolean;
  /** Omit the static installed extension health summary. */
  noExtensionHealth?: boolean;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Focus item (unchanged from original)
// ---------------------------------------------------------------------------

/** Documents the context focus item payload exchanged by command, SDK, and package integrations. */
export interface ContextFocusItem {
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Value that configures or reports title for this contract. */
  title: string;
  /** Schema type that determines the shape and validation rules for this value. */
  type: string;
  /** Lifecycle state reported for status. */
  status: ItemStatus;
  /** Value that configures or reports priority for this contract. */
  priority: number;
  /** Value that configures or reports order for this contract. */
  order: number | null;
  /** Value that configures or reports deadline for this contract. */
  deadline: string | null;
  /** Value that configures or reports assignee for this contract. */
  assignee: string | null;
  /** Value that configures or reports tags for this contract. */
  tags?: string[];
  /** Parent item whose identical tag set was folded out of this row. */
  tags_inherited?: string;
  /** ISO 8601 timestamp recording when updated occurred. */
  updated_at: string;
  /** Value that configures or reports parent for this contract. */
  parent: string | null;
  /** Value that configures or reports children total for this contract. */
  children_total?: number;
  /** Value that configures or reports children closed for this contract. */
  children_closed?: number;
  /** Value that configures or reports completion pct for this contract. */
  completion_pct?: number;
  /** True when lifecycle state or an unresolved dependency prevents action. */
  blocked?: true;
  /** Canonical unresolved blocker IDs; an empty array denotes lifecycle-only blocking. */
  blocker_ids?: string[];
}

/** Compact agenda reference used when the corresponding item is already present in a focus section. */
export type ContextAgendaEvent =
  | CalendarRow
  | (Pick<CalendarRow, "at" | "date" | "kind" | "item_id"> & {
      reference_only: true;
      reminder_text?: string | null;
      event_title?: string | null;
      event_recurring?: boolean | null;
    });

// ---------------------------------------------------------------------------
// Section data types
// ---------------------------------------------------------------------------

/** Documents the hierarchy child payload exchanged by command, SDK, and package integrations. */
export interface HierarchyChild {
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Value that configures or reports title for this contract. */
  title: string;
  /** Schema type that determines the shape and validation rules for this value. */
  type: string;
  /** Lifecycle state reported for status. */
  status: ItemStatus;
  /** Value that configures or reports children total for this contract. */
  children_total: number;
  /** Value that configures or reports children closed for this contract. */
  children_closed: number;
}

/** Documents the hierarchy node payload exchanged by command, SDK, and package integrations. */
export interface HierarchyNode {
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Value that configures or reports title for this contract. */
  title: string;
  /** Schema type that determines the shape and validation rules for this value. */
  type: string;
  /** Lifecycle state reported for status. */
  status: ItemStatus;
  /** Value that configures or reports children total for this contract. */
  children_total: number;
  /** Value that configures or reports children closed for this contract. */
  children_closed: number;
  /** Value that configures or reports children open for this contract. */
  children_open: number;
  /** Value that configures or reports children in progress for this contract. */
  children_in_progress: number;
  /** Value that configures or reports children blocked for this contract. */
  children_blocked: number;
  /** Value that configures or reports children for this contract. */
  children: HierarchyChild[];
}

/** Documents the progress entry payload exchanged by command, SDK, and package integrations. */
export interface ProgressEntry {
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Value that configures or reports title for this contract. */
  title: string;
  /** Schema type that determines the shape and validation rules for this value. */
  type: string;
  /** Value that configures or reports total for this contract. */
  total: number;
  /** Value that configures or reports closed for this contract. */
  closed: number;
  /** Value that configures or reports open for this contract. */
  open: number;
  /** Value that configures or reports in progress for this contract. */
  in_progress: number;
  /** Value that configures or reports blocked for this contract. */
  blocked: number;
  /** Value that configures or reports completion pct for this contract. */
  completion_pct: number;
}

/** Documents the blocker entry payload exchanged by command, SDK, and package integrations. */
export interface BlockerEntry {
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Value that configures or reports title for this contract. */
  title: string;
  /** Value that configures or reports blocked by for this contract. */
  blocked_by: string | null;
  /** Value that configures or reports blocked by title for this contract. */
  blocked_by_title: string | null;
  /** Lifecycle status of the blocking item, or null when unresolved. */
  blocked_by_status: ItemStatus | null;
  /** Value that configures or reports blocked reason for this contract. */
  blocked_reason: string | null;
  /** Value that configures or reports unblock note for this contract. */
  unblock_note: string | null;
}

/** Documents the hot file payload exchanged by command, SDK, and package integrations. */
export interface HotFile {
  /** Filesystem path used for path resolution. */
  path: string;
  /** Value that configures or reports references for this contract. */
  references: number;
  /** Value that configures or reports items for this contract. */
  items: string[];
}

/** Documents the workload entry payload exchanged by command, SDK, and package integrations. */
export interface WorkloadEntry {
  /** Value that configures or reports assignee for this contract. */
  assignee: string | null;
  /** Value that configures or reports active for this contract. */
  active: number;
  /** Value that configures or reports in progress for this contract. */
  in_progress: number;
  /** Value that configures or reports items for this contract. */
  items: string[];
}

/** Documents the stale entry payload exchanged by command, SDK, and package integrations. */
export interface StaleEntry {
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Value that configures or reports title for this contract. */
  title: string;
  /** Lifecycle state reported for status. */
  status: ItemStatus;
  /** ISO 8601 timestamp recording when updated occurred. */
  updated_at: string;
  /** Value that configures or reports stale days for this contract. */
  stale_days: number;
}

/** Documents the recent context item payload exchanged by command, SDK, and package integrations. */
export interface RecentContextItem extends ContextFocusItem {
  /** ISO 8601 timestamp recording when created occurred. */
  created_at?: string;
}

/** Documents the test health summary payload exchanged by command, SDK, and package integrations. */
export interface TestHealthSummary {
  /** Complete filtered active population, independent of focus paging and packing. */
  scope: "matching_active_items";
  /** Number of matching active items, including items without linked tests. */
  total_items: number;
  /** Value that configures or reports items with tests for this contract. */
  items_with_tests: number;
  /** Value that configures or reports items with recent runs for this contract. */
  items_with_recent_runs: number;
  /** Value that configures or reports recent runs for this contract. */
  recent_runs: {
    passed: number;
    failed: number;
    skipped: number;
  };
  /** Value that configures or reports items failing for this contract. */
  items_failing: string[];
}

/** Token-bounded static health of installed extension packages. */
export interface ContextExtensionHealth {
  /** Number of installed extension directories inspected. */
  total: number;
  /** Number of healthy installed extensions. */
  ok: number;
  /** Number of degraded installed extensions. */
  degraded: number;
  /** Copies static discovery selects (not activation truth; no module is imported) whose last observed `pm package manage` check found a newer release (pm-gh1778). */
  updates_available?: number;
  /** One live `pm package manage --<scope>` check per scope with a known update, whose remediation names the upgrade; present only when `updates_available` is above zero. */
  next?: string[];
  /** Per-package static discovery health. */
  packages: ContextExtensionHealthRow[];
  /** Whether package rows were capped. */
  truncated?: true;
}

/** One installed copy in `extension_health` (pm-gh1778). */
export interface ContextExtensionHealthRow {
  /** Manifest name, or the directory name when the manifest is unreadable. */
  name: string;
  /** Storage scope of this copy. */
  scope?: "project" | "global";
  /** Manifest version, or null when unreadable. */
  version?: string | null;
  /** Static discovery health of this copy. */
  status: "ok" | "degraded";
  /** Newer version the last `pm package manage` check observed for this installed version; null when none is known. */
  update?: string | null;
  /** Scope of the same-named copy static discovery selects instead of this one; null when this copy is the selected one. Static selection, not activation truth. */
  shadowed_by?: "project" | "global" | null;
}

// ---------------------------------------------------------------------------
// Agenda / summary (unchanged)
// ---------------------------------------------------------------------------

interface ContextAgendaSummary {
  events: number;
  items: number;
  deadlines: number;
  reminders: number;
  scheduled: number;
}

interface ContextSummary {
  /** Population counters honor item filters and parent scope, never output limits. */
  scope?: "matching_items";
  /** Counts for the bounded focus selection, separate from the matching population. */
  returned_focus?: {
    active_items: number;
    in_progress: number;
    open: number;
    blocked: number;
  };
  /** Optional per-section role/blocker codes for projected rows: i/I in progress, o/O open; uppercase is blocked. */
  focus_row_states?: Record<string, string>;
  active_items: number;
  /**
   * Items in `workflow.in_progress_status`, whatever role it carries, so both
   * advisories below count subsets of it (GH-1756). It equals
   * `active_items - open` while that status carries the `active` role.
   */
  in_progress: number;
  /** In-progress items with no assignee, so no live claim; omitted when zero (GH-1724). */
  in_progress_unowned?: number;
  /** In-progress items idle past `mutation_guard.stale_in_progress_hours`, owned or not; omitted when zero (GH-1724). */
  in_progress_idle?: number;
  open: number;
  blocked: number;
  blocked_fallback_used: boolean;
  high_level: number;
  low_level: number;
  agenda_events: number;
  total_items?: number;
  closed?: number;
  canceled?: number;
}

// ---------------------------------------------------------------------------
// Result
// ---------------------------------------------------------------------------

/** Documents the context result payload exchanged by command, SDK, and package integrations. */
export interface ContextResult extends Partial<PmReadOutputMetadata> {
  /** Value that configures or reports output default for this contract. */
  output_default: "toon";
  /** Value that configures or reports now for this contract. */
  now: string;
  /** Value that configures or reports depth for this contract. */
  depth: ContextDepth;
  /** Value that configures or reports sections included for this contract. */
  sections_included: ContextSectionName[];
  /** Value that configures or reports window for this contract. */
  window: {
    anchor: string;
    start: string | null;
    end: string | null;
    past: boolean;
    from: string | null;
    to: string | null;
  };
  /** Value that configures or reports filters for this contract. */
  filters: {
    type: string | null;
    tag: string | null;
    priority: string | null;
    assignee: string | null;
    assignee_filter: string | null;
    sprint: string | null;
    release: string | null;
    limit: string | null;
    parent: string | null;
    token_budget: number;
    runtime_filters?: Record<string, unknown>;
  };
  /** Value that configures or reports summary for this contract. */
  summary: ContextSummary;
  /** Value that configures or reports high level for this contract. */
  high_level: ContextFocusItem[];
  /** Value that configures or reports low level for this contract. */
  low_level: ContextFocusItem[];
  /** Value that configures or reports blocked fallback for this contract. */
  blocked_fallback: ContextFocusItem[];
  /** Value that configures or reports agenda for this contract. */
  agenda: {
    summary: ContextAgendaSummary;
    events: ContextAgendaEvent[];
  };
  /** Value that configures or reports hierarchy for this contract. */
  hierarchy?: HierarchyNode[];
  /** Value that configures or reports activity for this contract. */
  activity?: CompactActivityEntry[];
  /** Present only when a tracker that keeps derived stream bounds could not bound the activity section (GH-1664). */
  activity_history_read?: ActivityHistoryReadReceipt;
  /** Value that configures or reports progress for this contract. */
  progress?: ProgressEntry[];
  /** Value that configures or reports blockers for this contract. */
  blockers?: BlockerEntry[];
  /** Value that configures or reports recently created for this contract. */
  recently_created?: RecentContextItem[];
  /** Value that configures or reports unparented for this contract. */
  unparented?: ContextFocusItem[];
  /** Value that configures or reports files for this contract. */
  files?: HotFile[];
  /** Value that configures or reports workload for this contract. */
  workload?: WorkloadEntry[];
  /** Value that configures or reports staleness for this contract. */
  staleness?: StaleEntry[];
  /** Value that configures or reports tests for this contract. */
  tests?: TestHealthSummary;
  /** Token-bounded installed extension health derived without module imports. */
  extension_health?: ContextExtensionHealth;
  /** Cursor-bound historical rollups automatically attached for large workspaces. */
  workspace_memory?: {
    /** Persistence freshness for the derived projection. */
    cache_status: "fresh" | "rebuilt";
    /** Source cursor shared with the authoritative metadata projection. */
    source_cursor: string;
    /** Recent epoch and epic summaries selected within the context token budget. */
    rollups: WorkspaceMemoryRollup[];
  };
  /** Value that configures or reports suggestions for this contract. */
  suggestions?: string[];
  /** Focus-row field subset requested via --fields; null/omitted means full rows. */
  focus_fields?: string[];
  /** Value that configures or reports warnings for this contract. */
  warnings?: string[];
  /** Actionable recovery contracts for context signal-store warnings. */
  warning_details?: ContextSignalStoreReadResult["warning_details"];
  /** Value that configures or reports ranking for this contract. */
  ranking?: ContextRankingSummary;
  /** Token-budget selection and projection accounting for ranked focus rows. */
  packing?: ContextPackingSummary;
  /** Whether additional ranked focus rows remain after this page. */
  has_more?: boolean;
  /** Opaque continuation cursor for the next ranked focus page. */
  next_cursor?: string;
  /** Effective ranked-focus page size. */
  applied_limit?: number;
  /** Explicit marker that focus rows were bounded. */
  truncated?: true;
}

/** Compact token-budget accounting shared by context and next results. */
export type ContextPackingSummary = Omit<
  ContextPackingReport<unknown>,
  "included"
> & {
  included: Array<{ id: string; projection: string; tokens: number }>;
};

/** Compact explainability envelope shared by context and next JSON results. */
export interface ContextRankingSummary {
  /** Value that configures or reports model for this contract. */
  model: string;
  /** Value that configures or reports available signals for this contract. */
  available_signals: ContextRelevanceSignalName[];
  /** Value that configures or reports items for this contract. */
  items: Array<{
    id: string;
    rank: number;
    baseline_rank: number;
    score: number;
    contributions: ContextRelevanceContributions;
    /** Authoritative temporal source used for the recency contribution. */
    recency?: ContextRecencyEvidence;
  }>;
  /** Number of candidates considered before answer-sized projection. */
  candidate_count: number;
  /** Number of candidate explanations omitted because their rows were not served. */
  omitted_count: number;
  /** Rebuildable feature-store freshness and provenance. */
  feature_store?: {
    source: "derived_index" | "scan_fallback";
    cache_status: "fresh" | "rebuilt";
    source_cursor: string;
    generated_at: string;
  };
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const HIGH_LEVEL_TYPES = new Set<string>(["Epic", "Feature"]);
const DEFAULT_CONTEXT_LIMIT = 10;
const CONTEXT_SCALE_THRESHOLD = 10_000;

const STANDARD_SECTIONS: ContextSectionName[] = [
  "hierarchy",
  "activity",
  "progress",
  "recently_created",
  "unparented",
  "workload",
];
const DEEP_SECTIONS: ContextSectionName[] = [
  ...STANDARD_SECTIONS,
  "blockers",
  "files",
  "staleness",
  "tests",
];
const LEADING_HYPHEN_DATE = /^(\d{4})-(\d{2})-(\d{2})/;
const LEADING_COMPACT_DATE = /^(\d{4})(\d{2})(\d{2})(?:[T ]?\d{2}|$)/;
const COMPACT_DATE = /^(\d{4})(\d{2})(\d{2})$/;
const COMPACT_DATETIME =
  /^(\d{4})(\d{2})(\d{2})(?:[T\s]?)(\d{2})(\d{2})(\d{2})?(Z|[+-]\d{2}:?\d{2})?$/i;

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

function parseOutputFormat(
  raw: string | undefined,
): ContextOutputFormat | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!CONTEXT_OUTPUT_VALUES.includes(normalized as ContextOutputFormat)) {
    // The option key binds the refusal to --format for recovery (Codex review round 5 of PR #1807).
    throw new PmCliError(
      "Context format must be one of markdown|toon|json|ndjson",
      EXIT_CODE.USAGE,
      { field: "format" },
    );
  }
  return normalized as ContextOutputFormat;
}

// Fields selectable by `pm context --fields` for focus-row projection. Every
// ContextFocusItem scalar plus `created_at` (carried by recently-created rows)
// is addressable; unknown names are rejected with a usage hint.
const FOCUS_PROJECTION_FIELDS = new Set<string>([
  "id",
  "title",
  "type",
  "status",
  "priority",
  "order",
  "deadline",
  "assignee",
  "tags",
  "tags_inherited",
  "updated_at",
  "parent",
  "children_total",
  "children_closed",
  "completion_pct",
  "blocked",
  "blocker_ids",
  "created_at",
]);

/** Parses the comma-separated `--fields` value into a validated, de-duplicated focus-row projection list. Returns undefined when no projection was requested. */
export function parseContextFocusFields(
  raw: string | undefined,
): string[] | undefined {
  if (raw === undefined) return undefined;
  const fields: string[] = [];
  for (const token of raw.split(",")) {
    const normalized = token.trim().toLowerCase();
    if (normalized.length === 0) continue;
    if (!FOCUS_PROJECTION_FIELDS.has(normalized)) {
      throw new PmCliError(
        `Context --fields value not projectable: ${normalized} (valid: ${[...FOCUS_PROJECTION_FIELDS].join(", ")})`,
        EXIT_CODE.USAGE,
      );
    }
    if (!fields.includes(normalized)) fields.push(normalized);
  }
  if (fields.length === 0) {
    throw new PmCliError(
      "Context --fields requires at least one field name",
      EXIT_CODE.USAGE,
    );
  }
  return fields;
}

/** Projects focus rows onto the requested field subset, preserving field order so the rendered/serialized output mirrors the `--fields` argument. */
export function projectContextFocusRows<T extends ContextFocusItem>(
  rows: T[],
  fields: string[],
): ContextFocusItem[] {
  return rows.map((row) => {
    const projected: Record<string, unknown> = {};
    const source = row as Record<string, unknown>;
    for (const field of fields) {
      projected[field] = source[field] ?? null;
    }
    return projected as unknown as ContextFocusItem;
  });
}

/** Implements resolve context output format for the public runtime surface of this module. */
export function resolveContextOutputFormat(
  options: ContextOptions,
  global: GlobalOptions,
): ContextOutputFormat {
  const commandFormat = parseOutputFormat(options.format);
  if (
    global.json &&
    commandFormat &&
    commandFormat !== "json" &&
    commandFormat !== "ndjson"
  ) {
    throw new PmCliError(
      "Cannot combine --json with --format markdown|toon",
      EXIT_CODE.USAGE,
    );
  }
  if (global.json) {
    return commandFormat === "ndjson" ? "ndjson" : "json";
  }
  return commandFormat ?? "toon";
}

// --depth full surfaces the entire backlog: when no explicit --limit is given,
// every section returns all rows instead of the default top-N sample.
function parseContextLimit(
  raw: string | undefined,
  depth: ContextDepth,
): number {
  return (
    parseIntegerLimit(raw, "--limit") ??
    (depth === "full" ? Number.MAX_SAFE_INTEGER : DEFAULT_CONTEXT_LIMIT)
  );
}

/** Resolve a positive context-packing budget from CLI or SDK input. */
export function resolveContextTokenBudget(
  raw: string | number | undefined,
  fallback: number,
): number {
  if (raw === undefined) return fallback;
  const parsed = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new PmCliError(
      "--token-budget must be a positive integer",
      EXIT_CODE.USAGE,
    );
  }
  return parsed;
}

function resolveContextLimitAtScale(limit: number, itemCount: number): number {
  return itemCount >= CONTEXT_SCALE_THRESHOLD &&
    limit === Number.MAX_SAFE_INTEGER
    ? DEFAULT_CONTEXT_LIMIT
    : limit;
}

/** Implements parse context depth for the public runtime surface of this module. */
export function parseContextDepth(
  raw: string | undefined,
  settings: ContextSettings,
): ContextDepth {
  if (!raw) return settings.default_depth;
  const normalized = raw.trim().toLowerCase();
  if (!CONTEXT_DEPTH_VALUES.includes(normalized as ContextDepth)) {
    throw new PmCliError(
      `Context --depth must be one of ${CONTEXT_DEPTH_VALUES.join("|")}`,
      EXIT_CODE.USAGE,
    );
  }
  return normalized as ContextDepth;
}

/** Implements parse context sections for the public runtime surface of this module. */
export function parseContextSections(
  raw: string[] | undefined,
  depth: ContextDepth,
  settings: ContextSettings,
): ContextSectionName[] {
  if (raw && raw.length > 0) {
    const sections: ContextSectionName[] = [];
    for (const value of raw) {
      const normalized = value.trim().toLowerCase();
      if (!CONTEXT_SECTION_VALUES.includes(normalized as ContextSectionName)) {
        throw new PmCliError(
          `Context --section must be one of ${CONTEXT_SECTION_VALUES.join("|")}`,
          EXIT_CODE.USAGE,
        );
      }
      if (!sections.includes(normalized as ContextSectionName)) {
        sections.push(normalized as ContextSectionName);
      }
    }
    return sections;
  }
  if (depth === "brief") return [];
  // --depth full is the comprehensive snapshot: every known section, regardless
  // of the per-section settings toggles that brief/standard/deep respect.
  if (depth === "full") return [...CONTEXT_SECTION_VALUES];
  const pool = depth === "deep" ? DEEP_SECTIONS : STANDARD_SECTIONS;
  return pool.filter((section) => settings.sections[section]);
}

function parseActivityLimit(
  raw: string | undefined,
  settings: ContextSettings,
): number {
  if (!raw) return settings.activity_limit;
  const parsed = parseIntegerLimit(raw, "--activity-limit");
  /* c8 ignore start -- parseIntegerLimit either throws or returns a number; fallback is defensive typing guard */
  return parsed ?? settings.activity_limit;
  /* c8 ignore stop */
}

function parseStaleThresholdDays(
  raw: string | undefined,
  settings: ContextSettings,
): number {
  if (!raw) return settings.stale_threshold_days;
  const trimmed = raw.trim().toLowerCase();
  const match = /^(\d+)d?$/.exec(trimmed);
  if (!match) {
    throw new PmCliError(
      "--stale-threshold must be a number of days (e.g. 7 or 7d)",
      EXIT_CODE.USAGE,
    );
  }
  const days = parseInt(match[1], 10);
  if (days <= 0) {
    throw new PmCliError("--stale-threshold must be positive", EXIT_CODE.USAGE);
  }
  return days;
}

// ---------------------------------------------------------------------------
// Status helpers
// ---------------------------------------------------------------------------

/**
 * The configured progress status as items normalize to it. The workflow may
 * name a status by an alias, and every comparison here, like the advisory
 * scan, resolves it the way item statuses resolve (GH-1756).
 */
function progressStatusOf(statusRegistry: RuntimeStatusRegistry): ItemStatus {
  return normalizeStatusForRegistry(statusRegistry.in_progress_status, statusRegistry);
}

function statusRank(
  status: ItemStatus,
  statusRegistry: RuntimeStatusRegistry,
): number {
  const normalizedStatus = normalizeStatusForRegistry(status, statusRegistry);
  const blockedStatus = normalizeStatusInput("blocked", statusRegistry);
  const draftStatus = normalizeStatusInput("draft", statusRegistry);
  if (normalizedStatus === progressStatusOf(statusRegistry)) return 0;
  if (statusRegistry.active_statuses.has(normalizedStatus)) return 1;
  if (blockedStatus && normalizedStatus === blockedStatus) return 2;
  if (draftStatus && normalizedStatus === draftStatus) return 3;
  if (statusRegistry.blocked_statuses.has(normalizedStatus)) return 5;
  if (statusRegistry.terminal_statuses.has(normalizedStatus)) return 7;
  return 6;
}

function isClosedStatus(
  status: ItemStatus,
  statusRegistry: RuntimeStatusRegistry,
): boolean {
  const closeStatus = normalizeStatusInput("closed", statusRegistry);
  return normalizeStatusForRegistry(status, statusRegistry) === closeStatus;
}

function isInProgressStatus(
  status: ItemStatus,
  statusRegistry: RuntimeStatusRegistry,
): boolean {
  return (
    normalizeStatusForRegistry(status, statusRegistry) ===
    progressStatusOf(statusRegistry)
  );
}

function isOpenStatus(
  status: ItemStatus,
  statusRegistry: RuntimeStatusRegistry,
): boolean {
  const normalizedStatus = normalizeStatusForRegistry(status, statusRegistry);
  return (
    normalizedStatus !== progressStatusOf(statusRegistry) &&
    statusRegistry.active_statuses.has(normalizedStatus)
  );
}

function isBlockedStatus(
  status: ItemStatus,
  statusRegistry: RuntimeStatusRegistry,
): boolean {
  return statusRegistry.blocked_statuses.has(
    normalizeStatusForRegistry(status, statusRegistry),
  );
}

// Projection flags belong to list/calendar/activity output shaping and must not
// leak into runContext's downstream calls, which need full ItemMetadata rows.
// --parent is a context-level subtree scope computed here transitively, so it
// must not reach runList (whose --parent matches direct children only).
const LIST_PROJECTION_FLAGS = [
  "compact",
  "brief",
  "fields",
  "includeBody",
  "include_body",
  "parent",
] as const;

function stripListProjectionFlags(
  options: ContextOptions,
): Record<string, unknown> {
  const copy: Record<string, unknown> = {
    ...(options as Record<string, unknown>),
  };
  for (const key of LIST_PROJECTION_FLAGS) {
    delete copy[key];
  }
  return copy;
}

/**
 * Resolves the transitive subtree (the anchor item plus every descendant via
 * parent links) so `--parent` can scope a snapshot to one epic/milestone. Reuses
 * the same {@link buildChildrenByParent}/{@link collectDescendants} helpers the
 * hierarchy section relies on, so subtree membership stays consistent across the
 * snapshot. Ids are normalized to lowercase for case-insensitive membership; the
 * `found` flag is false when the anchor id is absent from the corpus. Exported so
 * sibling read commands (e.g. `pm next`) can apply the same subtree scoping.
 */
export function collectSubtreeIds(
  corpus: ItemMetadata[],
  parentId: string,
): { ids: Set<string>; found: boolean } {
  const target = parentId.trim().toLowerCase();
  const anchor = corpus.find((item) => item.id.trim().toLowerCase() === target);
  if (!anchor) {
    return { ids: new Set<string>(), found: false };
  }
  const childrenByParent = buildChildrenByParent(corpus);
  const descendants = collectDescendants(anchor.id, childrenByParent);
  // Store normalized ids so membership checks are case-insensitive end-to-end.
  const ids = new Set<string>(
    [anchor.id, ...descendants.map((item) => item.id)].map((id) =>
      id.trim().toLowerCase(),
    ),
  );
  return { ids, found: true };
}

function parseContextParent(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new PmCliError(
      "Context --parent requires an item id",
      EXIT_CODE.USAGE,
    );
  }
  return trimmed;
}

// ---------------------------------------------------------------------------
// Sorting / mapping helpers (unchanged from original)
// ---------------------------------------------------------------------------

function compareOptionalOrder(
  left: number | null | undefined,
  right: number | null | undefined,
): number {
  const leftValue = left ?? null;
  const rightValue = right ?? null;
  if (leftValue === null && rightValue === null) return 0;
  if (leftValue === null) return 1;
  if (rightValue === null) return -1;
  return leftValue - rightValue;
}

function compareOptionalDeadline(
  left: string | null | undefined,
  right: string | null | undefined,
): number {
  const leftValue = left ?? null;
  const rightValue = right ?? null;
  if (leftValue === null && rightValue === null) return 0;
  if (leftValue === null) return 1;
  if (rightValue === null) return -1;
  return compareTimestampStrings(leftValue, rightValue);
}

function daysInUtcMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function hasNoInvalidDatePrefix(value: string): boolean {
  const match =
    LEADING_HYPHEN_DATE.exec(value) ?? LEADING_COMPACT_DATE.exec(value);
  if (!match) {
    return true;
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInUtcMonth(year, month - 1)
  );
}

function normalizeTimestampCandidate(value: string): string {
  const compactDate = COMPACT_DATE.exec(value);
  if (compactDate) {
    return `${compactDate[1]}-${compactDate[2]}-${compactDate[3]}`;
  }
  const compactDateTime = COMPACT_DATETIME.exec(value);
  if (compactDateTime) {
    const [, year, month, day, hour, minute, secondRaw, offsetRaw] =
      compactDateTime;
    const second = secondRaw ? `:${secondRaw}` : "";
    const offset =
      offsetRaw && offsetRaw.length === 5 && offsetRaw !== "Z"
        ? `${offsetRaw.slice(0, 3)}:${offsetRaw.slice(3)}`
        : (offsetRaw ?? "");
    return `${year}-${month}-${day}T${hour}:${minute}${second}${offset}`;
  }
  return value;
}

function parseContextTimestampMs(value: unknown): number {
  if (typeof value !== "string") {
    return Number.NaN;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || !hasNoInvalidDatePrefix(trimmed)) {
    return Number.NaN;
  }
  const parsed = Date.parse(normalizeTimestampCandidate(trimmed));
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function sortableTimestamp(value: unknown): string {
  const parsed = parseContextTimestampMs(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
}

function dateTokenForTimestamp(value: unknown): string {
  const parsed = parseContextTimestampMs(value);
  return Number.isFinite(parsed)
    ? new Date(parsed).toISOString().slice(0, 10)
    : "unknown";
}

function normalizedParentId(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Ranks two items by work criticality: in-progress before open before blocked
 * before draft (via {@link statusRank}), then ascending priority, explicit order,
 * earliest deadline, most-recently-updated, and finally id for a total order.
 * Exported as the canonical focus ordering so sibling read commands (e.g.
 * `pm next`) recommend work in the exact same sequence as `pm context`.
 */
export function compareCriticalItems(
  left: ItemMetadata,
  right: ItemMetadata,
  statusRegistry: RuntimeStatusRegistry,
): number {
  const byStatus =
    statusRank(left.status, statusRegistry) -
    statusRank(right.status, statusRegistry);
  if (byStatus !== 0) return byStatus;
  const byPriority = left.priority - right.priority;
  if (byPriority !== 0) return byPriority;
  const byOrder = compareOptionalOrder(left.order, right.order);
  if (byOrder !== 0) return byOrder;
  const byDeadline = compareOptionalDeadline(left.deadline, right.deadline);
  if (byDeadline !== 0) return byDeadline;
  const byUpdated = compareTimestampStrings(
    sortableTimestamp(right.updated_at),
    sortableTimestamp(left.updated_at),
  );
  const byId = left.id.localeCompare(right.id);
  return byUpdated !== 0 ? byUpdated : byId;
}

function estimateJsonTokens(value: unknown): number {
  return Math.max(
    1,
    Math.ceil(Buffer.byteLength(JSON.stringify(value), "utf8") / 4),
  );
}

/** Packs a relevance report with monotone identity, summary, and full item projections. */
export function packRankedContextItems(
  report: ContextRelevanceReport<ItemMetadata>,
  tokenBudget: number,
  requiredIds: ReadonlySet<string> = new Set(),
  profile: "context" | "next" = "context",
): ContextPackingReport<ItemMetadata> {
  return packContextCandidates(
    report.ranked.map((entry) => ({
      id: entry.id,
      item: entry.item,
      rank: entry.rank,
      score: entry.score,
      required: requiredIds.has(entry.id),
      cluster: entry.item.parent?.trim() || entry.item.type,
      token_costs: {
        identity: estimateJsonTokens({ id: entry.id, title: entry.item.title }),
        summary: estimateJsonTokens({
          id: entry.id,
          title: entry.item.title,
          type: entry.item.type,
          status: entry.item.status,
          priority: entry.item.priority,
          parent: entry.item.parent,
        }),
        full: estimateJsonTokens(entry.item),
      },
    })),
    { tokenBudget, profile, latencyBudgetMs: 25 },
  );
}

/** Projects the SDK packer report onto the stable low-token command envelope. */
export function toContextPackingSummary(
  report: ContextPackingReport<ItemMetadata>,
): ContextPackingSummary {
  return {
    ...report,
    included: report.included.map((entry) => ({
      id: entry.id,
      projection: entry.projection,
      tokens: entry.tokens,
    })),
  };
}

/** Project a full scorer report onto the low-token command explanation shape. */
export function toContextRankingSummary<TItem>(
  report: ContextRelevanceReport<TItem>,
  featureStore?: ContextSignalStoreReadResult,
  servedItemIds?: ReadonlySet<string>,
): ContextRankingSummary {
  const ranked =
    servedItemIds === undefined
      ? report.ranked
      : report.ranked.filter((entry) => servedItemIds.has(entry.id));
  return {
    model: report.model,
    available_signals: report.available_signals,
    items: ranked.map((entry) => ({
      id: entry.id,
      rank: entry.rank,
      baseline_rank: entry.baseline_rank,
      score: entry.score,
      contributions: entry.contributions,
      ...(entry.signal_provenance === undefined
        ? {}
        : { recency: entry.signal_provenance.recency }),
    })),
    candidate_count: report.ranked.length,
    omitted_count: report.ranked.length - ranked.length,
    ...(featureStore
      ? {
          feature_store: {
            source: featureStore.snapshot.source,
            cache_status: featureStore.cache_status,
            source_cursor: featureStore.snapshot.source_cursor,
            generated_at: featureStore.snapshot.generated_at,
          },
        }
      : {}),
  };
}

function completionPct(closed: number, total: number): number {
  // Multiply integer counts first so exact half-percent boundaries round up.
  return total > 0 ? Math.round((closed * 100) / total) : 0;
}

/** Indexes items by their parent id, yielding a parent→direct-children map used by the hierarchy/progress rollups and by focus-row child completion. Items without a parent are skipped. Exported so sibling read commands reuse the same index. */
export function buildChildrenByParent(
  allItems: ItemMetadata[],
): Map<string, ItemMetadata[]> {
  const childrenByParent = new Map<string, ItemMetadata[]>();
  for (const item of allItems) {
    const parent = normalizedParentId(item.parent);
    if (!parent) continue;
    const children = childrenByParent.get(parent) ?? [];
    children.push(item);
    childrenByParent.set(parent, children);
  }
  return childrenByParent;
}

/**
 * Projects an item onto the compact {@link ContextFocusItem} focus row. When both
 * a status registry and a parent→children index are supplied, it also folds in the
 * descendant rollup (`children_total`/`children_closed`/`completion_pct`). Exported
 * so sibling read commands (e.g. `pm next`) emit identically-shaped focus rows.
 */
export function toContextFocusItem(
  item: ItemMetadata,
  statusRegistry?: RuntimeStatusRegistry,
  childrenByParent?: Map<string, ItemMetadata[]>,
): ContextFocusItem {
  const focus: ContextFocusItem = {
    id: item.id,
    title: item.title,
    type: item.type,
    status: item.status,
    priority: item.priority,
    order: item.order ?? null,
    deadline: item.deadline ?? null,
    assignee: item.assignee ?? null,
    tags: Array.isArray(item.tags) ? [...item.tags] : [],
    updated_at: item.updated_at,
    parent: normalizedParentId(item.parent),
  };
  if (statusRegistry && childrenByParent) {
    const descendants = collectDescendants(item.id, childrenByParent);
    const total = descendants.length;
    if (total > 0) {
      const closed = descendants.filter((desc) =>
        isClosedStatus(desc.status, statusRegistry),
      ).length;
      focus.children_total = total;
      focus.children_closed = closed;
      focus.completion_pct = completionPct(closed, total);
    }
  }
  return focus;
}

function summarizeAgenda(events: CalendarRow[]): ContextAgendaSummary {
  let deadlines = 0;
  let reminders = 0;
  let scheduled = 0;
  const itemIds = new Set<string>();
  for (const event of events) {
    itemIds.add(event.item_id);
    if (event.kind === "deadline") {
      deadlines += 1;
      continue;
    }
    if (event.kind === "reminder") {
      reminders += 1;
      continue;
    }
    scheduled += 1;
  }
  return {
    events: events.length,
    items: itemIds.size,
    deadlines,
    reminders,
    scheduled,
  };
}

/** Combines warning groups into a stable, duplicate-free lexical ordering. */
export function mergeSortedWarnings(
  ...warningGroups: Array<string[] | undefined>
): string[] {
  return [...new Set(warningGroups.flatMap((group) => group ?? []))].sort(
    (left, right) => left.localeCompare(right),
  );
}

function filterTerminalCalendarEvents(
  events: CalendarRow[],
  statusRegistry: RuntimeStatusRegistry,
): CalendarRow[] {
  return events.filter(
    (event) =>
      !statusRegistry.terminal_statuses.has(
        normalizeStatusForRegistry(event.item_status, statusRegistry),
      ),
  );
}

// ---------------------------------------------------------------------------
// Section builders
// ---------------------------------------------------------------------------

function buildHierarchy(
  allItems: ItemMetadata[],
  activeItems: ItemMetadata[],
  statusRegistry: RuntimeStatusRegistry,
  limit: number,
): HierarchyNode[] {
  const itemMap = new Map<string, ItemMetadata>();
  for (const item of allItems) {
    itemMap.set(item.id, item);
  }

  const childrenByParent = buildChildrenByParent(allItems);

  const activeHighLevelIds = new Set(
    activeItems
      .filter((item) => HIGH_LEVEL_TYPES.has(item.type))
      .map((item) => item.id),
  );

  const nodes: HierarchyNode[] = [];
  for (const parentId of activeHighLevelIds) {
    const parent = itemMap.get(parentId);
    if (!parent) continue;
    const allDescendants = collectDescendants(parentId, childrenByParent);
    const childItems = childrenByParent.get(parentId) ?? [];

    let closedCount = 0;
    let openCount = 0;
    let inProgressCount = 0;
    let blockedCount = 0;
    /* c8 ignore start -- chained status-classification branch accounting is noisy under v8 for mixed descendant sets */
    for (const desc of allDescendants) {
      if (isClosedStatus(desc.status, statusRegistry)) closedCount++;
      else if (isInProgressStatus(desc.status, statusRegistry))
        inProgressCount++;
      else if (isBlockedStatus(desc.status, statusRegistry)) blockedCount++;
      else if (isOpenStatus(desc.status, statusRegistry)) openCount++;
    }
    /* c8 ignore stop */

    const children: HierarchyChild[] = childItems
      .sort((a, b) => compareCriticalItems(a, b, statusRegistry))
      .slice(0, limit)
      .map((child) => {
        const grandchildren = collectDescendants(child.id, childrenByParent);
        const gcClosed = grandchildren.filter((gc) =>
          isClosedStatus(gc.status, statusRegistry),
        ).length;
        return {
          id: child.id,
          title: child.title,
          type: child.type,
          status: child.status,
          children_total: grandchildren.length,
          children_closed: gcClosed,
        };
      });

    nodes.push({
      id: parent.id,
      title: parent.title,
      type: parent.type,
      status: parent.status,
      children_total: allDescendants.length,
      children_closed: closedCount,
      children_open: openCount,
      children_in_progress: inProgressCount,
      children_blocked: blockedCount,
      children,
    });
  }

  return nodes
    .sort((a, b) => {
      const aParent = itemMap.get(a.id)!;
      const bParent = itemMap.get(b.id)!;
      return compareCriticalItems(aParent, bParent, statusRegistry);
    })
    .slice(0, limit);
}

function collectDescendants(
  parentId: string,
  childrenByParent: Map<string, ItemMetadata[]>,
): ItemMetadata[] {
  const result: ItemMetadata[] = [];
  const stack = [parentId];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const children = childrenByParent.get(current) ?? [];
    for (const child of children) {
      result.push(child);
      stack.push(child.id);
    }
  }
  return result;
}
/** Public contract for test only, shared by SDK and presentation-layer consumers. */
export const _testOnly = {
  buildActivity,
  buildBlockers,
  buildChildrenByParent,
  buildHierarchy,
  buildHotFiles,
  buildProgress,
  buildRecentlyCreated,
  buildStaleness,
  buildTestHealth,
  buildUnparented,
  buildWorkload,
  collectDescendants,
  collectSubtreeIds,
  compareCriticalItems,
  compareOptionalDeadline,
  compareOptionalOrder,
  completionPct,
  dateTokenForTimestamp,
  filterTerminalCalendarEvents,
  formatAgendaLine,
  isBlockedStatus,
  isClosedStatus,
  isInProgressStatus,
  isOpenStatus,
  mergeSortedWarnings,
  normalizedParentId,
  parseActivityLimit,
  parseContextLimit,
  resolveContextLimitAtScale,
  parseContextParent,
  parseContextTimestampMs,
  parseStaleThresholdDays,
  sortableTimestamp,
  statusRank,
  stripListProjectionFlags,
  summarizeAgenda,
  toContextFocusItem,
};

/** Newest compact rows only: the section needs no page cursor or archive-wide totals. */
async function buildActivity(
  activityLimit: number,
  global: GlobalOptions,
): Promise<RecentActivityResult> {
  return readRecentActivity({ limit: activityLimit }, global);
}

function buildProgress(
  allItems: ItemMetadata[],
  activeItems: ItemMetadata[],
  blockedIds: ReadonlySet<string>,
  statusRegistry: RuntimeStatusRegistry,
  limit: number,
): ProgressEntry[] {
  const childrenByParent = new Map<string, ItemMetadata[]>();
  for (const item of allItems) {
    if (!item.parent) continue;
    const children = childrenByParent.get(item.parent) ?? [];
    children.push(item);
    childrenByParent.set(item.parent, children);
  }

  const activeHighLevel = activeItems.filter((item) =>
    HIGH_LEVEL_TYPES.has(item.type),
  );
  const entries: ProgressEntry[] = [];
  for (const parent of activeHighLevel) {
    const descendants = collectDescendants(parent.id, childrenByParent);
    const total = descendants.length;
    if (total === 0) continue;

    let closed = 0;
    let open = 0;
    let inProgress = 0;
    let blocked = 0;
    /* c8 ignore start -- chained status-classification branch accounting is noisy under v8 for mixed descendant sets */
    for (const desc of descendants) {
      // Blocked is edge-aware (GH-578): dependency-blocked descendants count as
      // blocked regardless of lifecycle status, matching pm next and list-blocked.
      if (isClosedStatus(desc.status, statusRegistry)) closed++;
      else if (blockedIds.has(desc.id.trim().toLowerCase())) blocked++;
      else if (isInProgressStatus(desc.status, statusRegistry)) inProgress++;
      else if (isOpenStatus(desc.status, statusRegistry)) open++;
    }
    /* c8 ignore stop */

    entries.push({
      id: parent.id,
      title: parent.title,
      type: parent.type,
      total,
      closed,
      open,
      in_progress: inProgress,
      blocked,
      completion_pct: completionPct(closed, total),
    });
  }

  return entries
    .sort((a, b) => a.completion_pct - b.completion_pct)
    .slice(0, limit);
}

function buildBlockers(
  blockedItems: ItemMetadata[],
  fullCorpus: ItemMetadata[],
  statusRegistry: RuntimeStatusRegistry,
  limit: number,
): BlockerEntry[] {
  const itemsById = new Map(
    fullCorpus.map((item) => [item.id.trim().toLowerCase(), item]),
  );
  return blockedItems.slice(0, limit).map((item) => {
    // Prefer a currently open blocker edge. The legacy scalar may still name a
    // resolved predecessor, so it is only a fallback when no open edge exists.
    const blockers = resolveItemBlockers(item, itemsById, statusRegistry);
    const blockedBy =
      blockers.find((blocker) => !blocker.resolved)?.id ??
      blockers[0]?.id ??
      null;
    const blockerItem = blockedBy
      ? itemsById.get(blockedBy.trim().toLowerCase())
      : undefined;
    return {
      id: item.id,
      title: item.title,
      blocked_by: blockedBy,
      blocked_by_title: blockerItem?.title ?? null,
      blocked_by_status: blockerItem?.status ?? null,
      blocked_reason: item.blocked_reason ?? null,
      unblock_note: item.unblock_note ?? null,
    };
  });
}

function buildHotFiles(activeItems: ItemMetadata[], limit: number): HotFile[] {
  const fileMap = new Map<string, Set<string>>();
  for (const item of activeItems) {
    for (const file of item.files ?? []) {
      const existing = fileMap.get(file.path) ?? new Set<string>();
      existing.add(item.id);
      fileMap.set(file.path, existing);
    }
  }

  return [...fileMap.entries()]
    .map(([filePath, itemIds]) => ({
      path: filePath,
      references: itemIds.size,
      items: [...itemIds].sort(),
    }))
    .sort((a, b) => b.references - a.references)
    .slice(0, limit);
}

function buildWorkload(
  activeItems: ItemMetadata[],
  statusRegistry: RuntimeStatusRegistry,
  limit: number,
): WorkloadEntry[] {
  const groups = new Map<string | null, ItemMetadata[]>();
  for (const item of activeItems) {
    const key = item.assignee ?? null;
    const existing = groups.get(key) ?? [];
    existing.push(item);
    groups.set(key, existing);
  }

  return [...groups.entries()]
    .map(([assignee, items]) => ({
      assignee,
      active: items.length,
      in_progress: items.filter((item) =>
        isInProgressStatus(item.status, statusRegistry),
      ).length,
      items: items.map((item) => item.id).sort(),
    }))
    .sort((a, b) => b.active - a.active)
    .slice(0, limit);
}

function buildStaleness(
  allNonTerminal: ItemMetadata[],
  staleThresholdDays: number,
  now: string,
  limit: number,
): StaleEntry[] {
  const cutoffMs =
    new Date(now).getTime() - staleThresholdDays * 24 * 60 * 60 * 1000;

  return allNonTerminal
    .filter((item) => new Date(item.updated_at).getTime() < cutoffMs)
    .map((item) => ({
      id: item.id,
      title: item.title,
      status: item.status,
      updated_at: item.updated_at,
      stale_days: Math.floor(
        (new Date(now).getTime() - new Date(item.updated_at).getTime()) /
          (24 * 60 * 60 * 1000),
      ),
    }))
    .sort((a, b) => b.stale_days - a.stale_days)
    .slice(0, limit);
}

function buildRecentlyCreated(
  allNonTerminal: ItemMetadata[],
  statusRegistry: RuntimeStatusRegistry,
  childrenByParent: Map<string, ItemMetadata[]>,
  limit: number,
): RecentContextItem[] {
  return allNonTerminal
    .map((item) => ({ item, sortKey: sortableTimestamp(item.created_at) }))
    .sort((left, right) => {
      const byCreated = compareTimestampStrings(right.sortKey, left.sortKey);
      return byCreated !== 0
        ? byCreated
        : left.item.id.localeCompare(right.item.id);
    })
    .slice(0, limit)
    .map(({ item }) => ({
      ...toContextFocusItem(item, statusRegistry, childrenByParent),
      created_at: item.created_at,
    }));
}

function buildUnparented(
  allNonTerminal: ItemMetadata[],
  statusRegistry: RuntimeStatusRegistry,
  childrenByParent: Map<string, ItemMetadata[]>,
  limit: number,
): ContextFocusItem[] {
  return allNonTerminal
    .filter(
      (item) =>
        !normalizedParentId(item.parent) && !HIGH_LEVEL_TYPES.has(item.type),
    )
    .sort((left, right) => compareCriticalItems(left, right, statusRegistry))
    .slice(0, limit)
    .map((item) => toContextFocusItem(item, statusRegistry, childrenByParent));
}

/** Count linked tests and stored runs across the complete matching active population. */
function buildTestHealth(activeItems: ItemMetadata[]): TestHealthSummary {
  let itemsWithTests = 0;
  let itemsWithRecentRuns = 0;
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  const itemsFailing: string[] = [];

  for (const item of activeItems) {
    if ((item.tests ?? []).length > 0) {
      itemsWithTests++;
    }
    const runs = item.test_runs ?? [];
    if (runs.length > 0) {
      itemsWithRecentRuns++;
      let itemHasFailure = false;
      for (const run of runs) {
        passed += run.passed ?? 0;
        failed += run.failed ?? 0;
        skipped += run.skipped ?? 0;
        if ((run.failed ?? 0) > 0) {
          itemHasFailure = true;
        }
      }
      if (itemHasFailure) {
        itemsFailing.push(item.id);
      }
    }
  }

  return {
    scope: "matching_active_items",
    total_items: activeItems.length,
    items_with_tests: itemsWithTests,
    items_with_recent_runs: itemsWithRecentRuns,
    recent_runs: { passed, failed, skipped },
    items_failing: itemsFailing.sort(),
  };
}

// ---------------------------------------------------------------------------
// Markdown formatting
// ---------------------------------------------------------------------------

function formatClock(timestamp: string): string {
  return `${new Date(timestamp).toISOString().slice(11, 16)}Z`;
}

function formatFocusLine(item: ContextFocusItem): string {
  const orderToken = item.order === null ? "-" : String(item.order);
  const deadlineToken = item.deadline ?? "-";
  const parentToken = item.parent ? ` parent:${item.parent}` : "";
  const progressToken =
    item.children_total !== undefined &&
    item.children_closed !== undefined &&
    item.completion_pct !== undefined
      ? ` children:${item.children_closed}/${item.children_total} done:${item.completion_pct}%`
      : "";
  const blockedToken =
    item.blocked === true
      ? ` blocked:${item.blocker_ids?.join(",") || "lifecycle"}`
      : "";
  return `${item.id} p${item.priority} ${item.status} ${item.type} order:${orderToken} deadline:${deadlineToken}${parentToken}${progressToken}${blockedToken} ${item.title}`;
}

// Renders a focus row projected to a `--fields` subset as space-separated
// field:value tokens, mirroring the projection field order. Array values join
// with commas; missing/null values render as `-`.
function formatProjectedFocusLine(
  item: ContextFocusItem,
  fields: string[],
): string {
  const source = item as unknown as Record<string, unknown>;
  return fields
    .map((field) => {
      const value = source[field];
      if (Array.isArray(value)) return `${field}:${value.join(",")}`;
      return `${field}:${value ?? "-"}`;
    })
    .join(" ");
}

function formatAgendaLine(event: ContextAgendaEvent): string {
  if ("reference_only" in event) {
    const suffix =
      event.kind === "reminder"
        ? ` — ${event.reminder_text ?? "reminder"}`
        : event.kind === "event"
          ? ` — ${event.event_title ?? "event"}${event.event_recurring ? " (recurring)" : ""}`
          : "";
    return `${formatClock(event.at)} [${event.kind}] ${event.item_id} (see focus item)${suffix}`;
  }
  const base = `${formatClock(event.at)} [${event.kind}] ${event.item_id} p${event.item_priority} ${event.item_status} ${event.item_title}`;
  if (event.kind === "reminder") {
    return `${base} — ${event.reminder_text}`;
  }
  if (event.kind === "event") {
    const recurringSuffix = event.event_recurring ? " (recurring)" : "";
    const title = event.event_title ?? event.item_title;
    return `${base} — ${title}${recurringSuffix}`;
  }
  return base;
}

function pushContextFocusSection(
  lines: string[],
  title: string,
  rows: ContextFocusItem[],
  emptyText: string,
  renderFocus: (item: ContextFocusItem) => string,
): void {
  lines.push(`## ${title}`);
  if (rows.length === 0) {
    lines.push(emptyText);
  } else {
    for (const item of rows) {
      lines.push(`- ${renderFocus(item)}`);
    }
  }
  lines.push("");
}

function pushBlockedFallbackSection(
  lines: string[],
  result: ContextResult,
  renderFocus: (item: ContextFocusItem) => string,
): void {
  if (result.blocked_fallback.length === 0) {
    return;
  }
  lines.push("## Blocked fallback");
  for (const item of result.blocked_fallback) {
    lines.push(`- ${renderFocus(item)}`);
  }
  lines.push("");
}

function pushAgendaSection(lines: string[], result: ContextResult): void {
  lines.push("## Agenda");
  lines.push(
    `- events: ${result.agenda.summary.events} (deadlines: ${result.agenda.summary.deadlines}, reminders: ${result.agenda.summary.reminders}, scheduled: ${result.agenda.summary.scheduled})`,
  );
  if (result.agenda.events.length === 0) {
    lines.push("No agenda events matched the selected filters.");
  } else {
    for (const event of result.agenda.events) {
      lines.push(`- ${formatAgendaLine(event)}`);
    }
  }
  lines.push("");
}

function pushHierarchySection(lines: string[], result: ContextResult): void {
  if (!result.hierarchy || result.hierarchy.length === 0) {
    return;
  }
  lines.push("## Hierarchy");
  for (const node of result.hierarchy) {
    const pct = completionPct(node.children_closed, node.children_total);
    lines.push(
      `- ${node.id} ${node.type} ${node.status} "${node.title}" [${node.children_closed}/${node.children_total} done ${pct}%]`,
    );
    for (const child of node.children) {
      const cpct = completionPct(child.children_closed, child.children_total);
      lines.push(
        `  - ${child.id} ${child.type} ${child.status} "${child.title}" [${child.children_closed}/${child.children_total} done ${cpct}%]`,
      );
    }
  }
  lines.push("");
}

function pushProgressSection(lines: string[], result: ContextResult): void {
  if (!result.progress || result.progress.length === 0) {
    return;
  }
  lines.push("## Progress");
  for (const entry of result.progress) {
    lines.push(
      `- ${entry.id} "${entry.title}" ${entry.completion_pct}% (${entry.closed}/${entry.total} closed, ${entry.in_progress} wip, ${entry.open} open, ${entry.blocked} blocked)`,
    );
  }
  lines.push("");
}

function pushRecentlyCreatedSection(
  lines: string[],
  result: ContextResult,
  focusFields: string[] | undefined,
  renderFocus: (item: ContextFocusItem) => string,
): void {
  if (!result.recently_created || result.recently_created.length === 0) {
    return;
  }
  lines.push("## Recently created");
  for (const item of result.recently_created) {
    lines.push(
      focusFields
        ? `- ${renderFocus(item)}`
        : `- ${dateTokenForTimestamp(item.created_at)} ${formatFocusLine(item)}`,
    );
  }
  lines.push("");
}

function pushUnparentedSection(
  lines: string[],
  result: ContextResult,
  renderFocus: (item: ContextFocusItem) => string,
): void {
  if (!result.unparented || result.unparented.length === 0) {
    return;
  }
  lines.push("## Unparented");
  for (const item of result.unparented) {
    lines.push(`- ${renderFocus(item)}`);
  }
  lines.push("");
}

function pushActivitySection(lines: string[], result: ContextResult): void {
  const receipt = result.activity_history_read;
  if ((!result.activity || result.activity.length === 0) && receipt === undefined) {
    return;
  }
  lines.push("## Recent activity");
  for (const entry of result.activity ?? []) {
    const msg = entry.msg ? ` ${entry.msg}` : "";
    lines.push(
      `- ${entry.ts.slice(0, 16)}Z ${entry.id} ${entry.op} by:${entry.author}${msg}`,
    );
  }
  // A read that could not be bounded says so in every format (GH-1664).
  if (receipt !== undefined) {
    lines.push(`- history read: ${receipt.reason}, ${receipt.streams_read}/${receipt.streams_total} streams parsed`);
  }
  lines.push("");
}

function pushBlockersSection(lines: string[], result: ContextResult): void {
  if (!result.blockers || result.blockers.length === 0) {
    return;
  }
  lines.push("## Blockers");
  for (const entry of result.blockers) {
    const by = entry.blocked_by
      ? `blocked_by:${entry.blocked_by}(${entry.blocked_by_status ?? "?"})`
      : "blocked_by:-";
    const reason = entry.blocked_reason
      ? ` reason:"${entry.blocked_reason}"`
      : "";
    const note = entry.unblock_note ? ` unblock:"${entry.unblock_note}"` : "";
    lines.push(`- ${entry.id} "${entry.title}" ${by}${reason}${note}`);
  }
  lines.push("");
}

function pushFilesSection(lines: string[], result: ContextResult): void {
  if (!result.files || result.files.length === 0) {
    return;
  }
  lines.push("## Hot files");
  for (const file of result.files) {
    lines.push(
      `- ${file.path} refs:${file.references} items:[${file.items.join(",")}]`,
    );
  }
  lines.push("");
}

function pushWorkloadSection(lines: string[], result: ContextResult): void {
  if (!result.workload || result.workload.length === 0) {
    return;
  }
  lines.push("## Workload");
  for (const entry of result.workload) {
    const who = entry.assignee ?? "(unassigned)";
    lines.push(
      `- ${who} active:${entry.active} wip:${entry.in_progress} items:[${entry.items.join(",")}]`,
    );
  }
  lines.push("");
}

function pushStalenessSection(lines: string[], result: ContextResult): void {
  if (!result.staleness || result.staleness.length === 0) {
    return;
  }
  lines.push("## Stale items");
  for (const entry of result.staleness) {
    lines.push(
      `- ${entry.id} ${entry.status} stale:${entry.stale_days}d last:${entry.updated_at.slice(0, 10)} "${entry.title}"`,
    );
  }
  lines.push("");
}

/** Select a deterministic failure prefix within the Markdown row and native token bounds. */
function boundedTestHealthFailures(tests: TestHealthSummary, limit: number, tokenBudget: number): string[] {
  const included: string[] = [];
  let usedTokens = 0;
  for (const id of tests.items_failing) {
    if (included.length >= limit) break;
    const tokens = estimateJsonTokens(id);
    if (usedTokens + tokens > tokenBudget) break;
    included.push(id);
    usedTokens += tokens;
  }
  return included;
}

/** Render exact test counters with bounded failure detail and an explicit omitted count. */
function pushTestHealthSection(lines: string[], result: ContextResult): void {
  if (!result.tests) {
    return;
  }
  lines.push("## Test health");
  lines.push(`- ${result.tests.scope}: ${result.tests.total_items}`);
  lines.push(`- items_with_tests: ${result.tests.items_with_tests}`);
  lines.push(
    `- items_with_recent_runs: ${result.tests.items_with_recent_runs}`,
  );
  lines.push(
    `- passed: ${result.tests.recent_runs.passed}, failed: ${result.tests.recent_runs.failed}, skipped: ${result.tests.recent_runs.skipped}`,
  );
  const failures = boundedTestHealthFailures(result.tests, result.applied_limit ?? DEFAULT_CONTEXT_LIMIT, result.filters.token_budget);
  if (failures.length > 0) {
    lines.push(`- items_failing: [${failures.join(",")}]`);
  }
  const omitted = result.tests.items_failing.length - failures.length;
  if (omitted > 0) {
    lines.push(`- items_failing_omitted: ${omitted}`);
  }
  lines.push("");
}

function pushEmptyContextSuggestions(
  lines: string[],
  result: ContextResult,
): void {
  const isEmpty =
    result.summary.active_items === 0 &&
    result.summary.blocked === 0 &&
    result.agenda.summary.events === 0;
  if (!isEmpty) {
    return;
  }
  lines.push("## Suggestions");
  lines.push("No active work items or upcoming events. Consider:");
  lines.push('- `pm create --type Task --title "..."` to add a new work item');
  lines.push(
    "- `pm list --status closed --limit 5` to review recent completions",
  );
  lines.push("- `pm search <keywords>` to find related past work");
  lines.push("- `pm aggregate` for a full project status overview");
}

/** The unowned and idle in-progress counts, rendered only when non-zero like their JSON keys (GH-1724). */
function renderUnattendedCounts(summary: ContextSummary): string {
  return [
    summary.in_progress_unowned === undefined ? "" : `, in_progress_unowned: ${summary.in_progress_unowned}`,
    summary.in_progress_idle === undefined ? "" : `, in_progress_idle: ${summary.in_progress_idle}`,
  ].join("");
}

/**
 * Render the active and in-progress counts. While the progress status carries
 * the active role, in_progress is a part of active_items and renders inside
 * it; otherwise it renders on its own line, so it never reads as a
 * subdivision of a total it is not part of (GH-1756).
 */
function renderActiveSummaryLines(summary: ContextSummary): string[] {
  const unattended = renderUnattendedCounts(summary);
  if (summary.active_items === summary.open + summary.in_progress) {
    return [`- active_items: ${summary.active_items} (in_progress: ${summary.in_progress}${unattended}, open: ${summary.open})`];
  }
  return [
    `- active_items: ${summary.active_items} (open: ${summary.open})`,
    `- in_progress: ${summary.in_progress} (outside active_items${unattended})`,
  ];
}

/** Implements render context markdown for the public runtime surface of this module. */
export function renderContextMarkdown(result: ContextResult): string {
  const lines: string[] = [];
  const focusFields = result.focus_fields;
  const renderFocus = (item: ContextFocusItem): string =>
    focusFields
      ? formatProjectedFocusLine(item, focusFields)
      : formatFocusLine(item);
  lines.push("# pm context");
  lines.push("");
  lines.push(`- now: ${result.now}`);
  lines.push(`- depth: ${result.depth}`);
  if (result.filters.parent) {
    lines.push(`- scope: subtree of ${result.filters.parent}`);
  }
  lines.push(...renderActiveSummaryLines(result.summary));
  if (result.summary.total_items !== undefined) {
    lines.push(
      `- total_items: ${result.summary.total_items} (closed: ${result.summary.closed ?? 0}, canceled: ${result.summary.canceled ?? 0})`,
    );
  }
  lines.push(`- agenda_events: ${result.summary.agenda_events}`);
  lines.push(
    `- blocked_fallback_used: ${result.summary.blocked_fallback_used}`,
  );
  if (result.extension_health) {
    lines.push(...renderExtensionHealthMarkdown(result.extension_health));
  }
  const renderedSections = result.sections_included.filter(
    (section) => section !== "blockers" || (result.blockers?.length ?? 0) > 0,
  );
  if (renderedSections.length > 0) {
    lines.push(`- sections: ${renderedSections.join(", ")}`);
  }
  lines.push("");

  pushContextFocusSection(
    lines,
    "High-level focus",
    result.high_level,
    "No high-level active items.",
    renderFocus,
  );
  pushContextFocusSection(
    lines,
    "Low-level focus",
    result.low_level,
    "No low-level active items.",
    renderFocus,
  );
  pushBlockedFallbackSection(lines, result, renderFocus);
  pushAgendaSection(lines, result);
  if (result.workspace_memory) {
    lines.push("## Workspace memory");
    for (const rollup of result.workspace_memory.rollups) {
      lines.push(
        `- ${rollup.kind}:${rollup.key} — ${rollup.label} (${rollup.item_count} completed, latest ${rollup.last_closed_at})`,
      );
    }
    lines.push("");
  }
  pushHierarchySection(lines, result);
  pushProgressSection(lines, result);
  pushRecentlyCreatedSection(lines, result, focusFields, renderFocus);
  pushUnparentedSection(lines, result, renderFocus);
  pushActivitySection(lines, result);
  pushBlockersSection(lines, result);
  pushFilesSection(lines, result);
  pushWorkloadSection(lines, result);
  pushStalenessSection(lines, result);
  pushTestHealthSection(lines, result);
  pushEmptyContextSuggestions(lines, result);

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Main runner
// ---------------------------------------------------------------------------

interface ContextRuntime {
  settings: PmSettings;
  contextSettings: ContextSettings;
  statusRegistry: RuntimeStatusRegistry;
  depth: ContextDepth;
  limit: number;
  sectionsIncluded: ContextSectionName[];
  activityLimit: number;
  staleThresholdDays: number;
  parentScope: string | undefined;
  focusFields: string[] | undefined;
  tokenBudget: number;
  baseListOptions: Record<string, unknown>;
}

interface ContextCorpus {
  listed: Awaited<ReturnType<typeof runList>>;
  listedItemMetadata: ItemMetadata[];
  allItems: ItemMetadata[];
  fullCorpus: ItemMetadata[];
  /** Unfiltered corpus for blocker, container and subtree resolution, so edges outside a filter still resolve. */
  edgeCorpus: ItemMetadata[];
  subtreeIds: Set<string> | undefined;
}

/** Filter echo keys a context list reports even when no selection filter applied. */
const CONTEXT_UNFILTERED_LIST_ECHO_KEYS: ReadonlySet<string> = new Set([
  "status",
  "no_truncate",
  "limit",
  "sort",
  "order",
]);

/** Whether the list echo shows a selection filter that removed items from the corpus. */
function contextListWasFiltered(filters: Record<string, unknown>): boolean {
  const { runtime_filters: runtimeFilters, ...selection } = filters;
  return (
    Object.keys(selection).some((key) => !CONTEXT_UNFILTERED_LIST_ECHO_KEYS.has(key)) ||
    Object.keys(Object(runtimeFilters)).length > 0
  );
}

/** Reuse the listed corpus when unfiltered; otherwise scan once without filters so reverse `blocks` edges and parents outside the filter resolve. */
async function loadContextEdgeCorpus(
  global: GlobalOptions,
  listed: Awaited<ReturnType<typeof runList>>,
): Promise<ItemMetadata[]> {
  if (!contextListWasFiltered(listed.filters)) {
    return listed.items as ItemMetadata[];
  }
  const unfiltered = await runList(
    undefined,
    buildUnpaginatedContextListOptions({}, { excludeTerminal: false }),
    global,
  );
  return unfiltered.items as ItemMetadata[];
}

interface ContextFocusGroups {
  activeItems: ItemMetadata[];
  blockedItems: ItemMetadata[];
  highLevel: ContextFocusItem[];
  lowLevel: ContextFocusItem[];
  blockedFallback: ContextFocusItem[];
  blockedFallbackUsed: boolean;
  ranking: ContextRelevanceReport<ItemMetadata>;
  packing: ContextPackingReport<ItemMetadata>;
  featureStore: ContextSignalStoreReadResult;
  pageExtras: {
    has_more?: boolean;
    next_cursor?: string;
    applied_limit?: number;
    truncated?: true;
  };
}

interface ContextOptionalSections {
  hierarchy?: HierarchyNode[];
  activity?: RecentActivityResult;
  progress?: ProgressEntry[];
  blockersSection?: BlockerEntry[];
  recentlyCreated?: RecentContextItem[];
  unparented?: ContextFocusItem[];
  filesSection?: HotFile[];
  workload?: WorkloadEntry[];
  staleness?: StaleEntry[];
  tests?: TestHealthSummary;
}

async function resolveContextRuntime(
  options: ContextOptions,
  global: GlobalOptions,
): Promise<Omit<ContextRuntime, "tokenBudget">> {
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  const settings = await readSettings(pmRoot);
  /* c8 ignore start -- settings persistence currently always materializes context defaults */
  const contextSettings = settings.context ?? SETTINGS_DEFAULTS.context;
  /* c8 ignore stop */
  const statusRegistry = resolveRuntimeStatusRegistry(settings.schema);
  const depth = parseContextDepth(options.depth, contextSettings);
  const limit = parseContextLimit(options.limit ?? options.maxItems, depth);
  return {
    settings,
    contextSettings,
    statusRegistry,
    depth,
    limit,
    sectionsIncluded: parseContextSections(
      options.section,
      depth,
      contextSettings,
    ),
    activityLimit: parseActivityLimit(options.activityLimit, contextSettings),
    staleThresholdDays: parseStaleThresholdDays(
      options.staleThreshold,
      contextSettings,
    ),
    parentScope: parseContextParent(options.parent),
    focusFields: parseContextFocusFields(options.fields),
    baseListOptions: stripListProjectionFlags(options),
  };
}

function contextNeedsAllItems(sectionsIncluded: ContextSectionName[]): boolean {
  return sectionsIncluded.some((section) =>
    [
      "hierarchy",
      "progress",
      "blockers",
      "staleness",
      "recently_created",
      "unparented",
    ].includes(section),
  );
}

function buildUnpaginatedContextListOptions(
  baseListOptions: Record<string, unknown>,
  extra: Partial<ListOptions>,
): ListOptions {
  return {
    ...baseListOptions,
    ...extra,
    noTruncate: true,
    limit: undefined,
    offset: undefined,
    after: undefined,
  };
}

async function loadContextCorpus(
  global: GlobalOptions,
  runtime: Omit<ContextRuntime, "tokenBudget">,
): Promise<ContextCorpus> {
  // One full-corpus scan serves every consumer: runList always reads all item
  // files before filtering, so deriving the non-terminal subset in memory is
  // free and keeps terminal blocker targets available for the shared
  // edge-aware blocked classification (GH-578).
  const listed = await runList(
    undefined,
    buildUnpaginatedContextListOptions(runtime.baseListOptions, {
      excludeTerminal: false,
    }),
    global,
  );
  const fullCorpus = listed.items as ItemMetadata[];
  const edgeCorpus = await loadContextEdgeCorpus(global, listed);
  let listedItemMetadata = fullCorpus.filter(
    (item) => !isTerminalStatus(item.status, runtime.statusRegistry),
  );
  let allItems: ItemMetadata[] = fullCorpus;
  const subtreeIds = resolveContextSubtreeIds(runtime.parentScope, edgeCorpus);
  if (subtreeIds) {
    listedItemMetadata = listedItemMetadata.filter((item) =>
      subtreeIds.has(item.id.trim().toLowerCase()),
    );
    allItems = allItems.filter((item) =>
      subtreeIds.has(item.id.trim().toLowerCase()),
    );
  }
  return { listed, listedItemMetadata, allItems, fullCorpus, edgeCorpus, subtreeIds };
}

function resolveContextSubtreeIds(
  parentScope: string | undefined,
  fullCorpus: ItemMetadata[],
): Set<string> | undefined {
  if (parentScope === undefined) {
    return undefined;
  }
  const subtree = collectSubtreeIds(fullCorpus, parentScope);
  if (!subtree.found) {
    throw new PmCliError(
      `Context --parent item not found: ${parentScope}`,
      EXIT_CODE.NOT_FOUND,
    );
  }
  return subtree.ids;
}

/** Classify strategic and human-directed context through the shared execution rules. */
function collectHighLevelContextIds(
  activeItems: ItemMetadata[],
  fullCorpus: ItemMetadata[],
  statusRegistry: RuntimeStatusRegistry,
  typeRegistry: ItemTypeRegistry,
): Set<string> {
  const containers = new Set(
    computeActionabilityReport(activeItems, fullCorpus, statusRegistry, typeRegistry)
      .containers.map((entry) => entry.item.id),
  );
  return new Set(activeItems.filter((item) =>
    HIGH_LEVEL_TYPES.has(item.type) || containers.has(item.id) ||
    resolveItemExecutionRole(item.type, typeRegistry) !== "agent",
  ).map((item) => item.id));
}

async function resolveContextFocusGroups(
  listedItemMetadata: ItemMetadata[],
  allItems: ItemMetadata[],
  fullCorpus: ItemMetadata[],
  blockedIds: ReadonlySet<string>,
  statusRegistry: RuntimeStatusRegistry,
  sectionsIncluded: ContextSectionName[],
  limit: number,
  now: string,
  author: string,
  cursor: string | undefined,
  cursorFingerprint: string,
  useBoundedPage: boolean,
  pmRoot: string,
  tokenBudget: number,
  claimFocus: Readonly<Record<string, number>> | undefined,
  typeRegistry: ItemTypeRegistry,
): Promise<ContextFocusGroups> {
  const structural = [...listedItemMetadata].sort((left, right) =>
    compareCriticalItems(left, right, statusRegistry),
  );
  const usage = await readContextUsageAffinity({
    pmRoot,
    author,
    enabled: process.env.PM_CONTEXT_USAGE_DISABLED !== "1",
  });
  const featureStore = await readWorkspaceContextSignals(structural, {
    pmRoot,
    storeKey: "context",
    statusRegistry,
    now,
    author,
    usageAffinity: usage.affinity,
    claimFocus,
  });
  const ranking = await scoreContextCandidatesWithActiveExtensions(
    "context",
    featureStore.candidates,
  );
  const ranked = ranking.ranked.map((entry) => entry.item);
  const activeStatuses = statusRegistry.active_statuses;
  const rankedActiveItems = ranked.filter((item) =>
    activeStatuses.has(normalizeStatusForRegistry(item.status, statusRegistry)),
  );
  const pageStart = useBoundedPage
    ? resolveQueryCursorStart(
        rankedActiveItems,
        cursor,
        cursorFingerprint,
        (item) => item.id,
      )
    : 0;
  const focusPage = useBoundedPage
    ? rankedActiveItems.slice(pageStart, pageStart + limit)
    : rankedActiveItems;
  const hasMore =
    useBoundedPage &&
    focusPage.length > 0 &&
    pageStart + focusPage.length < rankedActiveItems.length;
  const nextCursor =
    hasMore && focusPage.length > 0
      ? encodeQueryCursor(
          cursorFingerprint,
          focusPage[focusPage.length - 1]!.id,
          pageStart + focusPage.length - 1,
        )
      : undefined;
  const rankedBlockedItems = ranked.filter((item) =>
    blockedIds.has(item.id.trim().toLowerCase()),
  );
  const packingIds = new Set([
    ...focusPage.map((item) => item.id),
    // Active blocked rows already belong to the producer page. Only lifecycle
    // blocked companions may be added independently for blocker/fallback detail.
    ...rankedBlockedItems
      .filter((item) => !activeStatuses.has(normalizeStatusForRegistry(item.status, statusRegistry)))
      .slice(0, limit).map((item) => item.id),
  ]);
  const packing = packRankedContextItems(
    {
      ...ranking,
      ranked: ranking.ranked.filter((entry) => packingIds.has(entry.id)),
    },
    tokenBudget,
    new Set(
      Object.entries(claimFocus ?? {})
        .filter(([, affinity]) => affinity >= 1)
        .map(([id]) => id),
    ),
  );
  const packedItems = packing.included.map((entry) => entry.item);
  const activeItems = packedItems.filter((item) =>
    activeStatuses.has(normalizeStatusForRegistry(item.status, statusRegistry)),
  );
  const blockedItems = packedItems.filter((item) =>
    blockedIds.has(item.id.trim().toLowerCase()),
  );
  const childrenByParent = buildChildrenByParent(allItems);
  const focusChildrenByParent = contextNeedsAllItems(sectionsIncluded)
    ? childrenByParent
    : undefined;
  const fullCorpusById = new Map(
    fullCorpus.map((item) => [item.id.trim().toLowerCase(), item]),
  );
  const projectFocusItem = (item: ItemMetadata): ContextFocusItem => {
    const focus = toContextFocusItem(
      item,
      statusRegistry,
      focusChildrenByParent,
    );
    if (!blockedIds.has(item.id.trim().toLowerCase())) {
      return focus;
    }
    focus.blocked = true;
    focus.blocker_ids = resolveItemBlockers(
      item,
      fullCorpusById,
      statusRegistry,
    )
      .filter((blocker) => !blocker.resolved)
      .map((blocker) => blocker.id);
    return focus;
  };
  const highLevelIds = collectHighLevelContextIds(activeItems, fullCorpus, statusRegistry, typeRegistry);
  const highLevel = activeItems
    .filter((item) => highLevelIds.has(item.id))
    .slice(0, useBoundedPage ? focusPage.length : limit)
    .map(projectFocusItem);
  const lowLevel = activeItems
    .filter((item) => !highLevelIds.has(item.id))
    .slice(0, useBoundedPage ? focusPage.length : limit)
    .map(projectFocusItem);
  const blockedFallbackUsed = rankedActiveItems.length === 0;
  return {
    activeItems,
    blockedItems,
    highLevel,
    lowLevel,
    blockedFallback: blockedFallbackUsed
      ? blockedItems.slice(0, limit).map(projectFocusItem)
      : [],
    blockedFallbackUsed,
    ranking,
    packing,
    featureStore,
    pageExtras: {
      ...(useBoundedPage ? { applied_limit: limit } : {}),
      ...(hasMore ? { has_more: true, truncated: true } : {}),
      ...(nextCursor ? { next_cursor: nextCursor } : {}),
    },
  };
}

/** Bind context continuation to tracker scope and semantic filters while allowing rendering changes. */
function buildContextCursorFingerprint(options: ContextOptions, pmRoot: string): string {
  return createQueryFingerprint(
    "context",
    { pmRoot, options: selectCursorSemanticOptions(
      options as Readonly<Record<string, unknown>>,
      CONTEXT_FLAG_CONTRACTS,
    ) },
  );
}

function shouldPageContextFocus(
  options: ContextOptions,
  corpusItemCount: number,
): boolean {
  return (
    options.limit !== undefined ||
    options.maxItems !== undefined ||
    options.after !== undefined ||
    corpusItemCount >= CONTEXT_SCALE_THRESHOLD
  );
}

/** Build the calendar agenda independently of the context focus continuation cursor. */
async function buildContextAgenda(
  global: GlobalOptions,
  runtime: ContextRuntime,
  subtreeIds: Set<string> | undefined,
  listedFocusIds: ReadonlySet<string>,
): Promise<{
  agenda: Awaited<ReturnType<typeof runCalendar>>;
  agendaEvents: ContextAgendaEvent[];
  agendaSummary: ContextAgendaSummary;
}> {
  const calendarOptions: CalendarOptions = {
    ...runtime.baseListOptions,
    // The context cursor addresses focus rows, never the nested calendar producer.
    after: undefined,
    view: "agenda",
    include: "all",
    limit:
      runtime.parentScope === undefined ? String(runtime.limit) : undefined,
  };
  const agenda = await runCalendar(calendarOptions, global);
  const scopedAgenda =
    subtreeIds === undefined
      ? agenda.events
      : agenda.events.filter((event) =>
          subtreeIds.has(event.item_id.trim().toLowerCase()),
        );
  const fullAgendaEvents = filterTerminalCalendarEvents(
    scopedAgenda,
    runtime.statusRegistry,
  ).slice(0, runtime.limit);
  const agendaEvents: ContextAgendaEvent[] = fullAgendaEvents.map((event) => {
    if (!listedFocusIds.has(event.item_id)) {
      return event;
    }
    return {
      at: event.at,
      date: event.date,
      kind: event.kind,
      item_id: event.item_id,
      reference_only: true,
      ...(event.kind === "reminder"
        ? { reminder_text: event.reminder_text }
        : {}),
      ...(event.kind === "event"
        ? {
            event_title: event.event_title,
            event_recurring: event.event_recurring,
          }
        : {}),
    };
  });
  return {
    agenda,
    agendaEvents,
    agendaSummary: summarizeAgenda(fullAgendaEvents),
  };
}

function countContextStatus(
  items: ItemMetadata[],
  status: string | undefined,
  statusRegistry: RuntimeStatusRegistry,
): number {
  const targetStatus = normalizeStatusForRegistry(String(status), statusRegistry);
  return items.filter(
    (item) =>
      normalizeStatusForRegistry(item.status, statusRegistry) === targetStatus,
  ).length;
}

/** Assemble requested sections while keeping population counters independent of focus selection. */
async function buildOptionalContextSections(params: {
  runtime: ContextRuntime;
  allItems: ItemMetadata[];
  fullCorpus: ItemMetadata[];
  blockedIds: ReadonlySet<string>;
  focusGroups: ContextFocusGroups;
  now: string;
  global: GlobalOptions;
}): Promise<ContextOptionalSections> {
  const {
    runtime,
    allItems,
    fullCorpus,
    blockedIds,
    focusGroups,
    now,
    global,
  } = params;
  const childrenByParent = buildChildrenByParent(allItems);
  const allNonTerminal = allItems.filter(
    (item) => !isTerminalStatus(item.status, runtime.statusRegistry),
  );
  const has = (section: ContextSectionName) =>
    runtime.sectionsIncluded.includes(section);
  return {
    hierarchy: has("hierarchy")
      ? buildHierarchy(
          allItems,
          focusGroups.activeItems,
          runtime.statusRegistry,
          runtime.limit,
        )
      : undefined,
    activity: has("activity")
      ? await buildActivity(runtime.activityLimit, global)
      : undefined,
    progress: has("progress")
      ? buildProgress(
          allItems,
          focusGroups.activeItems,
          blockedIds,
          runtime.statusRegistry,
          runtime.limit,
        )
      : undefined,
    blockersSection: has("blockers")
      ? buildBlockers(
          focusGroups.blockedItems,
          fullCorpus,
          runtime.statusRegistry,
          runtime.limit,
        )
      : undefined,
    recentlyCreated: has("recently_created")
      ? buildRecentlyCreated(
          allNonTerminal,
          runtime.statusRegistry,
          childrenByParent,
          runtime.limit,
        )
      : undefined,
    unparented: has("unparented")
      ? buildUnparented(
          allNonTerminal,
          runtime.statusRegistry,
          childrenByParent,
          runtime.limit,
        )
      : undefined,
    filesSection: has("files")
      ? buildHotFiles(focusGroups.activeItems, runtime.limit)
      : undefined,
    workload: has("workload")
      ? buildWorkload(
          focusGroups.activeItems,
          runtime.statusRegistry,
          runtime.limit,
        )
      : undefined,
    staleness: has("staleness")
      ? buildStaleness(
          allNonTerminal,
          runtime.staleThresholdDays,
          now,
          runtime.limit,
        )
      : undefined,
    tests: has("tests") ? buildTestHealth(allItems.filter((item) =>
      runtime.statusRegistry.active_statuses.has(normalizeStatusForRegistry(item.status, runtime.statusRegistry)),
    )) : undefined,
  };
}

function buildContextSummaryExtras(
  allItems: ItemMetadata[],
  statusRegistry: RuntimeStatusRegistry,
  blockedIds: ReadonlySet<string>,
  inProgressWork: InProgressWorkScan,
): Pick<ContextSummary, "scope" | "active_items" | "open" | "in_progress" | "in_progress_unowned" | "in_progress_idle" | "blocked" | "total_items" | "closed" | "canceled"> {
  const canceledStatus = normalizeStatusInput("canceled", statusRegistry);
  const activeItems = allItems.filter((item) =>
    statusRegistry.active_statuses.has(normalizeStatusForRegistry(item.status, statusRegistry)),
  );
  // in_progress and its two advisories count one population: every item in
  // the configured progress status, whatever role that status carries
  // (GH-1756). open stays the active items outside it.
  const inProgress = countContextStatus(allItems, statusRegistry.in_progress_status, statusRegistry);
  return {
    scope: "matching_items",
    active_items: activeItems.length,
    open: activeItems.length - countContextStatus(activeItems, statusRegistry.in_progress_status, statusRegistry),
    in_progress: inProgress,
    ...(inProgressWork.unowned.count > 0 ? { in_progress_unowned: inProgressWork.unowned.count } : {}),
    ...(inProgressWork.idle.count > 0 ? { in_progress_idle: inProgressWork.idle.count } : {}),
    blocked: allItems.filter((item) => blockedIds.has(item.id.trim().toLowerCase())).length,
    total_items: allItems.length,
    closed: allItems.filter((item) =>
      isClosedStatus(item.status, statusRegistry),
    ).length,
    canceled: allItems.filter(
      (item) =>
        normalizeStatusForRegistry(item.status, statusRegistry) ===
        canceledStatus,
    ).length,
  };
}

function attachOptionalContextSections(
  result: ContextResult,
  sections: ContextOptionalSections,
  warningDetails: ContextSignalStoreReadResult["warning_details"],
): void {
  if (sections.hierarchy) result.hierarchy = sections.hierarchy;
  if (sections.activity) {
    result.activity = sections.activity.rows;
    if (sections.activity.history_read) {
      result.activity_history_read = sections.activity.history_read;
    }
  }
  if (sections.progress) result.progress = sections.progress;
  if (sections.blockersSection) result.blockers = sections.blockersSection;
  if (sections.recentlyCreated)
    result.recently_created = sections.recentlyCreated;
  if (sections.unparented) result.unparented = sections.unparented;
  if (sections.filesSection) result.files = sections.filesSection;
  if (sections.workload) result.workload = sections.workload;
  if (sections.staleness) result.staleness = sections.staleness;
  if (sections.tests) result.tests = sections.tests;
  if (warningDetails !== undefined && warningDetails.length > 0) {
    result.warning_details = warningDetails;
  }
}

function applyContextFocusProjection(
  result: ContextResult,
  focusFields: string[] | undefined,
): void {
  if (!focusFields) {
    return;
  }
  result.focus_fields = focusFields;
  result.high_level = projectContextFocusRows(result.high_level, focusFields);
  result.low_level = projectContextFocusRows(result.low_level, focusFields);
  result.blocked_fallback = projectContextFocusRows(
    result.blocked_fallback,
    focusFields,
  );
  if (result.recently_created) {
    result.recently_created = projectContextFocusRows(
      result.recently_created,
      focusFields,
    ) as RecentContextItem[];
  }
  if (result.unparented) {
    result.unparented = projectContextFocusRows(result.unparented, focusFields);
  }
}

/**
 * Remove redundant context tags while preserving their provenance. Identical
 * child tag sets are folded only when the parent row is present in the same
 * bounded result, so consumers never need an unavailable follow-up read.
 * `--no-tags` removes both tag values and inheritance markers.
 */
export function applyContextTagProjection(
  result: ContextResult,
  noTags: boolean,
): void {
  const rows = [
    result.high_level,
    result.low_level,
    result.blocked_fallback,
    result.recently_created ?? [],
    result.unparented ?? [],
  ].flat();
  if (noTags) {
    for (const row of rows) {
      delete row.tags;
      delete row.tags_inherited;
    }
    return;
  }
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  const originalTagSignatures = new Map(
    rows.map((row) => [
      row.id,
      row.tags ? [...row.tags].sort().join("\0") : undefined,
    ]),
  );
  for (const row of rows) {
    if (!row.parent || !row.tags) {
      continue;
    }
    const parent = rowsById.get(row.parent);
    if (
      parent &&
      originalTagSignatures.get(row.id) === originalTagSignatures.get(parent.id)
    ) {
      delete row.tags;
      row.tags_inherited = parent.id;
    }
  }
}

function maybeAttachEmptyContextSuggestions(
  result: ContextResult,
  activeItems: ItemMetadata[],
  blockedItems: ItemMetadata[],
): void {
  if (
    activeItems.length > 0 ||
    blockedItems.length > 0 ||
    result.agenda.events.length > 0
  ) {
    return;
  }
  result.suggestions = [
    'pm create --type Task --title "..." to add a new work item',
    "pm list --status closed --limit 5 to review recent completions",
    "pm search <keywords> to find related past work",
    "pm aggregate for a full project status overview",
  ];
}

async function attachContextUsageFeedback(
  result: ContextResult,
  focusGroups: ContextFocusGroups,
  pmRoot: string,
  author: string,
): Promise<void> {
  try {
    const included = new Set(
      focusGroups.packing.included.map((entry) => entry.id),
    );
    const rows = focusGroups.ranking.ranked.map((entry) => ({
      id: entry.id,
      rank: entry.rank,
      included: included.has(entry.id),
    }));
    const rankedIds = new Set(rows.map((row) => row.id));
    for (const id of collectContextUsageDeliveredItemIds(result, "context")) {
      if (!rankedIds.has(id)) {
        rows.push({ id, rank: rows.length + 1, included: false });
        rankedIds.add(id);
      }
    }
    const receipt = await recordContextUsageServing({
      pmRoot,
      author,
      surface: "context",
      profile: focusGroups.packing.profile,
      rows,
      enabled: process.env.PM_CONTEXT_USAGE_DISABLED !== "1",
    });
    attachContextUsageServingReceipt(result, receipt);
  } catch {
    result.warnings = mergeSortedWarnings(result.warnings, [
      "context_usage_feedback_write_failed",
    ]);
  }
}

/** Resolve the optional static extension-health projection without module imports. */
export async function resolveContextExtensionHealthProjection(
  omitted: boolean,
  pmRoot: string,
  settings: PmSettings,
  noExtensions = false,
): Promise<Pick<ContextResult, "extension_health">> {
  if (omitted) return {};
  const discovery = await discoverExtensions({
    pmRoot,
    settings,
    cwd: process.cwd(),
    noExtensions: false,
  });
  if (discovery.discovered.length === 0) return {};
  // Offline by design: updates come from what the last `pm package manage` check observed, never a network call.
  // Each scope's observations and managed records sit beside its extensions directory.
  const scopes = await Promise.all((["project", "global"] as const).map(async (scope) => {
    const extensionsRoot = discovery.roots[scope];
    // Managed metadata is optional evidence here: a corrupt or unreadable file means unknown updates, never a failed context read.
    const [observations, records] = await Promise.all([
      readExtensionUpdateObservations(path.dirname(extensionsRoot)),
      readStrictManagedRecords(extensionsRoot).then((records) => records ?? []),
    ]);
    return [scope, { observations, records }] as const;
  }));
  const scopeEvidence = new Map(scopes);
  const loadedScopeByName = new Map(discovery.effective.map((entry) => [entry.name, entry.layer]));
  const loadedCopies = new Set(discovery.effective.map((entry) => `${entry.layer}:${entry.directory}`));
  const loaded = new Set<ContextExtensionHealthRow>();
  const packages: ContextExtensionHealthRow[] = discovery.discovered
    .map((diagnostic) => {
      const name = diagnostic.name ?? diagnostic.directory;
      const loadedScope = diagnostic.name === null ? undefined : loadedScopeByName.get(diagnostic.name);
      const evidence = scopeEvidence.get(diagnostic.layer)!;
      // A record written for another package or another version in this directory lends nothing (pm-gh1824).
      const record = findManagedRecordForInstallation(evidence.records, { directory: diagnostic.directory, name, version: diagnostic.version });
      const row = {
        name,
        scope: diagnostic.layer,
        version: diagnostic.version,
        status: diagnostic.status === "ok" ? ("ok" as const) : ("degraded" as const),
        update: resolveObservedUpdateVersion(findApplicableUpdateObservation(evidence.observations, { name, version: diagnostic.version, updated_at: record?.updated_at, source: record?.source })),
        // Directory identity decides, so a losing copy in the same scope is marked too (Codex review round 8).
        shadowed_by: loadedScope !== undefined && !loadedCopies.has(`${diagnostic.layer}:${diagnostic.directory}`) ? loadedScope : null,
      };
      if (loadedCopies.has(`${diagnostic.layer}:${diagnostic.directory}`)) loaded.add(row);
      return row;
    })
    .sort((left, right) => left.name.localeCompare(right.name) || left.scope.localeCompare(right.scope));
  const degraded = packages.filter(
    (entry) => entry.status === "degraded",
  ).length;
  // Only the copy the runtime loads counts: a shadowed or disabled copy keeps its row but earns no upgrade hint.
  const updatable = packages.filter((entry) => typeof entry.update === "string" && loaded.has(entry));
  return {
    extension_health: {
      total: packages.length,
      ok: packages.length - degraded,
      degraded,
      updates_available: updatable.length,
      ...(updatable.length > 0 ? { next: buildExtensionUpgradeHints(updatable, pmRoot, noExtensions) } : {}),
      packages: packages.slice(0, 20),
      ...(packages.length > 20 ? { truncated: true } : {}),
    },
  };
}

/**
 * The Markdown summary line of `extension_health`. `next` is present exactly when
 * `updates_available` is above zero; a hint holding a line break (a tracker path may
 * contain one) goes in a fenced block after the line, because a code span turns
 * line breaks into spaces.
 */
function renderExtensionHealthMarkdown(health: ContextExtensionHealth): string[] {
  // Manifest-controlled names are escaped as plain text, and each hint sits in its own fenced block after the
  // line, so no name can open or close a code span around a command (Codex review round 7).
  const degradedNames = health.packages.filter((entry) => entry.status === "degraded").map((entry) => escapeMarkdownText(entry.name));
  const next = health.next;
  const updates = next === undefined ? "" : `, ${String(health.updates_available)} with a known update (check with the commands below)`;
  // Copies that carry more than "ok" (degraded, a known update, or shadowed by another scope) get their own line,
  // so a Markdown reader can tell same-named copies apart (CodeRabbit review round 8).
  const notable = health.packages.filter((row) => row.status === "degraded" || typeof row.update === "string" || typeof row.shadowed_by === "string");
  return [
    `- extensions: ${health.ok} ok, ${health.degraded} degraded${degradedNames.length > 0 ? ` (${degradedNames.join(", ")})` : ""}${updates}`,
    ...notable.map(renderExtensionHealthRowMarkdown),
    ...(next ?? []).map(renderExtensionHintMarkdown),
  ];
}

/**
 * A live-check hint as a fenced command, unless its tracker path carries a terminal control character other than a
 * line break or tab: such a path cannot be shown without driving the terminal, so the reader is pointed at the exact
 * structured `next` value instead (Codex review round 20).
 */
function renderExtensionHintMarkdown(hint: string): string {
  return /\p{Cc}/u.test(hint.replace(/[\n\t]/gu, ""))
    ? "- a live check command is not shown because the tracker path contains terminal control characters; read it from the JSON `next` field"
    : renderMarkdownFence(hint);
}

/** One notable extension copy as a nested Markdown list item, its manifest-controlled name escaped. */
function renderExtensionHealthRowMarkdown(row: ContextExtensionHealthRow): string {
  const facts = [
    row.status,
    ...(typeof row.update === "string" ? [`update ${escapeMarkdownText(row.update)}`] : []),
    ...(typeof row.shadowed_by === "string" ? [`shadowed by ${row.shadowed_by}`] : []),
  ];
  return `  - ${escapeMarkdownText(row.name)} (${row.scope ?? "unknown scope"}, ${escapeMarkdownText(row.version ?? "unknown version")}): ${facts.join(", ")}`;
}

/**
 * Escape the inline Markdown syntax characters, fold line breaks, and replace every other control character, so an
 * untrusted label renders as one line of literal text and cannot drive the terminal (Codex review round 18).
 */
function escapeMarkdownText(text: string): string {
  return text
    .replace(/[\r\n]+/gu, " ")
    .replace(/\p{Cc}/gu, "\uFFFD")
    .replace(/[\\`*_[\]<>|~]/gu, "\\$&");
}

/** Render a command as a fenced block whose fence no run of backticks inside it can close; it keeps line breaks and shell escapes verbatim. */
function renderMarkdownFence(text: string): string {
  const longestRun = Math.max(0, ...[...text.matchAll(/`+/gu)].map((match) => match[0].length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return `${fence}sh\n${text}\n${fence}`;
}

async function resolveContextSemanticAffinity(
  pmRoot: string,
  author: string,
): Promise<ReturnType<typeof semanticAttributionAffinity>> {
  const identity = detectAgentIdentity();
  const semanticState = await readSessionState(pmRoot);
  const attributionKey = identity.instance || semanticAttributionKey(author);
  return semanticAttributionAffinity(
    semanticState.semantic_attribution?.[attributionKey],
  );
}

/** Implements run context for the public runtime surface of this module. */
export async function runContext(
  options: ContextOptions,
  global: GlobalOptions,
): Promise<ContextResult> {
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  const resolvedRuntime = await resolveContextRuntime(options, global);
  const corpus = await loadContextCorpus(global, resolvedRuntime);
  const scaledLimit = resolveContextLimitAtScale(
    resolvedRuntime.limit,
    corpus.fullCorpus.length,
  );
  const runtime = {
    ...resolvedRuntime,
    limit: scaledLimit,
    tokenBudget: resolveContextTokenBudget(
      options.tokenBudget,
      Math.max(256, scaledLimit * 160),
    ),
  };
  const author = resolveAuthor(undefined, runtime.settings.author_default);
  const claimFocus = await resolveContextSemanticAffinity(pmRoot, author);
  const extensionHealthPromise = resolveContextExtensionHealthProjection(
    options.noExtensionHealth === true,
    pmRoot,
    runtime.settings,
    global.noExtensions === true,
  );
  // Single shared edge-aware blocked classification (GH-578): resolved against
  // the full corpus so terminal blocker targets count as satisfied at every depth.
  const blockedIds = collectDependencyBlockedIds(
    corpus.edgeCorpus,
    runtime.statusRegistry,
  );
  const focusGroups = await resolveContextFocusGroups(
    corpus.listedItemMetadata,
    corpus.allItems,
    corpus.edgeCorpus,
    blockedIds,
    runtime.statusRegistry,
    runtime.sectionsIncluded,
    runtime.limit,
    nowIso(),
    author,
    options.after,
    buildContextCursorFingerprint(options, pmRoot),
    shouldPageContextFocus(options, corpus.fullCorpus.length),
    pmRoot,
    runtime.tokenBudget,
    claimFocus,
    resolveItemTypeRegistry(runtime.settings, getActiveExtensionRegistrations()),
  );
  const agendaContext = await buildContextAgenda(
    global,
    runtime,
    corpus.subtreeIds,
    new Set(
      [
        ...focusGroups.highLevel,
        ...focusGroups.lowLevel,
        ...focusGroups.blockedFallback,
      ].map((item) => item.id),
    ),
  );
  const workspaceMemory = await readWorkspaceMemory(corpus.fullCorpus, {
    pmRoot,
    statusRegistry: runtime.statusRegistry,
    now: agendaContext.agenda.now,
  });
  const warnings = mergeSortedWarnings(
    corpus.listed.warnings,
    agendaContext.agenda.warnings,
    focusGroups.ranking.warnings,
    [...focusGroups.featureStore.warnings],
    workspaceMemory.warnings,
  );
  const inProgressCount = countContextStatus(
    focusGroups.activeItems,
    runtime.statusRegistry.in_progress_status,
    runtime.statusRegistry,
  );
  const openCount = focusGroups.activeItems.length - inProgressCount;
  const sections = await buildOptionalContextSections({
    runtime,
    allItems: corpus.allItems,
    fullCorpus: corpus.edgeCorpus,
    blockedIds,
    focusGroups,
    now: agendaContext.agenda.now,
    global,
  });
  const summaryExtras = buildContextSummaryExtras(
    corpus.allItems,
    runtime.statusRegistry,
    blockedIds,
    // Unattended in-progress work is counted apart from active work (GH-1724).
    await scanInProgressWork(pmRoot, corpus.allItems, {
      in_progress_status: runtime.statusRegistry.in_progress_status,
      status_registry: runtime.statusRegistry,
      threshold_hours: runtime.settings.mutation_guard.stale_in_progress_hours,
      now: new Date(agendaContext.agenda.now),
    }),
  );

  const result: ContextResult = {
    output_default: "toon",
    now: agendaContext.agenda.now,
    depth: runtime.depth,
    sections_included: runtime.sectionsIncluded,
    window: {
      anchor: agendaContext.agenda.anchor,
      start: agendaContext.agenda.range.start,
      end: agendaContext.agenda.range.end,
      past: agendaContext.agenda.range.past,
      from: agendaContext.agenda.range.from,
      to: agendaContext.agenda.range.to,
    },
    filters: {
      type: options.type ?? null,
      tag: options.tag ?? null,
      priority: options.priority ?? null,
      assignee: options.assignee ?? null,
      assignee_filter: options.assigneeFilter ?? null,
      sprint: options.sprint ?? null,
      release: options.release ?? null,
      limit: options.limit ?? options.maxItems ?? null,
      parent: runtime.parentScope ?? null,
      token_budget: runtime.tokenBudget,
      /* c8 ignore next -- listed/calendar runtime filters are always materialized by their command handlers */
      runtime_filters: (corpus.listed.filters.runtime_filters ??
        agendaContext.agenda.filters.runtime_filters ??
        {}) as Record<string, unknown>,
    },
    summary: {
      returned_focus: {
        active_items: focusGroups.activeItems.length,
        in_progress: inProgressCount,
        open: openCount,
        blocked: focusGroups.blockedItems.length,
      },
      blocked_fallback_used: focusGroups.blockedFallbackUsed,
      high_level: focusGroups.highLevel.length,
      low_level: focusGroups.lowLevel.length,
      agenda_events: agendaContext.agendaSummary.events,
      ...summaryExtras,
    },
    high_level: focusGroups.highLevel,
    low_level: focusGroups.lowLevel,
    blocked_fallback: focusGroups.blockedFallback,
    agenda: {
      summary: agendaContext.agendaSummary,
      events: agendaContext.agendaEvents,
    },
    ...focusGroups.pageExtras,
  };
  result.workspace_memory = selectWorkspaceMemory(
    workspaceMemory,
    Math.min(800, Math.floor(runtime.tokenBudget * 0.2)),
  );
  Object.assign(result, await extensionHealthPromise);

  attachOptionalContextSections(
    result,
    sections,
    focusGroups.featureStore.warning_details,
  );
  applyContextTagProjection(result, options.noTags === true);
  if (options.explainRanking === true) {
    result.ranking = toContextRankingSummary(
      focusGroups.ranking,
      focusGroups.featureStore,
      new Set(
        [
          ...focusGroups.highLevel,
          ...focusGroups.lowLevel,
          ...focusGroups.blockedFallback,
        ].map((entry) => entry.id),
      ),
    );
    result.packing = toContextPackingSummary(focusGroups.packing);
  }
  rememberReadOutputFocusRows(result as unknown as Record<string, unknown>, [...focusGroups.highLevel, ...focusGroups.lowLevel, ...focusGroups.blockedFallback].map((row) => ({
    id: row.id,
    status: normalizeStatusForRegistry(row.status, runtime.statusRegistry) === progressStatusOf(runtime.statusRegistry) ? "in_progress" : "open",
    blocked: row.blocked,
  })));
  applyContextFocusProjection(result, runtime.focusFields);
  refreshReadOutputDeliveredCounts(result as unknown as Record<string, unknown>);
  if (warnings.length > 0) result.warnings = warnings;
  maybeAttachEmptyContextSuggestions(
    result,
    focusGroups.activeItems,
    focusGroups.blockedItems,
  );
  await attachContextUsageFeedback(result, focusGroups, pmRoot, author);

  return result;
}
