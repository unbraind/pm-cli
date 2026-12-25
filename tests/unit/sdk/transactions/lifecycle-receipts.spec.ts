/** The receipts of the single-item commands on the outcomes of a transaction's update and close rows (pm-dox5dd). */
import { describe, expect, it } from "vitest";
import { PmClient, WorkspaceTransactionInterruptedError, commitItemMutations, previewItemMutations, type BulkItemMutation, type CommitItemMutationsOptions } from "../../../../src/sdk/index.js";
import { runWorkflowPolicyAction } from "../../../../src/sdk/governance/workflow-policy.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

const released = { previous_assignee: "agent-a", previous_principal: "agent-a" };

/** Items another principal claimed, and a runner for batches of their closing principal. */
async function claimed(context: TempPmContext, titles: string[]) {
  const holder = new PmClient({ pmRoot: context.pmPath, author: "agent-a" });
  const closer = new PmClient({ pmRoot: context.pmPath, author: "agent-b" });
  const ids: string[] = [];
  for (const title of titles) {
    const { item } = await holder.create({ title, type: "Task", createMode: "progressive" } as never);
    await holder.claim(item.id);
    ids.push(item.id);
  }
  const commit = (transactionId: string, mutations: CommitItemMutationsOptions["mutations"], options: Partial<CommitItemMutationsOptions> = {}) =>
    commitItemMutations({ pmRoot: context.pmPath, author: "agent-b", transactionId, mutations, ...options });
  return { ids, closer, commit };
}

describe("receipts of transaction rows (pm-dox5dd)", () => {
  it("reports what the single command reports for the same closure, and nothing beside a plain edit", async () => {
    await withTempPmPath(async (context) => {
      const { ids: [closed, routed, single, edited], closer, commit } = await claimed(context, ["Closed", "Routed", "Single", "Edited"]);
      const alone = await closer.close(single!, "done", { validateClose: "warn" });
      expect(alone.follow_up?.missing).not.toEqual([]);
      const { results } = await commit("receipts", [
        { op: "close", id: closed!, reason: "done", options: { validateClose: "warn" } },
        { op: "update", id: routed!, options: { status: "closed", closeReason: "done", title: "Renamed" } },
        { op: "update", id: edited!, options: { priority: "1" } },
      ]);
      const [close, update, edit] = Object.values(results);
      const own = (text: string) => text.replaceAll(single!, closed!);
      expect(close).toEqual({
        id: closed, op: "close", released_claim: released,
        completion: { ...alone.completion, timestamp: expect.any(String), hint: own(alone.completion!.hint!) },
        follow_up: JSON.parse(own(JSON.stringify(alone.follow_up))) as unknown,
        warnings: alone.warnings.map(own),
      });
      expect(close!.warnings).toContain(`claim_released:${closed}:agent-a`);
      expect(update).toEqual({ id: routed, op: "update", released_claim: released, warnings: expect.arrayContaining([`claim_released:${routed}:agent-a`, "auto_routed_from_update_to_close"]) });
      expect(edit).toEqual({ id: edited, op: "update" });
    });
  });

  it("keeps a journaled receipt when the batch resumes, and claims none for a row it did not record", async () => {
    await withTempPmPath(async (context) => {
      const { ids: [first, second], commit } = await claimed(context, ["First", "Second"]);
      const mutations = [{ op: "close" as const, id: first!, reason: "done" }, { op: "update" as const, id: second!, options: { status: "closed", closeReason: "done" } }];
      const interrupted = (transition: string, step: number) => {
        let seen = 0;
        return { onTransition: (event: { transition: string }) => { if (event.transition === transition && ++seen === step) throw new WorkspaceTransactionInterruptedError("stopped"); } };
      };
      // The first row is recorded, the second is written but not recorded.
      await expect(commit("resumed", mutations, interrupted("step_applied", 2) as never)).rejects.toThrow("stopped");
      const resumed = await commit("resumed", mutations);
      expect(resumed.recovered).toBe(true);
      const [close, update] = Object.values(resumed.results);
      expect(close).toMatchObject({ id: first, op: "close", released_claim: released, completion: { source: "close_time" }, warnings: [`claim_released:${first}:agent-a`] });
      expect(update).toEqual({ id: second, op: "update" });
      // A finished batch replays exactly what it stored.
      expect(await commit("resumed", mutations)).toEqual(resumed);
    });
  });

  it.each<[string, BulkItemMutation, string[], string]>([
    ["an update", { op: "update", id: "", options: { status: "closed" } }, ["terminal_state_unchanged"], "open"],
    ["a close", { op: "close", id: "", reason: "done" }, [], "canceled"],
  ])("keeps the outcome of %s row that found its item closed when the batch resumes after a later row changed it", async (_name, row, warnings, status) => {
    await withTempPmPath(async (context) => {
      const { ids: [id], closer, commit } = await claimed(context, ["Closed"]);
      await closer.close(id!, "done");
      const mutations: BulkItemMutation[] = [{ ...row, id: id! }, { op: "update", id: id!, options: { status } }];
      await expect(commit("unchanged", mutations, { onTransition: ({ transition }) => { if (transition === "committing") throw new WorkspaceTransactionInterruptedError("stopped"); } })).rejects.toThrow("stopped");
      // A preview of the interrupted batch judges it as the resume does.
      await previewItemMutations({ pmRoot: context.pmPath, author: "agent-b", transactionId: "unchanged", mutations });
      const resumed = await commit("unchanged", mutations);
      const [first] = Object.values(resumed.results);
      expect(first).toMatchObject({ id, op: row.op });
      expect(first!.warnings ?? []).toEqual(expect.arrayContaining(warnings));
      expect((await closer.get(id!)).item.status).toBe(status);
    });
  });

  it("reports the closure of a row that also releases the assignment", async () => {
    await withTempPmPath(async (context) => {
      const { ids: [id], commit } = await claimed(context, ["Released"]);
      const global = { path: context.pmPath };
      await runWorkflowPolicyAction("policy-put", "release", { definition: { id: "release", description: "Reviewed releases.", effect: "warn", subject: { operations: ["release"] }, rule: { kind: "authors", authors: ["reviewer"] } } }, global);
      const { results } = await commit("released", [{ op: "close", id: id!, reason: "done", options: { releaseAssignment: true } }]);
      expect(Object.values(results)).toEqual([expect.objectContaining({ id, op: "close", released_claim: released, completion: expect.objectContaining({ source: "close_time" }) })]);
      const claimer = new PmClient({ pmRoot: context.pmPath, author: "agent-b" });
      const { release } = await claimer.close((await claimer.create({ title: "Alone", type: "Task", createMode: "progressive" } as never)).item.id, "done", { releaseAssignment: true });
      expect(Object.values(results)[0]!.warnings).toEqual(expect.arrayContaining(release.warnings ?? []));
    });
  });

  it("closes a canceled item, and leaves one that is closed as it is (GH-1904)", async () => {
    await withTempPmPath(async (context) => {
      const { ids: [canceled, closed], closer, commit } = await claimed(context, ["Canceled", "Closed"]);
      await closer.update(canceled!, { status: "canceled", closeReason: "First", force: true });
      await closer.close(closed!, "First", { force: true });
      const { results } = await commit("terminal", [{ op: "close", id: canceled!, reason: "Second" }, { op: "close", id: closed!, reason: "Second" }]);
      expect(Object.values(results)).toEqual([expect.objectContaining({ id: canceled, completion: expect.objectContaining({ source: "close_time" }) }), { id: closed, op: "close" }]);
      expect((await closer.get(canceled!)).item).toMatchObject({ status: "closed", close_reason: "Second" });
      expect((await closer.get(closed!)).item).toMatchObject({ status: "closed", close_reason: "First" });
    });
  });

  it("prints the receipts of pm item complete with a transaction id", async () => {
    await withTempPmPath(async (context) => {
      const { ids: [id] } = await claimed(context, ["Completed"]);
      const completed = context.runCli(["item", "complete", id!, "done", "--transaction-id", "complete-1", "--author", "agent-b", "--json"], { expectJson: true });
      expect(completed.code, completed.stderr).toBe(0);
      const outcomes = Object.values((completed.json as { results: Record<string, { op: string }> }).results);
      expect(outcomes.find((outcome) => outcome.op === "close")).toMatchObject({ released_claim: released, completion: { source: "close_time" }, warnings: expect.arrayContaining([`claim_released:${id}:agent-a`]) });
    });
  });
});
