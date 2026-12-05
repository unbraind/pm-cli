import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  PM_READ_ROW_CONTRACTS,
  PM_READ_ROW_JQ_SELECTOR,
  resolveReadRowContract,
} from "../../src/sdk/output-projection.js";
import { attachReadOutputContracts } from "../../src/sdk/context-intent-contracts.js";
import { reconcileReadRowContract } from "../../src/sdk/read-output-rows.js";

/**
 * Run a row contract's published jq selector over its envelope and return one
 * line per selected row. jq ends a line as its platform does, so a Windows
 * build's carriage return is part of the line ending and not of the row.
 */
function selectRows(envelope: Record<string, unknown>, selector: string): string[] {
  return execFileSync("jq", ["-c", selector], {
    encoding: "utf8",
    input: JSON.stringify(envelope),
    windowsHide: true,
  })
    .split(/\r?\n/u)
    .filter(Boolean);
}

/** A synthetic read envelope carrying one array or map row under each declared key, plus the root's sentinel. */
function syntheticEnvelope(command: string, rowKeys: readonly string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [index, key] of rowKeys.entries()) {
    const segments = key.split(".");
    let owner = result;
    for (const segment of segments.slice(0, -1)) {
      owner[segment] ??= {};
      owner = owner[segment] as Record<string, unknown>;
    }
    owner[segments.at(-1)!] = index % 2 === 0 ? [{ key, ordinal: 1 }] : { [key]: { ordinal: 1 } };
  }
  const sentinelByCommand: Readonly<Record<string, string>> = {
    context: "sections_included",
    get: "item",
    list: "projection",
    next: "recommended",
    search: "projection",
    activity: "activity",
    history: "history",
    deps: "tree",
    health: "checks",
    aggregate: "groups",
    duplicates: "clusters",
    stats: "totals",
  };
  if (sentinelByCommand[command] !== undefined) result[sentinelByCommand[command]] ??= {};
  // Package actions share the details envelope; only their own action binds their rows.
  if (command === "package-catalog") result.action = "catalog";
  if (command === "package-manage") result.action = "manage";
  return result;
}

describe("universal read row jq selector", () => {
  it("iterates every declared array and map row without publishing vacuous selectors", () => {
    for (const [command, declaration] of Object.entries(
      PM_READ_ROW_CONTRACTS,
    )) {
      const result = syntheticEnvelope(command, declaration.row_keys);
      const rowContract = resolveReadRowContract(command, result);
      expect(rowContract, command).toBeDefined();
      if (declaration.row_keys.length === 0) {
        expect(rowContract).toMatchObject({
          row_kind: "none",
          row_keys: [],
        });
        expect(rowContract?.jq_selector).toBeUndefined();
        continue;
      }
      const selected = selectRows({ ...result, row_contract: rowContract }, rowContract!.jq_selector!);
      expect(selected).toHaveLength(declaration.row_keys.length);
    }
  });

  it("keeps every published selector truthful after an include projection drops or keeps row collections (pm-obaoqg)", () => {
    for (const [command, declaration] of Object.entries(PM_READ_ROW_CONTRACTS)) {
      if (declaration.row_keys.length === 0) continue;
      // marker is a non-row root key: selecting it alone drops every collection.
      const dropped = attachReadOutputContracts(
        command,
        { outputInclude: "marker", outputRowContract: true, outputBudget: "unbounded" },
        { ...syntheticEnvelope(command, declaration.row_keys), marker: { kept: true } },
      ) as Record<string, unknown>;
      expect(dropped.marker, command).toEqual({ kept: true });
      expect(dropped.row_contract, command).toMatchObject({ row_kind: "none", row_keys: [] });
      expect((dropped.row_contract as { jq_selector?: string }).jq_selector, command).toBeUndefined();
      // Selecting the first collection's root keeps exactly the collections under it, and the selector yields them.
      const firstRoot = declaration.row_keys[0]!.split(".")[0]!;
      const kept = attachReadOutputContracts(
        command,
        { outputInclude: `${firstRoot},marker`, outputRowContract: true, outputBudget: "unbounded" },
        { ...syntheticEnvelope(command, declaration.row_keys), marker: { kept: true } },
      ) as Record<string, unknown>;
      const contract = kept.row_contract as { row_keys: string[]; jq_selector?: string };
      const expectedKeys = declaration.row_keys.filter((key) => key.split(".")[0] === firstRoot);
      expect(contract.row_keys, command).toEqual(expectedKeys);
      expect(selectRows(kept, contract.jq_selector!), command).toHaveLength(expectedKeys.length);
    }
  });

  it("reconciles an index path to a selector that walks it as pagination does (CodeRabbit review of PR #1815)", () => {
    const contract = { command: "health", row_kind: "collection", row_keys: ["checks.0.details.rows", "warnings"], fields: "supported", jq_selector: ".custom[]", toon_encoding: "tabular_when_uniform" };
    // An include projection removed warnings, so reconciliation replaces the custom selector.
    const indexed = reconcileReadRowContract({ checks: [{ details: { rows: [{ a: 1 }, { a: 2 }] } }], row_contract: contract });
    expect(indexed.row_contract).toMatchObject({ row_keys: ["checks.0.details.rows"] });
    expect(selectRows(indexed, (indexed.row_contract as { jq_selector: string }).jq_selector)).toEqual(['{"a":1}', '{"a":2}']);
    // The walk keys an object by a numeric segment as much as by any other, yields map entries, and selects nothing
    // where a path reaches no collection.
    const keyed = reconcileReadRowContract({ byid: { "0": { rows: [1, 2] } }, n: 5, details: { extensions: { x: { n: 1 } } }, row_contract: { ...contract, row_keys: ["byid.0.rows", "n.0", "details.extensions", "warnings"] } });
    expect(selectRows(keyed, (keyed.row_contract as { jq_selector: string }).jq_selector)).toEqual(["1", "2", '{"key":"x","value":{"n":1}}']);
    // Given the envelope before an amount bound, a declared path it never carried stays declared; walking it over an
    // array by a non-numeric segment selects nothing instead of failing the selector.
    const checks = [{ details: { rows: [{ a: 1 }] } }];
    const bounded = reconcileReadRowContract({ items: [{ id: 1 }], checks, row_contract: { ...contract, row_keys: ["checks.0.details.rows", "items.x", "warnings"] } }, { items: [{ id: 1 }], checks, warnings: [1] });
    expect(bounded.row_contract).toMatchObject({ row_keys: ["checks.0.details.rows", "items.x"] });
    expect(selectRows(bounded, (bounded.row_contract as { jq_selector: string }).jq_selector)).toEqual(['{"a":1}']);
    // A reconciled contract without an index segment keeps the canonical selector, so native envelopes are unchanged.
    expect(reconcileReadRowContract({ items: [{ id: 1 }], row_contract: { ...contract, row_keys: ["items", "warnings"] } }).row_contract).toMatchObject({ jq_selector: PM_READ_ROW_JQ_SELECTOR });
  });
});
