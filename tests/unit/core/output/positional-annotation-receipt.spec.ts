/**
 * pm-bmov36: CLI admission folds positional annotation text into `add`
 * (`pm comments pm-a "text"`), and output finalization folds it the same way,
 * so both spellings of the write are delivered as a whole mutation receipt
 * instead of a read page whose cursor admission would refuse.
 */
import { afterEach, describe, expect, it } from "vitest";
import { setActiveCommandContext, setActiveExtensionCommands } from "../../../../src/core/extensions/index.js";
import { formatOutput } from "../../../../src/core/output/output.js";

const receipt = { id: "pm-a", comments: Array.from({ length: 60 }, (_, index) => ({ text: `c${index} ${"x".repeat(1500)}` })) };

function finalize(args: string[], options: Record<string, unknown> = {}): { comments: unknown[]; next_cursor?: string } {
  setActiveCommandContext({ command: "comments", args, options, pm_root: "/nonexistent-pm-root" });
  return JSON.parse(formatOutput(receipt, { command: "comments", json: true })) as { comments: unknown[]; next_cursor?: string };
}

describe("positional annotation receipts (pm-bmov36)", () => {
  afterEach(() => setActiveCommandContext(null));

  it("delivers the positional and --add spellings of a write whole", () => {
    for (const delivered of [finalize(["pm-a", "new comment"]), finalize(["pm-a"], { add: "new comment" })]) {
      expect(delivered.comments).toHaveLength(60);
      expect(delivered.next_cursor).toBeUndefined();
    }
  });

  it("still pages a listing, which carries no text", () => {
    const listing = finalize(["pm-a"]);
    expect(listing.comments.length).toBeLessThan(60);
    expect(typeof listing.next_cursor).toBe("string");
  });

  it("finalizes a lifecycle write in a handler spelling, and a bare files write beside discover, as receipts (PR #1815 review)", () => {
    const packages = { ok: true, action: "manage", details: { total: 60, extensions: Array.from({ length: 60 }, (_, index) => ({ name: `p${index}`, version: "1.0.0", note: "x".repeat(1500) })) } };
    const manage = (options: Record<string, unknown>): { details: { extensions: unknown[] }; next_cursor?: string } => {
      setActiveCommandContext({ command: "package manage", args: [], options, pm_root: "/nonexistent-pm-root" });
      return JSON.parse(formatOutput(packages, { command: "package manage", json: true })) as { details: { extensions: unknown[] }; next_cursor?: string };
    };
    expect(manage({ offline: true, fix_managed_state: true }).details.extensions).toHaveLength(60);
    expect(manage({ offline: true, fix_managed_state: true }).next_cursor).toBeUndefined();
    expect(typeof manage({ offline: true }).next_cursor).toBe("string");
    // An override's leaf false beside the parent's true the lifecycle handler reads (recorded as its view) is a
    // write receipt, delivered whole (Codex review round 21 of PR #1815).
    const overridden: Record<string, unknown> = { offline: true, fixManagedState: false };
    Reflect.set(overridden, Symbol.for("pm.cliHandlerReadOptions"), { offline: true, fixManagedState: true });
    expect(manage(overridden).details.extensions).toHaveLength(60);
    expect(manage(overridden).next_cursor).toBeUndefined();
    const linked = { id: "pm-a", files: Array.from({ length: 60 }, (_, index) => ({ path: `src/${"p".repeat(1500)}-${index}.ts`, scope: "project" })) };
    setActiveCommandContext({ command: "files", args: ["pm-a"], options: { add: ["path=src/main.ts"], discover: true }, pm_root: "/nonexistent-pm-root" });
    const files = JSON.parse(formatOutput(linked, { command: "files", json: true })) as { files: unknown[]; next_cursor?: string };
    expect(files.files).toHaveLength(60);
    expect(files.next_cursor).toBeUndefined();
  });

  it("finalizes a declined extension handler's native discovery by the native branch rules (Codex review rounds 23 and 24 of PR #1815)", () => {
    const linked = { id: "pm-a", files: Array.from({ length: 60 }, (_, index) => ({ path: `src/${"p".repeat(1500)}-${index}.ts`, scope: "project" })) };
    const discover = (options: Record<string, unknown>): { files: unknown[]; next_cursor?: string } => {
      setActiveCommandContext({ command: "files discover", args: ["pm-a"], options, pm_root: "/nonexistent-pm-root" });
      return JSON.parse(formatOutput(linked, { command: "files discover", json: true })) as { files: unknown[]; next_cursor?: string };
    };
    setActiveExtensionCommands({ overrides: [], handlers: [{ layer: "project", name: "autolink", command: "files discover", run: () => ({}) }] } as never);
    try {
      // While the extension handler takes the path, every mutation option it receives counts: its note is a write
      // receipt, delivered whole.
      expect(discover({ note: "n" }).files).toHaveLength(60);
      expect(discover({ note: "n" }).next_cursor).toBeUndefined();
      // So is an apply it reads without discovery, which the native linked-file branch would ignore (round 24).
      expect(discover({ apply: true }).next_cursor).toBeUndefined();
      // It declined, and the native discovery ran as a preview (a note without apply): its rows page as a read.
      const preview: Record<string, unknown> = { note: "n" };
      Reflect.set(preview, Symbol.for("pm.dispatchNativeHandlerRuns"), true);
      expect(typeof discover(preview).next_cursor).toBe("string");
      // The native discovery with apply wrote: the receipt is delivered whole.
      const applied: Record<string, unknown> = { apply: true };
      Reflect.set(applied, Symbol.for("pm.dispatchNativeHandlerRuns"), true);
      expect(discover(applied).next_cursor).toBeUndefined();
    } finally {
      setActiveExtensionCommands(null);
    }
  });
});
