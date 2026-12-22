import { describe, expect, it } from "vitest";
import { runCreate } from "../../../../src/sdk/lifecycle/create.js";
import { runUpdate } from "../../../../src/sdk/lifecycle/update.js";
import { runList } from "../../../../src/sdk/query/list.js";
import { runValidate } from "../../../../src/sdk/governance/validate.js";
import { summarizeCombinedTags } from "../../../../src/sdk/governance/validate-combined-tags.js";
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
      expect(details.fix_hints).toContain('pm update <id> --tags "<tag>,<tag>"');
      await runUpdate(item.id, { tags: "area:a,area:b,keep" }, global);
      expect((await runValidate({ checkMetadata: true }, global)).warnings.join()).not.toContain("combined_tags");
    });
  });

  it("bounds the rows unless diagnostics are verbose and ignores items without tag lists", () => {
    const items = [{ id: "pm-none" }, { id: "pm-odd", tags: [7, "plain"] }, ...Array.from({ length: 6 }, (_, index) => ({ id: `pm-${index}`, tags: ["a;b"] }))];
    expect(summarizeCombinedTags(items.slice(0, 2), false)).toBeUndefined();
    expect(summarizeCombinedTags(items, false)).toMatchObject({ details: { items: 6, rows: { length: 5 }, truncated: true }, warning: "validate_metadata_combined_tags:6" });
    expect(summarizeCombinedTags(items, true)!.details).toMatchObject({ rows: { length: 6 }, truncated: false });
  });
});
