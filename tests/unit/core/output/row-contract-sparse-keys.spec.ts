/**
 * pm-obaoqg: sparse renderings (lean JSON and default TOON) keep the row
 * contract's declared path arrays when they are empty, so a read without rows
 * delivers the documented `row_keys: []` and an empty explicit continuation
 * set instead of an absent key.
 */
import { describe, expect, it } from "vitest";
import { formatBuiltInOutput } from "../../../../src/core/output/output.js";

function noRowsEnvelope(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    count: 0,
    row_contract: {
      command: "validate",
      row_kind: "none",
      row_keys: [],
      continuation_row_keys: [],
      fields: "unsupported",
      toon_encoding: "tabular_when_uniform",
      ...extra,
    },
  };
}

describe("row contract path keys in sparse output (pm-obaoqg)", () => {
  it("keeps empty row_keys and continuation_row_keys in lean JSON, in declared order", () => {
    const lean = JSON.parse(formatBuiltInOutput(noRowsEnvelope(), "json", true)) as { row_contract: Record<string, unknown> };
    expect(lean.row_contract).toEqual(noRowsEnvelope().row_contract);
    expect(Object.keys(lean.row_contract)).toEqual(Object.keys(noRowsEnvelope().row_contract as object));
    // A list envelope takes the lean list branch and keeps them too.
    const list = JSON.parse(formatBuiltInOutput({ items: [{ id: "pm-a" }], filters: {}, row_contract: { command: "list", row_kind: "collection", row_keys: ["items"], continuation_row_keys: [] } }, "json", true)) as Record<string, unknown>;
    expect(list).not.toHaveProperty("filters");
    expect(list.row_contract).toEqual({ command: "list", row_kind: "collection", row_keys: ["items"], continuation_row_keys: [] });
  });

  it("keeps empty row_keys in default TOON", () => {
    const toon = formatBuiltInOutput(noRowsEnvelope(), "toon");
    expect(toon).toContain("\n  row_keys: []\n");
    expect(toon).toContain("\n  continuation_row_keys: []\n");
    expect(toon.indexOf("row_kind")).toBeLessThan(toon.indexOf("row_keys: []"));
  });

  it("leaves envelopes without a contract, or with every path key kept, as the sparse policy renders them", () => {
    expect(JSON.parse(formatBuiltInOutput({ count: 0, warnings: [] }, "json", true))).toEqual({ count: 0 });
    expect(JSON.parse(formatBuiltInOutput({ count: 0, row_contract: "opaque" }, "json", true))).toEqual({ count: 0, row_contract: "opaque" });
    // A non-envelope value is not a read envelope; the sparse policy alone decides it.
    expect(JSON.parse(formatBuiltInOutput([{ row_contract: { row_keys: [] } }], "json", true))).toBeNull();
    expect(JSON.parse(formatBuiltInOutput({ warnings: [] }, "json", true))).toBeNull();
    // A degenerate contract the sparse policy drops whole stays dropped.
    expect(JSON.parse(formatBuiltInOutput({ count: 0, row_contract: { row_keys: [] } }, "json", true))).toEqual({ count: 0 });
    // Only the path arrays come back; another empty value the sparse policy dropped stays dropped.
    const extra = JSON.parse(formatBuiltInOutput(noRowsEnvelope({ notes: [] }), "json", true)) as { row_contract: Record<string, unknown> };
    expect(extra.row_contract).toEqual(noRowsEnvelope().row_contract);
    // An undeclared continuation set is not invented.
    const declaredOnly = JSON.parse(formatBuiltInOutput({ count: 0, row_contract: { command: "get", row_kind: "none", row_keys: [] } }, "json", true)) as { row_contract: Record<string, unknown> };
    expect(declaredOnly.row_contract).toEqual({ command: "get", row_kind: "none", row_keys: [] });
    const full = JSON.parse(formatBuiltInOutput({ items: [{ id: "pm-a" }], row_contract: { command: "list", row_keys: ["items"] } }, "json", true)) as Record<string, unknown>;
    expect(full.row_contract).toEqual({ command: "list", row_keys: ["items"] });
  });
});
