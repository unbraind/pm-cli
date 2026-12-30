/**
 * pm-9ke7h9: every executable Commander command, top-level or nested, has a
 * flag-contract entry, and its contract and its parser agree in both
 * directions. A subcommand without an entry (files discover, files lookup)
 * hid its flags from pm contracts, completion and argv-repair scanners, and a
 * contract row no parser declares (files --limit, update-many
 * --allow-unresolved-deps) advertised a flag the command refused.
 */
import type { Command, Option } from "commander";
import { describe, expect, it } from "vitest";
import { installCommandNamespaces } from "../../../../src/cli/command-namespaces.js";
import { registerListQueryCommands } from "../../../../src/cli/register-list-query.js";
import { registerMutationCommands } from "../../../../src/cli/register-mutation.js";
import { registerOperationCommands } from "../../../../src/cli/register-operations.js";
import { registerSetupCommands } from "../../../../src/cli/register-setup.js";
import { createPmCliProgram } from "../../../../src/sdk/cli-program.js";
import { enrichCliFlagInvocationContract } from "../../../../src/sdk/flag-invocation-contracts.js";
import {
  GLOBAL_FLAG_CONTRACTS,
  hasCoreInheritedFlagSurface,
  hasSubcommandFlagContractsForCommand,
  resolveSubcommandFlagContractsForCommand,
  type CliFlagContract,
} from "../../../../src/sdk/cli-contracts/flag-contracts.js";

/** The contract lookups the census judges, replaceable for the negative control. */
interface ContractLookup {
  has: (path: string) => boolean;
  resolve: (path: string) => CliFlagContract[];
}

const LIVE_LOOKUP: ContractLookup = {
  has: hasSubcommandFlagContractsForCommand,
  resolve: resolveSubcommandFlagContractsForCommand,
};

const HOST_SPELLINGS = new Set(GLOBAL_FLAG_CONTRACTS.flatMap((contract) => [contract.flag, ...(contract.aliases ?? [])]));

/** Build the core command tree as the CLI does, before packages load. */
function buildCoreProgram(): Command {
  const program = createPmCliProgram("census");
  registerSetupCommands(program);
  registerListQueryCommands(program);
  registerMutationCommands(program, {});
  registerOperationCommands(program);
  installCommandNamespaces(program);
  return program;
}

/** Commander keeps the action privately; a command without one only groups subcommands. */
function isExecutable(command: Command): boolean {
  return typeof (command as unknown as { _actionHandler?: unknown })._actionHandler === "function";
}

function optionSpellings(options: readonly Option[]): Set<string> {
  return new Set(options.flatMap((option) => [option.long, option.short].filter((flag): flag is string => typeof flag === "string")));
}

/**
 * A row the parser need not declare: host flags arrive from the root program,
 * and an `item-id` row is the `--id` spelling of the positional item id,
 * which bootstrap rewrites before the parser runs.
 */
function isParserExemptRow(contract: CliFlagContract): boolean {
  return contract.reservation_scope === "inherited" || HOST_SPELLINGS.has(contract.flag) || contract.value_name === "item-id";
}

function contractSpellings(contract: CliFlagContract): string[] {
  return [contract.flag, contract.short, ...(contract.aliases ?? [])].filter((flag): flag is string => typeof flag === "string");
}

/** The dashed form bootstrap rewrites an underscore long spelling to (`--decision_depth` is `--decision-depth`). */
function dashed(flag: string): string {
  return flag.startsWith("--") ? `--${flag.slice(2).replaceAll("_", "-")}` : flag;
}

/**
 * Spellings of a contract row the parser must accept itself: the flag and
 * every short spelling. A long alias is exempt because bootstrap rewrites it
 * to the row's flag before the parser runs (`--tag` is `--tags`).
 */
function parserBoundSpellings(contract: CliFlagContract): string[] {
  return [contract.flag, contract.short, ...(contract.aliases ?? []).filter((alias) => !alias.startsWith("--"))].filter(
    (flag): flag is string => typeof flag === "string",
  );
}

/** Disagreements between one executable command's parser options and its contract rows. */
function censusCommand(key: string, command: Command, lookup: ContractLookup): string[] {
  if (!lookup.has(key)) return [`${key}: no flag-contract entry`];
  const contracts = lookup.resolve(key);
  const declared = new Set(contracts.flatMap(contractSpellings).map(dashed));
  const parsed = optionSpellings(command.options);
  const unpublished = command.options
    .flatMap((option) => [option.long, option.short])
    .filter((flag): flag is string => flag !== undefined && !declared.has(dashed(flag)) && !HOST_SPELLINGS.has(flag))
    .map((flag) => `${key}: parser flag ${flag} has no contract row`);
  const unparsed = contracts
    .filter((contract) => !isParserExemptRow(contract))
    .flatMap((contract) => parserBoundSpellings(contract).filter((flag) => !parsed.has(flag) && !parsed.has(dashed(flag))).map((flag) => [contract.flag, flag] as const))
    .map(([row, flag]) => (row === flag ? `${key}: contract row ${row} is not a parser flag` : `${key}: contract row ${row} spells ${flag}, which the parser refuses`));
  return [...unpublished, ...unparsed];
}

/** Census findings: missing entries, parser flags the contract omits, and contract rows the parser refuses. */
function censusCommanderContracts(program: Command, lookup: ContractLookup, path: readonly string[] = []): string[] {
  return program.commands.flatMap((child) => {
    const childPath = [...path, child.name()];
    const own = isExecutable(child) ? censusCommand(childPath.join(" "), child, lookup) : [];
    return [...own, ...censusCommanderContracts(child, lookup, childPath)];
  });
}

describe("Commander and flag-contract census (pm-9ke7h9)", () => {
  const program = buildCoreProgram();

  it("finds a contract entry for every executable command and agreement in both directions", () => {
    expect(censusCommanderContracts(program, LIVE_LOOKUP)).toEqual([]);
  });

  // An argument reader takes an option value for an operand when this fails (pm-1o4d8t).
  it("declares for every option whether it takes a value, as the parser reads it", () => {
    const parserArity = (option: Option) => (option.required ? "required" : option.optional ? "optional" : "none");
    const census = (command: Command, path: readonly string[]): string[] => {
      const key = path.join(" ");
      const rows = new Map([...GLOBAL_FLAG_CONTRACTS, ...resolveSubcommandFlagContractsForCommand(key)].flatMap((row) => contractSpellings(row).map((flag) => [dashed(flag), row] as const)));
      const own = !isExecutable(command) ? [] : command.options.flatMap((option) => {
        const row = enrichCliFlagInvocationContract(key, rows.get(dashed(option.long ?? option.short!))!);
        const declared = !row.takes_value ? "none" : row.value_required ? "required" : "optional";
        return declared === parserArity(option) ? [] : [`${key} ${option.flags}: declared ${declared}, parsed ${parserArity(option)}`];
      });
      return [...own, ...command.commands.flatMap((child) => census(child, [...path, child.name()]))];
    };
    expect(census(program, [])).toEqual([]);
    expect(program.options.filter((option) => {
      const row = GLOBAL_FLAG_CONTRACTS.find((candidate) => contractSpellings(candidate).includes(option.long!));
      return row === undefined || enrichCliFlagInvocationContract("", row).takes_value !== (option.required || option.optional);
    }).map((option) => option.flags)).toEqual([]);
  });

  it("reaches the nested subcommands the contracts used to miss", () => {
    const files = program.commands.find((command) => command.name() === "item")?.commands.find((command) => command.name() === "files");
    expect(files?.commands.map((command) => command.name()).sort()).toEqual(["discover", "lookup"]);
    expect(hasSubcommandFlagContractsForCommand("item files discover")).toBe(true);
    expect(hasSubcommandFlagContractsForCommand("files lookup")).toBe(true);
    expect(hasSubcommandFlagContractsForCommand("package upgrade")).toBe(true);
    expect(hasSubcommandFlagContractsForCommand("packages upgrade")).toBe(true);
    // `extension upgrade` is not a command; only the package roots own the upgrade table.
    expect(hasSubcommandFlagContractsForCommand("extension upgrade")).toBe(false);
    expect(resolveSubcommandFlagContractsForCommand("files discover").map((contract) => contract.flag)).toEqual(
      expect.arrayContaining(["--apply", "--note", "--append-stable", "--author", "--message", "--force"]),
    );
    expect(resolveSubcommandFlagContractsForCommand("files").map((contract) => contract.flag)).not.toContain("--decision-depth");
  });

  it("fails the negative controls: a missing entry, a dropped row and an advertised row the parser refuses", () => {
    const withoutDiscover: ContractLookup = { ...LIVE_LOOKUP, has: (path) => path !== "item files discover" && LIVE_LOOKUP.has(path) };
    expect(censusCommanderContracts(program, withoutDiscover)).toEqual(["item files discover: no flag-contract entry"]);

    const droppedApply: ContractLookup = {
      ...LIVE_LOOKUP,
      resolve: (path) => LIVE_LOOKUP.resolve(path).filter((contract) => !(path === "item files discover" && contract.flag === "--apply")),
    };
    expect(censusCommanderContracts(program, droppedApply)).toEqual(["item files discover: parser flag --apply has no contract row"]);

    const advertisedLimit: ContractLookup = {
      ...LIVE_LOOKUP,
      resolve: (path) => [...LIVE_LOOKUP.resolve(path), ...(path === "item files" ? [{ flag: "--limit" }] : [])],
    };
    expect(censusCommanderContracts(program, advertisedLimit)).toEqual(["item files: contract row --limit is not a parser flag"]);

    // A short spelling the parser refuses, and a parser short the contract omits, are both drift (CodeRabbit review).
    const undeclaredShort: ContractLookup = {
      ...LIVE_LOOKUP,
      resolve: (path) => LIVE_LOOKUP.resolve(path).map((contract) => (path === "item append" && contract.flag === "--text" ? { ...contract, short: "-z" } : contract)),
    };
    expect(censusCommanderContracts(program, undeclaredShort)).toEqual(["item append: contract row --text spells -z, which the parser refuses"]);
    const omittedShort: ContractLookup = {
      ...LIVE_LOOKUP,
      resolve: (path) =>
        LIVE_LOOKUP.resolve(path).map((contract) => (path === "close" && contract.flag === "--reason" ? { flag: contract.flag, value_name: contract.value_name } : contract)),
    };
    expect(censusCommanderContracts(program, omittedShort)).toEqual(["close: parser flag -r has no contract row"]);
  });

  it("keeps help and contracts on one eligibility set (hasCoreInheritedFlagSurface)", async () => {
    const { runContracts } = await import("../../../../src/sdk/cli-contracts/runtime-contracts.js");
    const catalog = await runContracts({ flagsOnly: true, outputBudget: "unbounded" }, { json: true });
    const entries = catalog.command_flags ?? [];
    expect(entries.filter((entry) => entry.provider !== "extension").length).toBeGreaterThan(100);
    // No path is help-eligible while contracts classify it as an extension, and the bare namespaces and package-owned paths are excluded.
    expect(entries.filter((entry) => entry.provider === "extension" && hasCoreInheritedFlagSurface(entry.command)).map((entry) => entry.command)).toEqual([]);
    for (const command of ["ops", "item", "calendar", "cal"]) expect(hasCoreInheritedFlagSurface(command)).toBe(false);
    const ops = await runContracts({ command: "ops", flagsOnly: true }, { json: true });
    expect(ops.command_flags?.[0]?.inherited_flags).toBeUndefined();
    const close = await runContracts({ command: "close", flagsOnly: true }, { json: true });
    expect(close.command_flags?.[0]?.inherited_flags?.length).toBeGreaterThan(0);
  });
});
