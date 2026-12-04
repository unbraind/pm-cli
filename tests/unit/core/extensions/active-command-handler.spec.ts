/**
 * PR #1815 review (Codex round 21): the CLI records a native handler's declared
 * option view unless an active extension handler takes the path, and the
 * importer/exporter predicate is shared by the CLI, the read-output refusal and
 * the test harness.
 */
import { afterEach, describe, expect, it } from "vitest";
import { hasActiveCommandHandler, runWithIsolatedExtensionRuntime, setActiveExtensionCommands } from "../../../../src/core/extensions/index.js";
import { findCommandHandler } from "../../../../src/core/extensions/extension-hook-runtime.js";
import { isImporterOrExporterCommandPath } from "../../../../src/core/extensions/extension-runtime-helpers.js";
import type { ExtensionCommandRegistry } from "../../../../src/core/extensions/extension-types.js";

function registry(...commands: string[]): ExtensionCommandRegistry {
  return { handlers: commands.map((command, index) => ({ layer: "project", name: `probe-${index}`, command, run: () => ({}) })), definitions: [] } as never;
}

afterEach(() => {
  setActiveExtensionCommands(null);
});

describe("active command handler lookup", () => {
  it("finds the handler dispatch runs, the last registration of the normalized path", () => {
    const commands = registry("glossary peek", "glossary peek");
    expect(findCommandHandler(commands, "  Glossary   Peek ")).toBe(commands.handlers[1]);
    expect(findCommandHandler(commands, "glossary other")).toBeUndefined();
    expect(findCommandHandler(commands, "   ")).toBeUndefined();
  });

  it("answers for the active registry, the isolated runtime's included", async () => {
    expect(hasActiveCommandHandler("package manage")).toBe(false);
    setActiveExtensionCommands(registry("package manage"));
    expect(hasActiveCommandHandler("Package  Manage")).toBe(true);
    expect(hasActiveCommandHandler("package doctor")).toBe(false);
    expect(hasActiveCommandHandler(" ")).toBe(false);
    await runWithIsolatedExtensionRuntime(async () => {
      // The isolated runtime starts with no commands of its own, then reads only its own registry.
      expect(hasActiveCommandHandler("package manage")).toBe(false);
      setActiveExtensionCommands(registry("package doctor"));
      expect(hasActiveCommandHandler("package doctor")).toBe(true);
      expect(hasActiveCommandHandler("package manage")).toBe(false);
    });
  });
});

describe("importer and exporter command paths", () => {
  it("matches the generated import and export commands only", () => {
    const registrations = { importers: [{ importer: "Ledger" }], exporters: [{ exporter: "ledger" }] };
    expect(isImporterOrExporterCommandPath(registrations, " ledger  import")).toBe(true);
    expect(isImporterOrExporterCommandPath(registrations, "LEDGER EXPORT")).toBe(true);
    expect(isImporterOrExporterCommandPath(registrations, "ledger peek")).toBe(false);
    // A registry without the lists, or none at all, has no importer or exporter commands.
    expect(isImporterOrExporterCommandPath({}, "ledger export")).toBe(false);
    expect(isImporterOrExporterCommandPath(null, "ledger export")).toBe(false);
    expect(isImporterOrExporterCommandPath(undefined, "ledger import")).toBe(false);
  });
});
