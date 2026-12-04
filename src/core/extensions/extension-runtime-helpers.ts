/**
 * @module core/extensions/extension-runtime-helpers
 *
 * Implements extension runtime contracts and governance for Extension Runtime Helpers.
 */
import type { GlobalOptions } from "../shared/command-types.js";

/** The importer and exporter names an extension registration registry records. */
export interface ImportExportRegistrations {
  /** Registered importers; each owns the `<importer> import` command. */
  readonly importers?: readonly { readonly importer: string }[];
  /** Registered exporters; each owns the `<exporter> export` command. */
  readonly exporters?: readonly { readonly exporter: string }[];
}

/**
 * Whether a command path is the generated command of a registered importer
 * (`<name> import`) or exporter (`<name> export`). registerImporter and
 * registerExporter take no positional operand and accept no `read_output`, so
 * the CLI's arity check, the read-output refusal and the test harness's
 * undeclared-read check all ask this one question.
 */
export function isImporterOrExporterCommandPath(registrations: ImportExportRegistrations | null | undefined, commandPath: string): boolean {
  if (!registrations) return false;
  const normalized = normalizeCommandName(commandPath);
  return (
    (registrations.importers ?? []).some((entry) => normalizeCommandName(`${entry.importer} import`) === normalized) ||
    (registrations.exporters ?? []).some((entry) => normalizeCommandName(`${entry.exporter} export`) === normalized)
  );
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
