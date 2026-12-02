import { describe, expect, it } from "vitest";
import { currentInvocationLegacyActionPath, recordInvocationLegacyAction } from "../../../../src/cli/runtime/invocation-rewrites.js";
import { normalizeBootstrapInvocation } from "../../../../src/sdk/cli-bootstrap.js";

// pm-oehf5s: the typed extension verb a legacy action rewrite replaced, recovered from the exact
// rewritten token array (Codex review rounds 14-15 of PR #1813).
describe("recordInvocationLegacyAction", () => {
  const typedPath = (argv: string[]): string | undefined => {
    recordInvocationLegacyAction(normalizeBootstrapInvocation(argv).trace);
    return currentInvocationLegacyActionPath();
  };

  it("recovers the typed verb even when an earlier token contains spaces", () => {
    expect(typedPath(["extension", "manage", "--offline"])).toBe("extension manage");
    expect(typedPath(["--pm-path", "my tracker", "extension", "manage", "--offline"])).toBe("extension manage");
    expect(typedPath(["--pm-path", "extension manage", "extension", "install", "pkg", "--offline"])).toBe("extension install");
  });

  it("records nothing for an invocation bootstrap does not rewrite, replacing the previous record", () => {
    expect(typedPath(["extension", "manage", "--offline"])).toBe("extension manage");
    expect(typedPath(["extension", "--manage", "--offline"])).toBeUndefined();
    expect(typedPath(["extension", "manage", "--fields", "name"])).toBeUndefined();
  });
});
