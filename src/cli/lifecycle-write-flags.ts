/**
 * @module cli/lifecycle-write-flags
 *
 * The spellings the CLI lifecycle handlers (`pm package`, `pm extension` and
 * their subcommands) read their write flags under. The handlers and CLI
 * read-output admission both read this table, so an extension parser override
 * that supplies `fix_managed_state` is judged as the handler runs it
 * (PR #1815 review). Kept off the lazily loaded registration module so
 * admission adds no boot-path import.
 */

/** Each lifecycle write flag and the option spellings the handler accepts for it. */
const CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS = Object.freeze({
  fixManagedState: Object.freeze(["fixManagedState", "fix_managed_state", "fix-managed-state"]),
  install: Object.freeze(["install"]),
});

/** A lifecycle write flag the CLI handlers read. */
export type CliLifecycleWriteFlag = keyof typeof CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS;

/** The CLI command roots whose handlers read {@link CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS}. */
export const CLI_LIFECYCLE_ROOTS: ReadonlySet<string> = new Set(["package", "packages", "extension"]);

/** Whether the handler selects a write flag: any accepted spelling holding a literal `true`. */
export function readCliLifecycleWriteFlag(options: Readonly<Record<string, unknown>>, flag: CliLifecycleWriteFlag): boolean {
  return CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS[flag].some((key) => options[key] === true);
}

/** Both write flags as a lifecycle handler reads them, for read-output admission. */
export function readCliLifecycleWriteFlags(options: Readonly<Record<string, unknown>>): Record<CliLifecycleWriteFlag, boolean> {
  return { fixManagedState: readCliLifecycleWriteFlag(options, "fixManagedState"), install: readCliLifecycleWriteFlag(options, "install") };
}
