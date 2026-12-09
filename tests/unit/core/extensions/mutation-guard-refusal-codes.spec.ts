import path from "node:path";
import { describe, expect, it } from "vitest";
import { runBeforeMutationHooks } from "../../../../src/core/extensions/extension-hook-runtime.js";
import { createEmptyExtensionHookRegistry } from "../../../../src/core/extensions/extension-registries.js";
import type { BeforeMutationHook, BeforeMutationHookContext } from "../../../../src/core/extensions/extension-types.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { isExactItemLookup, runWithExactItemLookup } from "../../../../src/core/store/exact-item-lookup-scope.js";

const root = path.resolve("tracker");

function rollbackContext(): BeforeMutationHookContext {
  return {
    pm_root: root,
    operation: "close",
    before: null,
    after: null,
    changed_fields: [],
    actor: { author: "agent-batch", author_source: "asserted", principal: "agent-batch" } as BeforeMutationHookContext["actor"],
    dry_run: false,
    compensation: { transaction_id: "sync-42", step_id: "1-close-beta" },
    sdk: {} as BeforeMutationHookContext["sdk"],
  };
}

function registry(...guards: Array<[string, BeforeMutationHook]>) {
  const hooks = createEmptyExtensionHookRegistry();
  hooks.beforeMutation = guards.map(([name, run]) => ({ layer: "project", name, run }));
  return hooks;
}

describe("mutation guard refusal codes recorded by a rollback", () => {
  it("reads a refusal's code outside the rollback's exact scope, and records a code its getter cannot give as a failure", async () => {
    const pinnedWhenRead: boolean[] = [];
    const typed = (name: string, code: () => unknown): [string, BeforeMutationHook] => [name, () => {
      const refusal = new PmCliError("denied", 3, { code: "placeholder" });
      Object.defineProperty(refusal, "code", { get: code });
      throw refusal;
    }];
    const overrides = await runWithExactItemLookup(root, "#Beta", () => runBeforeMutationHooks(registry(
      typed("scoped", () => {
        pinnedWhenRead.push(isExactItemLookup(root, "#Beta"));
        return "release_freeze";
      }),
      typed("throwing", () => { throw new Error("code getter"); }),
      typed("numeric", () => 7),
      ["crashing", () => { throw new Error("crash"); }],
      ["denying", () => ({ allow: false, reason: "No" })],
    ), rollbackContext()));
    expect(pinnedWhenRead).toEqual([false]);
    expect(overrides).toEqual([
      { guard: "project:scoped", code: "release_freeze" },
      { guard: "project:throwing", code: "extension_mutation_guard_failed" },
      { guard: "project:numeric", code: "extension_mutation_guard_failed" },
      { guard: "project:crashing", code: "extension_mutation_guard_failed" },
      { guard: "project:denying", code: expect.any(String) },
    ]);
  });

  it("keeps each concurrent rollback's own code when two evaluations share one refusal", async () => {
    let reads = 0;
    const shared = new PmCliError("denied", 3, { code: "placeholder" });
    // A refusal whose code depends on the evaluation reading it, cached by the guard and thrown to every caller.
    Object.defineProperty(shared, "code", { get: () => `freeze_${++reads}` });
    const hooks = registry(["shared", () => { throw shared; }]);
    const results = await Promise.all([runBeforeMutationHooks(hooks, rollbackContext()), runBeforeMutationHooks(hooks, rollbackContext())]);
    expect(results.map(([override]) => override?.code).sort()).toEqual(["freeze_1", "freeze_2"]);
  });

  it("records a refusal whose prototype cannot be read as a guard failure, and refuses an ordinary write with it", async () => {
    const revoked = () => {
      const { proxy, revoke } = Proxy.revocable(new Error("denied"), {});
      revoke();
      throw proxy;
    };
    expect(await runBeforeMutationHooks(registry(["revoked", revoked]), rollbackContext())).toEqual([
      { guard: "project:revoked", code: "extension_mutation_guard_failed" },
    ]);
    const { compensation: _compensation, ...ordinary } = rollbackContext();
    await expect(runBeforeMutationHooks(registry(["revoked", revoked]), ordinary)).rejects.toMatchObject({ context: { code: "extension_mutation_guard_failed" } });
  });

  it("rethrows a typed denial unchanged outside a rollback, without reading its code", async () => {
    let reads = 0;
    const refusal = new PmCliError("denied", 3, { code: "placeholder" });
    Object.defineProperty(refusal, "code", { get: () => { reads += 1; return "release_freeze"; } });
    const { compensation: _compensation, ...ordinary } = rollbackContext();
    await expect(runBeforeMutationHooks(registry(["typed", () => { throw refusal; }]), ordinary)).rejects.toBe(refusal);
    expect(reads).toBe(0);
  });
});
