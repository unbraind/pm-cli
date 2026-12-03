/**
 * pm-bmov36: read-output admission classifies a lifecycle call by the action
 * its handler dispatches, so the shared precedence must match `resolveAction`.
 */
import { describe, expect, it } from "vitest";
import {
  EXTENSION_ACTION_FLAG_SELECTORS,
  resolveDispatchedLifecycleAction,
  resolveImplicitLifecycleAction,
  selectedLifecycleActions,
} from "../../../../src/sdk/extension/lifecycle-action.js";
import { _testOnly } from "../../../../src/sdk/extension.js";

describe("lifecycle action precedence (pm-bmov36)", () => {
  it("selects each action flag's action, de-duplicating aliases and ignoring non-true values", () => {
    expect(selectedLifecycleActions({ manage: true })).toEqual(["manage"]);
    expect(selectedLifecycleActions({ init: true, scaffold: true })).toEqual(["init"]);
    expect(selectedLifecycleActions({ adoptAll: true })).toEqual(["adopt-all"]);
    expect(selectedLifecycleActions({ manage: "true", catalog: false, offline: true })).toEqual([]);
  });

  it("maps positional shorthand and refuses inherited object keys", () => {
    expect(resolveImplicitLifecycleAction("manage")).toBe("manage");
    expect(resolveImplicitLifecycleAction("list")).toBe("explore");
    expect(resolveImplicitLifecycleAction("")).toBe("explore");
    for (const token of ["install", "constructor", "toString", "__proto__"]) expect(resolveImplicitLifecycleAction(token), token).toBeNull();
  });

  it("resolves the dispatched action, or nothing where dispatch would refuse", () => {
    expect(resolveDispatchedLifecycleAction(undefined, {})).toBe("explore");
    expect(resolveDispatchedLifecycleAction(" Manage ", {})).toBe("manage");
    expect(resolveDispatchedLifecycleAction("pm-glossary", { manage: true })).toBe("manage");
    expect(resolveDispatchedLifecycleAction(undefined, { manage: true, install: true })).toBeUndefined();
    expect(resolveDispatchedLifecycleAction("mange", {})).toBeUndefined();
  });

  it("agrees with the lifecycle dispatcher for every flag and shorthand", () => {
    const { resolveAction } = _testOnly;
    for (const [flag] of EXTENSION_ACTION_FLAG_SELECTORS) {
      expect(resolveDispatchedLifecycleAction(undefined, { [flag]: true }), flag).toBe(resolveAction(undefined, { [flag]: true }));
    }
    for (const target of ["doctor", "reload", "catalog", "init", "scaffold", "explore", "manage", "migrate", "list"]) {
      expect(resolveDispatchedLifecycleAction(target, {}), target).toBe(resolveAction(target, {}));
    }
    expect(() => resolveAction(undefined, { manage: true, install: true })).toThrow("mutually exclusive");
    expect(() => resolveAction("constructor", {})).toThrow();
  });
});
