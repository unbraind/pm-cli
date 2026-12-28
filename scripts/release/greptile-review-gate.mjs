#!/usr/bin/env node

/**
 * Greptile review gate.
 *
 * Runs the Greptile CLI code reviewer over the current branch (vs its base) as a
 * local CI/CD quality gate and fails when Greptile reports findings. The gate is
 * best-effort: when the Greptile CLI is missing or not authenticated (for example
 * in GitHub Actions, which has no Greptile token), it skips gracefully with a
 * non-failing result so it never blocks environments that cannot run it. The
 * Greptile GitHub App still reviews pull requests independently; this gate brings
 * the same review into the local pipeline so regressions are caught before push.
 *
 * Usage:
 *   node scripts/release/greptile-review-gate.mjs [--json] [--base <branch>|--branch <branch>]
 *     [--report-only] [--timeout-ms 600000]
 */
import { spawnSync } from "node:child_process";
import { commandFor, flagBool, flagString, parseFlags } from "./utils.mjs";

const GREPTILE = commandFor("greptile");
const DEFAULT_TIMEOUT_MS = 600000;
const CLEAN_REVIEW_PATTERN = /no review comments\.?$/i;
// Greptile 4 also ends a review that had no file to look at with the clean-review
// sentence and exit status 0. This is then its entire output, so a review that
// quotes these lines in its summary does not match.
const NOTHING_REVIEWED_PATTERN =
  /^(?:Review tier: [^\r\n]*\s+)?Greptile Summary\r?\nNo reviewable files found\.\r?\nNo review comments\.$/u;
const REVIEW_UNAVAILABLE_PATTERN =
  /^(?:error:\s*)?(?:free_reviews_limit_reached\.?$|you've used (?:all \d+ trial reviews?|your trial review limit) for this account\.)/imu;

function parseGateOptions(argv) {
  const { flags } = parseFlags(argv);
  const parsedTimeoutMs = Number.parseInt(
    flagString(flags, "timeout-ms", String(DEFAULT_TIMEOUT_MS)),
    10,
  );
  return {
    help: flags.get("help") || flags.get("h"),
    outputJson: flagBool(flags, "json", false),
    reportOnly: flagBool(flags, "report-only", false),
    base: flagString(flags, "base", flagString(flags, "branch", "")),
    timeoutMs:
      Number.isFinite(parsedTimeoutMs) && parsedTimeoutMs > 0
        ? parsedTimeoutMs
        : DEFAULT_TIMEOUT_MS,
  };
}

/** Run a Greptile subcommand, capturing output and never throwing on failure. */
function runGreptile(args, timeoutMs) {
  const result = spawnSync(GREPTILE, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutMs,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    timedOut: result.error?.code === "ETIMEDOUT",
    spawnFailed:
      result.error !== undefined && result.error.code !== "ETIMEDOUT",
  };
}

/** Emit the gate result in the requested format and exit accordingly. */
function report(outputJson, payload, exitCode) {
  if (outputJson) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else if (payload.skipped) {
    console.log(`Greptile review gate skipped: ${payload.reason}`);
  } else if (payload.ok) {
    console.log("Greptile review gate passed: no findings.");
  } else {
    console.error(`Greptile review gate failed: ${payload.reason}`);
    if (typeof payload.review === "string" && payload.review.length > 0) {
      console.error(payload.review);
    }
  }
  process.exitCode = exitCode;
}

/** Name the reason why Greptile judged nothing, or return undefined for a review that ran. */
function findSkipReason(review, output, clean, timeoutMs) {
  if (review.timedOut) return `greptile review timed out after ${timeoutMs}ms`;
  if (review.status === 0) {
    return clean && NOTHING_REVIEWED_PATTERN.test(review.stdout.trim())
      ? "greptile found no reviewable files"
      : undefined;
  }
  // Only a review that never ran says so on stderr and fails; a finished one can quote the same sentence.
  if (REVIEW_UNAVAILABLE_PATTERN.test(review.stderr)) {
    return "greptile free review quota exhausted";
  }
  return output.length === 0 || clean
    ? `greptile review did not complete (exit ${review.status ?? "null"})`
    : undefined;
}

/** Turn the finished Greptile process into the gate's result. */
function judgeReview(review, timeoutMs) {
  const output = `${review.stdout}\n${review.stderr}`.trim();
  // Greptile writes the clean-review sentinel to stdout. Stderr can carry
  // progress or warning text and must not turn a clean review into findings.
  const clean = CLEAN_REVIEW_PATTERN.test(review.stdout.trim());
  const skipReason = findSkipReason(review, output, clean, timeoutMs);
  if (skipReason !== undefined) {
    return { ok: true, skipped: true, reason: skipReason };
  }
  if (clean) return { ok: true, skipped: false, findings: 0, review: output };
  const exit = review.status === 0 ? "" : ` before exiting ${review.status ?? "null"}`;
  return { ok: false, skipped: false, reason: `greptile reported review findings${exit}`, review: output };
}

function main() {
  const options = parseGateOptions(process.argv.slice(2));
  if (options.help) {
    console.log(
      "Usage: node scripts/release/greptile-review-gate.mjs [--json] [--base <branch>|--branch <branch>] [--report-only] [--timeout-ms 600000]",
    );
    return;
  }

  // Skip gracefully when Greptile is unavailable or unauthenticated so the gate
  // never blocks CI environments without a Greptile token.
  const whoami = runGreptile(["whoami"], 60000);
  if (whoami.spawnFailed) {
    report(
      options.outputJson,
      { ok: true, skipped: true, reason: "greptile CLI not installed" },
      0,
    );
    return;
  }
  if (whoami.status !== 0) {
    report(
      options.outputJson,
      { ok: true, skipped: true, reason: "greptile CLI not authenticated" },
      0,
    );
    return;
  }

  // A saved `review.layout` setting would change the text that is judged below.
  const reviewArgs = ["review", "--agent", "--layout", "comments"];
  if (options.base.length > 0) {
    // Greptile 4 names the comparison branch `--target-branch` and refuses the
    // `--branch` of earlier versions; this script keeps accepting both of its own names.
    reviewArgs.push("--target-branch", options.base);
  }
  const verdict = judgeReview(
    runGreptile(reviewArgs, options.timeoutMs),
    options.timeoutMs,
  );
  report(options.outputJson, verdict, verdict.ok || options.reportOnly ? 0 : 1);
}

main();
