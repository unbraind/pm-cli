/**
 * pm-6vk110: a core command's per-command contract and JSON help list exactly
 * the host flags it accepts from the root program. Every listed row is
 * invoked on a read command and on a mutating command; a listed flag is never
 * refused as unavailable, and a reserved host flag that is not listed is.
 */
import { describe, expect, it } from "vitest";
import { RESERVED_EXTENSION_HOST_FLAGS } from "../../../src/core/extensions/reserved-host-flags.js";
import { createTestItemId } from "../../helpers/itemFactory.js";
import { withTempPmPath, type TempPmContext } from "../../helpers/withTempPmPath.js";

interface ContractRow {
  flag: string;
  values?: string[];
  short?: string;
  aliases?: string[];
  owner?: string;
  reservation_scope?: string;
}

/** Refusals that say a flag is not available on the command, as opposed to a malformed value. */
const UNAVAILABLE_CODES = new Set(["unknown_option", "read_output_surface_unsupported", "expect_hash_requires_mutation"]);

/** A value each value-taking host flag accepts or rejects only by shape. */
function hostFlagArgs(flag: string, context: TempPmContext): string[] {
  const values: Record<string, string> = {
    "--output-include": "id",
    "--output-limit": "1",
    "--output-budget": "4000",
    "--output-format": "json",
    "--output-session": "{}",
    "--output-cursor": "not-a-cursor",
    "--pm-path": context.pmPath,
    "--author": "census-author",
    // A well-formed guard reaches admission; a malformed one would stop at parsing (Codex review round 1).
    "--expect-hash": `pm-zzzzzz=${"0".repeat(64)}`,
  };
  return flag in values ? [flag, values[flag]!] : [flag];
}

function inheritedRows(context: TempPmContext, command: string): ContractRow[] {
  const contracts = context.runCli(["contracts", "--command", command, "--flags-only", "--json"], { expectJson: true }).json as {
    command_flags: Array<{ inherited_flags?: ContractRow[] }>;
  };
  return contracts.command_flags[0]?.inherited_flags ?? [];
}

function ownFlagRows(context: TempPmContext, command: string): ContractRow[] {
  const contracts = context.runCli(["contracts", "--command", command, "--flags-only", "--json"], { expectJson: true }).json as {
    command_flags: Array<{ flags: ContractRow[] }>;
  };
  return contracts.command_flags[0]?.flags ?? [];
}

/** Whether the command refuses the flag as unavailable. */
function refusesAsUnavailable(context: TempPmContext, argv: string[]): boolean {
  const result = context.runCli(argv);
  const output = `${result.stdout}\n${result.stderr}`;
  const code = /"code":\s*"([a-z_]+)"/u.exec(output)?.[1];
  return code !== undefined && UNAVAILABLE_CODES.has(code);
}

describe("core command inherited host flags (pm-6vk110)", () => {
  it("lists exactly the host flags a read command and a mutating command accept", async () => {
    await withTempPmPath(async (context) => {
      const reserved = RESERVED_EXTENSION_HOST_FLAGS.map(({ flag }) => flag);
      const cases: Array<{ command: string; argv: (flag: string) => string[] }> = [
        { command: "list", argv: (flag) => ["list", ...hostFlagArgs(flag, context), "--json"] },
        {
          command: "close",
          argv: (flag) => ["close", createTestItemId(context, { title: `Close with ${flag}` }), "done", ...hostFlagArgs(flag, context), "--json"],
        },
      ];
      for (const { command, argv } of cases) {
        const rows = inheritedRows(context, command);
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every((row) => row.owner === "host" && row.reservation_scope === "inherited")).toBe(true);
        const listed = new Set(rows.map((row) => row.flag));
        // A host flag the command publishes in its own rows (close --author, the --output-format encoding row) is not listed again.
        const ownRows = new Set(ownFlagRows(context, command).map((row) => row.flag).filter((flag) => reserved.includes(flag)));
        if (command === "close") expect([...ownRows]).toEqual(expect.arrayContaining(["--author", "--output-format"]));
        const accepted = new Set(reserved.filter((flag) => !ownRows.has(flag) && !refusesAsUnavailable(context, argv(flag))));
        expect([...listed].sort()).toEqual([...accepted].sort());
        // Negative control: the probe tells refusals apart, so a missing or extra row would change the comparison.
        expect(accepted.size).toBeGreaterThan(0);
        expect(accepted.size).toBeLessThan(reserved.length - ownRows.size);
      }
      // The mutating command refuses the read-output controls, and the read command the revision guard.
      expect(inheritedRows(context, "close").map((row) => row.flag)).not.toContain("--output-limit");
      expect(inheritedRows(context, "list").map((row) => row.flag)).toContain("--output-limit");
      expect(inheritedRows(context, "list").map((row) => row.flag)).not.toContain("--expect-hash");
      expect(inheritedRows(context, "close").map((row) => row.flag)).toEqual(expect.arrayContaining(["--no-extensions", "--expect-hash"]));
      // Both spellings of the package manager resolve one read surface, and neither writes items (Codex review round 2).
      for (const spelling of ["package manage", "packages manage"]) {
        expect(inheritedRows(context, spelling).map((row) => row.flag)).toContain("--output-limit");
        expect(inheritedRows(context, spelling).map((row) => row.flag)).not.toContain("--expect-hash");
      }
      // The static inventory refuses a revision guard and accepts only an unbounded output budget.
      for (const spelling of ["package list", "package inventory"]) {
        const rows = inheritedRows(context, spelling);
        expect(rows.map((row) => row.flag)).not.toContain("--expect-hash");
        expect(rows.find((row) => row.flag === "--output-budget")).toMatchObject({ values: ["unbounded"] });
      }
      const guarded = context.runCli(["package", "list", "--expect-hash", `pm-zzzzzz=${"0".repeat(64)}`, "--json"]);
      expect(guarded.stdout + guarded.stderr).toContain("expect_hash_requires_mutation");
      expect(context.runCli(["package", "list", "--output-budget", "unbounded", "--json"]).code).toBe(0);
    });
  }, 180_000);

  it("carries the same host spellings in JSON help, and names the omission in an unscoped catalog", async () => {
    await withTempPmPath(async (context) => {
      const spellings = (row: { short?: string | null; aliases?: string[] }, flag: string): string =>
        [row.short ?? "", flag, ...(row.aliases ?? [])].filter(Boolean).sort().join(" ");
      for (const command of [["close"], ["list"], ["item", "comments"], ["files", "lookup"]]) {
        const help = context.runCli(["help", ...command, "--json"], { expectJson: true }).json as {
          inherited_options?: Array<{ long: string; short: string | null; aliases: string[]; owner?: string }>;
        };
        const contracts = context.runCli(["contracts", "--command", command.join(" "), "--flags-only", "--json"], { expectJson: true }).json as {
          command_flags: Array<{ flags: ContractRow[]; inherited_flags?: ContractRow[] }>;
        };
        const entry = contracts.command_flags[0]!;
        const published = new Map([...entry.flags, ...(entry.inherited_flags ?? [])].map((row) => [row.flag, spellings(row, row.flag)]));
        expect(help.inherited_options?.every((row) => row.owner === "host")).toBe(true);
        // Every help row is published with the same spellings (the encoding row may sit in flags), and every contract row is in help.
        for (const row of help.inherited_options ?? []) expect([row.long, published.get(row.long)]).toEqual([row.long, spellings(row, row.long)]);
        const helpFlags = new Set((help.inherited_options ?? []).map((row) => row.long));
        expect((entry.inherited_flags ?? []).filter((row) => !helpFlags.has(row.flag))).toEqual([]);
        // A spelling is published once per entry.
        const all = [...entry.flags, ...(entry.inherited_flags ?? [])].map((row) => row.flag);
        expect(all.length).toBe(new Set(all).size);
      }
      const help = context.runCli(["help", "list", "--json"], { expectJson: true }).json as { inherited_options?: Array<{ long: string; flags: string }> };
      expect(help.inherited_options?.find((row) => row.long === "--help")?.flags).toBe("-h, --help");
      const catalog = context.runCli(["contracts", "--flags-only", "--json"], { expectJson: true }).json as {
        core_inherited_flags_omitted_reason?: string;
        command_flags: Array<{ provider?: string; inherited_flags?: unknown }>;
      };
      expect(catalog.core_inherited_flags_omitted_reason).toContain("--command <command>");
      // Under the default budget a large command keeps every declared flag; host rows and invocation detail shed first.
      const scoped = (budget: string[]) =>
        (context.runCli(["contracts", "--command", "update-many", "--flags-only", ...budget, "--json"], { expectJson: true }).json as {
          command_flags: Array<{ flags: ContractRow[] }>;
        }).command_flags[0]!.flags.length;
      expect(scoped([])).toBe(scoped(["--output-budget", "unbounded"]));
      expect(catalog.command_flags.filter((row) => row.provider === "core").every((row) => row.inherited_flags === undefined)).toBe(true);
    });
  }, 60_000);
});
