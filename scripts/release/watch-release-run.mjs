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

/**
 * How long one watch may take, restarts included. The Auto Release job ends after 305 minutes, of which preparation
 * may use 60 and recording the outcome 10; the jobs of the watched run and their queues fit into the rest.
 */
export const WATCH_LIMIT_MS = 235 * 60_000;

/** GitHub shows a requested attempt within seconds; look for it for at most five minutes. */
const ATTEMPT_LOOK_DELAY_MS = 20_000;
const MAX_ATTEMPT_LOOKS = 15;

/** Run bounded, non-shell GitHub CLI calls. */
function github(args) {
  return execFileSync("gh", args, { encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] });
}

/** Follow the run to its end in the job log, or until the time is up, and return the exit status. */
function follow(runId, timeout) {
  return spawnSync("gh", ["run", "watch", runId, "--compact", "--exit-status", "--interval", "30"], { stdio: "inherit", timeout }).status ?? 1;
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

/** Wait until GitHub shows the requested attempt; before that, a watch would return the result of the one before. */
async function awaitNewAttempt(view, attempt, { wait, timeLeft }) {
  for (let looks = 0; looks < MAX_ATTEMPT_LOOKS && timeLeft() > ATTEMPT_LOOK_DELAY_MS && view().attempt === attempt; looks += 1) await wait(ATTEMPT_LOOK_DELAY_MS);
}

/**
 * Start the jobs without a runner again after a wait. Somebody may start the
 * run again during it, and a first look can miss a job, so the run is judged
 * again right before the request. Returns the restarts requested: none when a
 * newer attempt is there to watch, undefined when the run failed for good or
 * the time is up.
 */
async function startAgain({ runId, restart, read, wait, write, timeLeft }) {
  const view = () => JSON.parse(read(["run", "view", runId, "--json", "attempt,status,conclusion,jobs"]));
  const run = view();
  if (!failedOnlyWithoutRunner(run)) return undefined;
  const names = run.jobs.filter(endedWithoutRunner).map((job) => job.name).join(", ");
  write(`No hosted runner for: ${names}. Starting them again after a wait (${restart} of ${MAX_RUNNER_RETRIES}).`);
  await wait(RUNNER_RETRY_DELAY_MS);
  const again = view();
  if (again.attempt !== run.attempt) return 0;
  if (timeLeft() <= 0 || !failedOnlyWithoutRunner(again)) return undefined;
  read(["run", "rerun", runId, "--failed"]);
  await awaitNewAttempt(view, again.attempt, { wait, timeLeft });
  return 1;
}

/**
 * Watch one run, start jobs without a runner again, and return the last exit
 * status. Nothing starts again once the time is up, so the caller can still
 * record what happened before its own job ends.
 */
export async function watchReleaseRun({ runId, read = github, watch = follow, wait = sleep, clock = Date.now, write = (line) => console.log(line) }) {
  if (!/^\d+$/u.test(runId ?? "")) throw new Error("Usage: watch-release-run.mjs <run id>");
  const endsAt = clock() + WATCH_LIMIT_MS;
  const timeLeft = () => endsAt - clock();
  let restarts = 0;
  for (;;) {
    const status = watch(runId, Math.max(1, timeLeft()));
    if (status === 0 || restarts === MAX_RUNNER_RETRIES || timeLeft() <= RUNNER_RETRY_DELAY_MS) return status;
    try {
      const requested = await startAgain({ runId, restart: restarts + 1, read, wait, write, timeLeft });
      if (requested === undefined) return status;
      restarts += requested;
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
