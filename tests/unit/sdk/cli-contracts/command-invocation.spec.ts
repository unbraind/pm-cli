import { describe, expect, it } from "vitest";
import { readCommandInvocation } from "../../../../src/sdk/cli-contracts/command-invocation.js";

/** The invocation with its options as plain entries. */
function read(...argv: string[]): unknown {
  const invocation = readCommandInvocation(argv);
  return invocation && [invocation.operation, invocation.operands, Object.fromEntries(invocation.options)];
}

describe("reading a command line by the declarations of its command (pm-1o4d8t)", () => {
  it.each<[string[], unknown]>([
    [["config", "set", "id-prefix", "q"], ["config", ["set", "id-prefix", "q"], {}]],
    [["workspace", "config", "--policy", "strict", "set", "x"], ["config", ["set", "x"], { "--policy": ["strict"] }]],
    [["pm", "item", "comments", "t-1", "--limit", "5", "text"], ["comments", ["t-1", "text"], { "--limit": ["5"] }]],
    // An alias counts as its flag, and each value of a repeated option is kept.
    [["files", "t-1", "--add", "a.md", "--add=b.md"], ["files", ["t-1"], { "--add": ["a.md", "b.md"] }]],
    [["comments", "t-1", "--text", "x"], ["comments", ["t-1"], { "--add": ["x"] }]],
    // The value of a required option is a value, whatever it looks like.
    [["--pmPath", "--", "create", "Task", "x"], ["create", ["Task", "x"], { "--pm-path": ["--"] }]],
    [["update", "t-1", "--title", "--output"], ["update", ["t-1"], { "--title": ["--output"] }]],
    // An optional value is one only when it is no option.
    [["close", "t-1", "done", "--validate-close", "--force"], ["close", ["t-1", "done"], { "--validate-close": [], "--force": [] }]],
    [["close", "t-1", "done", "--validate-close", "warn"], ["close", ["t-1", "done"], { "--validate-close": ["warn"] }]],
    [["close", "t-1", "done", "--validate-close"], ["close", ["t-1", "done"], { "--validate-close": [] }]],
    // Behind the terminator everything is an operand, and a lone dash always is one.
    [["comments", "t-1", "--", "--add"], ["comments", ["t-1", "--add"], {}]],
    [["--quiet", "--", "workspace", "config", "set", "--policy"], ["config", ["set", "--policy"], { "--quiet": [] }]],
    [["notes", "t-1", "-"], ["notes", ["t-1", "-"], {}]],
    // Nothing says that an undeclared option takes a value.
    [["files", "t-1", "--from-a-newer-pm", "x"], ["files", ["t-1", "x"], { "--from-a-newer-pm": [] }]],
    [["my-command", "--flag", "x"], ["my-command", ["x"], { "--flag": [] }]],
    [["create", "Task", "x", "--help"], ["help", ["create", "Task", "x"], { "--help": [] }]],
    [["create", "-h"], ["help", ["create"], { "-h": [] }]],
    [["--json"], undefined],
    [[], undefined],
  ])("reads %j", (argv, expected) => {
    expect(read(...argv)).toEqual(expected);
  });

  it("passes on what the bootstrap refuses", () => {
    expect(() => readCommandInvocation(["comments", "t-1", "--id", "t-2"])).toThrow("either positionally or with --id");
  });
});
