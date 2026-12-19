import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { encodeQueryCursor } from "../../../../src/sdk/pagination.js";
import { writeTestExtension } from "../../../helpers/extensions.js";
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

type CutPage = PageResult & {
  items?: Array<Record<string, unknown>>;
  applied_bound?: { restore_with?: string; recovery?: { cli: string; sdk: { outputLimit: number } } };
};

function pageRowKeys(page: CutPage): string[] {
  // A full search hit nests its item: { item, score, matched_fields }.
  return [...(page.items ?? []), ...(page.high_level ?? []), ...(page.low_level ?? [])].map((row) => {
    const record = row as Record<string, unknown>;
    return String(
      record.id ?? (record.item as Record<string, unknown> | undefined)?.id ?? record["item.id"] ?? record.title,
    );
  });
}

/**
 * Page in threes with one row delivered per collection: follow next_cursor where the
 * page has one, and otherwise reissue the same request with the output limit it names.
 */
function readCutPages(
  runCli: (args: string[], options: { expectJson: boolean }) => { json?: unknown },
  base: string[],
): { seen: string[]; reissues: number } {
  const seen: string[] = [];
  let after: string | undefined;
  let outputLimit = "1";
  let reissues = 0;
  for (let pages = 0; pages < 20; pages += 1) {
    const page = runCli(
      [...base, "--limit", "3", ...(after === undefined ? [] : ["--after", after]), "--output-limit", outputLimit, "--json"],
      { expectJson: true },
    ).json as CutPage;
    const recovery = page.applied_bound?.recovery;
    // A cut page always says more rows follow: a consumer reading has_more would otherwise stop here.
    if (typeof page.next_cursor === "string" || recovery !== undefined) expect(page.has_more, base.join(" ")).toBe(true);
    if (typeof page.next_cursor !== "string" && recovery !== undefined) {
      expect(recovery.cli, base.join(" ")).toBe(`--output-limit ${String(recovery.sdk.outputLimit)}`);
      outputLimit = String(recovery.sdk.outputLimit);
      reissues += 1;
      continue;
    }
    seen.push(...pageRowKeys(page));
    outputLimit = "1";
    // The walk ends only on a terminal page: neither a cursor nor a reissue, and no claim that more rows follow.
    if (typeof page.next_cursor !== "string") {
      expect(page.has_more, base.join(" ")).not.toBe(true);
      return { seen, reissues };
    }
    after = page.next_cursor;
  }
  throw new Error(`${base.join(" ")} never reached a terminal page (last cursor ${String(after)})`);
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
        // On a resumed last page, an --output-limit cut sets has_more, and the page names it.
        // Its three rows leave at least two in one collection, so a limit of one cuts on both commands.
        const first = runCli([...base, "--limit", "3", "--json"], { expectJson: true }).json as PageResult;
        const last = runCli([...base, "--limit", "3", "--after", String(first.next_cursor), "--output-limit", "1", "--json"], { expectJson: true }).json as PageResult & { applied_bound?: unknown };
        // A last page has no producer cursor to rebase: a position taken from the incoming one would be a
        // guess, so the page carries no cursor and names the reissue, which repeats it (pm-xrd38g).
        expect(last, base[0]).not.toHaveProperty("next_cursor");
        expect(last.has_more, base[0]).toBe(true);
        expect(last.truncated, base[0]).toBe(true);
        expect(last.applied_bound, base[0]).toMatchObject({ kind: "output_limit", source: "explicit", value: 1 });
        // context discloses the cut alone: its serving records usage feedback that ranks a rerun (Codex review round 55).
        if (base[0] === "context") expect(last.applied_bound, base[0]).not.toHaveProperty("recovery");
        else expect(last.applied_bound, base[0]).toMatchObject({ restore_with: "recovery" });
        const uncut = runCli([...base, "--limit", "3", "--after", String(first.next_cursor), "--json"], { expectJson: true }).json as PageResult;
        expect([...(uncut.items ?? []).map((item) => item.id), ...focusIds(uncut)], base[0]).toHaveLength(3);
        expect(uncut.has_more, base[0]).toBe(false);
      }
    });
  });

  it("never follows a cut page's cursor past the rows the output limit withheld (pm-xrd38g)", async () => {
    await withTempPmPath(async ({ runCli }) => {
      createPaginationItems(runCli);
      for (const base of [
        ["search", "Pagination", "--fields", "title"],
        ["list", "--status", "open", "--fields", "title"],
        ["search", "Pagination"],
        ["search", "Pagination", "--full"],
        ["search", "Pagination", "--fields", "item.id"],
        ["list", "--status", "open"],
      ]) {
        const all = pageRowKeys(runCli([...base, "--limit", "50", "--json"], { expectJson: true }).json as CutPage);
        expect(all, base.join(" ")).toHaveLength(6);
        const { seen, reissues } = readCutPages(runCli, base);
        // Every row is read exactly once, in producer order, whichever continuation the pages offered.
        expect(new Set(seen).size, base.join(" ")).toBe(seen.length);
        expect(seen, base.join(" ")).toEqual(all);
        // Rows that carry their own id keep an exact cursor, so only the producer's last page names a
        // reissue; full hits and field projections name one on every cut page.
        const exactCursor = !base.includes("--fields") && !base.includes("--full");
        if (exactCursor) expect(reissues, base.join(" ")).toBe(1);
        else expect(reissues, base.join(" ")).toBeGreaterThan(1);
      }
      // A cut context page offers neither: no cursor past its withheld rows, and no reissue, since what it
      // serves is recorded as usage feedback that ranks its next run (Codex review round 55 of PR #1869).
      const context = runCli(["context", "--limit", "3", "--output-limit", "1", "--json"], { expectJson: true }).json as CutPage;
      expect(context.next_cursor ?? undefined).toBeUndefined();
      expect(context.applied_bound).toMatchObject({ kind: "output_limit", value: 1 });
      expect(context.applied_bound).not.toHaveProperty("recovery");
    });
  });

  it("never rebases the cursor of a page an extension's list-open handler produced (CodeRabbit review of PR #1869)", async () => {
    await withTempPmPath(async ({ pmPath, runCli }) => {
      // The handler reorders its rows but keeps the cursor on its last row, so only the dispatch record can refuse it.
      const cursor = encodeQueryCursor("scope", "pm-c", 2);
      await writeTestExtension({
        root: path.join(pmPath, "extensions"),
        directory: "list-open-handler",
        manifest: { name: "list-open-handler", capabilities: ["commands"], activation: { commands: ["list-open"] }, entry: "./index.mjs" },
        entryFilename: "index.mjs",
        // The page is data beside the entry, so no source text is built from a value.
        entrySource: `import { readFileSync } from "node:fs";
const page = JSON.parse(readFileSync(new URL("./page.json", import.meta.url), "utf8"));
export default { activate(api) { api.registerCommand({ name: "list-open", run: () => page }); } };`,
      });
      await writeFile(
        path.join(pmPath, "extensions", "list-open-handler", "page.json"),
        JSON.stringify({ items: [{ id: "pm-b", title: "B" }, { id: "pm-a", title: "A" }, { id: "pm-c", title: "C" }], count: 3, total: 5, has_more: true, next_cursor: cursor }),
      );
      const page = runCli(["list-open", "--output-limit", "1", "--json"], { expectJson: true }).json as CutPage;
      expect(pageRowKeys(page)).toEqual(["pm-b"]);
      expect(page.next_cursor).toBeNull();
      // The extension's handler produced the page, so the host vouches no reissue (Codex review round 54 of PR #1869).
      expect(page.applied_bound).not.toHaveProperty("recovery");
    });
  });

  it("reads every row once when delivered rows are closed before the next page (pm-xrd38g)", async () => {
    await withTempPmPath(async ({ runCli }) => {
      createPaginationItems(runCli);
      const base = ["list", "--status", "open", "--sort", "title", "--limit", "2"];
      const all = pageRowKeys(runCli([...base.slice(0, -2), "--limit", "50", "--json"], { expectJson: true }).json as CutPage);
      expect(all).toHaveLength(6);
      const seen: string[] = [];
      let after: string | undefined;
      let outputLimit = "1";
      let cursorsFollowed = 0;
      let reissuedPage: string[] | undefined;
      let reissues = 0;
      for (let pages = 0; pages < 20 && seen.length < all.length; pages += 1) {
        const page = runCli(
          [...base, ...(after === undefined ? [] : ["--after", after]), "--output-limit", outputLimit, "--json"],
          { expectJson: true },
        ).json as CutPage;
        const delivered = pageRowKeys(page);
        const recovery = page.applied_bound?.recovery;
        // The first cut is not the producer's last page, so it continues with a cursor whose row was just closed.
        if (pages === 0) expect(typeof page.next_cursor).toBe("string");
        if (typeof page.next_cursor !== "string" && recovery !== undefined) {
          // The reissue replaces this page, so its rows stay open: the replacement must return them itself (CodeRabbit review of PR #1869).
          reissuedPage = delivered;
          outputLimit = String(recovery.sdk.outputLimit);
          reissues += 1;
          continue;
        }
        if (reissuedPage !== undefined) {
          // The replacement returns the cut page's rows first, then the rows the limit withheld, and nothing continues past them.
          expect(delivered.slice(0, reissuedPage.length)).toEqual(reissuedPage);
          expect(delivered.length).toBeGreaterThan(reissuedPage.length);
          expect(page.next_cursor ?? null).toBeNull();
          expect(page.applied_bound?.recovery).toBeUndefined();
          reissuedPage = undefined;
        }
        seen.push(...delivered);
        // Closing a delivered row moves every later row down; the producer's deletion fallback must still land on the next one.
        for (const id of delivered) expect(runCli(["close", id, "Delivered", "--json"], { expectJson: true }).code).toBe(0);
        if (typeof page.next_cursor === "string") {
          after = page.next_cursor;
          outputLimit = "1";
          cursorsFollowed += 1;
        } else break;
      }
      expect(seen).toEqual(all);
      expect(cursorsFollowed).toBeGreaterThan(1);
      expect(reissues).toBe(1);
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
