import { describe, expect, it } from "vitest";
import type { InvokedExtensionFlag } from "../../../../src/cli/extension-command-help.js";
import { repairMissingOptionsRecovery } from "../../../../src/cli/runtime/missing-options-retry.js";

const flags: InvokedExtensionFlag[] = [
  { arity: "required", spellings: ["--id"] },
  { arity: "required", spellings: ["--input"] },
  { arity: "none", spellings: ["--really"] },
  { arity: "required", spellings: ["--labels", "-l"] },
  { arity: "optional", spellings: ["--shade"] },
];
const lookup = (spelling: string): InvokedExtensionFlag | undefined => flags.find((flag) => flag.spellings.includes(spelling));
const code = "missing_required_option";
const message = "Missing required options '--id', '--input' for extension command 'gloss add'.";
const retry = (argv: string[], ...missing: string[]) => repairMissingOptionsRecovery(argv, message, code, { missing }, lookup)?.suggested_retry;

describe("retry of a refusal for missing required options (GH-1927)", () => {
  it("adds every missing option, with a placeholder only where it takes a value", () => {
    const recovery = { missing: ["--id", "--really", "--input"] };
    expect(repairMissingOptionsRecovery(["gloss", "add", "--json"], message, code, recovery, lookup)).toEqual({
      ...recovery,
      suggested_retry: 'pm gloss add --json --id "<value>" --really --input "<value>"',
    });
    expect(recovery).toEqual({ missing: ["--id", "--really", "--input"] });
  });

  it.each([
    ["before the terminator", ["gloss", "add", "--json", "--", "tail", "--really"], 'pm gloss add --json --id "<value>" -- tail --really'],
    ["after a terminator that is the value of an option", ["gloss", "add", "--input", "--", "tail"], 'pm gloss add --input -- tail --id "<value>"'],
    ["after a terminator that is the value of a global option", ["--pm-path", "--", "gloss", "add"], 'pm --pm-path -- gloss add --id "<value>"'],
    ["before a terminator behind an option that needs no value", ["gloss", "add", "--shade", "--", "tail"], 'pm gloss add --shade --id "<value>" -- tail'],
    ["before a terminator behind a global option without its value", ["gloss", "add", "--author", "--", "tail"], 'pm gloss add --author --id "<value>" -- tail'],
    ["after an option whose value is not there", ["gloss", "add", "--input"], 'pm gloss add --input --id "<value>"'],
  ])("adds them %s", (_place, argv, expected) => {
    expect(retry(argv, "--id")).toBe(expected);
  });

  it.each([
    [["gloss", "add", "--labels="], []],
    [["gloss", "add", "-l="], []],
    [["gloss", "add", "--labels", ""], []],
    [["gloss", "add", "-l", " , ", "--labels", ",", "--input", "x"], ["--input", "x"]],
    [["gloss", "add", "--input", "", "--labels="], ["--input", '""']],
    [["gloss", "add", "--labels=", "--", "--labels="], ["--labels", '"<value>"', "--", "--labels="]],
  ])("replaces an empty entry of a missing list: %j", (argv, rest) => {
    const words = ["pm", "gloss", "add", ...rest];
    expect(retry(argv, "--labels")).toBe((rest.includes("--") ? words : [...words, "--labels", '"<value>"']).join(" "));
  });

  it.each([
    ["another refusal", message, "unknown_option", { missing: ["--id"] }],
    ["a refusal that already offers a retry", message, code, { missing: ["--id"], suggested_retry: "pm x" }],
    ["a refusal without a list of options", message, code, {}],
    ["an empty list", message, code, { missing: [] }],
    ["a list with an option the invoked command does not declare", message, code, { missing: ["--id", "--other"] }],
    ["a refusal of a command that the handler ran itself", "Command failed in extension handler (gloss): missing", code, { missing: ["--id"] }],
  ])("leaves %s as it is", (_case, text, refusalCode, recovery) => {
    expect(repairMissingOptionsRecovery(["gloss", "add"], text, refusalCode, recovery, lookup)).toBe(recovery);
  });

  it("has nothing to complete without recovery", () => {
    expect(repairMissingOptionsRecovery(["gloss", "add"], message, code, undefined, lookup)).toBeUndefined();
  });
});
