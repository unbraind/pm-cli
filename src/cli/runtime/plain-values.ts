/**
 * @module cli/runtime/plain-values
 *
 * Admits `--output-format plain` before a command runs (pm-gh1956): a script goes on with
 * what is printed, so a call that cannot print it changes nothing and prints nothing.
 */
import type { Command } from "commander";
import { writesOneItem } from "../../sdk/cli-contracts/tool-schema.js";
import { assertItemWriteFields, projectsPlainRows, readPlainFields } from "../../sdk/output/plain-values.js";
import { validateReadOutputOptions } from "../../sdk/read-output-contracts.js";
import { EXIT_CODE, PmCliError } from "../../sdk/runtime-primitives.js";

/** Options that shape the output in another way. */
const SHAPING_OPTIONS: ReadonlyArray<[key: string, flag: string]> = [
  ["json", "--json"], ["lean", "--lean"], ["quiet", "--quiet"], ["idOnly", "--id-only"], ["fullChangedFields", "--full-changed-fields"], ["changedFields", "--no-changed-fields"], ["tokenAccounting", "--token-accounting"],
  ["outputLimit", "--output-limit"], ["outputBudget", "--output-budget"], ["outputSession", "--output-session"], ["outputCursor", "--output-cursor"], ["outputRowContract", "--output-row-contract"],
  ["format", "--format"], ["stream", "--stream"], ["follow", "--follow"],
];

/** Options that choose the fields of a row, which plain output does where the command projects its rows. */
const ROW_PROJECTIONS: typeof SHAPING_OPTIONS = [["fields", "--fields"], ["full", "--full"], ["compact", "--compact"], ["brief", "--brief"]];

/** Reads that write their rows themselves as they come. */
const STREAMED_READS: ReadonlySet<string> = new Set(["events"]);

/** Whether the caller typed an option, on the command or on one above it, rather than left its default. */
function isTyped(command: Command, key: string): boolean {
  for (let scope: Command | null = command; scope; scope = scope.parent) if (scope.getOptionValueSource(key) === "cli") return true;
  return false;
}

/** Refuse plain output for a command whose result has no rows or item to print from. */
function refuseUnprintable(commandPath: string, cause?: PmCliError): never {
  throw new PmCliError(`--output-format plain does not work with pm ${commandPath}.`, EXIT_CODE.USAGE, {
    code: "plain_output_unsupported",
    required: "Use it with a command that reads rows or an item, or with one that writes one item, such as create or close.",
    ...(cause === undefined ? {} : { why: cause.message }),
  });
}

/** Check the fields against the command and its other options. A command that projects its rows reads just those. */
function admitPlainFields(command: Command, commandPath: string, include: string): string {
  const fields = readPlainFields(include);
  const shaping = [...SHAPING_OPTIONS, ...(projectsPlainRows(commandPath) ? ROW_PROJECTIONS : [])].filter(([key]) => isTyped(command, key)).map(([, flag]) => flag);
  if (shaping.length > 0) {
    throw new PmCliError(`--output-format plain cannot be combined with ${shaping.join(", ")}.`, EXIT_CODE.USAGE, { code: "plain_output_conflict", required: `Leave out ${shaping.join(", ")}.` });
  }
  if (writesOneItem(commandPath)) {
    assertItemWriteFields(fields);
    return fields.join(",");
  }
  if (STREAMED_READS.has(commandPath)) refuseUnprintable(commandPath);
  try {
    validateReadOutputOptions(commandPath, { ...command.opts(), outputInclude: include });
  } catch (error) {
    if (error instanceof PmCliError) refuseUnprintable(commandPath, error);
    throw error;
  }
  if (projectsPlainRows(commandPath)) command.setOptionValueWithSource("fields", fields.join(","), "cli");
  return fields.join(",");
}

/** Take plain output out of the options every later step reads as an encoding, and hand its fields to the printer. */
export function admitPlainValues(command: Command, commandPath: string): void {
  const { outputInclude = "id" } = command.optsWithGlobals<{ outputInclude?: string }>();
  const plainFields = admitPlainFields(command, commandPath, outputInclude);
  let root = command;
  while (root.parent) root = root.parent;
  root.setOptionValueWithSource("outputFormat", undefined, "default");
  root.setOptionValueWithSource("outputInclude", undefined, "default");
  root.setOptionValueWithSource("plainFields", plainFields, "cli");
}
