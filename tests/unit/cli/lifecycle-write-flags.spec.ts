import { describe, expect, it } from "vitest";
import { CLI_LIFECYCLE_ROOTS, readCliLifecycleWriteFlag, readCliLifecycleWriteFlags } from "../../../src/cli/lifecycle-write-flags.js";

describe("CLI lifecycle write flags (PR #1815 review)", () => {
  it("reads each write flag in every spelling the lifecycle handlers accept, literal true only", () => {
    for (const spelling of ["fixManagedState", "fix_managed_state", "fix-managed-state"]) {
      expect(readCliLifecycleWriteFlag({ [spelling]: true }, "fixManagedState"), spelling).toBe(true);
      expect(readCliLifecycleWriteFlag({ [spelling]: "true" }, "fixManagedState"), spelling).toBe(false);
    }
    expect(readCliLifecycleWriteFlags({ install: true })).toEqual({ fixManagedState: false, install: true });
    expect(readCliLifecycleWriteFlags({})).toEqual({ fixManagedState: false, install: false });
    expect([...CLI_LIFECYCLE_ROOTS].sort()).toEqual(["extension", "package", "packages"]);
  });
});
