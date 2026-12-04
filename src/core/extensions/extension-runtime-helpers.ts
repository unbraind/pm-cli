/**
 * @module core/extensions/extension-runtime-helpers
 *
 * Implements extension runtime contracts and governance for Extension Runtime Helpers.
 */
import type { GlobalOptions } from "../shared/command-types.js";

const IMPORT_EXPORT_COMMAND_HANDLERS = new WeakSet<object>();

/** Mark a command handler entry registerImporter or registerExporter created. Returns the entry. */
export function markImportExportCommandHandler<T extends object>(handler: T): T {
  IMPORT_EXPORT_COMMAND_HANDLERS.add(handler);
  return handler;
}

/**
 * Whether a command handler entry was created by registerImporter or
 * registerExporter, which accept no `read_output`. Callers pass the handler
 * dispatch runs, so a registerCommand that later replaces the path is judged
 * as itself.
 */
export function isImportExportCommandHandler(handler: object | undefined): boolean {
  return handler !== undefined && IMPORT_EXPORT_COMMAND_HANDLERS.has(handler);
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
