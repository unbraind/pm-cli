import { afterEach, describe, expect, it } from "vitest";
import { resolveCommanderUsageContext } from "../../../src/cli/commander-usage.js";
import { createPmCliProgram } from "../../../src/sdk/cli-program.js";
import { isCompatibleRecoveryFlag } from "../../../src/sdk/agent/command-recovery.js";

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
