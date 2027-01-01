/**
 * @module cli/runtime/plain-values
 *
 * Admits `--output-format plain` before a command runs (pm-gh1956): a script goes on with
 * what is printed, so a call that cannot print it changes nothing and prints nothing. Only
 * commands whose every result is rows of items or one item are admitted.
 */
import type { Command } from "commander";
import { writesOneItem } from "../../sdk/cli-contracts/tool-schema.js";
import { assertItemWriteFields, readPlainFields } from "../../sdk/output/plain-values.js";
import { EXIT_CODE, PmCliError } from "../../sdk/runtime-primitives.js";

/** Options that shape the output in another way, or bound it by another measure than rows. */
const SHAPING_OPTIONS: ReadonlyArray<[key: string, flag: string]> = [
  ["json", "--json"], ["lean", "--lean"], ["quiet", "--quiet"], ["idOnly", "--id-only"], ["fullChangedFields", "--full-changed-fields"], ["changedFields", "--no-changed-fields"], ["tokenAccounting", "--token-accounting"],
  ["outputLimit", "--output-limit"], ["outputBudget", "--output-budget"], ["outputSession", "--output-session"], ["outputCursor", "--output-cursor"], ["outputRowContract", "--output-row-contract"],
  ["format", "--format"], ["stream", "--stream"], ["count", "--count"], ["for", "--for"], ["tokenBudget", "--token-budget"], ["fields", "--fields"], ["full", "--full"], ["compact", "--compact"], ["brief", "--brief"], ["depth", "--depth"],
];

/** The reads of rows of items, which project the fields they are asked for. */
const ROW_READS = /^(?:list(?:-.+)?|search)$/u;

/** The reads of one item. */
const ITEM_READS: ReadonlySet<string> = new Set(["get", "next"]);

/** What `pm get` states beside the item, which is no field of it. */
const BESIDE_ITEM: ReadonlySet<string> = new Set(["item_hash"]);

/** Whether the caller typed an option, on the command or on one above it, rather than left its default. */
function isTyped(command: Command, key: string): boolean {
  for (let scope: Command | null = command; scope; scope = scope.parent) if (scope.getOptionValueSource(key) === "cli") return true;
  return false;
}

/** Check the command and its other options, and let a read fetch just the named fields. */
function admitPlainFields(command: Command, commandPath: string, fields: readonly string[]): void {
  const writes = writesOneItem(commandPath.replaceAll(" ", "-"));
  const readsRows = ROW_READS.test(commandPath);
  if (!writes && !readsRows && !ITEM_READS.has(commandPath)) {
    throw new PmCliError(`--output-format plain does not work with pm ${commandPath}.`, EXIT_CODE.USAGE, {
      code: "plain_output_unsupported",
      required: "Use it with pm list, search, get and next, or with a command that writes one item, such as create or close.",
    });
  }
  const shaping = SHAPING_OPTIONS.filter(([key]) => isTyped(command, key)).map(([, flag]) => flag);
  if (shaping.length > 0) {
    throw new PmCliError(`--output-format plain cannot be combined with ${shaping.join(", ")}.`, EXIT_CODE.USAGE, { code: "plain_output_conflict", required: `Leave out ${shaping.join(", ")}.` });
  }
  if (writes) assertItemWriteFields(fields);
  // With a field beside the item the whole answer is read, which a projection of the item would cut.
  if (readsRows || (commandPath === "get" && !fields.some((field) => BESIDE_ITEM.has(field)))) command.setOptionValueWithSource("fields", fields.join(","), "cli");
}

/** Take plain output out of the options every later step reads as an encoding, and hand its fields to the printer. */
export function admitPlainValues(command: Command, commandPath: string): void {
  const fields = readPlainFields(command.optsWithGlobals<{ outputInclude?: string }>().outputInclude ?? "id");
  admitPlainFields(command, commandPath, fields);
  let root = command;
  while (root.parent) root = root.parent;
  root.setOptionValueWithSource("outputFormat", undefined, "default");
  root.setOptionValueWithSource("outputInclude", undefined, "default");
  root.setOptionValueWithSource("plainFields", fields.join(","), "cli");
}
