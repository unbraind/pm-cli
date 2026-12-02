import { describe, expect, it } from "vitest";
import { attachReadOutputContracts } from "../../../../src/sdk/context-intent-contracts.js";
import { resolveReadRowContract } from "../../../../src/sdk/output-projection.js";

/** A catalog result shaped like buildBundledPackageCatalog's, with a top-level warnings array. */
function catalogResult(): Record<string, unknown> {
  return {
    ok: true,
    action: "catalog",
    scope: "project",
    warnings: [],
    details: {
      total: 3,
      scope: "project",
      packages: [{ alias: "audit" }, { alias: "beads" }, { alias: "calendar" }],
    },
  };
}

describe("package catalog read output (pm-pe2llr)", () => {
  it.each([
    ["package catalog", {}],
    ["packages catalog", {}],
    ["extension catalog", {}],
    ["extension-catalog", {}],
    ["package", { catalog: true }],
  ])("bounds the catalog's packages for %s with output controls", (command, extra) => {
    const options = { ...extra, outputLimit: "1", outputBudget: "unbounded" };
    const bounded = attachReadOutputContracts(command, options, catalogResult()) as Record<string, unknown>;
    expect((bounded.details as { packages: unknown[]; total: number }).packages).toEqual([{ alias: "audit" }]);
    const disclosed = attachReadOutputContracts(command, { ...options, outputRowContract: true }, catalogResult()) as Record<string, unknown>;
    expect(disclosed.row_contract).toMatchObject({ command: "package-catalog", row_keys: ["details.packages"] });
    // The producer's total still counts the whole catalog beside the bounded page.
    expect((bounded.details as { total: number }).total).toBe(3);
    expect(bounded).toMatchObject({ has_more: true, truncated: true });
  });

  it("binds the catalog contract only to a result the catalog action produced (Codex review round 7)", () => {
    const explore = { ...catalogResult(), action: "explore" };
    // Both the flag form and the canonical action name, under which an SDK result may be finalized (round 8).
    for (const [command, options] of [["package", { target: "catalog" }], ["package-catalog", {}]] as const) {
      const result = attachReadOutputContracts(command, { ...options, outputRowContract: true }, explore) as Record<string, unknown>;
      expect((result.row_contract as { command?: string } | undefined)?.command).not.toBe("package-catalog");
    }
  });

  it("resolves every catalog spelling in the public row helper, bound only to a catalog result (Codex review round 9)", () => {
    for (const command of ["package catalog", "packages  catalog", "Extension Catalog", "extension-catalog", "package-catalog"]) {
      expect(resolveReadRowContract(command, catalogResult())?.row_keys, command).toEqual(["details.packages"]);
      expect(resolveReadRowContract(command, { ...catalogResult(), action: "explore" }), command).toBeUndefined();
    }
  });

  it("leaves a package read that is not the catalog on its own contract", () => {
    const result = attachReadOutputContracts("package", { outputLimit: "1", outputBudget: "unbounded" }, catalogResult()) as Record<string, unknown>;
    expect((result.details as { packages: unknown[] }).packages).toHaveLength(3);
    expect(result.row_contract).toBeUndefined();
  });
});
