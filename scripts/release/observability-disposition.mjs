#!/usr/bin/env node
/**
 * @module scripts/release/observability-disposition
 *
 * Dispositions the observability issues that completed items join, as one
 * recorded step: the issue is resolved for the next release in its system and
 * the outcome is written onto the owning item through `pm update`, so the two
 * records cannot diverge silently (pm-23lmm5). Without `--apply` it only lists
 * what is pending. An issue resolved for the next release reopens by itself
 * when a newer release reports it again, and the release gate then names the
 * item that claimed the fix. A canceled item is never dispositioned: nothing
 * was fixed, so its issue stays open.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  findObservabilityIssueIds,
  isObservabilityIssueId,
  parseObservabilityJoinPolicy,
  planObservabilityDispositions,
  readObservabilityIssueJoins,
  recordObservabilityDisposition,
} from "../../dist/sdk/index.js";
import { readTrackerItems } from "./observability-claims.mjs";
import { repoRoot, runCommand } from "./utils.mjs";

/** The one observability system this command can disposition. */
export const DISPOSITION_SYSTEM = "sentry";
const DEFAULT_PROJECT = "unbrained/pm-cli";
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_REASON_LENGTH = 300;
/** How many owning items a refusal names before it counts the rest. */
const MAX_NAMED_OWNERS = 3;
/** A token a request header can carry: visible ASCII without white space. */
const HEADER_SAFE_TOKEN = /^[\x21-\x7e]+$/u;
const VALUE_FLAGS = new Map([
  ["--item", "item"],
  ["--sentry-project", "project"],
]);
const SWITCH_FLAGS = new Map([
  ["--apply", "apply"],
  ["--force", "force"],
  ["--json", "json"],
  ["--help", "help"],
]);

const USAGE = `Usage: node scripts/release/observability-disposition.mjs [options]

Lists the observability issues that completed items join and that still lack a
recorded disposition. With --apply, resolves each one in Sentry for the next
release and records the outcome on the owning item through pm update.

Options:
  --apply                  Resolve and record. Default: list only.
  --item <id>              Only the joins of this item.
  --sentry-project <slug>  org/project (default: ${DEFAULT_PROJECT}).
  --force                  Pass --force to pm update, overriding item ownership.
  --json                   Print the result as JSON.
  --help                   Show this text.

Environment for --apply: SENTRY_PERSONAL_ADMIN_TOKEN or SENTRY_AUTH_TOKEN with
event:write, and SENTRY_URL when the organization is not on sentry.io.
`;

/** Read the arguments, or name the first one that is not understood. */
function readArgs(argv) {
  const args = {
    apply: false,
    force: false,
    json: false,
    help: false,
    item: undefined,
    project: DEFAULT_PROJECT,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const switchKey = SWITCH_FLAGS.get(flag);
    if (switchKey !== undefined) {
      args[switchKey] = true;
      continue;
    }
    const valueKey = VALUE_FLAGS.get(flag);
    const value = argv[index + 1];
    if (valueKey === undefined) return { error: `Unknown argument ${flag}.` };
    if (value === undefined || value.startsWith("--")) {
      return { error: `${flag} needs a value.` };
    }
    args[valueKey] = value;
    index += 1;
  }
  return { args };
}

/** Split org/project, or return undefined for any other shape. */
function sentryTarget(project, env) {
  const parts = project.split("/");
  if (parts.length !== 2 || parts.some((part) => part.length === 0)) {
    return undefined;
  }
  return {
    baseUrl: (env.SENTRY_URL || env.SENTRY_BASE_URL || "https://sentry.io").replace(/\/+$/u, ""),
    org: parts[0],
    projectSlug: parts[1],
  };
}

/** A fixed word for a failed request. The thrown message is never used: it can quote a header. */
function requestFailureKind(error) {
  const name = typeof error?.name === "string" ? error.name : "";
  return /^[A-Za-z]{1,40}$/u.test(name) ? name : "Error";
}

/** What the failure of an update adds when Sentry may have applied it anyway. */
const UPDATE_OUTCOME_UNKNOWN =
  ". Sentry may have accepted the change: check the issue and its release binding before running again";

/**
 * Send one request. A lookup's answer is decoded and returned. An update's
 * answer is not read: its status says whether Sentry accepted the change, and
 * the read-back that follows is what verifies it.
 */
async function sentryRequest(sentry, url, method, body) {
  const route = `${method} ${new URL(url).pathname}`;
  // An async wrapper turns a synchronous throw into a rejection, so one handler reads both.
  const send = async () =>
    sentry.fetchImpl(url, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${sentry.token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  // Only the kind of the failure is kept. The thrown error is dropped on purpose,
  // not chained as a cause: its message can quote the Authorization header.
  const { response, failureKind } = await send().then(
    (answer) => ({ response: answer }),
    (error) => ({ failureKind: requestFailureKind(error) }),
  );
  if (failureKind) {
    // An update that got no answer may still have been applied.
    const outcome = body === undefined ? "" : UPDATE_OUTCOME_UNKNOWN;
    throw new Error(
      `Sentry could not be reached for ${route} (${failureKind})${outcome}`,
    );
  }
  if (!response.ok) {
    // So may an update a gateway answered with a server error.
    const outcome =
      body !== undefined && response.status >= 500 ? UPDATE_OUTCOME_UNKNOWN : "";
    throw new Error(`Sentry answered ${response.status} to ${route}${outcome}`);
  }
  if (body !== undefined) return undefined;
  // The parser's message quotes the body, which a proxy can fill with anything.
  const decoded = await response.json().then(
    (value) => ({ value }),
    () => ({ undecodable: true }),
  );
  if (decoded.undecodable) {
    throw new Error(`Sentry answered ${route} with a body that is not JSON`);
  }
  return decoded.value;
}

/**
 * Look one short id up and return its issue. The issue must belong to the
 * expected project and still carry the short id that was asked for: Sentry
 * answers a merged issue with the surviving one, which must never be resolved
 * on behalf of the id the item joins.
 */
async function lookUpIssue(sentry, shortId) {
  const found = await sentryRequest(
    sentry,
    `${sentry.organizationUrl}/shortids/${encodeURIComponent(shortId)}/`,
    "GET",
  );
  if (found?.projectSlug !== sentry.projectSlug) {
    throw new Error(
      `${shortId} belongs to project ${String(found?.projectSlug)}, not ${sentry.projectSlug}`,
    );
  }
  const answered = [found.shortId, found.group?.shortId].filter(
    (id) => id !== undefined,
  );
  if (answered.length === 0 || answered.some((id) => id !== shortId)) {
    throw new Error(
      `Sentry answered ${shortId} with issue ${String(answered[0])}: the issue was merged or renamed, so the join must be reconciled first`,
    );
  }
  return found.group ?? {};
}

/** True when Sentry holds the resolution against a release, pending or named. */
function isReleaseBound(group) {
  const details = group.statusDetails ?? {};
  return (
    details.inNextRelease === true ||
    (typeof details.inRelease === "string" && details.inRelease !== "")
  );
}

/**
 * Resolve one issue for the next release and confirm it by reading it back.
 * An issue Sentry already holds as resolved is left as it is and reported as
 * such. A resolution Sentry did not bind to a release is a failure, because an
 * event from the next release would then not reopen the issue.
 */
async function dispositionIssue(sentry, shortId) {
  const group = await lookUpIssue(sentry, shortId);
  if (group.status === "resolved") return "already_resolved";
  const groupId = String(group.id ?? "");
  if (!/^\d+$/u.test(groupId)) {
    throw new Error(`Sentry gave no numeric issue id for ${shortId}`);
  }
  await sentryRequest(sentry, `${sentry.organizationUrl}/issues/${groupId}/`, "PUT", {
    status: "resolvedInNextRelease",
  });
  // From here Sentry has accepted the resolution. A failure to verify it says
  // so, so it is not taken for a failure before anything changed.
  let after;
  try {
    after = await lookUpIssue(sentry, shortId);
  } catch (error) {
    throw new Error(
      `Sentry accepted the resolution of ${shortId} but it could not be verified. Check the issue and its release binding in Sentry before running again: a run as it stands records the issue as already resolved. The verification failed: ${error.message}`,
      { cause: error },
    );
  }
  if (after.status !== "resolved") {
    throw new Error(`Sentry left ${shortId} in status ${String(after.status)}`);
  }
  if (!isReleaseBound(after)) {
    throw new Error(
      `Sentry resolved ${shortId} without binding it to a release, so a newer release would not reopen it. Bind the resolution to a release in Sentry before running again: a run as it stands records the issue as already resolved`,
    );
  }
  return "in_next_release";
}

function firstLine(text) {
  return String(text).trim().split("\n")[0];
}

/**
 * Read the item as it is now: its status, its join field and the revision the
 * write will be guarded with. Read through pm, from the tracker the plan was
 * read from.
 */
function readCurrentItem(writer, itemId) {
  const result = writer.runPm(["get", itemId, "--json"], writer.pmRoot);
  if (result.status !== 0) {
    throw new Error(
      `pm get ${itemId} failed with status ${result.status}: ${firstLine(result.stderr)}`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new Error(`pm get ${itemId} did not print JSON`);
  }
  const hash = parsed?.item_hash;
  if (typeof hash !== "string" || hash === "") {
    throw new Error(
      `pm get ${itemId} reported no item_hash to guard the write with`,
    );
  }
  return {
    value: parsed.item?.observability_issues,
    status: parsed.item?.status,
    hash,
  };
}

/**
 * Write the field with the new disposition through pm, so the mutation is in
 * the item history. The write is guarded with the revision that was read: a
 * concurrent edit of the item refuses it instead of being overwritten.
 */
function recordOnItem(writer, row, value, hash, resolution) {
  const isRow = (join) => join.system === row.system && join.id === row.issue_id;
  const sent = value.find(isRow).disposition;
  const result = writer.runPm(
    [
      "update",
      row.item_id,
      "--observability-issues",
      JSON.stringify(value),
      "--expect-hash",
      hash,
      ...(writer.force ? ["--force"] : []),
      "--message",
      `Record observability disposition: ${row.system} issue ${row.issue_id} resolved (${resolution})`,
    ],
    writer.pmRoot,
  );
  if (result.status !== 0) {
    throw new Error(
      `the issue is resolved in ${row.system} but pm update ${row.item_id} failed with status ${result.status}: ${firstLine(result.stderr)}. Run again to record it`,
    );
  }
  // A successful exit is not the record: a write hook can skip or change the
  // write. The item is read again, and it must hold the disposition as sent.
  const read = readObservabilityIssueJoins(
    readCurrentItem(writer, row.item_id).value,
  );
  const stored = read.joins.find(isRow)?.disposition;
  const asSent =
    read.errors.length === 0 &&
    stored !== undefined &&
    ["status", "resolution", "recorded_at"].every(
      (member) => stored[member] === sent[member],
    );
  if (!asSent) {
    throw new Error(
      `the issue is resolved in ${row.system} but ${row.item_id} does not record the disposition that was sent, although pm update reported success. Inspect the item, then run again`,
    );
  }
}

/** The default writer: the built CLI, against the tracker the plan was read from. */
function runBuiltPm(args, pmRoot) {
  if (typeof pmRoot !== "string" || pmRoot === "") {
    return {
      status: 1,
      stdout: "",
      stderr: "the tracker that was read named no path to write to",
    };
  }
  return runCommand(
    process.execPath,
    [path.join(repoRoot, "dist/cli.js"), ...args, "--pm-path", pmRoot],
    { capture: true, allowFailure: true },
  );
}

/** A text with every occurrence of the token removed. */
function withoutToken(text, token) {
  return token === "" ? text : text.split(token).join("[token]");
}

/**
 * A value with the token removed from every text it holds, at any depth. The
 * texts are cleaned before a result is rendered, so a token that reads like
 * JSON syntax or like indentation leaves the structure of the output alone.
 */
function withoutTokenIn(value, token) {
  if (typeof value === "string") return withoutToken(value, token);
  if (Array.isArray(value)) {
    return value.map((member) => withoutTokenIn(member, token));
  }
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, member]) => [
      key,
      withoutTokenIn(member, token),
    ]),
  );
}

/** A failure as bounded text, with the token removed wherever a message could carry it. */
function reasonOf(error, token) {
  const message = error instanceof Error ? error.message : String(error);
  return withoutToken(message, token).slice(0, MAX_REASON_LENGTH);
}

/** Why a join cannot be dispositioned by this command, or undefined when it can. */
function refusalFor(row, context) {
  if (context.sentry.token === "") {
    return "no Sentry token: set SENTRY_PERSONAL_ADMIN_TOKEN or SENTRY_AUTH_TOKEN";
  }
  if (!HEADER_SAFE_TOKEN.test(context.sentry.token)) {
    return "the Sentry token holds a character a request header cannot carry, such as white space";
  }
  if (row.system !== DISPOSITION_SYSTEM || context.system === undefined) {
    return `observability system ${row.system} has no disposition adapter`;
  }
  if (!isObservabilityIssueId(context.system, row.issue_id)) {
    return `${row.issue_id} is not a ${row.system} issue id`;
  }
  return undefined;
}

/** Every text a stored value holds, at any depth. */
function textsOf(value) {
  if (typeof value === "string") return [value];
  if (value === null || typeof value !== "object") return [];
  return Object.values(value).flatMap((member) => textsOf(member));
}

/**
 * True when a stored join field names the issue: through a join the reader
 * accepts, or, in a damaged field, as a complete id anywhere in a text it
 * holds. The reader drops a damaged entry, such as an id with white space
 * around it, and whatever that entry was meant to say, the field still names
 * the issue. The stored texts are scanned, not their JSON spelling, in which an
 * escaped line break would put a letter in front of the id.
 */
function namesIssue(field, row, system) {
  const read = readObservabilityIssueJoins(field);
  if (
    read.joins.some(
      (join) => join.system === row.system && join.id === row.issue_id,
    )
  ) {
    return true;
  }
  return (
    read.errors.length > 0 &&
    textsOf(field).some((text) =>
      findObservabilityIssueIds(system, text).includes(row.issue_id),
    )
  );
}

/**
 * Why an issue must stay open although a completed item joins it: an item that
 * is still being worked joins it too. Resolving it would clear a blocker the
 * tracker says is not fixed, so the joins must be reconciled first. The items
 * are read directly, not through the claim report: an open item whose field is
 * damaged claims nothing in a report, and still holds the issue open here.
 */
function activeOwnerRefusal(row, tracker, system) {
  const terminal = new Set(tracker.terminal_statuses);
  const owners = tracker.items
    .filter(
      (item) =>
        // The item itself is judged by its own fresh read, with its own reason.
        item.id !== row.item_id &&
        !terminal.has(item.status) &&
        namesIssue(item.observability_issues, row, system),
    )
    .map((item) => item.id)
    .sort();
  if (owners.length === 0) return undefined;
  const named = owners.slice(0, MAX_NAMED_OWNERS).join(", ");
  const more =
    owners.length > MAX_NAMED_OWNERS
      ? ` and ${owners.length - MAX_NAMED_OWNERS} more`
      : "";
  return `${row.system} issue ${row.issue_id} is still owned by ${named}${more}, which is not completed: reconcile the joins before resolving it`;
}

/** True when a status means completed work: terminal, and not canceled. */
function isCompleted(status, tracker) {
  return (
    tracker.terminal_statuses.includes(status) &&
    !tracker.canceled_statuses.includes(status)
  );
}

/**
 * Disposition one join: read the tracker and the item as they are now, change
 * Sentry, then write the item guarded by the revision that was read. Reading
 * first means an issue another item still owns, an item that cannot be read or
 * is no longer completed, and a join that is gone or already handled, never
 * reach Sentry.
 */
async function dispositionRow(row, context) {
  const refusal = refusalFor(row, context);
  if (refusal !== undefined) throw new Error(refusal);
  const issueKey = JSON.stringify([row.system, row.issue_id]);
  if (context.unverified.has(issueKey)) {
    throw new Error(
      `${row.system} issue ${row.issue_id} was not verified for another item earlier in this run, so it is not recorded here. Resolve that failure first, then run again`,
    );
  }
  // The plan is a snapshot. The tracker is read again for every issue, so an
  // item that was reopened since, this one or another owner, is seen.
  const tracker = await context.readTracker();
  const owned = activeOwnerRefusal(row, tracker, context.system);
  if (owned !== undefined) throw new Error(owned);
  const current = readCurrentItem(context.writer, row.item_id);
  if (!isCompleted(current.status, tracker)) {
    throw new Error(
      `${row.item_id} is now ${String(current.status)}, not completed, so its issue is not resolved`,
    );
  }
  const record = (resolution) =>
    recordObservabilityDisposition(current.value, row.system, row.issue_id, {
      status: "resolved",
      resolution,
      recorded_at: context.now().toISOString(),
    });
  // Throws before Sentry is touched when the join is gone or already handled.
  record("already_resolved");
  // A failure here may have changed Sentry without verifying the change. The
  // issue is then left alone for the rest of the run: another item joining it
  // would otherwise find it resolved and record that.
  const resolution = await dispositionIssue(context.sentry, row.issue_id).catch(
    (error) => {
      context.unverified.add(issueKey);
      throw error;
    },
  );
  recordOnItem(context.writer, row, record(resolution), current.hash, resolution);
  return resolution;
}

/** Disposition each pending join in turn. One failure never stops the others. */
async function applyDispositions(pending, context) {
  const applied = [];
  const failures = [];
  for (const row of pending) {
    try {
      applied.push({ ...row, resolution: await dispositionRow(row, context) });
    } catch (error) {
      failures.push({ ...row, reason: reasonOf(error, context.sentry.token) });
    }
  }
  return { applied, failures };
}

/**
 * Completed items whose join field cannot be read. The planner skips them, so
 * without this list a damaged field would read as nothing to do.
 */
function unreadableJoins(tracker, itemId) {
  const terminal = new Set(tracker.terminal_statuses);
  const canceled = new Set(tracker.canceled_statuses);
  return tracker.items
    .filter(
      (item) =>
        terminal.has(item.status) &&
        !canceled.has(item.status) &&
        (itemId === undefined || item.id === itemId),
    )
    .flatMap((item) => {
      const { errors } = readObservabilityIssueJoins(item.observability_issues);
      return errors.length === 0
        ? []
        : [{ item_id: item.id, reason: errors[0].slice(0, MAX_REASON_LENGTH) }];
    })
    .sort(
      (left, right) =>
        Number(left.item_id > right.item_id) - Number(left.item_id < right.item_id),
    );
}

function renderResult(result, json) {
  if (json) return `${JSON.stringify(result, null, 2)}\n`;
  const lines = [
    ...(result.read_error === undefined
      ? []
      : [`Tracker not read: ${result.read_error}`]),
    ...result.unreadable.map(
      (row) => `Unreadable: ${row.item_id}: ${row.reason}`,
    ),
    ...result.failures.map(
      (row) =>
        `Failed: ${row.item_id} ${row.system} issue ${row.issue_id}: ${row.reason}`,
    ),
    ...result.applied.map(
      (row) =>
        `Recorded: ${row.item_id} ${row.system} issue ${row.issue_id} resolved (${row.resolution})`,
    ),
    ...(result.mode === "plan"
      ? result.pending.map(
          (row) =>
            `Pending: ${row.item_id} ${row.system} issue ${row.issue_id}`,
        )
      : []),
    `Observability dispositions (${result.mode}): ${result.pending.length} pending, ${result.applied.length} recorded, ${result.failures.length} failed, ${result.unreadable.length} unreadable`,
  ];
  return `${lines.join("\n")}\n`;
}

/** The collaborators a host or a spec may replace, with their defaults. */
function resolveHost(options) {
  return {
    writeStdout: options.writeStdout ?? ((value) => process.stdout.write(value)),
    writeStderr: options.writeStderr ?? ((value) => process.stderr.write(value)),
    env: options.env ?? process.env,
    repositoryRoot: options.repositoryRoot ?? repoRoot,
    readTracker: options.readTracker ?? readTrackerItems,
    fetchImpl: options.fetchImpl ?? fetch,
    runPm: options.runPm ?? runBuiltPm,
    now: options.now ?? (() => new Date()),
  };
}

/** Settle everything the arguments alone decide: an exit code, or the request to run. */
function readRequest(argv, host) {
  const parsed = readArgs(argv);
  if (parsed.error !== undefined) {
    host.writeStderr(`${parsed.error}\n${USAGE}`);
    return { exit: 2 };
  }
  if (parsed.args.help) {
    host.writeStdout(USAGE);
    return { exit: 0 };
  }
  const target = sentryTarget(parsed.args.project, host.env);
  if (target === undefined) {
    host.writeStderr(
      `--sentry-project must be org/project, got ${parsed.args.project}.\n`,
    );
    return { exit: 2 };
  }
  return { args: parsed.args, target };
}

/** The injected policy, or the one the repository stores. */
async function readJoinPolicy(provided, repositoryRoot) {
  return (
    provided ??
    parseObservabilityJoinPolicy(
      JSON.parse(
        await readFile(
          path.join(repositoryRoot, "config/observability-join-policy.json"),
          "utf8",
        ),
      ),
    )
  );
}

/** The Sentry token the environment configures, or the empty string. */
function sentryToken(env) {
  return env.SENTRY_PERSONAL_ADMIN_TOKEN || env.SENTRY_AUTH_TOKEN || "";
}

/** Everything one apply run works with: the Sentry target, the tracker writer and the clock. */
function applyContext(host, request, policy, tracker) {
  const { target } = request;
  return {
    system: policy.systems.find((system) => system.id === DISPOSITION_SYSTEM),
    sentry: {
      organizationUrl: `${target.baseUrl}/api/0/organizations/${encodeURIComponent(target.org)}`,
      projectSlug: target.projectSlug,
      token: sentryToken(host.env),
      fetchImpl: host.fetchImpl,
    },
    writer: {
      runPm: host.runPm,
      pmRoot: tracker.pm_root,
      force: request.args.force,
    },
    readTracker: () => host.readTracker(host.repositoryRoot),
    now: host.now,
    // Issues whose resolution failed in this run, by system and id.
    unverified: new Set(),
  };
}

/**
 * Read the policy and the tracker. A tracker that cannot be read, for example
 * because a stored join no longer satisfies the field's schema, is a result
 * the caller can read, not a thrown error: the run reports it and exits 1.
 */
async function readInputs(host, providedPolicy) {
  try {
    return {
      policy: await readJoinPolicy(providedPolicy, host.repositoryRoot),
      tracker: await host.readTracker(host.repositoryRoot),
    };
  } catch (error) {
    return { read_error: reasonOf(error, sentryToken(host.env)) };
  }
}

/** Run the command with injectable tracker, network, writer and clock for tests and hosts. */
export async function main(argv = process.argv.slice(2), options = {}) {
  const host = resolveHost(options);
  const request = readRequest(argv, host);
  if (request.exit !== undefined) {
    return request.exit;
  }
  const { args } = request;
  const mode = args.apply ? "apply" : "plan";
  // Every result goes through one place, where the token is removed from the
  // texts it holds: a stored join or a diagnostic could carry it as well as a
  // caught failure.
  const token = sentryToken(host.env);
  const print = (result) =>
    host.writeStdout(renderResult(withoutTokenIn(result, token), args.json));
  const { policy, tracker, read_error: readError } = await readInputs(
    host,
    options.policy,
  );
  if (readError !== undefined) {
    const unread = {
      ok: false,
      mode,
      pending: [],
      applied: [],
      failures: [],
      unreadable: [],
      read_error: readError,
    };
    print(unread);
    return 1;
  }
  // A mistyped id would otherwise read as a clean run with nothing pending.
  if (
    args.item !== undefined &&
    !tracker.items.some((item) => item.id === args.item)
  ) {
    host.writeStderr(
      withoutToken(`Item ${args.item} is not in the tracker.\n`, token),
    );
    return 2;
  }
  const pending = planObservabilityDispositions(
    tracker.items,
    tracker.terminal_statuses,
    tracker.canceled_statuses,
  ).filter((row) => args.item === undefined || row.item_id === args.item);
  const unreadable = unreadableJoins(tracker, args.item);
  const outcome = args.apply
    ? await applyDispositions(pending, applyContext(host, request, policy, tracker))
    : { applied: [], failures: [] };
  const result = {
    ok: outcome.failures.length === 0 && unreadable.length === 0,
    mode,
    pending,
    ...outcome,
    unreadable,
  };
  print(result);
  return result.ok ? 0 : 1;
}

/* c8 ignore next 3 -- direct-entry wiring; specs call main with injected collaborators. */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
