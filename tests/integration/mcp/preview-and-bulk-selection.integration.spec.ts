/** A preview never writes and a bulk change never reaches more than its filters allow, however the call spells them (pm-flat-preview-writes). */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { handleRequest } from "../../../src/mcp/server.js";
import { PM_TOOL_ACTION_PARAMETER_CONTRACTS } from "../../../src/sdk/cli-contracts/tool-schema.js";
import { optionsWithAuthor } from "../../../src/sdk/runtime-input.js";
import { runAction } from "../../../src/sdk/runtime.js";
import { createTestItemId } from "../../helpers/itemFactory.js";
import { withTempPmPath, type TempPmContext } from "../../helpers/withTempPmPath.js";

const contracts = PM_TOOL_ACTION_PARAMETER_CONTRACTS as Record<string, { optional?: readonly string[] }>;
const withPreview = Object.keys(contracts).filter((action) => contracts[action]!.optional?.includes("dryRun"));

/** The content of every tracker file, without the local state below runtime, locks and search. */
async function trackerContent(pmPath: string): Promise<string> {
  const hash = createHash("sha256");
  const files = (await readdir(pmPath, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  for (const file of files.filter((name) => !/[\\/](?:runtime|locks|search)[\\/]/u.test(name)).sort()) hash.update(file).update(await readFile(file));
  return hash.digest("hex");
}

/** Call an action as an MCP client does; a refusal is told apart by its reason or message. */
async function call(context: TempPmContext, input: Record<string, unknown>): Promise<{ text: string; refusal?: string; result?: Record<string, unknown> }> {
  try {
    const response = await handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pm_run", arguments: { path: context.pmPath, ...input } } });
    return { text: JSON.stringify(response), result: (response as { structuredContent?: { result?: Record<string, unknown> } }).structuredContent?.result };
  } catch (error: unknown) {
    const { message, context: details } = error as { message: string; context?: { reason?: string } };
    return { text: message, refusal: details?.reason ?? message };
  }
}

/** Call an action as a program does, which gives no warning for a key its contract leaves out; its refusal as `call` tells it. */
async function refusalOf(context: TempPmContext, input: Record<string, unknown>): Promise<string | undefined> {
  try {
    await runAction({ path: context.pmPath, noExtensions: true, ...input } as never);
    return undefined;
  } catch (error: unknown) {
    const { message, context: details } = error as { message: string; context?: { reason?: string } };
    return details?.reason ?? message;
  }
}

describe("a preview", () => {
  it("reaches the handler of every action that publishes it, in each place and spelling", () => {
    expect(withPreview.length).toBeGreaterThan(20);
    const lost = withPreview.flatMap((action) => [{ dryRun: true }, { dry_run: true }, { options: { dry_run: true } }, { dryRun: true, options: { dryRun: undefined } }, { dryRun: false, options: { dry_run: true } }, { dryRun: true, options: { dryRun: false } }]
      .filter((input) => optionsWithAuthor({ action, id: "x", ...input }, action).dryRun !== true).map((input) => [action, input]));
    expect(lost).toEqual([]);
  });

  it("is not invented for a call that asks for none, nor for an action of a package", () => {
    for (const input of [{}, { dryRun: false }, { dryRun: null }, { options: { dry_run: "false" } }]) expect(optionsWithAuthor({ action: "delete", id: "x", ...input }, "delete").dryRun).not.toBe(true);
    expect(optionsWithAuthor({ action: "delete", dryRun: true }, "delete", { nativeAction: false })).not.toHaveProperty("dryRun");
    expect(optionsWithAuthor({ action: "own command", dryRun: true }, "own command")).not.toHaveProperty("dryRun");
  });

  it.each([
    ["delete", {}],
    ["close-many", { filterType: "Task", reason: "done" }],
    ["update-many", { filterType: "Task", priority: 0 }],
    ["history-compact", { before: "2" }],
    ["history-redact", { literal: ["secret"], replacement: "[gone]" }],
    ["history-repair", {}],
    ["schema", { name: "Spike" }],
    ["profile", { name: "agile" }],
    ["gc", {}],
  ])("writes nothing for %s", async (action, options) => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "holds a secret" });
      if (action === "history-compact") context.runCli(["update", id, "--priority", "1", "--json"], { expectJson: true });
      const before = await trackerContent(context.pmPath);
      const subcommand = { schema: "add-type", profile: "apply" }[action];
      for (const preview of [{ dryRun: true, options }, { options: { ...options, dry_run: true } }]) {
        const { text } = await call(context, { action, id, ...(subcommand === undefined ? {} : { subcommand }), ...preview });
        expect(text).not.toContain("has no effect");
        expect(await trackerContent(context.pmPath)).toBe(before);
      }
    });
  });
});

describe("a preview its command does not have", () => {
  it.each([
    ["assurance", { subcommand: "remove", kind: "gate", targetId: "x" }],
    ["assurance", { subcommand: "apply", preset: "x" }],
    ["workspace", { subcommand: "snapshot", snapshotAction: "create" }],
    ["workspace", { subcommand: "snapshot", snapshotAction: "delete", target: "x" }],
    ["package", { target: "x", options: { activate: true } }],
    ["package", { target: "x", options: { activate: true, global: true } }],
    ["merge", { subcommand: "driver" }],
  ])("is refused for %s %j", async (action, input) => {
    await withTempPmPath(async (context) => {
      const before = await trackerContent(context.pmPath);
      expect((await call(context, { action, ...input, options: { ...(input as { options?: object }).options, dryRun: true } })).refusal).toBe("preview_not_available");
      expect(await trackerContent(context.pmPath)).toBe(before);
    });
  });

  it("is refused for what lies beside the project: settings, telemetry, the graph index and packages of the user (pm-preview-outside-tracker)", async () => {
    await withTempPmPath(async (context) => {
      expect((await call(context, { action: "graph", subcommand: "index", rebuild: true })).result).toMatchObject({ action: "rebuilt" });
      const all = async () => [await trackerContent(context.pmPath), existsSync(context.env.PM_GLOBAL_PATH!) && await trackerContent(context.env.PM_GLOBAL_PATH!), await readFile(path.join(context.pmPath, "runtime", "graph-cache.json"), "utf8")];
      const before = await all();
      for (const [action, input] of [
        ["config", { scope: "global", configAction: "set", key: "telemetry-tracking", options: { policy: "disabled" } }],
        ["config", { scope: "project", configAction: "set", key: "definition-of-done", options: { criterion: ["x"] } }],
        ["config", { configAction: "set", key: "item-format", value: "toon" }],
        ["config", { configAction: "set", key: "test-result-tracking", options: { policy: "preview-add" } }],
        ["config", { configAction: "set", options: { policy: "preview-add" } }],
        ["config", { configAction: "set", key: "agent-identity-vocabulary", options: { policy: "add", value: "Legacy=codex" } }],
        ["telemetry", { subcommand: "clear" }],
        ["telemetry", { options: { subcommand: "flush" } }],
        ["graph", { subcommand: "index", clear: true }],
        ["graph", { options: { subcommand: "index", rebuild: true } }],
        ["package", { target: "x", options: { activate: true, global: true } }],
      ] as const) {
        const { options, ...rest } = input as { options?: object };
        for (const preview of [{ dryRun: true }, { dry_run: true }, { options: { ...options, dryRun: true } }, { options: { ...options, dry_run: true } }]) {
          expect(await refusalOf(context, { action, ...rest, ...(options === undefined ? {} : { options }), ...preview }), JSON.stringify({ action, input, preview })).toBe("preview_not_available");
        }
      }
      expect(await all()).toEqual(before);
      // The command line has no such flag for them, and says so before anything changes.
      for (const [code, ...words] of [
        ["unknown_option", "config", "global", "set", "telemetry-tracking", "--policy", "disabled"],
        ["unknown_option", "telemetry", "clear"],
        ["unknown_option", "graph", "index", "--clear"],
        // A package command has the flag for other actions.
        ["command_failed", "package", "activate", "x", "--global"],
      ] as const) {
        const refused = context.runCli([...words, "--dry-run", "--json"]);
        expect([refused.code, (JSON.parse(refused.stderr) as { code: string }).code], words.join(" ")).toEqual([2, code]);
      }
      expect(await all()).toEqual(before);
    });
  }, 60_000);

  it("stays allowed for the reads beside them, and for the previews the identity vocabulary has of its own", async () => {
    await withTempPmPath(async (context) => {
      for (const [action, input] of [
        ["config", { configAction: "list" }],
        ["config", { configAction: "get", key: "item-format" }],
        ["config", { configAction: "set", key: "agent-identity-vocabulary", options: { policy: "preview-add", value: "Legacy MCP=codex" } }],
        ["config", { configAction: "set", key: "agent_identity_vocabulary", value: "Legacy MCP=codex", options: { policy: " PREVIEW_ADD " } }],
        ["config", { configAction: "set", key: "agent-identity-vocabulary", value: "preview-clear" }],
        ["config", { scope: "global", configAction: "set", key: "agent_identity.identity_vocabulary", options: { policy: "preview-clear" } }],
        ["telemetry", {}],
        ["telemetry", { subcommand: "status" }],
        ["graph", { subcommand: "index" }],
        ["graph", { subcommand: "audit", clear: false }],
      ] as const) {
        expect(await refusalOf(context, { action, ...input, dryRun: true }), JSON.stringify({ action, input })).toBeUndefined();
      }
    });
  }, 60_000);

  it("is judged by the verb that runs, not by the name of a package", async () => {
    await withTempPmPath(async (context) => {
      const folder = path.join(context.tempRoot, "init");
      await mkdir(folder);
      await writeFile(path.join(folder, "manifest.json"), JSON.stringify({ name: "init", version: "1.0.0", entry: "./index.mjs", capabilities: [] }));
      await writeFile(path.join(folder, "index.mjs"), "export function activate() {}");
      const before = await trackerContent(context.pmPath);
      const { refusal, text } = await call(context, { action: "package-install", target: folder, options: { dryRun: true } });
      expect([refusal, text]).toEqual([undefined, expect.stringContaining("init")]);
      expect(await trackerContent(context.pmPath)).toBe(before);
    });
  });

  it("leaves a target that names no verb to the refusal of the command", async () => {
    await withTempPmPath(async (context) => {
      expect((await call(context, { action: "package", target: "no such verb", options: { dryRun: true } })).refusal).toContain("One action flag is required");
    });
  });

  it("creates no missing history for a preview of delete", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "without a history" });
      await rm(path.join(context.pmPath, "history", `${id}.jsonl`));
      const before = await trackerContent(context.pmPath);
      expect((await call(context, { action: "delete", id, dryRun: true })).result).toMatchObject({ dry_run: true });
      expect(await trackerContent(context.pmPath)).toBe(before);
    });
  });

  it("stays allowed for a verb that only reads", async () => {
    await withTempPmPath(async (context) => {
      expect((await call(context, { action: "assurance", subcommand: "list", kind: "gate", options: { dryRun: true } })).refusal).toBeUndefined();
      expect((await call(context, { action: "workspace", subcommand: "position", options: { dryRun: true } })).refusal).toBeUndefined();
    });
  });
});

describe("the selection of a bulk change", () => {
  it("is narrowed by every published filter", async () => {
    await withTempPmPath(async (context) => {
      createTestItemId(context, { title: "bare" });
      const count = async (action: string, filter: Record<string, unknown>) => (await call(context, { action, options: { filterType: "Task", dryRun: true, ...(action === "close-many" ? { reason: "x" } : { priority: 1 }), ...filter } })).result?.matched_count;
      const flags = contracts["close-many"]!.optional!.filter((key) => /^filter(?:Has|No|Empty)|Missing$/u.test(key));
      expect(flags.length).toBe(27);
      const selected: Record<string, unknown> = {};
      for (const key of flags) {
        selected[key] = await count("close-many", { [key]: true });
        expect([key, await count("update-many", { [key]: true })]).toEqual([key, selected[key]]);
        expect([key, await count("close-many", { [key]: false })]).toEqual([key, 1]);
      }
      // With and without split the one item between them.
      for (const field of ["Notes", "Learnings", "Files", "Docs", "Tests", "Comments", "Deps", "LinkedCommand"]) expect([field, selected[`filterHas${field}`], selected[`filterNo${field}`]].slice(1).sort()).toEqual([0, 1]);
      expect([selected.filterHasBody, selected.filterEmptyBody].sort()).toEqual([0, 1]);
      expect(selected).toMatchObject({ filterHasNotes: 0, filterReviewerMissing: 1 });
      // The option types of the SDK give a flag as text.
      expect([await count("close-many", { filterHasNotes: "true" }), await count("close-many", { filterHasNotes: "false" })]).toEqual([0, 1]);
      // The status stands beside a list, and a flag that is off is in nobody's way.
      const beside = await call(context, { action: "close-many", options: { filterStatus: "open", filterHasNotes: false, list: { type: "Task" }, reason: "x", dryRun: true } });
      expect(beside.result?.matched_count).toBe(1);
      expect((await call(context, { action: "close-many", options: { rollback: "no-such-checkpoint", filterHasNotes: false } })).refusal).toMatch(/not found/iu);
      const nested = await Promise.all(["open", "in_progress"].map((status) => call(context, { action: "close-many", options: { list: { type: "Task", status }, reason: "x", dryRun: true } })));
      expect(nested.map(({ result }) => result?.matched_count)).toEqual([1, 0]);
      // A list takes several tags, and an empty placeholder is no second status.
      const listed = await Promise.all([{ tag: ["release", "later"] }, { type: "Task", status: null }].map((list) => call(context, { action: "close-many", options: { filterStatus: "open", list, reason: "x", dryRun: true } })));
      expect(listed.map(({ result }) => result?.matched_count)).toEqual([0, 1]);
      expect((await call(context, { action: "close-many", options: { filterType: "Task", list: null, reason: "x", dryRun: true } })).result?.matched_count).toBe(1);
    });
  });

  it.each([
    ["close-many", { filterHasNotes: true, options: { filterType: "Task" } }, "bulk_filter_outside_options"],
    ["close-many", { limit: 1, options: { filterType: "Task" } }, "bulk_filter_outside_options"],
    ["update-many", { filterHasNotes: true, options: { filterType: "Task", priority: 0 } }, "bulk_filter_outside_options"],
    ["close-many", { options: { filterType: "Task", filterHasNotes: "yes" } }, "bulk_filter_unreadable"],
    ["close-many", { options: { filterType: "Task", filterTag: ["release"] } }, "bulk_filter_unreadable"],
    ["close-many", { options: { filterType: "Task", filterStatus: " " } }, "bulk_filter_unreadable"],
    ["close-many", { options: { filterHasNotes: true, list: { type: "Task" } } }, "unknown_mutation_option"],
    ["close-many", { options: { ids: ["x"], list: { type: "Task" } } }, "unknown_mutation_option"],
    ["close-many", { options: { filterStatus: "open", list: { type: "Task", status: "open" } } }, "unknown_mutation_option"],
    ["close-many", { options: { filterStatus: "," } }, "bulk_filter_unreadable"],
    ["close-many", { options: { list: { type: "Task", filterReviewerMissing: "true" } } }, "bulk_filter_unreadable"],
    ["close-many", { options: { list: { type: "Task", tag: ["release", " "] } } }, "bulk_filter_unreadable"],
    ["close-many", { options: { list: { type: "Task", priority: [1] } } }, "bulk_filter_unreadable"],
    ["update-many", { options: { filterStatus: "open", list: { type: "Task", lifecycleBucket: "in_progress" }, update: { priority: 0 } } }, "unknown_mutation_option"],
    ["close-many", { options: { list: "Task" } }, "invalid_mutation_option_value"],
    ["update-many", { options: { list: { type: "Task", status: "open" }, update: { priority: 0 } } }, "unknown_mutation_option"],
    ["close-many", { options: { filterHasNotes: true, rollback: "checkpoint" } }, "Rollback mode does not accept filter options"],
  ])("refuses %s with %j", async (action, input, reason) => {
    await withTempPmPath(async (context) => {
      createTestItemId(context, { title: "stays" });
      const before = await trackerContent(context.pmPath);
      expect((await call(context, { action, reason: "x", ...input })).refusal).toBe(reason);
      expect(await trackerContent(context.pmPath)).toBe(before);
    });
  });

  it.each([
    ["close-many", "filterHasNote", { reason: "x" }],
    ["close-many", "filterEstimateMissing", { reason: "x" }],
    ["update-many", "filterHasNote", { priority: 0 }],
    ["update-many", "filterHasNote", { update: { priority: 0 } }],
  ])("refuses for %s the unknown filter %s beside %j", async (action, filter, options) => {
    await withTempPmPath(async (context) => {
      createTestItemId(context, { title: "stays" });
      const before = await trackerContent(context.pmPath);
      await expect(runAction({ action, path: context.pmPath, noExtensions: true, options: { filterType: "Task", [filter]: true, ...options } })).rejects.toMatchObject({ context: { reason: "unknown_mutation_option", field: filter } });
      expect(await trackerContent(context.pmPath)).toBe(before);
    });
  });

  it("is read the same from a typed SDK call", async () => {
    await withTempPmPath(async (context) => {
      createTestItemId(context, { title: "bare" });
      const count = async (input: Record<string, unknown>) => ((await runAction({ action: "update-many", path: context.pmPath, noExtensions: true, ...input })) as { matched_count: number; dry_run: boolean });
      for (const input of [{ dryRun: true }, { dry_run: true }, {}]) {
        const nested = Object.keys(input).length === 0 ? { dryRun: true } : {};
        expect(await count({ ...input, options: { filterType: "Task", filterHasNotes: true, priority: 0, ...nested } })).toMatchObject({ matched_count: 0, dry_run: true });
        expect(await count({ ...input, options: { filterType: "Task", filterHasNotes: false, update: { priority: 0 }, ...nested } })).toMatchObject({ matched_count: 1, dry_run: true });
      }
    });
  });

  it("refuses two filters that exclude each other, in the CLI too", async () => {
    await withTempPmPath(async (context) => {
      const { text } = await call(context, { action: "close-many", options: { filterHasNotes: true, filterNoNotes: true, reason: "x" } });
      expect(text).toContain("Cannot combine --filter-has-notes with --filter-no-notes");
      const { code, stderr } = context.runCli(["close-many", "--filter-has-notes", "--filter-no-notes", "--reason", "x"]);
      expect(code).not.toBe(0);
      expect(stderr).toContain("Cannot combine --filter-has-notes with --filter-no-notes");
    });
  });
});
