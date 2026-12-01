/**
 * pm-6vk110 (Codex review round 1): a deferred row collection is reduced only
 * when no other collection can move, so a command-scoped contract keeps its
 * declared flags while host rows and invocation detail shed first.
 */
import { describe, expect, it } from "vitest";
import { compactReadOutputToBudget } from "../../../../src/sdk/read-output-budget.js";
import type { PmReadOutputReceipt } from "../../../../src/sdk/read-output-contracts.js";

function rows(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}${index}-${"x".repeat(40)}`);
}

describe("deferred row compaction", () => {
  it("sheds every other collection before it trims a deferred one", () => {
    const source = () => ({ primary: rows("p", 40), secondary: rows("s", 10) });
    const deferred = compactReadOutputToBudget(
      source(),
      { estimated_tokens: 0 } as PmReadOutputReceipt,
      560,
      new Map(),
      "json",
      undefined,
      false,
      () => false,
      undefined,
      (path) => path === "primary",
    );
    // The secondary collection is cut to its floor before the primary loses a row.
    expect((deferred.secondary as string[]).length).toBe(1);
    expect((deferred.primary as string[]).length).toBeGreaterThan(1);
    // Negative control: without the deferral the larger primary collection is cut first.
    const plain = compactReadOutputToBudget(source(), { estimated_tokens: 0 } as PmReadOutputReceipt, 560, new Map(), "json");
    expect((plain.secondary as string[]).length).toBe(10);
    expect((plain.primary as string[]).length).toBeLessThan((deferred.primary as string[]).length + 10);
  });

  it("still trims a deferred collection when nothing else can move", () => {
    const compacted = compactReadOutputToBudget(
      { primary: rows("p", 40) },
      { estimated_tokens: 0 } as PmReadOutputReceipt,
      200,
      new Map(),
      "json",
      undefined,
      false,
      () => false,
      undefined,
      () => true,
    );
    expect((compacted.primary as string[]).length).toBeLessThan(40);
  });
});
