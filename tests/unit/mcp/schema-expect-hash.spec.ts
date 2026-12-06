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

/** Every string in a tool result that reports the named argument as unread (unknown option or undeclared argument). */
function ignoredArgumentWarnings(result: unknown, key: string): string[] {
  const leaves: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === "string") leaves.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (typeof value === "object" && value !== null) Object.values(value).forEach(walk);
  };
  walk(result);
  // Text content embeds the result as JSON, where the quotes around the key are escaped.
  const warning = new RegExp(`(?:Unknown option|Unexpected top-level argument) \\\\?"${key}\\\\?"`, "u");
  return leaves.filter((leaf) => warning.test(leaf));
}

type Schema = Record<string, unknown> & {
  not?: Schema; if?: Schema; then?: Schema; allOf?: Schema[]; anyOf?: Schema[]; items?: Schema;
  properties?: Record<string, Schema>; required?: string[]; enum?: unknown[]; type?: string | string[];
};
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const typeMatches = (type: string, value: unknown): boolean =>
  type === "object" ? isRecord(value) : type === "array" ? Array.isArray(value) : type === "integer" ? Number.isInteger(value) : type === "null" ? value === null : typeof value === type;
// Every validation keyword the schema action's published branch uses, with standard JSON Schema semantics
// (each keyword applies only to its own type; annotations such as description are ignored). Codex review round 18.
const keywordChecks: Array<(schema: Schema, value: unknown) => boolean> = [
  (schema, value) => schema.not === undefined || !matches(schema.not, value),
  (schema, value) => schema.if === undefined || schema.then === undefined || !matches(schema.if, value) || matches(schema.then, value),
  (schema, value) => (schema.allOf ?? []).every((entry) => matches(entry, value)),
  (schema, value) => schema.anyOf === undefined || schema.anyOf.some((entry) => matches(entry, value)),
  (schema, value) => schema.type === undefined || [schema.type].flat().some((type) => typeMatches(type, value)),
  (schema, value) => !Object.hasOwn(schema, "const") || value === schema.const,
  (schema, value) => schema.enum === undefined || schema.enum.includes(value),
  (schema, value) => typeof schema.maxItems !== "number" || !Array.isArray(value) || value.length <= schema.maxItems,
  (schema, value) => schema.items === undefined || !Array.isArray(value) || value.every((entry) => matches(schema.items!, entry)),
  (schema, value) => typeof schema.pattern !== "string" || typeof value !== "string" || new RegExp(schema.pattern, "u").test(value),
  (schema, value) => !isRecord(value) || (schema.required ?? []).every((key) => Object.hasOwn(value, key)),
  (schema, value) =>
    !isRecord(value) || Object.entries(schema.properties ?? {}).every(([key, entry]) => !Object.hasOwn(value, key) || matches(entry, value[key])),
  (schema, value) => schema.additionalProperties !== false || !isRecord(value) || Object.keys(value).every((key) => Object.hasOwn(schema.properties ?? {}, key)),
];
function matches(schema: Schema, value: unknown): boolean {
  return keywordChecks.every((check) => check(schema, value));
}

/** The schema action's revision-guard admission rule: the conditional whose `if` names the guard placements. */
type GuardRule = {
  if?: { anyOf?: Array<{ required?: string[] }> };
  then?: { anyOf?: Array<{ properties?: { subcommand?: { pattern?: string }; options?: { properties?: { subcommand?: { pattern?: string } } } } }> };
};
function findGuardRule(allOf: GuardRule[] | undefined): GuardRule | undefined {
  return (allOf ?? []).find((rule) => rule.then !== undefined && JSON.stringify(rule.if ?? {}).includes("expectHash"));
}

describe("MCP pm_schema revision guard (pm-oehf5s; Codex review round 4 of PR #1813)", () => {
  it("publishes expectHash on schema with its verb condition, as contracts and help do, and not on create", async () => {
    expect(pmToolActionParameterKeys("schema")).toContain("expectHash");
    expect(pmToolActionNestedOptionKeys("schema")).toContain("expectHash");
    expect(pmToolActionParameterKeys("create")).not.toContain("expectHash");
    // Package-lifecycle actions are admitted for their package code, so the schema publishes the guard (Greptile, round 8).
    for (const action of ["package", "extension", "install", "upgrade", "package-install", "extension-install", "package-upgrade"]) {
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
      // The published schema also encodes the condition for every guard placement (Codex review rounds 9-16).
      const published = schemaTool?.inputSchema as { allOf?: GuardRule[] } | undefined;
      expect(published).toBeDefined();
      expect(findGuardRule(published?.allOf)?.if?.anyOf?.map((branch) => branch.required?.[0])).toEqual(["expectHash", "expect_hash", "options"]);
    } finally {
      writeSpy.mockRestore();
    }
  });

  it("encodes in the strict schema exactly the verbs the runtime admits (Codex review round 9 of PR #1813)", async () => {
    const { buildPmActionToolInputSchema } = await import("../../../src/sdk/cli-contracts/tool-schema.js");
    const { isExpectHashAdmissibleInvocation } = await import("../../../src/sdk/lifecycle/expect-hash-admission.js");
    const branches = findGuardRule(buildPmActionToolInputSchema("schema").allOf as GuardRule[] | undefined)?.then?.anyOf ?? [];
    const patterns = [branches[0]?.properties?.subcommand?.pattern, branches[1]?.properties?.options?.properties?.subcommand?.pattern].filter(
      (pattern): pattern is string => pattern !== undefined,
    );
    // The top-level verb condition and the nested one dispatch reads behind a blank top-level verb.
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

  it("refuses a schema payload's guard exactly when dispatch would, in every placement (Codex review round 10 of PR #1813)", async () => {
    const { buildPmActionToolInputSchema } = await import("../../../src/sdk/cli-contracts/tool-schema.js");
    const { isExpectHashAdmissibleInvocation } = await import("../../../src/sdk/lifecycle/expect-hash-admission.js");
    const { parseExpectHashSpecs } = await import("../../../src/sdk/lifecycle/item-revision.js");
    const { readDispatchSubcommand, splitExpectHashInput } = await import("../../../src/sdk/runtime-input.js");
    const guardRule = findGuardRule(buildPmActionToolInputSchema("schema").allOf as GuardRule[] | undefined) as Schema | undefined;
    expect(guardRule).toBeDefined();
    // The strict union declares no options, so a blank top-level verb has no nested fallback there and is refused,
    // as dispatch refuses it (Codex review round 16).
    expect(matches(guardRule!, { subcommand: " ", expectHash: `pm-a1=${"0".repeat(64)}` })).toBe(false);
    // The exported strict union carries the same rule on its schema branch, which declares no options
    // (Codex review round 17): an admitted verb validates, a refused or blank one does not.
    const { PM_TOOL_PARAMETERS_SCHEMA } = await import("../../../src/sdk/cli-contracts/tool-schema.js");
    const branch = ((PM_TOOL_PARAMETERS_SCHEMA.oneOf ?? []) as Schema[]).find(
      (entry) => (entry.properties?.action as { const?: string } | undefined)?.const === "schema",
    );
    expect(branch?.additionalProperties).toBe(false);
    expect(Object.keys(branch?.properties ?? {})).not.toContain("options");
    expect(findGuardRule(branch?.allOf as GuardRule[] | undefined)).toEqual(guardRule);
    // Whole payloads against the whole published branch: otherwise valid calls pass unguarded, and a guard
    // passes only on a verb that writes items (Codex review round 18).
    const valid = (payload: Record<string, unknown>) => matches(branch!, { action: "schema", ...payload });
    const guard = { expectHash: `pm-a1=${"0".repeat(64)}` };
    const rename = { subcommand: "rename-field", name: "severity_level", to: "impact_level" };
    expect(valid(rename)).toBe(true);
    expect(valid({ ...rename, ...guard })).toBe(true);
    expect(valid({ subcommand: "list-fields" })).toBe(true);
    expect(valid({ subcommand: "list-fields", ...guard })).toBe(false);
    expect(valid({ subcommand: " ", ...guard })).toBe(false);
    expect(valid({ ...rename, options: guard })).toBe(false);
    const hash = `pm-a1=${"0".repeat(64)}`;
    const verbs: Array<Record<string, unknown>> = [
      { subcommand: "list-fields" },
      { subcommand: "rename-field" },
      { subcommand: " Remap-Status " },
      { options: { subcommand: "list-fields" } },
      { subcommand: "list-fields", options: { subcommand: "rename-field" } },
      { subcommand: "rename-type", options: { subcommand: "list-fields" } },
      // Dispatch ignores a blank top-level verb and reads the nested one (CodeRabbit on PR #1813).
      { subcommand: " ", options: { subcommand: "rename-field" } },
      { subcommand: " ", options: { subcommand: "list-fields" } },
      // A non-string verb is not one dispatch reads (Codex review round 17).
      { subcommand: " ", options: { subcommand: 42 } },
      { subcommand: 7, options: { subcommand: "rename-field" } },
    ];
    const guards: Array<Record<string, unknown>> = [
      {},
      { expectHash: hash },
      { expect_hash: [hash] },
      { options: { expectHash: hash } },
      { options: { expect_hash: hash } },
      { expectHash: [] },
      { options: { expectHash: [] } },
      { expectHash: [], options: { expect_hash: hash } },
      { expect_hash: [], options: { expectHash: [] } },
    ];
    for (const verb of verbs) {
      for (const guard of guards) {
        const payload = { ...verb, ...guard, options: { ...(verb.options as object), ...(guard.options as object) } };
        const { expectHash, dispatchArgs } = splitExpectHashInput(payload);
        const options = (dispatchArgs.options ?? {}) as Record<string, unknown>;
        const runtimeRefuses =
          parseExpectHashSpecs(expectHash as string | string[] | undefined).length > 0 &&
          !isExpectHashAdmissibleInvocation("schema", readDispatchSubcommand(dispatchArgs, options));
        // The rule refuses exactly what dispatch refuses, blank and nested verbs included.
        expect(!matches(guardRule!, payload), JSON.stringify(payload)).toBe(runtimeRefuses);
      }
    }
  });

  it("passes a supplied definition to add-field as the caller gave it, null included (pm-23lmm5)", async () => {
    await withTempPmPath(async (context) => {
      const add = (name: string, extra: Record<string, unknown>) =>
        callTool(context, { subcommand: "add-field", name, fieldType: "string", ...extra });
      // A null definition is not "no definition": the SDK refuses it, as it does for a direct call.
      const refused = await add("grade", { definition: null });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.structuredContent)).toContain(
        "Field value schema --definition is not a schema the field registry reads in full.",
      );
      // The top-level argument wins; without one the options record is read.
      const direct = await add("grade", { definition: { enum: ["a", "b"] }, options: { definition: { enum: ["z"] } } });
      expect(direct.isError).not.toBe(true);
      expect(direct.structuredContent).toMatchObject({ result: { field: { key: "grade", value_schema: { enum: ["a", "b"] } } } });
      const nested = await add("tier", { options: { definition: { enum: ["gold"] } } });
      expect(nested.isError).not.toBe(true);
      expect(nested.structuredContent).toMatchObject({ result: { field: { key: "tier", value_schema: { enum: ["gold"] } } } });
    });
  }, 60_000);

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
      // The snake_case spelling dispatch reads is enforced without an ignored-argument warning, in both placements
      // (Codex review round 11 of PR #1813).
      const placements = (hash: string) => [
        { options: { policy: "review", author: "reviewer", expect_hash: `${item.id}=${hash}` } },
        { expect_hash: `${item.id}=${hash}`, options: { policy: "review", author: "reviewer" } },
      ];
      for (const [index, stalePlacement] of placements("0".repeat(64)).entries()) {
        const staleCall = await callTool(context, { subcommand: "policy-approve", name: item.id, ...stalePlacement });
        expect(staleCall.structuredContent).toMatchObject({ details: { code: "item_revision_conflict" } });
        const { item_hash: hash } = (await client.get(item.id)) as { item_hash: string };
        const aliased = await callTool(context, { subcommand: "policy-approve", name: item.id, ...placements(hash)[index] });
        expect(aliased.isError).not.toBe(true);
        expect(ignoredArgumentWarnings(aliased, "expect_hash")).toEqual([]);
      }
    });
  }, 60_000);
});
