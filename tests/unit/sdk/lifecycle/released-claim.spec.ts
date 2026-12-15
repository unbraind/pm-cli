import { describe, expect, it } from "vitest";
import { clearClaimOwnership, releasedClaimByOther, releasedClaimWarning, routedReleasedClaim, sameOwnership, sameReleasedClaim } from "../../../../src/sdk/lifecycle/released-claim.js";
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

  it("judges a routed close from what its field update found when that update changed ownership, unless another writer changed it first", () => {
    const holderA = { previous_assignee: "agent-a", previous_principal: "agent-a" };
    const found = { assignee: "agent-a", claim_principal: "agent-a" };
    const reassigned = { assignee: "agent-c", claim_principal: "agent-a" };
    // The close reports what it found itself, so an unassigned item or the closing principal's own claim gives no receipt.
    const judge = (left: object | undefined, closeFound: object | undefined, foundPrincipal = "agent-b", closePrincipal = foundPrincipal, foundOwnership: object = found) =>
      routedReleasedClaim({
        found: left === undefined ? undefined : foundOwnership,
        foundPrincipal,
        left,
        closeFound,
        closePrincipal,
        closeReleased: closeFound === undefined ? { previous_assignee: "close", previous_principal: "close" } : releasedClaimByOther(metadata(closeFound), closePrincipal),
      });
    // No field update ran, or the close was never reached: the close's own report stands.
    expect(judge(undefined, { assignee: "agent-c" })).toEqual({ released: { previous_assignee: "agent-c", previous_principal: "agent-c" }, closeReportStands: true });
    expect(judge(reassigned, undefined)).toEqual({ released: { previous_assignee: "close", previous_principal: "close" }, closeReportStands: true });
    // The close found what the field update left: the claim the update found is the one released.
    expect(judge(reassigned, { assignee: "agent-c", claim_principal: "agent-a" })).toEqual({ released: holderA, closeReportStands: false });
    expect(judge({}, {})).toEqual({ released: holderA, closeReportStands: false });
    expect(judge(found, found)).toEqual({ released: holderA, closeReportStands: true });
    // Another writer changed ownership in between: the claim the close found is the one released.
    expect(judge({}, { assignee: "agent-d", claim_principal: "agent-d" })).toEqual({ released: { previous_assignee: "agent-d", previous_principal: "agent-d" }, closeReportStands: true });
    // Codex reviews on PR #1862: an absent receipt does not hide a change, since ownership itself is compared. The
    // writer that assigned the item to the closing principal leaves it nothing to report, and the close found no
    // claim either.
    expect(judge({}, { assignee: "agent-b" })).toEqual({ released: undefined, closeReportStands: true });
    // A field update that unassigned a claimed item leaves the close nothing to release beyond what the update found.
    expect(judge({ assignee: "project team" }, { assignee: "project team" })).toEqual({ released: holderA, closeReportStands: false });
    // Codex reviews on PR #1862: each ownership is judged by the principal that found it. The field update's own
    // temporary assignment is no released claim when the close resolves another principal, and an item the field
    // update's principal held and cleared itself is not released by the close's.
    expect(judge({ assignee: "agent-a" }, { assignee: "agent-a" }, "agent-a", "agent-b", {})).toEqual({ released: undefined, closeReportStands: false });
    expect(judge({}, {}, "agent-a", "agent-b")).toEqual({ released: undefined, closeReportStands: true });
    // Greptile review on PR #1862: a field update that left ownership as it was released nothing itself, so the claim
    // is judged as the close found it, by the close's principal, whichever principal ran the field update.
    expect(judge(found, found, "agent-a", "agent-b")).toEqual({ released: holderA, closeReportStands: true });
    expect(judge(found, found, "agent-b", "agent-a")).toEqual({ released: undefined, closeReportStands: true });
    // The holder's own routed close reports nothing.
    expect(judge(reassigned, { assignee: "agent-c", claim_principal: "agent-a" }, "agent-a")).toEqual({ released: undefined, closeReportStands: true });
    expect(sameOwnership({ assignee: "agent-a", claim_principal: 7 }, { assignee: "agent-a" })).toBe(true);
    expect(sameOwnership({ assignee: "agent-a" }, { assignee: "agent-a", claim_principal: "agent-a" })).toBe(false);
    expect(sameReleasedClaim(undefined, undefined)).toBe(true);
    expect(sameReleasedClaim(holderA, { previous_assignee: "agent-d", previous_principal: "agent-d" })).toBe(false);
  });
});
