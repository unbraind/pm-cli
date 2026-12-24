#!/usr/bin/env node
/**
 * @module release-failure-record
 *
 * Records and renders the structured failure document that lets the blocked
 * Auto Release alert name the cause a run actually produced.
 *
 * The blocker issue previously derived its cause from four preflight
 * environment booleans, so it could only name a missing secret and reported a
 * fixed "inspect the logs" string for every failure where the pipeline had in
 * fact run and a gate had returned a verdict. The verdict was on standard
 * output at the moment the runner raised, and was discarded.
 *
 * This module keeps that verdict. The gate runner writes a document naming the
 * failing gate, its exit status and its captured output; the workflow renders
 * the alert from the document. Classification reads structured fields only —
 * matching patterns against log or message prose is deliberately out of scope,
 * because this project has already ruled that enforcement reads contracts and
 * never prose.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { endedWithoutRunner } from "./watch-release-run.mjs";

/** Schema tag stored on every document so a reader can reject foreign shapes. */
export const RECORD_SCHEMA = "release-failure-record/1";

/** Captured gate output is bounded so an alert body stays within issue limits. */
export const MAX_CAPTURE_CHARS = 4000;

/** Blocking identifiers rendered into the one-line cause. */
export const MAX_RENDERED_BLOCKERS = 8;
/** Most claiming items named for one blocker; the rest are counted. */
export const MAX_RENDERED_CLAIM_ITEMS = 3;
/** Longest single blocker summary a record keeps. */
export const MAX_BLOCKER_SUMMARY_CHARS = 240;

function boundedText(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length <= MAX_CAPTURE_CHARS) {
    return text;
  }
  return `${text.slice(0, MAX_CAPTURE_CHARS)}[truncated]`;
}

function trimmedString(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Write the failure document for a gate that exited non-zero.
 *
 * Returns the document when a target path was supplied, and null when the
 * environment declared none, so local gate runs stay side-effect free.
 */
export function recordGateFailure(failure, recordPath) {
  const target = trimmedString(recordPath ?? process.env.RELEASE_FAILURE_RECORD);
  if (target === "") {
    return null;
  }
  // Read from the whole verdict before the capture is clipped: a verdict
  // longer than the capture bound no longer parses, and the cause would then
  // lose every blocker it names.
  const verdict = parseGateVerdict(failure?.stdout);
  const advance = analyzerGateDefaultBranchAdvance(failure?.gate, verdict);
  if (advance !== null) {
    return recordDefaultBranchAdvanced(advance, target);
  }
  const blockers = collectBlockingSummaries(verdict);
  const document = {
    schema: RECORD_SCHEMA,
    stage: trimmedString(failure?.gate),
    status: Number.isInteger(failure?.status) ? failure.status : null,
    blocking: blockers
      .slice(0, MAX_RENDERED_BLOCKERS)
      .map((blocker) => blocker.slice(0, MAX_BLOCKER_SUMMARY_CHARS)),
    blocking_total: blockers.length,
    stdout: boundedText(failure?.stdout),
    stderr: boundedText(failure?.stderr),
  };
  mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  writeFileSync(target, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  return document;
}

/**
 * Select failed jobs and steps from GitHub's structured workflow-run payload.
 *
 * Names are presentation fields, but classification is based exclusively on
 * each job and step's declared `conclusion`. Log text and error prose never
 * participate in the decision.
 */
export function collectWorkflowFailureSummaries(run) {
  const summaries = [];
  const jobs = Array.isArray(run?.jobs) ? run.jobs : [];
  for (const job of jobs) {
    const neverStarted = endedWithoutRunner(job);
    if (job === null || typeof job !== "object" || (job.conclusion !== "failure" && !neverStarted)) {
      continue;
    }
    const jobName = trimmedString(job.name);
    if (jobName === "") {
      continue;
    }
    if (neverStarted) {
      summaries.push({ job: jobName, step: "", never_started: true });
      continue;
    }
    const failedSteps = (Array.isArray(job.steps) ? job.steps : []).filter(
      (step) =>
        step !== null &&
        typeof step === "object" &&
        step.conclusion === "failure" &&
        trimmedString(step.name) !== "",
    );
    if (failedSteps.length === 0) {
      summaries.push({ job: jobName, step: "" });
      continue;
    }
    for (const step of failedSteps) {
      summaries.push({ job: jobName, step: trimmedString(step.name) });
    }
  }
  return summaries;
}

/** Write a downstream GitHub workflow failure from its structured run payload. */
export function recordWorkflowFailure(failure, recordPath) {
  const target = trimmedString(recordPath ?? process.env.RELEASE_FAILURE_RECORD);
  if (target === "") {
    return null;
  }
  const run =
    failure?.run !== null && typeof failure?.run === "object" ? failure.run : {};
  const databaseId = Number.isInteger(run.databaseId) ? run.databaseId : null;
  const document = {
    schema: RECORD_SCHEMA,
    kind: "workflow",
    stage: trimmedString(failure?.stage),
    status: Number.isInteger(failure?.status) ? failure.status : null,
    workflow_run: {
      database_id: databaseId,
      status: trimmedString(run.status),
      conclusion: trimmedString(run.conclusion),
      head_sha: trimmedString(run.headSha),
      head_branch: trimmedString(run.headBranch),
      event: trimmedString(run.event),
      failed_steps: collectWorkflowFailureSummaries(run),
    },
  };
  mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  writeFileSync(target, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  return document;
}

/** Stage recorded when the default branch advanced past a sealed candidate (pm-td81nb). */
export const DEFAULT_BRANCH_ADVANCED_STAGE = "default-branch-advanced";

function commitSha(value) {
  return typeof value === "string" && /^[a-f\d]{40}$/u.test(value) ? value : null;
}

/**
 * Write the failure document for a push the remote refused because the default
 * branch advanced after this run captured its candidate commit.
 *
 * That cause is expected and recoverable by preparing a fresh candidate, so it
 * gets its own stage instead of the generic producer-binding-or-push one. The
 * sealed candidate's source commit and the default branch head read after the
 * refusal are kept as structured fields; an unreadable head is recorded as
 * null, never guessed.
 */
export function recordDefaultBranchAdvanced(advance, recordPath) {
  const target = trimmedString(recordPath ?? process.env.RELEASE_FAILURE_RECORD);
  if (target === "") {
    return null;
  }
  const document = {
    schema: RECORD_SCHEMA,
    kind: "default_branch_advanced",
    stage: DEFAULT_BRANCH_ADVANCED_STAGE,
    status: 1,
    sealed_sha: commitSha(advance?.sealedSha),
    current_sha: commitSha(advance?.currentSha),
  };
  mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  writeFileSync(target, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  return document;
}

/** Gate whose verified head mismatch is routed to re-preparation (pm-9748lr). */
export const ANALYZER_GATE_ID = "hosted-analysis-gate";

/**
 * Read the analyzer gate's verified default-branch advance from its verdict.
 *
 * Only the hosted analyzer gate's structured `default_branch_advanced` field
 * counts, and only with two distinct full commit SHAs. Every other gate and
 * every other analyzer refusal keeps its own stage, so it never re-prepares.
 * The gate still refused, so the candidate never publishes.
 */
function analyzerGateDefaultBranchAdvance(gate, verdict) {
  if (trimmedString(gate) !== ANALYZER_GATE_ID || verdict?.ok !== false) {
    return null;
  }
  const advance = verdict.default_branch_advanced;
  const sealedSha = commitSha(advance?.candidate_sha);
  const currentSha = commitSha(advance?.current_sha);
  if (sealedSha === null || currentSha === null || sealedSha === currentSha) {
    return null;
  }
  return { sealedSha, currentSha };
}

function describeDefaultBranchAdvanced(document, stage) {
  const sealed = commitSha(document.sealed_sha) ?? "an unrecorded commit";
  const current = commitSha(document.current_sha) ?? "a head that could not be read";
  return {
    stage,
    cause: `The default branch advanced from ${sealed} to ${current} after this run captured its candidate. The sealed candidate is never rebased; a fresh candidate must be prepared from the advanced branch.`,
  };
}

/** Parse a gate's captured stdout as its JSON verdict, or null when it is not one. */
export function parseGateVerdict(stdout) {
  const text = trimmedString(stdout);
  if (text === "") {
    return null;
  }
  try {
    const parsed = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function reasonsById(section) {
  const reasons = new Map();
  const rows = Array.isArray(section.blocking_reasons)
    ? section.blocking_reasons
    : [];
  for (const row of rows) {
    const id = trimmedString(row?.short_id);
    const reason = trimmedString(row?.reason);
    if (id !== "" && reason !== "") {
      reasons.set(id, reason);
    }
  }
  return reasons;
}

/** A count a row reports, or the fallback when the row reports none. */
function reportedCount(value, fallback) {
  return Number.isInteger(value) ? value : fallback;
}

/**
 * Name the claiming items of a row. With `openOnly`, a row that marks which
 * claimants are still being worked names those alone, so a closed claimant is
 * never called the owner. The omitted count comes from the totals the row
 * counted before it cut its items: `items_open_total` for the owners,
 * `items_total` for every claimant.
 */
function claimingItemIds(row, openOnly) {
  const items = Array.isArray(row?.items) ? row.items : [];
  const open = items.filter((item) => item?.terminal === false);
  const marked = openOnly && open.length > 0;
  const ids = (marked ? open : items)
    .map((item) => trimmedString(item?.id))
    .filter((id) => id !== "");
  const shown = ids.slice(0, MAX_RENDERED_CLAIM_ITEMS).join(", ");
  const total = marked
    ? reportedCount(row?.items_open_total, ids.length)
    : reportedCount(row?.items_total, ids.length);
  const omitted = total - Math.min(ids.length, MAX_RENDERED_CLAIM_ITEMS);
  return omitted > 0 ? `${shown} and ${omitted} more` : shown;
}

/** Say in words who answers for a blocking issue, or nothing for an undeclared claim. */
function describeClaim(row) {
  const claim = trimmedString(row?.claim);
  if (claim === "unjoined") {
    return "no tracked item joins it";
  }
  const ids = claimingItemIds(row, claim === "owned_open");
  if (ids === "") {
    return "";
  }
  if (claim === "owned_open") {
    return `owned by ${ids}`;
  }
  return claim === "claimed_fixed" ? `claimed fixed by ${ids}` : "";
}

function claimsById(section) {
  const claims = new Map();
  const rows = Array.isArray(section.blocking_claims)
    ? section.blocking_claims
    : [];
  for (const row of rows) {
    const id = trimmedString(row?.short_id);
    const claim = describeClaim(row);
    if (id !== "" && claim !== "") {
      claims.set(id, claim);
    }
  }
  return claims;
}

/**
 * Collect blocking identifiers from a gate verdict.
 *
 * Reads the declared `blocking_short_ids`, `blocking_reasons` and
 * `blocking_claims` fields of each top-level verdict section, so a cause names
 * the tracked item that owns or claims to have fixed a blocking issue. A
 * verdict that declares none of them yields nothing, which is the safe
 * degenerate case: the cause then names the gate alone.
 */
export function collectBlockingSummaries(verdict) {
  const summaries = [];
  for (const section of Object.values(verdict ?? {})) {
    if (section === null || typeof section !== "object") {
      continue;
    }
    const ids = Array.isArray(section.blocking_short_ids)
      ? section.blocking_short_ids
      : [];
    const reasons = reasonsById(section);
    const claims = claimsById(section);
    for (const entry of ids) {
      const id = trimmedString(entry);
      if (id === "") {
        continue;
      }
      const details = [reasons.get(id), claims.get(id)].filter(
        (detail) => detail !== undefined,
      );
      summaries.push(details.length === 0 ? id : `${id} (${details.join("; ")})`);
    }
  }
  return summaries;
}

function describeWorkflowFailureRecord(document, stage, exit) {
  const run = document.workflow_run;
  const runId = Number.isInteger(run?.database_id)
    ? ` run ${run.database_id}`
    : "";
  const rows = Array.isArray(run?.failed_steps) ? run.failed_steps : [];
  const failures = rows
    .map((row) => {
      const job = trimmedString(row?.job);
      const step = trimmedString(row?.step);
      if (job === "") return "";
      if (row.never_started === true) return `${job} (cancelled before its first step)`;
      return step === "" ? job : `${job} / ${step}`;
    })
    .filter((row) => row !== "")
    .slice(0, MAX_RENDERED_BLOCKERS);
  const failed = failures.length === 0 ? "" : ` Failed: ${failures.join(", ")}.`;
  return {
    stage,
    cause: `Workflow ${stage}${runId} failed with ${exit}.${failed}`,
  };
}

/**
 * The blockers a record names. A record written with its summary is read from
 * that summary; an older record, or one whose summary is not a list of text
 * with a matching count, is read from its captured verdict instead.
 */
function recordedBlockers(document) {
  const recorded = document?.blocking;
  const total = document?.blocking_total;
  if (
    Array.isArray(recorded) &&
    recorded.every((entry) => trimmedString(entry) !== "") &&
    Number.isInteger(total) &&
    total >= recorded.length
  ) {
    return {
      shown: recorded.slice(0, MAX_RENDERED_BLOCKERS).map((entry) => entry.trim()),
      total,
    };
  }
  const parsed = collectBlockingSummaries(parseGateVerdict(document?.stdout));
  return { shown: parsed.slice(0, MAX_RENDERED_BLOCKERS), total: parsed.length };
}

/**
 * Describe a failure document as a stage plus a single-line cause.
 *
 * Returns null when the document names no stage, so the caller falls back to
 * the preflight configuration detection it already performs.
 */
export function describeFailureRecord(document) {
  if (trimmedString(document?.schema) !== RECORD_SCHEMA) {
    return null;
  }
  const stage = trimmedString(document?.stage);
  if (stage === "") {
    return null;
  }
  const status = Number.isInteger(document?.status) ? document.status : null;
  const exit = status === null ? "an unreported status" : `status ${status}`;
  if (document?.kind === "workflow") {
    return describeWorkflowFailureRecord(document, stage, exit);
  }
  if (document?.kind === "default_branch_advanced") {
    return describeDefaultBranchAdvanced(document, stage);
  }
  const { shown, total } = recordedBlockers(document);
  const omitted = total - shown.length;
  const overflow = omitted > 0 ? ` and ${omitted} more` : "";
  const blocking =
    shown.length === 0 ? "" : ` Blocking: ${shown.join(", ")}${overflow}.`;
  return {
    stage,
    cause: `Gate ${stage} failed with ${exit}.${blocking}`,
  };
}

/** Read a failure document from disk, returning null when it is absent or malformed. */
export function readFailureRecord(recordPath) {
  const target = trimmedString(recordPath);
  if (target === "") {
    return null;
  }
  let raw;
  try {
    raw = readFileSync(target, "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Render GitHub Actions step outputs for a failure document.
 *
 * Emits nothing when no usable document exists, which is what keeps the
 * workflow's existing preflight fallback in charge of those cases.
 */
export function renderFailureOutputs(recordPath) {
  const described = describeFailureRecord(readFailureRecord(recordPath));
  if (described === null) {
    return "";
  }
  return `failure_stage=${singleLine(described.stage)}\nfailure_cause=${singleLine(described.cause)}\n`;
}

/**
 * Collapse line breaks into spaces: each output is one `key=value` line of
 * `$GITHUB_OUTPUT`, and a recorded reason may span lines (pm-changelog joins
 * several omission warnings with newlines).
 */
function singleLine(value) {
  return value.replace(/\s*[\r\n]+\s*/gu, " ");
}

function integerStatus(value) {
  if (
    typeof value !== "number" &&
    (typeof value !== "string" || value.trim() === "")
  ) {
    return null;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

/**
 * CLI entrypoint.
 *
 * `record-workflow <path> <stage> <status>` consumes a structured `gh run
 * view --json ...` response from standard input. `record-gate <path> <gate>
 * <status>` consumes a gate's captured verdict from standard input. The legacy
 * `<path>` form renders step outputs for the workflow.
 */
export function main(
  argv = process.argv.slice(2),
  /* c8 ignore next -- the workflow process exercises the real fd-0 transport;
   * unit tests inject deterministic stdin without replacing a process file descriptor. */
  readStandardInput = () => readFileSync(0, "utf8"),
) {
  if (argv[0] === "record-stage") {
    recordGateFailure(
      { gate: argv[2] ?? "", status: integerStatus(argv[3]) },
      argv[1] ?? "",
    );
    return "";
  }
  if (argv[0] === "record-gate") {
    // A gate run outside run-gates.mjs (the workflow's pre-build analyzer
    // check) pipes its captured verdict here, so it is classified the same way.
    recordGateFailure(
      {
        gate: argv[2] ?? "",
        status: integerStatus(argv[3]),
        stdout: readStandardInput(),
      },
      argv[1] ?? "",
    );
    return "";
  }
  if (argv[0] === "record-workflow") {
    const input = readStandardInput();
    let run = {};
    try {
      const parsed = JSON.parse(input);
      if (parsed !== null && typeof parsed === "object") {
        run = parsed;
      }
    } catch {
      run = {};
    }
    recordWorkflowFailure(
      { stage: argv[2] ?? "", status: integerStatus(argv[3]), run },
      argv[1] ?? "",
    );
    return "";
  }
  const rendered = renderFailureOutputs(argv[0] ?? "");
  process.stdout.write(rendered);
  return rendered;
}

/* c8 ignore start -- entrypoint guard is exercised through main() directly. */
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
/* c8 ignore stop */
