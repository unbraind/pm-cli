/**
 * @module sdk/graph/run
 *
 * Workspace-facing `pm graph` runner: one thin orchestrator that loads the
 * tracker once, resolves the fingerprint-keyed workspace assembly through the
 * shared graph cache, and dispatches bounded traversal, path, impact,
 * analytics, governance-audit, and remediation-planning queries through the
 * public graph toolkit. Every projection is counts-first, deterministic, and
 * carries explicit cost, truncation, and cache metadata so agents can budget
 * follow-up reads without re-scanning the workspace; identical repeated
 * queries in long-lived hosts are answered from the memoized snapshot.
 */
import { runWithCacheWrites } from "../../core/store/cache-write-scope.js";
import { assertInitializedTracker } from "../environment/tracker-preflight.js";
import { getActiveExtensionRegistrations } from "../../core/extensions/index.js";
import { isTerminalStatus } from "../../core/item/status.js";
import { resolveItemTypeRegistry } from "../../core/item/type-registry.js";
import { resolveRuntimeStatusRegistry } from "../../core/schema/runtime-schema.js";
import type { GlobalOptions } from "../../core/shared/command-types.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { nowIso } from "../../core/shared/time.js";
import { createUnknownSubcommandError } from "../agent/subcommand-recovery.js";
import { listAllItemMetadataLight } from "../../core/store/item-store.js";
import { resolvePmRoot } from "../../core/store/paths.js";
import { readSettings } from "../../core/store/settings.js";
import {
  parseDirection,
  parseKinds,
  parseMaxDepth,
  parsePositiveInteger,
} from "../dependencies.js";
import {
  analyzeGraphImpact,
  analyzeKnowledgeGraph,
  analyzeRelationshipExecution,
} from "../relationship-analytics.js";
import {
  RelationshipGraph,
  type RelationshipQueryMeta,
} from "../relationships.js";
import {
  computeRelationshipDominators,
  detectRelationshipCommunities,
  findRedundantRelationshipEdges,
} from "./analytics.js";
import {
  computeRelationshipCentrality,
  findRelationshipCutStructure,
} from "./centrality.js";
import { analyzeRelationshipSchedule } from "./scheduling.js";
import {
  deriveRelationshipDeadlines,
  type DeadlineScheduleResult,
  type DeadlineScheduleItem,
} from "./deadline-scheduling.js";
import {
  assembleWorkspaceRelationshipGraph,
  getWorkspaceHierarchyIntegrity,
  resolveWorkspaceRelationshipKindRegistry,
  type WorkspaceRelationshipAssembly,
} from "./assembly.js";
import type { HierarchyIntegrityAnalysis } from "./hierarchy-integrity.js";
import {
  computeWorkspaceGraphFingerprint,
  workspaceGraphCache,
  type GraphCacheMetadata,
} from "./cache.js";
import {
  clearDurableGraphCache,
  durableGraphCacheStatus,
  loadGraphAuditBaseline,
  openDurableGraphCache,
  persistDurableGraphResult,
  saveGraphAuditBaseline,
  shouldPersistDurableGraphCache,
  GRAPH_DURABLE_CACHE_MIN_ITEMS,
  type DurableGraphCacheView,
} from "./durable-cache.js";
import {
  auditWorkspaceRelationshipGraph,
  diffRelationshipAuditSnapshots,
  type RelationshipAuditDelta,
  type RelationshipAuditReport,
  type RelationshipAuditSnapshot,
} from "./governance.js";
import type { RelationshipPopulationCoverage } from "./lifecycle-coverage.js";
import { RELATIONSHIP_AUDIT_FINDING_CODES } from "./governance-contracts.js";
import {
  planRelationshipRemediation,
  type RelationshipRemediationStep,
} from "./remediation.js";
import {
  enumerateRelationshipPaths,
  hierarchyAncestors,
  hierarchyDescendants,
  orderingPredecessors,
  orderingSuccessors,
} from "./traversal.js";

import {
  GRAPH_SUBCOMMAND_VALUES,
  type GraphSubcommand,
} from "../cli-contracts/enum-contracts.js";
import {
  assertProjectionModeChoice,
  type OutputProjectionDeclaration,
} from "../output-projection.js";

import { GRAPH_QUERY_DEFAULTS } from "./query-contracts.js";

export { GRAPH_SUBCOMMAND_VALUES, type GraphSubcommand };

/** Graph subcommands that require a root item id. */
const ROOTED_SUBCOMMANDS = new Set<GraphSubcommand>([
  "ancestors",
  "descendants",
  "predecessors",
  "successors",
  "paths",
  "impact",
  "dominators",
]);

/** Documents the graph command options payload exchanged by command, SDK, and package integrations. */
export interface GraphCommandOptions {
  /** Restricts traversal to registered relationship kinds (repeatable or comma-separated). */
  kind?: string | string[];
  /** Maximum traversal depth as a non-negative integer. */
  maxDepth?: string | number;
  /** Maximum returned rows per bounded collection. */
  limit?: string | number;
  /** Resume a traversal after this previously returned node id. */
  after?: string;
  /** Edge orientation for paths and impact queries (outgoing, incoming, or both). */
  direction?: string;
  /** Maximum enumerated paths for the paths subcommand. */
  maxPaths?: string | number;
  /** Maximum evidence sample entries per audit finding. */
  sample?: string | number;
  /** Item ids treated as explicitly valid isolates by the audit. */
  exemptIsolate?: string | string[];
  /** Item types whose active nodes are policy-valid isolates for the audit (repeatable or comma-separated). */
  exemptIsolateType?: string | string[];
  /** Persist the audit census as the change-since-baseline comparison point (audit only). */
  saveBaseline?: boolean;
  /** Rebuild and warm the durable graph index (index only). */
  rebuild?: boolean;
  /** Delete the durable graph index (index only). */
  clear?: boolean;
  /** Return counts-first envelopes without row collections. */
  summary?: boolean;
  /** Explicitly restore the complete row projection after a summary read. */
  full?: boolean;
}

/** Cost metadata attached to every graph query projection. */
export interface GraphQueryCost {
  /** Nodes expanded while answering the query. */
  visited_nodes: number;
  /** Edges inspected while answering the query. */
  inspected_edges: number;
}

/** Result envelope for the transitive traversal subcommands. */
export interface GraphTraversalResult {
  /** Executed graph subcommand. */
  subcommand: "ancestors" | "descendants" | "predecessors" | "successors";
  /** Canonical root item id. */
  root: string;
  /** Total emitted node ids before summary suppression. */
  count: number;
  /** Whether configured bounds omitted reachable work. */
  truncated: boolean;
  /** Cursor resuming emission after the last returned node. */
  next_cursor?: string;
  /** Query cost metadata. */
  cost: GraphQueryCost;
  /** Emitted node ids in deterministic breadth-first order; absent with summary. */
  ids?: string[];
  /** Cache observability for this invocation. */
  cache?: GraphCacheMetadata;
}

/** One enumerated path projected with relationship kinds instead of raw edges. */
export interface GraphPathRow {
  /** Ordered node ids from source to target inclusive. */
  nodes: string[];
  /** Relationship kind of each traversed edge, in path order. */
  kinds: string[];
  /** Number of edges in the path. */
  length: number;
}

/** Result envelope for the paths subcommand. */
export interface GraphPathsResult {
  /** Executed graph subcommand. */
  subcommand: "paths";
  /** Canonical source item id. */
  root: string;
  /** Canonical target item id. */
  target: string;
  /** Traversal orientation used for the enumeration. */
  direction: string;
  /** Total enumerated paths before summary suppression. */
  count: number;
  /** Whether depth, path-count, or safety bounds stopped the search early. */
  truncated: boolean;
  /** Query cost metadata. */
  cost: GraphQueryCost;
  /** Enumerated paths, shortest first; absent with summary. */
  paths?: GraphPathRow[];
  /** Cache observability for this invocation. */
  cache?: GraphCacheMetadata;
}

/** One affected item row in an impact projection. */
export interface GraphImpactRow {
  /** Affected item id. */
  id: string;
  /** Shortest relationship distance from the root. */
  distance: number;
  /** Exact node path explaining why the item is affected. */
  path: string[];
}

/** Result envelope for the impact subcommand. */
export interface GraphImpactResult {
  /** Executed graph subcommand. */
  subcommand: "impact";
  /** Canonical impact-origin item id. */
  root: string;
  /** Traversal orientation used for the blast-radius walk. */
  direction: string;
  /** Total affected items before summary suppression. */
  count: number;
  /** Whether configured bounds omitted reachable work. */
  truncated: boolean;
  /** Cursor resuming after the final returned affected item. */
  next_cursor?: string;
  /** Query cost metadata. */
  cost: GraphQueryCost;
  /** Affected item rows ordered by discovery; absent with summary. */
  affected?: GraphImpactRow[];
  /** Cache observability for this invocation. */
  cache?: GraphCacheMetadata;
}

/** Bounded execution-graph projection inside an analyze result. */
export interface GraphExecutionSummary {
  /** Whether the order-bearing graph is acyclic. */
  acyclic: boolean;
  /** Nodes participating in the topological order. */
  ordered_node_count: number;
  /** Number of parallelizable topological layers. */
  layer_count: number;
  /** Total items with no open prerequisites. */
  frontier_count: number;
  /** Bounded prerequisite-free sample; absent with summary. */
  frontier?: string[];
  /** Edge count of the longest execution path. */
  critical_path_length: number;
  /** Longest deterministic execution path; absent with summary. */
  critical_path?: string[];
  /** Total genuine ordering cycles. */
  cycle_count: number;
  /** Bounded ordering-cycle sample; absent with summary. */
  cycles?: string[][];
}

/** Bounded knowledge-graph projection inside an analyze result. */
export interface GraphKnowledgeSummary {
  /** Total weakly connected components. */
  component_count: number;
  /** Node count of the largest component. */
  largest_component_size: number;
  /** Total nodes without any relationship edges. */
  orphan_count: number;
  /** Bounded orphan sample; absent with summary. */
  orphans?: string[];
  /** Bounded maximum-degree hubs; absent with summary. */
  hubs?: { id: string; degree: number }[];
}

/** Unified hierarchy-integrity projection inside an analyze result. */
export interface GraphHierarchySummary {
  /** Whether the structural hierarchy is acyclic. */
  acyclic: boolean;
  /** Total canonical parent-child evidence rows. */
  relation_count: number;
  /** Total strongly connected hierarchy components. */
  cycle_count: number;
  /** Active hierarchy cycles that require remediation. */
  active_cycle_count?: number;
  /** Terminal-only hierarchy cycles retained as historical debt. */
  legacy_cycle_count?: number;
  /** Total children that resolve to more than one logical parent. */
  cardinality_violation_count: number;
  /** Active one-parent cardinality violations. */
  active_cardinality_violation_count?: number;
  /** Terminal-only one-parent cardinality violations. */
  legacy_cardinality_violation_count?: number;
  /** Total scalar/dependency parent disagreements. */
  parent_divergence_count: number;
  /** Active scalar/dependency parent disagreements. */
  active_parent_divergence_count?: number;
  /** Terminal-only scalar/dependency parent disagreements. */
  legacy_parent_divergence_count?: number;
  /** Bounded hierarchy-cycle sample; absent with summary. */
  cycles?: string[][];
}

/** Result envelope for the analyze subcommand. */
export interface GraphAnalyzeResult {
  /** Executed graph subcommand. */
  subcommand: "analyze";
  /** Total indexed graph nodes. */
  node_count: number;
  /** Total deduplicated graph edges. */
  edge_count: number;
  /** Counting convention used by edge_count. */
  edge_basis: "deduplicated_directed";
  /** Bound applied to every sample collection. */
  sample_limit: number;
  /** Execution-order analytics over registered ordering kinds. */
  execution: GraphExecutionSummary;
  /** Structural analytics over every stored edge. */
  knowledge: GraphKnowledgeSummary;
  /** Registry-driven structural hierarchy integrity across all storage surfaces. */
  hierarchy?: GraphHierarchySummary;
  /** Cache observability for this invocation. */
  cache?: GraphCacheMetadata;
}

/** Result envelope for the audit subcommand. */
export interface GraphAuditResult {
  /** Whether the row bound omitted findings; counts still describe the complete audit. */
  truncated?: boolean;
  /** Executed graph subcommand. */
  subcommand: "audit";
  /** Total audit findings. */
  finding_count: number;
  /** Finding counts keyed by severity. */
  findings_by_severity: Record<string, number>;
  /** Finding-row counts keyed by finding code. Before 2026.7.19 this field incorrectly accumulated affected subjects; consumers of that unit must migrate to affected_subjects_by_code. */
  findings_by_code: Record<string, number>;
  /** Affected-subject counts keyed by severity. */
  affected_subjects_by_severity: Record<string, number>;
  /** Affected-subject counts keyed by finding code. */
  affected_subjects_by_code: Record<string, number>;
  /** Structural coverage metrics; the duplicated finding census is absent with summary. */
  profile: Omit<
    RelationshipAuditReport["profile"],
    "finding_subjects_by_code"
  > &
    Partial<
      Pick<RelationshipAuditReport["profile"], "finding_subjects_by_code">
    >;
  /** Stored legacy relationship aliases grouped by spelling; canonical graph counts remain in profile. */
  legacy_alias_counts?: Record<string, number>;
  /** Ordered findings with bounded evidence samples; absent with summary. */
  findings?: RelationshipAuditReport["findings"];
  /** Signed change since the persisted census baseline; absent when no baseline exists. */
  baseline?: RelationshipAuditDelta;
  /** Cache observability for this invocation. */
  cache?: GraphCacheMetadata;
}

/** Result envelope for the durable-index maintenance subcommand. */
export interface GraphIndexResult {
  /** Executed graph subcommand. */
  subcommand: "index";
  /** Maintenance action performed by this invocation. */
  action: "status" | "rebuilt" | "cleared";
  /** Durable index disposition against the current workspace snapshot. */
  state: "fresh" | "stale" | "absent";
  /** Persisted deterministic query results in the envelope. */
  entry_count: number;
  /** Items in the current workspace snapshot. */
  item_count: number;
  /** Item threshold above which implicit persistence activates. */
  min_items_threshold: number;
  /** Whether queries on this workspace will persist results right now. */
  persist_enabled: boolean;
  /** Truncated fingerprint of the current workspace snapshot. */
  current_fingerprint: string;
  /** ISO timestamp of the last persisted write, absent without an envelope. */
  saved_at?: string;
  /** Envelope size in bytes, absent without an envelope. */
  bytes?: number;
  /** Cache observability; maintenance invocations never populate it. */
  cache?: GraphCacheMetadata;
}

/** One bounded community row projected by the communities subcommand. */
export interface GraphCommunityRow {
  /** Lexicographically smallest member id, naming the community. */
  representative: string;
  /** Total member count before sampling. */
  size: number;
  /** Bounded sorted member sample. */
  members: string[];
}

/** Result envelope for the communities subcommand. */
export interface GraphCommunitiesResult {
  /** Executed graph subcommand. */
  subcommand: "communities";
  /** Total detected communities meeting the size floor. */
  community_count: number;
  /** Member count of the largest community. */
  largest_community_size: number;
  /** Label-propagation sweeps executed. */
  iterations: number;
  /** Whether labels stabilized before the iteration bound. */
  converged: boolean;
  /** Whether the iteration bound stopped propagation early or the sample bound omitted rows. */
  truncated: boolean;
  /** Query cost metadata. */
  cost: GraphQueryCost;
  /** Bounded community rows, largest first; absent with summary. */
  communities?: GraphCommunityRow[];
  /** Cache observability for this invocation. */
  cache?: GraphCacheMetadata;
}

/** One redundant stored edge projected with its witness path. */
export interface GraphRedundancyRow {
  /** Stored edge source id. */
  source: string;
  /** Stored edge target id. */
  target: string;
  /** Stored relationship kind. */
  kind: string;
  /** Semantic-orientation node path proving the edge is implied. */
  witness: string[];
}

/** Result envelope for the redundancy subcommand. */
export interface GraphRedundancyResult {
  /** Executed graph subcommand. */
  subcommand: "redundancy";
  /** Total redundant edges found within configured bounds. */
  redundant_count: number;
  /** Whether the row limit omitted further redundant edges. */
  truncated: boolean;
  /** Query cost metadata. */
  cost: GraphQueryCost;
  /** Redundant edge rows in deterministic scan order; absent with summary. */
  redundant?: GraphRedundancyRow[];
  /** Cache observability for this invocation. */
  cache?: GraphCacheMetadata;
}

/** One structural bottleneck row projected by the dominators subcommand. */
export interface GraphDominatorRow {
  /** Bottleneck node id. */
  id: string;
  /** Immediate dominator appearing on every root-to-node path. */
  idom: string;
  /** Reachable nodes strictly gated by this node. */
  dominated_count: number;
}

/** Result envelope for the dominators subcommand. */
export interface GraphDominatorsResult {
  /** Executed graph subcommand. */
  subcommand: "dominators";
  /** Canonical analyzed root id. */
  root: string;
  /** Traversal orientation used for reachability. */
  direction: string;
  /** Reachable node count including the root. */
  reachable_count: number;
  /** Total nodes gating at least one other reachable node. */
  bottleneck_count: number;
  /** Whether the depth bound cut reachability or the row limit omitted bottleneck rows. */
  truncated: boolean;
  /** Query cost metadata. */
  cost: GraphQueryCost;
  /** Bounded bottleneck rows, most-gating first; absent with summary. */
  bottlenecks?: GraphDominatorRow[];
  /** Cache observability for this invocation. */
  cache?: GraphCacheMetadata;
}

/** One scheduled task row projected by the slack subcommand. */
export interface GraphScheduleRow {
  /** Scheduled task id. */
  id: string;
  /** Earliest start (longest prerequisite distance). */
  earliest_start: number;
  /** Latest start preserving the makespan. */
  latest_start: number;
  /** Total float: latest start minus earliest start. */
  slack: number;
  /** Whether the task lies on a critical path. */
  critical: boolean;
}

/** Result envelope for the critical-path slack subcommand. */
export interface GraphSlackResult {
  /** Fresh estimate-based deadline constraints; computed outside topology caches. */
  deadline_schedule?: { population: "active" } & Omit<
    DeadlineScheduleResult,
    "rows" | "residuals" | "overcommitted"
  > &
    Partial<
      Pick<DeadlineScheduleResult, "rows" | "residuals" | "overcommitted">
    >;
  /** Executed graph subcommand. */
  subcommand: "slack";
  /** Whether the order-bearing graph is acyclic. */
  acyclic: boolean;
  /** Total makespan in unit task durations. */
  makespan: number;
  /** Tasks participating in the order-bearing DAG. */
  scheduled_count: number;
  /** Tasks with zero slack. */
  critical_count: number;
  /** Edge count of the longest execution path. */
  critical_path_length: number;
  /** Genuine ordering cycles excluded from scheduling. */
  cycle_count: number;
  /** Whether the row limit omitted scheduled tasks. */
  truncated: boolean;
  /** Longest deterministic execution path; absent with summary. */
  critical_path?: string[];
  /** Bounded scheduled rows, lowest slack first; absent with summary. */
  rows?: GraphScheduleRow[];
  /** Cache observability for this invocation. */
  cache?: GraphCacheMetadata;
}

/** Compact lifecycle census returned by audit summary; detailed distributions restore with --full. */
export interface GraphAuditSummaryResult extends Omit<
  GraphAuditResult,
  "profile"
> {
  /** Recorded population totals, structural verdicts, and lifecycle connectivity counts. */
  profile: Pick<
    GraphAuditResult["profile"],
    | "nodes"
    | "recorded_nodes"
    | "edges"
    | "active_nodes"
    | "terminal_nodes"
    | "missing_nodes"
    | "ordering_acyclic"
    | "active_ordering_acyclic"
  > & {
    /** Exact lifecycle counts; degree histograms and status/type distributions require full output. */
    coverage_by_lifecycle: Record<
      "all" | "active" | "terminal",
      Omit<RelationshipPopulationCoverage, "degree_histogram">
    >;
  };
}

/** One node ranked by structural centrality with directed fan-in/fan-out. */
export interface GraphCentralityRow {
  /** Node id. */
  id: string;
  /** Undirected unique-neighbor degree. */
  degree: number;
  /** Distinct ordering predecessors that gate this node (dependency fan-in). */
  in_degree: number;
  /** Distinct ordering successors this node gates (dependency fan-out). */
  out_degree: number;
  /** Shortest-path betweenness centrality. */
  betweenness: number;
  /** Wasserman–Faust closeness centrality. */
  closeness: number;
}

/** Result envelope for the centrality subcommand. */
export interface GraphCentralityResult {
  /** Executed graph subcommand. */
  subcommand: "centrality";
  /** Total indexed graph nodes. */
  node_count: number;
  /** Simple undirected edge count over selected kinds. */
  edge_count: number;
  /** Counting convention used by edge_count. */
  edge_basis: "simple_undirected";
  /** Whether the row limit omitted ranked nodes. */
  truncated: boolean;
  /** Query cost metadata. */
  cost: GraphQueryCost;
  /** Bounded ranked node rows, highest betweenness first; absent with summary. */
  rows?: GraphCentralityRow[];
  /** Cache observability for this invocation. */
  cache?: GraphCacheMetadata;
}

/** One bridge edge projected by the articulation subcommand. */
export interface GraphBridgeRow {
  /** Lexicographically smaller endpoint. */
  source: string;
  /** Lexicographically larger endpoint. */
  target: string;
}

/** Result envelope for the articulation subcommand. */
export interface GraphArticulationResult {
  /** Executed graph subcommand. */
  subcommand: "articulation";
  /** Total articulation points (cut vertices). */
  articulation_count: number;
  /** Total bridge edges (cut edges). */
  bridge_count: number;
  /** Whether the row limit omitted articulation points or bridges. */
  truncated: boolean;
  /** Query cost metadata. */
  cost: GraphQueryCost;
  /** Bounded sorted articulation-point ids; absent with summary. */
  articulation_points?: string[];
  /** Bounded sorted bridge edges; absent with summary. */
  bridges?: GraphBridgeRow[];
  /** Cache observability for this invocation. */
  cache?: GraphCacheMetadata;
}

/** Result envelope for the dry-run remediation planning subcommand. */
export interface GraphPlanResult {
  /** Executed graph subcommand. */
  subcommand: "plan";
  /** Total derived remediation proposals before row bounding. */
  step_count: number;
  /** Proposal counts keyed by operation family. */
  steps_by_op: Record<string, number>;
  /** Proposal counts keyed by policy code. */
  steps_by_code: Record<string, number>;
  /** Total governance-audit findings the plan was derived from. */
  finding_count: number;
  /** Whether sample, scan, or row bounds omitted derivable proposals. */
  truncated: boolean;
  /** Query cost metadata. */
  cost: GraphQueryCost;
  /** Bounded proposal rows in audit severity order; absent with summary. */
  steps?: RelationshipRemediationStep[];
  /** Cache observability for this invocation. */
  cache?: GraphCacheMetadata;
}

/** Union of every graph subcommand result envelope. */
export type GraphResult =
  | GraphTraversalResult
  | GraphPathsResult
  | GraphImpactResult
  | GraphAnalyzeResult
  | GraphAuditResult
  | GraphCommunitiesResult
  | GraphRedundancyResult
  | GraphDominatorsResult
  | GraphSlackResult
  | GraphCentralityResult
  | GraphArticulationResult
  | GraphPlanResult
  | GraphIndexResult;

/** Graph result with an explicit complete-or-summary row declaration. */
export type ProjectedGraphResult = (GraphResult | GraphAuditSummaryResult) & {
  /** Self-describing row projection used to derive a bounded omission receipt. */
  projection: OutputProjectionDeclaration;
};

/** Attach a complete or bounded row declaration to one graph result. */
function attachGraphProjection(
  result: GraphResult,
  summary: boolean,
  rowGroup?: string,
): ProjectedGraphResult {
  let projected: GraphResult | GraphAuditSummaryResult = result;
  if (summary && result.subcommand === "audit") {
    const {
      nodes,
      recorded_nodes,
      edges,
      active_nodes,
      terminal_nodes,
      missing_nodes,
      ordering_acyclic,
      active_ordering_acyclic,
      coverage_by_lifecycle,
    } = result.profile;
    const populations = Object.fromEntries(
      Object.entries(coverage_by_lifecycle).map(([key, population]) => {
        const { degree_histogram: _histogram, ...counts } = population;
        return [key, counts];
      }),
    ) as GraphAuditSummaryResult["profile"]["coverage_by_lifecycle"];
    projected = {
      ...result,
      profile: {
        nodes,
        recorded_nodes,
        edges,
        active_nodes,
        terminal_nodes,
        missing_nodes,
        ordering_acyclic,
        active_ordering_acyclic,
        coverage_by_lifecycle: populations,
      },
    };
  }
  return {
    ...projected,
    projection: {
      mode: summary ? "summary" : "full",
      declared_field_groups:
        rowGroup === undefined
          ? []
          : [{ name: rowGroup, restore_with: "--full" }],
      included_field_groups:
        rowGroup === undefined || summary ? [] : [rowGroup],
    },
  };
}

/** Fully parsed graph invocation shared by the subcommand executors. */
interface GraphInvocation {
  /** Assembled workspace relationship graph and node details. */
  assembly: WorkspaceRelationshipAssembly;
  /** Canonical registered kind filters, when provided. */
  kinds?: string[];
  /** Parsed non-negative depth bound. */
  maxDepth?: number;
  /** Effective row bound, including the shared default or explicit full projection. */
  limit: number;
  /** Traversal resume cursor. */
  after?: string;
  /** Validated traversal orientation. */
  direction: "outgoing" | "incoming" | "both";
  /** Parsed positive path-count bound. */
  maxPaths?: number;
  /** Parsed positive audit sample bound. */
  sample: number;
  /** Normalized audit isolate exemptions. */
  exemptIsolates: string[];
  /** Normalized audit isolate-exempt item types. */
  exemptIsolateTypes: string[];
  /** Whether the audit census is persisted as the comparison baseline. */
  saveBaseline: boolean;
  /** Whether row collections are suppressed. */
  summary: boolean;
  /** Whether the caller explicitly requested an unbounded full impact result. */
  unbounded: boolean;
}

/** Resolve shared projection defaults once before executing or caching a graph query. */
function parseGraphInvocation(
  subcommand: GraphSubcommand,
  assembly: WorkspaceRelationshipAssembly,
  kinds: string[] | undefined,
  options: GraphCommandOptions,
): GraphInvocation {
  return {
    assembly,
    ...(kinds === undefined ? {} : { kinds }),
    maxDepth: parseMaxDepth(options.maxDepth),
    limit: subcommand === "impact" && Number(options.limit) === 0
      ? 0
      : parsePositiveInteger(options.limit, "limit") ?? (options.full === true ? Number.MAX_SAFE_INTEGER : GRAPH_QUERY_DEFAULTS.rows),
    after: options.after?.trim() || undefined,
    direction: parseDirection(options.direction),
    maxPaths: parsePositiveInteger(options.maxPaths, "max-paths"),
    sample: parsePositiveInteger(options.sample, "sample") ?? GRAPH_QUERY_DEFAULTS.samples,
    exemptIsolates: normalizeIdList(options.exemptIsolate),
    exemptIsolateTypes: normalizeIdList(options.exemptIsolateType),
    saveBaseline: options.saveBaseline === true,
    summary: options.summary === true,
    unbounded: options.full === true,
  };
}

/** Normalize repeatable or comma-separated id options into a flat list. */
function normalizeIdList(raw: string | string[] | undefined): string[] {
  if (raw === undefined) return [];
  return (Array.isArray(raw) ? raw : [raw])
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

/** Validate the graph subcommand and its positional-id requirements. */
export function parseGraphSubcommand(
  raw: string,
  id: string | undefined,
  target: string | undefined,
): GraphSubcommand {
  const candidate = raw.trim().toLowerCase();
  if (!(GRAPH_SUBCOMMAND_VALUES as readonly string[]).includes(candidate)) {
    throw createUnknownSubcommandError({
      command_path: "graph",
      token: candidate || "<empty>",
      allowed: GRAPH_SUBCOMMAND_VALUES,
    });
  }
  const subcommand = candidate as GraphSubcommand;
  if (ROOTED_SUBCOMMANDS.has(subcommand) && !id?.trim()) {
    throw new PmCliError(
      `graph ${subcommand} requires an item id.`,
      EXIT_CODE.USAGE,
    );
  }
  if (subcommand === "paths" && !target?.trim()) {
    throw new PmCliError(
      "graph paths requires a source and a target item id.",
      EXIT_CODE.USAGE,
    );
  }
  return subcommand;
}

/**
 * Re-throw graph-kernel semantic option misuse (non-family kind, unknown
 * cursor, non-transitive redundancy kind) as a usage error carrying the
 * original explanation instead of an opaque crash.
 */
function rethrowGraphUsage(error: unknown): never {
  if (error instanceof TypeError)
    throw new PmCliError(error.message, EXIT_CODE.USAGE);
  throw error;
}

/** Convert traversal metadata into the shared cost/truncation projection. */
function projectQueryMeta(meta: RelationshipQueryMeta): {
  truncated: boolean;
  cost: GraphQueryCost;
} {
  return {
    truncated: meta.truncated,
    cost: {
      visited_nodes: meta.visitedNodes,
      inspected_edges: meta.inspectedEdges,
    },
  };
}

/** Resolve one item id case-insensitively against the assembled graph. */
function canonicalizeGraphId(
  assembly: WorkspaceRelationshipAssembly,
  raw: string,
): string {
  const wanted = raw.trim().toLowerCase();
  for (const detail of assembly.details) {
    if (
      detail.id.trim().toLowerCase() === wanted &&
      !assembly.missingIdSet.has(detail.id.toLowerCase())
    ) {
      return detail.id;
    }
  }
  throw new PmCliError(`Item ${raw} not found`, EXIT_CODE.NOT_FOUND);
}

/** Execute one transitive traversal subcommand over the assembled graph. */
function runGraphTraversal(
  subcommand: "ancestors" | "descendants" | "predecessors" | "successors",
  root: string,
  invocation: GraphInvocation,
): GraphTraversalResult {
  const walk = {
    ancestors: hierarchyAncestors,
    descendants: hierarchyDescendants,
    predecessors: orderingPredecessors,
    successors: orderingSuccessors,
  }[subcommand];
  let result;
  try {
    result = walk(invocation.assembly.graph, root, {
      ...(invocation.kinds === undefined ? {} : { kinds: invocation.kinds }),
      ...(invocation.maxDepth === undefined
        ? {}
        : { maxDepth: invocation.maxDepth }),
      limit: invocation.limit,
      ...(invocation.after === undefined ? {} : { after: invocation.after }),
    });
  } catch (error) {
    rethrowGraphUsage(error);
  }
  const meta = projectQueryMeta(result.meta);
  return {
    subcommand,
    root,
    count: result.value.length,
    ...meta,
    ...(result.meta.nextCursor === undefined
      ? {}
      : { next_cursor: result.meta.nextCursor }),
    ...(invocation.summary ? {} : { ids: result.value }),
  };
}

/** Execute the bounded simple-path enumeration subcommand. */
function runGraphPaths(
  root: string,
  target: string,
  invocation: GraphInvocation,
): GraphPathsResult {
  const result = enumerateRelationshipPaths(
    invocation.assembly.graph,
    root,
    target,
    {
      direction: invocation.direction,
      ...(invocation.kinds === undefined ? {} : { kinds: invocation.kinds }),
      ...(invocation.maxDepth === undefined
        ? {}
        : { maxDepth: invocation.maxDepth }),
      ...(invocation.maxPaths === undefined
        ? {}
        : { maxPaths: invocation.maxPaths }),
    },
  );
  return {
    subcommand: "paths",
    root,
    target,
    direction: invocation.direction,
    count: result.value.length,
    ...projectQueryMeta(result.meta),
    ...(invocation.summary
      ? {}
      : {
          paths: result.value.map((path) => ({
            nodes: path.nodes,
            kinds: path.edges.map((edge) => edge.kind),
            length: path.length,
          })),
        }),
  };
}

/** Execute the bounded blast-radius impact subcommand. */
function runGraphImpact(
  root: string,
  invocation: GraphInvocation,
): GraphImpactResult {
  let analysis;
  try {
    analysis = analyzeGraphImpact(invocation.assembly.graph, root, {
      direction: invocation.direction,
      ...(invocation.kinds === undefined ? {} : { kinds: invocation.kinds }),
      ...(invocation.maxDepth === undefined
        ? {}
        : { maxDepth: invocation.maxDepth }),
      ...(invocation.unbounded
        ? {}
        : { limit: invocation.limit }),
      ...(invocation.after === undefined ? {} : { after: invocation.after }),
    });
  } catch (error) {
    rethrowGraphUsage(error);
  }
  return {
    subcommand: "impact",
    root,
    direction: invocation.direction,
    count: analysis.affected.length,
    truncated: analysis.truncated,
    ...(analysis.nextCursor === undefined
      ? {}
      : { next_cursor: analysis.nextCursor }),
    cost: {
      visited_nodes: analysis.cost.visitedNodes,
      inspected_edges: analysis.cost.inspectedEdges,
    },
    ...(invocation.summary ? {} : { affected: analysis.affected }),
  };
}

function buildGraphExecutionSummary(
  execution: ReturnType<typeof analyzeRelationshipExecution>,
  summary: boolean,
  sampleLimit: number,
): GraphExecutionSummary {
  return {
    acyclic: execution.acyclic,
    ordered_node_count: execution.order.length,
    layer_count: execution.layers.length,
    frontier_count: execution.frontier.length,
    critical_path_length: execution.criticalPathLength,
    cycle_count: execution.cycles.length,
    ...(summary
      ? {}
      : {
          frontier: execution.frontier.slice(0, sampleLimit),
          critical_path: execution.criticalPath.slice(0, sampleLimit),
          cycles: execution.cycles.slice(0, sampleLimit),
        }),
  };
}

function buildGraphKnowledgeSummary(
  knowledge: ReturnType<typeof analyzeKnowledgeGraph>,
  summary: boolean,
  sampleLimit: number,
): GraphKnowledgeSummary {
  return {
    component_count: knowledge.components.length,
    largest_component_size: knowledge.components[0]?.length ?? 0,
    orphan_count: knowledge.orphans.length,
    ...(summary
      ? {}
      : {
          orphans: knowledge.orphans.slice(0, sampleLimit),
          hubs: knowledge.hubs.slice(0, sampleLimit),
        }),
  };
}

function buildGraphHierarchySummary(
  hierarchy: HierarchyIntegrityAnalysis,
  summary: boolean,
  sampleLimit: number,
): GraphHierarchySummary {
  let legacyCycleCount = 0;
  let legacyCardinalityCount = 0;
  let legacyDivergenceCount = 0;
  for (const finding of hierarchy.cycles) {
    legacyCycleCount += Number(finding.legacy_terminal);
  }
  for (const finding of hierarchy.cardinality_violations) {
    legacyCardinalityCount += Number(finding.legacy_terminal);
  }
  for (const finding of hierarchy.divergences) {
    legacyDivergenceCount += Number(finding.legacy_terminal);
  }
  return {
    acyclic: hierarchy.cycles.length === 0,
    relation_count: hierarchy.relations.length,
    cycle_count: hierarchy.cycles.length,
    active_cycle_count: hierarchy.cycles.length - legacyCycleCount,
    legacy_cycle_count: legacyCycleCount,
    cardinality_violation_count: hierarchy.cardinality_violations.length,
    active_cardinality_violation_count:
      hierarchy.cardinality_violations.length - legacyCardinalityCount,
    legacy_cardinality_violation_count: legacyCardinalityCount,
    parent_divergence_count: hierarchy.divergences.length,
    active_parent_divergence_count:
      hierarchy.divergences.length - legacyDivergenceCount,
    legacy_parent_divergence_count: legacyDivergenceCount,
    ...(summary
      ? {}
      : {
          cycles: hierarchy.cycles
            .slice(0, sampleLimit)
            .map((cycle) => cycle.item_ids),
        }),
  };
}

/** Execute the workspace-wide execution and knowledge analytics subcommand. */
function runGraphAnalyze(invocation: GraphInvocation): GraphAnalyzeResult {
  const graph = invocation.assembly.graph;
  const sampleLimit = invocation.limit;
  const execution = analyzeRelationshipExecution(graph, {
    registry: graph.registry(),
  });
  const knowledge = analyzeKnowledgeGraph(graph);
  return {
    subcommand: "analyze",
    node_count: graph.nodes().length,
    edge_count: graph.edges().length,
    edge_basis: "deduplicated_directed",
    sample_limit: sampleLimit,
    execution: buildGraphExecutionSummary(
      execution,
      invocation.summary,
      sampleLimit,
    ),
    knowledge: buildGraphKnowledgeSummary(
      knowledge,
      invocation.summary,
      sampleLimit,
    ),
    hierarchy: buildGraphHierarchySummary(
      getWorkspaceHierarchyIntegrity(invocation.assembly)!,
      invocation.summary,
      sampleLimit,
    ),
  };
}

/** Execute the governance-audit subcommand over the assembled graph. */
function runGraphAudit(
  invocation: GraphInvocation,
  isTerminal: (status: string) => boolean,
): GraphAuditResult {
  const report = auditWorkspaceRelationshipGraph(invocation.assembly, {
    isTerminal,
    maxSampleSize: invocation.sample,
    ...(invocation.exemptIsolates.length === 0
      ? {}
      : { exemptIsolates: invocation.exemptIsolates }),
    ...(invocation.exemptIsolateTypes.length === 0
      ? {}
      : { isolateExemptTypes: invocation.exemptIsolateTypes }),
  });
  const bySeverity: Record<string, number> = {};
  const byCode: Record<string, number> = {};
  const affectedBySeverity: Record<string, number> = {};
  const affectedByCode: Record<string, number> = {};
  for (const finding of report.findings) {
    bySeverity[finding.severity] = (bySeverity[finding.severity] ?? 0) + 1;
    byCode[finding.code] = (byCode[finding.code] ?? 0) + 1;
    affectedBySeverity[finding.severity] =
      (affectedBySeverity[finding.severity] ?? 0) + finding.count;
    affectedByCode[finding.code] =
      (affectedByCode[finding.code] ?? 0) + finding.count;
  }
  const { finding_subjects_by_code: _findingSubjects, ...compactProfile } =
    report.profile;
  return {
    subcommand: "audit",
    truncated: report.findings.length > invocation.limit,
    finding_count: report.findings.length,
    findings_by_severity: bySeverity,
    findings_by_code: byCode,
    affected_subjects_by_severity: affectedBySeverity,
    affected_subjects_by_code: affectedByCode,
    profile: invocation.summary ? compactProfile : report.profile,
    legacy_alias_counts: invocation.assembly.legacyAliasCounts,
    ...(invocation.summary ? {} : { findings: report.findings.slice(0, invocation.limit) }),
  };
}

/** Execute the deterministic community-detection subcommand. */
function runGraphCommunities(
  invocation: GraphInvocation,
): GraphCommunitiesResult {
  const sampleLimit = invocation.limit;
  const options: Parameters<typeof detectRelationshipCommunities>[1] = {};
  if (invocation.kinds !== undefined) options.kinds = invocation.kinds;
  const result = detectRelationshipCommunities(
    invocation.assembly.graph,
    options,
  );
  const analysis = result.value;
  return {
    subcommand: "communities",
    community_count: analysis.communities.length,
    largest_community_size: analysis.communities[0]?.size ?? 0,
    iterations: analysis.iterations,
    converged: analysis.converged,
    truncated: !analysis.converged || analysis.communities.length > sampleLimit,
    cost: {
      visited_nodes: result.meta.visitedNodes,
      inspected_edges: result.meta.inspectedEdges,
    },
    ...(invocation.summary
      ? {}
      : {
          communities: analysis.communities
            .slice(0, sampleLimit)
            .map((community) => ({
              representative: community.representative,
              size: community.size,
              members: community.members.slice(0, sampleLimit),
            })),
        }),
  };
}

/** Execute the transitive-redundancy scan subcommand. */
function runGraphRedundancy(
  invocation: GraphInvocation,
): GraphRedundancyResult {
  let result;
  try {
    result = findRedundantRelationshipEdges(invocation.assembly.graph, {
      ...(invocation.kinds === undefined ? {} : { kinds: invocation.kinds }),
      ...(invocation.maxDepth === undefined
        ? {}
        : { maxDepth: invocation.maxDepth }),
      limit: invocation.limit,
    });
  } catch (error) {
    rethrowGraphUsage(error);
  }
  return {
    subcommand: "redundancy",
    redundant_count: result.value.length,
    ...projectQueryMeta(result.meta),
    ...(invocation.summary
      ? {}
      : {
          redundant: result.value.map((row) => ({
            source: row.edge.source,
            target: row.edge.target,
            kind: row.edge.kind,
            witness: row.witness,
          })),
        }),
  };
}

/** Execute the dominator/bottleneck analysis subcommand. */
function runGraphDominators(
  root: string,
  invocation: GraphInvocation,
): GraphDominatorsResult {
  const limit = invocation.limit;
  const result = computeRelationshipDominators(
    invocation.assembly.graph,
    root,
    {
      direction: invocation.direction,
      ...(invocation.kinds === undefined ? {} : { kinds: invocation.kinds }),
      ...(invocation.maxDepth === undefined
        ? {}
        : { maxDepth: invocation.maxDepth }),
    },
  );
  const bottlenecks = result.value.rows.filter((row) => row.dominatedCount > 0);
  return {
    subcommand: "dominators",
    root,
    direction: invocation.direction,
    reachable_count: result.value.reachableCount,
    bottleneck_count: bottlenecks.length,
    truncated: result.meta.truncated || bottlenecks.length > limit,
    cost: {
      visited_nodes: result.meta.visitedNodes,
      inspected_edges: result.meta.inspectedEdges,
    },
    ...(invocation.summary
      ? {}
      : {
          bottlenecks: bottlenecks.slice(0, limit).map((row) => ({
            id: row.id,
            idom: row.idom,
            dominated_count: row.dominatedCount,
          })),
        }),
  };
}

/** Execute the critical-path slack (float) analysis subcommand. */
function runGraphSlack(invocation: GraphInvocation): GraphSlackResult {
  const limit = invocation.limit;
  // Scheduling spans every ordering kind; --kind is rejected upstream by
  // assertGraphFlagScope, so no kind filter reaches the analysis here.
  const analysis = analyzeRelationshipSchedule(invocation.assembly.graph);
  const criticalCount = analysis.rows.filter((row) => row.critical).length;
  return {
    subcommand: "slack",
    acyclic: analysis.acyclic,
    makespan: analysis.makespan,
    scheduled_count: analysis.scheduledCount,
    critical_count: criticalCount,
    critical_path_length: analysis.criticalPathLength,
    cycle_count: analysis.cycles.length,
    truncated: analysis.rows.length > limit,
    ...(invocation.summary
      ? {}
      : {
          critical_path: analysis.criticalPath.slice(0, limit),
          rows: analysis.rows.slice(0, limit).map((row) => ({
            id: row.id,
            earliest_start: row.earliestStart,
            latest_start: row.latestStart,
            slack: row.slack,
            critical: row.critical,
          })),
        }),
  };
}

/** Execute the structural-centrality ranking subcommand. */
function runGraphCentrality(
  invocation: GraphInvocation,
): GraphCentralityResult {
  const limit = invocation.limit;
  const result = computeRelationshipCentrality(
    invocation.assembly.graph,
    invocation.kinds === undefined ? {} : { kinds: invocation.kinds },
  );
  const analysis = result.value;
  return {
    subcommand: "centrality",
    node_count: analysis.nodeCount,
    edge_count: analysis.edgeCount,
    edge_basis: "simple_undirected",
    truncated: analysis.rows.length > limit,
    cost: {
      visited_nodes: result.meta.visitedNodes,
      inspected_edges: result.meta.inspectedEdges,
    },
    ...(invocation.summary
      ? {}
      : {
          rows: analysis.rows.slice(0, limit).map((row) => ({
            id: row.id,
            degree: row.degree,
            in_degree: row.inDegree,
            out_degree: row.outDegree,
            betweenness: row.betweenness,
            closeness: row.closeness,
          })),
        }),
  };
}

/** Execute the articulation-point and bridge (cut-structure) subcommand. */
function runGraphArticulation(
  invocation: GraphInvocation,
): GraphArticulationResult {
  const limit = invocation.limit;
  const result = findRelationshipCutStructure(
    invocation.assembly.graph,
    invocation.kinds === undefined ? {} : { kinds: invocation.kinds },
  );
  const { articulationPoints, bridges } = result.value;
  return {
    subcommand: "articulation",
    articulation_count: articulationPoints.length,
    bridge_count: bridges.length,
    truncated: articulationPoints.length > limit || bridges.length > limit,
    cost: {
      visited_nodes: result.meta.visitedNodes,
      inspected_edges: result.meta.inspectedEdges,
    },
    ...(invocation.summary
      ? {}
      : {
          articulation_points: articulationPoints.slice(0, limit),
          bridges: bridges.slice(0, limit),
        }),
  };
}

/** Execute the dry-run remediation planning subcommand. */
function runGraphPlan(
  invocation: GraphInvocation,
  isTerminal: (status: string) => boolean,
): GraphPlanResult {
  const limit = invocation.limit;
  const plan = planRelationshipRemediation(invocation.assembly, {
    isTerminal,
    redundancyLimit: limit,
    maxSampleSize: invocation.sample,
    ...(invocation.exemptIsolates.length === 0
      ? {}
      : { exemptIsolates: invocation.exemptIsolates }),
    ...(invocation.exemptIsolateTypes.length === 0
      ? {}
      : { isolateExemptTypes: invocation.exemptIsolateTypes }),
  });
  const byOp: Record<string, number> = {};
  const byCode: Record<string, number> = {};
  for (const step of plan.steps) {
    byOp[step.op] = (byOp[step.op] ?? 0) + 1;
    byCode[step.code] = (byCode[step.code] ?? 0) + 1;
  }
  return {
    subcommand: "plan",
    step_count: plan.steps.length,
    steps_by_op: byOp,
    steps_by_code: byCode,
    finding_count: plan.report.findings.length,
    truncated: plan.truncated || plan.steps.length > limit,
    cost: {
      visited_nodes: plan.cost.visitedNodes,
      inspected_edges: plan.cost.inspectedEdges,
    },
    ...(invocation.summary ? {} : { steps: plan.steps.slice(0, limit) }),
  };
}

/** Build the deterministic memoization key covering every query-shaping input. */
function buildGraphQueryKey(
  subcommand: GraphSubcommand,
  root: string | undefined,
  pathsTarget: string | undefined,
  invocation: GraphInvocation,
): string {
  return JSON.stringify({
    projection_version: 2,
    subcommand,
    root: root ?? null,
    target: pathsTarget ?? null,
    kinds: invocation.kinds ?? null,
    maxDepth: invocation.maxDepth ?? null,
    limit: invocation.limit,
    after: invocation.after ?? null,
    direction: invocation.direction,
    maxPaths: invocation.maxPaths ?? null,
    sample: invocation.sample,
    // The audit consumes exemptions as a case-insensitive set, so the key
    // must not distinguish logically identical spellings or orderings.
    exemptIsolates: [
      ...new Set(invocation.exemptIsolates.map((id) => id.toLowerCase())),
    ].sort(),
    exemptIsolateTypes: [
      ...new Set(
        invocation.exemptIsolateTypes.map((type) => type.toLowerCase()),
      ),
    ].sort(),
    summary: invocation.summary,
    unbounded: invocation.unbounded,
  });
}

/** Dispatch one parsed graph subcommand to its executor. */
function executeGraphSubcommand(
  subcommand: Exclude<GraphSubcommand, "index">,
  root: string | undefined,
  pathsTarget: string | undefined,
  invocation: GraphInvocation,
  isTerminal: (status: string) => boolean,
): GraphResult {
  if (subcommand === "analyze") return runGraphAnalyze(invocation);
  if (subcommand === "audit") return runGraphAudit(invocation, isTerminal);
  if (subcommand === "plan") return runGraphPlan(invocation, isTerminal);
  if (subcommand === "communities") return runGraphCommunities(invocation);
  if (subcommand === "redundancy") return runGraphRedundancy(invocation);
  if (subcommand === "dominators") return runGraphDominators(root!, invocation);
  if (subcommand === "slack") return runGraphSlack(invocation);
  if (subcommand === "centrality") return runGraphCentrality(invocation);
  if (subcommand === "articulation") return runGraphArticulation(invocation);
  if (subcommand === "paths")
    return runGraphPaths(root!, pathsTarget!, invocation);
  if (subcommand === "impact") return runGraphImpact(root!, invocation);
  return runGraphTraversal(subcommand, root!, invocation);
}

/** Reject maintenance or baseline flags outside their owning subcommand. */
function assertGraphFlagScope(
  subcommand: GraphSubcommand,
  options: GraphCommandOptions,
): void {
  if (
    subcommand !== "index" &&
    (options.rebuild === true || options.clear === true)
  )
    throw new PmCliError(
      "--rebuild and --clear apply only to graph index.",
      EXIT_CODE.USAGE,
    );
  if (subcommand !== "audit" && options.saveBaseline === true)
    throw new PmCliError(
      "--save-baseline applies only to graph audit.",
      EXIT_CODE.USAGE,
    );
  // Slack schedules the whole ordering DAG (reusing the exact execution
  // analysis, which has no kind filter), so reject --kind instead of silently
  // ignoring it and letting the cache key diverge on an inert option.
  if (subcommand === "slack" && options.kind !== undefined)
    throw new PmCliError(
      "graph slack analyzes every ordering kind; --kind is not supported.",
      EXIT_CODE.USAGE,
    );
  if (options.rebuild === true && options.clear === true)
    throw new PmCliError(
      "graph index accepts either --rebuild or --clear, not both.",
      EXIT_CODE.USAGE,
    );
  if (
    options.full === true &&
    options.limit !== undefined
  )
    throw new PmCliError(
      `graph ${subcommand} accepts either --full or --limit, not both.`,
      EXIT_CODE.USAGE,
    );
}

/**
 * Execute the durable-index maintenance subcommand: report status, delete the
 * envelope, or rebuild it and warm the counts-first analyze and audit census
 * queries so follow-up summary invocations answer from the persisted index.
 * A rebuild is also the explicit opt-in that enables persistence on
 * workspaces below the implicit item threshold.
 */
async function runGraphIndex(
  pmRoot: string,
  fingerprint: string,
  invocation: GraphInvocation,
  itemCount: number,
  isTerminal: (status: string) => boolean,
  options: GraphCommandOptions,
): Promise<GraphIndexResult> {
  let action: GraphIndexResult["action"] = "status";
  if (options.clear === true) {
    await clearDurableGraphCache(pmRoot);
    action = "cleared";
  }
  if (options.rebuild === true) {
    await clearDurableGraphCache(pmRoot);
    const view = await openDurableGraphCache(pmRoot, fingerprint);
    const warmInvocation: GraphInvocation = {
      assembly: invocation.assembly,
      direction: "both",
      exemptIsolates: [],
      exemptIsolateTypes: [],
      saveBaseline: false,
      summary: true,
      limit: GRAPH_QUERY_DEFAULTS.rows,
      sample: GRAPH_QUERY_DEFAULTS.samples,
      unbounded: false,
    };
    for (const warm of ["analyze", "audit"] as const) {
      // Asked for, so it is no cache a read keeps on the way.
      await runWithCacheWrites(() => persistDurableGraphResult(
        pmRoot,
        fingerprint,
        view,
        buildGraphQueryKey(warm, undefined, undefined, warmInvocation),
        executeGraphSubcommand(
          warm,
          undefined,
          undefined,
          warmInvocation,
          isTerminal,
        ),
      ));
    }
    action = "rebuilt";
  }
  const status = await durableGraphCacheStatus(pmRoot, fingerprint);
  return {
    subcommand: "index",
    action,
    state: status.exists ? (status.fresh ? "fresh" : "stale") : "absent",
    entry_count: status.entry_count,
    item_count: itemCount,
    min_items_threshold: GRAPH_DURABLE_CACHE_MIN_ITEMS,
    persist_enabled: shouldPersistDurableGraphCache(itemCount, status.exists),
    current_fingerprint: fingerprint.slice(0, 12),
    ...(status.saved_at === undefined ? {} : { saved_at: status.saved_at }),
    ...(status.bytes === undefined ? {} : { bytes: status.bytes }),
  };
}

/**
 * Attach the change-since-baseline census delta to one audit envelope and
 * persist the current census when the caller requested a new baseline. The
 * delta always compares against the baseline as it existed before this
 * invocation, so `--save-baseline` reports drift once and then resets it.
 */
async function applyAuditBaseline(
  pmRoot: string,
  fingerprint: string,
  audit: GraphAuditResult,
  saveBaseline: boolean,
): Promise<GraphAuditResult> {
  const current: RelationshipAuditSnapshot = {
    saved_at: new Date().toISOString(),
    fingerprint,
    affected_subjects_by_code: audit.affected_subjects_by_code,
    profile: {
      ...audit.profile,
      finding_subjects_by_code: Object.fromEntries(
        RELATIONSHIP_AUDIT_FINDING_CODES.map((code) => [
          code,
          audit.affected_subjects_by_code[code] ?? 0,
        ]),
      ) as RelationshipAuditSnapshot["profile"]["finding_subjects_by_code"],
    },
  };
  const stored = await loadGraphAuditBaseline(pmRoot);
  if (saveBaseline) await saveGraphAuditBaseline(pmRoot, current);
  return stored === undefined
    ? audit
    : { ...audit, baseline: diffRelationshipAuditSnapshots(stored, current) };
}

/** Persist a rebuildable query result without allowing storage failure to reject the query. */
async function persistDurableGraphResultBestEffort(
  pmRoot: string,
  fingerprint: string,
  view: DurableGraphCacheView,
  queryKey: string,
  result: GraphResult,
): Promise<void> {
  try {
    await persistDurableGraphResult(
      pmRoot,
      fingerprint,
      view,
      queryKey,
      result,
    );
  } catch {
    // The in-memory result remains authoritative; the next invocation can rebuild the cache.
  }
}

/** Compute fresh date-sensitive evidence after topology caching and honor summary projection. */
function attachDeadlineSchedule(
  value: GraphResult,
  invocation: GraphInvocation,
  items: readonly DeadlineScheduleItem[],
  isTerminal: (status: string) => boolean,
): void {
  if (value.subcommand !== "slack") return;
  const terminal = new Set(
    invocation.assembly.details
      .filter((detail) => isTerminal(detail.status))
      .map((detail) => detail.id),
  );
  const graph = invocation.assembly.graph;
  const activeGraph = new RelationshipGraph(
    graph.nodes().filter((id) => !terminal.has(id)),
    graph
      .edges()
      .filter(
        (edge) => !terminal.has(edge.source) && !terminal.has(edge.target),
      ),
    graph.registry(),
  );
  const analysis = deriveRelationshipDeadlines(
    activeGraph,
    items.filter((item) => !terminal.has(item.id)),
    {
      now: nowIso(),
      limit: invocation.limit,
    },
  );
  const { rows, residuals, overcommitted, ...counts } = analysis;
  value.deadline_schedule = {
    population: "active",
    ...counts,
    ...(invocation.summary ? {} : { rows, residuals, overcommitted }),
  };
}

/** Implements run graph for the public runtime surface of this module. */
export async function runGraph(
  subcommandRaw: string,
  id: string | undefined,
  target: string | undefined,
  options: GraphCommandOptions,
  global: GlobalOptions,
): Promise<ProjectedGraphResult> {
  const subcommand = parseGraphSubcommand(subcommandRaw, id, target);
  assertProjectionModeChoice(
    options.summary === true,
    options.full === true,
    "--summary",
  );
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  await assertInitializedTracker(pmRoot);
  const settings = await readSettings(pmRoot);
  const typeRegistry = resolveItemTypeRegistry(
    settings,
    getActiveExtensionRegistrations(),
  );
  const items = await listAllItemMetadataLight(
    pmRoot,
    settings.item_format,
    typeRegistry.type_to_folder,
    undefined,
    settings.schema,
  );
  const statusRegistry = resolveRuntimeStatusRegistry(settings.schema);
  const isTerminal = (status: string): boolean =>
    isTerminalStatus(status, statusRegistry);
  assertGraphFlagScope(subcommand, options);
  const relationshipRegistry = resolveWorkspaceRelationshipKindRegistry();
  const kinds = parseKinds(options.kind, relationshipRegistry);
  const lookup = workspaceGraphCache().lookup(
    pmRoot,
    computeWorkspaceGraphFingerprint(items, isTerminal, relationshipRegistry),
    () =>
      assembleWorkspaceRelationshipGraph(
        items,
        isTerminal,
        relationshipRegistry,
      ),
  );
  const invocation = parseGraphInvocation(subcommand, lookup.assembly, kinds, options);
  if (subcommand === "index") {
    return attachGraphProjection(
      await runGraphIndex(
        pmRoot,
        lookup.fingerprint,
        invocation,
        items.length,
        isTerminal,
        options,
      ),
      false,
    );
  }
  const root = ROOTED_SUBCOMMANDS.has(subcommand)
    ? canonicalizeGraphId(invocation.assembly, id!)
    : undefined;
  const pathsTarget =
    subcommand === "paths"
      ? canonicalizeGraphId(invocation.assembly, target!)
      : undefined;
  const queryKey = buildGraphQueryKey(
    subcommand,
    root,
    pathsTarget,
    invocation,
  );
  const durableView = await openDurableGraphCache(pmRoot, lookup.fingerprint);
  const durableValue = durableView.results[queryKey];
  const memo = lookup.memoize(queryKey, () =>
    durableValue !== undefined
      ? (structuredClone(durableValue) as GraphResult)
      : executeGraphSubcommand(
          subcommand,
          root,
          pathsTarget,
          invocation,
          isTerminal,
        ),
  );
  const persistEnabled = shouldPersistDurableGraphCache(
    items.length,
    durableView.exists,
  );
  if (!memo.reused && durableValue === undefined && persistEnabled) {
    await persistDurableGraphResultBestEffort(
      pmRoot,
      lookup.fingerprint,
      durableView,
      queryKey,
      memo.value,
    );
  }
  const value =
    memo.value.subcommand === "audit"
      ? await applyAuditBaseline(
          pmRoot,
          lookup.fingerprint,
          memo.value,
          invocation.saveBaseline,
        )
      : memo.value;
  value.cache = {
    fingerprint: lookup.fingerprint.slice(0, 12),
    assembly: lookup.assemblyReused ? "hit" : "miss",
    result: memo.reused ? "hit" : "miss",
    durable:
      durableValue !== undefined ? "hit" : persistEnabled ? "miss" : "off",
  };
  attachDeadlineSchedule(value, invocation, items, isTerminal);
  return attachGraphProjection(value, invocation.summary, "result_rows");
}
