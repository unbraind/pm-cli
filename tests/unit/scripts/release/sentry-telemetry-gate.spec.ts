import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScriptHarness } from "../../../helpers/scriptModule";

const UTILS_SPECIFIER = "../../../../scripts/release/utils.mjs";
const CLAIMS_SPECIFIER =
  "../../../../scripts/release/observability-claims.mjs";

const harness = createScriptHarness([UTILS_SPECIFIER, CLAIMS_SPECIFIER]);

interface ClaimsResult {
  checked: boolean;
  warning: string | null;
  rows: Array<Record<string, unknown>>;
}

type RunCommandResult = { status: number; stdout: string; stderr: string };

interface ScenarioOptions {
  argv: string[];
  existsSync?: boolean;
  runCommand?: (
    command: string,
    args: string[],
    options?: Record<string, unknown>,
  ) => RunCommandResult;
  fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>;
  failThrows?: boolean;
  /** Stands in for the tracker read, so no spec ever reads a real tracker. */
  readClaims?: (system: string, issueIds: string[]) => ClaimsResult;
}

const TELEMETRY_TOKENS = [
  "SENTRY_AUTH_TOKEN",
  "SENTRY_PERSONAL_ADMIN_TOKEN",
  "SENTRY_ORG_TOKEN",
];

async function runSentryGate(options: ScenarioOptions) {
  for (const key of TELEMETRY_TOKENS) {
    delete process.env[key];
  }
  delete process.env.PM_TELEMETRY_QUERY_COMMAND;
  delete process.env.SENTRY_URL;
  delete process.env.SENTRY_BASE_URL;
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  const existsSync = vi.fn(() => options.existsSync ?? false);
  vi.doMock("node:fs", () => ({ existsSync }));

  const runCommand = vi.fn(
    options.runCommand ?? (() => ({ status: 0, stdout: "[]", stderr: "" })),
  );
  vi.doMock(UTILS_SPECIFIER, async () => {
    const actual =
      await vi.importActual<
        typeof import("../../../../scripts/release/utils.mjs")
      >(UTILS_SPECIFIER);
    return {
      ...actual,
      runCommand,
      commandFor(binary: string) {
        return binary;
      },
      fail(message: string, exitCode = 1) {
        if (options.failThrows) {
          throw new Error(`FAIL:${exitCode}:${message}`);
        }
        process.exitCode = exitCode;
        console.error(message);
      },
    };
  });

  const readObservabilityClaims = vi.fn(
    async (system: string, issueIds: string[]): Promise<ClaimsResult> =>
      options.readClaims?.(system, issueIds) ?? {
        checked: true,
        warning: null,
        rows: issueIds.map((shortId) => ({
          short_id: shortId,
          claim: "unjoined",
          items: [],
          items_total: 0,
        })),
      },
  );
  vi.doMock(CLAIMS_SPECIFIER, () => ({ readObservabilityClaims }));

  if (options.fetchImpl) {
    globalThis.fetch = options.fetchImpl;
  }

  process.argv = [
    "node",
    "scripts/release/sentry-telemetry-gate.mjs",
    ...options.argv,
  ];
  const stdoutSpy = vi
    .spyOn(process.stdout, "write")
    .mockImplementation(() => true);
  const logs: string[] = [];
  const errors: string[] = [];
  vi.spyOn(console, "log").mockImplementation((value?: unknown) => {
    logs.push(String(value ?? ""));
  });
  vi.spyOn(console, "error").mockImplementation((value?: unknown) => {
    errors.push(String(value ?? ""));
  });

  let failure: unknown = null;
  try {
    await harness.importModuleStable(
      "scripts/release/sentry-telemetry-gate.mjs",
    );
  } catch (error) {
    failure = error;
  }

  await harness.waitForCondition(() => {
    expect(
      stdoutSpy.mock.calls.length + logs.length + errors.length,
    ).toBeGreaterThan(0);
  });

  const lastJson = (() => {
    const raw = String(stdoutSpy.mock.calls.at(-1)?.[0] ?? "");
    if (!raw.trim().startsWith("{")) {
      return null;
    }
    return JSON.parse(raw);
  })();

  return {
    failure,
    stdoutSpy,
    logs,
    errors,
    runCommand,
    readObservabilityClaims,
    json: lastJson,
  };
}

const TELEMETRY_CSV = [
  "### overall finish error rate",
  "finish_error_rate_pct,sample_size",
  "1,50",
  "(1 rows)",
  "",
  "### missing error code coverage",
  "error_code,count",
  "(0 rows)",
].join("\n");

function buildSentryFetch(
  issues: unknown[],
  overrides: { ok?: boolean; status?: number } = {},
): typeof fetch {
  return vi.fn(async () => ({
    ok: overrides.ok ?? true,
    status: overrides.status ?? 200,
    text: async () => JSON.stringify(issues),
  })) as unknown as typeof fetch;
}

describe("scripts/release/sentry-telemetry-gate: usage and arg validation", () => {
  it("prints usage for --help", async () => {
    const { logs, runCommand } = await runSentryGate({ argv: ["--help"] });
    expect(logs.join("\n")).toContain(
      "scripts/release/sentry-telemetry-gate.mjs",
    );
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("fails on an unsupported --telemetry-mode", async () => {
    const { errors } = await runSentryGate({
      argv: ["--telemetry-mode", "weird"],
    });
    expect(errors.join("\n")).toContain(
      'Unsupported --telemetry-mode value "weird"',
    );
  });

  it("fails on a negative numeric flag value", async () => {
    const { errors } = await runSentryGate({ argv: ["--max-critical", "-1"] });
    expect(errors.join("\n")).toContain('Invalid --max-critical value "-1"');
  });

  it("fails on a non-numeric flag value", async () => {
    const { errors } = await runSentryGate({ argv: ["--sentry-limit", "abc"] });
    expect(errors.join("\n")).toContain('Invalid --sentry-limit value "abc"');
  });

  it("fails on a negative --sentry-window-days value", async () => {
    const { errors } = await runSentryGate({
      argv: ["--sentry-window-days", "-3"],
    });
    expect(errors.join("\n")).toContain(
      'Invalid --sentry-window-days value "-3"',
    );
  });

  it("fails on a fractional --sentry-window-days value (Sentry lastSeen needs whole days)", async () => {
    const { errors } = await runSentryGate({
      argv: ["--sentry-window-days", "14.5"],
    });
    expect(errors.join("\n")).toContain(
      'Invalid --sentry-window-days value "14.5"',
    );
  });

  it("rejects a blank --sentry-window-days value instead of silently disabling the window", async () => {
    const { errors } = await runSentryGate({
      argv: ["--sentry-window-days", " "],
    });
    expect(errors.join("\n")).toContain(
      'Invalid --sentry-window-days value " "',
    );
  });

  it.each(["0", "300001"])(
    "rejects out-of-contract --sentry-request-timeout-ms value %s",
    async (value) => {
      const { errors } = await runSentryGate({
        argv: ["--sentry-request-timeout-ms", value],
      });
      expect(errors.join("\n")).toContain(
        `Invalid --sentry-request-timeout-ms value "${value}"`,
      );
    },
  );
});

describe("scripts/release/sentry-telemetry-gate: recent-activity window", () => {
  // The fixtures carry fixed dates, so the clock is anchored after them and still advances for the deadline tests
  // (CodeRabbit review): a regression settles an hour after it is recorded, and events are read over 90 days.
  const ANCHOR = Date.parse("2026-11-28T18:00:00Z");
  beforeEach(() => {
    const realNow = Date.now.bind(Date);
    const offset = ANCHOR - realNow();
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + offset);
  });
  afterEach(() => {
    vi.mocked(Date.now).mockRestore();
  });

  it("bounds the default Sentry query to a 14-day lastSeen window", async () => {
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => "[]",
    }));
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const calledUrl = new URL(String(fetchSpy.mock.calls[0]?.[0] ?? ""));
    expect(calledUrl.searchParams.get("query")).toBe(
      "is:unresolved level:[fatal,error] lastSeen:-14d",
    );
    expect(json.sentry.window_days).toBe(14);
    expect(json.thresholds.sentry.request_timeout_ms).toBe(120_000);
  });

  // Model Sentry's issue search: `!environment:test` keeps an issue with any
  // non-test event, and `lastSeen` applies to the events left after that filter.
  const DAY_MS = 24 * 60 * 60 * 1000;
  function environmentIssue(shortId: string, events: Array<[environment: string, ageDays: number, sourceContext?: string]>) {
    return {
      shortId, events, level: "error", logger: "node", isUnhandled: true,
      title: "Error: boom", metadata: { value: "boom", type: "Error" },
    };
  }
  function sentrySearch(
    issues: ReturnType<typeof environmentIssue>[],
    link?: (query: string, url: string) => string | undefined,
  ) {
    return vi.fn(async (input: string | URL | Request) => {
      const query = new URL(String(input)).searchParams.get("query") ?? "";
      const windowDays = Number(/lastSeen:-(\d+)d/u.exec(query)?.[1] ?? Number.POSITIVE_INFINITY);
      const visible = issues.filter((issue) => issue.events.some(([environment, ageDays, sourceContext]) =>
        (!query.includes("!environment:test") || environment !== "test") &&
        (!query.includes("!pm.source_context:test") || sourceContext !== "test") &&
        ageDays * DAY_MS <= windowDays * DAY_MS));
      const header = link?.(query, String(input));
      return {
        ok: true, status: 200,
        headers: { get: (name: string) => (name === "link" ? header ?? null : null) },
        text: async () => JSON.stringify(visible),
      };
    });
  }

  it("excludes only test-only issues: production and mixed-environment errors still block (pm-usn5k2)", async () => {
    const fetchSpy = sentrySearch([
      environmentIssue("PM-TEST-ONLY", [["test", 0]]),
      environmentIssue("PM-PRODUCTION", [["production", 1]]),
      environmentIssue("PM-MIXED", [["test", 0], ["production", 2]]),
      // Sentry would drop this one from a combined `!environment:test lastSeen:-14d` query.
      environmentIssue("PM-MIXED-STALE-PRODUCTION", [["production", 20], ["test", 0]]),
      environmentIssue("PM-STALE-PRODUCTION", [["production", 20]]),
    ]);
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off", "--max-high", "0", "--max-critical", "0"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(json.sentry.blocking_short_ids).toEqual(["PM-PRODUCTION", "PM-MIXED", "PM-MIXED-STALE-PRODUCTION"]);
    expect(json.sentry.ignored_test_only_short_ids).toEqual(["PM-TEST-ONLY"]);
    expect(json.sentry.ignored_test_only_total).toBe(1);
    expect(json.sentry.environment_listing_complete).toBe(true);
    expect(json.sentry.threshold_ok).toBe(false);
    const queries = fetchSpy.mock.calls.map(([input]) => new URL(String(input)).searchParams.get("query"));
    expect(queries).toContain("is:unresolved level:[fatal,error] !environment:test !pm.source_context:test");
  });

  /**
   * pm-kxmu54: issues listed by both searches, each with an activity feed and its non-test events (with their
   * receipt times), answered per issue the way Sentry's issue details and filtered event list answer.
   */
  interface RegressionFixture {
    shortId: string;
    id: string;
    substatus?: string;
    activity?: unknown;
    nonTest?: unknown;
    nextPage?: boolean;
    link?: string;
    detailsLink?: string;
    trigger?: unknown;
    triggerStatus?: number;
    triggerLink?: string;
    activityAfter?: unknown;
    detailsReads?: number;
    count?: unknown;
    listsTrigger?: boolean;
    listedTrigger?: unknown;
    detailsStatus?: number;
    eventsStatus?: number;
    eventsThrows?: boolean;
    throttle?: number;
    delayMs?: number;
    onFinalDetailsBody?: () => void;
  }
  type FixtureResponse = ReturnType<typeof fixtureResponse>;
  function fixtureResponse(body: unknown, status = 200, extra: { retryAfter?: string; link?: string } = {}) {
    return {
      ok: status < 400, status,
      headers: { get: (name: string) => (name === "retry-after" ? extra.retryAfter ?? null : name === "link" ? extra.link ?? null : null) },
      text: async () => (body === undefined ? "" : JSON.stringify(body)),
    };
  }
  /**
   * The events the issue's event list holds: its other events, each given an eventID unless the fixture names one,
   * plus, unless the fixture says otherwise, the trigger as the lookup by id returns it.
   */
  function listedEvents(issue: RegressionFixture): unknown {
    if (!Array.isArray(issue.nonTest)) return issue.nonTest;
    const others = (issue.nonTest as unknown[]).map((event, index) => (typeof event === "object" && event !== null && !("eventID" in event) ? { eventID: `evt-${issue.id}-${index}`, ...event } : event));
    return issue.listsTrigger === false ? others : [...others, issue.listedTrigger ?? issue.trigger ?? TEST_TRIGGER];
  }
  /** The unfiltered event-list page for one issue, asserting the query the gate sends. */
  function eventsResponse(issue: RegressionFixture, url: URL, seen: Array<{ start: string; end: string }>): FixtureResponse {
    if (issue.eventsThrows) throw new Error("socket hang up");
    // Unfiltered: every event the issue counts is listed, then judged by its own tags.
    expect(url.searchParams.get("query")).toBeNull();
    expect(url.searchParams.get("full")).toBe("true");
    expect(url.searchParams.get("per_page")).toBe("10");
    seen.push({ start: url.searchParams.get("start")!, end: url.searchParams.get("end")! });
    const link = issue.nextPage ? `<${url}&cursor=n>; rel="next"; results="true"` : issue.link;
    return fixtureResponse(listedEvents(issue), issue.eventsStatus, link === undefined ? {} : { link });
  }
  /** Issue details: the activity (changed after the first read when the fixture asks) and the count of the listed events. */
  function detailsResponse(issue: RegressionFixture): FixtureResponse {
    // A fixture may change its history after the first read, as a merge between the gate's reads would.
    issue.detailsReads = (issue.detailsReads ?? 0) + 1;
    const activity = issue.detailsReads > 1 && issue.activityAfter !== undefined ? issue.activityAfter : issue.activity;
    // The issue counts the events its list holds unless the fixture says otherwise.
    const listed = listedEvents(issue);
    const count = issue.count ?? String(Array.isArray(listed) ? listed.length : 0);
    const details = fixtureResponse({ activity, count }, issue.detailsStatus, issue.detailsLink === undefined ? {} : { link: issue.detailsLink });
    // A fixture may act while the body of the final read is read, the last response the gate accepts.
    const onBody = issue.detailsReads > 1 ? issue.onFinalDetailsBody : undefined;
    if (onBody === undefined) return details;
    return { ...details, text: async () => { onBody(); return details.text(); } };
  }
  /** The event that triggered the regression, a test event unless the fixture says otherwise. */
  const TEST_TRIGGER = { eventID: "evt-test", dateReceived: "2026-11-28T13:39:37Z", tags: [{ key: "environment", value: "test" }] };
  /** Issue details or its events, after any delay or throttling the fixture asks for. */
  async function issueResponse(issue: RegressionFixture, url: URL, eventId: string | undefined, seen: Array<{ start: string; end: string }>): Promise<FixtureResponse> {
    if (issue.delayMs !== undefined) await new Promise((resolve) => setTimeout(resolve, issue.delayMs));
    if (issue.throttle !== undefined && issue.throttle > 0) {
      issue.throttle -= 1;
      return fixtureResponse({ detail: "slow down" }, 429, { retryAfter: "0" });
    }
    if (eventId === undefined) return detailsResponse(issue);
    if (eventId.length > 0) return fixtureResponse(issue.trigger ?? TEST_TRIGGER, issue.triggerStatus, issue.triggerLink === undefined ? {} : { link: issue.triggerLink });
    return eventsResponse(issue, url, seen);
  }
  function regressionSearch(issues: RegressionFixture[], seen: Array<{ start: string; end: string }> = []) {
    return vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      // Issue details, one event by id, or the filtered event list (an empty id).
      const detail = /\/organizations\/[^/]+\/issues\/([^/]+)\/(?:events\/([^/]*)\/?)?$/u.exec(url.pathname);
      if (detail) return issueResponse(issues.find((candidate) => candidate.id === decodeURIComponent(detail[1]!))!, url, detail[2], seen);
      return fixtureResponse(issues.map(({ shortId, id, substatus }) => ({
        shortId, id, substatus, level: "error", logger: "node", isUnhandled: true,
        title: "Error: boom", metadata: { value: "boom", type: "Error" },
      })));
    });
  }

  const RESOLVED_AT = "2026-11-28T13:27:21Z";
  const history = (resolved: string[], regressedAt = "2026-11-28T13:39:40Z") => [
    { type: "set_regression", dateCreated: regressedAt, data: { event_id: "evt-test" } },
    ...resolved.map((dateCreated) => ({ type: "set_resolved", dateCreated })),
    { type: "note", dateCreated: "not a date" },
    null,
    { id: "190074520", type: "first_seen", dateCreated: "2026-11-26T10:44:30Z" },
  ];
  // Non-test events received before the latest resolution, which whoever resolved the issue judged.
  const judged = [{ dateReceived: "2026-11-26T10:44:31Z" }, { dateReceived: "2026-11-27T11:18:39Z" }];
  const gate = (fetchImpl: unknown, extra: string[] = []) => runSentryGate({
    argv: ["--json", "--telemetry-mode", "off", "--max-high", "0", "--max-critical", "0", ...extra],
    env: { SENTRY_AUTH_TOKEN: "token-test" },
    fetchImpl: fetchImpl as typeof fetch,
  });

  it("skips a regression only when every non-test event was received before the latest resolution (pm-kxmu54)", async () => {
    const seen: Array<{ start: string; end: string }> = [];
    const fetchSpy = regressionSearch([
      { shortId: "PM-TEST-REGRESSION", id: "101", substatus: "regressed", activity: history(["2026-11-26T12:17:14Z", RESOLVED_AT]), nonTest: judged },
      { shortId: "PM-QUIET", id: "102", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: [] },
      // Events in environment test are set aside by their own tags, even when received after the resolution.
      { shortId: "PM-TEST-ENV-LISTED", id: "136", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: [...judged, { dateReceived: "2026-11-28T13:39:46Z", tags: [{ key: "environment", value: "test" }] }] },
      // The listing must hold every event the issue counts: one counted but not yet indexed keeps it blocking (Codex review).
      { shortId: "PM-COUNT-AHEAD", id: "148", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, count: "4" },
      // A logged resolution can trail the real one, so a receipt just before it is not proven judged (Codex review).
      { shortId: "PM-RECEIVED-AT-RESOLUTION", id: "150", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: [...judged, { dateReceived: "2026-11-28T13:27:15Z" }] },
      // A backdated event need not regress a resolved issue, so a receipt within a day of the cutoff is not judged (Codex review).
      { shortId: "PM-RECEIVED-WITHIN-A-DAY", id: "156", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: [...judged, { dateReceived: "2026-11-27T20:00:00Z" }] },
      { shortId: "PM-NO-COUNT", id: "149", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, count: "many" },
      // The triggering event is read by id, since the event list may not index it yet (Codex review).
      // Each blocking fixture starts from a qualifying one and changes one field, so it reaches the check it names (CodeRabbit review).
      { shortId: "PM-PRODUCTION-TRIGGER", id: "139", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, trigger: { ...TEST_TRIGGER, tags: [{ key: "environment", value: "production" }] } },
      { shortId: "PM-UNINDEXED-TRIGGER", id: "140", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, triggerStatus: 404 },
      { shortId: "PM-NO-TRIGGER-ID", id: "141", substatus: "regressed", activity: history([RESOLVED_AT]).map((entry) => (entry?.type === "set_regression" ? { ...entry, data: {} } : entry)), nonTest: judged },
      // An event with no environment is not test traffic, which `!environment:test` would have dropped (Codex review).
      { shortId: "PM-NO-ENVIRONMENT", id: "137", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: [...judged, { dateReceived: "2026-11-28T13:40:00Z", tags: [{ key: "level", value: "error" }] }] },
      // A production event received after the resolution blocks even with an old timestamp (Codex review).
      { shortId: "PM-LATE-PRODUCTION", id: "103", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: [...judged, { dateCreated: "2026-11-28T11:59:00Z", dateReceived: "2026-11-28T13:40:02Z" }] },
      { shortId: "PM-NO-RECEIPT", id: "104", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: [{ dateCreated: "2026-11-26T10:44:30Z" }] },
      { shortId: "PM-TRUNCATED", id: "105", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, nextPage: true },
      // A newer transition that cannot be ordered never falls back to an older cycle (Codex review).
      { shortId: "PM-MALFORMED-TRANSITION", id: "106", substatus: "regressed", activity: [...history([RESOLVED_AT]), { type: "set_regression", dateCreated: "garbled" }], nonTest: judged },
      { shortId: "PM-STALE-REGRESSION", id: "107", substatus: "regressed", activity: history([RESOLVED_AT], "2026-11-27T11:18:43Z"), nonTest: judged },
      { shortId: "PM-NO-REGRESSION", id: "108", substatus: "regressed", activity: [{ type: "set_resolved", dateCreated: RESOLVED_AT }] },
      { shortId: "PM-NO-RESOLUTION", id: "109", substatus: "regressed", activity: [{ type: "set_regression", dateCreated: RESOLVED_AT }] },
      { shortId: "PM-NO-ACTIVITY", id: "110", substatus: "regressed", activity: "none" },
      { shortId: "PM-DETAILS-FAIL", id: "112", substatus: "regressed", detailsStatus: 500 },
      { shortId: "PM-EVENTS-FAIL", id: "113", substatus: "regressed", activity: history([RESOLVED_AT]), eventsStatus: 500 },
      { shortId: "PM-EVENTS-THROW", id: "114", substatus: "regressed", activity: history([RESOLVED_AT]), eventsThrows: true },
      { shortId: "PM-EVENTS-SHAPE", id: "115", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: { data: [] } },
      // An empty event-list body is not a list.
      { shortId: "PM-EVENTS-EMPTY", id: "116", substatus: "regressed", activity: history([RESOLVED_AT]) },
      { shortId: "PM-ONGOING", id: "117", substatus: "ongoing" },
      // Throttled lookups are retried after their Retry-After delay.
      { shortId: "PM-THROTTLED", id: "118", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, throttle: 2 },
      // A regression at the resolution's own instant is not ordered after it (Codex review).
      { shortId: "PM-TIED-TRANSITIONS", id: "119", substatus: "regressed", activity: history([RESOLVED_AT], RESOLVED_AT), nonTest: judged },
      // Date.parse would coerce an array of one timestamp; only strings are timestamps (Codex review).
      { shortId: "PM-ARRAY-RECEIPT", id: "120", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: [{ dateReceived: ["2026-11-26T10:44:31Z"] }] },
      { shortId: "PM-ARRAY-TRANSITION", id: "121", substatus: "regressed", activity: history([]).concat([{ type: "set_resolved", dateCreated: [RESOLVED_AT] }]), nonTest: judged },
    ], seen);
    const { json } = await gate(fetchSpy);
    expect(json.sentry.ignored_test_only_regression_short_ids).toEqual(["PM-TEST-REGRESSION", "PM-QUIET", "PM-TEST-ENV-LISTED", "PM-THROTTLED"]);
    expect(json.sentry.ignored_test_only_short_ids).toEqual(json.sentry.ignored_test_only_regression_short_ids);
    expect(json.sentry.blocking_short_ids).toEqual([
      "PM-COUNT-AHEAD", "PM-RECEIVED-AT-RESOLUTION", "PM-RECEIVED-WITHIN-A-DAY", "PM-NO-COUNT", "PM-PRODUCTION-TRIGGER", "PM-UNINDEXED-TRIGGER", "PM-NO-TRIGGER-ID", "PM-NO-ENVIRONMENT", "PM-LATE-PRODUCTION", "PM-NO-RECEIPT", "PM-TRUNCATED", "PM-MALFORMED-TRANSITION", "PM-STALE-REGRESSION", "PM-NO-REGRESSION",
      "PM-NO-RESOLUTION", "PM-NO-ACTIVITY", "PM-DETAILS-FAIL", "PM-EVENTS-FAIL", "PM-EVENTS-THROW", "PM-EVENTS-SHAPE",
      "PM-EVENTS-EMPTY", "PM-ONGOING", "PM-TIED-TRANSITIONS", "PM-ARRAY-RECEIPT", "PM-ARRAY-TRANSITION",
    ]);
    // Sentry's whole retention horizon is read, never the listed firstSeen, which an older event moves back (CodeRabbit review).
    // The lower bound is padded for clock skew too (Codex review).
    expect(Date.parse(seen[0]!.start)).toBeLessThan(Date.now() - 90 * 24 * 60 * 60 * 1000 - 59 * 60 * 1000);
    expect(Date.parse(seen[0]!.end)).toBeGreaterThan(Date.now() + 59 * 60 * 1000);
    // An issue that cannot qualify costs no lookups.
    expect(fetchSpy.mock.calls.some(([input]) => String(input).includes("/issues/117/"))).toBe(false);
    // A production trigger stops the proof at the lookup by id, before the event page could reject it for another reason.
    expect(fetchSpy.mock.calls.some(([input]) => new URL(String(input)).pathname.endsWith("/issues/139/events/"))).toBe(false);
    expect(fetchSpy.mock.calls.some(([input]) => new URL(String(input)).pathname.endsWith("/issues/139/events/evt-test/"))).toBe(true);
  });

  it("treats a timestamp or a pagination marker it cannot read as missing evidence (pm-kxmu54, Codex review)", async () => {
    const { json } = await gate(regressionSearch([
      // Date.parse would read "0" as a year; only ISO timestamps with a zone count (Codex review).
      { shortId: "PM-BARE-RECEIPT", id: "122", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: [{ dateReceived: "0" }] },
      // Pagination is read in any parameter order, and a header without a readable next link is not proof of one page.
      { shortId: "PM-REORDERED-NEXT", id: "123", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, link: '<a>; results="false"; rel="previous", <b>; results="true"; rel="next"' },
      { shortId: "PM-NO-NEXT-LINK", id: "124", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, link: '<a>; rel="previous"; results="false"' },
      { shortId: "PM-LAST-PAGE", id: "125", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, link: '<a>; rel="previous"; results="false", <b>; rel="next"; results="false"' },
      // A present header must carry a well-formed next link that says results="false" (Codex review).
      { shortId: "PM-BLANK-LINK", id: "126", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, link: " " },
      { shortId: "PM-TARGETLESS-NEXT", id: "127", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, link: '; rel="next"; results="false"' },
      // Date.parse rolls 2026-02-30 into March; an impossible calendar date is not a timestamp (Codex review).
      { shortId: "PM-IMPOSSIBLE-DATE", id: "128", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: [{ dateReceived: "2026-02-30T10:00:00Z" }] },
      { shortId: "PM-IMPOSSIBLE-CLOCK", id: "129", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: [{ dateReceived: "2026-11-01T24:00:00Z" }] },
      // Conflicting markers, two next links, or an activity feed with another page are not proof of completeness (Codex review).
      { shortId: "PM-CONFLICTING-NEXT", id: "130", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, link: '<b>; rel="next"; results="true"; results="false"' },
      { shortId: "PM-TWO-NEXT", id: "131", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, link: '<a>; rel="next"; results="false", <b>; rel="next"; results="false"' },
      { shortId: "PM-PAGED-ACTIVITY", id: "132", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, detailsLink: '<a>; rel="next"; results="true"' },
      // Only Sentry's exact Link shape and a complete 200 are evidence (Codex review).
      { shortId: "PM-UNQUOTED-NEXT", id: "133", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, link: '<a>; rel="next"; results="false", <b>; rel=next; results="true"' },
      { shortId: "PM-SUFFIXED-REL", id: "134", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, link: '<a>; rel="next"x; results="false"' },
      { shortId: "PM-PARTIAL-CONTENT", id: "135", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, eventsStatus: 206 },
      // Only a plain resolution regresses on the first new event; a release-scoped one does not (Codex review).
      { shortId: "PM-RELEASE-RESOLUTION", id: "151", substatus: "regressed", activity: history([]).concat([{ type: "set_resolved_in_release", dateCreated: RESOLVED_AT }]), nonTest: judged },
      // A regression younger than the settling hour may still have a merge or an outbox row in flight (Codex review).
      { shortId: "PM-FRESH-REGRESSION", id: "152", substatus: "regressed", activity: history([RESOLVED_AT], new Date(Date.now() - 10 * 60 * 1000).toISOString()), nonTest: judged },
      // A receipt before the issue's own first_seen can only have arrived by a merge (Codex review).
      { shortId: "PM-BEFORE-FIRST-SEEN", id: "153", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: [...judged, { dateReceived: "2026-11-20T00:00:00Z" }] },
      // The trigger's own receipt bounds the judged history when the resolution's log row trails it (Codex review).
      { shortId: "PM-TRAILING-RESOLUTION-LOG", id: "154", substatus: "regressed", activity: history(["2026-11-28T14:10:00Z"], "2026-11-28T14:20:00Z"), nonTest: [...judged, { dateReceived: "2026-11-27T14:00:00Z" }] },
      { shortId: "PM-TRIGGER-NO-RECEIPT", id: "155", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, trigger: { eventID: "evt-test", tags: TEST_TRIGGER.tags } },
      { shortId: "PM-DOUBLE-REL", id: "138", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, link: '<a>; rel="previous"; rel="next"; results="false"' },
      // A history that changes between the gate's reads (a merge landing meanwhile) voids the proof (CodeRabbit review).
      { shortId: "PM-HISTORY-CHANGED", id: "147", substatus: "regressed", activity: history([RESOLVED_AT]), activityAfter: [...history([RESOLVED_AT]), { id: "9", type: "merge", dateCreated: "2026-11-28T14:00:00Z" }], nonTest: judged },
      // Issue details cap the activity feed silently; without its first_seen entry the feed is not proven whole (Codex review).
      { shortId: "PM-CAPPED-ACTIVITY", id: "144", substatus: "regressed", activity: history([RESOLVED_AT]).filter((entry) => entry?.type !== "first_seen"), nonTest: judged },
      // The legacy activity path collapses duplicates and appends a synthetic first_seen with id "0" (Codex review).
      { shortId: "PM-SYNTHETIC-FIRST-SEEN", id: "146", substatus: "regressed", activity: history([RESOLVED_AT]).map((entry) => (entry?.type === "first_seen" ? { ...entry, id: "0" } : entry)), nonTest: judged },
      // A feed at the 100-row cap may be cut even when first_seen is appended to it (Action Log serializer, Codex review).
      { shortId: "PM-FULL-ACTIVITY", id: "145", substatus: "regressed", activity: [...Array.from({ length: 95 }, () => ({ type: "note", dateCreated: "2026-11-28T14:00:00Z" })), ...history([RESOLVED_AT])], nonTest: judged },
      // A regrouped issue is never waived: Sentry records a merge when queued and moves events later (Codex review).
      { shortId: "PM-MERGED-AFTER", id: "142", substatus: "regressed", activity: [...history([RESOLVED_AT]), { type: "merge", dateCreated: "2026-11-28T13:30:00Z" }], nonTest: judged },
      { shortId: "PM-MERGED-BEFORE", id: "143", substatus: "regressed", activity: [...history([RESOLVED_AT]), { type: "merge", dateCreated: "2026-11-27T09:00:00Z" }], nonTest: judged },
    ]));
    expect(json.sentry.ignored_test_only_regression_short_ids).toEqual(["PM-LAST-PAGE"]);
    expect(json.sentry.blocking_short_ids).toEqual([
      "PM-BARE-RECEIPT", "PM-REORDERED-NEXT", "PM-NO-NEXT-LINK", "PM-BLANK-LINK", "PM-TARGETLESS-NEXT", "PM-IMPOSSIBLE-DATE",
      "PM-IMPOSSIBLE-CLOCK", "PM-CONFLICTING-NEXT", "PM-TWO-NEXT", "PM-PAGED-ACTIVITY", "PM-UNQUOTED-NEXT", "PM-SUFFIXED-REL",
      "PM-PARTIAL-CONTENT", "PM-RELEASE-RESOLUTION", "PM-FRESH-REGRESSION", "PM-BEFORE-FIRST-SEEN", "PM-TRAILING-RESOLUTION-LOG",
      "PM-TRIGGER-NO-RECEIPT", "PM-DOUBLE-REL", "PM-HISTORY-CHANGED", "PM-CAPPED-ACTIVITY", "PM-SYNTHETIC-FIRST-SEEN", "PM-FULL-ACTIVITY",
      "PM-MERGED-AFTER", "PM-MERGED-BEFORE",
    ]);
  });

  it("keeps a regression blocking once its throttled retries run out (pm-kxmu54)", async () => {
    const { json } = await gate(regressionSearch([
      { shortId: "PM-ALWAYS-THROTTLED", id: "201", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, throttle: 3 },
    ]));
    expect(json.sentry.blocking_short_ids).toEqual(["PM-ALWAYS-THROTTLED"]);
  });

  it("does not wait for a Retry-After past the shared budget (pm-kxmu54)", async () => {
    const listing = regressionSearch([{ shortId: "PM-LONG-WAIT", id: "202", substatus: "regressed" }]);
    const { json } = await gate(async (input: string | URL | Request, init?: RequestInit) => (String(input).includes("/issues/202/")
      ? { ok: false, status: 429, headers: { get: () => "600" }, text: async () => "" }
      : listing(input, init)), ["--sentry-request-timeout-ms", "1000"]);
    expect(json.sentry.blocking_short_ids).toEqual(["PM-LONG-WAIT"]);
  });

  /** The delays passed to setTimeout while the gate ran (the harness polls at 10 ms too); the spy keeps the real timers. */
  const waitedDelays = (timer: { mock: { calls: unknown[][] } }) => timer.mock.calls.map(([, delay]) => delay);

  it("waits one second for a 429 without a usable Retry-After (pm-kxmu54)", async () => {
    const timer = vi.spyOn(globalThis, "setTimeout");
    let throttled = 0;
    const listing = regressionSearch([{ shortId: "PM-NO-HEADER", id: "203", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged }]);
    const { json } = await gate(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/issues/203/") && throttled === 0) {
        throttled += 1;
        return { ok: false, status: 429, headers: { get: () => null }, text: async () => "" };
      }
      return listing(input, init);
    });
    expect(json.sentry.ignored_test_only_regression_short_ids).toEqual(["PM-NO-HEADER"]);
    // The waiver alone would also pass with no wait; the fallback is exactly one second (CodeRabbit review).
    expect(waitedDelays(timer)).toContain(1000);
    expect(waitedDelays(timer)).not.toContain(0);
    timer.mockRestore();
  });

  it("honours a Retry-After written as an HTTP date (pm-kxmu54, Codex review)", async () => {
    const timer = vi.spyOn(globalThis, "setTimeout");
    let throttled = 0;
    const listing = regressionSearch([{ shortId: "PM-HTTP-DATE", id: "204", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged }]);
    const { json } = await gate(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/issues/204/") && throttled === 0) {
        throttled += 1;
        // A date already past asks for no wait at all.
        return { ok: false, status: 429, headers: { get: () => new Date(Date.now() - 5000).toUTCString() }, text: async () => "" };
      }
      return listing(input, init);
    });
    expect(json.sentry.ignored_test_only_regression_short_ids).toEqual(["PM-HTTP-DATE"]);
    expect(waitedDelays(timer)).toContain(0);
    expect(waitedDelays(timer)).not.toContain(1000);
    timer.mockRestore();
  });

  it("waits the fallback second for an IMF-fixdate that does not round-trip (pm-kxmu54, Codex review)", async () => {
    const timer = vi.spyOn(globalThis, "setTimeout");
    let throttled = 0;
    const listing = regressionSearch([{ shortId: "PM-FEB-30", id: "205", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged }]);
    const { json } = await gate(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/issues/205/") && throttled === 0) {
        throttled += 1;
        return { ok: false, status: 429, headers: { get: () => "Mon, 30 Feb 2026 12:00:00 GMT" }, text: async () => "" };
      }
      return listing(input, init);
    });
    expect(json.sentry.ignored_test_only_regression_short_ids).toEqual(["PM-FEB-30"]);
    expect(waitedDelays(timer)).toContain(1000);
    expect(waitedDelays(timer)).not.toContain(0);
    timer.mockRestore();
  });

  it("releases every response body it does not read, throttled or refused (CodeRabbit review)", async () => {
    const released = vi.fn(async () => undefined);
    const failing = vi.fn(async () => { throw new Error("stream already closed"); });
    let throttled = 0;
    const listing = regressionSearch([{ shortId: "PM-RELEASED", id: "206", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged }]);
    const { json } = await gate(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/issues/206/") && throttled === 0) {
        throttled += 1;
        return { ok: false, status: 429, headers: { get: () => "0" }, body: { cancel: released }, text: async () => "" };
      }
      if (path.endsWith("/issues/206/events/evt-test/")) return { ok: false, status: 503, headers: { get: () => null }, body: { cancel: failing }, text: async () => "" };
      return listing(input, init);
    });
    expect(json.sentry.blocking_short_ids).toEqual(["PM-RELEASED"]);
    expect(released).toHaveBeenCalledTimes(1);
    // A body that cannot be cancelled is ignored: releasing it is best effort.
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it("keeps a regression blocking when the event page does not match Sentry's count or lacks the trigger (CodeRabbit review)", async () => {
    const { json } = await gate(regressionSearch([
      // Sentry sends the count as a decimal string; another JSON type is not its wire shape (CodeRabbit review).
      { shortId: "PM-COUNT-ARRAY", id: "157", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, count: [3] },
      // A complete page must hold the trigger the lookup by id returned (CodeRabbit review).
      { shortId: "PM-TRIGGER-UNLISTED", id: "158", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, listsTrigger: false },
      // One row per event: a repeated or missing eventID leaves an event unjudged (CodeRabbit review).
      { shortId: "PM-DUPLICATE-EVENT", id: "159", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: [{ eventID: "evt-old", ...judged[0] }, { eventID: "evt-old", ...judged[0] }] },
      { shortId: "PM-EVENT-NO-ID", id: "160", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: [judged[0], { eventID: null, ...judged[1] }] },
      // The listed trigger must agree with the lookup by id (CodeRabbit review): an old non-test row differs in receipt,
      // and a non-test row with the same receipt fails the receipt rule, since the cutoff is never later than it.
      { shortId: "PM-TRIGGER-DISAGREES", id: "161", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, listedTrigger: { eventID: "evt-test", dateReceived: "2026-11-26T12:00:00Z" } },
      { shortId: "PM-TRIGGER-LISTED-NON-TEST", id: "164", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, listedTrigger: { eventID: "evt-test", dateReceived: TEST_TRIGGER.dateReceived } },
      { shortId: "PM-TRIGGER-RECEIPT-DIFFERS", id: "162", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, listedTrigger: { ...TEST_TRIGGER, dateReceived: "2026-11-28T13:39:38Z" } },
      // Two resolutions at the latest instant are unorderable (CodeRabbit review).
      { shortId: "PM-RESOLUTION-TIE", id: "163", substatus: "regressed", activity: history([RESOLVED_AT]).concat([{ type: "set_resolved_in_release", dateCreated: RESOLVED_AT }]), nonTest: judged },
      // So are two regressions at the latest instant: the trigger, and with it the cutoff, would depend on feed order.
      { shortId: "PM-REGRESSION-TIE", id: "165", substatus: "regressed", activity: history([RESOLVED_AT]).concat([{ type: "set_regression", dateCreated: "2026-11-28T13:39:40Z", data: { event_id: "evt-other" } }]), nonTest: judged },
      // The lookup by id must return the trigger the activity names, on one page (CodeRabbit review).
      { shortId: "PM-TRIGGER-OTHER-ID", id: "166", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, trigger: { ...TEST_TRIGGER, eventID: "evt-other" }, listedTrigger: TEST_TRIGGER },
      { shortId: "PM-TRIGGER-PAGED", id: "167", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, triggerLink: '<https://example.test/n>; rel="next"; results="true"' },
      // A parameter written inside the target is part of the URL, never pagination evidence (CodeRabbit review).
      { shortId: "PM-LINK-IN-TARGET", id: "168", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, link: '<https://example.test/;rel="next";results="false">' },
      // An issue the output could not name is never waived (CodeRabbit review).
      { shortId: "", id: "169", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged },
    ]));
    expect(json.sentry.blocking_short_ids).toEqual([
      "PM-COUNT-ARRAY", "PM-TRIGGER-UNLISTED", "PM-DUPLICATE-EVENT", "PM-EVENT-NO-ID", "PM-TRIGGER-DISAGREES", "PM-TRIGGER-LISTED-NON-TEST", "PM-TRIGGER-RECEIPT-DIFFERS",
      "PM-RESOLUTION-TIE", "PM-REGRESSION-TIE", "PM-TRIGGER-OTHER-ID", "PM-TRIGGER-PAGED", "PM-LINK-IN-TARGET", "",
    ]);
    expect(json.sentry.ignored_test_only_regression_short_ids).toEqual([]);
  });

  it("accepts no page whose body is read after the shared budget (pm-kxmu54, Codex review)", async () => {
    // The final details read is the last response, so no later request can mask a missing post-body check (CodeRabbit review).
    // The clock stands still until that body is read and then passes the budget, so no runner pause can stop the
    // gate earlier (CodeRabbit review).
    let now = ANCHOR;
    vi.mocked(Date.now).mockImplementation(() => now);
    // One second passes the 100 ms budget and stays inside the harness's own three-second wait, which reads this clock too.
    const slow: RegressionFixture = { shortId: "PM-SLOW-BODY", id: "401", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, onFinalDetailsBody: () => { now += 1000; } };
    const { json } = await gate(regressionSearch([slow]), ["--sentry-request-timeout-ms", "100"]);
    expect(slow.detailsReads).toBe(2);
    expect(json.sentry.blocking_short_ids).toEqual(["PM-SLOW-BODY"]);
  });

  it("skips no regression when the listing of non-test issues may be truncated (CodeRabbit review)", async () => {
    const listing = regressionSearch([{ shortId: "PM-TEST-REGRESSION", id: "402", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged }]);
    const others = ["PM-OTHER-1", "PM-OTHER-2"].map((shortId, index) => ({ shortId, id: `41${index}`, level: "error", logger: "node", isUnhandled: true, title: "Error: boom", metadata: { value: "boom", type: "Error" } }));
    const { json } = await gate(async (input: string | URL | Request, init?: RequestInit) => {
      const query = new URL(String(input)).searchParams.get("query") ?? "";
      return query.includes("!environment:test") ? fixtureResponse(others) : listing(input, init);
    }, ["--sentry-limit", "2"]);
    expect(json.sentry.environment_listing_complete).toBe(false);
    expect(json.sentry.active_listing_complete).toBe(true);
    expect(json.sentry.blocking_short_ids).toEqual(["PM-TEST-REGRESSION"]);
    expect(json.sentry.ignored_test_only_regression_short_ids).toEqual([]);
    expect(listing.mock.calls.some(([input]) => String(input).includes("/issues/402/"))).toBe(false);
  });

  it("accepts no response, and starts no request, once the shared budget is spent (pm-kxmu54, Codex review)", async () => {
    const fetchSpy = regressionSearch([
      { shortId: "PM-SLOW", id: "301", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged, delayMs: 120 },
      { shortId: "PM-AFTER", id: "302", substatus: "regressed", activity: history([RESOLVED_AT]), nonTest: judged },
    ]);
    const { json } = await gate(fetchSpy, ["--sentry-request-timeout-ms", "60"]);
    expect(json.sentry.blocking_short_ids).toEqual(["PM-SLOW", "PM-AFTER"]);
    expect(fetchSpy.mock.calls.some(([input]) => String(input).includes("/issues/302/"))).toBe(false);
  });

  it("keeps a regression blocking when the listing came from the sentry CLI, which has no API token (pm-kxmu54)", async () => {
    const fetchSpy = vi.fn();
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "required", "--telemetry-command", "telemetry.sh", "--max-high", "0", "--max-critical", "0"],
      existsSync: true,
      fetchImpl: fetchSpy as unknown as typeof fetch,
      runCommand: (command, args) => {
        if (command === "sentry" && args[1] === "list") {
          return { status: 0, stdout: JSON.stringify([{ shortId: "PM-CLI-REGRESSION", id: "201", substatus: "regressed", level: "error", isUnhandled: true }]), stderr: "" };
        }
        return command === "bash" ? { status: 0, stdout: TELEMETRY_CSV, stderr: "" } : { status: 0, stdout: "[]", stderr: "" };
      },
    });
    expect(json.sentry.blocking_short_ids).toEqual(["PM-CLI-REGRESSION"]);
    expect(json.sentry.ignored_test_only_regression_short_ids).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("treats a test-context event in a non-test environment as test traffic, keeping mixed issues blocking (pm-usn5k2)", async () => {
    const fetchSpy = sentrySearch([
      environmentIssue("PM-CI-TEST-CONTEXT", [["ci", 0, "test"]]),
      environmentIssue("PM-CI-AUTOMATION", [["ci", 0, "automation"]]),
      environmentIssue("PM-MIXED-CONTEXT", [["ci", 0, "test"], ["production", 1, "user"]]),
    ]);
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off", "--max-high", "0", "--max-critical", "0"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(json.sentry.blocking_short_ids).toEqual(["PM-CI-AUTOMATION", "PM-MIXED-CONTEXT"]);
    expect(json.sentry.ignored_test_only_short_ids).toEqual(["PM-CI-TEST-CONTEXT"]);
  });

  it.each([
    ["a next page past the limit", (url: string) => `<${url}&cursor=next>; rel="next"; results="true"`],
    ["a full last page", () => undefined],
  ])("drops nothing when the non-test listing may be truncated by %s", async (_label, link) => {
    const fetchSpy = sentrySearch([
      environmentIssue("PM-TEST-ONLY", [["test", 0]]),
      environmentIssue("PM-OLD-PRODUCTION", [["production", 40]]),
      environmentIssue("PM-OLD-PRODUCTION-2", [["production", 50]]),
    ], (query, url) => (query.includes("!environment:test") ? link(url) : undefined));
    const argv = ["--json", "--telemetry-mode", "off", "--sentry-limit", "2"];
    const { json } = await runSentryGate({
      argv,
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(json.sentry.blocking_short_ids).toEqual(["PM-TEST-ONLY"]);
    expect(json.sentry.ignored_test_only_total).toBe(0);
    expect(json.sentry.environment_listing_complete).toBe(false);
    expect(json.sentry.active_listing_complete).toBe(true);
  });

  it("reads every active page, so a production issue after a page of test-only issues still blocks", async () => {
    const pages = [[environmentIssue("PM-TEST-ONLY", [["test", 0]])], [environmentIssue("PM-PRODUCTION-PAGE-2", [["production", 1]])]];
    const fetchSpy = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const nonTest = (url.searchParams.get("query") ?? "").includes("!environment:test");
      const second = url.searchParams.get("cursor") === "2";
      const body = nonTest ? pages[1] : pages[second ? 1 : 0];
      const link = !nonTest && !second ? `<${url.href}&cursor=2>; rel="next"; results="true"` : null;
      return { ok: true, status: 200, headers: { get: () => link }, text: async () => JSON.stringify(body) };
    });
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(json.sentry.blocking_short_ids).toEqual(["PM-PRODUCTION-PAGE-2"]);
    expect(json.sentry.ignored_test_only_short_ids).toEqual(["PM-TEST-ONLY"]);
    expect(json.sentry.active_listing_complete).toBe(true);
    expect(json.sentry.threshold_ok).toBe(false);
  });

  it("fails when the active listing is cut off at the limit, even if every issue it read is test-only", async () => {
    let page = 0;
    const fetchSpy = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if ((url.searchParams.get("query") ?? "").includes("!environment:test")) {
        return { ok: true, status: 200, text: async () => "[]" };
      }
      page += 1;
      const link = `<${url.origin}${url.pathname}?query=${encodeURIComponent(url.searchParams.get("query") ?? "")}&cursor=${page}>; rel="next"; results="true"`;
      return {
        ok: true, status: 200, headers: { get: () => link },
        text: async () => JSON.stringify([environmentIssue(`PM-TEST-ONLY-${page}`, [["test", 0]])]),
      };
    });
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off", "--sentry-limit", "2"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(json.sentry.blocking_short_ids).toEqual([]);
    expect(json.sentry.ignored_test_only_short_ids).toEqual(["PM-TEST-ONLY-1", "PM-TEST-ONLY-2"]);
    expect(json.sentry.active_listing_complete).toBe(false);
    expect(json.sentry.threshold_ok).toBe(false);
    expect(json.ok).toBe(false);
  });

  it("fails the Sentry fetch when the environment listing fails instead of skipping issues", async () => {
    const activeIssues = [environmentIssue("PM-TEST-ONLY", [["test", 0]])];
    const fetchSpy = vi.fn(async (input: string | URL | Request) => {
      const query = new URL(String(input)).searchParams.get("query") ?? "";
      return query.includes("!environment:test")
        ? { ok: false, status: 503, text: async () => "unavailable" }
        : { ok: true, status: 200, text: async () => JSON.stringify(activeIssues) };
    });
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(json.sentry.checked).toBe(false);
    expect(json.sentry.warning).toBe("sentry_environment_query_failed:sentry_api_503");
    expect(json.sentry.access_ok).toBe(false);
    expect(json.ok).toBe(false);
  });

  it("shares a custom bounded request timeout across issue listing and latest-event enrichment", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    const timeoutSignal = new AbortController().signal;
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(timeoutSignal);
    const fetchSpy = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const payload = url.pathname.endsWith("/issues/")
        ? [
            {
              id: "request-timeout-contract",
              shortId: "PM-TIMEOUT-CONTRACT",
              level: "error",
              isUnhandled: false,
            },
          ]
        : {
            tags: [
              { key: "pm.error_code", value: "item_not_found" },
              { key: "pm.exit_code", value: "3" },
            ],
          };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(payload),
      };
    });
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "off",
        "--sentry-request-timeout-ms",
        "45000",
      ],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    // Issue listing, latest-event enrichment and the environment listing.
    expect(timeoutSpy).toHaveBeenCalledTimes(3);
    expect(timeoutSpy).toHaveBeenNthCalledWith(1, 45_000);
    expect(timeoutSpy).toHaveBeenNthCalledWith(2, 45_000);
    expect(timeoutSpy).toHaveBeenNthCalledWith(3, 45_000);
    expect(json.thresholds.sentry.request_timeout_ms).toBe(45_000);
    expect(json.sentry.ignored_expected_handled_short_ids).toEqual([
      "PM-TIMEOUT-CONTRACT",
    ]);
  });

  it("stops event enrichment when its shared request-timeout budget is exhausted", async () => {
    vi.spyOn(Date, "now")
      .mockReturnValueOnce(1_000)
      .mockReturnValueOnce(1_000)
      .mockReturnValueOnce(46_001);
    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(new AbortController().signal);
    const issues = Array.from({ length: 11 }, (_, index) => ({
      id: `budget-${index}`,
      shortId: `PM-BUDGET-${index}`,
      level: "error",
      isUnhandled: false,
    }));
    const fetchSpy = vi.fn(async (input: string | URL | Request) => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify(
          new URL(String(input)).pathname.endsWith("/issues/")
            ? issues
            : {
                tags: [
                  { key: "pm.error_code", value: "item_not_found" },
                  { key: "pm.exit_code", value: "3" },
                ],
              },
        ),
    }));

    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "off",
        "--sentry-request-timeout-ms",
        "45000",
      ],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    // One listing, ten enrichments before the budget runs out, one environment listing.
    expect(fetchSpy).toHaveBeenCalledTimes(12);
    expect(timeoutSpy).toHaveBeenCalledTimes(12);
    expect(json.sentry.ignored_expected_handled_total).toBe(10);
    expect(json.sentry.blocking_short_ids).toEqual(["PM-BUDGET-10"]);
  });

  it("honors a custom --sentry-window-days value in the query and output", async () => {
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => "[]",
    }));
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off", "--sentry-window-days", "30"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const calledUrl = new URL(String(fetchSpy.mock.calls[0]?.[0] ?? ""));
    expect(calledUrl.searchParams.get("query")).toBe(
      "is:unresolved level:[fatal,error] lastSeen:-30d",
    );
    expect(json.sentry.window_days).toBe(30);
  });

  it("leaves the query unbounded when --sentry-window-days is 0", async () => {
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => "[]",
    }));
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off", "--sentry-window-days", "0"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const calledUrl = new URL(String(fetchSpy.mock.calls[0]?.[0] ?? ""));
    expect(calledUrl.searchParams.get("query")).toBe(
      "is:unresolved level:[fatal,error]",
    );
    expect(json.sentry.window_days).toBe(0);
  });
});

describe("scripts/release/sentry-telemetry-gate: sentry-project parsing", () => {
  it("rejects a project string that is not org/project", async () => {
    const { errors } = await runSentryGate({
      argv: [
        "--json",
        "--sentry-project",
        "too/many/parts",
        "--telemetry-mode",
        "off",
      ],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([]),
    });
    expect(errors.join("\n")).toContain(
      'Invalid --sentry-project value "too/many/parts"',
    );
  });
});

describe("scripts/release/sentry-telemetry-gate: telemetry modes", () => {
  it("required mode fails when no telemetry command is configured", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "required"],
      existsSync: false,
    });
    expect(json.ok).toBe(false);
    expect(json.telemetry.mode).toBe("required");
    expect(String(json.telemetry.warning ?? "")).toContain(
      "telemetry_query_command_missing",
    );
    expect(process.exitCode).toBe(1);
  });

  it("off mode skips telemetry entirely and passes when sentry is clean", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([]),
    });
    expect(json.telemetry.checked).toBe(false);
    expect(json.ok).toBe(true);
  });

  it("best-effort mode with no token skips sentry access requirement and passes", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "best-effort"],
      existsSync: true,
      runCommand: (command, args) => {
        if (command === "bash" && args[0]?.includes("query-telemetry.sh")) {
          return { status: 0, stdout: TELEMETRY_CSV, stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    expect(json.sentry.checked).toBe(false);
    expect(json.sentry.access_ok).toBe(true);
    expect(json.telemetry.checked).toBe(true);
    expect(json.telemetry.ok).toBe(true);
    expect(json.ok).toBe(true);
  });

  it("best-effort telemetry threshold failure with token-based sentry tally", async () => {
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "best-effort",
        "--telemetry-command",
        "scripts/prod/telemetry/query-telemetry.sh",
        "--max-critical",
        "0",
        "--max-high",
        "0",
      ],
      existsSync: true,
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      runCommand: (command, args) => {
        if (command === "bash" && args[0]?.includes("query-telemetry.sh")) {
          return { status: 0, stdout: TELEMETRY_CSV, stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
      fetchImpl: buildSentryFetch([
        {
          shortId: "PM-1",
          level: "fatal",
          logger: "node",
          metadata: { value: "fatal crash", type: "Error" },
        },
        {
          shortId: "PM-2",
          level: "error",
          logger: "node",
          metadata: { value: "error crash", type: "Error" },
        },
        {
          shortId: "PM-3",
          level: "error",
          logger: "console",
          title: "[starter-extension] activating",
          metadata: { value: "all 8 capabilities registered.", type: "Error" },
        },
        {
          shortId: "PM-4",
          level: "error",
          logger: "node",
          isUnhandled: false,
          tags: [
            {
              key: "pm.error_code",
              value: "invalid_workspace_snapshot_target",
            },
            { key: "pm.exit_code", value: "2" },
          ],
          metadata: { value: "rewritten usage failure", type: "CommandError" },
        },
        {
          shortId: "PM-5",
          level: "error",
          logger: "node",
          isUnhandled: false,
          tags: [
            { key: "pm.error_code", value: "item_not_found" },
            { key: "pm.exit_code", value: "3" },
          ],
          title: "CommandError: rewritten missing resource",
          metadata: {
            value: "rewritten missing resource",
            type: "CommandError",
          },
        },
        {
          shortId: "PM-6",
          level: "error",
          logger: "node",
          isUnhandled: false,
          tags: [
            { key: "pm.error_code", value: "ownership_conflict" },
            { key: "pm.exit_code", value: "4" },
          ],
          title: "CommandError: rewritten conflict",
          metadata: { value: "rewritten conflict", type: "CommandError" },
        },
      ]),
    });
    expect(json.ok).toBe(false);
    expect(json.sentry.critical).toBe(1);
    expect(json.sentry.high).toBe(2);
    expect(json.sentry.ignored_noise_total).toBe(0);
    expect(json.sentry.ignored_expected_handled_total).toBe(3);
    expect(json.telemetry.checked).toBe(true);
    expect(json.telemetry.ok).toBe(true);
    expect(process.exitCode).toBe(1);
  });

  it("passes with a clean sentry tally and prints the text success line", async () => {
    const { logs } = await runSentryGate({
      argv: ["--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([
        {
          shortId: "PM-9",
          level: "warning",
          logger: "node",
          priority: "low",
          metadata: { value: "noise" },
        },
      ]),
    });
    expect(logs.join("\n")).toContain("Sentry/telemetry gate passed");
  });

  it("reports pre-contract producer events without letting them block the current gate", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([
        {
          shortId: "PM-LEGACY",
          level: "error",
          release: "@unbrained/pm-cli@2026.8.6",
          title: "legacy producer without canonical tags",
        },
      ]),
    });
    expect(json.ok).toBe(true);
    expect(json.thresholds.sentry.minimum_contract_producer_version).toBe(
      "2026.8.7",
    );
    expect(json.sentry.legacy_pre_contract_total).toBe(1);
    expect(json.sentry.legacy_pre_contract_short_ids).toEqual(["PM-LEGACY"]);
    expect(json.sentry.blocking_short_ids).toEqual([]);
  });

  it("continues across malformed producer candidates before accepting a tagged legacy version", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([
        {
          shortId: "PM-LEGACY-TAG",
          level: "error",
          release: "not-a-version",
          lastRelease: { version: "v2026.8.6+build.1" },
          title: "legacy tagged producer",
        },
      ]),
    });
    expect(json.ok).toBe(true);
    expect(json.sentry.legacy_pre_contract_short_ids).toEqual([
      "PM-LEGACY-TAG",
    ]);
  });

  it("keeps issues blocking when only their first release is pre-contract", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([
        {
          shortId: "PM-CURRENT-UNKNOWN",
          level: "error",
          firstRelease: { version: "2026.8.6" },
          title: "current producer version unavailable",
        },
      ]),
    });
    expect(json.ok).toBe(false);
    expect(json.sentry.legacy_pre_contract_short_ids).toEqual([]);
    expect(json.sentry.blocking_short_ids).toEqual(["PM-CURRENT-UNKNOWN"]);
    expect(json.sentry.blocking_reasons).toEqual([
      { short_id: "PM-CURRENT-UNKNOWN", reason: "missing_contract_tags" },
    ]);
  });

  const blockingPair = () =>
    buildSentryFetch([
      {
        shortId: "PM-CLI-42",
        level: "error",
        firstRelease: { version: "2026.8.6" },
        title: "import fault",
      },
      {
        shortId: "PM-CLI-43",
        level: "error",
        firstRelease: { version: "2026.8.6" },
        title: "second fault",
      },
    ]);

  it("reports who answers for each blocking issue and never lets a claim change the verdict (pm-23lmm5)", async () => {
    const claimed = [
      {
        short_id: "PM-CLI-42",
        claim: "claimed_fixed",
        items: [{ id: "pm-fixed", status: "closed", dispositioned: true }],
        items_total: 1,
      },
      { short_id: "PM-CLI-43", claim: "unjoined", items: [], items_total: 0 },
    ];
    const { json, readObservabilityClaims } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: blockingPair(),
      readClaims: () => ({ checked: true, warning: null, rows: claimed }),
    });
    expect(readObservabilityClaims).toHaveBeenCalledWith("sentry", [
      "PM-CLI-42",
      "PM-CLI-43",
    ]);
    expect(json.sentry.blocking_claims_checked).toBe(true);
    expect(json.sentry.blocking_claims_warning).toBeNull();
    expect(json.sentry.blocking_claims).toEqual(claimed);
    // Negative control: a blocking issue fails the gate whether nobody joins it
    // or a closed item claims the fix.
    expect(json.ok).toBe(false);
    expect(json.sentry.threshold_ok).toBe(false);
    expect(json.sentry.blocking_short_ids).toEqual(["PM-CLI-42", "PM-CLI-43"]);
  });

  it("keeps its verdict and says so when the tracker claims are unreadable (pm-23lmm5)", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: blockingPair(),
      readClaims: () => ({
        checked: false,
        warning: "Tracker claims unavailable: unreadable",
        rows: [],
      }),
    });
    expect(json.ok).toBe(false);
    expect(json.sentry.blocking_short_ids).toEqual(["PM-CLI-42", "PM-CLI-43"]);
    expect(json.sentry.blocking_claims_checked).toBe(false);
    expect(json.sentry.blocking_claims_warning).toBe(
      "Tracker claims unavailable: unreadable",
    );
    expect(json.sentry.blocking_claims).toEqual([]);
  });

  it("asks for no claims and stays green when nothing blocks (pm-23lmm5)", async () => {
    const { json, readObservabilityClaims } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([]),
    });
    expect(json.ok).toBe(true);
    expect(readObservabilityClaims).toHaveBeenCalledWith("sentry", []);
    expect(json.sentry.blocking_claims).toEqual([]);
  });

  it("classifies handled failures from the SDK error and exit contract independently of message prose", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off", "--max-high", "2"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([
        {
          shortId: "PM-CONTRACT-REWORDED",
          level: "error",
          isUnhandled: false,
          title:
            "This wording is intentionally unrelated to the historical waiver",
          tags: [
            {
              key: "pm.error_code",
              value: "invalid_workspace_snapshot_target",
            },
            { key: "pm.exit_code", value: "2" },
          ],
          metadata: {
            value: "Completely reworded handled validation failure",
            type: "CommandError",
          },
        },
        {
          shortId: "PM-PROSE-ONLY",
          level: "error",
          isUnhandled: false,
          title: "CommandError: tracker_not_initialized",
          metadata: { value: "tracker_not_initialized", type: "CommandError" },
        },
        {
          shortId: "PM-EXIT-MISMATCH",
          level: "error",
          isUnhandled: false,
          tags: [
            {
              key: "pm.error_code",
              value: "invalid_workspace_snapshot_target",
            },
            { key: "pm.exit_code", value: "1" },
          ],
          metadata: { value: "Snapshot target rejected", type: "CommandError" },
        },
      ]),
    });
    expect(json.sentry.ignored_expected_handled_short_ids).toEqual([
      "PM-CONTRACT-REWORDED",
    ]);
    expect(json.sentry.blocking_short_ids).toEqual([
      "PM-PROSE-ONLY",
      "PM-EXIT-MISMATCH",
    ]);
  });

  it("reads object and extra contract fields while unknown codes remain blocking", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off", "--max-high", "1"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([
        {
          shortId: "PM-OBJECT-TAGS",
          level: "error",
          tags: {
            handled: "yes",
            "pm.error_code": "item_not_found",
            "pm.exit_code": 3,
          },
        },
        {
          shortId: "PM-EXTRA-CONTRACT",
          level: "error",
          extra: { error_code: "ownership_conflict", exit_code: 4 },
        },
        {
          shortId: "PM-OBJECT-NONSCALAR",
          level: "error",
          tags: { handled: true },
          error_code: "item_not_found",
          exit_code: 3,
        },
        {
          shortId: "PM-UNKNOWN-CODE",
          level: "error",
          error_code: "not_in_the_catalog",
          exit_code: 2,
        },
      ]),
    });
    expect(json.sentry.ignored_expected_handled_short_ids).toEqual([
      "PM-OBJECT-TAGS",
      "PM-EXTRA-CONTRACT",
      "PM-OBJECT-NONSCALAR",
    ]);
    expect(json.sentry.blocking_short_ids).toEqual(["PM-UNKNOWN-CODE"]);
  });

  it("enriches issue-list rows from the latest event before applying the SDK contract", async () => {
    const fetchSpy = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const payload = url.pathname.includes(
        "/organizations/unbrained/issues/123/events/latest/",
      )
        ? {
            tags: [
              { key: "handled", value: "yes" },
              { key: "pm.error_code", value: "item_not_found" },
              { key: "pm.exit_code", value: "3" },
            ],
          }
        : [
            {
              id: "123",
              shortId: "PM-EVENT-CONTRACT",
              level: "error",
              isUnhandled: false,
              title: "Resource wording can change freely",
            },
          ];
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(payload),
      };
    });
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(json.sentry.ignored_expected_handled_short_ids).toEqual([
      "PM-EVENT-CONTRACT",
    ]);
    // Issue listing, one latest-event enrichment, and the unenriched environment listing.
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("fails safe when token-based latest-event enrichment is unavailable or malformed", async () => {
    const issues = ["http", "empty", "scalar", "malformed", "fallback"].map(
      (id) => ({
        id,
        shortId: `PM-EVENT-${id.toUpperCase()}`,
        level: "error",
        isUnhandled: false,
      }),
    );
    const fetchSpy = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/issues/")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(issues),
        };
      }
      if (url.pathname.includes("/http/")) {
        return { ok: false, status: 503, text: async () => "" };
      }
      if (url.pathname.includes("/empty/")) {
        return { ok: true, status: 200, text: async () => " " };
      }
      if (url.pathname.includes("/scalar/")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify("invalid"),
        };
      }
      if (url.pathname.includes("/malformed/")) {
        return { ok: true, status: 200, text: async () => "not-json" };
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            extra: { error_code: "item_not_found", exit_code: 3 },
          }),
      };
    });
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off", "--max-high", "4"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(json.sentry.blocking_short_ids).toEqual([
      "PM-EVENT-HTTP",
      "PM-EVENT-EMPTY",
      "PM-EVENT-SCALAR",
      "PM-EVENT-MALFORMED",
    ]);
    expect(json.sentry.ignored_expected_handled_short_ids).toEqual([
      "PM-EVENT-FALLBACK",
    ]);
  });

  it("keeps handled and unhandled unclassified ENOSPC capacity failures release-blocking", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off", "--max-high", "2"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([
        {
          shortId: "PM-ENOSPC-HANDLED",
          level: "error",
          logger: "node",
          isUnhandled: false,
          title: "Error: ENOSPC: no space left on device, write",
          metadata: {
            value: "ENOSPC: no space left on device, write",
            type: "Error",
          },
        },
        {
          shortId: "PM-ENOSPC-UNHANDLED",
          level: "error",
          logger: "node",
          isUnhandled: true,
          title: "Error: ENOSPC: no space left on device, write",
          metadata: {
            value: "ENOSPC: no space left on device, write",
            type: "Error",
          },
        },
      ]),
    });
    expect(json.sentry.high).toBe(2);
    expect(json.sentry.blocking_short_ids).toEqual([
      "PM-ENOSPC-HANDLED",
      "PM-ENOSPC-UNHANDLED",
    ]);
    expect(json.sentry.ignored_expected_handled_short_ids).toEqual([]);
    expect(json.sentry.threshold_ok).toBe(true);
  });

  it("keeps generic-failure gitignore errors blocking even when handled", async () => {
    const message = "The workspace .gitignore is not writable.";
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off", "--max-high", "3"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([
        {
          shortId: "PM-GITIGNORE-HANDLED",
          level: "error",
          logger: "node",
          isUnhandled: false,
          title: `PmCliError: ${message}`,
          tags: [
            { key: "pm.error_code", value: "init_gitignore_unwritable" },
            { key: "pm.exit_code", value: "1" },
          ],
          metadata: { value: message, type: "PmCliError" },
        },
        {
          shortId: "PM-GITIGNORE-RAW",
          level: "error",
          logger: "node",
          isUnhandled: false,
          title: "Error: EACCES: permission denied, open",
          metadata: { value: "EACCES: permission denied, open", type: "Error" },
        },
        {
          shortId: "PM-GITIGNORE-UNHANDLED",
          level: "error",
          logger: "node",
          isUnhandled: true,
          title: `PmCliError: ${message}`,
          metadata: { value: message, type: "PmCliError" },
        },
      ]),
    });
    expect(json.sentry.ignored_expected_handled_short_ids).toEqual([]);
    expect(json.sentry.blocking_short_ids).toEqual([
      "PM-GITIGNORE-HANDLED",
      "PM-GITIGNORE-RAW",
      "PM-GITIGNORE-UNHANDLED",
    ]);
    expect(json.sentry.threshold_ok).toBe(true);
  });

  it("keeps torn-bundle and genuine module failures blocking because both are generic failures", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off", "--max-high", "3"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([
        {
          shortId: "PM-TORN-HANDLED",
          level: "error",
          logger: "node",
          isUnhandled: false,
          title: "Error: bundle_integrity_torn_install",
          tags: [
            { key: "pm.error_code", value: "bundle_integrity_torn_install" },
            { key: "pm.exit_code", value: "1" },
          ],
          metadata: {
            value: "bundle_integrity_torn_install: partial upgrade detected",
            type: "Error",
          },
        },
        {
          shortId: "PM-MODULE-MISSING",
          level: "error",
          logger: "node",
          isUnhandled: false,
          title:
            "Error [ERR_MODULE_NOT_FOUND]: Cannot find module './chunk.js'",
          metadata: { value: "Cannot find module './chunk.js'", type: "Error" },
        },
        {
          shortId: "PM-TORN-UNHANDLED",
          level: "error",
          logger: "node",
          isUnhandled: true,
          title: "Error: bundle_integrity_torn_install",
          metadata: { value: "bundle_integrity_torn_install", type: "Error" },
        },
      ]),
    });
    expect(json.sentry.ignored_expected_handled_short_ids).toEqual([]);
    expect(json.sentry.blocking_short_ids).toEqual([
      "PM-TORN-HANDLED",
      "PM-MODULE-MISSING",
      "PM-TORN-UNHANDLED",
    ]);
    expect(json.sentry.threshold_ok).toBe(true);
  });

  it("requires a declared conflict code before ignoring handled refusal prose", async () => {
    const duplicateImportMessage =
      'merge-strategy "fail": bead "bd-1" is already imported as pm-buex; aborting before any writes.';
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off", "--max-high", "1"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([
        {
          shortId: "PM-DUPLICATE-HANDLED",
          level: "error",
          logger: "node",
          isUnhandled: false,
          title: `CommandError: ${duplicateImportMessage}`,
          tags: [
            { key: "pm.error_code", value: "ownership_conflict" },
            { key: "pm.exit_code", value: "4" },
          ],
          metadata: { value: duplicateImportMessage, type: "CommandError" },
        },
        {
          shortId: "PM-DUPLICATE-UNHANDLED",
          level: "error",
          logger: "node",
          isUnhandled: true,
          title: `CommandError: ${duplicateImportMessage}`,
          tags: [
            { key: "pm.error_code", value: "ownership_conflict" },
            { key: "pm.exit_code", value: "4" },
          ],
          metadata: { value: duplicateImportMessage, type: "CommandError" },
        },
      ]),
    });
    expect(json.sentry.high).toBe(1);
    expect(json.sentry.blocking_short_ids).toEqual(["PM-DUPLICATE-UNHANDLED"]);
    expect(json.sentry.ignored_expected_handled_short_ids).toEqual([
      "PM-DUPLICATE-HANDLED",
    ]);
    expect(json.sentry.threshold_ok).toBe(true);
  });

  it("ignores handled snapshot identifier validation without hiding unhandled or unrelated errors", async () => {
    const validationMessage =
      "Snapshot names and fingerprints must use lowercase letters, digits, dots, underscores, or hyphens";
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off", "--max-high", "2"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([
        {
          shortId: "PM-SNAPSHOT-HANDLED",
          level: "error",
          logger: "node",
          isUnhandled: false,
          title: `CommandError: ${validationMessage}`,
          tags: [
            {
              key: "pm.error_code",
              value: "invalid_workspace_snapshot_target",
            },
            { key: "pm.exit_code", value: "2" },
          ],
          metadata: { value: validationMessage, type: "CommandError" },
        },
        {
          shortId: "PM-SNAPSHOT-HANDLED-ERROR",
          level: "error",
          logger: "node",
          title: `Error: ${validationMessage}`,
          tags: [
            {
              key: "pm.error_code",
              value: "invalid_workspace_snapshot_target",
            },
            { key: "pm.exit_code", value: "2" },
          ],
          metadata: { value: validationMessage, type: "Error" },
        },
        {
          shortId: "PM-SNAPSHOT-UNHANDLED",
          level: "error",
          logger: "node",
          isUnhandled: true,
          title: `Error: ${validationMessage}`,
          tags: [
            {
              key: "pm.error_code",
              value: "invalid_workspace_snapshot_target",
            },
            { key: "pm.exit_code", value: "2" },
          ],
          metadata: { value: validationMessage, type: "Error" },
        },
        {
          shortId: "PM-UNRELATED-HANDLED",
          level: "error",
          logger: "node",
          isUnhandled: false,
          title: "Error: unrelated runtime failure",
          metadata: { value: "unrelated runtime failure", type: "Error" },
        },
      ]),
    });
    expect(json.sentry.high).toBe(2);
    expect(json.sentry.blocking_short_ids).toEqual([
      "PM-SNAPSHOT-UNHANDLED",
      "PM-UNRELATED-HANDLED",
    ]);
    expect(json.sentry.ignored_expected_handled_short_ids).toEqual([
      "PM-SNAPSHOT-HANDLED",
      "PM-SNAPSHOT-HANDLED-ERROR",
    ]);
    expect(json.sentry.threshold_ok).toBe(true);
  });

  it("handles malformed issue entries while still tallying high-priority items", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off", "--max-high", "1"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([
        "raw issue payload",
        { shortId: "PM-11", priority: "high" },
      ]),
    });
    expect(json.sentry.total).toBe(2);
    expect(json.sentry.high).toBe(1);
    expect(json.sentry.threshold_ok).toBe(true);
  });

  it("prints the text failure line when thresholds are exceeded without --json", async () => {
    const { errors } = await runSentryGate({
      argv: ["--telemetry-mode", "off", "--max-high", "0"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: buildSentryFetch([
        {
          shortId: "PM-10",
          level: "error",
          logger: "node",
          metadata: { value: "boom", type: "Error" },
          isUnhandled: true,
        },
      ]),
    });
    expect(errors.join("\n")).toContain("Sentry/telemetry gate failed");
    expect(process.exitCode).toBe(1);
  });
});

describe("scripts/release/sentry-telemetry-gate: telemetry metric parsing", () => {
  it("flags telemetry as not-ok when the overall section is missing", async () => {
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "best-effort",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command) => {
        if (command === "bash") {
          return { status: 0, stdout: "### unrelated\nfoo,bar\n", stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    expect(json.telemetry.checked).toBe(true);
    expect(json.telemetry.warning).toBe(
      "missing_overall_finish_error_rate_section",
    );
  });

  it("treats a present-but-headerless overall section as missing", async () => {
    const csv = [
      "### overall finish error rate",
      "no-comma-line-here",
      "another-line",
    ].join("\n");
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "best-effort",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command) =>
        command === "bash"
          ? { status: 0, stdout: csv, stderr: "" }
          : { status: 0, stdout: "", stderr: "" },
    });
    expect(json.telemetry.warning).toBe(
      "missing_overall_finish_error_rate_section",
    );
  });

  it("skips non-comma and wrong-column rows when counting missing-coverage rows", async () => {
    const csv = [
      "### overall finish error rate",
      "finish_error_rate_pct,sample_size",
      "1,50",
      "(1 rows)",
      "",
      "### missing error code coverage",
      "error_code,count",
      "no-comma-row",
      "too,many,columns",
      "valid,7",
      "(1 rows)",
    ].join("\n");
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "best-effort",
        "--telemetry-command",
        "telemetry.sh",
        "--max-telemetry-missing-error-rows",
        "5",
      ],
      existsSync: true,
      runCommand: (command) =>
        command === "bash"
          ? { status: 0, stdout: csv, stderr: "" }
          : { status: 0, stdout: "", stderr: "" },
    });
    // Only the single well-formed "valid,7" row is counted.
    expect(json.telemetry.failures_without_error_code_rows).toBe(1);
  });

  it("flags telemetry as not-ok when the finish error rate is non-numeric", async () => {
    const csv = [
      "### overall finish error rate",
      "finish_error_rate_pct,sample_size",
      "not-a-number,50",
      "(1 rows)",
    ].join("\n");
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "best-effort",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command) =>
        command === "bash"
          ? { status: 0, stdout: csv, stderr: "" }
          : { status: 0, stdout: "", stderr: "" },
    });
    expect(json.telemetry.warning).toBe("invalid_finish_error_rate_value");
  });

  it("flags telemetry as not-ok when finish_error_rate_pct is missing", async () => {
    const csv = [
      "### overall finish error rate",
      "different_metric,sample_size",
      "1,50",
      "(1 rows)",
    ].join("\n");
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "best-effort",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command) =>
        command === "bash"
          ? { status: 0, stdout: csv, stderr: "" }
          : { status: 0, stdout: "", stderr: "" },
    });
    expect(json.telemetry.warning).toBe("invalid_finish_error_rate_value");
  });

  it("defaults missing-error-code rows to zero when that section is absent", async () => {
    const csv = [
      "### overall finish error rate",
      "finish_error_rate_pct,sample_size",
      "1,50",
      "(1 rows)",
    ].join("\n");
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "best-effort",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command) =>
        command === "bash"
          ? { status: 0, stdout: csv, stderr: "" }
          : { status: 0, stdout: "", stderr: "" },
    });
    expect(json.telemetry.failures_without_error_code_rows).toBe(0);
    expect(json.telemetry.ok).toBe(true);
  });

  it("uses an explicit non-.sh telemetry command and counts missing-coverage rows", async () => {
    const csv = [
      "### overall finish error rate",
      "finish_error_rate_pct,sample_size",
      "2,40",
      "(1 rows)",
      "",
      "### missing error code coverage",
      "error_code,count",
      "abc,3",
      "def,4",
      "(2 rows)",
    ].join("\n");
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "best-effort",
        "--telemetry-command",
        "/usr/bin/telemetry-adapter",
        "--max-telemetry-missing-error-rows",
        "0",
      ],
      runCommand: (command) =>
        command === "/usr/bin/telemetry-adapter"
          ? { status: 0, stdout: csv, stderr: "" }
          : { status: 0, stdout: "", stderr: "" },
    });
    expect(json.telemetry.failures_without_error_code_rows).toBe(2);
    expect(json.telemetry.ok).toBe(false);
  });

  it("best-effort telemetry stays ok when the query command fails", async () => {
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "best-effort",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command) =>
        command === "bash"
          ? { status: 1, stdout: "", stderr: "  query exploded  " }
          : { status: 0, stdout: "", stderr: "" },
    });
    expect(json.telemetry.checked).toBe(true);
    expect(json.telemetry.ok).toBe(true);
    expect(json.telemetry.warning).toBe("query exploded");
  });

  it("best-effort telemetry falls back to a default warning when the command fails silently", async () => {
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "best-effort",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command) =>
        command === "bash"
          ? { status: 1, stdout: "", stderr: "" }
          : { status: 0, stdout: "", stderr: "" },
    });
    expect(json.telemetry.warning).toBe("telemetry_query_failed");
  });

  it("best-effort telemetry handles missing stderr on failed query commands", async () => {
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "best-effort",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command) =>
        command === "bash"
          ? { status: 1, stdout: "" }
          : { status: 0, stdout: "", stderr: "" },
    });
    expect(json.telemetry.warning).toBe("telemetry_query_failed");
  });

  it("auto-discovers the telemetry command from the default path when present", async () => {
    const { json, runCommand } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "best-effort"],
      existsSync: true,
      runCommand: (command, args) =>
        command === "bash" &&
        args[0] === "scripts/prod/telemetry/query-telemetry.sh"
          ? { status: 0, stdout: TELEMETRY_CSV, stderr: "" }
          : { status: 0, stdout: "", stderr: "" },
    });
    expect(json.telemetry.checked).toBe(true);
    expect(runCommand.mock.calls.some((c) => c[0] === "bash")).toBe(true);
  });

  it("reads the telemetry command from PM_TELEMETRY_QUERY_COMMAND", async () => {
    const { runCommand } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "best-effort"],
      existsSync: false,
      env: { PM_TELEMETRY_QUERY_COMMAND: "scripts/prod/telemetry/custom.sh" },
      runCommand: (command, args) =>
        command === "bash" && args[0] === "scripts/prod/telemetry/custom.sh"
          ? { status: 0, stdout: TELEMETRY_CSV, stderr: "" }
          : { status: 0, stdout: "", stderr: "" },
    });
    expect(
      runCommand.mock.calls.some(
        (c) =>
          c[0] === "bash" &&
          (c[1] as string[])[0] === "scripts/prod/telemetry/custom.sh",
      ),
    ).toBe(true);
  });

  it("best-effort telemetry with no command produces the missing-command warning (status 127)", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "best-effort"],
      existsSync: false,
    });
    expect(json.telemetry.checked).toBe(true);
    expect(String(json.telemetry.warning ?? "")).toContain(
      "telemetry_query_command_missing",
    );
  });
});

describe("scripts/release/sentry-telemetry-gate: sentry fetch fallbacks", () => {
  it("enriches sentry CLI issue rows from their latest event contracts", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    const { json, runCommand } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "required",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command, args) => {
        if (command === "sentry" && args[0] === "issue" && args[1] === "list") {
          return {
            status: 0,
            stdout: JSON.stringify([
              {
                shortId: "PM-CLI-EVENT",
                level: "error",
                isUnhandled: false,
                title: "Reworded missing item",
              },
            ]),
            stderr: "",
          };
        }
        if (
          command === "sentry" &&
          args[0] === "issue" &&
          args[1] === "events"
        ) {
          return {
            status: 0,
            stdout: JSON.stringify([
              {
                tags: [
                  { key: "handled", value: "yes" },
                  { key: "pm.error_code", value: "item_not_found" },
                  { key: "pm.exit_code", value: "3" },
                ],
              },
            ]),
            stderr: "",
          };
        }
        if (command === "bash") {
          return { status: 0, stdout: TELEMETRY_CSV, stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    expect(json.sentry.ignored_expected_handled_short_ids).toEqual([
      "PM-CLI-EVENT",
    ]);
    expect(
      runCommand.mock.calls.some(
        ([command, args]) =>
          command === "sentry" && args[0] === "issue" && args[1] === "events",
      ),
    ).toBe(true);
    const sentryCalls = runCommand.mock.calls.filter(
      ([command]) => command === "sentry",
    );
    expect(sentryCalls).toHaveLength(3);
    expect(sentryCalls[0]?.[2]).toMatchObject({ timeout: 120_000 });
    expect(sentryCalls[1]?.[2]).toMatchObject({ timeout: 120_000 });
    // The environment listing is a second, unenriched issue list.
    expect(sentryCalls[2]?.[1]).toEqual(expect.arrayContaining(["issue", "list", "is:unresolved level:[fatal,error] !environment:test !pm.source_context:test"]));
    expect(sentryCalls[2]?.[2]).toMatchObject({ timeout: 120_000 });
  });

  it("leaves CLI issue rows blocking after the shared enrichment budget expires", async () => {
    vi.spyOn(Date, "now")
      .mockReturnValueOnce(1_000)
      .mockReturnValue(121_001);
    const { json, runCommand } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "required",
        "--telemetry-command",
        "telemetry.sh",
        "--max-high",
        "2",
      ],
      existsSync: true,
      runCommand: (command, args) => {
        if (command === "sentry" && args[1] === "list") {
          return {
            status: 0,
            stdout: JSON.stringify([
              { shortId: "PM-CLI-BUDGET-1", level: "error" },
              { shortId: "PM-CLI-BUDGET-2", level: "error" },
            ]),
            stderr: "",
          };
        }
        if (command === "bash") {
          return { status: 0, stdout: TELEMETRY_CSV, stderr: "" };
        }
        return { status: 0, stdout: "[]", stderr: "" };
      },
    });

    expect(json.sentry.blocking_short_ids).toEqual([
      "PM-CLI-BUDGET-1",
      "PM-CLI-BUDGET-2",
    ]);
    expect(
      runCommand.mock.calls.some(
        ([command, args]) => command === "sentry" && args[1] === "events",
      ),
    ).toBe(false);
  });

  it("fails safe across skipped, failed, empty, and malformed CLI event enrichment", async () => {
    const { json, runCommand } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "required",
        "--telemetry-command",
        "telemetry.sh",
        "--sentry-window-days",
        "0",
        "--max-high",
        "4",
      ],
      existsSync: true,
      runCommand: (command, args) => {
        if (command === "sentry" && args[0] === "issue" && args[1] === "list") {
          return {
            status: 0,
            stdout: JSON.stringify([
              {
                shortId: "PM-CLI-COMPLETE",
                level: "error",
                tags: [
                  { key: "pm.error_code", value: "item_not_found" },
                  { key: "pm.exit_code", value: "3" },
                ],
              },
              { shortId: 7, level: "error", isUnhandled: false },
              { shortId: "PM-CLI-FAILED", level: "error", isUnhandled: false },
              { shortId: "PM-CLI-EMPTY", level: "error", isUnhandled: false },
              {
                shortId: "PM-CLI-MALFORMED",
                level: "error",
                isUnhandled: false,
              },
            ]),
            stderr: "",
          };
        }
        if (
          command === "sentry" &&
          args[0] === "issue" &&
          args[1] === "events"
        ) {
          const shortId = String(args[2] ?? "");
          if (shortId.endsWith("PM-CLI-FAILED")) {
            return { status: 1, stdout: "", stderr: "event unavailable" };
          }
          if (shortId.endsWith("PM-CLI-EMPTY")) {
            return { status: 0, stdout: " ", stderr: "" };
          }
          return { status: 0, stdout: "not-json", stderr: "" };
        }
        if (command === "bash") {
          return { status: 0, stdout: TELEMETRY_CSV, stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    expect(json.sentry.ignored_expected_handled_short_ids).toEqual([
      "PM-CLI-COMPLETE",
    ]);
    expect(json.sentry.high).toBe(4);
    expect(
      runCommand.mock.calls.some(
        ([command, args]) => command === "sentry" && args.includes("90d"),
      ),
    ).toBe(true);
  });

  it("required mode falls back to the sentry CLI when no token is present", async () => {
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "required",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command, args) => {
        if (command === "sentry" && args[0] === "issue") {
          return {
            status: 0,
            stdout: JSON.stringify([
              {
                shortId: "PM-50",
                level: "info",
                logger: "node",
                metadata: { value: "ok" },
              },
            ]),
            stderr: "",
          };
        }
        if (command === "bash") {
          return { status: 0, stdout: TELEMETRY_CSV, stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    expect(json.sentry.token_source).toBe("sentry_cli");
    expect(json.sentry.checked).toBe(true);
  });

  it("sentry CLI fallback surfaces a query failure reason", async () => {
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "required",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command, args) => {
        if (command === "sentry" && args[0] === "issue") {
          return { status: 2, stdout: "", stderr: "cli auth failed" };
        }
        if (command === "bash") {
          return { status: 0, stdout: TELEMETRY_CSV, stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    expect(json.sentry.checked).toBe(false);
    expect(String(json.sentry.warning ?? "")).toContain(
      "sentry_cli_query_failed:cli auth failed",
    );
    expect(json.sentry.access_ok).toBe(false);
  });

  it("sentry CLI fallback uses the prior failure reason when stderr is empty", async () => {
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "required",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command, args) => {
        if (command === "sentry" && args[0] === "issue") {
          return { status: 2, stdout: "", stderr: "" };
        }
        if (command === "bash") {
          return { status: 0, stdout: TELEMETRY_CSV, stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    expect(json.sentry.warning).toBe("missing_sentry_auth_token");
  });

  it("sentry CLI fallback surfaces a JSON parse failure", async () => {
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "required",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command, args) => {
        if (command === "sentry" && args[0] === "issue") {
          return { status: 0, stdout: "not-json{", stderr: "" };
        }
        if (command === "bash") {
          return { status: 0, stdout: TELEMETRY_CSV, stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    expect(String(json.sentry.warning ?? "")).toContain(
      "sentry_cli_json_parse_failed",
    );
  });

  it("sentry CLI fallback stringifies non-Error JSON parse failures", async () => {
    const realParse = JSON.parse;
    vi.spyOn(JSON, "parse").mockImplementation(((
      ...parseArgs: Parameters<typeof JSON.parse>
    ) => {
      const [payload] = parseArgs;
      if (typeof payload === "string" && payload.includes('"PM-98"')) {
        throw "raw cli parse failure";
      }
      return realParse(...parseArgs);
    }) as typeof JSON.parse);
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "required",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command, args) => {
        if (command === "sentry" && args[0] === "issue") {
          return {
            status: 0,
            stdout: JSON.stringify([{ shortId: "PM-98", level: "info" }]),
            stderr: "",
          };
        }
        if (command === "bash") {
          return { status: 0, stdout: TELEMETRY_CSV, stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    expect(String(json.sentry.warning ?? "")).toContain(
      "sentry_cli_json_parse_failed:raw cli parse failure",
    );
  });

  it("sentry CLI fallback treats empty stdout as an empty issue list", async () => {
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "required",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      runCommand: (command, args) => {
        if (command === "sentry" && args[0] === "issue") {
          return { status: 0, stdout: "   ", stderr: "" };
        }
        if (command === "bash") {
          return { status: 0, stdout: TELEMETRY_CSV, stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    expect(json.sentry.checked).toBe(true);
    expect(json.sentry.total).toBe(0);
  });

  it("best-effort mode without a token does not fall back to the CLI", async () => {
    const { json, runCommand } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
    });
    expect(json.sentry.checked).toBe(false);
    expect(json.sentry.warning).toBe("missing_sentry_auth_token");
    expect(runCommand.mock.calls.some((c) => c[0] === "sentry")).toBe(false);
  });

  it("token fetch returns a non-ok HTTP status and reports sentry_api_<status>", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: vi.fn(async () => ({
        ok: false,
        status: 503,
        text: async () => "",
      })) as unknown as typeof fetch,
    });
    expect(String(json.sentry.warning ?? "")).toContain("sentry_api_503");
    expect(json.sentry.access_ok).toBe(false);
  });

  it("token fetch that throws reports sentry_query_error", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: vi.fn(async () => {
        throw new Error("network boom");
      }) as unknown as typeof fetch,
    });
    expect(String(json.sentry.warning ?? "")).toContain(
      "sentry_query_error:network boom",
    );
  });

  it("token fetch stringifies non-Error failures", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: vi.fn(async () => {
        throw "raw fetch boom";
      }) as unknown as typeof fetch,
    });
    expect(String(json.sentry.warning ?? "")).toContain(
      "sentry_query_error:raw fetch boom",
    );
  });

  it("token fetch parses an empty body as an empty issue list", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => "   ",
      })) as unknown as typeof fetch,
    });
    expect(json.sentry.total).toBe(0);
    expect(json.sentry.checked).toBe(true);
  });

  it("token fetch parses a wrapped {data:[...]} payload", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ data: [{ shortId: "PM-77", level: "warning" }] }),
      })) as unknown as typeof fetch,
    });
    expect(json.sentry.total).toBe(1);
  });

  it("handles parser-overridden function-shaped issue entries", async () => {
    const realParse = JSON.parse;
    const functionIssue = Object.assign(function syntheticIssue() {}, {
      logger: "console",
      title: "non-pattern console issue",
    });
    vi.spyOn(JSON, "parse").mockImplementation(((
      ...parseArgs: Parameters<typeof JSON.parse>
    ) => {
      const [payload] = parseArgs;
      if (payload === "FUNCTION_ISSUE_PAYLOAD") {
        return [functionIssue];
      }
      return realParse(...parseArgs);
    }) as typeof JSON.parse);
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => "FUNCTION_ISSUE_PAYLOAD",
      })) as unknown as typeof fetch,
    });
    expect(json.sentry.checked).toBe(true);
    expect(json.sentry.total).toBe(1);
  });

  it("treats a token-fetch payload that is neither an array nor {data} as an empty issue list", async () => {
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ unexpected: "shape" }),
      })) as unknown as typeof fetch,
    });
    expect(json.sentry.total).toBe(0);
    expect(json.sentry.checked).toBe(true);
  });

  it("required mode with a token falls back to the sentry CLI after every token fetch fails", async () => {
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "required",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      env: { SENTRY_AUTH_TOKEN: "token-test" },
      fetchImpl: vi.fn(async () => ({
        ok: false,
        status: 500,
        text: async () => "",
      })) as unknown as typeof fetch,
      runCommand: (command, args) => {
        if (command === "sentry" && args[0] === "issue") {
          return {
            status: 0,
            stdout: JSON.stringify([
              {
                shortId: "PM-90",
                level: "info",
                logger: "node",
                metadata: { value: "ok" },
              },
            ]),
            stderr: "",
          };
        }
        if (command === "bash") {
          return { status: 0, stdout: TELEMETRY_CSV, stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    expect(json.sentry.token_source).toBe("sentry_cli");
    expect(json.sentry.checked).toBe(true);
  });

  it("best-effort mode falls back to the sentry CLI when a configured token is rejected", async () => {
    const { json } = await runSentryGate({
      argv: [
        "--json",
        "--telemetry-mode",
        "best-effort",
        "--telemetry-command",
        "telemetry.sh",
      ],
      existsSync: true,
      env: { SENTRY_AUTH_TOKEN: "stale-token" },
      fetchImpl: vi.fn(async () => ({
        ok: false,
        status: 403,
        text: async () => "",
      })) as unknown as typeof fetch,
      runCommand: (command, args) => {
        if (command === "sentry" && args[0] === "issue") {
          return {
            status: 0,
            stdout: JSON.stringify([
              {
                shortId: "PM-91",
                level: "info",
                logger: "node",
                metadata: { value: "ok" },
              },
            ]),
            stderr: "",
          };
        }
        if (command === "bash") {
          return { status: 0, stdout: TELEMETRY_CSV, stderr: "" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    expect(json.sentry.token_source).toBe("sentry_cli");
    expect(json.sentry.checked).toBe(true);
    expect(json.sentry.access_ok).toBe(true);
    expect(json.ok).toBe(true);
  });

  it("honors a custom SENTRY_URL when building the issues URL and dedupes tokens", async () => {
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => "[]",
    }));
    const { json } = await runSentryGate({
      argv: ["--json", "--telemetry-mode", "off"],
      env: {
        SENTRY_URL: "https://sentry.example.test",
        SENTRY_AUTH_TOKEN: "dup-token",
        SENTRY_PERSONAL_ADMIN_TOKEN: "dup-token",
      },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(json.sentry.checked).toBe(true);
    const calledUrl = String(fetchSpy.mock.calls[0]?.[0] ?? "");
    expect(calledUrl).toContain("https://sentry.example.test");
    // duplicate token values collapse to a single fetch attempt
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
