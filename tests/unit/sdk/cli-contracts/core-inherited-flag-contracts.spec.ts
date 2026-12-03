/**
 * pm-6vk110: in-process coverage of the core inherited host-flag resolver,
 * the shared revision-guard predicate, the deferred contract budget and the
 * files lookup row contract (Codex review rounds 1-2). The integration specs
 * exercise the same rules on the built CLI.
 */
import { describe, expect, it } from "vitest";
import {
  STATIC_INVENTORY_COMMAND_PATHS,
  resolveCoreCommandInheritedFlagContracts,
  resolveExtensionCommandInheritedFlagContracts,
} from "../../../../src/sdk/cli-contracts/flag-contracts.js";
import { isExpectHashAdmissibleAction, resolveExpectHashAction } from "../../../../src/sdk/lifecycle/expect-hash-admission.js";
import { applyReadOutputDimensions } from "../../../../src/sdk/read-output-contracts.js";
import { resolveReadRowContract } from "../../../../src/sdk/output-projection.js";
import { findExtensionFlagTokenFailure } from "../../../../src/core/extensions/flag-definition-validation.js";

const flags = (command: string, declared: string[] = [], expectHashAdmissible = true): string[] =>
  resolveCoreCommandInheritedFlagContracts(command, declared, { expectHashAdmissible }).map((row) => row.flag);

describe("core inherited host-flag contracts", () => {
  it("lists read-output controls on read surfaces only, and --no-extensions on every core command", () => {
    expect(flags("list")).toEqual(expect.arrayContaining(["--output-limit", "--no-extensions", "--expect-hash"]));
    expect(flags("close")).not.toContain("--output-limit");
    expect(flags("close")).toContain("--no-extensions");
    // The extension resolver keeps its own rules: no --no-extensions.
    expect(resolveExtensionCommandInheritedFlagContracts({ readOutput: true }).map((row) => row.flag)).not.toContain("--no-extensions");
  });

  it("omits rows the command declares itself and the guard unless the caller reports it admitted", () => {
    expect(flags("close", ["--author"])).not.toContain("--author");
    expect(flags("list", [], false)).not.toContain("--expect-hash");
    // Fail closed: a caller that does not report admission gets no guard row.
    expect(resolveCoreCommandInheritedFlagContracts("close").map((row) => row.flag)).not.toContain("--expect-hash");
  });

  it("carries the encoding alias, the help short spelling and the catalog condition", async () => {
    const aggregate = resolveCoreCommandInheritedFlagContracts("aggregate");
    expect(aggregate.find((row) => row.flag === "--output-format")?.aliases).toEqual(["--format"]);
    expect(aggregate.find((row) => row.flag === "--help")?.short).toBe("-h");
    // The shared subcommand-global row says the same (cubic review).
    const { SUBCOMMAND_GLOBAL_FLAG_CONTRACTS } = await import("../../../../src/sdk/cli-contracts/flag-contracts.js");
    expect(SUBCOMMAND_GLOBAL_FLAG_CONTRACTS.find((row) => row.flag === "--expect-hash")?.repeatable).toBe(true);
    // --expect-hash accumulates: one guard per item in a bulk write (Codex review round 4).
    expect(resolveCoreCommandInheritedFlagContracts("update-many", [], { expectHashAdmissible: true }).find((row) => row.flag === "--expect-hash")?.repeatable).toBe(true);
    const packageRoot = resolveCoreCommandInheritedFlagContracts("package");
    expect(packageRoot.find((row) => row.flag === "--output-limit")?.description).toContain("--catalog");
    // pm-bmov36: the manage mode reads too, except adoption.
    for (const root of ["package", "packages", "extension"]) {
      expect(resolveCoreCommandInheritedFlagContracts(root).find((row) => row.flag === "--output-limit")?.description, root).toBe(
        "Applies only with --catalog (reads the package catalog) or --manage without --fix-managed-state (reads installed package state).",
      );
    }
    expect(resolveCoreCommandInheritedFlagContracts("package catalog").find((row) => row.flag === "--output-limit")?.description).toBeUndefined();
  });

  it("publishes the static inventory's unbounded-only budget unless the command declares it", () => {
    expect(STATIC_INVENTORY_COMMAND_PATHS.has("package list")).toBe(true);
    expect(resolveCoreCommandInheritedFlagContracts("package list").find((row) => row.flag === "--output-budget")).toMatchObject({ values: ["unbounded"] });
    expect(resolveCoreCommandInheritedFlagContracts("package list", ["--output-budget"]).filter((row) => row.flag === "--output-budget")).toEqual([]);
    expect(resolveCoreCommandInheritedFlagContracts("close").find((row) => row.flag === "--output-budget")).toBeUndefined();
  });
});

describe("expect-hash admission", () => {
  it.each([
    ["close", true],
    ["list", false],
    ["deps", false],
    ["package-manage", false],
    ["packages manage", false],
    ["package list", false],
    ["packages inventory", false],
    ["demo-extension-command", true],
    ["files lookup", false],
    ["item files lookup", false],
    ["files discover", true],
  ])("judges %s as %s", (path, admitted) => {
    expect(isExpectHashAdmissibleAction(path)).toBe(admitted);
  });

  it("classifies the packages root as the package action Commander dispatches", () => {
    expect(resolveExpectHashAction("packages catalog")).toBe("package-catalog");
    expect(resolveExpectHashAction("demo thing")).toBe("demo thing");
  });
});

describe("command-scoped contract budget", () => {
  const entry = (count: number) => ({
    command: "demo",
    flags: Array.from({ length: count }, (_, index) => ({ flag: `--declared-${index}-${"x".repeat(30)}` })),
    inherited_flags: Array.from({ length: 30 }, (_, index) => ({ flag: `--host-${index}-${"y".repeat(30)}`, owner: "host" })),
  });

  it("keeps declared flags whole while inherited rows shed first in a command-scoped result", () => {
    const scoped = applyReadOutputDimensions("contracts", { outputBudget: 900 }, {
      selected: { command_scoped: true },
      command_flags: [entry(40)],
    }) as { command_flags: Array<{ flags: unknown[]; inherited_flags: unknown[] }> };
    expect(scoped.command_flags[0]!.flags).toHaveLength(40);
    expect(scoped.command_flags[0]!.inherited_flags.length).toBeLessThan(30);
    // An unscoped catalog keeps the default order, which trims the largest collection first.
    const unscoped = applyReadOutputDimensions("contracts", { outputBudget: 900 }, {
      selected: { command_scoped: false },
      command_flags: [entry(40)],
    }) as { command_flags: Array<{ flags: unknown[] }> };
    expect(unscoped.command_flags[0]!.flags.length).toBeLessThan(40);
    // The scope comes from the unprojected result, so an include that drops selected keeps the deferral.
    const included = applyReadOutputDimensions("contracts", { outputBudget: 900, outputInclude: "command_flags" }, {
      selected: { command_scoped: true },
      command_flags: [entry(40)],
    }) as { command_flags: Array<{ flags: unknown[] }> };
    expect(included.command_flags[0]!.flags).toHaveLength(40);
  });
});

describe("reserved host spellings", () => {
  it("refuses an extension flag that claims help's -h short spelling", () => {
    expect(findExtensionFlagTokenFailure("--hint", "-h")).toEqual({ token: "-h", failure: "host_owned_flag_collision" });
    expect(findExtensionFlagTokenFailure("--hint", "-H")).toBeNull();
  });
});

describe("files lookup page counts", () => {
  it("recounts matches after a cursor slice, as for items (Greptile review)", async () => {
    const { sliceReadOutputRowCollection } = await import("../../../../src/sdk/read-output-rows.js");
    const page = sliceReadOutputRowCollection(
      { paths: ["README.md"], matches: [{ id: "pm-a" }, { id: "pm-b" }, { id: "pm-c" }], count: 3, row_contract: { command: "files", row_keys: ["matches"] } },
      "matches",
      2,
    );
    expect(page.matches).toEqual([{ id: "pm-c" }]);
    expect(page.count).toBe(1);
  });

  it("recounts a lookup cursor page by its row path even when an include dropped paths (Codex review round 5)", async () => {
    const { sliceReadOutputRowCollection } = await import("../../../../src/sdk/read-output-rows.js");
    const projected = sliceReadOutputRowCollection({ matches: [{ id: "a" }, { id: "b" }, { id: "c" }], count: 3, row_contract: { command: "files", row_keys: ["matches"] } }, "matches", 1);
    expect(projected.count).toBe(2);
  });

  it("keeps an extension count when matches is only an auxiliary array (Codex review round 4)", async () => {
    const { sliceReadOutputRowCollection } = await import("../../../../src/sdk/read-output-rows.js");
    const page = sliceReadOutputRowCollection(
      { rows: [{ id: "a" }, { id: "b" }], matches: [{ id: "a" }], count: 2, row_contract: { command: "probe", row_keys: ["rows"] } },
      "rows",
      0,
    );
    expect(page.count).toBe(2);
    // A lookup-shaped page whose contract names other rows is not recounted from matches either.
    const declaredElsewhere = sliceReadOutputRowCollection(
      { paths: ["a"], matches: [{ id: "x" }], rows: [{ id: "a" }, { id: "b" }], count: 2, row_contract: { command: "probe", row_keys: ["rows"] } },
      "rows",
      0,
    );
    expect(declaredElsewhere.count).toBe(2);
  });
});

describe("direct host option keys", () => {
  it("does not treat help's reserved -h short spelling as an option key", async () => {
    const { normalizeDirectExtensionCommandOptions } = await import("../../../../src/sdk/extension/command-options.js");
    // H (the key -h would derive) is refused as an undeclared option; a real host key such as json passes through.
    expect(() => normalizeDirectExtensionCommandOptions({ H: true }, [{ long: "--status-filter" }], "demo")).toThrow(/H/u);
    expect(normalizeDirectExtensionCommandOptions({ json: true }, [{ long: "--status-filter" }], "demo")).toMatchObject({ json: true });
  });
});

describe("files row contract", () => {
  it("names matches for a lookup result and files for a link listing", () => {
    expect(resolveReadRowContract("files lookup", { paths: ["README.md"], matches: [{ id: "pm-a1" }], count: 1 })?.row_keys).toEqual(["matches"]);
    expect(resolveReadRowContract("files", { id: "pm-a1", files: [], count: 0 })?.row_keys).toEqual(["files"]);
    // The namespaced spelling resolves the same contract (Codex review round 3).
    expect(resolveReadRowContract("item files lookup", { paths: ["README.md"], matches: [{ id: "pm-a1" }], count: 1 })?.row_keys).toEqual(["matches"]);
    // A root with its own declaration keeps it for its subcommands (cubic review).
    expect(resolveReadRowContract("search advanced", { items: [{ id: "pm-a1" }], count: 1 })?.command).toBe("search");
    expect(resolveReadRowContract("history restore", { history: [{ op: "x" }], count: 1 })?.command).toBe("history");
  });
});
