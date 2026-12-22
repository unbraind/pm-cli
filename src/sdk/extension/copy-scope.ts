/** @module sdk/extension/copy-scope Shares directory snapshot exclusions between planning and copying. */
import { lstatSync } from "node:fs";
import path from "node:path";
import { isPathWithinDirectory } from "../../core/fs/path-utils.js";

/**
 * Decide whether a lexical source path belongs in an extension snapshot. Git metadata is always excluded; symlinks remain
 * links. `skipDependencies` decides `node_modules`; left out, only a destination nested in the source excludes them.
 */
export function includesExtensionCopyPath(source: string, destination: string, candidate: string, nestedDestination: boolean, skipDependencies = nestedDestination): boolean {
  const relative = path.relative(source, candidate);
  if (relative !== "" && !isPathWithinDirectory(source, candidate)) return false;
  if (candidate === destination || isPathWithinDirectory(destination, candidate)) return false;
  const segments = relative.split(path.sep);
  if (segments.includes(".git")) return false;
  // An ordinary file may carry the name. A destination nested in the source leaves that out too, as it always did.
  if (skipDependencies && segments.includes("node_modules") && (nestedDestination || segments.indexOf("node_modules") < segments.length - 1 || lstatSync(candidate, { throwIfNoEntry: false })?.isFile() !== true)) return false;
  if (!nestedDestination) return true;
  return !segments.some(
    (segment) => segment === ".agents" || segment.startsWith(".pm-extension-install-backup-"),
  );
}
