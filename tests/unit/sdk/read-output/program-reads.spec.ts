/**
 * A program that reads through the SDK gets every row its limit allows; command
 * output and MCP answers keep the default budget, because an agent reads them
 * (GH-1916). `full: false` and `brief: false` ask for no form (pm-i3th24).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

const ROWS = 230;
interface Page { items: Array<Record<string, unknown>>; count: number; total: number; has_more?: boolean; next_cursor?: string | null; continuation_kind?: string; output_budget_truncation?: unknown; read_output?: { budget_source?: string } }

/** A tracker whose short rows exceed the default budget. One created item is copied, since only reads are under test. */
async function withLargeTracker(run: (client: PmClient, context: TempPmContext, ids: string[]) => Promise<void>): Promise<void> {
  await withTempPmPath(async (context) => {
    const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
    const { item } = await client.create({ id: "row-000", title: "Row 000 of a listing that is longer than the default budget allows", type: "Task", createMode: "progressive" } as never);
    const file = (id: string) => path.join(context.pmPath, "tasks", `${id}.toon`);
    const document = await readFile(file(item.id), "utf8");
    const ids = Array.from({ length: ROWS }, (_, index) => item.id.replace("000", String(index).padStart(3, "0")));
    await Promise.all(ids.slice(1).map((id) => writeFile(file(id), document.replaceAll("000", id.slice(-3)))));
    await run(client, context, ids);
  });
}

async function callTool(context: TempPmContext, name: string, args: Record<string, unknown>): Promise<Page> {
  const server = await import("../../../../src/mcp/server.js");
  const written = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  try {
    await server.processRpcLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { path: context.pmPath, ...args } } }));
    return (JSON.parse(written.mock.calls.map(([chunk]) => String(chunk)).join("")) as { result: { structuredContent: { result: Page } } }).result.structuredContent.result;
  } finally {
    written.mockRestore();
  }
}

const idsOf = (page: Page) => page.items.map(({ id }) => String(id)).sort();

describe("a read of a program (GH-1916)", () => {
  it("is complete up to its limit, while command output and MCP keep the default budget", async () => {
    await withLargeTracker(async (client, context, ids) => {
      const listing = [client.list(), client.list({ limit: "500" }), client.list({ all: true }), client.run("list-all", { options: { limit: "500" } })];
      for (const page of await Promise.all(listing) as unknown as Page[]) {
        expect(idsOf(page)).toEqual(ids);
        expect(page).toMatchObject({ total: ROWS, has_more: false });
        expect(page).not.toHaveProperty("output_budget_truncation");
      }
      const found = await client.search("Row", { limit: "500", mode: "keyword" }) as unknown as Page;
      expect(idsOf(found)).toEqual(ids);
      expect(found).toMatchObject({ count: ROWS, total: ROWS });
      expect(await client.list({ limit: "30" })).toMatchObject({ count: 30, total: ROWS, has_more: true, next_cursor: expect.any(String) });

      const agentPages = [
        ...["list", "search Row --mode keyword"].map((command) => async () => (await context.runCliInProcess([...command.split(" "), "--limit", "500", "--json"], { expectJson: true })).json as Page),
        () => callTool(context, "pm_list", { limit: 500 }),
        () => callTool(context, "pm_search", { query: "Row", mode: "keyword", limit: 500 }),
        () => callTool(context, "pm_run", { action: "list", options: { limit: "500" } }),
      ];
      for (const read of agentPages) {
        const page = await read();
        expect(page.count).toBeLessThan(ROWS);
        expect(page).toMatchObject({ total: ROWS, has_more: true, output_budget_truncation: { budget_source: "default" } });
      }
    });
  }, 60_000);

  it("follows a budget it names, and the cursor reaches every row once", async () => {
    await withLargeTracker(async (client, _context, ids) => {
      const budget = { limit: "500", outputBudget: 2000 };
      const reads: Array<(next: Record<string, unknown>) => Promise<unknown>> = [
        (next) => client.list({ ...budget, ...next }),
        (next) => client.search("Row", { mode: "keyword", ...budget, ...next }),
      ];
      for (const read of reads) {
        const seen: string[] = [];
        let page = await read({}) as Page;
        expect(page.count).toBeLessThan(ROWS);
        for (;;) {
          expect(page).toMatchObject({ total: ROWS });
          seen.push(...page.items.map(({ id }) => String(id)));
          expect(seen.length).toBeLessThanOrEqual(ROWS);
          if (!page.next_cursor) break;
          page = await read(page.continuation_kind === "output_cursor" ? { outputCursor: page.next_cursor } : { after: page.next_cursor }) as Page;
        }
        expect([...seen].sort()).toEqual(ids);
      }
    });
  }, 60_000);

  it("returns an item with a long body whole, where the default budget used to withhold the item", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const body = "A line of text. ".repeat(4000).trim();
      const { item } = await client.create({ title: "Long", type: "Task", body, createMode: "progressive" } as never);
      expect((await client.get(item.id, { depth: "deep" })).item).toMatchObject({ id: item.id, body });
      expect((await context.runCliInProcess(["get", item.id, "--depth", "deep", "--json"])).stdout.length).toBeLessThan(body.length);
    });
  });

  it("is complete inside a package command too, while the host bounds the answer of a command that declares read_output", async () => {
    await withLargeTracker(async (_client, context) => {
      const folder = path.join(context.pmPath, "extensions", "reader");
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, "manifest.json"), JSON.stringify({ name: "reader", version: "1.0.0", entry: "index.js", capabilities: ["commands"] }));
      await writeFile(path.join(folder, "index.js"), `export default { activate(api) { const run = async ({ sdk }) => { const page = await sdk.client.list(); return { read: page.items.length, items: page.items }; }; api.registerCommand({ name: "reader rows", action: "reader-rows", description: "Hands rows on.", read_output: { row_keys: ["items"] }, run }); api.registerCommand({ name: "reader all", action: "reader-all", description: "Hands rows on without a budget.", run }); } };\n`);
      const shown = await context.runCliInProcess(["reader", "rows", "--json"], { expectJson: true });
      expect(shown.code, shown.stderr).toBe(0);
      expect(shown.json).toMatchObject({ read: ROWS });
      expect((shown.json as Page).items.length).toBeLessThan(ROWS);
      const answer = await callTool(context, "pm_run", { action: "reader-rows" });
      expect(answer).toMatchObject({ read: ROWS });
      expect(answer.items.length).toBeLessThan(ROWS);
      expect((await callTool(context, "pm_run", { action: "reader-all" })).items).toHaveLength(ROWS);
    });
  }, 60_000);
});

describe("a form that is switched off (pm-i3th24)", () => {
  it("leaves the short rows in place on list and search, for a program, MCP and an intent", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      await client.create({ title: "Row", type: "Task", description: "Shown in full rows only", body: "The body", createMode: "progressive" } as never);
      const row = async (read: Promise<unknown>) => JSON.stringify((await read as Page).items[0]!);
      const reads: Array<[string, (options: Record<string, unknown>) => Promise<unknown>]> = [
        ["list", (options) => client.list(options)],
        ["search", (options) => client.search("Row", { mode: "keyword", ...options })],
        ["pm_list", (options) => callTool(context, "pm_list", options)],
        ["pm_search", (options) => callTool(context, "pm_search", { query: "Row", mode: "keyword", ...options })],
        ["list for triage", (options) => client.list({ for: "triage", ...options })],
        ["search for discover", (options) => client.search("Row", { mode: "keyword", for: "discover", ...options })],
      ];
      for (const [name, read] of reads) {
        const short = await row(read({}));
        const full = await row(read({ full: true }));
        expect(full.length, name).toBeGreaterThan(short.length);
        for (const options of [{ full: false }, ...(name.includes("list") ? [{ brief: false }, { full: false, brief: false }] : [])]) expect(await row(read(options)), `${name} ${JSON.stringify(options)}`).toEqual(short);
        expect(await row(read({ compact: false })), `${name} without the short form`).toEqual(full);
      }
      expect(await row(client.list({ includeBody: false }))).toEqual(await row(client.list()));
      for (const options of [{}, { full: false }, { brief: false }]) expect(await row(client.list({ for: "triage", includeBody: true, ...options }))).toContain('"body":"The body"');
      // A limit of 0 matches nothing, so it names no total; count does.
      for (const limit of ["0", "0.5"]) expect(await client.search("Row", { mode: "keyword", limit })).not.toHaveProperty("total");
      expect(await client.search("Row", { mode: "keyword", limit: "0", count: true })).toMatchObject({ total: 1 });
      expect(await client.search("Absent", { mode: "keyword" })).toMatchObject({ count: 0, total: 0 });
      // A selection can name a row field beside total. It keeps the rows, also when there are none.
      const outputInclude = "id,total";
      for (const read of [client.list({ outputInclude }), client.search("Row", { mode: "keyword", outputInclude })]) {
        expect(await read).toMatchObject({ items: [{ id: expect.any(String) }], total: 1 });
      }
      expect(await client.search("Absent", { mode: "keyword", outputInclude })).toMatchObject({ items: [], total: 0 });
      expect(await client.list({ outputInclude: "total" })).not.toHaveProperty("items");
      expect(await client.list({ outputInclude: "absent_field,total" })).not.toHaveProperty("items");
      expect((await client.list({ outputInclude: "id,items" })).items[0]).toHaveProperty("title");
      // truncation is an optional field of a result without rows, not a row field.
      const { items: [first] } = await client.list();
      const tree = await client.deps(first!.id as string, { format: "tree", outputInclude: "node_count,truncation" });
      expect(tree).toMatchObject({ node_count: 1 });
      expect(tree).not.toHaveProperty("tree");
      // Rows inside a section stay out: the section holds more than rows.
      await client.update(first!.id as string, { file: ["path=src/a.ts,scope=project"] });
      const graph = await client.deps(first!.id as string, { format: "context", outputInclude: "path,node_count" });
      expect(graph).toMatchObject({ node_count: expect.any(Number) });
      expect(graph).not.toHaveProperty("context");
    });
  }, 30_000);

  it("leaves the health summary in place", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, author: "holder" });
      const shape = async (options: Record<string, unknown>) => Object.keys(await client.run("health", { options }) as object).sort();
      expect(await shape({ full: false, brief: false })).toEqual(await shape({}));
      expect(await shape({ full: true })).not.toEqual(await shape({}));
    });
  });
});
