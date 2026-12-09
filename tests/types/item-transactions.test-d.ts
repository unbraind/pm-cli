/** Host-bound transaction identity and typed receipt contracts (pm-gh1597, pm-gh1598). */
import type { PmClient, ItemMutationPreviewValidation, CommitItemMutationsResult, ItemTransactionStatus, BulkItemMutation, BulkItemCreateDisposition, ItemTransactionPlan, ItemTransactionPlanMatch } from "../../src/sdk/index.js";
declare const client: PmClient;
declare const mutations: BulkItemMutation[];
const preview: Promise<ItemMutationPreviewValidation> = client.previewItemMutations({ transactionId: "id", mutations });
const commit: Promise<CommitItemMutationsResult> = client.commitItemMutations({ transactionId: "id", mutations });
const status: Promise<ItemTransactionStatus | undefined> = client.itemTransactions.status("id");
const recovery: Promise<ItemTransactionStatus> = client.itemTransactions.supersede("id", "new-id", { reason: "Replan" });
void [preview, commit, status, recovery];
// @ts-expect-error Bound clients do not accept per-batch tracker overrides.
void client.commitItemMutations({ transactionId: "id", mutations, pmRoot: "/another" });
// @ts-expect-error Bound clients retain the host author policy.
void client.previewItemMutations({ transactionId: "id", mutations, author: "another" });
// @ts-expect-error Retirement requires an explicit reason.
void client.itemTransactions.abandon("id", {});

/** Create ownership, dispositions and the typed replay plan (pm-gh1827, pm-gh1828, pm-gh1829). */
void client.commitItemMutations({ transactionId: "id", mutations, createConflict: "refuse" });
void client.previewItemMutations({ transactionId: "id", mutations, createConflict: "adopt" });
// A bound preview recovers an interrupted journal under its recorded compensation policy.
void client.previewItemMutations({ transactionId: "id", mutations, createCompensation: "delete" });
const recordedPrefix: string | undefined = ({} as ItemTransactionPlan).idPrefix;
void recordedPrefix;
// A journal recorded before the prefix was retained, or without a typed plan, omits them: both stay optional.
const optionalPrefix: undefined extends ItemTransactionPlan["idPrefix"] ? true : false = true;
const optionalPlan: undefined extends ItemTransactionStatus["plan"] ? true : false = true;
const omittedPrefix: Omit<ItemTransactionPlan, "idPrefix"> extends ItemTransactionPlan ? true : false = true;
const omittedPlan: Omit<ItemTransactionStatus, "plan"> extends ItemTransactionStatus ? true : false = true;
void [optionalPrefix, optionalPlan, omittedPrefix, omittedPlan];
// @ts-expect-error The create-conflict policy is a closed set.
void client.commitItemMutations({ transactionId: "id", mutations, createConflict: "merge" });
declare const committed: CommitItemMutationsResult;
const disposition: BulkItemCreateDisposition | undefined = committed.results["1-create-x"]?.disposition;
// The result exposes exactly the four dispositions, and omission stays valid for receipts recorded before them.
type ResultDisposition = NonNullable<CommitItemMutationsResult["results"][string]>["disposition"];
type ExactlyEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const exactDispositions: ExactlyEqual<ResultDisposition, "applied" | "reapplied" | "recovered" | "adopted" | undefined> = true;
void exactDispositions;
declare const receipt: ItemTransactionStatus;
const plan: ItemTransactionPlan | undefined = receipt.plan;
const match: Promise<ItemTransactionPlanMatch> = client.itemTransactions.match("id", mutations);
void [disposition, plan, match];
declare const matched: ItemTransactionPlanMatch;
if (matched.kind === "mismatch") {
  const reason: "no_plan" | "different_rows" = matched.reason;
  void reason;
} else {
  const order: number[] = matched.order;
  void order;
}
