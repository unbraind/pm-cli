/**
 * A schema field may store its values under `status`. Every lifecycle effect of a create or update judges the one
 * status the write persists, whichever input named it, and a request naming two statuses is refused (pm-tjj008).
 */
import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { enforceMutationGuardPreflight } from "../../../../src/cli/migration-gates.js";
import { settleRequestedStatus } from "../../../../src/sdk/lifecycle/requested-status.js";
import { PmClient, resolveRuntimeStatusRegistry } from "../../../../src/sdk/runtime.js";
import { runUpdateMany } from "../../../../src/sdk/lifecycle/update-many.js";
import { runTemplatesSave } from "../../../../src/sdk/templates.js";
import { SETTINGS_DEFAULTS } from "../../../../src/core/shared/constants.js";
import { writeItemTypeDefinitions } from "../../../helpers/pmWorkspace.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

const FIELD = { key: "new_state", metadata_key: "status", type: "string", commands: ["create", "update", "update_many"] };

async function workspace(context: TempPmContext): Promise<{ client: PmClient; id: string }> {
  await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [FIELD] }));
  const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
  const created = await client.create({ title: "Work", type: "Task", createMode: "progressive" } as never);
  return { client, id: created.item.id };
}

const conflict = { context: expect.objectContaining({ code: "schema_field_status_conflict", field: "status" }) };

describe("a schema field that stores status", () => {
  const registry = resolveRuntimeStatusRegistry(SETTINGS_DEFAULTS.schema);

  it("settles the core option and the field into one status", () => {
    expect(settleRequestedStatus("open", {}, registry)).toBe("open");
    for (const empty of [undefined, null, " "]) expect(() => settleRequestedStatus("open", { status: empty }, registry)).toThrow(/Invalid status value/u);
    expect(settleRequestedStatus(undefined, {}, registry)).toBeUndefined();
    expect(settleRequestedStatus(undefined, { status: " Cancelled " }, registry)).toBe("canceled");
    // Two spellings of one status agree; an unknown value is refused, beside a known or an unknown option.
    expect(settleRequestedStatus("in-progress", { status: "in_progress" }, registry)).toBe("in-progress");
    expect(() => settleRequestedStatus(undefined, { status: "nonsense" }, registry)).toThrow(expect.objectContaining({ context: expect.objectContaining({ code: "invalid_argument_value", value: "nonsense" }) }));
    expect(() => settleRequestedStatus("nonsense", { status: "open" }, registry)).toThrow(expect.objectContaining(conflict));
    expect(() => settleRequestedStatus("open", { status: "closed" }, registry)).toThrow(expect.objectContaining(conflict));
  });

  it("refuses two statuses on update, create and update-many before any write, keeping the claim", async () => {
    await withTempPmPath(async (context) => {
      const { client, id } = await workspace(context);
      await client.update(id, { status: "in_progress", assignee: "holder" });
      const historyPath = path.join(context.pmPath, "history", `${id}.jsonl`);
      const before = await readFile(historyPath, "utf8");
      await expect(client.update(id, { status: "canceled", newState: "in_progress" } as never)).rejects.toMatchObject(conflict);
      await expect(client.create({ title: "Two", type: "Task", status: "open", newState: "canceled", createMode: "progressive" } as never)).rejects.toMatchObject(conflict);
      const bulk = context.runCli(["update-many", "--ids", id, "--status", "open", "--new-state", "canceled", "--dry-run", "--json"]);
      expect(bulk.code).toBe(2);
      expect(bulk.stderr).toContain("schema_field_status_conflict");
      expect(await readFile(historyPath, "utf8")).toBe(before);
      expect((await client.get(id)).item).toMatchObject({ status: "in_progress", assignee: "holder" });
    });
  });

  it("releases the claim, closes and reopens by the status the field stores", async () => {
    await withTempPmPath(async (context) => {
      const { client, id } = await workspace(context);
      await client.update(id, { status: "in_progress", assignee: "holder" });
      await client.update(id, { newState: "canceled" } as never);
      const canceled = (await client.get(id)).item;
      expect(canceled.status).toBe("canceled");
      expect(canceled).not.toHaveProperty("assignee");

      const other = (await client.create({ title: "Close me", type: "Task", createMode: "progressive" } as never)).item.id;
      // A field-only close takes the governed route: it needs a reason, then stamps the closure and keeps the other edits.
      await expect(client.update(other, { newState: "closed" } as never)).rejects.toMatchObject({ context: { code: "close_reason_required" } });
      const closed = await client.update(other, { newState: "closed", closeReason: "done", title: "Closed" } as never);
      expect(closed.warnings).toContain("auto_routed_from_update_to_close");
      expect((await client.get(other)).item).toMatchObject({ status: "closed", title: "Closed", close_reason: "done", closed_at: expect.any(String) });
      await client.update(other, { newState: "open" } as never);
      const reopened = (await client.get(other)).item;
      expect(reopened.status).toBe("open");
      expect(reopened).not.toHaveProperty("closed_at");
      await expect(client.update(other, { newState: "nonsense" } as never)).rejects.toMatchObject({ context: { code: "invalid_argument_value", field: "status" } });
    });
  });

  it("warns about unclaimed work for the status the update persists", async () => {
    await withTempPmPath(async (context) => {
      const { id } = await workspace(context);
      const refused = context.runCli(["update", id, "--status", "in_progress", "--new-state", "open"]);
      expect(refused.code).toBe(2);
      expect(refused.stderr).not.toContain("in_progress_item_unclaimed");
      expect(context.runCli(["update", id, "--new-state", "in_progress"]).stderr).toContain(`in_progress_item_unclaimed:${id}`);
      // An assignee supplied through a field storing it claims the item in the same update.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [FIELD, { ...FIELD, key: "owner_name", metadata_key: "assignee" }] }));
      expect(context.runCli(["update", id, "--new-state", "in_progress", "--owner-name", "holder"]).stderr).not.toContain("in_progress_item_unclaimed");
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      const preflight = async (options: Record<string, unknown>): Promise<number> => {
        stderr.mockClear();
        await enforceMutationGuardPreflight("update", [id], { newState: "in_progress", ...options }, { author: "holder" }, context.pmPath);
        return stderr.mock.calls.length;
      };
      // The field stores "none" literally; the option clears the assignee with it.
      expect([await preflight({ ownerName: "none" }), await preflight({ assignee: "none" }), await preflight({ assignee: "undefined" })]).toEqual([0, 1, 0]);
      stderr.mockRestore();
    });
  });

  it("writes nothing when a close is refused, and stamps the requested completion time when it is not", async () => {
    await withTempPmPath(async (context) => {
      const { client, id } = await workspace(context);
      const settingsPath = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsPath, "utf8")) as { governance: Record<string, unknown> };
      settings.governance = { ...settings.governance, preset: "custom", require_close_reason: true };
      await writeFile(settingsPath, JSON.stringify(settings));
      for (const status of [{ status: "closed" }, { newState: "closed" }]) {
        await expect(client.update(id, { ...status, title: "Renamed" } as never)).rejects.toMatchObject({ context: { code: "close_reason_required" } });
        expect((await client.get(id)).item).toMatchObject({ title: "Work", status: "open" });
      }
      await client.update(id, { newState: "closed", closeReason: "done", title: "Renamed", completedAt: "2026-01-02T12:00:00Z" } as never);
      expect((await client.get(id)).item).toMatchObject({ title: "Renamed", status: "closed", completed_at: "2026-01-02T12:00:00.000Z" });
      const next = (await client.create({ title: "Next", type: "Task", createMode: "progressive" } as never)).item.id;
      // An unusable completion time and an empty status refuse before any companion edit is written.
      await expect(client.update(next, { status: "closed", closeReason: "done", title: "Renamed", completedAt: "not-a-date" })).rejects.toThrow(/completed-at/u);
      await expect(client.update(next, { newState: [], title: "Renamed" } as never)).rejects.toMatchObject({ context: { code: "invalid_argument_value" } });
      // Nor may the field be unset, alone, beside a value, or in bulk: an item without a status is unreadable.
      for (const update of [{ unset: ["new-state"] }, { unset: ["new-state"], newState: "canceled" }]) {
        await expect(client.update(next, update as never)).rejects.toMatchObject({ context: { reason: "schema_field_status_unset" } });
        await expect(runUpdateMany({ list: { ids: next }, update, dryRun: true } as never, { path: context.pmPath })).rejects.toMatchObject({ context: { reason: "schema_field_status_unset" } });
      }
      await expect(client.create({ title: "Bad", type: "Task", newState: "nonsense", createMode: "progressive" } as never)).rejects.toMatchObject({ context: { code: "invalid_argument_value", field: "status" } });
      expect((await client.get(next)).item).toMatchObject({ title: "Next", status: "open" });
      // A field storing the close reason is the closure evidence, not the history message.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [FIELD, { ...FIELD, key: "closing_summary", metadata_key: "close_reason" }] }));
      await client.update(next, { newState: "closed", closingSummary: "Fixed", message: "from export", title: "Renamed" } as never);
      expect((await client.get(next)).item).toMatchObject({ title: "Renamed", status: "closed", close_reason: "Fixed" });
      // On an item that is already closed the same field is an ordinary edit and does not close it again.
      const closedAt = (await client.get(next)).item.closed_at;
      await client.update(next, { status: "closed", closingSummary: "Fixed for good", title: "Again" } as never);
      expect((await client.get(next)).item).toMatchObject({ title: "Again", close_reason: "Fixed for good", closed_at: closedAt });
      // A new closure keeps the field's reason over the option's, and the option's over a blank field.
      for (const [closingSummary, kept] of [["Document reason", "Document reason"], ["  ", "Flag"]]) {
        const { item } = await client.create({ title: "Reasoned", type: "Task", createMode: "progressive" } as never);
        await client.update(item.id, { status: "closed", closeReason: "Flag", closingSummary } as never);
        expect((await client.get(item.id)).item).toMatchObject({ status: "closed", close_reason: kept, closed_at: expect.any(String) });
      }
    });
  });

  it("writes no other edit when the close's own checks refuse the item those edits would leave", async () => {
    await withTempPmPath(async (context) => {
      const { client, id } = await workspace(context);
      await client.update(id, { goal: "Important" });
      const settingsPath = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsPath, "utf8")) as { governance: Record<string, unknown> };
      settings.governance = { ...settings.governance, preset: "custom", close_validation_default: "strict" };
      await writeFile(settingsPath, JSON.stringify(settings));
      const evidence = { resolution: "r", expectedResult: "e", actualResult: "a" };
      for (const status of [{ status: "closed" }, { newState: "closed" }]) {
        const request = { ...status, closeReason: "done", completedAt: "2026-01-02T12:00:00Z", unset: ["goal"] };
        // The refusal names the update to repeat; a bare close would drop the edits that were never written.
        await expect(client.update(id, request as never)).rejects.toMatchObject({ context: { code: "close_validation_missing_fields", required: expect.stringContaining("--resolution, --expected-result, --actual-result"), recovery: { missing: ["--resolution", "--expected-result", "--actual-result"] } } });
        expect((await client.get(id)).item).toMatchObject({ status: "open", goal: "Important" });
      }
      const child = (await client.create({ title: "Child", type: "Task", parent: id, createMode: "progressive" } as never)).item.id;
      await expect(client.update(id, { status: "closed", closeReason: "done", unset: ["goal"], ...evidence } as never)).rejects.toThrow(/active child items remain open/u);
      expect((await client.get(id)).item).toMatchObject({ status: "open", goal: "Important" });
      await client.update(child, { status: "canceled" });
      // A canceled item refuses too. No command is offered, since only the caller's own update carries its unwritten edits.
      const refusal = await client.update(child, { status: "closed", closeReason: "done", title: "Renamed", resolution: "Shipped" }).catch((error: unknown) => error);
      expect(refusal).toMatchObject({ message: expect.stringContaining("already terminal"), context: { required: expect.stringContaining("without the close status and reason") } });
      expect(refusal).not.toHaveProperty("context.recovery");
      expect((await client.get(child)).item).toMatchObject({ title: "Child", status: "canceled" });
      // The evidence may come from the same update.
      await client.update(id, { status: "closed", closeReason: "done", unset: ["goal"], ...evidence } as never);
      const closed = (await client.get(id)).item;
      expect(closed).toMatchObject({ status: "closed", resolution: "r" });
      // A deferred field still open is supplied as the caller the update ran as.
      const deferred = (await client.create({ title: "Deferred", type: "Task", defer: ["deadline"], deferReason: "Unknown", createMode: "progressive" } as never)).item.id;
      await expect(client.update(deferred, { status: "closed", closeReason: "done", title: "Renamed", author: "holder", ...evidence } as never)).rejects.toMatchObject({ context: { code: "close_validation_deferred_fields", recovery: { next_best_command: expect.stringContaining("--author=holder") } } });
      expect(closed).not.toHaveProperty("goal");
    });
  });

  it("leaves a canceled item unclaimed when another field stores the assignee, and plans one status change", async () => {
    await withTempPmPath(async (context) => {
      const { client, id } = await workspace(context);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [FIELD, { ...FIELD, key: "holder", metadata_key: "assignee" }] }));
      await client.update(id, { status: "in_progress", assignee: "holder" });
      const preview = async (update: Record<string, unknown>) => (await runUpdateMany({ list: { ids: id }, update, dryRun: true } as never, { path: context.pmPath }) as unknown as { item_plans: Array<{ changes: unknown[] }> }).item_plans[0]!.changes;
      expect(await preview({ status: "canceled", newState: "cancelled" })).toEqual([expect.objectContaining({ field: "status", after: "cancelled" })]);
      await client.update(id, { newState: "canceled", holder: "user2" } as never);
      expect((await client.get(id)).item).not.toHaveProperty("assignee");
    });
  });

  it("judges the caller's two statuses before a template adds its own", async () => {
    await withTempPmPath(async (context) => {
      const { client } = await workspace(context);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ ...FIELD, cli_flag: "phase", cli_aliases: ["reviewer"] }] }));
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await runTemplatesSave("opened", { newState: "open", reviewer: "Alice" } as never, { path: context.pmPath });
      await expect(client.create({ title: "T", type: "Task", template: "opened", status: "open", phase: "canceled", createMode: "progressive" } as never)).rejects.toMatchObject(conflict);
      await runTemplatesSave("broken", { newState: "nonsense" } as never, { path: context.pmPath });
      await expect(client.create({ title: "T", type: "Task", template: "broken", createMode: "progressive" } as never)).rejects.toMatchObject({ context: { code: "invalid_argument_value", field: "status" } });
      // A template value under an alias pm owns keeps its own meaning: the item id is not rewritten to the status.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ ...FIELD, cli_aliases: ["id"] }] }));
      await runTemplatesSave("named", { id: "cancelled" } as never, { path: context.pmPath });
      expect((await client.create({ title: "T", type: "Task", template: "named", status: "canceled", createMode: "progressive" } as never)).item).toMatchObject({ id: "pm-cancelled", status: "canceled" });
      // Nor is an id made up when the field's own key is pm's: with no option free to carry it, the template's value stands.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ ...FIELD, key: "_id", cli_flag: "phase" }] }));
      await runTemplatesSave("phased", { phase: "open" } as never, { path: context.pmPath });
      const phased = async () => (await client.create({ title: "T", type: "Task", template: "phased", status: "open", createMode: "progressive" } as never)).item;
      expect(await phased()).toMatchObject({ status: "open", id: expect.not.stringMatching(/^pm-open$/u) });
      expect(await phased()).toMatchObject({ status: "open" });
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ ...FIELD, key: "_id", cli_flag: "id" }] }));
      expect((await client.create({ title: "T", type: "Task", template: "named", id: "stated", createMode: "progressive" } as never).catch((error: unknown) => error))).toMatchObject({ context: { field: "status" } });
      await expect(client.create({ title: "T", type: "Task", template: "named", status: "canceled", createMode: "progressive" } as never)).rejects.toThrow(/pm-cancelled/u);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ ...FIELD, cli_flag: "phase", cli_aliases: ["reviewer"] }] }));
      // One stated status stands above the template's, whichever input names it; none stated keeps the template's.
      for (const [stated, status] of [[{ status: "canceled" }, "canceled"], [{ phase: "blocked" }, "blocked"], [{}, "open"]] as const) {
        expect((await client.create({ title: "T", type: "Task", template: "opened", ...stated, createMode: "progressive" } as never)).item).toMatchObject({ status, reviewer: "Alice" });
      }
    });
  });

  it("reads no status from an input the item type consumes as its own option", async () => {
    await withTempPmPath(async (context) => {
      const { client } = await workspace(context);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ ...FIELD, key: "ref", cli_flag: "phase" }] }));
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Handoff", folder: "handoffs", required_create_fields: [], required_create_repeatables: [], options: [{ key: "ref", values: ["open", "main"] }] }]);
      const created = await client.create({ title: "H", type: "Handoff", ref: "main", status: "blocked", createMode: "progressive" } as never);
      expect(created.item).toMatchObject({ status: "blocked", type_options: { ref: "main" } });
      await expect(client.create({ title: "H", type: "Handoff", ref: "open", status: "open", phase: "canceled", createMode: "progressive" } as never)).rejects.toMatchObject(conflict);
    });
  });

  it("lets an explicit status option override the document's status", async () => {
    await withTempPmPath(async (context) => {
      const { client, id } = await workspace(context);
      const item = JSON.stringify({ title: "Renamed", status: "open" });
      const updated = context.runCli(["update", id, "--stdin-json", "--status", "blocked", "--json"], { input: item } as never);
      expect(updated.code).toBe(0);
      expect((await client.get(id)).item).toMatchObject({ title: "Renamed", status: "blocked" });
    });
  });
});
