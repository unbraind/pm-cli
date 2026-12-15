/**
 * GH-1798 (pm-gh1798): an extension command's own --after operand is not a
 * producer cursor. Only a value carrying the SDK query-cursor envelope
 * continues a producer page and earns the metadata reference envelope.
 */
import { describe, expect, it } from "vitest";
import { encodeQueryCursor } from "../../../src/sdk/pagination.js";
import { writeTestExtension } from "../../helpers/extensions.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

const FIRST_PAGE_KEYS = ["row_contract", "truncated", "count", "total", "has_more", "applied_limit"] as const;

describe("extension --after operands and producer cursors (GH-1798)", () => {
  it("keeps first-page metadata for an ordinary operand and references it for a real cursor", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: context.pmPath,
        placement: "projectRoot",
        directory: "drift-probe",
        entryFilename: "index.mjs",
        manifest: { name: "drift-probe", version: "1.0.0", entry: "./index.mjs", capabilities: ["commands", "schema"] },
        entrySource: `export default { activate(api) {
          api.registerCommand({
            name: 'drift compare',
            read_output: { row_keys: ['moved'] },
            flags: [
              { long: '--before', value_type: 'string' },
              { long: '--after', value_type: 'string' },
              { long: '--limit', value_type: 'number' },
            ],
            run: (context) => {
              const moved = [{ id: 'task-a', shift: 2 }, { id: 'task-b', shift: 1 }, { id: 'task-c', shift: 1 }];
              const limit = Number(context.options.limit ?? moved.length);
              return {
                before: context.options.before,
                after: context.options.after,
                moved: moved.slice(0, limit),
                counts: { moved: moved.length, returned: Math.min(limit, moved.length) },
                count: Math.min(limit, moved.length),
                total: moved.length,
                applied_limit: limit,
                has_more: limit < moved.length,
                truncated: limit < moved.length,
              };
            },
          });
        } };`,
      });

      // An ordinary operand: the snapshot file the command compares against.
      const operand = context.runCli([
        "drift", "compare", "--before", "first.json", "--after", "later.json",
        "--limit", "1", "--output-row-contract", "--json",
      ]);
      expect(operand.code, operand.stderr).toBe(0);
      const page = JSON.parse(operand.stdout) as Record<string, unknown>;
      expect(page).not.toHaveProperty("continuation_contract");
      for (const key of FIRST_PAGE_KEYS) expect(page, key).toHaveProperty(key);
      expect(page).toMatchObject({
        after: "later.json",
        moved: [{ id: "task-a", shift: 2 }],
        counts: { moved: 3, returned: 1 },
        truncated: true,
        row_contract: { command: "extension:drift compare", row_keys: ["moved"] },
      });

      // A value that carries the SDK query-cursor envelope continues a producer page.
      const cursor = encodeQueryCursor("drift-fingerprint", "task-a", 0);
      const continued = context.runCli([
        "drift", "compare", "--before", "first.json", "--after", cursor, "--limit", "1", "--json",
      ]);
      expect(continued.code, continued.stderr).toBe(0);
      const next = JSON.parse(continued.stdout) as Record<string, unknown>;
      expect(next.continuation_contract).toEqual({
        fingerprint: "drift-fingerprint",
        metadata: "reference",
        restore_with: "omit --after",
      });
      // Whether more rows follow is the page's own state, so a continuation keeps has_more (GH-1854).
      for (const key of FIRST_PAGE_KEYS.filter((name) => name !== "has_more")) expect(next, key).not.toHaveProperty(key);
      expect(typeof next.has_more).toBe("boolean");
    });
  });
});
