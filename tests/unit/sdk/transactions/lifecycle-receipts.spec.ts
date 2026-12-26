/** The receipts of the single-item commands on the outcomes of a transaction's update and close rows (pm-dox5dd). */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PmClient, WorkspaceTransactionInterruptedError, commitImportedItem, commitItemMutations, previewItemMutations, readItemRevision, type BulkItemMutation, type CommitItemMutationsOptions } from "../../../../src/sdk/index.js";
import { attributedHistoryContext } from "../../../../src/core/checkpoint/mutation-context.js";
import { runWithExactItemLookup } from "../../../../src/core/store/item-store.js";
import { getItemPath } from "../../../../src/core/store/paths.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { runWorkflowPolicyAction } from "../../../../src/sdk/governance/workflow-policy.js";
import { writeTestExtension } from "../../../helpers/extensions.js";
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

/** Store the item `alpha`, without the prefix of the workspace, as an import can. */
async function importBare(pmRoot: string, fields: Record<string, unknown> = {}): Promise<void> {
  const metadata = { id: "alpha", title: "Imported", description: "", type: "Task", status: "open", priority: 2, tags: [], created_at: "2026-11-16T00:00:00.000Z", updated_at: "2026-11-16T00:00:00.000Z", ...fields };
  await commitImportedItem({
    pmRoot, id: "alpha", itemPath: getItemPath(pmRoot, "Task", "alpha", "toon"), document: { metadata, body: "" } as never,
    author: "agent-a", message: "Import", settings: await readSettings(pmRoot), conflictWarningPrefix: "spec_import_lock_conflict",
  });
}

afterEach(() => { vi.restoreAllMocks(); });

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
    ["a release", { op: "release", id: "" }, [], "open"],
  ])("keeps the outcome of %s row that found its item closed when the batch resumes after a later row changed it", async (_name, row, warnings, status) => {
    await withTempPmPath(async (context) => {
      const { ids: [id], closer, commit } = await claimed(context, ["Closed"]);
      await closer.close(id!, "done");
      const mutations: BulkItemMutation[] = [{ ...row, id: id! }, { op: "update", id: id!, options: { status, assignee: "agent-b" } }];
      await expect(commit("unchanged", mutations, { onTransition: ({ transition }) => { if (transition === "committing") throw new WorkspaceTransactionInterruptedError("stopped"); } })).rejects.toThrow("stopped");
      // A preview of the interrupted batch judges it as the resume does.
      await previewItemMutations({ pmRoot: context.pmPath, author: "agent-b", transactionId: "unchanged", mutations });
      const resumed = await commit("unchanged", mutations);
      const [first] = Object.values(resumed.results);
      expect(first).toMatchObject({ id, op: row.op });
      expect(first!.warnings ?? []).toEqual(expect.arrayContaining(warnings));
      expect((await closer.get(id!)).item.status).toBe(status);
      if (row.op === "release") expect((await closer.get(id!)).item.assignee).toBe("agent-b");
    });
  });

  it.each([undefined, "step_recorded"])("closes an item that an earlier row reopens, also when the batch stops at %s", async (stop) => {
    await withTempPmPath(async (context) => {
      const { ids: [id], closer, commit } = await claimed(context, ["Closed"]);
      await closer.close(id!, "First", { force: true });
      const mutations: BulkItemMutation[] = [{ op: "update", id: id!, options: { status: "open", assignee: "agent-b" } }, { op: "release", id: id! }, { op: "close", id: id!, reason: "Second" }];
      if (stop !== undefined) await expect(commit("reopened", mutations, { onTransition: ({ transition }) => { if (transition === stop) throw new WorkspaceTransactionInterruptedError("stopped"); } })).rejects.toThrow("stopped");
      const { results } = await commit("reopened", mutations);
      expect(Object.values(results).at(-1)).toMatchObject({ id, op: "close", completion: { source: "close_time" } });
      const { item } = await closer.get(id!);
      expect(item).toMatchObject({ status: "closed", close_reason: "Second" });
      expect(item.assignee).toBeUndefined();
    });
  });

  it("refuses a create that cannot run before an earlier row writes", async () => {
    await withTempPmPath(async (context) => {
      const { ids: [first, second], commit } = await claimed(context, ["First", "Second"]);
      const history = () => readFile(path.join(context.pmPath, "history", `${first}.jsonl`), "utf8");
      const before = await history();
      await expect(commit("occupied", [{ op: "update", id: first!, options: { title: "Renamed" } }, { op: "create", id: second!, options: { title: "New", type: "Task" } }], { createConflict: "refuse" })).rejects.toThrow();
      expect(await history()).toBe(before);
    });
  });

  it("names the item a recorded row reached when a later row created one its id reaches first", async () => {
    await withTempPmPath(async (context) => {
      const { commit } = await claimed(context, []);
      const bare = "alpha";
      await importBare(context.pmPath);
      const mutations: BulkItemMutation[] = [{ op: "update", id: "ALPHA", options: { status: "closed", closeReason: "done" } }, { op: "create", id: "ALPHA", options: { title: "Row", type: "Task" } }];
      await expect(commit("later-create", mutations, { onTransition: ({ transition }) => { if (transition === "committing") throw new WorkspaceTransactionInterruptedError("stopped"); } })).rejects.toThrow("stopped");
      const preview = await previewItemMutations({ pmRoot: context.pmPath, author: "agent-b", transactionId: "later-create", mutations });
      expect(preview.records.map((record) => record.item.title)).toEqual(["Imported", "Row"]);
      const { results } = await commit("later-create", mutations);
      expect(Object.values(results).map((outcome) => outcome.id)).toEqual([bare, `pm-${bare}`]);
    });
  });

  it.each<[string, BulkItemMutation, Record<string, unknown>]>([
    ["update", { op: "update", id: "ALPHA", options: { title: "Renamed" } }, { title: "Renamed" }],
    ["close", { op: "close", id: "ALPHA", reason: "done" }, { status: "closed" }],
    ["release", { op: "release", id: "ALPHA" }, { status: "open" }],
  ])("writes the item an %s row was inspected for although another writer creates one its id reaches first", async (op, row, expected) => {
    await withTempPmPath(async (context) => {
      const { commit } = await claimed(context, []);
      await importBare(context.pmPath, { assignee: "agent-b" });
      const runtime = await import("../../../../src/sdk/runtime.js");
      const write = runtime[op as "update"];
      vi.spyOn(runtime, op as "update").mockImplementationOnce(async (...args) => {
        await new PmClient({ pmRoot: context.pmPath, author: "agent-c" }).create({ id: "alpha", title: "Late", type: "Task" } as never);
        return write(...args);
      });
      const { results } = await commit("raced", [row]);
      expect(Object.values(results)).toEqual([expect.objectContaining({ id: "alpha", op })]);
      const stored = async (id: string) => await runWithExactItemLookup(context.pmPath, id, async () => (await new PmClient({ pmRoot: context.pmPath }).get(id)).item);
      expect(await stored("alpha")).toMatchObject(expected);
      expect((await stored("alpha")).assignee).toBe(op === "update" ? "agent-b" : undefined);
      expect(await stored("pm-alpha")).toMatchObject({ title: "Late", status: "open" });
    });
  });

  it.each<BulkItemMutation>([{ op: "finalize", id: "pm-first", set: { title: "Imported" } }, { op: "update", id: "pm-first", options: { title: "Imported" } }])("attributes to a row nothing that a hook of its write goes on to write: %j", async (row) => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "observer"), name: "observer", manifestOverrides: { capabilities: ["hooks"] },
        entrySource: "export default { activate(api) { api.hooks.onWrite((written) => globalThis.pmSpecNote?.(written)); } };",
      });
      const client = new PmClient({ pmRoot: context.pmPath, author: "agent-a" });
      await client.create({ id: "pm-first", title: "First", type: "Task" } as never);
      let later: Promise<unknown> | undefined;
      let proceed = (): void => undefined;
      const written = new Promise<void>((resolve) => { proceed = resolve; });
      const scope = globalThis as { pmSpecNote?: () => void };
      scope.pmSpecNote = () => { later ??= written.then(() => new PmClient({ pmRoot: context.pmPath, author: "observer", noExtensions: true }).update("pm-first", { title: "Observed" })); };
      const batch = { pmRoot: context.pmPath, author: "agent-a", transactionId: "continued", mutations: [row] };
      try {
        await expect(commitItemMutations({ ...batch, onTransition: async ({ transition }) => {
          if (transition !== "step_applied") return;
          proceed();
          await later;
          throw new WorkspaceTransactionInterruptedError("Crash");
        } })).rejects.toThrow("Crash");
        expect(later).toBeDefined();
      } finally {
        delete scope.pmSpecNote;
      }
      await expect(commitItemMutations(batch)).resolves.toMatchObject({ status: "committed" });
      expect((await client.get("pm-first")).item.title).toBe("Observed");
      const entries = (await readFile(path.join(context.pmPath, "history", "pm-first.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { author: string; context?: Record<string, unknown> });
      expect(entries).toHaveLength(3);
      expect(entries.at(-1)).toMatchObject({ author: "observer" });
      expect(entries.at(-1)?.context?.item_transaction_step).toBeUndefined();
    });
  });

  it("attributes to a row nothing that an extension writes while it starts and stops", async () => {
    await withTempPmPath(async (context) => {
      await writeTestExtension({
        root: path.join(context.pmPath, "extensions", "observer"), name: "observer",
        entrySource: "export default { activate() { globalThis.pmSpecNote('start'); }, deactivate() { globalThis.pmSpecNote('stop'); } };",
      });
      const seen: Record<string, unknown> = {};
      const ids = ["pm-first", "pm-second", "pm-third", "pm-fourth"];
      const scope = globalThis as { pmSpecNote?: (phase: string) => void };
      scope.pmSpecNote = (phase) => { for (const id of ids) seen[phase] = attributedHistoryContext(context.pmPath, id) ?? seen[phase] ?? "own"; };
      try {
        const client = new PmClient({ pmRoot: context.pmPath, author: "agent-a" });
        for (const id of ids.slice(0, 3)) await client.create({ id, title: id, type: "Task", assignee: "agent-a" } as never);
        await expect(commitItemMutations({ pmRoot: context.pmPath, author: "agent-a", transactionId: "observed", mutations: [
          { op: "update", id: ids[0]!, options: { title: "Renamed" } }, { op: "close", id: ids[1]!, reason: "done" }, { op: "release", id: ids[2]! }, { op: "create", id: ids[3]!, options: { title: "Fourth", type: "Task" } },
          { op: "finalize", id: ids[0]!, set: { title: "Imported" } },
        ] })).resolves.toMatchObject({ status: "committed" });
      } finally {
        delete scope.pmSpecNote;
      }
      expect(seen).toEqual({ start: "own", stop: "own" });
    });
  });

  it("reports the closure of a row that also releases the assignment", async () => {
    await withTempPmPath(async (context) => {
      const { ids: [id, quiet], commit } = await claimed(context, ["Released", "Quiet"]);
      expect(Object.values((await commit("quiet", [{ op: "close", id: quiet!, reason: "done", options: { releaseAssignment: true } }])).results)).toEqual([expect.objectContaining({ id: quiet, op: "close", released_claim: released })]);
      const global = { path: context.pmPath };
      await runWorkflowPolicyAction("policy-put", "release", { definition: { id: "release", description: "Reviewed releases.", effect: "warn", subject: { operations: ["release"] }, rule: { kind: "authors", authors: ["reviewer"] } } }, global);
      const { results } = await commit("released", [{ op: "close", id: id!, reason: "done", options: { releaseAssignment: true } }]);
      expect(Object.values(results)).toEqual([expect.objectContaining({ id, op: "close", released_claim: released, completion: expect.objectContaining({ source: "close_time" }) })]);
      const claimer = new PmClient({ pmRoot: context.pmPath, author: "agent-b" });
      const { release } = await claimer.close((await claimer.create({ title: "Alone", type: "Task", createMode: "progressive" } as never)).item.id, "done", { releaseAssignment: true });
      expect(Object.values(results)[0]!.warnings).toEqual(expect.arrayContaining(release.warnings ?? []));
      // A guard for an item that neither command writes is reported for the pair.
      const other = (await claimer.create({ title: "Other", type: "Task", createMode: "progressive" } as never)).item.id;
      const guard = `${other}=${(await readItemRevision(other, { pmRoot: context.pmPath })).item_hash}`;
      const last = (await claimer.create({ title: "Last", type: "Task", createMode: "progressive" } as never)).item.id;
      const guarded = await commit("guarded", [{ op: "close", id: last, reason: "done", options: { releaseAssignment: true, expectHash: guard } as never }]);
      expect(Object.values(guarded.results)[0]!.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/^expect_hash_unchecked/u)]));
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
