import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  PM_READ_ROW_CONTRACTS,
  resolveReadRowContract,
} from "../../src/sdk/output-projection.js";
import { attachReadOutputContracts } from "../../src/sdk/context-intent-contracts.js";

/** Run a row contract's published jq selector over its envelope and return one line per selected row. */
function selectRows(envelope: Record<string, unknown>, selector: string): string[] {
  return execFileSync("jq", ["-c", selector], {
    encoding: "utf8",
    input: JSON.stringify(envelope),
    windowsHide: true,
  })
    .trim()
    .split("\n")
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
});
