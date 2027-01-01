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

/** Read the fields plain output prints, in their order. The `item.` a list or a search accepts in front of a field is left out. */
export function readPlainFields(value: string): string[] {
  const fields = value.split(",").map((field) => field.trim().replace(/^item\./u, ""));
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

/** One value as text on one line. A list of plain values is joined by commas, anything deeper is JSON. */
function renderValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  const text = Array.isArray(value) && value.every((entry) => typeof entry !== "object") ? value.join(",") : typeof value === "object" ? JSON.stringify(value) : String(value);
  return text.replace(/[\t\n\r]/gu, (character) => ({ "\t": "\\t", "\n": "\\n", "\r": "\\r" })[character]!);
}

const renderRow = (row: Record<string, unknown>, fields: readonly string[]): string => `${fields.map((field) => renderValue(row[field])).join("\t")}\n`;

/**
 * Render the values of the named fields. The rows of a list or a search come one per line, and one
 * without a value keeps its place as an empty cell. Any other result is one record: an item, the
 * recommended one of `pm next`, or the receipt of a write. There a missing value is refused,
 * because a script would go on with an empty variable.
 */
export function renderPlainValues(result: unknown, fields: readonly string[]): string {
  const { item, recommended, items, ...beside } = isRecord(result) ? result : {};
  if (Array.isArray(items)) return items.map((row) => renderRow(row as Record<string, unknown>, fields)).join("");
  const found = item ?? recommended;
  const record: Record<string, unknown> = { ...beside, ...(isRecord(found) ? found : {}) };
  const missing = fields.filter((field) => renderValue(record[field]).length === 0);
  if (missing.length > 0) {
    throw new PmCliError(`The result has no value for ${missing.join(", ")}.`, EXIT_CODE.USAGE, {
      code: "plain_field_missing",
      required: "Name fields that have a value.",
      nextSteps: [`Fields with a value: ${Object.keys(record).filter((key) => renderValue(record[key]).length > 0).slice(0, 40).join(", ") || "none"}.`],
    });
  }
  return renderRow(record, fields);
}

/** What a script has to know when the printed rows are not all, for the error stream; undefined when they are. */
export function describeUnprintedRows(result: unknown): string | undefined {
  if (!isRecord(result) || !Array.isArray(result.items)) return undefined;
  const { items, total, has_more: hasMore, next_cursor: cursor } = result;
  // A last page prints fewer rows than there are in total, but never none.
  if (hasMore !== true && !(items.length === 0 && Number(total) > 0)) return undefined;
  return `Plain output: not all rows are printed${typeof total === "number" ? `; ${total} match` : ""}.${typeof cursor === "string" ? ` Get the next ones with --after ${cursor}.` : ""}`;
}
