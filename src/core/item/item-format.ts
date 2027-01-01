/**
 * @module core/item/item-format
 *
 * Defines item parsing, formatting, and lifecycle helpers for Item Format.
 */
import { encode as encodeToon } from "@toon-format/toon";
import { isDeepStrictEqual } from "node:util";
import type {
  CalendarEvent,
  Comment,
  Dependency,
  ItemDocument,
  ItemMetadata,
  RuntimeSchemaSettings,
  ItemTestRunExecution,
  ItemTestRunSummary,
  LinkedDoc,
  LinkedFile,
  LinkedTest,
  LogNote,
  PlanDecision,
  PlanDiscovery,
  PlanStep,
  PlanStepDoc,
  PlanStepFile,
  PlanStepLink,
  PlanStepStatus,
  PlanValidationCheck,
  RecurrenceRule,
  Reminder,
} from "../../types/index.js";
import type { ItemFormat } from "../../types/index.js";
import {
  CONFIDENCE_TEXT_VALUES,
  ISSUE_SEVERITY_VALUES,
  PLAN_STEP_STATUS_VALUES,
  RECURRENCE_FREQUENCY_VALUES,
  RECURRENCE_WEEKDAY_VALUES,
  STATUS_VALUES,
  weekdayOrderIndex,
} from "../../types/index.js";
import { coerceRuntimeFieldValue } from "../schema/runtime-field-values.js";
import {
  ITEM_FILE_KEYS,
  resolveRuntimeFieldRegistry,
  resolveRuntimeStatusRegistry,
  type RuntimeFieldRegistry,
  type RuntimeStatusRegistry,
} from "../schema/runtime-schema.js";
import {
  BASELINE_ITEM_FORMAT_VERSION,
  CURRENT_ITEM_FORMAT_VERSION,
  effectiveItemFormatVersion,
  normalizeItemFormatVersion,
} from "./item-format-version.js";
import { normalizeStatusInput } from "./status.js";
import { describeInvalidDeferredFields, normalizeDeferredFields } from "./deferred-fields.js";
import { decodeToonItemContent } from "./toon-decode.js";
import { EXIT_CODE, ITEM_METADATA_KEY_ORDER } from "../shared/constants.js";
import { findFirstMergeConflictMarker } from "../shared/conflict-markers.js";
import { PmCliError, type PmCliErrorContext } from "../shared/errors.js";
import { orderObject } from "../shared/serialization.js";
import { compareTimestampStrings, isRfc3339DateTime, isTimestampLiteral } from "../shared/time.js";
import { coerceFiniteNumber } from "../shared/primitives.js";

const LINKED_TEST_PM_CONTEXT_MODE_VALUES = new Set([
  "schema",
  "tracker",
  "auto",
  "none",
]);
const LINKED_TEST_WORKSPACE_CONTEXT_MODE_VALUES = new Set([
  "source",
  "isolated",
  "snapshot",
]);
const LINKED_TEST_TRUST_REASON_VALUES = new Set([
  "legacy",
  "local_mutation",
  "local_source_ref",
  "acknowledged",
  "invalid_provenance",
  "foreign_source_ref",
]);
const ITEM_TEST_RUN_STATUS_VALUES = new Set([
  "passed",
  "failed",
  "stopped",
  "canceled",
]);
const PLAN_STEP_STATUS_SET = new Set<string>(PLAN_STEP_STATUS_VALUES);

function normalizePathValue(value: string): string {
  return value.replaceAll("\\", "/");
}

function firstNonZeroComparison(comparisons: readonly number[]): number {
  for (const comparison of comparisons) {
    if (comparison !== 0) {
      return comparison;
    }
  }
  return 0;
}

function deleteUndefinedFields(record: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) {
      delete record[key];
    }
  }
}

const REQUIRED_STRING_FIELDS = [
  "id",
  "title",
  "description",
  "created_at",
  "updated_at",
] as const;

const STATIC_ITEM_METADATA_FIELD_SET = new Set(ITEM_METADATA_KEY_ORDER);

interface RuntimeSchemaValidationContext {
  statusRegistry?: RuntimeStatusRegistry;
  fieldRegistry?: RuntimeFieldRegistry;
  unknownFieldPolicy: "allow" | "warn" | "reject";
  extensionFieldNames: ReadonlySet<string>;
  onWarning?: (warning: string) => void;
}

/** Documents the item document format options payload exchanged by command, SDK, and package integrations. */
export interface ItemDocumentFormatOptions {
  /** Value that configures or reports format for this contract. */
  format?: ItemFormat;
  /** Value that configures or reports schema for this contract. */
  schema?: RuntimeSchemaSettings;
  /** Value that configures or reports extension field names for this contract. */
  extensionFieldNames?: readonly string[];
  /** Value that configures or reports on warning for this contract. */
  onWarning?: (warning: string) => void;
  /** Refuse ahead-of-runtime markers before metadata validation; raw inspection defaults to preserving them. */
  requireSupportedFormat?: boolean;
}

/** Carries what a schema was resolved to through the options of a read, so that it is resolved once. */
const RESOLVED_ITEM_SCHEMA = Symbol("pm.resolved-item-schema");

/** What a schema was resolved to, with the options it came from: a spread that replaces one of them resolves again. */
interface ResolvedItemSchema {
  schema: RuntimeSchemaSettings;
  extensionFieldNames: readonly string[] | undefined;
  context: RuntimeSchemaValidationContext;
}

type ResolvedItemSchemaOptions = ItemDocumentFormatOptions & { [RESOLVED_ITEM_SCHEMA]?: ResolvedItemSchema };

/**
 * Resolve the schema of the options once, for a scan that reads many item files under it. Pass the result, or a spread
 * of it, to each {@link parseItemDocument}. Resolving the schema costs more than reading a small file, and the files
 * of one scan share it. The schema must not be edited while the scan runs (pm-gh1969).
 */
export function withResolvedItemSchema(options: ItemDocumentFormatOptions): ItemDocumentFormatOptions {
  const { schema, extensionFieldNames } = options;
  const context = resolveRuntimeSchemaValidationContext(options);
  return schema === undefined || context === undefined ? options : ({ ...options, [RESOLVED_ITEM_SCHEMA]: { schema, extensionFieldNames, context } } as ResolvedItemSchemaOptions);
}

function resolveRuntimeSchemaValidationContext(
  options: ItemDocumentFormatOptions | undefined,
): RuntimeSchemaValidationContext | undefined {
  if (!options?.schema) {
    return undefined;
  }
  const resolved = (options as ResolvedItemSchemaOptions)[RESOLVED_ITEM_SCHEMA];
  if (resolved?.schema === options.schema && resolved.extensionFieldNames === options.extensionFieldNames) return { ...resolved.context, onWarning: options.onWarning };
  return {
    statusRegistry: resolveRuntimeStatusRegistry(options.schema),
    fieldRegistry: resolveRuntimeFieldRegistry(options.schema),
    unknownFieldPolicy: options.schema.unknown_field_policy ?? "allow",
    extensionFieldNames: new Set(options.extensionFieldNames ?? []),
    onWarning: options.onWarning,
  };
}

function runtimeFieldRequiredForType(
  definition: RuntimeFieldRegistry["definitions"][number],
  typeName: string,
): boolean {
  if (!definition.required) {
    return false;
  }
  if (definition.required_types.length === 0) {
    return true;
  }
  return definition.required_types
    .map((value) => value.toLowerCase())
    .includes(typeName.trim().toLowerCase());
}

function itemMetadataErrorContext(message: string): PmCliErrorContext {
  const field = message.match(/^([a-z_][\w.]*)\s/u)?.[1];
  return {
    code: "item_document_invalid",
    reason: message.includes("required")
      ? "missing_required_field"
      : "schema_validation_error",
    ...(field ? { field } : {}),
    required:
      "Provide an item document whose metadata satisfies the active runtime schema.",
    why: message,
  };
}

function validationError(message: string): never {
  throw new PmCliError(`Invalid item metadata: ${message}`, EXIT_CODE.GENERIC_FAILURE, itemMetadataErrorContext(message));
}

function documentSyntaxError(format: ItemFormat, message: string): never {
  throw new PmCliError(message, EXIT_CODE.GENERIC_FAILURE, {
    code: "item_document_invalid",
    reason: "syntax_error",
    format,
    required: `Provide a syntactically valid ${format === "toon" ? "TOON" : "JSON Markdown"} item document.`,
    why: "The document could not be decoded far enough to validate item metadata.",
  });
}

/** Admit the storage marker before schema/body validation can misclassify a future document as recoverable corruption. */
/** Whether this runtime supports the format version an item is stored in. */
export function isSupportedItemFormat(metadata: Pick<ItemMetadata, "pm_format_version">): boolean {
  return effectiveItemFormatVersion(metadata) <= CURRENT_ITEM_FORMAT_VERSION;
}

function assertSupportedItemFormat(metadata: unknown, required: boolean | undefined): void {
  if (!required || typeof metadata !== "object" || metadata === null) return;
  if (isSupportedItemFormat(metadata)) return;
  const formatVersion = effectiveItemFormatVersion(metadata);
  throw new PmCliError(
    `Stored item uses format version ${formatVersion}; this runtime supports up to ${CURRENT_ITEM_FORMAT_VERSION}. Upgrade pm before reading or changing this item.`,
    EXIT_CODE.CONFLICT,
    {
      code: "item_format_version_unsupported",
      format_version: formatVersion,
      required: "Upgrade to a pm runtime supporting the stored item format.",
      nextSteps: ["Preserve the original item and history; do not lower pm_format_version to bypass compatibility checks."],
    },
  );
}

function buildKnownItemMetadataKeys(
  runtimeContext: RuntimeSchemaValidationContext,
): Set<string> {
  // The older layouts keep fields apart from the names the current file uses itself. A schema no longer declares a field
  // under one, but an item that holds one stays readable; the store refuses to write it.
  const knownKeys = new Set([...STATIC_ITEM_METADATA_FIELD_SET, ...ITEM_FILE_KEYS]);
  for (const definition of runtimeContext.fieldRegistry?.definitions ?? []) {
    knownKeys.add(definition.metadata_key);
  }
  for (const fieldName of runtimeContext.extensionFieldNames) {
    knownKeys.add(fieldName);
  }
  return knownKeys;
}

function assertItemMetadataCondition(
  condition: boolean,
  message: string,
): void {
  if (!condition) {
    validationError(message);
  }
}

function requireItemMetadataRecord(
  value: unknown,
  message: string,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    validationError(message);
  }
  return value as Record<string, unknown>;
}

function assertTimestampField(
  record: Record<string, unknown>,
  fieldName: "created_at" | "updated_at" | "deadline",
): void {
  const rawValue = record[fieldName];
  assertItemMetadataCondition(
    typeof rawValue === "string",
    `${fieldName} must be a string`,
  );
  const timestamp = rawValue as string;
  assertItemMetadataCondition(
    isTimestampLiteral(timestamp),
    `${fieldName} must be a valid ISO timestamp`,
  );
}

function assertPositiveIntegerField(
  record: Record<string, unknown>,
  fieldName: string,
  messagePrefix: string,
): void {
  const value = record[fieldName];
  if (value === undefined) {
    return;
  }
  assertItemMetadataCondition(
    typeof value === "number" && Number.isInteger(value) && value >= 1,
    `${messagePrefix} must be an integer >= 1`,
  );
}

function assertOptionalTimestampString(
  record: Record<string, unknown>,
  fieldName: string,
  messagePrefix: string,
): void {
  const value = record[fieldName];
  if (value === undefined) {
    return;
  }
  assertItemMetadataCondition(
    typeof value === "string",
    `${messagePrefix} must be a string`,
  );
  assertItemMetadataCondition(
    isTimestampLiteral(value as string),
    `${messagePrefix} must be a valid ISO timestamp`,
  );
}

function assertRecurrenceWeekdays(value: unknown): void {
  if (value === undefined) {
    return;
  }
  assertItemMetadataCondition(
    Array.isArray(value),
    "event.recurrence.by_weekday must be an array",
  );
  for (const weekday of value as unknown[]) {
    assertItemMetadataCondition(
      typeof weekday === "string",
      "event.recurrence.by_weekday entries must be strings",
    );
    const normalizedWeekday = (weekday as string).trim().toLowerCase();
    assertItemMetadataCondition(
      RECURRENCE_WEEKDAY_VALUES.includes(
        normalizedWeekday as (typeof RECURRENCE_WEEKDAY_VALUES)[number],
      ),
      `event.recurrence.by_weekday entries must be one of: ${RECURRENCE_WEEKDAY_VALUES.join(", ")}`,
    );
  }
}

function assertRecurrenceMonthDays(value: unknown): void {
  if (value === undefined) {
    return;
  }
  assertItemMetadataCondition(
    Array.isArray(value),
    "event.recurrence.by_month_day must be an array",
  );
  for (const day of value as unknown[]) {
    assertItemMetadataCondition(
      typeof day === "number" && Number.isInteger(day) && day >= 1 && day <= 31,
      "event.recurrence.by_month_day entries must be integers 1..31",
    );
  }
}

function assertRecurrenceExdates(value: unknown): void {
  if (value === undefined) {
    return;
  }
  assertItemMetadataCondition(
    Array.isArray(value),
    "event.recurrence.exdates must be an array",
  );
  for (const exdate of value as unknown[]) {
    assertItemMetadataCondition(
      typeof exdate === "string",
      "event.recurrence.exdates entries must be strings",
    );
    assertItemMetadataCondition(
      isTimestampLiteral(exdate as string),
      "event.recurrence.exdates entries must be valid ISO timestamps",
    );
  }
}

function assertValidRecurrenceRule(recurrence: unknown): void {
  const recurrenceRecord = requireItemMetadataRecord(
    recurrence,
    "event.recurrence must be an object",
  );
  assertItemMetadataCondition(
    typeof recurrenceRecord.freq === "string",
    "event.recurrence.freq must be a string",
  );
  const frequency = (recurrenceRecord.freq as string).trim().toLowerCase();
  assertItemMetadataCondition(
    RECURRENCE_FREQUENCY_VALUES.includes(
      frequency as (typeof RECURRENCE_FREQUENCY_VALUES)[number],
    ),
    `event.recurrence.freq must be one of: ${RECURRENCE_FREQUENCY_VALUES.join(", ")}`,
  );

  assertPositiveIntegerField(
    recurrenceRecord,
    "interval",
    "event.recurrence.interval",
  );
  assertPositiveIntegerField(
    recurrenceRecord,
    "count",
    "event.recurrence.count",
  );
  assertOptionalTimestampString(
    recurrenceRecord,
    "until",
    "event.recurrence.until",
  );
  assertRecurrenceWeekdays(recurrenceRecord.by_weekday);
  assertRecurrenceMonthDays(recurrenceRecord.by_month_day);
  assertRecurrenceExdates(recurrenceRecord.exdates);
}

function assertRequiredItemMetadataFields(
  record: Record<string, unknown>,
): string {
  for (const fieldName of REQUIRED_STRING_FIELDS) {
    assertItemMetadataCondition(
      typeof record[fieldName] === "string",
      `${fieldName} is required and must be a string`,
    );
  }

  const itemType = record.type;
  assertItemMetadataCondition(
    typeof itemType === "string" && itemType.trim().length > 0,
    "type must be a non-empty string",
  );

  const formatVersion = record.pm_format_version;
  if (formatVersion !== undefined) {
    assertItemMetadataCondition(
      typeof formatVersion === "number" &&
        Number.isInteger(formatVersion) &&
        formatVersion >= BASELINE_ITEM_FORMAT_VERSION,
      `pm_format_version must be an integer >= ${BASELINE_ITEM_FORMAT_VERSION}`,
    );
  }
  return itemType as string;
}

function assertStatusItemMetadataField(
  record: Record<string, unknown>,
  runtimeContext?: RuntimeSchemaValidationContext,
): void {
  const status = record.status;
  assertItemMetadataCondition(
    typeof status === "string" && status.trim().length > 0,
    "status must be a non-empty string",
  );
  const statusRegistry = runtimeContext?.statusRegistry;
  const normalizedStatus = normalizeStatusInput(
    status as string,
    statusRegistry,
  );
  const statusDomain = statusRegistry
    ? statusRegistry.definitions.map((definition) => definition.id)
    : [...STATUS_VALUES];
  assertItemMetadataCondition(
    normalizedStatus !== undefined,
    `status must be one of: ${statusDomain.join(", ")}`,
  );
}

function assertPriorityAndTags(record: Record<string, unknown>): void {
  const priority = record.priority;
  assertItemMetadataCondition(
    typeof priority === "number" &&
      Number.isInteger(priority) &&
      [0, 1, 2, 3, 4].includes(priority),
    "priority must be an integer 0..4",
  );

  const tags = record.tags;
  assertItemMetadataCondition(Array.isArray(tags), "tags must be an array");
  for (const tag of tags as unknown[]) {
    assertItemMetadataCondition(
      typeof tag === "string",
      "tags entries must be strings",
    );
  }
}

function assertConfidenceItemMetadataField(
  record: Record<string, unknown>,
): void {
  const confidence = record.confidence;
  if (confidence === undefined) {
    return;
  }
  if (typeof confidence === "number") {
    assertItemMetadataCondition(
      Number.isInteger(confidence) && confidence >= 0 && confidence <= 100,
      "confidence number value must be an integer 0..100",
    );
    return;
  }
  if (typeof confidence === "string") {
    const normalizedConfidence = confidence.trim().toLowerCase();
    const isKnownTextConfidence =
      normalizedConfidence === "med" ||
      CONFIDENCE_TEXT_VALUES.includes(
        normalizedConfidence as (typeof CONFIDENCE_TEXT_VALUES)[number],
      );
    assertItemMetadataCondition(
      isKnownTextConfidence,
      `confidence string value must be one of: ${[...CONFIDENCE_TEXT_VALUES, "med"].join(", ")}`,
    );
    return;
  }
  assertItemMetadataCondition(false, "confidence must be a number or string");
}

function assertSeverityItemMetadataField(
  record: Record<string, unknown>,
): void {
  const severity = record.severity;
  if (severity === undefined) {
    return;
  }
  if (typeof severity !== "string") {
    validationError("severity must be a string");
  }
  const normalizedSeverity = severity.trim().toLowerCase();
  const isKnownSeverity =
    normalizedSeverity === "med" ||
    ISSUE_SEVERITY_VALUES.includes(
      normalizedSeverity as (typeof ISSUE_SEVERITY_VALUES)[number],
    );
  assertItemMetadataCondition(
    isKnownSeverity,
    `severity value must be one of: ${[...ISSUE_SEVERITY_VALUES, "med"].join(", ")}`,
  );
}

function assertRegressionItemMetadataField(
  record: Record<string, unknown>,
): void {
  if (
    record.regression !== undefined &&
    typeof record.regression !== "boolean"
  ) {
    validationError("regression must be a boolean");
  }
}

function assertReminderEntries(record: Record<string, unknown>): void {
  const reminders = record.reminders;
  if (reminders === undefined) {
    return;
  }
  assertItemMetadataCondition(
    Array.isArray(reminders),
    "reminders must be an array",
  );
  for (const reminder of reminders as unknown[]) {
    const reminderRecord = requireItemMetadataRecord(
      reminder,
      "reminders entries must be objects",
    );
    assertItemMetadataCondition(
      typeof reminderRecord.at === "string",
      "reminder.at must be a string",
    );
    assertItemMetadataCondition(
      isTimestampLiteral(reminderRecord.at as string),
      "reminder.at must be a valid ISO timestamp",
    );
    assertItemMetadataCondition(
      typeof reminderRecord.text === "string",
      "reminder.text must be a string",
    );
    assertItemMetadataCondition(
      (reminderRecord.text as string).trim().length > 0,
      "reminder.text must not be empty",
    );
  }
}

function assertEventStringFields(eventRecord: Record<string, unknown>): void {
  for (const stringField of [
    "title",
    "description",
    "location",
    "timezone",
  ] as const) {
    if (eventRecord[stringField] !== undefined) {
      assertItemMetadataCondition(
        typeof eventRecord[stringField] === "string",
        `event.${stringField} must be a string`,
      );
      assertItemMetadataCondition(
        (eventRecord[stringField] as string).trim().length > 0,
        `event.${stringField} must not be empty`,
      );
    }
  }
}

function assertEventRecurrence(eventRecord: Record<string, unknown>): void {
  if (eventRecord.recurrence === undefined) {
    return;
  }
  assertValidRecurrenceRule(eventRecord.recurrence);
  if ((eventRecord.recurrence as Record<string, unknown>).until !== undefined) {
    assertItemMetadataCondition(
      compareTimestampStrings(
        (eventRecord.recurrence as Record<string, unknown>).until as string,
        eventRecord.start_at as string,
      ) >= 0,
      "event.recurrence.until must be at or after event.start_at",
    );
  }
}

function assertCalendarEventEntry(event: unknown): void {
  const eventRecord = requireItemMetadataRecord(
    event,
    "events entries must be objects",
  );
  assertItemMetadataCondition(
    typeof eventRecord.start_at === "string",
    "event.start_at must be a string",
  );
  assertItemMetadataCondition(
    isTimestampLiteral(eventRecord.start_at as string),
    "event.start_at must be a valid ISO timestamp",
  );

  if (eventRecord.end_at !== undefined) {
    assertItemMetadataCondition(
      typeof eventRecord.end_at === "string",
      "event.end_at must be a string",
    );
    assertItemMetadataCondition(
      isTimestampLiteral(eventRecord.end_at as string),
      "event.end_at must be a valid ISO timestamp",
    );
    assertItemMetadataCondition(
      compareTimestampStrings(
        eventRecord.end_at as string,
        eventRecord.start_at as string,
      ) > 0,
      "event.end_at must be after event.start_at",
    );
  }

  assertEventStringFields(eventRecord);
  if (eventRecord.all_day !== undefined) {
    assertItemMetadataCondition(
      typeof eventRecord.all_day === "boolean",
      "event.all_day must be a boolean",
    );
  }
  assertEventRecurrence(eventRecord);
}

function assertCalendarEvents(record: Record<string, unknown>): void {
  const events = record.events;
  if (events === undefined) {
    return;
  }
  assertItemMetadataCondition(Array.isArray(events), "events must be an array");
  for (const event of events as unknown[]) {
    assertCalendarEventEntry(event);
  }
}

function assertOptionalStringFields(record: Record<string, unknown>): void {
  for (const fieldName of [
    "source_type",
    "source_owner",
    "design",
    "external_ref",
  ] as const) {
    const value = record[fieldName];
    if (value !== undefined) {
      assertItemMetadataCondition(
        typeof value === "string",
        `${fieldName} must be a string`,
      );
    }
  }
}

function assertTypeOptionsField(record: Record<string, unknown>): void {
  const typeOptions = record.type_options;
  if (typeOptions === undefined) {
    return;
  }
  const typeOptionsRecord = requireItemMetadataRecord(
    typeOptions,
    "type_options must be an object",
  );
  for (const [optionKey, optionValue] of Object.entries(typeOptionsRecord)) {
    assertItemMetadataCondition(
      optionKey.trim().length > 0,
      "type_options keys must be non-empty",
    );
    assertItemMetadataCondition(
      typeof optionValue === "string",
      "type_options values must be strings",
    );
    const optionText = optionValue as string;
    assertItemMetadataCondition(
      optionText.trim().length > 0,
      "type_options values must be non-empty strings",
    );
  }
}

/**
 * The schema fields an item of this type requires but the record leaves without a value, whatever command declares them.
 * Creating an item needs all of them.
 */
export function missingRequiredSchemaFields(
  record: Readonly<Record<string, unknown>>,
  definitions: readonly RuntimeFieldRegistry["definitions"][number][],
  itemType: string,
): RuntimeFieldRegistry["definitions"] {
  return definitions.filter((definition) => record[definition.metadata_key] === undefined && runtimeFieldRequiredForType(definition, itemType));
}

/** The closure evidence a terminal item holds and a return to active work clears. */
export const TERMINAL_EVIDENCE_METADATA_KEYS = [
  "closed_at",
  "completed_at",
  "close_reason",
  "resolution",
  "expected_result",
  "actual_result",
  "fixed_version",
  "duplicate_of",
] as const;

/**
 * Metadata a lifecycle step clears by itself: a release and a close end the claim, an unblock ends the blocker and
 * its edges, and a reopen drops the closure evidence. An item goes on without them, so a field storing one is required
 * only on create.
 */
const LIFECYCLE_CLEARED_KEYS: ReadonlySet<string> = new Set(["assignee", "claim_principal", "blocked_by", "blocked_reason", "dependencies", ...TERMINAL_EVIDENCE_METADATA_KEYS]);

/** True when a stored item of this type can't be read without the field's value. */
function storedSchemaFieldRequired(definition: RuntimeFieldRegistry["definitions"][number], itemType: string): boolean {
  return runtimeFieldRequiredForType(definition, itemType) && !LIFECYCLE_CLEARED_KEYS.has(definition.metadata_key);
}

/** A read refused an item only because it lacks values its schema requires; a writer asks for exactly this case (pm-6gb5ea). */
export class MissingSchemaFieldsError extends PmCliError {
  /** The fields without a value, in schema order. */
  readonly missing: RuntimeFieldRegistry["definitions"];

  /** Word the refusal as every reader does, by the first missing field. */
  constructor(missing: RuntimeFieldRegistry["definitions"]) {
    const why = `missing required schema field: ${missing[0]!.metadata_key}`;
    super(`Invalid item metadata: ${why}`, EXIT_CODE.GENERIC_FAILURE, itemMetadataErrorContext(why));
    this.missing = missing;
  }
}

function coerceRuntimeItemMetadataFields(
  record: Record<string, unknown>,
  itemType: string,
  runtimeContext?: RuntimeSchemaValidationContext,
): void {
  if (!runtimeContext?.fieldRegistry) {
    return;
  }
  const { definitions } = runtimeContext.fieldRegistry;
  for (const definition of definitions) {
    const fieldValue = record[definition.metadata_key];
    if (fieldValue === undefined) {
      if (storedSchemaFieldRequired(definition, itemType)) {
        throw new MissingSchemaFieldsError(definitions.filter((field) => record[field.metadata_key] === undefined && storedSchemaFieldRequired(field, itemType)));
      }
      continue;
    }
    try {
      record[definition.metadata_key] = coerceRuntimeFieldValue(
        definition,
        fieldValue,
        `metadata field "${definition.metadata_key}"`,
        "metadata",
      );
    } catch (error: unknown) {
      validationError(
        String((error as { message?: unknown })?.message).replace(
          /^Invalid\s+/u,
          "",
        ),
      );
    }
  }
}

function assertRuntimeUnknownItemMetadataFields(
  record: Record<string, unknown>,
  runtimeContext?: RuntimeSchemaValidationContext,
): void {
  if (!runtimeContext || runtimeContext.unknownFieldPolicy === "allow") {
    return;
  }
  const knownKeys = buildKnownItemMetadataKeys(runtimeContext);
  const unknownKeys = Object.keys(record)
    .filter((key) => !knownKeys.has(key))
    .sort((left, right) => left.localeCompare(right));
  if (unknownKeys.length === 0) {
    return;
  }
  if (runtimeContext.unknownFieldPolicy === "reject") {
    validationError(
      `unknown schema fields are not allowed: ${unknownKeys.join(", ")}`,
    );
  } else {
    runtimeContext.onWarning?.(
      `item_unknown_schema_fields:${unknownKeys.join(",")}`,
    );
  }
}

/** Reject invalid stored fields before normalization can hide their original diagnostics. */
function assertValidItemMetadata(
  itemMetadata: unknown,
  runtimeContext?: RuntimeSchemaValidationContext,
): asserts itemMetadata is ItemMetadata {
  const record = requireItemMetadataRecord(
    itemMetadata,
    "item metadata must be an object",
  );
  const itemType = assertRequiredItemMetadataFields(record);
  assertStatusItemMetadataField(record, runtimeContext);
  assertPriorityAndTags(record);
  assertConfidenceItemMetadataField(record);
  assertSeverityItemMetadataField(record);
  assertRegressionItemMetadataField(record);
  assertTimestampField(record, "created_at");
  assertTimestampField(record, "updated_at");
  if (record.deadline !== undefined) {
    assertTimestampField(record, "deadline");
  }
  assertReminderEntries(record);
  assertCalendarEvents(record);
  assertOptionalTimestampString(record, "closed_at", "closed_at");
  assertOptionalTimestampString(record, "completed_at", "completed_at");
  assertOptionalStringFields(record);
  assertTypeOptionsField(record);
  const invalidDeferral = describeInvalidDeferredFields(record.deferred_fields);
  assertItemMetadataCondition(invalidDeferral === undefined, invalidDeferral ?? "");
  coerceRuntimeItemMetadataFields(record, itemType, runtimeContext);
  assertRuntimeUnknownItemMetadataFields(record, runtimeContext);
}

/**
 * Normalize one core collection. A schema field can store any JSON there, so an entry pm cannot process is refused by
 * the collection's name instead of ending in a TypeError. Nothing pm can process is judged here.
 */
function readCollection<T>(key: string, normalize: () => T): T {
  try {
    return normalize();
  } catch (error: unknown) {
    assertItemMetadataCondition(!(error instanceof TypeError), `${key} holds an entry pm cannot read, because a member it needs is missing or has another type`);
    throw error;
  }
}

/** Validate supplied timestamps and order legacy rows without fabricating missing provenance. */
function sortDependencies(
  values: Dependency[] | undefined,
): Dependency[] | undefined {
  if (!values || values.length === 0) return undefined;
  return [...values]
    .map((value, index) => {
      assertItemMetadataCondition(
        value.created_at === undefined || (typeof value.created_at === "string" && isRfc3339DateTime(value.created_at)),
        `dependencies.${index}.created_at requires a valid timestamp; restore the dependency timestamp from its source record`,
      );
      return {
        id: value.id.trim(),
        kind: value.kind,
        created_at: value.created_at,
        author: value.author?.trim() || undefined,
        source_kind: value.source_kind?.trim() || undefined,
        author_source: value.author_source,
      };
    })
    .sort((a, b) => {
      const byCreated = compareTimestampStrings(a.created_at ?? "", b.created_at ?? "");
      if (byCreated !== 0) return byCreated;
      const byId = a.id.localeCompare(b.id);
      if (byId !== 0) return byId;
      const byKind = a.kind.localeCompare(b.kind);
      if (byKind !== 0) return byKind;
      return (a.source_kind ?? "").localeCompare(b.source_kind ?? "");
    });
}

/** Annotation collections the store keeps in {@link compareLogValues} order; any other collection keeps write order. */
export const CANONICALLY_ORDERED_LOG_COLLECTIONS: ReadonlySet<string> = new Set(["comments", "notes", "learnings"]);

/** Sort key of an annotation field whose read or string conversion throws. */
const UNCONVERTIBLE_LOG_SORT_KEY = "[unconvertible]";

/**
 * One sort field of a stored annotation entry (pm-30tjoh), coerced with
 * String() exactly as the legacy comparator's Date.parse and
 * String.prototype.localeCompare arguments were (a missing field reads
 * "undefined"). Every document the legacy comparator could sort therefore
 * keeps its order and its history hashes. A read or conversion that throws
 * (null entry, {"toString": null}, a throwing SDK getter) yields a fixed key
 * instead of invoking another caller-controlled conversion.
 */
function logSortField(entry: unknown, key: "created_at" | "text" | "author"): string {
  try {
    return String(entry === null || entry === undefined ? undefined : (entry as Record<string, unknown>)[key]);
  } catch {
    return UNCONVERTIBLE_LOG_SORT_KEY;
  }
}

/**
 * The canonical stored order of annotation entries: created_at, then text,
 * then author (a stable sort keeps ties in write order). Fields are read in
 * the legacy order and only when the previous key ties, so a field the
 * legacy comparator never read is never converted. This order is hashed into
 * item history, so it must not change for documents that sorted before;
 * ordering mixed parseable and unparseable stamps transitively needs a
 * versioned canonicalization transition (pm-yo46im).
 */
export function compareLogValues(a: Comment | LogNote, b: Comment | LogNote): number {
  const byCreated = compareTimestampStrings(logSortField(a, "created_at"), logSortField(b, "created_at"));
  if (byCreated !== 0) return byCreated;
  const byText = logSortField(a, "text").localeCompare(logSortField(b, "text"));
  if (byText !== 0) return byText;
  return logSortField(a, "author").localeCompare(logSortField(b, "author"));
}

function sortLogValues<T extends Comment | LogNote>(
  values: T[] | undefined,
): T[] | undefined {
  if (!values || values.length === 0) return undefined;
  return [...values].sort(compareLogValues);
}

function sortReminders(values: Reminder[] | undefined): Reminder[] | undefined {
  if (!values || values.length === 0) return undefined;
  const normalized = [...values]
    .map((value) => ({
      at: value.at,
      text: value.text.trim(),
    }))
    .filter((value) => value.text.length > 0)
    .sort((a, b) => {
      const byAt = compareTimestampStrings(a.at, b.at);
      if (byAt !== 0) return byAt;
      return a.text.localeCompare(b.text);
    });
  return normalized.length === 0 ? undefined : normalized;
}

function normalizeRecurrenceRule(
  value: RecurrenceRule | undefined,
): RecurrenceRule | undefined {
  if (!value) {
    return undefined;
  }
  const normalizedFrequency = value.freq.trim().toLowerCase();
  if (
    !RECURRENCE_FREQUENCY_VALUES.includes(
      normalizedFrequency as (typeof RECURRENCE_FREQUENCY_VALUES)[number],
    )
  ) {
    return undefined;
  }

  const byWeekday = Array.from(
    new Set(
      (value.by_weekday ?? [])
        .map((weekday) => weekday.trim().toLowerCase())
        .filter((weekday) =>
          RECURRENCE_WEEKDAY_VALUES.includes(
            weekday as (typeof RECURRENCE_WEEKDAY_VALUES)[number],
          ),
        ),
    ),
  ).sort(
    (a, b) =>
      weekdayOrderIndex(a as (typeof RECURRENCE_WEEKDAY_VALUES)[number]) -
      weekdayOrderIndex(b as (typeof RECURRENCE_WEEKDAY_VALUES)[number]),
  );

  const byMonthDay = Array.from(
    new Set(
      (value.by_month_day ?? [])
        .filter((day) => Number.isInteger(day) && day >= 1 && day <= 31)
        .map((day) => day as number),
    ),
  ).sort((a, b) => a - b);

  const exdates = Array.from(
    new Set(
      (value.exdates ?? [])
        .map((timestamp) => timestamp.trim())
        .filter((timestamp) => isTimestampLiteral(timestamp)),
    ),
  ).sort((a, b) => compareTimestampStrings(a, b));

  const normalized: RecurrenceRule = {
    freq: normalizedFrequency as (typeof RECURRENCE_FREQUENCY_VALUES)[number],
    interval:
      value.interval !== undefined && value.interval > 1
        ? value.interval
        : undefined,
    count: value.count,
    until: value.until?.trim() || undefined,
    by_weekday:
      byWeekday.length > 0
        ? (byWeekday as (typeof RECURRENCE_WEEKDAY_VALUES)[number][])
        : undefined,
    by_month_day: byMonthDay.length > 0 ? byMonthDay : undefined,
    exdates: exdates.length > 0 ? exdates : undefined,
  };
  for (const [key, fieldValue] of Object.entries(normalized)) {
    if (fieldValue === undefined) {
      delete (normalized as unknown as Record<string, unknown>)[key];
    }
  }
  return normalized;
}

function sortEvents(
  values: CalendarEvent[] | undefined,
): CalendarEvent[] | undefined {
  if (!Array.isArray(values) || values.length === 0) {
    return undefined;
  }
  const normalized = [...values]
    .map(normalizeCalendarEvent)
    .sort(compareCalendarEvents);
  return normalized;
}

function normalizeCalendarEvent(value: CalendarEvent): CalendarEvent {
  const event: CalendarEvent = {
    start_at: value.start_at,
    end_at: value.end_at || undefined,
    title: value.title?.trim() || undefined,
    description: value.description?.trim() || undefined,
    location: value.location?.trim() || undefined,
    all_day: value.all_day,
    timezone: value.timezone?.trim() || undefined,
    recurrence: normalizeRecurrenceRule(value.recurrence),
  };
  deleteUndefinedFields(event as unknown as Record<string, unknown>);
  return event;
}

function compareCalendarEvents(a: CalendarEvent, b: CalendarEvent): number {
  return firstNonZeroComparison([
    compareTimestampStrings(a.start_at, b.start_at),
    (a.end_at ?? "").localeCompare(b.end_at ?? ""),
    (a.title ?? "").localeCompare(b.title ?? ""),
    Number(Boolean(a.all_day)) - Number(Boolean(b.all_day)),
    (a.timezone ?? "").localeCompare(b.timezone ?? ""),
    (a.location ?? "").localeCompare(b.location ?? ""),
    (a.description ?? "").localeCompare(b.description ?? ""),
    JSON.stringify(a.recurrence ?? {}).localeCompare(
      JSON.stringify(b.recurrence ?? {}),
    ),
  ]);
}

function normalizeFiles(
  values: LinkedFile[] | undefined,
): LinkedFile[] | undefined {
  if (!values || values.length === 0) return undefined;
  return values.map((value) => ({
    path: normalizePathValue(value.path),
    scope: value.scope,
    note: value.note?.trim() || undefined,
  }));
}

function normalizeTestRunSummaries(
  values: ItemTestRunSummary[] | undefined,
): ItemTestRunSummary[] | undefined {
  if (!values || values.length === 0) return undefined;
  const normalized = values
    .map(normalizeTestRunSummary)
    .filter(
      (value) =>
        value.run_id.length > 0 &&
        value.started_at.length > 0 &&
        value.finished_at.length > 0 &&
        value.recorded_at.length > 0,
    )
    .sort((a, b) =>
      firstNonZeroComparison([
        compareTimestampStrings(a.recorded_at, b.recorded_at),
        a.run_id.localeCompare(b.run_id),
        a.kind.localeCompare(b.kind),
      ]),
    );
  return normalized.length > 0 ? normalized : undefined;
}

function normalizeNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;
}

function normalizePositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : undefined;
}

function stringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function normalizeTestRunMeasurements(
  value: ItemTestRunSummary["measurements"],
): ItemTestRunSummary["measurements"] {
  if (!Array.isArray(value)) return undefined;
  const normalized = value
    .filter(
      (measurement) =>
        measurement !== null &&
        typeof measurement === "object" &&
        typeof measurement.name === "string" &&
        measurement.name.trim().length > 0 &&
        typeof measurement.value === "number" &&
        Number.isFinite(measurement.value) &&
        typeof measurement.recorded_at === "string" &&
        measurement.recorded_at.trim().length > 0,
    )
    .map((measurement) => ({
      name: measurement.name.trim(),
      value: measurement.value,
      unit:
        typeof measurement.unit === "string"
          ? measurement.unit.trim() || undefined
          : undefined,
      threshold:
        typeof measurement.threshold === "number" &&
        Number.isFinite(measurement.threshold)
          ? measurement.threshold
          : undefined,
      recorded_at: measurement.recorded_at.trim(),
    }));
  const deduplicated = [
    ...new Map(
      normalized.map((measurement) => [measurement.name, measurement]),
    ).values(),
  ]
    .sort((left, right) => left.name.localeCompare(right.name))
    .slice(0, 32);
  return deduplicated.length > 0 ? deduplicated : undefined;
}

/** Normalize and bound command/context provenance retained for a test run. */
function normalizeTestRunEnum<TValue extends string>(
  value: unknown,
  allowedValues: ReadonlySet<string>,
): TValue | undefined {
  return typeof value === "string" && allowedValues.has(value)
    ? (value as TValue)
    : undefined;
}

/** Normalize and bound command/context provenance retained for a test run. */
function normalizeTestRunExecutions(
  values: ItemTestRunSummary["executions"],
): ItemTestRunSummary["executions"] {
  if (!Array.isArray(values)) return undefined;
  const executions = values
    .filter(
      (execution) =>
        execution &&
        typeof execution.command === "string" &&
        execution.command.trim().length > 0,
    )
    .slice(0, 32)
    .map((execution) => ({
      command: execution.command.trim(),
      requested_pm_context_mode: normalizeTestRunEnum<
        NonNullable<ItemTestRunExecution["requested_pm_context_mode"]>
      >(
        execution.requested_pm_context_mode,
        LINKED_TEST_PM_CONTEXT_MODE_VALUES,
      ),
      pm_context_mode: normalizeTestRunEnum<
        NonNullable<ItemTestRunExecution["pm_context_mode"]>
      >(execution.pm_context_mode, LINKED_TEST_PM_CONTEXT_MODE_VALUES),
      workspace_context_mode: normalizeTestRunEnum<
        NonNullable<ItemTestRunExecution["workspace_context_mode"]>
      >(
        execution.workspace_context_mode,
        LINKED_TEST_WORKSPACE_CONTEXT_MODE_VALUES,
      ),
      trust_reason: normalizeTestRunEnum<
        NonNullable<ItemTestRunExecution["trust_reason"]>
      >(execution.trust_reason, LINKED_TEST_TRUST_REASON_VALUES),
    }));
  return executions.length > 0 ? executions : undefined;
}

function normalizeTestRunSummary(
  value: ItemTestRunSummary,
): ItemTestRunSummary {
  const runId = typeof value.run_id === "string" ? value.run_id.trim() : "";
  const kind =
    value.kind === "test" || value.kind === "test-all" ? value.kind : "test";
  const status = ITEM_TEST_RUN_STATUS_VALUES.has(value.status)
    ? value.status
    : "failed";
  const summary: ItemTestRunSummary = {
    run_id: runId,
    kind,
    status,
    started_at: stringOrEmpty(value.started_at),
    finished_at: stringOrEmpty(value.finished_at),
    recorded_at: stringOrEmpty(value.recorded_at),
    attempt: normalizePositiveInteger(value.attempt),
    resumed_from: value.resumed_from?.trim() || undefined,
    passed: normalizeNonNegativeInteger(value.passed) ?? 0,
    failed: normalizeNonNegativeInteger(value.failed) ?? 0,
    skipped: normalizeNonNegativeInteger(value.skipped) ?? 0,
    items: normalizeNonNegativeInteger(value.items),
    linked_tests: normalizeNonNegativeInteger(value.linked_tests),
    fail_on_skipped_triggered:
      value.fail_on_skipped_triggered === true ? true : undefined,
    measurements: normalizeTestRunMeasurements(value.measurements),
    executions: normalizeTestRunExecutions(value.executions),
  };
  deleteUndefinedFields(summary as unknown as Record<string, unknown>);
  return summary;
}

function sortTests(values: LinkedTest[] | undefined): LinkedTest[] | undefined {
  if (!Array.isArray(values) || values.length === 0) return undefined;
  return values.map(normalizeLinkedTest);
}

function normalizeTrimmedStringList(
  value: readonly string[] | undefined,
): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const normalized = [
    ...new Set(
      value
        .filter((entry) => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    ),
  ].sort((a, b) => a.localeCompare(b));
  return normalized.length > 0 ? normalized : undefined;
}

function isPlainObjectRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isUnsafeObjectKey(key: string): boolean {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

function normalizeStringRecord(
  value: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!isPlainObjectRecord(value)) {
    return undefined;
  }
  const entries = Object.entries(value)
    .map(
      ([key, recordValue]) => [key.trim(), String(recordValue).trim()] as const,
    )
    .filter(
      ([key, recordValue]) =>
        key.length > 0 && !isUnsafeObjectKey(key) && recordValue.length > 0,
    )
    .sort(([left], [right]) => left.localeCompare(right));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function normalizeNumericRecord(
  value: Record<string, number> | undefined,
): Record<string, number> | undefined {
  if (!isPlainObjectRecord(value)) {
    return undefined;
  }
  const entries = Object.entries(value)
    .map(([key, recordValue]) => [key.trim(), Number(recordValue)] as const)
    .filter(
      ([key, recordValue]) =>
        key.length > 0 &&
        !isUnsafeObjectKey(key) &&
        Number.isFinite(recordValue),
    )
    .sort(([left], [right]) => left.localeCompare(right));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function normalizeLinkedTestContextMode(
  value: string | undefined,
): LinkedTest["pm_context_mode"] | undefined {
  const normalized = value?.trim().toLowerCase();
  if (!normalized || !LINKED_TEST_PM_CONTEXT_MODE_VALUES.has(normalized)) {
    return undefined;
  }
  return normalized as LinkedTest["pm_context_mode"];
}

function normalizeLinkedTestWorkspaceContextMode(
  value: string | undefined,
): LinkedTest["workspace_context_mode"] | undefined {
  const normalized = value?.trim().toLowerCase();
  if (
    !normalized ||
    !LINKED_TEST_WORKSPACE_CONTEXT_MODE_VALUES.has(normalized)
  ) {
    return undefined;
  }
  return normalized as LinkedTest["workspace_context_mode"];
}

function normalizeLinkedTestProvenance(
  value: LinkedTest["provenance"],
  invalid: LinkedTest["provenance_invalid"],
): Pick<LinkedTest, "provenance" | "provenance_invalid"> {
  if (invalid === true) {
    return { provenance_invalid: true };
  }
  if (value === undefined) {
    return {};
  }
  if (!isPlainObjectRecord(value)) {
    return { provenance_invalid: true };
  }
  const author = trimStringOrUndefined(value.author);
  const createdAt = trimStringOrUndefined(value.created_at);
  const sourceKind = value.source_kind;
  if (
    !author ||
    !createdAt ||
    !isTimestampLiteral(createdAt) ||
    (sourceKind !== "local_mutation" && sourceKind !== "merge_union")
  ) {
    // Preserve malformed provenance as an explicit runtime sentinel. Dropping
    // it would make a tampered entry indistinguishable from a trusted legacy
    // command in the clone-local trust resolver.
    return { provenance_invalid: true };
  }
  return {
    provenance: {
      author,
      created_at: createdAt,
      source_kind: sourceKind,
      source_ref: trimStringOrUndefined(value.source_ref),
    },
  };
}

/** Normalize one linked-test entry consistently for storage and metadata comparisons. */
export function normalizeLinkedTest(value: LinkedTest): LinkedTest {
  const test: LinkedTest = {
    command: value.command?.trim() || undefined,
    path: value.path ? normalizePathValue(value.path) : undefined,
    scope: value.scope,
    timeout_seconds:
      typeof value.timeout_seconds === "number" &&
      Number.isFinite(value.timeout_seconds) &&
      value.timeout_seconds > 0
        ? value.timeout_seconds
        : undefined,
    pm_context_mode: normalizeLinkedTestContextMode(value.pm_context_mode),
    workspace_context_mode: normalizeLinkedTestWorkspaceContextMode(
      value.workspace_context_mode,
    ),
    ...normalizeLinkedTestProvenance(
      value.provenance,
      value.provenance_invalid,
    ),
    updated_by: trimStringOrUndefined(value.updated_by),
    updated_at: trimStringOrUndefined(value.updated_at),
    env_set: normalizeStringRecord(value.env_set),
    env_clear: normalizeTrimmedStringList(value.env_clear),
    shared_host_safe: value.shared_host_safe === true ? true : undefined,
    assert_stdout_contains: normalizeTrimmedStringList(
      value.assert_stdout_contains,
    ),
    assert_stdout_regex: normalizeTrimmedStringList(value.assert_stdout_regex),
    assert_stderr_contains: normalizeTrimmedStringList(
      value.assert_stderr_contains,
    ),
    assert_stderr_regex: normalizeTrimmedStringList(value.assert_stderr_regex),
    assert_stdout_min_lines: normalizeNonNegativeInteger(
      value.assert_stdout_min_lines,
    ),
    assert_json_field_equals: normalizeStringRecord(
      value.assert_json_field_equals,
    ),
    assert_json_field_gte: normalizeNumericRecord(value.assert_json_field_gte),
    note: value.note?.trim() || undefined,
    phase: value.phase === "setup" ? "setup" : undefined,
  };
  deleteUndefinedFields(test as unknown as Record<string, unknown>);
  return test;
}

function sortDocs(values: LinkedDoc[] | undefined): LinkedDoc[] | undefined {
  if (!values || values.length === 0) return undefined;
  return [...values]
    .map((value) => ({
      path: normalizePathValue(value.path),
      scope: value.scope,
      note: value.note?.trim() || undefined,
    }))
    .sort((a, b) => {
      const byScope = a.scope.localeCompare(b.scope);
      if (byScope !== 0) return byScope;
      const byPath = a.path.localeCompare(b.path);
      if (byPath !== 0) return byPath;
      return (a.note ?? "").localeCompare(b.note ?? "");
    });
}

function trimStringOrUndefined(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizePlanStepLinks(value: unknown): PlanStepLink[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: PlanStepLink[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const id = trimStringOrUndefined(record.id);
    const kind = trimStringOrUndefined(record.kind);
    if (!id || !kind) continue;
    const link: PlanStepLink = { id, kind: kind as PlanStepLink["kind"] };
    const note = trimStringOrUndefined(record.note);
    if (note) link.note = note;
    if (record.required_before_step === true) link.required_before_step = true;
    out.push(link);
  }
  return out.length > 0 ? out : undefined;
}

function normalizePlanStepFiles(value: unknown): PlanStepFile[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: PlanStepFile[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const path = trimStringOrUndefined(record.path);
    if (!path) continue;
    const file: PlanStepFile = { path: normalizePathValue(path) };
    if (record.scope === "project" || record.scope === "global")
      file.scope = record.scope;
    const note = trimStringOrUndefined(record.note);
    if (note) file.note = note;
    out.push(file);
  }
  return out.length > 0 ? out : undefined;
}

function normalizePlanStepTests(
  value: unknown,
): { command?: string; path?: string; note?: string }[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: { command?: string; path?: string; note?: string }[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const command = trimStringOrUndefined(record.command);
    const path = trimStringOrUndefined(record.path);
    if (!command && !path) continue;
    const test: { command?: string; path?: string; note?: string } = {};
    if (command) test.command = command;
    if (path) test.path = normalizePathValue(path);
    const note = trimStringOrUndefined(record.note);
    if (note) test.note = note;
    out.push(test);
  }
  return out.length > 0 ? out : undefined;
}

function normalizePlanStepDocs(value: unknown): PlanStepDoc[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: PlanStepDoc[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const path = trimStringOrUndefined(record.path);
    if (!path) continue;
    const doc: PlanStepDoc = { path: normalizePathValue(path) };
    if (record.scope === "project" || record.scope === "global")
      doc.scope = record.scope;
    const note = trimStringOrUndefined(record.note);
    if (note) doc.note = note;
    out.push(doc);
  }
  return out.length > 0 ? out : undefined;
}

function normalizePlanStepEntry(entry: unknown): PlanStep | undefined {
  if (entry === null || typeof entry !== "object") {
    return undefined;
  }
  const record = entry as Record<string, unknown>;
  const id = trimStringOrUndefined(record.id);
  const title = trimStringOrUndefined(record.title);
  const statusRaw = trimStringOrUndefined(record.status);
  const status =
    statusRaw && PLAN_STEP_STATUS_SET.has(statusRaw)
      ? (statusRaw as PlanStepStatus)
      : undefined;
  const order = coerceFiniteNumber(record.order) ?? Number.NaN;
  const created_at =
    typeof record.created_at === "string" ? record.created_at : "";
  const updated_at =
    typeof record.updated_at === "string" ? record.updated_at : "";
  if (
    !id ||
    !title ||
    !status ||
    !Number.isFinite(order) ||
    !created_at ||
    !updated_at
  ) {
    return undefined;
  }
  const step: PlanStep = {
    id,
    order,
    title,
    status,
    created_at,
    updated_at,
  };
  applyPlanStepOptionalFields(step, record);
  return step;
}

function applyPlanStepOptionalFields(
  step: PlanStep,
  record: Record<string, unknown>,
): void {
  const stringFields = [
    ["body", "body"],
    ["owner", "owner"],
    ["evidence", "evidence"],
    ["blocked_reason", "blocked_reason"],
    ["superseded_by", "superseded_by"],
  ] as const satisfies readonly (readonly [keyof PlanStep, string])[];
  for (const [target, source] of stringFields) {
    const value = trimStringOrUndefined(record[source]);
    if (value) {
      step[target] = value as never;
    }
  }
  const completedAt =
    typeof record.completed_at === "string" ? record.completed_at : undefined;
  if (completedAt && completedAt.length > 0) {
    step.completed_at = completedAt;
  }
  const collectionFields = [
    ["linked_items", "linked_items", normalizePlanStepLinks],
    ["files", "files", normalizePlanStepFiles],
    ["tests", "tests", normalizePlanStepTests],
    ["docs", "docs", normalizePlanStepDocs],
  ] as const;
  for (const [target, source, normalize] of collectionFields) {
    const value = normalize(record[source]);
    if (value) {
      step[target] = value as never;
    }
  }
}

function normalizePlanSteps(value: unknown): PlanStep[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.flatMap((entry) => {
    const step = normalizePlanStepEntry(entry);
    return step ? [step] : [];
  });
  out.sort((left, right) => left.order - right.order);
  return out.length > 0 ? out : undefined;
}

function normalizePlanDecisions(value: unknown): PlanDecision[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: PlanDecision[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const ts = typeof record.ts === "string" ? record.ts : "";
    const author = typeof record.author === "string" ? record.author : "";
    const decision = trimStringOrUndefined(record.decision);
    if (!ts || !author || !decision) continue;
    const item: PlanDecision = { ts, author, decision };
    const rationale = trimStringOrUndefined(record.rationale);
    if (rationale) item.rationale = rationale;
    const evidence = trimStringOrUndefined(record.evidence);
    if (evidence) item.evidence = evidence;
    const stepId = trimStringOrUndefined(record.step_id);
    if (stepId) item.step_id = stepId;
    out.push(item);
  }
  return out.length > 0 ? out : undefined;
}

function normalizePlanDiscoveries(value: unknown): PlanDiscovery[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: PlanDiscovery[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const ts = typeof record.ts === "string" ? record.ts : "";
    const author = typeof record.author === "string" ? record.author : "";
    const text = trimStringOrUndefined(record.text);
    if (!ts || !author || !text) continue;
    const item: PlanDiscovery = { ts, author, text };
    const stepId = trimStringOrUndefined(record.step_id);
    if (stepId) item.step_id = stepId;
    out.push(item);
  }
  return out.length > 0 ? out : undefined;
}

function normalizePlanValidation(
  value: unknown,
): PlanValidationCheck[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: PlanValidationCheck[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const text = trimStringOrUndefined(record.text);
    if (!text) continue;
    const item: PlanValidationCheck = { text };
    const command = trimStringOrUndefined(record.command);
    if (command) item.command = command;
    const expected = trimStringOrUndefined(record.expected);
    if (expected) item.expected = expected;
    out.push(item);
  }
  return out.length > 0 ? out : undefined;
}

function normalizeTypeOptions(
  values: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!values) {
    return undefined;
  }
  const normalizedEntries = Object.entries(values)
    .map(([key, value]) => [key.trim(), value.trim()] as const)
    .filter(([key, value]) => key.length > 0 && value.length > 0)
    .sort((left, right) => left[0].localeCompare(right[0]));
  if (normalizedEntries.length === 0) {
    return undefined;
  }
  return Object.fromEntries(normalizedEntries);
}

/** The text of an item without leading line breaks and trailing space, as every layout stores it. */
export function normalizeBody(body: string): string {
  let start = 0;
  while (start < body.length && body[start] === "\n") {
    start += 1;
  }
  return body.slice(start).trimEnd();
}

function normalizeConfidenceValue(
  value: ItemMetadata["confidence"] | undefined,
): ItemMetadata["confidence"] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "number") {
    return value;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "med") {
    return "medium";
  }
  if (
    CONFIDENCE_TEXT_VALUES.includes(
      normalized as (typeof CONFIDENCE_TEXT_VALUES)[number],
    )
  ) {
    return normalized as (typeof CONFIDENCE_TEXT_VALUES)[number];
  }
  return undefined;
}

function normalizeSeverityValue(
  value: ItemMetadata["severity"] | undefined,
): ItemMetadata["severity"] | undefined {
  if (value === undefined) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "med") {
    return "medium";
  }
  if (
    ISSUE_SEVERITY_VALUES.includes(
      normalized as (typeof ISSUE_SEVERITY_VALUES)[number],
    )
  ) {
    return normalized as (typeof ISSUE_SEVERITY_VALUES)[number];
  }
  return undefined;
}

/** Leave out an empty text. A schema field can store a zero or false here, which is a value. */
function emptyStringToUndefined(value: string | undefined): string | undefined {
  return (value ?? "") === "" ? undefined : value;
}

function copyExtensionItemMetadataFields(
  normalized: ItemMetadata,
  source: ItemMetadata,
): void {
  const targetRecord = normalized as unknown as Record<string, unknown>;
  const sourceRecord = source as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(sourceRecord)) {
    if (
      isUnsafeObjectKey(key) ||
      Object.prototype.hasOwnProperty.call(targetRecord, key) ||
      value === undefined
    ) {
      continue;
    }
    targetRecord[key] = value;
  }
}

function coerceNormalizedRuntimeFields(
  normalized: ItemMetadata,
  runtimeContext: RuntimeSchemaValidationContext | undefined,
): void {
  if (!runtimeContext?.fieldRegistry) {
    return;
  }
  const record = normalized as unknown as Record<string, unknown>;
  for (const definition of runtimeContext.fieldRegistry.definitions) {
    const currentValue = record[definition.metadata_key];
    if (currentValue === undefined) {
      continue;
    }
    record[definition.metadata_key] = coerceRuntimeFieldValue(
      definition,
      currentValue,
      `metadata field "${definition.metadata_key}"`,
      "metadata",
    );
  }
}

function assertNormalizedUnknownFields(
  normalized: ItemMetadata,
  runtimeContext: RuntimeSchemaValidationContext | undefined,
): void {
  if (!runtimeContext || runtimeContext.unknownFieldPolicy === "allow") {
    return;
  }
  const knownKeys = buildKnownItemMetadataKeys(runtimeContext);
  const record = normalized as unknown as Record<string, unknown>;
  const unknownKeys = Object.keys(record)
    .filter((key) => !knownKeys.has(key))
    .sort((left, right) => left.localeCompare(right));
  if (
    unknownKeys.length > 0 &&
    runtimeContext.unknownFieldPolicy === "reject"
  ) {
    validationError(
      `unknown schema fields are not allowed: ${unknownKeys.join(", ")}`,
    );
  }
  if (unknownKeys.length > 0) {
    runtimeContext.onWarning?.(
      `item_unknown_schema_fields:${unknownKeys.join(",")}`,
    );
  }
}

/** Implements normalize item metadata for the public runtime surface of this module. */
export function normalizeItemMetadata(
  itemMetadata: ItemMetadata,
  options: Pick<
    ItemDocumentFormatOptions,
    "schema" | "extensionFieldNames" | "onWarning"
  > = {},
): ItemMetadata {
  return normalizeItemMetadataWithStatusRegistry(itemMetadata, options, undefined);
}

/**
 * Normalize item metadata whose status the caller already resolved through a status registry. Without a schema,
 * status still resolves through that registry, so a project that declares `cancelled` as its own status keeps it
 * instead of meeting the built-in alias map (pm-bivcrl). Internal: create's pre-write pass.
 */
export function normalizeItemMetadataWithStatusRegistry(
  itemMetadata: ItemMetadata,
  options: Pick<
    ItemDocumentFormatOptions,
    "schema" | "extensionFieldNames" | "onWarning"
  >,
  statusRegistry: RuntimeStatusRegistry | undefined,
): ItemMetadata {
  const runtimeContext = resolveRuntimeSchemaValidationContext(options);
  const normalizedStatus =
    normalizeStatusInput(itemMetadata.status, runtimeContext?.statusRegistry ?? statusRegistry) ??
    itemMetadata.status;
  const tags = Array.from(
    new Set(
      (Array.isArray(itemMetadata.tags) ? itemMetadata.tags : [])
        .filter((tag): tag is string => typeof tag === "string")
        .map((tag) => tag.trim().toLowerCase())
        .filter(Boolean),
    ),
  ).sort((a, b) => a.localeCompare(b));
  const normalized: ItemMetadata = {
    id: itemMetadata.id,
    title: itemMetadata.title,
    description: itemMetadata.description,
    type: itemMetadata.type,
    pm_format_version: normalizeItemFormatVersion(
      itemMetadata.pm_format_version,
    ),
    source_type: trimStringOrUndefined(itemMetadata.source_type),
    type_options: readCollection("type_options", () => normalizeTypeOptions(itemMetadata.type_options)),
    status: normalizedStatus,
    priority: itemMetadata.priority,
    tags,
    created_at: itemMetadata.created_at,
    updated_at: itemMetadata.updated_at,
    dependencies: readCollection("dependencies", () => sortDependencies(itemMetadata.dependencies)),
    comments: sortLogValues(itemMetadata.comments),
    notes: sortLogValues(itemMetadata.notes),
    learnings: sortLogValues(itemMetadata.learnings),
    files: readCollection("files", () => normalizeFiles(itemMetadata.files)),
    tests: readCollection("tests", () => sortTests(itemMetadata.tests)),
    test_runs: normalizeTestRunSummaries(itemMetadata.test_runs),
    docs: readCollection("docs", () => sortDocs(itemMetadata.docs)),
    deadline: emptyStringToUndefined(itemMetadata.deadline),
    reminders: readCollection("reminders", () => sortReminders(itemMetadata.reminders)),
    events: readCollection("events", () => sortEvents(itemMetadata.events)),
    closed_at: emptyStringToUndefined(itemMetadata.closed_at),
    completed_at: emptyStringToUndefined(itemMetadata.completed_at),
    assignee: trimStringOrUndefined(itemMetadata.assignee),
    claim_principal: trimStringOrUndefined(itemMetadata.claim_principal),
    source_owner: trimStringOrUndefined(itemMetadata.source_owner),
    author: emptyStringToUndefined(itemMetadata.author),
    estimated_minutes: itemMetadata.estimated_minutes,
    acceptance_criteria: itemMetadata.acceptance_criteria ?? undefined,
    deferred_fields: normalizeDeferredFields(itemMetadata.deferred_fields),
    design: itemMetadata.design ?? undefined,
    external_ref: itemMetadata.external_ref ?? undefined,
    definition_of_ready: trimStringOrUndefined(
      itemMetadata.definition_of_ready,
    ),
    order: itemMetadata.order,
    goal: trimStringOrUndefined(itemMetadata.goal),
    objective: trimStringOrUndefined(itemMetadata.objective),
    value: trimStringOrUndefined(itemMetadata.value),
    impact: trimStringOrUndefined(itemMetadata.impact),
    outcome: trimStringOrUndefined(itemMetadata.outcome),
    why_now: trimStringOrUndefined(itemMetadata.why_now),
    parent: trimStringOrUndefined(itemMetadata.parent),
    reviewer: trimStringOrUndefined(itemMetadata.reviewer),
    risk: itemMetadata.risk ?? undefined,
    confidence: normalizeConfidenceValue(itemMetadata.confidence),
    sprint: trimStringOrUndefined(itemMetadata.sprint),
    release: trimStringOrUndefined(itemMetadata.release),
    blocked_by: trimStringOrUndefined(itemMetadata.blocked_by),
    blocked_reason: trimStringOrUndefined(itemMetadata.blocked_reason),
    unblock_note: trimStringOrUndefined(itemMetadata.unblock_note),
    reporter: trimStringOrUndefined(itemMetadata.reporter),
    severity: normalizeSeverityValue(itemMetadata.severity),
    environment: trimStringOrUndefined(itemMetadata.environment),
    repro_steps: trimStringOrUndefined(itemMetadata.repro_steps),
    resolution: trimStringOrUndefined(itemMetadata.resolution),
    expected_result: trimStringOrUndefined(itemMetadata.expected_result),
    actual_result: trimStringOrUndefined(itemMetadata.actual_result),
    affected_version: trimStringOrUndefined(itemMetadata.affected_version),
    fixed_version: trimStringOrUndefined(itemMetadata.fixed_version),
    component: trimStringOrUndefined(itemMetadata.component),
    regression: itemMetadata.regression,
    customer_impact: trimStringOrUndefined(itemMetadata.customer_impact),
    close_reason: emptyStringToUndefined(itemMetadata.close_reason),
    plan_mode: trimStringOrUndefined(
      itemMetadata.plan_mode,
    ) as ItemMetadata["plan_mode"],
    plan_scope: trimStringOrUndefined(itemMetadata.plan_scope),
    plan_harness: trimStringOrUndefined(
      itemMetadata.plan_harness,
    ) as ItemMetadata["plan_harness"],
    plan_resume_context: trimStringOrUndefined(
      itemMetadata.plan_resume_context,
    ),
    plan_steps: normalizePlanSteps(itemMetadata.plan_steps),
    plan_decisions: normalizePlanDecisions(itemMetadata.plan_decisions),
    plan_discoveries: normalizePlanDiscoveries(itemMetadata.plan_discoveries),
    plan_validation: normalizePlanValidation(itemMetadata.plan_validation),
  };
  copyExtensionItemMetadataFields(normalized, itemMetadata);
  coerceNormalizedRuntimeFields(normalized, runtimeContext);
  assertNormalizedUnknownFields(normalized, runtimeContext);
  deleteUndefinedFields(normalized as unknown as Record<string, unknown>);
  return normalized;
}

function orderItemMetadata(
  itemMetadata: ItemMetadata,
): Record<string, unknown> {
  return orderObject(
    itemMetadata as unknown as Record<string, unknown>,
    ITEM_METADATA_KEY_ORDER,
  );
}

function findJsonObjectEnd(content: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < content.length; i += 1) {
    const char = content[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{") {
      depth += 1;
      continue;
    }
    if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }

  return -1;
}

/** Implements split front matter for the public runtime surface of this module. */
export function splitFrontMatter(content: string): {
  frontMatter: string;
  body: string;
} {
  if (!content.startsWith("{")) {
    return { frontMatter: "", body: content };
  }
  const end = findJsonObjectEnd(content);
  if (end < 0) {
    return { frontMatter: "", body: content };
  }
  const frontMatter = content.slice(0, end + 1);
  const body = content.slice(end + 1).replace(/^\r?\n+/, "");
  return { frontMatter, body };
}

function stripLeadingYamlDocument(content: string): {
  content: string;
  stripped: boolean;
} {
  const normalizedContent =
    content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const opener = normalizedContent.match(/^[ \t]*---[ \t]*(?:\r?\n|$)/);
  if (!opener) {
    return { content: normalizedContent, stripped: false };
  }

  let cursor = opener[0].length;
  while (cursor < normalizedContent.length) {
    const nextNewline = normalizedContent.indexOf("\n", cursor);
    const lineEnd = nextNewline === -1 ? normalizedContent.length : nextNewline;
    const line = normalizedContent.slice(cursor, lineEnd).replace(/\r$/, "");
    const afterLine = nextNewline === -1 ? lineEnd : lineEnd + 1;
    if (line.trim() === "---") {
      return {
        content: normalizedContent.slice(afterLine).replace(/^\s+/, ""),
        stripped: true,
      };
    }
    cursor = afterLine;
  }

  return { content: normalizedContent, stripped: false };
}

function normalizeParsedItemMetadata(
  itemMetadata: ItemMetadata,
  options: Pick<
    ItemDocumentFormatOptions,
    "schema" | "extensionFieldNames" | "onWarning"
  >,
): ItemMetadata {
  return normalizeItemMetadata(itemMetadata, {
    ...options,
    onWarning: undefined,
  });
}

/**
 * The item as a writer takes it up, before any edit, so that its history records the change. An older layout can hold
 * the text of an item in a metadata field `body`, as the output of `get` stored as front matter does. The current file
 * keeps the text under that name, so a string there that repeats the text, or stands where there is none, becomes the
 * text. Reads leave it where the recorded history has it. A writer that starts from an edited document passes the item
 * as it was, because an edit can empty the text or the field.
 */
export function withItemText(document: ItemDocument, unedited: ItemDocument = document): ItemDocument {
  const { body: field, ...metadata } = document.metadata as ItemMetadata & { body?: unknown };
  const held = (unedited.metadata as { body?: unknown }).body;
  if (typeof field !== "string" || typeof held !== "string") return document;
  const [text, own] = [normalizeBody(held), normalizeBody(unedited.body)];
  if (own !== "" && text !== "" && own !== text) return document;
  return { metadata: metadata as ItemMetadata, body: own === "" ? normalizeBody(field) : document.body };
}

/** Refuse metadata that holds a value under a name the item file uses itself, which would be lost or read back as the item. */
export function assertNoItemFileKey(metadata: ItemMetadata): void {
  const reserved = ITEM_FILE_KEYS.find((name) => Object.hasOwn(metadata, name));
  if (reserved === undefined) return;
  throw new PmCliError(`The item file reserves the name ${reserved}, so it has no place for the value ${metadata.id} holds under that name. No changes were made.`, EXIT_CODE.USAGE, { code: "invalid_argument_value", field: reserved });
}

function parseJsonMarkdownItemDocument(
  content: string,
  runtimeContext?: RuntimeSchemaValidationContext,
  options: Pick<
    ItemDocumentFormatOptions,
    "schema" | "extensionFieldNames" | "onWarning" | "requireSupportedFormat"
  > = {},
): ItemDocument {
  const normalized = stripLeadingYamlDocument(content);
  if (normalized.stripped) {
    options.onWarning?.("json_markdown_leading_yaml_frontmatter_ignored");
  }
  const { frontMatter, body } = splitFrontMatter(normalized.content);
  if (!frontMatter) {
    const trimmed = content.trimStart();
    if (trimmed.startsWith("{")) {
      documentSyntaxError(
        "json_markdown",
        "JSON front matter is not valid JSON",
      );
    }
    documentSyntaxError(
      "json_markdown",
      "JSON Markdown item document is missing JSON front matter",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(frontMatter);
  } catch {
    documentSyntaxError("json_markdown", "JSON front matter is not valid JSON");
  }
  assertSupportedItemFormat(parsed, options.requireSupportedFormat);
  assertValidItemMetadata(parsed, runtimeContext);

  return {
    metadata: normalizeParsedItemMetadata(parsed, options),
    body: normalizeBody(body),
  };
}

function parseToonItemDocument(
  content: string,
  runtimeContext?: RuntimeSchemaValidationContext,
  options: Pick<
    ItemDocumentFormatOptions,
    "schema" | "extensionFieldNames" | "onWarning" | "requireSupportedFormat"
  > = {},
): ItemDocument {
  let parsed: unknown;
  try {
    // decodeToonItemContent transparently recovers documents that the upstream
    // strict decoder rejects (bracketed-token-then-colon inside a quoted value;
    // see toon-decode.ts). The recovery is lossless, so it stays silent rather
    // than emitting a per-read warning that would perpetually flip pm health
    // red for legacy files. The behavior is pinned by toon-decode.spec.ts.
    parsed = decodeToonItemContent(content).value;
  } catch {
    documentSyntaxError("toon", "TOON item document is not valid TOON");
  }
  assertItemMetadataCondition(
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed),
    "TOON item document must be an object",
  );
  const record = parsed as Record<string, unknown>;
  assertSupportedItemFormat(
    Object.prototype.hasOwnProperty.call(record, "front_matter") ? record.front_matter : record,
    options.requireSupportedFormat,
  );
  if (
    !REQUIRED_STRING_FIELDS.some((fieldName) =>
      Object.prototype.hasOwnProperty.call(record, fieldName),
    ) &&
    !Object.prototype.hasOwnProperty.call(record, "front_matter")
  ) {
    documentSyntaxError(
      "toon",
      "TOON input does not have the shape of an item document",
    );
  }

  if (Object.prototype.hasOwnProperty.call(record, "front_matter")) {
    assertValidItemMetadata(record.front_matter, runtimeContext);
    assertItemMetadataCondition(
      record.body === undefined || typeof record.body === "string",
      "TOON item document body must be a string",
    );
    return {
      metadata: normalizeParsedItemMetadata(record.front_matter, options),
      body: normalizeBody(typeof record.body === "string" ? record.body : ""),
    };
  }

  const { body, ...itemMetadataRecord } = record;
  assertItemMetadataCondition(
    body === undefined || typeof body === "string",
    "TOON item document body must be a string",
  );
  assertValidItemMetadata(itemMetadataRecord, runtimeContext);
  return {
    metadata: normalizeParsedItemMetadata(itemMetadataRecord, options),
    body: normalizeBody(typeof body === "string" ? body : ""),
  };
}

function serializeJsonMarkdownItemDocument(
  document: ItemDocument,
  options: Pick<
    ItemDocumentFormatOptions,
    "schema" | "extensionFieldNames" | "onWarning"
  > = {},
): string {
  const normalizedMetadata = normalizeItemMetadata(document.metadata, options);
  const orderedMetadata = orderItemMetadata(normalizedMetadata);
  const normalizedBody = normalizeBody(document.body ?? "");
  // Persisted item text is refused in every format, not only before TOON encoding.
  assertWellFormedItemText(
    JSON.parse(JSON.stringify(orderedMetadata)) as Record<string, unknown>,
  );
  assertWellFormedItemText({ body: normalizedBody });
  const serializedMetadata = JSON.stringify(orderedMetadata, null, 2);
  if (!normalizedBody) {
    return `${serializedMetadata}\n`;
  }
  return `${serializedMetadata}\n\n${normalizedBody}\n`;
}

/** A high surrogate without a following low surrogate, or a low surrogate without a preceding high one. */
const LONE_SURROGATE_PATTERN = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

/**
 * Locate the first string in the payload, at any depth and including object
 * keys, that is not well-formed UTF-16 (an unpaired surrogate), returning its
 * dotted path and code-unit index. The payload is a JSON clone, so it is
 * finite and acyclic.
 */
function findIllFormedItemText(
  value: unknown,
  path: string,
): IllFormedItemText | null {
  if (typeof value === "string") return illFormedText(value, path);
  if (value === null || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    return firstIllFormed(value.map((entry, position) => () => findIllFormedItemText(entry, `${path}[${position}]`)));
  }
  return firstIllFormed(
    Object.entries(value).map(([key, entry]) => () => {
      const childPath = path ? `${path}.${key}` : key;
      return illFormedText(key, `${childPath} (key)`) ?? findIllFormedItemText(entry, childPath);
    }),
  );
}

/** One ill-formed string located inside the encodable payload. */
interface IllFormedItemText {
  path: string;
  index: number;
}

/** Report the first lone surrogate in one string, or null when it is well-formed. */
function illFormedText(text: string, path: string): IllFormedItemText | null {
  const index = text.search(LONE_SURROGATE_PATTERN);
  return index < 0 ? null : { path, index };
}

/** Run the probes in order and return the first hit. */
function firstIllFormed(probes: ReadonlyArray<() => IllFormedItemText | null>): IllFormedItemText | null {
  for (const probe of probes) {
    const found = probe();
    if (found !== null) return found;
  }
  return null;
}

/**
 * Refuse ill-formed persisted item text before an encoder throws an untyped
 * TypeError. A lone surrogate usually comes from a JSON `\\ud83d` escape or
 * from truncating a string between the two halves of an emoji (Sentry
 * PM-CLI-3H). Naming the field and index keeps the refusal actionable.
 */
function assertWellFormedItemText(payload: Record<string, unknown>): void {
  const found = findIllFormedItemText(payload, "");
  if (found === null) return;
  throw new PmCliError(
    `Item field ${found.path} contains an unpaired surrogate code unit at index ${found.index}; persisted item text requires well-formed Unicode.`,
    EXIT_CODE.USAGE,
    {
      code: "text_unpaired_surrogate",
      field: found.path,
      required: "Provide well-formed UTF-16 text: keep emoji and other astral characters whole and avoid lone \\uD800-\\uDFFF JSON escapes.",
      why: "Persisted item text must remain well-formed in every supported format; a lone surrogate can cause an unclassified encoder fault.",
      nextSteps: [
        `Repair the ${found.path} value (for example String.prototype.toWellFormed() or re-truncate on a character boundary) and retry.`,
        "Run pm <command> --help --json to review the text fields the command accepts.",
      ],
    },
  );
}

function serializeToonItemDocument(
  document: ItemDocument,
  options: Pick<
    ItemDocumentFormatOptions,
    "schema" | "extensionFieldNames" | "onWarning"
  > = {},
): string {
  assertNoItemFileKey(document.metadata);
  const normalizedMetadata = normalizeItemMetadata(document.metadata, options);
  const orderedMetadata = orderItemMetadata(normalizedMetadata);
  const normalizedBody = normalizeBody(document.body ?? "");
  const payload: Record<string, unknown> = {
    ...orderedMetadata,
    body: normalizedBody,
  };
  const encodablePayload = JSON.parse(JSON.stringify(payload)) as Record<
    string,
    unknown
  >;
  assertWellFormedItemText(encodablePayload);
  const serialized = encodeToon(encodablePayload);
  let decoded: unknown;
  try {
    decoded = decodeToonItemContent(serialized).value;
  } catch (error: unknown) {
    throw new PmCliError(
      "Refusing to persist a TOON item document that the configured decoder cannot read back.",
      EXIT_CODE.GENERIC_FAILURE,
      {
        code: "item_document_roundtrip_failed",
        reason: "encode_decode_error",
        format: "toon",
        required:
          "Upgrade or repair the TOON codec before retrying the mutation; no item bytes were written.",
        why: error instanceof Error ? error.message : String(error),
      },
    );
  }
  if (!isDeepStrictEqual(decoded, encodablePayload)) {
    const decodedRecord =
      typeof decoded === "object" && decoded !== null && !Array.isArray(decoded)
        ? (decoded as Record<string, unknown>)
        : {};
    const field =
      Object.keys(encodablePayload).find(
        (key) => !isDeepStrictEqual(encodablePayload[key], decodedRecord[key]),
      ) ?? "document";
    throw new PmCliError(
      `Refusing to persist a lossy TOON item document; round-trip mismatch at field "${field}".`,
      EXIT_CODE.GENERIC_FAILURE,
      {
        code: "item_document_roundtrip_failed",
        reason: "encode_decode_mismatch",
        format: "toon",
        field,
        required:
          "Upgrade or repair the TOON codec before retrying the mutation; no item bytes were written.",
        why: "The encoded document decoded to a value different from the canonical item payload.",
      },
    );
  }
  return `${serialized}\n`;
}

/** Implements parse item document for the public runtime surface of this module. */
export function parseItemDocument(
  content: string,
  options: ItemDocumentFormatOptions = {},
): ItemDocument {
  const conflictMarker = findFirstMergeConflictMarker(content);
  if (conflictMarker) {
    throw new PmCliError(
      `Merge conflict markers detected in item document at line ${conflictMarker.line} (${conflictMarker.marker}). Resolve <<<<<<< ======= >>>>>>> markers and retry.`,
      EXIT_CODE.GENERIC_FAILURE,
      {
        code: "merge_conflict_markers_detected",
        reason: "merge_conflict",
        required:
          "Resolve merge-conflict markers in the item file before parsing or mutation commands.",
        why: "Partially merged documents can corrupt item metadata and history integrity.",
        examples: ["git status", "git add <resolved-file> && git commit"],
        nextSteps: [
          "Resolve conflicts, save the file, then rerun the pm command.",
        ],
      },
    );
  }
  // Checking the document and normalizing it both need the schema.
  const resolved = withResolvedItemSchema(options);
  const runtimeContext = resolveRuntimeSchemaValidationContext(resolved);
  return (resolved.format ?? "toon") === "toon"
    ? parseToonItemDocument(content, runtimeContext, resolved)
    : parseJsonMarkdownItemDocument(content, runtimeContext, resolved);
}

/** Implements serialize item document for the public runtime surface of this module. */
export function serializeItemDocument(
  document: ItemDocument,
  options: ItemDocumentFormatOptions = {},
): string {
  const format = options.format ?? "toon";
  return format === "toon"
    ? serializeToonItemDocument(document, options)
    : serializeJsonMarkdownItemDocument(document, options);
}

/** Implements canonical document for the public runtime surface of this module. */
export function canonicalDocument(
  document: ItemDocument,
  options: Pick<
    ItemDocumentFormatOptions,
    "schema" | "extensionFieldNames" | "onWarning"
  > = {},
): ItemDocument {
  return {
    metadata: normalizeItemMetadata(document.metadata, options),
    body: normalizeBody(document.body ?? ""),
  };
}

/** Public contract for test only item format, shared by SDK and presentation-layer consumers. */
export const _testOnlyItemFormat = {
  buildKnownItemMetadataKeys,
  firstNonZeroComparison,
  normalizeBody,
  normalizePlanDecisions,
  normalizePlanDiscoveries,
  normalizePlanStepDocs,
  normalizePlanStepFiles,
  normalizePlanStepLinks,
  normalizePlanSteps,
  normalizePlanStepTests,
  normalizePlanValidation,
  normalizeTestRunSummaries,
  normalizeTypeOptions,
  runtimeFieldRequiredForType,
  sortTests,
};
