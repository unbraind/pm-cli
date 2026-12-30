import { describe, expect, it } from "vitest";
import { readCommandInvocation, readHandlerOptions } from "../../../../src/sdk/cli-contracts/command-invocation.js";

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
    // A group has no options of its own, its subcommand has.
    [["item", "mutate", "--from", "--dry-run"], ["item", ["mutate"], { "--from": ["--dry-run"] }]],
    [["--no-changed-fields", "item", "mutate", "--from", "x.jsonl"], ["item", ["mutate"], { "--no-changed-fields": [], "--from": ["x.jsonl"] }]],
    [["gc", "--dry-run=true"], ["gc", [], { "--dry-run": [] }]],
    [["gc", "--dry-run=false"], ["gc", [], { "--dry-run": ["false"] }]],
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

  it("names the options of a handler by the flags that give them", () => {
    const flags = (operation: string, options: Record<string, unknown>) => Object.fromEntries(readHandlerOptions(operation, options));
    expect(flags("comments", { text: "a", add: "b", limit: 5, stdin: undefined, file: null })).toEqual({ "--add": ["a", "b"], "--limit": ["5"] });
    // Only the key that every handler reads turns a switch on.
    expect(flags("package manage", { fix_managed_state: true, offline: true })).toEqual({ "--fix-managed-state": ["true"], "--offline": [] });
    expect(flags("gc", { dry_run: true })).toEqual({ "--dry-run": ["true"] });
    expect(flags("files", { add: ["a.md"], remove: [], addGlob: "*.md" })).toEqual({ "--add": ["a.md"], "--add-glob": ["*.md"] });
    // A handler takes only a literal true for a switch, so any other value stays visible.
    expect(flags("init", { mergeFence: false, defaults: "yes" })).toEqual({ "--no-merge-fence": [], "--defaults": ["yes"] });
  });

  it("passes on what the bootstrap refuses", () => {
    expect(() => readCommandInvocation(["comments", "t-1", "--id", "t-2"])).toThrow("either positionally or with --id");
  });
});
