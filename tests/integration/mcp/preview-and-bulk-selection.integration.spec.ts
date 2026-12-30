/** A preview never writes and a bulk change never reaches more than its filters allow, however the call spells them (pm-flat-preview-writes). */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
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
      expect((await call(context, { action: "close-many", options: { rollback: "no-such-checkpoint", filterHasNotes: false } })).refusal).not.toBe("bulk_filter_displaced");
    });
  });

  it.each([
    ["close-many", { filterHasNotes: true, options: { filterType: "Task" } }, "bulk_filter_outside_options"],
    ["close-many", { limit: 1, options: { filterType: "Task" } }, "bulk_filter_outside_options"],
    ["update-many", { filterHasNotes: true, options: { filterType: "Task", priority: 0 } }, "bulk_filter_outside_options"],
    ["close-many", { options: { filterType: "Task", filterHasNotes: "yes" } }, "bulk_filter_unreadable"],
    ["close-many", { options: { filterType: "Task", filterTag: ["release"] } }, "bulk_filter_unreadable"],
    ["close-many", { options: { filterHasNotes: true, list: { type: "Task" } } }, "bulk_filter_displaced"],
    ["update-many", { options: { filterHasNotes: true, rollback: "checkpoint" } }, "bulk_filter_displaced"],
  ])("refuses %s with %j", async (action, input, reason) => {
    await withTempPmPath(async (context) => {
      createTestItemId(context, { title: "stays" });
      const before = await trackerContent(context.pmPath);
      expect((await call(context, { action, reason: "x", ...input })).refusal).toBe(reason);
      expect(await trackerContent(context.pmPath)).toBe(before);
    });
  });

  it.each(["filterHasNote", "filterEstimateMissing"])("refuses the unknown filter %s of an SDK caller", async (filter) => {
    await withTempPmPath(async (context) => {
      createTestItemId(context, { title: "stays" });
      const before = await trackerContent(context.pmPath);
      await expect(runAction({ action: "close-many", path: context.pmPath, noExtensions: true, options: { filterType: "Task", reason: "x", [filter]: true } })).rejects.toMatchObject({ context: { reason: "bulk_filter_unknown", field: filter } });
      expect(await trackerContent(context.pmPath)).toBe(before);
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
