import { afterEach, describe, expect, it, vi } from "vitest";
import { PmClient } from "../../../src/sdk/runtime.js";
import { withTempPmPath } from "../../helpers/withTempPmPath.js";

vi.mock("../../../src/sdk/runtime-primitives.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/sdk/runtime-primitives.js")>();
  return { ...actual, resolveRegistrableExtensionCommands: vi.fn(async () => Promise.reject(new Error("extension entry removed mid-scan"))) };
});

const ORIGINAL_ARGV = [...process.argv];
afterEach(() => {
  process.argv = [...ORIGINAL_ARGV];
});

describe("unknown-option recovery when extension discovery fails (pm-89egb3)", () => {
  it("keeps workspace types and core field paths, omitting only package paths", async () => {
    const { resolveCommanderUsageContext } = await import("../../../src/cli/commander-usage.js");
    const { createPmCliProgram } = await import("../../../src/sdk/cli-program.js");
    await withTempPmPath(async ({ pmPath }) => {
      const client = new PmClient({ pmRoot: pmPath, noExtensions: true });
      await client.schemaAddField("escape_class", { type: "string", commands: ["update"] });
      // A custom type proves the workspace guidance survives, not the built-in fallback (Codex review round 7).
      await client.schemaAddType("Incident");
      process.argv = ["node", "pm", "--pm-path", pmPath, "close", "pm-a1", "done", "--escape-class", "x"];
      const context = await resolveCommanderUsageContext({ message: "unknown option '--escape-class'" }, createPmCliProgram("test"), new Map());
      expect(context.unknownOptionScope).toBe("declared_elsewhere");
      expect(context.unknownOptionOtherCommands).toEqual(["update"]);
      expect(context.allowedTypes).toContain("Incident");
    });
  });
});
