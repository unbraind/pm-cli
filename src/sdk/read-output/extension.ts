/**
 * @module sdk/read-output/extension
 * Resolves request-local package declarations and validates their structured results.
 */
import { types } from "node:util";
import { getActiveExtensionRegistrations, hasActiveCommandHandler, isActiveImportExportCommand as isActiveImportExportHandler } from "../../core/extensions/index.js";
import type { ExtensionCommandReadOutput, RegisteredExtensionCommandDefinition } from "../../core/extensions/extension-types.js";
import { PmCliError } from "../../core/shared/errors.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { isNativeExtensionOutputCommand } from "../../core/extensions/read-output-contract.js";
import { readCompactionMarker } from "../../core/shared/text-normalization.js";
import { PM_READ_ROW_JQ_SELECTOR } from "../output-projection.js";
import { LIFECYCLE_ROOTS, NATIVE_READ_SUBCOMMANDS } from "./surfaces.js";
import { DISPATCH_NATIVE_HANDLER_RUNS, READ_OUTPUT_PAGE_REPLACED_BY_EXTENSION } from "./provenance.js";

/** Find the winning command declaration by CLI path, SDK action or receipt identity. */
export function resolveExtensionOutputCommand(command: string): RegisteredExtensionCommandDefinition | undefined {
  const canonicalPath = command.trim().toLowerCase().startsWith("extension:");
  const normalized = command.trim().toLowerCase().replace(/^extension:/u, "");
  if (isNativeExtensionOutputCommand(normalized)) return undefined;
  const commands = getActiveExtensionRegistrations()?.commands ?? [];
  const commandPath = [...commands].reverse().find((entry) => entry.command === normalized)?.command ?? (canonicalPath ? undefined : commands.find((entry) => entry.action === normalized)?.command);
  const registration = [...commands].reverse().find((entry) => entry.command === commandPath);
  return registration === undefined || isNativeExtensionOutputCommand(registration.command) || isNativeExtensionOutputCommand(registration.action) ? undefined : registration;
}

/**
 * The extension registration that owns a custom CLI path, for attributing a
 * refusal: the winning registration at that exact path, including one bound to
 * a native SDK action (which can never declare `read_output`). A native path
 * has no extension owner, and SDK dispatch of a native action is unaffected
 * (Codex review round 26 of PR #1815).
 */
export function resolveExtensionCommandOwner(command: string): RegisteredExtensionCommandDefinition | undefined {
  const normalized = command.trim().toLowerCase().replace(/^extension:/u, "");
  if (isNativeExtensionOutputCommand(normalized)) return undefined;
  const commands = getActiveExtensionRegistrations()?.commands ?? [];
  return [...commands].reverse().find((entry) => entry.command === normalized) ?? resolveExtensionOutputCommand(command);
}

/**
 * Whether the command dispatch runs for a path is an active importer's or
 * exporter's. registerImporter and registerExporter accept no `read_output`, so
 * such a command can never become a read surface; a registerCommand that
 * replaces the path is judged as itself (Codex review round 22 of PR #1815).
 */
export function isActiveImportExportCommand(command: string): boolean {
  return isActiveImportExportHandler(command.trim().toLowerCase().replace(/^extension:/u, ""));
}

/**
 * Whether the native handler runs for a CLI command path: no active extension
 * handler takes it. The native branch rules (bare `files` runs its linked-file
 * branch, `files lookup` and `files discover` their own) describe only the
 * native handler; an extension handler reads its options its own way (Codex
 * review round 22 of PR #1815). The identity the dispatcher recorded on the
 * call's options wins: a declined extension handler leaves the native action to
 * run although it is still registered (round 23), and SDK dispatch runs its own
 * handler for a native action whatever CLI extension commands are active (round 25).
 */
export function nativeHandlerRuns(command: string, options: Readonly<Record<string, unknown>>): boolean {
  const recorded: unknown = Reflect.get(options, DISPATCH_NATIVE_HANDLER_RUNS);
  return typeof recorded === "boolean" ? recorded : !hasActiveCommandHandler(command);
}

/**
 * Whether the page reaching projection is the native handler's own, unchanged:
 * no extension command produced it, no replacing handler ran, and no extension
 * hook replaced its rows. Only such a page's producer cursor may be rebuilt
 * from the rows delivered, on any pass (Codex review rounds 5-7 of PR #1869).
 */
export function readOutputPageIsNative(command: string, options: Readonly<Record<string, unknown>>): boolean {
  return (
    !command.startsWith("extension:") &&
    nativeHandlerRuns(command, options) &&
    Reflect.get(options, READ_OUTPUT_PAGE_REPLACED_BY_EXTENSION) !== true
  );
}

/** The rows a command's declared continuation pages, and the field that holds the cursor after a row. */
export interface DeclaredContinuation {
  /** Path of the one collection the command declares. */
  readonly path: string;
  /** Own field of a row whose value is the cursor after it. */
  readonly rowField: string;
}

/** How a command continues after any of its rows, where its winning registration declares it (GH-1913). */
export function resolveDeclaredContinuation(command: string): DeclaredContinuation | undefined {
  const definition = resolveExtensionReadOutput(command)?.read_output;
  return definition?.continuation === undefined ? undefined : { path: definition.row_keys[0]!, rowField: definition.continuation.row_field };
}

/** What an intent receipt says of a page whose rows a budget withheld; it stands on whole pages too. */
const WITHHELD_FOR_INTENT: ReadonlySet<unknown> = new Set(["recursive_budget_compaction", "budget_row_compaction", "budget_receipt_only"]);

/**
 * Whether pm withheld rows of this page for a budget before, by the receipts it leaves.
 * Such a page names its own way on, also for lists beside the declared one, so it gets no
 * cursor from a declaration. The page is payload, so no getter in it runs.
 */
export function carriesBudgetReceipt(page: object): boolean {
  if (Object.hasOwn(page, "output_budget_truncation")) return true;
  const slot = Object.getOwnPropertyDescriptor(page, "context_intent");
  const intent: unknown = slot?.value;
  // What a getter or a proxy says cannot be read without running it, so it counts as a cut.
  if (slot?.get !== undefined || types.isProxy(intent)) return true;
  return typeof intent === "object" && intent !== null && WITHHELD_FOR_INTENT.has(Object.getOwnPropertyDescriptor(intent, "degradation")?.value);
}

/** The cursor a declared row field holds: a string with content, which no earlier read shortened, or a whole number. */
export function declaredCursorValue(value: unknown): string | undefined {
  if (typeof value === "string") return value.length > 0 && readCompactionMarker(value) === undefined ? value : undefined;
  return Number.isSafeInteger(value) ? String(value) : undefined;
}

/** Whether an extension command says in its own words that it only reads. `read_output` alone names no reissue. */
export function declaresReadOnlyCommand(command: string): boolean {
  return resolveExtensionReadOutput(command)?.read_only === true;
}

/**
 * Whether an extension handler runs a path that is no command of pm, such as the
 * `files export` of an exporter called `files`. Its first word then says nothing about
 * it: the rows of the native command are not the rows of its result, whatever action it
 * is bound to (pm-db6kl1).
 */
export function runsCustomExtensionPath(command: string, options: Readonly<Record<string, unknown>>): boolean {
  // The verbs below package, packages and extension have spellings of their own, which the native resolver knows.
  return command.includes(" ") && !NATIVE_READ_SUBCOMMANDS.has(command) && !LIFECYCLE_ROOTS.has(command.split(" ", 1)[0]!) && !nativeHandlerRuns(command, options);
}

/** Resolve read permission only from the winning command registration. */
export function resolveExtensionReadOutput(command: string): RegisteredExtensionCommandDefinition | undefined {
  const registration = resolveExtensionOutputCommand(command);
  return registration?.read_output === undefined ? undefined : registration;
}

/**
 * Admit a handler result for a command that declares `read_output`: the result
 * must be a structured object carrying every declared row collection, before
 * any projection or `output_format` service runs. The native CLI, `PmClient.run`
 * and the extension test harness (which runs native formatOutput) share this
 * check (pm-gh1729), so a compact receipt-only result is refused in a package
 * test exactly as it is natively.
 * A command that formats a compact receipt keeps returning its rows (an empty
 * collection is valid) and lets the formatter render the receipt.
 */
export function assertExtensionReadOutputResult(
  definition: ExtensionCommandReadOutput,
  result: unknown,
): asserts result is Record<string, unknown> {
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    throw new PmCliError("Read-only extension commands must return a structured object.", EXIT_CODE.USAGE, { code: "extension_read_output_invalid" });
  }
  for (const rowPath of definition.row_keys) {
    let value: unknown = result;
    for (const segment of rowPath.split(".")) {
      value = typeof value === "object" && value !== null && Object.hasOwn(value, segment) ? Reflect.get(value, segment) : undefined;
    }
    if (value === null || typeof value !== "object") {
      throw new PmCliError(`Read-only extension result is missing declared row collection ${rowPath}.`, EXIT_CODE.USAGE, {
        code: "extension_read_output_invalid",
        required: `Return ${rowPath} as an object or array (an empty collection is valid); an output_format service renders the compact receipt from it.`,
        why: "A command that declares read_output.row_keys promises those row collections, and pm checks them before projection, budgeting or custom formatting.",
      });
    }
  }
}

/** Validate declared rows before projection and attach the host-owned row contract. */
export function attachExtensionReadOutputRows(command: string, result: unknown): unknown {
  const registration = resolveExtensionReadOutput(command);
  const definition = registration?.read_output;
  if (definition === undefined) return result;
  assertExtensionReadOutputResult(definition, result);
  return { ...result, row_contract: {
    command: `extension:${registration!.command}`,
    row_kind: definition.row_keys.length > 0 ? "collection" : "none",
    row_keys: [...definition.row_keys],
    fields: "supported",
    ...(definition.row_keys.length > 0 ? { jq_selector: PM_READ_ROW_JQ_SELECTOR } : {}),
    toon_encoding: "tabular_when_uniform",
  } };
}
