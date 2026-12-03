/**
 * pm-bmov36: every spelling of the package manager read (the `package manage`
 * path, the `--manage` flag on any lifecycle root, the SDK `package-manage`
 * alias and a positional `manage` target) is one read surface, and its
 * declared row collection (`details.extensions`) is what read-output controls
 * bound.
 */
import { describe, expect, it } from "vitest";
import { formatOutput } from "../../../../src/core/output/output.js";
import { attachReadOutputContracts } from "../../../../src/sdk/context-intent-contracts.js";
import { resolveReadRowContract } from "../../../../src/sdk/output-projection.js";
import { resolveReadOutputSurface, validateReadOutputOptions } from "../../../../src/sdk/read-output-contracts.js";

/** A manage result shaped like the package manager's, with a top-level warnings array. */
function manageResult(): Record<string, unknown> {
  return {
    ok: true,
    action: "manage",
    scope: "project",
    warnings: ["one"],
    details: {
      total: 3,
      managed_total: 1,
      extensions: [{ name: "calendar" }, { name: "glossary" }, { name: "search-advanced" }],
      triage: { status: "ok" },
    },
  };
}

describe("package manage read output (pm-bmov36)", () => {
  it.each([
    ["package manage", {}],
    ["packages manage", {}],
    // --fields keeps the extension spelling from the legacy rewrite; the dashed SDK and MCP alias is the same read.
    ["extension manage", {}],
    ["extension-manage", {}],
    ["package-manage", {}],
    ["package", { manage: true }],
    // An action flag beats a positional catalog token, as dispatch decides.
    ["package", { target: "catalog", manage: true }],
    ["packages", { manage: true }],
    ["extension", { manage: true }],
    ["package", { target: "manage" }],
    ["package", { target: "pm-glossary", manage: true }],
  ])("classifies %s %j as the package-manage read surface", (command, options) => {
    expect(resolveReadOutputSurface(command, options)).toBe("package-manage");
    expect(() => validateReadOutputOptions(command, { ...options, outputLimit: "1" })).not.toThrow();
  });

  it("keeps catalog precedence and refuses calls dispatch would not run as a read", () => {
    // An explicit catalog selection wins, so a catalog flag beside another verb reaches the hybrid mutation guard.
    expect(resolveReadOutputSurface("package", { manage: false, catalog: true })).toBe("package-catalog");
    expect(() => validateReadOutputOptions("package", { catalog: true, manage: true, outputLimit: "1" })).toThrow(
      "cannot be combined with a package-catalog mutation",
    );
    expect(resolveReadOutputSurface("package", { target: "catalog" })).toBe("package-catalog");
    // The positional is read the way the handler reads it: trimmed and case-folded, and an action flag beside it wins.
    expect(resolveReadOutputSurface("package", { target: " Catalog " })).toBe("package-catalog");
    // options.action is not a selector the handler reads, so it classifies nothing.
    const notReads = [{}, { install: true }, { manage: true, install: true }, { target: "mange" }, { doctor: true }, { manage: "true" },
      { target: "CATALOG", install: true }, { target: "catalog", explore: true }, { action: "catalog" }];
    for (const options of notReads) {
      expect(resolveReadOutputSurface("package", options), JSON.stringify(options)).toBeUndefined();
      expect(() => validateReadOutputOptions("package", { ...options, outputLimit: "1" }), JSON.stringify(options)).toThrow("package is not a read surface");
    }
    // Adopting unmanaged packages writes managed state, so every manage spelling refuses shaping before dispatch.
    for (const [command, options] of [["package manage", {}], ["extension-manage", {}], ["package", { manage: true }]] as const) {
      let caught: unknown;
      try {
        validateReadOutputOptions(command, { ...options, fixManagedState: true, outputBudget: "1" });
      } catch (error) {
        caught = error;
      }
      expect(caught, command).toMatchObject({
        message: "Universal output controls (--output-budget) cannot be combined with a package-manage mutation; nothing was written.",
        context: {
          code: "read_output_mutation_conflict",
          details: { surface: "package-manage", mutation_options: ["fixManagedState"] },
          examples: ["pm package manage --fix-managed-state --project", "pm package manage --project --output-limit 5"],
        },
      });
    }
    expect(() => validateReadOutputOptions("package manage", { fixManagedState: false, outputLimit: "1" })).not.toThrow();
    // Ordinary aliases keep their canonical surfaces.
    expect(resolveReadOutputSurface("ctx")).toBe("context");
    expect(resolveReadOutputSurface("list-open")).toBe("list");
  });

  it.each([
    ["package manage", {}],
    ["package-manage", {}],
    ["package", { manage: true }],
    ["extension", { target: "manage" }],
  ])("bounds the installed extensions for %s %j and declares them as the row collection", (command, extra) => {
    const options = { ...extra, outputLimit: "1", outputBudget: "unbounded" };
    const bounded = attachReadOutputContracts(command, options, manageResult()) as Record<string, unknown>;
    expect((bounded.details as { extensions: unknown[] }).extensions).toEqual([{ name: "calendar" }]);
    // The producer's totals still count every installed extension beside the bounded page.
    expect((bounded.details as { total: number }).total).toBe(3);
    expect(bounded).toMatchObject({ has_more: true, truncated: true, warnings: ["one"] });
    const disclosed = attachReadOutputContracts(command, { ...options, outputRowContract: true }, manageResult()) as Record<string, unknown>;
    expect(disclosed.row_contract).toMatchObject({ command: "package-manage", row_kind: "collection", row_keys: ["details.extensions"], fields: "supported" });
  });

  it("binds the manage declaration only to a result the manage action produced", () => {
    for (const command of ["package manage", "packages  manage", "Package-Manage", "extension manage", "extension-manage", "package", "extension"]) {
      expect(resolveReadRowContract(command, manageResult())?.row_keys, command).toEqual(["details.extensions"]);
      expect(resolveReadRowContract(command, { ...manageResult(), action: "explore" }), command).toBeUndefined();
    }
    // A manage spelling never binds the catalog's rows, and the catalog spelling never binds manage's.
    expect(resolveReadRowContract("package manage", { ...manageResult(), action: "catalog" })).toBeUndefined();
    expect(resolveReadRowContract("package catalog", manageResult())).toBeUndefined();
  });

  it("reports field projection unsupported on the CLI root flag form, which registers no --fields", () => {
    const contractFields = (command: string, commandOptions: Record<string, unknown>) =>
      (JSON.parse(formatOutput(manageResult(), { command, commandOptions, outputRowContract: true, json: true })) as { row_contract?: { fields?: string } })
        .row_contract?.fields;
    for (const root of ["package", "packages", "extension"]) expect(contractFields(root, { manage: true }), root).toBe("unsupported");
    expect(contractFields("package manage", {})).toBe("supported");
    // pm extension manage --fields keeps its path, so it advertises the projection it accepts.
    expect(contractFields("extension manage", {})).toBe("supported");
    // A root result whose action is neither catalog nor manage gets no package contract.
    expect(JSON.parse(formatOutput({ ok: true, action: "doctor", details: {} }, { command: "package", outputRowContract: true, json: true })).row_contract).toBeUndefined();
  });
});
