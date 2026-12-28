import { describe, expect, it } from "vitest";
import { repairMissingOptionsRecovery } from "../../../../src/cli/runtime/missing-options-retry.js";

const arity = new Map([
  ["--id", true],
  ["--input", true],
  ["--really", false],
]);
const takesValue = (flag: string): boolean | undefined => arity.get(flag);
const code = "missing_required_option";
const message = "Missing required options '--id', '--input' for extension command 'gloss add'.";

describe("retry of a refusal for missing required options (GH-1927)", () => {
  it("appends every missing option, with a placeholder only where it takes a value", () => {
    const recovery = { missing: ["--id", "--really", "--input"] };
    expect(repairMissingOptionsRecovery(["gloss", "add", "--json", "--", "tail"], message, code, recovery, takesValue)).toEqual({
      ...recovery,
      suggested_retry: 'pm gloss add --json -- tail --id "<value>" --really --input "<value>"',
    });
    expect(recovery).toEqual({ missing: ["--id", "--really", "--input"] });
  });

  it.each([
    ["another refusal", message, "unknown_option", { missing: ["--id"] }],
    ["a refusal that already offers a retry", message, code, { missing: ["--id"], suggested_retry: "pm x" }],
    ["a refusal without a list of options", message, code, {}],
    ["an empty list", message, code, { missing: [] }],
    ["a list with an option the invoked command does not declare", message, code, { missing: ["--id", "--other"] }],
    ["a refusal of a command that the handler ran itself", "Command failed in extension handler (gloss): missing", code, { missing: ["--id"] }],
  ])("leaves %s as it is", (_case, text, refusalCode, recovery) => {
    expect(repairMissingOptionsRecovery(["gloss", "add"], text, refusalCode, recovery, takesValue)).toBe(recovery);
  });

  it("has nothing to complete without recovery", () => {
    expect(repairMissingOptionsRecovery(["gloss", "add"], message, code, undefined, takesValue)).toBeUndefined();
  });
});
