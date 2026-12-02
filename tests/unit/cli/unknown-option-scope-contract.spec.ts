import { afterEach, describe, expect, it } from "vitest";
import { resolveCommanderUsageContext } from "../../../src/cli/commander-usage.js";
import { createPmCliProgram } from "../../../src/sdk/cli-program.js";
import { isCompatibleRecoveryFlag } from "../../../src/sdk/agent/command-recovery.js";
import { PmClient } from "../../../src/sdk/runtime.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

const ORIGINAL_ARGV = [...process.argv];

afterEach(() => {
  process.argv = [...ORIGINAL_ARGV];
});

async function resolveScope(
  flag: string,
): Promise<Awaited<ReturnType<typeof resolveCommanderUsageContext>>> {
  process.argv = ["node", "pm", "list-open", flag];
  return resolveCommanderUsageContext(
    { message: `unknown option '${flag}'` },
    createPmCliProgram("test"),
    new Map(),
  );
}

describe("unknown-option lexicon scope contract", () => {
  it("preserves purpose for shared SDK recovery candidates in both directions", () => {
    expect(isCompatibleRecoveryFlag("--full", "--full-changed-fields")).toBe(false);
    expect(isCompatibleRecoveryFlag("--id-only", "--output-include")).toBe(false);
    expect(isCompatibleRecoveryFlag("--full", "--fields")).toBe(true);
    expect(isCompatibleRecoveryFlag("--id-only", "--full-changed-fields")).toBe(true);
    expect(isCompatibleRecoveryFlag("--tilte", "--title")).toBe(true);
    expect(isCompatibleRecoveryFlag("--ful", "--full-changed-fields")).toBe(false);
    expect(isCompatibleRecoveryFlag("--full-chang", "--full-changed-fields")).toBe(true);
    expect(isCompatibleRecoveryFlag("--x", "--title")).toBe(true);
  });
  it.each(["--full", "--ful"])("keeps unsupported read projection %s separate from mutation receipt controls", async (flag) => {
    process.argv = ["node", "pm", "telemetry", "status", flag, "--json"];
    const context = await resolveCommanderUsageContext(
      { message: `unknown option '${flag}'` },
      createPmCliProgram("test"),
      new Map(),
    );
    expect(context.unknownOptionScope).toBe(flag === "--full" ? "declared_elsewhere" : "declared_nowhere");
    expect(context.unknownOptionSuggestions ?? []).not.toContain("--full-changed-fields");
    expect(context.suggestedRetryCommand).toBeUndefined();
  });
  it("names the paths that accept a workspace-schema field flag instead of declaring it nowhere (pm-89egb3)", async () => {
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
      await client.schemaAddField("escape_class", { type: "string", commands: ["create", "update", "list"], alias: ["escape", "-e"] });
      const refuse = async (flag: string, descriptors = new Map()) => {
        process.argv = ["node", "pm", "--pm-path", pmPath, "close", "pm-a1", "done", flag, "x"];
        return resolveCommanderUsageContext({ message: `unknown option '${flag}'` }, createPmCliProgram("test"), descriptors);
      };
      for (const flag of ["--escape-class", "--escape"]) {
        const context = await refuse(flag);
        expect(context.unknownOptionScope).toBe("declared_elsewhere");
        // Canonical core paths only: list-all folds into list, status aliases of list (list-open)
        // stay out as for static flags, and templates save needs its package (Codex review of PR #1813).
        expect(context.unknownOptionOtherCommands).toEqual(["update", "create", "list"]);
        expect(context.suggestedRetryCommand).toBeUndefined();
      }
      // With the templates package's descriptors active, its save path accepts create fields too.
      const withTemplates = await refuse("--escape-class", new Map([["templates save", {} as never]]));
      expect(withTemplates.unknownOptionOtherCommands).toEqual(["update", "create", "list", "templates save"]);
      // A short alias registers -e, not --e, so --e stays declared nowhere.
      expect((await refuse("--e")).unknownOptionScope).toBe("declared_nowhere");
      // The lexicon reads the live registry: a removed field is declared nowhere again.
      await client.schemaRemoveField("escape_class");
      const removed = await refuse("--escape-class");
      expect(removed.unknownOptionScope).toBe("declared_nowhere");
      expect(removed.unknownOptionOtherCommands).toBeUndefined();
    });
  });

  it("derives all three scope classes from the declared flag lexicon", async () => {
    const onPath = await resolveScope("--limit");
    expect(onPath.unknownOptionScope).toBe("declared_on_path");

    const elsewhere = await resolveScope("--command");
    expect(elsewhere.unknownOptionScope).toBe("declared_elsewhere");
    expect(elsewhere.unknownOptionOtherCommands).toContain("contracts");

    const nowhere = await resolveScope("--definitely-not-declared");
    expect(nowhere.unknownOptionScope).toBe("declared_nowhere");
    expect(nowhere.unknownOptionOtherCommands).toBeUndefined();
  });

  it("names the command's own subcommand first for a flag moved onto it (Codex review round 5 of PR #1807)", async () => {
    process.argv = ["node", "pm", "files", "pm-a1", "--scope", "project"];
    const context = await resolveCommanderUsageContext({ message: "unknown option '--scope'" }, createPmCliProgram("test"), new Map());
    expect(context.unknownOptionScope).toBe("declared_elsewhere");
    expect(context.unknownOptionOtherCommands?.[0]).toBe("item files lookup");
  });

  it("names the accepting leaf from the index when the unknown option precedes any command", async () => {
    process.argv = ["node", "pm", "--decision-depth", "2"];
    const context = await resolveCommanderUsageContext({ message: "unknown option '--decision-depth'" }, createPmCliProgram("test"), new Map());
    expect(context.unknownOptionScope).toBe("declared_elsewhere");
    expect(context.unknownOptionOtherCommands).toEqual(["item files lookup"]);
  });

  it("gives the packages alias the same leaf-first guidance as package (cubic review)", async () => {
    for (const root of ["package", "packages"]) {
      process.argv = ["node", "pm", root, "--fields", "name"];
      const context = await resolveCommanderUsageContext({ message: "unknown option '--fields'" }, createPmCliProgram("test"), new Map());
      expect(context.unknownOptionOtherCommands?.[0]).toMatch(/^package /u);
    }
  });

  it("fails the negative control when a known flag is treated as undeclared", async () => {
    const known = await resolveScope("--command");
    expect(known.unknownOptionScope).not.toBe("declared_nowhere");
    expect(known.unknownOptionOtherCommandsTotal).toBeGreaterThan(0);
  });
});
