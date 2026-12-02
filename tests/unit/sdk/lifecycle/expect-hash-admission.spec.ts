import { describe, expect, it } from "vitest";
import { PM_EXPECT_HASH_ACTIONS, PM_TOOL_ACTIONS } from "../../../../src/sdk/cli-contracts/enum-contracts.js";
import { resolveCoreCommandInheritedFlagContracts } from "../../../../src/sdk/cli-contracts/flag-contracts.js";
import { isExpectHashAdmissibleAction } from "../../../../src/sdk/lifecycle/expect-hash-admission.js";
import { assertExpectHashAdmissible } from "../../../../src/sdk/lifecycle/item-revision.js";

/** Native writers that create new items or write only settings, caches or workspace state. */
const NATIVE_WRITERS_WITHOUT_EXISTING_ITEM_WRITES = [
  "create",
  "copy",
  "config",
  "gc",
  "profile",
  "schema",
  "init",
  "focus",
  "upgrade",
  "install",
  "package",
  "history-author-acknowledge",
];

describe("--expect-hash admission census (pm-oehf5s)", () => {
  it("admits exactly the native actions that can write an existing item", () => {
    const admitted = PM_TOOL_ACTIONS.filter((action) => isExpectHashAdmissibleAction(action));
    expect([...admitted].sort()).toEqual([...PM_EXPECT_HASH_ACTIONS].sort());
  });

  it.each(NATIVE_WRITERS_WITHOUT_EXISTING_ITEM_WRITES)("refuses the guard on %s with expect_hash_requires_mutation", (action) => {
    expect(PM_TOOL_ACTIONS).toContain(action);
    expect(() => assertExpectHashAdmissible(action)).toThrow(
      expect.objectContaining({ context: expect.objectContaining({ code: "expect_hash_requires_mutation" }) }),
    );
  });

  it("keeps extension and package-owned actions admitted, because only their handlers know whether they write", () => {
    expect(isExpectHashAdmissibleAction("changelog generate")).toBe(true);
    expect(() => assertExpectHashAdmissible("changelog generate")).not.toThrow();
  });

  it("stops publishing the guard where the runtime refuses it", () => {
    const published = (command: string) =>
      resolveCoreCommandInheritedFlagContracts(command, [], { expectHashAdmissible: isExpectHashAdmissibleAction(command) }).map((row) => row.flag);
    expect(published("create")).not.toContain("--expect-hash");
    expect(published("config")).not.toContain("--expect-hash");
    expect(published("update")).toContain("--expect-hash");
  });
});
