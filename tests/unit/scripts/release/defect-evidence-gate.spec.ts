import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { parseDefectRecurrencePolicy } from "../../../../src/sdk/governance/defect-recurrence.js";
import { main } from "../../../../scripts/release/defect-evidence-gate.mjs";
import { withTempDir } from "../../../helpers/temp.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const repositoryRoot = process.cwd();
const policy = parseDefectRecurrencePolicy(
  JSON.parse(
    await readFile(
      path.join(repositoryRoot, "config/defect-recurrence-policy.json"),
      "utf8",
    ),
  ),
);
const observabilityJoinPolicy = {
  version: 1,
  evidence_epoch: "2026-12-05T00:00:00.000Z",
  systems: [{ id: "sentry", issue_id_prefix: "PM-CLI-" }],
};
const completeContext = {
  items: [
    ...new Set(policy.families.flatMap((family) => family.historical_item_ids)),
  ].map((id) => ({ id, status: "open", type: "Task" })),
  terminal_statuses: ["closed", "canceled"],
};

describe("defect evidence repository gate", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("accepts the complete captured-boundary, evidence, and recurrence corpus", async () => {
    const stdout: string[] = [];
    await expect(
      main(["--json"], {
        repositoryRoot,
        context: completeContext,
        writeStdout: (value: string) => stdout.push(value),
      }),
    ).resolves.toBe(0);
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      ok: true,
      boundary: { ok: true, boundary_count: 9, captured_count: 5 },
      defect_evidence: { ok: true },
      recurrence_policy: { ok: true, family_count: policy.families.length },
    });
  });

  it("loads the authoritative tracker context when a host does not inject one", async () => {
    await withTempPmPath(async () => {
      const stdout: string[] = [];
      await expect(
        main(["--evidence-only", "--json"], {
          repositoryRoot,
          writeStdout: (value: string) => stdout.push(value),
        }),
      ).resolves.toBe(0);
      expect(JSON.parse(stdout.join(""))).toMatchObject({
        checks: [
          { name: "defect_evidence", ok: true },
          { name: "observability_joins", ok: true },
        ],
      });
    });
  });

  it("proves captured boundary and new defect evidence fail closed", async () => {
    const boundaryOutput: string[] = [];
    await expect(
      main(["--boundary-only", "--negative-control", "--json"], {
        repositoryRoot,
        writeStdout: (value: string) => boundaryOutput.push(value),
      }),
    ).resolves.toBe(1);
    expect(JSON.parse(boundaryOutput.join(""))).toMatchObject({
      ok: false,
      boundary: { findings: [{ kind: "invalid_fixture" }] },
      checks: [{ name: "boundary", ok: false }],
    });

    const evidenceOutput: string[] = [];
    await expect(
      main(["--evidence-only", "--negative-control", "--json"], {
        repositoryRoot,
        context: completeContext,
        writeStdout: (value: string) => evidenceOutput.push(value),
      }),
    ).resolves.toBe(1);
    expect(JSON.parse(evidenceOutput.join(""))).toMatchObject({
      defect_evidence: {
        findings: [
          { kind: "missing_escape_class" },
          { kind: "missing_gate_evidence" },
        ],
      },
      observability_joins: {
        ok: false,
        evaluated: true,
        pending_disposition_count: 1,
        findings: [
          {
            item_id: "pm-negative-control",
            kind: "missing_disposition",
            detail:
              "pm-negative-control is closed and joins sentry issue PM-CLI-0 without a recorded disposition.",
          },
        ],
      },
    });
  });

  it("fails a terminal item that joins an observability issue until its disposition is recorded (pm-23lmm5)", async () => {
    const joined = (disposition?: Record<string, string>) => ({
      items: [
        ...completeContext.items,
        {
          id: "pm-sentry-fix",
          status: "closed",
          type: "Task",
          title: "Sentry PM-CLI-42: import fault",
          created_at: "2026-12-05T09:00:00.000Z",
          closed_at: "2026-12-05T10:00:00.000Z",
          observability_issues: [
            { system: "sentry", id: "PM-CLI-42", ...(disposition ? { disposition } : {}) },
          ],
        },
        {
          id: "pm-sentry-open",
          status: "open",
          type: "Task",
          title: "PM-CLI-43 keeps firing",
          created_at: "2026-12-05T09:00:00.000Z",
        },
      ],
      terminal_statuses: ["closed", "canceled"],
    });
    const run = async (context: unknown, argv: string[]) => {
      const stdout: string[] = [];
      const code = await main(argv, {
        repositoryRoot,
        context,
        observabilityJoinPolicy,
        writeStdout: (value: string) => stdout.push(value),
      });
      return { code, text: stdout.join("") };
    };

    const failing = await run(joined(), ["--evidence-only", "--json"]);
    expect(failing.code).toBe(1);
    const report = JSON.parse(failing.text);
    expect(report.checks).toEqual([
      { name: "defect_evidence", ok: true, findings: [] },
      {
        name: "observability_joins",
        ok: false,
        findings: [
          {
            item_id: "pm-sentry-fix",
            kind: "missing_disposition",
            detail:
              "pm-sentry-fix is closed and joins sentry issue PM-CLI-42 without a recorded disposition.",
          },
          {
            item_id: "pm-sentry-open",
            kind: "missing_join",
            detail:
              "pm-sentry-open names sentry issue PM-CLI-43 in its title without joining it in observability_issues.",
          },
        ],
      },
    ]);
    expect(report.observability_joins).toMatchObject({
      evaluated: true,
      joined_item_count: 1,
      join_count: 1,
      dispositioned_join_count: 0,
      pending_disposition_count: 1,
    });

    const human = await run(joined(), ["--evidence-only"]);
    expect(human.code).toBe(1);
    expect(human.text).toContain(
      "Finding [observability_joins] pm-sentry-fix is closed and joins sentry issue PM-CLI-42 without a recorded disposition.",
    );
    expect(human.text).toContain(
      "Joined observability issues: 1 (1 pending disposition)",
    );

    const recorded = joined({
      status: "resolved",
      resolution: "in_next_release",
      recorded_at: "2026-12-05T10:05:00.000Z",
    });
    recorded.items = recorded.items.filter((item) => item.id !== "pm-sentry-open");
    const passing = await run(recorded, ["--evidence-only", "--json"]);
    expect(passing.code).toBe(0);
    expect(JSON.parse(passing.text).observability_joins).toMatchObject({
      ok: true,
      dispositioned_join_count: 1,
      pending_disposition_count: 0,
      findings: [],
    });

    // The joins are judged with the evidence scope only.
    const skipped = await run(joined(), ["--policy-only", "--json"]);
    expect(JSON.parse(skipped.text).observability_joins).toEqual({
      ok: true,
      evaluated: false,
      joined_item_count: 0,
      join_count: 0,
      dispositioned_join_count: 0,
      pending_disposition_count: 0,
      findings: [],
    });
    const skippedHuman = await run(joined(), ["--boundary-only"]);
    expect(skippedHuman.text).toContain(
      "Joined observability issues: not evaluated",
    );
  });

  it("fails a canceled item that still joins an observability issue when the context names the canceled statuses (pm-23lmm5)", async () => {
    const dropped = {
      id: "pm-sentry-dropped",
      status: "canceled",
      type: "Task",
      title: "Dropped work",
      created_at: "2026-12-05T09:00:00.000Z",
      closed_at: "2026-12-05T10:00:00.000Z",
      observability_issues: [{ system: "sentry", id: "PM-CLI-44" }],
    };
    const run = async (context: unknown) => {
      const stdout: string[] = [];
      const code = await main(["--evidence-only", "--json"], {
        repositoryRoot,
        context,
        observabilityJoinPolicy,
        writeStdout: (value: string) => stdout.push(value),
      });
      return { code, joins: JSON.parse(stdout.join("")).observability_joins };
    };
    const items = [...completeContext.items, dropped];
    const named = await run({
      items,
      terminal_statuses: ["closed", "canceled"],
      terminal_canceled_statuses: ["canceled"],
    });
    expect(named.code).toBe(1);
    expect(named.joins.findings).toEqual([
      {
        item_id: "pm-sentry-dropped",
        kind: "canceled_join",
        detail:
          "pm-sentry-dropped is canceled and still joins sentry issue PM-CLI-44. Dropped work answers for no issue: remove the join or move it to the item that owns the issue.",
      },
    ]);
    expect(named.joins.pending_disposition_count).toBe(0);

    // A context that names its terminal statuses and no canceled ones has none:
    // the item is judged as completed work.
    const unnamed = await run({ items, terminal_statuses: ["closed", "canceled"] });
    expect(unnamed.joins.findings).toMatchObject([
      { item_id: "pm-sentry-dropped", kind: "missing_disposition" },
    ]);
    // A context that names neither list is judged by the built-in statuses,
    // and the built-in canceled status goes with them.
    const builtIn = await run({ items });
    expect(builtIn.joins.findings).toMatchObject([
      { item_id: "pm-sentry-dropped", kind: "canceled_join" },
    ]);
  });

  it("rejects an unregistered recurrence pair even when registered families pass", async () => {
    const stdout: string[] = [];
    await expect(main(["--policy-only", "--negative-control", "--json"], {
      repositoryRoot, context: completeContext, writeStdout: (value: string) => stdout.push(value),
    })).resolves.toBe(1);
    const report = JSON.parse(stdout.join(""));
    expect(report.recurrence_policy.coverage).toMatchObject({
      ok: false, population: { uncovered_item_count: 2, item_count: 2 },
    });
    expect(report.recurrence_policy.findings).toHaveLength(2);
    expect(report.recurrence_policy.findings[0].kind).toBe("unregistered_recurrence_item");
  });

  it("fails while a boundary or defect waiver is inside its notice window and passes once every waiver is outside it", async () => {
    const now = new Date("2026-11-12T06:00:00.000Z");
    const boundaryExpiry = "2026-11-16T00:00:00.000Z";
    const itemExpiry = "2026-11-21T00:00:00.000Z";
    await withTempDir("pm-waiver-notice-", async (tempRoot) => {
      await mkdir(path.join(tempRoot, "config"));
      await Promise.all([
        writeFile(
          path.join(tempRoot, "config/boundary-fixtures.json"),
          JSON.stringify({
            version: 1,
            inventory_scope: "Waiver notice control",
            waiver_notice_days: 14,
            boundaries: [
              {
                id: "soon",
                producer: "external",
                consumer: "gate",
                format: "JSON",
                waiver_reason: "Capture pending.",
                waiver_owner: "pm-owner",
                waiver_expires_at: boundaryExpiry,
              },
            ],
          }),
        ),
        writeFile(
          path.join(tempRoot, "config/defect-recurrence-policy.json"),
          JSON.stringify({ ...policy, waiver_notice_days: 14 }),
        ),
      ]);
      const context = {
        items: [
          ...completeContext.items,
          {
            id: "pm-waived",
            status: "closed",
            type: "Issue",
            completed_at: "2026-10-01T00:00:00.000Z",
            escape_class: "scanner_finding",
            gate_evidence: {
              disposition: "explicit_waiver",
              owner: "pm-waived",
              waiver_reason: "Static false positive.",
              waiver_expires_at: itemExpiry,
            },
          },
        ],
        terminal_statuses: ["closed", "canceled"],
      };
      const failing: string[] = [];
      await expect(
        main(["--waiver-notice", "--json"], {
          repositoryRoot: tempRoot,
          context,
          now,
          writeStdout: (value: string) => failing.push(value),
        }),
      ).resolves.toBe(1);
      expect(JSON.parse(failing.join(""))).toMatchObject({
        ok: false,
        mode: "waiver_notice",
        checks: [
          { name: "boundary", ok: false, findings: [] },
          { name: "defect_evidence", ok: false, findings: [] },
          { name: "dependency_advisory", ok: true, findings: [] },
        ],
        waiver_notices: [
          { subject_id: "soon", owner: "pm-owner", expires_at: boundaryExpiry, days_remaining: 3 },
          { subject_id: "pm-waived", owner: "pm-waived", expires_at: itemExpiry, days_remaining: 8 },
        ],
        recurrence_policy: { evaluated: false },
      });

      const human: string[] = [];
      await expect(
        main(["--waiver-notice"], {
          repositoryRoot: tempRoot,
          context,
          now,
          writeStdout: (value: string) => human.push(value),
        }),
      ).resolves.toBe(1);
      expect(human.join("").split("\n").slice(0, 3)).toEqual([
        "Waiver notice gate: FAIL",
        `Waiver notice: soon expires ${boundaryExpiry} (3 whole days left; owner pm-owner)`,
        `Waiver notice: pm-waived expires ${itemExpiry} (8 whole days left; owner pm-waived)`,
      ]);

      const evidenceGate: string[] = [];
      await expect(
        main(["--json"], {
          observabilityJoinPolicy,
          repositoryRoot: tempRoot,
          context,
          now,
          writeStdout: (value: string) => evidenceGate.push(value),
        }),
      ).resolves.toBe(0);
      expect(JSON.parse(evidenceGate.join("")).waiver_notices).toHaveLength(2);

      await expect(
        main(["--waiver-notice"], {
          repositoryRoot: tempRoot,
          context,
          now: new Date("2026-10-01T00:00:00.000Z"),
          writeStdout: () => undefined,
        }),
      ).resolves.toBe(0);

      const expired: string[] = [];
      await expect(
        main(["--waiver-notice", "--json"], {
          repositoryRoot: tempRoot,
          context,
          now: new Date("2026-11-17T00:00:00.000Z"),
          writeStdout: (value: string) => expired.push(value),
        }),
      ).resolves.toBe(1);
      expect(JSON.parse(expired.join(""))).toMatchObject({
        checks: [
          { name: "boundary", findings: [{ boundary_id: "soon", kind: "expired_waiver" }] },
          { name: "defect_evidence", findings: [] },
          { name: "dependency_advisory", findings: [] },
        ],
        waiver_notices: [{ subject_id: "pm-waived", days_remaining: 4 }],
      });
    });
  });

  it("fails notice mode closed when any boundary or defect-evidence record cannot be evaluated", async () => {
    await withTempDir("pm-waiver-notice-invalid-", async (tempRoot) => {
      await mkdir(path.join(tempRoot, "config"));
      const writeRegistry = (registry: object) =>
        writeFile(path.join(tempRoot, "config/boundary-fixtures.json"), JSON.stringify(registry));
      await writeFile(
        path.join(tempRoot, "config/defect-recurrence-policy.json"),
        JSON.stringify(policy),
      );
      const expired = {
        id: "expired",
        producer: "external",
        consumer: "gate",
        format: "JSON",
        waiver_reason: "Capture pending.",
        waiver_owner: "pm-owner",
        waiver_expires_at: "2026-01-01T00:00:00.000Z",
      };
      const { producer: _producer, ...producerless } = expired;
      for (const [registry, kind] of [
        [{ version: 1, inventory_scope: "Bad window", waiver_notice_days: "14", boundaries: [expired] }, "invalid_registry"],
        [{ version: 1, inventory_scope: "Bad waiver", boundaries: [{ ...expired, waiver_expires_at: "soon" }] }, "invalid_waiver"],
        [{ version: 1, inventory_scope: "Bad boundary", boundaries: [producerless] }, "invalid_boundary"],
        [{ version: 1, inventory_scope: "Duplicate", boundaries: [{ ...expired, waiver_expires_at: "2099-01-01T00:00:00.000Z" }, expired] }, "duplicate_boundary"],
      ] as const) {
        await writeRegistry(registry);
        const stdout: string[] = [];
        await expect(
          main(["--waiver-notice", "--json"], {
            repositoryRoot: tempRoot,
            context: completeContext,
            writeStdout: (value: string) => stdout.push(value),
          }),
        ).resolves.toBe(1);
        expect(JSON.parse(stdout.join("")).checks[0]).toMatchObject({
          name: "boundary",
          ok: false,
          findings: [{ kind }],
        });
      }

      await writeRegistry({ version: 1, inventory_scope: "Clean", boundaries: [] });
      const malformedWaiver: string[] = [];
      await expect(
        main(["--waiver-notice", "--json"], {
          repositoryRoot: tempRoot,
          context: {
            ...completeContext,
            items: [
              ...completeContext.items,
              {
                id: "pm-malformed-waiver",
                status: "closed",
                type: "Issue",
                completed_at: "2026-10-01T00:00:00.000Z",
                escape_class: "scanner_finding",
                gate_evidence: { disposition: "explicit_waiver", owner: "", waiver_reason: "x", waiver_expires_at: "soon" },
              },
            ],
          },
          writeStdout: (value: string) => malformedWaiver.push(value),
        }),
      ).resolves.toBe(1);
      expect(JSON.parse(malformedWaiver.join("")).checks[1]).toMatchObject({
        name: "defect_evidence",
        ok: false,
        findings: [{ item_id: "pm-malformed-waiver", kind: "invalid_gate_evidence" }],
      });
    });
  });

  it("seeds a waiver inside the notice window under the notice negative control", async () => {
    const stdout: string[] = [];
    await expect(
      main(["--waiver-notice", "--negative-control", "--json"], {
        repositoryRoot,
        context: completeContext,
        now: new Date("2026-11-12T06:00:00.000Z"),
        writeStdout: (value: string) => stdout.push(value),
      }),
    ).resolves.toBe(1);
    const report = JSON.parse(stdout.join(""));
    expect(report.boundary.findings).toEqual([]);
    expect(report.waiver_notices.map((notice: { subject_id: string }) => notice.subject_id)).toEqual([
      "GHSA-0000-0000-0000 in negative-control",
      "negative-control-waiver",
      "pm-negative-control",
    ]);

    // Registries that declare no window still get a seeded one-day window.
    await withTempDir("pm-waiver-notice-undeclared-", async (tempRoot) => {
      await mkdir(path.join(tempRoot, "config"));
      const { waiver_notice_days: _omitted, ...undeclaredPolicy } = policy;
      await Promise.all([
        writeFile(
          path.join(tempRoot, "config/boundary-fixtures.json"),
          JSON.stringify({ version: 1, inventory_scope: "No window declared", boundaries: [] }),
        ),
        writeFile(
          path.join(tempRoot, "config/defect-recurrence-policy.json"),
          JSON.stringify(undeclaredPolicy),
        ),
      ]);
      const undeclared: string[] = [];
      await expect(
        main(["--waiver-notice", "--negative-control", "--json"], {
          repositoryRoot: tempRoot,
          context: completeContext,
          writeStdout: (value: string) => undeclared.push(value),
        }),
      ).resolves.toBe(1);
      expect(JSON.parse(undeclared.join("")).waiver_notices).toHaveLength(3);
    });

    const conflict: string[] = [];
    await expect(
      main(["--waiver-notice", "--boundary-only"], {
        repositoryRoot,
        writeStderr: (value: string) => conflict.push(value),
      }),
    ).resolves.toBe(2);
    expect(conflict.join("")).toContain("--waiver-notice");
  });

  it("judges dependency advisory waivers in notice mode: window, validity and an open owner", async () => {
    const now = new Date("2026-11-20T00:00:00.000Z");
    const waiver = {
      advisory: "GHSA-abcd-efgh-ijkl",
      package: "fixture-glob",
      versions: ["1.0.0"],
      owner: "pm-advisoryowner",
      reason: "No patched release exists for this fixture advisory.",
      expires_at: "2026-11-22T12:00:00Z",
    };
    await withTempDir("pm-waiver-notice-advisory-", async (tempRoot) => {
      await mkdir(path.join(tempRoot, "config"));
      await Promise.all([
        writeFile(
          path.join(tempRoot, "config/boundary-fixtures.json"),
          JSON.stringify({ version: 1, inventory_scope: "Advisory waivers", boundaries: [] }),
        ),
        writeFile(path.join(tempRoot, "config/defect-recurrence-policy.json"), JSON.stringify(policy)),
        writeFile(path.join(tempRoot, "package.json"), "{}"),
        writeFile(path.join(tempRoot, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n"),
      ]);
      const writeWaivers = (registry: object) =>
        writeFile(path.join(tempRoot, "config/dependency-advisory-waivers.json"), JSON.stringify(registry));
      const run = async (context: typeof completeContext, at = now) => {
        const stdout: string[] = [];
        const code = await main(["--waiver-notice", "--json"], {
          repositoryRoot: tempRoot,
          context,
          now: at,
          writeStdout: (value: string) => stdout.push(value),
        });
        return { code, report: JSON.parse(stdout.join("")) };
      };
      const ownerOpen = {
        ...completeContext,
        items: [...completeContext.items, { id: "pm-advisoryowner", status: "in_progress", type: "Issue" }],
      };
      const ownerClosed = {
        ...completeContext,
        items: [...completeContext.items, { id: "pm-advisoryowner", status: "closed", type: "Issue" }],
      };

      await writeWaivers({ version: 1, waiver_notice_days: 3, waivers: [waiver] });
      const inside = await run(ownerOpen);
      expect(inside.code).toBe(1);
      expect(inside.report.checks[2]).toEqual({ name: "dependency_advisory", ok: false, findings: [] });
      expect(inside.report.dependency_advisory).toMatchObject({ evaluated: true, waiver_count: 1 });
      expect(inside.report.waiver_notices).toEqual([
        { subject_id: "GHSA-abcd-efgh-ijkl in fixture-glob", owner: "pm-advisoryowner", expires_at: waiver.expires_at, days_remaining: 2 },
      ]);

      const outside = await run(ownerOpen, new Date("2026-11-18T00:00:00.000Z"));
      expect(outside.code).toBe(0);
      expect(outside.report.waiver_notices).toEqual([]);

      const closedOwner = await run(ownerClosed, new Date("2026-11-18T00:00:00.000Z"));
      expect(closedOwner.code).toBe(1);
      expect(closedOwner.report.checks[2]).toMatchObject({
        ok: false,
        findings: [{ kind: "waiver_owner_not_open", subject_id: "GHSA-abcd-efgh-ijkl in fixture-glob" }],
      });

      const missingOwner = await run(completeContext, new Date("2026-11-18T00:00:00.000Z"));
      expect(missingOwner.report.checks[2].findings[0].kind).toBe("waiver_owner_not_open");

      await writeFile(path.join(tempRoot, "package.json"), JSON.stringify({ name: "probe", version: "1.0.0", dependencies: { "fixture-glob": "1.0.0" } }));
      await writeFile(path.join(tempRoot, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      fixture-glob: {specifier: 1.0.0, version: 1.0.0}\npackages:\n  'fixture-glob@1.0.0':\n    resolution: {integrity: sha512-fixture}\nsnapshots:\n  'fixture-glob@1.0.0': {}\n");
      const runtime = await run(ownerOpen, new Date("2026-11-18T00:00:00.000Z"));
      expect(runtime.report.checks[2].findings).toMatchObject([{ kind: "waiver_covers_runtime_dependency" }]);
      await writeFile(path.join(tempRoot, "package.json"), "{}");

      const expired = await run(ownerOpen, new Date("2026-11-23T00:00:00.000Z"));
      expect(expired.code).toBe(1);
      expect(expired.report.checks[2].findings).toMatchObject([{ kind: "expired_waiver" }]);
      expect(expired.report.dependency_advisory.waiver_count).toBe(0);

      await writeWaivers({ version: 2, waiver_notice_days: 3, waivers: [] });
      const invalid = await run(ownerOpen);
      expect(invalid.code).toBe(1);
      expect(invalid.report.checks[2].findings).toMatchObject([{ kind: "invalid_registry" }]);

      const human: string[] = [];
      await main(["--waiver-notice"], { repositoryRoot: tempRoot, context: ownerOpen, now, writeStdout: (value: string) => human.push(value) });
      expect(human.join("")).toContain("Finding [dependency_advisory] config/dependency-advisory-waivers.json must hold exactly version 1");
      expect(human.join("")).toContain("Live dependency advisory waivers: 0");

      const evidence: string[] = [];
      await main(["--json"], { repositoryRoot: tempRoot, observabilityJoinPolicy, context: ownerOpen, now, writeStdout: (value: string) => evidence.push(value) });
      expect(JSON.parse(evidence.join("")).dependency_advisory).toEqual({ ok: true, evaluated: false, waiver_count: 0, waiver_notices: [], findings: [] });
      const evidenceText: string[] = [];
      await main([], { repositoryRoot: tempRoot, observabilityJoinPolicy, context: ownerOpen, now, writeStdout: (value: string) => evidenceText.push(value) });
      expect(evidenceText.join("")).toContain("Live dependency advisory waivers: not evaluated");
    });
  });

  it("rejects fixture paths that escape the repository root", async () => {
    await withTempDir("pm-boundary-traversal-", async (tempRoot) => {
      await mkdir(path.join(tempRoot, "config"));
      await Promise.all([
        writeFile(
          path.join(tempRoot, "config/boundary-fixtures.json"),
          JSON.stringify({
            version: 1,
            inventory_scope: "Traversal negative control",
            boundaries: [
              {
                id: "escape",
                producer: "external",
                consumer: "gate",
                format: "JSON",
                fixture_path: "../outside.json",
              },
            ],
          }),
        ),
        writeFile(
          path.join(tempRoot, "config/defect-recurrence-policy.json"),
          JSON.stringify(policy),
        ),
      ]);
      await expect(
        main(["--boundary-only"], { repositoryRoot: tempRoot }),
      ).rejects.toThrow("must stay inside the repository root");
    });
  });

  it("rejects in-tree fixture symlinks that resolve outside the repository root", async () => {
    await withTempDir("pm-boundary-symlink-repo-", async (tempRoot) => {
      await withTempDir("pm-boundary-symlink-outside-", async (outsideRoot) => {
        await mkdir(path.join(tempRoot, "config"));
        const outsideFixture = path.join(outsideRoot, "fixture.json");
        await Promise.all([
          writeFile(outsideFixture, JSON.stringify({ captured: true })),
          writeFile(
            path.join(tempRoot, "config/boundary-fixtures.json"),
            JSON.stringify({
              version: 1,
              inventory_scope: "Symlink escape negative control",
              boundaries: [
                {
                  id: "escape",
                  producer: "external",
                  consumer: "gate",
                  format: "JSON",
                  fixture_path: "config/fixture.json",
                },
              ],
            }),
          ),
          writeFile(
            path.join(tempRoot, "config/defect-recurrence-policy.json"),
            JSON.stringify(policy),
          ),
        ]);
        await symlink(outsideFixture, path.join(tempRoot, "config/fixture.json"));
        await expect(
          main(["--boundary-only"], { repositoryRoot: tempRoot }),
        ).rejects.toThrow("must stay inside the repository root");
      });
    });
  });

  it("fails policy-only execution for missing lineage and malformed controls", async () => {
    const missingOutput: string[] = [];
    await expect(
      main(["--policy-only", "--json"], {
        repositoryRoot,
        context: { items: [], terminal_statuses: ["closed"] },
        writeStdout: (value: string) => missingOutput.push(value),
      }),
    ).resolves.toBe(1);
    expect(
      JSON.parse(missingOutput.join("")).recurrence_policy.findings,
    ).toContainEqual(
      expect.objectContaining({ kind: "missing_historical_item" }),
    );

    const ineffectivePolicy = {
      ...policy,
      families: policy.families.map((family, index) =>
        index === 0 ? { ...family, negative_control: {} } : family,
      ),
    };
    await expect(
      main(["--policy-only", "--json"], {
        repositoryRoot,
        context: completeContext,
        recurrencePolicy: ineffectivePolicy,
      }),
    ).rejects.toThrow("negative_control must select its own family");
  });

  it("renders human output, supports each focused scope, and rejects conflicts", async () => {
    for (const flag of [
      "--boundary-only",
      "--evidence-only",
      "--policy-only",
    ]) {
      const stdout: string[] = [];
      await expect(
        main([flag], {
          repositoryRoot,
          context: completeContext,
          writeStdout: (value: string) => stdout.push(value),
        }),
      ).resolves.toBe(0);
      expect(stdout.join("")).toContain("Defect evidence gate: PASS");
      if (flag === "--boundary-only") {
        expect(stdout.join("")).toContain("Recurrence families: not evaluated");
        expect(stdout.join("")).toContain("Findings: 0");
      }
    }

    const stderr: string[] = [];
    await expect(
      main(["--boundary-only", "--policy-only"], {
        repositoryRoot,
        writeStderr: (value: string) => stderr.push(value),
      }),
    ).resolves.toBe(2);
    expect(stderr.join("")).toContain("Select at most one");

    const processOutput = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await expect(main(["--boundary-only"])).resolves.toBe(0);
    expect(processOutput).toHaveBeenCalledWith(expect.stringContaining("PASS"));
    const processError = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    await expect(main(["--boundary-only", "--evidence-only"])).resolves.toBe(2);
    expect(processError).toHaveBeenCalledWith(
      expect.stringContaining("Select at most one"),
    );
    const fallbackOutput: string[] = [];
    await expect(
      main(["--evidence-only", "--negative-control", "--json"], {
        repositoryRoot,
        context: { items: [] },
        writeStdout: (value: string) => fallbackOutput.push(value),
      }),
    ).resolves.toBe(1);
    expect(
      JSON.parse(fallbackOutput.join("")).defect_evidence.governed_item_count,
    ).toBe(1);

    const humanFailure: string[] = [];
    await expect(
      main(["--boundary-only", "--negative-control"], {
        repositoryRoot,
        writeStdout: (value: string) => humanFailure.push(value),
      }),
    ).resolves.toBe(1);
    expect(humanFailure.join("").split("\n").slice(0, 2)).toEqual([
      "Defect evidence gate: FAIL",
      expect.stringMatching(
        /^Finding \[boundary\] tests\/fixtures\/boundaries\/.+ lacks captured provenance/u,
      ),
    ]);
  });
});
