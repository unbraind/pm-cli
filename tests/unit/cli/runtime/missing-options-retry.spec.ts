import { describe, expect, it, vi } from "vitest";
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
    { long: "--version" },
    { long: "--pager", value_type: "string" },
    { long: "--no-cache", visible: false },
  ],
};
const options = {
  // The parser holds the plain spelling of a declaration with its value name inline.
  own: (descriptor.flags as Array<{ long: string; short?: string; value_type?: string }>).map(({ long, short, value_type: type }) => ({ long: long.split(" ")[0], short, required: type !== undefined })),
  inherited: [{ short: "-V", long: "--version" }, { long: "--json" }, { long: "--no-pager" }],
};
const code = "missing_required_option";
const message = "Missing required options '--id', '--input' for extension command 'gloss add'.";
const invoked = (end: number): InvokedExtensionCommand => ({ descriptor, end, isAmbiguous: false });
const retry = (argv: string[], end: number, ...missing: string[]) => repairMissingOptionsRecovery(argv, message, code, { missing }, invoked(end), options)?.suggested_retry;

describe("retry of a refusal for missing required options (GH-1927)", () => {
  it("adds every missing option, with a placeholder only where it takes a value", () => {
    const recovery = { missing: ["--id", "--really", "--input"] };
    expect(repairMissingOptionsRecovery(["gloss", "add", "--json"], message, code, recovery, invoked(2), options)).toEqual({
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

  it.each([
    ["reads several values", "--names"],
    ["is hidden", "--no-cache"],
    ["has the name of one of a parent command", "--version"],
    ["is the opposite of one of a parent command", "--pager"],
    ["is taken for a misspelled global one", "--jsonl"],
  ])("offers none with an option that %s", (_case, spelling) => {
    expect(retry(["gloss", "add"], 2, spelling)).toBeUndefined();
    expect(retry(["gloss", "add"], 2, "--id", spelling)).toBeUndefined();
  });

  it.each([
    ["reads the option as a global one", ["workspace", "export"], "--format"],
    ["refuses the completed command", ["history", "export"], "--id"],
  ])("offers none, and keeps the refusal, where pm %s", (_case, argv, spelling) => {
    const recovery = { missing: [spelling] };
    const declared = { ...descriptor, command: argv.join(" "), flags: [{ long: spelling, value_type: "string" }] };
    expect(repairMissingOptionsRecovery(argv, message, code, recovery, { descriptor: declared, end: 2, isAmbiguous: false }, { own: [{ long: spelling, required: true }], inherited: [] })).toBe(recovery);
  });

  it.each([
    ["another refusal", message, "unknown_option", { missing: ["--id"] }],
    ["a refusal that already offers a retry", message, code, { missing: ["--id"], suggested_retry: "pm x" }],
    ["a refusal without a list of options", message, code, {}],
    ["an empty list", message, code, { missing: [] }],
    ["a list with an option the invoked command does not declare", message, code, { missing: ["--id", "--other"] }],
    ["a refusal of a command that the handler ran itself", "Command failed in extension handler (gloss): missing", code, { missing: ["--id"] }],
  ])("leaves %s as it is", (_case, text, refusalCode, recovery) => {
    expect(repairMissingOptionsRecovery(["gloss", "add"], text, refusalCode, recovery, invoked(2), options)).toBe(recovery);
  });

  it("gives the arguments alone where a shell line would change what the caller typed", () => {
    vi.stubEnv("PM_COMMAND_SHELL", "cmd");
    try {
      const recovery = { missing: ["--id"] };
      expect(repairMissingOptionsRecovery(["gloss", "add", "two\nlines"], message, code, recovery, invoked(2), options)).toEqual({
        ...recovery,
        suggested_retry_args: ["gloss", "add", "--id", "<value>", "two\nlines"],
      });
      expect(retry(["gloss", "add", "one"], 2, "--id")).toContain("--id");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ["is not there", { long: "--input", required: true }, false],
    ["is one with another short letter", { long: "--id", short: "-i", required: true }, false],
    ["is a switch", { long: "--id" }, false],
    ["can stand without its value", { long: "--id", optional: true }, true],
  ])("looks at the option the command registered: it %s", (_case, registered, isOffered) => {
    const repaired = repairMissingOptionsRecovery(["gloss", "add"], message, code, { missing: ["--id"] }, invoked(2), { ...options, own: [registered] });
    expect(repaired?.suggested_retry).toBe(isOffered ? 'pm gloss add --id "<value>"' : undefined);
  });

  it("offers none beside a placeholder the caller typed", () => {
    const recovery = { missing: ["--id"] };
    expect(repairMissingOptionsRecovery(["gloss", "add", "--input", "<value>"], message, code, recovery, invoked(2), options)).toBe(recovery);
  });

  it("offers none where a command below the found one may have run", () => {
    const recovery = { missing: ["--id"] };
    expect(repairMissingOptionsRecovery(["gloss", "add", "--", "more"], message, code, recovery, { ...invoked(2), isAmbiguous: true }, options)).toBe(recovery);
  });

  it("has nothing to complete without recovery, or without an extension command", () => {
    expect(repairMissingOptionsRecovery(["gloss", "add"], message, code, undefined, invoked(2), options)).toBeUndefined();
    const recovery = { missing: ["--id"] };
    expect(repairMissingOptionsRecovery(["list"], message, code, recovery, undefined, options)).toBe(recovery);
  });
});
