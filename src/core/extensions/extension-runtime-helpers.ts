/**
 * @module core/extensions/extension-runtime-helpers
 *
 * Implements extension runtime contracts and governance for Extension Runtime Helpers.
 */
import type { GlobalOptions } from "../shared/command-types.js";

/**
 * The marker registerImporter and registerExporter leave on the handler entry
 * they create: a registry-wide symbol, so every SDK copy loaded in one process
 * reads it, as the harness run ledger is shared (Codex review round 32 of PR
 * #1815).
 */
const IMPORT_EXPORT_COMMAND_HANDLER = Symbol.for("pm.importExportCommandHandler");

/** Mark a command handler entry registerImporter or registerExporter created. Returns the entry. */
export function markImportExportCommandHandler<T extends object>(handler: T): T {
  Object.defineProperty(handler, IMPORT_EXPORT_COMMAND_HANDLER, { value: true, enumerable: false });
  return handler;
}

/**
 * Whether a command handler entry was created by registerImporter or
 * registerExporter, which accept no `read_output`. Callers pass the handler
 * dispatch runs, so a registerCommand that later replaces the path is judged
 * as itself.
 */
export function isImportExportCommandHandler(handler: object | undefined): boolean {
  return handler !== undefined && Reflect.get(handler, IMPORT_EXPORT_COMMAND_HANDLER) === true;
}

/** Implements normalize command name for the public runtime surface of this module. */
export function normalizeCommandName(command: string): string {
  return command
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((part) => part.length > 0)
    .join(" ");
}

/** Implements default global options for the public runtime surface of this module. */
export function defaultGlobalOptions(): GlobalOptions {
  return {
    json: false,
    quiet: false,
    noExtensions: false,
    profile: false,
  };
}

/** Implements clone command options snapshot for the public runtime surface of this module. */
export function cloneCommandOptionsSnapshot(
  options: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return options ? cloneContextSnapshot(options) : {};
}

/** Implements clone global options snapshot for the public runtime surface of this module. */
export function cloneGlobalOptionsSnapshot(
  options: GlobalOptions | undefined,
): GlobalOptions {
  return options ? cloneContextSnapshot(options) : defaultGlobalOptions();
}

/** Implements clone context snapshot for the public runtime surface of this module. */
export function cloneContextSnapshot<T>(value: T): T {
  return structuredClone(value);
}
