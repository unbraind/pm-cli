import { describe, expect, it } from "vitest";
import { clearClaimOwnership, reassignedOwnership, releasedClaimByOther, releasedClaimWarning } from "../../../../src/sdk/lifecycle/released-claim.js";
import type { ItemMetadata } from "../../../../src/types/index.js";

function metadata(fields: Partial<ItemMetadata>): ItemMetadata {
  return { id: "pm-a1", title: "t", status: "in_progress", ...fields } as ItemMetadata;
}

describe("released claim rule (GH-1851)", () => {
  it("reports nothing for an unassigned item, whatever claim principal it still carries", () => {
    expect(releasedClaimByOther(metadata({}), "agent-b")).toBeUndefined();
    expect(releasedClaimByOther(metadata({ assignee: "  " }), "agent-b")).toBeUndefined();
    expect(releasedClaimByOther(metadata({ claim_principal: "agent-a" }), "agent-b")).toBeUndefined();
  });

  it("judges the holder as pm claim does: the claim principal, else the assignee", () => {
    expect(releasedClaimByOther(metadata({ assignee: "agent-a", claim_principal: "principal-a" }), "principal-a")).toBeUndefined();
    expect(releasedClaimByOther(metadata({ assignee: "agent-a", claim_principal: "principal-a" }), "agent-a")).toEqual({
      previous_assignee: "agent-a",
      previous_principal: "principal-a",
    });
    expect(releasedClaimByOther(metadata({ assignee: "agent-a", claim_principal: " " }), "agent-a")).toBeUndefined();
    expect(releasedClaimByOther(metadata({ assignee: "agent-a" }), "agent-b")).toEqual({
      previous_assignee: "agent-a",
      previous_principal: "agent-a",
    });
  });

  it("redacts credentials an identity carries before the receipt reports it", () => {
    const receipt = releasedClaimByOther(metadata({ assignee: "https://user:hunter2@example.test/agent" }), "agent-b");
    expect(JSON.stringify(receipt)).not.toContain("hunter2");
    expect(releasedClaimWarning("pm-a1", { previous_assignee: "agent-a", previous_principal: "agent-a" })).toBe("claim_released:pm-a1:agent-a");
  });

  it("clears only the ownership fields present and names them", () => {
    const both = metadata({ assignee: "agent-a", claim_principal: "principal-a" });
    expect(clearClaimOwnership(both)).toEqual(["assignee", "claim_principal"]);
    expect(both).not.toHaveProperty("assignee");
    expect(both).not.toHaveProperty("claim_principal");
    const principalOnly = metadata({ claim_principal: "principal-a" });
    expect(clearClaimOwnership(principalOnly)).toEqual(["claim_principal"]);
    expect(clearClaimOwnership(metadata({}))).toEqual([]);
  });

  it("counts only a new, non-empty assignee as a reassignment, the caller's own takeover", () => {
    const before = { assignee: "agent-a" };
    expect(reassignedOwnership(before, { assignee: "agent-c" })).toBe(true);
    expect(reassignedOwnership({}, { assignee: "agent-c" })).toBe(true);
    // Unsetting, blanking or repeating the assignee releases the claim the update found.
    expect(reassignedOwnership(before, {})).toBe(false);
    expect(reassignedOwnership(before, { assignee: "  " })).toBe(false);
    expect(reassignedOwnership(before, { assignee: "agent-a" })).toBe(false);
  });
});
