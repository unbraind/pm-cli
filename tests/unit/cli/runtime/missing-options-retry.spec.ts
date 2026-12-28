import { describe, expect, it } from "vitest";
import type { ExtensionCommandHelpDescriptor, InvokedExtensionCommand } from "../../../../src/cli/extension-command-help.js";
import { repairMissingOptionsRecovery } from "../../../../src/cli/runtime/missing-options-retry.js";

const descriptor: ExtensionCommandHelpDescriptor = {
  command: "gloss add",
  action: "gloss-add",
  examples: [],
  failure_hints: [],
  arguments: [],
  flags: [
    { long: "--id", value_type: "string" },
    { long: "--input", value_type: "string" },
    { long: "--really" },
    { long: "--labels", short: "-l", value_type: "string", list: true },
    { long: "--names <value...>", list: true },
    { long: "--jsonl" },
  ],
};
const code = "missing_required_option";
const message = "Missing required options '--id', '--input' for extension command 'gloss add'.";
const invoked = (end: number): InvokedExtensionCommand => ({ descriptor, end });
const retry = (argv: string[], end: number, ...missing: string[]) => repairMissingOptionsRecovery(argv, message, code, { missing }, invoked(end))?.suggested_retry;

describe("retry of a refusal for missing required options (GH-1927)", () => {
  it("adds every missing option, with a placeholder only where it takes a value", () => {
    const recovery = { missing: ["--id", "--really", "--input"] };
    expect(repairMissingOptionsRecovery(["gloss", "add", "--json"], message, code, recovery, invoked(2))).toEqual({
      ...recovery,
      suggested_retry: 'pm gloss add --id "<value>" --really --input "<value>" --json',
    });
    expect(recovery).toEqual({ missing: ["--id", "--really", "--input"] });
  });

  it.each([
    ["a terminator", ["gloss", "add", "--json", "--", "tail", "--really"], 2, 'pm gloss add --id "<value>" --json -- tail --really'],
    ["a terminator that is the value of an option", ["gloss", "add", "--input", "--", "tail"], 2, 'pm gloss add --id "<value>" --input -- tail'],
    ["global options before the command", ["--author", "gloss", "gloss", "add"], 4, 'pm --author gloss gloss add --id "<value>"'],
    ["an option whose value is not there", ["gloss", "add", "--input"], 2, 'pm gloss add --id "<value>" --input'],
  ])("adds them directly after the command with %s", (_case, argv, end, expected) => {
    expect(retry(argv, end, "--id")).toBe(expected);
  });

  it.each([["--labels="], ["--labels", ""], ["--Labels="], ["--l="], ["-L="], ["-l="], ["-l,"], ["-xl", ","], ["--", "--labels="]])("offers none when the caller typed the missing option: %j", (...typed) => {
    expect(retry(["gloss", "add", ...typed], 2, "--labels")).toBeUndefined();
    // Another missing option does not bring it back.
    expect(retry(["gloss", "add", ...typed], 2, "--id", "--labels")).toBeUndefined();
  });

  it("offers none when an added option would read an operand as one more value", () => {
    for (const operand of ["dest", "-", "-5"]) {
      expect(retry(["gloss", "add", operand], 2, "--names")).toBeUndefined();
      expect(retry(["gloss", "add", operand], 2, "--id", "--names")).toBeUndefined();
    }
    // Another option or the terminator behind it ends the values.
    expect(retry(["gloss", "add", "dest"], 2, "--names", "--id")).toBe('pm gloss add --names "<value>" --id "<value>" dest');
    expect(retry(["gloss", "add", "--", "dest"], 2, "--names")).toBe('pm gloss add --names "<value>" -- dest');
    expect(retry(["gloss", "add"], 2, "--names")).toBe('pm gloss add --names "<value>"');
  });

  it("offers none with an option that pm takes for a misspelled global one", () => {
    expect(retry(["gloss", "add"], 2, "--jsonl")).toBeUndefined();
  });

  it.each([
    ["another refusal", message, "unknown_option", { missing: ["--id"] }],
    ["a refusal that already offers a retry", message, code, { missing: ["--id"], suggested_retry: "pm x" }],
    ["a refusal without a list of options", message, code, {}],
    ["an empty list", message, code, { missing: [] }],
    ["a list with an option the invoked command does not declare", message, code, { missing: ["--id", "--other"] }],
    ["a refusal of a command that the handler ran itself", "Command failed in extension handler (gloss): missing", code, { missing: ["--id"] }],
  ])("leaves %s as it is", (_case, text, refusalCode, recovery) => {
    expect(repairMissingOptionsRecovery(["gloss", "add"], text, refusalCode, recovery, invoked(2))).toBe(recovery);
  });

  it("has nothing to complete without recovery, or without an extension command", () => {
    expect(repairMissingOptionsRecovery(["gloss", "add"], message, code, undefined, invoked(2))).toBeUndefined();
    const recovery = { missing: ["--id"] };
    expect(repairMissingOptionsRecovery(["list"], message, code, recovery, undefined)).toBe(recovery);
  });
});
