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
  it("publishes expectHash on schema with its verb condition, as contracts and help do, and not on create", async () => {
    expect(pmToolActionParameterKeys("schema")).toContain("expectHash");
    expect(pmToolActionNestedOptionKeys("schema")).toContain("expectHash");
    expect(pmToolActionParameterKeys("create")).not.toContain("expectHash");
    // Package-lifecycle actions are admitted for their package code, so the schema publishes the guard (Greptile, round 8).
    for (const action of ["package", "install", "upgrade"]) {
      expect(pmToolActionParameterKeys(action)).toContain("expectHash");
      expect(pmToolActionNestedOptionKeys(action)).toContain("expectHash");
    }
    // The published tools/list schema states which schema verbs admit the guard (Codex review round 6 of PR #1813).
    const server = await import("../../../src/mcp/server.js");
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      await server.processRpcLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }));
      const listed = JSON.parse(writeSpy.mock.calls.map(([chunk]) => String(chunk)).join("")) as {
        result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, { description?: string }> } }> };
      };
      const schemaTool = listed.result.tools.find((tool) => tool.name === "pm_schema");
      expect(schemaTool?.inputSchema.properties.expectHash?.description).toContain(
        "On schema only rename-field, rename-type, remap-status, policy-approve admit it",
      );
      // The published schema also encodes the condition, top-level and nested (Codex review round 9).
      type Group = Array<{ properties: Record<string, unknown> }>;
      const published = schemaTool?.inputSchema as { allOf?: Array<{ not?: { allOf?: Group } }> } | undefined;
      expect(published).toBeDefined();
      const rules = (published?.allOf ?? [])
        .map((rule) => rule.not?.allOf ?? [])
        .filter((group) => group.length === 2 && group[0]!.properties.subcommand !== undefined)
        .map((group) => Object.keys(group[1]!.properties)[0]);
      expect(rules).toEqual(expect.arrayContaining(["expectHash", "options"]));
    } finally {
      writeSpy.mockRestore();
    }
  });

  it("encodes in the strict schema exactly the verbs the runtime admits (Codex review round 9 of PR #1813)", async () => {
    const { buildPmActionToolInputSchema } = await import("../../../src/sdk/cli-contracts/tool-schema.js");
    const { isExpectHashAdmissibleInvocation } = await import("../../../src/sdk/lifecycle/expect-hash-admission.js");
    type Rule = { not?: { allOf?: Array<{ properties: Record<string, { not?: { pattern?: string } }> }> } };
    const patterns = ((buildPmActionToolInputSchema("schema").allOf ?? []) as Rule[])
      .map((rule) => rule.not?.allOf?.[0]?.properties.subcommand?.not?.pattern)
      .filter((pattern): pattern is string => pattern !== undefined);
    expect(patterns).toHaveLength(2);
    // Validators compile patterns with the u flag; the pattern must agree with the runtime on every spelling.
    const corpus = [
      "rename-field", "rename-type", "remap-status", "policy-approve", " Remap-Status ", "RENAME-FIELD", "\tpolicy-approve\n",
      "list-fields", "add-field", "rename-fields", "xrename-field", "rename field", "rename_field", "", "policy-mode",
    ];
    for (const pattern of patterns) {
      const verb = new RegExp(pattern, "u");
      for (const subcommand of corpus) {
        expect(verb.test(subcommand), JSON.stringify(subcommand)).toBe(isExpectHashAdmissibleInvocation("schema", subcommand));
      }
    }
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
