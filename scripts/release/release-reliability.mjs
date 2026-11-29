/**
 * Pure release reliability evaluation. Original scheduled attempts form the
 * denominator; manual and issue recovery can never rewrite their conclusions.
 * Unknown historical outcomes remain unknown instead of becoming publication.
 * A run the job guard skipped is a non-attempt: it is counted as skipped and
 * never as completed or failed (pm-riryrs).
 */
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const KNOWN_OUTCOMES = new Set([
  "published", "same_day_verified", "no_changes_since_last_tag",
  "tracker_only_changes_since_last_tag", "release_already_cut_today",
  "empty_generated_changelog_section_for_target_version", "dry_run",
]);

/** Reject malformed observation times before they can affect a denominator. */
function timestamp(value) {
  const parsed = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(parsed)) throw new Error("Invalid observation timestamp.");
  return parsed;
}

/** Reject a rate threshold that is not a fraction in [0, 1). */
function validateRate(value, name) {
  if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error(`Invalid reliability policy ${name}.`);
}

/** Reject a sample-size threshold outside the bounded integer range. */
function validateMinimum(value, name) {
  if (!Number.isInteger(value) || value < 1 || value > 1000) throw new Error(`Invalid reliability policy ${name}.`);
}

/** Validate the versioned, bounded policy rather than accepting vacuous thresholds. */
export function validateReliabilityPolicy(policy) {
  const integerRanges = {
    window_days: [1, 90], cron_hour_utc: [0, 23], cron_minute_utc: [0, 59],
    max_dispatch_delay_minutes: [0, 1439],
  };
  if (policy?.schema !== "release-reliability-policy/2") throw new Error("Invalid reliability policy schema.");
  for (const [key, [minimum, maximum]] of Object.entries(integerRanges)) {
    if (!Number.isInteger(policy[key]) || policy[key] < minimum || policy[key] > maximum) {
      throw new Error(`Invalid reliability policy ${key}.`);
    }
  }
  validateMinimum(policy.min_completed_runs, "min_completed_runs");
  validateRate(policy.max_failure_rate, "max_failure_rate");
  const dispatcher = policy.morning_dispatcher;
  if (dispatcher === null || typeof dispatcher !== "object" || Array.isArray(dispatcher)) {
    throw new Error("Invalid reliability policy morning_dispatcher.");
  }
  validateMinimum(dispatcher.min_completed_runs, "morning_dispatcher.min_completed_runs");
  validateRate(dispatcher.max_failure_rate, "morning_dispatcher.max_failure_rate");
  return policy;
}

/**
 * Infer the nearest preceding daily UTC occurrence. GitHub does not expose the
 * intended scheduled instant, so this cannot attribute delays exceeding a day.
 */
function nominalOccurrence(instant, policy) {
  const date = new Date(instant);
  date.setUTCHours(policy.cron_hour_utc, policy.cron_minute_utc, 0, 0);
  return date.getTime() > instant ? date.getTime() - DAY_MS : date.getTime();
}

/**
 * Classify one run's attempt state. A run the job guard skipped attempted no
 * release, so it is neither completed nor failed; cancelled and timed-out runs
 * were attempts and still fail.
 */
function attemptState(run) {
  const skipped = run.status === "completed" && run.conclusion === "skipped";
  const completed = run.status === "completed" && !skipped;
  const failed = completed && run.conclusion !== "success";
  if (!completed) return { completed, skipped, failed, outcome: skipped ? "skipped" : "pending" };
  if (failed) return { completed, skipped, failed, outcome: "failed" };
  return { completed, skipped, failed, outcome: KNOWN_OUTCOMES.has(run.outcome) ? run.outcome : "unknown_success" };
}

/** Convert one authoritative first-attempt run without assigning cron timing to dispatches. */
function observation(run, policy, scheduled = true) {
  if (!Number.isSafeInteger(run.id) || run.id < 1 || run.run_attempt !== 1) {
    throw new Error("Expected a positive run id and authoritative first attempt.");
  }
  const created = timestamp(run.created_at);
  const started = run.run_started_at === null ? null : timestamp(run.run_started_at);
  if (started !== null && started < created) throw new Error("Run started before creation.");
  const { completed, skipped, failed, outcome } = attemptState(run);
  const row = {
    id: run.id, created_at: new Date(created).toISOString(),
    queue_delay_minutes: started === null ? null : (started - created) / MINUTE_MS,
    conclusion: run.conclusion, completed, skipped, failed, outcome,
    failure_stage: failed ? run.failure_stage || "unrecorded" : null,
  };
  if (!scheduled) return row;
  const nominal = nominalOccurrence(created, policy);
  return {
    ...row,
    nominal_occurrence: new Date(nominal).toISOString(),
    dispatch_delay_minutes: (created - nominal) / MINUTE_MS,
  };
}

/** Count a declared dimension without treating missing observations as zero-rate proof. */
function counts(rows, field) {
  const result = {};
  for (const row of rows) {
    const key = row[field];
    Object.defineProperty(result, key, {
      value: (Object.hasOwn(result, key) ? result[key] : 0) + 1,
      enumerable: true, configurable: true, writable: true,
    });
  }
  return result;
}

/** Keep declared dispatcher observations distinct from the native cron policy. */
function reliabilitySeries(run, policy) {
  if (run.event === "schedule") return { name: "scheduled", row: observation(run, policy) };
  if (run.event === "workflow_dispatch" && run.trigger_origin === "morning_dispatcher") {
    return { name: "dispatcher", row: observation(run, policy, false) };
  }
  return { name: "excluded", row: run };
}

/** Count rows that are neither completed attempts nor skipped non-attempts. */
function pendingCount(rows) {
  return rows.filter((row) => !row.completed && !row.skipped).length;
}

/** Summarize a declared origin without changing the native scheduled policy. */
function originSummary(rows) {
  rows.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
  const completed = rows.filter((row) => row.completed);
  const failed = completed.filter((row) => row.failed);
  return {
    completed: completed.length, failed: failed.length, pending: pendingCount(rows),
    skipped: rows.filter((row) => row.skipped).length,
    failure_rate: completed.length === 0 ? null : failed.length / completed.length,
    outcomes: counts(completed, "outcome"), failure_stages: counts(failed, "failure_stage"),
    outcome_evidence_complete: completed.every((row) => row.outcome !== "unknown_success" && (!row.failed || row.failure_stage !== "unrecorded")),
    items: rows,
  };
}

/** Admit only an origin compatible with the actual workflow event. */
function recordDeclaredOrigin(run, origins, policy) {
  const origin = run.trigger_origin;
  if (origin === undefined || origin === null) return;
  const events = { native_schedule: "schedule", morning_dispatcher: "workflow_dispatch", operator: "workflow_dispatch", blocker_retry: "issues", re_preparation: "workflow_dispatch" };
  if (!Object.hasOwn(events, origin) || events[origin] !== run.event) throw new Error("Release origin contradicts event.");
  origins[origin].push(observation(run, policy, origin === "native_schedule"));
}

/**
 * Judge the morning dispatcher, the primary release path, against its own
 * declared policy. Its violation is distinct from the native schedule's and
 * travels with the failing stages that produced it. The rate is judged only
 * once the window holds min_completed_runs attempts: the timer intentionally
 * dispatches nothing when the native cron already released, so a thin sample
 * is not a failure, and missing releases stay the native policy's finding.
 */
function dispatcherVerdict(summary, policy) {
  const rateJudged = summary.completed >= policy.min_completed_runs;
  const violations = rateJudged && summary.failure_rate > policy.max_failure_rate ? ["dispatcher_failure_rate"] : [];
  return { ...summary, policy, rate_judged: rateJudged, ok: violations.length === 0, violations };
}

/**
 * Evaluate a complete run census in [now-window, now). A red historical rate
 * is an operational report, independent of the gates judging a candidate tree.
 */
export function evaluateReleaseReliability(runs, policy, now) {
  validateReliabilityPolicy(policy);
  const end = timestamp(now);
  const start = end - policy.window_days * DAY_MS;
  const ids = new Set();
  const selected = [];
  const dispatcher = [];
  const excluded = [];
  const origins = { native_schedule: [], morning_dispatcher: [], operator: [], blocker_retry: [], re_preparation: [] };
  for (const run of runs) {
    const created = timestamp(run.created_at);
    if (created < start || created >= end) continue;
    if (ids.has(run.id)) throw new Error(`Duplicate run id ${run.id}.`);
    ids.add(run.id);
    recordDeclaredOrigin(run, origins, policy);
    const { name, row } = reliabilitySeries(run, policy);
    ({ scheduled: selected, dispatcher, excluded })[name].push(row);
  }
  selected.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
  const completed = selected.filter((row) => row.completed);
  const failed = completed.filter((row) => row.failed);
  const failureRate = completed.length === 0 ? null : failed.length / completed.length;
  const expected = nominalOccurrence(end - policy.max_dispatch_delay_minutes * MINUTE_MS, policy);
  const violations = [];
  if (completed.length < policy.min_completed_runs) violations.push("insufficient_completed_runs");
  if (failureRate !== null && failureRate > policy.max_failure_rate) violations.push("scheduled_failure_rate");
  // A skipped scheduled run still proves the cron fired, so the timing checks
  // keep every scheduled row; only the failure-rate denominator drops it.
  if (selected.some((row) => row.dispatch_delay_minutes > policy.max_dispatch_delay_minutes)) violations.push("dispatch_window");
  if (!selected.some((row) => timestamp(row.nominal_occurrence) >= expected)) violations.push("missing_scheduled_run");
  const dispatcherReport = dispatcherVerdict(originSummary(dispatcher), policy.morning_dispatcher);
  violations.push(...dispatcherReport.violations);
  return {
    schema: "release-reliability/2", ok: violations.length === 0, violations,
    window_start: new Date(start).toISOString(), window_end: new Date(end).toISOString(),
    policy, attempt: 1, timing_attribution: "nearest_preceding_utc_occurrence",
    latest_expected_occurrence: new Date(expected).toISOString(),
    completed: completed.length, failed: failed.length, pending: pendingCount(selected),
    skipped: selected.filter((row) => row.skipped).length,
    failure_rate: failureRate, outcomes: counts(completed, "outcome"),
    failure_stages: counts(failed, "failure_stage"), excluded_events: counts(excluded, "event"),
    dispatcher: dispatcherReport,
    pre_attribution_gap: excluded.filter((run) => run.event === "workflow_dispatch" && !run.trigger_origin).map((run) => run.id),
    origins: Object.fromEntries(Object.entries(origins).map(([origin, rows]) => [origin, originSummary(rows)])),
    outcome_evidence_complete: completed.every((row) => row.outcome !== "unknown_success" && (!row.failed || row.failure_stage !== "unrecorded")),
    items: selected,
  };
}
