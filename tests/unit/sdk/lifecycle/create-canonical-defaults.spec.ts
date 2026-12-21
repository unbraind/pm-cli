/**
 * Create stores what the request and the workspace declare: a workflow role named by an alias resolves to its
 * canonical status (pm-bivcrl), an SDK client's default author attributes history without stating the item's author
 * (pm-u3f7di), and a schema field cannot replace metadata only pm writes (pm-oz8dx7).
 */
import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { PmClient, resolveRuntimeStatusRegistry } from "../../../../src/sdk/runtime.js";
import { normalizeItemMetadata, normalizeItemMetadataWithStatusRegistry } from "../../../../src/core/item/item-format.js";
import { inspectRuntimeFieldDefinition, PM_OWNED_METADATA_KEYS, resolveRuntimeFieldRegistry } from "../../../../src/core/schema/runtime-schema.js";
import { CLIENT_DEFAULT_AUTHOR, hasClientDefaultAuthor } from "../../../../src/sdk/invocation-author.js";
import { runTemplatesSave } from "../../../../src/sdk/templates.js";
import { commitItemMutations } from "../../../../src/sdk/item-transaction.js";
import { runSchemaAddStatus, runSchemaRemoveStatus } from "../../../../src/sdk/schema.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

const STATUSES = [
  { id: "queued", aliases: ["todo"], roles: ["default_open"] },
  { id: "in_progress", aliases: ["doing"], roles: ["active"] },
  { id: "blocked", roles: ["blocked"] },
  { id: "closed", aliases: ["done"], roles: ["terminal_done", "default_close"] },
  { id: "canceled", roles: ["terminal_canceled", "default_cancel"] },
  // A project may declare the built-in alias spelling as a status of its own.
  { id: "cancelled", roles: ["terminal_canceled"] },
];

async function writeAliasedWorkflow(pmPath: string): Promise<void> {
  await writeFile(path.join(pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: STATUSES }));
  await writeFile(path.join(pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "todo", in_progress_status: "doing", close_status: "done" }));
}

async function storedItem(pmPath: string, folder: string, id: string): Promise<string> {
  return readFile(path.join(pmPath, folder, `${id}.toon`), "utf8");
}

async function historyAuthors(pmPath: string, id: string): Promise<string[]> {
  const lines = (await readFile(path.join(pmPath, "history", `${id}.jsonl`), "utf8")).trim().split("\n");
  return lines.map((line) => (JSON.parse(line) as { author: string }).author);
}

function runJson(context: TempPmContext, args: string[]): { code: number; json: Record<string, unknown> } {
  const result = context.runCli([...args, "--json"], { expectJson: true });
  const json = (result.json ?? JSON.parse(result.stderr)) as Record<string, unknown>;
  // A mutation receipt may carry the item under `item` (full envelope) or flat.
  return { code: result.code, json: (json.item ?? json) as Record<string, unknown> };
}

describe("create canonical defaults", () => {
  it("resolves a workflow role named by an alias to its canonical status, and keeps an undeclared name as written (pm-bivcrl)", () => {
    const registry = resolveRuntimeStatusRegistry({ statuses: STATUSES, workflow: { open_status: "todo", in_progress_status: "doing", close_status: "done" } } as never);
    expect(registry).toMatchObject({ open_status: "queued", in_progress_status: "in_progress", close_status: "closed", canceled_status: "canceled", blocked_status: "blocked" });
    // A role naming no declared status stays as written, as before: nothing invents a canonical id for it.
    expect(resolveRuntimeStatusRegistry({ statuses: STATUSES, workflow: { open_status: "triage" } } as never).open_status).toBe("triage");
  });

  it("warns when a removed status is still named by a workflow role through one of its aliases (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      await runSchemaAddStatus("review", { role: ["active"], alias: ["rv"] } as never, { path: context.pmPath });
      // One role names the status by its alias; another names a status no definition declares.
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ workflow: { in_progress_status: "rv", blocked_status: "never_declared" } }));
      const removed = await runSchemaRemoveStatus("review", {}, { path: context.pmPath });
      expect(removed.removed).toBe(true);
      expect(removed.warnings).toContain("status_referenced_by_workflow:in_progress_status");
    });
  });

  it("normalizes a status through a resolved registry, so a project's own cancelled status is not rewritten to canceled (pm-bivcrl)", () => {
    const registry = resolveRuntimeStatusRegistry({ statuses: STATUSES } as never);
    const metadata = { id: "pm-x", title: "x", description: "", type: "Task", status: "cancelled", priority: 2, tags: [], created_at: "2026-12-21T00:00:00.000Z", updated_at: "2026-12-21T00:00:00.000Z" };
    expect(normalizeItemMetadataWithStatusRegistry(metadata as never, {}, registry).status).toBe("cancelled");
    expect(normalizeItemMetadataWithStatusRegistry({ ...metadata, status: "todo" } as never, {}, registry).status).toBe("queued");
    // Without a registry the built-in alias map still applies.
    expect(normalizeItemMetadata(metadata as never).status).toBe("canceled");
  });

  it("stores and reports the canonical status for a defaulted create through CLI and SDK (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      await writeAliasedWorkflow(context.pmPath);
      const cli = runJson(context, ["create", "Defaulted", "--type", "Task", "--create-mode", "progressive"]);
      expect(cli.code).toBe(0);
      expect(cli.json.status).toBe("queued");
      expect(await storedItem(context.pmPath, "tasks", cli.json.id as string)).toMatch(/^status: queued$/mu);

      const client = new PmClient({ pmRoot: context.pmPath });
      const sdk = await client.create({ title: "Defaulted SDK", type: "Task", createMode: "progressive" });
      expect(sdk.item.status).toBe("queued");
      expect(await storedItem(context.pmPath, "tasks", sdk.item.id)).toMatch(/^status: queued$/mu);

      // An explicit alias and a project's own `cancelled` status store the id the registry resolves.
      expect((await client.create({ title: "Explicit alias", type: "Task", status: "todo", createMode: "progressive" })).item.status).toBe("queued");
      const cancelled = await client.create({ title: "Own cancelled", type: "Task", status: "cancelled", createMode: "progressive" });
      expect(cancelled.item.status).toBe("cancelled");
      expect(await storedItem(context.pmPath, "tasks", cancelled.item.id)).toMatch(/^status: cancelled$/mu);
    });
  });

  it("lets a client's default author attribute history without contesting a template that clears author (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await runTemplatesSave("anonymous", { unset: ["author"] }, { path: context.pmPath });
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });

      const created = await client.create({ title: "Anonymous", type: "Task", template: "anonymous", createMode: "progressive" });
      expect(created.item).not.toHaveProperty("author");
      expect(await historyAuthors(context.pmPath, created.item.id)).toEqual(["importer"]);

      // Without the template the client default still stores as the item's author, exactly as before.
      const plain = await client.create({ title: "Attributed", type: "Task", createMode: "progressive" });
      expect(plain.item.author).toBe("importer");

      // An author the request states is a value, so the template's clear still refuses it, nested or top-level.
      await expect(client.create({ title: "Stated", type: "Task", template: "anonymous", author: "someone", createMode: "progressive" })).rejects.toThrow(/Cannot combine --unset author with/u);
      await expect(client.run("create", { author: "someone", options: { title: "Stated top-level", type: "Task", template: "anonymous", createMode: "progressive" } })).rejects.toThrow(/Cannot combine --unset author with/u);

      // A client without a default author resolves the configured or detected identity, as before.
      const unattributed = await new PmClient({ pmRoot: context.pmPath }).create({ title: "Detected", type: "Task", template: "anonymous", createMode: "progressive" });
      expect(unattributed.item).not.toHaveProperty("author");

      // CLI behaviour is unchanged: --author with the template's clear still refuses.
      expect(runJson(context, ["create", "CLI stated", "--type", "Task", "--template", "anonymous", "--author", "someone", "--create-mode", "progressive"]).code).not.toBe(0);
    });
  });

  it("lets an item transaction's author attribute its create rows without contesting a template that clears author (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await runTemplatesSave("anonymous", { unset: ["author"] }, { path: context.pmPath });
      const result = await commitItemMutations({ pmRoot: context.pmPath, transactionId: "anonymous-rows", author: "bulk-agent", mutations: [
        { op: "create", id: "pm-anon-row", options: { title: "Anonymous row", type: "Task", template: "anonymous", createMode: "progressive" } },
        // A row's own author is replaced by the transaction author, as before.
        { op: "create", id: "pm-stated-row", options: { title: "Stated row", type: "Task", author: "someone", createMode: "progressive" } },
      ] });
      expect(result.status).toBe("committed");
      expect(await storedItem(context.pmPath, "tasks", "pm-anon-row")).not.toMatch(/^author:/mu);
      expect(await storedItem(context.pmPath, "tasks", "pm-stated-row")).toMatch(/^author: bulk-agent$/mu);
      expect(await historyAuthors(context.pmPath, "pm-anon-row")).toEqual(["bulk-agent"]);
      expect(await historyAuthors(context.pmPath, "pm-stated-row")).toEqual(["bulk-agent"]);
    });
  });

  it("marks only a dispatch whose author came from the client default (pm-u3f7di)", () => {
    expect(hasClientDefaultAuthor({ [CLIENT_DEFAULT_AUTHOR]: true })).toBe(true);
    expect(hasClientDefaultAuthor({})).toBe(false);
  });

  it("drops a schema field definition that would store metadata only pm writes, and names it in validate (pm-oz8dx7)", async () => {
    expect([...PM_OWNED_METADATA_KEYS].sort()).toEqual(["closed_at", "created_at", "deferred_fields", "id", "updated_at"]);
    const deferrals = { key: "audit_deferrals", metadata_key: "deferred_fields", type: "string_array", commands: ["create", "update"] };
    expect(inspectRuntimeFieldDefinition(deferrals)).toEqual({ resolved: null, loss: { dropped: "metadata_key_pm_owned", ignored: [] } });
    // A field key that is pm-owned metadata falls back to itself as the metadata key, and is dropped the same way.
    expect(inspectRuntimeFieldDefinition({ key: "created_at" }).loss.dropped).toBe("metadata_key_pm_owned");
    expect(inspectRuntimeFieldDefinition({ key: "ticket", metadata_key: "external_ticket" }).resolved).not.toBeNull();
    expect(resolveRuntimeFieldRegistry({ fields: [deferrals] } as never).definitions).toEqual([]);

    await withTempPmPath(async (context) => {
      const strict = ["create", "Strict deferral", "--type", "Issue", "--description", "d", "--priority", "2", "--tags", "t", "--body", "", "--status", "open", "--ac", "a", "--estimated-minutes", "5", "--defer", "deadline", "--defer-reason", "Unknown"];
      // An item that already carries a deferral stays readable and writable once such a field is defined.
      const before = runJson(context, strict);
      expect(before.code).toBe(0);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [deferrals] }));
      expect(runJson(context, ["get", before.json.id as string]).code).toBe(0);
      expect(runJson(context, ["update", before.json.id as string, "--priority", "1"]).code).toBe(0);
      expect(await storedItem(context.pmPath, "issues", before.json.id as string)).toMatch(/deferred_fields\[1\]/u);

      // A strict deferral create keeps its deferral entry, and the dropped field's flag is not an option.
      const kept = runJson(context, strict);
      expect(kept.code).toBe(0);
      expect(await storedItem(context.pmPath, "issues", kept.json.id as string)).toMatch(/deferred_fields\[1\]/u);
      expect(runJson(context, [...strict, "--audit-deferrals", "x"]).code).not.toBe(0);
      await expect(new PmClient({ pmRoot: context.pmPath }).run("update", { id: kept.json.id, options: { auditDeferrals: ["x"] } })).rejects.toBeDefined();

      const validated = context.runCli(["validate", "--check-metadata", "--full", "--json"], { expectJson: true });
      expect(JSON.stringify(validated.json)).toContain("metadata_key_pm_owned");
    });
  });
});
