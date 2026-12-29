/**
 * The expected and actual result of active work outlive the evidence that a closure stores in the same fields: a read
 * of the closed item shows them and a return to active work brings them back (pm-tfqxgq).
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { followRecordedFields } from "../../../../src/core/history/replay.js";
import { resolveRuntimeStatusRegistry } from "../../../../src/core/schema/runtime-schema.js";
import { SETTINGS_DEFAULTS } from "../../../../src/core/shared/constants.js";
import { trackerScopeArgs } from "../../../../src/core/store/paths.js";
import { renderPmCommand } from "../../../../src/sdk/command-line.js";
import { runClose } from "../../../../src/sdk/lifecycle/close.js";
import { runCopy } from "../../../../src/sdk/lifecycle/copy.js";
import { resultsBeforeEnd } from "../../../../src/sdk/lifecycle/terminal-evidence.js";
import { runGet, type GetOptions } from "../../../../src/sdk/query/get.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import type { HistoryEntry, HistoryPatchOp } from "../../../../src/types/index.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

const REPORTED = { expected_result: "Every row is listed", actual_result: "The last row is missing" };
const EVIDENCE = { resolution: "Fixed the limit", expectedResult: "The regression passes", actualResult: "12 of 12 rows" };
const PROVEN = { expected_result: EVIDENCE.expectedResult, actual_result: EVIDENCE.actualResult };

/** An Issue that was created with the results of its defect. */
async function withIssue(run: (scope: { context: TempPmContext; client: PmClient; id: string; close: (options?: object, reason?: string) => Promise<unknown>; get: (options?: GetOptions) => ReturnType<typeof runGet> }) => Promise<void>): Promise<void> {
  await withTempPmPath(async (context) => {
    const client = new PmClient({ pmRoot: context.pmPath });
    const { id } = (await client.create({ title: "Rows are missing", type: "Issue", expectedResult: REPORTED.expected_result, actualResult: REPORTED.actual_result, createMode: "progressive" } as never)).item;
    await run({
      context, client, id,
      close: (options = EVIDENCE, reason = "Fixed") => runClose(id, reason, options, { path: context.pmPath }),
      get: (options) => runGet(id, { path: context.pmPath }, options),
    });
  });
}

describe("the results an item held before it was closed", () => {
  it("come back with an update to active work, which names what it cleared and what returned", async () => {
    await withIssue(async ({ client, id, close, get }) => {
      await close();
      expect((await get()).item).toMatchObject({ status: "closed", ...PROVEN });
      const updated = await client.update(id, { status: "open" });
      expect(updated.item).toMatchObject({ status: "open", ...REPORTED });
      expect(updated.changed_fields).toEqual(expect.arrayContaining(["expected_result", "actual_result", "resolution"]));
      expect(updated.warnings).toEqual([
        expect.stringMatching(/^terminal_evidence_cleared:[^:]+:closed_at,completed_at,close_reason,resolution,expected_result,actual_result:/u),
        `earlier_results_restored:${id}:expected_result,actual_result:the item holds again what its history records before it ended`,
      ]);
      // A second round starts from the same defect.
      await close({ ...EVIDENCE, expectedResult: "Second proof" });
      expect((await client.update(id, { status: "open" })).item).toMatchObject(REPORTED);
    });
  });

  it("come back with a reopen, whose receipt keeps the evidence and asks for no new expectation", async () => {
    await withIssue(async ({ client, id, close }) => {
      await close();
      const reopened = await client.reopen(id, "It happened again");
      expect(reopened.item).toMatchObject({ status: "open", ...REPORTED });
      expect(reopened).not.toHaveProperty("recovery");
      expect(reopened.recurrence.previous_terminal).toMatchObject(PROVEN);
      expect(reopened.warnings).toEqual([expect.stringMatching(/^earlier_results_restored:/u)]);

      // What the caller gives with the reopen wins, and only the other result returns.
      await close();
      const replanned = await client.reopen(id, "Once more", { expectedResult: "Also with 13 rows" });
      expect(replanned.item).toMatchObject({ expected_result: "Also with 13 rows", actual_result: REPORTED.actual_result });
      expect(replanned.warnings).toEqual([expect.stringMatching(/^earlier_results_restored:[^:]+:actual_result:/u)]);
      await close();
      const unset = await client.update(id, { status: "open", unset: ["expected-result"] });
      expect(unset.item).toMatchObject({ actual_result: REPORTED.actual_result });
      expect(unset.item).not.toHaveProperty("expected_result");
    });
  });

  it("stay on an item whose closure gave no results, and evidence without an earlier value goes", async () => {
    await withIssue(async ({ context, client, id, close, get }) => {
      await close({ resolution: "Fixed" });
      expect(await get()).not.toHaveProperty("results_before_close");
      const kept = await client.update(id, { status: "open" });
      expect(kept.item).toMatchObject(REPORTED);
      expect(kept.warnings).toEqual([expect.stringMatching(/^terminal_evidence_cleared:[^:]+:closed_at,completed_at,close_reason,resolution:/u)]);

      const task = (await client.create({ title: "Plain work", type: "Task", createMode: "progressive" } as never)).item.id;
      await runClose(task, "Done", EVIDENCE, { path: context.pmPath });
      expect(await runGet(task, { path: context.pmPath })).not.toHaveProperty("results_before_close");
      const reopened = await client.reopen(task, "Again");
      for (const field of ["expected_result", "actual_result"]) expect(reopened.item).not.toHaveProperty(field);
      expect(reopened.recovery).toMatchObject({ missing: ["expected_result"] });
    });
  });

  it("let a reopened Issue pass the assurance for active Issues without a repair by hand", async () => {
    await withIssue(async ({ client, id, close, get }) => {
      await close();
      const missing = async () => (await client.list({ status: "open", type: "Issue", fields: "id,expected_result" } as never)).items.filter((row) => !(row as { expected_result?: string }).expected_result);
      await client.update(id, { status: "in_progress" });
      expect(await missing()).toEqual([]);
      expect((await get({ full: true })).item).toMatchObject(REPORTED);
    });
  });

  it("return after a cancellation and after an end in two steps, and go to a copy of the ended item", async () => {
    await withIssue(async ({ context, client, id, close }) => {
      await client.update(id, { status: "canceled", closeReason: "Not now", actualResult: "Nobody asked" });
      await close();
      const copied = (await runCopy(id, {}, { path: context.pmPath })).item;
      expect(copied).toMatchObject({ status: "open", ...REPORTED });
      for (const field of ["closed_at", "completed_at", "close_reason", "resolution"]) expect(copied).not.toHaveProperty(field);
      // Moving between two ended states returns nothing.
      expect((await client.update(id, { status: "canceled" })).item).toMatchObject(PROVEN);
      expect((await client.update(id, { status: "open" })).item).toMatchObject(REPORTED);
    });
  });
});

describe("results_before_close of pm get", () => {
  it("shows what the closure replaced, by selection, depth and version, and only on an ended item", async () => {
    await withIssue(async ({ context, close, get, id }) => {
      expect(await get()).not.toHaveProperty("results_before_close");
      expect(await get({ fields: "id,results_before_close" })).toEqual({ item: { id } });
      await close({ actualResult: "12 of 12 rows" });
      expect(await get()).toMatchObject({ results_before_close: { actual_result: REPORTED.actual_result } });
      expect((await get({ depth: "full" })).results_before_close).toEqual({ actual_result: REPORTED.actual_result });
      expect(await get({ fields: "results_before_close" })).toEqual({ item: { id }, results_before_close: { actual_result: REPORTED.actual_result } });
      expect(await get({ at: "1" })).not.toHaveProperty("results_before_close");
      expect((await get({ at: "2" })).results_before_close).toEqual({ actual_result: REPORTED.actual_result });
      // A brief read opens no history, so it says that it may leave something out.
      const brief = JSON.parse(context.runCli(["get", id, "--depth", "brief", "--json"]).stdout) as { omission_receipt: { omitted_field_groups: Array<{ name: string; restore_with: string }> } };
      expect(brief).not.toHaveProperty("results_before_close");
      expect(brief.omission_receipt.omitted_field_groups).toContainEqual({ name: "results_before_close", restore_with: "--fields results_before_close" });
      const standard = JSON.parse(context.runCli(["get", id, "--json"]).stdout) as { omission_receipt: { omitted_field_groups: Array<{ name: string }> } };
      expect(standard.omission_receipt.omitted_field_groups.map(({ name }) => name)).not.toContain("results_before_close");
    });
  });
});

describe("a schema field with the name of the facet", () => {
  it("is still read by its item-qualified name", async () => {
    await withIssue(async ({ context, client, id, close, get }) => {
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "results_before_close", metadata_key: "results_before_close", type: "string", commands: ["update"], cli_flag: "results-before-close" }] }));
      await client.update(id, { resultsBeforeClose: "custom" } as never);
      await close();
      expect(await get({ fields: "item.results_before_close" })).toEqual({ item: { id, results_before_close: "custom" } });
    });
  });
});

describe("resultsBeforeEnd", () => {
  const registry = resolveRuntimeStatusRegistry(SETTINGS_DEFAULTS.schema);
  const entry = (op: string, ...patch: HistoryPatchOp[]): HistoryEntry => ({ ts: "2026-01-01T00:00:00.000Z", author: "a", op, patch, before_hash: "", after_hash: "" });
  const set = (field: string, value: unknown, prefix = "/metadata"): HistoryPatchOp => ({ op: "add", path: `${prefix}/${field}`, value });
  const created = entry("create", set("id", "pm-a"), set("status", "open"), set("expected_result", "E"), set("actual_result", " "));
  const closed = entry("close", set("status", "closed"), set("expected_result", "Proof"));

  it.each<[string, HistoryEntry[], unknown]>([
    ["the last active state", [created, entry("update", set("expected_result", "Better E")), closed], { expected_result: "Better E" }],
    ["the state before the first of two ends", [created, entry("update", set("status", "canceled")), closed], { expected_result: "E" }],
    ["an end in a status the workspace no longer has", [entry("create", set("status", "retired"), set("expected_result", "Proof")), closed], undefined],
    ["the state before a status the workspace no longer has", [created, entry("update", set("status", "retired"), set("expected_result", "Proof")), closed], { expected_result: "E" }],
    ["records of the first releases", [entry("create", set("id", "pm-a", "/front_matter"), set("status", "open", "/front_matter"), set("actual_result", "A", "/front_matter")), entry("close", set("status", "closed", "/front_matter"))], { actual_result: "A" }],
    ["an item that another writer reopened meanwhile", [created, closed, entry("reopen", set("status", "open"), set("expected_result", "New"))], { expected_result: "New" }],
    ["no history", [], undefined],
    ["an item created as closed", [entry("create", set("id", "pm-a"), set("status", "closed"), set("expected_result", "E"))], undefined],
    ["an item restored after its deletion", [created, closed, entry("delete", { op: "remove", path: "/metadata/status" }, { op: "remove", path: "/metadata/expected_result" }), entry("restore", set("status", "closed"), set("expected_result", "Proof"))], { expected_result: "E" }],
    ["an item restored after its deleted history was compacted", [created, closed, entry("delete", { op: "remove", path: "/metadata/status" }), entry("history_compact"), entry("restore", set("status", "closed"))], { expected_result: "E" }],
    ["another item imported as closed after a deletion", [created, entry("delete", { op: "remove", path: "/metadata/status" }), entry("import", set("status", "closed"))], undefined],
    ["an item created again as closed after its deletion", [created, entry("delete", { op: "remove", path: "/metadata/status" }), entry("create", set("status", "closed"))], undefined],
    ["the state around a damaged record", [created, entry("update", { op: "remove", path: "/metadata/none" }), closed], { expected_result: "E" }],
    ["a record of the whole item", [entry("create", { op: "replace", path: "", value: { metadata: { status: "open", expected_result: "E" }, body: "" } }), closed], { expected_result: "E" }],
    ["a record of all metadata", [created, entry("update", { op: "replace", path: "/metadata", value: { status: "open", actual_result: "A" } }), closed], { actual_result: "A" }],
    ["a record that leaves no item", [created, entry("delete", { op: "remove", path: "/metadata" }), entry("create", { op: "replace", path: "", value: null }), entry("create", set("status", "closed"))], undefined],
  ])("reads %s", (_name, history, expected) => {
    expect(resultsBeforeEnd(history, registry)).toEqual(expected);
  });

  it("shows the named fields after every record and leaves the records as they were", () => {
    const history = [entry("create", set("status", "open"), set("title", "T")), entry("update", set("title", "U")), entry("close", set("status", "closed"))];
    const before = structuredClone(history);
    const seen: unknown[] = [];
    followRecordedFields(history, ["status"], (values) => seen.push({ ...values }));
    expect(seen).toEqual([{ status: "open" }, { status: "open" }, { status: "closed" }]);
    expect(history).toEqual(before);
  });
});

describe("an unreadable history", () => {
  it("refuses the return to active work with the repair, instead of losing the earlier results", async () => {
    await withIssue(async ({ context, client, id, close, get }) => {
      await close();
      const file = path.join(context.pmPath, "history", `${id}.jsonl`);
      await writeFile(file, `not json\n${await readFile(file, "utf8")}`);
      const repair = renderPmCommand([...trackerScopeArgs(context.pmPath), "history-repair", id, "--salvage-tail", "--dry-run"]);
      await expect(client.update(id, { status: "open" })).rejects.toMatchObject({ context: { code: "history_json_invalid", nextSteps: [expect.stringContaining(repair)] } });
      await expect(runCopy(id, {}, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "history_json_invalid" } });
      expect((await get({ fields: "id,status" })).item).toMatchObject({ status: "closed" });
    });
  });
});
