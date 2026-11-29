/**
 * Prepare one fresh release candidate after the default branch advanced past a
 * sealed one (pm-td81nb).
 *
 * A merge that lands while an automatic Auto Release run prepares its candidate
 * makes the atomic push refuse, by design: rebasing a sealed candidate would
 * publish a tree the gates never judged. The deterministic recovery is a new
 * candidate from the advanced default branch. This script dispatches it as its
 * own declared origin, at most once per UTC day, so it runs every pre-push gate
 * and the same-day guard again. A re-preparation never dispatches another one:
 * a second advance fails closed into the existing blocker issue.
 */
import { appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { completePages } from "./collect-release-reliability.mjs";

/** Declared trigger origin of a re-prepared candidate. */
export const RE_PREPARATION_ORIGIN = "re_preparation";

/** Automatic origins whose advanced-branch refusal is recovered without a human. */
const ELIGIBLE_ORIGINS = new Set(["native_schedule", "morning_dispatcher", "blocker_retry"]);

/** Run bounded, non-shell GitHub CLI calls; any API error fails the decision. */
function github(args) {
  return execFileSync("gh", args, { encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * Decide and, when allowed, dispatch the day's single re-preparation.
 *
 * The census lists every default-branch workflow_dispatch Auto Release run
 * created since the start of the current UTC day. Any default-branch run
 * already declared as a re-preparation, whatever its state, spends the day's
 * allowance; a dispatch on another branch is a workflow test and spends none,
 * and a run the job guard skipped (a non-publishing dispatch) attempted nothing.
 */
export function rePrepareRelease({ repository, origin, defaultBranch, now = new Date(), read = github }) {
  if (typeof repository !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u.test(repository)) {
    throw new Error("Invalid repository.");
  }
  if (typeof defaultBranch !== "string" || !/^[\w][\w./-]*$/u.test(defaultBranch)) throw new Error("Invalid default branch.");
  const day = now.toISOString().slice(0, 10);
  const result = { repository, origin: origin ?? null, day };
  if (!ELIGIBLE_ORIGINS.has(origin)) return { ...result, outcome: "not_eligible" };
  const query = new URLSearchParams({ event: "workflow_dispatch", branch: defaultBranch, created: `>=${day}T00:00:00Z`, per_page: "100" });
  const runs = completePages(read(["api", `repos/${repository}/actions/workflows/auto-release.yml/runs?${query}`, "--paginate", "--slurp"]), "workflow_runs");
  const previous = runs.find((run) => run.head_branch === defaultBranch && run.conclusion !== "skipped" && run.display_title === `Auto Release (${RE_PREPARATION_ORIGIN})`);
  if (previous !== undefined) return { ...result, outcome: "already_attempted", previous_run_id: previous.id };
  read([
    "workflow", "run", "auto-release.yml", "--repo", repository, "--ref", defaultBranch,
    "-f", "push=true", "-f", "dry_run=false", "-f", "telemetry_mode=off", "-f", `trigger_origin=${RE_PREPARATION_ORIGIN}`,
  ]);
  return { ...result, outcome: "dispatched" };
}

/**
 * Workflow entrypoint. The outcome is always written as a step output, as
 * `unavailable` when the census or dispatch failed, so the blocker issue can
 * say whether a fresh candidate is on its way.
 */
export function main(env = process.env, read = github) {
  let report;
  try {
    report = rePrepareRelease({ repository: env.GITHUB_REPOSITORY, origin: env.RELEASE_TRIGGER_ORIGIN, defaultBranch: env.DEFAULT_BRANCH, read });
  } catch (error) {
    report = { outcome: "unavailable", error: error instanceof Error ? error.message : String(error) };
  }
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `outcome=${report.outcome}\n`);
  return report;
}

/**
 * Command-line contract: print the report and return the exit status. An
 * unavailable census or dispatch exits 1 so the workflow step shows the
 * failure; every decided outcome exits 0.
 */
export function cli(env = process.env, read = github, write = (line) => console.log(line)) {
  const report = main(env, read);
  write(JSON.stringify(report));
  return report.outcome === "unavailable" ? 1 : 0;
}

/* c8 ignore next 3 -- the entrypoint guard; the spec also runs the real script as a child process. */
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = cli();
}
