/**
 * pm-9ke7h9: on the built CLI, an executable subcommand publishes the flags
 * its parser accepts, the read-output retry repair resolves them, and a
 * contract row the parser refused is either registered or removed.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { distCliPath } from "../../helpers/cliRunner.js";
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

  it("bounds lookup matches with a truthful count, names the leaf that declares a moved flag, and reads past host flags (Codex review rounds 1-2)", async () => {
    await withTempPmPath(async (context) => {
      for (const name of ["README.md", "package.json"]) writeFileSync(path.join(context.tempRoot, name), "x\n");
      const id = createTestItemId(context, { title: "Discovery names README.md and package.json" });
      for (const title of ["First reader", "Second reader", "Third reader"]) {
        const reader = createTestItemId(context, { title });
        expect(context.runCli(["files", reader, "--add", "path=README.md", "--json"], { cwd: context.tempRoot }).code).toBe(0);
      }
      const lookup = context.runCli(["files", "lookup", "README.md", "--output-limit", "1", "--output-row-contract", "--output-budget", "unbounded", "--json"], {
        expectJson: true,
        cwd: context.tempRoot,
      }).json as { matches: unknown[]; count: number; row_contract: { row_keys: string[] } };
      expect(lookup.matches).toHaveLength(1);
      expect(lookup.count).toBe(1);
      expect(lookup.row_contract.row_keys).toEqual(["matches"]);
      // --id is the named spelling of the item id on the discovery leaf too.
      expect(context.runCli(["files", "discover", "--id", id, "--json"], { cwd: context.tempRoot }).code).toBe(0);
      // A lookup flag given to files is declared on files lookup, not nowhere.
      const moved = context.runCli(["files", id, "--decision-depth", "2", "--json"]);
      expect(moved.code).toBe(2);
      expect((JSON.parse(moved.stdout || moved.stderr) as { recovery: { option_scope?: string } }).recovery.option_scope).toBe("declared_elsewhere");
      // A host flag before the subcommand still resolves the leaf's own flags for the retry.
      // A retry's tracker scope is resolved from the refusal's cwd (a --pm-path, when one is emitted, is
      // relative to it), so the retry replays from that same cwd; replaying it from another cwd passed on
      // Linux only because surplus ".." segments clamp at "/" (pm-kwqwrp).
      const refused = context.runCli(["files", "--json", "discover", id, "--apply", "--output-limit", "2"], { cwd: context.tempRoot });
      const retry = (JSON.parse(refused.stdout || refused.stderr) as { recovery: { suggested_retry_args?: string[] } }).recovery.suggested_retry_args;
      expect(retry?.slice(retry.indexOf("item"))).toEqual(["item", "files", "--json", "discover", id, "--apply"]);
      expect(context.runCli(retry!, { cwd: context.tempRoot }).code).toBe(0);
    });
  }, 60_000);

  it("replays a retry whose --pm-path is relative to the refusal's cwd from that same cwd (pm-kwqwrp)", async () => {
    await withTempPmPath(async (context) => {
      const id = createTestItemId(context, { title: "Relative prefix replay" });
      // A cwd outside the tracker at a different depth than the tracker's own root, so the refusal spells
      // the tracker as a relative --pm-path that resolves elsewhere from any other cwd (CodeRabbit and
      // Codex review round 13 of PR #1813).
      const outside = mkdtempSync(path.join(path.dirname(context.tempRoot), "pm-outside-"));
      const deep = path.join(outside, "a", "b");
      mkdirSync(deep, { recursive: true });
      // The replay runs with PM_PATH pointing at an empty decoy, so a dropped --pm-path cannot fall back to
      // the real tracker.
      const decoy = path.join(outside, "decoy");
      mkdirSync(decoy);
      const replay = (cwd: string) =>
        spawnSync(process.execPath, [distCliPath(), ...retry], { cwd, env: { ...context.env, PM_PATH: decoy }, encoding: "utf8", timeout: 30_000 });
      let retry: string[] = [];
      try {
        const refused = context.runCli(["files", "discover", id, "--apply", "--output-limit", "3", "--json"], { cwd: deep });
        expect(refused.code).toBe(2);
        retry = (JSON.parse(refused.stdout || refused.stderr) as { recovery: { suggested_retry_args?: string[] } }).recovery.suggested_retry_args ?? [];
        const prefix = retry[retry.indexOf("--pm-path") + 1] ?? "";
        expect(retry).toContain("--pm-path");
        expect(path.isAbsolute(prefix)).toBe(false);
        expect(realpathSync(path.resolve(deep, prefix))).toBe(realpathSync(context.pmPath));
        // From the refusal's cwd the retry reaches the tracker; from another depth the same prefix does not.
        const original = replay(deep);
        expect(original.status, original.stderr).toBe(0);
        // The negative control must complete and fail because the relative path selects no tracker there
        // (not by timing out or failing to start; Codex review round 15). It replays one level deeper, where the
        // prefix resolves to a missing path inside the fixture and can never clamp at a shallow root (round 19).
        const deeper = path.join(deep, "c");
        mkdirSync(deeper);
        expect(path.resolve(deeper, prefix).startsWith(outside + path.sep)).toBe(true);
        expect(existsSync(path.resolve(deeper, prefix))).toBe(false);
        const wrong = replay(deeper);
        expect(wrong.error).toBeUndefined();
        expect(wrong.signal).toBeNull();
        expect(wrong.status).toBeGreaterThan(0);
        expect(`${wrong.stdout}${wrong.stderr}`).toContain("\"code\": \"tracker_root_missing\"");
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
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
