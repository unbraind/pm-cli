/**
 * An update that closes an item stores its other fields and the closure in one locked write (pm-9u18ud), and an item
 * that ended another way, such as a canceled one, is closed without force (GH-1904).
 */
import { link, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyExtensionHookRegistry, resetActiveExtensionRuntimeState, setActiveExtensionHooks, setActiveExtensionServices } from "../../../../src/core/extensions/index.js";
import * as locks from "../../../../src/core/lock/lock.js";
import { PmCliError } from "../../../../src/core/shared/errors.js";
import { mutateItem } from "../../../../src/core/store/item-store.js";
import { readSettings } from "../../../../src/core/store/settings.js";
import { EXIT_CODE } from "../../../../src/core/shared/constants.js";
import { runWorkflowPolicyAction } from "../../../../src/sdk/governance/workflow-policy.js";
import { runClaim } from "../../../../src/sdk/lifecycle/claim.js";
import { runClose } from "../../../../src/sdk/lifecycle/close.js";
import { runCloseMany } from "../../../../src/sdk/lifecycle/close-many.js";
import { readItemRevision, withExpectedItemRevisions } from "../../../../src/sdk/lifecycle/item-revision.js";
import { runUpdate } from "../../../../src/sdk/lifecycle/update.js";
import { runUpdateMany } from "../../../../src/sdk/lifecycle/update-many.js";
import { PmClient } from "../../../../src/sdk/runtime.js";
import { withIsolatedHarnessEnvironment } from "../../../helpers/withIsolatedHarnessEnvironment.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

afterEach(() => { resetActiveExtensionRuntimeState(); vi.restoreAllMocks(); });

const acquire = locks.acquireLockLease;

/** Let another writer change the item between the read a write was planned from and the lock it is written under. */
function whenItemIsLocked(id: string, change: () => Promise<unknown>): void {
  let pending = true;
  vi.spyOn(locks, "acquireLockLease").mockImplementation(async (...args) => {
    if (pending && args[1] === id) {
      pending = false;
      await change();
    }
    return acquire(...args);
  });
}

const itemFile = (context: TempPmContext, id: string) => path.join(context.pmPath, "tasks", `${id}.toon`);
const historyFile = (context: TempPmContext, id: string) => path.join(context.pmPath, "history", `${id}.jsonl`);
const bytes = async (context: TempPmContext, id: string) => Promise.all([itemFile(context, id), historyFile(context, id)].map((file) => readFile(file, "utf8")));
type Entry = { op: string; message?: string; patch: Array<{ op: string; path: string }>; context?: Record<string, unknown> };
const entries = async (context: TempPmContext, id: string) => (await readFile(historyFile(context, id), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Entry);
const create = async (client: PmClient, options: Record<string, unknown> = {}): Promise<string> =>
  (await client.create({ title: "Work", type: "Task", createMode: "progressive", ...options } as never)).item.id;

/** Store a completion time on an item as a release before GH-1931 did, whatever its status. */
async function storeOlderCompletionTime(context: TempPmContext, id: string, time: string): Promise<void> {
  await mutateItem({
    pmRoot: context.pmPath, settings: await readSettings(context.pmPath), id, op: "update", author: "holder",
    mutate: ({ metadata }) => { metadata.completed_at = time; return { changedFields: ["completed_at"] }; },
  });
}

async function governance(context: TempPmContext, values: Record<string, unknown>): Promise<void> {
  const file = path.join(context.pmPath, "settings.json");
  const settings = JSON.parse(await readFile(file, "utf8")) as { governance?: Record<string, unknown> };
  await writeFile(file, JSON.stringify({ ...settings, governance: { ...settings.governance, preset: "custom", ...values } }));
}

describe("an update that closes its item (pm-9u18ud)", () => {
  it("stores its other fields and the closure as one history entry", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const id = await create(client);
      const result = await client.update(id, { status: "closed", closeReason: "Shipped", title: "Renamed", priority: "1", message: "Delivered" });
      const [created, closed, ...others] = await entries(context, id);
      expect(others).toEqual([]);
      expect(created).toMatchObject({ op: "create" });
      expect(closed).toMatchObject({ op: "close", message: "Delivered", context: { completion: { source: "close_time" } } });
      expect(closed!.patch.map((step) => step.path)).toEqual(expect.arrayContaining(["/metadata/title", "/metadata/priority", "/metadata/status", "/metadata/closed_at"]));
      expect((await client.get(id)).item).toMatchObject({ title: "Renamed", priority: 1, status: "closed", close_reason: "Shipped" });
      expect(result.changed_fields).toEqual(expect.arrayContaining(["title", "priority", "status", "close_reason"]));
      expect(new Set(result.changed_fields).size).toBe(result.changed_fields.length);
      expect(result.warnings.filter((warning) => warning === "auto_routed_from_update_to_close")).toHaveLength(1);
      const verified = context.runCli(["history", id, "--verify", "--json"], { expectJson: true });
      expect(verified.code, verified.stderr).toBe(0);
    });
  });

  it.each([
    ["close", { title: "Renamed" }],
    ["update", { title: "Renamed" }],
  ])("leaves the item as it was when a workflow policy for %s refuses, and records one refusal", async (operation, fields) => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder", noExtensions: true });
      const id = await create(client);
      const global = { path: context.pmPath };
      await runWorkflowPolicyAction("policy-put", "gate", { definition: { id: "gate", description: "Reviewed work only.", effect: "refuse", subject: { operations: [operation] }, rule: { kind: "authors", authors: ["reviewer"] } } }, global);
      await runWorkflowPolicyAction("policy-mode", "refuse", {}, global);
      const before = await bytes(context, id);
      await expect(client.update(id, { status: "closed", closeReason: "Shipped", ...fields })).rejects.toMatchObject({ context: { policy_violations: [{ policy_id: "gate" }] } });
      expect(await bytes(context, id)).toEqual(before);
      const refusals = (await readFile(path.join(context.pmPath, "history", "_workspace.jsonl"), "utf8")).split("\n").filter((line) => line.includes('"op":"policy_refused"'));
      expect(refusals).toHaveLength(1);
      // A closure alone changes no field, so only a rule for closures judges it.
      const bare = client.update(id, { status: "closed", closeReason: "Shipped" });
      await (operation === "close" ? expect(bare).rejects.toMatchObject({ context: { policy_violations: [{ policy_id: "gate" }] } }) : expect(bare).resolves.toMatchObject({ item: { status: "closed" } }));
    });
  });

  it("holds the field edits to the rules for the item as it was, and the closure to those for its own change", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder", noExtensions: true });
      const global = { path: context.pmPath };
      await runWorkflowPolicyAction("policy-mode", "refuse", {}, global);
      const others = { authors: ["reviewer"] };
      const cases: Array<[string, Record<string, unknown> | undefined, Record<string, unknown>, boolean]> = [
        ["fields of open items", { operations: ["update"], statuses: ["open"] }, { kind: "field_writers", fields: ["title"], ...others }, false],
        ["fields of open items in any operation", { statuses: ["open"] }, { kind: "field_writers", fields: ["title"], ...others }, false],
        ["fields of closed items", { statuses: ["closed"] }, { kind: "field_writers", fields: ["title"], ...others }, true],
        ["fields an update needs", { operations: ["update"] }, { kind: "require_fields", fields: ["assignee"] }, true],
        ["transitions of updates", { operations: ["update"] }, { kind: "transition", allowed: [["open", "in_progress"]] }, true],
        ["transitions of closures", { operations: ["close"] }, { kind: "transition", allowed: [["in_progress", "closed"]] }, false],
        ["approved updates", { operations: ["update"] }, { kind: "approval", fields: ["title"], ...others }, true],
      ];
      for (const [name, subject, rule, allowed] of cases) {
        const id = await create(client, { assignee: "holder" });
        await runWorkflowPolicyAction("policy-put", "gate", { definition: { id: "gate", description: name, effect: "refuse", subject, rule } }, global);
        const closing = client.update(id, { status: "closed", closeReason: "Shipped", title: "Renamed" });
        await (allowed ? expect(closing, name).resolves.toMatchObject({ item: { status: "closed", title: "Renamed" } }) : expect(closing, name).rejects.toMatchObject({ context: { policy_violations: [{ policy_id: "gate" }] } }));
        await runWorkflowPolicyAction("policy-remove", "gate", {}, global);
      }
      // What a cancellation recorded is there for the rules of the edits, and gone for the closure.
      const canceled = await create(client);
      await client.update(canceled, { status: "canceled", closeReason: "Not needed" });
      await runWorkflowPolicyAction("policy-put", "gate", { definition: { id: "gate", description: "Canceled items name their reason.", effect: "refuse", subject: { statuses: ["canceled"] }, rule: { kind: "require_fields", fields: ["title", "close_reason"] } } }, global);
      expect((await client.update(canceled, { status: "closed", closeReason: "Shipped", title: "Renamed" })).item).toMatchObject({ status: "closed", close_reason: "Shipped" });
      // What the update itself changes about a canceled item, its reason or its claim, is an edit like any other.
      await governance(context, { require_close_reason: false });
      for (const [field, options] of [["close_reason", { unset: ["close-reason"] }], ["assignee", { title: "Renamed" }]] as const) {
        await runWorkflowPolicyAction("policy-remove", "gate", {}, global);
        const ended = await create(client);
        await client.update(ended, { status: "canceled", closeReason: "Not needed" });
        if (field === "assignee") await writeFile(itemFile(context, ended), `${await readFile(itemFile(context, ended), "utf8")}\nassignee: holder`);
        await runWorkflowPolicyAction("policy-put", "gate", { definition: { id: "gate", description: "Reviewed changes.", effect: "refuse", subject: { operations: ["update"], statuses: ["canceled"] }, rule: { kind: "field_writers", fields: [field], ...others } } }, global);
        await expect(client.update(ended, { status: "closed", ...options } as never), field).rejects.toMatchObject({ context: { policy_violations: [{ policy_id: "gate" }] } });
      }
    });
  });

  it("shows a guard for the closure the edited item wherever it reads it, and stores nothing when that guard refuses", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const id = await create(client);
      const other = await create(client, { title: "Other" });
      // Another spelling reaches the same file, as on a file system that ignores case.
      const alias = id.toUpperCase();
      if (!(await stat(itemFile(context, alias)).then(() => true, () => false))) await link(itemFile(context, id), itemFile(context, alias));
      const read: unknown[] = [];
      const hooks = createEmptyExtensionHookRegistry();
      hooks.beforeMutation = [{ layer: "project", name: "reader", run: async ({ operation, sdk }) => {
        const listed = await sdk.list();
        const titleOf = async (spelling: string) => (await sdk.get(spelling))?.item.title;
        read.push([operation, await titleOf(id), await titleOf(alias), listed.find((item) => item.id === id)?.title, await titleOf(other), listed.find((item) => item.id === other)?.title]);
        return operation === "close" ? { allow: false, code: "gate_denied", remediation: "Never." } : { allow: true };
      } }];
      setActiveExtensionHooks(hooks);
      const before = await bytes(context, id);
      await expect(runUpdate(id, { status: "closed", closeReason: "Shipped", title: "Draft" }, { path: context.pmPath })).rejects.toMatchObject({ context: { code: "gate_denied" } });
      expect(read).toEqual([["update", "Work", "Work", "Work", "Other", "Other"], ["close", "Draft", "Draft", "Draft", "Other", "Other"]]);
      expect(await bytes(context, id)).toEqual(before);
    });
  });

  it.each([
    ["strict", {}], ["strict", { title: "Renamed" }], ["warn", {}], ["warn", { title: "Renamed" }],
  ] as const)("judges the transition from the status the lock finds, under %s rules with %j", async (enforcement, fields) => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const id = await create(client);
      const settingsFile = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsFile, "utf8")) as { schema?: object };
      await writeFile(settingsFile, JSON.stringify({ ...settings, schema: { ...settings.schema, type_workflows: [{ type: "Task", allowed_transitions: [["open", "canceled"], ["open", "closed"]] }] } }));
      await governance(context, { workflow_enforcement: enforcement });
      whenItemIsLocked(id, async () => writeFile(itemFile(context, id), (await readFile(itemFile(context, id), "utf8")).replace(/^(\s*status:\s*)open$/mu, "$1canceled")));
      const outcome = await client.update(id, { status: "closed", closeReason: "Shipped", ...fields }).then((result) => result.warnings, (error: Error) => error.message);
      const refused = "Disallowed transition for type \"Task\": canceled -> closed";
      if (enforcement === "strict") expect(outcome).toContain(refused);
      else expect((outcome as string[]).filter((warning) => warning.includes(refused))).toHaveLength(1);
      expect((await client.get(id)).item.status).toBe(enforcement === "strict" ? "canceled" : "closed");
    });
  });

  it("judges the transition for the type a schema field stores", async () => {
    await withTempPmPath(async (context) => {
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "chosen_type", metadata_key: "type", type: "string", cli_flag: "chosen-type", commands: ["update"] }] }));
      const settingsFile = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsFile, "utf8")) as { schema?: object };
      await writeFile(settingsFile, JSON.stringify({ ...settings, schema: { ...settings.schema, type_workflows: [{ type: "Issue", allowed_transitions: [["open", "in_progress"]] }] } }));
      await governance(context, { workflow_enforcement: "strict" });
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const id = await create(client);
      const before = await bytes(context, id);
      await expect(client.update(id, { status: "closed", closeReason: "Shipped", chosenType: "Issue" } as never)).rejects.toThrow('Disallowed transition for type "Issue"');
      await expect(client.update(id, { status: "blocked", chosenType: "Issue" } as never)).rejects.toThrow('Disallowed transition for type "Issue": open -> blocked');
      expect(await bytes(context, id)).toEqual(before);
      // The field stores its value as it is, also where the option would take that for the alias of a type with a rule.
      const configured = JSON.parse(await readFile(settingsFile, "utf8")) as { schema: { type_workflows: object[] } };
      configured.schema.type_workflows.push({ type: "Review", allowed_transitions: [] });
      await writeFile(settingsFile, JSON.stringify({ ...configured, item_types: { definitions: [{ name: "Review", folder: "reviews", aliases: ["issues"] }] } }));
      await expect(client.update(await create(client), { status: "blocked", type: "issues" })).rejects.toThrow('Disallowed transition for type "Review"');
      await expect(client.update(await create(client), { status: "blocked", chosenType: "issues" } as never)).resolves.toMatchObject({ item: { type: "issues", status: "blocked" } });
      // A forbidden transition is named before a missing reason, which would not help it.
      await governance(context, { require_close_reason: true });
      await expect(client.update(id, { status: "closed", type: "Issue" })).rejects.toThrow('Disallowed transition for type "Issue"');
      expect(await bytes(context, id)).toEqual(before);
      // The rule of the type that the item leaves does not hold it back.
      const issue = await create(client, { type: "Issue", createMode: "progressive" });
      await expect(client.update(issue, { status: "closed", closeReason: "Shipped", chosenType: "Task" } as never)).resolves.toMatchObject({ item: { type: "Task", status: "closed" } });
    });
  });

  it("refuses an edit no read accepts although the closure would replace its value", async () => {
    await withTempPmPath(async (context) => {
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "delivery", metadata_key: "completed_at", type: "string", cli_flag: "delivery", commands: ["update"] }] }));
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const id = await create(client);
      const before = await bytes(context, id);
      const closure = { status: "closed", closeReason: "Shipped", completedAt: "2026-01-02T00:00:00.000Z" };
      await expect(client.update(id, { ...closure, delivery: "not a timestamp" } as never)).rejects.toThrow("no read accepts");
      expect(await bytes(context, id)).toEqual(before);
      // While a storage service can still supply values, the stored contents are judged, and there the closure replaced this one.
      const other = await create(client);
      setActiveExtensionServices({ overrides: [{ layer: "project", name: "storage", service: "item_store_write", run: () => undefined }] });
      await expect(runUpdate(other, { ...closure, delivery: "not a timestamp" } as never, { path: context.pmPath })).resolves.toMatchObject({ item: { status: "closed", completed_at: closure.completedAt } });
      resetActiveExtensionRuntimeState();
      await expect(client.update(id, { ...closure, delivery: "2026-01-01T00:00:00.000Z" } as never)).resolves.toMatchObject({ item: { status: "closed" } });
    });
  });

  it("refuses to store what a read would take for another item, whoever sets it (pm-9vo99j)", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const id = await create(client);
      const before = await bytes(context, id);
      const { item } = await client.get(id, { full: true });
      const write = (value: unknown) => readSettings(context.pmPath).then((settings) => mutateItem({
        pmRoot: context.pmPath, settings, id, op: "update", author: "holder", extensionFieldNames: ["front_matter"],
        mutate: ({ metadata }) => { Object.assign(metadata, { front_matter: value }); return { changedFields: ["front_matter"] }; },
      }));
      // A copy of the item reads back as an item, and any other value as none.
      for (const value of [{ ...item, title: "Nested" }, "text"]) await expect(write(value)).rejects.toMatchObject({ exitCode: EXIT_CODE.USAGE, context: { field: "front_matter" }, message: expect.stringContaining("reserves the name front_matter") });
      expect(await bytes(context, id)).toEqual(before);
    });
  });

  it("judges the transition for the stored type when the update leaves it alone", async () => {
    await withTempPmPath(async (context) => {
      // The field answers to the message too, but a closing update keeps the message for its history entry.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "chosen_type", metadata_key: "type", type: "string", cli_flag: "chosen-type", cli_aliases: ["message"], commands: ["update"] }] }));
      const settingsFile = path.join(context.pmPath, "settings.json");
      const settings = JSON.parse(await readFile(settingsFile, "utf8")) as { schema?: object };
      await writeFile(settingsFile, JSON.stringify({ ...settings, schema: { ...settings.schema, type_workflows: [{ type: "Task", allowed_transitions: [["open", "in_progress"]] }] } }));
      await governance(context, { workflow_enforcement: "strict" });
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const id = await create(client);
      const before = await bytes(context, id);
      await expect(client.update(id, { title: "Renamed", status: "closed", closeReason: "Shipped", message: "Issue" })).rejects.toThrow('Disallowed transition for type "Task"');
      expect(await bytes(context, id)).toEqual(before);
      const issue = await create(client, { type: "Issue" });
      await expect(client.update(issue, { title: "Renamed", status: "closed", closeReason: "Shipped", message: "Task" })).resolves.toMatchObject({ item: { type: "Issue", status: "closed" } });
    });
  });

  it("closes the item the update was planned for when another answers to its stored id", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const peer = await create(client, { id: "pm-beta" });
      // An import can store an id that begins with a hash, which is also the shorthand of another item's id.
      const imported = `#${peer}`;
      const source = await readFile(itemFile(context, peer), "utf8");
      await writeFile(itemFile(context, imported), source.replace(peer, `"${imported}"`));
      const before = await bytes(context, peer);
      await client.update(`#${imported}`, { title: "Renamed", status: "closed", closeReason: "Shipped" });
      expect(await bytes(context, peer)).toEqual(before);
      expect(await readFile(itemFile(context, imported), "utf8")).toMatch(/closed/u);
    });
  });

  it.each([{}, { title: "Renamed" }])("refuses a strict closure over a child reopened while it waited for the lock: %j", async (fields) => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const evidence = { resolution: "Done", expectedResult: "Works", actualResult: "Works", acceptanceCriteria: "Works" };
      const parent = await create(client, evidence);
      const child = await create(client, { parent, ...evidence });
      await client.close(child, "Shipped");
      await governance(context, { close_validation_default: "strict" });
      const before = await bytes(context, parent);
      whenItemIsLocked(parent, () => client.update(child, { status: "open" }));
      await expect(client.update(parent, { status: "closed", closeReason: "Shipped", ...fields })).rejects.toThrow(/active child/u);
      expect(await bytes(context, parent)).toEqual(before);
    });
  });

  it("unblocks the dependents the stored item names, and stamps a completion an edit leaves empty", async () => {
    await withTempPmPath(async (context) => {
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "delivery", metadata_key: "completed_at", type: "string", cli_flag: "delivery", commands: ["update"] }] }));
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const waiting = await create(client, { status: "blocked", blockedReason: "Waits" });
      const linked = await create(client);
      const result = await client.update(linked, { status: "closed", closeReason: "Shipped", dep: [`id=${waiting},kind=blocks`], delivery: "" } as never);
      expect(result.warnings).toContainEqual(expect.stringMatching(new RegExp(`^auto_unblocked:${waiting}`, "u")));
      expect((await client.get(waiting)).item.status).toBe("open");
      expect(result.item.completed_at).toBe(result.item.closed_at);
      expect((await entries(context, linked)).at(-1)).toMatchObject({ context: { completion: { source: "close_time" } } });
      // What it stores for the closure of a canceled item is not taken for what the cancellation recorded.
      const ended = await create(client);
      await client.update(ended, { status: "canceled", closeReason: "Not needed" });
      const delivery = "2026-01-01T00:00:00.000Z";
      expect((await client.update(ended, { status: "closed", closeReason: "Shipped", delivery } as never)).item).toMatchObject({ status: "closed", close_reason: "Shipped", completed_at: delivery });
      const same = await create(client);
      await client.update(same, { status: "canceled", closeReason: "Not needed" });
      await storeOlderCompletionTime(context, same, delivery);
      expect((await client.update(same, { status: "closed", closeReason: "Shipped", title: "Renamed", delivery } as never)).item).toMatchObject({ title: "Renamed", completed_at: delivery });
      // A link the same update removes blocks nothing any more, so the closure has nothing to unblock.
      const kept = await create(client, { status: "blocked", blockedReason: "Waits" });
      const unlinked = await create(client, { dep: [`id=${kept},kind=blocks`] });
      expect((await client.update(unlinked, { status: "closed", closeReason: "Shipped", clearDeps: true } as never)).warnings.join()).not.toContain("auto_unblocked");
      expect((await client.get(kept)).item.status).toBe("blocked");
    });
  });

  it.each(["close", "update"])("shows guards the edit and then the closure, and writes nothing when the one for %s refuses", async (denied) => {
    await withTempPmPath(async (context) => {
      const id = await create(new PmClient({ pmRoot: context.pmPath, author: "holder" }));
      const seen: Array<{ operation: string; change: unknown }> = [];
      const hooks = createEmptyExtensionHookRegistry();
      let refuse = true;
      hooks.beforeMutation = [{ layer: "project", name: "gate", run: ({ operation, before, after, changed_fields }) => {
        seen.push({ operation, change: { before: before?.metadata.title, after: [after?.metadata.title, after?.metadata.status], changed_fields } });
        return refuse && operation === denied ? { allow: false, code: "gate_denied", remediation: "Never." } : { allow: true };
      } }];
      setActiveExtensionHooks(hooks);
      const before = await bytes(context, id);
      const close = () => runUpdate(id, { status: "closed", closeReason: "Shipped", title: "Renamed" }, { path: context.pmPath });
      await expect(close()).rejects.toMatchObject({ context: { code: "gate_denied" } });
      expect(await bytes(context, id)).toEqual(before);
      refuse = false;
      seen.length = 0;
      await close();
      expect(seen.map(({ operation }) => operation)).toEqual(["update", "close"]);
      expect(seen[0]!.change).toEqual({ before: "Work", after: ["Renamed", "open"], changed_fields: ["title"] });
      expect(seen[1]!.change).toMatchObject({ before: "Renamed", after: ["Renamed", "closed"], changed_fields: expect.not.arrayContaining(["title"]) });
    });
  });

  it("leaves the item as it was when another principal holds it", async () => {
    await withTempPmPath(async (context) => {
      const id = await create(new PmClient({ pmRoot: context.pmPath, author: "holder" }), { assignee: "holder" });
      await governance(context, { ownership_enforcement: "strict" });
      const before = await bytes(context, id);
      const other = new PmClient({ pmRoot: context.pmPath, author: "other" });
      await expect(other.update(id, { status: "closed", closeReason: "Shipped", title: "Renamed" })).rejects.toMatchObject({ exitCode: EXIT_CODE.CONFLICT });
      expect(await bytes(context, id)).toEqual(before);
    });
  });

  it("closes the item with the same fields when it was reopened before the write", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const id = await create(client);
      await client.close(id, "Shipped");
      const closed = await bytes(context, id);
      await client.update(id, { status: "open" });
      const reopened = await bytes(context, id);
      const store = async ([item, history]: string[]) => { await writeFile(itemFile(context, id), item!); await writeFile(historyFile(context, id), history!); };
      await store(closed);
      whenItemIsLocked(id, () => store(reopened));
      const result = await client.update(id, { status: "closed", closeReason: "Shipped", title: "Renamed" });
      expect(result.warnings).toContain("auto_routed_from_update_to_close");
      expect(result.warnings).not.toContain("terminal_state_unchanged");
      expect((await client.get(id)).item).toMatchObject({ status: "closed", title: "Renamed" });
      expect((await entries(context, id)).map((entry) => entry.op)).toEqual(["create", "close", "update", "close"]);
    });
  });

  it("names no released claim for an assignee the same update wrote, also when a dependent refuses its unblocking", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const blocker = await create(client);
      const dependent = await create(client, { status: "blocked", blockedBy: blocker, blockedReason: "waiting" });
      const stale = (await readItemRevision(dependent, { pmRoot: context.pmPath })).item_hash;
      await client.update(dependent, { title: "Edited by a peer" });
      const refusal = await withExpectedItemRevisions([{ id: dependent, itemHash: stale }], () => runUpdate(blocker, { status: "closed", closeReason: "done", assignee: "someone" }, { path: context.pmPath }), { pmRoot: context.pmPath })
        .then(() => { throw new Error("expected a post-close refusal"); }, (error: unknown) => error as PmCliError);
      expect(refusal.context.reason).toBe("post_close_auto_unblock_refused");
      expect(refusal.context.details).toMatchObject({ pending_unblock: [dependent] });
      expect(refusal.context.details).not.toHaveProperty("released_claim");
      expect((await client.get(blocker)).item).toMatchObject({ status: "closed" });
    });
  });

  it.each<[string, (id: string, pmPath: string) => Promise<{ released_claim?: unknown }>]>([
    ["a close", (id, pmPath) => runClose(id, "Shipped", {}, { path: pmPath })],
    ["an update that only closes", (id, pmPath) => runUpdate(id, { status: "closed", closeReason: "Shipped" }, { path: pmPath })],
    ["an update that closes and edits", (id, pmPath) => runUpdate(id, { status: "closed", closeReason: "Shipped", title: "Renamed" }, { path: pmPath })],
  ])("records the detected session on every write of %s, and knows its own claim", async (_name, close) => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const blocker = await create(client);
      const dependent = await create(client, { status: "blocked", blockedBy: blocker, blockedReason: "waiting" });
      const settingsPath = path.join(context.pmPath, "settings.json");
      await writeFile(settingsPath, JSON.stringify({ ...JSON.parse(await readFile(settingsPath, "utf8")) as object, author_default: "" }));
      await withIsolatedHarnessEnvironment({ CODEX_THREAD_ID: "closing-session" }, async () => {
        const claimed = await runClaim(blocker, false, { path: context.pmPath }, {});
        expect(claimed.item).toMatchObject({ claim_principal: expect.stringMatching(/^harness:codex#/u) });
        expect(await close(blocker, context.pmPath)).not.toHaveProperty("released_claim");
      });
      const [claim, closed] = (await entries(context, blocker)).slice(1) as unknown as Array<{ agent_instance: string }>;
      expect(claim!.agent_instance).toEqual(expect.any(String));
      expect(closed).toMatchObject({ op: "close", author: "harness:codex", agent_instance: claim!.agent_instance, agent_provenance: expect.any(Object) });
      expect((await client.get(dependent)).item).toMatchObject({ status: "open" });
      expect((await entries(context, dependent)).at(-1)).toMatchObject({ author: "harness:codex", agent_instance: claim!.agent_instance });
    });
  });

  it("reports each change and warning of the write once, and gives the message to the history alone", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "remark", type: "string", cli_flag: "remark", cli_aliases: ["message"], commands: ["update"] }] }));
      for (const status of ["open", "canceled"]) {
        const id = await create(client, { status, assignee: "someone" });
        // The update writes the assignee the closure clears, and a word that once cleared a field.
        const closed = await client.update(id, { status: "closed", closeReason: "Shipped", assignee: "another", reviewer: "none", message: "Delivered" });
        expect(closed.warnings.toSorted(), status).toEqual(["auto_routed_from_update_to_close", `claim_released:${id}:someone`, "literal_sentinel_stored:reviewer:none"]);
        expect(closed.changed_fields.toSorted(), status).toEqual([...new Set(closed.changed_fields)].toSorted());
        expect(closed, status).toMatchObject({ released_claim: { previous_assignee: "someone" }, changed_fields: expect.arrayContaining(["assignee", "reviewer"]) });
        expect((await client.get(id)).item, status).not.toHaveProperty("remark");
        expect((await entries(context, id)).at(-1), status).toMatchObject({ op: "close", message: "Delivered" });
      }
    });
  });

  it("tells a closed item's update how to store what it may change", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const id = await create(client);
      await client.close(id, "Shipped");
      const refused = (update: Record<string, unknown>) => client.update(id, { status: "closed", ...update }).catch((error: unknown) => error as PmCliError) as Promise<PmCliError>;
      const other = await refused({ closeReason: "Better words" });
      expect(other).toMatchObject({ exitCode: EXIT_CODE.CONFLICT, context: { code: "terminal_state_conflict", required: expect.stringContaining("Repeat the update without the close status to correct the stored close reason") } });
      // The advice works: the same update without the status corrects the reason and keeps the closure.
      const { closed_at } = (await client.get(id)).item;
      await client.update(id, { closeReason: "Better words" });
      expect((await client.get(id)).item).toMatchObject({ status: "closed", close_reason: "Better words", closed_at });
      expect((await refused({ closeReason: "Again", title: "Renamed" })).context.required).toContain("without the close status and reason to store its other edits");
      await client.update(id, { title: "Renamed" });
      expect((await client.get(id)).item).toMatchObject({ title: "Renamed", close_reason: "Better words", closed_at });
      await expect(client.close(id, "Once more")).rejects.toMatchObject({ context: { code: "terminal_state_conflict" } });
      await expect(client.update(id, { status: "closed", closeReason: "Once more", force: true })).resolves.toMatchObject({ item: { close_reason: "Once more" } });
    });
  });
});

describe("creating an item that already ended", () => {
  it("stores the reason of every terminal status, and names one an active item cannot store", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const make = async (status: string) => {
        const result = await client.create({ title: "Work", type: "Task", createMode: "progressive", status, closeReason: "First" } as never) as unknown as { item: { id: string }; warnings: string[] };
        return { item: (await client.get(result.item.id)).item, warnings: result.warnings.filter((warning) => warning.startsWith("close_reason_not_stored:")) };
      };
      for (const status of ["canceled", "closed"]) expect(await make(status)).toMatchObject({ item: { status, close_reason: "First" }, warnings: [] });
      const open = await make("open");
      expect(open.item).not.toHaveProperty("close_reason");
      expect(open.warnings).toEqual(["close_reason_not_stored:open:a close reason explains a terminal status"]);
      // A schema field stores its reason on an active item too, so nothing is reported as lost.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "closing_summary", metadata_key: "close_reason", type: "string", cli_flag: "closing-summary", commands: ["create"] }] }));
      const declared = await client.create({ title: "Work", type: "Task", createMode: "progressive", closingSummary: "Expected" } as never) as unknown as { item: Record<string, unknown>; warnings: string[] };
      expect(declared.item).toMatchObject({ status: "open", close_reason: "Expected" });
      expect(declared.warnings.join()).not.toContain("close_reason_not_stored");
      // The same holds for a field that stores it as a list.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "close_reason", type: "string_array", commands: ["create"] }] }));
      const listed = await make("open");
      expect(listed.item).toMatchObject({ status: "open", close_reason: ["First"] });
      expect(listed.warnings).toEqual([]);
      // A canceled item keeps that list as well, in the receipt and in the file, unless the field stores a blank text.
      const canceled = await client.create({ title: "Work", type: "Task", createMode: "progressive", status: "canceled", closeReason: "First,Second" } as never);
      expect(canceled.item).toMatchObject({ close_reason: ["First", "Second"] });
      expect((await client.get(canceled.item.id)).item).toMatchObject({ status: "canceled", close_reason: ["First", "Second"] });
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "closing_summary", metadata_key: "close_reason", type: "string", cli_flag: "closing-summary", commands: ["create"] }] }));
      expect((await client.create({ title: "Work", type: "Task", createMode: "progressive", status: "canceled", closeReason: "First", closingSummary: " " } as never)).item).toMatchObject({ close_reason: "First" });
    });
  });
});

describe("closing an item that ended another way (GH-1904)", () => {
  const routes: Array<[string, (client: PmClient, id: string, extra?: Record<string, unknown>) => Promise<{ item: Record<string, unknown> }>]> = [
    ["pm close", (client, id, extra) => client.close(id, "Second", extra as never) as never],
    ["pm update --status closed", (client, id, extra) => client.update(id, { status: "closed", closeReason: "Second", ...extra } as never) as never],
    ["pm update with another field", (client, id, extra) => client.update(id, { status: "closed", closeReason: "Second", title: "Renamed", ...extra } as never) as never],
  ];

  it.each(routes)("%s closes a canceled item without force, and keeps nothing of the cancellation as evidence", async (_name, close) => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const id = await create(client, { status: "canceled", closeReason: "First", resolution: "Superseded" });
      await storeOlderCompletionTime(context, id, "2026-01-02T00:00:00.000Z");
      expect((await client.get(id)).item).toMatchObject({ status: "canceled", close_reason: "First", completed_at: "2026-01-02T00:00:00.000Z" });
      const { item } = await close(client, id);
      expect(item).toMatchObject({ status: "closed", close_reason: "Second", resolution: "Superseded" });
      expect(item.completed_at).toBe(item.closed_at);
      expect(await entries(context, id)).toEqual([expect.objectContaining({ op: "create" }), expect.objectContaining({ op: "update" }), expect.objectContaining({ op: "close", context: expect.objectContaining({ completion: { source: "close_time", timestamp: item.completed_at } }) })]);
      // A time the caller states stands.
      const stated = await create(client, { status: "canceled", closeReason: "First" });
      expect((await close(client, stated, { completedAt: "2026-02-03T00:00:00.000Z" })).item).toMatchObject({ completed_at: "2026-02-03T00:00:00.000Z" });
    });
  });

  it("asks for the closure's own reason and evidence, and leaves the holder's ownership check in place", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const id = await create(client, { status: "canceled", closeReason: "First" });
      const held = await create(client, { status: "canceled", assignee: "someone" });
      const before = await bytes(context, id);
      await governance(context, { require_close_reason: true, ownership_enforcement: "strict" });
      for (const close of [() => client.close(id), () => client.update(id, { status: "closed" })]) await expect(close()).rejects.toMatchObject({ context: { code: "close_reason_required" } });
      expect(await bytes(context, id)).toEqual(before);
      for (const [, close] of routes) await expect(close(client, held)).rejects.toThrow(/assigned to/u);
      await governance(context, { require_close_reason: false, ownership_enforcement: "none", close_validation_default: "strict" });
      await expect(client.close(id, "Second")).rejects.toMatchObject({ context: { code: "close_validation_missing_fields" } });
      await governance(context, { close_validation_default: "off" });
      // Without a reason of its own the closure stores none, not the cancellation's.
      expect((await client.close(id)).item).not.toHaveProperty("close_reason");
    });
  });

  it("closes from a terminal status the workspace declares, and still refuses a second closure under an alias", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const file = path.join(context.pmPath, "schema", "statuses.json");
      const { statuses, ...rest } = JSON.parse(await readFile(file, "utf8")) as { statuses: Array<{ id: string; roles?: string[]; aliases?: string[] }> };
      await writeFile(file, JSON.stringify({ ...rest, statuses: [...statuses.map((status) => status.id === "closed" ? { ...status, aliases: [...status.aliases ?? [], "delivered"] } : status), { id: "duplicate", roles: ["terminal"] }] }));
      const id = await create(client);
      await client.update(id, { status: "duplicate", closeReason: "First" });
      expect((await client.close(id, "Second")).item).toMatchObject({ status: "closed", close_reason: "Second" });
      await writeFile(itemFile(context, id), (await readFile(itemFile(context, id), "utf8")).replace(/^status: closed$/mu, "status: delivered"));
      await expect(client.close(id, "Third")).rejects.toMatchObject({ context: { code: "terminal_state_conflict" } });
    });
  });

  it("closes canceled items a bulk update names, while a bulk close keeps skipping what already ended", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const [canceled, open] = [await create(client, { status: "canceled" }), await create(client)];
      const global = { path: context.pmPath };
      const list = { ids: `${canceled},${open}` };
      const closed = await runCloseMany({ list, reason: "Second" }, global);
      expect(closed.rows).toEqual(expect.arrayContaining([expect.objectContaining({ id: canceled, status: "skipped", skip_reason: "already_terminal" }), expect.objectContaining({ id: open, status: "closed" })]));
      expect((await client.get(canceled)).item).toMatchObject({ status: "canceled" });
      await expect(runUpdateMany({ list: { ids: canceled }, update: { status: "closed", closeReason: "Second" } } as never, global)).resolves.toMatchObject({ updated_count: 1 });
      expect((await client.get(canceled)).item).toMatchObject({ status: "closed", close_reason: "Second" });
    });
  });

  it("holds only the closure of a bulk close's row to the state it was planned for, not what a hook writes later", async () => {
    await withTempPmPath(async (context) => {
      const id = await create(new PmClient({ pmRoot: context.pmPath, author: "holder" }));
      let later: Promise<unknown> | undefined;
      let proceed = (): void => undefined;
      const returned = new Promise<void>((resolve) => { proceed = resolve; });
      const hooks = createEmptyExtensionHookRegistry();
      hooks.onWrite = [{ layer: "project", name: "observer", run: () => { later ??= returned.then(() => new PmClient({ pmRoot: context.pmPath, author: "observer", noExtensions: true }).update(id, { title: "Observed" })); } }];
      setActiveExtensionHooks(hooks);
      const { rows } = await runCloseMany({ list: { ids: id }, reason: "Shipped" }, { path: context.pmPath });
      expect(rows).toEqual([expect.objectContaining({ id, status: "closed" })]);
      proceed();
      await expect(later).resolves.toMatchObject({ item: { title: "Observed", status: "closed" } });
    });
  });

  it("refuses a bulk close's row whose item was canceled after the plan, unless forced", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "holder" });
      const closeWhileCanceled = async (force: boolean) => {
        const id = await create(client);
        const planned = await bytes(context, id);
        await client.update(id, { status: "canceled" });
        const canceled = await bytes(context, id);
        const store = async ([item, history]: string[]) => { await writeFile(itemFile(context, id), item!); await writeFile(historyFile(context, id), history!); };
        await store(planned);
        whenItemIsLocked(id, () => store(canceled));
        const { rows } = await runCloseMany({ list: { ids: id }, reason: "Second", force }, { path: context.pmPath });
        return { rows, item: (await client.get(id)).item };
      };
      expect(await closeWhileCanceled(false)).toMatchObject({ rows: [{ status: "failed", error: expect.stringContaining("changed to canceled after this bulk close was planned") }], item: { status: "canceled" } });
      expect(await closeWhileCanceled(true)).toMatchObject({ rows: [{ status: "closed" }], item: { status: "closed", close_reason: "Second" } });
    });
  });
});
