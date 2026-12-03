/**
 * pm-yjjo4l (lifecycle slice), pm-bmov36: the extension and package handlers
 * read only their options and the target, so every flat parameter a lifecycle
 * alias's strict contract publishes is hoisted into those options. Before, a
 * flat fixManagedState was accepted and ignored, and read-output admission
 * could not see it beside outputLimit.
 */
import { describe, expect, it } from "vitest";
import { SDK_ACTION_ALIASES } from "../../../../src/sdk/runtime-action-aliases.js";
import { PM_TOOL_ACTION_PARAMETER_CONTRACTS, pmToolActionNestedOptionKeys } from "../../../../src/sdk/cli-contracts/tool-schema.js";
import { EXTENSION_ACTION_FLAG_SELECTORS } from "../../../../src/sdk/extension/lifecycle-action.js";
import { lifecycleAliasOptions } from "../../../../src/sdk/runtime-input.js";
import { canonicalLifecycleAliasOptions, LIFECYCLE_UNALIASED_VERB_KEYS, lifecycleAliasPublishedKeys } from "../../../../src/sdk/cli-contracts/lifecycle-alias-contracts.js";
import { runAction } from "../../../../src/sdk/runtime.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const contracts = PM_TOOL_ACTION_PARAMETER_CONTRACTS as Readonly<Record<string, { required?: readonly string[]; optional?: readonly string[] } | undefined>>;
const lifecycleAliases = Object.entries(SDK_ACTION_ALIASES).filter(([alias, definition]) => ["extension", "package"].includes(definition.action) && contracts[alias] !== undefined);

describe("lifecycle alias flat options (pm-yjjo4l)", () => {
  it("reads every lifecycle alias's published keys from the contracts the tool schema publishes", () => {
    for (const [alias, { action }] of Object.entries(SDK_ACTION_ALIASES).filter(([, entry]) => entry.action === "extension" || entry.action === "package")) {
      const contract = PM_TOOL_ACTION_PARAMETER_CONTRACTS[alias as keyof typeof PM_TOOL_ACTION_PARAMETER_CONTRACTS];
      const published = [...(contract.required ?? []), ...(contract.optional ?? [])].filter((key) => key !== "target");
      expect(lifecycleAliasPublishedKeys(alias), `${alias} (${action})`).toEqual(published);
    }
    // Any other action publishes no lifecycle keys, so its nested options keep their spelling.
    const nested = { fix_managed_state: true };
    expect(lifecycleAliasPublishedKeys("list")).toEqual([]);
    expect(canonicalLifecycleAliasOptions("list", nested)).toBe(nested);
  });

  it("hoists every published parameter of every lifecycle alias except the target operand", () => {
    expect(lifecycleAliases.map(([alias]) => alias)).toEqual(expect.arrayContaining(["extension-manage", "extension-doctor", "package-manage", "package-describe"]));
    for (const [alias, definition] of lifecycleAliases) {
      const published = [...(contracts[alias]!.required ?? []), ...(contracts[alias]!.optional ?? [])].filter((key) => key !== "target");
      const args = Object.fromEntries([...published, "target"].map((key) => [key, `flat-${key}`]));
      expect(lifecycleAliasOptions(alias, definition.action, args, {}), alias).toEqual(Object.fromEntries(published.map((key) => [key, `flat-${key}`])));
    }
  });

  it("lets a nested option win in either spelling, renaming snake_case to the key the handler reads", () => {
    // offline is not published for doctor, so it is left to the generic hoisting rules.
    const args = { fixManagedState: true, detail: true, offline: true };
    expect(lifecycleAliasOptions("extension-doctor", "extension", args, { fixManagedState: false })).toEqual({ detail: true, fixManagedState: false });
    // A nested gh supplies the GitHub source the handler reads as github, so the flat github is not hoisted beside it.
    expect(lifecycleAliasOptions("package-install", "package", { github: "flat/example", dryRun: true }, { gh: "nested/example" })).toEqual({ gh: "nested/example", dryRun: true });
    expect(lifecycleAliasOptions("package-install", "package", { github: "flat/example" }, {})).toEqual({ github: "flat/example" });
    // The handler discards a blank or non-string source, so it never displaces the flat one.
    expect(lifecycleAliasOptions("package-install", "package", { github: "flat/example" }, { gh: " " })).toEqual({ gh: " ", github: "flat/example" });
    expect(lifecycleAliasOptions("package-install", "package", { github: "flat/example" }, { github: "", gh: 7 })).toEqual({ github: "flat/example", gh: 7 });
    expect(lifecycleAliasOptions("extension-doctor", "extension", args, { fix_managed_state: false })).toEqual({ detail: true, fix_managed_state: false, fixManagedState: false });
    // A nested key set to undefined leaves the flat value in place.
    expect(lifecycleAliasOptions("extension-doctor", "extension", { fixManagedState: true }, { fixManagedState: undefined })).toEqual({ fixManagedState: true });
    // An explicit camelCase key wins over its snake_case spelling.
    expect(lifecycleAliasOptions("extension-doctor", "extension", {}, { fixManagedState: true, fix_managed_state: false })).toEqual({ fixManagedState: true, fix_managed_state: false });
    // Other actions keep their nested options unchanged.
    const nested = { limit: 2, fix_managed_state: true };
    expect(lifecycleAliasOptions("list-open", "list", { limit: 1 }, nested)).toBe(nested);
    expect(lifecycleAliasOptions("extension-unknown", "extension", args, nested)).toBe(nested);
  });

  it("delivers a flat fixManagedState to the handler and lets admission refuse it beside output controls", async () => {
    await withTempPmPath(async (temp) => {
      const scope = { path: temp.pmPath, noExtensions: true };
      const doctor = (await runAction({ action: "extension-doctor", fixManagedState: true, offline: true, ...scope })) as { details: { managed_state_fix: { requested: boolean } } };
      expect(doctor.details.managed_state_fix.requested).toBe(true);
      const nestedWins = (await runAction({ action: "package-manage", fixManagedState: true, options: { fixManagedState: false }, offline: true, ...scope })) as { details: { managed_state_fix: { requested: boolean } } };
      expect(nestedWins.details.managed_state_fix.requested).toBe(false);
      await expect(runAction({ action: "extension-manage", fixManagedState: true, offline: true, outputLimit: 1, ...scope })).rejects.toMatchObject({
        context: { code: "read_output_mutation_conflict", details: { surface: "package-manage", mutation_options: ["fixManagedState"] } },
      });
      // A nested snake_case spelling reaches admission and the handler, over a flat false.
      await expect(runAction({ action: "package-manage", fixManagedState: false, options: { fix_managed_state: true }, offline: true, outputLimit: 1, ...scope })).rejects.toMatchObject({
        context: { code: "read_output_mutation_conflict" },
      });
      const snake = (await runAction({ action: "package-doctor", options: { fix_managed_state: true }, offline: true, ...scope })) as { details: { managed_state_fix: { requested: boolean } } };
      expect(snake.details.managed_state_fix.requested).toBe(true);
    });
  });

  it("declares the keys of every selector verb that has no alias contract, each published by the family root", () => {
    for (const root of ["extension", "package"]) {
      const rootKeys = pmToolActionNestedOptionKeys(root) ?? [];
      const unaliased = [...new Set(EXTENSION_ACTION_FLAG_SELECTORS.map(([, verb]) => verb))].filter((verb) => pmToolActionNestedOptionKeys(`${root}-${verb}`) === undefined);
      expect(unaliased.sort()).toEqual(Object.keys(LIFECYCLE_UNALIASED_VERB_KEYS).sort());
      for (const verb of unaliased) {
        expect(LIFECYCLE_UNALIASED_VERB_KEYS[verb]!.filter((key) => !rootKeys.includes(key))).toEqual([]);
      }
    }
  });
});
