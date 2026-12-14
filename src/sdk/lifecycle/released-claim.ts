/**
 * @module sdk/lifecycle/released-claim
 *
 * One rule for what a terminal transition does to a claim (GH-1851). Close,
 * close many, the SDK close path, an update routed to close and an update to
 * the canceled status all clear the item's ownership through
 * {@link clearClaimOwnership}, and report the claim they cleared from another
 * principal through {@link releasedClaimByOther}, judged by the holder rule pm
 * claim uses.
 */
import { redactOptionalIdentityCredentials } from "../../core/shared/url-credentials.js";
import type { ItemMetadata } from "../../types/index.js";
import type { ReleasedClaimReceipt } from "../lifecycle-policy.js";

/**
 * The claim a terminal transition is about to clear when another principal
 * holds it. The holder is claim_principal, else the assignee, as pm claim
 * reads it. A transition by the holder itself, or of an unassigned item,
 * releases nothing worth reporting.
 */
export function releasedClaimByOther(metadata: ClaimOwnership, transitionPrincipal: string): ReleasedClaimReceipt | undefined {
  const assignee = typeof metadata.assignee === "string" ? metadata.assignee : "";
  if (assignee.trim().length === 0) return undefined;
  const holder = (typeof metadata.claim_principal === "string" ? metadata.claim_principal.trim() : "") || assignee;
  if (holder === transitionPrincipal) return undefined;
  return { previous_assignee: redactOptionalIdentityCredentials(assignee), previous_principal: redactOptionalIdentityCredentials(holder) };
}

/** The ownership fields the holder rule reads, from an item or from a snapshot taken before a mutation. */
export type ClaimOwnership = {
  /** The item's assignee, the holder when no claim principal is recorded. */
  readonly assignee?: unknown;
  /** The principal that claimed the item, which decides the holder when present. */
  readonly claim_principal?: unknown;
};

/**
 * Whether a mutation reassigned the item to a new, non-empty assignee: the
 * caller's own takeover, which a terminal transition does not report as a
 * released claim. Unsetting the assignee, or repeating the one it had, is no
 * reassignment.
 */
export function reassignedOwnership(before: ClaimOwnership, after: ClaimOwnership): boolean {
  return typeof after.assignee === "string" && after.assignee.trim().length > 0 && after.assignee !== before.assignee;
}

/** The warning that reports a released claim, so text output prints it too. */
export function releasedClaimWarning(id: string, receipt: ReleasedClaimReceipt): string {
  return `claim_released:${id}:${receipt.previous_assignee}`;
}

/** Clear the item's ownership, the assignee and its claim principal, and name the fields cleared. */
export function clearClaimOwnership(metadata: ItemMetadata): string[] {
  const cleared = (["assignee", "claim_principal"] as const).filter((key) => metadata[key] !== undefined);
  for (const key of cleared) delete metadata[key];
  return [...cleared];
}
