/**
 * Create stores what the request and the workspace declare: a workflow role named by an alias resolves to its
 * canonical status (pm-bivcrl), an SDK client's default author attributes history without stating the item's author
 * (pm-u3f7di), and a schema field cannot replace metadata only pm writes (pm-oz8dx7).
 */
import path from "node:path";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { enforceMutationGuardPreflight } from "../../../../src/cli/migration-gates.js";
import { PmClient, resolveRuntimeStatusRegistry, withCliMutationInput } from "../../../../src/sdk/runtime.js";
import { normalizeItemMetadata, normalizeItemMetadataWithStatusRegistry } from "../../../../src/core/item/item-format.js";
import { normalizeStatusInput } from "../../../../src/core/item/status.js";
import { inspectRuntimeFieldDefinition, normalizeStatusInputWithRegistry, PM_OWNED_METADATA_KEYS, resolveRuntimeFieldRegistry } from "../../../../src/core/schema/runtime-schema.js";
import { CLIENT_DEFAULT_AUTHOR, hasClientDefaultAuthor } from "../../../../src/sdk/invocation-author.js";
import { runTemplatesSave } from "../../../../src/sdk/templates.js";
import { commitItemMutations } from "../../../../src/sdk/item-transaction.js";
import { runSchemaAddField, runSchemaAddStatus, runSchemaRemoveStatus } from "../../../../src/sdk/schema.js";
import { planSchemaEvolutionMigration, runSchemaEvolutionMigration } from "../../../../src/sdk/schema-migration.js";
import { runProfileApply } from "../../../../src/sdk/profile.js";
import { handleRequest } from "../../../../src/mcp/server.js";
import { buildItemContextRelevanceCandidates } from "../../../../src/sdk/context-relevance.js";
import { runNext } from "../../../../src/sdk/query/next.js";
import { runList } from "../../../../src/sdk/query/list.js";
import { runCreate } from "../../../../src/sdk/lifecycle/create.js";
import { runUpdateMany } from "../../../../src/sdk/lifecycle/update-many.js";
import { inProgressWorkStatuses, resolveStartedItemStatus, resolveStartTaskInProgressStatus } from "../../../../src/sdk/start-task-status.js";
import { templateTokenClears } from "../../../../src/sdk/lifecycle/create-template-merge.js";
import { applyNextRankingPolicy, describeRankingPolicyReason } from "../../../../src/sdk/query/next-ranking-policy.js";
import type { ActionableEntry } from "../../../../src/sdk/actionability.js";
import { evaluateTransition, resolveTypeWorkflows } from "../../../../src/core/schema/type-workflows.js";
import { assertFieldDefinitionOptionsAvailable } from "../../../../src/sdk/schema/field-option-collisions.js";
import { listAllDocumentCandidatesCached, readItemMetadataDerivedIndexStateUnder } from "../../../../src/core/store/item-metadata-cache.js";
import { queryLinkedFileMetadataIndex } from "../../../../src/core/store/item-metadata-query-index.js";
import { runFilesLookup } from "../../../../src/sdk/files.js";
import { acquireLock } from "../../../../src/core/lock/lock.js";
import { SETTINGS_DEFAULTS } from "../../../../src/core/shared/constants.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { resolveItemTypeRegistry } from "../../../../src/core/item/type-registry.js";
import { writeItemTypeDefinitions } from "../../../helpers/pmWorkspace.js";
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
  // A contradiction in a create's options refuses before the strict contract, naming the selected template (pm-u3f7di).
  const templateConflict = (template: string, conflict: RegExp) => ({ message: expect.stringMatching(conflict), context: { nextSteps: [expect.stringContaining(`Template "${template}" is part of these options`)] } });

  it("resolves a workflow role named by an alias to its canonical status, and keeps an undeclared name as written (pm-bivcrl)", () => {
    const registry = resolveRuntimeStatusRegistry({ statuses: STATUSES, workflow: { open_status: "todo", in_progress_status: "doing", close_status: "done" } } as never);
    expect(registry).toMatchObject({ open_status: "queued", in_progress_status: "in_progress", close_status: "closed", canceled_status: "canceled", blocked_status: "blocked" });
    // A role naming no declared status stays as written, as before: nothing invents a canonical id for it.
    expect(resolveRuntimeStatusRegistry({ statuses: STATUSES, workflow: { open_status: "triage" } } as never).open_status).toBe("triage");
  });

  it("resolves a workflow role exactly as a status input written the same way, whichever status declares the name last (pm-bivcrl)", () => {
    const open = { id: "open", roles: ["default_open"] };
    const queued = { id: "queued", aliases: ["open", "waiting"], roles: ["active"] };
    // The status that declares a name last owns it, as an id or an alias; the role follows the same index as an input.
    for (const [statuses, owner] of [[[open, queued], "queued"], [[queued, open], "open"]] as const) {
      const registry = resolveRuntimeStatusRegistry({ statuses, workflow: { open_status: "open" } } as never);
      expect(registry.open_status).toBe(owner);
      expect(normalizeStatusInputWithRegistry("open", registry)).toBe(owner);
      expect(registry.alias_to_id.get("waiting")).toBe("queued");
    }
    // A project status can take over a seeded status's name: `building` declared after the built-in `in_progress`.
    const seeded = { id: "in_progress", roles: ["active"] };
    const building = { id: "building", aliases: ["in_progress"], roles: ["active"] };
    const registry = resolveRuntimeStatusRegistry({ statuses: [seeded, building], workflow: { in_progress_status: "in-progress" } } as never);
    expect(registry.in_progress_status).toBe("building");
    expect(resolveStartTaskInProgressStatus(registry)).toBe("building");
    for (const spelling of ["in_progress", "in-progress", "In  Progress"]) {
      expect(normalizeStatusInputWithRegistry(spelling, registry)).toBe("building");
    }
  });

  it("resolves every spelling to the status a chain of takeovers finally reaches, so resolving again never moves it (pm-bivcrl)", () => {
    // doing -> working -> in_progress -> building: each later status declares the previous one's id as an alias.
    const statuses = [
      { id: "open", roles: ["default_open"] },
      { id: "working", aliases: ["doing"], roles: ["active"] },
      { id: "in_progress", aliases: ["working"], roles: ["active"] },
      { id: "building", aliases: ["in_progress"], roles: ["active"] },
      { id: "closed", aliases: ["done"], roles: ["terminal", "terminal_done"] },
      { id: "shipped", aliases: ["closed"], roles: ["terminal", "terminal_done", "default_close"] },
    ];
    const registry = resolveRuntimeStatusRegistry({ statuses, workflow: { open_status: "open", in_progress_status: "doing", close_status: "closed" } } as never);
    expect([registry.in_progress_status, registry.close_status]).toEqual(["building", "shipped"]);
    for (const [spelling, final] of [["doing", "building"], ["working", "building"], ["in-progress", "building"], ["done", "shipped"], ["closed", "shipped"]]) {
      const resolved = normalizeStatusInputWithRegistry(spelling, registry);
      expect(resolved).toBe(final);
      expect(normalizeStatusInputWithRegistry(resolved, registry)).toBe(final);
    }
    expect(resolveStartTaskInProgressStatus(registry)).toBe("building");
  });

  it("applies close governance to the status the write persists through a takeover (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [
        { id: "queued", roles: ["default_open"] },
        { id: "closed", aliases: ["done"], roles: ["terminal", "terminal_done"] },
        { id: "shipped", aliases: ["closed"], roles: ["terminal", "terminal_done", "default_close"] },
      ] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "queued", close_status: "closed" }));
      const client = new PmClient({ pmRoot: context.pmPath });
      const created = await client.create({ title: "Governed", type: "Task", createMode: "progressive" });
      // `done` reaches `shipped`, the close status, so the update is a close and needs its reason.
      await expect(client.update(created.item.id, { status: "done" } as never)).rejects.toThrow(/close/iu);
    });
  });

  it("resolves every role, role set and built-in spelling to the status a write persists through a takeover (pm-bivcrl)", async () => {
    const reason = (error: unknown) => (error as { context?: { code?: string } }).context?.code;
    await withTempPmPath(async (context) => {
      // A role the registry falls back to (no `close_status` slot) resolves through the takeover too.
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [
        { id: "open", roles: ["default_open"] },
        { id: "closed", aliases: ["done"], roles: ["terminal", "terminal_done", "default_close"] },
        { id: "shipped", aliases: ["closed"], roles: ["terminal", "terminal_done"] },
      ] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "open" }));
      const client = new PmClient({ pmRoot: context.pmPath });
      expect(reason(await client.create({ title: "Shipped", type: "Task", status: "done", createMode: "progressive" }).catch((error: unknown) => error))).toBe("close_reason_required");
    });
    await withTempPmPath(async (context) => {
      // A built-in spelling no project status declares resolves through the status that took over its built-in name.
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [
        { id: "open", roles: ["default_open"] },
        { id: "archived", aliases: ["canceled"], roles: ["terminal", "terminal_canceled"] },
      ] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "open", close_status: "canceled" }));
      const client = new PmClient({ pmRoot: context.pmPath });
      const created = await client.create({ title: "Archived", type: "Task", createMode: "progressive" });
      expect(reason(await client.update(created.item.id, { status: "cancelled" } as never).catch((error: unknown) => error))).toBe("close_reason_required");
    });
    await withTempPmPath(async (context) => {
      // A taken-over definition is no status of its own and its roles do not follow it: with `blocked` taken over by a
      // terminal status, no status has the blocked role, so --blocked-by keeps the open status and nothing closes.
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [
        { id: "open", roles: ["default_open"] },
        { id: "blocked", roles: ["blocked"] },
        { id: "archived", aliases: ["blocked"], roles: ["terminal", "terminal_done"] },
      ] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "open", blocked_status: "blocked", close_status: "blocked" }));
      const client = new PmClient({ pmRoot: context.pmPath });
      const blocker = await client.create({ title: "Blocker", type: "Task", createMode: "progressive" });
      const blocked = await client.create({ title: "Blocked", type: "Task", blockedBy: blocker.item.id, createMode: "progressive" } as never);
      expect(blocked.item.status).toBe("open");
    });
    // An active status that takes over `closed` stays active: the role sets classify it by its own definition.
    const registry = resolveRuntimeStatusRegistry({ statuses: [
      { id: "open", roles: ["default_open"] },
      { id: "closed", roles: ["terminal", "terminal_done"] },
      { id: "working", aliases: ["closed"], roles: ["active"] },
      { id: "done", roles: ["terminal", "terminal_done", "default_close"] },
    ] } as never);
    expect(registry.terminal_statuses.has("working")).toBe(false);
    expect(registry.active_statuses.has("working")).toBe(true);
    expect([...registry.terminal_statuses]).toEqual(["done"]);
  });

  it("judges a schema field's status, the blocked preference and a built-in role spelling as the write persists them (pm-bivcrl)", async () => {
    const code = (error: unknown) => (error as { context?: { code?: string } }).context?.code;
    await withTempPmPath(async (context) => {
      // A create schema field storing the status is spread over the resolved one, so close governance judges its value.
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [
        { id: "open", roles: ["default_open"] },
        { id: "closed", aliases: ["cancelled"], roles: ["terminal", "terminal_done", "default_close"] },
      ] }));
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "intake_state", metadata_key: "status", type: "string", commands: ["create"] }] }));
      const client = new PmClient({ pmRoot: context.pmPath });
      expect(code(await client.create({ title: "Intake", type: "Task", intakeState: "cancelled", createMode: "progressive" } as never).catch((error: unknown) => error))).toBe("close_reason_required");
    });
    await withTempPmPath(async (context) => {
      // `--blocked-by` prefers the status the `blocked` name resolves to over another status with the blocked role.
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [
        { id: "open", roles: ["default_open"] },
        { id: "blocked", roles: ["blocked"] },
        { id: "waiting", aliases: ["blocked"], roles: ["blocked"] },
        { id: "on_hold", roles: ["blocked"] },
        { id: "closed", roles: ["terminal", "terminal_done", "default_close"] },
      ] }));
      const client = new PmClient({ pmRoot: context.pmPath });
      const blocker = await client.create({ title: "Blocker", type: "Task", createMode: "progressive" });
      const blocked = await client.create({ title: "Blocked", type: "Task", blockedBy: blocker.item.id, createMode: "progressive" } as never);
      expect(blocked.item.status).toBe("waiting");
    });
    // A workflow role spelled as a built-in spelling no status declares resolves as a status input written that way does.
    const registry = resolveRuntimeStatusRegistry({ statuses: [
      { id: "open", roles: ["default_open"] },
      { id: "canceled", roles: ["terminal", "terminal_canceled"] },
      { id: "working", aliases: ["canceled"], roles: ["active"] },
    ], workflow: { in_progress_status: "cancelled" } } as never);
    expect(registry.in_progress_status).toBe("working");
    expect(normalizeStatusInput("cancelled", registry)).toBe("working");
  });

  it("resolves a built-in spelling one way in every reader: field statuses, transition rules, removal warnings, undeclared roles (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      // A field status spelled `cancelled` names the declared `canceled` the write persists, not the close status.
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [
        { id: "open", roles: ["default_open"] },
        { id: "closed", aliases: ["done"], roles: ["terminal", "terminal_done", "default_close"] },
        { id: "canceled", roles: ["terminal", "terminal_canceled", "default_cancel"] },
      ] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "open", close_status: "done" }));
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "intake_state", metadata_key: "status", type: "string", commands: ["create"] }] }));
      const client = new PmClient({ pmRoot: context.pmPath });
      // Two statuses in one request are refused; the field's own value alone is judged as the status it stores (pm-tjj008).
      await expect(client.create({ title: "Intake", type: "Task", status: "closed", intakeState: "cancelled", createMode: "progressive" } as never)).rejects.toMatchObject({ context: { code: "schema_field_status_conflict" } });
      const created = await client.create({ title: "Intake", type: "Task", intakeState: "cancelled", createMode: "progressive" } as never);
      expect(created.item).toMatchObject({ status: "canceled" });
      expect(created.item).not.toHaveProperty("closed_at");
      expect(created.item).not.toHaveProperty("close_reason");
    });
    // A transition rule naming `cancelled` names the status the role and every status input resolve it to.
    const takenOver = resolveRuntimeStatusRegistry({ statuses: [
      { id: "in_progress", roles: ["active"] },
      { id: "queued", aliases: ["canceled"], roles: ["active"] },
      { id: "closed", roles: ["terminal", "terminal_done", "default_close"] },
    ], workflow: { open_status: "cancelled", in_progress_status: "in_progress" } } as never);
    expect(takenOver.open_status).toBe("queued");
    const workflows = resolveTypeWorkflows({ type_workflows: [{ type: "Task", allowed_transitions: [["in_progress", "cancelled"]] }] } as never);
    expect(evaluateTransition({ typeName: "Task", fromStatus: "in_progress", toStatus: takenOver.open_status, typeWorkflows: workflows, statusRegistry: takenOver }).allowed).toBe(true);
    // Only declared built-in spellings replace a role name: an undeclared `constructor` or `__proto__` stays as written.
    for (const name of ["constructor", "__proto__", "tostring"]) {
      expect(resolveRuntimeStatusRegistry({ statuses: [{ id: "closed", roles: ["terminal", "terminal_done", "default_close"] }], workflow: { open_status: name } } as never).open_status).toBe(name);
    }
    await withTempPmPath(async (context) => {
      // Removing `review` leaves `cancelled` naming `canceled`, as before, so the cancel role it spells does not move.
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [
        { id: "open", roles: ["default_open"] },
        { id: "review", aliases: ["cancelled"], roles: ["active"], order: 10 },
        { id: "canceled", aliases: ["review"], roles: ["terminal", "terminal_canceled"], order: 20 },
        { id: "closed", roles: ["terminal", "terminal_done", "default_close"] },
      ] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "open", canceled_status: "cancelled", close_status: "closed" }));
      const removed = await runSchemaRemoveStatus("review", {}, { path: context.pmPath });
      expect(removed.warnings.filter((warning) => warning.startsWith("status_referenced_by_workflow"))).toEqual([]);
    });
  });

  it("ranks next candidates by the status a start writes, as its summary counts them (pm-bivcrl)", () => {
    // `in_progress_status: todo` names the open status, so the role, like a start, is the registered `in_progress` instead.
    const statusRegistry = resolveRuntimeStatusRegistry({ statuses: [
      { id: "open", aliases: ["todo"], roles: ["default_open"] },
      { id: "in_progress", roles: ["active"] },
      { id: "closed", roles: ["terminal", "terminal_done", "default_close"] },
    ], workflow: { open_status: "open", in_progress_status: "todo", close_status: "closed" } } as never);
    expect(statusRegistry.in_progress_status).toBe("in_progress");
    const ranked = [
      { id: "pm-open", rank: 1, item: { id: "pm-open", priority: 3, status: "open" } },
      { id: "pm-started", rank: 2, item: { id: "pm-started", priority: 0, status: "in_progress" } },
    ] as unknown as Parameters<typeof applyNextRankingPolicy>[0];
    const relevance = applyNextRankingPolicy(ranked, statusRegistry, "priority_floor", "default-weighted-v1");
    expect(ranked.map((entry) => entry.id)).toEqual(["pm-started", "pm-open"]);
    // The reason names the higher-priority ready work passed over, never a started item.
    const entry = (id: string, priority: number, status: string) => ({ item: { id, priority, status } }) as unknown as ActionableEntry;
    expect(describeRankingPolicyReason([entry("pm-open", 3, "open"), entry("pm-started", 0, "in_progress")], relevance, statusRegistry, "weighted")).toBeUndefined();
    expect(describeRankingPolicyReason([entry("pm-open", 3, "open"), entry("pm-other", 0, "open")], relevance, statusRegistry, "weighted")).toBe("relevance over p0 ready work");
  });

  it("refuses a create whose item its read rejects: a required field every stored item holds, whatever command declares it (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Dated", folder: "dateds", required_create_fields: ["deadline"], required_create_repeatables: [] }]);
      // An update-only field that every stored item must hold: create writes no value for it, and the read requires one.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "byline", metadata_key: "author", type: "string", commands: ["update"], required: true }] }));
      await runTemplatesSave("legacy", { author: "none" }, { path: context.pmPath });
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      const strict: unknown = await client.create(withCliMutationInput({ title: "Dated", type: "Dated", template: "legacy", createMode: "strict" }) as never).catch((error: unknown) => error);
      expect(strict).toMatchObject({ context: { code: "missing_required_option", nextSteps: expect.arrayContaining([expect.stringContaining("no retry is offered with this template")]), recovery: { suggested_flags: [] } } });
      // The withheld progressive route is refused before it persists an item no read accepts.
      await expect(client.create(withCliMutationInput({ title: "Dated", type: "Dated", template: "legacy", deadline: "2027-01-01", createMode: "progressive" }) as never)).rejects.toMatchObject({ message: expect.stringContaining('without author, which every stored "Dated" item must hold'), context: { code: "missing_required_option", field: "author" } });
      expect((await client.list({ status: "all" } as never)).items).toEqual([]);
      // Without the template, the client's author is stored and the item reads back.
      const created = await client.create(withCliMutationInput({ title: "Dated", type: "Dated", deadline: "2027-01-01", createMode: "progressive" }) as never) as { item: { id: string } };
      await expect(client.get(created.item.id)).resolves.toMatchObject({ item: { author: "importer" } });
      // A required field no create writes is refused too, naming the field to give a value or relax.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "team", metadata_key: "team", type: "string", commands: ["update"], required: true }] }));
      await expect(client.create({ title: "Teamless", type: "Task", createMode: "progressive" } as never)).rejects.toMatchObject({ context: { code: "missing_required_option", field: "team", nextSteps: [expect.stringContaining('Add "create" to the commands of schema field team'), expect.stringContaining("relax the required flag of schema field team")] } });
      // Nothing in create writes `team`, so a strict refusal never offers a retry that leaves it empty: the create is refused first.
      const strictTeamless: unknown = await client.create({ title: "Dated", type: "Dated", createMode: "strict" } as never).catch((error: unknown) => error);
      expect(strictTeamless).toMatchObject({ message: expect.stringContaining("without team"), context: { code: "missing_required_option", field: "team" } });
      expect((strictTeamless as { context: { recovery?: unknown } }).context.recovery).toBeUndefined();
      // A create field storing `team` writes it, so the create is judged by the value it writes.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "team", metadata_key: "team", type: "string", commands: ["update"], required: true }, { key: "squad", metadata_key: "team", type: "string", commands: ["create"] }] }));
      await expect(client.create({ title: "Squad", type: "Task", squad: "core", createMode: "progressive" } as never)).resolves.toMatchObject({ item: { team: "core" } });
      await expect(client.create({ title: "Squadless", type: "Task", createMode: "progressive" } as never)).rejects.toMatchObject({ context: { field: "team", nextSteps: [expect.stringContaining("Give team a value through a create option"), expect.any(String)] } });
    });
  });

  it("judges a template's clear through a schema field by the stored field it empties, for companions and the author (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Dated", folder: "dateds", required_create_fields: ["deadline"], required_create_repeatables: [] }]);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "labels", metadata_key: "tags", type: "string_array", commands: ["create"] }] }));
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      // `labels` stores `tags`, so the template's own `addTags` meets its clear in every mode, as it would meet a clear of `tags`.
      await runTemplatesSave("relabel", { unset: ["author", "labels"], addTags: ["blue"] }, { path: context.pmPath });
      // The conflict refuses before the strict contract, so no strict refusal offers a retry that meets it.
      await expect(client.create({ title: "Dated", type: "Dated", template: "relabel", createMode: "strict" } as never)).rejects.toMatchObject(templateConflict("relabel", /^Cannot combine --unset tags with --add-tags$/u));
      await expect(client.create({ title: "Dated", type: "Dated", template: "relabel", deadline: "2027-01-01", createMode: "progressive" } as never)).rejects.toThrow(/Cannot combine --unset tags/u);
      await runTemplatesSave("relabel-undated", { unset: ["author", "labels", "deadline"], addTags: ["blue"] }, { path: context.pmPath });
      await expect(client.create({ title: "Dated", type: "Dated", template: "relabel-undated", createMode: "strict" } as never)).rejects.toMatchObject(templateConflict("relabel-undated", /^Cannot combine --unset tags with --add-tags$/u));
      // A clear of `byline`, which stores the author a required create field holds, is a clear of the author: no value overrides it.
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Bylined", folder: "bylineds", required_create_fields: [], required_create_repeatables: [], command_option_policies: [{ command: "create", option: "author", enabled: false }] }]);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "byline", metadata_key: "author", type: "string", commands: ["create"], required_on_create: true }] }));
      await runTemplatesSave("unbylined", { unset: ["byline"] }, { path: context.pmPath });
      const unbylined: unknown = await client.create({ title: "Bylined", type: "Bylined", template: "unbylined", createMode: "strict" } as never).catch((error: unknown) => error);
      expect(unbylined).toMatchObject({ context: { code: "missing_required_option", nextSteps: expect.arrayContaining([expect.stringContaining("no retry is offered with this template")]), recovery: { suggested_flags: [] } } });
      await expect(client.create({ title: "Bylined", type: "Bylined", template: "unbylined", byline: "Alice", createMode: "strict" } as never)).rejects.toThrow(/Cannot combine --unset author/u);
      // Without the template, the same request completes.
      await expect(client.create({ title: "Bylined", type: "Bylined", byline: "Alice", createMode: "strict" } as never)).resolves.toMatchObject({ item: { author: "Alice" } });
    });
  });

  it("sees a template's author clear beside a schema field keyed author, and judges a stored type by the type it stores (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Dated", folder: "dateds", required_create_fields: ["deadline"], required_create_repeatables: [] }]);
      // Two clears share the option key `author`: the core author, and a schema field keyed `author` storing `credit`.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "author", metadata_key: "credit", cli_flag: "credit", type: "string", commands: ["create"] }, { key: "stored_author", metadata_key: "author", type: "string", commands: ["update"], required: true }] }));
      await runTemplatesSave("shared", { unset: ["author", "credit"] }, { path: context.pmPath });
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      const shared: unknown = await new PmClient({ pmRoot: context.pmPath }).create({ title: "Dated", type: "Dated", template: "shared", createMode: "strict" } as never).catch((error: unknown) => error);
      expect(shared).toMatchObject({ context: { code: "missing_required_option", nextSteps: expect.arrayContaining([expect.stringContaining("no retry is offered with this template")]), recovery: { suggested_flags: [] } } });
      // That schema field reads the `author` option, so a client's default stays a stated value and meets the template's clear.
      await expect(client.create({ title: "Dated", type: "Dated", template: "shared", createMode: "strict" } as never)).rejects.toThrow(/Cannot combine --unset author/u);
      // A create field storing `type` decides the stored type, so a requirement of the requested type alone does not refuse.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "team", metadata_key: "team", type: "string", commands: ["update"], required: true, required_types: ["Task"] }, { key: "chosen_type", metadata_key: "type", type: "string", commands: ["create"] }] }));
      await expect(client.create({ title: "Chosen", type: "Task", chosenType: "Issue", createMode: "progressive" } as never)).resolves.toMatchObject({ item: { type: "Issue" } });
      // A requirement of every type holds whatever type is stored, so it still refuses before any strict refusal.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "team", metadata_key: "team", type: "string", commands: ["update"], required: true }, { key: "chosen_type", metadata_key: "type", type: "string", commands: ["create"] }] }));
      await expect(client.create({ title: "Chosen", type: "Dated", chosenType: "Issue", createMode: "strict" } as never)).rejects.toMatchObject({ context: { code: "missing_required_option", field: "team", nextSteps: [expect.stringContaining('Add "create" to the commands of schema field team'), expect.stringContaining("relax the required flag")] } });
    });
  });

  it("keeps a template's author clear the request's own unset list masks, and refuses an order beside a different rank first (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Signed", folder: "signeds", required_create_fields: ["author"], required_create_repeatables: [] }, { name: "Dated", folder: "dateds", required_create_fields: ["deadline"], required_create_repeatables: [] }]);
      await runTemplatesSave("anonymous", { unset: ["author"] }, { path: context.pmPath });
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      // A retry dropping the request's unset list restores the template's clear of the author, which no value overrides.
      const masked = (await client.create({ title: "Signed", type: "Signed", template: "anonymous", unset: ["author"], createMode: "strict" } as never).catch((error: unknown) => error)) as { context: { nextSteps: string[] } };
      expect(masked.context.nextSteps).toEqual([expect.stringContaining("no retry is offered with this template")]);
      await expect(client.create({ title: "Signed", type: "Signed", template: "anonymous", author: "alice", createMode: "strict" } as never)).rejects.toThrow(/Cannot combine --unset author/u);
      // A restored clear beside the template's own deferral, or its legacy rank clear, meets every retry's value too.
      await writeFile(path.join(context.pmPath, "templates", "deferred.json"), JSON.stringify({ name: "deferred", options: { unset: ["deadline"], defer: ["deadline"], deferReason: "unknown" } }));
      const deferred = (await client.create({ title: "Deferred", type: "Signed", template: "deferred", unset: ["author"], createMode: "strict" } as never).catch((error: unknown) => error)) as { context: { nextSteps: string[] } };
      expect(deferred.context.nextSteps.join(" ")).not.toContain("Replace the cleared value");
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Ranked", folder: "rankeds", required_create_fields: ["author", "order"], required_create_repeatables: [] }]);
      await writeFile(path.join(context.pmPath, "templates", "unranked.json"), JSON.stringify({ name: "unranked", options: { rank: "none" } }));
      const unranked = (await client.create(withCliMutationInput({ title: "Ranked", type: "Ranked", template: "unranked", unset: ["author", "order"], createMode: "strict" }) as never).catch((error: unknown) => error)) as { context: { nextSteps: string[] } };
      expect(unranked.context.nextSteps.join(" ")).not.toContain("Replace the cleared value");
      // A type that disables the author option refuses the restored clear itself, so its retries are withheld too.
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Unsigned", folder: "unsigneds", required_create_fields: ["deadline"], required_create_repeatables: [], command_option_policies: [{ command: "create", option: "author", enabled: false }] }, { name: "Dated", folder: "dateds", required_create_fields: ["deadline"], required_create_repeatables: [] }]);
      const disabled = (await client.create({ title: "Unsigned", type: "Unsigned", template: "anonymous", deadline: null, createMode: "strict" } as never).catch((error: unknown) => error)) as { context: { nextSteps: string[] } };
      expect(disabled.context.nextSteps).toEqual([expect.stringContaining("no retry is offered with this template")]);
      // The same clear of a type that takes an author keeps its routes.
      const enabled = (await client.create({ title: "Dated", type: "Dated", template: "anonymous", deadline: null, createMode: "strict" } as never).catch((error: unknown) => error)) as { context: { nextSteps: string[] } };
      expect(enabled.context.nextSteps).toEqual(expect.arrayContaining([expect.stringContaining("Replace the cleared value")]));
      // A template's rank beside the request's different order contradicts it: refused before the strict contract.
      await runTemplatesSave("ranked", { unset: ["author"], rank: "2" }, { path: context.pmPath });
      await expect(client.create({ title: "Dated", type: "Dated", template: "ranked", order: "1", createMode: "strict" } as never)).rejects.toMatchObject(templateConflict("ranked", /^--order and --rank must match/u));
    });
  });

  it("judges a status a create field stores as the writer resolves it, built-in spellings included (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      const settingsPath = path.join(context.pmPath, "settings.json");
      const inline = JSON.parse(await readFile(settingsPath, "utf8")) as { schema: { statuses?: unknown[]; workflow?: unknown } };
      inline.schema.statuses = [{ id: "queued", roles: ["default_open", "active"] }, { id: "shipped", aliases: ["done"], roles: ["terminal", "terminal_done", "default_close"] }];
      inline.schema.workflow = { open_status: "queued", close_status: "done" };
      await writeFile(settingsPath, JSON.stringify(inline));
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({}));
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "intake_state", metadata_key: "status", type: "string", commands: ["create"] }] }));
      // The write stores the built-in `open` the field gives, so no closure governance or stamps apply.
      const created = await new PmClient({ pmRoot: context.pmPath }).create({ title: "Intake", type: "Task", intakeState: "open", createMode: "progressive" } as never);
      expect(created.item.status).toBe("open");
      expect(created.item).not.toHaveProperty("closed_at");
      expect(created.item).not.toHaveProperty("close_reason");
    });
  });

  it("offers the routes past a template's legacy author clear, which normalization leaves holding no author (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Dated", folder: "dateds", required_create_fields: ["deadline"], required_create_repeatables: [] }]);
      await runTemplatesSave("unsigned", { author: "none", unset: ["author", "deadline"] }, { path: context.pmPath });
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      const refusal = (await client.create(withCliMutationInput({ title: "Dated", type: "Dated", template: "unsigned", createMode: "strict" }) as never).catch((error: unknown) => error)) as { context: { reason?: string; nextSteps: string[] } };
      expect(refusal.context.reason).toBe("strict_required_scalar_cleared");
      expect(refusal.context.nextSteps.join(" ")).toMatch(/Replace the cleared value with a concrete one/u);
      await expect(client.create(withCliMutationInput({ title: "Dated", type: "Dated", template: "unsigned", deadline: "2027-01-01", createMode: "strict" }) as never)).resolves.toMatchObject({ item: { deadline: expect.stringContaining("2027-01-01") } });
    });
  });

  it("refuses a template that contradicts itself or the request before any strict refusal, so no route meets the contradiction (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Planned", folder: "planneds", required_create_fields: ["deadline", "goal"], required_create_repeatables: [] }]);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "due_on", metadata_key: "deadline", type: "string", commands: ["create"] }] }));
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      // The template sets `dueOn` (field `due_on`), which stores the deadline it clears: every retry with it would carry that conflict.
      await runTemplatesSave("self-dated", { unset: ["author", "deadline", "goal"], dueOn: "2027-01-01" }, { path: context.pmPath });
      await expect(client.create({ title: "Planned", type: "Planned", template: "self-dated", createMode: "strict" } as never)).rejects.toMatchObject(templateConflict("self-dated", /^Cannot combine --unset deadline with its value flag$/u));
      // A template deferring the deadline it sets through `dueOn`: the goal's value retry would meet that deferral, so none is offered.
      await runTemplatesSave("deferred-dated", { unset: ["author", "goal"], defer: ["deadline"], deferReason: "unknown", dueOn: "2027-01-01" }, { path: context.pmPath });
      await expect(client.create({ title: "Planned", type: "Planned", template: "deferred-dated", createMode: "strict" } as never)).rejects.toMatchObject({ ...templateConflict("deferred-dated", /^Cannot both defer and set deadline/u), context: { code: "create_deferral_conflict" } });
      // A template's legacy `none` clear of tags meets the caller's own `addTags`.
      await runTemplatesSave("tagless", { unset: ["author"], tags: "none" }, { path: context.pmPath });
      await expect(client.create(withCliMutationInput({ title: "Planned", type: "Planned", template: "tagless", addTags: ["blue"], createMode: "strict" }) as never)).rejects.toMatchObject(templateConflict("tagless", /^Cannot combine --unset tags with --add-tags$/u));
      // Without a template, the same contradiction names no template.
      const untemplated = (await client.create({ title: "Plain", type: "Task", unset: ["tags"], addTags: ["blue"], createMode: "progressive" } as never).catch((error: unknown) => error)) as { message: string; context: { nextSteps?: string[] } };
      expect(untemplated.message).toBe("Cannot combine --unset tags with --add-tags");
      expect(untemplated.context.nextSteps).toBeUndefined();
    });
  });

  it("republishes the derived index when a schema restored after another was indexed reads its retained cache (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath });
      await client.create({ title: "Waiting", type: "Task", createMode: "progressive" } as never);
      const settings = await readSettings(context.pmPath);
      const typeToFolder = resolveItemTypeRegistry(settings).type_to_folder;
      const other = { ...settings.schema, statuses: [{ id: "queued", aliases: ["open"], roles: ["default_open"] }] } as never;
      const publish = (schema: typeof settings.schema) => listAllDocumentCandidatesCached(context.pmPath, settings.item_format, typeToFolder, [], schema, { includeBody: false, includeCollections: false, derivedIndexMinimumItems: 1 });
      const admitted = (schema: typeof settings.schema) => readItemMetadataDerivedIndexStateUnder(context.pmPath, undefined, { preferredFormat: settings.item_format, typeToFolder, schema });
      await publish(settings.schema);
      await publish(other);
      expect(await admitted(settings.schema)).toBeNull();
      // Restoring the first schema reads its retained cache, which is current; the index it serves is republished with it.
      await publish(settings.schema);
      expect(await admitted(settings.schema)).toMatchObject({ entry_count: 1 });
      expect(await admitted(other)).toBeNull();
    });
  });

  it("never answers a linked-file query from an index a light read published without linked files (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      const created = await new PmClient({ pmRoot: context.pmPath }).create({ title: "Linked", type: "Task", createMode: "progressive", file: ["path=src/linked.ts,scope=project"] } as never);
      const settings = await readSettings(context.pmPath);
      const typeToFolder = resolveItemTypeRegistry(settings).type_to_folder;
      const other = { ...settings.schema, statuses: [{ id: "queued", aliases: ["open"], roles: ["default_open"] }] } as never;
      const publish = (schema: typeof settings.schema, includeCollections: boolean) => listAllDocumentCandidatesCached(context.pmPath, settings.item_format, typeToFolder, [], schema, { includeBody: false, includeCollections, derivedIndexMinimumItems: 1 });
      const linked = async () => queryLinkedFileMetadataIndex({ pmRoot: context.pmPath, expectedSourceCursor: (await readItemMetadataDerivedIndexStateUnder(context.pmPath, undefined, { preferredFormat: settings.item_format, typeToFolder, schema: settings.schema }))!.source_cursor, paths: ["src/linked.ts"] });
      await publish(settings.schema, true);
      expect(await linked()).toMatchObject({ total: 1, matches: [{ item: { id: created.item.id } }] });
      // A schema restored after another was indexed is republished by a light read, which loaded no linked files.
      await publish(other, true);
      await publish(settings.schema, false);
      expect(await linked()).toBeNull();
      const looked = await runFilesLookup({ paths: ["src/linked.ts"] }, { path: context.pmPath });
      expect(looked).toMatchObject({ total: 1, completeness: { source: "source_scan" } });
      // The next read that loads the collections republishes the index with them, and a light read then keeps it.
      await publish(settings.schema, true);
      await publish(settings.schema, false);
      expect(await linked()).toMatchObject({ total: 1, matches: [{ item: { id: created.item.id } }] });
      // A rebuild that fails publishes no linked files, so the next read that loads them publishes the index again.
      await publish(other, true);
      const indexPath = path.join(context.pmPath, "runtime", "metadata-query-index.sqlite");
      await rm(indexPath, { force: true });
      await mkdir(indexPath);
      await publish(settings.schema, true);
      expect(await linked()).toBeNull();
      await rm(indexPath, { recursive: true });
      await publish(settings.schema, true);
      expect(await linked()).toMatchObject({ total: 1, matches: [{ item: { id: created.item.id } }] });
    });
  });

  it("reads strict-only type policy only when refusing, so a progressive create past it completes (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Imported", folder: "importeds", required_create_fields: ["team"], required_create_repeatables: [] }]);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "team", type: "string", commands: ["create"] }] }));
      await runTemplatesSave("anonymous", { unset: ["author"] }, { path: context.pmPath });
      const imported = await new PmClient({ pmRoot: context.pmPath }).create({ title: "Imported", type: "Imported", template: "anonymous", team: "ops", createMode: "progressive" } as never);
      expect(imported.item).toMatchObject({ team: "ops" });
      expect(imported.item).not.toHaveProperty("author");
    });
  });

  it("judges a status removal against the schema in force under its lock, not the one loaded before it (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      const settingsPath = path.join(context.pmPath, "settings.json");
      const review = (role: string) => ({ id: "review", roles: [role] });
      const inline = JSON.parse(await readFile(settingsPath, "utf8")) as { schema: { statuses?: unknown[]; workflow?: Record<string, unknown> } };
      inline.schema.statuses = [review("active")];
      inline.schema.workflow = { ...inline.schema.workflow, in_progress_status: "review" };
      await writeFile(settingsPath, JSON.stringify(inline));
      const statusesPath = path.join(context.pmPath, "schema", "statuses.json");
      await writeFile(statusesPath, JSON.stringify({ statuses: [review("active")] }));
      await new PmClient({ pmRoot: context.pmPath }).create({ title: "Reviewed", type: "Task", status: "review", createMode: "progressive" } as never);
      const release = await acquireLock(context.pmPath, "schema-statuses", 1800, "other-writer", false, false, 0);
      const removal = runSchemaRemoveStatus("review", {}, { path: context.pmPath });
      // The removal has loaded its settings and waits for the lock while another writer changes the status.
      await new Promise((resolve) => { setTimeout(resolve, 250); });
      await writeFile(statusesPath, JSON.stringify({ statuses: [review("blocked")] }));
      await release();
      expect((await removal).warnings).toEqual(expect.arrayContaining([expect.stringContaining("items_using_status:1")]));
    });
  });

  it("judges a value beside a clear by the stored field the clear empties (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Dated", folder: "dateds", required_create_fields: ["deadline"], required_create_repeatables: [] }]);
      const fields = (definitions: unknown[]) => writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: definitions }));
      const client = new PmClient({ pmRoot: context.pmPath });
      const dated = (options: Record<string, unknown>) => client.create({ title: "Dated", type: "Dated", createMode: "strict", ...options } as never);
      await fields([{ key: "byline", metadata_key: "author", type: "string", commands: ["create"] }, { key: "sort_hint", metadata_key: "order", type: "number", commands: ["create"] }]);
      // `byline` stores the author, so a stated author meets its clear instead of being dropped.
      await runTemplatesSave("unbylined", { unset: ["byline"] }, { path: context.pmPath });
      await expect(dated({ template: "unbylined", author: "Taylor" })).rejects.toMatchObject(templateConflict("unbylined", /^Cannot combine --unset author with --author$/u));
      // `sort_hint` stores the order, so the template's own order meets its clear.
      await runTemplatesSave("unsorted", { unset: ["sort_hint"], order: "1" }, { path: context.pmPath });
      await expect(dated({ template: "unsorted" })).rejects.toMatchObject(templateConflict("unsorted", /^Cannot combine --unset order with /u));
      // A request's own clear masks the template's: a retry dropping it meets the stated author, so none is offered.
      const masked = (await dated({ template: "unbylined", deadline: null, author: "Taylor" }).catch((error: unknown) => error)) as { context: { nextSteps: string[]; recovery: { suggested_flags?: string[] } } };
      expect(masked.context.nextSteps).toEqual([expect.stringContaining("no retry is offered with this template")]);
      expect(masked.context.recovery.suggested_flags).toBeUndefined();
      const bylined = (await dated({ template: "unbylined", deadline: null, byline: "Taylor" }).catch((error: unknown) => error)) as { context: { nextSteps: string[] } };
      expect(bylined.context.nextSteps).toEqual([expect.stringContaining("no retry is offered with this template")]);
      // A missing-option retry keeps the request's own unset list, so the masked clear is no template defect and the routes complete.
      const kept = (await dated({ template: "unbylined", unset: [], author: "Taylor" }).catch((error: unknown) => error)) as { context: { nextSteps: string[] } };
      expect(kept.context.nextSteps.join(" ")).not.toContain("no retry is offered");
      await expect(dated({ template: "unbylined", unset: [], author: "Taylor", deadline: "2027-01-01" })).resolves.toMatchObject({ item: { author: "Taylor" } });
      // A request clearing `byline` drops the template's own author, and a template's blank author is no value the clear meets.
      await runTemplatesSave("authored", { author: "Taylor" }, { path: context.pmPath });
      const cleared = await dated({ template: "authored", unset: ["byline"], deadline: "2027-01-01" });
      expect(cleared.item).not.toHaveProperty("author");
      await writeFile(path.join(context.pmPath, "templates", "blank.json"), JSON.stringify({ name: "blank", options: { unset: ["byline"], author: "" } }));
      const blank = await new PmClient({ pmRoot: context.pmPath, author: "importer" }).create({ title: "Dated", type: "Dated", template: "blank", deadline: "2027-01-01", createMode: "strict" } as never);
      expect(blank.item).not.toHaveProperty("author");
      expect(await historyAuthors(context.pmPath, blank.item.id)).toEqual(["importer"]);
      // The client default stays attribution: a blank template author does not put it among the stated options.
      await writeFile(path.join(context.pmPath, "templates", "unsigned.json"), JSON.stringify({ name: "unsigned", options: { author: "" } }));
      // CLI-marked input is read once, so an accessor that answers only its first reads still states its author throughout.
      let reads = 0;
      const marked = withCliMutationInput({ title: "Accessor", type: "Task", createMode: "progressive" });
      Object.defineProperty(marked, "author", { enumerable: true, get: () => { reads += 1; return reads <= 1 ? "Ann" : undefined; } });
      const accessed = await runCreate(marked as never, { path: context.pmPath });
      expect(accessed.item).toMatchObject({ author: "Ann" });
      expect(await historyAuthors(context.pmPath, accessed.item.id)).toEqual(["Ann"]);
      // An own author the spread skips is stated too.
      const hidden = Object.defineProperty(withCliMutationInput({ title: "Hidden", type: "Task", createMode: "progressive" }), "author", { value: "Alice" });
      expect((await runCreate(hidden as never, { path: context.pmPath })).item).toMatchObject({ author: "Alice" });
      const inherited = Object.setPrototypeOf(withCliMutationInput({ title: "Inherited", type: "Task", createMode: "progressive", unset: ["author"] }), { author: "Eve" }) as object;
      expect((await runCreate(inherited as never, { path: context.pmPath })).item).not.toHaveProperty("author");
      const literal = await new PmClient({ pmRoot: context.pmPath, author: "Null" }).create(withCliMutationInput({ title: "Unsigned", type: "Task", template: "unsigned", createMode: "progressive" }) as never);
      expect(await historyAuthors(context.pmPath, literal.item.id)).toEqual(["Null"]);
      // A schema field keyed `author` that stores another key still reads the template's blank.
      const fieldsPath = path.join(context.pmPath, "schema", "fields.json");
      const fieldsBefore = await readFile(fieldsPath, "utf8").catch(() => JSON.stringify({ fields: [] }));
      await writeFile(fieldsPath, JSON.stringify({ fields: [{ key: "author", metadata_key: "credit", cli_flag: "credit", type: "string", commands: ["create"], required_on_create: true }] }));
      await expect(new PmClient({ pmRoot: context.pmPath }).create({ title: "Credited", type: "Task", template: "unsigned", createMode: "progressive" } as never)).resolves.toMatchObject({ item: { title: "Credited" } });
      // Where a create field reads the `author` option, a client's default is stated as before, so it replaces the blank.
      await writeFile(fieldsPath, JSON.stringify({ fields: [{ key: "author", type: "string", commands: ["create"] }] }));
      const fallback = await new PmClient({ pmRoot: context.pmPath, author: "importer" }).create({ title: "Fallback", type: "Task", template: "unsigned", createMode: "progressive" } as never);
      expect(fallback.item).toMatchObject({ author: "importer" });
      // A field create requires takes the client default as main gave it, whether it stores the author or another key, but
      // never past a clear; and a stated null still reaches the field's own validation.
      const importer = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      await writeFile(fieldsPath, JSON.stringify({ fields: [{ key: "author", type: "string", commands: ["create"], required_on_create: true }, { key: "details", type: "object", commands: ["create"] }] }));
      await expect(importer.create({ title: "Required", type: "Task", createMode: "progressive" } as never)).resolves.toMatchObject({ item: { author: "importer" } });
      await expect(importer.create({ title: "Cleared", type: "Task", createMode: "progressive", unset: ["author"] } as never)).rejects.toThrow(/--author/u);
      await expect(importer.create({ title: "Null", type: "Task", createMode: "progressive", details: null } as never)).rejects.toThrow(/details/u);
      // Close governance judges the resolution a create field stores beside the status one stores.
      await writeFile(fieldsPath, JSON.stringify({ fields: [{ key: "intake_state", metadata_key: "status", type: "string", commands: ["create"] }, { key: "closing_summary", metadata_key: "resolution", type: "string", commands: ["create"] }] }));
      await expect(importer.create({ title: "Closed", type: "Task", createMode: "progressive", intakeState: "closed", closingSummary: "Done" } as never)).resolves.toMatchObject({ item: { status: "closed", resolution: "Done" } });
      await expect(importer.create({ title: "Unexplained", type: "Task", createMode: "progressive", intakeState: "closed" } as never)).rejects.toMatchObject({ context: { code: "close_reason_required" } });
      // It judges a stored close reason likewise; a field storing no text neither explains the close nor erases the reason.
      const statusField = { key: "intake_state", metadata_key: "status", type: "string", commands: ["create"] };
      await writeFile(fieldsPath, JSON.stringify({ fields: [statusField, { key: "audit_reason", metadata_key: "close_reason", type: "string", commands: ["create"] }] }));
      const closing = { type: "Task", createMode: "progressive", intakeState: "closed" };
      await expect(importer.create({ ...closing, title: "Audited", auditReason: "Done" } as never)).resolves.toMatchObject({ item: { close_reason: "Done" } });
      await expect(importer.create({ ...closing, title: "Blank", auditReason: " ", resolution: "Fixed" } as never)).resolves.toMatchObject({ item: { close_reason: "Fixed" } });
      await writeFile(fieldsPath, JSON.stringify({ fields: [statusField, { key: "score", metadata_key: "close_reason", type: "number", commands: ["create"] }] }));
      await expect(importer.create({ ...closing, title: "Scored", score: 0 } as never)).rejects.toMatchObject({ context: { code: "close_reason_required" } });
      // Two required fields may share a flag; the default satisfies the one that reads `author`, so deferring the other completes.
      await writeFile(fieldsPath, JSON.stringify({ fields: [{ key: "credit_input", metadata_key: "credit", cli_flag: "credit", cli_aliases: ["author"], type: "string", commands: ["create"], required_on_create: true }, { key: "owner", metadata_key: "assignee", cli_flag: "owned-by", type: "string", commands: ["create"], required_on_create: true }] }));
      await expect(importer.create({ title: "Shared", type: "Task", createMode: "strict", defer: ["assignee"], deferReason: "unknown" } as never).catch((error: unknown) => (error as Error).message)).resolves.not.toMatch(/--credit/u);
      await writeFile(fieldsPath, JSON.stringify({ fields: [{ key: "author", metadata_key: "credit", cli_flag: "credit", type: "string", commands: ["create"], required_on_create: true }] }));
      await expect(importer.create({ title: "Credit default", type: "Task", createMode: "progressive" } as never)).resolves.toMatchObject({ item: { credit: "importer" } });
      // A field only an optional create field stores refuses first, so no strict refusal offers a retry that lacks it.
      await writeFile(fieldsPath, JSON.stringify({ fields: [{ key: "team", type: "string", commands: ["update"], required: true }, { key: "squad", metadata_key: "team", type: "string", commands: ["create"] }] }));
      await expect(new PmClient({ pmRoot: context.pmPath }).create({ title: "Teamless", type: "Task", createMode: "strict" } as never)).rejects.toMatchObject({ context: { code: "missing_required_option", field: "team", nextSteps: [expect.stringContaining("through a create option that writes it"), expect.any(String)] } });
      await expect(new PmClient({ pmRoot: context.pmPath }).create({ title: "Teamed", type: "Task", squad: "ops", createMode: "progressive" } as never)).resolves.toMatchObject({ item: { team: "ops" } });
      await writeFile(fieldsPath, fieldsBefore);
      // A blank author the request states beside the clear is a contradiction, as beside a clear of `author`.
      await expect(dated({ unset: ["byline"], author: "", deadline: "2027-01-01" })).rejects.toThrow(/^Cannot combine --unset author with --author$/u);
      // The same retry restores a template's other self-conflicts (`sort_hint` stores the order it sets), so none is offered either.
      const selfConflicting = (await dated({ template: "unsorted", deadline: null }).catch((error: unknown) => error)) as { context: { nextSteps: string[]; recovery: { suggested_flags?: string[] } } };
      expect(selfConflicting.context.nextSteps).toEqual([expect.stringContaining("the template conflicts with itself")]);
      expect(selfConflicting.context.recovery.suggested_flags).toBeUndefined();
      // A masked clear that meets no value keeps the routes, and the value it offers completes.
      await runTemplatesSave("goalless", { unset: ["goal"] }, { path: context.pmPath });
      await expect(dated({ template: "goalless", deadline: null })).rejects.toMatchObject({ context: { nextSteps: expect.arrayContaining([expect.stringContaining("Replace the cleared value")]) } });
      await expect(dated({ template: "goalless", deadline: "2027-01-01" })).resolves.toMatchObject({ item: { title: "Dated" } });
      // A strict requirement judges the stored field too: a template clearing `byline` clears the author the type requires.
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Dated", folder: "dateds", required_create_fields: ["deadline"], required_create_repeatables: [] }, { name: "Signed", folder: "signeds", required_create_fields: ["author"], required_create_repeatables: [] }, { name: "Sorted", folder: "sorteds", required_create_fields: ["order"], required_create_repeatables: [] }]);
      const signed = (await client.create({ title: "Signed", type: "Signed", template: "unbylined", createMode: "strict" } as never).catch((error: unknown) => error)) as { context: { nextSteps: string[] } };
      expect(signed.context).toMatchObject({ code: "invalid_argument_value", nextSteps: [expect.stringContaining("no retry is offered with this template")] });
      // A type requiring the author and a deadline: restoring the masked clear of the author fails every retry.
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Both", folder: "boths", required_create_fields: ["deadline", "author"], required_create_repeatables: [] }, { name: "Dated", folder: "dateds", required_create_fields: ["deadline"], required_create_repeatables: [] }, { name: "Sorted", folder: "sorteds", required_create_fields: ["order"], required_create_repeatables: [] }]);
      const both = (await new PmClient({ pmRoot: context.pmPath, author: "importer" }).create({ title: "Both", type: "Both", template: "unbylined", deadline: null, createMode: "strict" } as never).catch((error: unknown) => error)) as { context: { nextSteps: string[] } };
      expect(both.context.nextSteps).toEqual([expect.stringContaining("no retry is offered with this template")]);
      // A template clearing `sort_hint` clears the required order, and the refusal names the template; the value it offers completes.
      await runTemplatesSave("unhinted", { unset: ["sort_hint"] }, { path: context.pmPath });
      const sorted = (options: Record<string, unknown>) => client.create({ title: "Sorted", type: "Sorted", template: "unhinted", createMode: "strict", ...options } as never);
      await expect(sorted({})).rejects.toMatchObject({ context: { nextSteps: expect.arrayContaining([expect.stringContaining('Template "unhinted" clears order'), expect.stringContaining("Replace the cleared value")]) } });
      await expect(sorted({ order: "1" })).resolves.toMatchObject({ item: { order: 1 } });
      // A schema field storing tags reads `addTags`: its empty list replaces the tags, so it is a value beside the clear.
      await fields([{ key: "add_tags", cli_flag: "replace-tags", metadata_key: "tags", type: "string_array", commands: ["create"] }]);
      await writeFile(path.join(context.pmPath, "templates", "retagged.json"), JSON.stringify({ name: "retagged", options: { unset: ["tags"], addTags: [] } }));
      await expect(dated({ template: "retagged", tags: "blue", deadline: "2027-01-01" })).rejects.toMatchObject(templateConflict("retagged", /^Cannot combine --unset tags with --tags$/u));
    });
  });

  it("reads past a derived index published under another schema, whose rows resolve statuses differently (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath });
      await client.create({ title: "Waiting", type: "Task", createMode: "progressive" } as never);
      // Publish the index cold under the settings list loads, as a scan read before a schema change would.
      const settings = await readSettings(context.pmPath);
      const typeToFolder = resolveItemTypeRegistry(settings).type_to_folder;
      const runtimeDirectory = path.join(context.pmPath, "runtime");
      for (const file of await readdir(runtimeDirectory).catch(() => [])) if (file.startsWith("metadata-cache")) await rm(path.join(runtimeDirectory, file), { force: true });
      await listAllDocumentCandidatesCached(context.pmPath, settings.item_format, typeToFolder, [], settings.schema, { includeBody: false, includeCollections: false, derivedIndexMinimumItems: 1 });
      expect(await readItemMetadataDerivedIndexStateUnder(context.pmPath, undefined, { preferredFormat: settings.item_format, typeToFolder, schema: settings.schema })).toMatchObject({ entry_count: 1 });
      expect(await readItemMetadataDerivedIndexStateUnder(context.pmPath, undefined, { preferredFormat: settings.item_format, typeToFolder, schema: SETTINGS_DEFAULTS.schema })).toBeNull();
      // The index serves the page while the schema is the one it was published under.
      expect(await runList(undefined, { status: "open", limit: "5", brief: true }, { path: context.pmPath })).toMatchObject({ items: [{ title: "Waiting" }], completeness: { status: "unchecked" } });
      // `queued` takes over `open`: the stored item now resolves to `queued`, which no published row holds.
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [{ id: "queued", aliases: ["open"], roles: ["default_open"] }] }));
      const listed = await runList(undefined, { status: "queued", limit: "5", brief: true }, { path: context.pmPath });
      expect(listed.items.map((item) => item.title)).toEqual(["Waiting"]);
    });
  });

  it("matches no item through a lifecycle bucket the workflow leaves empty, in list and bulk update (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      // `queued` takes over `open` with only the open role, so the only active status left is the in-progress one.
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [
        { id: "open", roles: ["active"] },
        { id: "in_progress", roles: ["active"] },
        { id: "queued", aliases: ["open"], roles: ["default_open"] },
        { id: "closed", roles: ["terminal", "terminal_done", "default_close"] },
      ] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "queued", in_progress_status: "in_progress", close_status: "closed" }));
      const client = new PmClient({ pmRoot: context.pmPath });
      await client.create({ title: "Started", type: "Task", status: "in_progress", createMode: "progressive" } as never);
      await client.create({ title: "Blocked", type: "Task", status: "blocked", createMode: "progressive" } as never);
      const listed = await runList(undefined, { lifecycleBucket: "open" }, { path: context.pmPath });
      expect(listed.items).toEqual([]);
      const planned = await runUpdateMany({ list: { lifecycleBucket: "open" }, update: { priority: "1" }, dryRun: true } as never, { path: context.pmPath });
      expect(planned.matched_count).toBe(0);
      // The in-progress bucket still selects its status.
      expect((await runList(undefined, { lifecycleBucket: "in_progress" }, { path: context.pmPath })).items.map((item) => item.title)).toEqual(["Started"]);
    });
  });

  it("counts a start status the workflow names as both open and in progress, but not one it falls back to (pm-bivcrl)", () => {
    const statuses = [
      { id: "working", roles: ["default_open", "active"] },
      { id: "ready", roles: ["active"] },
      { id: "closed", roles: ["terminal", "terminal_done", "default_close"] },
    ];
    const shared = resolveRuntimeStatusRegistry({ statuses, workflow: { open_status: "working", in_progress_status: "working", close_status: "closed" } } as never);
    expect(resolveStartedItemStatus(shared)).toBe("working");
    const ranked = [
      { id: "pm-ready", rank: 1, item: { id: "pm-ready", priority: 0, status: "ready" } },
      { id: "pm-started", rank: 2, item: { id: "pm-started", priority: 3, status: "working" } },
    ] as unknown as Parameters<typeof applyNextRankingPolicy>[0];
    applyNextRankingPolicy(ranked, shared, "priority_floor", "default-weighted-v1");
    expect(ranked.map((entry) => entry.id)).toEqual(["pm-started", "pm-ready"]);
    // Unnamed, the role falls back to the first active status, the open one: a start stays there, and nothing is started.
    const fallback = resolveRuntimeStatusRegistry({ statuses, workflow: { open_status: "working", close_status: "closed" } } as never);
    expect(fallback.in_progress_status).toBe("working");
    expect(resolveStartedItemStatus(fallback)).toBeNull();
    expect(resolveStartTaskInProgressStatus(fallback)).toBe("working");
    // A terminal status carrying the `in_progress` alias is never where a start goes: the named shared status stays it.
    const archiving = resolveRuntimeStatusRegistry({ statuses: [{ id: "working", aliases: ["todo"], roles: ["default_open", "active"] }, { id: "archived", aliases: ["in_progress"], roles: ["terminal", "terminal_done", "default_close"] }], workflow: { open_status: "todo", in_progress_status: "working", close_status: "archived" } } as never);
    expect(resolveStartedItemStatus(archiving)).toBe("working");
    expect(resolveStartTaskInProgressStatus(archiving)).toBe("working");
    // Nor does a configured role reach a terminal status whose alias takes over the one it names.
    const overtaken = resolveRuntimeStatusRegistry({ statuses: [{ id: "open", roles: ["default_open", "active"] }, { id: "in_progress", roles: ["active"] }, { id: "building", aliases: ["doing"], roles: ["active"] }, { id: "archived", aliases: ["building"], roles: ["terminal", "terminal_done", "default_close"] }], workflow: { open_status: "open", in_progress_status: "doing", close_status: "archived" } } as never);
    expect(overtaken.in_progress_status).toBe("in_progress");
    expect(resolveStartedItemStatus(overtaken)).toBe("in_progress");
    // A taken-over `in_progress` id is passed over for the next active status, so the open status keeps its own bucket.
    const next = resolveRuntimeStatusRegistry({ statuses: [{ id: "building", roles: ["active"] }, { id: "open", roles: ["default_open", "active"] }, { id: "in_progress", roles: ["active"] }, { id: "archived", aliases: ["in_progress"], roles: ["terminal", "terminal_done", "default_close"] }], workflow: { open_status: "open", close_status: "archived" } } as never);
    expect(next.in_progress_status).toBe("building");
    expect(resolveStartedItemStatus(next)).toBe("building");
    // The `in_progress` spelling resolves through aliases, as a start resolves it, before the first active status is taken.
    const aliased = resolveRuntimeStatusRegistry({ statuses: [{ id: "queued", roles: ["default_open", "active"] }, { id: "working", aliases: ["in_progress"], roles: ["active"] }, { id: "archived", aliases: ["doing"], roles: ["terminal", "terminal_done", "default_close"] }], workflow: { open_status: "queued", in_progress_status: "doing", close_status: "archived" } } as never);
    expect(aliased.in_progress_status).toBe("working");
    expect(resolveStartedItemStatus(aliased)).toBe("working");
    // A finished status is no work in progress even when it also carries the active role.
    const reviewed = resolveRuntimeStatusRegistry({ statuses: [{ id: "reviewed", roles: ["active", "terminal_done"] }, { id: "working", roles: ["active"] }, { id: "open", roles: ["default_open", "active"] }], workflow: { open_status: "open", close_status: "reviewed" } } as never);
    expect(reviewed.in_progress_status).toBe("working");
    // An alias of `in_progress` on a blocked status never overrides a usable active one.
    const waiting = resolveRuntimeStatusRegistry({ statuses: [{ id: "waiting", aliases: ["in_progress"], roles: ["blocked"] }, { id: "working", roles: ["active"] }, { id: "queued", roles: ["default_open"] }, { id: "closed", roles: ["terminal", "terminal_done", "default_close"] }], workflow: { open_status: "queued", close_status: "closed" } } as never);
    expect(resolveStartTaskInProgressStatus(waiting)).toBe("working");
    // Nor when the active status found first is the open one: a start stays in it.
    const queuedFirst = resolveRuntimeStatusRegistry({ statuses: [{ id: "queued", aliases: ["todo"], roles: ["default_open", "active"] }, { id: "working", roles: ["active"] }, { id: "waiting", aliases: ["in_progress"], roles: ["blocked"] }, { id: "closed", roles: ["terminal", "terminal_done", "default_close"] }], workflow: { open_status: "todo", close_status: "closed" } } as never);
    expect(resolveStartTaskInProgressStatus(queuedFirst)).toBe("queued");
    // A role naming a status no definition registers still selects the items an update stored in it.
    const unregistered = resolveRuntimeStatusRegistry({ statuses: [{ id: "queued", roles: ["default_open", "active"] }, { id: "closed", roles: ["terminal", "terminal_done", "default_close"] }], workflow: { open_status: "queued", in_progress_status: "in_progress", close_status: "closed" } } as never);
    expect(resolveStartedItemStatus(unregistered)).toBeNull();
    expect(inProgressWorkStatuses(unregistered)).toEqual(["in_progress"]);
    // Beside a registered start status, both hold in-progress work, as the unclaimed-work warning judges it.
    const beside = resolveRuntimeStatusRegistry({ statuses: [{ id: "queued", roles: ["default_open", "active"] }, { id: "in_progress", roles: ["active"] }, { id: "closed", roles: ["terminal", "terminal_done", "default_close"] }], workflow: { open_status: "queued", in_progress_status: "blocked", close_status: "closed" } } as never);
    expect(inProgressWorkStatuses(beside)).toEqual(["in_progress", "blocked"]);
    // An open role left naming a removed status stays the start status when no active one remains.
    const removedOpen = resolveRuntimeStatusRegistry({ statuses: [{ id: "draft", roles: ["draft"] }, { id: "in_progress", roles: ["terminal", "terminal_done", "default_close"] }], workflow: { open_status: "open", close_status: "in_progress" } } as never);
    expect(resolveStartTaskInProgressStatus(removedOpen)).toBe("open");
    // Without another active status, the role is the open one, as when the workflow names none: a start stays in it.
    const finished = resolveRuntimeStatusRegistry({ statuses: [{ id: "queued", roles: ["default_open"] }, { id: "in_progress", roles: ["terminal", "terminal_done", "default_close"] }], workflow: { open_status: "queued", in_progress_status: "in_progress", close_status: "in_progress" } } as never);
    expect(finished.in_progress_status).toBe("queued");
    expect(resolveStartedItemStatus(finished)).toBeNull();
  });

  it("warns when a removal changes a status's lifecycle classes under the same id (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      // `review` is terminal inline; the file definition overrides it as active and the in-progress role names it.
      const settingsPath = path.join(context.pmPath, "settings.json");
      const inline = JSON.parse(await readFile(settingsPath, "utf8")) as { schema: { statuses?: unknown[]; workflow?: unknown } };
      inline.schema.statuses = [
        { id: "open", roles: ["default_open", "active"] },
        { id: "review", roles: ["terminal", "terminal_done"] },
        { id: "closed", roles: ["terminal", "terminal_done", "default_close"] },
      ];
      inline.schema.workflow = { open_status: "open", in_progress_status: "review", close_status: "closed" };
      await writeFile(settingsPath, JSON.stringify(inline));
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [{ id: "review", roles: ["active"] }] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({}));
      await new PmClient({ pmRoot: context.pmPath }).create({ title: "Reviewing", type: "Task", status: "review", createMode: "progressive" } as never);
      const removed = await runSchemaRemoveStatus("review", {}, { path: context.pmPath });
      expect(removed.warnings).toEqual(expect.arrayContaining(["items_using_status:1", expect.stringMatching(/^status_referenced_by_workflow:.*in_progress_status/u)]));
    });
  });

  it("summarizes and explains as in progress the items a start moved, however the role is spelled (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [
        { id: "open", roles: ["default_open"] },
        { id: "working", aliases: ["doing"], roles: ["active"] },
        { id: "closed", roles: ["terminal", "terminal_done", "default_close"] },
      ] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "open", in_progress_status: "doing", close_status: "closed" }));
      const created = await new PmClient({ pmRoot: context.pmPath }).create({ title: "Started", type: "Task", createMode: "progressive" });
      expect(context.runCli(["claim", created.item.id, "--start", "--json"]).code).toBe(0);
      expect(context.runCli(["release", created.item.id, "--json"]).code).toBe(0);
      const next = context.runCli(["next", "--json"], { expectJson: true });
      expect(JSON.stringify(next.json)).toContain('"in_progress":1');
      expect(JSON.stringify(next.json)).toContain("resume work");
      // The SDK alias, the MCP claims resource and the weighted score read the same status.
      const client = new PmClient({ pmRoot: context.pmPath });
      expect(JSON.stringify(await client.run("list-in-progress"))).toContain(created.item.id);
      const claims = (await handleRequest({ id: 1, method: "resources/read", params: { uri: "pm://workspace/claims", arguments: { path: context.pmPath } } })) as { contents: Array<{ text: string }> };
      expect(claims.contents[0]?.text).toContain(created.item.id);
      // A status the read passes along does not replace the claims selection, while `all` overrides the alias's bucket.
      const closed = (await handleRequest({ id: 2, method: "resources/read", params: { uri: "pm://workspace/claims", arguments: { path: context.pmPath, status: "closed" } } })) as { contents: Array<{ text: string }> };
      expect(closed.contents[0]?.text).toContain(created.item.id);
      const bucketed = (await handleRequest({ id: 3, method: "resources/read", params: { uri: "pm://workspace/claims", arguments: { path: context.pmPath, options: { lifecycleBucket: "open" } } } })) as { contents: Array<{ text: string }> };
      expect(bucketed.contents[0]?.text).toContain(created.item.id);
      const untouched = await client.create({ title: "Untouched", type: "Task", createMode: "progressive" });
      expect(JSON.stringify(await client.run("list-in-progress"))).not.toContain(untouched.item.id);
      expect(JSON.stringify(await client.run("list-in-progress", { options: { status: "all" } }))).toContain(untouched.item.id);
      // As the alias's literal status did: a flat status never competes with the selection, and an undefined bucket keeps it.
      for (const input of [{ status: "all" }, { status: "closed" }, { options: { lifecycleBucket: undefined } }, { options: { lifecycleBucket: "open" } }]) {
        const listed = JSON.stringify(await client.run("list-in-progress", input));
        expect(listed).toContain(created.item.id);
        expect(listed).not.toContain(untouched.item.id);
      }
      expect(JSON.stringify(await client.run("list-in-progress", { status: "open", options: { status: undefined } }))).toContain(untouched.item.id);
      const statusRegistry = resolveRuntimeStatusRegistry((await readSettings(context.pmPath)).schema);
      const started = (await client.get(created.item.id)).item as never;
      const [candidate] = buildItemContextRelevanceCandidates([started], { now: new Date().toISOString(), statusRegistry } as never);
      expect(candidate?.signals.claim_focus).toBe(1);
    });
    await withTempPmPath(async (context) => {
      // Both roles name `queued`, yet a start moves the item to the registered `in_progress`: every reader follows it there.
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [{ id: "queued", aliases: ["todo"], roles: ["active"] }] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "queued", in_progress_status: "todo", close_status: "closed" }));
      const client = new PmClient({ pmRoot: context.pmPath });
      const moved = await client.create({ title: "Moved", type: "Task", createMode: "progressive" });
      const waiting = await client.create({ title: "Waiting", type: "Task", createMode: "progressive" });
      expect(context.runCli(["claim", moved.item.id, "--start", "--json"]).code).toBe(0);
      const inProgress = JSON.stringify(await client.run("list-in-progress"));
      expect(inProgress).toContain(moved.item.id);
      expect(inProgress).not.toContain(waiting.item.id);
      const open = JSON.stringify(await runList(undefined, { lifecycleBucket: "open" }, { path: context.pmPath }));
      expect(open).toContain(waiting.item.id);
      expect(open).not.toContain(moved.item.id);
    });
    await withTempPmPath(async (context) => {
      // The open status itself carries the `in_progress` spelling, so a start writes it though no workflow names the role.
      const settingsPath = path.join(context.pmPath, "settings.json");
      const inline = JSON.parse(await readFile(settingsPath, "utf8")) as { schema: { statuses?: unknown[]; workflow?: unknown } };
      inline.schema.statuses = [{ id: "queued", roles: ["active"] }, { id: "working", aliases: ["in_progress"], roles: ["default_open", "active"] }, { id: "closed", roles: ["terminal", "terminal_done", "default_close"] }];
      inline.schema.workflow = { open_status: "working", close_status: "closed" };
      await writeFile(settingsPath, JSON.stringify(inline));
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({}));
      const client = new PmClient({ pmRoot: context.pmPath });
      await client.create({ title: "Working", type: "Task", createMode: "progressive" });
      await client.create({ title: "Queued", type: "Task", status: "queued", createMode: "progressive" } as never);
      const bucket = async (lifecycleBucket: "open" | "in_progress") => (await runList(undefined, { lifecycleBucket }, { path: context.pmPath })).items.map((item) => item.title);
      expect(await bucket("in_progress")).toEqual(["Working"]);
      expect(await bucket("open")).toEqual(["Queued"]);
    });
    await withTempPmPath(async (context) => {
      // A workflow whose in-progress status is also its open status still has one: its items count as started.
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "in_progress", in_progress_status: "in_progress", close_status: "closed" }));
      await new PmClient({ pmRoot: context.pmPath }).create({ title: "Shared", type: "Task", createMode: "progressive" });
      const next = JSON.stringify(await runNext({}, { path: context.pmPath }));
      expect(next).toContain('"in_progress":1');
      expect(next).toContain("resume work");
    });
    await withTempPmPath(async (context) => {
      // A workflow without an in-progress status starts work in the open status, so no item counts as in progress.
      const settingsPath = path.join(context.pmPath, "settings.json");
      const inline = JSON.parse(await readFile(settingsPath, "utf8")) as { schema: { statuses?: unknown[]; workflow?: unknown } };
      inline.schema.statuses = [{ id: "queued", roles: ["default_open", "active"] }, { id: "closed", roles: ["terminal", "terminal_done", "default_close"] }];
      inline.schema.workflow = { open_status: "queued", close_status: "closed" };
      await writeFile(settingsPath, JSON.stringify(inline));
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({}));
      await new PmClient({ pmRoot: context.pmPath }).create({ title: "Queued", type: "Task", createMode: "progressive" });
      // Nor does the in-progress bucket list one, while the open bucket lists them all.
      expect((await runList(undefined, { lifecycleBucket: "in_progress" }, { path: context.pmPath })).items).toEqual([]);
      expect((await runList(undefined, { lifecycleBucket: "open" }, { path: context.pmPath })).items.map((item) => item.title)).toEqual(["Queued"]);
      const next = JSON.stringify(await runNext({}, { path: context.pmPath }));
      expect(next).toContain('"in_progress":0');
      expect(next).not.toContain("resume work");
    });
  });

  it("registers a built-in spelling no status declares, and fills a role only from statuses that remain their own (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      // `cancelled` is an input spelling of `canceled`, not a declared token, so a status may still claim it when the
      // workspace's `canceled` does not declare it.
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [
        { id: "open", roles: ["default_open"] },
        { id: "canceled", roles: ["terminal", "terminal_canceled", "default_cancel"] },
        { id: "closed", roles: ["terminal", "terminal_done", "default_close"] },
      ] }));
      const added = await runSchemaAddStatus("cancelled", { role: ["active"] } as never, { path: context.pmPath });
      expect(added.status?.id).toBe("cancelled");
    });
    // `working` is taken over by a terminal `archived`, so the active role an omitted `in_progress_status` takes is `building`.
    const registry = resolveRuntimeStatusRegistry({ statuses: [
      { id: "open", roles: ["default_open"] },
      { id: "working", roles: ["active"] },
      { id: "archived", aliases: ["working"], roles: ["terminal", "terminal_done"] },
      { id: "building", roles: ["active"] },
      { id: "closed", roles: ["terminal", "terminal_done", "default_close"] },
    ], workflow: { open_status: "open" } } as never);
    expect(registry.in_progress_status).toBe("building");
  });

  it("judges a status removal against the registry the next command loads, its workflow roles included (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      // A role the registry fills from a status's role moves with it: with no `in_progress_status`, starting work uses
      // the active `working`, and removing it moves the start to `queued`, which the removal reports.
      const settingsPath = path.join(context.pmPath, "settings.json");
      const inline = JSON.parse(await readFile(settingsPath, "utf8")) as { schema: { statuses?: unknown[]; workflow?: unknown } };
      inline.schema.statuses = [{ id: "queued", roles: ["default_open"] }, { id: "closed", roles: ["terminal", "terminal_done", "default_close"] }];
      inline.schema.workflow = { open_status: "queued", close_status: "closed" };
      await writeFile(settingsPath, JSON.stringify(inline));
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [{ id: "working", roles: ["active"] }] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({}));
      const created = await new PmClient({ pmRoot: context.pmPath }).create({ title: "Queued", type: "Task", createMode: "progressive" });
      const removed = await runSchemaRemoveStatus("working", {}, { path: context.pmPath });
      expect(removed.warnings).toContain("status_referenced_by_workflow:in_progress_status");
      // The scan reads items under the schema in force, as every list reads them, so the list still finds them after.
      const listed = context.runCli(["list", "--status", "queued", "--json"], { expectJson: true });
      expect(JSON.stringify(listed.json)).toContain(created.item.id);
    });
    await withTempPmPath(async (context) => {
      // Removing the file's `review` resurfaces the inline one it shadowed, so `open_status: review` no longer reaches `waiting`.
      const settingsPath = path.join(context.pmPath, "settings.json");
      const inline = JSON.parse(await readFile(settingsPath, "utf8")) as { schema: { statuses?: unknown[] } };
      inline.schema.statuses = [{ id: "review", order: 30 }];
      await writeFile(settingsPath, JSON.stringify(inline));
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [
        { id: "review", order: 10 },
        { id: "waiting", aliases: ["review"], order: 20 },
      ] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "review" }));
      const removed = await runSchemaRemoveStatus("review", {}, { path: context.pmPath });
      expect(removed.warnings).toContain("status_referenced_by_workflow:open_status");
    });
  });

  it("warns when a status removal changes or unregisters what a workflow role or a stored item resolves to (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [
        { id: "queued", aliases: ["todo"], roles: ["default_open"] },
        { id: "waiting", aliases: ["queued"], roles: ["active"] },
        { id: "closed", roles: ["terminal", "terminal_done", "default_close"] },
      ] }));
      await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "todo", close_status: "closed" }));
      const created = await new PmClient({ pmRoot: context.pmPath }).create({ title: "Todo", type: "Task", createMode: "progressive" });
      // `todo` resolves to `waiting` through `queued`, the only status declaring it, so removing `queued` unregisters it.
      expect(created.item.status).toBe("waiting");
      const removed = await runSchemaRemoveStatus("queued", {}, { path: context.pmPath });
      expect(removed.warnings).toContain("status_referenced_by_workflow:open_status");
      // The stored item persists `waiting`, which the removal leaves registered, so it is no item the removal strands.
      expect(removed.warnings.some((warning) => warning.startsWith("items_using_status:"))).toBe(false);
    });
  });

  it("starts work in a status with the active role before falling back to the open status, however the open role is spelled (pm-bivcrl)", () => {
    const statuses = [
      { id: "queued", aliases: ["todo"], roles: ["default_open"] },
      { id: "working", roles: ["active"] },
      { id: "closed", roles: ["terminal_done", "default_close"] },
    ];
    for (const open_status of ["todo", "queued", undefined]) {
      const registry = resolveRuntimeStatusRegistry({ statuses, workflow: { open_status } } as never);
      expect(registry.in_progress_status).toBe("working");
      expect(resolveStartTaskInProgressStatus(registry)).toBe("working");
    }
    // Without an active status the in-progress role still falls back to the open status.
    const fallback = resolveRuntimeStatusRegistry({ statuses: [statuses[0], statuses[2]], workflow: { open_status: "todo" } } as never);
    expect(fallback.in_progress_status).toBe("queued");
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

  it("warns about unclaimed in-progress work whichever spelling names the workflow's in-progress status (pm-bivcrl)", async () => {
    await withTempPmPath(async (context) => {
      await writeAliasedWorkflow(context.pmPath);
      const created = runJson(context, ["create", "Unclaimed", "--type", "Task", "--create-mode", "progressive"]);
      // The role is spelled `doing`; the request uses the canonical id.
      const updated = context.runCli(["update", created.json.id as string, "--status", "in_progress"]);
      expect(updated.code).toBe(0);
      expect(updated.stderr).toContain(`warning:in_progress_item_unclaimed:${created.json.id as string}`);

      // In process: the alias warns too, and a status no definition declares compares as written, so it does not.
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      try {
        await enforceMutationGuardPreflight("update", [created.json.id as string], { status: "doing" }, { author: "agent" }, context.pmPath);
        expect(stderr).toHaveBeenCalledWith(expect.stringContaining("warning:in_progress_item_unclaimed:"));
        stderr.mockClear();
        // A repeated separator resolves as update resolves it.
        await enforceMutationGuardPreflight("update", [created.json.id as string], { status: "In--Progress" }, { author: "agent" }, context.pmPath);
        expect(stderr).toHaveBeenCalledWith(expect.stringContaining("warning:in_progress_item_unclaimed:"));
        stderr.mockClear();
        await enforceMutationGuardPreflight("update", [created.json.id as string], { status: "never_declared" }, { author: "agent" }, context.pmPath);
        // An update that sets no status, and another mutation command, are no in-progress transition.
        await enforceMutationGuardPreflight("update", [created.json.id as string], { priority: "1" }, { author: "agent" }, context.pmPath);
        await enforceMutationGuardPreflight("close", [created.json.id as string], { status: "doing" }, { author: "agent" }, context.pmPath);
        expect(stderr).not.toHaveBeenCalledWith(expect.stringContaining("in_progress_item_unclaimed"));
        // A workflow that names one status for both roles starts work in the registered `in_progress`, so only that one warns.
        await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "queued", in_progress_status: "todo", close_status: "done" }));
        await enforceMutationGuardPreflight("update", [created.json.id as string], { status: "queued" }, { author: "agent" }, context.pmPath);
        expect(stderr).not.toHaveBeenCalledWith(expect.stringContaining("in_progress_item_unclaimed"));
        await enforceMutationGuardPreflight("update", [created.json.id as string], { status: "in_progress" }, { author: "agent" }, context.pmPath);
        expect(stderr).toHaveBeenCalledWith(expect.stringContaining("warning:in_progress_item_unclaimed:"));
        stderr.mockClear();
        // A status update accepts without a definition (the built-in in_progress) warns as well when the role names it.
        await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [{ id: "queued", roles: ["default_open"] }, { id: "closed", roles: ["terminal_done", "default_close"] }] }));
        await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({ open_status: "queued", in_progress_status: "in_progress" }));
        await enforceMutationGuardPreflight("update", [created.json.id as string], { status: "in-progress" }, { author: "agent" }, context.pmPath);
        expect(stderr).toHaveBeenCalledWith(expect.stringContaining("warning:in_progress_item_unclaimed:"));
        stderr.mockClear();
        // A workflow naming no in-progress status fills the role with its open status, which holds the active role: an
        // item moved to it is no in-progress work, as `next` reads it, so nothing warns.
        // Declared inline, so the loader seeds no built-in in-progress status.
        const settingsPath = path.join(context.pmPath, "settings.json");
        const inline = JSON.parse(await readFile(settingsPath, "utf8")) as { schema: { statuses?: unknown[]; workflow?: unknown } };
        const before = JSON.stringify(inline);
        inline.schema.statuses = [{ id: "working", roles: ["default_open", "active"] }, { id: "closed", roles: ["terminal", "terminal_done", "default_close"] }];
        inline.schema.workflow = { open_status: "working", close_status: "closed" };
        await writeFile(settingsPath, JSON.stringify(inline));
        await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [] }));
        await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({}));
        await enforceMutationGuardPreflight("update", [created.json.id as string], { status: "working" }, { author: "agent" }, context.pmPath);
        expect(stderr).not.toHaveBeenCalledWith(expect.stringContaining("in_progress_item_unclaimed"));
        // The role falls back to the open status, but a start writes `building`, which claims the `in_progress` spelling:
        // moving an item there is in-progress work, as `next` counts it.
        inline.schema.statuses = [{ id: "queued", roles: ["default_open", "active"] }, { id: "building", aliases: ["in_progress"], roles: ["active"] }, { id: "closed", roles: ["terminal", "terminal_done", "default_close"] }];
        inline.schema.workflow = { open_status: "queued", close_status: "closed" };
        await writeFile(settingsPath, JSON.stringify(inline));
        await enforceMutationGuardPreflight("update", [created.json.id as string], { status: "in_progress" }, { author: "agent" }, context.pmPath);
        expect(stderr).toHaveBeenCalledWith(expect.stringContaining("warning:in_progress_item_unclaimed:"));
        stderr.mockClear();
        await enforceMutationGuardPreflight("update", [created.json.id as string], { status: "queued" }, { author: "agent" }, context.pmPath);
        expect(stderr).not.toHaveBeenCalledWith(expect.stringContaining("in_progress_item_unclaimed"));
        // A terminal status is never in-progress work, even one carrying the `in_progress` alias a start would resolve.
        inline.schema.statuses = [{ id: "queued", roles: ["default_open", "active"] }, { id: "closed", aliases: ["in_progress"], roles: ["terminal", "terminal_done", "default_close"] }];
        await writeFile(settingsPath, JSON.stringify(inline));
        await enforceMutationGuardPreflight("update", [created.json.id as string], { status: "closed" }, { author: "agent", force: true }, context.pmPath);
        expect(stderr).not.toHaveBeenCalledWith(expect.stringContaining("in_progress_item_unclaimed"));
        inline.schema.statuses = [{ id: "working", roles: ["default_open", "active"] }, { id: "closed", roles: ["terminal", "terminal_done", "default_close"] }];
        // Naming that status as the in-progress one makes it in-progress work again.
        inline.schema.workflow = { open_status: "working", in_progress_status: "working", close_status: "closed" };
        await writeFile(settingsPath, JSON.stringify(inline));
        await enforceMutationGuardPreflight("update", [created.json.id as string], { status: "working" }, { author: "agent" }, context.pmPath);
        expect(stderr).toHaveBeenCalledWith(expect.stringContaining("warning:in_progress_item_unclaimed:"));
        stderr.mockClear();
        await writeFile(settingsPath, before);
        // A workflow whose statuses do not register its in-progress role keeps that role as written, so updating to the
        // open status is no in-progress work to warn about.
        await writeFile(path.join(context.pmPath, "schema", "statuses.json"), JSON.stringify({ statuses: [{ id: "queued", roles: ["default_open"] }, { id: "closed", roles: ["terminal_done", "default_close"] }] }));
        await writeFile(path.join(context.pmPath, "schema", "workflows.json"), JSON.stringify({}));
        await enforceMutationGuardPreflight("update", [created.json.id as string], { status: "queued" }, { author: "agent" }, context.pmPath);
        expect(stderr).not.toHaveBeenCalledWith(expect.stringContaining("in_progress_item_unclaimed"));
      } finally {
        stderr.mockRestore();
      }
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

      // A template's author is a value for the item; the client default still attributes the write.
      await runTemplatesSave("owned", { author: "template-owner" }, { path: context.pmPath });
      const owned = await client.create({ title: "Template author", type: "Task", template: "owned", createMode: "progressive" });
      expect(owned.item.author).toBe("template-owner");
      expect(await historyAuthors(context.pmPath, owned.item.id)).toEqual(["importer"]);

      // CLI-shaped input keeps its policy when the client default is split off: the `none` token still clears.
      const cliShaped = await client.create(withCliMutationInput({ title: "CLI shaped", type: "Task", assignee: "none", createMode: "progressive" }));
      expect(cliShaped.item).not.toHaveProperty("assignee");

      // An author the request states is a value, so the template's clear still refuses it, nested or top-level.
      await expect(client.create({ title: "Stated", type: "Task", template: "anonymous", author: "someone", createMode: "progressive" })).rejects.toThrow(/Cannot combine --unset author with/u);
      await expect(client.run("create", { author: "someone", options: { title: "Stated top-level", type: "Task", template: "anonymous", createMode: "progressive" } })).rejects.toThrow(/Cannot combine --unset author with/u);

      // A stated author is judged from the keys the caller wrote, not by reading a value twice: a getter that answers
      // once still states it, so the template's clear refuses it.
      let reads = 0;
      const once = { get author() { reads += 1; return reads === 1 ? "alice" : undefined; }, options: { title: "Getter", type: "Task", template: "anonymous", createMode: "progressive" } };
      await expect(client.run("create", once as never)).rejects.toThrow(/Cannot combine --unset author with/u);
      // An accessor that deletes itself still stated the author it returned: the descriptor is read before the spread runs it.
      const selfDeleting = { get author(): string { Reflect.deleteProperty(this, "author"); return "alice"; }, options: { title: "Self-deleting", type: "Task", template: "anonymous", createMode: "progressive" } };
      await expect(client.run("create", selfDeleting as never)).rejects.toThrow(/Cannot combine --unset author with/u);

      // An `author: undefined` the request carries states nothing (normalized option bags routinely carry one), so the
      // client default still only attributes the write, even beside a typed clear of the author.
      const undefinedAuthor = await client.create({ title: "Undefined author", type: "Task", createMode: "progressive", author: undefined, unset: ["author"] } as never);
      expect(undefinedAuthor.item).not.toHaveProperty("author");
      expect(await historyAuthors(context.pmPath, undefinedAuthor.item.id)).toEqual(["importer"]);
      const undefinedTopLevel = (await client.run("create", { author: undefined, options: { title: "Undefined top-level", type: "Task", template: "anonymous", createMode: "progressive" } })) as Record<string, unknown>;
      // At the top level the request's undefined replaces the client default in the spread, as it always has: the write
      // is attributed to the resolved identity, and nothing contests the template's clear.
      expect(await storedItem(context.pmPath, "tasks", undefinedTopLevel.id as string)).not.toMatch(/^author:/mu);
      expect(await historyAuthors(context.pmPath, undefinedTopLevel.id as string)).not.toEqual(["importer"]);

      // A client without a default author resolves the configured or detected identity, as before.
      const unattributed = await new PmClient({ pmRoot: context.pmPath }).create({ title: "Detected", type: "Task", template: "anonymous", createMode: "progressive" });
      expect(unattributed.item).not.toHaveProperty("author");

      // CLI behaviour is unchanged: --author with the template's clear still refuses.
      expect(runJson(context, ["create", "CLI stated", "--type", "Task", "--template", "anonymous", "--author", "someone", "--create-mode", "progressive"]).code).not.toBe(0);
    });
  });

  it("offers no retry when a strict create meets a template's clear of a required author, while a progressive create still succeeds (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Signed", folder: "signeds", required_create_fields: ["author"], required_create_repeatables: [] }]);
      await runTemplatesSave("anonymous", { unset: ["author"] }, { path: context.pmPath });
      const strict = { title: "Signed", type: "Signed", template: "anonymous", description: "d", priority: "2", status: "open", tags: "t", body: "", ac: "a", estimatedMinutes: "5" };
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      // No value overrides the clear, and the refusal runs before the create gathers its other requirements, so it
      // cannot show that progressive mode would complete: it names the template instead of a retry.
      const refusedStrict: unknown = await client.create({ ...strict, createMode: "strict" } as never).then(() => undefined, (error: unknown) => error);
      expect((refusedStrict as { context?: { nextSteps?: string[] } }).context?.nextSteps).toEqual([expect.stringContaining("no retry is offered with this template")]);
      const followed = await client.create({ ...strict, createMode: "progressive" } as never);
      expect(followed.item).not.toHaveProperty("author");
      expect(await historyAuthors(context.pmPath, followed.item.id)).toEqual(["importer"]);
      // A stated author meets the template's clear in every mode, so the strict refusal withholds progressive mode.
      const stated: unknown = await client.create({ ...strict, author: "someone", createMode: "strict" } as never).then(() => undefined, (error: unknown) => error);
      expect(stated).toBeInstanceOf(Error);
      expect((stated as Error).message).toMatch(/Cannot combine --unset author with/u);
      expect(JSON.stringify((stated as { context?: unknown }).context ?? {})).not.toContain("progressive");

      const argv = ["create", "Signed CLI", "--type", "Signed", "--template", "anonymous", "--description", "d", "--priority", "2", "--status", "open", "--tags", "t", "--body", "", "--ac", "a", "--estimated-minutes", "5"];
      const refused = context.runCli([...argv, "--create-mode", "strict", "--json"], { expectJson: true });
      expect(refused.code).not.toBe(0);
      expect(JSON.stringify(refused.json ?? JSON.parse(refused.stderr))).not.toContain("--create-mode progressive");
      expect(context.runCli([...argv, "--create-mode", "progressive", "--json"]).code).toBe(0);
    });
  });

  it("offers no missing-option retry while the template clears an author an enforced workflow policy requires (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Dated", folder: "dateds", required_create_fields: ["deadline"], required_create_repeatables: [] }]);
      await runTemplatesSave("anonymous", { unset: ["author"] }, { path: context.pmPath });
      const request = { title: "Dated", type: "Dated", template: "anonymous", createMode: "strict" } as never;
      const client = new PmClient({ pmRoot: context.pmPath });
      // Without a policy requiring the author, a deadline value completes the create, so the refusal offers it.
      const offered: unknown = await client.create(request).catch((error: unknown) => error);
      expect((offered as { context?: { recovery?: { suggested_flags?: string[] } } }).context?.recovery?.suggested_flags).toEqual(expect.arrayContaining(["--deadline"]));
      expect(context.runCli(["schema", "policy-put", "needs-author", "--definition", JSON.stringify({ effect: "refuse", rule: { kind: "require_fields", fields: ["author"] } }), "--json"]).code).toBe(0);
      expect(context.runCli(["schema", "policy-mode", "refuse", "--json"]).code).toBe(0);
      // Every retry with the template fails the policy (the author stays cleared), so none is offered.
      const refused: unknown = await client.create(request).catch((error: unknown) => error);
      expect(refused).toMatchObject({ context: { code: "missing_required_option", nextSteps: expect.arrayContaining([expect.stringContaining("no retry is offered with this template")]), recovery: { suggested_flags: [] } } });
      expect(JSON.stringify((refused as { context?: unknown }).context)).not.toMatch(/progressive|"defer/u);
      await expect(client.create({ title: "Dated", type: "Dated", template: "anonymous", deadline: "2026-12-31", createMode: "strict" } as never)).rejects.toMatchObject({ context: { code: "workflow_policy_refused" } });
    });
  });

  it("offers no retry past a template's legacy clear of a policy-required author, or its clear of an author a required field stores (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Dated", folder: "dateds", required_create_fields: ["deadline"], required_create_repeatables: [] }]);
      const client = new PmClient({ pmRoot: context.pmPath, author: "alex" });
      // A template value given as the legacy `none` token becomes a clear once the merged options are normalized.
      await runTemplatesSave("legacy", { author: "none" }, { path: context.pmPath });
      expect(context.runCli(["schema", "policy-put", "needs-author", "--definition", JSON.stringify({ effect: "refuse", rule: { kind: "require_fields", fields: ["author"] } }), "--json"]).code).toBe(0);
      expect(context.runCli(["schema", "policy-mode", "refuse", "--json"]).code).toBe(0);
      const legacy: unknown = await client.create(withCliMutationInput({ title: "Dated", type: "Dated", template: "legacy", createMode: "strict" }) as never).catch((error: unknown) => error);
      expect(legacy).toMatchObject({ context: { code: "missing_required_option", nextSteps: expect.arrayContaining([expect.stringContaining("no retry is offered with this template")]), recovery: { suggested_flags: [] } } });
      // SDK input keeps `none` as literal data: the template states an author, so the usual retries are offered.
      const literal: unknown = await client.create({ title: "Dated", type: "Dated", template: "legacy", createMode: "strict" } as never).catch((error: unknown) => error);
      expect(literal).toMatchObject({ context: { code: "missing_required_option", recovery: { suggested_flags: expect.arrayContaining(["--deadline"]) } } });
      expect(context.runCli(["schema", "policy-remove", "needs-author", "--json"]).code).toBe(0);
      // A required schema field storing the author meets the template's clear of it, which no value overrides.
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Bylined", folder: "bylineds", required_create_fields: [], required_create_repeatables: [] }]);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "byline", metadata_key: "author", type: "string", commands: ["create"], required_on_create: true }] }));
      await runTemplatesSave("anonymous", { unset: ["author"] }, { path: context.pmPath });
      const bylined: unknown = await client.create({ title: "Bylined", type: "Bylined", template: "anonymous", createMode: "strict" } as never).catch((error: unknown) => error);
      expect(bylined).toMatchObject({ context: { code: "missing_required_option", nextSteps: expect.arrayContaining([expect.stringContaining("no retry is offered with this template")]), recovery: { suggested_flags: [] } } });
      await expect(client.create({ title: "Bylined", type: "Bylined", template: "anonymous", byline: "Taylor", createMode: "strict" } as never)).rejects.toThrow(/Cannot combine --unset author/u);
    });
  });

  it("offers no retry past a template whose legacy author clear meets an author a schema field it sets stores (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Dated", folder: "dateds", required_create_fields: ["deadline"], required_create_repeatables: [] }]);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "byline", metadata_key: "author", type: "string", commands: ["create"] }] }));
      await runTemplatesSave("bylined", { author: "none", byline: "Taylor", unset: ["deadline"] }, { path: context.pmPath });
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      // The template's legacy author clear meets the author its `byline` sets: that conflict refuses before the strict contract.
      await expect(client.create(withCliMutationInput({ title: "Dated", type: "Dated", template: "bylined", createMode: "strict" }) as never)).rejects.toMatchObject(templateConflict("bylined", /^Cannot combine --unset author with its value flag$/u));
      // A collection token (`comment: none`) becomes a collection clear, not an unset entry, so it is no scalar clear.
      expect([...templateTokenClears(["comment", "author"], {}, undefined).cleared]).toEqual(["author"]);
      // Every mode meets the conflict, so no route the refusal withheld completes.
      await expect(client.create(withCliMutationInput({ title: "Dated", type: "Dated", template: "bylined", deadline: "2027-01-01", createMode: "progressive" }) as never)).rejects.toThrow(/Cannot combine --unset author/u);
    });
  });

  it("judges a template's legacy clear by its canonical unset entry, so a self-conflict on that field offers no retry (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Estimated", folder: "estimateds", required_create_fields: ["estimated_minutes"], required_create_repeatables: [] }]);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "budget", metadata_key: "estimated_minutes", type: "number", commands: ["create"] }] }));
      // `estimatedMinutes: none` becomes the unset entry `estimate`, while the template's `budget` stores the same field.
      await runTemplatesSave("budgeted", { unset: ["author"], estimatedMinutes: "none", budget: "30" }, { path: context.pmPath });
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      await expect(client.create(withCliMutationInput({ title: "Estimated", type: "Estimated", template: "budgeted", createMode: "strict" }) as never)).rejects.toMatchObject(templateConflict("budgeted", /^Cannot combine --unset estimate/u));
      await expect(client.create(withCliMutationInput({ title: "Estimated", type: "Estimated", template: "budgeted", createMode: "progressive" }) as never)).rejects.toThrow(/Cannot combine --unset/u);
      // A template token under `rank` clears `order`, as the normalization writes it.
      expect([...templateTokenClears(["order"], {}, undefined).cleared]).toEqual(["order"]);
    });
  });

  it("offers no scalar-clear retry while the template clears an author a required schema field stores (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Dated", folder: "dateds", required_create_fields: ["deadline"], required_create_repeatables: [] }]);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "byline", metadata_key: "author", type: "string", commands: ["create"], required_on_create: true }] }));
      await runTemplatesSave("anonymous", { unset: ["author", "deadline"] }, { path: context.pmPath });
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      // The template's clear of the required deadline is refused first; no retry with the template completes.
      const refusal = (await client.create({ title: "Dated", type: "Dated", template: "anonymous", createMode: "strict" } as never).catch((error: unknown) => error)) as { context?: { reason?: string; nextSteps?: string[] } };
      expect(refusal.context?.reason).toBe("strict_required_scalar_cleared");
      expect(refusal.context?.nextSteps).toEqual([expect.stringContaining("no retry is offered with this template")]);
      await expect(client.create({ title: "Dated", type: "Dated", template: "anonymous", deadline: "2027-01-01", createMode: "strict" } as never)).rejects.toMatchObject({ context: { code: "missing_required_option" } });
    });
  });

  it("lets a client's default supply the author a template leaves blank, as the type requires (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Signed", folder: "signeds", required_create_fields: ["author"], required_create_repeatables: [] }]);
      await runTemplatesSave("blank", { author: "" }, { path: context.pmPath });
      const created = await new PmClient({ pmRoot: context.pmPath, author: "importer" }).create({ title: "Signed", type: "Signed", template: "blank", createMode: "progressive" } as never);
      expect(created.item.author).toBe("importer");
      expect(await historyAuthors(context.pmPath, created.item.id)).toEqual(["importer"]);
    });
  });

  it("refuses a template that conflicts with itself before its missing-option refusal, and offers no retry past an author clear an undecided type may require (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["package", "install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Dated", folder: "dateds", required_create_fields: ["deadline"], required_create_repeatables: [] }]);
      const client = new PmClient({ pmRoot: context.pmPath });
      const refusal = async (template: string) => ((await client.create({ title: "Dated", type: "Dated", template, createMode: "strict" } as never).catch((error: unknown) => error)) as { context?: { code?: string; nextSteps?: string[]; recovery?: { suggested_flags?: string[] } } }).context;
      // The template clears tags and adds one, so every retry with it meets that conflict.
      await runTemplatesSave("tagged", { unset: ["author", "tags"], addTags: ["blue"] }, { path: context.pmPath });
      await expect(client.create({ title: "Dated", type: "Dated", template: "tagged", createMode: "strict" } as never)).rejects.toMatchObject(templateConflict("tagged", /^Cannot combine --unset tags with --add-tags$/u));
      // An empty companion in a hand-written template meets no clear, so the missing deadline's routes are offered and complete with it.
      await writeFile(path.join(context.pmPath, "templates", "emptied.json"), JSON.stringify({ name: "emptied", options: { unset: ["tags"], addTags: [] } }));
      expect(await refusal("emptied")).toMatchObject({ code: "missing_required_option", recovery: { suggested_flags: expect.arrayContaining(["--deadline"]) } });
      await expect(client.create({ title: "Dated", type: "Dated", template: "emptied", deadline: "2027-01-01", createMode: "strict" } as never)).resolves.toMatchObject({ item: { deadline: expect.stringContaining("2027-01-01") } });
      await expect(client.create({ title: "Dated", type: "Dated", template: "tagged", deadline: "2026-12-31", createMode: "strict" } as never)).rejects.toThrow(/Cannot combine --unset tags with --add-tags/u);
      // A create schema field storing the type leaves the destination, and so any policy requiring the author, undecided.
      await runTemplatesSave("anonymous", { unset: ["author"] }, { path: context.pmPath });
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "chosen_type", metadata_key: "type", type: "string", commands: ["create"] }] }));
      const undecided = await refusal("anonymous");
      expect(undecided).toMatchObject({ code: "missing_required_option", recovery: { suggested_flags: [] } });
      expect(undecided?.nextSteps).toEqual(expect.arrayContaining([expect.stringContaining("no retry is offered with this template")]));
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

  it("carries a client's default author into the items a plan materialize creates (pm-u3f7di)", async () => {
    await withTempPmPath(async (context) => {
      // A type whose create policy disables a stated --author: the client default must not count as one.
      await writeItemTypeDefinitions(context.pmPath, [
        { name: "Step", folder: "steps", required_create_fields: [], required_create_repeatables: [], command_option_policies: [{ command: "create", option: "author", enabled: false }] },
      ]);
      const client = new PmClient({ pmRoot: context.pmPath, author: "planner" });
      expect((await client.create({ title: "Direct", type: "Step", createMode: "progressive" })).item.author).toBe("planner");
      const plan = await client.planCreate({ title: "Plan", createMode: "progressive" });
      const planId = plan.plan.id;
      await client.planAddStep(planId, { stepTitle: "Materialized step" } as never);
      await client.plan("approve", planId, {} as never);
      const materialized = await client.planMaterialize(planId, { steps: "all", materializeType: "Step" } as never);
      const childId = materialized.materialized?.[0]?.id as string;
      expect(await storedItem(context.pmPath, "steps", childId)).toMatch(/^author: planner$/mu);
      expect(await historyAuthors(context.pmPath, childId)).toEqual(["planner"]);
    });
  });

  it("marks only a dispatch whose author came from the client default (pm-u3f7di)", () => {
    expect(hasClientDefaultAuthor({ [CLIENT_DEFAULT_AUTHOR]: true })).toBe(true);
    expect(hasClientDefaultAuthor({})).toBe(false);
  });

  it("drops a schema field definition that would store metadata only pm writes, and names it in validate (pm-oz8dx7)", async () => {
    expect([...PM_OWNED_METADATA_KEYS].sort()).toEqual(["body", "claim_principal", "closed_at", "created_at", "deferred_fields", "front_matter", "id", "pm_format_version", "test_runs", "updated_at"]);
    // The item file uses the last two itself, so an item would lose the one and be replaced by the other (pm-9vo99j).
    for (const metadataKey of ["pm_format_version", "claim_principal", "test_runs", "body", "front_matter"]) {
      expect(inspectRuntimeFieldDefinition({ key: "custom", metadata_key: metadataKey }).loss.dropped).toBe("metadata_key_pm_owned");
    }
    // A writer about to store such a definition refuses it with the typed code, before the registry would drop it.
    expect(() => assertFieldDefinitionOptionsAvailable({ key: "stamp", metadata_key: "closed_at" } as never)).toThrow(expect.objectContaining({ context: expect.objectContaining({ code: "schema_field_metadata_key_pm_owned" }) }));
    expect(() => assertFieldDefinitionOptionsAvailable({ key: "ticket", metadata_key: "external_ticket" } as never)).not.toThrow();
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

      // schema add-field refuses an upsert that keeps a stored pm-owned metadata key, instead of reporting a field
      // the registry then drops; a field key that is item metadata already refuses as a built-in collision.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "custom_stamp", metadata_key: "created_at", type: "string" }] }));
      await expect(runSchemaAddField("custom_stamp", { type: "string" } as never, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "schema_field_metadata_key_pm_owned" } });
      await expect(runSchemaAddField("test_runs", { type: "string" } as never, { path: context.pmPath })).rejects.toThrow(/collides with built-in item metadata "test_runs"/u);
      await expect(runSchemaAddField("front_matter", { type: "object" } as never, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "schema_field_metadata_key_pm_owned", required: expect.stringContaining("front_matter") } });

      // A rename onto a pm-owned key refuses before a plan is stored, so no item value moves into pm's metadata.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "stamp", type: "string" }] }));
      await expect(runSchemaEvolutionMigration({ kind: "rename-field", from: "stamp", to: "closed_at" }, { dryRun: true }, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "schema_field_metadata_key_pm_owned" } });
      // The refusal comes before any item is planned, so an item holding the source still gets it, not a target collision.
      const stamped = await new PmClient({ pmRoot: context.pmPath }).create({ title: "Stamped", type: "Task", stamp: "s1", createMode: "progressive" } as never);
      expect(await storedItem(context.pmPath, "tasks", stamped.item.id)).toMatch(/^stamp: s1$/mu);
      await expect(runSchemaEvolutionMigration({ kind: "rename-field", from: "stamp", to: "created_at" }, { dryRun: true }, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "schema_field_metadata_key_pm_owned" } });
      // A rename's target is judged even when the registry dropped its source, so a preview refuses what execution would.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "stamp", metadata_key: "created_at", type: "string" }] }));
      await expect(runSchemaEvolutionMigration({ kind: "rename-field", from: "stamp", to: "title" }, { dryRun: true }, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "schema_field_option_collision" } });
      // The preview judges the stored entry staging copies, commands included: a list-only field renamed to `limit` would
      // shadow `pm list --limit`, while one renamed to `create_mode` shadows nothing on list.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "legacy", metadata_key: "created_at", commands: ["list"], type: "string" }] }));
      await expect(runSchemaEvolutionMigration({ kind: "rename-field", from: "legacy", to: "limit" }, { dryRun: true }, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "schema_field_option_collision" } });
      await expect(runSchemaEvolutionMigration({ kind: "rename-field", from: "legacy", to: "create_mode" }, { dryRun: true }, { path: context.pmPath })).resolves.toBeDefined();
      // A source declared only inline in settings.json is judged by the registry's entry, as before: renaming it onto
      // `title` refuses in preview instead of returning a plan execution would reject.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [] }));
      const settingsPath = path.join(context.pmPath, "settings.json");
      const settingsBefore = await readFile(settingsPath, "utf8");
      const inline = JSON.parse(settingsBefore) as { schema: { fields?: unknown[] } };
      inline.schema.fields = [{ key: "stamp", type: "string" }];
      await writeFile(settingsPath, JSON.stringify(inline));
      await expect(runSchemaEvolutionMigration({ kind: "rename-field", from: "stamp", to: "title" }, { dryRun: true }, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "schema_field_option_collision" } });
      await writeFile(settingsPath, settingsBefore);
      // An update-only field may take a name create owns: `--defer-reason` is free on update.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "stamp", metadata_key: "created_at", commands: ["update"], type: "string" }] }));
      await expect(runSchemaEvolutionMigration({ kind: "rename-field", from: "stamp", to: "defer_reason" }, { dryRun: true }, { path: context.pmPath })).resolves.toBeDefined();
      // A rename from pm-owned metadata refuses too, though the registry dropped the source definition: items move by field key.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "deferred_fields", type: "string_array" }] }));
      await expect(runSchemaEvolutionMigration({ kind: "rename-field", from: "deferred_fields", to: "custom_deferrals" }, {}, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "schema_field_metadata_key_pm_owned" } });
      expect(await storedItem(context.pmPath, "issues", kept.json.id as string)).toMatch(/deferred_fields\[1\]/u);

      // A plan an earlier pm stored and staged is not judged again on resume, so each pending item move refuses instead,
      // and the transaction compensates: the deferral ledger stays where pm writes it.
      const request = { kind: "rename-field", from: "deferred_fields", to: "custom_deferrals" } as const;
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "deferred_fields", type: "string_array" }, { key: "custom_deferrals", type: "string_array" }] }));
      const plan = planSchemaEvolutionMigration([{ id: kept.json.id, type: "Issue", status: "open", deferred_fields: [{ field: "deadline" }] } as never], { migrationId: "pre-upgrade", request });
      await mkdir(path.join(context.pmPath, "transactions", "schema"), { recursive: true });
      await writeFile(path.join(context.pmPath, "transactions", "schema", "pre-upgrade-plan.json"), JSON.stringify({ schema_version: 1, plan, created_at: "2026-12-01T00:00:00.000Z" }));
      await expect(runSchemaEvolutionMigration(request, { migrationId: "pre-upgrade" }, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "schema_field_metadata_key_pm_owned" } });
      expect(await storedItem(context.pmPath, "issues", kept.json.id as string)).toMatch(/deferred_fields\[1\]/u);

      // A profile whose field upsert keeps a stored pm-owned metadata key refuses in preview and apply alike.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "story_points", metadata_key: "created_at", type: "number" }] }));
      for (const dryRun of [true, false]) {
        await expect(runProfileApply("agile", { dryRun } as never, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "schema_field_metadata_key_pm_owned", field: "story_points" } });
      }
    });
    // A field that stores its values under its own key keeps that storage whatever option its key names, so items
    // stored under it stay readable (`_created_at` beside pm's `created_at`).
    expect(inspectRuntimeFieldDefinition({ key: "_created_at", cli_flag: "import-label", type: "string" }).resolved).toMatchObject({ metadata_key: "_created_at" });
  });
});
