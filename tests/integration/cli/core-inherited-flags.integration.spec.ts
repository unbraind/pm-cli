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
  owner?: string;
  reservation_scope?: string;
}

/** Refusals that say a flag is not available on the command, as opposed to a malformed value. */
const UNAVAILABLE_CODES = new Set(["unknown_option", "read_output_surface_unsupported"]);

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
    "--expect-hash": "not-a-revision",
  };
  return flag in values ? [flag, values[flag]!] : [flag];
}

function inheritedRows(context: TempPmContext, command: string): ContractRow[] {
  const contracts = context.runCli(["contracts", "--command", command, "--flags-only", "--json"], { expectJson: true }).json as {
    command_flags: Array<{ inherited_flags?: ContractRow[] }>;
  };
  return contracts.command_flags[0]?.inherited_flags ?? [];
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
        // A host flag the command declares itself (close --author) is in its own rows, so it is neither listed nor judged here.
        const ownRows = command === "close" ? new Set(["--author"]) : new Set<string>();
        const accepted = new Set(reserved.filter((flag) => !ownRows.has(flag) && !refusesAsUnavailable(context, argv(flag))));
        expect([...listed].sort()).toEqual([...accepted].sort());
        // Negative control: a contract missing one accepted row no longer matches what the command accepts.
        const droppedRow = [...listed].slice(1);
        expect(droppedRow.sort()).not.toEqual([...accepted].sort());
      }
      // The mutating command refuses the read-output controls, so they are not listed there.
      expect(inheritedRows(context, "close").map((row) => row.flag)).not.toContain("--output-limit");
      expect(inheritedRows(context, "list").map((row) => row.flag)).toContain("--output-limit");
      expect(inheritedRows(context, "close").map((row) => row.flag)).toContain("--no-extensions");
    });
  }, 180_000);

  it("carries the same rows in JSON help, and names the omission in an unscoped catalog", async () => {
    await withTempPmPath(async (context) => {
      for (const command of [["close"], ["list"], ["item", "comments"]]) {
        const help = context.runCli(["help", ...command, "--json"], { expectJson: true }).json as {
          inherited_options?: Array<{ long: string; owner?: string }>;
        };
        expect(help.inherited_options?.every((row) => row.owner === "host")).toBe(true);
        expect(help.inherited_options?.map((row) => row.long).sort()).toEqual(
          inheritedRows(context, command.join(" ")).map((row) => row.flag).sort(),
        );
      }
      const catalog = context.runCli(["contracts", "--flags-only", "--json"], { expectJson: true }).json as {
        core_inherited_flags_omitted_reason?: string;
        command_flags: Array<{ provider?: string; inherited_flags?: unknown }>;
      };
      expect(catalog.core_inherited_flags_omitted_reason).toContain("--command <command>");
      expect(catalog.command_flags.filter((row) => row.provider === "core").every((row) => row.inherited_flags === undefined)).toBe(true);
    });
  }, 60_000);
});
