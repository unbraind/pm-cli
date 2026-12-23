/** @module sdk/merge/tracker-report Reports the merge receipts of a selected tracker, wherever the command runs. */
import { resolvePmRoot } from "../../core/store/paths.js";
import type { GlobalOptions } from "../../core/shared/command-types.js";
import { resolvePmCommandScopeArgs } from "../command-line.js";
import { findGitWorkspaceRoot } from "./install.js";
import { describeMergeReceiptEvidence, inspectMergeReceiptEvidence, runMergeReceiptEvidenceReport, type MergeReceiptEvidenceReport } from "./receipts.js";

/**
 * Report merge receipt evidence for the tracker the caller selected, from that tracker's own repository: the evidence
 * `pm health` and `pm validate` count there. Without a selected tracker, the working directory is reported.
 */
export async function runScopedMergeReceiptReport(options: { includeReconciled?: boolean }, global: GlobalOptions): Promise<MergeReceiptEvidenceReport> {
  if (resolvePmCommandScopeArgs(global)[0] !== "--pm-path") return runMergeReceiptEvidenceReport(options);
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  const evidence = await inspectMergeReceiptEvidence((await findGitWorkspaceRoot(pmRoot)) ?? pmRoot, { ...options, includeLossless: true, pmRoot });
  return describeMergeReceiptEvidence(evidence);
}
