/**
 * @module sdk/output/plain-values
 *
 * Prints the bare values of a result for shell scripts (`--output-format plain`, pm-gh1956):
 * one line for each row, a tab between fields, no labels and no quotes.
 */
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { resolveReadRowContract } from "../output-projection.js";

/** Fields each write of one item states about it, so that a script always gets a value. */
const ITEM_WRITE_FIELDS: readonly string[] = ["id", "status"];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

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

/** The value at a dotted path of a result. The declared rows of a result name only collections it holds. */
function readPath(result: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => (Object(value) as Record<string, unknown>)[key], result);
}

/** The rows of one declared collection: its entries, a single row of its own, or a map as `key` and `value`. */
function readCollection(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.map((entry) => (isRecord(entry) ? entry : { value: entry }));
  const map = Object(value) as Record<string, unknown>;
  return typeof map.id === "string" ? [map] : Object.entries(map).map(([key, entry]) => ({ key, value: entry }));
}

/** Whether a command reads just the fields it is asked for, and refuses a name it does not know itself. */
export function projectsPlainRows(command: string): boolean {
  return /^(?:list(?:-.+)?|search)$/u.test(command);
}

/** What a result holds to print from. */
interface PrintedRows {
  rows: Record<string, unknown>[];
  /** Whether it is one record, in which a script expects every value. */
  isRecordResult: boolean;
}

/** Find the rows of a result: an item, the recommended one of `pm next`, a record, or the collections it declares. */
function readRows(command: string, result: unknown, fields: readonly string[]): PrintedRows {
  const record = isRecord(result) ? result : {};
  const { item, ...beside } = record;
  const single = isRecord(item) ? { ...beside, ...item } : command === "next" ? record.recommended : undefined;
  if (isRecord(single)) return { rows: [single], isRecordResult: true };
  const contract = command === "next" ? undefined : resolveReadRowContract(command, record);
  if (contract === undefined || contract.row_kind === "none") return { rows: [record], isRecordResult: true };
  const collections = contract.row_keys.map((path) => readCollection(readPath(record, path)));
  // A result can hold several collections with rows of their own shape, so that one without any of the fields is none that was meant.
  const meant = collections.filter((rows) => rows.some((row) => fields.some((field) => Object.hasOwn(row, field))));
  return { rows: (meant.length > 0 ? meant : collections).flat(), isRecordResult: false };
}

/** One value as text on one line. A list of plain values is joined by commas, anything deeper is JSON. */
function renderValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  const text = Array.isArray(value) && value.every((entry) => typeof entry !== "object") ? value.join(",") : typeof value === "object" ? JSON.stringify(value) : String(value);
  return text.replace(/[\t\n\r]/gu, (character) => ({ "\t": "\\t", "\n": "\\n", "\r": "\\r" })[character]!);
}

/**
 * Render the values of the named fields, one row per line. An empty value of a single record is refused,
 * because a script would go on with an empty variable, and so is a field that no row has, unless the command
 * knows it. A row of a list without a value keeps its place as an empty cell.
 */
export function renderPlainValues(command: string, result: unknown, fields: readonly string[]): string {
  const { rows, isRecordResult } = readRows(command, result, fields);
  const holds = (row: Record<string, unknown>, field: string): boolean => (isRecordResult ? renderValue(row[field]).length > 0 : Object.hasOwn(row, field));
  const missing = projectsPlainRows(command) || rows.length === 0 ? [] : fields.filter((field) => !rows.some((row) => holds(row, field)));
  if (missing.length > 0) {
    throw new PmCliError(`The result of ${command} has no value for ${missing.join(", ")}.`, EXIT_CODE.USAGE, {
      code: "plain_field_missing",
      required: "Name fields the result holds.",
      nextSteps: [isRecordResult ? `Fields with a value: ${Object.keys(rows[0]!).filter((key) => holds(rows[0]!, key)).slice(0, 40).join(", ") || "none"}.` : "Run the command without --output-format plain to see its rows."],
    });
  }
  return rows.map((row) => `${fields.map((field) => renderValue(row[field])).join("\t")}\n`).join("");
}

/** What a script has to know when the printed rows are not all, for the error stream; undefined when they are. */
export function describeUnprintedRows(result: unknown): string | undefined {
  if (!isRecord(result) || result.has_more !== true) return undefined;
  const cursor = typeof result.next_cursor === "string" ? ` Get the next ones with --after ${result.next_cursor}.` : "";
  return `Plain output: not all rows are printed${typeof result.total === "number" ? `; ${result.total} match` : ""}.${cursor}`;
}
