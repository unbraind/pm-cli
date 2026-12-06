import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { main } from "../../../../scripts/release/observability-disposition.mjs";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const NOW = new Date("2026-12-05T12:00:00.000Z");
const POLICY = {
  version: 1,
  evidence_epoch: "2026-12-05T00:00:00.000Z",
  systems: [{ id: "sentry", issue_id_prefix: "PM-CLI-" }],
};
const FIELD_SCHEMA = {
  type: "array",
  min_items: 1,
  items: {
    type: "object",
    required: ["system", "id"],
    additional_properties: false,
    properties: {
      system: { type: "string", min_length: 1 },
      id: { type: "string", min_length: 1 },
      disposition: {
        type: "object",
        required: ["status", "resolution", "recorded_at"],
        additional_properties: false,
        properties: {
          status: { type: "string", enum: ["resolved"] },
          resolution: {
            type: "string",
            enum: ["in_next_release", "already_resolved"],
          },
          recorded_at: { type: "string", format: "date-time" },
        },
      },
    },
  },
};
const TOKEN_ENV = { SENTRY_AUTH_TOKEN: "write-token" };

interface SentryIssue {
  status?: string;
  id?: string;
  projectSlug?: string;
  /** The short id Sentry answers with; null leaves it out of the answer. */
  answeredShortId?: string | null;
  lookupStatus?: number;
  updateStatus?: number;
  /** The status the issue holds after an accepted update. */
  updatedStatus?: string;
  /** The resolution details the issue holds after an accepted update. */
  updatedDetails?: Record<string, unknown>;
  statusDetails?: Record<string, unknown>;
  /** Answer the lookup without the issue itself. */
  noGroup?: boolean;
  /** Answer the lookup without resolution details. */
  omitDetails?: boolean;
  /** Answer the lookup with this text instead of JSON. */
  rawBody?: string;
  /** Members the issue takes on once an update was accepted. */
  afterUpdate?: Partial<SentryIssue>;
  /** Answer an accepted update with this text instead of JSON. */
  updateRawBody?: string;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

/** Answer the short-id lookup for one issue as it is now, or refuse it. */
function answerLookup(shortId: string, issue: SentryIssue | undefined): Response {
  if (!issue || issue.lookupStatus) {
    return json(issue?.lookupStatus ?? 404, { detail: "not found" });
  }
  if (issue.rawBody !== undefined) return new Response(issue.rawBody, { status: 200 });
  const answered =
    issue.answeredShortId === undefined ? shortId : issue.answeredShortId;
  const group = {
    id: issue.id,
    status: issue.status ?? "unresolved",
    ...(issue.omitDetails ? {} : { statusDetails: issue.statusDetails ?? {} }),
  };
  return json(200, {
    projectSlug: issue.projectSlug ?? "pm-cli",
    ...(answered === null ? {} : { shortId: answered }),
    ...(issue.noGroup ? {} : { group }),
  });
}

/** Accept the issue update and change the issue, or refuse it. */
function answerUpdate(issue: SentryIssue | undefined): Response {
  if (!issue || issue.updateStatus) {
    return json(issue?.updateStatus ?? 404, { detail: "refused" });
  }
  issue.status = issue.updatedStatus ?? "resolved";
  issue.statusDetails = issue.updatedDetails ?? { inNextRelease: true };
  // What the stand-in answers after the accepted update, for example a failing lookup.
  Object.assign(issue, issue.afterUpdate);
  if (issue.updateRawBody !== undefined) return new Response(issue.updateRawBody, { status: 200 });
  return json(200, { status: issue.status });
}

/** A Sentry stand-in that keeps each issue's state across the lookup, the update and the read-back. */
function sentry(issues: Record<string, SentryIssue>) {
  const calls: Array<{ method: string; url: string; body?: unknown; headers: Record<string, string> }> = [];
  const fetchImpl = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({
      method: init.method ?? "GET",
      url,
      headers: init.headers as Record<string, string>,
      ...(init.body === undefined ? {} : { body: JSON.parse(String(init.body)) }),
    });
    const lookup = /\/shortids\/([^/]+)\/$/u.exec(url);
    if (lookup) {
      const shortId = decodeURIComponent(lookup[1] ?? "");
      return answerLookup(shortId, issues[shortId]);
    }
    const groupId = /\/issues\/(\d+)\/$/u.exec(url)?.[1] ?? "";
    return answerUpdate(
      Object.values(issues).find((issue) => issue.id === groupId),
    );
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

interface TrackerItem {
  id: string;
  status: string;
  type: string;
  observability_issues?: unknown;
}

const closed = (id: string, issues: unknown): TrackerItem => ({
  id,
  status: "closed",
  type: "Issue",
  observability_issues: issues,
});

const tracker = (items: TrackerItem[], pmRoot?: string) => async () => ({
  pm_root: pmRoot,
  items,
  terminal_statuses: ["closed", "canceled"],
  canceled_statuses: ["canceled"],
});

type PmResult = { status: number; stdout: string; stderr: string };

/**
 * A pm stand-in over the same items the plan read: `get` answers the item with
 * a revision, `update` stores the new field and moves the revision on.
 */
function pmWriter(
  items: TrackerItem[],
  overrides: Record<string, (args: string[]) => PmResult | undefined> = {},
) {
  const revisions = new Map(items.map((item) => [item.id, 1]));
  const runPm = vi.fn((args: string[], _pmRoot?: string): PmResult => {
    const [verb, id] = args as [string, string];
    const overridden = overrides[`${verb}:${id}`]?.(args);
    if (overridden) return overridden;
    const item = items.find((candidate) => candidate.id === id);
    if (!item) return { status: 3, stdout: "", stderr: `Item ${id} not found` };
    if (verb === "get") {
      return {
        status: 0,
        stdout: JSON.stringify({ item, item_hash: `${id}@${revisions.get(id)}` }),
        stderr: "",
      };
    }
    item.observability_issues = JSON.parse(args[3] as string);
    revisions.set(id, (revisions.get(id) ?? 0) + 1);
    return { status: 0, stdout: "", stderr: "" };
  });
  return runPm;
}

async function run(argv: string[], options: Record<string, unknown>) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(argv, {
    policy: POLICY,
    now: () => NOW,
    writeStdout: (value: string) => stdout.push(value),
    writeStderr: (value: string) => stderr.push(value),
    ...options,
  });
  return { code, stdout: stdout.join(""), stderr: stderr.join("") };
}

/** Run --apply over items with a pm stand-in built from the same items. */
async function apply(
  items: TrackerItem[],
  issues: Record<string, SentryIssue>,
  options: Record<string, unknown> = {},
  argv: string[] = ["--apply", "--json"],
) {
  const { fetchImpl, calls } = sentry(issues);
  const runPm = (options.runPm as ReturnType<typeof pmWriter>) ?? pmWriter(items);
  const result = await run(argv, {
    env: TOKEN_ENV,
    readTracker: tracker(items, "/tracker/.agents/pm"),
    fetchImpl,
    ...options,
    runPm,
  });
  return { ...result, calls, runPm, fetchImpl };
}

const reasons = (stdout: string) =>
  (JSON.parse(stdout).failures as Array<{ item_id: string; reason: string }>).map(
    (row) => [row.item_id, row.reason],
  );

describe("scripts/release/observability-disposition", () => {
  it("prints usage for --help and refuses arguments it does not understand", async () => {
    const help = await run(["--help"], {});
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("Usage: node scripts/release/observability-disposition.mjs");

    const unknown = await run(["--resolve"], {});
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain("Unknown argument --resolve.");

    const missing = await run(["--item"], {});
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("--item needs a value.");
    const flagAsValue = await run(["--item", "--apply"], {});
    expect(flagAsValue.stderr).toContain("--item needs a value.");
    // A mistyped id is refused: it would otherwise read as a clean run with nothing pending.
    const mistyped = await run(["--apply", "--item", "pm-typo"], {
      env: TOKEN_ENV,
      readTracker: tracker([closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }])]),
    });
    expect(mistyped.code).toBe(2);
    expect(mistyped.stdout).toBe("");
    expect(mistyped.stderr).toBe("Item pm-typo is not in the tracker.\n");
    // The id is the caller's text, so the token is removed from it like anywhere else.
    const pastedToken = await run(["--item", "write-token"], {
      env: TOKEN_ENV,
      readTracker: tracker([]),
    });
    expect(pastedToken.stderr).toBe("Item [token] is not in the tracker.\n");

    for (const project of ["pm-cli", "a/b/c", "/pm-cli"]) {
      const refused = await run(["--sentry-project", project], {});
      expect(refused.code).toBe(2);
      expect(refused.stderr).toBe(
        `--sentry-project must be org/project, got ${project}.\n`,
      );
    }
  });

  it("lists pending dispositions without touching Sentry or the tracker", async () => {
    const { fetchImpl } = sentry({});
    const runPm = vi.fn();
    const readTracker = tracker([
      closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }]),
      closed("pm-b", [{ system: "sentry", id: "PM-CLI-2" }]),
      { ...closed("pm-open", [{ system: "sentry", id: "PM-CLI-3" }]), status: "open" },
    ]);
    const all = await run(["--json"], { readTracker, fetchImpl, runPm });
    expect(all.code).toBe(0);
    expect(JSON.parse(all.stdout)).toEqual({
      ok: true,
      mode: "plan",
      pending: [
        { item_id: "pm-a", system: "sentry", issue_id: "PM-CLI-1" },
        { item_id: "pm-b", system: "sentry", issue_id: "PM-CLI-2" },
      ],
      applied: [],
      failures: [],
      unreadable: [],
    });
    const one = await run(["--item", "pm-b"], { readTracker, fetchImpl, runPm });
    expect(one.stdout).toBe(
      "Pending: pm-b sentry issue PM-CLI-2\n" +
        "Observability dispositions (plan): 1 pending, 0 recorded, 0 failed, 0 unreadable\n",
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(runPm).not.toHaveBeenCalled();
  });

  it("resolves each issue for the next release, confirms it by reading back, and records it through a guarded pm update", async () => {
    const items = [
      closed("pm-a", [
        { system: "sentry", id: "PM-CLI-1" },
        { system: "sentry", id: "PM-CLI-2" },
      ]),
    ];
    const result = await apply(
      items,
      {
        "PM-CLI-1": { id: "101" },
        "PM-CLI-2": { id: "102", status: "resolved" },
      },
      { env: { SENTRY_PERSONAL_ADMIN_TOKEN: "write-token", SENTRY_URL: "https://de.sentry.io/" } },
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      mode: "apply",
      applied: [
        { item_id: "pm-a", system: "sentry", issue_id: "PM-CLI-1", resolution: "in_next_release" },
        { item_id: "pm-a", system: "sentry", issue_id: "PM-CLI-2", resolution: "already_resolved" },
      ],
      failures: [],
      unreadable: [],
    });
    expect(result.calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET https://de.sentry.io/api/0/organizations/unbrained/shortids/PM-CLI-1/",
      "PUT https://de.sentry.io/api/0/organizations/unbrained/issues/101/",
      "GET https://de.sentry.io/api/0/organizations/unbrained/shortids/PM-CLI-1/",
      "GET https://de.sentry.io/api/0/organizations/unbrained/shortids/PM-CLI-2/",
    ]);
    expect(result.calls[1]?.body).toEqual({ status: "resolvedInNextRelease" });
    expect(result.calls[1]?.headers).toMatchObject({
      Authorization: "Bearer write-token",
      "Content-Type": "application/json",
    });
    expect(result.calls[0]?.headers).not.toHaveProperty("Content-Type");

    const first = { status: "resolved", resolution: "in_next_release", recorded_at: NOW.toISOString() };
    // Every pm call names the tracker the plan was read from.
    // Each join is read, written, and read back to see the record.
    expect(result.runPm.mock.calls.map((call) => [call[0][0], call[1]])).toEqual([
      ["get", "/tracker/.agents/pm"],
      ["update", "/tracker/.agents/pm"],
      ["get", "/tracker/.agents/pm"],
      ["get", "/tracker/.agents/pm"],
      ["update", "/tracker/.agents/pm"],
      ["get", "/tracker/.agents/pm"],
    ]);
    // The write is guarded by the revision read just before it, and never forces ownership.
    expect(result.runPm.mock.calls[1]?.[0]).toEqual([
      "update",
      "pm-a",
      "--observability-issues",
      JSON.stringify([
        { system: "sentry", id: "PM-CLI-1", disposition: first },
        { system: "sentry", id: "PM-CLI-2" },
      ]),
      "--expect-hash",
      "pm-a@1",
      "--message",
      "Record observability disposition: sentry issue PM-CLI-1 resolved (in_next_release)",
    ]);
    // The second write starts from the item as the first write left it.
    expect(result.runPm.mock.calls[4]?.[0].slice(4, 6)).toEqual(["--expect-hash", "pm-a@2"]);
    expect(items[0]?.observability_issues).toEqual([
      { system: "sentry", id: "PM-CLI-1", disposition: first },
      {
        system: "sentry",
        id: "PM-CLI-2",
        disposition: { ...first, resolution: "already_resolved" },
      },
    ]);
  });

  it("passes --force to pm update only when asked", async () => {
    const forced = await apply(
      [closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }])],
      { "PM-CLI-1": { id: "101" } },
      {},
      ["--apply", "--force", "--json"],
    );
    expect(forced.code).toBe(0);
    expect(forced.runPm.mock.calls[1]?.[0].slice(4, 8)).toEqual([
      "--expect-hash",
      "pm-a@1",
      "--force",
      "--message",
    ]);
  });

  it("refuses what Sentry answers wrongly, reports each failure by item, keeps going, and exits 1", async () => {
    const items = [
      closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }]),
      closed("pm-b", [{ system: "sentry", id: "PM-CLI-2" }]),
      closed("pm-c", [{ system: "sentry", id: "PM-CLI-3" }]),
      closed("pm-d", [{ system: "sentry", id: "PM-CLI-4" }]),
      closed("pm-e", [{ system: "sentry", id: "PM-CLI-5" }]),
      closed("pm-f", [{ system: "sentry", id: "PM-CLI-6" }]),
      closed("pm-g", [{ system: "datadog", id: "DD-1" }]),
      closed("pm-h", [{ system: "sentry", id: "../../projects" }]),
      closed("pm-i", [{ system: "sentry", id: "PM-CLI-7" }]),
      closed("pm-j", [{ system: "sentry", id: "PM-CLI-8" }]),
      closed("pm-k", [{ system: "sentry", id: "PM-CLI-9" }]),
      closed("pm-l", [{ system: "sentry", id: "PM-CLI-10" }]),
      closed("pm-m", [{ system: "sentry", id: "PM-CLI-11" }]),
      closed("pm-n", [{ system: "sentry", id: "PM-CLI-12" }]),
    ];
    const result = await apply(items, {
      "PM-CLI-1": { id: "101", projectSlug: "other" },
      "PM-CLI-2": { id: "not-a-number" },
      "PM-CLI-3": { id: "103", updateStatus: 403 },
      "PM-CLI-4": { id: "104", updatedStatus: "unresolved" },
      // Sentry resolves it, but against no release: a newer release would not reopen it.
      "PM-CLI-5": { id: "105", updatedDetails: {} },
      "PM-CLI-6": { lookupStatus: 500 },
      "PM-CLI-7": { id: "107", updatedDetails: { inRelease: "pm-cli@2026.12.5" } },
      // The issue was merged: Sentry answers with the surviving issue's short id.
      "PM-CLI-8": { id: "108", answeredShortId: "PM-CLI-99" },
      "PM-CLI-9": { id: "109", answeredShortId: null },
      "PM-CLI-10": {},
      "PM-CLI-11": { id: "111", noGroup: true },
      "PM-CLI-12": { id: "112", omitDetails: true },
    });
    expect(result.code).toBe(1);
    const report = JSON.parse(result.stdout);
    expect(report.ok).toBe(false);
    expect(report.applied).toEqual([
      { item_id: "pm-i", system: "sentry", issue_id: "PM-CLI-7", resolution: "in_next_release" },
    ]);
    expect(reasons(result.stdout)).toEqual([
      ["pm-a", "PM-CLI-1 belongs to project other, not pm-cli"],
      ["pm-b", "Sentry gave no numeric issue id for PM-CLI-2"],
      ["pm-c", "Sentry answered 403 to PUT /api/0/organizations/unbrained/issues/103/"],
      ["pm-d", "Sentry left PM-CLI-4 in status unresolved"],
      [
        "pm-e",
        "Sentry resolved PM-CLI-5 without binding it to a release, so a newer release would not reopen it. Bind the resolution to a release in Sentry before running again: a run as it stands records the issue as already resolved",
      ],
      ["pm-f", "Sentry answered 500 to GET /api/0/organizations/unbrained/shortids/PM-CLI-6/"],
      ["pm-g", "observability system datadog has no disposition adapter"],
      ["pm-h", "../../projects is not a sentry issue id"],
      [
        "pm-j",
        "Sentry answered PM-CLI-8 with issue PM-CLI-99: the issue was merged or renamed, so the join must be reconciled first",
      ],
      [
        "pm-k",
        "Sentry answered PM-CLI-9 with issue undefined: the issue was merged or renamed, so the join must be reconciled first",
      ],
      ["pm-l", "Sentry gave no numeric issue id for PM-CLI-10"],
      ["pm-m", "Sentry gave no numeric issue id for PM-CLI-11"],
      [
        "pm-n",
        "Sentry resolved PM-CLI-12 without binding it to a release, so a newer release would not reopen it. Bind the resolution to a release in Sentry before running again: a run as it stands records the issue as already resolved",
      ],
    ]);
    // A merged issue is never updated, and an id of the wrong shape or an unknown system never reaches the network.
    const urls = result.calls.map((call) => `${call.method} ${call.url}`);
    expect(urls.some((url) => url.includes("issues/108") || url.includes("projects") || url.includes("DD-1"))).toBe(false);
    expect(urls[0]).toBe("GET https://sentry.io/api/0/organizations/unbrained/shortids/PM-CLI-1/");
    // Only the one success wrote to the tracker.
    expect(result.runPm.mock.calls.filter((call) => call[0][0] === "update")).toHaveLength(1);
  });

  it("never changes Sentry for an item it cannot read now, and says when Sentry changed but the item did not", async () => {
    const items = [
      closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }]),
      closed("pm-b", [{ system: "sentry", id: "PM-CLI-2" }]),
      closed("pm-c", [{ system: "sentry", id: "PM-CLI-3" }]),
      closed("pm-d", [{ system: "sentry", id: "PM-CLI-4" }]),
      closed("pm-e", [{ system: "sentry", id: "PM-CLI-5" }]),
      closed("pm-f", [{ system: "sentry", id: "PM-CLI-6" }]),
      closed("pm-g", [{ system: "sentry", id: "PM-CLI-7" }]),
      closed("pm-h", [{ system: "sentry", id: "PM-CLI-8" }]),
      closed("pm-i", [{ system: "sentry", id: "PM-CLI-9" }]),
      closed("pm-j", [{ system: "sentry", id: "PM-CLI-10" }]),
      closed("pm-k", [{ system: "sentry", id: "PM-CLI-11" }]),
      closed("pm-l", [{ system: "sentry", id: "PM-CLI-12" }]),
    ];
    const fresh = (id: string, status: unknown, issueId: string) => () => ({
      status: 0,
      stdout: JSON.stringify({
        item_hash: `${id}@7`,
        item: { id, status, observability_issues: [{ system: "sentry", id: issueId }] },
      }),
      stderr: "",
    });
    const runPm = pmWriter(items, {
      // Reopened, canceled, or of no readable status since the plan was read.
      "get:pm-g": fresh("pm-g", "open", "PM-CLI-7"),
      "get:pm-h": fresh("pm-h", "canceled", "PM-CLI-8"),
      "get:pm-i": fresh("pm-i", undefined, "PM-CLI-9"),
      // A write hook skipped the write: pm update exits 0 and the item is unchanged.
      "update:pm-j": () => ({ status: 0, stdout: "", stderr: "" }),
      // A write hook changed what was written: another resolution is stored.
      "update:pm-k": (args) => {
        const written = JSON.parse(args[3] as string) as Array<{ disposition: { resolution: string } }>;
        (written[0] as { disposition: { resolution: string } }).disposition.resolution = "already_resolved";
        (items[10] as TrackerItem).observability_issues = written;
        return { status: 0, stdout: "", stderr: "" };
      },
      // A write hook stored the entry twice: the field no longer reads cleanly.
      "update:pm-l": (args) => {
        const written = JSON.parse(args[3] as string) as unknown[];
        (items[11] as TrackerItem).observability_issues = [...written, ...written];
        return { status: 0, stdout: "", stderr: "" };
      },
      "get:pm-a": () => ({ status: 1, stdout: "", stderr: "Cannot read pm-a\nmore" }),
      "get:pm-b": () => ({ status: 0, stdout: "not json", stderr: "" }),
      "get:pm-c": () => ({ status: 0, stdout: JSON.stringify({ item: items[2] }), stderr: "" }),
      // Another writer removed the join after the plan was read.
      "get:pm-d": () => ({
        status: 0,
        stdout: JSON.stringify({ item: { id: "pm-d", status: "closed" }, item_hash: "pm-d@7" }),
        stderr: "",
      }),
      // Another run recorded the disposition after the plan was read.
      "get:pm-e": () => ({
        status: 0,
        stdout: JSON.stringify({
          item_hash: "pm-e@7",
          item: {
            status: "closed",
            observability_issues: [
              {
                system: "sentry",
                id: "PM-CLI-5",
                disposition: {
                  status: "resolved",
                  resolution: "already_resolved",
                  recorded_at: NOW.toISOString(),
                },
              },
            ],
          },
        }),
        stderr: "",
      }),
      // The item changed between the read and the guarded write.
      "update:pm-f": () => ({
        status: 4,
        stdout: "",
        stderr: "item_revision_conflict: pm-f changed since write-token was read\nmore",
      }),
    });
    const result = await apply(
      items,
      {
        "PM-CLI-1": { id: "101" },
        "PM-CLI-2": { id: "102" },
        "PM-CLI-3": { id: "103" },
        "PM-CLI-4": { id: "104" },
        "PM-CLI-5": { id: "105" },
        "PM-CLI-6": { id: "106" },
        "PM-CLI-7": { id: "107" },
        "PM-CLI-8": { id: "108" },
        "PM-CLI-9": { id: "109" },
        "PM-CLI-10": { id: "110" },
        "PM-CLI-11": { id: "111" },
        "PM-CLI-12": { id: "112" },
      },
      { runPm },
    );
    expect(result.code).toBe(1);
    expect(reasons(result.stdout)).toEqual([
      ["pm-a", "pm get pm-a failed with status 1: Cannot read pm-a"],
      ["pm-b", "pm get pm-b did not print JSON"],
      ["pm-c", "pm get pm-c reported no item_hash to guard the write with"],
      ["pm-d", "observability_issues does not join sentry issue PM-CLI-4"],
      ["pm-e", "observability_issues already records a disposition for sentry issue PM-CLI-5"],
      [
        "pm-f",
        // The token is removed from any text that could carry it.
        "the issue is resolved in sentry but pm update pm-f failed with status 4: item_revision_conflict: pm-f changed since [token] was read. Run again to record it",
      ],
      ["pm-g", "pm-g is now open, not completed, so its issue is not resolved"],
      ["pm-h", "pm-h is now canceled, not completed, so its issue is not resolved"],
      ["pm-i", "pm-i is now undefined, not completed, so its issue is not resolved"],
      ...["pm-j", "pm-k", "pm-l"].map((id) => [
        id,
        `the issue is resolved in sentry but ${id} does not record the disposition that was sent, although pm update reported success. Inspect the item, then run again`,
      ]),
    ]);
    // Only the items whose write failed reached Sentry: the others failed at the fresh read.
    expect(result.calls.map((call) => `${call.method} ${new URL(call.url).pathname.split("/").slice(-3, -1).join("/")}`)).toEqual([
      "GET shortids/PM-CLI-6",
      "PUT issues/106",
      "GET shortids/PM-CLI-6",
      "GET shortids/PM-CLI-10",
      "PUT issues/110",
      "GET shortids/PM-CLI-10",
      "GET shortids/PM-CLI-11",
      "PUT issues/111",
      "GET shortids/PM-CLI-11",
      "GET shortids/PM-CLI-12",
      "PUT issues/112",
      "GET shortids/PM-CLI-12",
    ]);
  });

  it("never prints the token: a token no header can carry is refused unsent, and a failed request is named by kind only", async () => {
    const items = [closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }])];
    const tokenless = await apply(items, {}, { env: {} }, ["--apply"]);
    expect(tokenless.code).toBe(1);
    expect(tokenless.stdout).toBe(
      "Failed: pm-a sentry issue PM-CLI-1: no Sentry token: set SENTRY_PERSONAL_ADMIN_TOKEN or SENTRY_AUTH_TOKEN\n" +
        "Observability dispositions (apply): 1 pending, 0 recorded, 1 failed, 0 unreadable\n",
    );

    const secret = "first-half\nsecond-half";
    const broken = await apply(items, {}, { env: { SENTRY_AUTH_TOKEN: secret } });
    expect(reasons(broken.stdout)).toEqual([
      [
        "pm-a",
        "the Sentry token holds a character a request header cannot carry, such as white space",
      ],
    ]);
    expect(broken.stdout).not.toContain("first-half");
    expect(broken.fetchImpl).not.toHaveBeenCalled();
    expect(broken.runPm).not.toHaveBeenCalled();

    // The platform's own error for a rejected header quotes its value.
    const quoting = await apply(
      items,
      {},
      {
        fetchImpl: (async () => {
          throw new TypeError('Headers.append: "Bearer write-token" is an invalid header value.');
        }) as unknown as typeof fetch,
      },
    );
    expect(reasons(quoting.stdout)).toEqual([
      [
        "pm-a",
        "Sentry could not be reached for GET /api/0/organizations/unbrained/shortids/PM-CLI-1/ (TypeError)",
      ],
    ]);
    expect(quoting.stdout).not.toContain("write-token");

    // A fetch that throws before it returns a promise is read the same way.
    const synchronous = await apply(
      items,
      {},
      {
        fetchImpl: (() => {
          throw new RangeError("Bearer write-token");
        }) as unknown as typeof fetch,
      },
    );
    expect(reasons(synchronous.stdout)[0]?.[1]).toBe(
      "Sentry could not be reached for GET /api/0/organizations/unbrained/shortids/PM-CLI-1/ (RangeError)",
    );
    expect(synchronous.stdout).not.toContain("write-token");

    for (const thrown of ["offline", { name: "write-token leaked" }, { name: 7 }]) {
      const unnamed = await apply(
        items,
        {},
        {
          fetchImpl: (async () => {
            throw thrown;
          }) as unknown as typeof fetch,
        },
      );
      expect(reasons(unnamed.stdout)[0]?.[1]).toBe(
        "Sentry could not be reached for GET /api/0/organizations/unbrained/shortids/PM-CLI-1/ (Error)",
      );
    }
  });

  it("refuses a system the policy does not declare and a failure that is not an Error", async () => {
    const items = [closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }])];
    const undeclared = await apply(
      items,
      { "PM-CLI-1": { id: "101" } },
      {
        env: { SENTRY_AUTH_TOKEN: "write-token", SENTRY_BASE_URL: "https://sentry.example" },
        policy: { ...POLICY, systems: [{ id: "other", issue_id_prefix: "OPS-" }] },
      },
    );
    expect(reasons(undeclared.stdout)).toEqual([
      ["pm-a", "observability system sentry has no disposition adapter"],
    ]);
    expect(undeclared.fetchImpl).not.toHaveBeenCalled();

    const runPm = vi.fn(() => {
      throw "the writer is gone";
    });
    const thrown = await apply(items, { "PM-CLI-1": { id: "101" } }, { runPm }, ["--apply"]);
    expect(thrown.stdout).toContain("Failed: pm-a sentry issue PM-CLI-1: the writer is gone\n");
  });

  it("leaves an issue open while an item that is still being worked joins it too", async () => {
    const open = (id: string) => ({
      ...closed(id, [{ system: "sentry", id: "PM-CLI-1" }]),
      status: "open",
    });
    const items = [
      closed("pm-done", [
        { system: "sentry", id: "PM-CLI-1" },
        { system: "sentry", id: "PM-CLI-2" },
      ]),
      open("pm-owner"),
      // Dropped work owns nothing, so it does not hold the second issue open.
      { ...closed("pm-dropped", [{ system: "sentry", id: "PM-CLI-2" }]), status: "canceled" },
    ];
    const result = await apply(items, { "PM-CLI-1": { id: "101" }, "PM-CLI-2": { id: "102" } });
    expect(result.code).toBe(1);
    expect(reasons(result.stdout)).toEqual([
      [
        "pm-done",
        "sentry issue PM-CLI-1 is still owned by pm-owner, which is not completed: reconcile the joins before resolving it",
      ],
    ]);
    expect(JSON.parse(result.stdout).applied).toEqual([
      { item_id: "pm-done", system: "sentry", issue_id: "PM-CLI-2", resolution: "in_next_release" },
    ]);
    // The owned issue was never looked up, let alone resolved.
    expect(result.calls.some((call) => call.url.includes("PM-CLI-1"))).toBe(false);

    const crowded = await apply(
      [
        closed("pm-done", [{ system: "sentry", id: "PM-CLI-1" }]),
        ...["pm-o1", "pm-o2", "pm-o3", "pm-o4", "pm-o5"].map(open),
      ],
      { "PM-CLI-1": { id: "101" } },
    );
    expect(reasons(crowded.stdout)[0]?.[1]).toBe(
      "sentry issue PM-CLI-1 is still owned by pm-o1, pm-o2, pm-o3 and 2 more, which is not completed: reconcile the joins before resolving it",
    );
    expect(crowded.fetchImpl).not.toHaveBeenCalled();
  });

  it("holds an issue open for an open item whose join field is damaged, and for an owner reopened after the listing", async () => {
    // The open item names the issue twice. A claim report reads nothing from a
    // damaged field; the guard before a resolution still counts its join.
    const damagedOwner = await apply(
      [
        closed("pm-done", [{ system: "sentry", id: "PM-CLI-1" }]),
        {
          ...closed("pm-damaged", [
            { system: "sentry", id: "PM-CLI-1" },
            { system: "sentry", id: "PM-CLI-1" },
          ]),
          status: "open",
        },
      ],
      { "PM-CLI-1": { id: "101" } },
    );
    expect(damagedOwner.code).toBe(1);
    expect(reasons(damagedOwner.stdout)).toEqual([
      [
        "pm-done",
        "sentry issue PM-CLI-1 is still owned by pm-damaged, which is not completed: reconcile the joins before resolving it",
      ],
    ]);
    expect(damagedOwner.fetchImpl).not.toHaveBeenCalled();

    // The reader drops an id with a trailing space, an entry with an undeclared
    // member, and a field that is no list. Each still names the issue.
    for (const field of [
      [{ system: "sentry", id: "PM-CLI-1 " }],
      // A line break before the id: its JSON spelling would put a letter there.
      [{ system: "sentry", id: "\nPM-CLI-1" }],
      [{ system: "sentry", id: "\tPM-CLI-1\r\n" }],
      [{ system: "sentry", id: "PM-CLI-1", owner: "someone" }],
      // The id at any depth of a field that is not a list of joins.
      { joins: [null, 7, { ids: ["PM-CLI-1"] }] },
      "PM-CLI-1",
    ]) {
      const dropped = await apply(
        [
          closed("pm-done", [{ system: "sentry", id: "PM-CLI-1" }]),
          { ...closed("pm-damaged", []), status: "open", observability_issues: field },
        ],
        { "PM-CLI-1": { id: "101" } },
      );
      expect(reasons(dropped.stdout)).toEqual([
        [
          "pm-done",
          "sentry issue PM-CLI-1 is still owned by pm-damaged, which is not completed: reconcile the joins before resolving it",
        ],
      ]);
      expect(dropped.fetchImpl).not.toHaveBeenCalled();
    }
    // A damaged field that names another issue holds nothing open, and neither
    // does a clean field of an open item that joins another issue.
    const unrelated = await apply(
      [
        closed("pm-done", [{ system: "sentry", id: "PM-CLI-1" }]),
        { ...closed("pm-damaged", [{ system: "sentry", id: "PM-CLI-77 " }]), status: "open" },
        // A longer id that merely starts with the issue's id is another issue.
        { ...closed("pm-longer", [{ system: "sentry", id: "PM-CLI-10 " }]), status: "open" },
        { ...closed("pm-other", [{ system: "sentry", id: "PM-CLI-78" }]), status: "open" },
      ],
      { "PM-CLI-1": { id: "101" } },
    );
    expect(unrelated.code).toBe(0);

    // Two completed items join one issue when the plan is read. One of them is
    // reopened before the other is handled: the tracker is read again and sees it.
    const first = closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }]);
    const second = closed("pm-b", [{ system: "sentry", id: "PM-CLI-1" }]);
    const items = [first, second];
    let reads = 0;
    const readTracker = async () => {
      reads += 1;
      if (reads > 1) second.status = "open";
      return {
        pm_root: "/tracker/.agents/pm",
        items,
        terminal_statuses: ["closed", "canceled"],
        canceled_statuses: ["canceled"],
      };
    };
    const reopened = await apply(items, { "PM-CLI-1": { id: "101" } }, { readTracker });
    expect(reopened.code).toBe(1);
    expect(reasons(reopened.stdout)).toEqual([
      [
        "pm-a",
        "sentry issue PM-CLI-1 is still owned by pm-b, which is not completed: reconcile the joins before resolving it",
      ],
      // The reopened item was planned as completed, and its own fresh read refuses it.
      ["pm-b", "pm-b is now open, not completed, so its issue is not resolved"],
    ]);
    expect(reopened.fetchImpl).not.toHaveBeenCalled();
    // One read for the plan, one before each issue.
    expect(reads).toBe(3);
  });

  it("says that Sentry accepted the resolution when the read-back fails, and writes nothing", async () => {
    const items = [closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }])];
    // The update is accepted without a release binding, and the lookup after it fails.
    const issues: Record<string, SentryIssue> = {
      "PM-CLI-1": { id: "101", updatedDetails: {}, afterUpdate: { lookupStatus: 500 } },
    };
    const unverified = await apply(items, issues);
    expect(unverified.code).toBe(1);
    const [[item, reason]] = reasons(unverified.stdout) as [[string, string]];
    expect(item).toBe("pm-a");
    // The reason is clipped, so the instruction comes before the detail.
    expect(reason).toMatch(
      /^Sentry accepted the resolution of PM-CLI-1 but it could not be verified\. Check the issue and its release binding in Sentry before running again: a run as it stands records the issue as already resolved\. The verification failed: Sentry /u,
    );
    expect(unverified.calls.map((call) => call.method)).toEqual(["GET", "PUT", "GET"]);
    expect(unverified.runPm.mock.calls.filter((call) => call[0][0] === "update")).toHaveLength(0);
    expect(items[0]?.observability_issues).toEqual([{ system: "sentry", id: "PM-CLI-1" }]);

    // The run the message warns about: Sentry answers again and holds the issue
    // as resolved, so it is recorded as found, without another update.
    delete issues["PM-CLI-1"]?.lookupStatus;
    const again = await apply(items, issues);
    expect(again.code).toBe(0);
    expect(again.calls.map((call) => call.method)).toEqual(["GET"]);
    expect(JSON.parse(again.stdout).applied).toMatchObject([
      { item_id: "pm-a", issue_id: "PM-CLI-1", resolution: "already_resolved" },
    ]);
  });

  it("leaves an issue alone for the rest of the run once its resolution was not verified", async () => {
    // Two completed items join one issue, and Sentry resolves it without a release binding.
    const items = [
      closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }]),
      closed("pm-b", [{ system: "sentry", id: "PM-CLI-1" }]),
    ];
    const result = await apply(items, { "PM-CLI-1": { id: "101", updatedDetails: {} } });
    expect(result.code).toBe(1);
    const [[first, firstReason], second] = reasons(result.stdout) as [[string, string], [string, string]];
    expect(first).toBe("pm-a");
    expect(firstReason).toContain("Sentry resolved PM-CLI-1 without binding it to a release");
    // Without this, the second item would find the issue resolved and record it.
    expect(second).toEqual([
      "pm-b",
      "sentry issue PM-CLI-1 was not verified for another item earlier in this run, so it is not recorded here. Resolve that failure first, then run again",
    ]);
    expect(result.calls.map((call) => call.method)).toEqual(["GET", "PUT", "GET"]);
    expect(result.runPm.mock.calls.filter((call) => call[0][0] === "update")).toHaveLength(0);
  });

  it("says that Sentry may have accepted an update that got no answer", async () => {
    const items = [closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }])];
    const standIn = sentry({ "PM-CLI-1": { id: "101" } });
    const result = await apply(items, {}, {
      // The lookup is answered; the update is sent and no answer arrives.
      fetchImpl: (async (input: string | URL, init: RequestInit = {}) => {
        if (init.method === "PUT") throw new TypeError("socket closed");
        return standIn.fetchImpl(input, init);
      }) as unknown as typeof fetch,
    });
    expect(result.code).toBe(1);
    expect(reasons(result.stdout)).toEqual([
      [
        "pm-a",
        "Sentry could not be reached for PUT /api/0/organizations/unbrained/issues/101/ (TypeError). Sentry may have accepted the change: check the issue and its release binding before running again",
      ],
    ]);
    expect(result.runPm.mock.calls.filter((call) => call[0][0] === "update")).toHaveLength(0);
  });

  it("says the same for an update a gateway answered with a server error, and not for one Sentry refused", async () => {
    const items = [
      closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }]),
      closed("pm-b", [{ system: "sentry", id: "PM-CLI-2" }]),
    ];
    const result = await apply(items, {
      "PM-CLI-1": { id: "101", updateStatus: 502 },
      "PM-CLI-2": { id: "102", updateStatus: 403 },
    });
    expect(result.code).toBe(1);
    expect(reasons(result.stdout)).toEqual([
      [
        "pm-a",
        "Sentry answered 502 to PUT /api/0/organizations/unbrained/issues/101/. Sentry may have accepted the change: check the issue and its release binding before running again",
      ],
      // A refusal is an answer of Sentry itself: nothing was applied.
      ["pm-b", "Sentry answered 403 to PUT /api/0/organizations/unbrained/issues/102/"],
    ]);
  });

  it("verifies an accepted update by reading the issue back, whatever the update answered", async () => {
    const result = await apply(
      [closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }])],
      { "PM-CLI-1": { id: "101", updateRawBody: "<html>accepted</html>" } },
    );
    expect(result.code).toBe(0);
    expect(result.calls.map((call) => call.method)).toEqual(["GET", "PUT", "GET"]);
    expect(JSON.parse(result.stdout).applied).toMatchObject([
      { item_id: "pm-a", issue_id: "PM-CLI-1", resolution: "in_next_release" },
    ]);
  });

  it("reports an answer that is not JSON by its route, never by its body", async () => {
    const result = await apply(
      [closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }])],
      { "PM-CLI-1": { id: "101", rawBody: "Bearer write-tok is not valid here" } },
    );
    expect(reasons(result.stdout)).toEqual([
      [
        "pm-a",
        "Sentry answered GET /api/0/organizations/unbrained/shortids/PM-CLI-1/ with a body that is not JSON",
      ],
    ]);
    expect(result.stdout).not.toContain("write-tok");
    expect(result.runPm.mock.calls.filter((call) => call[0][0] === "update")).toHaveLength(0);
  });

  it("reports a tracker or a policy it cannot read as a result, and exits 1", async () => {
    const unreadableTracker = async () => {
      throw new Error("item_document_invalid: pm-a observability_issues[0].id is required");
    };
    const asJson = await run(["--apply", "--json"], { env: TOKEN_ENV, readTracker: unreadableTracker });
    expect(asJson.code).toBe(1);
    expect(JSON.parse(asJson.stdout)).toEqual({
      ok: false,
      mode: "apply",
      pending: [],
      applied: [],
      failures: [],
      unreadable: [],
      read_error: "item_document_invalid: pm-a observability_issues[0].id is required",
    });
    // A reader's diagnostic that carries the token is reported without it.
    const leaking = await run(["--json"], {
      env: TOKEN_ENV,
      readTracker: async () => {
        throw new Error("cannot read with write-token in the environment");
      },
    });
    expect(JSON.parse(leaking.stdout).read_error).toBe(
      "cannot read with [token] in the environment",
    );
    // A token pasted into a join is removed from the diagnostic that quotes it.
    const pasted = await run(["--json"], {
      env: TOKEN_ENV,
      readTracker: tracker([
        closed("pm-pasted", [
          { system: "sentry", id: "write-token" },
          { system: "sentry", id: "write-token" },
        ]),
      ]),
    });
    expect(pasted.stdout).not.toContain("write-token");
    expect(JSON.parse(pasted.stdout).unreadable).toEqual([
      { item_id: "pm-pasted", reason: "observability_issues[1] repeats sentry issue [token]" },
    ]);
    // JSON escapes a quote, so the token is removed in that spelling as well.
    const quoted = 'zq"x\\wv';
    const escaped = await run(["--json"], {
      env: { SENTRY_AUTH_TOKEN: quoted },
      readTracker: tracker([
        closed("pm-pasted", [
          { system: "sentry", id: quoted },
          { system: "sentry", id: quoted },
        ]),
      ]),
    });
    expect(escaped.stdout).not.toContain("zq");
    expect(escaped.stdout).not.toContain("wv");
    expect(JSON.parse(escaped.stdout).unreadable).toEqual([
      { item_id: "pm-pasted", reason: "observability_issues[1] repeats sentry issue [token]" },
    ]);
    // A token that reads like JSON syntax or like indentation leaves the structure of the output alone.
    for (const syntax of ['"', "  ", ":", "{"]) {
      const structural = await run(["--apply", "--json"], {
        env: { SENTRY_AUTH_TOKEN: syntax },
        readTracker: tracker([closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }])]),
      });
      expect(JSON.parse(structural.stdout)).toMatchObject({
        ok: false,
        mode: "apply",
        failures: [{ item_id: "pm-a", issue_id: "PM-CLI-1" }],
      });
    }
    const asText = await run([], { readTracker: unreadableTracker });
    expect(asText.code).toBe(1);
    expect(asText.stdout).toBe(
      "Tracker not read: item_document_invalid: pm-a observability_issues[0].id is required\n" +
        "Observability dispositions (plan): 0 pending, 0 recorded, 0 failed, 0 unreadable\n",
    );

    // A repository without the stored policy.
    const noPolicy = await run(["--json"], {
      policy: undefined,
      repositoryRoot: "/nonexistent-repository-root",
      readTracker: tracker([]),
    });
    expect(noPolicy.code).toBe(1);
    expect(JSON.parse(noPolicy.stdout).read_error).toContain("ENOENT");
  });

  it("never dispositions a canceled item: nothing was fixed, so its issue stays open", async () => {
    const items = [
      { ...closed("pm-dropped", [{ system: "sentry", id: "PM-CLI-1" }]), status: "canceled" },
    ];
    const result = await apply(items, { "PM-CLI-1": { id: "101" } });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ pending: [], applied: [], failures: [], unreadable: [] });
    expect(result.fetchImpl).not.toHaveBeenCalled();
    expect(result.runPm).not.toHaveBeenCalled();
  });

  it("reports a completed item whose join field cannot be read instead of a clean run", async () => {
    const twice = [
      { system: "sentry", id: "PM-CLI-1" },
      { system: "sentry", id: "PM-CLI-1" },
    ];
    const items = [
      closed("pm-twice", twice),
      closed("pm-other", "not a list"),
      { ...closed("pm-dropped", twice), status: "canceled" },
      { ...closed("pm-open", twice), status: "open" },
    ];
    const one = await apply(items, { "PM-CLI-1": { id: "101" } }, {}, ["--apply", "--item", "pm-twice"]);
    expect(one.code).toBe(1);
    expect(one.stdout).toBe(
      "Unreadable: pm-twice: observability_issues[1] repeats sentry issue PM-CLI-1\n" +
        "Observability dispositions (apply): 0 pending, 0 recorded, 0 failed, 1 unreadable\n",
    );
    expect(one.fetchImpl).not.toHaveBeenCalled();

    const plan = await run(["--json"], { readTracker: tracker(items) });
    expect(plan.code).toBe(1);
    expect(JSON.parse(plan.stdout)).toMatchObject({
      ok: false,
      pending: [],
      unreadable: [
        { item_id: "pm-other", reason: "observability_issues must be an array" },
        { item_id: "pm-twice", reason: "observability_issues[1] repeats sentry issue PM-CLI-1" },
      ],
    });
  });

  it("writes to the process streams and reads the process environment when a host injects nothing", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await expect(main(["--help"])).resolves.toBe(0);
      expect(String(stdout.mock.calls.at(-1)?.[0])).toContain("Usage: node scripts/release/");
      await expect(main(["--resolve"])).resolves.toBe(2);
      expect(String(stderr.mock.calls.at(-1)?.[0])).toContain("Unknown argument --resolve.");
      // Nothing is pending, so the default network and writer are resolved but never called.
      await expect(
        main(["--apply"], { policy: POLICY, readTracker: tracker([]) }),
      ).resolves.toBe(0);
      expect(String(stdout.mock.calls.at(-1)?.[0])).toBe(
        "Observability dispositions (apply): 0 pending, 0 recorded, 0 failed, 0 unreadable\n",
      );
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });

  it("refuses to write when the tracker that was read named no path, and renders a recorded disposition as text", async () => {
    const items = [closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }])];
    const { fetchImpl } = sentry({ "PM-CLI-1": { id: "101" } });
    // The default writer, with a tracker reader that names no path.
    const unbound = await run(["--apply", "--json"], {
      env: TOKEN_ENV,
      readTracker: tracker(items),
      fetchImpl,
    });
    expect(reasons(unbound.stdout)).toEqual([
      ["pm-a", "pm get pm-a failed with status 1: the tracker that was read named no path to write to"],
    ]);
    expect(fetchImpl).not.toHaveBeenCalled();

    const recorded = await apply(items, { "PM-CLI-1": { id: "101" } }, {}, [
      "--apply",
      "--sentry-project",
      "unbrained/pm-cli",
    ]);
    expect(recorded.code).toBe(0);
    expect(recorded.stdout).toBe(
      "Recorded: pm-a sentry issue PM-CLI-1 resolved (in_next_release)\n" +
        "Observability dispositions (apply): 1 pending, 1 recorded, 0 failed, 0 unreadable\n",
    );
  });

  it("records the disposition in a real tracker through the built CLI, readable from the item and its history", async () => {
    await withTempPmPath(async (context) => {
      const registered = context.runCli([
        "schema",
        "add-field",
        "observability_issues",
        "--type",
        "array",
        "--commands",
        "create,update",
        "--definition",
        JSON.stringify(FIELD_SCHEMA),
      ]);
      expect(registered.code).toBe(0);
      const created = context.runCli(
        [
          "create",
          "--title",
          "Sentry PM-CLI-42: import fault",
          "--type",
          "Task",
          "--description",
          "A fault reported by the observability system.",
          "--observability-issues",
          JSON.stringify([{ system: "sentry", id: "PM-CLI-42" }]),
          "--json",
        ],
        { expectJson: true },
      );
      expect(created.code).toBe(0);
      const id = (created.json as { item?: { id: string }; id?: string }).item?.id ??
        (created.json as { id: string }).id;
      expect(context.runCli(["close", id, "Fixed in source"]).code).toBe(0);

      // The CLI refuses a join that is not the declared shape at write time.
      const malformed = context.runCli([
        "update",
        id,
        "--observability-issues",
        JSON.stringify([{ system: "sentry" }]),
      ]);
      expect(malformed.code).not.toBe(0);
      expect(malformed.stderr).toContain("[0].id is required");
      // The refused write changed nothing: the stored join is the one created.
      const beforeApply = context.runCli(["get", id, "--json"], { expectJson: true });
      expect(
        (beforeApply.json as { item: { observability_issues: unknown } }).item.observability_issues,
      ).toEqual([{ system: "sentry", id: "PM-CLI-42" }]);

      const { fetchImpl } = sentry({ "PM-CLI-42": { id: "4242" } });
      // No injected policy, tracker reader, writer or clock: the repository's stored policy,
      // the tracker PM_PATH names, the built CLI and the real clock are used.
      const startedAt = Date.now();
      const applied = await run(["--apply", "--json"], {
        policy: undefined,
        now: undefined,
        env: TOKEN_ENV,
        repositoryRoot: process.cwd(),
        fetchImpl,
      });
      expect(JSON.parse(applied.stdout)).toMatchObject({
        ok: true,
        applied: [{ item_id: id, issue_id: "PM-CLI-42", resolution: "in_next_release" }],
        failures: [],
      });
      expect(applied.code).toBe(0);

      const stored = context.runCli(["get", id, "--json"], { expectJson: true });
      const joins = (
        stored.json as {
          item: { observability_issues: Array<{ disposition: { recorded_at: string } }> };
        }
      ).item.observability_issues;
      expect(joins).toEqual([
        {
          system: "sentry",
          id: "PM-CLI-42",
          disposition: {
            status: "resolved",
            resolution: "in_next_release",
            recorded_at: expect.any(String),
          },
        },
      ]);
      const recordedAt = Date.parse(joins[0]?.disposition.recorded_at ?? "");
      expect(recordedAt).toBeGreaterThanOrEqual(startedAt);
      expect(recordedAt).toBeLessThanOrEqual(Date.now());
      const entries = (
        await readFile(path.join(context.pmPath, "history", `${id}.jsonl`), "utf8")
      )
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { op: string; message?: string });
      expect(entries.at(-1)).toMatchObject({
        op: "update",
        message:
          "Record observability disposition: sentry issue PM-CLI-42 resolved (in_next_release)",
      });

      // Nothing is pending afterwards, so a second run changes nothing.
      const again = await run(["--apply", "--json"], {
        env: TOKEN_ENV,
        repositoryRoot: process.cwd(),
        fetchImpl,
      });
      // A run that could not read the tracker would also list nothing, and exit 1.
      expect(again.code).toBe(0);
      expect(JSON.parse(again.stdout)).toMatchObject({ ok: true, pending: [], applied: [] });
    });
  }, 60_000);
});
