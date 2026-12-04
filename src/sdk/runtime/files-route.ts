/**
 * @module sdk/runtime/files-route
 *
 * The branch the SDK `files` action runs, shared by the handler and the
 * read-output mutation guard so both judge a call by what executes (pm-bmov36).
 */

/** A path lookup, item-text discovery, or linked-file mutation. */
export type FilesActionRoute = "lookup" | "discover" | "link";

/**
 * Route a `files` call: a non-empty `lookupPath` list runs a provenance lookup
 * (every other option is ignored), `discover: true` runs item-text discovery
 * (which writes only with `apply: true`), and anything else runs the
 * linked-file handler.
 */
export function resolveFilesActionRoute(options: Record<string, unknown>): FilesActionRoute {
  const lookup = options.lookupPath;
  if (Array.isArray(lookup) && lookup.some((entry) => String(entry).length > 0)) return "lookup";
  return options.discover === true ? "discover" : "link";
}
