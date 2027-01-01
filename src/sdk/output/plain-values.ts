/**
 * @module sdk/output/plain-values
 *
 * Prints the bare values of a result for shell scripts (`--output-format plain`, pm-gh1956):
 * one line for each row, a tab between fields, no labels and no quotes.
 */
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";

/** Fields each write of one item states about it, so that a script always gets a value. */
const ITEM_WRITE_FIELDS: readonly string[] = ["id", "status"];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The refusal of a command that cannot answer with plain values, before it runs. */
export function plainOutputUnsupported(command: string): PmCliError {
  return new PmCliError(`--output-format plain does not work with pm ${command}.`, EXIT_CODE.USAGE, {
    code: "plain_output_unsupported",
    required: "Use it with pm list, search, get and next, or with a command of pm that writes one item, such as create or close.",
    nextSteps: ["Use --json for the answer of any other command, also where a package answers in place of pm."],
  });
}

/** The refusal of options that shape the output in another way. */
export function plainOutputConflict(flags: readonly string[]): PmCliError {
  return new PmCliError(`--output-format plain cannot be combined with ${flags.join(", ")}.`, EXIT_CODE.USAGE, { code: "plain_output_conflict", required: `Leave out ${flags.join(", ")}.` });
}

/** Read the fields plain output prints, in their order. */
export function readPlainFields(value: string): string[] {
  const fields = value.split(",").map((field) => field.trim());
  if (fields.some((field) => field.length === 0)) {
    throw new PmCliError("Plain output needs the names of its fields, separated by commas.", EXIT_CODE.USAGE, {
      code: "plain_fields_invalid",
      required: "Name at least one field, as in --output-include id,title, or leave it out for the id.",
    });
  }
  return fields;
}

/** Refuse a field that a write of one item does not state, before anything is written. */
export function assertItemWriteFields(fields: readonly string[]): void {
  const unknown = fields.filter((field) => !ITEM_WRITE_FIELDS.includes(field));
  if (unknown.length === 0) return;
  throw new PmCliError(`A command that writes an item prints only ${ITEM_WRITE_FIELDS.join(" and ")}, not ${unknown.join(", ")}.`, EXIT_CODE.USAGE, {
    code: "plain_field_unknown",
    required: `Name ${ITEM_WRITE_FIELDS.join(" or ")} here.`,
    nextSteps: ["Read other fields afterwards with pm get <id> --output-format plain --output-include <field>."],
  });
}

const CONTROL_NAMES: Readonly<Record<string, string>> = { "\t": "\\t", "\n": "\\n", "\r": "\\r" };

/** Replace the control characters of a text, which end a line or steer a terminal. */
const withoutControls = (text: string, name: (character: string, code: string) => string): string => text.replace(/\p{Cc}/gu, (character) => name(character, character.charCodeAt(0).toString(16)));

/** One value as text on one line. A list of plain values is joined by commas, anything deeper is JSON. */
function renderValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  // JSON names most control characters itself, and the rest as JSON does.
  if (typeof value === "object" && !(Array.isArray(value) && value.every((entry) => typeof entry !== "object"))) return withoutControls(JSON.stringify(value), (_character, code) => `\\u${code.padStart(4, "0")}`);
  return withoutControls(Array.isArray(value) ? value.join(",") : String(value), (character, code) => CONTROL_NAMES[character] ?? `\\x${code.padStart(2, "0")}`);
}

/** Find a field of a record by its dotted path, among its own fields only. A name that holds a dot goes first. */
function findField(record: unknown, field: string): { value: unknown } | undefined {
  if (!isRecord(record)) return undefined;
  if (Object.hasOwn(record, field)) return { value: record[field] };
  const dot = field.indexOf(".");
  return dot > 0 && Object.hasOwn(record, field.slice(0, dot)) ? findField(record[field.slice(0, dot)], field.slice(dot + 1)) : undefined;
}

const ITEM_PREFIX = "item.";

/** A field of a row. A search keeps the `item.` in front of a field as part of its name, a list leaves it out. */
const readRowField = (row: unknown, field: string): unknown => (findField(row, field) ?? (field.startsWith(ITEM_PREFIX) ? findField(row, field.slice(ITEM_PREFIX.length)) : undefined))?.value;

/**
 * A field of one record. Behind `item.` it is one of the item, or one of the parts `pm get` states beside it,
 * but never the hash of the revision, which an item can have a field of the same name for. Without it, what
 * stands beside the item goes first.
 */
function readRecordField(beside: Record<string, unknown>, item: unknown, field: string): unknown {
  if (!field.startsWith(ITEM_PREFIX)) return (findField(beside, field) ?? findField(item, field))?.value;
  const own = field.slice(ITEM_PREFIX.length);
  return (findField(item, own) ?? (own === "item_hash" ? undefined : findField(beside, own)))?.value;
}

const renderRow = (values: readonly unknown[]): string => `${values.map(renderValue).join("\t")}\n`;

/**
 * Render the values of the named fields. The rows of a list or a search come one per line, and one
 * without a value keeps its place as an empty cell. Any other result is one record: an item, the
 * recommended one of `pm next`, or the receipt of a write. There an empty value is refused,
 * because a script would go on with an empty variable.
 */
export function renderPlainValues(result: unknown, fields: readonly string[]): string {
  const answer = isRecord(result) ? result : {};
  if (Array.isArray(answer.items)) return answer.items.map((row) => renderRow(fields.map((field) => readRowField(row, field)))).join("");
  // What `pm next` states beside its recommendation is no field of an item.
  const isNext = Object.hasOwn(answer, "recommended");
  const { item = answer.recommended, ...rest } = answer;
  const beside = isNext ? {} : rest;
  const values = fields.map((field) => readRecordField(beside, item, field));
  const missing = fields.filter((_field, index) => renderValue(values[index]).length === 0);
  if (missing.length > 0) {
    const record = { ...beside, ...(isRecord(item) ? item : {}) };
    throw new PmCliError(`The result has no value for ${missing.join(", ")}.`, EXIT_CODE.USAGE, {
      code: "plain_field_missing",
      required: "Name fields that have a value.",
      nextSteps: [`Fields with a value: ${Object.entries(record).filter(([, value]) => renderValue(value).length > 0).slice(0, 40).map(([key]) => key).join(", ") || "none"}.`],
    });
  }
  return renderRow(values);
}

/** What a script has to know when the printed rows are not all, for the error stream; undefined when they are. */
export function describeUnprintedRows(result: unknown): string | undefined {
  if (!isRecord(result) || !Array.isArray(result.items)) return undefined;
  const { items, total, has_more: hasMore, next_cursor: cursor, completeness, warnings } = result;
  // A last page holds fewer rows than match, but none only when the call looked past them.
  const leavesOut = hasMore === true || (items.length === 0 && Number(total) > 0);
  // A list states it, a search only warns of each item it could not read.
  const isPartial = (isRecord(completeness) && completeness.status === "partial") || (Array.isArray(warnings) && warnings.some((warning) => String(warning).startsWith("item_list_")));
  const notices = [
    ...(leavesOut ? [`not all rows are printed${typeof total === "number" ? `; ${total} match` : ""}.${typeof cursor === "string" ? ` Get the next ones with --after ${cursor}.` : ""}`] : []),
    ...(isPartial ? ["some items may be missing, because they could not be read in full or have an unknown type. The command names them without --output-format plain."] : []),
  ];
  return notices.length === 0 ? undefined : notices.map((notice) => `Plain output: ${notice}`).join("\n");
}
