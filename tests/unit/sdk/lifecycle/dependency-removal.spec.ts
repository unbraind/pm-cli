import { describe, expect, it } from "vitest";
import { EXIT_CODE } from "../../../../src/core/shared/constants.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import {
  assertDependencyRemovalSelectorsMatch,
  describeRemovedDependencies,
  matchesDependencySelector,
  storedDependencyIdentityKey,
} from "../../../../src/sdk/lifecycle/dependency-removal.js";
import { scalarClearRemovesDependency } from "../../../../src/sdk/lifecycle/start-blockers.js";
import type { Dependency } from "../../../../src/types/index.js";

/** pm-4yxzvd: lossless dependency-row removal and the scalar clear's row scope. */
describe("dependency removal primitives", () => {
  const row: Dependency = { id: "pm-a", kind: "blocked_by", author: "Agent", source_kind: "cli:update:dep", created_at: "2026-01-01T00:00:00Z" };

  it("keys stored rows by target, kind, stated source, author and instant, keeping an unparseable timestamp verbatim", () => {
    const stated = { ...row, source_kind: "Import" };
    expect(storedDependencyIdentityKey(stated)).toBe(["local", "pm-a", "blocked_by", "import", "agent", "2026-01-01T00:00:00.000Z"].join("\u0000"));
    expect(storedDependencyIdentityKey({ id: " PM-A ", kind: "related" })).toBe(["local", "pm-a", "related", "", "", ""].join("\u0000"));
    expect(storedDependencyIdentityKey({ id: "pm-a", kind: "related", created_at: "not-a-date" }).endsWith("not-a-date")).toBe(true);
    // Which command wrote a row does not make it another one; the case of an address does.
    expect(storedDependencyIdentityKey(row)).toBe(storedDependencyIdentityKey({ ...row, source_kind: "cli:create:blocked_by" }));
    expect(storedDependencyIdentityKey({ id: "https://example.com/A", kind: "related" })).not.toBe(storedDependencyIdentityKey({ id: "https://example.com/a", kind: "related" }));
  });

  it("matches only the coordinates a selector names, including the kind-wide form", () => {
    expect(matchesDependencySelector(row, { kind: "blocked_by" })).toBe(true);
    expect(matchesDependencySelector(row, { id: "PM-A", author: "agent", source_kind: "CLI:UPDATE:DEP", created_at: "2026-01-01T00:00:00.000Z" })).toBe(true);
    expect(matchesDependencySelector(row, { id: "pm-b" })).toBe(false);
    expect(matchesDependencySelector(row, { kind: "related" })).toBe(false);
    // The case of an address tells two targets apart, that of an id does not.
    expect(matchesDependencySelector({ ...row, id: "https://example.com/A" }, { id: "https://example.com/a" })).toBe(false);
    expect(matchesDependencySelector({ ...row, id: "Case", source_kind: "global" }, { id: "case" })).toBe(true);
    // A row stored under an older spelling of the kind is found by the kind it stands for.
    expect(matchesDependencySelector({ ...row, kind: "depends_on" }, { kind: "blocked_by" })).toBe(true);
    expect(matchesDependencySelector(row, { id: "pm-a", author: "someone-else" })).toBe(false);
    expect(matchesDependencySelector(row, { id: "pm-a", source_kind: "cli:create:dep" })).toBe(false);
    expect(matchesDependencySelector({ ...row, created_at: undefined }, { id: "pm-a", created_at: "2026-01-01T00:00:00.000Z" })).toBe(false);
  });

  it("refuses unmatched selectors, naming a kind-wide selector's id as *", () => {
    expect(() => assertDependencyRemovalSelectorsMatch([row], [{ kind: "blocked_by" }], "pm-x")).not.toThrow();
    let refusal: unknown;
    try {
      assertDependencyRemovalSelectorsMatch([row], [{ kind: "related" }, { id: "pm-b" }], "pm-x");
    } catch (error: unknown) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(PmCliError);
    expect((refusal as PmCliError).exitCode).toBe(EXIT_CODE.NOT_FOUND);
    expect((refusal as PmCliError).message).toBe("Dependency removal did not match stored edges.");
    expect((refusal as PmCliError).context).toMatchObject({
      code: "dependency_remove_no_match",
      unmatched_selectors: [{ id: "*", kind: "related" }, { id: "pm-b" }],
    });
  });

  it("names removed rows once per stored row", () => {
    expect(describeRemovedDependencies([row, { ...row, id: "pm-b" }], [row])).toBe("pm-b/blocked_by");
  });

  it("scopes the scalar clear to rows naming its own target", () => {
    const derived = { id: "pm-a", kind: "blocked_by", source_kind: "cli:update:blocked_by" };
    expect(scalarClearRemovesDependency(derived, "a", "pm-")).toBe(true);
    expect(scalarClearRemovesDependency({ ...derived, source_kind: "CLI:CREATE:BLOCKED_BY" }, "a", "pm-")).toBe(true);
    expect(scalarClearRemovesDependency({ id: "pm-a", kind: "blocked_by" }, "a", "pm-")).toBe(false);
    expect(scalarClearRemovesDependency({ id: "a", kind: "blocked_by" }, " A ", "pm-")).toBe(true);
    expect(scalarClearRemovesDependency({ ...derived, kind: "related" }, "pm-a", "pm-")).toBe(false);
    expect(scalarClearRemovesDependency(derived, "pm-b", "pm-")).toBe(false);
    for (const scalar of [undefined, 7, "", "   "]) {
      expect(scalarClearRemovesDependency(derived, scalar, "pm-")).toBe(false);
    }
  });
});
