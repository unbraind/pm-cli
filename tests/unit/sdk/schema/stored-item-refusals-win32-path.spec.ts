import { describe, expect, it, vi } from "vitest";

// Windows reads a backslash as a separator; the refusal must still read the scan's `<folder>/<file>` names alike.
vi.mock("node:path", async () => {
  const actual = await vi.importActual<typeof import("node:path")>("node:path");
  return { default: actual.win32, ...actual.win32 };
});

const { refuseUnreadableStoredItems } = await import("../../../../src/sdk/schema/stored-item-refusals.js");

/** The context of the refusal a call throws. */
function thrown(run: () => unknown): { required?: string; nextSteps?: string[]; details?: unknown } {
  try {
    run();
  } catch (error) {
    return (error as { context: { required?: string; nextSteps?: string[]; details?: unknown } }).context;
  }
  throw new Error("expected a refusal");
}

describe("stored-item refusals under Windows path rules (GH-1865)", () => {
  it("names an entry from the scan's POSIX path whatever the platform's separator", () => {
    const counted = thrown(() => refuseUnreadableStoredItems("b@h", [{ path: "tasks/ref:\\v1:a.toon", reason: "b@h is not allowed" }]));
    expect(counted.required).toBe("ref:\\v1:a must still be read once the field is registered as defined.");
    expect(JSON.stringify(counted.details)).toContain("ref:\\\\v1:a");
  });
});
