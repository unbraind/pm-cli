/**
 * @module sdk/governance/observability-joins
 *
 * Joins tracked items to the external observability issues they own. The join
 * is a declared item field, so a release gate can name the item behind a
 * blocking issue, and a terminal item cannot leave its issue without a
 * recorded disposition. Nothing here waives an issue: an unjoined or a joined
 * issue blocks exactly as before, the join only says who answers for it.
 */
import { isRfc3339DateTime } from "../../core/shared/time.js";
import type { AssuranceItemRecord } from "./assurance.js";

/** Item field that carries the joins. Declared as a runtime field by the workspace. */
export const OBSERVABILITY_ISSUES_FIELD = "observability_issues";

/** How a recorded disposition resolved the external issue. */
export const OBSERVABILITY_DISPOSITION_RESOLUTIONS = [
  "in_next_release",
  "already_resolved",
] as const;

/** One supported resolution of a recorded disposition. */
export type ObservabilityDispositionResolution =
  (typeof OBSERVABILITY_DISPOSITION_RESOLUTIONS)[number];

/** The recorded outcome of handling one joined issue in its external system. */
export interface ObservabilityDisposition {
  /** The external issue no longer counts as unresolved. */
  status: "resolved";
  /** Whether this record resolved it for the next release or found it resolved. */
  resolution: ObservabilityDispositionResolution;
  /** RFC 3339 time the disposition was recorded. */
  recorded_at: string;
}

/** One external issue an item owns, with its disposition once handled. */
export interface ObservabilityIssueJoin {
  /** Declared observability system id, for example `sentry`. */
  system: string;
  /** Issue identity inside that system, for example a short id. */
  id: string;
  /** Present once the issue was dispositioned through the record. */
  disposition?: ObservabilityDisposition;
}

/** One observability system whose issues items may own. */
export interface ObservabilityJoinSystem {
  /** Stable system id used by joins. */
  id: string;
  /** Issue ids are this prefix followed by upper-case letters and digits. */
  issue_id_prefix: string;
}

/** Versioned policy naming the systems and the epoch of the title rule. */
export interface ObservabilityJoinPolicy {
  /** Policy schema version. */
  version: 1;
  /** Items created or completed from this time must join the issues their title names. */
  evidence_epoch: string;
  /** Declared systems. */
  systems: ObservabilityJoinSystem[];
}

/** A policy-stage validation failure, distinguishable from other TypeErrors. */
export class ObservabilityJoinPolicyParseError extends TypeError {
  /** Stable stage identity for consumers combining SDK entrypoints. */
  readonly code = "observability_join_policy_invalid";
}

/** Result of reading one item's join field without trusting its shape. */
export interface ObservabilityJoinReadResult {
  /** Well-formed joins, in stored order. */
  joins: ObservabilityIssueJoin[];
  /** One message per malformed entry. A non-empty list means the field is not trusted. */
  errors: string[];
}

/** One item that claims an issue. */
export interface ObservabilityIssueClaimant {
  /** Claiming item id. */
  item_id: string;
  /** Its lifecycle status. */
  status: string;
  /** Whether that status is terminal. */
  terminal: boolean;
  /** Whether the item recorded a disposition for the issue. */
  dispositioned: boolean;
}

/**
 * Who answers for an issue: nobody (`unjoined`), an item still being worked
 * (`owned_open`), or only completed items, which claim the fix
 * (`claimed_fixed`). A canceled item answers for nothing.
 */
export type ObservabilityIssueClaim =
  | "unjoined"
  | "owned_open"
  | "claimed_fixed";

/** The claim on one issue with the items behind it. */
export interface ObservabilityIssueClaimRow {
  /** Issue id as given. */
  issue_id: string;
  /** The claim class. */
  claim: ObservabilityIssueClaim;
  /** Claiming items: those still being worked first, then by id. */
  items: ObservabilityIssueClaimant[];
}

/** One joined issue of a completed item that still lacks a disposition. */
export interface ObservabilityDispositionPlanRow {
  /** Completed item that owns the issue. */
  item_id: string;
  /** Observability system id. */
  system: string;
  /** Issue id inside that system. */
  issue_id: string;
}

/** Why an item fails the join evidence. */
export type ObservabilityJoinFindingKind =
  | "invalid_join"
  | "unknown_system"
  | "invalid_issue_id"
  | "missing_join"
  | "missing_disposition"
  | "canceled_join";

/** One join-evidence finding. */
export interface ObservabilityJoinFinding {
  /** Offending item. */
  item_id: string;
  /** Finding class. */
  kind: ObservabilityJoinFindingKind;
  /** Human-readable statement naming the item and the issue. */
  detail: string;
}

/** Join evidence over a complete item population. */
export interface ObservabilityJoinReport {
  /** True when there are no findings. */
  ok: boolean;
  /** Items carrying at least one well-formed join. */
  joined_item_count: number;
  /** Well-formed joins across all items. */
  join_count: number;
  /** Joins that carry a recorded disposition. */
  dispositioned_join_count: number;
  /** Joins of terminal items still lacking a disposition. */
  pending_disposition_count: number;
  /** Findings sorted by item id, then kind, then detail. */
  findings: ObservabilityJoinFinding[];
}

const JOIN_KEYS = new Set(["system", "id", "disposition"]);
const DISPOSITION_KEYS = new Set(["status", "resolution", "recorded_at"]);
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value === value.trim();
}

/** The reading the field validator applies to a date-time, so both agree on every stored value. */
function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && isRfc3339DateTime(value);
}

function unknownKey(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): string | undefined {
  return Object.keys(record).find((key) => !allowed.has(key));
}

function dispositionError(value: unknown, label: string): string | undefined {
  if (!isRecord(value)) return `${label}.disposition must be an object`;
  const extra = unknownKey(value, DISPOSITION_KEYS);
  if (extra !== undefined) {
    return `${label}.disposition.${extra} is not a declared member`;
  }
  if (value.status !== "resolved") {
    return `${label}.disposition.status must be resolved`;
  }
  if (
    !OBSERVABILITY_DISPOSITION_RESOLUTIONS.includes(
      value.resolution as ObservabilityDispositionResolution,
    )
  ) {
    return `${label}.disposition.resolution must be one of ${OBSERVABILITY_DISPOSITION_RESOLUTIONS.join("|")}`;
  }
  if (!isTimestamp(value.recorded_at)) {
    return `${label}.disposition.recorded_at must be an RFC 3339 time`;
  }
  return undefined;
}

function joinError(entry: unknown, label: string): string | undefined {
  if (!isRecord(entry)) return `${label} must be an object`;
  const extra = unknownKey(entry, JOIN_KEYS);
  if (extra !== undefined) return `${label}.${extra} is not a declared member`;
  if (!isNonEmptyText(entry.system)) {
    return `${label}.system must be a non-empty trimmed string`;
  }
  if (!isNonEmptyText(entry.id)) {
    return `${label}.id must be a non-empty trimmed string`;
  }
  return entry.disposition === undefined
    ? undefined
    : dispositionError(entry.disposition, label);
}

function joinKey(system: string, id: string): string {
  return JSON.stringify([system, id]);
}

function copyJoin(entry: Record<string, unknown>): ObservabilityIssueJoin {
  const disposition = entry.disposition as ObservabilityDisposition | undefined;
  return {
    system: entry.system as string,
    id: entry.id as string,
    ...(disposition === undefined
      ? {}
      : {
          disposition: {
            status: disposition.status,
            resolution: disposition.resolution,
            recorded_at: disposition.recorded_at,
          },
        }),
  };
}

/**
 * Read a stored join field. An absent field is no joins and no errors. A
 * malformed entry is reported and dropped, and one issue listed twice is an
 * error, so a caller can tell a trusted field from a damaged one.
 */
export function readObservabilityIssueJoins(
  value: unknown,
): ObservabilityJoinReadResult {
  if (value === undefined || value === null) return { joins: [], errors: [] };
  if (!Array.isArray(value)) {
    return {
      joins: [],
      errors: [`${OBSERVABILITY_ISSUES_FIELD} must be an array`],
    };
  }
  const joins: ObservabilityIssueJoin[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    const label = `${OBSERVABILITY_ISSUES_FIELD}[${index}]`;
    const error = joinError(entry, label);
    if (error !== undefined) {
      errors.push(error);
      continue;
    }
    const join = copyJoin(entry as Record<string, unknown>);
    const key = joinKey(join.system, join.id);
    if (seen.has(key)) {
      errors.push(`${label} repeats ${join.system} issue ${join.id}`);
      continue;
    }
    seen.add(key);
    joins.push(join);
  }
  return { joins, errors };
}

function assertPolicySystem(
  value: unknown,
  index: number,
  seen: Set<string>,
): ObservabilityJoinSystem {
  const label = `observability join policy systems[${index}]`;
  if (!isRecord(value)) throw new TypeError(`${label} must be an object`);
  if (!isNonEmptyText(value.id)) {
    throw new TypeError(`${label}.id must be a non-empty trimmed string`);
  }
  if (seen.has(value.id)) {
    throw new TypeError(`${label}.id repeats system ${value.id}`);
  }
  seen.add(value.id);
  if (!isNonEmptyText(value.issue_id_prefix)) {
    throw new TypeError(
      `${label}.issue_id_prefix must be a non-empty trimmed string`,
    );
  }
  return { id: value.id, issue_id_prefix: value.issue_id_prefix };
}

function assertPolicy(value: unknown): ObservabilityJoinPolicy {
  if (!isRecord(value)) {
    throw new TypeError("observability join policy must be an object");
  }
  if (value.version !== 1) {
    throw new TypeError("observability join policy version must be 1");
  }
  if (!isTimestamp(value.evidence_epoch)) {
    throw new TypeError(
      "observability join policy evidence_epoch must be an RFC 3339 time",
    );
  }
  if (!Array.isArray(value.systems) || value.systems.length === 0) {
    throw new TypeError(
      "observability join policy systems must be a non-empty array",
    );
  }
  const seen = new Set<string>();
  return {
    version: 1,
    evidence_epoch: value.evidence_epoch,
    systems: value.systems.map((system, index) =>
      assertPolicySystem(system, index, seen),
    ),
  };
}

/** Parse an untrusted serialized policy into a validated copy. */
export function parseObservabilityJoinPolicy(
  value: unknown,
): ObservabilityJoinPolicy {
  try {
    return assertPolicy(value);
  } catch (error: unknown) {
    throw new ObservabilityJoinPolicyParseError((error as Error).message, {
      cause: error,
    });
  }
}

function isIssueSuffixCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90);
}

function isWordCode(code: number): boolean {
  return isIssueSuffixCode(code) || (code >= 97 && code <= 122) || code === 95;
}

function suffixEnd(text: string, from: number): number {
  let end = from;
  while (end < text.length && isIssueSuffixCode(text.charCodeAt(end))) end += 1;
  return end;
}

/** True when the id is the system prefix followed only by upper-case letters and digits. */
export function isObservabilityIssueId(
  system: ObservabilityJoinSystem,
  id: string,
): boolean {
  const prefix = system.issue_id_prefix;
  return (
    prefix.length > 0 &&
    id.startsWith(prefix) &&
    id.length > prefix.length &&
    suffixEnd(id, prefix.length) === id.length
  );
}

/**
 * List the issue ids of one system that a text names, in order and without
 * repeats. An id starts at a word boundary, so a longer word that merely
 * contains the prefix is not an id. A system without a prefix names no ids.
 */
export function findObservabilityIssueIds(
  system: ObservabilityJoinSystem,
  text: string,
): string[] {
  const prefix = system.issue_id_prefix;
  const ids = new Set<string>();
  if (prefix.length === 0) return [];
  let from = 0;
  for (;;) {
    const at = text.indexOf(prefix, from);
    if (at === -1) break;
    const end = suffixEnd(text, at + prefix.length);
    const startsWord = at === 0 || !isWordCode(text.charCodeAt(at - 1));
    const endsWord = end === text.length || !isWordCode(text.charCodeAt(end));
    if (end > at + prefix.length && startsWord && endsWord) {
      ids.add(text.slice(at, end));
    }
    // One past the match, not past the prefix: a prefix that overlaps itself
    // can start again inside the id just read.
    from = at + 1;
  }
  return [...ids];
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Say who answers for each issue of one system. An item whose field reports
 * any read error claims nothing, so a damaged field can never read as a claim,
 * and neither does a canceled item: dropped work claims no fix. The canceled
 * statuses are the caller's to name: left out, no status means dropped work
 * and every terminal item reads as completed.
 */
export function classifyObservabilityIssueClaims(
  items: readonly AssuranceItemRecord[],
  terminalStatuses: readonly string[],
  system: string,
  issueIds: readonly string[],
  canceledStatuses: readonly string[] = [],
): ObservabilityIssueClaimRow[] {
  const terminal = new Set(terminalStatuses);
  const canceled = new Set(canceledStatuses);
  const claimants = new Map<string, ObservabilityIssueClaimant[]>();
  for (const item of items) {
    if (canceled.has(item.status)) continue;
    const read = readObservabilityIssueJoins(item[OBSERVABILITY_ISSUES_FIELD]);
    // The reader keeps the well-formed entries of a damaged field. None of them
    // is a claim: the planner skips the same item, and its finding names it.
    if (read.errors.length > 0) continue;
    for (const join of read.joins) {
      if (join.system !== system) continue;
      const rows = claimants.get(join.id) ?? [];
      rows.push({
        item_id: item.id,
        status: item.status,
        terminal: terminal.has(item.status),
        dispositioned: join.disposition !== undefined,
      });
      claimants.set(join.id, rows);
    }
  }
  return [...new Set(issueIds)].map((issueId) => {
    const rows = [...(claimants.get(issueId) ?? [])].sort(
      (left, right) =>
        Number(left.terminal) - Number(right.terminal) ||
        compareText(left.item_id, right.item_id),
    );
    let claim: ObservabilityIssueClaim = "claimed_fixed";
    if (rows.length === 0) claim = "unjoined";
    else if (rows.some((row) => !row.terminal)) claim = "owned_open";
    return { issue_id: issueId, claim, items: rows };
  });
}

/**
 * List the joined issues of completed items that still lack a disposition, in
 * item then stored order. A canceled item is never planned: nothing was fixed,
 * so its issue must not be resolved on its account. Items whose field is
 * malformed are skipped: their finding comes from
 * {@link evaluateObservabilityJoinEvidence}.
 */
export function planObservabilityDispositions(
  items: readonly AssuranceItemRecord[],
  terminalStatuses: readonly string[],
  canceledStatuses: readonly string[] = [],
): ObservabilityDispositionPlanRow[] {
  const terminal = new Set(terminalStatuses);
  const canceled = new Set(canceledStatuses);
  return [...items]
    .filter((item) => terminal.has(item.status) && !canceled.has(item.status))
    .sort((left, right) => compareText(left.id, right.id))
    .flatMap((item) => {
      const read = readObservabilityIssueJoins(item[OBSERVABILITY_ISSUES_FIELD]);
      if (read.errors.length > 0) return [];
      return read.joins
        .filter((join) => join.disposition === undefined)
        .map((join) => ({
          item_id: item.id,
          system: join.system,
          issue_id: join.id,
        }));
    });
}

/**
 * Return the field value with a disposition recorded on one join. The stored
 * field must be well formed, the join must exist, and an existing disposition
 * is never overwritten.
 */
export function recordObservabilityDisposition(
  value: unknown,
  system: string,
  issueId: string,
  disposition: ObservabilityDisposition,
): ObservabilityIssueJoin[] {
  const read = readObservabilityIssueJoins(value);
  if (read.errors.length > 0) {
    throw new TypeError(read.errors[0]);
  }
  const error = dispositionError(disposition, OBSERVABILITY_ISSUES_FIELD);
  if (error !== undefined) throw new TypeError(error);
  const target = read.joins.find(
    (join) => join.system === system && join.id === issueId,
  );
  if (target === undefined) {
    throw new TypeError(
      `${OBSERVABILITY_ISSUES_FIELD} does not join ${system} issue ${issueId}`,
    );
  }
  if (target.disposition !== undefined) {
    throw new TypeError(
      `${OBSERVABILITY_ISSUES_FIELD} already records a disposition for ${system} issue ${issueId}`,
    );
  }
  return read.joins.map((join) =>
    join === target
      ? {
          ...join,
          disposition: {
            status: disposition.status,
            resolution: disposition.resolution,
            recorded_at: disposition.recorded_at,
          },
        }
      : join,
  );
}

function timeOf(value: unknown): number {
  return typeof value === "string" ? Date.parse(value) : Number.NaN;
}

/**
 * True when the item was created or completed from the epoch. Either time
 * governs it, so a completion recorded before the epoch cannot exempt an item
 * created after it. An unreadable creation time is governed, so a damaged
 * timestamp cannot exempt an item either.
 */
function isGovernedByTitleRule(
  item: AssuranceItemRecord,
  isTerminal: boolean,
  epochMs: number,
): boolean {
  const createdAt = timeOf(item.created_at);
  if (!Number.isFinite(createdAt) || createdAt >= epochMs) return true;
  if (!isTerminal) return false;
  const completedAt = [timeOf(item.completed_at), timeOf(item.closed_at)].find(
    (time) => Number.isFinite(time),
  );
  return completedAt !== undefined && completedAt >= epochMs;
}

/** Where an item stands for the join rules. */
type JoinLifecycle = "active" | "completed" | "canceled";

/** A join without a disposition on an item that ended, or nothing for a live or handled join. */
function undispositionedFinding(
  item: AssuranceItemRecord,
  join: ObservabilityIssueJoin,
  lifecycle: JoinLifecycle,
): ObservabilityJoinFinding[] {
  if (lifecycle === "active" || join.disposition !== undefined) return [];
  if (lifecycle === "canceled") {
    return [
      {
        item_id: item.id,
        kind: "canceled_join",
        detail: `${item.id} is ${item.status} and still joins ${join.system} issue ${join.id}. Dropped work answers for no issue: remove the join or move it to the item that owns the issue.`,
      },
    ];
  }
  return [
    {
      item_id: item.id,
      kind: "missing_disposition",
      detail: `${item.id} is ${item.status} and joins ${join.system} issue ${join.id} without a recorded disposition.`,
    },
  ];
}

function joinFindings(
  item: AssuranceItemRecord,
  joins: readonly ObservabilityIssueJoin[],
  systems: ReadonlyMap<string, ObservabilityJoinSystem>,
  lifecycle: JoinLifecycle,
): ObservabilityJoinFinding[] {
  const findings: ObservabilityJoinFinding[] = [];
  for (const join of joins) {
    const system = systems.get(join.system);
    if (system === undefined) {
      findings.push({
        item_id: item.id,
        kind: "unknown_system",
        detail: `${item.id} joins issue ${join.id} of undeclared observability system ${join.system}.`,
      });
      continue;
    }
    if (!isObservabilityIssueId(system, join.id)) {
      findings.push({
        item_id: item.id,
        kind: "invalid_issue_id",
        detail: `${item.id} joins ${join.system} issue ${join.id}, which is not ${system.issue_id_prefix} followed by upper-case letters and digits.`,
      });
      continue;
    }
    findings.push(...undispositionedFinding(item, join, lifecycle));
  }
  return findings;
}

function lifecycleOf(
  status: string,
  isTerminal: boolean,
  canceled: ReadonlySet<string>,
): JoinLifecycle {
  if (canceled.has(status)) return "canceled";
  return isTerminal ? "completed" : "active";
}

function titleFindings(
  item: AssuranceItemRecord,
  joins: readonly ObservabilityIssueJoin[],
  systems: ReadonlyMap<string, ObservabilityJoinSystem>,
): ObservabilityJoinFinding[] {
  const title = typeof item.title === "string" ? item.title : "";
  const joined = new Set(joins.map((join) => joinKey(join.system, join.id)));
  const findings: ObservabilityJoinFinding[] = [];
  for (const system of systems.values()) {
    for (const issueId of findObservabilityIssueIds(system, title)) {
      if (joined.has(joinKey(system.id, issueId))) continue;
      findings.push({
        item_id: item.id,
        kind: "missing_join",
        detail: `${item.id} names ${system.id} issue ${issueId} in its title without joining it in ${OBSERVABILITY_ISSUES_FIELD}.`,
      });
    }
  }
  return findings;
}

/**
 * Judge the join evidence of a complete item population: every stored join is
 * well formed and names a declared system, a completed item has dispositioned
 * every issue it joins, a canceled item holds no join without a disposition,
 * and an item governed by the epoch joins each issue its title names. The
 * title rule does not apply to a canceled item, which must not hold the join.
 */
export function evaluateObservabilityJoinEvidence(
  items: readonly AssuranceItemRecord[],
  policy: ObservabilityJoinPolicy,
  terminalStatuses: readonly string[],
  canceledStatuses: readonly string[] = [],
): ObservabilityJoinReport {
  const validated = parseObservabilityJoinPolicy(policy);
  const epochMs = Date.parse(validated.evidence_epoch);
  const systems = new Map(
    validated.systems.map((system) => [system.id, system]),
  );
  const terminal = new Set(terminalStatuses);
  const canceled = new Set(canceledStatuses);
  const findings: ObservabilityJoinFinding[] = [];
  let joinedItemCount = 0;
  let joinCount = 0;
  let dispositionedJoinCount = 0;
  for (const item of items) {
    const isTerminal = terminal.has(item.status);
    const lifecycle = lifecycleOf(item.status, isTerminal, canceled);
    const read = readObservabilityIssueJoins(item[OBSERVABILITY_ISSUES_FIELD]);
    for (const error of read.errors) {
      findings.push({
        item_id: item.id,
        kind: "invalid_join",
        detail: `${item.id} ${error}.`,
      });
    }
    if (read.joins.length > 0) joinedItemCount += 1;
    joinCount += read.joins.length;
    dispositionedJoinCount += read.joins.filter(
      (join) => join.disposition !== undefined,
    ).length;
    findings.push(...joinFindings(item, read.joins, systems, lifecycle));
    if (
      lifecycle !== "canceled" &&
      isGovernedByTitleRule(item, isTerminal, epochMs)
    ) {
      findings.push(...titleFindings(item, read.joins, systems));
    }
  }
  findings.sort(
    (left, right) =>
      compareText(left.item_id, right.item_id) ||
      compareText(left.kind, right.kind) ||
      compareText(left.detail, right.detail),
  );
  return {
    ok: findings.length === 0,
    joined_item_count: joinedItemCount,
    join_count: joinCount,
    dispositioned_join_count: dispositionedJoinCount,
    pending_disposition_count: findings.filter(
      (finding) => finding.kind === "missing_disposition",
    ).length,
    findings,
  };
}
