/**
 * @module core/item/status
 *
 * Defines item parsing, formatting, and lifecycle helpers for Status.
 */
import { STATUS_VALUES } from "../../types/index.js";
import type { ItemStatus } from "../../types/index.js";
import {
  BUILTIN_STATUS_SPELLINGS,
  normalizeStatusInputWithRegistry,
  type RuntimeStatusRegistry,
} from "../schema/runtime-schema.js";
import { resolveStatusTokenId } from "../schema/status-token.js";
import { ownValue } from "../shared/primitives.js";

const STATUS_ALIAS_MAP: Readonly<Record<string, string>> = {
  "in-progress": "in_progress",
  ...BUILTIN_STATUS_SPELLINGS,
};

/** Implements normalize status input for the public runtime surface of this module. */
export function normalizeStatusInput(
  value: unknown,
  registry?: RuntimeStatusRegistry,
): ItemStatus | undefined {
  if (registry) {
    const normalizedFromRegistry = normalizeStatusInputWithRegistry(
      value,
      registry,
    );
    if (normalizedFromRegistry) {
      return normalizedFromRegistry;
    }
  }
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  const canonical = ownValue(STATUS_ALIAS_MAP, normalized) ?? normalized;
  if (!(STATUS_VALUES as readonly string[]).includes(canonical)) {
    return undefined;
  }
  // A project status may take over the built-in name (`archived` with alias `canceled`): the write persists that
  // status, so the built-in spelling resolves through the registry as every other spelling does (pm-bivcrl).
  return (resolveStatusTokenId(registry?.alias_to_id, canonical) ?? canonical) as ItemStatus;
}

/** Normalize a status against the runtime registry, falling back to the original value when normalization does not resolve to a known status. This preserves the long-standing `normalizeStatusInput(status, registry) ?? status` pattern used by query commands so that unknown/custom statuses still compare against registry sets by their raw value. */
export function normalizeStatusForRegistry(
  status: ItemStatus,
  registry: RuntimeStatusRegistry,
): ItemStatus {
  return normalizeStatusInput(status, registry) ?? status;
}

/** Whether a stored or requested status is the one a closure stores. Another terminal status, such as canceled, is not. */
export function isCloseStatus(status: unknown, registry: RuntimeStatusRegistry): boolean {
  return normalizeStatusInput(status, registry) === registry.close_status;
}

/**
 * Whether a status says that the work was done: the close status, or one with
 * the role `terminal_done`. Another terminal status, such as canceled, ends the
 * work without completing it. Only a done status has a completion time (GH-1931).
 */
export function isDoneStatus(status: ItemStatus, registry: RuntimeStatusRegistry): boolean {
  const normalized = normalizeStatusForRegistry(status, registry);
  return normalized === registry.close_status || registry.terminal_done_statuses.has(normalized);
}

/** Determine whether a status is terminal according to the runtime status registry, applying registry-aware normalization first (with raw fallback). */
export function isTerminalStatus(
  status: ItemStatus,
  registry: RuntimeStatusRegistry,
): boolean {
  return registry.terminal_statuses.has(
    normalizeStatusForRegistry(status, registry),
  );
}
