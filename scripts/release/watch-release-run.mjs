/**
 * Watch the publish run and start again the jobs GitHub gave no runner (pm-2ispk7).
 *
 * A hosted runner shortage makes GitHub cancel a job it could not place within
 * about 15 minutes. The run then fails although no step of it ran, so nothing
 * about the candidate was judged. This script re-runs exactly those jobs of the
 * run it is watching, a bounded number of times. Any other failure, and a run
 * somebody cancelled, ends the watch at once with the exit status `gh run
 * watch` reported, so the caller records it as before.
 */
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

/** How often one watched run may be started again. */
export const MAX_RUNNER_RETRIES = 3;

/** Wait before starting again; a shortage rarely ends within a minute. */
export const RUNNER_RETRY_DELAY_MS = 5 * 60_000;

/** Run bounded, non-shell GitHub CLI calls. */
function github(args) {
  return execFileSync("gh", args, { encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] });
}

/** Follow the run to its end in the job log and return the exit status. */
function follow(runId) {
  return spawnSync("gh", ["run", "watch", runId, "--compact", "--exit-status", "--interval", "30"], { stdio: "inherit" }).status ?? 1;
}

/**
 * True when a job ended without a runner: GitHub cancels it before its first
 * step. A job that ran at least one step was placed, whatever ended it.
 */
export function endedWithoutRunner(job) {
  return job?.conclusion === "cancelled" && Array.isArray(job.steps) && job.steps.length === 0;
}

/**
 * True when a finished run failed only because jobs got no runner. A run
 * somebody cancels ends its waiting jobs the same way, but is itself concluded
 * `cancelled` rather than `failure`, and must stay stopped.
 */
export function failedOnlyWithoutRunner(run) {
  if (run?.status !== "completed" || run.conclusion !== "failure" || !Array.isArray(run.jobs)) return false;
  const unsuccessful = run.jobs.filter((job) => !["success", "skipped", "neutral"].includes(job?.conclusion));
  return unsuccessful.length > 0 && unsuccessful.every(endedWithoutRunner);
}

/**
 * Watch one run, start jobs without a runner again, and return the last exit
 * status. Somebody may start the run again during the wait, and a first look can
 * miss a job, so the run is judged again right before the request: a newer
 * attempt is watched instead, and a step that failed after all ends the watch.
 */
export async function watchReleaseRun({ runId, read = github, watch = follow, wait = sleep, write = (line) => console.log(line) }) {
  if (!/^\d+$/u.test(runId ?? "")) throw new Error("Usage: watch-release-run.mjs <run id>");
  let retries = 0;
  for (;;) {
    const status = watch(runId);
    if (status === 0 || retries === MAX_RUNNER_RETRIES) return status;
    const view = () => JSON.parse(read(["run", "view", runId, "--json", "attempt,status,conclusion,jobs"]));
    try {
      const run = view();
      if (!failedOnlyWithoutRunner(run)) return status;
      const names = run.jobs.filter(endedWithoutRunner).map((job) => job.name).join(", ");
      write(`No hosted runner for: ${names}. Starting them again after a wait (${retries + 1} of ${MAX_RUNNER_RETRIES}).`);
      await wait(RUNNER_RETRY_DELAY_MS);
      const now = view();
      if (now.attempt !== run.attempt) continue;
      if (!failedOnlyWithoutRunner(now)) return status;
      read(["run", "rerun", runId, "--failed"]);
      retries += 1;
      // The run still reads as completed for a moment after the request.
      await wait(20_000);
    } catch (error) {
      write(`Could not start the run again: ${error instanceof Error ? error.message : String(error)}`);
      return status;
    }
  }
}

/* c8 ignore next 3 -- the entrypoint guard; the spec also runs the real script as a child process. */
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await watchReleaseRun({ runId: process.argv[2] });
}
