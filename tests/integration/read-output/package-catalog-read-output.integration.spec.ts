import { describe, expect, it } from "vitest";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

type Catalog = {
  details: { total: number; packages: Array<{ alias: string }> };
  has_more?: boolean;
  next_cursor?: string;
  continuation_kind?: string;
  row_contract?: { row_keys: string[]; fields?: string };
};

describe("package catalog output controls (pm-pe2llr)", () => {
  it("bounds catalog packages under --output-limit for both catalog spellings", async () => {
    await withTempPmPath(async (context) => {
      for (const spelling of [["package", "catalog"], ["package", "--catalog"], ["extension", "catalog"]]) {
        const page = context.runCli([...spelling, "--output-limit", "1", "--output-budget", "unbounded", "--output-row-contract", "--json"], { expectJson: true }).json as Catalog;
        expect(page.details.packages).toHaveLength(1);
        expect(page.details.total).toBeGreaterThan(1);
        expect(page.has_more).toBe(true);
        expect(page.row_contract?.row_keys).toEqual(["details.packages"]);
        // The legacy root flag form registers no --fields, so its contract says projection is unsupported
        // there (Codex review round 12 of PR #1813); the subcommands accept --fields.
        expect(page.row_contract?.fields).toBe(spelling[1] === "--catalog" ? "unsupported" : "supported");
      }
      // The catalog projects --fields itself, and its row contract says so (Codex review of PR #1813).
      const projected = context.runCli(["package", "catalog", "--fields", "alias", "--output-row-contract", "--output-budget", "unbounded", "--json"], { expectJson: true }).json as Catalog;
      expect(projected.row_contract?.fields).toBe("supported");
      // Projection removes columns, never rows: the same packages, in order, with only the alias (Codex review round 17).
      const full = context.runCli(["package", "catalog", "--output-budget", "unbounded", "--json"], { expectJson: true }).json as Catalog;
      expect(full.details.packages.length).toBeGreaterThan(1);
      expect(projected.details.packages).toEqual(full.details.packages.map((entry) => ({ alias: (entry as { alias?: unknown }).alias })));
    });
  });

  it("continues a budget-truncated catalog through output cursors until every package is delivered once", async () => {
    await withTempPmPath(async (context) => {
      const read = (extra: string[]) =>
        context.runCli(["package", "catalog", "--output-budget", "2500", ...extra, "--json"], { expectJson: true }).json as Catalog;
      const complete = context.runCli(["package", "catalog", "--output-budget", "unbounded", "--json"], { expectJson: true }).json as Catalog;
      const delivered: string[] = [];
      let page = read([]);
      expect(page.continuation_kind).toBe("output_cursor");
      for (let guard = 0; guard < 20; guard += 1) {
        delivered.push(...page.details.packages.map((entry) => entry.alias));
        if (page.next_cursor === undefined) break;
        page = read(["--output-cursor", page.next_cursor]);
      }
      expect(delivered).toEqual(complete.details.packages.map((entry) => entry.alias));
    });
  });
});
