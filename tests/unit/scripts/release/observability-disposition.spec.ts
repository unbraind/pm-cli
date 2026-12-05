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

interface SentryIssue {
  status?: string;
  id?: string;
  projectSlug?: string;
  lookupStatus?: number;
  updateStatus?: number;
  updatedStatus?: string;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

/** Answer the short-id lookup for one issue, or refuse it. */
function answerLookup(issue: SentryIssue | undefined): Response {
  if (!issue || issue.lookupStatus) {
    return json(issue?.lookupStatus ?? 404, { detail: "not found" });
  }
  return json(200, {
    projectSlug: issue.projectSlug ?? "pm-cli",
    group: { id: issue.id, status: issue.status ?? "unresolved" },
  });
}

/** Answer the issue update, or refuse it. */
function answerUpdate(issue: SentryIssue | undefined): Response {
  if (!issue || issue.updateStatus) {
    return json(issue?.updateStatus ?? 404, { detail: "refused" });
  }
  return json(200, { status: issue.updatedStatus ?? "resolved" });
}

/** A Sentry stand-in that answers the short-id lookup and the issue update. */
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
      return answerLookup(issues[decodeURIComponent(lookup[1] ?? "")]);
    }
    const groupId = /\/issues\/(\d+)\/$/u.exec(url)?.[1] ?? "";
    return answerUpdate(
      Object.values(issues).find((issue) => issue.id === groupId),
    );
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

const closed = (id: string, issues: unknown) => ({
  id,
  status: "closed",
  type: "Issue",
  observability_issues: issues,
});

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

const tracker = (items: unknown[]) => async () => ({
  items,
  terminal_statuses: ["closed", "canceled"],
});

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
    });
    const one = await run(["--item", "pm-b"], { readTracker, fetchImpl, runPm });
    expect(one.stdout).toBe(
      "Pending: pm-b sentry issue PM-CLI-2\n" +
        "Observability dispositions (plan): 1 pending, 0 recorded, 0 failed\n",
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(runPm).not.toHaveBeenCalled();
  });

  it("resolves each issue for the next release and records it on the item through pm update", async () => {
    const { fetchImpl, calls } = sentry({
      "PM-CLI-1": { id: "101" },
      "PM-CLI-2": { id: "102", status: "resolved" },
    });
    const runPm = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));
    const result = await run(["--apply", "--json"], {
      env: { SENTRY_PERSONAL_ADMIN_TOKEN: "write-token", SENTRY_URL: "https://de.sentry.io/" },
      readTracker: tracker([
        closed("pm-a", [
          { system: "sentry", id: "PM-CLI-1" },
          { system: "sentry", id: "PM-CLI-2" },
        ]),
      ]),
      fetchImpl,
      runPm,
    });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      mode: "apply",
      applied: [
        { item_id: "pm-a", system: "sentry", issue_id: "PM-CLI-1", resolution: "in_next_release" },
        { item_id: "pm-a", system: "sentry", issue_id: "PM-CLI-2", resolution: "already_resolved" },
      ],
      failures: [],
    });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET https://de.sentry.io/api/0/organizations/unbrained/shortids/PM-CLI-1/",
      "PUT https://de.sentry.io/api/0/organizations/unbrained/issues/101/",
      "GET https://de.sentry.io/api/0/organizations/unbrained/shortids/PM-CLI-2/",
    ]);
    expect(calls[1]?.body).toEqual({ status: "resolvedInNextRelease" });
    expect(calls[1]?.headers).toMatchObject({
      Authorization: "Bearer write-token",
      "Content-Type": "application/json",
    });
    expect(calls[0]?.headers).not.toHaveProperty("Content-Type");

    const first = { status: "resolved", resolution: "in_next_release", recorded_at: NOW.toISOString() };
    expect(runPm).toHaveBeenNthCalledWith(1, [
      "update",
      "pm-a",
      "--observability-issues",
      JSON.stringify([
        { system: "sentry", id: "PM-CLI-1", disposition: first },
        { system: "sentry", id: "PM-CLI-2" },
      ]),
      "--force",
      "--message",
      "Record observability disposition: sentry issue PM-CLI-1 resolved (in_next_release)",
    ]);
    // The second write of one item starts from the first write, so neither disposition is lost.
    expect(JSON.parse(runPm.mock.calls[1]?.[0]?.[3] as string)).toEqual([
      { system: "sentry", id: "PM-CLI-1", disposition: first },
      {
        system: "sentry",
        id: "PM-CLI-2",
        disposition: { ...first, resolution: "already_resolved" },
      },
    ]);
  });

  it("reports every failure by item and issue, keeps going, and exits 1", async () => {
    const { fetchImpl, calls } = sentry({
      "PM-CLI-1": { id: "101", projectSlug: "other" },
      "PM-CLI-2": { id: "not-a-number" },
      "PM-CLI-3": { id: "103", updateStatus: 403 },
      "PM-CLI-4": { id: "104", updatedStatus: "unresolved" },
      "PM-CLI-5": { id: "105" },
      "PM-CLI-6": { lookupStatus: 500 },
      "PM-CLI-7": { id: "107" },
      "PM-CLI-8": {},
    });
    const runPm = vi.fn((args: string[]) =>
      args[1] === "pm-e"
        ? { status: 2, stdout: "", stderr: "refused: locked\nmore" }
        : { status: 0, stdout: "", stderr: "" },
    );
    const result = await run(["--apply", "--json"], {
      env: { SENTRY_AUTH_TOKEN: "write-token" },
      readTracker: tracker([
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
      ]),
      fetchImpl,
      runPm,
    });
    expect(result.code).toBe(1);
    const report = JSON.parse(result.stdout);
    expect(report.ok).toBe(false);
    expect(report.applied).toEqual([
      { item_id: "pm-i", system: "sentry", issue_id: "PM-CLI-7", resolution: "in_next_release" },
    ]);
    expect(
      report.failures.map((row: { item_id: string; reason: string }) => [row.item_id, row.reason]),
    ).toEqual([
      ["pm-a", "PM-CLI-1 belongs to project other, not pm-cli"],
      ["pm-b", "Sentry gave no numeric issue id for PM-CLI-2"],
      ["pm-c", "Sentry answered 403 to PUT /api/0/organizations/unbrained/issues/103/"],
      ["pm-d", "Sentry left PM-CLI-4 in status unresolved"],
      [
        "pm-e",
        "the issue is resolved in sentry but pm update pm-e failed with status 2: refused: locked",
      ],
      ["pm-f", "Sentry answered 500 to GET /api/0/organizations/unbrained/shortids/PM-CLI-6/"],
      ["pm-g", "observability system datadog has no disposition adapter"],
      ["pm-h", "../../projects is not a sentry issue id"],
      ["pm-j", "Sentry gave no numeric issue id for PM-CLI-8"],
    ]);
    // An id of the wrong shape and an unknown system never reach the network.
    expect(calls.some((call) => call.url.includes("projects") || call.url.includes("DD-1"))).toBe(false);
    expect(calls[0]?.url).toBe("https://sentry.io/api/0/organizations/unbrained/shortids/PM-CLI-1/");
  });

  it("refuses to apply without a token, without a declared system, and renders failures as text", async () => {
    const { fetchImpl } = sentry({ "PM-CLI-1": { id: "101" } });
    const runPm = vi.fn();
    const readTracker = tracker([closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }])]);
    const tokenless = await run(["--apply"], { env: {}, readTracker, fetchImpl, runPm });
    expect(tokenless.code).toBe(1);
    expect(tokenless.stdout).toBe(
      "Failed: pm-a sentry issue PM-CLI-1: no Sentry token: set SENTRY_PERSONAL_ADMIN_TOKEN or SENTRY_AUTH_TOKEN\n" +
        "Observability dispositions (apply): 1 pending, 0 recorded, 1 failed\n",
    );
    const undeclared = await run(["--apply", "--json"], {
      env: { SENTRY_AUTH_TOKEN: "write-token", SENTRY_BASE_URL: "https://sentry.example" },
      policy: { ...POLICY, systems: [{ id: "other", issue_id_prefix: "OPS-" }] },
      readTracker,
      fetchImpl,
      runPm,
    });
    expect(JSON.parse(undeclared.stdout).failures[0].reason).toBe(
      "observability system sentry has no disposition adapter",
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(runPm).not.toHaveBeenCalled();

    const thrown = await run(["--apply"], {
      env: { SENTRY_AUTH_TOKEN: "write-token" },
      readTracker,
      fetchImpl: (async () => {
        throw "offline";
      }) as unknown as typeof fetch,
      runPm,
    });
    expect(thrown.stdout).toContain("Failed: pm-a sentry issue PM-CLI-1: offline\n");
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
        "Observability dispositions (apply): 0 pending, 0 recorded, 0 failed\n",
      );
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });

  it("renders recorded dispositions as text and has nothing to do on a clean tracker", async () => {
    const { fetchImpl } = sentry({ "PM-CLI-1": { id: "101" } });
    const recorded = await run(["--apply", "--sentry-project", "unbrained/pm-cli"], {
      env: { SENTRY_AUTH_TOKEN: "write-token" },
      readTracker: tracker([closed("pm-a", [{ system: "sentry", id: "PM-CLI-1" }])]),
      fetchImpl,
      runPm: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    expect(recorded.code).toBe(0);
    expect(recorded.stdout).toBe(
      "Recorded: pm-a sentry issue PM-CLI-1 resolved (in_next_release)\n" +
        "Observability dispositions (apply): 1 pending, 1 recorded, 0 failed\n",
    );
    const clean = await run(["--apply"], { env: {}, readTracker: tracker([]) });
    expect(clean.code).toBe(0);
    expect(clean.stdout).toBe(
      "Observability dispositions (apply): 0 pending, 0 recorded, 0 failed\n",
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
        "--force",
      ]);
      expect(malformed.code).not.toBe(0);

      const { fetchImpl } = sentry({ "PM-CLI-42": { id: "4242" } });
      // No injected policy or clock: the repository's stored policy and the real clock are used.
      const startedAt = Date.now();
      const applied = await run(["--apply", "--json"], {
        policy: undefined,
        now: undefined,
        env: { SENTRY_AUTH_TOKEN: "write-token" },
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
        env: { SENTRY_AUTH_TOKEN: "write-token" },
        repositoryRoot: process.cwd(),
        fetchImpl,
      });
      expect(JSON.parse(again.stdout)).toMatchObject({ pending: [], applied: [] });
    });
  }, 60_000);
});
