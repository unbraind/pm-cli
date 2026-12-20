import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  MAX_OUTAGE_WAIVERS,
  OUTAGE_WAIVERS_PATH,
  RegistryParseRefusal,
  evaluateOutageWaivers,
  findJsonAmbiguity,
  outageWaiverSummary,
  parseOutageWaiverRegistry,
  parseUtcInstant,
  waiveMissingAnalyzer,
} from "../../../../scripts/release/analyzer-outage-waivers.mjs";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const WAIVER = {
  analyzer: "DeepScan",
  covers: "missing_status",
  owner: "pm-sx9bnp",
  reason: "DeepScan webhook deliveries fail with EOF since the outage began.",
  outage_started_at: "2026-12-18T02:15:00Z",
  declared_at: "2026-12-20T11:00:00Z",
  expires_at: "2026-12-27T11:00:00Z",
};
const MISSING = {
  ok: false,
  missing: true,
  reason: "DeepScan status is missing for the exact commit",
};
const CORROBORATED = {
  name: "CodeFactor",
  ok: true,
  reason: null,
  completedAt: "2026-12-20T07:49:19Z",
};

/** Evaluate a registry holding one waiver with the given field overrides. */
function judgeOne(overrides: Record<string, unknown>, nowMs = NOW) {
  return evaluateOutageWaivers(
    { version: 1, waivers: [{ ...WAIVER, ...overrides }] },
    nowMs,
  );
}

describe("scripts/release/analyzer-outage-waivers", () => {
  it("parses only RFC 3339 UTC instants that round-trip", () => {
    expect(parseUtcInstant("2026-12-20T07:49:19Z")).toBe(
      Date.parse("2026-12-20T07:49:19Z"),
    );
    expect(parseUtcInstant("2026-12-20T07:49:19.5Z")).toBe(
      Date.parse("2026-12-20T07:49:19.5Z"),
    );
    expect(parseUtcInstant(42)).toBeNull();
    expect(parseUtcInstant("2026-12-20 07:49:19Z")).toBeNull();
    expect(parseUtcInstant("2026-12-20T07:49:19+00:00")).toBeNull();
    expect(parseUtcInstant("2026-02-30T00:00:00Z")).toBeNull();
    expect(parseUtcInstant("2026-12-20T25:00:00Z")).toBeNull();
  });

  it("reads absent, malformed, ambiguous and well-formed registry text", () => {
    expect(parseOutageWaiverRegistry(null)).toBeUndefined();
    expect(parseOutageWaiverRegistry("{not json")).toEqual(
      new RegistryParseRefusal(
        "invalid_registry",
        `${OUTAGE_WAIVERS_PATH} is not valid JSON.`,
      ),
    );
    expect(
      parseOutageWaiverRegistry('{"version":1,"waivers":[],"version":1}'),
    ).toEqual(
      new RegistryParseRefusal(
        "duplicate_member",
        `${OUTAGE_WAIVERS_PATH} repeats the member name "version" in one object.`,
      ),
    );
    expect(parseOutageWaiverRegistry("null")).toBeNull();
    expect(parseOutageWaiverRegistry('{"version":1,"waivers":[]}')).toEqual({
      version: 1,
      waivers: [],
    });
  });

  it("finds repeated member names after unescaping and non-canonical numbers", () => {
    const duplicate = (name: string) => ({
      kind: "duplicate_member",
      detail: `${OUTAGE_WAIVERS_PATH} repeats the member name "${name}" in one object.`,
    });
    expect(
      findJsonAmbiguity('{"a":1,"b":{"a":2},"c":[{"x":1},{"x":-2.5}]}'),
    ).toBeNull();
    expect(findJsonAmbiguity('{"a":1,"\\u0061":2}')).toEqual(duplicate("a"));
    expect(findJsonAmbiguity('{"a":"x:y","b":"q\\":r","a":3}')).toEqual(
      duplicate("a"),
    );
    expect(
      findJsonAmbiguity(
        '{"waivers":[{"expires_at":"2026-12-20T12:01:00Z","expires_at":"2026-12-27T12:00:00Z"}]}',
      ),
    ).toEqual(duplicate("expires_at"));
    expect(findJsonAmbiguity('[1, true, null, {"k": [ ]}]')).toBeNull();
    for (const token of ["1.00000000000000001", "1.0", "1e0", "-0"]) {
      expect(findJsonAmbiguity(`{"version":${token}}`)).toEqual({
        kind: "non_canonical_number",
        detail: `${OUTAGE_WAIVERS_PATH} writes the number ${token} non-canonically.`,
      });
    }
  });

  it("decodes registry bytes strictly as UTF-8", () => {
    expect(
      parseOutageWaiverRegistry(Buffer.from('{"version":1,"waivers":[]}')),
    ).toEqual({ version: 1, waivers: [] });
    expect(
      parseOutageWaiverRegistry(
        Buffer.concat([Buffer.from('{"version":1,"x":"caf'), Buffer.from([0xe9]), Buffer.from('"}')]),
      ),
    ).toEqual(
      new RegistryParseRefusal(
        "invalid_registry",
        `${OUTAGE_WAIVERS_PATH} is not valid UTF-8.`,
      ),
    );
  });

  it("declares nothing when the registry file is absent", () => {
    expect(evaluateOutageWaivers(undefined, NOW)).toEqual({
      present: false,
      declared: 0,
      live: [],
      findings: [],
    });
  });

  it("reports a parse refusal as its own finding", () => {
    expect(
      evaluateOutageWaivers(
        new RegistryParseRefusal("duplicate_member", "repeats a name"),
        NOW,
      ),
    ).toEqual({
      present: true,
      declared: 0,
      live: [],
      findings: [{ kind: "duplicate_member", detail: "repeats a name" }],
    });
  });

  it.each([
    ["a literal null", null],
    ["an array", []],
    ["a primitive", "registry"],
    ["unparsable text", { invalid_json: true }],
    ["an extra key", { version: 1, waivers: [], notice_days: 3 }],
    ["version 2", { version: 2, waivers: [] }],
    ["a non-array waiver list", { version: 1, waivers: {} }],
    [
      "too many waivers",
      {
        version: 1,
        waivers: Array.from({ length: MAX_OUTAGE_WAIVERS + 1 }, () => WAIVER),
      },
    ],
  ])("refuses a registry with %s", (_label, registry) => {
    const outage = evaluateOutageWaivers(registry, NOW);
    expect(outage.live).toEqual([]);
    expect(outage.findings).toEqual([
      expect.objectContaining({ kind: "invalid_registry" }),
    ]);
  });

  it("keeps a valid waiver live with its parsed window", () => {
    const outage = judgeOne({});
    expect(outage.declared).toBe(1);
    expect(outage.findings).toEqual([]);
    expect(outage.live).toEqual([
      {
        waiver: WAIVER,
        startedMs: Date.parse(WAIVER.outage_started_at),
        declaredMs: Date.parse(WAIVER.declared_at),
        expiresMs: Date.parse(WAIVER.expires_at),
        endedMs: Date.parse(WAIVER.expires_at),
      },
    ]);
  });

  it("ends the window at a declared outage end", () => {
    const outage = judgeOne({ outage_ended_at: "2026-12-21T00:00:00Z" });
    expect(outage.live[0]?.endedMs).toBe(Date.parse("2026-12-21T00:00:00Z"));
  });

  it("counts a reason's length in code points at both bounds", () => {
    const at = (reason: string) =>
      evaluateOutageWaivers({ version: 1, waivers: [{ ...WAIVER, reason }] }, NOW)
        .live.length;
    expect(at(`DeepScan API down \u{1F6AB}!`)).toBe(1);
    expect(at("\u{1F6AB}".repeat(2000))).toBe(1);
    expect(at("\u{1F6AB}".repeat(2001))).toBe(0);
  });

  it.each([
    ["a non-object waiver", null],
    ["a missing key", { reason: undefined }],
    ["an unknown key", { severity: "high" }],
    ["a non-waivable analyzer", { analyzer: "CodeFactor" }],
    ["another coverage", { covers: "failing_status" }],
    ["a non-string owner", { owner: 7 }],
    ["a malformed owner", { owner: "GH-1874" }],
    ["a non-string reason", { reason: 7 }],
    ["a short reason", { reason: "  DeepScan is down.  " }],
    ["an over-long reason", { reason: "x".repeat(2001) }],
    // 19 code points but 20 UTF-16 units: the bound counts characters.
    ["a short reason with an emoji", { reason: "DeepScan API down \u{1F6AB}" }],
    ["a malformed outage start", { outage_started_at: "yesterday" }],
    ["a malformed declaration", { declared_at: "2026-12-20" }],
    ["a malformed expiry", { expires_at: "2026-12-27T11:00:00+01:00" }],
    ["a malformed outage end", { outage_ended_at: "soon" }],
    ["a start after the declaration", { outage_started_at: "2026-12-20T11:00:01Z" }],
    ["an expiry at the declaration", { expires_at: "2026-12-20T11:00:00Z" }],
    ["an end at the start", { outage_ended_at: "2026-12-18T02:15:00Z" }],
    ["an end after the expiry", { outage_ended_at: "2026-12-27T11:00:01Z" }],
    ["a start over 7 days back", { outage_started_at: "2026-12-13T10:59:59Z" }],
    ["an expiry over 7 days ahead", { expires_at: "2026-12-27T11:00:01Z" }],
  ])("refuses %s", (_label, overrides) => {
    const registry = {
      version: 1,
      waivers: [
        overrides === null
          ? null
          : Object.fromEntries(
              Object.entries({ ...WAIVER, ...overrides }).filter(
                ([, value]) => value !== undefined,
              ),
            ),
      ],
    };
    const outage = evaluateOutageWaivers(registry, NOW);
    expect(outage.live).toEqual([]);
    expect(outage.findings).toEqual([
      expect.objectContaining({ kind: "invalid_waiver", index: 0 }),
    ]);
  });

  it("accepts spans of exactly 7 days on both sides", () => {
    const outage = judgeOne({
      outage_started_at: "2026-12-13T11:00:00Z",
      expires_at: "2026-12-27T11:00:00Z",
    });
    expect(outage.findings).toEqual([]);
    expect(outage.live).toHaveLength(1);
  });

  it("reports expired and future-declared waivers without applying them", () => {
    expect(judgeOne({}, Date.parse(WAIVER.expires_at)).findings).toEqual([
      expect.objectContaining({
        kind: "expired_waiver",
        detail: expect.stringContaining(`remove it from ${OUTAGE_WAIVERS_PATH}`),
      }),
    ]);
    const early = judgeOne({}, Date.parse("2026-12-20T10:59:59Z"));
    expect(early.live).toEqual([]);
    expect(early.findings).toEqual([
      expect.objectContaining({ kind: "future_declaration", index: 0 }),
    ]);
  });

  it("leaves a passing or posted result untouched", () => {
    const outage = judgeOne({});
    const passing = { ok: true, analyzer: { new_issues: 0 } };
    const failing = { ok: false, reason: "DeepScan is not successful (failure: 1 new)" };
    expect(waiveMissingAnalyzer("DeepScan", passing, CORROBORATED, outage)).toBe(passing);
    expect(waiveMissingAnalyzer("DeepScan", failing, CORROBORATED, outage)).toBe(failing);
  });

  it("waives a missing result corroborated inside the window", () => {
    const result = waiveMissingAnalyzer(
      "DeepScan",
      MISSING,
      CORROBORATED,
      judgeOne({}),
    );
    expect(result).toEqual({
      ok: true,
      analyzer: {
        state: "missing",
        waived: true,
        new_issues: null,
        waiver: {
          owner: WAIVER.owner,
          reason: WAIVER.reason,
          covers: "missing_status",
          outage_started_at: WAIVER.outage_started_at,
          outage_ended_at: null,
          declared_at: WAIVER.declared_at,
          expires_at: WAIVER.expires_at,
        },
        corroborated_by: {
          analyzer: "CodeFactor",
          completed_at: CORROBORATED.completedAt,
        },
      },
    });
  });

  it("covers the window start and stops at its end", () => {
    const outage = judgeOne({ outage_ended_at: "2026-12-20T07:49:19Z" });
    const atStart = waiveMissingAnalyzer(
      "DeepScan",
      MISSING,
      { ...CORROBORATED, completedAt: WAIVER.outage_started_at },
      outage,
    );
    expect(atStart.ok).toBe(true);
    const atEnd = waiveMissingAnalyzer("DeepScan", MISSING, CORROBORATED, outage);
    expect(atEnd).toEqual({
      ...MISSING,
      reason: `${MISSING.reason}; CodeFactor completed at ${CORROBORATED.completedAt}, outside every live DeepScan outage window`,
    });
  });

  it("names why a live waiver did not apply", () => {
    const outage = judgeOne({});
    expect(
      waiveMissingAnalyzer(
        "DeepScan",
        MISSING,
        { name: "CodeFactor", ok: false, reason: "CodeFactor did not succeed (failure)", completedAt: null },
        outage,
      ).reason,
    ).toBe(
      `${MISSING.reason}; the DeepScan outage waiver needs a passing CodeFactor result (CodeFactor did not succeed (failure))`,
    );
    expect(
      waiveMissingAnalyzer(
        "DeepScan",
        MISSING,
        { ...CORROBORATED, completedAt: null },
        outage,
      ).reason,
    ).toBe(
      `${MISSING.reason}; the DeepScan outage waiver needs CodeFactor's completion time to place the analysis inside the outage window`,
    );
    expect(
      waiveMissingAnalyzer(
        "DeepScan",
        MISSING,
        { ...CORROBORATED, completedAt: "2026-12-17T00:00:00Z" },
        outage,
      ).reason,
    ).toContain("outside every live DeepScan outage window");
  });

  it("names declared waivers that are not in effect beside a live one", () => {
    const outage = evaluateOutageWaivers(
      {
        version: 1,
        waivers: [
          WAIVER,
          {
            ...WAIVER,
            outage_started_at: "2026-12-11T00:00:00Z",
            declared_at: "2026-12-12T00:00:00Z",
            expires_at: "2026-12-19T00:00:00Z",
          },
        ],
      },
      NOW,
    );
    const at = { ...CORROBORATED, completedAt: "2026-12-17T00:00:00Z" };
    expect(waiveMissingAnalyzer("DeepScan", MISSING, at, outage).reason).toBe(
      `${MISSING.reason}; CodeFactor completed at 2026-12-17T00:00:00Z, outside every live DeepScan outage window; declared waivers not in effect: expired_waiver`,
    );
    expect(
      waiveMissingAnalyzer(
        "DeepScan",
        MISSING,
        { name: "CodeFactor", ok: false, reason: "CodeFactor is missing", completedAt: null },
        outage,
      ).reason,
    ).toBe(
      `${MISSING.reason}; the DeepScan outage waiver needs a passing CodeFactor result (CodeFactor is missing); declared waivers not in effect: expired_waiver`,
    );
    expect(
      waiveMissingAnalyzer(
        "DeepScan",
        MISSING,
        { ...CORROBORATED, completedAt: null },
        outage,
      ).reason,
    ).toContain("outage window; declared waivers not in effect: expired_waiver");
  });

  it("names declared waivers that are not in effect, and stays silent without any", () => {
    const expired = judgeOne({}, Date.parse("2026-12-28T00:00:00Z"));
    expect(
      waiveMissingAnalyzer("DeepScan", MISSING, CORROBORATED, expired).reason,
    ).toBe(
      `${MISSING.reason}; no DeepScan outage waiver is in effect (expired_waiver)`,
    );
    const none = evaluateOutageWaivers({ version: 1, waivers: [] }, NOW);
    expect(waiveMissingAnalyzer("DeepScan", MISSING, CORROBORATED, none)).toBe(
      MISSING,
    );
  });

  it("applies a waiver only to the analyzer it names", () => {
    const outage = judgeOne({});
    const other = { ok: false, missing: true, reason: "Other status is missing" };
    expect(waiveMissingAnalyzer("Other", other, CORROBORATED, outage)).toBe(
      other,
    );
  });

  it("summarizes every read registry and nothing for an absent file", () => {
    expect(
      outageWaiverSummary(evaluateOutageWaivers(undefined, NOW)),
    ).toBeUndefined();
    expect(
      outageWaiverSummary(evaluateOutageWaivers({ version: 1, waivers: [] }, NOW)),
    ).toEqual({ path: OUTAGE_WAIVERS_PATH, declared: 0, live: [], findings: [] });
    expect(outageWaiverSummary(judgeOne({}))).toEqual({
      path: OUTAGE_WAIVERS_PATH,
      declared: 1,
      live: [expect.objectContaining({ owner: "pm-sx9bnp" })],
      findings: [],
    });
    expect(
      outageWaiverSummary(evaluateOutageWaivers({ version: 3 }, NOW)),
    ).toEqual({
      path: OUTAGE_WAIVERS_PATH,
      declared: 0,
      live: [],
      findings: [expect.objectContaining({ kind: "invalid_registry" })],
    });
  });

  it("keeps the checked-in registry well formed at every declaration", () => {
    const registry = parseOutageWaiverRegistry(
      readFileSync(path.resolve(OUTAGE_WAIVERS_PATH)),
    );
    // Any parse refusal (not UTF-8, not JSON, a repeated member or a
    // non-canonical number) fails here, before any waiver is inspected.
    expect(registry).not.toBeInstanceOf(RegistryParseRefusal);
    const waivers =
      (registry as { waivers?: Array<{ declared_at: string }> }).waivers ?? [];
    for (const nowMs of [NOW, ...waivers.map((waiver) => Date.parse(waiver.declared_at))]) {
      // Only the clock may keep a checked-in waiver out of effect.
      const kinds = evaluateOutageWaivers(registry, nowMs).findings.map(
        (finding) => finding.kind,
      );
      expect(
        kinds.filter(
          (kind) => kind !== "expired_waiver" && kind !== "future_declaration",
        ),
      ).toEqual([]);
    }
  });
});
