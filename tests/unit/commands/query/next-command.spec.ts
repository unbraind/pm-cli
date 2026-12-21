import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  _testOnlyNextCommand as nextInternals,
  NEXT_OUTPUT_VALUES,
  renderNextMarkdown,
  resolveNextOutputFormat,
  runNext,
  type NextResult,
} from "../../../../src/cli/commands/query/next.js";
import { EXIT_CODE } from "../../../../src/core/shared/constants.js";
import { resolveRuntimeStatusRegistry } from "../../../../src/core/schema/runtime-schema.js";
import type { ActionableEntry } from "../../../../src/core/item/actionability.js";
import { applyNextRankingPolicy, describeRankingPolicyReason } from "../../../../src/sdk/query/next-ranking-policy.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { formatBuiltInOutput } from "../../../../src/core/output/output.js";
import {
  withTempPmPath,
  type TempPmContext,
} from "../../../helpers/withTempPmPath.js";

interface CreateItemOptions {
  title: string;
  type?: string;
  status?: string;
  priority?: string;
  parent?: string;
  deadline?: string;
  blockedBy?: string;
  dep?: string;
}

/** Seed a real isolated CLI item with optional hierarchy, deadline, and blocker context. */
function createItem(
  context: TempPmContext,
  options: CreateItemOptions,
): string {
  const args = [
    "create",
    "--json",
    "--title",
    options.title,
    "--description",
    `${options.title} description`,
    "--type",
    options.type ?? "Task",
    "--status",
    options.status ?? "open",
    "--priority",
    options.priority ?? "2",
    "--body",
    "",
  ];
  if (options.parent) args.push("--parent", options.parent);
  if (options.deadline) args.push("--deadline", options.deadline);
  if (options.blockedBy) args.push("--blocked-by", options.blockedBy);
  if (options.dep) {
    args.push("--allow-unresolved-deps", "--dep", options.dep);
  }
  const created = context.runCli(args, { expectJson: true });
  expect(created.code).toBe(0);
  return (created.json as { item: { id: string } }).item.id;
}

/** Offset deadlines with whole-day margins so relative-day assertions survive clock boundaries. */
function deadlineOffsetMs(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}
const DAY_MS = 24 * 60 * 60 * 1000;

describe("resolveNextOutputFormat", () => {
  it("exposes the supported output formats", () => {
    expect([...NEXT_OUTPUT_VALUES]).toEqual(["markdown", "toon", "json"]);
  });

  it("defaults to toon and honours an explicit command format", () => {
    expect(resolveNextOutputFormat({}, {})).toBe("toon");
    expect(resolveNextOutputFormat({ format: "MARKDOWN" }, {})).toBe(
      "markdown",
    );
  });

  it("forces json under global --json and rejects a conflicting command format", () => {
    expect(resolveNextOutputFormat({}, { json: true })).toBe("json");
    expect(resolveNextOutputFormat({ format: "json" }, { json: true })).toBe(
      "json",
    );
    expect(() =>
      resolveNextOutputFormat({ format: "toon" }, { json: true }),
    ).toThrow(/Cannot combine --json/);
  });

  it("rejects an unknown command format", () => {
    expect(() => resolveNextOutputFormat({ format: "yaml" }, {})).toThrow(
      /markdown\|toon\|json/,
    );
  });
});

describe("runNext", () => {
  it("enforces an explicit ready-selection budget without confusing omission with no work", async () => {
    await withTempPmPath(async (context) => {
      const empty = await runNext({ tokenBudget: 32 }, { path: context.pmPath });
      expect(empty.truncation?.ready_budget).toMatchObject({ omitted_count: 0, within_budget: true, recommendation_omitted: false });
      const first = createItem(context, { title: "Highest priority", priority: "0" });
      createItem(context, { title: "Second priority", priority: "1" });
      createItem(context, { title: "Third priority", priority: "2" });
      const tiny = await runNext({ tokenBudget: 10 }, { path: context.pmPath });
      expect(tiny.recommended).toBeNull();
      expect(tiny.ready).toEqual([]);
      expect(tiny.summary.ready).toBe(3);
      expect(tiny.truncation).toMatchObject({
        ready_total: 3,
        ready_budget: { budget_tokens: 10, omitted_count: 3, within_budget: false },
      });
      expect(tiny.suggestions?.join(" ")).toContain("--token-budget");
      expect(tiny.suggestions?.join(" ")).not.toContain("pm create");
      expect(renderNextMarkdown(tiny)).toContain("Recommendation omitted by the selection budget");
      const roomy = await runNext({ tokenBudget: 5000 }, { path: context.pmPath });
      expect(roomy.recommended?.id).toBe(first);
      expect(roomy.ready).toHaveLength(2);
      const rowLimited = await runNext({ limit: "1", tokenBudget: 5000 }, { path: context.pmPath });
      expect(rowLimited.ready).toHaveLength(1);
      expect(rowLimited.truncation).toMatchObject({ ready_total: 3, ready_budget: { omitted_count: 0 } });
      const intent = await runNext({ for: "execute", tokenBudget: 5000 }, { path: context.pmPath });
      expect(intent.recommended?.id).toBe(first);
      expect(intent.truncation?.ready_budget).toBeUndefined();
      const limitedIntent = await runNext({ for: "execute", tokenBudget: 32 }, { path: context.pmPath });
      expect(limitedIntent.truncation?.ready_budget).toMatchObject({ omitted_count: 3, within_budget: true });
      const recommendedOnly = { recommended: roomy.recommended, ready: [] };
      const oneRowBudget = Math.max(...(["json", "toon"] as const).map((format) =>
        Math.ceil(Buffer.byteLength(formatBuiltInOutput(recommendedOnly, format), "utf8") / 4),
      ));
      const bounded = await runNext({ tokenBudget: oneRowBudget, explainRanking: true }, { path: context.pmPath });
      expect(bounded.recommended?.id).toBe(first);
      expect(bounded.ready).toEqual([]);
      expect(bounded.ranking?.items.map((row) => row.id)).toEqual([first]);
      expect(bounded.truncation?.ready_budget).toMatchObject({
        estimated_tokens: oneRowBudget, omitted_count: 2, within_budget: true,
      });
      const twoRowBudget = Math.max(...(["json", "toon"] as const).map((format) =>
        Math.ceil(Buffer.byteLength(formatBuiltInOutput({ recommended: roomy.recommended, ready: roomy.ready.slice(0, 1) }, format), "utf8") / 4),
      ));
      const partial = await runNext({ tokenBudget: twoRowBudget }, { path: context.pmPath });
      expect(partial.ready.map((row) => row.id)).toEqual(roomy.ready.slice(0, 1).map((row) => row.id));
      for (const format of ["json", "toon"] as const) {
        const cli = context.runCli(["next", "--token-budget", String(oneRowBudget), "--format", format], { expectJson: format === "json" });
        expect(cli.code).toBe(0);
        expect(cli.stdout).toContain("ready_budget");
      }
    });
  });

  it("reports a null selection budget unless requested and audits the complete envelope under the universal ceiling (GH-1627)", async () => {
    await withTempPmPath(async (context) => {
      createItem(context, { title: "Audited ready work", priority: "1" });
      createItem(context, { title: "Audited second work", priority: "2" });
      const unbudgeted = await runNext({}, { path: context.pmPath });
      expect(unbudgeted.filters.token_budget).toBeNull();
      expect(unbudgeted.truncation?.ready_budget).toBeUndefined();
      const budgeted = await runNext({ tokenBudget: 5000 }, { path: context.pmPath });
      expect(budgeted.filters.token_budget).toBe(5000);
      const plain = context.runCli(["next", "--json"], { expectJson: true });
      expect(plain.code).toBe(0);
      expect((plain.json as { read_output?: unknown }).read_output).toBeUndefined();
      for (const format of ["json", "toon"] as const) {
        const audited = context.runCli(
          ["next", "--token-budget", "5000", "--format", format],
          { expectJson: format === "json" },
        );
        expect(audited.code).toBe(0);
        if (format === "json") {
          const envelope = audited.json as {
            read_output: Record<string, unknown>;
            filters: { token_budget: number | null };
          };
          expect(envelope.filters.token_budget).toBe(5000);
          expect(envelope.read_output).toMatchObject({
            command: "next",
            budget_source: "default",
            within_budget: true,
            result_omitted: false,
          });
          expect(envelope.read_output.legacy_aliases_used).not.toContain("--token-budget");
          expect(typeof envelope.read_output.budget_tokens).toBe("number");
          expect(envelope.read_output.estimated_tokens as number).toBeGreaterThan(0);
          expect(envelope.read_output.estimated_tokens as number).toBeLessThanOrEqual(
            envelope.read_output.budget_tokens as number,
          );
        } else {
          expect(audited.stdout).toContain("read_output:");
          expect(audited.stdout).toContain('budget_source: "default"');
          expect(audited.stdout).toContain("token_budget: 5000");
        }
      }
      const intent = context.runCli(["next", "--for", "execute", "--json"], { expectJson: true });
      expect(intent.code).toBe(0);
      const intentEnvelope = intent.json as {
        context_intent?: { within_budget?: boolean };
        read_output?: unknown;
      };
      if (intentEnvelope.context_intent?.within_budget === true) {
        expect(intentEnvelope.read_output).toBeUndefined();
      }
    });
  });

  describe("ranking policy (GH-1618)", () => {
    function seedChurnedLog(context: TempPmContext): { log: string; p0: string; p1: string } {
      const log = createItem(context, { title: "Hosted auto-update runs (append-only log)", priority: "2" });
      for (let index = 0; index < 12; index += 1) {
        const comment = context.runCli(["comments", log, `hourly run ${index} ok`, "--json"], { expectJson: true });
        expect(comment.code).toBe(0);
      }
      const p1 = createItem(context, { title: "Older P1 feature", priority: "1" });
      const p0 = createItem(context, { title: "Production incident", priority: "0" });
      return { log, p0, p1 };
    }

    it("keeps a ready P0 above an automated P2 log under the default priority floor and discloses the policy", async () => {
      await withTempPmPath(async (context) => {
        const { log, p0, p1 } = seedChurnedLog(context);
        const result = await runNext({ explainRanking: true }, { path: context.pmPath });
        expect(result.filters.ranking_policy).toBe("priority_floor");
        expect(result.recommended?.id).toBe(p0);
        expect([result.recommended?.id, ...result.ready.map((row) => row.id)]).toEqual([p0, p1, log]);
        expect(result.ranking?.items.map((row) => [row.id, row.rank])).toEqual([[p0, 1], [p1, 2], [log, 3]]);
        const reasons = result.recommended?.reasons ?? [];
        const logScore = result.ranking?.items.find((row) => row.id === log)?.score ?? 0;
        const p0Score = result.ranking?.items.find((row) => row.id === p0)?.score ?? 0;
        if (logScore > p0Score) {
          expect(reasons).toContain("priority floor (relevance rank 2)");
        } else {
          expect(reasons.some((reason) => reason.startsWith("priority floor"))).toBe(false);
        }
      });
    });

    it("keeps the blended order under the weighted policy and names the higher-priority work it passed over", async () => {
      await withTempPmPath(async (context) => {
        const { log, p0 } = seedChurnedLog(context);
        const result = await runNext({ rankingPolicy: "weighted", explainRanking: true }, { path: context.pmPath });
        expect(result.filters.ranking_policy).toBe("weighted");
        const byScore = [...(result.ranking?.items ?? [])].sort((left, right) => right.score - left.score || left.baseline_rank - right.baseline_rank);
        expect(result.recommended?.id).toBe(byScore[0]?.id);
        if (result.recommended?.id === log) {
          expect(result.recommended?.reasons).toContain("relevance over p0 ready work");
        } else {
          expect(result.recommended?.id).toBe(p0);
        }
      });
    });

    it("discloses the passed-over relevance leader in the recommendation reasons under both policies", async () => {
      await withTempPmPath(async (context) => {
        // The P0 is older; the P2 log is newer and churned, so relevance ranks the log first.
        const p0 = createItem(context, { title: "Older production incident", priority: "0" });
        const log = createItem(context, { title: "Hourly automation log", priority: "2" });
        for (let index = 0; index < 12; index += 1) {
          expect(context.runCli(["comments", log, `hourly run ${index} ok`, "--json"], { expectJson: true }).code).toBe(0);
        }
        const floor = await runNext({ explainRanking: true }, { path: context.pmPath });
        expect(floor.recommended?.id).toBe(p0);
        expect(floor.recommended?.reasons).toContain("priority floor (relevance rank 2)");
        const weighted = await runNext({ rankingPolicy: "weighted" }, { path: context.pmPath });
        expect(weighted.recommended?.id).toBe(log);
        expect(weighted.recommended?.reasons).toContain("relevance over p0 ready work");
      });
    });

    it("resumes a workflow's own in-progress status first, not only the literal in_progress", () => {
      // A start writes the workflow's in-progress status only when it is registered, so the fixture registers it.
      const statusRegistry = resolveRuntimeStatusRegistry({ statuses: [
        { id: "open", roles: ["default_open"] },
        { id: "doing", roles: ["active"] },
        { id: "closed", roles: ["terminal", "terminal_done", "default_close"] },
      ], workflow: { open_status: "open", in_progress_status: "doing", close_status: "closed" } } as never);
      const ranked = [
        { id: "pm-p0", rank: 1, item: { id: "pm-p0", priority: 0, status: "open" } },
        { id: "pm-wip", rank: 2, item: { id: "pm-wip", priority: 3, status: "doing" } },
      ] as unknown as Parameters<typeof applyNextRankingPolicy>[0];
      applyNextRankingPolicy(ranked, statusRegistry, "priority_floor", "default-weighted-v1");
      expect(ranked.map((entry) => entry.id)).toEqual(["pm-wip", "pm-p0"]);
      const entry = (id: string, priority: number, status: string) =>
        ({ item: { id, priority, status } }) as unknown as ActionableEntry;
      expect(
        describeRankingPolicyReason([entry("pm-log", 2, "open"), entry("pm-wip", 0, "doing")], new Map(), statusRegistry, "weighted"),
      ).toBeUndefined();
    });

    it("names the policy disagreement only when the leader differs from the relevance or priority order", () => {
      const statusRegistry = resolveRuntimeStatusRegistry();
      const entry = (id: string, priority: number, status = "open") =>
        ({ item: { id, priority, status } }) as unknown as ActionableEntry;
      const reasonFor = describeRankingPolicyReason;
      const ranks = new Map([["pm-log", 1], ["pm-p0", 2], ["pm-wip", 3]]);
      expect(reasonFor([], ranks, statusRegistry, "weighted")).toBeUndefined();
      expect(reasonFor([entry("pm-p0", 0), entry("pm-log", 2)], ranks, statusRegistry, "priority_floor")).toBe(
        "priority floor (relevance rank 2)",
      );
      expect(reasonFor([entry("pm-log", 2), entry("pm-p0", 0)], ranks, statusRegistry, "priority_floor")).toBeUndefined();
      expect(reasonFor([entry("pm-log", 2), entry("pm-p0", 0)], ranks, statusRegistry, "weighted")).toBe(
        "relevance over p0 ready work",
      );
      expect(
        reasonFor([entry("pm-log", 2), entry("pm-wip", 0, "in_progress"), entry("pm-p3", 3)], ranks, statusRegistry, "weighted"),
      ).toBeUndefined();
    });

    it("still resumes in-progress work before a higher-priority ready item under the floor", async () => {
      await withTempPmPath(async (context) => {
        const { p0 } = seedChurnedLog(context);
        const resumed = createItem(context, { title: "Half-done chore", priority: "3", status: "in_progress" });
        const result = await runNext({}, { path: context.pmPath });
        expect(result.recommended?.id).toBe(resumed);
        expect(result.ready[0]?.id).toBe(p0);
      });
    });

    it("reads the policy from the context.next_ranking_policy setting and refuses unknown values", async () => {
      await withTempPmPath(async (context) => {
        seedChurnedLog(context);
        const set = context.runCli(["config", "project", "set", "context_next_ranking_policy", "weighted", "--json"], { expectJson: true });
        expect(set.code, set.stderr).toBe(0);
        const configured = await runNext({}, { path: context.pmPath });
        expect(configured.filters.ranking_policy).toBe("weighted");
        const overridden = await runNext({ rankingPolicy: "priority_floor" }, { path: context.pmPath });
        expect(overridden.filters.ranking_policy).toBe("priority_floor");
        await expect(
          runNext({ rankingPolicy: "random" as never }, { path: context.pmPath }),
        ).rejects.toMatchObject({
          exitCode: EXIT_CODE.USAGE,
          context: expect.objectContaining({ code: "invalid_argument_value" }),
        });
        const cli = context.runCli(["next", "--json"], { expectJson: true });
        expect(cli.code).toBe(0);
        expect((cli.json as { filters: { ranking_policy: string } }).filters.ranking_policy).toBe("weighted");
      });
    });
  });

  it("resolves caller identity through settings and unknown fallbacks", () => {
    const previousAuthor = process.env.PM_AUTHOR;
    delete process.env.PM_AUTHOR;
    try {
      expect(
        nextInternals.partitionCallerOwnedReady([], "settings-author"),
      ).toEqual({ available: [], held: [] });
      expect(nextInternals.partitionCallerOwnedReady([], "   ")).toEqual({
        available: [],
        held: [],
      });
      expect(
        nextInternals.partitionCallerOwnedReady(
          [],
          "settings-author",
          "explicit-author",
        ),
      ).toEqual({ available: [], held: [] });
      expect(
        nextInternals.resolveNextCallerAuthor(
          { assignee: " delegated-agent " },
          "settings-author",
        ),
      ).toBe("delegated-agent");
      expect(
        nextInternals.resolveNextCallerAuthor(
          { assignee: " ", callerAuthor: "caller-agent" },
          "settings-author",
        ),
      ).toBe("caller-agent");
    } finally {
      if (previousAuthor === undefined) delete process.env.PM_AUTHOR;
      else process.env.PM_AUTHOR = previousAuthor;
    }
  });

  it("recommends in-progress work first, ranks ready leaves, and lists blocked leaves with their blockers", async () => {
    await withTempPmPath(async (context) => {
      const epic = createItem(context, { title: "Build auth", type: "Epic" });
      const child = createItem(context, {
        title: "Design schema",
        parent: epic,
        priority: "1",
      });
      const blocker = createItem(context, {
        title: "Provision DB",
        priority: "0",
      });
      const blockee = createItem(context, {
        title: "Run migration",
        priority: "0",
        dep: `id=${blocker},kind=blocked_by`,
      });
      const wip = createItem(context, {
        title: "Already underway",
        priority: "2",
      });
      context.runCli(["update", wip, "--status", "in_progress", "--json"], {
        expectJson: true,
      });

      const result = await runNext({}, { path: context.pmPath });

      expect(result.recommended?.id).toBe(wip);
      expect(result.recommended?.reasons).toContain(
        "resume work",
      );
      const readyIds = result.ready.map((entry) => entry.id);
      expect(readyIds).toContain(child);
      expect(readyIds).toContain(blocker);
      expect(readyIds).not.toContain(epic);
      expect(readyIds).not.toContain(blockee);

      const blockerRow = result.ready.find((entry) => entry.id === blocker);
      expect(blockerRow?.unblocks).toEqual([blockee]);

      expect(result.blocked.map((entry) => entry.id)).toEqual([blockee]);
      expect(result.blocked[0].blockers).toEqual([
        { id: blocker, title: "Provision DB", status: "open" },
      ]);
      expect(result.summary).toMatchObject({
        recommended: true,
        in_progress: 1,
        containers: 1,
      });
    });
  });

  it("rationalises an open recommendation with priority, deadline, parent, resolved blockers, and downstream unblocks", async () => {
    await withTempPmPath(async (context) => {
      const epic = createItem(context, { title: "Parent epic", type: "Epic" });
      const doneBlocker = createItem(context, {
        title: "Already done",
        status: "open",
      });
      context.runCli(["close", doneBlocker, "done", "--json"], {
        expectJson: true,
      });
      const focus = createItem(context, {
        title: "Focus task",
        priority: "0",
        parent: epic,
        deadline: deadlineOffsetMs(5 * DAY_MS),
        dep: `id=${doneBlocker},kind=blocked_by`,
      });
      createItem(context, {
        title: "Downstream",
        dep: `id=${focus},kind=blocked_by`,
      });

      const result = await runNext({}, { path: context.pmPath });
      expect(result.recommended?.id).toBe(focus);
      const reasons = result.recommended?.reasons ?? [];
      expect(reasons).toContain("ready");
      expect(reasons).toContain("p0 (highest)");
      expect(reasons).toContain("all blockers resolved");
      expect(reasons).toContain(`advances ${epic}`);
      expect(
        reasons.some(
          (reason) => reason.startsWith("deadline ") && reason.includes("(in "),
        ),
      ).toBe(true);
      expect(reasons).toContain("unblocks 1 item(s)");
      expect(result.recommended?.unblocks).toHaveLength(1);
      expect(reasons.join(" ")).not.toContain(result.recommended!.unblocks[0]);
    });
  });

  it("renders overdue and due-today deadline rationales", async () => {
    await withTempPmPath(async (context) => {
      createItem(context, {
        title: "Overdue task",
        priority: "0",
        deadline: deadlineOffsetMs(-5 * DAY_MS),
      });
      const overdue = await runNext({}, { path: context.pmPath });
      expect(
        overdue.recommended?.reasons.some((reason) =>
          reason.includes("(overdue "),
        ),
      ).toBe(true);
    });
    await withTempPmPath(async (context) => {
      // A date-only deadline of today resolves to today's UTC midnight, so the
      // calendar-date delta is exactly 0 regardless of the wall-clock time.
      const todayDate = new Date(Date.now()).toISOString().slice(0, 10);
      createItem(context, {
        title: "Due today",
        priority: "0",
        deadline: todayDate,
      });
      const today = await runNext({}, { path: context.pmPath });
      expect(
        today.recommended?.reasons.some((reason) =>
          reason.includes("(due today)"),
        ),
      ).toBe(true);
    });
  });

  it("ranks multiple blocked leaves by criticality", async () => {
    await withTempPmPath(async (context) => {
      const blocker = createItem(context, { title: "Shared blocker" });
      const high = createItem(context, {
        title: "High blocked",
        priority: "0",
        dep: `id=${blocker},kind=blocked_by`,
      });
      const low = createItem(context, {
        title: "Low blocked",
        priority: "3",
        dep: `id=${blocker},kind=blocked_by`,
      });
      const result = await runNext({}, { path: context.pmPath });
      // The shared blocker is the only ready leaf; both dependents are blocked and
      // ranked p0 before p3.
      expect(result.blocked.map((entry) => entry.id)).toEqual([high, low]);
      expect(result.recommended?.id).toBe(blocker);
    });
  });

  it("keeps ready rows in recommendation order and separates human-gated decisions", async () => {
    await withTempPmPath(async (context) => {
      const p3 = createItem(context, { title: "Lowest", priority: "3" });
      const p1 = createItem(context, { title: "Highest", priority: "1" });
      const p2 = createItem(context, { title: "Middle", priority: "2" });
      const decision = createItem(context, {
        title: "Maintainer choice",
        type: "Decision",
        priority: "0",
      });
      const foreignDecision = createItem(context, {
        title: "Other maintainer choice",
        type: "Decision",
        priority: "1",
      });
      context.runCli(
        ["update", foreignDecision, "--assignee", "other-agent", "--json"],
        { expectJson: true },
      );
      const result = await runNext({}, { path: context.pmPath });
      expect(result.recommended?.id).toBe(p1);
      expect(result.recommended?.rank).toBe(1);
      expect(result.ready.map((entry) => [entry.id, entry.rank])).toEqual([
        [p2, 2],
        [p3, 3],
      ]);
      expect(result.decision_needed.map((entry) => entry.id)).toEqual([
        decision,
        foreignDecision,
      ]);
      expect(result.held_by_others).toEqual([]);
      const optedIn = await runNext(
        { includeDecisions: true },
        { path: context.pmPath },
      );
      expect(optedIn.recommended?.id).toBe(decision);
      expect(optedIn.decision_needed).toEqual([]);
      expect(optedIn.held_by_others).toEqual([
        {
          id: foreignDecision,
          assignee: "other-agent",
          claimed_at: expect.any(String),
          idle_hours: 0,
          stale: false,
        },
      ]);

      const numericPriority = await runNext(
        { priority: 2 },
        { path: context.pmPath },
      );
      expect(numericPriority.recommended?.id).toBe(p2);
    });
  });

  it("reports complete counts when decision and foreign-held queues are bounded", async () => {
    await withTempPmPath(async (context) => {
      createItem(context, { title: "Decision one", type: "Decision" });
      createItem(context, { title: "Decision two", type: "Decision" });
      const foreignOne = createItem(context, { title: "Foreign one" });
      const foreignTwo = createItem(context, { title: "Foreign two" });
      context.runCli(
        ["update", foreignOne, "--assignee", "other-agent", "--json"],
        { expectJson: true },
      );
      context.runCli(
        ["update", foreignTwo, "--assignee", "other-agent", "--json"],
        { expectJson: true },
      );

      const result = await runNext({ limit: "1" }, { path: context.pmPath });
      expect(result.decision_needed).toHaveLength(1);
      expect(result.held_by_others).toHaveLength(1);
      expect(result.truncation).toEqual({
        decision_needed_total: 2,
        held_by_others_total: 2,
      });
      expect(result.summary).toMatchObject({
        decision_needed: 2,
        held_by_others: 2,
      });
    });
  });

  it("keeps completed containers behind concrete leaf work and marks container closeout rationale", async () => {
    await withTempPmPath(async (context) => {
      const completedEpic = createItem(context, {
        title: "Completed platform epic",
        type: "Epic",
        priority: "0",
      });
      const shippedChild = createItem(context, {
        title: "Already shipped",
        parent: completedEpic,
        priority: "0",
      });
      context.runCli(["close", shippedChild, "shipped", "--json"], {
        expectJson: true,
      });
      const leaf = createItem(context, {
        title: "Actual next leaf",
        priority: "1",
      });

      const result = await runNext({}, { path: context.pmPath });
      expect(result.recommended?.id).toBe(leaf);
      expect(result.ready).toEqual([]);

      context.runCli(["close", leaf, "done", "--json"], { expectJson: true });
      const closeoutOnly = await runNext({}, { path: context.pmPath });
      expect(closeoutOnly.recommended?.id).toBe(completedEpic);
      expect(closeoutOnly.ready).toEqual([]);
      expect(closeoutOnly.recommended?.reasons).toContain(
        "completed container — governance closeout",
      );
    });
  });

  it("scopes to a parent subtree, honours --limit/--blocked-limit, and --ready-only", async () => {
    await withTempPmPath(async (context) => {
      const epic = createItem(context, { title: "Scoped epic", type: "Epic" });
      const inSubtree = createItem(context, {
        title: "Subtree leaf",
        parent: epic,
      });
      createItem(context, { title: "Outside leaf" });
      const scoped = await runNext({ parent: epic }, { path: context.pmPath });
      expect(scoped.recommended?.id).toBe(inSubtree);
      expect(scoped.ready).toEqual([]);
      expect(scoped.filters.parent).toBe(epic);

      const limited = await runNext({ limit: "1" }, { path: context.pmPath });
      expect(limited.ready).toHaveLength(1);
      expect(limited.filters.limit).toBe(1);
      // An omitted --blocked-limit defaults to the resolved --limit.
      expect(limited.filters.blocked_limit).toBe(1);

      // A non-positive --limit falls back to the default cap (surfaces both ready leaves).
      const zeroLimit = await runNext({ limit: "0" }, { path: context.pmPath });
      expect(zeroLimit.filters.limit).toBe(5);
      expect(zeroLimit.ready).toHaveLength(1);

      const readyOnly = await runNext(
        { readyOnly: true },
        { path: context.pmPath },
      );
      expect(readyOnly.filters.ready_only).toBe(true);
      expect(readyOnly.blocked).toHaveLength(0);
    });
  });

  it("keeps complete ready semantics when token packing omits large identities", async () => {
    await withTempPmPath(async (context) => {
      for (let index = 0; index < 3; index += 1) {
        createItem(context, { title: `${"🧭".repeat(180)} ${index}` });
      }
      const result = await runNext(
        { limit: "1", explainRanking: true },
        { path: context.pmPath },
      );
      expect(result.summary.ready).toBe(3);
      expect(result.recommended).not.toBeNull();
      expect(result.ready).toHaveLength(1);
      expect(result.truncation?.ready_total).toBe(3);
      expect(result.packing?.omitted_ids.length).toBeGreaterThan(0);
    });
  });

  it("keeps lifecycle and dangling-dependency blockers visible and skips foreign work", async () => {
    await withTempPmPath(async (context) => {
      const mine = createItem(context, { title: "My work", priority: "1" });
      const foreign = createItem(context, {
        title: "Foreign work",
        priority: "0",
      });
      context.runCli(
        [
          "update",
          foreign,
          "--status",
          "in_progress",
          "--assignee",
          "other-agent",
          "--json",
        ],
        { expectJson: true },
      );
      const dangling = createItem(context, {
        title: "Dangling blocker",
        dep: "id=pm-ghost,kind=blocked_by",
      });
      const lifecycleBlocked = createItem(context, {
        title: "Lifecycle blocked",
        status: "blocked",
        blockedBy: "pm-ghost",
      });

      const previousAuthor = process.env.PM_AUTHOR;
      process.env.PM_AUTHOR = "test-author";
      try {
        const result = await runNext({}, { path: context.pmPath });
        expect(result.recommended?.id).toBe(mine);
        expect(result.ready).toEqual([]);
        expect(result.held_by_others).toEqual([
          expect.objectContaining({ id: foreign, assignee: "other-agent", idle_hours: 0, stale: false }),
        ]);
        expect(result.blocked.map((entry) => entry.id).sort()).toEqual(
          [dangling, lifecycleBlocked].sort(),
        );
        expect(result.summary).toMatchObject({
          ready: 1,
          blocked: 2,
          candidates: 4,
        });
      } finally {
        if (previousAuthor === undefined) delete process.env.PM_AUTHOR;
        else process.env.PM_AUTHOR = previousAuthor;
      }
    });
  });

  it("rejects an unknown --parent and an invalid --limit", async () => {
    await withTempPmPath(async (context) => {
      await expect(
        runNext({ parent: "pm-missing" }, { path: context.pmPath }),
      ).rejects.toMatchObject<Partial<PmCliError>>({
        exitCode: EXIT_CODE.NOT_FOUND,
      });
      await expect(
        runNext({ limit: "abc" }, { path: context.pmPath }),
      ).rejects.toMatchObject<Partial<PmCliError>>({
        exitCode: EXIT_CODE.USAGE,
      });
    });
  });

  it("suggests creating work when nothing is actionable and points at the blocker otherwise", async () => {
    await withTempPmPath(async (context) => {
      const empty = await runNext({}, { path: context.pmPath });
      expect(empty.recommended).toBeNull();
      expect(empty.suggestions?.[0]).toContain("pm create");

      const blocker = createItem(context, { title: "Hard blocker" });
      createItem(context, {
        title: "Waiting work",
        dep: `id=${blocker},kind=blocked_by`,
      });
      context.runCli(["update", blocker, "--status", "blocked", "--json"], {
        expectJson: true,
      });
      const blockedOnly = await runNext({}, { path: context.pmPath });
      expect(blockedOnly.recommended).toBeNull();
      expect(blockedOnly.suggestions?.[0]).toContain(`closing ${blocker}`);
    });
    await withTempPmPath(async (context) => {
      createItem(context, {
        title: "Blocked without references",
        status: "blocked",
      });
      const blockedOnly = await runNext({}, { path: context.pmPath });
      expect(blockedOnly.recommended).toBeNull();
      expect(blockedOnly.suggestions?.[0]).toContain("add blocker context");
    });
  });

  it("propagates de-duplicated, sorted parse warnings from the corpus reads", async () => {
    await withTempPmPath(async (context) => {
      const tasksDir = path.join(context.pmPath, "tasks");
      await writeFile(
        path.join(tasksDir, "invalid-a.toon"),
        "id: invalid-a\nstatus: open\n",
        "utf8",
      );
      await writeFile(
        path.join(tasksDir, "invalid-b.toon"),
        "this is not TOON item metadata\n",
        "utf8",
      );
      const result = await runNext({}, { path: context.pmPath });
      expect(result.warnings?.length ?? 0).toBeGreaterThanOrEqual(2);
      expect(result.warnings).toEqual(
        [...(result.warnings ?? [])].sort((left, right) =>
          left.localeCompare(right),
        ),
      );
    });
  });
});

function nextResult(overrides: Partial<NextResult>): NextResult {
  return {
    output_default: "toon",
    now: "2026-06-24T12:00:00.000Z",
    recommended: null,
    ready: [],
    decision_needed: [],
    blocked: [],
    held_by_others: [],
    summary: {
      recommended: false,
      ready: 0,
      blocked: 0,
      in_progress: 0,
      candidates: 0,
      containers: 0,
    },
    filters: {
      type: null,
      tag: null,
      priority: null,
      assignee: null,
      assignee_filter: null,
      sprint: null,
      release: null,
      parent: null,
      limit: 5,
      blocked_limit: 5,
      ready_only: false,
      include_decisions: false,
    },
    ...overrides,
  };
}

describe("renderNextMarkdown", () => {
  it("renders the recommendation, ready, and blocked sections with annotations", () => {
    const markdown = renderNextMarkdown(
      nextResult({
        recommended: {
          rank: 1,
          id: "pm-rec",
          title: "Recommended",
          type: "Task",
          status: "open",
          priority: 0,
          order: null,
          deadline: "2026-06-30",
          assignee: null,
          tags: [],
          updated_at: "2026-06-24T00:00:00.000Z",
          parent: "pm-epic",
          open_blocker_count: 0,
          blockers: [],
          unblocks: ["pm-down"],
          reasons: ["open and ready to start", "priority p0 (highest)"],
        },
        ready: [
          {
            id: "pm-rec",
            title: "Recommended",
            type: "Task",
            status: "open",
            priority: 0,
            order: null,
            deadline: "2026-06-30",
            assignee: null,
            tags: [],
            updated_at: "2026-06-24T00:00:00.000Z",
            parent: "pm-epic",
            open_blocker_count: 0,
            blockers: [],
            unblocks: ["pm-down"],
          },
        ],
        decision_needed: [
          {
            id: "pm-decision",
            title: "Choose direction",
            type: "Decision",
            status: "open",
            priority: 1,
            order: null,
            deadline: null,
            assignee: null,
            tags: [],
            updated_at: "2026-06-24T00:00:00.000Z",
            parent: null,
            open_blocker_count: 0,
            blockers: [],
            unblocks: ["pm-down"],
          },
        ],
        blocked: [
          {
            id: "pm-block",
            title: "Blocked",
            type: "Issue",
            status: "open",
            priority: 1,
            order: null,
            deadline: null,
            assignee: null,
            tags: [],
            updated_at: "2026-06-24T00:00:00.000Z",
            parent: null,
            open_blocker_count: 2,
            blockers: [
              { id: "pm-gate", title: "Gate", status: "open" },
              { id: "pm-gate2", title: null, status: null },
            ],
            unblocks: [],
          },
        ],
        summary: {
          recommended: true,
          ready: 1,
          blocked: 1,
          in_progress: 0,
          candidates: 2,
          containers: 0,
        },
        filters: { ...nextResult({}).filters, parent: "pm-epic" },
      }),
    );
    expect(markdown).toContain("## Recommended");
    expect(markdown).toContain(
      "why: open and ready to start; priority p0 (highest)",
    );
    expect(markdown).toContain("scope: subtree of pm-epic");
    expect(markdown).toContain("unblocks:1");
    expect(markdown).toContain("blocked_by:pm-gate(open), pm-gate2(?)");
  });

  it("renders empty-state placeholders, hides the blocked section under ready-only, and lists suggestions", () => {
    const markdown = renderNextMarkdown(
      nextResult({
        decision_needed: undefined as never,
        filters: { ...nextResult({}).filters, ready_only: true },
        suggestions: [
          'pm create --type Task --title "..." to add a new work item',
        ],
      }),
    );
    expect(markdown).toContain("No ready work.");
    expect(markdown).toContain("No ready items.");
    expect(markdown).not.toContain("## Blocked");
    expect(markdown).toContain("## Suggestions");
  });

  it("renders an empty blocked section when blocked work is absent but not ready-only", () => {
    const markdown = renderNextMarkdown(nextResult({}));
    expect(markdown).toContain("## Blocked");
    expect(markdown).toContain("No blocked items.");
  });
});
