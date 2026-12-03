/**
 * pm-yjjo4l (lifecycle slice), pm-bmov36: the extension and package handlers
 * read only their options and the target, so every flat parameter a lifecycle
 * alias's strict contract publishes is hoisted into those options. Before, a
 * flat fixManagedState was accepted and ignored, and read-output admission
 * could not see it beside outputLimit.
 */
import { describe, expect, it } from "vitest";
import { SDK_ACTION_ALIASES } from "../../../../src/sdk/runtime-action-aliases.js";
import { PM_TOOL_ACTION_PARAMETER_CONTRACTS } from "../../../../src/sdk/cli-contracts/tool-schema.js";
import { lifecycleAliasFlatOptions } from "../../../../src/sdk/runtime-input.js";
import { runAction } from "../../../../src/sdk/runtime.js";
import { withTempPmPath } from "../../../helpers/withTempPmPath.js";

const contracts = PM_TOOL_ACTION_PARAMETER_CONTRACTS as Readonly<Record<string, { required?: readonly string[]; optional?: readonly string[] } | undefined>>;
const lifecycleAliases = Object.entries(SDK_ACTION_ALIASES).filter(([alias, definition]) => ["extension", "package"].includes(definition.action) && contracts[alias] !== undefined);

describe("lifecycle alias flat options (pm-yjjo4l)", () => {
  it("hoists every published parameter of every lifecycle alias except the target operand", () => {
    expect(lifecycleAliases.map(([alias]) => alias)).toEqual(expect.arrayContaining(["extension-manage", "extension-doctor", "package-manage", "package-describe"]));
    for (const [alias, definition] of lifecycleAliases) {
      const published = [...(contracts[alias]!.required ?? []), ...(contracts[alias]!.optional ?? [])].filter((key) => key !== "target");
      const args = Object.fromEntries([...published, "target"].map((key) => [key, `flat-${key}`]));
      expect(lifecycleAliasFlatOptions(alias, definition.action, args, {}), alias).toEqual(Object.fromEntries(published.map((key) => [key, `flat-${key}`])));
    }
  });

  it("lets a nested option in either spelling win, and picks nothing for other aliases", () => {
    // offline is not published for doctor, so it is left to the generic hoisting rules.
    const args = { fixManagedState: true, detail: true, offline: true };
    expect(lifecycleAliasFlatOptions("extension-doctor", "extension", args, { fixManagedState: false })).toEqual({ detail: true });
    expect(lifecycleAliasFlatOptions("extension-doctor", "extension", args, { fix_managed_state: false })).toEqual({ detail: true });
    expect(lifecycleAliasFlatOptions("list-open", "list", { limit: 1 }, {})).toEqual({});
    expect(lifecycleAliasFlatOptions("extension-unknown", "extension", args, {})).toEqual({});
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
    });
  });
});
