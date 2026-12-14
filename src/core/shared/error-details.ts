/**
 * @module core/shared/error-details
 *
 * Admits and bounds producer-owned structured diagnostics carried on an
 * expected error (`PmCliErrorContext.details`, GH-1631). The host never
 * interprets these values: it checks that they are plain, well-formed JSON,
 * renders them whole within a declared byte ceiling, and otherwise replaces
 * them with an omission receipt. Telemetry and crash reporting never read
 * them.
 *
 * Every traversal reads own data properties only (accessors are refused, never
 * invoked) and counts the compact JSON encoding as it walks, so a shared or
 * deeply repeated structure is abandoned as soon as it crosses the ceiling
 * instead of being expanded first.
 */
import type {
  PmCliErrorDetails,
  PmCliErrorDetailsOmission,
  PmCliErrorDetailsRejection,
} from "./errors.js";

export type { PmCliErrorDetailsOmission, PmCliErrorDetailsRejection } from "./errors.js";

/** Declared ceilings for producer-owned error diagnostics. */
export const PM_CLI_ERROR_DETAILS_LIMITS = Object.freeze({
  /** Largest compact UTF-8 JSON encoding rendered; larger diagnostics are omitted whole. */
  max_bytes: 4096,
  /** Deepest container nesting accepted below the `details` object itself. */
  max_depth: 8,
});

/** Largest UTF-8 size of a producer-derived path echoed in an omission receipt. */
const MAX_OMISSION_PATH_BYTES = 160;

const DETAILS_REJECTIONS: ReadonlySet<string> = new Set<PmCliErrorDetailsRejection>([
  "not_plain_object",
  "unsupported_value",
  "non_finite_number",
  "malformed_unicode",
  "reserved_key",
  "depth_limit",
  "byte_limit",
  "diagnostic_budget",
]);

/** Outcome of admitting one diagnostics value. */
export type PmCliErrorDetailsAdmission =
  | { ok: true; details: PmCliErrorDetails; byte_length: number }
  | { ok: false; omission: PmCliErrorDetailsOmission };

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

/** Keys that rebind prototypes in common consumers are refused, never renamed. */
const RESERVED_KEYS = new Set(["__proto__"]);

class DetailsShapeError extends Error {
  /** Stable rejection. */
  readonly reason: PmCliErrorDetailsRejection;
  /** JSON path of the offending value. */
  readonly path: string;

  constructor(reason: PmCliErrorDetailsRejection, path: string) {
    super(reason);
    this.reason = reason;
    this.path = path;
  }
}

/** Running compact-JSON size of the value being copied. */
interface ByteBudget {
  bytes: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function childPath(path: string, key: string): string {
  return /^[A-Za-z_$][\w$]*$/u.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

/** Keep a producer-derived path within a fixed UTF-8 size without splitting a character. */
function boundPath(path: string): string {
  if (Buffer.byteLength(path, "utf8") <= MAX_OMISSION_PATH_BYTES) return path;
  let bounded = "";
  let bytes = Buffer.byteLength("…", "utf8");
  for (const character of path) {
    bytes += Buffer.byteLength(character, "utf8");
    if (bytes > MAX_OMISSION_PATH_BYTES) break;
    bounded += character;
  }
  return `${bounded}…`;
}

/** Charge encoded bytes, abandoning the walk once the ceiling is crossed. */
function charge(budget: ByteBudget, bytes: number, path: string): void {
  budget.bytes += bytes;
  // A non-finite count can never be trusted to stay under the ceiling.
  if (!(budget.bytes <= PM_CLI_ERROR_DETAILS_LIMITS.max_bytes)) throw new DetailsShapeError("byte_limit", path);
}

/**
 * Refuse before doing work whose result cannot fit: compact UTF-8 JSON spends
 * at least one byte per UTF-16 unit, so `minimumBytes` is a constant-time
 * lower bound checked before any scan or encoding of a large string.
 */
function assertCanFit(budget: ByteBudget, minimumBytes: number, path: string): void {
  if (budget.bytes + minimumBytes > PM_CLI_ERROR_DETAILS_LIMITS.max_bytes) throw new DetailsShapeError("byte_limit", path);
}

/** Read one own data property; accessors and absent slots are refused without invoking anything. */
function readOwnDataValue(container: object, key: string, path: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(container, key);
  if (descriptor === undefined || !("value" in descriptor)) throw new DetailsShapeError("unsupported_value", path);
  return descriptor.value;
}

function copyDetailLeaf(value: unknown, path: string, budget: ByteBudget): unknown {
  if (typeof value === "number" && !Number.isFinite(value)) throw new DetailsShapeError("non_finite_number", path);
  if (typeof value === "string") {
    // Quotes plus at least one byte per unit, before the linear scan and encoding.
    assertCanFit(budget, value.length + 2, path);
    if (LONE_SURROGATE.test(value)) throw new DetailsShapeError("malformed_unicode", path);
  }
  if (value !== null && !["boolean", "number", "string"].includes(typeof value)) {
    throw new DetailsShapeError("unsupported_value", path);
  }
  charge(budget, Buffer.byteLength(JSON.stringify(value), "utf8"), path);
  return value;
}

/** Copy one JSON value, refusing anything a JSON round trip would change or drop. */
function copyDetailValue(value: unknown, path: string, depth: number, budget: ByteBudget): unknown {
  if (typeof value !== "object" || value === null) return copyDetailLeaf(value, path, budget);
  if (depth >= PM_CLI_ERROR_DETAILS_LIMITS.max_depth) throw new DetailsShapeError("depth_limit", path);
  if (Array.isArray(value)) {
    // Read the length once from its own descriptor: a proxy may answer each read differently.
    const length = readOwnDataValue(value, "length", path);
    if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0) throw new DetailsShapeError("unsupported_value", path);
    // Brackets plus separating commas.
    charge(budget, length > 0 ? length + 1 : 2, path);
    const copy: unknown[] = [];
    for (let index = 0; index < length; index += 1) {
      const entryPath = `${path}[${index}]`;
      copy.push(copyDetailValue(readOwnDataValue(value, String(index), entryPath), entryPath, depth + 1, budget));
    }
    return copy;
  }
  if (!isPlainObject(value)) throw new DetailsShapeError("unsupported_value", path);
  return copyDetailObject(value, path, depth + 1, budget);
}

function copyDetailObject(value: Record<string, unknown>, path: string, depth: number, budget: ByteBudget): Record<string, unknown> {
  const keys = Object.keys(value);
  // Braces plus separating commas.
  charge(budget, keys.length > 0 ? keys.length + 1 : 2, path);
  const copy: Record<string, unknown> = {};
  for (const key of keys) {
    // Quotes, colon and at least one byte per unit, before building a path from the key.
    assertCanFit(budget, key.length + 3, path);
    const keyPath = childPath(path, key);
    if (RESERVED_KEYS.has(key)) throw new DetailsShapeError("reserved_key", keyPath);
    if (LONE_SURROGATE.test(key)) throw new DetailsShapeError("malformed_unicode", keyPath);
    // Quoted key plus its colon.
    charge(budget, Buffer.byteLength(JSON.stringify(key), "utf8") + 1, keyPath);
    copy[key] = copyDetailValue(readOwnDataValue(value, key, keyPath), keyPath, depth, budget);
  }
  return copy;
}

/** Our own shape refusal, or an uninspectable fault (a proxy trap can throw anything, even a revoked proxy). */
function classifyAdmissionFault(error: unknown): DetailsShapeError {
  try {
    if (error instanceof DetailsShapeError) return error;
  } catch {
    // instanceof itself throws on a revoked proxy.
  }
  return new DetailsShapeError("unsupported_value", "details");
}

/**
 * Members of an error's `details` whose own field names are part of the
 * published contract, with those names. A host that redacts producer
 * diagnostics keeps exactly these names under that member, because a client
 * reads `details.secret_guard.findings[n].location` by name, and still
 * redacts every value under them. The table is frozen data and no registry:
 * a package cannot add to it, and a name listed here is a constant, so
 * printing it says nothing about an invocation.
 */
export const PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  secret_guard: Object.freeze([
    "finding_count",
    "findings",
    "findings_omitted",
    "rule",
    "location",
    "property_name",
    "normalizations",
    "normalization_incomplete",
  ]),
});

/**
 * Members of `details` whose names are the published contract of one error
 * code only, with the field names under each. A host that redacts producer
 * diagnostics keeps these names under that code alone, beside
 * {@link PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS}; under any other code the same
 * keys are a producer's and are redacted like any other. Frozen data, like
 * that table: the stored-item refusals of a field registration (GH-1846).
 */
export const PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS_BY_CODE: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = Object.freeze({
  schema_field_unreadable_items: Object.freeze({
    field: Object.freeze([]),
    total: Object.freeze([]),
    sample: Object.freeze(["id", "reason"]),
    truncated: Object.freeze([]),
  }),
  schema_field_unchecked_items: Object.freeze({
    field: Object.freeze([]),
    total: Object.freeze([]),
    sample: Object.freeze(["path", "kind"]),
    truncated: Object.freeze([]),
  }),
});

/**
 * The codes of the field-registration refusals that stored items decide
 * (GH-1846). Their messages quote stored values and definitions, so a flag
 * spelled there is data: the CLI infers no missing or rejected flag from them.
 */
export const STORED_ITEM_REFUSAL_CODES: ReadonlySet<string> = new Set(["schema_field_unreadable_items", "schema_field_unchecked_items"]);

/**
 * Most UTF-8 bytes of compact JSON the details of a refusal in
 * {@link STORED_ITEM_REFUSAL_CODES} take. The host admits at most 4096, and
 * the error envelope also carries the message, which names the same entries
 * in full, within one diagnostic budget, so the sample keeps as many entries
 * as fit here and says it was cut. The CLI fits its redacted copy to the same
 * bytes again.
 */
export const STORED_ITEM_DETAILS_MAX_BYTES = 2048;

/**
 * The UTF-8 bytes of a value's compact JSON as far as
 * {@link STORED_ITEM_DETAILS_MAX_BYTES} decides: exact while no string or key
 * is longer than the ceiling, and past the ceiling otherwise. A string's JSON
 * holds at least a byte per unit, so such a string or key is measured by its
 * first units past the ceiling and never encoded whole: a path of sixteen
 * million control characters was encoded to six units each to be found too
 * long (Codex review round 57 on PR #1848). It throws where
 * {@link JSON.stringify} throws, on a cycle or a BigInt.
 */
export function storedItemDetailsBytes(value: unknown): number {
  // An object is measured through one stand-in for each, so a cycle still repeats an ancestor and throws.
  const standIns = new WeakMap<object, object>();
  const json = JSON.stringify(value, (_key, member: unknown) => {
    const text = member instanceof String ? member.valueOf() : member;
    if (typeof text === "string") return text.length > STORED_ITEM_DETAILS_MAX_BYTES ? text.slice(0, STORED_ITEM_DETAILS_MAX_BYTES + 1) : member;
    if (typeof member !== "object" || member === null || Array.isArray(member)) return member;
    const keys = Object.keys(member);
    if (!keys.some((key) => key.length > STORED_ITEM_DETAILS_MAX_BYTES)) return member;
    let standIn = standIns.get(member);
    if (standIn === undefined) {
      const fields = member as Record<string, unknown>;
      standIn = Object.fromEntries(keys.map((key) => [key.slice(0, STORED_ITEM_DETAILS_MAX_BYTES + 1), fields[key]]));
      standIns.set(member, standIn);
    }
    return standIn;
  });
  return Buffer.byteLength(json ?? "", "utf8");
}

/**
 * Closed vocabularies of one code's contract fields: under that code,
 * `details.<member>[n].<field>` keeps a value from this list as it is, since
 * a client dispatches on it and a listed value is a constant. Any other value
 * there is redacted like other producer text. Frozen data, like
 * {@link PM_CLI_ERROR_DETAIL_CONTRACT_FIELDS_BY_CODE}.
 */
export const PM_CLI_ERROR_DETAIL_CLOSED_VALUES_BY_CODE: Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>>> = Object.freeze({
  schema_field_unchecked_items: Object.freeze({ sample: Object.freeze({ kind: Object.freeze(["file", "folder"]) }) }),
});

/**
 * Admit a diagnostics value: a plain object whose leaves are null, booleans,
 * finite numbers and well-formed strings, nested at most
 * {@link PM_CLI_ERROR_DETAILS_LIMITS}.max_depth containers deep and encoding
 * to at most `max_bytes` of compact UTF-8 JSON. Returns a detached copy so
 * later mutation of the producer's object cannot change a raised refusal.
 * Accessor properties are refused without being invoked, and the walk stops
 * at the byte ceiling, so admission cost is bounded by the ceiling.
 */
export function admitPmCliErrorDetails(value: unknown): PmCliErrorDetailsAdmission {
  const byteLimit = PM_CLI_ERROR_DETAILS_LIMITS.max_bytes;
  const budget: ByteBudget = { bytes: 0 };
  try {
    // Inside the guard: a proxy's getPrototypeOf trap can throw on the root too.
    if (!isPlainObject(value)) throw new DetailsShapeError("not_plain_object", "details");
    const details = copyDetailObject(value, "details", 0, budget) as PmCliErrorDetails;
    return { ok: true, details, byte_length: budget.bytes };
  } catch (error) {
    // Proxy traps are the only other source of faults; they are refused like any non-plain value.
    const refusal = classifyAdmissionFault(error);
    return {
      ok: false,
      omission: refusal.reason === "byte_limit"
        ? { reason: "byte_limit", byte_limit: byteLimit }
        : { reason: refusal.reason, path: boundPath(refusal.path), byte_limit: byteLimit },
    };
  }
}

/** Check the diagnostics shape and byte ceiling. */
export function isPmCliErrorDetails(value: unknown): value is PmCliErrorDetails {
  return admitPmCliErrorDetails(value).ok;
}

/**
 * Project diagnostics for a structured error envelope: render them whole when
 * they are well-formed and fit the byte ceiling, otherwise return only the
 * omission receipt. Partial structures are never emitted.
 */
export function projectPmCliErrorDetails(
  value: unknown,
): { details: PmCliErrorDetails } | { details_omitted: PmCliErrorDetailsOmission } | undefined {
  if (value === undefined) return undefined;
  const admission = admitPmCliErrorDetails(value);
  return admission.ok ? { details: admission.details } : { details_omitted: admission.omission };
}

/** Receipt for a value the host could not even inspect. */
function unsupportedDetailsReceipt(): PmCliErrorDetailsOmission {
  return { reason: "unsupported_value", path: "details", byte_limit: PM_CLI_ERROR_DETAILS_LIMITS.max_bytes };
}

/** An own data property's value; an accessor or an absent key reads as undefined without running anything. */
function ownDataValue(container: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(container, key);
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}

/** Re-validate a host receipt recorded on a context; anything else, including accessor-backed fields, is not a receipt. */
function readRecordedOmission(value: unknown): PmCliErrorDetailsOmission | undefined {
  if (!isPlainObject(value)) return undefined;
  const reason = ownDataValue(value, "reason");
  if (typeof reason !== "string" || !DETAILS_REJECTIONS.has(reason)) return undefined;
  const recordedPath = ownDataValue(value, "path");
  const path = typeof recordedPath === "string" ? boundPath(recordedPath) : undefined;
  return {
    reason: reason as PmCliErrorDetailsRejection,
    ...(path === undefined ? {} : { path }),
    byte_limit: PM_CLI_ERROR_DETAILS_LIMITS.max_bytes,
  };
}

/**
 * Plain snapshot of a foreign error context, taken once at a host boundary:
 * own enumerable data properties are copied, accessors are never run, a
 * `details` accessor becomes an `unsupported_value` receipt, and a context the
 * host cannot inspect at all (a hostile proxy) becomes an empty object.
 */
export function snapshotPmCliErrorContext(context: unknown): Record<string, unknown> {
  const snapshot: Record<string, unknown> = {};
  try {
    if (typeof context !== "object" || context === null || Array.isArray(context)) return snapshot;
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(context))) {
      if (!descriptor.enumerable) continue;
      if ("value" in descriptor) {
        Object.defineProperty(snapshot, key, { value: descriptor.value, enumerable: true, writable: true, configurable: true });
      } else if (key === "details") {
        snapshot.details_omitted = unsupportedDetailsReceipt();
      }
    }
    return snapshot;
  } catch {
    return {};
  }
}

/**
 * Project the diagnostics of an error context: `details` rendered through
 * {@link projectPmCliErrorDetails}, otherwise a valid host-recorded
 * `details_omitted` receipt. Accessors are reported, never run, and an
 * uninspectable context yields an `unsupported_value` receipt.
 */
export function projectPmCliErrorContextDetailsSlot(
  context: unknown,
): ReturnType<typeof projectPmCliErrorDetails> {
  if (typeof context !== "object" || context === null) return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(context, "details");
    if (descriptor !== undefined && !("value" in descriptor)) return { details_omitted: unsupportedDetailsReceipt() };
    if (descriptor !== undefined && descriptor.value !== undefined) return projectPmCliErrorDetails(descriptor.value);
    const recorded = Object.getOwnPropertyDescriptor(context, "details_omitted");
    const omission = recorded !== undefined && "value" in recorded ? readRecordedOmission(recorded.value) : undefined;
    return omission === undefined ? undefined : { details_omitted: omission };
  } catch {
    return { details_omitted: unsupportedDetailsReceipt() };
  }
}

/** Keys that carry producer diagnostics or a receipt describing them. */
const DIAGNOSTIC_KEYS = new Set(["details", "details_omitted"]);

/**
 * Own enumerable properties other than the diagnostics keys and any
 * context-level serializer (which could re-emit unbounded diagnostics when
 * the projection is serialized), without touching those slots.
 */
function contextWithoutDiagnostics(context: object): Record<string, unknown> {
  const rest: Record<string, unknown> = {};
  for (const key of Object.keys(context)) {
    if (DIAGNOSTIC_KEYS.has(key) || key === "toJSON") continue;
    // Own data properties only: a getter on any other key is never run.
    const descriptor = Object.getOwnPropertyDescriptor(context, key);
    if (descriptor !== undefined && "value" in descriptor) {
      Object.defineProperty(rest, key, { value: descriptor.value, enumerable: true, writable: true, configurable: true });
    }
  }
  return rest;
}

/**
 * Bound an error context for a transport that forwards the context as-is
 * (MCP): diagnostics are rendered through {@link projectPmCliErrorContextDetailsSlot},
 * every other host field is left untouched.
 */
export function projectPmCliErrorContextDetails(context: unknown): unknown {
  if (typeof context !== "object" || context === null) return context;
  try {
    // Inside the guard: Array.isArray throws on a revoked proxy.
    if (Array.isArray(context)) return context;
    // Always a plain own-data copy: a serializer may be inherited, so no original object is ever returned.
    return { ...contextWithoutDiagnostics(context), ...projectPmCliErrorContextDetailsSlot(context) };
  } catch {
    return { details_omitted: unsupportedDetailsReceipt() };
  }
}

/**
 * Remove producer diagnostics, and the receipt describing them (its path can
 * echo producer keys), from a context bound for telemetry or crash reporting.
 */
export function omitPmCliErrorDetails(context: unknown): unknown {
  if (typeof context !== "object" || context === null) return context;
  try {
    // Inside the guard: Array.isArray throws on a revoked proxy.
    if (Array.isArray(context)) return context;
    // Always a plain own-data copy: a serializer may be inherited, so no original object is ever returned.
    return contextWithoutDiagnostics(context);
  } catch {
    return {};
  }
}

/**
 * The only form of an error context a crash report may carry: a getter-free
 * snapshot reduced to its top-level primitive fields, without producer
 * diagnostics, their receipt or a serializer. Nested values are dropped,
 * because a custom toJSON or a shared reference could carry diagnostics
 * under any other key.
 */
export function crashReportErrorContext(context: unknown): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(snapshotPmCliErrorContext(context))) {
    if (DIAGNOSTIC_KEYS.has(key) || key === "toJSON") continue;
    if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      Object.defineProperty(safe, key, { value, enumerable: true, writable: true, configurable: true });
    }
  }
  return safe;
}

/** Deepest event nesting scanned for embedded error contexts. */
const MAX_EMBEDDED_CONTEXT_DEPTH = 12;

/** Embedded keys that carry a serialized error context. */
const EMBEDDED_CONTEXT_KEYS = new Set(["context", "error_context"]);

/** Console-capture keys holding complete serialized call arguments, error objects included. */
const SERIALIZED_ARGUMENT_KEYS = new Set(["arguments"]);

/**
 * Discard every embedded error context (`*.context` and `*.error_context`
 * objects) inside a serialized crash-report payload, in place, replacing each
 * with an empty object. These copies were produced by the reporter's own
 * serializer (which runs custom toJSON hooks) and their originals cannot be
 * recovered, so no projection of them can be proven free of diagnostics.
 * Console captures and breadcrumbs carry them at arbitrary positions, so a
 * shallow scrub is not enough.
 */
export function omitEmbeddedPmCliErrorDetails(payload: unknown): void {
  const seen = new WeakSet<object>();
  const visit = (value: unknown, depth: number): void => {
    if (typeof value !== "object" || value === null || depth > MAX_EMBEDDED_CONTEXT_DEPTH || seen.has(value)) return;
    seen.add(value);
    const record = value as Record<string, unknown>;
    let keys: string[];
    try {
      keys = Object.keys(record);
    } catch {
      // A revoked proxy cannot be listed; it carries nothing to scrub.
      return;
    }
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(record, key);
      if (descriptor === undefined || !("value" in descriptor)) continue;
      const entry: unknown = descriptor.value;
      // Whatever its serialized type: a toJSON can turn a context into a string that still carries
      // diagnostics, and an error's own toJSON can move them out of any named context slot entirely.
      const scrubbed = EMBEDDED_CONTEXT_KEYS.has(key) ? {} : SERIALIZED_ARGUMENT_KEYS.has(key) ? [] : entry;
      if (scrubbed !== entry) record[key] = scrubbed;
      visit(scrubbed, depth + 1);
    }
  };
  visit(payload, 0);
}
