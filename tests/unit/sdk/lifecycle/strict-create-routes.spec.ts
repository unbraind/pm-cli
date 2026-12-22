/**
 * pm-24v8le, pm-pmozlf, pm-t4m959: strict-create refusals offer only the
 * routes the rest of the create admits. The missing-option refusal offers a
 * reasoned deferral for deferrable fields, worded like the cleared-value
 * refusal's. Neither refusal offers progressive mode or a deferral that a type
 * policy, schema field or enforced workflow policy would still refuse. A clear
 * contributed by the selected template's unset is named as the template's, and
 * a value or deferral given on the command overrides it.
 */
import path from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { PmClient, resolveRuntimeFieldRegistry } from "../../../../src/sdk/runtime.js";
import { runCreate } from "../../../../src/sdk/lifecycle/create.js";
import { runTemplatesSave } from "../../../../src/sdk/templates.js";
import { mergeCreateOptionsWithTemplate, restoreTypeOptionOverriddenClears } from "../../../../src/sdk/lifecycle/create-template-merge.js";
import { runFocus } from "../../../../src/sdk/lifecycle/focus.js";
import { writeItemTypeDefinitions } from "../../../helpers/pmWorkspace.js";
import { assertNoMissingRequiredCreateOptions } from "../../../../src/sdk/lifecycle/create-missing-option-refusal.js";
import { strictRequiredScalarClearRefusal } from "../../../../src/sdk/lifecycle/strict-create-clear-refusal.js";
import {
  contestedTemplateBlock,
  createOptionStoredField,
  readCreateDeferralAdmission,
  readCreateWorkflowFieldRequirement,
  schemaFieldsRefuseDeferral,
  resolveStrictCreateRoutes,
  strictCreateDeferralStep,
  strictCreateProgressiveStep,
  strictCreateRouteContext,
  withSchemaFieldReaders,
  workflowRefusesDeferral,
  workflowRequiredCreateFields,
} from "../../../../src/sdk/lifecycle/strict-create-routes.js";
import type { WorkflowPolicy } from "../../../../src/core/policy/workflow-policy.js";
import type { PmCliError } from "../../../../src/core/shared/errors.js";
import { withTempPmPath, type TempPmContext } from "../../../helpers/withTempPmPath.js";

const STRICT_BASE = {
  title: "Imported issue",
  type: "Issue",
  description: "Mirrored from an external tracker",
  status: "open",
  priority: 2,
  tags: "imported",
  body: "",
  message: "Import",
  createMode: "strict",
  clearDeps: true,
  clearComments: true,
  clearNotes: true,
  clearLearnings: true,
  clearFiles: true,
  clearTests: true,
  clearDocs: true,
};
const KNOWN = { assignee: "importer", acceptanceCriteria: "ok", estimatedMinutes: "5" };

/** A strict Issue create on the CLI that supplies everything except the deadline; a `--create-mode` in `extra` replaces strict. */
function cliStrictCreate(title: string, ...extra: string[]): string[] {
  return [
    "create", "--type", "Issue", ...(extra.includes("--create-mode") ? [] : ["--create-mode", "strict"]), "--status", "open", "--priority", "1", "--title", title,
    "--description", "d", "--body", "b", "--acceptance-criteria", "a", "--assignee", "probe", "--tags", "t", "--estimate", "5",
    "--clear-files", "--clear-tests", "--clear-docs", "--clear-deps", "--clear-comments", "--clear-notes", "--clear-learnings",
    "--message", "m", ...extra, "--json",
  ];
}

/** Run a CLI create and return its parsed refusal or result. */
function runJson(context: TempPmContext, args: string[]): { code: number; json: Record<string, unknown> } {
  const result = context.runCli(args, { expectJson: true });
  return { code: result.code, json: (result.json ?? JSON.parse(result.stderr)) as Record<string, unknown> };
}

const policy = (overrides: Partial<WorkflowPolicy> = {}): WorkflowPolicy => ({
  id: "needs-deadline",
  effect: "refuse",
  rule: { kind: "require_fields", fields: ["deadline"] },
  ...overrides,
});
const documentOf = (policies: WorkflowPolicy[], enforcement: "advise" | "refuse" = "refuse") => ({ version: 1 as const, enforcement, policies });
const NO_RUNTIME = { requiredInEveryMode: new Set<string>(), undeferrable: new Set<string>() };


/** A fixture's cleared options, each clearing the stored field of its own name. */
function storedAsNamed(keys: string[]): Map<string, string> {
  return new Map(keys.map((key) => [key, key]));
}
describe("strict create route admission", () => {
  it("reads the enforced require_fields declarations a create may face", () => {
    const probe = { type: "Issue", status: "open" };
    expect(workflowRequiredCreateFields(documentOf([policy()]), probe)).toEqual(new Set(["deadline"]));
    // Advisory enforcement, advisory or warning effects and other rule kinds never refuse a missing field.
    expect(workflowRequiredCreateFields(documentOf([policy()], "advise"), probe)).toEqual(new Set());
    expect(workflowRequiredCreateFields(documentOf([policy({ effect: "warn" }), policy({ effect: undefined })]), probe)).toEqual(new Set());
    expect(workflowRequiredCreateFields(documentOf([policy({ rule: { kind: "authors", authors: ["a"] } })]), probe)).toEqual(new Set());
    // Only selectors the request decides rule a declaration out: type, operation and a known destination status.
    expect(workflowRequiredCreateFields(documentOf([policy({ subject: { types: ["task"] } })]), probe)).toEqual(new Set());
    expect(workflowRequiredCreateFields(documentOf([policy({ subject: { types: ["ISSUE"] } })]), probe)).toEqual(new Set(["deadline"]));
    expect(workflowRequiredCreateFields(documentOf([policy({ subject: { operations: ["update"] } })]), probe)).toEqual(new Set());
    expect(workflowRequiredCreateFields(documentOf([policy({ subject: { operations: ["create"] } })]), probe)).toEqual(new Set(["deadline"]));
    expect(workflowRequiredCreateFields(documentOf([policy({ subject: { statuses: ["closed"] } })]), probe)).toEqual(new Set());
    expect(workflowRequiredCreateFields(documentOf([policy({ subject: { statuses: ["open"] } })]), probe)).toEqual(new Set(["deadline"]));
    expect(workflowRequiredCreateFields(documentOf([policy({ subject: { statuses: ["closed"] } })]), { type: "Issue", status: undefined })).toEqual(new Set(["deadline"]));
    // Tags, parents and dependencies can still come from defaults, focus or packages, so they count as matching.
    const scoped = policy({ subject: { tags: ["release"], parents: ["pm-x"], dependency: { kind: "related" } }, rule: { kind: "require_fields", fields: ["acceptance_criteria", "custom.path"] } });
    expect(workflowRequiredCreateFields(documentOf([scoped]), probe)).toEqual(new Set(["acceptance_criteria", "custom"]));
  });

  it("reads a workflow requirement through the create schema fields that read an option", () => {
    const { definitions } = resolveRuntimeFieldRegistry({ fields: [
      { key: "external_due", cli_flag: "deadline", type: "string", commands: ["create"] },
      { key: "audit_due", cli_flag: "assignee", type: "string", commands: ["update"] },
    ] } as never);
    // A policy on external_due holds --deadline, which that field reads; a field outside create holds nothing.
    expect(withSchemaFieldReaders(new Set(["external_due", "audit_due"]), ["deadline", "assignee"], definitions)).toEqual(new Set(["external_due", "audit_due", "deadline"]));
    expect(withSchemaFieldReaders(new Set(["goal"]), ["deadline"], definitions)).toEqual(new Set(["goal"]));
    expect(withSchemaFieldReaders("unreadable", ["deadline"], definitions)).toBe("unreadable");
  });

  it("withholds every route a held or unreadable workflow requirement could refuse", () => {
    const keys = ["deadline", "assignee"];
    expect(resolveStrictCreateRoutes({ optionKeys: keys, progressiveRequired: new Set(), runtime: NO_RUNTIME, workflow: new Set() })).toEqual({ progressiveRelaxes: true, deferFields: ["assignee", "deadline"] });
    expect(resolveStrictCreateRoutes({ optionKeys: keys, progressiveRequired: new Set(), runtime: NO_RUNTIME, workflow: new Set(["deadline"]) })).toEqual({ progressiveRelaxes: false, deferFields: ["assignee"] });
    expect(resolveStrictCreateRoutes({ optionKeys: keys, progressiveRequired: new Set(), runtime: NO_RUNTIME, workflow: "unreadable" })).toEqual({ progressiveRelaxes: false, deferFields: [] });
    // Inputs no mode relaxes, a type policy or a schema field keep progressive mode out.
    expect(resolveStrictCreateRoutes({ optionKeys: keys, progressiveRequired: new Set(), runtime: NO_RUNTIME, workflow: new Set(), alsoRequiredInEveryMode: true }).progressiveRelaxes).toBe(false);
    expect(resolveStrictCreateRoutes({ optionKeys: keys, progressiveRequired: new Set(["assignee"]), runtime: NO_RUNTIME, workflow: new Set() }).progressiveRelaxes).toBe(false);
    expect(resolveStrictCreateRoutes({ optionKeys: keys, progressiveRequired: new Set(), runtime: { requiredInEveryMode: new Set(["deadline"]), undeferrable: new Set(["deadline"]) }, workflow: new Set() })).toEqual({ progressiveRelaxes: false, deferFields: ["assignee"] });
    // A policy names the stored field: each repeatable writes its plural collection, rank writes order.
    expect(["test", "dep", "typeOption", "rank", "addTags", "estimatedMinutes", "deadline"].map(createOptionStoredField)).toEqual(["tests", "dependencies", "type_options", "order", "tags", "estimated_minutes", "deadline"]);
    expect(resolveStrictCreateRoutes({ optionKeys: ["test"], progressiveRequired: new Set(), runtime: NO_RUNTIME, workflow: new Set(["tests"]) }).progressiveRelaxes).toBe(false);
    // A non-deferrable option never yields a deferral.
    expect(resolveStrictCreateRoutes({ optionKeys: ["goal"], progressiveRequired: new Set(), runtime: NO_RUNTIME, workflow: new Set() }).deferFields).toEqual([]);
    expect(strictCreateDeferralStep({ progressiveRelaxes: false, deferFields: ["deadline"] }, "cli", "inventing one")).toBe('If a value is not known yet, defer it instead of inventing one: --defer deadline --defer-reason "<why>".');
    expect(strictCreateDeferralStep({ progressiveRelaxes: false, deferFields: ["deadline", "assignee"] }, "sdk", "clearing it")).toBe('If a value is not known yet, defer it instead of clearing it: defer: ["deadline", "assignee"], deferReason: "<why>".');
    // A new deferral list replaces the one in effect, so the step repeats its fields and names a template that supplies them.
    const fromTemplate = { template: "defers-assignee", fields: ["assignee", "deadline"] };
    expect(strictCreateDeferralStep({ progressiveRelaxes: false, deferFields: ["deadline"], existingDeferral: fromTemplate }, "cli", "inventing one")).toBe(
      'If a value is not known yet, defer it instead of inventing one: --defer assignee --defer deadline --defer-reason "<why>". It repeats assignee, deadline from template "defers-assignee", whose deferral list this one replaces.',
    );
    expect(strictCreateDeferralStep({ progressiveRelaxes: false, deferFields: ["deadline"], existingDeferral: { fields: ["assignee"] } }, "sdk", "inventing one")).toBe(
      'If a value is not known yet, defer it instead of inventing one: defer: ["assignee", "deadline"], deferReason: "<why>". It repeats assignee, already deferred, because a new deferral list replaces the earlier one.',
    );
    expect(strictCreateProgressiveStep("sdk")).toBe('For staged onboarding, retry with createMode: "progressive".');
  });

  it("withholds a deferral step that would repeat a deferred field a policy or schema field holds", async () => {
    const context = (workflow: ReadonlySet<string>, undeferrable: ReadonlySet<string> = new Set()) =>
      strictCreateRouteContext({
        progressiveRequired: () => new Set(),
        runtime: () => ({ requiredInEveryMode: new Set(), undeferrable }),
        workflow: async () => workflow,
        existingDeferral: { fields: ["assignee"], template: "defers-assignee" },
      });
    await expect(context(new Set()).routes(["deadline"])).resolves.toEqual({ progressiveRelaxes: true, deferFields: ["deadline"], existingDeferral: { fields: ["assignee"], template: "defers-assignee" } });
    // The repeated assignee deferral would be refused, so no deferral step is offered at all, and a progressive retry keeps it too.
    await expect(context(new Set(["assignee"])).routes(["deadline"])).resolves.toEqual({ progressiveRelaxes: false, deferFields: [] });
    await expect(context(new Set(), new Set(["assignee"])).routes(["deadline"])).resolves.toEqual({ progressiveRelaxes: false, deferFields: [] });
  });

  it("reads whether a field-writer declaration keeps the author from writing a deferral", () => {
    const probe = { type: "Issue", status: "open" };
    const writers = (fields: string[], overrides: Partial<WorkflowPolicy> = {}) => policy({ id: "writers", rule: { kind: "field_writers", fields, authors: ["lead"] }, ...overrides });
    expect(workflowRefusesDeferral(documentOf([writers(["deferred_fields"])]), probe, "importer")).toBe(true);
    expect(workflowRefusesDeferral(documentOf([writers(["deferred_fields.0.reason"])]), probe, "importer")).toBe(true);
    // A deferral also stamps the item format it needs.
    expect(workflowRefusesDeferral(documentOf([writers(["pm_format_version"])]), probe, "importer")).toBe(true);
    expect(workflowRefusesDeferral(documentOf([writers(["deferred_fields"])]), probe, "lead")).toBe(false);
    expect(workflowRefusesDeferral(documentOf([writers(["deadline"])]), probe, "importer")).toBe(false);
    expect(workflowRefusesDeferral(documentOf([writers(["deferred_fields"], { effect: "warn" })]), probe, "importer")).toBe(false);
    expect(workflowRefusesDeferral(documentOf([writers(["deferred_fields"], { subject: { types: ["Task"] } })]), probe, "importer")).toBe(false);
    expect(workflowRefusesDeferral(documentOf([writers(["deferred_fields"])], "advise"), probe, "importer")).toBe(false);
    expect(workflowRefusesDeferral(documentOf([policy()]), probe, "importer")).toBe(false);
  });

  it("restores a template clear that only values consumed as custom type options overrode", async () => {
    const overridden = [
      { entry: "parent", optionKey: "parent", metadataKey: "parent", overriddenBy: ["ref"] },
      { entry: "deadline", optionKey: "deadline", metadataKey: "deadline", overriddenBy: ["ref", "deadline"] },
      { entry: "estimate", optionKey: "estimatedMinutes", metadataKey: "estimated_minutes", overriddenBy: [] },
    ];
    expect(restoreTypeOptionOverriddenClears(undefined, overridden, new Set(["ref"]))).toEqual({ unset: ["parent"], optionKeys: ["parent"], storedFields: new Map([["parent", "parent"]]) });
    expect(restoreTypeOptionOverriddenClears(["goal"], overridden, new Set(["ref", "deadline"]))).toEqual({ unset: ["goal", "parent", "deadline"], optionKeys: ["parent", "deadline"], storedFields: new Map([["parent", "parent"], ["deadline", "deadline"]]) });
    expect(restoreTypeOptionOverriddenClears(["goal"], overridden, new Set())).toBeUndefined();
    await withTempPmPath(async (context) => {
      expect(context.runCli(["install", "templates", "--project", "--json"]).code).toBe(0);
      await writeItemTypeDefinitions(context.pmPath, [{ name: "Handoff", folder: "handoffs", required_create_fields: [], required_create_repeatables: [], options: [{ key: "ref", values: ["main"] }] }]);
      // A create schema field also reads `ref`, storing parent; type selection takes the value first.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "ref", metadata_key: "parent", type: "string", commands: ["create"] }] }));
      await runTemplatesSave("detached", { unset: ["parent"] }, { path: context.pmPath });
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      const focused = await client.create({ title: "Focus", type: "Task", createMode: "progressive" });
      await runFocus(focused.item.id, {}, { path: context.pmPath });
      const created = await client.create({ title: "Handoff", type: "Handoff", template: "detached", ref: "main", createMode: "progressive", inheritFocus: true } as never);
      expect(created.item).toMatchObject({ type_options: { ref: "main" } });
      expect(created.item).not.toHaveProperty("parent");
    });
  });

  it("withholds a deferral whose inputs or value a custom type option takes first", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      const base = { title: "Handoff", type: "Handoff", createMode: "strict", description: "d", status: "open", priority: 2, tags: "t", body: "", message: "m" };
      const steps = async () => ((await client.create(base as never).catch((error: unknown) => error)) as { code: string; context: { nextSteps: string[] } });
      const handoff = (options: object[]) => writeItemTypeDefinitions(context.pmPath, [{ name: "Handoff", folder: "handoffs", required_create_fields: ["deadline"], required_create_repeatables: [], options }]);
      // A type option named like a deferral input swallows it.
      await handoff([{ key: "defer", values: ["x"] }]);
      expect((await steps()).context.nextSteps.join("\n")).not.toContain("defer:");
      await expect(client.create({ ...base, defer: ["deadline"], deferReason: "Unknown" } as never)).rejects.toThrow(/custom type option "defer"/u);
      await handoff([{ key: "deferReason", values: ["x"] }]);
      expect((await steps()).context.nextSteps.join("\n")).not.toContain("defer:");
      // A type option sharing its key with a schema field that stores the deferred field is pruned by that deferral.
      await handoff([{ key: "ref", values: ["main"] }]);
      expect((await steps()).context.nextSteps.join("\n")).toContain("defer:");
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "ref", metadata_key: "deadline", type: "string", commands: ["create"] }] }));
      const refused = await steps();
      expect(refused.code).toBe("missing_required_option");
      expect(refused.context.nextSteps.join("\n")).not.toContain("defer:");
    });
  });

  it("withholds a deferral a create schema field would rewrite", async () => {
    const fields = (...definitions: object[]) => resolveRuntimeFieldRegistry({ fields: definitions } as never).definitions;
    // The registry drops a field storing deferred_fields (pm-oz8dx7), so it no longer withholds a deferral.
    expect(schemaFieldsRefuseDeferral(fields({ key: "audit_deferrals", metadata_key: "deferred_fields", type: "string_array", commands: ["create"] }))).toBe(false);
    expect(schemaFieldsRefuseDeferral(fields({ key: "defer_reason", metadata_key: "deadline", type: "string", commands: ["create"] }))).toBe(true);
    expect(schemaFieldsRefuseDeferral(fields({ key: "why", cli_aliases: ["defer"], type: "string", commands: ["create"] }))).toBe(true);
    expect(schemaFieldsRefuseDeferral(fields({ key: "defer_reason", type: "string", commands: ["update"] }))).toBe(false);
    expect(schemaFieldsRefuseDeferral(fields({ key: "goal", type: "string", commands: ["create"] }))).toBe(false);
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "defer_reason", metadata_key: "deadline", type: "string", commands: ["create"] }] }));
      const refused = (await client.create({ ...STRICT_BASE, ...KNOWN }).catch((error: unknown) => error)) as { code: string; context: { nextSteps: string[] } };
      expect(refused.code).toBe("missing_required_option");
      expect(refused.context.nextSteps.join("\n")).not.toContain("defer");
      await expect(client.create({ ...STRICT_BASE, ...KNOWN, defer: ["deadline"], deferReason: "Unknown" })).rejects.toMatchObject({ code: "create_deferral_conflict" });
    });
  });

  it("admits a deferral only when the author may write one and the project's runtime pins can refuse its format", async () => {
    await withTempPmPath(async (context) => {
      const probe = { type: "Issue", status: "open" };
      await expect(readCreateDeferralAdmission(context.pmPath, probe, "importer", [])).resolves.toBe(true);
      await writeFile(path.join(path.dirname(path.dirname(context.pmPath)), "package.json"), JSON.stringify({ name: "p", private: true, devDependencies: { "@unbrained/pm-cli": "2026.10.9" } }));
      await expect(readCreateDeferralAdmission(context.pmPath, probe, "importer", [])).resolves.toBe(false);
      await writeFile(path.join(path.dirname(path.dirname(context.pmPath)), "package.json"), JSON.stringify({ name: "p", private: true }));
      await mkdir(path.join(context.pmPath, "schema"), { recursive: true });
      await writeFile(path.join(context.pmPath, "schema", "policies.json"), "{ not json");
      await expect(readCreateDeferralAdmission(context.pmPath, probe, "importer", [])).resolves.toBe(false);
    });
  });

  it("withholds the deferral step, and progressive mode beside a deferral list in effect, when the create may not write a deferral", async () => {
    const context = (admitted: boolean, existing?: { fields: string[] }) =>
      strictCreateRouteContext({
        progressiveRequired: () => new Set(),
        runtime: () => NO_RUNTIME,
        workflow: async () => new Set(),
        deferralAdmitted: async () => admitted,
        ...(existing === undefined ? {} : { existingDeferral: existing }),
      });
    await expect(context(true).routes(["deadline"])).resolves.toEqual({ progressiveRelaxes: true, deferFields: ["deadline"] });
    await expect(context(false).routes(["deadline"])).resolves.toEqual({ progressiveRelaxes: true, deferFields: [] });
    await expect(context(false).routes(["goal"])).resolves.toEqual({ progressiveRelaxes: true, deferFields: [] });
    await expect(context(false, { fields: ["assignee"] }).routes(["goal"])).resolves.toEqual({ progressiveRelaxes: false, deferFields: [] });
  });

  it("treats an unreadable policy registry as holding every field", async () => {
    await withTempPmPath(async (context) => {
      await expect(readCreateWorkflowFieldRequirement(context.pmPath, { type: "Issue", status: "open" })).resolves.toEqual(new Set());
      await mkdir(path.join(context.pmPath, "schema"), { recursive: true });
      await writeFile(path.join(context.pmPath, "schema", "policies.json"), "{ not json");
      await expect(readCreateWorkflowFieldRequirement(context.pmPath, { type: "Issue", status: "open" })).resolves.toBe("unreadable");
    });
  });

  it("offers the lightweight schedule preset only with progressive mode", () => {
    const refuse = (progressiveRelaxes: boolean) => {
      try {
        assertNoMissingRequiredCreateOptions({
          combinedMissingFlags: ["--title"], type: "Reminder", typeExample: "pm create --type Reminder", missingRequiredRuntimeFields: [],
          schedulePresetType: true, audience: "cli", routes: { progressiveRelaxes, deferFields: [] },
        });
      } catch (error) {
        return (error as { context: { nextSteps: string[]; recovery: { suggested_flags: string[] } } }).context;
      }
      throw new Error("expected a refusal");
    };
    expect(refuse(true).nextSteps).toEqual(expect.arrayContaining(['For minimal scheduling inputs, try "--schedule-preset lightweight".', 'For staged onboarding, retry with "--create-mode progressive".']));
    expect(refuse(true).recovery.suggested_flags).toContain("--create-mode progressive");
    expect(refuse(false).nextSteps.join("\n")).not.toMatch(/schedule-preset|create-mode/u);
    expect(refuse(false).recovery.suggested_flags).not.toContain("--create-mode progressive");
  });
});

describe("template unset precedence (pm-t4m959)", () => {
  const merge = (template: Record<string, unknown>, explicit: Record<string, unknown>) => mergeCreateOptionsWithTemplate(template, explicit as { unset?: string[]; defer?: string[] });

  it("lets a value or deferral on the command override the template's clear of that field", () => {
    expect(merge({ unset: ["deadline"], priority: "1" }, { deadline: "2026-12-31" })).toEqual({
      options: { priority: "1", deadline: "2026-12-31" },
      templateClearedOptionKeys: new Set(),
      templateClearedStoredFields: new Map(),
      templateContestedOptionKeys: new Set(),
      templateContestedStoredFields: new Map(),
      templateSuppliesDeferList: false,
      templateOverriddenClears: [{ entry: "deadline", optionKey: "deadline", metadataKey: "deadline", overriddenBy: ["deadline"] }],
    });
    expect(merge({ unset: ["deadline", "assignee"] }, { defer: ["deadline"] })).toEqual({
      options: { defer: ["deadline"], unset: ["assignee"] },
      templateClearedOptionKeys: new Set(["assignee"]),
      templateClearedStoredFields: new Map([["assignee", "assignee"]]),
      templateContestedOptionKeys: new Set(),
      templateContestedStoredFields: new Map(),
      templateSuppliesDeferList: false,
      templateOverriddenClears: [{ entry: "deadline", optionKey: "deadline", metadataKey: "deadline", overriddenBy: [] }],
    });
    // A comma list splits into fields; rank writes order and addTags extends tags, so either settles that field.
    expect(merge({ unset: "deadline,order,tags" }, { rank: "2", addTags: ["x"] })).toMatchObject({ options: { rank: "2", addTags: ["x"], unset: ["deadline"] }, templateClearedOptionKeys: new Set(["deadline"]) });
    // A stated author never overrides a template's clear of the author, so every mode meets that conflict: the clear is contested.
    expect(merge({ unset: ["author"] }, { author: "importer" })).toMatchObject({
      options: { unset: ["author"], author: "importer" },
      templateClearedOptionKeys: new Set(["author"]),
      templateContestedOptionKeys: new Set(["author"]),
    });
    // So does an author the template sets beside its own clear of it.
    expect(merge({ unset: ["author"], author: "template-owner" }, {}).templateContestedOptionKeys).toEqual(new Set(["author"]));
    // Without an author value (a client's default is attribution only, pm-u3f7di) the clear is uncontested: progressive mode applies it.
    expect(merge({ unset: ["author"] }, { title: "x" })).toMatchObject({
      options: { unset: ["author"], title: "x" },
      templateClearedOptionKeys: new Set(["author"]),
      templateContestedOptionKeys: new Set(),
    });
    // Nor does a schema field that stores the author override the clear; its value contests it the same way.
    const imported = resolveRuntimeFieldRegistry({ fields: [{ key: "imported_author", metadata_key: "author", cli_flag: "imported-author", type: "string" }] } as never);
    expect(mergeCreateOptionsWithTemplate({ unset: ["author"] }, { importedAuthor: "someone" } as { unset?: string[] }, imported)).toMatchObject({
      options: { unset: ["author"], importedAuthor: "someone" },
      templateClearedOptionKeys: new Set(["author"]),
      templateContestedOptionKeys: new Set(["author"]),
    });
    // Each contested clear records the stored field it clears: a `due_on` field storing `deadline` clears `deadline`.
    const dueOn = resolveRuntimeFieldRegistry({ fields: [{ key: "due_on", metadata_key: "deadline", cli_flag: "due-on", type: "string" }] } as never);
    expect(mergeCreateOptionsWithTemplate({ unset: ["deadline", "due_on"], dueOn: "2026-12-31" }, {} as { unset?: string[] }, dueOn).templateContestedStoredFields).toEqual(new Map([["deadline", "deadline"], ["due_on", "deadline"]]));
    // The deferral list in effect is the template's only while the caller passes none.
    expect(merge({ defer: ["assignee"] }, { title: "x" }).templateSuppliesDeferList).toBe(true);
    expect(merge({ defer: ["assignee"] }, { defer: [] }).templateSuppliesDeferList).toBe(false);
  });

  it("settles a template's clear of a schema field under every option key its value arrives under", () => {
    const registry = resolveRuntimeFieldRegistry({ fields: [{ key: "external_ref", cli_flag: "source-id", cli_aliases: ["src"], type: "string" }] } as never);
    const mergeWith = (template: Record<string, unknown>, explicit: Record<string, unknown>) => mergeCreateOptionsWithTemplate(template, explicit as { unset?: string[] }, registry);
    // A value given through the field's flag or an alias overrides the template's clear of the field.
    for (const key of ["sourceId", "src", "externalRef"]) {
      expect(mergeWith({ unset: ["external_ref"] }, { [key]: "S-1" })).toMatchObject({ options: { [key]: "S-1" }, templateClearedOptionKeys: new Set() });
      expect(mergeWith({ unset: ["external_ref"] }, { [key]: "S-1" }).options).not.toHaveProperty("unset");
    }
    // An explicit clear leaves the template's values under the field's other names, which custom type options may also read.
    expect(mergeWith({ sourceId: "S-0", priority: "1" }, { unset: ["external_ref"] }).options).toEqual({ sourceId: "S-0", priority: "1", unset: ["external_ref"] });
    // An entry no field resolves is refused by the unset parse, as before.
    expect(() => mergeWith({ sourceId: "S-0" }, { unset: ["bogus"] })).toThrow(/Unsupported --unset field "bogus"/u);
  });

  it("keeps a template's clear when the template also holds its own value for that schema field", () => {
    const registry = resolveRuntimeFieldRegistry({ fields: [
      { key: "external_ref", cli_flag: "source-id", cli_aliases: ["src"], type: "string" },
      { key: "region", cli_flag: "project-region", type: "string" },
    ] } as never);
    const mergeWith = (template: Record<string, unknown>, explicit: Record<string, unknown>) => mergeCreateOptionsWithTemplate(template, explicit as { unset?: string[] }, registry);
    // The reader would take the template's externalRef before the caller's src, so the clear stays and create refuses the conflict.
    expect(mergeWith({ unset: ["external_ref"], externalRef: "S-0" }, { src: "S-1" })).toMatchObject({
      options: { unset: ["external_ref"], externalRef: "S-0", src: "S-1" },
      templateClearedOptionKeys: new Set(["external_ref"]),
      templateContestedOptionKeys: new Set(["external_ref"]),
    });
    // Template keys outside a settled clear are never pruned: a key a custom type option reads keeps its default.
    expect(mergeWith({ region: "eu" }, { projectRegion: "us" }).options).toEqual({ region: "eu", projectRegion: "us" });
  });

  it("keeps a template's clear when the template also sets a schema field that stores the cleared field", () => {
    const registry = resolveRuntimeFieldRegistry({ fields: [
      { key: "due_on", metadata_key: "deadline", cli_flag: "due-on", type: "string" },
      { key: "project_region", cli_flag: "region", type: "string" },
    ] } as never);
    const mergeWith = (template: Record<string, unknown>, explicit: Record<string, unknown>) => mergeCreateOptionsWithTemplate(template, explicit as { unset?: string[] }, registry);
    // Schema values are applied after core ones, so the template's dueOn would replace the caller's deadline: the clear stays.
    expect(mergeWith({ unset: ["deadline"], dueOn: "2026-01-01" }, { deadline: "2026-12-31" })).toMatchObject({
      options: { unset: ["deadline"], dueOn: "2026-01-01", deadline: "2026-12-31" },
      templateClearedOptionKeys: new Set(["deadline"]),
      templateContestedOptionKeys: new Set(["deadline"]),
    });
    // The template conflicts with itself whatever the caller passes. Its own value under the field's name does not contest the clear:
    // the caller's value replaces it, and on the CLI `none` there is itself a clear.
    expect(mergeWith({ unset: ["deadline"], dueOn: "2026-01-01" }, {}).templateContestedOptionKeys).toEqual(new Set(["deadline"]));
    expect(mergeWith({ unset: ["deadline"], deadline: "none" }, {}).templateContestedOptionKeys).toEqual(new Set());
    expect(mergeWith({ unset: ["deadline"], deadline: "2026-01-01" }, {}).templateContestedOptionKeys).toEqual(new Set());
    // A companion the template sets meets its unset in every mode too: `addTags` beside `unset tags`, `rank` beside `unset order`.
    expect(mergeWith({ unset: ["tags"], addTags: ["x"] }, {}).templateContestedOptionKeys).toEqual(new Set(["tags"]));
    expect(mergeWith({ unset: ["order"], rank: "2" }, {}).templateContestedOptionKeys).toEqual(new Set(["order"]));
    // A value for the stored field settles every unset of it, the template's clear of a schema field storing it included.
    expect(mergeWith({ unset: ["deadline", "due_on"] }, { deadline: "2026-12-31" })).toMatchObject({ options: { deadline: "2026-12-31" }, templateClearedOptionKeys: new Set() });
    expect(mergeWith({ unset: ["deadline", "due_on"] }, { deadline: "2026-12-31" }).options).not.toHaveProperty("unset");
    // The merge reports each clear it dropped with the values that dropped it; a deferral's override names none.
    expect(mergeWith({ unset: ["deadline"] }, {}).templateOverriddenClears).toEqual([]);
    expect(mergeWith({ unset: ["deadline", "estimate"] }, { dueOn: "2026-12-31", defer: ["estimate"], deferReason: "Unknown" } as never).templateOverriddenClears).toEqual([
      { entry: "deadline", optionKey: "deadline", metadataKey: "deadline", overriddenBy: ["dueOn"] },
      { entry: "estimate", optionKey: "estimatedMinutes", metadataKey: "estimated_minutes", overriddenBy: [] },
    ]);
    // A deferral settles only the clear of the field it defers: a schema field reading --deadline but storing parent gets no value from it.
    const handoff = resolveRuntimeFieldRegistry({ fields: [{ key: "handoff", cli_flag: "deadline", metadata_key: "parent", type: "string", commands: ["create"] }] } as never);
    expect(mergeCreateOptionsWithTemplate({ unset: ["parent"] }, { defer: ["deadline"], deferReason: "Unknown" } as { unset?: string[] }, handoff)).toMatchObject({
      options: { unset: ["parent"] },
      templateClearedOptionKeys: new Set(["parent"]),
    });
    // A built-in option writes a stored field only under its exact key: `rank` is an unset alias of `order`, not a schema field storing `rank`.
    const ranked = resolveRuntimeFieldRegistry({ fields: [{ key: "custom_rank", metadata_key: "rank", type: "string" }] } as never);
    expect(mergeCreateOptionsWithTemplate({ unset: ["custom_rank"] }, { order: "1" } as { unset?: string[] }, ranked)).toMatchObject({ options: { unset: ["custom_rank"], order: "1" }, templateClearedOptionKeys: new Set(["custom_rank"]) });
    // A raw `due_on` key the schema value reader never consumes (a custom type option's default) is no rival for either unset.
    expect(mergeWith({ unset: ["deadline", "due_on"], due_on: "type-option-default" }, { deadline: "2026-12-31" })).toMatchObject({
      options: { due_on: "type-option-default", deadline: "2026-12-31" },
      templateClearedOptionKeys: new Set(),
    });
    // A value the caller gives through the schema field that stores the cleared field overrides the clear as well.
    expect(mergeWith({ unset: ["deadline"] }, { dueOn: "2026-12-31" })).toMatchObject({ options: { dueOn: "2026-12-31" }, templateClearedOptionKeys: new Set() });
    expect(mergeWith({ unset: ["deadline"] }, { dueOn: "2026-12-31" }).options).not.toHaveProperty("unset");
    // A deferral overrides every option that writes the field, the template's dueOn included, so nothing stays cleared or contested.
    expect(mergeWith({ unset: ["deadline"], dueOn: "2026-01-01" }, { defer: ["deadline"] })).toMatchObject({
      options: { defer: ["deadline"] },
      templateClearedOptionKeys: new Set(),
      templateContestedOptionKeys: new Set(),
    });
    // Clearing a schema field leaves a template key a custom type option also reads.
    expect(mergeWith({ region: "eu" }, { unset: ["project_region"] }).options).toEqual({ region: "eu", unset: ["project_region"] });
  });

  it("never reaches a schema field through a core field that shares its key", () => {
    // `severity` is a core field; a schema field keyed severity stores customer_severity under --customer-severity.
    const registry = resolveRuntimeFieldRegistry({ fields: [{ key: "severity", metadata_key: "customer_severity", cli_flag: "customer-severity", type: "string" }] } as never);
    const mergeWith = (template: Record<string, unknown>, explicit: Record<string, unknown>) => mergeCreateOptionsWithTemplate(template, explicit as { unset?: string[] }, registry);
    expect(mergeWith({ customerSeverity: "high", severity: "low" }, { unset: ["severity"] }).options).toEqual({ customerSeverity: "high", unset: ["severity"] });
    expect(mergeWith({ unset: ["severity"] }, { customerSeverity: "high" })).toMatchObject({ options: { customerSeverity: "high", unset: ["severity"] }, templateClearedOptionKeys: new Set(["severity"]) });
    // The schema field, named by its own flag, has its template clear overridden under its flag's key.
    expect(mergeWith({ unset: ["customer-severity"] }, { customerSeverity: "high" }).options).toEqual({ customerSeverity: "high" });
  });

  it("reports the template's surviving clears and leaves lists it does not change as written", () => {
    expect(merge({ unset: ["deadline,assignee"] }, { title: "x" })).toMatchObject({ options: { title: "x", unset: ["deadline,assignee"] }, templateClearedOptionKeys: new Set(["deadline", "assignee"]) });
    // An entry no field resolves stays for create's own parse to refuse.
    expect(merge({ unset: ["bogus", "deadline"] }, { deadline: "2026-12-31" })).toMatchObject({ options: { deadline: "2026-12-31", unset: ["bogus"] }, templateClearedOptionKeys: new Set() });
    // The caller's own unset list replaces the template's, and a value that is not a string list is left as it was.
    expect(merge({ unset: ["deadline"] }, { unset: ["assignee"] }).templateClearedOptionKeys).toEqual(new Set());
    expect(merge({ unset: true }, { deadline: "2026-12-31" })).toMatchObject({ options: { unset: true, deadline: "2026-12-31" }, templateClearedOptionKeys: new Set() });
    expect(merge({ unset: ["deadline", 7] }, {}).options).toEqual({ unset: ["deadline", 7] });
    expect(merge({ priority: "1" }, {}).templateClearedOptionKeys).toEqual(new Set());
    // An option the caller left undefined settles nothing.
    expect(merge({ unset: ["deadline"] }, { deadline: undefined, title: "x" }).templateClearedOptionKeys).toEqual(new Set(["deadline"]));
  });

  it("names the template's clears in the refusal, in the caller's vocabulary", () => {
    const routes = { progressiveRelaxes: false, deferFields: ["deadline"] };
    const template = { name: "no-deadline", clearedOptionKeys: new Set(["deadline", "goal"]), clearedStoredFields: storedAsNamed(["deadline", "goal"]), contestedOptionKeys: new Set<string>() };
    const cli = strictRequiredScalarClearRefusal({ optionKeys: ["deadline", "assignee"], audience: "cli", routes, template });
    expect(cli.message).toMatch(/; template "no-deadline" clears --deadline$/u);
    expect(cli.context?.recovery).toHaveProperty("suggested_flags");
    expect(cli.context?.nextSteps?.[0]).toBe('Template "no-deadline" clears --deadline through its --unset list. A value or deferral given on this command overrides the template\'s clear.');
    // Without a deferrable inherited clear the step offers a value only; SDK callers read option keys.
    const sdk = strictRequiredScalarClearRefusal({ optionKeys: ["goal"], audience: "sdk", routes: { progressiveRelaxes: true, deferFields: [] }, template });
    expect(sdk.message).toMatch(/; template "no-deadline" clears goal$/u);
    expect(sdk.context?.nextSteps?.[0]).toBe('Template "no-deadline" clears goal through its unset list. A value given in this request overrides the template\'s clear.');
    // A clear the caller typed while a template is selected keeps the plain guidance.
    const typed = strictRequiredScalarClearRefusal({ optionKeys: ["assignee"], audience: "cli", routes, template });
    expect(typed.message).not.toContain("template");
    expect(typed.context?.nextSteps?.[0]).toBe('Replace the cleared value with a concrete one: --assignee "<value>".');
  });

  it("withholds the value and progressive routes when the template also sets a field it clears", () => {
    const template = { name: "self-conflict", clearedOptionKeys: new Set(["deadline", "goal"]), clearedStoredFields: storedAsNamed(["deadline", "goal"]), contestedOptionKeys: new Set(["deadline"]) };
    const conflict = 'Template "self-conflict" clears --deadline through its --unset list. It also sets --deadline through another of its options, so the template conflicts with itself: a value given on this command, or progressive mode, still meets that conflict. Correct the template, or create without it.';
    const cli = strictRequiredScalarClearRefusal({ optionKeys: ["deadline"], audience: "cli", routes: { progressiveRelaxes: true, deferFields: ["deadline"] }, template });
    // A deferral overrides the template's own value too, so it stays offered; no flag is suggested.
    expect(cli.context?.nextSteps).toEqual([conflict, expect.stringContaining('--defer deadline --defer-reason "<why>"')]);
    expect(cli.context?.recovery).not.toHaveProperty("suggested_flags");
    // A deferral that cannot cover the contested clear is withheld as well.
    const goal = { ...template, contestedOptionKeys: new Set(["goal"]) };
    const sdk = strictRequiredScalarClearRefusal({ optionKeys: ["deadline", "goal"], audience: "sdk", routes: { progressiveRelaxes: true, deferFields: ["deadline"] }, template: goal });
    expect(sdk.context?.nextSteps).toEqual([
      'Template "self-conflict" clears deadline, goal through its unset list. It also sets goal through another of its options, so the template conflicts with itself: a value given in this request, or progressive mode, still meets that conflict. Correct the template, or create without it.',
    ]);
    // No value overrides a template's clear of the author, alone or beside a field the template also sets.
    const author = { name: "anonymous", clearedOptionKeys: new Set(["author", "goal"]), clearedStoredFields: storedAsNamed(["author", "goal"]), contestedOptionKeys: new Set(["author"]) };
    expect(strictRequiredScalarClearRefusal({ optionKeys: ["author"], audience: "sdk", routes: { progressiveRelaxes: true, deferFields: [] }, template: author }).context?.nextSteps).toEqual([
      'Template "anonymous" clears author through its unset list. The author identifies who runs the command, so no value overrides the template\'s clear of it: a value given in this request, or progressive mode, still meets that conflict. Correct the template, or create without it.',
    ]);
    const both = { ...author, contestedOptionKeys: new Set(["author", "goal"]) };
    expect(strictRequiredScalarClearRefusal({ optionKeys: ["author", "goal"], audience: "sdk", routes: { progressiveRelaxes: true, deferFields: [] }, template: both }).context?.nextSteps?.[0]).toBe(
      'Template "anonymous" clears author, goal through its unset list. It also sets goal through another of its options, so the template conflicts with itself, and the author identifies who runs the command, so no value overrides the template\'s clear of it: a value given in this request, or progressive mode, still meets that conflict. Correct the template, or create without it.',
    );
  });

  it("offers no retry for a template's clear of a required author, and withholds routes for every contested clear the refusal does not name (pm-u3f7di)", () => {
    // An uncontested clear of the required author (no author value reached the request): no value overrides it, so no
    // strict route completes with the template, a value or deferral for another cleared option included; progressive mode
    // creates the item without an author.
    const uncontested = { name: "anonymous", clearedOptionKeys: new Set(["author", "goal", "deadline"]), clearedStoredFields: storedAsNamed(["author", "goal", "deadline"]), contestedOptionKeys: new Set<string>() };
    const authorStep = 'Template "anonymous" clears --author through its --unset list. The author identifies who runs the command, so no value overrides the template\'s clear of it, and no retry is offered with this template. Correct the template, or create without it.';
    const authorOnly = strictRequiredScalarClearRefusal({ optionKeys: ["author"], audience: "cli", routes: { progressiveRelaxes: true, deferFields: [] }, template: uncontested });
    // The refusal runs before the create gathers its other requirements, so it offers no progressive retry it cannot prove.
    expect(authorOnly.context?.nextSteps).toEqual([authorStep]);
    expect(authorOnly.context?.recovery).toMatchObject({ missing: ["--author"] });
    expect(authorOnly.context?.recovery).not.toHaveProperty("suggested_flags");
    const withOthers = strictRequiredScalarClearRefusal({ optionKeys: ["author", "goal", "deadline"], audience: "sdk", routes: { progressiveRelaxes: false, deferFields: ["deadline"] }, template: uncontested });
    expect(withOthers.context?.nextSteps).toEqual([
      'Template "anonymous" clears author, deadline, goal through its unset list. The author identifies who runs the command, so no value overrides the template\'s clear of it, and no retry is offered with this template. Correct the template, or create without it.',
    ]);
    // A template's clear of an author an enforced workflow policy requires withholds every route even when the refusal
    // names another field, because the author stays cleared in every retry.
    const alsoAuthor = { name: "anonymous", clearedOptionKeys: new Set(["author", "deadline"]), clearedStoredFields: storedAsNamed(["author", "deadline"]), contestedOptionKeys: new Set<string>() };
    const deadlineOnly = strictRequiredScalarClearRefusal({ optionKeys: ["deadline"], audience: "cli", routes: { progressiveRelaxes: false, deferFields: [], templateBlocksRetry: { template: "anonymous", cause: "author_required" } }, template: alsoAuthor });
    expect(deadlineOnly.context?.nextSteps).toEqual([
      'Template "anonymous" clears --author, --deadline through its --unset list. The author identifies who runs the command, so no value overrides the template\'s clear of it, and no retry is offered with this template. Correct the template, or create without it.',
    ]);
    expect(deadlineOnly.context?.recovery).not.toHaveProperty("suggested_flags");
    // When nothing requires the author, the retries complete without one, so the refusal offers them.
    const unrequired = strictRequiredScalarClearRefusal({ optionKeys: ["deadline"], audience: "cli", routes: { progressiveRelaxes: true, deferFields: ["deadline"] }, template: alsoAuthor });
    expect(unrequired.context?.nextSteps).toEqual([
      'Template "anonymous" clears --deadline through its --unset list. A value or deferral given on this command overrides the template\'s clear.',
      'Replace the cleared value with a concrete one: --deadline "<value>".',
      expect.stringContaining("--defer deadline"),
      expect.stringContaining("--create-mode progressive"),
    ]);
  });

  it("names a self-conflicting template's clears in order, by flag on the CLI, and offers no retry with it (pm-u3f7di)", () => {
    const block = contestedTemplateBlock({ name: "doubly", clearedOptionKeys: new Set(["tags", "goal"]), clearedStoredFields: storedAsNamed(["tags", "goal"]), contestedOptionKeys: new Set(["tags", "goal"]) });
    expect(block).toEqual({ template: "doubly", cause: "contested", optionKeys: ["goal", "tags"] });
    expect(contestedTemplateBlock({ name: "plain", clearedOptionKeys: new Set(["goal"]), clearedStoredFields: storedAsNamed(["goal"]), contestedOptionKeys: new Set<string>() })).toBeUndefined();
    const refusal = (() => {
      try {
        assertNoMissingRequiredCreateOptions({ combinedMissingFlags: ["--deadline"], type: "Task", typeExample: "pm create --type Task", missingRequiredRuntimeFields: [], schedulePresetType: false, audience: "cli", routes: { progressiveRelaxes: false, deferFields: [], templateBlocksRetry: block } });
      } catch (error) {
        return error as PmCliError;
      }
      throw new Error("expected a refusal");
    })();
    expect(refusal.context?.nextSteps).toContain('Template "doubly" clears --goal, --tags through its --unset list while a value meets that clear in every mode, the template\'s own or the author the request states, so no retry is offered with this template. Correct the template, or create without it.');
    expect(refusal.context?.recovery).toMatchObject({ suggested_flags: [] });
  });

  it("reads the author policy for the status the options a refusal names may give the create (pm-u3f7di)", async () => {
    const template = { name: "anonymous", clearedOptionKeys: new Set(["author"]), clearedStoredFields: storedAsNamed(["author"]), contestedOptionKeys: new Set<string>() };
    // A policy that requires the author only for a blocked create: a missing `blockedBy` decides that destination.
    const context = strictCreateRouteContext({
      progressiveRequired: () => new Set(),
      runtime: () => ({ requiredInEveryMode: new Set(), undeferrable: new Set() }),
      workflow: async (optionKeys) => new Set(optionKeys.includes("blockedBy") ? ["author"] : []),
      template,
    });
    await expect(context.routes(["blockedBy"])).resolves.toMatchObject({ templateBlocksRetry: { template: "anonymous", cause: "author_required" } });
    await expect(context.routes(["deadline"])).resolves.not.toHaveProperty("templateBlocksRetry");
  });

  it("withholds routes for a contested clear the refusal does not name, unless an offered deferral settles its stored field (pm-u3f7di)", () => {
    // A contested clear withholds every route even when no option the refusal names came from the template's unset
    // list, such as a deadline cleared by the template's legacy `none` token beside a contested author clear.
    const tokenCleared = { name: "imported", clearedOptionKeys: new Set(["author"]), clearedStoredFields: storedAsNamed(["author"]), contestedOptionKeys: new Set(["author"]) };
    const viaToken = strictRequiredScalarClearRefusal({ optionKeys: ["deadline"], audience: "cli", routes: { progressiveRelaxes: true, deferFields: ["deadline"] }, template: tokenCleared });
    expect(viaToken.context?.nextSteps).toEqual([
      'Template "imported" clears --author through its --unset list. The author identifies who runs the command, so no value overrides the template\'s clear of it: a value given on this command, or progressive mode, still meets that conflict. Correct the template, or create without it.',
    ]);
    expect(viaToken.context?.recovery).not.toHaveProperty("suggested_flags");
    // A deferral of the stored field settles a contested clear the refusal does not name: deferring `deadline` overrides
    // the template's `dueOn` and both its clears, so it stays offered while the value and progressive routes are withheld.
    const storedAlike = { name: "dated", clearedOptionKeys: new Set(["deadline", "due_on"]), clearedStoredFields: storedAsNamed(["deadline", "due_on"]), contestedOptionKeys: new Set(["deadline", "due_on"]), contestedStoredFields: new Map([["deadline", "deadline"], ["due_on", "deadline"]]) };
    const deferOffered = strictRequiredScalarClearRefusal({ optionKeys: ["deadline"], audience: "cli", routes: { progressiveRelaxes: true, deferFields: ["deadline"] }, template: storedAlike });
    expect(deferOffered.context?.nextSteps).toEqual([expect.stringContaining('Template "dated" clears'), expect.stringContaining('--defer deadline --defer-reason "<why>"')]);
    expect(deferOffered.context?.recovery).not.toHaveProperty("suggested_flags");
    // The message names the template's clears the refusal speaks for, not only the ones it names.
    expect(deferOffered.message).toContain('template "dated" clears --deadline, --due_on');
    // Without that record the unnamed clear is no deferral this refusal offers.
    const unrecorded = strictRequiredScalarClearRefusal({ optionKeys: ["deadline"], audience: "cli", routes: { progressiveRelaxes: true, deferFields: ["deadline"] }, template: { ...storedAlike, contestedStoredFields: undefined } });
    expect(unrecorded.context?.nextSteps).toEqual([expect.stringContaining('Template "dated" clears')]);
    // A template with no clear of its own leaves the refusal as it was.
    const untouched = strictRequiredScalarClearRefusal({ optionKeys: ["deadline"], audience: "cli", routes: { progressiveRelaxes: true, deferFields: [] }, template: { name: "plain", clearedOptionKeys: new Set(), clearedStoredFields: new Map(), contestedOptionKeys: new Set() } });
    expect(untouched.context?.nextSteps?.join(" ")).not.toContain("Template");
    // A contested clear the refusal does not name still meets every mode: the template sets goal through another option.
    const elsewhere = { name: "anonymous", clearedOptionKeys: new Set(["author", "goal"]), clearedStoredFields: storedAsNamed(["author", "goal"]), contestedOptionKeys: new Set(["goal"]) };
    const blocked = strictRequiredScalarClearRefusal({ optionKeys: ["author"], audience: "cli", routes: { progressiveRelaxes: true, deferFields: [] }, template: elsewhere });
    expect(blocked.context?.nextSteps).toEqual([
      'Template "anonymous" clears --author, --goal through its --unset list. It also sets --goal through another of its options, so the template conflicts with itself: a value given on this command, or progressive mode, still meets that conflict. Correct the template, or create without it.',
    ]);
    expect(blocked.context?.recovery).not.toHaveProperty("suggested_flags");
    // The same holds beside a deferrable cleared option: the unnamed contested clear is no deferral this refusal offers.
    const deadlineElsewhere = { name: "self-conflict", clearedOptionKeys: new Set(["deadline", "goal"]), clearedStoredFields: storedAsNamed(["deadline", "goal"]), contestedOptionKeys: new Set(["goal"]) };
    expect(strictRequiredScalarClearRefusal({ optionKeys: ["deadline"], audience: "sdk", routes: { progressiveRelaxes: true, deferFields: ["deadline"] }, template: deadlineElsewhere }).context?.nextSteps).toEqual([
      'Template "self-conflict" clears deadline, goal through its unset list. It also sets goal through another of its options, so the template conflicts with itself: a value given in this request, or progressive mode, still meets that conflict. Correct the template, or create without it.',
    ]);
    // With no value route, a deferral is the only route, so it is offered only when it covers every cleared option: one of
    // the contested deadline leaves the goal clear, which refuses the retry again (pm-u3f7di).
    const selfDated = { name: "self-dated", clearedOptionKeys: new Set(["deadline", "goal"]), clearedStoredFields: storedAsNamed(["deadline", "goal"]), contestedOptionKeys: new Set(["deadline"]), contestedStoredFields: new Map([["deadline", "deadline"]]) };
    const deferRoutes = { progressiveRelaxes: true, deferFields: ["deadline"] };
    expect(strictRequiredScalarClearRefusal({ optionKeys: ["deadline", "goal"], audience: "sdk", routes: deferRoutes, template: selfDated }).context?.nextSteps?.join(" ")).not.toContain("defer it instead");
    expect(strictRequiredScalarClearRefusal({ optionKeys: ["deadline"], audience: "sdk", routes: deferRoutes, template: { ...selfDated, clearedOptionKeys: new Set(["deadline"]), clearedStoredFields: storedAsNamed(["deadline"]) } }).context?.nextSteps?.join(" ")).toContain("defer it instead");
  });
});

describe("strict create refusal routes end to end", () => {
  it("offers a deferral for each deferrable missing option, and following it creates the item (pm-24v8le)", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      await expect(client.create({ ...STRICT_BASE, ...KNOWN })).rejects.toMatchObject({
        code: "missing_required_option",
        context: {
          nextSteps: expect.arrayContaining([
            'If a value is not known yet, defer it instead of inventing one: defer: ["deadline"], deferReason: "<why>".',
            'For staged onboarding, retry with createMode: "progressive".',
          ]),
        },
      });
      const deferred = await client.create({ ...STRICT_BASE, ...KNOWN, defer: ["deadline"], deferReason: "Imported without a due date" });
      expect(deferred.item.deferred_fields).toEqual([{ field: "deadline", reason: "Imported without a due date" }]);

      // The CLI speaks flags, worded like the cleared-value refusal, and the offered deferral is accepted.
      const refused = runJson(context, cliStrictCreate("CLI missing deadline"));
      expect(refused.code).toBe(2);
      expect(refused.json.next_steps).toEqual(expect.arrayContaining(['If a value is not known yet, defer it instead of inventing one: --defer deadline --defer-reason "<why>".']));
      const followed = runJson(context, cliStrictCreate("CLI missing deadline", "--defer", "deadline", "--defer-reason", "Unknown"));
      expect(followed.code).toBe(0);
      // The workflow probe reads the request's status: the type default when it gave none, and no status when it cannot be read.
      for (const status of [undefined, "not-a-status"]) {
        await expect(client.create({ ...STRICT_BASE, ...KNOWN, status })).rejects.toMatchObject({ context: { nextSteps: expect.arrayContaining([expect.stringContaining("defer")]) } });
      }
      // A missing option that cannot be deferred gets no deferral step.
      await expect(client.create({ ...STRICT_BASE, ...KNOWN, deadline: "2026-12-31", message: undefined })).rejects.toMatchObject({
        context: { nextSteps: expect.not.arrayContaining([expect.stringContaining("defer")]) },
      });
    });
  });

  it("withholds progressive mode and deferral that an enforced require_fields policy refuses (pm-pmozlf)", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      const put = (definition: object) => expect(context.runCli(["schema", "policy-put", "needs-deadline", "--definition", JSON.stringify(definition), "--json"]).code).toBe(0);
      put({ effect: "refuse", rule: { kind: "require_fields", fields: ["deadline"] } });
      expect(context.runCli(["schema", "policy-mode", "refuse", "--json"]).code).toBe(0);

      const missing = await runCreate({ ...STRICT_BASE, ...KNOWN, title: "Missing under policy" }, { path: context.pmPath }).catch((error: unknown) => error);
      const cleared = await runCreate({ ...STRICT_BASE, ...KNOWN, title: "Cleared under policy", unset: ["deadline"] }, { path: context.pmPath }).catch((error: unknown) => error);
      for (const refusal of [missing, cleared]) {
        const { nextSteps, recovery } = (refusal as { context: { nextSteps: string[]; recovery: { suggested_flags?: string[] } } }).context;
        expect(nextSteps.join("\n")).not.toMatch(/defer|progressive/u);
        expect(recovery.suggested_flags ?? []).not.toContain("--create-mode progressive");
      }
      // Both withheld routes would be refused by the policy.
      await expect(client.create({ ...STRICT_BASE, ...KNOWN, defer: ["deadline"], deferReason: "Unknown" })).rejects.toMatchObject({ code: "workflow_policy_refused" });
      await expect(client.create({ ...STRICT_BASE, ...KNOWN, createMode: "progressive" })).rejects.toMatchObject({ code: "workflow_policy_refused" });

      // A declaration scoped to another type or to closing leaves both routes offered, and both are accepted.
      for (const subject of [{ types: ["Task"] }, { statuses: ["closed"] }]) {
        put({ effect: "refuse", subject, rule: { kind: "require_fields", fields: ["deadline"] } });
        await expect(client.create({ ...STRICT_BASE, ...KNOWN, title: `Scoped ${Object.keys(subject)[0]}` })).rejects.toMatchObject({
          context: { nextSteps: expect.arrayContaining([expect.stringContaining('defer: ["deadline"]'), expect.stringContaining("progressive")]) },
        });
      }
      await expect(client.create({ ...STRICT_BASE, ...KNOWN, title: "Scoped deferral", defer: ["deadline"], deferReason: "Unknown" })).resolves.toMatchObject({ item: { title: "Scoped deferral" } });
      await expect(client.create({ ...STRICT_BASE, ...KNOWN, title: "Scoped progressive", createMode: "progressive" })).resolves.toMatchObject({ item: { title: "Scoped progressive" } });
    });
  });

  it("names a template's clear and accepts the value or deferral its refusal asks for (pm-t4m959)", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["install", "templates", "--project", "--json"]).code).toBe(0);
      await runTemplatesSave("no-deadline", { unset: ["deadline"] }, { path: context.pmPath });

      const refused = runJson(context, cliStrictCreate("Template clear", "--template", "no-deadline"));
      expect(refused.code).toBe(2);
      expect(String(refused.json.detail)).toContain('template "no-deadline" clears --deadline');
      const nextSteps = refused.json.next_steps as string[];
      expect(nextSteps[0]).toBe('Template "no-deadline" clears --deadline through its --unset list. A value or deferral given on this command overrides the template\'s clear.');
      // The template's unset is not in the argv, so no retry line is rebuilt from it.
      expect((refused.json.recovery as { suggested_retry?: string }).suggested_retry).toBeUndefined();

      // Each offered route succeeds while the template stays selected.
      const valued = runJson(context, cliStrictCreate("Template value", "--template", "no-deadline", "--deadline", "2026-12-31"));
      expect(valued.code).toBe(0);
      const deferred = runJson(context, cliStrictCreate("Template deferral", "--template", "no-deadline", "--defer", "deadline", "--defer-reason", "Unknown"));
      expect(deferred.code).toBe(0);
      const progressive = runJson(context, cliStrictCreate("Template progressive", "--template", "no-deadline", "--create-mode", "progressive"));
      expect(progressive.code).toBe(0);
      // A clear the caller typed keeps the plain guidance.
      const typed = runJson(context, cliStrictCreate("Typed clear", "--template", "no-deadline", "--unset", "deadline"));
      expect(typed.json.next_steps as string[]).not.toEqual(expect.arrayContaining([expect.stringContaining("Template")]));

      // A template that clears the deadline and also sets it through a schema field conflicts with itself in every mode.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "due_on", metadata_key: "deadline", cli_flag: "due-on", type: "string", commands: ["create"] }] }));
      await runTemplatesSave("self-conflict", { unset: ["deadline"], dueOn: "2026-01-01" }, { path: context.pmPath });
      const conflicted = runJson(context, cliStrictCreate("Self conflict", "--template", "self-conflict"));
      expect(conflicted.code).toBe(2);
      const conflictSteps = (conflicted.json.next_steps as string[]).join("\n");
      expect(conflictSteps).toContain('Template "self-conflict" clears --deadline through its --unset list. It also sets --deadline through another of its options');
      // The value and progressive routes it no longer offers both still meet the template's conflict.
      expect(conflictSteps).not.toMatch(/Replace the cleared value|progressive"/u);
      expect(runJson(context, cliStrictCreate("Self conflict value", "--template", "self-conflict", "--deadline", "2026-12-31")).json.detail).toMatch(/Cannot combine --unset deadline/u);
      expect(runJson(context, cliStrictCreate("Self conflict progressive", "--template", "self-conflict", "--create-mode", "progressive")).json.detail).toMatch(/Cannot combine --unset deadline/u);
      // A value given through that schema field overrides the template's clear (strict mode still asks for --deadline itself, pm-eetqq5).
      const scheduled = runJson(context, cliStrictCreate("Self conflict schema value", "--template", "self-conflict", "--due-on", "2026-12-31", "--create-mode", "progressive"));
      expect(scheduled.code).toBe(0);
      expect(scheduled.json).toMatchObject({ item: { deadline: expect.stringMatching(/^2026-12-31/u) } });

      // A template's own CLI `none` beside its unset is another clear, not a competing value: the value and progressive routes stay offered, and both work.
      await runTemplatesSave("none-clear", { unset: ["deadline"], deadline: "none" }, { path: context.pmPath });
      const noneSteps = (runJson(context, cliStrictCreate("None clear", "--template", "none-clear")).json.next_steps as string[]).join("\n");
      expect(noneSteps).toContain('Replace the cleared value with a concrete one: --deadline "<value>".');
      expect(noneSteps).toContain("--create-mode progressive");
      expect(runJson(context, cliStrictCreate("None clear value", "--template", "none-clear", "--deadline", "2026-12-31")).code).toBe(0);
      expect(runJson(context, cliStrictCreate("None clear progressive", "--template", "none-clear", "--create-mode", "progressive")).code).toBe(0);
    });
  });

  it("judges a workflow policy against the status --blocked-by or the caller may still give the create (pm-pmozlf)", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      // A type whose strict create requires only a title and a deadline, so its status may be left to the default.
      expect(context.runCli(["schema", "add-type", "Intake", "--json"]).code).toBe(0);
      const typesPath = path.join(context.pmPath, "schema", "types.json");
      const types = JSON.parse(await readFile(typesPath, "utf8")) as { definitions: Array<Record<string, unknown>> };
      Object.assign(types.definitions.find((entry) => entry.name === "Intake")!, { required_create_fields: ["title", "deadline", "status"], required_create_repeatables: [] });
      const intake = async (alsoRequired: string[]) => {
        types.definitions[0]!.required_create_fields = ["title", "deadline", ...alsoRequired];
        await writeFile(typesPath, JSON.stringify(types));
      };
      const blocker = await client.create({ title: "Blocker", type: "Intake", createMode: "progressive" });
      const definition = { effect: "refuse", subject: { statuses: ["blocked"] }, rule: { kind: "require_fields", fields: ["deadline"] } };
      expect(context.runCli(["schema", "policy-put", "blocked-needs-deadline", "--definition", JSON.stringify(definition), "--json"]).code).toBe(0);
      expect(context.runCli(["schema", "policy-mode", "refuse", "--json"]).code).toBe(0);
      const strict = { type: "Intake", createMode: "strict" as const };
      const nextSteps = async (options: Record<string, unknown>) =>
        ((await client.create({ ...strict, ...options } as never).catch((error: unknown) => error)) as { context: { nextSteps: string[] } }).context.nextSteps.join("\n");

      await intake([]);
      // Without a blocker the default status is open, so the blocked-only declaration leaves the deferral offered, and it is accepted.
      expect(await nextSteps({ title: "Unblocked" })).toContain('defer: ["deadline"]');
      await expect(client.create({ ...strict, title: "Unblocked deferral", defer: ["deadline"], deferReason: "Unknown" })).resolves.toMatchObject({ item: { status: "open" } });
      // A blocker moves the default status to blocked, where the declaration refuses the deferral, so it is withheld.
      expect(await nextSteps({ title: "Blocked", blockedBy: blocker.item.id })).not.toMatch(/defer|progressive/u);
      await expect(client.create({ ...strict, title: "Blocked deferral", blockedBy: blocker.item.id, defer: ["deadline"], deferReason: "Unknown" })).rejects.toMatchObject({ code: "workflow_policy_refused" });
      // An explicit status keeps the destination decided, blocker or not.
      expect(await nextSteps({ title: "Stated", status: "open", blockedBy: blocker.item.id })).toContain('defer: ["deadline"]');

      await intake(["status"]);
      // A refusal that also asks for the status leaves the destination to the caller, who may choose blocked.
      expect(await nextSteps({ title: "Status asked" })).not.toMatch(/defer|progressive/u);
      await expect(client.create({ ...strict, title: "Chosen blocked", status: "blocked", defer: ["deadline"], deferReason: "Unknown" })).rejects.toMatchObject({ code: "workflow_policy_refused" });

      await intake(["blocked_by"]);
      // So does a refusal that asks for a blocker without a status: the blocker the caller adds moves the default to blocked.
      expect(await nextSteps({ title: "Blocker asked" })).not.toMatch(/defer|progressive/u);
      await expect(client.create({ ...strict, title: "Blocker given", blockedBy: blocker.item.id, defer: ["deadline"], deferReason: "Unknown" })).rejects.toMatchObject({ code: "workflow_policy_refused" });
      expect(await nextSteps({ title: "Blocker asked, status stated", status: "open" })).toContain('defer: ["deadline"]');

      await intake([]);
      // A create schema field that stores the status is applied after it, so a stated status no longer decides the destination.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "intake_state", metadata_key: "status", type: "string", commands: ["create"] }] }));
      expect(await nextSteps({ title: "Status field", status: "open" })).not.toMatch(/defer|progressive/u);
      await expect(client.create({ ...strict, title: "Status field deferral", status: "open", intakeState: "blocked", defer: ["deadline"], deferReason: "Unknown" } as never)).rejects.toMatchObject({ code: "workflow_policy_refused" });

      // A create schema field that stores the type leaves the stored type, and so every requirement it carries, unknown.
      const taskOnly = { effect: "refuse", subject: { types: ["Task"] }, rule: { kind: "require_fields", fields: ["deadline"] } };
      expect(context.runCli(["schema", "policy-remove", "blocked-needs-deadline", "--json"]).code).toBe(0);
      expect(context.runCli(["schema", "policy-put", "task-needs-deadline", "--definition", JSON.stringify(taskOnly), "--json"]).code).toBe(0);
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [] }));
      expect(await nextSteps({ title: "Intake only" })).toContain('defer: ["deadline"]');
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "routed_type", metadata_key: "type", type: "string", commands: ["create"] }] }));
      expect(await nextSteps({ title: "Type field" })).not.toMatch(/defer|progressive/u);
      expect(context.runCli(["schema", "policy-remove", "task-needs-deadline", "--json"]).code).toBe(0);
      expect(await nextSteps({ title: "Type field, no policy" })).not.toMatch(/defer|progressive/u);
    });
  });

  it("judges a workflow policy against the canonical id of a default status given as an alias (pm-pmozlf)", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      expect(context.runCli(["schema", "add-type", "Intake", "--json"]).code).toBe(0);
      const typesPath = path.join(context.pmPath, "schema", "types.json");
      const types = JSON.parse(await readFile(typesPath, "utf8")) as { definitions: Array<Record<string, unknown>> };
      Object.assign(types.definitions.find((entry) => entry.name === "Intake")!, { required_create_fields: ["title", "deadline"], required_create_repeatables: [] });
      await writeFile(typesPath, JSON.stringify(types));
      // The workflow names its open status by an alias; create stores the canonical id the policy selects.
      expect(context.runCli(["schema", "add-status", "queued", "--alias", "todo", "--role", "active", "--json"]).code).toBe(0);
      const workflowsPath = path.join(context.pmPath, "schema", "workflows.json");
      const workflows = JSON.parse(await readFile(workflowsPath, "utf8")) as { workflow: Record<string, string> };
      workflows.workflow.open_status = "todo";
      await writeFile(workflowsPath, JSON.stringify(workflows));
      const definition = { effect: "refuse", subject: { statuses: ["queued"] }, rule: { kind: "require_fields", fields: ["deadline"] } };
      expect(context.runCli(["schema", "policy-put", "queued-needs-deadline", "--definition", JSON.stringify(definition), "--json"]).code).toBe(0);
      expect(context.runCli(["schema", "policy-mode", "refuse", "--json"]).code).toBe(0);
      const strict = { type: "Intake", createMode: "strict" as const };

      const refused = (await client.create({ ...strict, title: "Queued" }).catch((error: unknown) => error)) as { code: string; context: { nextSteps: string[] } };
      expect(refused.code).toBe("missing_required_option");
      expect(refused.context.nextSteps.join("\n")).not.toMatch(/defer|progressive/u);
      await expect(client.create({ ...strict, title: "Queued deferral", defer: ["deadline"], deferReason: "Unknown" })).rejects.toMatchObject({ code: "workflow_policy_refused" });
      await expect(client.create({ ...strict, title: "Queued value", deadline: "2026-12-31" })).resolves.toMatchObject({ item: { title: "Queued value" } });
    });
  });

  it("withholds a deferral the request's own unset of a schema field storing that field would refuse (pm-24v8le)", async () => {
    await withTempPmPath(async (context) => {
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "due_on", metadata_key: "deadline", cli_flag: "due-on", type: "string", commands: ["create"] }] }));
      const steps = (args: string[]) => (runJson(context, args).json.next_steps as string[]).join("\n");
      // The caller's --unset due-on stays in any retry, and it clears the deadline a deferral would record as unknown.
      expect(steps(cliStrictCreate("Unset storing field", "--unset", "due-on"))).not.toContain("--defer deadline");
      expect(runJson(context, cliStrictCreate("Unset storing field deferral", "--unset", "due-on", "--defer", "deadline", "--defer-reason", "Unknown")).json.code).toBe("create_deferral_conflict");
      // SDK callers get the same withholding in their own vocabulary.
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      const sdkRefusal = (await client.create({ ...STRICT_BASE, ...KNOWN, unset: ["due_on"] } as never).catch((error: unknown) => error)) as { code: string; context: { nextSteps: string[] } };
      expect(sdkRefusal.code).toBe("missing_required_option");
      expect(sdkRefusal.context.nextSteps.join("\n")).not.toContain('defer: ["deadline"]');

      // A template's own unset of that field gives way to the deferral, so the step stays offered and following it creates the item.
      expect(context.runCli(["install", "templates", "--project", "--json"]).code).toBe(0);
      await runTemplatesSave("no-due", { unset: ["due_on"] }, { path: context.pmPath });
      expect(steps(cliStrictCreate("Template unset storing field", "--template", "no-due"))).toContain("--defer deadline");
      expect(runJson(context, cliStrictCreate("Template unset storing field deferral", "--template", "no-due", "--defer", "deadline", "--defer-reason", "Unknown")).code).toBe(0);
    });
  });

  it("withholds the routes a policy on a key a schema field stores from the refused option would refuse (pm-pmozlf)", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      // external_due reads --deadline; leaving the deadline out leaves external_due absent, which the policy refuses.
      await writeFile(path.join(context.pmPath, "schema", "fields.json"), JSON.stringify({ fields: [{ key: "external_due", cli_flag: "deadline", type: "string", commands: ["create"] }] }));
      expect(context.runCli(["schema", "policy-put", "needs-external-due", "--definition", JSON.stringify({ effect: "refuse", rule: { kind: "require_fields", fields: ["external_due"] } }), "--json"]).code).toBe(0);
      expect(context.runCli(["schema", "policy-mode", "refuse", "--json"]).code).toBe(0);
      const refused = (await client.create({ ...STRICT_BASE, ...KNOWN }).catch((error: unknown) => error)) as { code: string; context: { nextSteps: string[] } };
      expect(refused.code).toBe("missing_required_option");
      expect(refused.context.nextSteps.join("\n")).not.toMatch(/defer|progressive/u);
      await expect(client.create({ ...STRICT_BASE, ...KNOWN, defer: ["deadline"], deferReason: "Unknown" })).rejects.toMatchObject({ code: "workflow_policy_refused" });
      // A deferral the request already carries is judged the same way before the step repeats it.
      const { assignee: _assignee, ...unassigned } = KNOWN;
      const repeated = (await client.create({ ...STRICT_BASE, ...unassigned, defer: ["deadline"], deferReason: "Unknown" }).catch((error: unknown) => error)) as { code: string; context: { nextSteps: string[] } };
      expect(repeated.code).toBe("missing_required_option");
      expect(repeated.context.nextSteps.join("\n")).not.toContain("defer:");
    });
  });

  it("offers no deferral a field-writer declaration or the project's runtime pin would refuse", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      const steps = async (options: Record<string, unknown>) =>
        ((await client.create({ ...STRICT_BASE, ...options } as never).catch((error: unknown) => error)) as { code: string; context: { nextSteps: string[] } });
      expect(context.runCli(["schema", "policy-put", "writers", "--definition", JSON.stringify({ effect: "refuse", rule: { kind: "field_writers", fields: ["deferred_fields"], authors: ["lead"] } }), "--json"]).code).toBe(0);
      expect(context.runCli(["schema", "policy-mode", "refuse", "--json"]).code).toBe(0);
      const refused = await steps(KNOWN);
      expect(refused.code).toBe("missing_required_option");
      expect(refused.context.nextSteps.join("\n")).not.toContain("defer");
      expect(refused.context.nextSteps.join("\n")).toContain("progressive");
      await expect(client.create({ ...STRICT_BASE, ...KNOWN, defer: ["deadline"], deferReason: "Unknown" })).rejects.toMatchObject({ code: "workflow_policy_refused" });
      // A request already carrying a deferral fails in every mode, so neither route is offered.
      const { assignee: _assignee, ...unassigned } = KNOWN;
      const repeated = await steps({ ...unassigned, defer: ["assignee"], deferReason: "Unknown" });
      expect(repeated.context.nextSteps.join("\n")).not.toMatch(/defer:|progressive/u);
      expect(context.runCli(["schema", "policy-remove", "writers", "--json"]).code).toBe(0);
      await writeFile(path.join(path.dirname(path.dirname(context.pmPath)), "package.json"), JSON.stringify({ name: "p", private: true, devDependencies: { "@unbrained/pm-cli": "2026.10.9" } }));
      const pinned = await steps(KNOWN);
      expect(pinned.context.nextSteps.join("\n")).not.toContain("defer");
      await expect(client.create({ ...STRICT_BASE, ...KNOWN, defer: ["deadline"], deferReason: "Unknown" })).rejects.toMatchObject({ code: "project_runtime_item_format_incompatible" });
      await expect(client.create({ ...STRICT_BASE, ...KNOWN, createMode: "progressive" })).resolves.toMatchObject({ item: { title: "Imported issue" } });
    });
  });

  it("checks a repeatable option against the collection a workflow policy names (pm-pmozlf)", async () => {
    await withTempPmPath(async (context) => {
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      expect(context.runCli(["schema", "policy-put", "needs-tests", "--definition", JSON.stringify({ effect: "refuse", rule: { kind: "require_fields", fields: ["tests"] } }), "--json"]).code).toBe(0);
      expect(context.runCli(["schema", "policy-mode", "refuse", "--json"]).code).toBe(0);
      const { clearTests: _clearTests, ...withoutTests } = STRICT_BASE;
      const refused = await client.create({ ...withoutTests, ...KNOWN, deadline: "2026-12-31", title: "No tests" }).catch((error: unknown) => error);
      expect(refused).toMatchObject({ code: "missing_required_option" });
      expect((refused as { context: { nextSteps: string[] } }).context.nextSteps.join("\n")).not.toMatch(/progressive/u);
      await expect(client.create({ ...withoutTests, ...KNOWN, deadline: "2026-12-31", title: "Progressive", createMode: "progressive" })).rejects.toMatchObject({ code: "workflow_policy_refused" });
    });
  });

  it("repeats a template's deferrals in the deferral it offers, and following it creates the item", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["install", "templates", "--project", "--json"]).code).toBe(0);
      await runTemplatesSave("defers-assignee", { defer: ["assignee"], deferReason: "Owner not chosen" }, { path: context.pmPath });
      const strict = (title: string, ...extra: string[]) =>
        cliStrictCreate(title, "--template", "defers-assignee", ...extra).filter((arg, index, args) => arg !== "--assignee" && args[index - 1] !== "--assignee");
      const refused = runJson(context, strict("Missing deadline"));
      expect(refused.json.code).toBe("missing_required_option");
      const step = (refused.json.next_steps as string[]).find((entry) => entry.includes("--defer"));
      expect(step).toBe('If a value is not known yet, defer it instead of inventing one: --defer assignee --defer deadline --defer-reason "<why>". It repeats assignee from template "defers-assignee", whose deferral list this one replaces.');
      // Deferring only the named field drops the template's deferral of assignee; the offered list keeps it.
      expect(runJson(context, strict("Partial deferral", "--defer", "deadline", "--defer-reason", "Unknown")).json.code).toBe("missing_required_option");
      expect(runJson(context, strict("Full deferral", "--defer", "assignee", "--defer", "deadline", "--defer-reason", "Unknown")).code).toBe(0);
      // SDK callers get the same repeated list in their own vocabulary, and following it creates the item.
      const client = new PmClient({ pmRoot: context.pmPath, author: "importer" });
      const { assignee: _assignee, ...unassigned } = KNOWN;
      await expect(client.create({ ...STRICT_BASE, ...unassigned, title: "SDK template deferral", template: "defers-assignee" })).rejects.toMatchObject({
        context: { nextSteps: expect.arrayContaining(['If a value is not known yet, defer it instead of inventing one: defer: ["assignee", "deadline"], deferReason: "<why>". It repeats assignee from template "defers-assignee", whose deferral list this one replaces.']) },
      });
      await expect(client.create({ ...STRICT_BASE, ...unassigned, title: "SDK full deferral", template: "defers-assignee", defer: ["assignee", "deadline"], deferReason: "Unknown" })).resolves.toMatchObject({ item: { title: "SDK full deferral" } });
      // A deferral the request itself carries is repeated too, because the offered list replaces it.
      await expect(client.create({ ...STRICT_BASE, ...unassigned, title: "SDK own deferral", defer: ["assignee"], deferReason: "Unknown" })).rejects.toMatchObject({
        context: { nextSteps: expect.arrayContaining(['If a value is not known yet, defer it instead of inventing one: defer: ["assignee", "deadline"], deferReason: "<why>". It repeats assignee, already deferred, because a new deferral list replaces the earlier one.']) },
      });
    });
  });

  it("accepts a schema field's value through its flag when a template clears the field", async () => {
    await withTempPmPath(async (context) => {
      expect(context.runCli(["schema", "add-field", "acme_ref", "--type", "string", "--cli-flag", "source-id", "--json"]).code).toBe(0);
      expect(context.runCli(["install", "templates", "--project", "--json"]).code).toBe(0);
      await runTemplatesSave("no-ref", { unset: ["acme_ref"] }, { path: context.pmPath });
      const created = runJson(context, cliStrictCreate("Template clear overridden", "--template", "no-ref", "--deadline", "2026-12-31", "--source-id", "S-1"));
      expect(created.code).toBe(0);
      expect(created.json).toMatchObject({ item: { acme_ref: "S-1" } });
    });
  });
});
