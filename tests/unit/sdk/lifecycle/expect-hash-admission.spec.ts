import { describe, expect, it } from "vitest";
import { PM_EXPECT_HASH_ACTIONS, PM_TOOL_ACTIONS } from "../../../../src/sdk/cli-contracts/enum-contracts.js";
import { resolveCoreCommandInheritedFlagContracts } from "../../../../src/sdk/cli-contracts/flag-contracts.js";
import {
  expectHashAdmissionCondition,
  isExpectHashAdmissibleAction,
  isExpectHashAdmissibleInvocation,
} from "../../../../src/sdk/lifecycle/expect-hash-admission.js";
import { assertExpectHashAdmissible } from "../../../../src/sdk/lifecycle/item-revision.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { createTestItemId } from "../../../helpers/itemFactory.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

/** Native writers that create new items or write only settings, caches or workspace state. */
const NATIVE_WRITERS_WITHOUT_EXISTING_ITEM_WRITES = [
  "create",
  "copy",
  "config",
  "gc",
  "profile",
  "init",
  "focus",
  "upgrade",
  "install",
  "package",
  "history-author-acknowledge",
];
const refusal = expect.objectContaining({ context: expect.objectContaining({ code: "expect_hash_requires_mutation" }) });

describe("--expect-hash admission census (pm-oehf5s)", () => {
  it("admits exactly the native actions that can write an existing item, schema through its migrations", () => {
    const admitted = PM_TOOL_ACTIONS.filter((action) => isExpectHashAdmissibleAction(action));
    expect([...admitted].sort()).toEqual([...PM_EXPECT_HASH_ACTIONS, "schema"].sort());
  });

  it.each(NATIVE_WRITERS_WITHOUT_EXISTING_ITEM_WRITES)("refuses the guard on %s with expect_hash_requires_mutation", (action) => {
    expect(PM_TOOL_ACTIONS).toContain(action);
    expect(() => assertExpectHashAdmissible(action)).toThrow(refusal);
  });

  it("tells create and copy callers to remove the guard, since both write only new items (Codex review of PR #1813)", () => {
    expect(() => assertExpectHashAdmissible("create")).toThrow(/writes only new items/);
    expect(() => assertExpectHashAdmissible("copy")).toThrow(/writes only new items/);
    expect(() => assertExpectHashAdmissible("config")).toThrow(/config writes none/);
  });

  it("admits schema only for the subcommands that rewrite existing items (Codex review of PR #1813)", () => {
    for (const subcommand of ["rename-field", "rename-type", " Remap-Status "]) {
      expect(isExpectHashAdmissibleInvocation("schema", subcommand)).toBe(true);
      expect(() => assertExpectHashAdmissible("schema", { subcommand })).not.toThrow();
    }
    expect(isExpectHashAdmissibleInvocation("schema", undefined)).toBe(false);
    expect(() => assertExpectHashAdmissible("schema", { subcommand: "add-field" })).toThrow(/schema add-field rewrites none/);
    expect(isExpectHashAdmissibleInvocation("update", undefined)).toBe(true);
    expect(isExpectHashAdmissibleInvocation("files lookup", "x")).toBe(false);
  });

  it("keeps extension and package-owned actions admitted, because only their handlers know whether they write", () => {
    expect(isExpectHashAdmissibleAction("changelog generate")).toBe(true);
    expect(() => assertExpectHashAdmissible("changelog generate")).not.toThrow();
  });

  it("publishes the guard where the runtime admits it, with the mode condition for schema", () => {
    const published = (command: string) =>
      resolveCoreCommandInheritedFlagContracts(command, [], {
        expectHashAdmissible: isExpectHashAdmissibleAction(command),
        expectHashCondition: expectHashAdmissionCondition(command),
      });
    const flags = (command: string) => published(command).map((row) => row.flag);
    expect(flags("create")).not.toContain("--expect-hash");
    expect(flags("config")).not.toContain("--expect-hash");
    expect(flags("update")).toContain("--expect-hash");
    expect(expectHashAdmissionCondition("update")).toBeUndefined();
    expect(published("schema").find((row) => row.flag === "--expect-hash")?.description).toBe(
      "Applies only to rename-field, rename-type, remap-status, which rewrite existing items.",
    );
  });

  it("guards a schema field rename: a stale hash refuses before any item is rewritten", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, noExtensions: true });
      await client.schemaAddField("severity_level", { type: "string", commands: ["create", "update"] });
      const id = createTestItemId(context, { title: "Carries a renamed field" });
      expect(context.runCli(["update", id, "--severity-level", "high", "--json"]).code).toBe(0);
      const before = context.runCli(["get", id, "--json"], { expectJson: true }).json as { item_hash: string; item: Record<string, unknown> };
      const stale = "0".repeat(64);
      const refused = context.runCli(["schema", "rename-field", "severity_level", "--to", "impact_level", "--expect-hash", `${id}=${stale}`, "--json"]);
      expect(refused.code).not.toBe(0);
      expect(refused.stdout + refused.stderr).toContain("item_revision_conflict");
      const unchanged = context.runCli(["get", id, "--json"], { expectJson: true }).json as { item_hash: string };
      expect(unchanged.item_hash).toBe(before.item_hash);
      const applied = context.runCli(["schema", "rename-field", "severity_level", "--to", "impact_level", "--expect-hash", `${id}=${before.item_hash}`, "--json"]);
      expect(applied.code).toBe(0);
      const after = context.runCli(["get", id, "--json"], { expectJson: true }).json as { item: Record<string, unknown> };
      expect(after.item.impact_level).toBe("high");
    });
  }, 60_000);
});
