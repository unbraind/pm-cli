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
import { missingRequiredSchemaFields } from "../../core/item/item-format.js";
import type { RuntimeFieldDefinitionResolved } from "../../core/schema/runtime-schema.js";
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

/** Whether two released-claim receipts name the same holder, both absent included. */
export function sameReleasedClaim(left: ReleasedClaimReceipt | undefined, right: ReleasedClaimReceipt | undefined): boolean {
  return left?.previous_assignee === right?.previous_assignee && left?.previous_principal === right?.previous_principal;
}

/** Whether two ownership snapshots hold the same assignee and claim principal, both absent included. */
export function sameOwnership(left: ClaimOwnership, right: ClaimOwnership): boolean {
  const value = (field: unknown): string | undefined => (typeof field === "string" ? field : undefined);
  return value(left.assignee) === value(right.assignee) && value(left.claim_principal) === value(right.claim_principal);
}

/**
 * The claim an update routed to close released. The field update that runs
 * before the close may write the assignee, so a claim it replaced or removed
 * is judged as that update found it under its own lock, when the close found
 * the ownership the field update left. Otherwise the close cleared the claim
 * it found: a field update that left ownership as it was released nothing
 * itself, and another writer may have changed ownership in between. Each is
 * judged by the principal that found it, since the field update and the close
 * each resolve their own (Codex and Greptile reviews on PR #1862).
 * `closeReportStands` says whether that is the claim the close judged itself,
 * so its own report (which a refusal fits to its byte limit) can stand.
 */
export function routedReleasedClaim(params: {
  /** The ownership the field update found under its lock, before it wrote anything. */
  found: ClaimOwnership | undefined;
  /** The principal the field update resolved. */
  foundPrincipal: string;
  /** The ownership the field update left. */
  left: ClaimOwnership | undefined;
  /** The ownership the close found under its own lock, before clearing it. */
  closeFound: ClaimOwnership | undefined;
  /** The principal the close resolved. */
  closePrincipal: string;
  /** The claim the close reported, which stands when no field update ran. */
  closeReleased: ReleasedClaimReceipt | undefined;
}): { released: ReleasedClaimReceipt | undefined; closeReportStands: boolean } {
  if (params.found === undefined || params.left === undefined || params.closeFound === undefined) return { released: params.closeReleased, closeReportStands: true };
  const closeOwn = releasedClaimByOther(params.closeFound, params.closePrincipal);
  const fieldUpdateChangedOwnership = !sameOwnership(params.found, params.left);
  const released = fieldUpdateChangedOwnership && sameOwnership(params.left, params.closeFound) ? releasedClaimByOther(params.found, params.foundPrincipal) : closeOwn;
  return { released, closeReportStands: sameReleasedClaim(released, closeOwn) };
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

/**
 * Clear the ownership of an item an update leaves canceled. An assignee the update supplied through a schema field the
 * item type requires stays, since no read accepts the item without that value; the canceler's own claim is still cleared.
 */
export function clearCanceledOwnership(metadata: ItemMetadata, suppliedAssignee: unknown, definitions: readonly RuntimeFieldDefinitionResolved[]): string[] {
  const cleared = clearClaimOwnership(metadata);
  if (suppliedAssignee !== undefined && missingRequiredSchemaFields({ ...metadata }, definitions, metadata.type).some((definition) => definition.metadata_key === "assignee")) {
    metadata.assignee = String(suppliedAssignee);
  }
  return cleared;
}
