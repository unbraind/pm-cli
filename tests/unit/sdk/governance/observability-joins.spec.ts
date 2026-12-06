import { describe, expect, it } from "vitest";

import type { AssuranceItemRecord } from "../../../../src/sdk/governance/assurance.js";
import {
  classifyObservabilityIssueClaims,
  evaluateObservabilityJoinEvidence,
  findObservabilityIssueIds,
  isObservabilityIssueId,
  OBSERVABILITY_ISSUES_FIELD,
  ObservabilityJoinPolicyParseError,
  parseObservabilityJoinPolicy,
  planObservabilityDispositions,
  readObservabilityIssueJoins,
  recordObservabilityDisposition,
  type ObservabilityDisposition,
  type ObservabilityJoinPolicy,
} from "../../../../src/sdk/governance/observability-joins.js";

const EPOCH = "2026-12-05T00:00:00.000Z";
const BEFORE = "2026-11-30T00:00:00.000Z";
const AFTER = "2026-12-06T00:00:00.000Z";
const TERMINAL = ["closed", "canceled"];
const SENTRY = { id: "sentry", issue_id_prefix: "PM-CLI-" };

const policy = (
  overrides: Partial<ObservabilityJoinPolicy> = {},
): ObservabilityJoinPolicy => ({
  version: 1,
  evidence_epoch: EPOCH,
  systems: [SENTRY],
  ...overrides,
});

const disposition = (
  overrides: Partial<ObservabilityDisposition> = {},
): ObservabilityDisposition => ({
  status: "resolved",
  resolution: "in_next_release",
  recorded_at: AFTER,
  ...overrides,
});

const item = (
  overrides: Partial<AssuranceItemRecord> & { id: string },
): AssuranceItemRecord => ({
  status: "open",
  type: "Issue",
  title: "A defect",
  created_at: AFTER,
  ...overrides,
});

describe("readObservabilityIssueJoins", () => {
  it("reads an absent field as no joins and no errors", () => {
    expect(readObservabilityIssueJoins(undefined)).toEqual({
      joins: [],
      errors: [],
    });
    expect(readObservabilityIssueJoins(null)).toEqual({ joins: [], errors: [] });
  });

  it("refuses a field that is not an array", () => {
    expect(readObservabilityIssueJoins({ system: "sentry" })).toEqual({
      joins: [],
      errors: ["observability_issues must be an array"],
    });
  });

  it("keeps well-formed joins and copies only declared members", () => {
    const stored = [
      { system: "sentry", id: "PM-CLI-42" },
      { system: "sentry", id: "PM-CLI-43", disposition: disposition() },
    ];
    const read = readObservabilityIssueJoins(stored);
    expect(read).toEqual({ joins: stored, errors: [] });
    expect(read.joins[1]?.disposition).not.toBe(stored[1]?.disposition);
  });

  it("reports and drops every malformed entry", () => {
    const read = readObservabilityIssueJoins([
      "PM-CLI-42",
      { system: "sentry", id: "PM-CLI-42", owner: "pm-a" },
      { system: " sentry", id: "PM-CLI-42" },
      { system: "sentry", id: "" },
      { system: "sentry", id: "PM-CLI-1", disposition: "resolved" },
      { system: "sentry", id: "PM-CLI-2", disposition: { ...disposition(), by: "me" } },
      { system: "sentry", id: "PM-CLI-3", disposition: { ...disposition(), status: "ignored" } },
      { system: "sentry", id: "PM-CLI-4", disposition: { ...disposition(), resolution: "waived" } },
      { system: "sentry", id: "PM-CLI-5", disposition: { ...disposition(), recorded_at: "2026-12-06" } },
      { system: "sentry", id: "PM-CLI-6", disposition: { ...disposition(), recorded_at: "2026-13-40T00:00:00Z" } },
      { system: "sentry", id: "PM-CLI-7", disposition: { ...disposition(), recorded_at: 5 } },
      { system: "sentry", id: "PM-CLI-8" },
      { system: "sentry", id: "PM-CLI-8" },
    ]);
    expect(read.joins).toEqual([{ system: "sentry", id: "PM-CLI-8" }]);
    expect(read.errors).toEqual([
      "observability_issues[0] must be an object",
      "observability_issues[1].owner is not a declared member",
      "observability_issues[2].system must be a non-empty trimmed string",
      "observability_issues[3].id must be a non-empty trimmed string",
      "observability_issues[4].disposition must be an object",
      "observability_issues[5].disposition.by is not a declared member",
      "observability_issues[6].disposition.status must be resolved",
      "observability_issues[7].disposition.resolution must be one of in_next_release|already_resolved",
      "observability_issues[8].disposition.recorded_at must be an RFC 3339 time",
      "observability_issues[9].disposition.recorded_at must be an RFC 3339 time",
      "observability_issues[10].disposition.recorded_at must be an RFC 3339 time",
      "observability_issues[12] repeats sentry issue PM-CLI-8",
    ]);
  });

  it("keeps the same id under two systems apart", () => {
    const read = readObservabilityIssueJoins([
      { system: "sentry", id: "X-1" },
      { system: "other", id: "X-1" },
    ]);
    expect(read.errors).toEqual([]);
    expect(read.joins).toHaveLength(2);
  });
});

describe("parseObservabilityJoinPolicy", () => {
  it("returns a validated copy", () => {
    const source = policy();
    const parsed = parseObservabilityJoinPolicy(source);
    expect(parsed).toEqual(source);
    expect(parsed.systems[0]).not.toBe(source.systems[0]);
  });

  it.each([
    [null, "observability join policy must be an object"],
    [[], "observability join policy must be an object"],
    [{ ...policy(), version: 2 }, "observability join policy version must be 1"],
    [
      { ...policy(), evidence_epoch: "yesterday" },
      "observability join policy evidence_epoch must be an RFC 3339 time",
    ],
    [
      { ...policy(), systems: [] },
      "observability join policy systems must be a non-empty array",
    ],
    [
      { ...policy(), systems: "sentry" },
      "observability join policy systems must be a non-empty array",
    ],
    [
      { ...policy(), systems: ["sentry"] },
      "observability join policy systems[0] must be an object",
    ],
    [
      { ...policy(), systems: [{ ...SENTRY, id: "" }] },
      "observability join policy systems[0].id must be a non-empty trimmed string",
    ],
    [
      { ...policy(), systems: [SENTRY, SENTRY] },
      "observability join policy systems[1].id repeats system sentry",
    ],
    [
      { ...policy(), systems: [{ id: "sentry", issue_id_prefix: " PM-" }] },
      "observability join policy systems[0].issue_id_prefix must be a non-empty trimmed string",
    ],
  ])("refuses a malformed policy %#", (value, message) => {
    let thrown: unknown;
    try {
      parseObservabilityJoinPolicy(value);
    } catch (error: unknown) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ObservabilityJoinPolicyParseError);
    expect(thrown).toBeInstanceOf(TypeError);
    expect((thrown as ObservabilityJoinPolicyParseError).message).toBe(message);
    expect((thrown as ObservabilityJoinPolicyParseError).code).toBe(
      "observability_join_policy_invalid",
    );
  });
});

describe("issue id reading", () => {
  it("accepts the prefix followed only by upper-case letters and digits", () => {
    expect(isObservabilityIssueId(SENTRY, "PM-CLI-42")).toBe(true);
    expect(isObservabilityIssueId(SENTRY, "PM-CLI-2W")).toBe(true);
    expect(isObservabilityIssueId(SENTRY, "PM-CLI-")).toBe(false);
    expect(isObservabilityIssueId(SENTRY, "PM-CLI-4a")).toBe(false);
    expect(isObservabilityIssueId(SENTRY, "PM-CLI-4 2")).toBe(false);
    expect(isObservabilityIssueId(SENTRY, "OTHER-42")).toBe(false);
  });

  it("finds each named id once, at word boundaries only", () => {
    expect(
      findObservabilityIssueIds(
        SENTRY,
        "PM-CLI-42: fault; see PM-CLI-2W, (PM-CLI-42) and PM-CLI-9",
      ),
    ).toEqual(["PM-CLI-42", "PM-CLI-2W", "PM-CLI-9"]);
    expect(findObservabilityIssueIds(SENTRY, "no issue here")).toEqual([]);
    expect(findObservabilityIssueIds(SENTRY, "XPM-CLI-42")).toEqual([]);
    expect(findObservabilityIssueIds(SENTRY, "_PM-CLI-42")).toEqual([]);
    expect(findObservabilityIssueIds(SENTRY, "PM-CLI-42x")).toEqual([]);
    expect(findObservabilityIssueIds(SENTRY, "PM-CLI-42_x")).toEqual([]);
    expect(findObservabilityIssueIds(SENTRY, "PM-CLI- is a prefix")).toEqual([]);
    // A prefix that overlaps itself starts again inside the id just read.
    expect(
      findObservabilityIssueIds({ ...SENTRY, issue_id_prefix: "PM-PM-" }, "PM-PM-PM-7"),
    ).toEqual(["PM-PM-PM", "PM-PM-7"]);
    // A hyphen ends a word, so both readings of an overlapping spelling count.
    expect(findObservabilityIssueIds(SENTRY, "PM-CLI-PM-CLI-7")).toEqual([
      "PM-CLI-PM",
      "PM-CLI-7",
    ]);
  });
});

describe("classifyObservabilityIssueClaims", () => {
  const items = [
    item({
      id: "pm-open",
      [OBSERVABILITY_ISSUES_FIELD]: [{ system: "sentry", id: "PM-CLI-1" }],
    }),
    item({
      id: "pm-zclosed",
      status: "closed",
      [OBSERVABILITY_ISSUES_FIELD]: [
        { system: "sentry", id: "PM-CLI-1", disposition: disposition() },
        { system: "sentry", id: "PM-CLI-2", disposition: disposition() },
      ],
    }),
    item({
      id: "pm-aclosed",
      status: "canceled",
      [OBSERVABILITY_ISSUES_FIELD]: [{ system: "sentry", id: "PM-CLI-2" }],
    }),
    item({
      id: "pm-other-system",
      [OBSERVABILITY_ISSUES_FIELD]: [{ system: "other", id: "PM-CLI-3" }],
    }),
    item({
      id: "pm-damaged",
      [OBSERVABILITY_ISSUES_FIELD]: [{ system: "sentry", id: "PM-CLI-3", x: 1 }],
    }),
    item({ id: "pm-plain" }),
  ];

  it("names who answers for each issue, once per issue", () => {
    expect(
      classifyObservabilityIssueClaims(items, TERMINAL, "sentry", [
        "PM-CLI-1",
        "PM-CLI-2",
        "PM-CLI-3",
        "PM-CLI-1",
      ]),
    ).toEqual([
      {
        issue_id: "PM-CLI-1",
        claim: "owned_open",
        items: [
          { item_id: "pm-open", status: "open", terminal: false, dispositioned: false },
          { item_id: "pm-zclosed", status: "closed", terminal: true, dispositioned: true },
        ],
      },
      {
        issue_id: "PM-CLI-2",
        claim: "claimed_fixed",
        items: [
          { item_id: "pm-aclosed", status: "canceled", terminal: true, dispositioned: false },
          { item_id: "pm-zclosed", status: "closed", terminal: true, dispositioned: true },
        ],
      },
      { issue_id: "PM-CLI-3", claim: "unjoined", items: [] },
    ]);
  });

  it("never reads a damaged field or another system as a claim", () => {
    expect(
      classifyObservabilityIssueClaims(items, TERMINAL, "other", ["PM-CLI-3"]),
    ).toEqual([
      {
        issue_id: "PM-CLI-3",
        claim: "owned_open",
        items: [
          { item_id: "pm-other-system", status: "open", terminal: false, dispositioned: false },
        ],
      },
    ]);
    expect(classifyObservabilityIssueClaims(items, TERMINAL, "sentry", [])).toEqual(
      [],
    );
  });
});

describe("planObservabilityDispositions", () => {
  it("lists undispositioned joins of terminal items in item then stored order", () => {
    const items = [
      item({
        id: "pm-b",
        status: "closed",
        [OBSERVABILITY_ISSUES_FIELD]: [
          { system: "sentry", id: "PM-CLI-2" },
          { system: "sentry", id: "PM-CLI-1", disposition: disposition() },
          { system: "other", id: "X-9" },
        ],
      }),
      item({
        id: "pm-a",
        status: "canceled",
        [OBSERVABILITY_ISSUES_FIELD]: [{ system: "sentry", id: "PM-CLI-3" }],
      }),
      item({
        id: "pm-open",
        [OBSERVABILITY_ISSUES_FIELD]: [{ system: "sentry", id: "PM-CLI-4" }],
      }),
      item({
        id: "pm-damaged",
        status: "closed",
        [OBSERVABILITY_ISSUES_FIELD]: [
          { system: "sentry", id: "PM-CLI-5" },
          { system: "sentry" },
        ],
      }),
      item({ id: "pm-plain", status: "closed" }),
    ];
    const before = JSON.stringify(items);
    expect(planObservabilityDispositions(items, TERMINAL)).toEqual([
      { item_id: "pm-a", system: "sentry", issue_id: "PM-CLI-3" },
      { item_id: "pm-b", system: "sentry", issue_id: "PM-CLI-2" },
      { item_id: "pm-b", system: "other", issue_id: "X-9" },
    ]);
    expect(JSON.stringify(items)).toBe(before);
  });
});

describe("recordObservabilityDisposition", () => {
  const stored = [
    { system: "sentry", id: "PM-CLI-1" },
    { system: "sentry", id: "PM-CLI-2", disposition: disposition() },
  ];

  it("records the disposition on the named join and leaves the rest", () => {
    const given = disposition({ resolution: "already_resolved" });
    const next = recordObservabilityDisposition(stored, "sentry", "PM-CLI-1", given);
    expect(next).toEqual([
      { system: "sentry", id: "PM-CLI-1", disposition: given },
      stored[1],
    ]);
    expect(next[0]?.disposition).not.toBe(given);
    expect(stored[0]).toEqual({ system: "sentry", id: "PM-CLI-1" });
  });

  it("refuses a damaged field, an invalid disposition, a missing join and an overwrite", () => {
    expect(() =>
      recordObservabilityDisposition("PM-CLI-1", "sentry", "PM-CLI-1", disposition()),
    ).toThrow(new TypeError("observability_issues must be an array"));
    expect(() =>
      recordObservabilityDisposition(
        stored,
        "sentry",
        "PM-CLI-1",
        { ...disposition(), recorded_at: "soon" },
      ),
    ).toThrow(
      new TypeError(
        "observability_issues.disposition.recorded_at must be an RFC 3339 time",
      ),
    );
    expect(() =>
      recordObservabilityDisposition(stored, "sentry", "PM-CLI-9", disposition()),
    ).toThrow(
      new TypeError("observability_issues does not join sentry issue PM-CLI-9"),
    );
    expect(() =>
      recordObservabilityDisposition(stored, "other", "PM-CLI-1", disposition()),
    ).toThrow(
      new TypeError("observability_issues does not join other issue PM-CLI-1"),
    );
    expect(() =>
      recordObservabilityDisposition(stored, "sentry", "PM-CLI-2", disposition()),
    ).toThrow(
      new TypeError(
        "observability_issues already records a disposition for sentry issue PM-CLI-2",
      ),
    );
  });
});

describe("evaluateObservabilityJoinEvidence", () => {
  it("passes a population whose joins are declared, well formed and dispositioned", () => {
    const report = evaluateObservabilityJoinEvidence(
      [
        item({
          id: "pm-fixed",
          status: "closed",
          title: "Sentry PM-CLI-42: import fault",
          closed_at: AFTER,
          [OBSERVABILITY_ISSUES_FIELD]: [
            { system: "sentry", id: "PM-CLI-42", disposition: disposition() },
          ],
        }),
        item({
          id: "pm-working",
          title: "PM-CLI-43 keeps firing",
          [OBSERVABILITY_ISSUES_FIELD]: [{ system: "sentry", id: "PM-CLI-43" }],
        }),
        item({ id: "pm-plain", title: "No observability issue" }),
      ],
      policy(),
      TERMINAL,
    );
    expect(report).toEqual({
      ok: true,
      joined_item_count: 2,
      join_count: 2,
      dispositioned_join_count: 1,
      pending_disposition_count: 0,
      findings: [],
    });
  });

  it("fails a terminal item that joins an issue without a disposition (negative control)", () => {
    const report = evaluateObservabilityJoinEvidence(
      [
        item({
          id: "pm-fixed",
          status: "closed",
          closed_at: AFTER,
          [OBSERVABILITY_ISSUES_FIELD]: [
            { system: "sentry", id: "PM-CLI-42" },
            { system: "sentry", id: "PM-CLI-43", disposition: disposition() },
          ],
        }),
      ],
      policy(),
      TERMINAL,
    );
    expect(report.ok).toBe(false);
    expect(report.pending_disposition_count).toBe(1);
    expect(report.findings).toEqual([
      {
        item_id: "pm-fixed",
        kind: "missing_disposition",
        detail:
          "pm-fixed is closed and joins sentry issue PM-CLI-42 without a recorded disposition.",
      },
    ]);
  });

  it("reports damaged joins, undeclared systems and ids of the wrong shape", () => {
    const report = evaluateObservabilityJoinEvidence(
      [
        item({
          id: "pm-b",
          status: "closed",
          closed_at: AFTER,
          [OBSERVABILITY_ISSUES_FIELD]: [
            { system: "datadog", id: "DD-1" },
            { system: "sentry", id: "pm-cli-42" },
          ],
        }),
        item({
          id: "pm-a",
          [OBSERVABILITY_ISSUES_FIELD]: [{ system: "sentry" }, 7],
        }),
      ],
      policy(),
      TERMINAL,
    );
    expect(report).toEqual({
      ok: false,
      joined_item_count: 1,
      join_count: 2,
      dispositioned_join_count: 0,
      pending_disposition_count: 0,
      findings: [
        {
          item_id: "pm-a",
          kind: "invalid_join",
          detail: "pm-a observability_issues[0].id must be a non-empty trimmed string.",
        },
        {
          item_id: "pm-a",
          kind: "invalid_join",
          detail: "pm-a observability_issues[1] must be an object.",
        },
        {
          item_id: "pm-b",
          kind: "invalid_issue_id",
          detail:
            "pm-b joins sentry issue pm-cli-42, which is not PM-CLI- followed by upper-case letters and digits.",
        },
        {
          item_id: "pm-b",
          kind: "unknown_system",
          detail:
            "pm-b joins issue DD-1 of undeclared observability system datadog.",
        },
      ],
    });
  });

  it("requires a governed item to join each issue its title names", () => {
    const named = "Sentry PM-CLI-42 and PM-CLI-43 block the cut";
    const report = evaluateObservabilityJoinEvidence(
      [
        item({ id: "pm-new-open", title: named }),
        item({
          id: "pm-partly",
          title: named,
          [OBSERVABILITY_ISSUES_FIELD]: [{ system: "sentry", id: "PM-CLI-43" }],
        }),
        item({ id: "pm-old-open", title: named, created_at: BEFORE }),
        item({
          id: "pm-old-closed",
          status: "closed",
          title: named,
          created_at: BEFORE,
          closed_at: BEFORE,
        }),
        item({
          id: "pm-old-untimed",
          status: "closed",
          title: named,
          created_at: BEFORE,
        }),
        item({
          id: "pm-closed-now",
          status: "closed",
          title: "PM-CLI-44 fixed",
          created_at: BEFORE,
          closed_at: "not a time",
          completed_at: AFTER,
        }),
        item({
          id: "pm-closed-by-closed-at",
          status: "canceled",
          title: "PM-CLI-45 dropped",
          created_at: BEFORE,
          closed_at: AFTER,
        }),
        item({
          id: "pm-untimed",
          title: "PM-CLI-46 has no readable time",
          created_at: undefined,
        }),
        item({ id: "pm-untitled", title: undefined }),
      ],
      policy({
        systems: [SENTRY, { id: "other", issue_id_prefix: "OPS-" }],
      }),
      TERMINAL,
    );
    expect(report.findings.map((finding) => [finding.item_id, finding.kind, finding.detail])).toEqual([
      [
        "pm-closed-by-closed-at",
        "missing_join",
        "pm-closed-by-closed-at names sentry issue PM-CLI-45 in its title without joining it in observability_issues.",
      ],
      [
        "pm-closed-now",
        "missing_join",
        "pm-closed-now names sentry issue PM-CLI-44 in its title without joining it in observability_issues.",
      ],
      [
        "pm-new-open",
        "missing_join",
        "pm-new-open names sentry issue PM-CLI-42 in its title without joining it in observability_issues.",
      ],
      [
        "pm-new-open",
        "missing_join",
        "pm-new-open names sentry issue PM-CLI-43 in its title without joining it in observability_issues.",
      ],
      [
        "pm-partly",
        "missing_join",
        "pm-partly names sentry issue PM-CLI-42 in its title without joining it in observability_issues.",
      ],
      [
        "pm-untimed",
        "missing_join",
        "pm-untimed names sentry issue PM-CLI-46 in its title without joining it in observability_issues.",
      ],
    ]);
    expect(report.ok).toBe(false);
  });

  it("refuses an invalid policy before judging anything", () => {
    expect(() =>
      evaluateObservabilityJoinEvidence([], { ...policy(), version: 2 as 1 }, TERMINAL),
    ).toThrow(ObservabilityJoinPolicyParseError);
  });
});

describe("canceled items (pm-23lmm5)", () => {
  const CANCELED = ["canceled"];
  const dropped = item({
    id: "pm-dropped",
    status: "canceled",
    title: "PM-CLI-7 import fault",
    [OBSERVABILITY_ISSUES_FIELD]: [{ system: "sentry", id: "PM-CLI-7" }],
  });

  it("claim no fix: an issue only dropped work joins is nobody's", () => {
    expect(
      classifyObservabilityIssueClaims([dropped], TERMINAL, "sentry", ["PM-CLI-7"], CANCELED),
    ).toEqual([{ issue_id: "PM-CLI-7", claim: "unjoined", items: [] }]);
    // Without the canceled statuses a terminal item reads as a claimant, as before.
    expect(
      classifyObservabilityIssueClaims([dropped], TERMINAL, "sentry", ["PM-CLI-7"])[0]?.claim,
    ).toBe("claimed_fixed");
  });

  it("are never planned for a disposition", () => {
    const done = item({
      id: "pm-done",
      status: "closed",
      [OBSERVABILITY_ISSUES_FIELD]: [{ system: "sentry", id: "PM-CLI-8" }],
    });
    expect(planObservabilityDispositions([dropped, done], TERMINAL, CANCELED)).toEqual([
      { item_id: "pm-done", system: "sentry", issue_id: "PM-CLI-8" },
    ]);
  });

  it("must give the join up, and are not asked to join what their title names", () => {
    const report = evaluateObservabilityJoinEvidence(
      [
        dropped,
        // Names an issue in its title and joins nothing: dropped work must not hold the join.
        item({ id: "pm-dropped-unjoined", status: "canceled", title: "PM-CLI-9 keeps firing" }),
        // A disposition recorded before the item was canceled stays a valid record.
        item({
          id: "pm-dropped-recorded",
          status: "canceled",
          [OBSERVABILITY_ISSUES_FIELD]: [
            { system: "sentry", id: "PM-CLI-10", disposition: disposition() },
          ],
        }),
      ],
      policy(),
      TERMINAL,
      CANCELED,
    );
    expect(report.findings).toEqual([
      {
        item_id: "pm-dropped",
        kind: "canceled_join",
        detail:
          "pm-dropped is canceled and still joins sentry issue PM-CLI-7. Dropped work answers for no issue: remove the join or move it to the item that owns the issue.",
      },
    ]);
    expect(report.pending_disposition_count).toBe(0);
    expect(report.join_count).toBe(2);
  });
});

describe("review fixes (pm-23lmm5)", () => {
  it("names the items still being worked before the completed ones", () => {
    const rows = classifyObservabilityIssueClaims(
      [
        item({
          id: "pm-a-closed",
          status: "closed",
          [OBSERVABILITY_ISSUES_FIELD]: [
            { system: "sentry", id: "PM-CLI-1", disposition: disposition() },
          ],
        }),
        item({
          id: "pm-z-open",
          [OBSERVABILITY_ISSUES_FIELD]: [{ system: "sentry", id: "PM-CLI-1" }],
        }),
        item({
          id: "pm-b-open",
          [OBSERVABILITY_ISSUES_FIELD]: [{ system: "sentry", id: "PM-CLI-1" }],
        }),
      ],
      TERMINAL,
      "sentry",
      ["PM-CLI-1"],
    );
    expect(rows[0]?.claim).toBe("owned_open");
    expect(rows[0]?.items.map((row) => row.item_id)).toEqual([
      "pm-b-open",
      "pm-z-open",
      "pm-a-closed",
    ]);
  });

  it("reads a system without a prefix as naming no ids, and returns", () => {
    const unprefixed = { id: "sentry", issue_id_prefix: "" };
    expect(findObservabilityIssueIds(unprefixed, "Fix crash PM-CLI-1")).toEqual([]);
    expect(isObservabilityIssueId(unprefixed, "ABC")).toBe(false);
  });

  it("reads a disposition time as the field validator reads a date-time", () => {
    const joined = (recordedAt: string) =>
      readObservabilityIssueJoins([
        {
          system: "sentry",
          id: "PM-CLI-1",
          disposition: disposition({ recorded_at: recordedAt }),
        },
      ]);
    // The field validator accepts lower-case separators, so the join reader does too.
    expect(joined("2026-12-05t00:00:00z").errors).toEqual([]);
    // A day the calendar does not hold is refused, although Date.parse rolls it over.
    expect(Number.isFinite(Date.parse("2026-02-31T00:00:00Z"))).toBe(true);
    expect(joined("2026-02-31T00:00:00Z").errors).toEqual([
      "observability_issues[0].disposition.recorded_at must be an RFC 3339 time",
    ]);
    expect(() =>
      parseObservabilityJoinPolicy(policy({ evidence_epoch: "2026-02-31T00:00:00Z" })),
    ).toThrow("observability join policy evidence_epoch must be an RFC 3339 time");
  });
});

describe("second review fixes (pm-23lmm5)", () => {
  it("reads no claim from an item whose field reports any error, although the reader keeps its sound entries", () => {
    const twice = [
      { system: "sentry", id: "PM-CLI-1", disposition: disposition() },
      { system: "sentry", id: "PM-CLI-1" },
      { system: "sentry", id: "PM-CLI-2" },
    ];
    const read = readObservabilityIssueJoins(twice);
    expect(read.errors).toEqual(["observability_issues[1] repeats sentry issue PM-CLI-1"]);
    expect(read.joins.map((join) => join.id)).toEqual(["PM-CLI-1", "PM-CLI-2"]);

    const damaged = item({ id: "pm-damaged", status: "closed", [OBSERVABILITY_ISSUES_FIELD]: twice });
    expect(
      classifyObservabilityIssueClaims([damaged], TERMINAL, "sentry", ["PM-CLI-1", "PM-CLI-2"]),
    ).toEqual([
      { issue_id: "PM-CLI-1", claim: "unjoined", items: [] },
      { issue_id: "PM-CLI-2", claim: "unjoined", items: [] },
    ]);
    // The planner skips the same item, and the evaluator names it.
    expect(planObservabilityDispositions([damaged], TERMINAL)).toEqual([]);
    expect(
      evaluateObservabilityJoinEvidence([damaged], policy(), TERMINAL).findings.map(
        (finding) => finding.kind,
      ),
    ).toContain("invalid_join");
  });

  it("governs an item by its creation or its completion, whichever is from the epoch", () => {
    const named = "PM-CLI-42 keeps firing";
    const kinds = (overrides: Partial<AssuranceItemRecord>) =>
      evaluateObservabilityJoinEvidence(
        [item({ id: "pm-x", title: named, ...overrides })],
        policy(),
        TERMINAL,
      ).findings.map((finding) => finding.kind);
    // Created after the epoch and closed with a completion backdated before it.
    expect(kinds({ status: "closed", created_at: AFTER, completed_at: BEFORE })).toEqual([
      "missing_join",
    ]);
    expect(kinds({ status: "closed", created_at: AFTER, closed_at: BEFORE })).toEqual([
      "missing_join",
    ]);
    // Created before the epoch and completed after it.
    expect(kinds({ status: "closed", created_at: BEFORE, completed_at: AFTER })).toEqual([
      "missing_join",
    ]);
    expect(
      kinds({ status: "closed", created_at: BEFORE, completed_at: "not a time", closed_at: AFTER }),
    ).toEqual(["missing_join"]);
    // Both before the epoch, or no readable completion: history stays ungoverned.
    expect(kinds({ status: "closed", created_at: BEFORE, completed_at: BEFORE })).toEqual([]);
    expect(kinds({ status: "closed", created_at: BEFORE })).toEqual([]);
    expect(kinds({ status: "open", created_at: BEFORE, completed_at: AFTER })).toEqual([]);
    // A creation time that cannot be read exempts nothing.
    expect(kinds({ status: "closed", created_at: "not a time", completed_at: BEFORE })).toEqual([
      "missing_join",
    ]);
  });
});
