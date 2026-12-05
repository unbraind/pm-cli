#!/usr/bin/env node
/**
 * @module scripts/release/observability-disposition
 *
 * Dispositions the observability issues that terminal items join, as one
 * recorded step: the issue is resolved for the next release in its system and
 * the outcome is written onto the owning item through `pm update`, so the two
 * records cannot diverge silently (pm-23lmm5). Without `--apply` it only lists
 * what is pending. An issue resolved for the next release reopens by itself
 * when a newer release reports it again, and the release gate then names the
 * item that claimed the fix.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  isObservabilityIssueId,
  parseObservabilityJoinPolicy,
  planObservabilityDispositions,
  recordObservabilityDisposition,
} from "../../dist/sdk/index.js";
import { readTrackerItems } from "./observability-claims.mjs";
import { repoRoot, runCommand } from "./utils.mjs";

/** The one observability system this command can disposition. */
export const DISPOSITION_SYSTEM = "sentry";
const DEFAULT_PROJECT = "unbrained/pm-cli";
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_REASON_LENGTH = 300;
const VALUE_FLAGS = new Map([
  ["--item", "item"],
  ["--sentry-project", "project"],
]);
const SWITCH_FLAGS = new Map([
  ["--apply", "apply"],
  ["--json", "json"],
  ["--help", "help"],
]);

const USAGE = `Usage: node scripts/release/observability-disposition.mjs [options]

Lists the observability issues that closed items join and that still lack a
recorded disposition. With --apply, resolves each one in Sentry for the next
release and records the outcome on the owning item through pm update.

Options:
  --apply                  Resolve and record. Default: list only.
  --item <id>              Only the joins of this item.
  --sentry-project <slug>  org/project (default: ${DEFAULT_PROJECT}).
  --json                   Print the result as JSON.
  --help                   Show this text.

Environment for --apply: SENTRY_PERSONAL_ADMIN_TOKEN or SENTRY_AUTH_TOKEN with
event:write, and SENTRY_URL when the organization is not on sentry.io.
`;

/** Read the arguments, or name the first one that is not understood. */
function readArgs(argv) {
  const args = { apply: false, json: false, help: false, item: undefined, project: DEFAULT_PROJECT };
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

async function sentryRequest(fetchImpl, url, token, method, body) {
  const response = await fetchImpl(url, {
    method,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(
      `Sentry answered ${response.status} to ${method} ${new URL(url).pathname}`,
    );
  }
  return response.json();
}

/**
 * Resolve one issue for the next release. An issue Sentry already holds as
 * resolved is left as it is and reported as such. The issue must belong to the
 * expected project, so a short id of another project is never touched.
 */
async function dispositionIssue(target, shortId, token, fetchImpl) {
  const organization = `${target.baseUrl}/api/0/organizations/${encodeURIComponent(target.org)}`;
  const found = await sentryRequest(
    fetchImpl,
    `${organization}/shortids/${encodeURIComponent(shortId)}/`,
    token,
    "GET",
  );
  if (found?.projectSlug !== target.projectSlug) {
    throw new Error(
      `${shortId} belongs to project ${String(found?.projectSlug)}, not ${target.projectSlug}`,
    );
  }
  if (found.group?.status === "resolved") return "already_resolved";
  const groupId = String(found.group?.id ?? "");
  if (!/^\d+$/u.test(groupId)) {
    throw new Error(`Sentry gave no numeric issue id for ${shortId}`);
  }
  const updated = await sentryRequest(
    fetchImpl,
    `${organization}/issues/${groupId}/`,
    token,
    "PUT",
    { status: "resolvedInNextRelease" },
  );
  if (updated?.status !== "resolved") {
    throw new Error(
      `Sentry left ${shortId} in status ${String(updated?.status)}`,
    );
  }
  return "in_next_release";
}

/** Write the field with the new disposition through pm, so the mutation is in the item history. */
function recordOnItem(runPm, row, value, resolution) {
  const result = runPm([
    "update",
    row.item_id,
    "--observability-issues",
    JSON.stringify(value),
    "--force",
    "--message",
    `Record observability disposition: ${row.system} issue ${row.issue_id} resolved (${resolution})`,
  ]);
  if (result.status !== 0) {
    const detail = String(result.stderr).trim().split("\n")[0];
    throw new Error(
      `the issue is resolved in ${row.system} but pm update ${row.item_id} failed with status ${result.status}: ${detail}`,
    );
  }
}

/** The default writer: the built CLI against the resolved tracker. */
function runBuiltPm(args) {
  return runCommand(process.execPath, [path.join(repoRoot, "dist/cli.js"), ...args], {
    capture: true,
    allowFailure: true,
  });
}

function reasonOf(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, MAX_REASON_LENGTH);
}

/** Disposition each pending join in turn. One failure never stops the others. */
async function applyDispositions(pending, context) {
  const applied = [];
  const failures = [];
  const values = new Map(
    context.items.map((item) => [item.id, item.observability_issues]),
  );
  for (const row of pending) {
    try {
      if (context.token === "") {
        throw new Error(
          "no Sentry token: set SENTRY_PERSONAL_ADMIN_TOKEN or SENTRY_AUTH_TOKEN",
        );
      }
      if (row.system !== DISPOSITION_SYSTEM || context.system === undefined) {
        throw new Error(
          `observability system ${row.system} has no disposition adapter`,
        );
      }
      if (!isObservabilityIssueId(context.system, row.issue_id)) {
        throw new Error(`${row.issue_id} is not a ${row.system} issue id`);
      }
      const resolution = await dispositionIssue(
        context.target,
        row.issue_id,
        context.token,
        context.fetchImpl,
      );
      const value = recordObservabilityDisposition(
        values.get(row.item_id),
        row.system,
        row.issue_id,
        {
          status: "resolved",
          resolution,
          recorded_at: context.now().toISOString(),
        },
      );
      recordOnItem(context.runPm, row, value, resolution);
      values.set(row.item_id, value);
      applied.push({ ...row, resolution });
    } catch (error) {
      failures.push({ ...row, reason: reasonOf(error) });
    }
  }
  return { applied, failures };
}

function renderResult(result, json) {
  if (json) return `${JSON.stringify(result, null, 2)}\n`;
  const lines = [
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
    `Observability dispositions (${result.mode}): ${result.pending.length} pending, ${result.applied.length} recorded, ${result.failures.length} failed`,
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

/** Run the command with injectable tracker, network, writer and clock for tests and hosts. */
export async function main(argv = process.argv.slice(2), options = {}) {
  const host = resolveHost(options);
  const request = readRequest(argv, host);
  if (request.exit !== undefined) {
    return request.exit;
  }
  const { args, target } = request;
  const policy = await readJoinPolicy(options.policy, host.repositoryRoot);
  const tracker = await host.readTracker(host.repositoryRoot);
  const pending = planObservabilityDispositions(
    tracker.items,
    tracker.terminal_statuses,
  ).filter((row) => args.item === undefined || row.item_id === args.item);
  const outcome = args.apply
    ? await applyDispositions(pending, {
        items: tracker.items,
        system: policy.systems.find((system) => system.id === DISPOSITION_SYSTEM),
        target,
        token: host.env.SENTRY_PERSONAL_ADMIN_TOKEN || host.env.SENTRY_AUTH_TOKEN || "",
        fetchImpl: host.fetchImpl,
        runPm: host.runPm,
        now: host.now,
      })
    : { applied: [], failures: [] };
  const result = {
    ok: outcome.failures.length === 0,
    mode: args.apply ? "apply" : "plan",
    pending,
    ...outcome,
  };
  host.writeStdout(renderResult(result, args.json));
  return result.ok ? 0 : 1;
}

/* c8 ignore next 3 -- direct-entry wiring; specs call main with injected collaborators. */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
