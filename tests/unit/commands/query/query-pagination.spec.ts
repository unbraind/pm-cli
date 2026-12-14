import { describe, expect, it } from "vitest";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

interface PageResult {
  items?: Array<{ id: string }>;
  high_level?: Array<{ id: string }>;
  low_level?: Array<{ id: string }>;
  next_cursor?: string;
  has_more?: boolean;
  truncated?: boolean;
  continuation_contract?: {
    fingerprint: string;
    metadata: "reference";
  };
}

function createPaginationItems(
  runCli: (args: string[], options: { expectJson: boolean }) => {
    code: number;
  },
): void {
  for (let index = 0; index < 6; index += 1) {
    const created = runCli(
      [
        "create",
        "--create-mode",
        "progressive",
        "--title",
        `Pagination item ${index}`,
        "--type",
        index % 3 === 0 ? "Feature" : "Task",
        "--status",
        "open",
        "--priority",
        String(index % 2),
        "--author",
        "pagination-test",
        "--json",
      ],
      { expectJson: true },
    );
    expect(created.code).toBe(0);
  }
}

function focusIds(result: PageResult): string[] {
  return [
    ...(result.high_level ?? []).map((item) => item.id),
    ...(result.low_level ?? []).map((item) => item.id),
  ];
}

describe("query cursor pagination", () => {
  it("continues list, search, and context without duplicate rows", async () => {
    await withTempPmPath(async ({ runCli, tempRoot }) => {
      createPaginationItems(runCli);

      const firstListRun = runCli(
        ["list", "--status", "open", "--limit", "2", "--brief", "--json"],
        { expectJson: true },
      );
      const firstList = firstListRun.json as PageResult;
      expect(firstListRun.code).toBe(0);
      expect(firstList.has_more).toBe(true);
      expect(firstList.truncated).toBe(true);
      expect(firstList.next_cursor).toBeTypeOf("string");
      const secondListRun = runCli(
        [
          "list",
          "--status",
          "open",
          "--limit",
          "2",
          "--after",
          firstList.next_cursor!,
          "--json",
        ],
        { expectJson: true },
      );
      const secondList = secondListRun.json as PageResult;
      expect(secondListRun.code).toBe(0);
      expect(secondList.continuation_contract).toMatchObject({
        fingerprint: expect.any(String),
        metadata: "reference",
      });
      expect(
        secondList.items?.some((item) =>
          firstList.items?.some((first) => first.id === item.id),
        ),
      ).toBe(false);

      const firstSearchRun = runCli(
        ["search", "Pagination", "--limit", "2", "--compact", "--json"],
        { expectJson: true },
      );
      const firstSearch = firstSearchRun.json as PageResult;
      expect(firstSearchRun.code).toBe(0);
      expect(firstSearch.next_cursor).toBeTypeOf("string");
      const secondSearchRun = runCli(
        [
          "search",
          "Pagination",
          "--limit",
          "2",
          "--after",
          firstSearch.next_cursor!,
          "--json",
        ],
        { expectJson: true },
      );
      const secondSearch = secondSearchRun.json as PageResult;
      expect(secondSearchRun.code).toBe(0);
      expect(secondSearch.continuation_contract).toMatchObject({
        fingerprint: expect.any(String),
        metadata: "reference",
      });
      expect(
        secondSearch.items?.some((item) =>
          firstSearch.items?.some((first) => first.id === item.id),
        ),
      ).toBe(false);

      const firstContextRun = runCli(
        ["context", "--limit", "2", "--section", "progress", "--json"],
        { expectJson: true, cwd: tempRoot },
      );
      const firstContext = firstContextRun.json as PageResult;
      expect(firstContextRun.code).toBe(0);
      expect(firstContext.next_cursor).toBeTypeOf("string");
      const secondContextRun = runCli(
        [
          "context",
          "--limit",
          "2",
          "--section",
          "progress",
          "--after",
          firstContext.next_cursor!,
          "--json",
        ],
        { expectJson: true, cwd: tempRoot },
      );
      const secondContext = secondContextRun.json as PageResult;
      expect(secondContextRun.code).toBe(0);
      expect(secondContext.continuation_contract).toMatchObject({
        fingerprint: expect.any(String),
        metadata: "reference",
      });
      expect(
        focusIds(secondContext).some((id) => focusIds(firstContext).includes(id)),
      ).toBe(false);
    });
  });

  it("reports has_more on every page, true exactly when next_cursor is present, to the last page (GH-1854)", async () => {
    await withTempPmPath(async ({ runCli }) => {
      createPaginationItems(runCli);
      for (const base of [
        ["search", "Pagination", "--limit", "2"],
        ["context", "--limit", "2"],
        ["list", "--status", "open", "--limit", "2"],
      ]) {
        const seen: string[] = [];
        let cursor: string | undefined;
        let pages = 0;
        do {
          const run = runCli([...base, ...(cursor === undefined ? [] : ["--after", cursor]), "--json"], { expectJson: true });
          expect(run.code, base.join(" ")).toBe(0);
          const page = run.json as PageResult;
          pages += 1;
          seen.push(...(page.items ?? []).map((item) => item.id), ...focusIds(page));
          cursor = typeof page.next_cursor === "string" ? page.next_cursor : undefined;
          // A first page with more rows says so, and every resumed page says whether more follow.
          if (pages > 1 || cursor !== undefined) expect(page.has_more, `${base[0]} page ${pages}`).toBe(cursor !== undefined);
        } while (cursor !== undefined && pages < 10);
        expect(pages, base[0]).toBe(3);
        expect(new Set(seen).size, base[0]).toBe(6);
      }
    });
  });

  it("keeps a first page that holds every row lean and names an --output-limit cut on the last page (GH-1854)", async () => {
    await withTempPmPath(async ({ runCli }) => {
      createPaginationItems(runCli);
      for (const base of [["search", "Pagination"], ["context"]]) {
        // A first page that holds every row omits has_more, as the default output omits a false flag.
        const whole = runCli([...base, "--limit", "10", "--json"], { expectJson: true }).json as PageResult;
        expect(whole, base[0]).not.toHaveProperty("has_more");
        expect(whole, base[0]).not.toHaveProperty("next_cursor");
        // On a resumed last page, has_more true without a cursor means an --output-limit cut rows, and the page names it.
        // Its three rows leave at least two in one collection, so a limit of one cuts on both commands.
        const first = runCli([...base, "--limit", "3", "--json"], { expectJson: true }).json as PageResult;
        const last = runCli([...base, "--limit", "3", "--after", String(first.next_cursor), "--output-limit", "1", "--json"], { expectJson: true }).json as PageResult & { applied_bound?: unknown };
        expect(last, base[0]).not.toHaveProperty("next_cursor");
        expect(last.has_more, base[0]).toBe(true);
        expect(last.truncated, base[0]).toBe(true);
        expect(last.applied_bound, base[0]).toEqual({ kind: "output_limit", source: "explicit", value: 1 });
        const uncut = runCli([...base, "--limit", "3", "--after", String(first.next_cursor), "--json"], { expectJson: true }).json as PageResult;
        expect([...(uncut.items ?? []).map((item) => item.id), ...focusIds(uncut)], base[0]).toHaveLength(3);
        expect(uncut.has_more, base[0]).toBe(false);
      }
    });
  });

  it("rejects cursor conflicts and query mismatches with usage errors", async () => {
    await withTempPmPath(async ({ runCli }) => {
      createPaginationItems(runCli);
      const first = runCli(
        ["list", "--status", "open", "--limit", "2", "--json"],
        { expectJson: true },
      ).json as PageResult;
      expect(
        runCli(
          [
            "list",
            "--status",
            "open",
            "--offset",
            "1",
            "--after",
            first.next_cursor!,
            "--json",
          ],
          { expectJson: true },
        ).code,
      ).toBe(2);
      expect(
        runCli(
          [
            "list",
            "--status",
            "closed",
            "--after",
            first.next_cursor!,
            "--json",
          ],
          { expectJson: true },
        ).code,
      ).toBe(2);
      expect(
        runCli(
          ["search", "Pagination", "--count", "--after", "bad", "--json"],
          { expectJson: true },
        ).code,
      ).toBe(2);
    });
  });
});
