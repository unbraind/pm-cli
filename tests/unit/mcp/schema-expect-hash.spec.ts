import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pmToolActionNestedOptionKeys, pmToolActionParameterKeys } from "../../../src/sdk/cli-contracts/tool-schema.js";
import { PmClient } from "../../../src/sdk/runtime.js";
import { withTempPmPath, type TempPmContext } from "../../helpers/withTempPmPath.js";

const originalProfile = process.env.PM_MCP_PROFILE;
beforeEach(() => {
  process.env.PM_MCP_PROFILE = "full";
});
afterEach(() => {
  if (originalProfile === undefined) delete process.env.PM_MCP_PROFILE;
  else process.env.PM_MCP_PROFILE = originalProfile;
});

type ToolResult = { isError?: boolean; structuredContent: Record<string, unknown> };

async function callTool(context: TempPmContext, args: Record<string, unknown>): Promise<ToolResult> {
  const server = await import("../../../src/mcp/server.js");
  const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  try {
    await server.processRpcLine(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pm_schema", arguments: { path: context.pmPath, ...args } } }),
    );
    return (JSON.parse(writeSpy.mock.calls.map(([chunk]) => String(chunk)).join("")) as { result: ToolResult }).result;
  } finally {
    writeSpy.mockRestore();
  }
}

describe("MCP pm_schema revision guard (pm-oehf5s; Codex review round 4 of PR #1813)", () => {
  it("publishes expectHash on schema, as contracts and help do, and not on create", () => {
    expect(pmToolActionParameterKeys("schema")).toContain("expectHash");
    expect(pmToolActionNestedOptionKeys("schema")).toContain("expectHash");
    expect(pmToolActionParameterKeys("create")).not.toContain("expectHash");
  });

  it("enforces the guard on policy-approve and refuses it on a schema verb that writes no item", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, noExtensions: true });
      const { item } = await client.create({ title: "Review content", body: "revision one", author: "writer" });
      await client.workflowPolicy("policy-put", "review", { definition: {
        id: "review", effect: "refuse", subject: { statuses: ["closed"] },
        rule: { kind: "approval", fields: ["body"], authors: ["reviewer"] },
      } });
      const { item_hash: current } = (await client.get(item.id)) as { item_hash: string };
      const approve = (hash: string) =>
        callTool(context, { subcommand: "policy-approve", name: item.id, options: { policy: "review", author: "reviewer", expectHash: `${item.id}=${hash}` } });
      const stale = await approve("0".repeat(64));
      expect(stale.isError).toBe(true);
      expect(stale.structuredContent).toMatchObject({ details: { code: "item_revision_conflict" } });
      const approved = await approve(current);
      expect(approved.isError).not.toBe(true);
      expect(JSON.stringify(approved.structuredContent)).not.toContain("has no effect");
      const refused = await callTool(context, { subcommand: "list-fields", expectHash: current });
      expect(refused.isError).toBe(true);
      expect(refused.structuredContent).toMatchObject({ details: { code: "expect_hash_requires_mutation" } });
    });
  }, 60_000);
});
