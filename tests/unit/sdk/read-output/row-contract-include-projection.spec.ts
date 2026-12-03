/**
 * pm-obaoqg: after an `--output-include` root selection, the row contract
 * declares only the collections the delivered envelope still carries.
 */
import { describe, expect, it } from "vitest";
import { applyReadOutputDimensions } from "../../../../src/sdk/read-output-contracts.js";
import { attachReadOutputContracts } from "../../../../src/sdk/context-intent-contracts.js";
import { PM_READ_ROW_JQ_SELECTOR } from "../../../../src/sdk/output-projection.js";
import { reconcileReadRowContract } from "../../../../src/sdk/read-output-rows.js";

function listEnvelope(): Record<string, unknown> {
  return {
    items: [{ id: "pm-a", title: "A" }, { id: "pm-b", title: "B" }],
    count: 2,
    total: 2,
    has_more: false,
    projection: { mode: "compact" },
  };
}

describe("row contract after an include projection (pm-obaoqg)", () => {
  it("declares row_kind none, empty row_keys and no selector when the projection drops every collection", () => {
    const projected = attachReadOutputContracts("list", { outputInclude: "count", outputRowContract: true, outputBudget: "unbounded" }, listEnvelope()) as Record<string, unknown>;
    expect(projected).not.toHaveProperty("items");
    expect(projected.row_contract).toEqual({
      command: "list",
      row_kind: "none",
      row_keys: [],
      fields: "supported",
      toon_encoding: "tabular_when_uniform",
    });
    // The budget receipt measures the reconciled contract it delivers.
    const rendered = JSON.stringify(projected);
    expect(rendered).not.toContain("jq_selector");
  });

  it("keeps the collections a root selection retains, and a row selection never drops the contract", () => {
    const context = {
      sections_included: ["hierarchy"],
      summary: { open: 2 },
      high_level: [{ id: "pm-m" }],
      low_level: [{ id: "pm-a" }],
    };
    const partial = attachReadOutputContracts("context", { outputInclude: "summary,low_level", outputRowContract: true, outputBudget: "unbounded" }, context) as Record<string, unknown>;
    expect(partial.row_contract).toMatchObject({ row_kind: "collection", row_keys: ["low_level"], jq_selector: PM_READ_ROW_JQ_SELECTOR });
    const rows = attachReadOutputContracts("list", { outputInclude: "items.id", outputRowContract: true, outputBudget: "unbounded" }, listEnvelope()) as Record<string, unknown>;
    expect(rows.row_contract).toMatchObject({ row_kind: "collection", row_keys: ["items"] });
    expect(rows.items).toEqual([{ id: "pm-a" }, { id: "pm-b" }]);
  });

  it("drops a nested package collection with its parent", () => {
    const catalog = { ok: true, action: "catalog", scope: "project", warnings: [], details: { total: 1, packages: [{ alias: "audit" }] } };
    const projected = attachReadOutputContracts("package catalog", { outputInclude: "scope", outputRowContract: true, outputBudget: "unbounded" }, catalog) as Record<string, unknown>;
    expect(projected.row_contract).toMatchObject({ command: "package-catalog", row_kind: "none", row_keys: [] });
    const kept = attachReadOutputContracts("package catalog", { outputInclude: "details", outputRowContract: true, outputBudget: "unbounded" }, catalog) as Record<string, unknown>;
    expect(kept.row_contract).toMatchObject({ row_kind: "collection", row_keys: ["details.packages"] });
  });

  it("reconciles continuation rows, keeps key order and leaves a faithful contract untouched", () => {
    const contract = {
      command: "validate",
      row_kind: "collection",
      row_keys: ["checks", "warnings"],
      continuation_row_keys: ["checks", "checks.0.details.rows"],
      fields: "unsupported",
      jq_selector: PM_READ_ROW_JQ_SELECTOR,
      toon_encoding: "tabular_when_uniform",
    };
    const faithful = { checks: [{ details: { rows: [] } }], warnings: [], row_contract: contract };
    expect(reconcileReadRowContract(faithful)).toBe(faithful);
    const reconciled = reconcileReadRowContract({ checks: [{ details: {} }], row_contract: contract });
    expect(reconciled.row_contract).toEqual({
      command: "validate",
      row_kind: "collection",
      row_keys: ["checks"],
      continuation_row_keys: ["checks"],
      fields: "unsupported",
      jq_selector: PM_READ_ROW_JQ_SELECTOR,
      toon_encoding: "tabular_when_uniform",
    });
    expect(Object.keys(reconciled.row_contract as object)).toEqual(Object.keys(contract));
    const emptied = reconcileReadRowContract({ count: 0, row_contract: contract }).row_contract as Record<string, unknown>;
    expect(emptied).toEqual({ command: "validate", row_kind: "none", row_keys: [], fields: "unsupported", toon_encoding: "tabular_when_uniform" });
    // Envelopes without a usable contract pass through.
    for (const envelope of [{ items: [] }, { row_contract: "x" }, { row_contract: { row_keys: "items" } }]) {
      expect(reconcileReadRowContract(envelope)).toBe(envelope);
    }
    // A non-string row key is never a collection.
    expect((reconcileReadRowContract({ items: [], row_contract: { row_kind: "collection", row_keys: ["items", 7] } }).row_contract as { row_keys: unknown[] }).row_keys).toEqual(["items"]);
  });

  it("applies the reconciliation inside the shared dimension pass", () => {
    const envelope = { ...listEnvelope(), row_contract: { command: "list", row_kind: "collection", row_keys: ["items"], fields: "supported", jq_selector: PM_READ_ROW_JQ_SELECTOR, toon_encoding: "tabular_when_uniform" } };
    const projected = applyReadOutputDimensions("list", { outputInclude: ["total"], outputBudget: "unbounded" }, envelope) as Record<string, unknown>;
    expect(projected.row_contract).toMatchObject({ row_kind: "none", row_keys: [] });
    expect(projected).toHaveProperty("total", 2);
  });
});
