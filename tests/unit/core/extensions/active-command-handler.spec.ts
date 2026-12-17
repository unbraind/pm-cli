/**
 * PR #1815 review (Codex rounds 21 and 22): the CLI records a native handler's
 * declared option view unless an active extension handler takes the path, and
 * the read-output refusal and the test harness identify an importer's or
 * exporter's command by the handler dispatch runs.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  hasActiveCommandHandler,
  hasActiveResultReplacingHooks,
  isActiveImportExportCommand,
  runWithIsolatedExtensionRuntime,
  setActiveExtensionCommands,
  setActiveExtensionServices,
} from "../../../../src/core/extensions/index.js";
import { findCommandHandler, isImportExportCommand } from "../../../../src/core/extensions/extension-hook-runtime.js";
import { isImportExportCommandHandler, markImportExportCommandHandler } from "../../../../src/core/extensions/extension-runtime-helpers.js";
import type { ExtensionCommandRegistry } from "../../../../src/core/extensions/extension-types.js";

function registry(...commands: string[]): ExtensionCommandRegistry {
  return { handlers: commands.map((command, index) => ({ layer: "project", name: `probe-${index}`, command, run: () => ({}) })), definitions: [] } as never;
}

afterEach(() => {
  setActiveExtensionCommands(null);
  setActiveExtensionServices(null);
});

describe("result-replacing hooks (CodeRabbit review of PR #1869)", () => {
  const service = (name: string) => ({ overrides: [{ layer: "project", name: "probe", service: name, run: () => ({ handled: false }) }] }) as never;
  const override = { handlers: [], overrides: [{ layer: "project", name: "probe", command: "list", run: () => ({}) }] } as never;

  it("answers for a command override or an output_format service, the isolated runtime's included", async () => {
    expect(hasActiveResultReplacingHooks()).toBe(false);
    setActiveExtensionServices(service("search"));
    expect(hasActiveResultReplacingHooks()).toBe(false);
    setActiveExtensionServices(service("output_format"));
    expect(hasActiveResultReplacingHooks()).toBe(true);
    setActiveExtensionServices(null);
    setActiveExtensionCommands(override);
    expect(hasActiveResultReplacingHooks()).toBe(true);
    await runWithIsolatedExtensionRuntime(async () => {
      // The isolated runtime starts with no registries of its own.
      expect(hasActiveResultReplacingHooks()).toBe(false);
      setActiveExtensionServices(service("output_format"));
      expect(hasActiveResultReplacingHooks()).toBe(true);
    });
  });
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

describe("importer and exporter commands", () => {
  it("are judged by the handler dispatch runs, so a later registerCommand on the path is itself", () => {
    const commands = registry("ledger export", "ledger import", "ledger export");
    markImportExportCommandHandler(commands.handlers[0]!);
    markImportExportCommandHandler(commands.handlers[1]!);
    expect(isImportExportCommandHandler(commands.handlers[0])).toBe(true);
    expect(isImportExportCommandHandler(undefined)).toBe(false);
    // The replacement registered last wins dispatch, and it is a registerCommand reader.
    expect(isImportExportCommand(commands, "ledger export")).toBe(false);
    expect(isImportExportCommand(commands, " Ledger  Import ")).toBe(true);
    expect(isImportExportCommand(commands, "ledger peek")).toBe(false);
    expect(isActiveImportExportCommand("ledger import")).toBe(false);
    setActiveExtensionCommands(commands);
    expect(isActiveImportExportCommand("ledger import")).toBe(true);
    expect(isActiveImportExportCommand("ledger export")).toBe(false);
  });
});
