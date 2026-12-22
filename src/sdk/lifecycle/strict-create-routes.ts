/**
 * @module sdk/lifecycle/strict-create-routes
 *
 * Which alternative routes a strict-create refusal may offer (pm-24v8le,
 * pm-pmozlf). The missing-option refusal and the cleared-value refusal
 * (GH-1838) can both point at progressive create mode and at a reasoned
 * deferral (`--defer <field> --defer-reason "<why>"`) instead of a value. Each
 * of those routes leaves the option absent, so it is offered only when every
 * later stage of the same create accepts that:
 *
 * - progressive mode, when no type policy, schema field or enforced workflow
 *   policy still requires the option, and the refusal names nothing that
 *   progressive mode never relaxes (a required schema-field flag or type option);
 * - a deferral, for a deferrable field that no schema field the deferral cannot
 *   exempt holds and no enforced workflow policy requires, when the create may
 *   write a deferral at all: no create schema field reads the
 *   `defer`/`deferReason` inputs (the registry drops one storing
 *   `deferred_fields`, pm-oz8dx7), no enforced field-writer
 *   declaration reserves a field a deferral writes to other authors, and the project's
 *   pinned pm runtimes can refuse the item format a deferral needs.
 *
 * An omitted route is safe; an offered route that then fails is the defect.
 * Workflow policies are read only when a refusal is built, never on the
 * accepted path, and an unreadable registry withholds every route it could
 * refuse.
 */
import { DEFERRABLE_ITEM_FIELDS } from "../../core/item/deferred-fields.js";
import { DEFERRED_FIELDS_ITEM_FORMAT_VERSION } from "../../core/item/item-format-version.js";
import { resolveWorkspaceRoot } from "../../core/store/paths.js";
import { assertProjectRuntimeFormatGuard } from "../environment/project-runtime-compatibility.js";
import { mutationOptionLabel, type MutationInputAudience } from "../../core/item/literal-mutation-input.js";
import type { WorkflowPolicy, WorkflowPolicyDocument } from "../../core/policy/workflow-policy.js";
import { readWorkflowPolicies } from "../../core/policy/workflow-policy-store.js";
import { createOptionMetadataKey, type RuntimeClearConstraints } from "./create-deferrals.js";
import { resolveCandidateOptionKeys } from "../../core/schema/runtime-field-values.js";
import type { RuntimeFieldDefinitionResolved } from "../../core/schema/runtime-schema.js";

/** Metadata fields enforced create-time workflow policies may require, or `unreadable` when the registry could not be read. */
export type CreateWorkflowFieldRequirement = ReadonlySet<string> | "unreadable";

/** What a refused create already decides about the record a workflow policy would judge. */
export interface CreateWorkflowProbe {
  /** Canonical item type name. */
  type: string;
  /** Destination status, or undefined when the request does not decide it yet. */
  status: string | undefined;
}

/**
 * Whether a declaration could apply to the create. Only the selectors the
 * request already decides can rule it out: type, operation and a known
 * destination status. Tags, parents and dependencies can still come from
 * defaults, saved focus or packages, so they count as matching.
 */
function policyMayApplyToCreate(policy: WorkflowPolicy, probe: CreateWorkflowProbe): boolean {
  const subject = policy.subject ?? {};
  if (subject.types && !subject.types.some((type) => type.toLowerCase() === probe.type.toLowerCase())) return false;
  if (subject.operations && !subject.operations.includes("create")) return false;
  return !(subject.statuses && probe.status !== undefined && !subject.statuses.includes(probe.status));
}

/**
 * Top-level metadata fields that enforced `require_fields` declarations which
 * may apply to the create still demand. A dotted path names its top-level
 * field, because the field's absence leaves the path absent too.
 */
export function workflowRequiredCreateFields(document: WorkflowPolicyDocument, probe: CreateWorkflowProbe): Set<string> {
  if (document.enforcement !== "refuse") return new Set();
  return new Set(
    document.policies.flatMap((policy) =>
      policy.rule.kind === "require_fields" && policy.effect === "refuse" && policyMayApplyToCreate(policy, probe)
        ? policy.rule.fields.map((field) => field.split(".", 1)[0]!)
        : [],
    ),
  );
}

/** Read the workspace workflow policies a refused create may face; a registry that cannot be read withholds every route. */
export async function readCreateWorkflowFieldRequirement(pmRoot: string, probe: CreateWorkflowProbe): Promise<CreateWorkflowFieldRequirement> {
  try {
    return workflowRequiredCreateFields(await readWorkflowPolicies(pmRoot), probe);
  } catch {
    return "unreadable";
  }
}

/** Fields every deferral writes: its entries, and the item format stamp they need. */
const DEFERRAL_WRITTEN_FIELDS: ReadonlySet<string> = new Set(["deferred_fields", "pm_format_version"]);

/**
 * True when an enforced `field_writers` declaration that may apply to the
 * create keeps the author from writing a field every deferral writes. A dotted
 * path names its top-level field, as for `require_fields`.
 */
export function workflowRefusesDeferral(document: WorkflowPolicyDocument, probe: CreateWorkflowProbe, author: string): boolean {
  return document.enforcement === "refuse" && document.policies.some((policy) =>
    policy.rule.kind === "field_writers" && policy.effect === "refuse" && policyMayApplyToCreate(policy, probe) &&
    policy.rule.fields.some((field) => DEFERRAL_WRITTEN_FIELDS.has(field.split(".", 1)[0]!)) && !policy.rule.authors.includes(author));
}

/**
 * True when a create schema field would rewrite what a deferral writes: a field
 * reading `defer` or `deferReason` turns the deferral's own inputs into a stored
 * value. A field storing `deferred_fields` never reaches here: the registry drops
 * every definition whose metadata key only pm writes (pm-oz8dx7).
 */
export function schemaFieldsRefuseDeferral(runtimeFields: readonly RuntimeFieldDefinitionResolved[]): boolean {
  return runtimeFields.some((definition) => definition.commands.includes("create") &&
    resolveCandidateOptionKeys(definition).some((key) => key === "defer" || key === "deferReason"));
}

/**
 * Whether the create may write a deferral at all: no create schema field
 * rewrites it, the author may write `deferred_fields` under the workspace
 * workflow policies, and the project's pinned pm runtimes can refuse the item
 * format a deferral needs. A registry or pin that cannot be read withholds the
 * deferral.
 */
export async function readCreateDeferralAdmission(
  pmRoot: string,
  probe: CreateWorkflowProbe,
  author: string,
  runtimeFields: readonly RuntimeFieldDefinitionResolved[],
): Promise<boolean> {
  if (schemaFieldsRefuseDeferral(runtimeFields)) return false;
  try {
    if (workflowRefusesDeferral(await readWorkflowPolicies(pmRoot), probe, author)) return false;
    assertProjectRuntimeFormatGuard(resolveWorkspaceRoot(pmRoot), DEFERRED_FIELDS_ITEM_FORMAT_VERSION);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read a workflow requirement through the create schema fields: a field that
 * reads an option and stores a key the requirement names makes that
 * requirement one on the option too, because leaving the option out leaves
 * that key absent.
 */
export function withSchemaFieldReaders(
  requirement: CreateWorkflowFieldRequirement,
  optionKeys: readonly string[],
  runtimeFields: readonly RuntimeFieldDefinitionResolved[],
): CreateWorkflowFieldRequirement {
  if (requirement === "unreadable") return requirement;
  const readers = runtimeFields.filter((definition) => definition.commands.includes("create") && requirement.has(definition.metadata_key));
  const read = optionKeys.filter((optionKey) => readers.some((definition) => resolveCandidateOptionKeys(definition).includes(optionKey)));
  return new Set([...requirement, ...read.map((optionKey) => createOptionStoredField(optionKey))]);
}

/**
 * Create options whose stored field is not the option key in snake case: each
 * repeatable writes its plural collection, `rank` writes `order` and `addTags`
 * extends `tags`. A workflow policy names the stored field.
 */
const CREATE_OPTION_STORED_FIELD: Readonly<Record<string, string>> = {
  addTags: "tags",
  comment: "comments",
  dep: "dependencies",
  doc: "docs",
  event: "events",
  file: "files",
  learning: "learnings",
  note: "notes",
  rank: "order",
  reminder: "reminders",
  test: "tests",
  typeOption: "type_options",
};

/** The top-level item field a create option writes, as a workflow policy names it. */
export function createOptionStoredField(optionKey: string): string {
  return CREATE_OPTION_STORED_FIELD[optionKey] ?? createOptionMetadataKey(optionKey);
}

/** True when a workflow policy may refuse the create while the option stays absent. */
function workflowHoldsOption(requirement: CreateWorkflowFieldRequirement, optionKey: string): boolean {
  return requirement === "unreadable" || requirement.has(createOptionStoredField(optionKey));
}

/** What the refusal knows about how the rest of the create constrains the options it names. */
export interface StrictCreateRouteInput {
  /** Create option keys the refusal names as missing or cleared. */
  optionKeys: readonly string[];
  /** Options a type policy still requires in progressive create mode. */
  progressiveRequired: ReadonlySet<string>;
  /** How schema fields constrain the options (see resolveRuntimeClearConstraints). */
  runtime: RuntimeClearConstraints;
  /** Fields enforced workflow policies may require of this create. */
  workflow: CreateWorkflowFieldRequirement;
  /** True when the refusal also names inputs no create mode relaxes: a required schema-field flag or type option. */
  alsoRequiredInEveryMode?: boolean;
}

/** The deferral list already in effect for the create, which a new deferral list replaces. */
export interface ExistingCreateDeferral {
  /** Canonical fields the list in effect defers. */
  fields: readonly string[];
  /** The selected template's name, when that template supplies the list. */
  template?: string;
}

/** The routes a strict-create refusal may offer besides a concrete value. */
export interface StrictCreateRoutes {
  /** Whether progressive create mode would accept every named option missing. */
  progressiveRelaxes: boolean;
  /** Canonical deferrable fields a reasoned deferral satisfies, in declaration order. */
  deferFields: string[];
  /** The deferral list in effect, which a deferral step must repeat because a new list replaces it. */
  existingDeferral?: ExistingCreateDeferral;
  /** Why no retry with the selected template completes, when none does: no route is offered with it (pm-u3f7di). */
  templateBlocksRetry?: TemplateRetryBlock;
}

/**
 * A selected template no retry gets past: its unset clears an author an enforced workflow policy (or a destination the
 * create cannot decide yet) requires. A template contradicting itself never reaches a refusal: create refuses that
 * contradiction first (pm-u3f7di).
 */
export interface TemplateRetryBlock {
  /** The selected template's name. */
  template: string;
  /** Why no retry gets past it: its unset clears an author the create may require. */
  cause: "author_required";
}

/** Decide the routes a strict-create refusal may offer for the options it names. */
export function resolveStrictCreateRoutes(input: StrictCreateRouteInput): StrictCreateRoutes {
  const held = (optionKey: string): boolean => workflowHoldsOption(input.workflow, optionKey);
  const progressiveRelaxes =
    input.alsoRequiredInEveryMode !== true &&
    !input.optionKeys.some((optionKey) => input.progressiveRequired.has(optionKey) || input.runtime.requiredInEveryMode.has(optionKey) || held(optionKey));
  const named = new Set(input.optionKeys);
  const deferFields = DEFERRABLE_ITEM_FIELDS.filter(
    (entry) => named.has(entry.option) && !input.runtime.undeferrable.has(entry.option) && !held(entry.option),
  ).map((entry) => entry.field);
  return { progressiveRelaxes, deferFields };
}

/** The next step offering a reasoned deferral of the fields, worded alike by both strict refusals. */
export function strictCreateDeferralStep(routes: StrictCreateRoutes, audience: MutationInputAudience, instead: string): string {
  // A new deferral list replaces the one in effect (the template's, an SDK defer array, a --stdin-json document's), so the step repeats its fields.
  const existing = routes.existingDeferral;
  const inherited = existing?.fields ?? [];
  const fields = [...new Set([...inherited, ...routes.deferFields])];
  const deferral =
    audience === "cli"
      ? `${fields.map((field) => `${mutationOptionLabel(audience, "defer")} ${field}`).join(" ")} ${mutationOptionLabel(audience, "defer-reason")} "<why>"`
      : `defer: [${fields.map((field) => `"${field}"`).join(", ")}], deferReason: "<why>"`;
  const source = existing?.template === undefined ? ", already deferred, because a new deferral list replaces the earlier one" : ` from template "${existing.template}", whose deferral list this one replaces`;
  const kept = inherited.length === 0 ? "" : ` It repeats ${inherited.join(", ")}${source}.`;
  return `If a value is not known yet, defer it instead of ${instead}: ${deferral}.${kept}`;
}

/** The next step offering progressive create mode, in the caller's vocabulary. */
export function strictCreateProgressiveStep(audience: MutationInputAudience): string {
  return audience === "cli" ? 'For staged onboarding, retry with "--create-mode progressive".' : 'For staged onboarding, retry with createMode: "progressive".';
}

/** The selected template's clears a strict refusal names: the cleared options its own unset contributes, and those it also sets itself. */
export interface StrictCreateTemplateClears {
  /** Template name. */
  name: string;
  /** Option keys the template's unset still clears. */
  clearedOptionKeys: ReadonlySet<string>;
  /** The stored fields those clears empty, each to the option key clearing it; guards judge the field (a clear of `byline` storing `author` clears the author). */
  clearedStoredFields: ReadonlyMap<string, string>;
  /** The option key of the template's clear of the author that the caller's own unset list masks; a retry dropping that list restores it. */
  maskedAuthorClear?: string;
  /** True when that restored clear would meet an author value the request or the template gives. */
  maskedAuthorConflict?: boolean;
  /** Of those, the keys whose field the template also sets, so no value given with the template overrides the clear. */
  contestedOptionKeys: ReadonlySet<string>;
  /** The stored field each contested key clears; a deferral of that field settles the clear. */
  contestedStoredFields?: ReadonlyMap<string, string>;
}

/** The retry a strict refusal asks for. */
export interface StrictCreateRetry {
  /** Marks other missing inputs no mode relaxes. */
  alsoRequiredInEveryMode?: boolean;
  /** The retry replaces a clear the request makes, so it may drop the request's unset list and restore the template's it masks. */
  dropsRequestUnsets?: boolean;
}

/**
 * The option through which the template's unset clears the stored author in the retry, `author` or a schema field storing it
 * (`byline`), or undefined. A retry that keeps the request's own unset list keeps masking the template's. Every guard on a
 * template's author clear reads this one judgement of the stored field (pm-u3f7di).
 */
export function templateAuthorClear(template: StrictCreateTemplateClears | undefined, retry: StrictCreateRetry | undefined): string | undefined {
  return template?.clearedStoredFields.get("author") ?? (retry?.dropsRequestUnsets === true ? template?.maskedAuthorClear : undefined);
}

/** What a create hands its strict refusals: a route decision that reads workflow policies only when called, and the template provenance of its clears. */
export interface StrictCreateRouteContext {
  /** Decide the routes for the named options and the retry the refusal asks for. */
  routes: (optionKeys: readonly string[], retry?: StrictCreateRetry) => Promise<StrictCreateRoutes>;
  /** The selected template and the cleared options its own unset contributes. */
  template?: StrictCreateTemplateClears;
}

/** Build a create's route context from lazy readers of its type policy, schema fields and workflow policies. */
export function strictCreateRouteContext(params: {
  progressiveRequired: () => ReadonlySet<string>;
  runtime: (optionKeys: readonly string[]) => RuntimeClearConstraints;
  /** Read the workflow requirement for a refusal naming these options. */
  workflow: (optionKeys: readonly string[]) => Promise<CreateWorkflowFieldRequirement>;
  /** Whether the create may write a deferral at all (see readCreateDeferralAdmission); omitted, it may. */
  deferralAdmitted?: (optionKeys: readonly string[]) => Promise<boolean>;
  template?: StrictCreateTemplateClears;
  /** The deferral list already in effect for the create. */
  existingDeferral?: ExistingCreateDeferral;
  /** Whether a retry needs an author, asked only when refusing (it reads strict-only type policy): the type or a required schema field storing it requires one, or a stated one meets a masked template clear the retry restores. */
  authorNeeded?: () => boolean;
}): StrictCreateRouteContext {
  return {
    routes: async (optionKeys, retry) => {
      // No value overrides a template's clear of the author (pm-u3f7di), so while a required schema field storing it, an
      // enforced policy or a stated author needs it, every retry with the template fails: none is offered, and the refusal names
      // the template instead. Every strict refusal reads this one rule. The policy is read for the status the retries
      // would reach, which the options the refusal names may change.
      const template = params.template;
      if (template !== undefined && templateAuthorClear(template, retry) !== undefined && (params.authorNeeded?.() === true || workflowHoldsOption(await params.workflow([...optionKeys, "author"]), "author"))) {
        return { progressiveRelaxes: false, deferFields: [], templateBlocksRetry: { template: template.name, cause: "author_required" } };
      }
      const workflow = await params.workflow(optionKeys);
      const routes = resolveStrictCreateRoutes({ optionKeys, progressiveRequired: params.progressiveRequired(), runtime: params.runtime(optionKeys), workflow, alsoRequiredInEveryMode: retry?.alsoRequiredInEveryMode });
      const existing = params.existingDeferral;
      // A create that may not write a deferral gets no deferral step, and every retry keeping its own deferral list fails too.
      if ((routes.deferFields.length > 0 || existing !== undefined) && params.deferralAdmitted !== undefined && !(await params.deferralAdmitted(optionKeys))) {
        return { progressiveRelaxes: routes.progressiveRelaxes && existing === undefined, deferFields: [] };
      }
      if (existing === undefined) return routes;
      // A deferral step repeats the list in effect, so it is offered only when every field it repeats may stay deferred; and a
      // progressive retry keeps that list too, so a list that may not stay deferred withholds it as well.
      const repeated = DEFERRABLE_ITEM_FIELDS.filter((entry) => existing.fields.includes(entry.field)).map((entry) => entry.option);
      const runtime = params.runtime(repeated);
      const repeatable = repeated.every((optionKey) => !runtime.undeferrable.has(optionKey) && !workflowHoldsOption(workflow, optionKey));
      return repeatable ? { ...routes, existingDeferral: existing } : { progressiveRelaxes: false, deferFields: [] };
    },
    template: params.template,
  };
}
