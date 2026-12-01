/**
 * pm-9ke7h9 (Codex review round 1): recovery reads an invocation with the
 * addressed leaf's own flag contract, past host options placed before it.
 */
import { describe, expect, it } from "vitest";
import { resolveInvocationCommandPath } from "../../../../src/cli/runtime/invocation-command-path.js";

describe("resolveInvocationCommandPath", () => {
  it.each([
    [["item", "files", "discover", "pm-a1", "--apply"], "item files discover"],
    [["files", "--json", "discover", "pm-a1", "--apply"], "files discover"],
    [["--pm-path", "/srv/t", "files", "lookup", "README.md"], "files lookup"],
    [["item", "comments", "pm-a1", "--add", "x"], "item comments"],
    // An operand after an option is never read as a subcommand.
    [["files", "pm-a1", "--add", "discover"], "files"],
    [["list", "--limit", "3"], "list"],
  ])("resolves %j to %s", (argv, expected) => {
    expect(resolveInvocationCommandPath(argv)).toBe(expected);
  });

  it("reports no path when the argv names no command", () => {
    expect(resolveInvocationCommandPath(["--json"])).toBeUndefined();
  });
});
