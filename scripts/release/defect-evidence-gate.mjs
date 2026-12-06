#!/usr/bin/env node
/**
 * @module scripts/release/defect-evidence-gate
 *
 * Enforces captured boundary evidence, versioned recurrence-family negative
 * controls, historical PM lineage, and structured evidence on new defects.
 * `--waiver-notice` instead fails while any time-bounded waiver is inside its
 * declared notice window or already expired, so a scheduled run can warn days
 * before an expiry blocks a release. It also judges the dependency advisory
 * waivers (pm-03q389), whose owners must be open tracker items, and the joins
 * between items and the observability issues they own (pm-23lmm5): a terminal
 * item may not leave a joined issue without a recorded disposition.
 */
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  analyzeDefectRecurrenceCoverage,
  buildDefectRecurrenceIndex,
  createAssuranceWorkspaceContext,
  evaluateBoundaryFixtures,
  evaluateDefectGateEvidence,
  evaluateObservabilityJoinEvidence,
  parseDefectRecurrencePolicy,
  parseObservabilityJoinPolicy,
  resolvePmRoot,
  sortWaiverNotices,
  waiverNoticeFor,
} from "../../dist/sdk/index.js";
import {
  evaluateWaivers,
  readRuntimePackages,
  readWaiverRegistry,
  runtimeFindings,
  WAIVERS_PATH,
  waiverSubject,
} from "./dependency-advisories/waivers.mjs";

function readScope(argv) {
  const args = new Set(argv);
  return {
    json: args.has("--json"),
    boundaryOnly: args.has("--boundary-only"),
    evidenceOnly: args.has("--evidence-only"),
    policyOnly: args.has("--policy-only"),
    negativeControl: args.has("--negative-control"),
    waiverNotice: args.has("--waiver-notice"),
  };
}

function assertContainedFixturePath(repositoryRoot, fixturePath, label) {
  const relativeFixturePath = path.relative(repositoryRoot, fixturePath);
  if (
    relativeFixturePath === "" ||
    relativeFixturePath.startsWith(`..${path.sep}`) ||
    relativeFixturePath === ".." ||
    path.isAbsolute(relativeFixturePath)
  ) {
    throw new TypeError(
      `Boundary fixture ${label} must stay inside the repository root.`,
    );
  }
}

async function readGateCorpus(repositoryRoot, providedPolicy) {
  const resolvedRepositoryRoot = await realpath(path.resolve(repositoryRoot));
  const [boundaryRegistry, storedRecurrencePolicy] = await Promise.all([
    readFile(path.join(resolvedRepositoryRoot, "config/boundary-fixtures.json"), "utf8").then(JSON.parse),
    readFile(path.join(resolvedRepositoryRoot, "config/defect-recurrence-policy.json"), "utf8")
      .then(JSON.parse)
      .then(parseDefectRecurrencePolicy),
  ]);
  const fixtureEntries = await Promise.all(
    boundaryRegistry.boundaries
      .filter((boundary) => typeof boundary.fixture_path === "string")
      .map(async (boundary) => {
        const requestedFixturePath = path.resolve(
          resolvedRepositoryRoot,
          boundary.fixture_path,
        );
        assertContainedFixturePath(
          resolvedRepositoryRoot,
          requestedFixturePath,
          boundary.fixture_path,
        );
        const resolvedFixturePath = await realpath(requestedFixturePath);
        assertContainedFixturePath(
          resolvedRepositoryRoot,
          resolvedFixturePath,
          boundary.fixture_path,
        );
        return [
          boundary.fixture_path,
          JSON.parse(await readFile(resolvedFixturePath, "utf8")),
        ];
      }),
  );
  return {
    boundaryRegistry,
    recurrencePolicy: providedPolicy ?? storedRecurrencePolicy,
    fixtureEntries,
  };
}

function boundaryFixtures(entries, negativeControl) {
  const fixtures = Object.fromEntries(entries);
  const firstFixturePath = entries[0]?.[0];
  if (negativeControl && firstFixturePath) {
    fixtures[firstFixturePath] = {
      ...fixtures[firstFixturePath],
      capture_source: "self_generated",
    };
  }
  return fixtures;
}

/** Load strict complete workspace input for policy gates; boundary-only checks need no tracker scan. */
async function resolveContext(repositoryRoot, boundaryOnly, providedContext) {
  if (boundaryOnly) return { items: [], terminal_statuses: ["closed", "canceled"] };
  if (providedContext) return providedContext;
  return createAssuranceWorkspaceContext(resolvePmRoot(repositoryRoot), {
    strict_read: true,
    include_history: false,
    resolve_tree: false,
  });
}

/** Validate registered historical seeds and the full recurrence population before bounding finding rows. */
function policyReport(recurrencePolicy, context) {
  const index = buildDefectRecurrenceIndex(recurrencePolicy, context.items);
  const knownItemIds = new Set(context.items.map((item) => item.id));
  const findings = recurrencePolicy.families.flatMap((family) => {
    const familyFindings = [];
    for (const itemId of family.historical_item_ids) {
      if (!knownItemIds.has(itemId)) {
        familyFindings.push({
          family_id: family.id,
          kind: "missing_historical_item",
          detail: `${family.id} refers to missing historical item ${itemId}.`,
        });
      }
    }
    return familyFindings;
  });
  const coverage = analyzeDefectRecurrenceCoverage(recurrencePolicy, context.items, { uncoveredOnly: true });
  for (const row of coverage.items) {
    findings.push({ item_id: row.item_id, kind: row.finding, detail: `Recurrence lineage ${row.lineage_id}: ${row.finding}.` });
  }
  const familyCounts = Object.fromEntries(
    [
      "production_defect",
      "nightly_regression",
      "scanner_finding",
      "review_caught_late",
    ].map((escapeClass) => [
      escapeClass,
      recurrencePolicy.families.filter((family) => family.escape_class === escapeClass).length,
    ]),
  );
  return {
    ok: findings.length === 0 && coverage.ok,
    coverage,
    family_count: recurrencePolicy.families.length,
    family_counts: familyCounts,
    indexed_item_count: index.build.items_indexed,
    policy_fingerprint: index.policy_fingerprint,
    findings,
  };
}

function selectedChecks(scope, boundaryReport, evidenceReport, recurrenceReport, joinReport) {
  return [
    ...(scope.evidenceOnly || scope.policyOnly
      ? []
      : [{ name: "boundary", ok: boundaryReport.ok }]),
    ...(scope.boundaryOnly || scope.policyOnly
      ? []
      : [
          { name: "defect_evidence", ok: evidenceReport.ok },
          { name: "observability_joins", ok: joinReport.ok },
        ]),
    ...(scope.boundaryOnly || scope.evidenceOnly
      ? []
      : [{ name: "recurrence_policy", ok: recurrenceReport.ok }]),
  ];
}

/** Name every finding and notice first: hosts keep only the head of failed output. */
function detailLines(result) {
  return [
    ...result.checks.flatMap((check) =>
      check.findings.map((finding) => `Finding [${check.name}] ${finding.detail}`),
    ),
    ...result.waiver_notices.map(
      (notice) =>
        `Waiver notice: ${notice.subject_id} expires ${notice.expires_at} (${notice.days_remaining} whole days left; owner ${notice.owner})`,
    ),
  ];
}

function renderResult(result, json) {
  if (json) return `${JSON.stringify(result, null, 2)}\n`;
  const findingCount = result.checks.reduce(
    (total, check) => total + check.findings.length,
    0,
  );
  return (
    [
      `${result.mode === "waiver_notice" ? "Waiver notice gate" : "Defect evidence gate"}: ${result.ok ? "PASS" : "FAIL"}`,
      ...detailLines(result),
      `Captured boundaries: ${result.boundary.evaluated ? `${result.boundary.captured_count}/${result.boundary.boundary_count}` : "not evaluated"}`,
      `Live boundary waivers: ${result.boundary.evaluated ? result.boundary.waived_count : "not evaluated"}`,
      `Governed terminal defects: ${result.defect_evidence.evaluated ? result.defect_evidence.governed_item_count : "not evaluated"}`,
      `Recurrence families: ${result.recurrence_policy.evaluated ? result.recurrence_policy.family_count : "not evaluated"}`,
      `Joined observability issues: ${result.observability_joins.evaluated ? `${result.observability_joins.join_count} (${result.observability_joins.pending_disposition_count} pending disposition)` : "not evaluated"}`,
      `Live dependency advisory waivers: ${result.dependency_advisory.evaluated ? result.dependency_advisory.waiver_count : "not evaluated"}`,
      `Findings: ${findingCount}`,
      `Waiver notices: ${result.waiver_notices.length}`,
    ].join("\n") + "\n"
  );
}

/** Evaluate captured boundaries only when the selected gate scope includes them. */
function boundaryReportForScope(scope, corpus, now) {
  if (scope.evidenceOnly || scope.policyOnly) {
    return {
      ok: true,
      evaluated: false,
      boundary_count: 0,
      captured_count: 0,
      waived_count: 0,
      waiver_notices: [],
      findings: [],
    };
  }
  return {
    ...evaluateBoundaryFixtures(
      corpus.boundaryRegistry,
      boundaryFixtures(corpus.fixtureEntries, scope.negativeControl),
      now,
    ),
    evaluated: true,
  };
}

/** Evaluate terminal defect evidence only when the selected scope includes it. */
function evidenceReportForScope(scope, evidenceItems, recurrencePolicy, terminalStatuses, now) {
  if (scope.boundaryOnly || scope.policyOnly) {
    return {
      ok: true,
      evaluated: false,
      governed_item_count: 0,
      classified_item_count: 0,
      class_counts: {},
      evidence_disposition_counts: {},
      waiver_notices: [],
      findings: [],
    };
  }
  return {
    ...evaluateDefectGateEvidence(
      evidenceItems,
      recurrencePolicy,
      terminalStatuses,
      now,
    ),
    evaluated: true,
  };
}

/**
 * Judge the joins between items and observability issues with the evidence
 * scope. The seeded negative-control item is terminal and joins an issue
 * without a disposition, so the control must fail this check too.
 */
/**
 * The statuses that mean dropped work. A context that names neither status
 * list is judged by the built-in ones, and their canceled status goes with
 * them. A context that names its own terminal statuses names its canceled
 * ones too, or has none.
 */
function canceledStatusesOf(context) {
  if (context.terminal_canceled_statuses !== undefined) {
    return context.terminal_canceled_statuses;
  }
  return context.terminal_statuses === undefined ? ["canceled"] : [];
}

async function joinReportForScope(scope, evidenceItems, repositoryRoot, providedPolicy, statuses) {
  if (scope.boundaryOnly || scope.policyOnly || scope.waiverNotice) {
    return {
      ok: true,
      evaluated: false,
      joined_item_count: 0,
      join_count: 0,
      dispositioned_join_count: 0,
      pending_disposition_count: 0,
      findings: [],
    };
  }
  // Read only when judged, so a scope that skips the joins needs no policy file.
  const joinPolicy = providedPolicy ?? parseObservabilityJoinPolicy(JSON.parse(
    await readFile(path.join(repositoryRoot, "config/observability-join-policy.json"), "utf8"),
  ));
  const system = joinPolicy.systems[0];
  const items = scope.negativeControl
    ? evidenceItems.map((item) => item.id !== "pm-negative-control" ? item : {
        ...item,
        observability_issues: [{ system: system.id, id: `${system.issue_id_prefix}0` }],
      })
    : evidenceItems;
  return {
    ...evaluateObservabilityJoinEvidence(
      items,
      joinPolicy,
      statuses.terminal,
      statuses.canceled,
    ),
    evaluated: true,
  };
}

/** Evaluate recurrence lineage only when the selected scope includes it. */
function recurrenceReportForScope(scope, recurrencePolicy, context) {
  if (scope.boundaryOnly || scope.evidenceOnly || scope.waiverNotice) {
    return {
      ok: true,
      evaluated: false,
      family_count: 0,
      family_counts: {},
      indexed_item_count: 0,
      policy_fingerprint: "",
      findings: [],
    };
  }
  const items = scope.negativeControl ? [...context.items,
    { id: "pm-recurrence-negative", dependencies: [{ id: "pm-recurrence-predecessor", kind: "recurs_from" }] },
    { id: "pm-recurrence-predecessor" },
  ] : context.items;
  return { ...policyReport(recurrencePolicy, { ...context, items }), evaluated: true };
}

/** Attach only selected report findings to the gate-level check receipt. */
function reportsWithFindings(scope, boundaryReport, evidenceReport, recurrenceReport, joinReport) {
  const findingsByName = {
    boundary: boundaryReport.findings,
    defect_evidence: evidenceReport.findings,
    observability_joins: joinReport.findings,
    recurrence_policy: recurrenceReport.findings,
  };
  return selectedChecks(scope, boundaryReport, evidenceReport, recurrenceReport, joinReport).map(
    (report) => ({ ...report, findings: findingsByName[report.name] }),
  );
}

/** Seed one advisory waiver an hour from expiry, owned by an open item, for the notice control. */
function advisoryNegativeControl(registry, now) {
  return {
    ...registry,
    waiver_notice_days: Math.max(registry.waiver_notice_days, 1),
    waivers: [...registry.waivers, {
      advisory: "GHSA-0000-0000-0000", package: "negative-control", versions: ["0.0.0"],
      owner: "pm-negativecontrol", reason: "Seeded inside the notice window.",
      expires_at: new Date(now.getTime() + 3_600_000).toISOString(),
    }],
  };
}

/**
 * Judge dependency advisory waivers without network access: the same validity,
 * expiry and runtime-graph rules the advisory gate applies, the declared notice
 * window, and an owner that must still be an open tracker item, so closing the
 * owner without retiring its waiver is reported.
 */
async function advisoryWaiverReport(repositoryRoot, scope, context, terminalStatuses, now) {
  if (!scope.waiverNotice) {
    return { ok: true, evaluated: false, waiver_count: 0, waiver_notices: [], findings: [] };
  }
  const stored = await readWaiverRegistry(repositoryRoot);
  const registry = scope.negativeControl ? advisoryNegativeControl(stored, now) : stored;
  const { live, notice_days: noticeDays, findings } = evaluateWaivers(registry, now.getTime());
  findings.push(...runtimeFindings(live, await readRuntimePackages(repositoryRoot)));
  const terminal = new Set(terminalStatuses);
  const open = new Set(context.items.filter((item) => !terminal.has(item.status)).map((item) => item.id));
  if (scope.negativeControl) open.add("pm-negativecontrol");
  const waiverNotices = [];
  for (const waiver of live) {
    if (!open.has(waiver.owner)) {
      findings.push({
        kind: "waiver_owner_not_open",
        subject_id: waiverSubject(waiver),
        detail: `${waiverSubject(waiver)} waiver in ${WAIVERS_PATH} is owned by ${waiver.owner}, which is not an open item; retire the waiver or re-own it.`,
      });
    }
    // A live waiver implies the registry, and so its notice window, is valid.
    const notice = waiverNoticeFor(waiverSubject(waiver), waiver.owner, waiver.expires_at, now.getTime(), noticeDays);
    if (notice !== undefined) waiverNotices.push(notice);
  }
  return { ok: findings.length === 0, evaluated: true, waiver_count: live.length, waiver_notices: waiverNotices, findings };
}

/**
 * Notice mode fails on waivers inside their window and on every boundary,
 * defect-evidence or advisory-waiver finding: a malformed, duplicate or invalid
 * record can hide an expiry, so filtering findings would let the warning pass
 * vacuously.
 */
function waiverNoticeChecks(boundaryReport, evidenceReport, advisoryReport) {
  return [
    ["boundary", boundaryReport],
    ["defect_evidence", evidenceReport],
    ["dependency_advisory", advisoryReport],
  ].map(([name, report]) => ({
    name,
    ok: report.findings.length === 0 && report.waiver_notices.length === 0,
    findings: report.findings,
  }));
}

/** Seed one waiver inside each notice window so notice mode must fail. */
function noticeNegativeControl(corpus, evidenceItems, now) {
  const expiresAt = new Date(now.getTime() + 3_600_000).toISOString();
  corpus.boundaryRegistry = {
    ...corpus.boundaryRegistry,
    waiver_notice_days: Math.max(corpus.boundaryRegistry.waiver_notice_days ?? 0, 1),
    boundaries: [...corpus.boundaryRegistry.boundaries, {
      id: "negative-control-waiver", producer: "negative control", consumer: "negative control",
      format: "negative control", waiver_reason: "Seeded inside the notice window.",
      waiver_owner: "pm-negative-control", waiver_expires_at: expiresAt,
    }],
  };
  corpus.recurrencePolicy = {
    ...corpus.recurrencePolicy,
    waiver_notice_days: Math.max(corpus.recurrencePolicy.waiver_notice_days ?? 0, 1),
  };
  return evidenceItems.map((item) => item.id !== "pm-negative-control" ? item : {
    ...item, escape_class: "production_defect",
    gate_evidence: { disposition: "explicit_waiver", owner: "pm-negative-control",
      waiver_reason: "Seeded inside the notice window.", waiver_expires_at: expiresAt },
  });
}

/** Add the scope's seeded negative-control item, then its notice waivers when requested. */
function evidenceItemsForScope(scope, corpus, context, now) {
  if (!scope.negativeControl) return context.items;
  const seededItems = [
    ...context.items,
    {
      id: "pm-negative-control",
      status: context.terminal_statuses?.[0] ?? "closed",
      type: "Issue",
      completed_at: new Date(Date.parse(corpus.recurrencePolicy.evidence_epoch) + 1).toISOString(),
    },
  ];
  return scope.waiverNotice ? noticeNegativeControl(corpus, seededItems, now) : seededItems;
}

/** Execute the gate with injectable tracker context and output sinks for tests and hosts. */
export async function main(argv = process.argv.slice(2), options = {}) {
  const repositoryRoot =
    options.repositoryRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const writeStdout = options.writeStdout ?? ((value) => process.stdout.write(value));
  const writeStderr = options.writeStderr ?? ((value) => process.stderr.write(value));
  const scope = readScope(argv);
  const now = options.now ?? new Date();
  if (
    [scope.boundaryOnly, scope.evidenceOnly, scope.policyOnly, scope.waiverNotice].filter(Boolean)
      .length > 1
  ) {
    writeStderr(
      "Select at most one of --boundary-only, --evidence-only, --policy-only, or --waiver-notice.\n",
    );
    return 2;
  }
  const corpus = await readGateCorpus(repositoryRoot, options.recurrencePolicy);
  const context = await resolveContext(repositoryRoot, scope.boundaryOnly, options.context);
  const evidenceItems = evidenceItemsForScope(scope, corpus, context, now);
  const boundaryReport = boundaryReportForScope(
    scope.waiverNotice ? { ...scope, negativeControl: false } : scope,
    corpus,
    now,
  );
  const terminalStatuses = context.terminal_statuses ?? ["closed", "canceled"];
  const evidenceReport = evidenceReportForScope(
    scope,
    evidenceItems,
    corpus.recurrencePolicy,
    terminalStatuses,
    now,
  );
  const joinReport = await joinReportForScope(
    scope,
    evidenceItems,
    repositoryRoot,
    options.observabilityJoinPolicy,
    { terminal: terminalStatuses, canceled: canceledStatusesOf(context) },
  );
  const recurrenceReport = recurrenceReportForScope(scope, corpus.recurrencePolicy, context);
  const advisoryReport = await advisoryWaiverReport(repositoryRoot, scope, context, terminalStatuses, now);
  const selectedReports = scope.waiverNotice
    ? waiverNoticeChecks(boundaryReport, evidenceReport, advisoryReport)
    : reportsWithFindings(scope, boundaryReport, evidenceReport, recurrenceReport, joinReport);
  const result = {
    ok: selectedReports.every((report) => report.ok),
    mode: scope.waiverNotice ? "waiver_notice" : "evidence",
    checks: selectedReports,
    waiver_notices: sortWaiverNotices([
      ...boundaryReport.waiver_notices,
      ...evidenceReport.waiver_notices,
      ...advisoryReport.waiver_notices,
    ]),
    boundary: boundaryReport,
    defect_evidence: evidenceReport,
    observability_joins: joinReport,
    recurrence_policy: recurrenceReport,
    dependency_advisory: advisoryReport,
  };
  writeStdout(renderResult(result, scope.json));
  return result.ok ? 0 : 1;
}

/* c8 ignore next 3 -- direct-entry wiring is exercised by repository provider execution. */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
