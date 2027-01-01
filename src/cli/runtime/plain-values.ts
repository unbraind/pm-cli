/**
 * @module cli/runtime/plain-values
 *
 * Admits `--output-format plain` before a command runs (pm-gh1956): a script goes on with
 * what is printed, so a call that cannot print it changes nothing and prints nothing. Only
 * commands whose every result is rows of items or one item are admitted.
 */
import type { Command } from "commander";
import { writesOneItem } from "../../sdk/cli-contracts/tool-schema.js";
import { assertItemWriteFields, plainOutputConflict, plainOutputUnsupported, readPlainFields } from "../../sdk/output/plain-values.js";
import { setPlainFields } from "../../sdk/cli-contracts/registration-helpers.js";

type ShapingOption = [key: string, flag: string];

/** Options of every command that shape the output in another way. */
const OUTPUT_OPTIONS: readonly ShapingOption[] = [
  ["json", "--json"], ["lean", "--lean"], ["quiet", "--quiet"], ["idOnly", "--id-only"], ["fullChangedFields", "--full-changed-fields"], ["changedFields", "--no-changed-fields"], ["tokenAccounting", "--token-accounting"],
  ["outputLimit", "--output-limit"], ["outputBudget", "--output-budget"], ["outputSession", "--output-session"], ["outputCursor", "--output-cursor"], ["outputRowContract", "--output-row-contract"],
];

/** Options of a read that shape its rows, or bound them by another measure than their number. A write can have a field of the same name. */
const READ_OPTIONS: readonly ShapingOption[] = [
  ["format", "--format"], ["stream", "--stream"], ["tree", "--tree"], ["count", "--count"], ["for", "--for"], ["tokenBudget", "--token-budget"], ["token_budget", "--token_budget"],
  ["fields", "--fields"], ["full", "--full"], ["compact", "--compact"], ["brief", "--brief"], ["depth", "--depth"],
];

/** An option of a claim that states its outcome beside the item. */
const CLAIM_OPTIONS: readonly ShapingOption[] = [["ifAvailable", "--if-available"]];

/** The reads of rows of items, which project the fields they are asked for. */
const ROW_READS = /^(?:list(?:-.+)?|search)$/u;

/** The reads of one item. */
const ITEM_READS: ReadonlySet<string> = new Set(["get", "next"]);

/** Whether the caller typed an option, on the command or on one above it, rather than left its default. */
function isTyped(command: Command, key: string): boolean {
  for (let scope: Command | null = command; scope; scope = scope.parent) if (scope.getOptionValueSource(key) === "cli") return true;
  return false;
}

/** Whether a command of pm writes one item. A restore can also write the documents of the workspace. */
const isItemWrite = (commandPath: string): boolean => commandPath !== "restore" && writesOneItem(commandPath.replaceAll(" ", "-"));

/** Check the command and its other options, and let a read fetch just the named fields. */
function admitPlainFields(command: Command, commandPath: string, fields: readonly string[]): void {
  const writes = isItemWrite(commandPath);
  const readsRows = ROW_READS.test(commandPath);
  if (!writes && !readsRows && !ITEM_READS.has(commandPath)) throw plainOutputUnsupported(commandPath);
  const shaping = [...OUTPUT_OPTIONS, ...(writes ? [] : READ_OPTIONS), ...(commandPath === "claim" ? CLAIM_OPTIONS : [])].filter(([key]) => isTyped(command, key)).map(([, flag]) => flag);
  // No row at all is no answer a script could tell from an empty result.
  if (readsRows && Number(command.opts().limit) === 0) shaping.push("--limit 0");
  if (shaping.length > 0) throw plainOutputConflict(shaping);
  if (writes) assertItemWriteFields(fields);
  else if (commandPath !== "next") command.setOptionValueWithSource("fields", fields.join(","), "cli");
}

/** Take plain output out of the options every later step reads as an encoding, and keep its fields for the printer. */
export function admitPlainValues(command: Command, commandPath: string): void {
  const fields = readPlainFields(command.optsWithGlobals<{ outputInclude?: string }>().outputInclude ?? "id");
  admitPlainFields(command, commandPath, fields);
  let root = command;
  while (root.parent) root = root.parent;
  root.setOptionValueWithSource("outputFormat", undefined, "default");
  root.setOptionValueWithSource("outputInclude", undefined, "default");
  setPlainFields(root, fields.join(","));
}
