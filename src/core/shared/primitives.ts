/**
 * Common primitive utility functions shared across core modules.
 *
 * These reduce duplication of trivial helpers like string-presence checks,
 * error message extraction, and numeric array guards that were previously
 * duplicated in providers.ts, vector-stores.ts, lock.ts, cache.ts, and
 * several CLI command modules.
 */

/** Return a trimmed non-empty string, or `null` for non-string/blank input. */
export function toNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

/** Implements to non empty string or undefined for the public runtime surface of this module. */
export function toNonEmptyStringOrUndefined(
  value: unknown,
): string | undefined {
  const result = toNonEmptyString(value);
  return result ?? undefined;
}

/** Implements trim trailing slashes for the public runtime surface of this module. */
export function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

/** Implements check whether finite number array for the public runtime surface of this module. */
export function isFiniteNumberArray(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === "number" && Number.isFinite(entry))
  );
}

/** Implements to error message for the public runtime surface of this module. */
export function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    return message.length > 0 ? message : error.name;
  }
  return String(error);
}

/** Parse either a finite numeric literal or a non-empty numeric string. Returns `null` for unsupported input types, empty strings, and non-finite numeric values. */
export function coerceFiniteNumber(value: unknown): number | null {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim().length > 0
        ? Number(value.trim())
        : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

/** Implements coerce positive integer for the public runtime surface of this module. */
export function coercePositiveInteger(value: unknown): number | null {
  const parsed = coerceFiniteNumber(value);
  if (parsed === null || parsed <= 0 || !Number.isInteger(parsed)) {
    return null;
  }
  return parsed;
}

/** Implements coerce number in range for the public runtime surface of this module. */
export function coerceNumberInRange(
  value: unknown,
  min: number,
  max: number,
): number | null {
  const parsed = coerceFiniteNumber(value);
  if (parsed === null || parsed < min || parsed > max) {
    return null;
  }
  return parsed;
}

/**
 * Narrow a value to a plain object, returning `null` for non-objects,
 * `null`, and arrays. Returns the original reference (no clone).
 *
 * Matches the historical `asRecord` in src/cli/main.ts.
 */
export function asRecordOrNull(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

/**
 * Narrow a value to a plain object, returning `null` only for non-objects and
 * `null` while accepting arrays (arrays are objects). Returns the original
 * reference (no clone).
 *
 * Matches the historical `asRecord` in src/core/extensions/loader.ts, which
 * intentionally omits the array guard.
 */
export function asRecordLoose(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  return value as Record<string, unknown>;
}

/** Narrow a value to a property-bearing object or function. Dynamic module exports can be function/class values with static lifecycle properties, so activation boundaries need a wider record shape than plain-object parsing. */
export function asPropertyRecord(
  value: unknown,
): Record<string, unknown> | null {
  if (
    (typeof value !== "object" && typeof value !== "function") ||
    value === null
  ) {
    return null;
  }
  return value as Record<string, unknown>;
}

/** Resolve the module or default export record that owns an `activate` lifecycle function. Accepts object and function/class-shaped exports so runtime loading and SDK tests share the same extension interop rule. */
export function resolveActivatablePropertyRecord(
  value: unknown,
): Record<string, unknown> | null {
  const moduleRecord = asPropertyRecord(value);
  if (!moduleRecord) {
    return null;
  }
  if (typeof moduleRecord.activate === "function") {
    return moduleRecord;
  }
  const defaultExport = asPropertyRecord(moduleRecord.default);
  return typeof defaultExport?.activate === "function" ? defaultExport : null;
}

/**
 * Narrow a value to a plain object, returning an empty object for non-objects,
 * `null`, and arrays. Returns a shallow clone of the source object.
 *
 * Matches the historical `asRecord` in src/mcp/server.ts.
 */
export function asRecordClone(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? ({ ...value } as Record<string, unknown>)
    : {};
}

/**
 * Call a caller-supplied function with the object it was read from as `this`,
 * through a wrapper that reads nothing from the function: neither a `bind`
 * property of its own nor the `name` and `length` that
 * `Function.prototype.bind` reads, whose getters may throw.
 */
export function bindToReceiver<T extends (...args: never[]) => unknown>(method: T, receiver: unknown): T {
  return ((...args: Parameters<T>) => Reflect.apply(method, receiver, args)) as unknown as T;
}

/**
 * Bind an optional callback to its receiver. `null` and `undefined` both mean
 * no callback, as an optional call (`callback?.()`) treats them, so a caller
 * that passes `null` is never handed a wrapper that throws when invoked.
 */
export function bindOptionalToReceiver<T extends (...args: never[]) => unknown>(method: T | null | undefined, receiver: unknown): T | undefined {
  return method === undefined || method === null ? undefined : bindToReceiver(method, receiver);
}

/**
 * The value a table has itself under a word a caller wrote. Every object inherits members such as `constructor` and
 * `__proto__`, and a lookup by index takes them for entries (pm-inherited-name-as-command).
 */
export function ownValue<Value>(table: Readonly<Record<string, Value>>, word: string): Value | undefined {
  return Object.hasOwn(table, word) ? table[word] : undefined;
}
