/**
 * @module release-failure-record tests
 *
 * Proves the blocked-release alert can name a cause the run actually produced:
 * a failing gate's verdict is recorded, blocking identifiers and their declared
 * reasons are rendered from structured fields only, and every degenerate input
 * falls back to emitting nothing so the workflow's preflight detection stays in
 * charge. The negative control proves the rendered cause tracks the recorded
 * verdict rather than being fixed text.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ANALYZER_GATE_ID,
  DEFAULT_BRANCH_ADVANCED_STAGE,
  MAX_BLOCKER_SUMMARY_CHARS,
  MAX_CAPTURE_CHARS,
  MAX_RENDERED_BLOCKERS,
  RECORD_SCHEMA,
  collectBlockingSummaries,
  collectWorkflowFailureSummaries,
  describeFailureRecord,
  main,
  parseGateVerdict,
  readFailureRecord,
  recordDefaultBranchAdvanced,
  recordGateFailure,
  recordWorkflowFailure,
  renderFailureOutputs,
} from "../../../../scripts/release/release-failure-record.mjs";

const temporaryRoots: string[] = [];

async function fixtureRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "pm-failure-record-"));
  temporaryRoots.push(root);
  return root;
}

/** The verdict shape the Sentry reliability gate printed on the reference failure. */
function sentryVerdict(shortIds: string[]): string {
  return JSON.stringify({
    ok: false,
    thresholds: { sentry: { max_high: 0 } },
    sentry: {
      high: shortIds.length,
      blocking_short_ids: shortIds,
      blocking_reasons: shortIds.map((shortId) => ({
        short_id: shortId,
        reason: "unexpected_fault",
      })),
    },
    telemetry: { checked: false, ok: true },
  });
}

afterEach(async () => {
  vi.unstubAllEnvs();
  while (temporaryRoots.length > 0) {
    const root = temporaryRoots.pop();
    if (root) {
      await rm(root, { recursive: true, force: true });
    }
  }
});

describe("recordWorkflowFailure", () => {
  it("records failed jobs and steps from GitHub's structured run response", async () => {
    const root = await fixtureRoot();
    const target = path.join(root, "workflow-record.json");

    const document = recordWorkflowFailure(
      {
        stage: "release-workflow",
        status: 1,
        run: {
          databaseId: 32615543095,
          status: "completed",
          conclusion: "failure",
          jobs: [
            {
              name: "Build, Test, Publish",
              conclusion: "failure",
              steps: [
                { name: "Build", conclusion: "success" },
                { name: "Publish to npm", conclusion: "failure" },
              ],
            },
          ],
        },
      },
      target,
    );

    expect(document).toMatchObject({
      kind: "workflow",
      stage: "release-workflow",
      workflow_run: {
        database_id: 32615543095,
        conclusion: "failure",
        failed_steps: [
          { job: "Build, Test, Publish", step: "Publish to npm" },
        ],
      },
    });
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual(document);
  });

  it("retains a failed job when GitHub provides no failed step", () => {
    expect(
      collectWorkflowFailureSummaries({
        jobs: [{ name: "Publish", conclusion: "failure", steps: [] }],
      }),
    ).toEqual([{ job: "Publish", step: "" }]);
  });

  it("names a job GitHub cancelled before its first step, and leaves out one cancelled while it ran (pm-2ispk7)", () => {
    const run = {
      databaseId: 51519426732,
      jobs: [
        { name: "Bun (macos-latest)", conclusion: "cancelled", steps: [] },
        { name: "Bun (windows-latest)", conclusion: "cancelled", steps: [{ name: "Setup Bun", conclusion: "cancelled" }] },
      ],
    };
    expect(collectWorkflowFailureSummaries(run)).toEqual([{ job: "Bun (macos-latest)", step: "", never_started: true }]);
    const record = { schema: "release-failure-record/1", kind: "workflow", stage: "release-workflow", status: 1, workflow_run: { database_id: run.databaseId, failed_steps: collectWorkflowFailureSummaries(run) } };
    expect(describeFailureRecord(record)?.cause).toBe("Workflow release-workflow run 51519426732 failed with status 1. Failed: Bun (macos-latest) (cancelled before its first step).");
  });

  it("ignores success, skipped, malformed, and prose-only fields", () => {
    expect(
      collectWorkflowFailureSummaries({
        jobs: [
          {
            name: "Publish",
            conclusion: "success",
            steps: [{ name: "npm publish failed", conclusion: "success" }],
          },
          { name: "Skipped", conclusion: "skipped", steps: [] },
          null,
        ],
      }),
    ).toEqual([]);
  });

  it("covers sparse and malformed structured workflow fields without reading prose", async () => {
    const root = await fixtureRoot();
    const target = path.join(root, "sparse-workflow.json");
    vi.stubEnv("RELEASE_FAILURE_RECORD", target);

    expect(recordWorkflowFailure({ stage: 42, status: "1", run: null })).toMatchObject({
      stage: "",
      status: null,
      workflow_run: {
        database_id: null,
        status: "",
        conclusion: "",
        head_sha: "",
        head_branch: "",
        event: "",
        failed_steps: [],
      },
    });
    expect(recordWorkflowFailure({ run: "not-an-object" }, target)?.workflow_run).toMatchObject({
      database_id: null,
      failed_steps: [],
    });
    vi.stubEnv("RELEASE_FAILURE_RECORD", " ");
    expect(recordWorkflowFailure({ run: {} })).toBeNull();

    expect(collectWorkflowFailureSummaries({ jobs: "invalid" })).toEqual([]);
    expect(
      collectWorkflowFailureSummaries({
        jobs: [
          7,
          { name: " ", conclusion: "failure" },
          {
            name: "Publish",
            conclusion: "failure",
            steps: [null, 4, { name: "", conclusion: "failure" }, { name: "ok", conclusion: "success" }],
          },
          { name: "Verify", conclusion: "failure", steps: "invalid" },
        ],
      }),
    ).toEqual([
      { job: "Publish", step: "" },
      { job: "Verify", step: "" },
    ]);
  });
});

describe("recordGateFailure", () => {
  it("writes the failing gate, its status and its captured output", async () => {
    const root = await fixtureRoot();
    const target = path.join(root, "nested", "record.json");

    const document = recordGateFailure(
      {
        gate: "sentry-telemetry-gate",
        status: 1,
        stdout: sentryVerdict(["PM-CLI-2X"]),
        stderr: " boom ",
      },
      target,
    );

    expect(document?.stage).toBe("sentry-telemetry-gate");
    expect(document?.status).toBe(1);
    expect(document?.stderr).toBe("boom");
    const written = JSON.parse(await readFile(target, "utf8"));
    expect(written.schema).toBe(RECORD_SCHEMA);
    expect(written.stage).toBe("sentry-telemetry-gate");
  });

  it("keeps the blockers of a verdict longer than the capture bound (pm-23lmm5)", async () => {
    const root = await fixtureRoot();
    const target = path.join(root, "record.json");
    const shortIds = Array.from({ length: MAX_RENDERED_BLOCKERS + 2 }, (_, index) => `PM-CLI-${index + 1}`);
    // Tracker claims make the verdict several times longer than the capture bound.
    const verdict = JSON.stringify(
      {
        ok: false,
        sentry: {
          blocking_short_ids: shortIds,
          blocking_reasons: shortIds.map((shortId) => ({ short_id: shortId, reason: "unexpected_fault" })),
          blocking_claims: shortIds.map((shortId) => ({
            short_id: shortId,
            claim: "claimed_fixed",
            items: Array.from({ length: 5 }, (_, index) => ({
              id: `pm-claimant-${index}`,
              status: "closed",
              terminal: true,
              dispositioned: true,
            })),
            items_total: 5,
          })),
        },
      },
      null,
      2,
    );
    expect(verdict.length).toBeGreaterThan(MAX_CAPTURE_CHARS);

    const document = recordGateFailure(
      { gate: "sentry-telemetry-gate", status: 1, stdout: verdict },
      target,
    );
    // The clipped capture is no longer a verdict, so the cause must come from the summary.
    expect(parseGateVerdict(document?.stdout)).toBeNull();
    expect(document?.blocking_total).toBe(shortIds.length);
    expect(document?.blocking).toHaveLength(MAX_RENDERED_BLOCKERS);
    expect(document?.blocking[0]).toBe(
      "PM-CLI-1 (unexpected_fault; claimed fixed by pm-claimant-0, pm-claimant-1, pm-claimant-2 and 2 more)",
    );
    expect(describeFailureRecord(JSON.parse(await readFile(target, "utf8")))?.cause).toBe(
      `Gate sentry-telemetry-gate failed with status 1. Blocking: ${(document?.blocking ?? []).join(", ")} and 2 more.`,
    );
  });

  it("bounds each recorded blocker and reads a record without a usable summary from its verdict", async () => {
    const root = await fixtureRoot();
    const longReason = "r".repeat(MAX_BLOCKER_SUMMARY_CHARS * 2);
    const bounded = recordGateFailure(
      {
        gate: "sentry-telemetry-gate",
        status: 1,
        stdout: JSON.stringify({
          sentry: {
            blocking_short_ids: ["PM-CLI-1"],
            blocking_reasons: [{ short_id: "PM-CLI-1", reason: longReason }],
          },
        }),
      },
      path.join(root, "record.json"),
    );
    expect(bounded?.blocking[0]).toHaveLength(MAX_BLOCKER_SUMMARY_CHARS);

    const stdout = sentryVerdict(["PM-CLI-7"]);
    const fromVerdict = "Gate g failed with status 1. Blocking: PM-CLI-7 (unexpected_fault).";
    // An older record carries no summary; a damaged one is not trusted.
    for (const summary of [
      {},
      { blocking: "PM-CLI-9", blocking_total: 1 },
      { blocking: ["PM-CLI-9", ""], blocking_total: 2 },
      { blocking: ["PM-CLI-9"], blocking_total: 0 },
      { blocking: ["PM-CLI-9"], blocking_total: "1" },
      { blocking: ["PM-CLI-9"] },
    ]) {
      expect(
        describeFailureRecord({ schema: RECORD_SCHEMA, stage: "g", status: 1, stdout, ...summary })?.cause,
      ).toBe(fromVerdict);
    }
    // A usable summary wins over the capture and is trimmed.
    expect(
      describeFailureRecord({
        schema: RECORD_SCHEMA,
        stage: "g",
        status: 1,
        stdout,
        blocking: [" PM-CLI-9 (owned by pm-a) "],
        blocking_total: 3,
      })?.cause,
    ).toBe("Gate g failed with status 1. Blocking: PM-CLI-9 (owned by pm-a) and 2 more.");
  });

  it("falls back to the environment path and bounds oversized capture", async () => {
    const root = await fixtureRoot();
    const target = path.join(root, "record.json");
    vi.stubEnv("RELEASE_FAILURE_RECORD", target);

    const document = recordGateFailure({
      gate: "coverage",
      status: 2,
      stdout: "x".repeat(MAX_CAPTURE_CHARS + 25),
    });

    expect(document?.stdout.endsWith("[truncated]")).toBe(true);
    expect(document?.stdout.length).toBe(MAX_CAPTURE_CHARS + "[truncated]".length);
    expect(document?.stderr).toBe("");
  });

  it("records nothing when no target path is declared", () => {
    vi.stubEnv("RELEASE_FAILURE_RECORD", "  ");
    expect(recordGateFailure({ gate: "coverage", status: 1 })).toBeNull();
  });

  it("stores a null status when the exit code is not an integer", async () => {
    const root = await fixtureRoot();
    const target = path.join(root, "record.json");

    const document = recordGateFailure(
      { gate: "coverage", status: null, stdout: 42 },
      target,
    );

    expect(document?.status).toBeNull();
    expect(document?.stdout).toBe("");
  });
});

describe("renderFailureOutputs", () => {
  it("keeps each output on one line when a recorded reason spans lines", async () => {
    const target = path.join(await fixtureRoot(), "record.json");
    const reason = 'closed_item_omitted: "pm-a" is omitted.\nclosed_item_omitted: "pm-b" is omitted.\r\n  ';
    recordGateFailure(
      {
        gate: "changelog-preview",
        status: 1,
        stdout: JSON.stringify({
          "changelog-preview": {
            blocking_short_ids: ["closed_item_omitted"],
            blocking_reasons: [{ short_id: "closed_item_omitted", reason }],
          },
        }),
        stderr: "",
      },
      target,
    );
    expect(renderFailureOutputs(target)).toBe(
      'failure_stage=changelog-preview\nfailure_cause=Gate changelog-preview failed with status 1. Blocking: closed_item_omitted (closed_item_omitted: "pm-a" is omitted. closed_item_omitted: "pm-b" is omitted.).\n',
    );
  });
});

describe("recordDefaultBranchAdvanced", () => {
  const sealed = "a".repeat(40);
  const current = "b".repeat(40);

  it("records its own stage with the sealed and current default-branch commits", async () => {
    const target = path.join(await fixtureRoot(), "nested", "record.json");
    const document = recordDefaultBranchAdvanced({ sealedSha: sealed, currentSha: current }, target);
    expect(document).toEqual({
      schema: RECORD_SCHEMA, kind: "default_branch_advanced", stage: DEFAULT_BRANCH_ADVANCED_STAGE,
      status: 1, sealed_sha: sealed, current_sha: current,
    });
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual(document);
    expect(renderFailureOutputs(target)).toBe(
      `failure_stage=default-branch-advanced\nfailure_cause=The default branch advanced from ${sealed} to ${current} after this run captured its candidate. The sealed candidate is never rebased; a fresh candidate must be prepared from the advanced branch.\n`,
    );
  });

  it("keeps an unreadable head or malformed commit as null instead of guessing", async () => {
    vi.stubEnv("RELEASE_FAILURE_RECORD", path.join(await fixtureRoot(), "record.json"));
    const document = recordDefaultBranchAdvanced({ sealedSha: "abc", currentSha: null });
    expect(document).toMatchObject({ sealed_sha: null, current_sha: null });
    expect(describeFailureRecord(document)?.cause).toContain("from an unrecorded commit to a head that could not be read after");
    expect(recordDefaultBranchAdvanced(undefined, path.join(await fixtureRoot(), "empty.json"))).toMatchObject({ sealed_sha: null, current_sha: null });
  });

  it("records nothing when no target path is declared", () => {
    vi.stubEnv("RELEASE_FAILURE_RECORD", "");
    expect(recordDefaultBranchAdvanced({ sealedSha: sealed, currentSha: current })).toBeNull();
  });

  /** The analyzer gate's branch-summary refusal, as hosted-analysis-gate.mjs prints it. */
  function analyzerHeadMismatch(advance: unknown): string {
    return JSON.stringify({
      ok: false,
      reason: "main branch summary does not match the release candidate SHA",
      ...(advance === undefined ? {} : { default_branch_advanced: advance }),
      repository: "unbraind/pm-cli",
      sha: sealed,
    });
  }

  it("routes the analyzer gate's verified head mismatch to the re-preparation stage (pm-9748lr)", async () => {
    const target = path.join(await fixtureRoot(), "record.json");
    expect(ANALYZER_GATE_ID).toBe("hosted-analysis-gate");
    const document = recordGateFailure(
      { gate: ANALYZER_GATE_ID, status: 1, stdout: analyzerHeadMismatch({ candidate_sha: sealed, current_sha: current }) },
      target,
    );
    expect(document).toEqual({
      schema: RECORD_SCHEMA, kind: "default_branch_advanced", stage: DEFAULT_BRANCH_ADVANCED_STAGE,
      status: 1, sealed_sha: sealed, current_sha: current,
    });
    expect(renderFailureOutputs(target)).toContain("failure_stage=default-branch-advanced\n");
  });

  it.each([
    { label: "a read failure without a summary head", gate: ANALYZER_GATE_ID, advance: undefined },
    { label: "a malformed current head", gate: ANALYZER_GATE_ID, advance: { candidate_sha: sealed, current_sha: "main" } },
    { label: "a malformed candidate", gate: ANALYZER_GATE_ID, advance: { candidate_sha: null, current_sha: current } },
    { label: "an unchanged head", gate: ANALYZER_GATE_ID, advance: { candidate_sha: sealed, current_sha: sealed } },
    { label: "another gate's verdict", gate: "sentry-telemetry-gate", advance: { candidate_sha: sealed, current_sha: current } },
  ])("keeps the gate's own stage for $label (pm-9748lr)", async ({ gate, advance }) => {
    const target = path.join(await fixtureRoot(), "record.json");
    const document = recordGateFailure({ gate, status: 1, stdout: analyzerHeadMismatch(advance) }, target);
    expect(document).toMatchObject({ schema: RECORD_SCHEMA, stage: gate, status: 1 });
    expect(document).not.toHaveProperty("kind");
  });

  it("never routes a passing or unparsable analyzer verdict", async () => {
    const target = path.join(await fixtureRoot(), "record.json");
    const passing = JSON.stringify({ ok: true, default_branch_advanced: { candidate_sha: sealed, current_sha: current } });
    expect(recordGateFailure({ gate: ANALYZER_GATE_ID, status: 1, stdout: passing }, target)).toMatchObject({ stage: ANALYZER_GATE_ID });
    expect(recordGateFailure({ gate: ANALYZER_GATE_ID, status: 1, stdout: "not json" }, target)).toMatchObject({ stage: ANALYZER_GATE_ID });
  });
});

describe("parseGateVerdict", () => {
  it("parses a JSON verdict and rejects everything else", () => {
    expect(parseGateVerdict('{"ok":false}')).toEqual({ ok: false });
    expect(parseGateVerdict("")).toBeNull();
    expect(parseGateVerdict("Gate failed: coverage")).toBeNull();
    expect(parseGateVerdict("null")).toBeNull();
    expect(parseGateVerdict("[1,2]")).toEqual([1, 2]);
    expect(parseGateVerdict(undefined)).toBeNull();
  });
});

describe("collectBlockingSummaries", () => {
  it("pairs declared blocking identifiers with their declared reasons", () => {
    const verdict = JSON.parse(sentryVerdict(["PM-CLI-2X", "PM-CLI-19"]));
    expect(collectBlockingSummaries(verdict)).toEqual([
      "PM-CLI-2X (unexpected_fault)",
      "PM-CLI-19 (unexpected_fault)",
    ]);
  });

  it("names the tracked item that owns or claims to have fixed a blocking issue (pm-23lmm5)", () => {
    expect(
      collectBlockingSummaries({
        sentry: {
          blocking_short_ids: ["PM-CLI-1", "PM-CLI-2", "PM-CLI-3", "PM-CLI-4", "PM-CLI-5"],
          blocking_reasons: [
            { short_id: "PM-CLI-1", reason: "unexpected_fault" },
            { short_id: "PM-CLI-2", reason: "unexpected_fault" },
          ],
          blocking_claims: [
            {
              short_id: "PM-CLI-1",
              claim: "claimed_fixed",
              items: [{ id: "pm-fixed", status: "closed" }],
              items_total: 1,
            },
            { short_id: "PM-CLI-2", claim: "unjoined", items: [], items_total: 0 },
            {
              short_id: "PM-CLI-3",
              claim: "owned_open",
              items: [{ id: "pm-a" }, { id: "pm-b" }, { id: "pm-c" }, { id: "pm-d" }, { id: "" }, 7],
              items_total: 6,
            },
            { short_id: "PM-CLI-4", claim: "owned_open", items: [{ id: "pm-e" }, { id: "pm-f" }] },
          ],
        },
      }),
    ).toEqual([
      "PM-CLI-1 (unexpected_fault; claimed fixed by pm-fixed)",
      "PM-CLI-2 (unexpected_fault; no tracked item joins it)",
      "PM-CLI-3 (owned by pm-a, pm-b, pm-c and 3 more)",
      "PM-CLI-4 (owned by pm-e, pm-f)",
      "PM-CLI-5",
    ]);
  });

  it("calls only the items still being worked the owners of an owned issue (pm-23lmm5)", () => {
    expect(
      collectBlockingSummaries({
        sentry: {
          blocking_short_ids: ["PM-CLI-1", "PM-CLI-2"],
          blocking_claims: [
            {
              short_id: "PM-CLI-1",
              claim: "owned_open",
              // One open owner beside closed claimants: the closed ones are not owners,
              // and the row's total counts all of them, so it is not rendered as "more".
              items: [
                { id: "pm-owner", status: "open", terminal: false },
                { id: "pm-old-a", status: "closed", terminal: true },
                { id: "pm-old-b", status: "closed", terminal: true },
              ],
              items_total: 9,
            },
            {
              short_id: "PM-CLI-2",
              claim: "claimed_fixed",
              items: [
                { id: "pm-old-a", status: "closed", terminal: true },
                { id: "pm-old-b", status: "closed", terminal: true },
              ],
              items_total: 2,
            },
          ],
        },
      }),
    ).toEqual([
      "PM-CLI-1 (owned by pm-owner)",
      "PM-CLI-2 (claimed fixed by pm-old-a, pm-old-b)",
    ]);
  });

  it("counts the owners a row cut away, not only the ones it still carries (pm-23lmm5)", () => {
    const owners = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `pm-o${index + 1}`,
        status: "open",
        terminal: false,
      }));
    expect(
      collectBlockingSummaries({
        sentry: {
          blocking_short_ids: ["PM-CLI-1", "PM-CLI-2"],
          blocking_claims: [
            // Seven items own the issue; the row carries five of them.
            {
              short_id: "PM-CLI-1",
              claim: "owned_open",
              items: owners(5),
              items_total: 9,
              items_open_total: 7,
            },
            // A row without the open total counts the owners it carries.
            { short_id: "PM-CLI-2", claim: "owned_open", items: owners(5), items_total: 9 },
          ],
        },
      }),
    ).toEqual([
      "PM-CLI-1 (owned by pm-o1, pm-o2, pm-o3 and 4 more)",
      "PM-CLI-2 (owned by pm-o1, pm-o2, pm-o3 and 2 more)",
    ]);
  });

  it("ignores claim rows that name no issue, no item or no declared claim (pm-23lmm5)", () => {
    expect(
      collectBlockingSummaries({
        sentry: {
          blocking_short_ids: ["PM-CLI-1", "PM-CLI-2", "PM-CLI-3"],
          blocking_claims: [
            { short_id: "", claim: "unjoined" },
            { short_id: "PM-CLI-1", claim: "claimed_fixed", items: "pm-x" },
            { short_id: "PM-CLI-2", claim: "waived", items: [{ id: "pm-y" }] },
            { short_id: "PM-CLI-3", claim: "owned_open", items: [] },
            null,
          ],
        },
      }),
    ).toEqual(["PM-CLI-1", "PM-CLI-2", "PM-CLI-3"]);
    expect(
      collectBlockingSummaries({ sentry: { blocking_short_ids: ["PM-CLI-1"], blocking_claims: "none" } }),
    ).toEqual(["PM-CLI-1"]);
  });

  it("renders a bare identifier when the verdict declares no reason for it", () => {
    expect(
      collectBlockingSummaries({
        sentry: { blocking_short_ids: ["PM-CLI-7", "", 5] },
      }),
    ).toEqual(["PM-CLI-7"]);
  });

  it("ignores non-object sections, absent id lists and malformed reason rows", () => {
    expect(
      collectBlockingSummaries({
        scalar: 3,
        empty: null,
        telemetry: { checked: true },
        sentry: {
          blocking_short_ids: ["PM-CLI-1"],
          blocking_reasons: [{ short_id: "", reason: "x" }, { short_id: "PM-CLI-1" }, 7],
        },
      }),
    ).toEqual(["PM-CLI-1"]);
  });

  it("yields nothing for an absent verdict", () => {
    expect(collectBlockingSummaries(null)).toEqual([]);
    expect(collectBlockingSummaries({ sentry: { blocking_reasons: 4 } })).toEqual([]);
  });
});

describe("describeFailureRecord", () => {
  it("names the gate and its blocking identifiers", () => {
    const described = describeFailureRecord({
      schema: RECORD_SCHEMA,
      stage: "sentry-telemetry-gate",
      status: 1,
      stdout: sentryVerdict(["PM-CLI-2X"]),
    });

    expect(described).toEqual({
      stage: "sentry-telemetry-gate",
      cause:
        "Gate sentry-telemetry-gate failed with status 1. Blocking: PM-CLI-2X (unexpected_fault).",
    });
  });

  it("caps rendered identifiers and reports the remainder", () => {
    const ids = Array.from(
      { length: MAX_RENDERED_BLOCKERS + 3 },
      (_value, index) => `PM-CLI-${index}`,
    );

    const described = describeFailureRecord({
      schema: RECORD_SCHEMA,
      stage: "sentry-telemetry-gate",
      status: 1,
      stdout: sentryVerdict(ids),
    });

    expect(described?.cause).toContain("and 3 more.");
    expect(described?.cause).not.toContain(`PM-CLI-${MAX_RENDERED_BLOCKERS}`);
  });

  it("names the gate alone when the verdict declares no blockers", () => {
    expect(
      describeFailureRecord({
        schema: RECORD_SCHEMA,
        stage: "coverage",
        status: 2,
        stdout: "Coverage for lines dropped below the threshold",
      }),
    ).toEqual({ stage: "coverage", cause: "Gate coverage failed with status 2." });
  });

  it("reports an unreported status when the document carries none", () => {
    expect(
      describeFailureRecord({ schema: RECORD_SCHEMA, stage: "coverage", status: null })
        ?.cause,
    ).toBe("Gate coverage failed with an unreported status.");
  });

  it("refuses documents with a foreign schema or no stage", () => {
    expect(describeFailureRecord(null)).toBeNull();
    expect(describeFailureRecord({ schema: "other/1", stage: "coverage" })).toBeNull();
    expect(describeFailureRecord({ schema: RECORD_SCHEMA, stage: "   " })).toBeNull();
  });

  it("renders downstream workflow failures from job and step fields", () => {
    expect(
      describeFailureRecord({
        schema: RECORD_SCHEMA,
        kind: "workflow",
        stage: "release-workflow",
        status: 1,
        workflow_run: {
          database_id: 32615543095,
          conclusion: "failure",
          failed_steps: [
            { job: "Build, Test, Publish", step: "Publish to npm" },
          ],
        },
      }),
    ).toEqual({
      stage: "release-workflow",
      cause:
        "Workflow release-workflow run 32615543095 failed with status 1. " +
        "Failed: Build, Test, Publish / Publish to npm.",
    });
  });

  it("renders sparse workflow failures and ignores malformed failed-step rows", () => {
    expect(
      describeFailureRecord({
        schema: RECORD_SCHEMA,
        kind: "workflow",
        stage: "npm-verification",
        workflow_run: {
          database_id: "not-an-integer",
          failed_steps: [null, 7, { job: "" }, { job: "Publish", step: "" }],
        },
      })?.cause,
    ).toBe(
      "Workflow npm-verification failed with an unreported status. Failed: Publish.",
    );
    expect(
      describeFailureRecord({
        schema: RECORD_SCHEMA,
        kind: "workflow",
        stage: "release-discovery",
        status: 1,
        workflow_run: null,
      })?.cause,
    ).toBe("Workflow release-discovery failed with status 1.");
  });
});

describe("readFailureRecord", () => {
  it("reads a written document and rejects absent, blank or malformed ones", async () => {
    const root = await fixtureRoot();
    const target = path.join(root, "record.json");
    recordGateFailure({ gate: "coverage", status: 1 }, target);

    expect(readFailureRecord(target)).toMatchObject({ stage: "coverage" });
    expect(readFailureRecord("")).toBeNull();
    expect(readFailureRecord(path.join(root, "missing.json"))).toBeNull();

    const broken = path.join(root, "broken.json");
    await writeFile(broken, "{not json", "utf8");
    expect(readFailureRecord(broken)).toBeNull();

    const scalar = path.join(root, "scalar.json");
    await writeFile(scalar, "12", "utf8");
    expect(readFailureRecord(scalar)).toBeNull();
  });
});

describe("renderFailureOutputs and main", () => {
  it("emits step outputs the workflow can consume", async () => {
    const root = await fixtureRoot();
    const target = path.join(root, "record.json");
    recordGateFailure(
      {
        gate: "sentry-telemetry-gate",
        status: 1,
        stdout: sentryVerdict(["PM-CLI-2X"]),
      },
      target,
    );

    const rendered = renderFailureOutputs(target);

    expect(rendered).toBe(
      "failure_stage=sentry-telemetry-gate\n" +
        "failure_cause=Gate sentry-telemetry-gate failed with status 1. " +
        "Blocking: PM-CLI-2X (unexpected_fault).\n",
    );
    expect(rendered.includes("\nfailure_cause=")).toBe(true);
  });

  it("emits nothing when no usable document exists, leaving the preflight fallback in charge", () => {
    expect(renderFailureOutputs("")).toBe("");
  });

  it("writes the rendered outputs to stdout through the entrypoint", async () => {
    const root = await fixtureRoot();
    const target = path.join(root, "record.json");
    recordGateFailure({ gate: "coverage", status: 2 }, target);
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);

    const rendered = main([target]);

    expect(rendered).toBe(
      "failure_stage=coverage\nfailure_cause=Gate coverage failed with status 2.\n",
    );
    expect(write).toHaveBeenCalledWith(rendered);
    write.mockRestore();
  });

  it("emits nothing when the entrypoint is given no argument", () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    expect(main([])).toBe("");
    write.mockRestore();
  });

  it("records workflow and stage failures through both structured CLI modes", async () => {
    const root = await fixtureRoot();
    const stageTarget = path.join(root, "stage.json");
    const workflowTarget = path.join(root, "workflow.json");
    const blankWorkflowTarget = path.join(root, "blank-workflow.json");
    const whitespaceWorkflowTarget = path.join(root, "whitespace-workflow.json");
    const malformedTarget = path.join(root, "malformed.json");

    expect(main(["record-stage", stageTarget, "release-discovery", "7"])).toBe("");
    expect(readFailureRecord(stageTarget)).toMatchObject({
      stage: "release-discovery",
      status: 7,
    });
    expect(main(["record-stage"])).toBe("");
    expect(
      main(
        ["record-workflow", workflowTarget, "release-workflow", "not-an-integer"],
        () => JSON.stringify({
          databaseId: 17,
          jobs: [{ name: "Publish", conclusion: "failure", steps: [] }],
        }),
      ),
    ).toBe("");
    expect(readFailureRecord(workflowTarget)).toMatchObject({
      stage: "release-workflow",
      status: null,
      workflow_run: {
        database_id: 17,
        failed_steps: [{ job: "Publish", step: "" }],
      },
    });
    expect(
      main(
        ["record-workflow", blankWorkflowTarget, "release-workflow", ""],
        () => "{}",
      ),
    ).toBe("");
    expect(readFailureRecord(blankWorkflowTarget)).toMatchObject({
      stage: "release-workflow",
      status: null,
    });
    expect(
      main(
        ["record-workflow", whitespaceWorkflowTarget, "release-workflow", "  "],
        () => "{}",
      ),
    ).toBe("");
    expect(readFailureRecord(whitespaceWorkflowTarget)).toMatchObject({
      stage: "release-workflow",
      status: null,
    });
    expect(
      main(["record-workflow", malformedTarget], () => "{not-json"),
    ).toBe("");
    expect(readFailureRecord(malformedTarget)).toMatchObject({
      stage: "",
      workflow_run: { failed_steps: [] },
    });
    const scalarTarget = path.join(root, "scalar-input.json");
    expect(main(["record-workflow", scalarTarget], () => "null")).toBe("");
    expect(readFailureRecord(scalarTarget)).toMatchObject({
      workflow_run: { failed_steps: [] },
    });
    expect(main(["record-workflow"], () => "{}")).toBe("");
  });

  it("records a piped gate verdict and routes the pre-build analyzer's advance (pm-9748lr)", async () => {
    const root = await fixtureRoot();
    const sealed = "c".repeat(40);
    const current = "d".repeat(40);
    const advancedTarget = path.join(root, "advanced.json");
    const verdict = JSON.stringify({ ok: false, reason: "main branch summary does not match the release candidate SHA", default_branch_advanced: { candidate_sha: sealed, current_sha: current } });
    expect(main(["record-gate", advancedTarget, ANALYZER_GATE_ID, "1"], () => verdict)).toBe("");
    expect(readFailureRecord(advancedTarget)).toMatchObject({ kind: "default_branch_advanced", stage: DEFAULT_BRANCH_ADVANCED_STAGE, sealed_sha: sealed, current_sha: current });
    const refusedTarget = path.join(root, "refused.json");
    expect(main(["record-gate", refusedTarget, ANALYZER_GATE_ID, "1"], () => JSON.stringify({ ok: false, releasable: false, reason: "no analyzer evidence" }))).toBe("");
    expect(readFailureRecord(refusedTarget)).toMatchObject({ stage: ANALYZER_GATE_ID, status: 1, stdout: expect.stringContaining("no analyzer evidence") });
    expect(main(["record-gate"], () => "")).toBe("");
  });

  it("negative control: the rendered cause tracks the recorded verdict", async () => {
    const root = await fixtureRoot();
    const first = path.join(root, "first.json");
    const second = path.join(root, "second.json");
    recordGateFailure(
      { gate: "sentry-telemetry-gate", status: 1, stdout: sentryVerdict(["PM-CLI-2X"]) },
      first,
    );
    recordGateFailure(
      { gate: "hosted-analysis", status: 3, stdout: sentryVerdict(["PM-CLI-99"]) },
      second,
    );

    expect(renderFailureOutputs(first)).not.toBe(renderFailureOutputs(second));
    expect(renderFailureOutputs(second)).toContain("PM-CLI-99");
    expect(renderFailureOutputs(second)).toContain("failure_stage=hosted-analysis");
  });
});
