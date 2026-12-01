/**
 * pm-9ke7h9: on the built CLI, an executable subcommand publishes the flags
 * its parser accepts, the read-output retry repair resolves them, and a
 * contract row the parser refused is either registered or removed.
 */
import { describe, expect, it } from "vitest";
import { createTestItemId } from "../../helpers/itemFactory.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

interface FlagsOnlyContracts {
  command_flags: Array<{ command: string; flags: Array<{ flag: string }> }>;
}

interface HelpPayload {
  options: Array<{ long: string | null }>;
}

describe("subcommand flag contracts on the built CLI (pm-9ke7h9)", () => {
  it("publishes every flag files discover and files lookup accept, and only those on files", async () => {
    await withTempPmPath(async (context) => {
      for (const subcommand of ["discover", "lookup"]) {
        const contracts = context.runCli(["contracts", "--command", `files ${subcommand}`, "--flags-only", "--json"], { expectJson: true }).json as FlagsOnlyContracts;
        const help = context.runCli(["files", subcommand, "--help", "--json"], { expectJson: true }).json as HelpPayload;
        const published = contracts.command_flags[0]!.flags.map(({ flag }) => flag);
        const accepted = help.options.map(({ long }) => long).filter((flag): flag is string => flag !== null && flag !== "--help");
        expect(published).toEqual(expect.arrayContaining(accepted));
      }
      const files = context.runCli(["contracts", "--command", "files", "--flags-only", "--json"], { expectJson: true }).json as FlagsOnlyContracts;
      expect(files.command_flags[0]!.flags.map(({ flag }) => flag)).not.toContain("--limit");
    });
  }, 60_000);

  it("normalizes a subcommand's underscore spellings and offers the discovery retry that runs", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Discovery source mentions README.md" });
      expect(context.runCli(["files", "lookup", "README.md", "--decision_depth", "2", "--json"]).code).toBe(0);
      expect(context.runCli(["files", "discover", id, "--append_stable", "--json"]).code).toBe(0);
      // A note without --apply is a preview, so the output controls bound it.
      expect(context.runCli(["files", "discover", id, "--note", "ctx", "--output-limit", "3", "--json"]).code).toBe(0);
      const refused = context.runCli(["files", "discover", id, "--apply", "--output-limit", "3", "--json"]);
      expect(refused.code).toBe(2);
      const body = JSON.parse(refused.stdout || refused.stderr) as { code: string; recovery: { suggested_retry_args?: string[] } };
      expect(body.code).toBe("read_output_mutation_conflict");
      const retry = body.recovery.suggested_retry_args;
      // The harness adds its own receipt flags ahead of the command; the command tail is the caller's minus the control.
      expect(retry?.slice(retry.indexOf("item"))).toEqual(["item", "files", "discover", id, "--apply", "--json"]);
      expect(context.runCli(retry!).code).toBe(0);
    });
  }, 60_000);

  it("accepts the --allow-unresolved-deps flag update-many advertises", async () => {
    await withTempPmPath(async (context) => {
      createTestItemId(context, { title: "Bulk target" });
      const planned = context.runCli(
        ["update-many", "--filter-status", "open", "--dep", "id=pm-zzzzzz,kind=related", "--allow-unresolved-deps", "--dry-run", "--json"],
        { expectJson: true },
      );
      expect(planned.code).toBe(0);
      expect((planned.json as { matched_count: number }).matched_count).toBeGreaterThan(0);
    });
  }, 60_000);
});
