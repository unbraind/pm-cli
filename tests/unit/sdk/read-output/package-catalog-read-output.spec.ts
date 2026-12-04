import { describe, expect, it } from "vitest";
import { setActiveCommandContext } from "../../../../src/core/extensions/index.js";
import { formatOutput } from "../../../../src/core/output/output.js";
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
    for (const command of ["package catalog", "packages  catalog", "Extension Catalog", "extension-catalog", "package-catalog", "package_catalog", "Extension_Catalog"]) {
      expect(resolveReadRowContract(command, catalogResult())?.row_keys, command).toEqual(["details.packages"]);
      expect(resolveReadRowContract(command, { ...catalogResult(), action: "explore" }), command).toBeUndefined();
    }
  });

  it("reports field projection unsupported on the CLI root flag form, which registers no --fields (Codex review round 12)", () => {
    // The CLI prints inside the invocation it runs (Codex review round 28 of PR #1815).
    const asCli = <T>(command: string, commandOptions: Record<string, unknown>, print: () => T): T => {
      setActiveCommandContext({ command, args: [], options: commandOptions, pm_root: "/nonexistent-pm-root" });
      try {
        return print();
      } finally {
        setActiveCommandContext(null);
      }
    };
    const contractFields = (command: string, commandOptions: Record<string, unknown>) =>
      asCli(command, commandOptions, () => (JSON.parse(formatOutput(catalogResult(), { command, commandOptions, outputRowContract: true, json: true })) as { row_contract?: { fields?: string } })
        .row_contract?.fields);
    for (const root of ["package", "packages", "extension"]) expect(contractFields(root, { catalog: true }), root).toBe("unsupported");
    // An SDK caller printing its own root read, outside a CLI invocation, keeps the support its result declares.
    expect((JSON.parse(formatOutput(catalogResult(), { command: "package", commandOptions: { catalog: true }, outputRowContract: true, json: true })) as { row_contract: { fields: string } }).row_contract.fields).toBe("supported");
    // The receipt measures the delivered envelope, unsupported included (complete-envelope rule; Codex review round 13).
    const rendered = asCli("package", { catalog: true }, () => formatOutput(catalogResult(), { command: "package", commandOptions: { catalog: true }, outputRowContract: true, outputBudget: "100000", json: true }));
    const delivered = JSON.parse(rendered) as { read_output: { estimated_tokens: number }; row_contract: { fields: string } };
    expect(delivered.row_contract.fields).toBe("unsupported");
    expect(delivered.read_output.estimated_tokens).toBe(Math.ceil(Buffer.byteLength(rendered, "utf8") / 4));
    expect(contractFields("package catalog", {})).toBe("supported");
    // SDK callers of the root pass fields, so the SDK contract keeps it supported.
    const sdk = attachReadOutputContracts("package", { catalog: true, outputRowContract: true }, catalogResult()) as { row_contract?: { fields?: string } };
    expect(sdk.row_contract?.fields).toBe("supported");
    // A result that already carries the catalog contract, printed without a command, passes through unchanged.
    const carried = { ...catalogResult(), row_contract: { command: "package-catalog", row_keys: ["details.packages"], fields: "supported" } };
    expect((JSON.parse(formatOutput(carried, { json: true, outputRowContract: true })) as { row_contract?: { fields?: string } }).row_contract?.fields).toBe("supported");
    // A non-catalog result printed under a root keeps whatever contract it has.
    expect(JSON.parse(formatOutput({ ok: true, action: "explore", details: {} }, { command: "package", outputRowContract: true, json: true })).row_contract).toBeUndefined();
  });

  it("resolves the bare lifecycle roots in the public row helper for catalog results only (Codex review round 15)", () => {
    for (const root of ["package", "packages", "extension"]) {
      expect(resolveReadRowContract(root, catalogResult())?.row_keys, root).toEqual(["details.packages"]);
      expect(resolveReadRowContract(root, { ...catalogResult(), action: "explore" }), root).toBeUndefined();
    }
  });

  it("leaves a package read that is not the catalog on its own contract", () => {
    // A package manage result on its own admitted read surface, with the row contract requested: the catalog
    // declaration must not attach to it (Codex review round 20).
    const manage = { ...catalogResult(), action: "manage" };
    for (const command of ["package manage", "package"]) {
      const result = attachReadOutputContracts(command, { outputRowContract: true, outputBudget: "unbounded" }, manage) as Record<string, unknown>;
      expect((result.row_contract as { command?: string } | undefined)?.command, command).not.toBe("package-catalog");
      expect((result.details as { packages: unknown[] }).packages, command).toHaveLength(3);
    }
  });
});
