import { describe, expect, it } from "vitest";
import { _testOnly as mcp } from "../../../../src/mcp/server.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { runCreate } from "../../../../src/sdk/lifecycle/create.js";
import { runUpdate } from "../../../../src/sdk/lifecycle/update.js";
import { runList } from "../../../../src/sdk/query/list.js";
import { runValidate } from "../../../../src/sdk/governance/validate.js";
import { summarizeCombinedTags } from "../../../../src/sdk/governance/validate-combined-tags.js";
import { coalesceRepeatedListFlags } from "../../../../src/sdk/cli-bootstrap.js";
import { renderPmCommand } from "../../../../src/sdk/command-line.js";
import { toImportTags } from "../../../../src/sdk/package-import-adapters.js";
import { keepMcpTagEdits, normalizeMcpOptionsArrays } from "../../../../src/sdk/runtime-input.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

describe("combined tags (GH-1882)", () => {
  it("stores a tag list copied from compact output as separate tags on create and update", async () => {
    await withTempPmPath(async (context) => {
      const global = { path: context.pmPath };
      const created = await runCreate({ title: "Copied tags", type: "Task", createMode: "progressive", tags: "area:a;area:b" }, global);
      expect(created.item.tags).toEqual(["area:a", "area:b"]);
      expect((await runList(undefined, { tag: "area:a" }, global)).items.map((item) => item.id)).toEqual([created.item.id]);
      const updated = await runUpdate(created.item.id, { addTags: ["area:c;area:d"], removeTags: ["area:a;area:b"] }, global);
      expect(updated.item.tags).toEqual(["area:c", "area:d"]);
    });
  });

  it("reports a stored combined tag with the command that splits it", async () => {
    await withTempPmPath(async (context) => {
      const global = { path: context.pmPath };
      const { item } = await runCreate({ title: "Combined", type: "Task", createMode: "progressive", tags: '["area:a;area:b","keep"]' }, global);
      expect(item.tags).toEqual(["area:a;area:b", "keep"]);
      const result = await runValidate({ checkMetadata: true, fixHints: true }, global);
      expect(result.warnings).toContain("validate_metadata_combined_tags:1");
      const details = result.checks[0]!.details as { combined_tags: { rows: { fix_command: string }[] }; fix_hints: string[] };
      expect(details.combined_tags.rows[0]!.fix_command).toContain(`${item.id} `);
      expect(details.combined_tags.rows[0]!.fix_command).toContain("--tags=area:a,area:b,keep");
      // The command names the tracker validate judged, and the generic hint leads to these commands.
      expect(details.combined_tags.rows[0]!.fix_command).toContain("--pm-path");
      expect(details.fix_hints).toContain("pm validate --check-metadata --json");
      await runUpdate(item.id, { tags: "area:a,area:b,keep" }, global);
      expect((await runValidate({ checkMetadata: true }, global)).warnings.join()).not.toContain("combined_tags");
    });
  });

  it("keeps the exact tags of arrays, repeated JSON values and imported metadata", async () => {
    expect(normalizeMcpOptionsArrays({ tags: ["a;b", "cd"] }, "create").tags).toBe('["a;b","cd"]');
    expect(normalizeMcpOptionsArrays({ tags: ["a;b", "cd"] }, "list").tags).toBe("a;b,cd");
    expect(normalizeMcpOptionsArrays({ tags: ["a", "b,c"] }, "update").tags).toBe("a,b,c");
    for (const action of ["plan", "meet", "event", "remind", "update-many"]) expect(normalizeMcpOptionsArrays({ tags: ["a;b"] }, action).tags).toBe('["a;b"]');
    const edits = { addTags: ["a;b", 7], remove_tags: ["c"] };
    const kept = { addTags: ['["a;b"]', 7], remove_tags: ["c"] };
    expect(keepMcpTagEdits({ action: "update-many", ...edits, options: { ...edits, update: edits, list: { ids: "pm-1" } } })).toEqual({ action: "update-many", ...kept, options: { ...kept, update: kept, list: { ids: "pm-1" } } });
    expect(keepMcpTagEdits({ action: "list", ...edits })).toEqual({ action: "list", ...edits });
    expect(keepMcpTagEdits({ ...edits })).toEqual(edits);
    expect(coalesceRepeatedListFlags(["--tags", '["a;b"]', "keep"], new Set(["--tags"]), new Set(), new Set(["--tags"])).argv).toEqual(['--tags=["a;b","keep"]']);
    expect(coalesceRepeatedListFlags(["--tags", '["a;b"]', "--tags", "cd;ef"], new Set(["--tags"])).argv).toEqual(['--tags=["a;b","cd","ef"]']);
    expect(coalesceRepeatedListFlags(["--tags", "a", "--tags", "b"], new Set(["--tags"])).argv).toEqual(["--tags=a,b"]);
    expect(coalesceRepeatedListFlags(["--fields", "[a]", "--fields", "b"], new Set(["--fields"])).argv).toEqual(["--fields=[a],b"]);
    expect(toImportTags("release;candidate, beta")).toEqual(["beta", "release;candidate"]);
    expect(toImportTags('["x;y"]')).toEqual(["x;y"]);
  });

  it("edits exact tags over MCP and text lists through the SDK client", async () => {
    await withTempPmPath(async (context) => {
      const global = { path: context.pmPath };
      const { item } = await runCreate({ title: "Edited", type: "Task", createMode: "progressive", tags: '["qa;prod","qa","prod"]' }, global);
      const stored = async () => (await runList(undefined, {}, { ...global, json: true })).items[0]!.tags;
      await mcp.runAction({ action: "update", path: context.pmPath, id: item.id, options: { removeTags: ["qa;prod"] } });
      expect(await stored()).toEqual(["prod", "qa"]);
      // Scalars stay text wherever a bulk edit states them.
      await mcp.runAction({ action: "update-many", path: context.pmPath, options: { list: { ids: item.id }, addTags: "x;y", removeTags: "qa;prod" } });
      expect(await stored()).toEqual(["x", "y"]);
      await new PmClient({ pmRoot: context.pmPath }).update(item.id, { addTags: ["c;d"], removeTags: ["x;y"] });
      expect(await stored()).toEqual(["c", "d"]);
    });
  });

  it("splits only the combined tag and states the list as JSON when plain text would change it", () => {
    const command = (tags: string[]) => summarizeCombinedTags([{ id: "pm-1", tags }], true)!.details.rows[0]!.fix_command;
    expect(command(["a;b", "keep,me"])).toBe(renderPmCommand(["update", "pm-1", '--tags=["a","b","keep,me"]']));
    expect(command(["none;none"])).toBe(renderPmCommand(["update", "pm-1", '--tags=["none"]']));
    expect(command(["a;b"])).toBe(renderPmCommand(["update", "pm-1", "--tags=a,b"]));
  });

  it("bounds the rows unless diagnostics are verbose and ignores items without tag lists", () => {
    const items = [{ id: "pm-none" }, { id: "pm-odd", tags: [7, "plain"] }, ...Array.from({ length: 6 }, (_, index) => ({ id: `pm-${index}`, tags: ["a;b"] }))];
    expect(summarizeCombinedTags(items.slice(0, 2), false)).toBeUndefined();
    expect(summarizeCombinedTags(items, false)).toMatchObject({ details: { items: 6, rows: { length: 5 }, truncated: true }, warning: "validate_metadata_combined_tags:6" });
    expect(summarizeCombinedTags(items, true)!.details).toMatchObject({ rows: { length: 6 }, truncated: false });
  });
});
