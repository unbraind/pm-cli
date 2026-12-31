import { afterEach, describe, expect, it, vi } from "vitest";
import { PM_TOOL_ACTION_PARAMETER_CONTRACTS } from "../../../src/sdk/cli-contracts/tool-schema.js";
import { SDK_ACTION_ALIASES } from "../../../src/sdk/runtime-action-aliases.js";
import { markMcpMutationTransportInput, optionsWithAuthor } from "../../../src/sdk/runtime-input.js";
import { runAction } from "../../../src/sdk/runtime.js";
import { createTestItemId } from "../../helpers/itemFactory.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

const READ_ACTIONS = ["context", "get", "list", "next", "search"] as const;
/** Reads whose handler takes every parameter from its options (pm-flat-read-parameters). */
const OPTION_READS = ["activity", "aggregate", "contracts", "deps", "duplicates", "health", "history", "stats", "validate"] as const;
/**
 * Actions that do not hand every declared flat parameter to their options, owned by pm-yjjo4l. The handlers of some,
 * such as focus and events, read the call itself. Most of them write, and their admission, synonyms and handlers have
 * to read one canonical call first. An action may only leave this list.
 */
const NOT_HANDED_ON = [
  "assurance", "claim", "close", "close-many", "close-task", "config", "copy", "create", "delete", "eval", "event", "events", "focus", "gc", "graph",
  "history-author-acknowledge", "history-compact", "history-redact", "history-repair", "append", "init", "install", "item-reopen", "meet", "merge", "pause-task", "plan",
  "profile", "release", "remind", "restore", "schema", "start-task", "telemetry", "test-all", "update", "update-many", "upgrade", "workspace",
];
const spelledSnake = (key: string): string => key.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);

describe("the reads that take their parameters from options (pm-flat-read-parameters)", () => {
  afterEach(() => vi.useRealTimers());

  it.each(OPTION_READS)("gives the %s handler every declared parameter from each place and spelling", (action) => {
    const declared = PM_TOOL_ACTION_PARAMETER_CONTRACTS[action].optional!;
    expect(declared.length).toBeGreaterThan(0);
    // A preview is asked for with true alone, in every place (pm-flat-preview-writes).
    for (const key of declared.filter((name) => name !== "dryRun")) {
      const nested = optionsWithAuthor({ options: { [key]: "value" } }, action);
      expect(nested, key).toHaveProperty(key, "value");
      expect(optionsWithAuthor({ [key]: "value" }, action), key).toEqual(nested);
      expect(optionsWithAuthor({ [key]: "flat", options: { [spelledSnake(key)]: "value" } }, action), key).toEqual(nested);
      expect(optionsWithAuthor({ [key]: "value", options: { [key]: undefined } }, action), key).toHaveProperty(key, "value");
    }
  });

  it("answers a flat parameter like a nested one, and not like a call without it", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Flat reads" });
      const other = createTestItemId(context, { title: "Another" });
      for (const priority of ["1", "3", "0"]) expect(context.runCli(["update", id, "--priority", priority, "--json"]).code).toBe(0);
      vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ["Date"] });
      const read = async (call: Record<string, unknown>): Promise<unknown> => runAction({ path: context.pmPath, noExtensions: true, ...call } as never);
      for (const [action, parameters, operand] of [
        ["history", { limit: 1 }, { id }],
        ["history", { provenanceSummary: true }, { id }],
        ["activity", { id: other }, {}],
        ["activity", { limit: 1, raw: true }, {}],
        ["aggregate", { groupBy: "priority" }, {}],
        ["contracts", { command: "list", flagsOnly: true }, {}],
        ["deps", { format: "graph" }, { id }],
        ["duplicates", { exhaustive: true }, {}],
        ["health", { skipDrift: true, skipIntegrity: true, skipVectors: true }, {}],
        ["stats", { byPriority: true }, {}],
        ["validate", { checkMetadata: true, counts: true }, {}],
      ] as const) {
        const label = `${action} ${Object.keys(parameters).join(" ")}`;
        const nested = await read({ action, ...operand, options: parameters });
        expect(await read({ action, ...operand, ...parameters }), label).toEqual(nested);
        const snake = Object.fromEntries(Object.entries(parameters).map(([key, value]) => [spelledSnake(key), value]));
        expect(await read({ action, ...operand, options: snake }), label).toEqual(nested);
        expect(await read({ action, ...operand }), label).not.toEqual(nested);
      }
    });
  });

  it("runs the repair a flat parameter asks for, and lets a preview stop it", async () => {
    await withTempPmPath(async (context) => {
      const call = { action: "validate", checkMetadata: true, autoFix: true, path: context.pmPath, noExtensions: true };
      expect(await runAction(call as never)).toMatchObject({ fixes: { auto_fix: true, mode: "apply" } });
      expect(await runAction({ ...call, dryRun: true } as never)).toMatchObject({ fixes: { auto_fix: true, mode: "dry_run" } });
      expect(await runAction({ ...call, options: { autoFix: false } } as never)).not.toHaveProperty("fixes");
    });
  });

  it("reads numbers and lists as the tool schemas allow them, and the selectors of contracts", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Declared types", priority: "0" });
      createTestItemId(context, { title: "Other", priority: "3" });
      for (const change of [["--priority", "1"], ["--status", "in_progress"], ["--title", "Renamed"], ["--priority", "0"]]) expect(context.runCli(["update", id, ...change, "--json"]).code).toBe(0);
      const read = async (call: Record<string, unknown>): Promise<Record<string, unknown>> => (await runAction({ path: context.pmPath, noExtensions: true, ...call } as never)) as Record<string, unknown>;
      for (const priority of [0, "0"]) {
        expect(await read({ action: "list", priority })).toMatchObject({ total: 1 });
        expect(await read({ action: "aggregate", groupBy: "priority", priority })).toMatchObject({ totals: { items_considered: 1 }, filters: { priority: "0" } });
      }
      expect(await read({ action: "aggregate", groupBy: "priority", priority: null })).toMatchObject({ filters: { priority: null } });
      const changed = async (field: unknown): Promise<unknown[]> => ((await read({ action: "history", id, field })).diff as Array<{ changed_fields: string[] }>).map((row) => row.changed_fields);
      expect(await changed("status")).toEqual([["status"], ["status"]]);
      expect(await changed(["status"])).toEqual(await changed("status"));
      expect(await changed(["title", "priority"])).toEqual(expect.arrayContaining([["priority", "title"], ["priority"], ["title"]]));
      for (const form of [{ contractAction: "list", activeOnly: true }, { options: { contract_action: "list", active_only: true } }]) {
        expect(await read({ action: "contracts", flagsOnly: true, ...form })).toMatchObject({ selected: { action: "list", runtime_only: true } });
      }
      // The names the handler reads itself win.
      expect(await read({ action: "contracts", flagsOnly: true, contractAction: "get", activeOnly: true, options: { action: "list", runtimeOnly: false } })).toMatchObject({ selected: { action: "list", runtime_only: false } });
      // What stands below options wins, under either name.
      expect(await read({ action: "contracts", flagsOnly: true, runtimeOnly: false, options: { action: "list", active_only: true } })).toMatchObject({ selected: { action: "list", runtime_only: true } });
      // An explicit undefined below options removes no flat value, also where a handler joins the two itself.
      expect(await read({ action: "events", limit: 1, options: { limit: undefined } })).toMatchObject({ count: 1 });
    });
  });

  it("refuses a preview of a read that writes with another parameter, wherever the preview is asked for", async () => {
    await withTempPmPath(async (context) => {
      const call = { action: "stats", observe: ["latency=1"], path: context.pmPath, noExtensions: true };
      for (const preview of [{ dryRun: true }, { options: { dryRun: true } }, { options: { dry_run: true } }]) {
        await expect(runAction({ ...call, ...preview } as never), JSON.stringify(preview)).rejects.toMatchObject({ context: { reason: "preview_not_available" } });
      }
      // So does every other call that writes and publishes no preview.
      const id = createTestItemId(context, { title: "Unchanged" });
      for (const write of [{ action: "graph", subcommand: "audit", saveBaseline: true }, { action: "graph", subcommand: "audit", saveBaseline: true, options: { dry_run: "true" } }, { action: "comments", id, add: "Not stored" }, { action: "claim", id }, { action: "release", id }]) {
        for (const dryRun of [true, "true"]) await expect(runAction({ ...write, dryRun, path: context.pmPath, noExtensions: true } as never), write.action).rejects.toMatchObject({ context: { reason: "preview_not_available" } });
      }
      expect(await runAction({ action: "comments", id, dryRun: true, path: context.pmPath, noExtensions: true } as never)).toMatchObject({ comments: [] });
      // The vocabulary of agent identities has a preview of its own, and neither a field called dry_run nor its text asks for one.
      expect(await runAction({ action: "config", configAction: "set", key: "agent-identity-vocabulary", dryRun: true, options: { policy: "preview-add", value: "Legacy MCP=codex" }, path: context.pmPath, noExtensions: true } as never)).toMatchObject({ changed: false });
      expect(optionsWithAuthor({ dryRun: true }, "list")).not.toHaveProperty("dryRun");
      expect(await runAction(markMcpMutationTransportInput({ action: "update", id, options: { dryRun: "true", title: "Renamed" }, path: context.pmPath, noExtensions: true }) as never)).toMatchObject({ id });
      // The wish is read once, so it cannot change before the write.
      let reads = 0;
      const changing = { action: "graph", subcommand: "audit", saveBaseline: true, path: context.pmPath, noExtensions: true, get dryRun() { return reads++ === 0; } };
      await expect(runAction(changing as never)).rejects.toMatchObject({ context: { reason: "preview_not_available" } });
      let nestedReads = 0;
      const nestedChanging = { action: "comments", id, path: context.pmPath, noExtensions: true, options: { add: "Not stored", get dry_run() { return nestedReads++ === 0; } } };
      await expect(runAction(nestedChanging as never)).rejects.toMatchObject({ context: { reason: "preview_not_available" } });
      // An output mode can turn on what the handler skips, so the preview is judged after it.
      await expect(runAction({ action: "health", dryRun: true, options: { refreshVectors: true, skipVectors: true, outputInclude: "full" }, path: context.pmPath, noExtensions: true } as never)).rejects.toMatchObject({ context: { reason: "preview_not_available" } });
      // Admission and handler join the call and its options alike, so neither reads another verb than the other.
      const snapshot = { action: "workspace", subcommand: "snapshot", path: context.pmPath, noExtensions: true };
      await runAction({ ...snapshot, snapshotAction: "create", name: "baseline" } as never);
      const inspected = { ...snapshot, snapshotAction: "delete", target: "baseline", dryRun: true };
      expect(await runAction({ ...inspected, options: { snapshotAction: undefined, snapshot_action: "inspect" } } as never)).toMatchObject({ fingerprint: expect.any(String), files: expect.arrayContaining(["settings.json"]) });
      await expect(runAction({ ...inspected, options: { snapshotAction: undefined } } as never)).rejects.toMatchObject({ context: { reason: "preview_not_available" } });
      expect(JSON.stringify(await runAction({ ...snapshot, snapshotAction: "list" } as never))).toContain("baseline");
      // A read itself is its own preview.
      expect(await runAction({ action: "stats", dryRun: true, path: context.pmPath, noExtensions: true } as never)).toHaveProperty("totals");
    });
  });

  it("names every other action that does not hand on each one, so none is added unseen", () => {
    const incomplete = Object.entries(PM_TOOL_ACTION_PARAMETER_CONTRACTS)
      .filter(([action]) => !Object.hasOwn(SDK_ACTION_ALIASES, action) && !["extension", "package"].includes(action))
      .filter(([action, { optional = [] }]) => optional.some((key) => !["id", "query", "keywords", "text"].includes(key) && !handsOn(action, key)))
      .map(([action]) => action);
    expect(incomplete.sort()).toEqual([...NOT_HANDED_ON].sort());
  });
});

/** Whether dispatch hands a flat parameter on, or refuses it. */
function handsOn(action: string, key: string): boolean {
  try {
    return key in optionsWithAuthor({ id: "x", [key]: "1" }, action);
  } catch {
    return true;
  }
}

describe("MCP read tools read every declared flat parameter (pm-hke9z7)", () => {
  it.each(READ_ACTIONS)("hoists every optional %s contract parameter from flat arguments", (action) => {
    const declared = PM_TOOL_ACTION_PARAMETER_CONTRACTS[action].optional ?? [];
    expect(declared.length).toBeGreaterThan(0);
    // Search's query and its keywords alias are operands read from the top-level arguments.
    const unread = declared.filter(
      (key) => key !== "query" && key !== "keywords" && !(key in optionsWithAuthor({ [key]: "flat" }, action)),
    );
    expect(unread).toEqual([]);
    expect(optionsWithAuthor({ query: "q", keywords: "k" }, action)).not.toHaveProperty("query");
  });

  it("lets nested options win over the same flat argument", () => {
    expect(optionsWithAuthor({ limit: 5, options: { limit: 2 } }, "context")).toMatchObject({ limit: 2 });
    // A nested snake_case spelling also wins over the flat camelCase argument.
    const budgeted = optionsWithAuthor({ for: "orient", tokenBudget: 2000, options: { token_budget: 400 } }, "context");
    expect(budgeted).toMatchObject({ for: "orient", token_budget: 400 });
    expect(budgeted).not.toHaveProperty("tokenBudget");
    expect(optionsWithAuthor({ for: "orient" }, "update")).not.toHaveProperty("for");
  });

  /**
   * The intent resolution a flat argument must reproduce. `estimated_tokens`
   * measures the rendered output, which depends on runtime state such as the
   * context signal store that the two concurrent reads write; it is not
   * derived from the parameters (GH-1730).
   */
  function resolvedIntent(result: Record<string, unknown>): Record<string, unknown> {
    const { estimated_tokens: estimatedTokens, ...resolved } = result.context_intent as Record<string, unknown>;
    expect(estimatedTokens).toEqual(expect.any(Number));
    return resolved;
  }

  it("applies flat intent and limit arguments exactly like nested options", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Flat MCP argument" });
      const common = { path: context.pmPath, noExtensions: true };
      const read = async (action: string, flat: Record<string, unknown>) => {
        const [flatResult, nestedResult] = await Promise.all([
          runAction({ ...common, action, ...flat }),
          runAction({ ...common, action, options: flat }),
        ]);
        return [flatResult, nestedResult] as Array<Record<string, unknown>>;
      };
      for (const [action, args] of [
        ["context", { for: "orient", limit: 10 }],
        ["list", { for: "triage" }],
        ["next", { for: "execute" }],
      ] as const) {
        const [flat, nested] = await read(action, args);
        expect(flat.context_intent).toMatchObject({ intent: args.for });
        expect(resolvedIntent(flat)).toEqual(resolvedIntent(nested));
      }
      const [flatContext] = await read("context", { for: "orient", limit: 10 });
      expect(flatContext).toMatchObject({ filters: { limit: "3", requested_limit: "10" } });
      const [flatGet, nestedGet] = await Promise.all([
        runAction({ ...common, action: "get", id, for: "inspect" }),
        runAction({ ...common, action: "get", id, options: { for: "inspect" } }),
      ]) as Array<Record<string, unknown>>;
      expect(flatGet.context_intent).toMatchObject({ intent: "inspect" });
      expect(resolvedIntent(flatGet)).toEqual(resolvedIntent(nestedGet));
      const flatSearch = (await runAction({ ...common, action: "search", query: "Flat", for: "discover" })) as Record<string, unknown>;
      expect(flatSearch.context_intent).toMatchObject({ intent: "discover" });
      const aliased = (await runAction({ ...common, action: "search", keywords: "Flat" })) as { items: Array<{ id: string }> };
      expect(aliased.items.map((item) => item.id)).toContain(id);
      await expect(runAction({ ...common, action: "search" })).rejects.toThrow("Missing required argument: query");
    });
  });
});
