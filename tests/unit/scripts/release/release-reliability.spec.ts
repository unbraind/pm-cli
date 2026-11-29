/** Tests schedule-only denominators, original attempts, timing and honest missing evidence. */
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseDocument } from "yaml";
import { evaluateReleaseReliability } from "../../../../scripts/release/release-reliability.mjs";

const policy = {
  schema: "release-reliability-policy/2",
  window_days: 30,
  cron_hour_utc: 2,
  cron_minute_utc: 35,
  max_dispatch_delay_minutes: 60,
  max_failure_rate: 0.1,
  min_completed_runs: 1,
  morning_dispatcher: { max_failure_rate: 0.5, min_completed_runs: 1 },
};
/** A dispatcher success that keeps the dispatcher policy satisfied in unrelated scenarios. */
const dispatched = (id: number) => run(id, { event: "workflow_dispatch", trigger_origin: "morning_dispatcher", outcome: "published" });
const now = "2026-09-24T08:00:00Z";

/** Build a first-attempt observation with explicit per-scenario overrides. */
function run(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id, run_attempt: 1, event: "schedule", status: "completed",
    conclusion: "success", created_at: "2026-09-24T02:40:00Z",
    run_started_at: "2026-09-24T02:42:00Z", ...overrides,
  };
}

describe("release reliability", () => {
  it("retains operator and blocker failures as independent declared-origin series", () => {
    const report = evaluateReleaseReliability([
      run(1, { trigger_origin: "native_schedule", outcome: "published" }),
      run(2, { event: "workflow_dispatch", trigger_origin: "operator", conclusion: "failure", failure_stage: "acceptance" }),
      run(3, { event: "issues", trigger_origin: "blocker_retry", outcome: "same_day_verified" }),
      run(5, { event: "workflow_dispatch", trigger_origin: "operator", outcome: "published" }),
      run(4, { event: "workflow_dispatch", trigger_origin: "operator", outcome: "published", created_at: "2026-09-23T02:40:00Z", run_started_at: "2026-09-23T02:42:00Z" }),
    ], policy, now);
    expect(report.completed).toBe(1);
    expect(report.failure_rate).toBe(0);
    expect(report.origins.operator).toMatchObject({ completed: 3, failed: 1, failure_rate: 1 / 3, failure_stages: { acceptance: 1 } });
    expect(report.origins.operator.items.map((row: { id: number }) => row.id)).toEqual([4, 2, 5]);
    expect(report.origins.blocker_retry).toMatchObject({ completed: 1, failed: 0, failure_rate: 0 });
    expect(report.origins.morning_dispatcher.failure_rate).toBeNull();
    expect(report.origins.operator.items[0]).not.toHaveProperty("dispatch_delay_minutes");
    expect(() => evaluateReleaseReliability([run(1, { trigger_origin: "operator" })], policy, now)).toThrow("contradicts event");
    expect(() => evaluateReleaseReliability([run(1, { trigger_origin: "re_preparation" })], policy, now)).toThrow("contradicts event");
    expect(evaluateReleaseReliability([run(1, { event: "workflow_dispatch", trigger_origin: "re_preparation", outcome: "published" })], policy, now).origins.re_preparation).toMatchObject({ completed: 1, failed: 0 });
    expect(() => evaluateReleaseReliability([run(1, { trigger_origin: "unknown" })], policy, now)).toThrow("contradicts event");
    expect(evaluateReleaseReliability([run(1, { trigger_origin: null })], policy, now).origins.native_schedule.completed).toBe(0);
  });
  it("binds the configured clock to the production cron and enforces the reporting verdict", () => {
    const configured = JSON.parse(readFileSync("config/release-reliability-policy.json", "utf8"));
    const production = parseDocument(readFileSync(".github/workflows/auto-release.yml", "utf8"));
    expect(production.errors).toEqual([]);
    const release = production.toJS() as { jobs: { "auto-release": { steps: Array<{ name: string; "continue-on-error"?: boolean }> } } };
    const evidenceSteps = release.jobs["auto-release"].steps.filter((step) => ["Record release attempt observation", "Preserve release attempt observation"].includes(step.name));
    expect(evidenceSteps).toHaveLength(2);
    expect(evidenceSteps.every((step) => step["continue-on-error"] === true)).toBe(true);
    expect(production.getIn(["on", "schedule", 0, "cron"])).toBe(`${configured.cron_minute_utc} ${configured.cron_hour_utc} * * *`);
    const source = readFileSync(".github/workflows/release-reliability.yml", "utf8");
    const reporting = parseDocument(source);
    expect(reporting.errors).toEqual([]);
    expect(reporting.getIn(["jobs", "report", "permissions", "actions"])).toBe("read");
    expect(reporting.getIn(["jobs", "report", "steps", 0, "with", "persist-credentials"])).toBe(false);
    expect(source).toContain("process.exitCode = report.ok ? 0 : 1");
    expect(source).toContain("ref: ${{ github.event.repository.default_branch }}");
    expect(reporting.getIn(["jobs", "report", "steps", 3, "if"])).toBe("always()");
    expect(reporting.getIn(["on", "workflow_run", "types", 0])).toBe("completed");
  });
  it("keeps recovery triggers out of the scheduled denominator and names failures", () => {
    const report = evaluateReleaseReliability([
      run(1, { conclusion: "failure", failure_stage: "coverage-gate" }),
      run(2, { event: "workflow_dispatch" }),
      run(3, { event: "issues" }),
      run(4, { outcome: "same_day_verified" }),
      run(5, { outcome: "no_changes_since_last_tag" }),
      dispatched(6),
    ], policy, now);
    expect(report.completed).toBe(3);
    expect(report.failure_rate).toBe(1 / 3);
    expect(report.excluded_events).toEqual({ issues: 1, workflow_dispatch: 1 });
    expect(report.outcomes).toEqual({ failed: 1, same_day_verified: 1, no_changes_since_last_tag: 1 });
    expect(report.failure_stages).toEqual({ "coverage-gate": 1 });
    expect(report.violations).toEqual(["scheduled_failure_rate"]);
    expect(report.ok).toBe(false);
  });

  it("reports dispatch and queue delay independently and flags missing schedules", () => {
    const report = evaluateReleaseReliability([run(1, {
      created_at: "2026-09-23T07:35:00Z", run_started_at: "2026-09-23T07:45:00Z",
    })], policy, now);
    expect(report.items[0]).toMatchObject({ dispatch_delay_minutes: 300, queue_delay_minutes: 10 });
    expect(report.violations).toContain("dispatch_window");
    expect(report.violations).toContain("missing_scheduled_run");
    expect(report.latest_expected_occurrence).toBe("2026-09-24T02:35:00.000Z");
  });

  it("does not turn no data or unfinished runs into healthy zero failure", () => {
    expect(evaluateReleaseReliability([], policy, now)).toMatchObject({ ok: false, failure_rate: null });
    expect(evaluateReleaseReliability([], policy, now).violations).not.toContain("dispatcher_failure_rate");
    expect(evaluateReleaseReliability([], policy, now).dispatcher).toMatchObject({ rate_judged: false, ok: true, failure_rate: null });
    const report = evaluateReleaseReliability([run(1, { status: "in_progress", conclusion: null })], policy, now);
    expect(report.completed).toBe(0);
    expect(report.pending).toBe(1);
    expect(report.violations).toContain("insufficient_completed_runs");
  });

  it("preserves unclassified success and fails closed on unproved first attempts", () => {
    const report = evaluateReleaseReliability([run(1)], policy, now);
    expect(report.failure_rate).toBe(0);
    expect(report.outcomes).toEqual({ unknown_success: 1 });
    expect(report.outcome_evidence_complete).toBe(false);
    expect(() => evaluateReleaseReliability([run(1, { run_attempt: 2 })], policy, now)).toThrow("first attempt");
    expect(() => evaluateReleaseReliability([run(1), run(1)], policy, now)).toThrow("Duplicate");
  });

  it("uses a half-open window and counts non-success terminal outcomes as failures", () => {
    const report = evaluateReleaseReliability([
      run(1, { created_at: "2026-08-25T08:00:00Z", run_started_at: "2026-08-25T08:00:00Z", conclusion: "cancelled" }),
      run(2, { created_at: now, run_started_at: now }),
      run(3, { created_at: "2026-08-25T07:59:59Z", run_started_at: "2026-08-25T07:59:59Z" }),
    ], policy, now);
    expect(report.completed).toBe(1);
    expect(report.failure_rate).toBe(1);
    expect(report.failure_stages).toEqual({ unrecorded: 1 });
  });

  it("validates policy and timestamps instead of silently dropping malformed evidence", () => {
    expect(() => evaluateReleaseReliability([], { ...policy, max_failure_rate: 2 }, now)).toThrow("policy");
    expect(() => evaluateReleaseReliability([], policy, "bad")).toThrow("timestamp");
    expect(() => evaluateReleaseReliability([run(1, { created_at: "bad" })], policy, now)).toThrow("timestamp");
    expect(() => evaluateReleaseReliability([run(1, { run_started_at: "2026-09-23T00:00:00Z" })], policy, now)).toThrow("before creation");
    for (const changed of [
      { schema: "release-reliability-policy/1" }, { window_days: 0 }, { window_days: 91 }, { window_days: 1.5 },
      { max_failure_rate: -1 }, { max_failure_rate: NaN }, { min_completed_runs: 0 }, { min_completed_runs: 1001 },
      { morning_dispatcher: undefined }, { morning_dispatcher: null }, { morning_dispatcher: [] },
      { morning_dispatcher: { max_failure_rate: 1, min_completed_runs: 1 } },
      { morning_dispatcher: { max_failure_rate: 0.1, min_completed_runs: 0.5 } },
      { morning_dispatcher: { min_completed_runs: 1 } },
    ]) {
      expect(() => evaluateReleaseReliability([], { ...policy, ...changed }, now)).toThrow("policy");
    }
    for (const id of [0, 1.5]) expect(() => evaluateReleaseReliability([run(id)], policy, now)).toThrow("first attempt");
    expect(() => evaluateReleaseReliability([run(1, { created_at: null })], policy, now)).toThrow("timestamp");
  });

  it("handles pre-cron observations, queued runs, chronology, and repeated dimensions", () => {
    const report = evaluateReleaseReliability([
      run(2, { created_at: "2026-09-24T01:00:00Z", run_started_at: null }),
      run(1, { created_at: "2026-09-23T02:40:00Z", run_started_at: null }),
      run(3, { created_at: "2026-09-24T02:40:00Z", run_started_at: null }),
    ], policy, now);
    expect(report.items[0]?.id).toBe(1);
    expect(report.items[1]?.nominal_occurrence).toBe("2026-09-23T02:35:00.000Z");
    expect(report.items[1]?.queue_delay_minutes).toBeNull();
    expect(report.outcomes).toEqual({ unknown_success: 3 });
  });

  it("measures declared morning dispatches separately and retains unattributed history", () => {
    const report = evaluateReleaseReliability([
      run(1, { outcome: "published" }),
      run(2, { event: "workflow_dispatch", trigger_origin: "morning_dispatcher", conclusion: "failure", failure_stage: "Sentry gate", created_at: "2026-09-24T04:45:00Z", run_started_at: "2026-09-24T04:47:00Z" }),
      run(3, { event: "workflow_dispatch", trigger_origin: "operator", outcome: "published" }),
      run(4, { event: "workflow_dispatch" }),
    ], policy, now);
    expect(report.completed).toBe(1);
    expect(report.failed).toBe(0);
    expect(report.dispatcher).toMatchObject({ completed: 1, failed: 1, failure_rate: 1, failure_stages: { "Sentry gate": 1 } });
    expect(report.dispatcher.items[0]).toMatchObject({ id: 2, queue_delay_minutes: 2, failure_stage: "Sentry gate" });
    expect(report.dispatcher.items[0]).not.toHaveProperty("nominal_occurrence");
    expect(report.dispatcher.items[0]).not.toHaveProperty("dispatch_delay_minutes");
    expect(report.items[0]).toHaveProperty("nominal_occurrence");
    expect(report.items[0]).toHaveProperty("dispatch_delay_minutes");
    expect(report.pre_attribution_gap).toEqual([4]);
    expect(report.excluded_events).toEqual({ workflow_dispatch: 2 });
  });

  it("reports a skipped run as a non-attempt in every series while other terminal conclusions still fail", () => {
    const report = evaluateReleaseReliability([
      run(1, { outcome: "published" }),
      run(2, { conclusion: "skipped", created_at: "2026-09-23T02:40:00Z", run_started_at: null }),
      run(3, { event: "issues", trigger_origin: "blocker_retry", conclusion: "skipped" }),
      run(4, { event: "issues", trigger_origin: "blocker_retry", conclusion: "skipped" }),
      run(5, { event: "issues", trigger_origin: "blocker_retry", outcome: "published" }),
      run(6, { event: "issues", trigger_origin: "blocker_retry", conclusion: "cancelled" }),
      run(7, { event: "issues", trigger_origin: "blocker_retry", conclusion: "timed_out" }),
      run(8, { event: "issues", trigger_origin: "blocker_retry", conclusion: "failure", failure_stage: "push" }),
      run(9, { event: "issues", trigger_origin: "blocker_retry", status: "in_progress", conclusion: null }),
      run(10, { event: "workflow_dispatch", trigger_origin: "morning_dispatcher", conclusion: "skipped" }),
      dispatched(11),
    ], policy, now);
    expect(report).toMatchObject({ completed: 1, failed: 0, pending: 0, skipped: 1, failure_rate: 0 });
    expect(report.items.map((row: { id: number }) => row.id)).toEqual([2, 1]);
    expect(report.items[0]).toMatchObject({ skipped: true, completed: false, failed: false, outcome: "skipped" });
    expect(report.outcomes).toEqual({ published: 1 });
    expect(report.origins.blocker_retry).toMatchObject({
      completed: 4, failed: 3, pending: 1, skipped: 2, failure_rate: 3 / 4,
      failure_stages: { push: 1, unrecorded: 2 },
    });
    expect(report.dispatcher).toMatchObject({ completed: 1, failed: 0, skipped: 1, failure_rate: 0, ok: true, violations: [] });
    expect(report.origins.morning_dispatcher).toMatchObject({ completed: 1, skipped: 1 });
  });

  it("keeps a skipped scheduled run as dispatch evidence while dropping it from the failure denominator", () => {
    const report = evaluateReleaseReliability([
      run(1, { conclusion: "skipped" }),
      dispatched(2),
    ], policy, now);
    expect(report).toMatchObject({ completed: 0, skipped: 1, failure_rate: null });
    expect(report.violations).toEqual(["insufficient_completed_runs"]);
    expect(report.violations).not.toContain("missing_scheduled_run");
  });

  it("judges the morning dispatcher against its own declared policy and names its failing stages", () => {
    const strict = { ...policy, morning_dispatcher: { max_failure_rate: 0.1, min_completed_runs: 3 } };
    const failing = (id: number, stage: string) => run(id, { event: "workflow_dispatch", trigger_origin: "morning_dispatcher", conclusion: "failure", failure_stage: stage });
    const report = evaluateReleaseReliability([
      run(1, { outcome: "published" }),
      failing(2, "sentry-telemetry-gate"),
      failing(3, "sentry-telemetry-gate"),
      failing(4, "producer-binding-or-push"),
      dispatched(5),
    ], strict, now);
    expect(report.failure_rate).toBe(0);
    expect(report.violations).toEqual(["dispatcher_failure_rate"]);
    expect(report.ok).toBe(false);
    expect(report.dispatcher).toMatchObject({
      completed: 4, failed: 3, failure_rate: 3 / 4, ok: false, rate_judged: true, violations: ["dispatcher_failure_rate"],
      policy: strict.morning_dispatcher,
      failure_stages: { "sentry-telemetry-gate": 2, "producer-binding-or-push": 1 },
    });
    // Below the minimum the rate is not judged: the timer dispatches nothing on days the native cron released.
    const thin = evaluateReleaseReliability([run(1, { outcome: "published" }), failing(2, "x"), dispatched(3)], strict, now);
    expect(thin.violations).toEqual([]);
    expect(thin.dispatcher).toMatchObject({ ok: true, rate_judged: false, failure_rate: 0.5 });
    const atThreshold = evaluateReleaseReliability([
      run(1, { outcome: "published" }), failing(2, "x"), dispatched(3),
    ], { ...policy, morning_dispatcher: { max_failure_rate: 0.5, min_completed_runs: 2 } }, now);
    expect(atThreshold.dispatcher).toMatchObject({ failure_rate: 0.5, ok: true });
    expect(atThreshold.ok).toBe(true);
  });

  it("renders the workflow summary from a real report, with skipped counts and the dispatcher verdict beside the native findings", () => {
    const reporting = parseDocument(readFileSync(".github/workflows/release-reliability.yml", "utf8")).toJS() as {
      jobs: { report: { steps: Array<{ name: string; run?: string }> } };
    };
    const step = reporting.jobs.report.steps.find((candidate) => candidate.name === "Evaluate rolling scheduled reliability");
    const script = /<<'JS'\n([\s\S]*)\nJS\n?$/u.exec(step?.run ?? "")?.[1] ?? "";
    const importLine = 'import { main } from "./scripts/release/collect-release-reliability.mjs";';
    expect(script).toContain(importLine);
    const report = evaluateReleaseReliability([
      run(1, { outcome: "published" }),
      run(2, { event: "issues", trigger_origin: "blocker_retry", conclusion: "skipped" }),
      run(3, { event: "workflow_dispatch", trigger_origin: "morning_dispatcher", conclusion: "failure", failure_stage: "sentry-telemetry-gate" }),
    ], { ...policy, morning_dispatcher: { max_failure_rate: 0.1, min_completed_runs: 1 } }, now);
    const root = mkdtempSync(path.join(tmpdir(), "pm-reliability-summary-"));
    try {
      const summary = path.join(root, "summary.md");
      writeFileSync(summary, "");
      // The stub is constant code; the report travels as data in the environment.
      const stub = script.replace(importLine, "const main = () => JSON.parse(process.env.RELIABILITY_REPORT_FIXTURE);");
      const child = spawnSync(process.execPath, ["--input-type=module"], { input: stub, encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: summary, RELIABILITY_REPORT_FIXTURE: JSON.stringify(report) } });
      expect(child.stderr).toBe("");
      expect(child.status).toBe(1);
      const text = readFileSync(summary, "utf8");
      expect(text).toContain("pending: 0; skipped (non-attempts): 0");
      expect(text).toContain("Native schedule findings: none");
      expect(text).toContain("Morning dispatcher verdict: dispatcher_failure_rate (failure rate 1 against max 0.1 over at least 1 attempts;");
      expect(text).toContain("pm-riryrs.toon");
      expect(text).toContain('"blocker_retry":{"completed":0,"failed":0,"skipped":1,"failure_rate":null');
      expect(text).toContain("Policy findings: dispatcher_failure_rate");
      for (const [dispatcherPolicy, rows, verdict] of [
        [{ max_failure_rate: 0.5, min_completed_runs: 1 }, [run(5, { event: "workflow_dispatch", trigger_origin: "morning_dispatcher", outcome: "published" })], "Morning dispatcher verdict: pass (failure rate 0 against max 0.5"],
        [{ max_failure_rate: 0.1, min_completed_runs: 5 }, [], "Morning dispatcher verdict: rate not judged (sample below minimum) (failure rate null against max 0.1 over at least 5 attempts;"],
      ] as const) {
        const other = evaluateReleaseReliability([run(1, { outcome: "published" }), ...rows], { ...policy, morning_dispatcher: dispatcherPolicy }, now);
        writeFileSync(summary, "");
        const rendered = spawnSync(process.execPath, ["--input-type=module"], { input: stub, encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: summary, RELIABILITY_REPORT_FIXTURE: JSON.stringify(other) } });
        expect(rendered.status).toBe(0);
        expect(readFileSync(summary, "utf8")).toContain(verdict);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
