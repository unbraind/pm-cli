import { describe, expect, it, vi } from "vitest";

describe("importer and exporter handler marker (Codex review round 32 of PR #1815)", () => {
  it("is read by every copy of the module loaded in one process, and never enumerated", async () => {
    const first = await import("../../../../src/core/extensions/extension-runtime-helpers.js");
    const handler = first.markImportExportCommandHandler({ command: "ledger export" });
    expect(first.isImportExportCommandHandler(handler)).toBe(true);
    expect(Object.keys(handler)).toEqual(["command"]);
    expect({ ...handler }).toEqual({ command: "ledger export" });
    // A second SDK copy is a fresh module instance with its own module state.
    vi.resetModules();
    const second = await import("../../../../src/core/extensions/extension-runtime-helpers.js");
    expect(second).not.toBe(first);
    expect(second.isImportExportCommandHandler(handler)).toBe(true);
    expect(second.isImportExportCommandHandler({ command: "ledger export" })).toBe(false);
    expect(second.isImportExportCommandHandler(undefined)).toBe(false);
  });
});
