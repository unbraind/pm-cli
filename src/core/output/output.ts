/**
 * @module core/output/output
 *
 * Projects command results and renders JSON or TOON with extension ownership, budget receipts, and safe process-stream delivery.
 */
import {
  getActiveCommandContext,
  hasActiveResultReplacingHooks,
  runActiveCommandOverride,
  hasActiveRendererOverride,
  runActiveRendererOverride,
  runActiveServiceOverrideSync,
  setActiveCommandResult,
} from "../extensions/index.js";
import { types } from "node:util";
import { EXIT_CODE } from "../shared/constants.js";
import { isHostOutputSuppressed } from "./output-control.js";
import { describeUnprintedRows, readPlainFields, renderPlainValues } from "../../sdk/output/plain-values.js";
import { projectMutationResult } from "./mutation-projection.js";
import { projectLinkedTestReply } from "./linked-test-projection.js";
import { attachReadOutputContracts } from "../../sdk/context-intent-contracts.js";
import { isReadRowContract, resolveReadRowContract } from "../../sdk/output-projection.js";
import { attachOutputTokenAccounting } from "../../sdk/output-token-accounting.js";
import { propagateContextUsageServingReceipt } from "../../sdk/context-usage.js";
import {
  cliReadOutputOptions,
  isReadResultOmittedForBudget,
  resolveReadOutputEncoding,
  resolveReadOutputSurface,
} from "../../sdk/read-output-contracts.js";
import { readOutputPositionalRowPaths } from "../../sdk/read-output/positional-rows.js";
import { resolveFinalizedRowPaths } from "../../sdk/read-output/row-command.js";
import { carriesBudgetReceipt, resolveDeclaredContinuation } from "../../sdk/read-output/extension.js";
import { READ_OUTPUT_PAGE_REPLACED_BY_EXTENSION, readOutputProducerCursorSource } from "../../sdk/read-output/provenance.js";
import { resolvePmHistoryOperation } from "../../sdk/cli-contracts/command-aliases.js";
import { GET_FACET_ROOTS } from "../../sdk/query/get-facet-roots.js";
import { withDeliveredOutputRenderer } from "../../sdk/read-output-budget.js";
import { encode as encodeToon, type JsonValue } from "@toon-format/toon";
import { encodePmTableRows, projectPmTableEncodingForToon } from "../../sdk/output/table-rows.js";
import {
  projectPmBriefListEnvelope,
  projectPmBriefSearchEnvelope,
} from "../../sdk/output/list-envelope.js";
import { prepareWellFormedOutputText } from "../shared/output-unicode.js";
import type { JsonRowSizes } from "./json-row-sizes.js";

const DECLARED_PROCESS_EXIT_CODES = new Set<number>(Object.values(EXIT_CODE));

/** Legacy count aliases point to the canonical collection key carrying the same fact. */
const COLLECTION_COUNT_ALIASES = new Map([
  ["notes_count", "notes"],
  ["tests_count", "tests"],
]);

/** Host output controls shared by command execution and extension rendering. */
export interface OutputOptions {
  /** Select JSON explicitly; otherwise use the host default format. */
  json?: boolean;
  /** Suppress process output while retaining the active command result. */
  quiet?: boolean;
  /** When true, mutation results drop the verbose changed_fields array (keeps changed_field_count). */
  noChangedFields?: boolean;
  /** When true, preserve the legacy full mutation envelope and changed-fields array. */
  fullChangedFields?: boolean;
  /** When true, single-item mutation results print only id and status. */
  idOnly?: boolean;
  /** Comma-separated fields whose bare values `--output-format plain` prints in place of the result. */
  plainFields?: string;
  /** When true, JSON output omits null, undefined, and empty containers recursively. */
  lean?: boolean;
  /** Attach a bounded receipt for the emitted output before the receipt itself. */
  tokenAccounting?: boolean;
  /** Canonical comma-separated fields or sections retained in read output. */
  outputInclude?: string;
  /** Canonical maximum row count retained in read output. */
  outputLimit?: string;
  /** Canonical estimated-token ceiling for read output. */
  outputBudget?: string;
  /** Canonical renderer encoding for read output. */
  outputFormat?: "toon" | "json";
  /** Caller-carried cross-call budget and served-item state. */
  outputSession?: string;
  /** Opaque budget-compaction continuation cursor. */
  outputCursor?: string;
  /** Include machine-readable row location and row-encoding metadata. */
  outputRowContract?: boolean;
  /** Fallback output format used when callers do not provide an override. */
  defaultOutputFormat?: "toon" | "json";
  /** Command identity used to resolve read contracts and extension overrides. */
  command?: string;
  /** Positional arguments passed to the output service override. */
  commandArgs?: string[];
  /** Command options merged with active invocation options for output contracts. */
  commandOptions?: Record<string, unknown>;
  /** Tracker root supplied to the output service override. */
  pmRoot?: string;
}

interface NodeLikeError {
  code?: string;
}

const NATIVE_OUTPUT_MARKER = "__pm_native_output";

let streamErrorHandlersInstalled = false;
type OutputStreamTarget = "stdout" | "stderr";

/** Recognize non-null object records, excluding array collections. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Record suppressed structured delivery while retaining its context-serving receipt. */
function setActiveCommandResultOmitted(source: unknown): void {
  const omitted = { read_output: { result_omitted: true } };
  propagateContextUsageServingReceipt(source, omitted);
  setActiveCommandResult(omitted);
}

/** Store the delivered object or an omission receipt when rendering takes ownership. */
function setActiveCommandDeliveryResult(
  result: unknown,
  receiptSource: unknown,
  structuredDeliveryPreserved: boolean,
): void {
  if (structuredDeliveryPreserved) {
    setActiveCommandResult(result);
    return;
  }
  setActiveCommandResultOmitted(receiptSource);
}

/** Remove the host-only native-rendering marker before publishing a result. */
function stripNativeOutputMarker<T>(result: T): T {
  if (!isPlainObject(result) || result[NATIVE_OUTPUT_MARKER] !== true) {
    return result;
  }
  const { [NATIVE_OUTPUT_MARKER]: _marker, ...rest } = result;
  return rest as T;
}

/** Recognize EPIPE without assuming the thrown value is an Error instance. */
function isBrokenPipeError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as NodeLikeError).code === "EPIPE"
  );
}

/** Treat a closed output consumer as success while preserving an existing failure. */
function markStdoutBrokenPipeExitCode(): void {
  if (
    process.exitCode === undefined ||
    process.exitCode === EXIT_CODE.SUCCESS
  ) {
    process.exitCode = EXIT_CODE.SUCCESS;
  }
}

/** Report failed diagnostic delivery without replacing a more specific exit code. */
function markStderrBrokenPipeExitCode(): void {
  if (
    process.exitCode === undefined ||
    process.exitCode === EXIT_CODE.SUCCESS
  ) {
    process.exitCode = EXIT_CODE.GENERIC_FAILURE;
  }
}

/** Apply the exit policy for the stream whose consumer closed the pipe. */
function markBrokenPipeExitCode(target: OutputStreamTarget): void {
  if (target === "stdout") {
    markStdoutBrokenPipeExitCode();
    return;
  }
  markStderrBrokenPipeExitCode();
}

/** Rethrow non-pipe stream failures asynchronously so they remain observable. */
function handleUnhandledStreamError(error: unknown): void {
  const unhandled = error instanceof Error ? error : new Error(String(error));
  setImmediate(() => {
    throw unhandled;
  });
}

/** Install process-wide pipe handling once without swallowing unrelated stream errors. */
function installStreamErrorHandlers(): void {
  if (streamErrorHandlersInstalled) {
    return;
  }
  streamErrorHandlersInstalled = true;
  process.stdout.on("error", (error: unknown) => {
    if (isBrokenPipeError(error)) {
      markBrokenPipeExitCode("stdout");
      return;
    }
    handleUnhandledStreamError(error);
  });
  process.stderr.on("error", (error: unknown) => {
    if (isBrokenPipeError(error)) {
      markBrokenPipeExitCode("stderr");
      return;
    }
    handleUnhandledStreamError(error);
  });
}

/** Write to the selected process stream; return false for a closed pipe and propagate other failures. */
function writeToStream(target: OutputStreamTarget, text: string): boolean {
  installStreamErrorHandlers();
  try {
    if (target === "stdout") {
      process.stdout.write(text);
    } else {
      process.stderr.write(text);
    }
    return true;
  } catch (error: unknown) {
    if (isBrokenPipeError(error)) {
      markBrokenPipeExitCode(target);
      return false;
    }
    throw error;
  }
}

/** Write stdout and return false when its consumer has closed the pipe. */
export function writeStdout(text: string): boolean {
  return writeToStream("stdout", text);
}

/** Write stderr and preserve diagnostic delivery failures in the process exit code. */
export function writeStderr(text: string): boolean {
  return writeToStream("stderr", text);
}

/** Quote strings as JSON while preserving scalar numbers, booleans, and null. */
function renderScalar(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (value === null) return "null";
  return JSON.stringify(value);
}

/** Indent every line of an encoded block at the enclosing TOON nesting depth. */
function indentToon(encoded: string, depth: number): string {
  const indent = "  ".repeat(depth);
  return encoded
    .split("\n")
    .map((line) => `${indent}${line}`)
    .join("\n");
}

/** Bound automatic table padding to twice the input's own-field cells before allocation. */
function isNestedTableCandidateBounded(
  rows: Record<string, unknown>[],
): boolean {
  const columns = new Set<string>();
  let presentCells = 0;
  for (const row of rows) {
    const keys = Object.keys(row);
    presentCells += keys.length;
    for (const key of keys) columns.add(key);
  }
  return rows.length * columns.size <= presentCells * 2;
}

/** A key the TOON grammar reads bare; the canonical encoder's own rule, written without the `i` flag. */
const BARE_TOON_KEY = /^[A-Za-z_][\w.]*$/u;
const TOON_NULL_ENTRY_SUFFIX = ": null";

/**
 * Spell an object key as the canonical TOON encoder does (pm-pxa8vw): a key
 * the grammar reads bare stays bare, and every other key (a colon, bracket,
 * space, quote or leading dash) takes the encoder's own quoted, escaped form,
 * so the strict decoder reads the same key back.
 */
function renderToonKey(key: string): string {
  if (BARE_TOON_KEY.test(key)) return key;
  return encodeToon({ [key]: null }).slice(0, -TOON_NULL_ENTRY_SUFFIX.length);
}

/** Render one object field while preserving nested and tabular TOON structure. */
function renderToonObjectEntry(
  key: string,
  entry: unknown,
  depth: number,
  allowNestedTable: boolean,
): string {
  const indent = "  ".repeat(depth);
  const spelledKey = renderToonKey(key);
  if (!isPlainObject(entry) && !Array.isArray(entry)) {
    return `${indent}${spelledKey}: ${renderScalar(entry)}`;
  }
  const receipt = key === "omission_receipt" ? renderToonOmissionReceipt(entry, depth) : undefined;
  if (receipt !== undefined) return receipt;
  if (Array.isArray(entry)) {
    if (entry.length === 0) return `${indent}${spelledKey}: []`;
    const expanded = indentToon(encodeToon({ [key]: entry }), depth);
    if (
      allowNestedTable &&
      entry.length >= 1 &&
      entry.every(isPlainObject) &&
      isNestedTableCandidateBounded(entry)
    ) {
      const candidates = [false, true].map(compact => {
        const table = encodePmTableRows(entry as Record<string, JsonValue>[], { compact });
        return indentToon(
          encodeToon({
            [key]: table.rows,
            [`${key}_encoding`]: projectPmTableEncodingForToon(table.encoding),
          }),
          depth,
        );
      });
      return candidates.reduce((smallest, candidate) =>
        Buffer.byteLength(candidate) < Buffer.byteLength(smallest) ? candidate : smallest,
      expanded);
    }
    return expanded;
  }
  // An empty object is a bare `key:`, as the TOON encoder writes it: `key: {}` decodes as the string "{}" (Codex
  // review round 37 of PR #1815).
  if (isPlainObject(entry) && Object.keys(entry).length === 0) {
    return `${indent}${spelledKey}:`;
  }
  return `${indent}${spelledKey}:\n${renderToonValue(entry, depth + 1)}`;
}

/**
 * Render an omission receipt in its shortest faithful TOON form: one line when
 * it reports no omission (pm-sj66lm), or the named form when every hint
 * derives from its group name (GH-1703). Undefined leaves the receipt to the
 * generic renderer; JSON always keeps the typed receipt.
 */
function renderToonOmissionReceipt(entry: unknown, depth: number): string | undefined {
  const indent = "  ".repeat(depth);
  if (isCompleteOmissionReceipt(entry)) return `${indent}omission_receipt: complete`;
  const named = isPlainObject(entry) ? projectDerivableOmissionReceipt(entry) : undefined;
  if (named === undefined) return undefined;
  const rowsText = `${indent}omission_receipt:\n${renderToonValue(entry, depth + 1)}`;
  const namedText = `${indent}omission_receipt:\n${renderToonValue(named, depth + 1)}`;
  return Buffer.byteLength(namedText) < Buffer.byteLength(rowsText) ? namedText : rowsText;
}

/**
 * A receipt whose every restore hint is one shared prefix followed by the
 * group's own name, such as `--section progress`, says the same thing as the
 * name list plus one `<name>` template. TOON renders that form when it is
 * smaller; a row whose hint is not derivable from its name, or any extra row
 * field, keeps the per-row table. JSON keeps the typed per-row form (GH-1703).
 */
function projectDerivableOmissionReceipt(
  receipt: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const groups = receipt.omitted_field_groups;
  if (!Array.isArray(groups) || groups.length === 0 || Object.hasOwn(receipt, "restore_with")) {
    return undefined;
  }
  const names: string[] = [];
  let prefix: string | undefined;
  for (const group of groups) {
    if (!isPlainObject(group) || Object.keys(group).length !== 2) return undefined;
    const { name, restore_with: restoreWith } = group;
    if (typeof name !== "string" || name.length === 0) return undefined;
    if (typeof restoreWith !== "string" || !restoreWith.endsWith(name)) return undefined;
    const groupPrefix = restoreWith.slice(0, restoreWith.length - name.length);
    if (prefix !== undefined && groupPrefix !== prefix) return undefined;
    prefix = groupPrefix;
    names.push(name);
  }
  return Object.fromEntries(
    Object.entries(receipt).flatMap(([key, value]) =>
      key === "omitted_field_groups"
        ? [[key, names], ["restore_with", `${prefix}<name>`]]
        : [[key, value]],
    ),
  );
}

/** Independent presentation policies shared by recursive value compaction. */
interface OutputCompactionPolicy {
  readonly omitDuplicateCountAliases: boolean;
  readonly preserveRowFacts: boolean;
}

/**
 * The declared row collections a compaction walks toward, addressed in
 * pagination's path grammar (`valueAtPath` in read-output-rows): an array index
 * is a numeric segment and an object-map entry its key, so `groups.0.rows`
 * names the rows of the first group (Codex review round 36 of PR #1815).
 */
interface CompactionRowScope {
  readonly paths: readonly string[];
  /** The path reached so far; undefined at the root. */
  readonly path: string | undefined;
}

/** The scope at a result's root, or none when it declares no row collection. */
function rootRowScope(paths: readonly string[]): CompactionRowScope | undefined {
  return paths.length === 0 ? undefined : { paths, path: undefined };
}

/** The scope one segment down, or none once no declared row path continues there. */
function rowScopeBelow(scope: CompactionRowScope | undefined, segment: string): CompactionRowScope | undefined {
  if (scope === undefined) return undefined;
  const path = scope.path === undefined ? segment : `${scope.path}.${segment}`;
  return scope.paths.some((declared) => declared === path || declared.startsWith(`${path}.`)) ? { paths: scope.paths, path } : undefined;
}

/** Whether the value a scope reached is a declared row collection. */
function isDeclaredRowCollection(scope: CompactionRowScope | undefined): boolean {
  return scope?.path !== undefined && scope.paths.includes(scope.path);
}

/**
 * Compact one entry of a collection. An entry that is a row of a declared
 * collection (an object-map entry as much as an array element), or any element
 * of an array a declared path runs through (its index is an address), never
 * vanishes: when everything in it
 * compacts away it stays in place as its empty shape (`{}`, `[]`, or `null`),
 * so the renderer delivers the page finalization selected, row for row, at the
 * positions and keys pagination addresses (Codex review rounds 27 and 36 of PR
 * #1815).
 */
function compactCollectionEntry(
  entry: unknown,
  policy: OutputCompactionPolicy,
  preserveEmpty: boolean,
  scope: CompactionRowScope | undefined,
  keepInPlace: boolean,
): unknown | undefined {
  const compacted = compactToonValue(entry, policy, preserveEmpty, scope);
  if (compacted !== undefined || !keepInPlace) return compacted;
  return Array.isArray(entry) ? [] : isPlainObject(entry) ? {} : null;
}

/** Preserve row cells recursively while retaining explicit lean-JSON compaction. */
function compactToonArray(
  values: unknown[],
  policy: OutputCompactionPolicy,
  preserveEmpty: boolean,
  scope?: CompactionRowScope,
): unknown[] | undefined {
  // An array has a scope only when it is a declared collection or a declared path continues through one of its
  // indexes; either way every element keeps its position.
  // Array.from visits every index, an unassigned slot included, so a declared row keeps its position.
  const compactedEntries = Array.from(values, (entry, index) =>
      compactCollectionEntry(
        entry,
        policy,
        preserveEmpty || (policy.preserveRowFacts && isPlainObject(entry)),
        rowScopeBelow(scope, String(index)),
        scope !== undefined,
      ),
    ).filter((entry): entry is unknown => entry !== undefined);
  return compactedEntries.length > 0 || preserveEmpty
    ? compactedEntries
    : undefined;
}

/** Keep sparse presentation rules shared while allowing lean JSON to retain count aliases. */
function compactToonValue(
  value: unknown,
  policy: OutputCompactionPolicy = {
    omitDuplicateCountAliases: true,
    preserveRowFacts: true,
  },
  preserveEmpty = false,
  scope?: CompactionRowScope,
): unknown | undefined {
  if (value === null) return preserveEmpty ? null : undefined;

  if (Array.isArray(value)) {
    return compactToonArray(value, policy, preserveEmpty, scope);
  }

  if (isPlainObject(value)) {
    const compacted: Array<[string, unknown]> = [];
    const rows = isDeclaredRowCollection(scope);
    const entries = Object.entries(value).filter(([key, entry]) => {
      const canonicalCount = COLLECTION_COUNT_ALIASES.get(key);
      return (
        !policy.omitDuplicateCountAliases ||
        canonicalCount === undefined ||
        !isPlainObject(value.collection_counts) ||
        entry !== value.collection_counts[canonicalCount]
      );
    });
    for (const [key, entry] of entries) {
      if (
        key === "omitted_field_groups" &&
        Array.isArray(entry) &&
        entry.length === 0
      ) {
        compacted.push([key, []]);
        continue;
      }
      // A declared keyed collection's entry is a row, kept in place as an array element is.
      const compactedEntry = compactCollectionEntry(
        entry,
        policy,
        preserveEmpty,
        rowScopeBelow(scope, key),
        rows,
      );
      if (compactedEntry !== undefined) {
        compacted.push([key, compactedEntry]);
      }
    }
    return compacted.length > 0 || preserveEmpty
      ? Object.fromEntries(compacted)
      : undefined;
  }

  return value;
}

/** Render objects recursively and arrays through the standard TOON encoder. */
function renderToonValue(value: unknown, depth: number): string {
  const indent = "  ".repeat(depth);

  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return indentToon(encodeToon(value), depth);
  }

  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    return entries
      .map(([key, entry]) =>
        renderToonObjectEntry(
          key,
          entry,
          depth,
          !Object.hasOwn(value, `${key}_encoding`) &&
            !(
              key === "checks" &&
              isPlainObject(value.verdict) &&
              value.verdict.authority === "ok"
            ),
        ),
      )
      .join("\n");
  }

  return `${indent}${renderScalar(value)}`;
}

/** Render a declared calendar result as Markdown; decline other result shapes. */
function renderDefaultMarkdownResult(value: unknown): string | null {
  if (!isPlainObject(value) || value.output_default !== "markdown") {
    return null;
  }
  if (
    typeof value.view !== "string" ||
    !Array.isArray(value.events) ||
    !Array.isArray(value.days)
  ) {
    return null;
  }
  const lines = [`# pm calendar (${value.view})`, ""];
  const summary = isPlainObject(value.summary) ? value.summary : {};
  lines.push(`- events: ${String(summary.events ?? 0)}`);
  lines.push("");
  if (value.events.length === 0) {
    lines.push("No calendar events matched the selected filters.");
    return `${lines.join("\n")}\n`;
  }
  for (const event of value.events) {
    if (!isPlainObject(event)) {
      continue;
    }
    const kind = typeof event.kind === "string" ? event.kind : "event";
    const title = typeof event.item_title === "string" ? event.item_title : "";
    const itemId = typeof event.item_id === "string" ? event.item_id : "";
    const reminderText =
      typeof event.reminder_text === "string" && event.reminder_text.length > 0
        ? ` ${event.reminder_text}`
        : "";
    lines.push(`- [${kind}] ${itemId} ${title}${reminderText}`.trim());
  }
  return `${lines.join("\n")}\n`;
}

const LEAN_READ_ENVELOPE_ECHO_KEYS = new Set([
  "filters",
  "now",
  "projection",
  "sorting",
]);

/** Row-contract path arrays the contract requires even when empty (`row_keys: []` on a read without rows). */
const ROW_CONTRACT_PATH_KEYS = ["row_keys", "continuation_row_keys"] as const;

/**
 * Put back the row contract's declared path arrays that the sparse policy
 * dropped for being empty, in their declared order, so lean JSON and TOON
 * deliver the documented `row_keys: []` of a read without rows, and an empty
 * explicit continuation set, instead of an absent key (pm-obaoqg).
 */
function restoreRowContractPathKeys(source: unknown, compacted: unknown): unknown {
  if (!isPlainObject(source) || !isPlainObject(compacted)) return compacted;
  const declared = source.row_contract;
  const kept = compacted.row_contract;
  if (!isPlainObject(declared) || !isPlainObject(kept)) return compacted;
  const dropped = ROW_CONTRACT_PATH_KEYS.filter((key) => Array.isArray(declared[key]) && !Object.hasOwn(kept, key));
  if (dropped.length === 0) return compacted;
  const restored = Object.fromEntries(
    Object.keys(declared).flatMap((key) =>
      Object.hasOwn(kept, key) ? [[key, kept[key]]] : (dropped as readonly string[]).includes(key) ? [[key, declared[key]]] : [],
    ),
  );
  return { ...compacted, row_contract: restored };
}

/** The sparse lean JSON policy: legacy count aliases stay, and row facts compact like any other value. */
const LEAN_JSON_COMPACTION_POLICY: OutputCompactionPolicy = {
  omitDuplicateCountAliases: false,
  preserveRowFacts: false,
};

/** Remove sparse values and list echoes while preserving legacy JSON count aliases and declared row positions. */
function projectLeanJsonValue(value: unknown, rowPaths: readonly string[] = []): unknown {
  const compacted = restoreRowContractPathKeys(value, compactToonValue(value, LEAN_JSON_COMPACTION_POLICY, false, rootRowScope(rowPaths)));
  if (!isPlainObject(compacted) || !Array.isArray(compacted.items)) {
    return compacted ?? null;
  }
  // A key the result declares as a row collection (an extension's filters rows) is never a request echo (Codex
  // review round 31 of PR #1815).
  const ownsRows = (key: string): boolean => rowPaths.some((rowPath) => rowPath === key || rowPath.startsWith(`${key}.`));
  const projected = Object.fromEntries(
    Object.entries(compacted).filter(
      ([key]) => !LEAN_READ_ENVELOPE_ECHO_KEYS.has(key) || ownsRows(key),
    ),
  );
  if (projected.has_more !== true) {
    delete projected.next_cursor;
  }
  return projected;
}

/** Omit only vacuous diagnostic objects on explicitly successful check rows. */
function projectEmptyCheckDetails(value: unknown): unknown {
  if (
    !isPlainObject(value) ||
    value.ok !== true ||
    !isPlainObject(value.verdict) ||
    value.verdict.authority !== "ok" ||
    !Array.isArray(value.checks)
  ) return value;
  return { ...value, checks: value.checks.map(omitEmptySuccessfulCheckDetails) };
}

/** Preserve failing, material and producer-owned diagnostics during health presentation. */
function omitEmptySuccessfulCheckDetails(check: unknown): unknown {
  if (
    !isPlainObject(check) ||
    check.ok !== true ||
    !isPlainObject(check.details) ||
    Object.keys(check.details).length !== 0
  ) return check;
  const { details: _details, ...rest } = check;
  return rest;
}

/**
 * Render a result with pm's built-in JSON or TOON formatter without invoking
 * extension overrides. SDK budget accounting uses this exact representation
 * so reported token cost describes the bytes the host emits by default.
 */
export function formatBuiltInOutput(
  result: unknown,
  format: "json" | "toon",
  lean = false,
  toon: BuiltInToonOptions = {},
): string {
  result = prepareWellFormedOutputText(result);
  if (format === "json") {
    const value = lean ? projectLeanJsonValue(result, toon.rowPaths ?? []) : result;
    return `${JSON.stringify(value, null, isBriefList(result) ? undefined : 2)}\n`;
  }
  const compactedToon = restorePositionalRows(
    result,
    restoreRequestedEmptyCollections(
      result,
      restoreRowContractPathKeys(
        result,
        compactToonValue(
          projectEmptyCheckDetails(
            projectPmBriefSearchEnvelope(projectPmBriefListEnvelope(result)),
          ),
          TOON_COMPACTION_POLICY,
          false,
          rootRowScope(toon.rowPaths ?? []),
        ),
      ),
      toon.preserveEmptyItemCollections === true,
    ),
    toon.positionalRowPaths ?? [],
  );
  return compactedToon === undefined
    ? "{}\n"
    : `${renderToonValue(compactedToon, 0)}\n`;
}

/** A brief list is written on one line. */
function isBriefList(result: unknown): boolean {
  return isPlainObject(result) && isPlainObject(result.projection) && result.projection.mode === "brief" && Array.isArray(result.items);
}

/** Length in bytes of the built-in JSON text of a result, {@link formatBuiltInOutput} without `lean`, from the sizes of its rows; undefined when they do not give it. */
export function measureBuiltInJson(result: Record<string, unknown>, sizes: JsonRowSizes): number | undefined {
  // The text is laid out by what JSON sees of the projection.
  const bytes = sizes.measure(result, ({ projection, ...envelope }) => (isBriefList({ ...envelope, projection: isPlainObject(projection) ? { ...projection } : projection }) ? "compact" : "indented"));
  return bytes === undefined ? undefined : bytes + 1;
}

/** TOON presentation choices that depend on how the caller selected the result. */
export interface BuiltInToonOptions {
  /**
   * The result is an explicit `get --fields` selection: every collection its
   * item and selected facets carry was requested, so an empty one renders as
   * `key: []` at any depth instead of being dropped by the sparse policy
   * (pm-sj66lm, pm-fkhdy8).
   */
  preserveEmptyItemCollections?: boolean;
  /**
   * Top-level row collections addressed by absolute position: every stored
   * row renders, a null one included, so the rendered length matches the
   * count and each row's position matches its address (pm-e3hfv8).
   */
  positionalRowPaths?: readonly string[];
  /**
   * The result's declared row collections, in pagination's path grammar (an
   * array index is a numeric segment). Lean JSON and TOON keep every row there,
   * an object-map entry under its key as much as an array element, although its
   * fields all compact away, so they deliver the page finalization selected
   * (Codex review rounds 27 and 36 of PR #1815).
   */
  rowPaths?: readonly string[];
}

/** The sparse TOON presentation policy every built-in rendering compacts with. */
const TOON_COMPACTION_POLICY: OutputCompactionPolicy = {
  omitDuplicateCountAliases: true,
  preserveRowFacts: true,
};

/**
 * Re-insert every empty collection a selected value carries, at any depth,
 * around what the sparse policy kept. Nulls and other dropped scalars stay
 * dropped. Array rows align by position when the policy kept every row;
 * otherwise the rows it dropped are re-derived from the same policy, with
 * the `preserveEmpty` state the policy inherited at that depth (a row object
 * keeps its own nulls and empties).
 */
function restoreEmptyCollections(source: unknown, compacted: unknown, preserveEmpty = false): unknown {
  if (Array.isArray(source)) {
    if (source.length === 0) return [];
    const kept = Array.isArray(compacted) ? compacted : [];
    const aligned = kept.length === source.length;
    let next = 0;
    // Walk every index, an unassigned slot included, as compaction does (compactToonArray), so a declared row kept
    // as null at a slot pairs with that slot and the rows after it stay aligned (Greptile review of PR #1815).
    const rows = Array.from(source, (row) => {
      const rowPreservesEmpty = preserveEmpty || isPlainObject(row);
      const dropped =
        !aligned && compactToonValue(row, TOON_COMPACTION_POLICY, rowPreservesEmpty) === undefined;
      return restoreEmptyCollections(row, dropped ? undefined : kept[next++], rowPreservesEmpty);
    }).filter((row) => row !== undefined);
    return rows.length > 0 ? rows : compacted;
  }
  if (!isPlainObject(source)) return compacted;
  const kept = isPlainObject(compacted) ? compacted : {};
  const entries = Object.entries(source).flatMap(([key, value]): Array<[string, unknown]> => {
    const restored = restoreEmptyCollections(value, Object.hasOwn(kept, key) ? kept[key] : undefined, preserveEmpty);
    return restored === undefined ? [] : [[key, restored]];
  });
  return entries.length > 0 || Object.keys(source).length === 0
    ? Object.fromEntries(entries)
    : compacted;
}

/**
 * Re-insert the empty collections an explicit get selection requested, inside
 * the item and every derived facet it selected, keeping the envelope's order.
 * A selection whose output projection removed `item` (`--fields linked.tests
 * --output-include linked`) still restores its selected facets.
 */
function restoreRequestedEmptyCollections(
  source: unknown,
  compacted: unknown,
  preserve: boolean,
): unknown {
  if (!preserve || !isPlainObject(source)) return compacted;
  // The sparse policy may drop an item (or the whole envelope) whose values are all empty.
  const base = isPlainObject(compacted) ? compacted : {};
  const restored = new Map(
    Object.keys(source)
      .filter((key) => key === "item" || GET_FACET_ROOTS.has(key))
      .map((key) => [key, restoreEmptyCollections(source[key], base[key])] as const),
  );
  return mergeRestoredEntries(source, base, restored);
}

/**
 * Rebuild a compacted envelope around restored values in the compacted key
 * order, so keys a presentation projection added stay. A restored key the
 * sparse policy dropped returns before the first kept key that follows it in
 * the source; a dropped key whose restoration is undefined stays dropped.
 */
function mergeRestoredEntries(
  source: Record<string, unknown>,
  base: Record<string, unknown>,
  restored: ReadonlyMap<string, unknown>,
): Record<string, unknown> {
  // A key the policy kept always restores to a value: restoration only adds around what was kept.
  const entries = Object.entries(base).map(([key, value]): [string, unknown] => [key, restored.has(key) ? restored.get(key) : value]);
  const sourceKeys = Object.keys(source);
  for (const [key, value] of restored) {
    if (Object.hasOwn(base, key) || value === undefined) continue;
    const later = new Set(sourceKeys.slice(sourceKeys.indexOf(key) + 1));
    const position = entries.findIndex(([entryKey]) => later.has(entryKey));
    entries.splice(position === -1 ? entries.length : position, 0, [key, value]);
  }
  return Object.fromEntries(entries);
}

/**
 * Re-deliver every row of a position-addressed collection, a null row
 * included, compacting each row as the sparse policy compacts a row object.
 * A listing without such a row renders exactly as before.
 */
function restorePositionalRows(
  source: unknown,
  compacted: unknown,
  paths: readonly string[],
): unknown {
  if (!isPlainObject(source)) return compacted;
  const restorable = paths.filter((path) => {
    const rows = source[path];
    return Array.isArray(rows) && rows.some((row) => compactToonValue(row, TOON_COMPACTION_POLICY, isPlainObject(row)) === undefined);
  });
  if (restorable.length === 0) return compacted;
  const base = isPlainObject(compacted) ? compacted : {};
  const restored = new Map(
    restorable.map((path) => [path, (source[path] as unknown[]).map((row) => compactToonValue(row, TOON_COMPACTION_POLICY, true))] as const),
  );
  return mergeRestoredEntries(source, base, restored);
}

const COMPLETE_OMISSION_RECEIPT = JSON.stringify({
  has_omissions: false,
  omitted_field_group_count: 0,
  omitted_field_groups: [],
});

/** Whether an omission receipt reports that nothing was omitted, in exactly its declared shape. */
function isCompleteOmissionReceipt(value: unknown): boolean {
  // Compare by value: a receipt with the same fields in another order is still complete.
  const entries = Object.entries(Object(value) as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right));
  return JSON.stringify(Object.fromEntries(entries)) === COMPLETE_OMISSION_RECEIPT;
}

interface OutputServiceResolution {
  result: unknown;
  rendered: string | null;
  structuredDeliveryPreserved: boolean;
}

/** Resolve extension service ownership before built-in projection and rendering. */
function resolveOutputService(
  effectiveResult: unknown,
  nativeOutput: boolean,
  options: OutputOptions,
  format: "json" | "toon",
): OutputServiceResolution {
  const serviceOverride = nativeOutput
    ? { handled: false, result: effectiveResult, warnings: [] }
    : runActiveServiceOverrideSync("output_format", {
        command: options.command,
        args: options.commandArgs,
        command_options: options.commandOptions,
        global: { ...options },
        pm_root: options.pmRoot,
        format,
        options: { ...options },
        result: effectiveResult,
      });
  const legacyPayloadEchoWarning = serviceOverride.warnings.find((warning) =>
    warning.startsWith("extension_output_format_payload_echo_deprecated:"),
  );
  if (legacyPayloadEchoWarning !== undefined) {
    writeStderr(
      `Warning: ${legacyPayloadEchoWarning}. Returning context.payload now declines safely for compatibility; migrate the override to declineServiceOverride() or { handled: false }.\n`,
    );
  }
  if (serviceOverride.handled && typeof serviceOverride.result === "string") {
    return {
      result: serviceOverride.result,
      rendered: serviceOverride.result.endsWith("\n")
        ? serviceOverride.result
        : `${serviceOverride.result}\n`,
      structuredDeliveryPreserved: false,
    };
  }
  return {
    result: serviceOverride.handled ? serviceOverride.result : effectiveResult,
    rendered: null,
    structuredDeliveryPreserved:
      !serviceOverride.handled || isPlainObject(serviceOverride.result),
  };
}

/**
 * The row collections the contracted result declares, as finalization
 * resolves them (`resolveFinalizedRowPaths`).
 */
function declaredRowPaths(command: string | undefined, options: Record<string, unknown>, value: unknown): readonly string[] {
  if (!isPlainObject(value) || command === undefined) return [];
  return resolveFinalizedRowPaths(command, options, value);
}

/**
 * The active CLI invocation a result belongs to: the one in progress, unless
 * the caller names another command (an extension printing a catalog page from
 * inside `ledger export`), whose result is that caller's, not the invocation's
 * (Codex review round 28 of PR #1815).
 */
function activeCliInvocation(
  context: ReturnType<typeof getActiveCommandContext>,
  command: string | undefined,
): NonNullable<ReturnType<typeof getActiveCommandContext>> | null {
  if (context === null) return null;
  const path = (value: string): string => resolvePmHistoryOperation(value.trim().toLowerCase().replace(/\s+/gu, " "));
  return command === undefined || path(command) === path(context.command) ? context : null;
}

/** Formats a command result after command-level output ownership is resolved. */
/**
 * The encoding `printResult` will use for the active command: a read-output
 * `--output-format` in any position, else `--json` or a JSON workspace default.
 * A command that prints a compact display for people asks this, so JSON in
 * every spelling still gets the full result.
 */
export function selectedOutputFormat(options: OutputOptions): "json" | "toon" {
  return resolveOutputEncoding(options, resolveDefaultOutputFormat(options)).format;
}

/** The command and options a printed result's read-output controls are judged with, and the encoding they select. */
function resolveOutputEncoding(
  options: OutputOptions,
  defaultFormat: "json" | "toon",
): { command: string | undefined; cliInvocation: ReturnType<typeof activeCliInvocation>; commandOptions: Record<string, unknown>; format: "json" | "toon" } {
  const activeCommandContext = getActiveCommandContext();
  const command = options.command ?? activeCommandContext?.command;
  const cliInvocation = activeCliInvocation(activeCommandContext, options.command);
  const commandOptions: Record<string, unknown> = {
    // A CLI invocation as its handler reads it, as CLI admission judges it: positional annotation text is an add
    // (pm-bmov36), a lifecycle write flag counts in every spelling, and bare files runs its linked-file branch. The
    // raw option sources merge first, so a raw value never overrides what that view derives (Codex review round 26
    // of PR #1815). A result that is not the active CLI invocation's (a standalone SDK printResult, or one an
    // extension prints for another command) keeps the caller's dispatch options as given (rounds 27 and 28).
    ...(cliInvocation === null
      ? options.commandOptions
      : cliReadOutputOptions(cliInvocation.command, { ...cliInvocation.options, ...options.commandOptions }, cliInvocation.args)),
    ...Object.fromEntries(
      [
        ["outputInclude", options.outputInclude],
        ["outputLimit", options.outputLimit],
        ["outputBudget", options.outputBudget],
        ["outputFormat", options.outputFormat],
        ["outputSession", options.outputSession],
        ["outputCursor", options.outputCursor],
        ["outputRowContract", options.outputRowContract],
      ].filter(
        (entry): entry is [string, string | boolean] => entry[1] !== undefined,
      ),
    ),
  };
  const format =
    resolveReadOutputEncoding(command ?? "", commandOptions) ?? defaultFormat;
  return { command, cliInvocation, commandOptions, format };
}

function formatEffectiveOutput(
  effectiveResult: unknown,
  nativeOutput: boolean,
  options: OutputOptions,
  defaultFormat: "json" | "toon",
  commandOverrideChangedPagedRows: (commandOptions: Record<string, unknown>) => boolean,
): string {
  // Resolved once per print, as on main, and shared with the command
  // override's comparison (Codex review round 34 of PR #1869).
  const { command, cliInvocation, commandOptions, format } = resolveOutputEncoding(options, defaultFormat);
  const overrideChangedPagedRows = commandOverrideChangedPagedRows(commandOptions);
  // Taken before the service runs: a service may reorder the page in place and return it.
  const paged = hasActiveResultReplacingHooks() ? resolvePagedRows(command) : undefined;
  const producerRows = paged && snapshotPagedRows(effectiveResult, paged);
  const resolvedCommandOptions = {
    ...commandOptions,
    resolvedOutputFormat: format,
  };
  const effectiveOptions = {
    ...options,
    command,
    commandOptions: resolvedCommandOptions,
  };
  const service = resolveOutputService(
    effectiveResult,
    nativeOutput,
    effectiveOptions,
    format,
  );
  // A page whose paged rows an extension hook changed (a command-result
  // override, or a service's structured result) carries the hook's rows, not
  // the producer's: mark it so the read layer never rebuilds the producer's
  // cursor from them.
  const contractOptions = (pageReplaced: boolean): Record<string, unknown> =>
    pageReplaced ? { ...resolvedCommandOptions, [READ_OUTPUT_PAGE_REPLACED_BY_EXTENSION]: true } : resolvedCommandOptions;
  // Only the CLI's own lifecycle-root read declares its fields unsupported; an SDK caller's result keeps its own
  // declaration (Codex review round 28 of PR #1815).
  const lifecycleFields = <T>(result: T): T => (cliInvocation === null ? result : withCliLifecycleRootFields(cliInvocation.command, result));
  // Lean JSON keeps the positions of the collections the contracted result declares: the structured result an
  // output_format service returns in place of the command's (Greptile review), or the command's own, as the
  // lifecycle-root rewrite hands it to finalization (round 34), read before any projection, which can drop the facts
  // (a lifecycle result's action) that identify them (Codex review round 28). A service's rendered text declares
  // none; that branch renders natively only a budget omission, which has no rows.
  const renderNative = nativeRenderer(format, command, resolvedCommandOptions, options.lean === true, declaredRowPaths(command, resolvedCommandOptions, lifecycleFields(service.result)));
  if (service.rendered !== null) {
    return deliverServiceRendering(service.rendered, {
      format,
      renderNative,
      contract: () => attachReadOutputContracts(command, contractOptions(overrideChangedPagedRows), lifecycleFields(effectiveResult)),
      effectiveResult,
      quiet: options.quiet === true,
    });
  }
  const outputResult = service.result;
  const pageReplaced = overrideChangedPagedRows || hookChangedPagedRows(producerRows, outputResult, commandOptions, paged);
  propagateContextUsageServingReceipt(effectiveResult, outputResult);
  const projectedOutputResult = projectLinkedTestReply(command, outputResult, {
    lean: options.lean === true,
    fullContext: commandOptions.checkContext === true,
    fullOutput: commandOptions.fullOutput === true,
  });
  /**
   * Render one value exactly as it is delivered. A budget refusal is always
   * rendered natively: routing it through an expanding renderer would undo
   * the bound it reports (GH-1678).
   */
  let nativeFallback = false;
  const renderDelivered = (value: unknown): { text: string; custom: boolean } => {
    if (format === "toon") {
      const markdownDefault = renderDefaultMarkdownResult(value);
      if (markdownDefault !== null) return { text: markdownDefault, custom: false };
    }
    const rendererOverride =
      nativeOutput || nativeFallback || isReadResultOmittedForBudget(value)
        ? { rendered: null }
        : runActiveRendererOverride(format, value);
    if (rendererOverride.rendered !== null) {
      return {
        text: rendererOverride.rendered.endsWith("\n")
          ? rendererOverride.rendered
          : `${rendererOverride.rendered}\n`,
        custom: true,
      };
    }
    return { text: renderNative(value), custom: false };
  };
  return deliverContractedRead({
    format,
    contract: () => attachReadOutputContracts(command, contractOptions(pageReplaced), lifecycleFields(projectedOutputResult)),
    renderDelivered,
    renderNative,
    useNativeRendering: () => {
      nativeFallback = true;
    },
    writesBuiltInJson: () => writesBuiltInJson(format, options.lean === true, nativeOutput || nativeFallback),
    structuredDeliveryPreserved: service.structuredDeliveryPreserved,
    tokenAccounting: options.tokenAccounting === true,
    quiet: options.quiet === true,
    effectiveResult,
  });
}

/** Whether a read is delivered as the built-in JSON, which no package renders. */
function writesBuiltInJson(format: "json" | "toon", isLean: boolean, isNative: boolean): boolean {
  return format === "json" && !isLean && (isNative || !hasActiveRendererOverride("json"));
}

/** The built-in renderer for one read: lean JSON, or TOON that keeps the empty collections an explicit get selection requested. */
function nativeRenderer(
  format: "json" | "toon",
  command: string | undefined,
  commandOptions: Record<string, unknown>,
  lean: boolean,
  rowPaths: readonly string[],
): (value: unknown) => string {
  if (format === "json") return (value) => formatBuiltInOutput(value, "json", lean, lean ? { rowPaths } : {});
  const selectedFields = commandOptions.fields;
  const preserveEmptyItemCollections =
    command === "get" && typeof selectedFields === "string" && selectedFields.trim().length > 0;
  const positionalRowPaths = readOutputPositionalRowPaths(
    command === undefined ? undefined : resolveReadOutputSurface(command, commandOptions),
  );
  return (value) => formatBuiltInOutput(value, "toon", false, { preserveEmptyItemCollections, positionalRowPaths, rowPaths });
}

/**
 * Deliver an output_format service's string. A service-rendered read still
 * answers to the caller's output budget: the contracts measure the string the
 * service returned, and a string that cannot fit is replaced by the bounded
 * native refusal (GH-1678). The refusal is delivered natively, so its own
 * receipt measures it natively.
 */
function deliverServiceRendering(
  serviceRendered: string,
  delivery: Pick<ContractedReadDelivery, "format" | "renderNative" | "contract" | "effectiveResult" | "quiet">,
): string {
  const audited = withDeliveredOutputRenderer(
    delivery.format,
    (value) => (isReadResultOmittedForBudget(value) ? delivery.renderNative(value) : serviceRendered),
    delivery.contract,
  );
  if (!isReadResultOmittedForBudget(audited)) {
    setActiveCommandResultOmitted(delivery.effectiveResult);
    return serviceRendered;
  }
  process.exitCode ||= EXIT_CODE.USAGE;
  setActiveCommandDeliveryResult(audited, delivery.effectiveResult, !delivery.quiet);
  return delivery.renderNative(audited);
}

/** One read's delivery: its contracts, its renderers and the host settings that shape what is written. */
interface ContractedReadDelivery {
  format: "json" | "toon";
  contract: () => unknown;
  renderDelivered: (value: unknown) => { text: string; custom: boolean };
  renderNative: (value: unknown) => string;
  useNativeRendering: () => void;
  writesBuiltInJson: () => boolean;
  structuredDeliveryPreserved: boolean;
  tokenAccounting: boolean;
  quiet: boolean;
  effectiveResult: unknown;
}

/**
 * Attach a read's contracts against the renderer that will deliver it, verify
 * the delivered rendering against its receipts, and render it (GH-1678).
 */
function deliverContractedRead(delivery: ContractedReadDelivery): string {
  // Every receipt estimate, compaction step and omission decision measures the
  // delivered bytes, including a scoped extension renderer's string.
  let contracted = withDeliveredOutputRenderer(
    delivery.format,
    (value) => delivery.renderDelivered(value).text,
    delivery.contract,
    delivery.writesBuiltInJson,
  );
  // The receipts describe the output before token accounting, which is also
  // the delivery when no accounting block is added.
  let unaccounted = delivery.renderDelivered(contracted);
  if (unaccounted.custom && receiptsUnderstateDelivery(contracted, unaccounted.text)) {
    // A custom rendering that depends on its own receipts need not converge, and
    // a bounded estimate is no proof that it fits. Bytes no receipt measured are
    // never delivered: the read is measured and rendered natively instead.
    delivery.useNativeRendering();
    contracted = withDeliveredOutputRenderer(delivery.format, delivery.renderNative, delivery.contract, delivery.writesBuiltInJson);
    unaccounted = { text: delivery.renderNative(contracted), custom: false };
  }
  if (isReadResultOmittedForBudget(contracted)) {
    process.exitCode ||= EXIT_CODE.USAGE;
  }
  let structuredDeliveryPreserved = delivery.structuredDeliveryPreserved && !unaccounted.custom;
  if (!delivery.tokenAccounting) {
    setActiveCommandDeliveryResult(contracted, delivery.effectiveResult, !delivery.quiet && structuredDeliveryPreserved);
    return unaccounted.text;
  }
  const renderResolvedOutput = (value: unknown): string => {
    const delivered = delivery.renderDelivered(value);
    if (delivered.custom) structuredDeliveryPreserved = false;
    return delivered.text;
  };
  const accountedOutputResult = attachOutputTokenAccounting(contracted, renderResolvedOutput);
  const rendered = renderResolvedOutput(accountedOutputResult);
  setActiveCommandDeliveryResult(accountedOutputResult, delivery.effectiveResult, !delivery.quiet && structuredDeliveryPreserved);
  return rendered;
}

/** Receipt fields that state how many tokens the delivered output costs. */
const DELIVERED_TOKEN_RECEIPTS = [
  ["read_output", "estimated_tokens"],
  ["context_intent", "estimated_tokens"],
  ["read_session", "spent_this_call_tokens"],
] as const;

/**
 * Whether any receipt in a delivered result reports fewer tokens than its
 * rendering costs. Settled intent receipts never claim a fit their estimate
 * exceeds, so an estimate that covers the rendering also covers its fit claim.
 */
function receiptsUnderstateDelivery(value: unknown, text: string): boolean {
  const deliveredTokens = Math.ceil(Buffer.byteLength(text, "utf8") / 4);
  const record = Object(value) as Record<string, unknown>;
  return DELIVERED_TOKEN_RECEIPTS.some(([receipt, field]) => {
    const section = record[receipt];
    const estimate = isPlainObject(section) ? section[field] : undefined;
    return typeof estimate === "number" && estimate < deliveredTokens;
  });
}

/** Resolve command ownership and suppression before projecting and rendering the result. */
export function formatOutput(result: unknown, options: OutputOptions): string {
  // Taken before the override runs: an override may reorder the page in place
  // and return it. With no hook registered nothing can, and the page renders
  // without its row identities being read (CodeRabbit review of PR #1869).
  const paged = hasActiveResultReplacingHooks() ? resolvePagedRows(options.command ?? getActiveCommandContext()?.command) : undefined;
  const producerRows = paged && snapshotPagedRows(result, paged);
  const commandOverride = runActiveCommandOverride(result);
  const suppressedOutput = isHostOutputSuppressed(commandOverride.result)
    ? commandOverride.result
    : null;
  const nativeResult = commandOverride.result;
  const nativeOutput =
    isPlainObject(nativeResult) && nativeResult[NATIVE_OUTPUT_MARKER] === true;
  const effectiveResult = suppressedOutput
    ? suppressedOutput.result
    : stripNativeOutputMarker(commandOverride.result);
  setActiveCommandResult(effectiveResult);
  if (suppressedOutput) {
    setActiveCommandResultOmitted(effectiveResult);
    return "";
  }
  return formatEffectiveOutput(
    effectiveResult,
    nativeOutput,
    options,
    resolveDefaultOutputFormat(options),
    (commandOptions) => hookChangedPagedRows(producerRows, commandOverride.result, commandOptions, paged),
  );
}

/** The rows a cursor positions on a command's page: those its declared continuation pages, or the `items` of a native command. */
interface PagedRows {
  /** Property names that lead to the collection. */
  readonly path: readonly string[];
  /** The declared row field; undefined where a row is named by its own `id`. */
  readonly rowField?: string;
}

/** Which rows a hook must leave as they are for the page to keep its cursor (GH-1913). */
function resolvePagedRows(command: string | undefined): PagedRows {
  // Resolved as the read layer resolves it, so both read one declaration whatever the spelling of the command is.
  const declared = resolveDeclaredContinuation(resolveReadOutputSurface(command ?? "") ?? "");
  return declared === undefined ? { path: ["items"] } : { path: declared.path.split("."), rowField: declared.rowField };
}

/** What a producer cursor positions on a page: its `items` row identities in order, and the cursor itself. */
interface PagedRowSnapshot {
  readonly rows: readonly unknown[];
  readonly cursor: unknown;
  /** The page, its cursor or its rows are behind an accessor or a proxy, so nothing can show the page unchanged. */
  readonly unreadable?: true;
}

/**
 * Copy the identities out, so a hook that later mutates the page in place
 * cannot change the snapshot. It needs no command options: whether a producer
 * cursor positions the rows is decided where they are compared (Codex review
 * round 34 of PR #1869).
 */
function snapshotPagedRows(page: unknown, paged: PagedRows): PagedRowSnapshot {
  // A proxy answers through traps that may disagree with its descriptors, so
  // nothing read from it says what serialization delivers: it is
  // unverifiable, and none of its traps runs (Greptile review of PR #1869).
  if (types.isProxy(page)) return { rows: [], cursor: undefined, unreadable: true };
  const record = isPlainObject(page) ? page : {};
  // Only own data properties are read, so no accessor or trap runs before
  // serialization runs it, as on main, and no read can throw. A slot behind
  // an accessor or a proxy cannot be compared without running it: it is
  // unverifiable, and the page counts as changed (Codex review rounds 14 and
  // 33 of PR #1869).
  // A page an earlier budget cut gets no cursor from a declaration, also when a hook removes the receipt that says so.
  if (paged.rowField !== undefined && carriesBudgetReceipt(record)) return { rows: [], cursor: undefined, unreadable: true };
  const cursorSlot = snapshotDataSlot(record, "next_cursor");
  let itemsSlot: ReturnType<typeof snapshotDataSlot> = { value: record };
  for (const name of paged.path) if (itemsSlot.accessor !== true) itemsSlot = snapshotDataSlot(itemsSlot.value, name);
  if (cursorSlot.accessor === true || itemsSlot.accessor === true) return { rows: [], cursor: undefined, unreadable: true };
  const items = itemsSlot.value;
  const rows: unknown[] = [];
  // Indexed reads into a host-owned array: a payload array may carry its own `map` (CodeRabbit review of PR #1869).
  if (Array.isArray(items)) for (let index = 0; index < items.length; index += 1) rows.push(snapshotRowId(items, index, paged.rowField));
  return { rows, cursor: cursorSlot.value };
}

/**
 * A slot's value where an own data property holds a value other than a proxy.
 * One behind an accessor, or holding a proxy, is unverifiable. A missing own
 * property reads as absent: serialization leaves an inherited object property
 * out, though not an inherited array index, which the caller handles.
 */
function snapshotDataSlot(owner: unknown, key: string): { value?: unknown; accessor?: true } {
  if (owner === null || typeof owner !== "object") return {};
  const descriptor = Object.getOwnPropertyDescriptor(owner, key);
  if (descriptor === undefined) return {};
  return "value" in descriptor && !types.isProxy(descriptor.value) ? { value: descriptor.value } : { accessor: true };
}

/**
 * A row's identity as the read layer names it (its own `id`, else its
 * `item.id`), read from data properties only. One that is unverifiable reads
 * as a value no other snapshot holds, so a comparison that needs it counts the
 * page as changed; one that does not leaves it unread.
 */
function snapshotRowId(items: readonly unknown[], index: number, rowField: string | undefined): unknown {
  const row = snapshotDataSlot(items, String(index));
  // A hole is unverifiable too: serialization, the cut and the rebase read an
  // array index through its prototype, which this snapshot never reads
  // (Greptile review of PR #1869).
  if (!("value" in row)) return Symbol("unverifiable row");
  if (rowField !== undefined) {
    const field = snapshotDataSlot(row.value, rowField);
    return { row: row.value, cursor: field.accessor === true ? Symbol("unverifiable cursor field") : field.value } satisfies DeclaredRow;
  }
  const own = snapshotDataSlot(row.value, "id");
  if (own.accessor === true) return Symbol("unverifiable row id");
  if (typeof own.value === "string") return own.value;
  const item = snapshotDataSlot(row.value, "item");
  if (item.accessor === true) return Symbol("unverifiable row item");
  const nested = snapshotDataSlot(item.value, "id");
  if (nested.accessor === true) return Symbol("unverifiable row item id");
  return typeof nested.value === "string" ? nested.value : undefined;
}

/**
 * A row of a declared continuation with the value of its cursor field. The same row object
 * with the same value is the row the command returned, whatever else a hook wrote into it,
 * so the cursor after it is right by construction and no content has to be compared.
 */
interface DeclaredRow {
  readonly row: unknown;
  readonly cursor: unknown;
}

/** Whether a delivered row is the one the command returned, with the cursor it had. A row that could not be read is a symbol, and equals none. */
function isSameDeclaredRow(before: unknown, after: unknown): boolean {
  if (typeof before === "symbol" || typeof after === "symbol") return false;
  const [producer, delivered] = [before as DeclaredRow, after as DeclaredRow];
  return producer.row === delivered.row && producer.cursor === delivered.cursor;
}

/**
 * Whether a hook changed what a producer cursor positions: the delivered
 * `items` no longer carry the producer's row identities in the producer's
 * order, or the page carries another cursor. A hook that returns a structured
 * copy, or only adds fields, leaves the cursor exact; one that reorders the
 * page in place is caught, because the producer's side was copied before it
 * ran (Codex review rounds 5-8, Greptile review round 9 of PR #1869).
 */
function hookChangedPagedRows(producer: PagedRowSnapshot | undefined, delivered: unknown, commandOptions: Record<string, unknown>, paged: PagedRows | undefined): boolean {
  if (producer === undefined || paged === undefined) return false;
  const after = snapshotPagedRows(delivered, paged);
  if (producer.unreadable === true || after.unreadable === true) return true;
  if (after.cursor !== producer.cursor) return true;
  // Row identities count only where the read layer may rebase a producer
  // cursor onto them, the page's own or the one a terminal page continued
  // from; a hook that adds a cursor still differs from the page (CodeRabbit
  // review, Codex review round 27 of PR #1869). A declared continuation is
  // rebased without a cursor of the page.
  if (paged.rowField === undefined && typeof readOutputProducerCursorSource({ next_cursor: producer.cursor }, commandOptions) !== "string") return false;
  const isSameRow = paged.rowField === undefined ? Object.is : isSameDeclaredRow;
  return (
    after.rows.length !== producer.rows.length ||
    producer.rows.some((row, index) => !isSameRow(row, after.rows[index]))
  );
}

/** The encoding used when no read-output control names one: JSON for `--json` or a JSON workspace default, TOON otherwise. */
function resolveDefaultOutputFormat(options: Pick<OutputOptions, "json" | "defaultOutputFormat">): "json" | "toon" {
  return options.json === true || (options.json === undefined && options.defaultOutputFormat === "json") ? "json" : "toon";
}

/**
 * The mutation-receipt projection `printResult` applies before command-result
 * overrides, services and rendering run: `--id-only`, `--full-changed-fields`,
 * `--no-changed-fields`, or the compact envelope by default. Shared with the
 * extension test harness so its read-output admission judges the same value.
 */
export function projectPrintedResult(
  result: unknown,
  options: Pick<OutputOptions, "idOnly" | "fullChangedFields" | "noChangedFields">,
): unknown {
  if (options.idOnly) return projectMutationResult(result, { idOnly: true });
  if (options.fullChangedFields) return result;
  return options.noChangedFields
    ? projectMutationResult(result, { changedFields: "compact" })
    : projectMutationResult(result, { compactEnvelope: true });
}

/** Lifecycle roots whose legacy `--catalog` and `--manage` flag forms read the package catalog or manager. */
const LIFECYCLE_READ_ROOTS: ReadonlySet<string> = new Set(["package", "packages", "extension"]);

/**
 * The legacy `pm package --catalog` and `pm package --manage` flag forms bind
 * the catalog or manage row declaration, but the lifecycle root registers no
 * `--fields` (its subcommands do), so the CLI declares field projection
 * unsupported there; `pm package catalog`, `pm package manage` and SDK callers,
 * which can pass fields, keep `supported` (pm-pe2llr, pm-bmov36; Codex review
 * round 12 of PR #1813). The contract is declared on the result before the
 * read-output contracts attach, which keep a declared contract, so every budget
 * and session measurement sees the delivered value (round 13).
 */
function withCliLifecycleRootFields<T>(command: string, result: T): T {
  const root = command.trim().toLowerCase();
  if (!LIFECYCLE_READ_ROOTS.has(root) || !isPlainObject(result)) return result;
  // Only field support differs on the root form: the rows stay those finalization takes for every spelling, a valid
  // contract the result carries (an output_format service's declaration) first (Codex review round 35 of PR #1815).
  const contract = isReadRowContract(result.row_contract) ? result.row_contract : resolveReadRowContract(root, result);
  return contract === undefined ? result : ({ ...result, row_contract: { ...contract, fields: "unsupported" } } as T);
}

/**
 * Write only the values of the named fields (pm-gh1956), taken from the answer of pm itself: an override of a package
 * can change its shape after a write. No budget cuts them, and what is left out is said on the error stream.
 */
function printPlainValues(result: unknown, fields: string): void {
  setActiveCommandResult(result);
  setActiveCommandResultOmitted(result);
  // A write shows its id and status on its envelope, as in its default output; a read stays as it is.
  const values = renderPlainValues(projectMutationResult(result, { compactEnvelope: true }), readPlainFields(fields));
  const notice = describeUnprintedRows(result);
  writeStdout(values);
  if (notice !== undefined) writeStderr(`${notice}\n`);
}

/** Apply declared exit codes and mutation projection before writing a nonquiet result. */
export function printResult(result: unknown, options: OutputOptions): void {
  if (
    isPlainObject(result) &&
    Number.isInteger(result.exit_code) &&
    DECLARED_PROCESS_EXIT_CODES.has(Number(result.exit_code)) &&
    (process.exitCode === undefined || process.exitCode === EXIT_CODE.SUCCESS)
  ) {
    process.exitCode = Number(result.exit_code);
  }
  if (options.plainFields !== undefined) {
    printPlainValues(result, options.plainFields);
    return;
  }
  const rendered = formatOutput(projectPrintedResult(result, options), options);
  if (options.quiet) {
    return;
  }
  writeStdout(rendered);
}

/** Apply the error service override and emit one newline-terminated diagnostic. */
export function printError(message: string): void {
  const override = runActiveServiceOverrideSync("error_format", {
    message,
  });
  const rendered =
    override.handled && typeof override.result === "string"
      ? override.result
      : message;
  writeStderr(rendered.endsWith("\n") ? rendered : `${rendered}\n`);
}

/** Internal rendering seams retained for deterministic presentation regression tests. */
export const outputTestOnly = {
  compactToonValue,
  renderToonValue,
};
