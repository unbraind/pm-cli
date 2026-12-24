/**
 * Watch the publish run and start again the jobs GitHub gave no runner (pm-2ispk7).
 *
 * A hosted runner shortage makes GitHub cancel a job it could not place within
 * about 15 minutes. The run then fails although no step of that job ran, so the
 * job judged nothing. This script re-runs exactly those jobs of the
 * run it is watching, a bounded number of times. Any other failure, and a run
 * somebody cancelled, ends the watch at once with exit status 1, so the caller
 * records it.
 *
 * Every decision follows from one look at the run as GitHub shows it then.
 * Nothing seen earlier is trusted except the number of the attempt this script
 * asked for, because GitHub can go on showing the one before for a while.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

/** How often one watched run may be started again. */
export const MAX_RUNNER_RETRIES = 3;

/** Wait before starting again; a shortage rarely ends within a minute. */
export const RUNNER_RETRY_DELAY_MS = 5 * 60_000;

/** Time between two looks at the run. */
export const LOOK_INTERVAL_MS = 30_000;

/** Looks GitHub may refuse in a row before the watch gives up. */
export const MAX_FAILED_LOOKS = 10;

/**
 * How long one watch may take, restarts included. The Auto Release job ends after 305 minutes, of which preparation
 * may use 60 and recording the outcome 10; the jobs of the watched run and their queues fit into the rest.
 */
export const WATCH_LIMIT_MS = 235 * 60_000;

/** Time a restarted run may need. With less left it could still pass after this watch had reported a failure. */
export const RESTART_NEEDS_MS = 60 * 60_000;

/** Run bounded, non-shell GitHub CLI calls. */
function callGithub(args) {
  return execFileSync("gh", args, { encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] });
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

/** The text of a failed call. */
function reasonOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** What one look says about the watched run: it goes on, passed, failed, or lacks only a runner. */
function judge(run, { requestedAttempt }) {
  if (run?.status !== "completed" || run.attempt < requestedAttempt) return "going on";
  if (run.conclusion === "success") return "passed";
  return failedOnlyWithoutRunner(run) ? "unplaced" : "failed";
}

/** One line for the job log about an attempt and its unfinished jobs. */
function describe({ attempt, status, conclusion, jobs }) {
  const unfinished = (jobs ?? []).filter((job) => job?.status !== "completed").map((job) => `${job?.name} (${job?.status})`);
  return [`Attempt ${attempt}: ${conclusion || status}`, ...unfinished].join(", ");
}

/** The watch of one run: what it still has to remember between two looks. */
class ReleaseRunWatch {
  /** @param {{ runId: string, github: Function, clock: () => number, write: (line: string) => void, endsAt: number }} host */
  constructor(host) {
    Object.assign(this, host, { requestedAttempt: 0, restarts: 0, failedLooks: 0, lookedAt: undefined, shortage: undefined, said: undefined });
  }

  /** Read the run once. A refused look says nothing about the run, so it changes nothing but the count of them. */
  look() {
    // What GitHub answers is at least as old as the beginning of the call.
    this.lookedAt = this.clock();
    try {
      const run = JSON.parse(this.github(["run", "view", this.runId, "--json", "attempt,status,conclusion,jobs"]));
      this.failedLooks = 0;
      this.say(describe(run));
      return run;
    } catch (error) {
      this.failedLooks += 1;
      this.say(`Could not read the run: ${reasonOf(error)}`);
      return undefined;
    }
  }

  /** Write a line unless it repeats the last one. */
  say(line) {
    if (line !== this.said) this.write(line);
    this.said = line;
  }

  /** Why nothing may start again now, or undefined. */
  exhausted() {
    if (this.restarts === MAX_RUNNER_RETRIES) return "No restart is left.";
    return this.endsAt - this.clock() < RESTART_NEEDS_MS ? "Too little time is left to follow another attempt." : undefined;
  }

  /**
   * Start the jobs without a runner again once every look up to one that began after the delay found the same shortage. Return
   * false if nothing may start again then: an accepted restart whose answer was lost has the same delay to show.
   */
  restartWhenDue(run) {
    if (this.shortage?.attempt !== run.attempt) {
      this.shortage = { attempt: run.attempt, due: this.clock() + RUNNER_RETRY_DELAY_MS };
      this.write(`No hosted runner for: ${run.jobs.filter(endedWithoutRunner).map((job) => job.name).join(", ")}`);
      return true;
    }
    if (this.lookedAt < this.shortage.due) return true;
    const reason = this.exhausted();
    if (reason !== undefined) {
      this.write(reason);
      return false;
    }
    this.shortage = undefined;
    this.restarts += 1;
    this.write(`Starting them again (${this.restarts} of ${MAX_RUNNER_RETRIES})`);
    this.restart(run.attempt);
    return true;
  }

  /** Request the restart. A refused request counts too; the next looks show whether GitHub accepted it all the same. */
  restart(attempt) {
    try {
      this.github(["run", "rerun", this.runId, "--failed"]);
      this.requestedAttempt = attempt + 1;
    } catch (error) {
      this.write(`Could not start the run again: ${reasonOf(error)}`);
    }
  }
}

/**
 * Watch one run, start jobs without a runner again, and return 0 when it
 * passed or 1. Nothing starts again within the last hour, and the last look
 * begins at the very end of the time, so the caller can still record what
 * happened before its own job ends.
 */
export async function watchReleaseRun({ runId, github = callGithub, wait = sleep, clock = Date.now, write = (line) => console.log(line) }) {
  if (!/^\d+$/u.test(runId ?? "")) throw new Error("Usage: watch-release-run.mjs <run id>");
  const endsAt = clock() + WATCH_LIMIT_MS;
  const watch = new ReleaseRunWatch({ runId, github, clock, write, endsAt });
  for (;;) {
    const lastLook = clock() >= endsAt;
    const run = watch.look();
    const verdict = judge(run, watch);
    if (verdict === "passed") return 0;
    if (verdict === "failed" || watch.failedLooks === MAX_FAILED_LOOKS || lastLook) return 1;
    if (verdict === "unplaced" && !watch.restartWhenDue(run)) return 1;
    if (verdict === "going on" && run !== undefined) watch.shortage = undefined;
    await wait(Math.max(0, Math.min(LOOK_INTERVAL_MS, endsAt - clock())));
  }
}

/* c8 ignore next 3 -- the entrypoint guard; the spec also runs the real script as a child process. */
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await watchReleaseRun({ runId: process.argv[2] });
}
