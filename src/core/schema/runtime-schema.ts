/**
 * @module core/schema/runtime-schema
 *
 * Resolves configurable schema, fields, statuses, and workflows for Runtime Schema.
 */
import path from "node:path";
import {
  pathExists,
  readOptionalRegularFile,
} from "../fs/fs-utils.js";
import { createFileAtomic } from "../fs/atomic-create.js";
import {
  DEFAULT_STATUS_DEFINITIONS,
  DEFAULT_WORKFLOW_DEFINITION,
  ITEM_METADATA_KEY_ORDER,
} from "../shared/constants.js";
import {
  RUNTIME_FIELD_COMMAND_VALUES,
  RUNTIME_FIELD_TYPE_VALUES,
  RUNTIME_STATUS_ROLE_VALUES,
  RUNTIME_UNKNOWN_FIELD_POLICY_VALUES,
  STATUS_VALUES,
} from "../../types/index.js";
import type {
  ItemMetadata,
  ItemTypeDefinition,
  RuntimeFieldCommand,
  RuntimeFieldDefinition,
  RuntimeFieldValueSchema,
  RuntimeFieldType,
  RuntimeSchemaSettings,
  RuntimeStatusDefinition,
  RuntimeStatusRole,
  RuntimeWorkflowDefinition,
  TypeWorkflowDefinition,
} from "../../types/index.js";
import { toNonEmptyStringOrUndefined } from "../shared/primitives.js";
import { BUILTIN_FIELD_KEYS } from "./fields-file.js";
import { BUILTIN_STATUS_SPELLINGS, normalizeStatusToken, resolveStatusTokenId } from "./status-token.js";
import { recordWorkflowNamesInProgressStatus } from "./status-registry-provenance.js";
import { inspectItemTypeDefinition } from "../item/item-type-inspection.js";

export type { RuntimeFieldCommand } from "../../types/index.js";

/** Fallback runtime schema file paths used when callers do not provide an override. */
export const DEFAULT_RUNTIME_SCHEMA_FILE_PATHS = Object.freeze({
  types: "schema/types.json",
  statuses: "schema/statuses.json",
  fields: "schema/fields.json",
  workflows: "schema/workflows.json",
});

// Default lifecycle status model and workflow role mapping live in
// src/core/shared/constants.ts as the single source of truth (also referenced
// by SETTINGS_DEFAULTS). Re-exported here under the historical names.
/** Fallback runtime workflow used when callers do not provide an override. */
export const DEFAULT_RUNTIME_WORKFLOW: RuntimeWorkflowDefinition =
  DEFAULT_WORKFLOW_DEFINITION;

/** Fallback runtime status definitions used when callers do not provide an override. */
export const DEFAULT_RUNTIME_STATUS_DEFINITIONS: ReadonlyArray<RuntimeStatusDefinition> =
  DEFAULT_STATUS_DEFINITIONS;

const DEFAULT_RUNTIME_FIELD_COMMANDS: RuntimeFieldCommand[] = [
  "create",
  "update",
];

/** Documents the runtime status definition resolved payload exchanged by command, SDK, and package integrations. */
export interface RuntimeStatusDefinitionResolved {
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Value that configures or reports aliases for this contract. */
  aliases: string[];
  /** Value that configures or reports roles for this contract. */
  roles: RuntimeStatusRole[];
  /** Value that configures or reports description for this contract. */
  description?: string;
  /** Value that configures or reports order for this contract. */
  order: number;
}

/** Documents the runtime field definition resolved payload exchanged by command, SDK, and package integrations. */
export interface RuntimeFieldDefinitionResolved {
  /** Value that configures or reports key for this contract. */
  key: string;
  /** Value that configures or reports metadata key for this contract. */
  metadata_key: string;
  /** Value that configures or reports cli flag for this contract. */
  cli_flag: string;
  /** Value that configures or reports cli aliases for this contract. */
  cli_aliases: string[];
  /** Value that configures or reports description for this contract. */
  description?: string;
  /** Schema type that determines the shape and validation rules for this value. */
  type: RuntimeFieldType;
  /** Value that configures or reports commands for this contract. */
  commands: RuntimeFieldCommand[];
  /** Value that configures or reports repeatable for this contract. */
  repeatable: boolean;
  /** Value that configures or reports required for this contract. */
  required: boolean;
  /** Value that configures or reports required on create for this contract. */
  required_on_create: boolean;
  /** Value that configures or reports required types for this contract. */
  required_types: string[];
  /** Value that configures or reports allow unset for this contract. */
  allow_unset: boolean;
  /** Optional semantic JSON-value constraints enforced on create and update. */
  value_schema?: RuntimeFieldValueSchema;
}

/** Documents the runtime status registry payload exchanged by command, SDK, and package integrations. */
export interface RuntimeStatusRegistry {
  /** Value that configures or reports definitions for this contract. */
  definitions: RuntimeStatusDefinitionResolved[];
  /** Value that configures or reports by id for this contract. */
  by_id: Map<string, RuntimeStatusDefinitionResolved>;
  /** Value that configures or reports alias to id for this contract. */
  alias_to_id: Map<string, string>;
  /** Value that configures or reports terminal statuses for this contract. */
  terminal_statuses: Set<string>;
  /** Value that configures or reports terminal done statuses for this contract. */
  terminal_done_statuses: Set<string>;
  /** Value that configures or reports terminal canceled statuses for this contract. */
  terminal_canceled_statuses: Set<string>;
  /** Value that configures or reports active statuses for this contract. */
  active_statuses: Set<string>;
  /** Value that configures or reports blocked statuses for this contract. */
  blocked_statuses: Set<string>;
  /** Value that configures or reports draft statuses for this contract. */
  draft_statuses: Set<string>;
  /** Configured status id representing the open lifecycle state. */
  open_status: string;
  /** Configured status id representing the in-progress lifecycle state. */
  in_progress_status: string;
  /** Configured status id representing the blocked lifecycle state. */
  blocked_status: string;
  /** Configured status id representing the closed lifecycle state. */
  close_status: string;
  /** Configured status id representing the canceled lifecycle state. */
  canceled_status: string;
}

/** Documents the runtime field registry payload exchanged by command, SDK, and package integrations. */
export interface RuntimeFieldRegistry {
  /** Value that configures or reports definitions for this contract. */
  definitions: RuntimeFieldDefinitionResolved[];
  /** Value that configures or reports by key for this contract. */
  by_key: Map<string, RuntimeFieldDefinitionResolved>;
  /** Value that configures or reports by cli token for this contract. */
  by_cli_token: Map<string, RuntimeFieldDefinitionResolved>;
  /** Value that configures or reports command to fields for this contract. */
  command_to_fields: Map<RuntimeFieldCommand, RuntimeFieldDefinitionResolved[]>;
}

/** Documents the runtime schema file bootstrap result payload exchanged by command, SDK, and package integrations. */
export interface RuntimeSchemaFileBootstrapResult {
  /** Value that configures or reports created paths for this contract. */
  created_paths: string[];
}

/** Documents the loaded runtime schema sections payload exchanged by command, SDK, and package integrations. */
export interface LoadedRuntimeSchemaSections {
  /** Value that configures or reports schema for this contract. */
  schema: RuntimeSchemaSettings;
  /** Value that configures or reports type definitions from file for this contract. */
  type_definitions_from_file: ItemTypeDefinition[] | undefined;
  /** Value that configures or reports warnings for this contract. */
  warnings: string[];
  /** Value that configures or reports created paths for this contract. */
  created_paths: string[];
}

const RUNTIME_STATUS_ROLE_SET = new Set<string>(RUNTIME_STATUS_ROLE_VALUES);
const RUNTIME_FIELD_TYPE_SET = new Set<string>(RUNTIME_FIELD_TYPE_VALUES);
const RUNTIME_FIELD_COMMAND_SET = new Set<string>(RUNTIME_FIELD_COMMAND_VALUES);
const RUNTIME_UNKNOWN_FIELD_POLICY_SET = new Set<string>(
  RUNTIME_UNKNOWN_FIELD_POLICY_VALUES,
);
const RUNTIME_FIELD_VALUE_TYPE_SET = new Set([
  "string",
  "number",
  "boolean",
  "array",
  "object",
]);
const MAX_RUNTIME_FIELD_VALUE_SCHEMA_DEPTH = 16;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const RUNTIME_FIELD_VALUE_SCHEMA_SHAPE_VALIDATORS: ReadonlyArray<
  (schema: Readonly<Record<string, unknown>>) => boolean
> = [
  (schema) =>
    schema.type === undefined ||
    (typeof schema.type === "string" &&
      RUNTIME_FIELD_VALUE_TYPE_SET.has(schema.type)),
  (schema) =>
    !Object.hasOwn(schema, "const") || isStructuredJsonValue(schema.const),
  (schema) =>
    schema.enum === undefined ||
    (Array.isArray(schema.enum) &&
      schema.enum.every((entry) => isStructuredJsonValue(entry))),
  (schema) =>
    schema.min_length === undefined ||
    (Number.isInteger(schema.min_length) && (schema.min_length as number) >= 0),
  (schema) =>
    schema.min_items === undefined ||
    (Number.isInteger(schema.min_items) && (schema.min_items as number) >= 0),
  (schema) => schema.format === undefined || schema.format === "date-time",
  (schema) =>
    schema.required === undefined ||
    (Array.isArray(schema.required) &&
      schema.required.every(
        (entry) => typeof entry === "string" && entry.length > 0,
      )),
  (schema) =>
    schema.additional_properties === undefined ||
    typeof schema.additional_properties === "boolean",
  (schema) =>
    schema.properties === undefined || isPlainObject(schema.properties),
  (schema) =>
    schema.one_of === undefined ||
    (Array.isArray(schema.one_of) && schema.one_of.length > 0),
];

function isStructuredJsonValue(
  value: unknown,
  ancestors = new Set<object>(),
): boolean {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || ancestors.has(value)) return false;
  ancestors.add(value);
  const valid = Array.isArray(value)
    ? value.every((entry) => isStructuredJsonValue(entry, ancestors))
    : Object.values(value).every((entry) =>
        isStructuredJsonValue(entry, ancestors),
      );
  ancestors.delete(value);
  return valid;
}

/** Normalize an untrusted recursive custom-field value schema or reject it. */
function normalizeRuntimeFieldValueSchema(
  value: unknown,
  depth = 0,
  ancestors = new Set<object>(),
): RuntimeFieldValueSchema | undefined {
  if (
    !isPlainObject(value) ||
    depth > MAX_RUNTIME_FIELD_VALUE_SCHEMA_DEPTH ||
    ancestors.has(value)
  ) {
    return undefined;
  }
  ancestors.add(value);
  const schema = value;
  const type = schema.type;
  const enumValues = schema.enum;
  const oneOf = schema.one_of;
  const properties = schema.properties;
  const items = schema.items;
  const required = schema.required;
  const minLength = schema.min_length;
  const minItems = schema.min_items;
  const format = schema.format;
  const additionalProperties = schema.additional_properties;
  if (
    !RUNTIME_FIELD_VALUE_SCHEMA_SHAPE_VALIDATORS.every((check) => check(schema))
  ) {
    ancestors.delete(value);
    return undefined;
  }
  const normalizedProperties =
    properties === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(properties as Record<string, unknown>).map(
            ([key, entry]) => [
              key,
              normalizeRuntimeFieldValueSchema(entry, depth + 1, ancestors),
            ],
          ),
        );
  const normalizedItems =
    items === undefined
      ? undefined
      : normalizeRuntimeFieldValueSchema(items, depth + 1, ancestors);
  const normalizedOneOf =
    oneOf === undefined
      ? undefined
      : (oneOf as unknown[]).map((entry) =>
          normalizeRuntimeFieldValueSchema(entry, depth + 1, ancestors),
        );
  const normalizedNestedSchemas = [
    ...Object.values(normalizedProperties ?? {}),
    ...(items === undefined ? [] : [normalizedItems]),
    ...(normalizedOneOf ?? []),
  ];
  if (normalizedNestedSchemas.some((entry) => entry === undefined)) {
    ancestors.delete(value);
    return undefined;
  }
  ancestors.delete(value);
  return Object.fromEntries(
    Object.entries({
      type: type as RuntimeFieldValueSchema["type"],
      const: Object.hasOwn(schema, "const") ? schema.const : undefined,
      enum: enumValues as RuntimeFieldValueSchema["enum"],
      min_length: minLength as number | undefined,
      min_items: minItems as number | undefined,
      format: format as RuntimeFieldValueSchema["format"],
      properties: normalizedProperties,
      required:
        required === undefined ? undefined : [...new Set(required as string[])],
      additional_properties: additionalProperties as boolean | undefined,
      items: normalizedItems,
      one_of: normalizedOneOf,
    }).filter(([, entry]) => entry !== undefined),
  ) as RuntimeFieldValueSchema;
}

/**
 * Read an untrusted custom-field value schema as the registry reads it. Returns
 * the normalized schema, or undefined when any level is not a supported schema.
 */
export function parseRuntimeFieldValueSchema(
  value: unknown,
): RuntimeFieldValueSchema | undefined {
  return normalizeRuntimeFieldValueSchema(value);
}

function normalizeStringList(values: unknown): string[] {
  const candidates = Array.isArray(values) ? values : [];
  return [
    ...new Set(
      candidates
        .map((value) => (typeof value === "string" ? value.trim() : ""))
        .filter((value) => value.length > 0),
    ),
  ].sort((left, right) => left.localeCompare(right));
}

function normalizeStatusId(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0) {
    return undefined;
  }
  const normalized = normalizeStatusToken(value);
  return normalized.length > 0 ? normalized : undefined;
}

// Every leading pair of dashes goes in one pass, so normalization is idempotent: the registry
// normalizes a definition more than once, and `----x` must read as `x` on the first pass too.
function stripFlagPrefix(value: string): string {
  return value.replace(/^(?:--)+/u, "");
}

/** Normalize a stored field flag token as the registry reads it: trimmed, lower-cased, separators as hyphens, leading dashes removed. */
export function normalizeCliToken(value: unknown): string {
  return typeof value === "string"
    ? stripFlagPrefix(
        value
          .trim()
          .toLowerCase()
          .replaceAll(/[\s_]+/g, "-"),
      )
    : "";
}

function keyToDefaultCliFlag(value: string): string {
  return value.replaceAll("_", "-");
}

function toCamelCase(input: string): string {
  const segments = input
    .replaceAll(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((segment) => segment.length > 0)
    .map((segment) => segment.toLowerCase());
  if (segments.length === 0) {
    return input;
  }
  const [first, ...rest] = segments;
  return `${first}${rest.map((segment) => `${segment.slice(0, 1).toUpperCase()}${segment.slice(1)}`).join("")}`;
}

/** Why the status registry drops a whole stored definition. */
export type RuntimeStatusDefinitionDropReason = "not_an_object" | "id_empty";

/** What the status registry discards from one stored definition: the whole entry, or the members it ignores. */
export interface RuntimeStatusDefinitionLoss {
  /** Set when the registry drops the whole definition. */
  dropped?: RuntimeStatusDefinitionDropReason;
  /** One line per member the registry ignores while it keeps the definition. */
  ignored: string[];
}

/**
 * Resolve one stored status definition and record what the registry discards
 * from it (pm-x17o8l). A wrong-typed member, such as a numeric description, is
 * ignored instead of failing the settings read, and the registry and
 * `pm validate` read this one function.
 */
export function inspectRuntimeStatusDefinition(
  definition: unknown,
  fallbackOrder: number,
): { resolved: RuntimeStatusDefinitionResolved | null; loss: RuntimeStatusDefinitionLoss } {
  if (!isPlainRecord(definition)) return { resolved: null, loss: { dropped: "not_an_object", ignored: [] } };
  const stored = definition as Readonly<Partial<Record<keyof RuntimeStatusDefinition, unknown>>>;
  const id = normalizeStatusId(stored.id);
  if (!id) return { resolved: null, loss: { dropped: "id_empty", ignored: [] } };
  const aliases = [
    ...new Set(
      normalizeStringList(stored.aliases)
        .map(normalizeStatusToken)
        .filter((value) => value.length > 0),
    ),
  ].sort((left, right) => left.localeCompare(right));
  const roles = normalizeStringList(stored.roles).filter(
    (value): value is RuntimeStatusRole => RUNTIME_STATUS_ROLE_SET.has(value),
  );
  const description = typeof stored.description === "string" ? stored.description.trim() : undefined;
  const orderKept = typeof stored.order === "number" && Number.isFinite(stored.order);
  const resolved: RuntimeStatusDefinitionResolved = {
    id,
    aliases,
    roles,
    description: description && description.length > 0 ? description : undefined,
    order: orderKept ? (stored.order as number) : fallbackOrder,
  };
  const ignored = [
    ...describeIgnoredListEntries("aliases", stored.aliases, (entry) => normalizeStatusToken(entry).length > 0, "a status name"),
    ...describeIgnoredListEntries("roles", stored.roles, (entry) => RUNTIME_STATUS_ROLE_SET.has(entry), "a status role"),
    ...(stored.description === undefined || typeof stored.description === "string" ? [] : ["description: is not a string"]),
    ...(stored.order === undefined || orderKept ? [] : [`order: ${describeStoredValue(stored.order)} is not a number, so the status keeps its position`]),
  ];
  return { resolved, loss: { ignored } };
}

function normalizeRuntimeStatusDefinition(
  definition: unknown,
  fallbackOrder: number,
): RuntimeStatusDefinitionResolved | null {
  return inspectRuntimeStatusDefinition(definition, fallbackOrder).resolved;
}

function normalizeRuntimeWorkflow(
  workflow: RuntimeWorkflowDefinition | undefined,
): RuntimeWorkflowDefinition {
  return {
    draft_status: normalizeStatusId(workflow?.draft_status),
    open_status: normalizeStatusId(workflow?.open_status),
    in_progress_status: normalizeStatusId(workflow?.in_progress_status),
    blocked_status: normalizeStatusId(workflow?.blocked_status),
    close_status: normalizeStatusId(workflow?.close_status),
    canceled_status: normalizeStatusId(workflow?.canceled_status),
  };
}

interface TypeWorkflowAccumulatorRecord {
  type: string;
  pairs: [string, string][];
  denyAll: boolean;
}

function appendTypeWorkflowPair(
  record: TypeWorkflowAccumulatorRecord,
  pair: unknown,
): void {
  if (!Array.isArray(pair) || pair.length !== 2) {
    return;
  }
  const from = normalizeStatusToken(pair[0]);
  const to = normalizeStatusToken(pair[1]);
  if (from.length === 0 || to.length === 0) {
    return;
  }
  if (
    record.pairs.some(
      (candidate) => candidate[0] === from && candidate[1] === to,
    )
  ) {
    return;
  }
  record.pairs.push([from, to]);
}

function normalizedTypeWorkflowEntry(
  entry: TypeWorkflowDefinition,
): { typeKey: string; record: TypeWorkflowAccumulatorRecord } | null {
  const rawType = typeof entry?.type === "string" ? entry.type.trim() : "";
  if (rawType.length === 0 || !Array.isArray(entry?.allowed_transitions)) {
    return null;
  }
  const record: TypeWorkflowAccumulatorRecord = {
    type: rawType,
    pairs: [],
    denyAll: entry.allowed_transitions.length === 0,
  };
  for (const pair of entry.allowed_transitions) {
    appendTypeWorkflowPair(record, pair);
  }
  return { typeKey: rawType.toLowerCase(), record };
}

function normalizeTypeWorkflowDefinitions(
  workflows: TypeWorkflowDefinition[] | undefined,
): TypeWorkflowDefinition[] | undefined {
  if (!Array.isArray(workflows) || workflows.length === 0) {
    return undefined;
  }
  // Keep the raw (trimmed) type name so it round-trips verbatim; comparison is
  // case-insensitive downstream (resolveTypeWorkflows lower-cases). from/to
  // status tokens use the same normalization rules as runtime statuses.
  //
  // An EXPLICIT empty `allowed_transitions: []` is a deliberate DENY-ALL rule and
  // MUST survive normalization (it must NOT collapse to "no entry", which would
  // leave the type unrestricted). But a NON-empty array whose every pair is
  // malformed (e.g. a 3-element tuple typo) must be DROPPED like other malformed
  // schema-file content, NOT silently turned into a deny-all rule — otherwise a
  // typo would start failing every update for that type under strict enforcement.
  const byTypeKey = new Map<string, TypeWorkflowAccumulatorRecord>();
  for (const entry of workflows) {
    const normalized = normalizedTypeWorkflowEntry(entry);
    if (normalized === null) {
      continue;
    }
    const record = byTypeKey.get(normalized.typeKey) ?? normalized.record;
    record.denyAll ||= normalized.record.denyAll;
    for (const pair of normalized.record.pairs) {
      appendTypeWorkflowPair(record, pair);
    }
    byTypeKey.set(normalized.typeKey, record);
  }
  const normalized: TypeWorkflowDefinition[] = [];
  for (const record of byTypeKey.values()) {
    // Keep when there is at least one valid transition OR an explicit deny-all was
    // declared; drop nonempty-but-all-malformed entries (treated as typos).
    if (record.pairs.length > 0 || record.denyAll) {
      normalized.push({ type: record.type, allowed_transitions: record.pairs });
    }
  }
  normalized.sort((left, right) => left.type.localeCompare(right.type));
  return normalized.length > 0 ? normalized : undefined;
}

/** Why the field registry drops a whole stored definition (pm-x9r2h3). */
export type RuntimeFieldDefinitionDropReason =
  | "not_an_object"
  | "key_empty"
  | "metadata_key_empty"
  | "metadata_key_pm_owned"
  | "metadata_key_type_mismatch"
  | "cli_flag_empty"
  | "value_schema_invalid";

/**
 * Names the item file uses itself: it keeps the item's text as `body`, so a field of that name would be lost, and a
 * read takes `front_matter` for the item as an older layout wrapped it (pm-9vo99j).
 */
export const ITEM_FILE_KEYS: readonly string[] = ["body", "front_matter"];

/**
 * Item metadata only pm writes: the item's identity, its own clocks, its format marker, the claim principal, the
 * recorded test runs and the deferral ledger. Every write and normalize pass coerces a field's metadata key to the
 * field's type, so a definition storing one of these would replace or reshape what pm computed (a string list over
 * `deferred_fields` turns each deferral into text; a string over `pm_format_version` loses the numeric marker). The
 * registry drops a definition stored as one of these, explicitly or by the field key it falls back to, and
 * `pm validate --check-metadata` names it (pm-oz8dx7). The names of the item file are dropped the same way.
 */
export const PM_OWNED_METADATA_KEYS: ReadonlySet<string> = new Set([
  "id",
  "created_at",
  "updated_at",
  "closed_at",
  "pm_format_version",
  "claim_principal",
  "test_runs",
  "deferred_fields",
  ...ITEM_FILE_KEYS,
]);

/** Core keys that keep a value of another type than their own, so a project may store a list under `acceptance_criteria`. */
type FlexibleCoreKey = "author" | "estimated_minutes" | "acceptance_criteria" | "order" | "risk" | "close_reason" | "duplicate_of";

/** Every other core key a project may store a field under, read off the item type, so that a new one cannot be missed. */
type TypedCoreKey = Exclude<keyof {
  [Key in keyof ItemMetadata as string extends Key ? never : Key]: true;
}, FlexibleCoreKey | "id" | "created_at" | "updated_at" | "closed_at" | "pm_format_version" | "claim_principal" | "test_runs" | "deferred_fields">;

const TEXT: readonly RuntimeFieldType[] = ["string"];
const ROWS: readonly RuntimeFieldType[] = ["array"];

/**
 * The field types that can hold the value of a core metadata key. A value of any other type never survives there: it
 * crashes the command, is dropped without a word, or leaves an item no read accepts, and some types make every stored
 * item unreadable. The registry drops such a definition and `pm validate --check-metadata` names it (pm-d3eruu).
 */
export const CORE_KEY_FIELD_TYPES: Readonly<Record<TypedCoreKey, readonly RuntimeFieldType[]>> = {
  priority: ["number"], confidence: ["string", "number"], regression: ["boolean"], tags: ["string_array", "array"], type_options: ["object"],
  reminders: ROWS, events: ROWS, dependencies: ROWS, comments: ROWS, notes: ROWS, learnings: ROWS, files: ROWS, tests: ROWS, docs: ROWS,
  plan_steps: ROWS, plan_decisions: ROWS, plan_discoveries: ROWS, plan_validation: ROWS,
  title: TEXT, description: TEXT, type: TEXT, status: TEXT, deadline: TEXT, completed_at: TEXT, design: TEXT, external_ref: TEXT,
  severity: TEXT, source_type: TEXT, source_owner: TEXT, assignee: TEXT, parent: TEXT, reviewer: TEXT, reporter: TEXT, sprint: TEXT,
  release: TEXT, definition_of_ready: TEXT, goal: TEXT, objective: TEXT, value: TEXT, impact: TEXT, outcome: TEXT, why_now: TEXT,
  blocked_by: TEXT, blocked_reason: TEXT, unblock_note: TEXT, environment: TEXT, repro_steps: TEXT, resolution: TEXT,
  expected_result: TEXT, actual_result: TEXT, affected_version: TEXT, fixed_version: TEXT, component: TEXT, customer_impact: TEXT,
  plan_mode: TEXT, plan_scope: TEXT, plan_harness: TEXT, plan_resume_context: TEXT,
};

/** The core key a definition would store values of another shape under, with the types that fit it. */
export function resolveFieldTypeMismatch(definition: RuntimeFieldDefinition): { metadata_key: string; types: readonly RuntimeFieldType[] } | undefined {
  const metadataKey = resolveRuntimeFieldMetadataKey(definition, normalizeStatusToken(definition.key));
  const types = new Map<string, readonly RuntimeFieldType[]>(Object.entries(CORE_KEY_FIELD_TYPES)).get(metadataKey);
  const type = resolveRuntimeFieldType(definition);
  // A repeatable text, number or boolean stores a list of them, as string_array does.
  const stored = definition.repeatable === true && ["string", "number", "boolean"].includes(type) ? `${type}_array` : type;
  return types === undefined || types.includes(stored as RuntimeFieldType) ? undefined : { metadata_key: metadataKey, types };
}

/**
 * What the field registry discards from one stored definition (pm-x9r2h3):
 * the whole definition, or members it ignores or replaces while keeping it.
 */
export interface RuntimeFieldDefinitionLoss {
  /** Set when the registry drops the whole definition. */
  dropped?: RuntimeFieldDefinitionDropReason;
  /** One line per member the registry ignores or replaces, such as a blank alias. */
  ignored: string[];
}

/** A stored value as diagnostic text; never throws, so describing a value cannot change whether a definition resolves. */
function describeStoredValue(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    try {
      return String(value);
    } catch {
      return "a value that cannot be shown";
    }
  }
}

/** One line per entry of a stored list the registry skips; a member that is not a list is skipped whole. */
function describeIgnoredListEntries(member: string, value: unknown, keeps: (entry: string) => boolean, what: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return [`${member}: is not a list`];
  return value
    .filter((entry: unknown) => typeof entry !== "string" || !keeps(entry.trim()))
    .map((entry: unknown) => `${member}: ${describeStoredValue(entry)} is not ${what}`);
}

/** Boolean members a stored definition may set. */
const FIELD_BOOLEAN_MEMBERS = ["repeatable", "required", "required_on_create", "allow_unset"] as const;

/** One line per boolean member that is not a boolean, with the value the resolved definition carries instead. */
function describeIgnoredBooleanMembers(definition: RuntimeFieldDefinition, resolved: RuntimeFieldDefinitionResolved): string[] {
  return FIELD_BOOLEAN_MEMBERS.flatMap((member) => {
    const value: unknown = definition[member];
    return value === undefined || typeof value === "boolean" ? [] : [`${member}: ${describeStoredValue(value)} is not a boolean, so it reads as ${String(resolved[member])}`];
  });
}

/** The value schema keywords the registry reads; any other keyword is dropped without enforcement. */
const VALUE_SCHEMA_KEYWORDS: ReadonlySet<string> = new Set([
  "type", "const", "enum", "min_length", "min_items", "format", "properties", "required", "additional_properties", "items", "one_of",
]);

/** One line per value schema keyword the registry drops, with its path, nested schemas included. */
function describeIgnoredValueSchemaKeywords(schema: unknown, at: string): string[] {
  if (!isPlainObject(schema)) return [];
  const record = schema as Record<string, unknown>;
  return [
    ...Object.keys(record).filter((keyword) => !VALUE_SCHEMA_KEYWORDS.has(keyword)).map((keyword) => `${at}.${keyword}: is not a value schema keyword, so it is not enforced`),
    ...(isPlainObject(record.properties) ? Object.entries(record.properties as Record<string, unknown>).flatMap(([name, entry]) => describeIgnoredValueSchemaKeywords(entry, `${at}.properties.${name}`)) : []),
    ...describeIgnoredValueSchemaKeywords(record.items, `${at}.items`),
    ...(Array.isArray(record.one_of) ? record.one_of.flatMap((entry: unknown, index: number) => describeIgnoredValueSchemaKeywords(entry, `${at}.one_of[${index}]`)) : []),
  ];
}

function isPlainRecord(value: unknown): value is RuntimeFieldDefinition {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Guard a schema file list against entries its normalizer cannot read (pm-x9r2h3): one null or scalar entry
 * would otherwise fail the whole settings read, and every setting would fall back to its default. With
 * `keepPositions` an unusable entry becomes an empty object, which the normalizer drops in place, because a
 * status's position is its implicit order; otherwise it is removed.
 */
function guardSchemaFileEntries<T>(
  entries: T[] | undefined,
  usable: (entry: unknown) => boolean,
  options: { warningKey: string; warnings: string[]; keepPositions: boolean },
): T[] | undefined {
  if (entries === undefined) return undefined;
  const unusable = entries.filter((entry) => !usable(entry)).length;
  if (unusable === 0) return entries;
  options.warnings.push(`${options.warningKey}:${unusable}`);
  return options.keepPositions
    ? entries.map((entry) => (usable(entry) ? entry : ({} as T)))
    : entries.filter((entry) => usable(entry));
}

/**
 * Type entries of a schema file read as the registry reads them (pm-x17o8l): an entry that is not an object
 * or has no name is dropped and counted, and a wrong-typed member is ignored, so one bad entry never fails
 * the settings read. An unknown execution role fails closed for that type.
 */
function readSchemaFileTypeDefinitions(entries: unknown[] | undefined, warnings: string[]): ItemTypeDefinition[] | undefined {
  if (entries === undefined) return undefined;
  const definitions = entries.flatMap((entry) => inspectItemTypeDefinition(entry, "schema_file").definition ?? []);
  if (definitions.length < entries.length) warnings.push(`runtime_schema_types_entry_invalid:${entries.length - definitions.length}`);
  return definitions;
}

function resolveRuntimeFieldType(definition: RuntimeFieldDefinition): RuntimeFieldType {
  const candidate = typeof definition.type === "string" ? definition.type.trim().toLowerCase() : "string";
  return RUNTIME_FIELD_TYPE_SET.has(candidate) ? (candidate as RuntimeFieldType) : "string";
}

function resolveRuntimeFieldCommands(definition: RuntimeFieldDefinition): RuntimeFieldCommand[] {
  const normalized = normalizeStringList(definition.commands).filter(
    (value): value is RuntimeFieldCommand => RUNTIME_FIELD_COMMAND_SET.has(value),
  );
  return normalized.length > 0 ? normalized : [...DEFAULT_RUNTIME_FIELD_COMMANDS];
}

/** The explicit metadata key a definition stores, by the member it is stored under; a null member yields to the next, as `??` reads them. */
function explicitFieldMetadataKey(definition: RuntimeFieldDefinition): { member: string; value: unknown } | undefined {
  if (definition.metadata_key != null) return { member: "metadata_key", value: definition.metadata_key };
  return definition.front_matter_key == null ? undefined : { member: "front_matter_key", value: definition.front_matter_key };
}

/**
 * Item keys a metadata-key fallback must never land on: every built-in field and every canonical item metadata
 * key, `severity` included, although a field may redefine `severity` on purpose by naming it.
 */
const FALLBACK_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([...BUILTIN_FIELD_KEYS, ...ITEM_METADATA_KEY_ORDER]);

/**
 * Whether an explicit metadata key that names nothing would fall back onto built-in item metadata: the fallback
 * to the field key must never let a hand-written `key: "id"` or `key: "severity"` field write into the item's own
 * metadata (Codex review).
 */
function metadataFallbackHitsBuiltinKey(definition: RuntimeFieldDefinition, key: string): boolean {
  const explicit = explicitFieldMetadataKey(definition);
  return explicit !== undefined && normalizeStatusToken(explicit.value).length === 0 && FALLBACK_FORBIDDEN_KEYS.has(key);
}

/** The item key a field's values are stored under; an explicit key that normalizes to nothing falls back to the field key (pm-x9r2h3). */
function resolveRuntimeFieldMetadataKey(definition: RuntimeFieldDefinition, key: string): string {
  const normalized = normalizeStatusToken(explicitFieldMetadataKey(definition)?.value);
  return normalized.length > 0 ? normalized : key;
}

/** Whether a stored definition keeps its values under a name the item file uses itself, however the name is spelled. */
export function isStoredUnderItemFileKey(definition: RuntimeFieldDefinition): boolean {
  return isPlainRecord(definition) && ITEM_FILE_KEYS.includes(resolveRuntimeFieldMetadataKey(definition, normalizeStatusToken(definition.key)));
}

/** One line per member of a kept definition that the registry ignores or replaces. */
function describeIgnoredFieldMembers(definition: RuntimeFieldDefinition, resolved: RuntimeFieldDefinitionResolved): string[] {
  const typeKept = typeof definition.type === "string" && definition.type.trim().toLowerCase() === resolved.type;
  const metadataKey = explicitFieldMetadataKey(definition);
  return [
    ...(metadataKey === undefined || normalizeStatusToken(metadataKey.value).length > 0 ? [] : [`${metadataKey.member}: ${describeStoredValue(metadataKey.value)} names no item key, so values are stored under the field key`]),
    ...describeIgnoredListEntries("cli_aliases", definition.cli_aliases, (entry) => normalizeCliToken(entry).length > 0, "a flag spelling"),
    ...(definition.type === undefined || typeKept ? [] : [`type: ${describeStoredValue(definition.type)} is not a field type, so the field reads as string`]),
    ...describeIgnoredListEntries("commands", definition.commands, (entry) => RUNTIME_FIELD_COMMAND_SET.has(entry), "a field command"),
    ...describeIgnoredListEntries("required_types", definition.required_types, (entry) => entry.length > 0, "a type name"),
    ...(definition.description === undefined || typeof definition.description === "string" ? [] : ["description: is not a string"]),
    ...describeIgnoredBooleanMembers(definition, resolved),
    ...describeIgnoredValueSchemaKeywords(definition.value_schema, "value_schema"),
  ];
}

/**
 * Resolve one stored definition and record what the registry discards from
 * it. The registry and `pm validate` both read this one function, so a
 * diagnostic can never disagree with what the registry keeps.
 */
export function inspectRuntimeFieldDefinition(definition: unknown): {
  resolved: RuntimeFieldDefinitionResolved | null;
  loss: RuntimeFieldDefinitionLoss;
} {
  const drop = (dropped: RuntimeFieldDefinitionDropReason) => ({ resolved: null, loss: { dropped, ignored: [] } });
  // One null or scalar entry in schema/fields.json must not fail the whole settings read.
  if (!isPlainRecord(definition)) {
    return drop("not_an_object");
  }
  const key = normalizeStatusToken(definition.key ?? "");
  if (!key) {
    return drop("key_empty");
  }
  if (metadataFallbackHitsBuiltinKey(definition, key)) {
    return drop("metadata_key_empty");
  }
  // The key the field's values are stored under, explicit or the field key it falls back to.
  const metadataKey = resolveRuntimeFieldMetadataKey(definition, key);
  const isItemFileKey = ITEM_FILE_KEYS.includes(metadataKey);
  if (PM_OWNED_METADATA_KEYS.has(metadataKey) && !isItemFileKey) {
    return drop("metadata_key_pm_owned");
  }
  const cliFlag = normalizeCliToken(
    definition.cli_flag ?? keyToDefaultCliFlag(key),
  );
  if (!cliFlag) {
    return drop("cli_flag_empty");
  }
  const valueSchema =
    definition.value_schema === undefined
      ? undefined
      : normalizeRuntimeFieldValueSchema(definition.value_schema);
  if (definition.value_schema !== undefined && valueSchema === undefined) {
    return drop("value_schema_invalid");
  }
  // Judged last, so that these reasons mean a definition that would otherwise be registered.
  if (isItemFileKey) {
    return drop("metadata_key_pm_owned");
  }
  if (resolveFieldTypeMismatch(definition) !== undefined) {
    return drop("metadata_key_type_mismatch");
  }
  const type = resolveRuntimeFieldType(definition);
  const resolved: RuntimeFieldDefinitionResolved = {
    key,
    metadata_key: metadataKey,
    cli_flag: cliFlag,
    cli_aliases: normalizeStringList(definition.cli_aliases)
      .map((value) => normalizeCliToken(value))
      .filter((value) => value.length > 0 && value !== cliFlag),
    description: toNonEmptyStringOrUndefined(definition.description),
    type,
    commands: resolveRuntimeFieldCommands(definition),
    repeatable: [
      definition.repeatable === true,
      type === "string_array",
    ].includes(true),
    required: definition.required === true,
    required_on_create: definition.required_on_create === true,
    required_types: normalizeStringList(definition.required_types),
    allow_unset: definition.allow_unset !== false,
    value_schema: valueSchema,
  };
  return { resolved, loss: { ignored: describeIgnoredFieldMembers(definition, resolved) } };
}

function normalizeRuntimeFieldDefinition(
  definition: unknown,
): RuntimeFieldDefinitionResolved | null {
  return inspectRuntimeFieldDefinition(definition).resolved;
}

function normalizeRuntimeStatusDefinitions(
  statusesSource: ReadonlyArray<RuntimeStatusDefinition>,
): RuntimeStatusDefinitionResolved[] {
  const dedupedById = new Map<string, RuntimeStatusDefinitionResolved>();
  for (const [index, definition] of statusesSource.entries()) {
    const normalized = normalizeRuntimeStatusDefinition(definition, index);
    if (normalized) {
      dedupedById.set(normalized.id, normalized);
    }
  }
  const values = sortRuntimeStatusDefinitions([...dedupedById.values()]);
  if (values.length > 0) {
    return values;
  }
  return sortRuntimeStatusDefinitions(
    DEFAULT_RUNTIME_STATUS_DEFINITIONS.map((definition, index) =>
      normalizeRuntimeStatusDefinition(definition, index),
    ).filter(
      (definition): definition is RuntimeStatusDefinitionResolved =>
        definition !== null,
    ),
  );
}

function sortRuntimeStatusDefinitions(
  definitions: RuntimeStatusDefinitionResolved[],
): RuntimeStatusDefinitionResolved[] {
  return definitions.sort((left, right) =>
    left.order === right.order
      ? left.id.localeCompare(right.id)
      : left.order - right.order,
  );
}

function normalizeRuntimeFieldDefinitions(
  fieldsSource: ReadonlyArray<RuntimeFieldDefinition> | undefined,
): RuntimeFieldDefinitionResolved[] {
  const dedupedByKey = new Map<string, RuntimeFieldDefinitionResolved>();
  for (const definition of fieldsSource ?? []) {
    const { resolved, loss } = inspectRuntimeFieldDefinition(definition);
    const key = normalizeStatusToken(definition?.key ?? "");
    // A field stored under a name of the item file was registered up to 2026.12.26.
    const isReserved = loss.dropped === "metadata_key_pm_owned" && isStoredUnderItemFileKey(definition);
    if (resolved) {
      dedupedByKey.set(resolved.key, resolved);
    } else if (isReserved || loss.dropped === "metadata_key_type_mismatch") {
      // It still replaces an earlier definition of its key, whose requirements would otherwise come back.
      dedupedByKey.delete(key);
    }
  }
  return [...dedupedByKey.values()].sort((left, right) =>
    left.key.localeCompare(right.key),
  );
}

function serializeRuntimeStatusDefinition(
  definition: RuntimeStatusDefinitionResolved,
): RuntimeStatusDefinition {
  return {
    id: definition.id,
    aliases:
      definition.aliases.length > 0 ? [...definition.aliases] : undefined,
    roles: definition.roles.length > 0 ? [...definition.roles] : undefined,
    description: definition.description,
    order: definition.order,
  };
}

function serializeRuntimeFieldDefinition(
  definition: RuntimeFieldDefinitionResolved,
): RuntimeFieldDefinition {
  return {
    key: definition.key,
    metadata_key:
      definition.metadata_key !== definition.key
        ? definition.metadata_key
        : undefined,
    cli_flag:
      definition.cli_flag !== keyToDefaultCliFlag(definition.key)
        ? definition.cli_flag
        : undefined,
    cli_aliases:
      definition.cli_aliases.length > 0
        ? [...definition.cli_aliases]
        : undefined,
    description: definition.description,
    type: definition.type,
    commands: [...definition.commands],
    repeatable: definition.repeatable === true ? true : undefined,
    required: definition.required === true ? true : undefined,
    required_on_create:
      definition.required_on_create === true ? true : undefined,
    required_types:
      definition.required_types.length > 0
        ? [...definition.required_types]
        : undefined,
    allow_unset: definition.allow_unset === false ? false : undefined,
    value_schema: definition.value_schema,
  };
}

function normalizeUnknownFieldPolicy(
  policy: RuntimeSchemaSettings["unknown_field_policy"] | undefined,
): RuntimeSchemaSettings["unknown_field_policy"] {
  const candidate =
    typeof policy === "string" ? policy.trim().toLowerCase() : "allow";
  return RUNTIME_UNKNOWN_FIELD_POLICY_SET.has(candidate)
    ? (candidate as RuntimeSchemaSettings["unknown_field_policy"])
    : "allow";
}

/** Implements normalize runtime schema settings for the public runtime surface of this module. */
export function normalizeRuntimeSchemaSettings(
  schema: Partial<RuntimeSchemaSettings> | undefined,
): RuntimeSchemaSettings {
  const files = {
    ...DEFAULT_RUNTIME_SCHEMA_FILE_PATHS,
    ...schema?.files,
  };
  const statusesSource =
    schema?.statuses && schema.statuses.length > 0
      ? schema.statuses
      : DEFAULT_RUNTIME_STATUS_DEFINITIONS;
  const normalizedStatuses = normalizeRuntimeStatusDefinitions(statusesSource);
  const normalizedFields = normalizeRuntimeFieldDefinitions(schema?.fields);
  return {
    version:
      typeof schema?.version === "number" && Number.isFinite(schema.version)
        ? Math.floor(schema.version)
        : 1,
    files,
    statuses: normalizedStatuses.map(serializeRuntimeStatusDefinition),
    fields: normalizedFields.map(serializeRuntimeFieldDefinition),
    workflow: {
      ...DEFAULT_RUNTIME_WORKFLOW,
      ...normalizeRuntimeWorkflow(schema?.workflow),
    },
    type_workflows: normalizeTypeWorkflowDefinitions(schema?.type_workflows),
    unknown_field_policy: normalizeUnknownFieldPolicy(
      schema?.unknown_field_policy,
    ),
  };
}

function parseOptionalJson(
  raw: string,
  warningKey: string,
  warnings: string[],
): unknown | undefined {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    warnings.push(warningKey);
    return undefined;
  }
}

/** The definitions list of a parsed types file, in any of its accepted shapes; undefined for any other shape. */
export function readTypeDefinitionsFromSchemaFile(
  parsed: unknown,
): unknown[] | undefined {
  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  if (Array.isArray(record.definitions)) {
    return record.definitions;
  }
  if (typeof record.item_types === "object" && record.item_types !== null) {
    const itemTypesRecord = record.item_types as Record<string, unknown>;
    if (Array.isArray(itemTypesRecord.definitions)) {
      return itemTypesRecord.definitions;
    }
  }
  return undefined;
}

/** The definitions list of a parsed statuses file, in any of its accepted shapes; undefined for any other shape. */
export function readStatusesFromSchemaFile(
  parsed: unknown,
): RuntimeStatusDefinition[] | undefined {
  if (Array.isArray(parsed)) {
    return parsed as RuntimeStatusDefinition[];
  }
  if (typeof parsed !== "object" || parsed === null) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  if (Array.isArray(record.statuses)) {
    return record.statuses as RuntimeStatusDefinition[];
  }
  if (Array.isArray(record.definitions)) {
    return record.definitions as RuntimeStatusDefinition[];
  }
  return undefined;
}

/** The definitions list of a parsed fields file, in any of its accepted shapes; undefined for any other shape. */
export function readFieldsFromSchemaFile(
  parsed: unknown,
): RuntimeFieldDefinition[] | undefined {
  if (Array.isArray(parsed)) {
    return parsed as RuntimeFieldDefinition[];
  }
  if (typeof parsed !== "object" || parsed === null) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  if (Array.isArray(record.fields)) {
    return record.fields as RuntimeFieldDefinition[];
  }
  if (Array.isArray(record.definitions)) {
    return record.definitions as RuntimeFieldDefinition[];
  }
  return undefined;
}

/** Read the lifecycle workflow of a schema file; undefined when it holds none in a known shape. */
export function readWorkflowFromSchemaFile(
  parsed: unknown,
): RuntimeWorkflowDefinition | undefined {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.workflow === "object" &&
    record.workflow !== null &&
    !Array.isArray(record.workflow)
  ) {
    return record.workflow as RuntimeWorkflowDefinition;
  }
  if (
    typeof record.workflows === "object" &&
    record.workflows !== null &&
    !Array.isArray(record.workflows)
  ) {
    return record.workflows as RuntimeWorkflowDefinition;
  }
  return record as RuntimeWorkflowDefinition;
}

function readTypeWorkflowsFromSchemaFile(
  parsed: unknown,
): TypeWorkflowDefinition[] | undefined {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  if (Array.isArray(record.type_workflows)) {
    return record.type_workflows as TypeWorkflowDefinition[];
  }
  return undefined;
}

/** Implements file path for schema section for the public runtime surface of this module. */
export function filePathForSchemaSection(
  pmRoot: string,
  configuredPath: string | undefined,
  fallbackPath: string,
): string {
  const normalized = configuredPath?.trim() || fallbackPath;
  if (path.isAbsolute(normalized)) {
    return normalized;
  }
  return path.join(pmRoot, normalized);
}

/** Resolves the active tracker's `schema/types.json` path so user-facing hints (e.g. the invalid-type error) point at the real `--pm-path` location instead of the hardcoded `.agents/pm` default. Mirrors how `pm schema add/remove-type` report their target path. */
export function resolveItemTypesFilePath(
  pmRoot: string,
  schema: RuntimeSchemaSettings,
): string {
  return filePathForSchemaSection(
    pmRoot,
    schema.files.types,
    DEFAULT_RUNTIME_SCHEMA_FILE_PATHS.types,
  );
}

/** Publish missing schema seeds without overwriting definitions created by a concurrent reader or schema mutation. */
export async function ensureRuntimeSchemaFileScaffold(
  pmRoot: string,
  schema: RuntimeSchemaSettings,
): Promise<RuntimeSchemaFileBootstrapResult> {
  const normalizedSchema = normalizeRuntimeSchemaSettings(schema);
  const specs: Array<{ path: string; seed: unknown }> = [
    {
      path: filePathForSchemaSection(
        pmRoot,
        normalizedSchema.files.types,
        DEFAULT_RUNTIME_SCHEMA_FILE_PATHS.types,
      ),
      seed: { definitions: [] },
    },
    {
      path: filePathForSchemaSection(
        pmRoot,
        normalizedSchema.files.statuses,
        DEFAULT_RUNTIME_SCHEMA_FILE_PATHS.statuses,
      ),
      seed: { statuses: DEFAULT_RUNTIME_STATUS_DEFINITIONS },
    },
    {
      path: filePathForSchemaSection(
        pmRoot,
        normalizedSchema.files.fields,
        DEFAULT_RUNTIME_SCHEMA_FILE_PATHS.fields,
      ),
      seed: { fields: [] },
    },
    {
      path: filePathForSchemaSection(
        pmRoot,
        normalizedSchema.files.workflows,
        DEFAULT_RUNTIME_SCHEMA_FILE_PATHS.workflows,
      ),
      seed: { workflow: DEFAULT_RUNTIME_WORKFLOW },
    },
  ];
  const createdPaths: string[] = [];
  for (const spec of specs) {
    if (await pathExists(spec.path)) {
      continue;
    }
    if (await createFileAtomic(spec.path, `${JSON.stringify(spec.seed, null, 2)}\n`)) {
      createdPaths.push(spec.path);
    }
  }
  return {
    created_paths: createdPaths,
  };
}

/** Implements load runtime schema from optional files for the public runtime surface of this module. */
export async function loadRuntimeSchemaFromOptionalFiles(
  pmRoot: string,
  schema: RuntimeSchemaSettings,
): Promise<LoadedRuntimeSchemaSections> {
  const normalizedSchema = normalizeRuntimeSchemaSettings(schema);
  const warnings: string[] = [];
  const typeFilePath = filePathForSchemaSection(
    pmRoot,
    normalizedSchema.files.types,
    DEFAULT_RUNTIME_SCHEMA_FILE_PATHS.types,
  );
  const statusFilePath = filePathForSchemaSection(
    pmRoot,
    normalizedSchema.files.statuses,
    DEFAULT_RUNTIME_SCHEMA_FILE_PATHS.statuses,
  );
  const fieldsFilePath = filePathForSchemaSection(
    pmRoot,
    normalizedSchema.files.fields,
    DEFAULT_RUNTIME_SCHEMA_FILE_PATHS.fields,
  );
  const workflowsFilePath = filePathForSchemaSection(
    pmRoot,
    normalizedSchema.files.workflows,
    DEFAULT_RUNTIME_SCHEMA_FILE_PATHS.workflows,
  );

  let loadedTypeDefinitions: ItemTypeDefinition[] | undefined;
  let loadedStatuses: RuntimeStatusDefinition[] | undefined;
  let loadedFields: RuntimeFieldDefinition[] | undefined;
  let loadedWorkflow: RuntimeWorkflowDefinition | undefined;
  let loadedTypeWorkflows: TypeWorkflowDefinition[] | undefined;

  const readAndParse = async (
    targetPath: string,
    warningKey: string,
  ): Promise<unknown | undefined> => {
    // A schema path that names a directory or a named pipe fails the read, so hydration falls back instead of stalling.
    const raw = await readOptionalRegularFile(targetPath);
    if (raw === null) {
      return undefined;
    }
    return parseOptionalJson(raw, warningKey, warnings);
  };

  const parsedTypes = await readAndParse(
    typeFilePath,
    "runtime_schema_types_invalid_json",
  );
  if (parsedTypes !== undefined) {
    loadedTypeDefinitions = readSchemaFileTypeDefinitions(readTypeDefinitionsFromSchemaFile(parsedTypes), warnings);
    if (loadedTypeDefinitions === undefined) {
      warnings.push("runtime_schema_types_invalid_shape");
    }
  }

  const parsedStatuses = await readAndParse(
    statusFilePath,
    "runtime_schema_statuses_invalid_json",
  );
  if (parsedStatuses !== undefined) {
    loadedStatuses = guardSchemaFileEntries(readStatusesFromSchemaFile(parsedStatuses), isPlainRecord, { warningKey: "runtime_schema_statuses_entry_invalid", warnings, keepPositions: true });
    if (loadedStatuses === undefined) {
      warnings.push("runtime_schema_statuses_invalid_shape");
    }
  }

  const parsedFields = await readAndParse(
    fieldsFilePath,
    "runtime_schema_fields_invalid_json",
  );
  if (parsedFields !== undefined) {
    loadedFields = guardSchemaFileEntries(readFieldsFromSchemaFile(parsedFields), isPlainRecord, { warningKey: "runtime_schema_fields_entry_invalid", warnings, keepPositions: false });
    if (loadedFields === undefined) {
      warnings.push("runtime_schema_fields_invalid_shape");
    }
  }

  const parsedWorkflow = await readAndParse(
    workflowsFilePath,
    "runtime_schema_workflows_invalid_json",
  );
  if (parsedWorkflow !== undefined) {
    loadedWorkflow = readWorkflowFromSchemaFile(parsedWorkflow);
    if (loadedWorkflow === undefined) {
      warnings.push("runtime_schema_workflows_invalid_shape");
    }
    // type_workflows live alongside `workflow` in the same file; their absence
    // is not an error (the file may carry only the lifecycle workflow block).
    loadedTypeWorkflows = readTypeWorkflowsFromSchemaFile(parsedWorkflow);
  }

  const mergedSchema = normalizeRuntimeSchemaSettings({
    ...normalizedSchema,
    statuses: [...normalizedSchema.statuses, ...(loadedStatuses ?? [])],
    fields: [...normalizedSchema.fields, ...(loadedFields ?? [])],
    workflow: {
      ...normalizedSchema.workflow,
      ...loadedWorkflow,
    },
    type_workflows: [
      ...(normalizedSchema.type_workflows ?? []),
      ...(loadedTypeWorkflows ?? []),
    ],
  });

  return {
    schema: mergedSchema,
    type_definitions_from_file: loadedTypeDefinitions,
    warnings,
    created_paths: [],
  };
}

function preferredStatusForRole(
  definitions: RuntimeStatusDefinitionResolved[],
  role: RuntimeStatusRole,
  fallbackValues: string[],
  /** The statuses a role may select: a definition another status takes over keeps none of its roles. */
  roleCandidates: RuntimeStatusDefinitionResolved[],
): string | undefined {
  const withRole = roleCandidates.find((definition) => definition.roles.includes(role));
  return withRole?.id ?? fallbackValues.find((value) => definitions.some((definition) => definition.id === normalizeStatusId(value))) ?? definitions[0]?.id;
}

interface RuntimeStatusIndexes {
  aliasToId: Map<string, string>;
  byId: Map<string, RuntimeStatusDefinitionResolved>;
}

/**
 * Follow a status id through the index until it names itself. Every id is a key of the index, and a later declaration
 * takes every name it shares with an earlier one, so the chain ends at such an id; the visited set only bounds it.
 */
export { BUILTIN_STATUS_SPELLINGS };

function finalStatusId(id: string, aliasToId: ReadonlyMap<string, string>): string {
  const visited = new Set<string>();
  let current = id;
  while (!visited.has(current)) {
    visited.add(current);
    current = aliasToId.get(current)!;
  }
  return current;
}

/** Build normalized identifier and alias indexes for runtime status lookup. */
function buildRuntimeStatusIndexes(
  definitions: RuntimeStatusDefinitionResolved[],
): RuntimeStatusIndexes {
  // Each spelling names the status that declares it last, as an id or an alias, so a project status can take over a
  // seeded status's name (`building` with alias `in_progress`). Workflow roles resolve through this same index as
  // status inputs do, so a role and an input written alike always name one status (pm-bivcrl).
  const aliasToId = new Map<string, string>();
  const byId = new Map<string, RuntimeStatusDefinitionResolved>();
  for (const definition of definitions) {
    byId.set(definition.id, definition);
    aliasToId.set(definition.id, definition.id);
    aliasToId.set(definition.id.replaceAll("_", "-"), definition.id);
    aliasToId.set(definition.id.replaceAll("_", " "), definition.id);
    for (const alias of definition.aliases) {
      aliasToId.set(alias, definition.id);
      aliasToId.set(alias.replaceAll("_", "-"), definition.id);
      aliasToId.set(alias.replaceAll("_", " "), definition.id);
    }
  }
  // A status whose own id another status takes over forwards to that status, so each spelling names the status a
  // resolution finally reaches, and resolving a resolved id again never moves it: every reader, however many times it
  // resolves (a role, the request, the stored document), judges the status the write persists.
  for (const [spelling, id] of aliasToId) aliasToId.set(spelling, finalStatusId(id, aliasToId));
  return { aliasToId, byId };
}

interface RuntimeStatusRoleSets {
  activeStatuses: Set<string>;
  blockedStatuses: Set<string>;
  draftStatuses: Set<string>;
  terminalCanceledStatuses: Set<string>;
  terminalDoneStatuses: Set<string>;
  terminalStatuses: Set<string>;
}

/** Classify runtime statuses into lifecycle role sets used by all consumers. */
function buildRuntimeStatusRoleSets(
  definitions: RuntimeStatusDefinitionResolved[],
): RuntimeStatusRoleSets {
  const result: RuntimeStatusRoleSets = {
    activeStatuses: new Set<string>(),
    blockedStatuses: new Set<string>(),
    draftStatuses: new Set<string>(),
    terminalCanceledStatuses: new Set<string>(),
    terminalDoneStatuses: new Set<string>(),
    terminalStatuses: new Set<string>(),
  };
  for (const definition of definitions) {
    const roles = new Set(definition.roles);
    if (
      roles.has("terminal") ||
      roles.has("terminal_done") ||
      roles.has("terminal_canceled")
    ) {
      result.terminalStatuses.add(definition.id);
    }
    if (roles.has("terminal_done"))
      result.terminalDoneStatuses.add(definition.id);
    if (roles.has("terminal_canceled")) {
      result.terminalCanceledStatuses.add(definition.id);
    }
    if (roles.has("active")) result.activeStatuses.add(definition.id);
    if (roles.has("blocked")) result.blockedStatuses.add(definition.id);
    if (roles.has("draft")) result.draftStatuses.add(definition.id);
  }
  return result;
}

/** Implements resolve runtime status registry for the public runtime surface of this module. */
export function resolveRuntimeStatusRegistry(
  schema: RuntimeSchemaSettings,
): RuntimeStatusRegistry {
  const normalizedSchema = normalizeRuntimeSchemaSettings(schema);
  const definitions = normalizedSchema.statuses
    .map((definition, index) =>
      normalizeRuntimeStatusDefinition(definition, index),
    )
    .filter(
      (definition): definition is RuntimeStatusDefinitionResolved =>
        definition !== null,
    );
  const { aliasToId, byId } = buildRuntimeStatusIndexes(definitions);
  // Every status id the registry hands out is the one a write persists, so a role, a role set member and a resolved
  // input always compare alike (pm-bivcrl).
  // A definition another status takes over is no status of its own: its id is a spelling of the status that took it
  // over, whose roles do not follow it. The role sets therefore classify each status a write can persist by its own
  // definition, so an active status that took over `closed` stays active (pm-bivcrl).
  const ownStatuses = definitions.filter((definition) => aliasToId.get(definition.id) === definition.id);
  const roleSets = buildRuntimeStatusRoleSets(ownStatuses);
  // A role filled from a status's role selects among the statuses a write can persist, by their own roles (pm-bivcrl).
  const preferred = (role: RuntimeStatusRole, fallbackValues: string[]): string | undefined =>
    preferredStatusForRole(definitions, role, fallbackValues, ownStatuses);
  const workflow = normalizedSchema.workflow;
  // A workflow role may name a status by an alias (`open_status: todo` for `queued`). Every writer stores
  // and compares the role's status, so the registry resolves it to the canonical id once, here; a name
  // no definition declares stays as written. A role it falls back to resolves the same way.
  // A role names the status a status input written the same way names. A Map holds no undefined key, so a role an
  // empty registry cannot fill stays undefined.
  const persistedStatus = (named: string | undefined): string | undefined => resolveStatusTokenId(aliasToId, named!) ?? named;
  const roleStatus = (value: unknown, fallback: () => string | undefined): string | undefined => persistedStatus(normalizeStatusId(value) ?? fallback());
  const openStatus = roleStatus(workflow.open_status, () =>
    preferred("default_open", [
      "open",
      "in_progress",
      STATUS_VALUES[0],
    ])) as string;
  // Work in progress is never finished work, so no path to this role reaches a terminal status, and every reader of the role
  // agrees with a start (pm-bivcrl): the status the workflow names, unless it is the open one; else the registered `in_progress`
  // id, or an active status the spelling resolves to; else the open status the workflow named, or the first active status;
  // and only then the open status.
  const startable = ownStatuses.filter((definition) => !roleSets.terminalStatuses.has(definition.id));
  const namedStatus = persistedStatus(normalizeStatusId(workflow.in_progress_status));
  const namedInProgress = namedStatus !== undefined && roleSets.terminalStatuses.has(namedStatus) ? undefined : namedStatus;
  const spelledId = persistedStatus("in_progress");
  const spelled = startable.find((definition) => definition.id === spelledId && (definition.id === "in_progress" || definition.roles.includes("active")));
  const distinctInProgress = namedInProgress === openStatus ? undefined : namedInProgress;
  const inProgressStatus = distinctInProgress ?? spelled?.id ?? namedInProgress ?? startable.find((definition) => definition.roles.includes("active"))?.id ?? openStatus;
  const blockedStatus = roleStatus(workflow.blocked_status, () =>
    preferred("blocked", ["blocked"]));
  const closeStatus = roleStatus(workflow.close_status, () =>
    preferred("default_close", [
      "closed",
      "done",
      "complete",
    ]));
  const canceledStatus = roleStatus(workflow.canceled_status, () =>
    preferred("default_cancel", [
      "canceled",
      "cancelled",
    ]));

  const registry: RuntimeStatusRegistry = {
    definitions,
    by_id: byId,
    alias_to_id: aliasToId,
    terminal_statuses: roleSets.terminalStatuses,
    terminal_done_statuses: roleSets.terminalDoneStatuses,
    terminal_canceled_statuses: roleSets.terminalCanceledStatuses,
    active_statuses: roleSets.activeStatuses,
    blocked_statuses: roleSets.blockedStatuses,
    draft_statuses: roleSets.draftStatuses,
    open_status: openStatus,
    in_progress_status: inProgressStatus,
    blocked_status: blockedStatus as string,
    close_status: closeStatus as string,
    canceled_status: canceledStatus as string,
  };
  if (namedInProgress !== undefined) recordWorkflowNamesInProgressStatus(registry);
  return registry;
}

/** Implements normalize status input with registry for the public runtime surface of this module. */
export function normalizeStatusInputWithRegistry(
  value: unknown,
  registry: RuntimeStatusRegistry,
): string | undefined {
  const normalized = normalizeStatusToken(value);
  if (!normalized) {
    return undefined;
  }
  return resolveStatusTokenId(registry.alias_to_id, normalized);
}

/** Implements resolve runtime field registry for the public runtime surface of this module. */
export function resolveRuntimeFieldRegistry(
  schema: RuntimeSchemaSettings,
): RuntimeFieldRegistry {
  const normalizedSchema = normalizeRuntimeSchemaSettings(schema);
  const dedupedByKey = new Map<string, RuntimeFieldDefinitionResolved>();
  const normalizedFields = normalizedSchema.fields
    .map((definition) => normalizeRuntimeFieldDefinition(definition))
    .filter(
      (definition): definition is RuntimeFieldDefinitionResolved =>
        definition !== null,
    );
  for (const normalized of normalizedFields) {
    dedupedByKey.set(normalized.key, normalized);
  }
  const definitions = [...dedupedByKey.values()].sort((left, right) =>
    left.key.localeCompare(right.key),
  );
  const byKey = new Map<string, RuntimeFieldDefinitionResolved>();
  const byCliToken = new Map<string, RuntimeFieldDefinitionResolved>();
  const commandToFields = new Map<
    RuntimeFieldCommand,
    RuntimeFieldDefinitionResolved[]
  >();
  for (const definition of definitions) {
    byKey.set(definition.key, definition);
    byCliToken.set(definition.cli_flag, definition);
    for (const alias of definition.cli_aliases) {
      byCliToken.set(alias, definition);
    }
    for (const command of definition.commands) {
      const existing = commandToFields.get(command) ?? [];
      existing.push(definition);
      commandToFields.set(command, existing);
    }
  }
  for (const [command, fieldDefinitions] of commandToFields.entries()) {
    fieldDefinitions.sort((left, right) => left.key.localeCompare(right.key));
    commandToFields.set(command, fieldDefinitions);
  }
  return {
    definitions,
    by_key: byKey,
    by_cli_token: byCliToken,
    command_to_fields: commandToFields,
  };
}

/** Implements runtime field option target for the public runtime surface of this module. */
export function runtimeFieldOptionTarget(
  field: RuntimeFieldDefinitionResolved,
): string {
  return toCamelCase(field.key);
}

/** Implements status is terminal for the public runtime surface of this module. */
export function statusIsTerminal(
  status: string,
  registry: RuntimeStatusRegistry,
): boolean {
  const normalized = normalizeStatusInputWithRegistry(status, registry);
  if (!normalized) {
    return false;
  }
  return registry.terminal_statuses.has(normalized);
}
